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
  overnightAfter,
  pairStat,
  prevTradingDay,
  siseBars,
} from '../data-pipeline/stocks-calc.ts';
import { kstTimeMs } from '../src/lib/kst.ts';
import { parseStockDetail } from '../src/lib/stocks.ts';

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
  const raw = { stockEndType: 'stock', itemCode: '005930', stockName: '삼성전자', closePrice: '175,200', fluctuationsRatio: '-0.40', marketValue: '10,242,680' };
  assert.deepEqual(listingRow(raw, 'KS', 1), { code: '005930', name: '삼성전자', market: 'KS', price: 175200, ret: -0.004, cap: 10242680, rank: 1 });
  assert.equal(listingRow({ ...raw, stockEndType: 'etf' }, 'KS', 1), null);
  assert.equal(listingRow({ ...raw, closePrice: '-' }, 'KS', 1), null);
});

test('종목 정보: 52주 범위, 수급은 최근 5일', () => {
  const raw = {
    totalInfos: [
      { code: 'per', value: '-12.3배' },
      { code: 'pbr', value: '1.89배' },
      { code: 'dividendYieldRatio', value: '3.36%' },
      { code: 'highPriceOf52Weeks', value: '380,000' },
      { code: 'lowPriceOf52Weeks', value: '102,700' },
    ],
    dealTrendInfos: Array.from({ length: 7 }, (_, i) => ({
      bizdate: `202612${String(14 - i).padStart(2, '0')}`,
      foreignerPureBuyQuant: '+1,000',
      organPureBuyQuant: '-500',
      individualPureBuyQuant: '-500',
    })),
  };
  const f = fundamentalsOf(raw);
  assert.equal(f.hi52, 380000);
  assert.equal(f.flows.length, 5);
  assert.deepEqual(f.flows[0], { d: '2026-12-14', f: 1000, o: -500, i: -500 });
  assert.deepEqual(fundamentalsOf(null).flows, []);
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

test('종목 하나 만들기: 일봉이 하루 늦으면 목록 종가를 붙이고, PER·PBR·배당은 DART 로 계산한다', () => {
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
    listing: { code: '000660', name: 'SK하이닉스', market: 'KS', price: 1234, ret: 0.01, cap: 5000, rank: 2 },
    asOf,
    bars: yahooLate,
    fundamentals: { hi52: 2000, lo52: 1000, flows: [] },
    // 시가총액 5000억 원, 순이익 1000억 원 → PER 5, 자본 2500억 원 → PBR 2, 배당 24.68원 / 1234원 → 2%
    dart: {
      fin: { ni: 1000e8, equity: 2500e8, basis: '2026년 3분기' },
      dps: 24.68,
      disc: [{ t: '분기보고서 (2026.09)', d: '2026-11-14', no: '20261114000123' }],
    },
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
  assert.equal(detail.basis, '2026년 3분기');
  assert.deepEqual(detail.disc, [{ t: '분기보고서 (2026.09)', d: '2026-11-14' }]);
  assert.ok(parseStockDetail(JSON.parse(JSON.stringify(detail))));
});

test('적자·우선주: PER 은 싣지 않고, 배당 0 은 0 으로', () => {
  const base = {
    listing: { code: '005935', name: '삼성전자우', market: 'KS' as const, price: 1000, ret: 0, cap: 100, rank: 9 },
    asOf: '2026-12-14',
    bars: [],
    fundamentals: { hi52: null, lo52: null, flows: [] },
    usById: {},
    nowMs: kstTimeMs('2026-12-14', 17),
    holidays: NONE,
  };
  const loss = buildStock({ ...base, dart: { fin: { ni: -5e8, equity: 50e8, basis: '2025년 연간' }, dps: 0, disc: [] } }).detail;
  assert.equal(loss.per, null);
  assert.equal(loss.pbr, 2);
  assert.equal(loss.div, 0);
  assert.equal(loss.basis, '2025년 연간');
  const pref = buildStock({ ...base, dart: { fin: null, dps: null, disc: [] } }).detail;
  assert.equal(pref.per, null);
  assert.equal(pref.basis, null);
  assert.equal(pref.div, null);
  assert.deepEqual(pref.chart, []);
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
