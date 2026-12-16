import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { Bar } from '../data-pipeline/calc.ts';
import {
  buildStock,
  correlation,
  dayMoves,
  fundamentalsOf,
  historyNeed,
  listingRow,
  mergeBars,
  naverDay,
  naverNumber,
  newsOf,
  overnightAfter,
  pairStat,
  periodRets,
  plainTitle,
  prevTradingDay,
  siseBars,
} from '../data-pipeline/stocks-calc.ts';
import { kstTimeMs } from '../src/lib/kst.ts';
import { hourText, newsTimeText, newsUrl, parseStockDetail } from '../src/lib/stocks.ts';

const NONE = new Set<string>();

function bars(pairs: Array<[string, number]>): Bar[] {
  return pairs.map(([d, c]) => ({ d, c }));
}

test('네이버 값 글자를 수로', () => {
  assert.equal(naverNumber('5.51배'), 5.51);
  assert.equal(naverNumber('3.36%'), 3.36);
  assert.equal(naverNumber('5,913원'), 5913);
  assert.equal(naverNumber('+89,985'), 89985);
  assert.equal(naverNumber('-5,389,092'), -5389092);
  assert.equal(naverNumber('N/A'), null);
  assert.equal(naverNumber('-'), null);
  assert.equal(naverDay('20261214'), '2026-12-14');
  assert.equal(naverDay('2026-12-14'), null);
});

test('시가총액 순위 한 줄: 주식만, 등락은 소수로', () => {
  const raw = { stockEndType: 'stock', itemCode: '005930', stockName: '삼성전자', closePrice: '175,200', fluctuationsRatio: '-0.40', marketValue: '10,242,680', accumulatedTradingValue: '2,727,003' };
  // 거래대금은 백만 원 단위 → 억 원
  assert.deepEqual(listingRow(raw, 'KS', 1), { code: '005930', name: '삼성전자', market: 'KS', price: 175200, ret: -0.004, cap: 10242680, rank: 1, tv: 27270.03 });
  assert.equal(listingRow({ ...raw, accumulatedTradingValue: '-' }, 'KS', 1)?.tv, null);
  assert.equal(listingRow({ ...raw, stockEndType: 'etf' }, 'KS', 1), null);
  assert.equal(listingRow({ ...raw, closePrice: '-' }, 'KS', 1), null);
});

test('종목 정보: 적자 PER 은 싣지 않고, 수급은 최근 5일', () => {
  const raw = {
    totalInfos: [
      { code: 'per', value: '-12.3배' },
      { code: 'pbr', value: '1.89배' },
      { code: 'dividendYieldRatio', value: '3.36%' },
      { code: 'highPriceOf52Weeks', value: '380,000' },
      { code: 'lowPriceOf52Weeks', value: '102,700' },
      { code: 'eps', value: '-1,234원' },
      { code: 'bps', value: '92,903원' },
      { code: 'dividend', value: '5,913원' },
    ],
    dealTrendInfos: Array.from({ length: 7 }, (_, i) => ({
      bizdate: `202612${String(14 - i).padStart(2, '0')}`,
      foreignerHoldRatio: i === 0 ? '45.64%' : '40.00%',
      foreignerPureBuyQuant: '+1,000',
      organPureBuyQuant: '-500',
      individualPureBuyQuant: '-500',
    })),
  };
  const f = fundamentalsOf(raw);
  assert.equal(f.per, null);
  assert.equal(f.pbr, 1.89);
  assert.equal(f.div, 3.36);
  assert.equal(f.hi52, 380000);
  assert.equal(f.flows.length, 5);
  assert.deepEqual(f.flows[0], { d: '2026-12-14', f: 1000, o: -500, i: -500 });
  assert.equal(f.eps, -1234); // 적자 회사는 EPS 가 음수로 남는다(화면에서 "적자"로 쓴다)
  assert.equal(f.bps, 92903);
  assert.equal(f.dps, 5913);
  assert.equal(f.fr, 45.64); // 가장 최근 거래일 값
  assert.deepEqual(fundamentalsOf(null).flows, []);
  assert.equal(fundamentalsOf(null).fr, null);
});

test('상관계수', () => {
  const xs = Array.from({ length: 50 }, (_, i) => Math.sin(i));
  assert.ok(Math.abs(correlation(xs, xs)! - 1) < 1e-9);
  assert.ok(Math.abs(correlation(xs, xs.map((x) => -x))! + 1) < 1e-9);
  assert.equal(correlation([1, 2], [1, 2]), null);
});

test('하루하루 등락과 그 전날 밤 미국장 짝짓기, 구간별 횟수', () => {
  // 한국: 12/7(월) 100 → 12/8(화) 103 → 12/9(수) 101
  // 미국: 12/4(금) 100, 12/7(월) 103(+3%) → 12/8 화 장 전, 12/8(화) 101.97(−1%) → 12/9 수 장 전
  const kr = bars([['2026-12-07', 100], ['2026-12-08', 103], ['2026-12-09', 101]]);
  const us = bars([['2026-12-04', 100], ['2026-12-07', 103], ['2026-12-08', 101.97]]);
  const moves = dayMoves(kr, us);
  assert.equal(moves.length, 2);
  assert.ok(Math.abs(moves[0].us! - 0.03) < 1e-9);
  assert.ok(moves[0].kr > 0);
  assert.ok(Math.abs(moves[1].us! + 0.01) < 1e-9);
  assert.deepEqual(pairStat(moves, 5, '2020-01-01'), { n: 1, up: 1 }); // 2% 넘게 오른 밤 → 다음 날 올랐다
  assert.deepEqual(pairStat(moves, 1, '2020-01-01'), { n: 1, up: 0 }); // 1~2% 내린 밤 → 내렸다
  assert.deepEqual(pairStat(moves, 5, '2026-12-09'), { n: 0, up: 0 }); // 기간 밖
});

test('간밤 등락: 미국 장이 끝나기 전에는 null, 끝나면 그 등락', () => {
  const us = bars([['2026-12-11', 100], ['2026-12-14', 102]]);
  // 12/14(월) 한국 장 마감 뒤 저녁: 12/14 미국 장이 아직 안 끝났다
  assert.deepEqual(overnightAfter(us, '2026-12-14', kstTimeMs('2026-12-14', 17), NONE), { ret: null, usDate: null });
  // 12/15(화) 아침 6시 40분: 12/14 미국 장이 끝났다
  const morning = overnightAfter(us, '2026-12-14', kstTimeMs('2026-12-15', 6, 40), NONE);
  assert.ok(Math.abs(morning.ret! - 0.02) < 1e-9);
  assert.equal(morning.usDate, '2026-12-14');
});

test('종목 하나 만들기: 일봉이 하루 늦으면 목록 종가를 붙이고, 공시는 5개까지', () => {
  const kr: Bar[] = [];
  const us: Bar[] = [];
  let day = Date.UTC(2024, 0, 1);
  let price = 100;
  let index = 0;
  while (kr.length < 700) {
    const d = new Date(day).toISOString().slice(0, 10);
    const weekday = new Date(day).getUTCDay();
    if (weekday !== 0 && weekday !== 6) {
      const usMove = Math.sin(index * 1.7) * 0.02;
      us.push({ d, c: 100 * (1 + usMove) * (1 + index * 0.0001) });
      price *= 1 + Math.sin((index - 1) * 1.7) * 0.01;
      kr.push({ d, c: price });
      index += 1;
    }
    day += 24 * 60 * 60 * 1000;
  }
  const asOf = kr[kr.length - 1].d;
  const yahooLate = kr.slice(0, -1);
  const { row, detail } = buildStock({
    listing: { code: '000660', name: 'SK하이닉스', market: 'KS', price: 1234, ret: 0.01, cap: 5000, rank: 2, tv: 12.5 },
    asOf,
    bars: yahooLate,
    fundamentals: { per: 5, pbr: 2, div: 2, hi52: 2000, lo52: 1000, flows: [], eps: 246.8, bps: 617, dps: 25, fr: 52.1 },
    news: { news: [{ t: 'SK하이닉스, 새 공장', o: '매일경제', at: '2026-12-16T17:38', u: '009/0005778885' }], at: '2026-12-16T12:00:00.000Z' },
    dart: { disc: [{ t: '분기보고서 (2026.09)', d: '2026-11-14', no: '20261114000123' }] },
    usById: { mu: us },
    nowMs: kstTimeMs(asOf, 17),
    holidays: NONE,
  });
  assert.equal(detail.chart[detail.chart.length - 1], 1234);
  assert.equal(detail.chart.length, 250);
  assert.equal(row.pair, 'mu');
  assert.equal(detail.pair?.ret, null); // 저녁이라 간밤 미국장은 아직
  assert.ok(detail.y1 !== null);
  assert.equal(detail.per, 5);
  assert.equal(detail.pbr, 2);
  assert.equal(detail.div, 2);
  assert.deepEqual(detail.disc, [{ t: '분기보고서 (2026.09)', d: '2026-11-14' }]);
  assert.equal(detail.tv, 12.5);
  assert.equal(detail.fr, 52.1);
  assert.equal(detail.eps, 246.8);
  assert.ok(detail.rets.w1 !== null && detail.rets.m6 !== null);
  assert.equal(detail.news.length, 1);
  const parsed = parseStockDetail(JSON.parse(JSON.stringify(detail)));
  assert.ok(parsed);
  assert.deepEqual(parsed.news, detail.news);
  assert.deepEqual(parsed.rets, detail.rets);
  // 12/16 전에 만든 파일(새 값이 없음)도 읽는다
  const { tv, fr, eps, bps, dps, rets, news, newsAt, ...old } = JSON.parse(JSON.stringify(detail));
  void [tv, fr, eps, bps, dps, rets, news, newsAt];
  const oldParsed = parseStockDetail(old);
  assert.ok(oldParsed);
  assert.equal(oldParsed.tv, null);
  assert.deepEqual(oldParsed.news, []);
  assert.deepEqual(oldParsed.rets, { w1: null, m1: null, m3: null, m6: null });
  // 기사 번호가 어긋나면(바깥 주소를 끼워 넣으려 하면) 받지 않는다
  assert.equal(parseStockDetail({ ...JSON.parse(JSON.stringify(detail)), news: [{ t: 'x', o: 'y', at: '2026-12-16T17:38', u: 'evil.com/x' }] }), null);
});

test('기간별 등락: 그날 이전 일봉이 있어야 잰다', () => {
  const kr = bars([
    ['2026-06-01', 50],
    ['2026-09-15', 80],
    ['2026-11-16', 90],
    ['2026-12-08', 95],
    ['2026-12-16', 100],
  ]);
  const rets = periodRets(kr, '2026-12-16', 100);
  assert.equal(rets.w1, 0.0526); // 12/9 이전 마지막 종가 95
  assert.equal(rets.m1, 0.1111); // 11/16 종가 90
  assert.equal(rets.m3, 0.25); // 9/16 이전 마지막 종가 80
  assert.equal(rets.m6, 1); // 6/17 이전 마지막 종가 50
  assert.equal(periodRets(kr.slice(2), '2026-12-16', 100).m3, null); // 3달 전 일봉이 없다
  assert.deepEqual(periodRets([], '2026-12-16', 100), { w1: null, m1: null, m3: null, m6: null });
});

test('뉴스 제목 풀기와 고르기: 이름이 든 기사 먼저, 같은 제목·오래된 기사 빼기', () => {
  assert.equal(plainTitle('&quot;펄어비스 붉은사막&quot;…전투 &amp; 콤보 <b>예술</b>의 ...'), '"펄어비스 붉은사막"…전투 & 콤보 예술의…');
  assert.equal(plainTitle('P&#38;G 계열사'), 'P&G 계열사');
  const item = (id: string, datetime: string, title: string) => ({ officeId: '009', articleId: id, officeName: '매일경제', datetime, title });
  const raw = [
    { total: 1, items: [item('0000000001', '202612162100', '반도체 시황 정리')] },
    { total: 1, items: [item('0000000002', '202612161500', '카카오, 새 AI 서비스')] },
    { total: 1, items: [item('0000000003', '202612161400', '카카오, 새 AI 서비스')] }, // 같은 제목
    { total: 1, items: [item('0000000004', '202612151000', '플랫폼 업계 동향')] },
    { total: 1, items: [item('0000000005', '202609010900', '카카오 옛 기사')] }, // 60일보다 오래됨
    { total: 1, items: [{ ...item('0000000006', '202612161200', '주소 이상'), officeId: '../x' }] },
  ];
  const now = kstTimeMs('2026-12-16', 22);
  const picked = newsOf(raw, '카카오', now, 2);
  assert.deepEqual(
    picked.map((news) => news.u),
    ['009/0000000001', '009/0000000002'],
  ); // 이름이 든 기사(2) 먼저 고르고, 남은 한 자리는 최근 기사(1). 놓는 순서는 최근 것부터
  assert.equal(picked[1].at, '2026-12-16T15:00');
  assert.equal(newsOf(raw, '카카오', now).length, 3);
  assert.deepEqual(newsOf(null, '카카오', now), []);
});

test('뉴스 시각과 기사 주소', () => {
  const now = kstTimeMs('2026-12-16', 22);
  assert.equal(newsTimeText('2026-12-16T21:30', now), '방금');
  assert.equal(newsTimeText('2026-12-16T17:38', now), '4시간 전');
  assert.equal(newsTimeText('2026-12-14T09:00', now), '12/14');
  assert.equal(hourText(new Date(kstTimeMs('2026-12-16', 21)).toISOString(), now), '오후 9시');
  assert.equal(hourText(new Date(kstTimeMs('2026-12-16', 7)).toISOString(), kstTimeMs('2026-12-17', 8)), '12/16 오전 7시');
  assert.equal(newsUrl({ t: 'x', o: 'y', at: '2026-12-16T17:38', u: '009/0005778885' }), 'https://n.news.naver.com/mnews/article/009/0005778885');
});

test('네이버 일봉 응답 읽기', () => {
  const text = `
 [['날짜', '시가', '고가', '저가', '종가', '거래량', '외국인소진율'],
["20261211", 178300, 179900, 175900, 179500, 15840719, 45.86],
\t\t
["20261214", 179700, 180300, 174800, 175200, 15350995, 45.86]
]`;
  assert.deepEqual(siseBars(text), [
    { d: '2026-12-11', c: 179500 },
    { d: '2026-12-14', c: 175200 },
  ]);
});

test('쌓아 둔 일봉 이어 붙이기: 빠진 날, 전일 종가 어긋남', () => {
  const cached = bars([['2026-12-10', 100], ['2026-12-11', 102]]);
  assert.equal(prevTradingDay('2026-12-14', NONE), '2026-12-11');
  assert.equal(prevTradingDay('2026-12-14', new Set(['2026-12-11'])), '2026-12-10');
  assert.equal(historyNeed(cached, '2026-12-14', '2026-12-11', 102.3), 'ok');
  assert.equal(historyNeed(cached, '2026-12-14', '2026-12-11', 51), 'full'); // 액면분할
  assert.equal(historyNeed(cached, '2026-12-15', '2026-12-14', 103), 'gap');
  assert.equal(historyNeed([], '2026-12-14', '2026-12-11', 100), 'full');
  // 같은 날을 다시 돌면 오늘 값은 빼고 본다
  assert.equal(historyNeed([...cached, { d: '2026-12-14', c: 1 }], '2026-12-14', '2026-12-11', 102), 'ok');
  assert.deepEqual(mergeBars(cached, bars([['2026-12-11', 103], ['2026-12-14', 104]]), '2026-12-11'), bars([['2026-12-11', 103], ['2026-12-14', 104]]));
});
