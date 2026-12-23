import assert from 'node:assert/strict';
import { test } from 'node:test';

import { backtestKospi, canForecast, closeAsOf, finalBars, krBarFinalMs, mergeDays, nextTradingDay, overnightRet, pairStats, resultOn, usBarFinalMs } from '../data-pipeline/calc.ts';
import type { Bar, UsSeries } from '../data-pipeline/calc.ts';
import { EMPTY_HISTORY, step } from '../data-pipeline/pipeline.ts';
import type { Series } from '../data-pipeline/pipeline.ts';
import { parseData } from '../src/lib/data.ts';
import { kstTimeMs } from '../src/lib/kst.ts';

const NONE = new Set<string>();

function bars(pairs: Array<[string, number]>): Bar[] {
  return pairs.map(([d, c]) => ({ d, c }));
}

test('종가 찾기: 그 날짜까지의 마지막 종가', () => {
  const series = bars([['2026-12-01', 10], ['2026-12-03', 12], ['2026-12-04', 13]]);
  assert.equal(closeAsOf(series, '2026-11-30'), null);
  assert.equal(closeAsOf(series, '2026-12-01'), 10);
  assert.equal(closeAsOf(series, '2026-12-02'), 10);
  assert.equal(closeAsOf(series, '2026-12-09'), 13);
});

test('간밤 등락: 직전 코스피 마감 뒤에 열린 미국 세션만 센다', () => {
  // 화요일(12/8) 코스피 마감 뒤 → 미국 12/8 세션 → 수요일(12/9) 코스피
  const us = bars([['2026-12-04', 100], ['2026-12-07', 100], ['2026-12-08', 102]]);
  assert.ok(Math.abs(overnightRet(us, '2026-12-08', '2026-12-09')! - 0.02) < 1e-9);
});

test('간밤 등락: 주말을 끼면 금요일 미국 세션 하나, 한국 연휴 뒤에는 여러 날 치', () => {
  const us = bars([['2026-12-10', 100], ['2026-12-11', 101], ['2026-12-14', 105], ['2026-12-15', 110]]);
  // 금요일(12/11) 코스피 → 월요일(12/14) 코스피: 미국 12/11 세션
  assert.ok(Math.abs(overnightRet(us, '2026-12-11', '2026-12-14')! - 0.01) < 1e-9);
  // 금요일(12/11) 코스피 → 수요일(12/16) 코스피(한국만 이틀 쉼): 미국 12/11·14·15 세션
  assert.ok(Math.abs(overnightRet(us, '2026-12-11', '2026-12-16')! - 0.1) < 1e-9);
});

test('간밤 등락: 미국이 쉰 날은 0', () => {
  const us = bars([['2026-12-07', 100], ['2026-12-09', 103]]);
  assert.equal(overnightRet(us, '2026-12-08', '2026-12-09'), 0);
});

test('덜 끝난 봉은 쓰지 않는다', () => {
  const us = bars([['2026-12-07', 1], ['2026-12-08', 2]]);
  assert.equal(finalBars(us, Date.UTC(2026, 11, 8, 21, 14), usBarFinalMs).length, 1);
  assert.equal(finalBars(us, Date.UTC(2026, 11, 8, 21, 15), usBarFinalMs).length, 2);
  const kr = bars([['2026-12-08', 1], ['2026-12-09', 2]]);
  assert.equal(finalBars(kr, kstTimeMs('2026-12-09', 15, 59), krBarFinalMs).length, 1);
  assert.equal(finalBars(kr, kstTimeMs('2026-12-09', 16, 0), krBarFinalMs).length, 2);
});

test('다음 거래일: 주말과 휴장일을 건너뛴다', () => {
  assert.equal(nextTradingDay('2026-12-11', NONE), '2026-12-14');
  assert.equal(nextTradingDay('2026-12-24', new Set(['2026-12-25'])), '2026-12-28');
  assert.equal(nextTradingDay('2026-12-30', new Set(['2026-12-31', '2027-01-01'])), '2027-01-04');
});

test('예보를 만들어도 되는 때: 미국장 확정 뒤부터 개장 전까지', () => {
  assert.equal(canForecast('2026-12-09', kstTimeMs('2026-12-09', 6, 14)), false);
  assert.equal(canForecast('2026-12-09', kstTimeMs('2026-12-09', 6, 15)), true);
  assert.equal(canForecast('2026-12-09', kstTimeMs('2026-12-09', 8, 59)), true);
  assert.equal(canForecast('2026-12-09', kstTimeMs('2026-12-09', 9, 0)), false);
  // 월요일 장은 토요일 아침(금요일 미국장 확정 뒤)부터
  assert.equal(canForecast('2026-12-14', kstTimeMs('2026-12-12', 6, 0)), false);
  assert.equal(canForecast('2026-12-14', kstTimeMs('2026-12-12', 6, 15)), true);
});

test('그날 결과: 직전 봉 대비', () => {
  const series = bars([['2026-12-08', 100], ['2026-12-09', 101], ['2026-12-10', 101]]);
  assert.deepEqual(resultOn(series, '2026-12-09'), { dir: 'up', ret: 0.01 });
  assert.deepEqual(resultOn(series, '2026-12-10'), { dir: 'flat', ret: 0 });
  assert.equal(resultOn(series, '2026-12-08'), null);
  assert.equal(resultOn(series, '2026-12-11'), null);
});

/** 평일 30일 치 가짜 일봉. 미국이 오르면 다음 날 한국도 오르게 만든다 */
function fakeSeries(): Series {
  const days: string[] = [];
  let cursor = '2026-10-26';
  while (days.length < 33) {
    const next = nextTradingDay(cursor, NONE);
    days.push(next);
    cursor = next;
  }
  const us: Bar[] = [];
  const kr: Bar[] = [];
  let u = 100;
  let k = 1000;
  days.forEach((d, i) => {
    const up = i % 3 !== 0;
    // 한국 d 일의 방향은 미국 d-1 세션(직전 인덱스)의 방향을 따른다
    const prevUp = (i - 1) % 3 !== 0;
    u *= up ? 1.015 : 0.985;
    k *= i === 0 ? 1 : prevUp ? 1.01 : 0.99;
    us.push({ d, c: u });
    kr.push({ d, c: k });
  });
  const flat = days.map((d) => ({ d, c: 50 }));
  // 표를 던지는 지표 가운데 열 개가 같은 방향으로 움직이고, 변동성 지수와 참고 지표는 멈춰 있다
  const usSeries: UsSeries = { spx: us, ndq: us, dow: us, rut: us, semi: us, ewy: us, eem: us, ewt: us, ewj: us, hyg: us, vix: flat, oil: flat, dxy: flat, tnx: flat, gold: flat };
  return {
    kospi: kr,
    us: usSeries,
    stocks: [{ id: 'samsung', name: '삼성전자', pairName: '필라델피아 반도체', bars: kr, pair: us }],
  };
}

test('지난 성적: 미국 방향을 따라가는 가짜 장에서는 전부 맞힌다', () => {
  const series = fakeSeries();
  const backtest = backtestKospi(series.kospi, series.us);
  // 첫 날은 직전 봉이 없고, 둘째 날은 그 전 미국 봉이 없어 예보가 없다
  assert.equal(backtest.n, series.kospi.length - 2);
  assert.equal(backtest.hit, backtest.n);
  assert.equal(backtest.byLevel.sunny.n + backtest.byLevel.rain.n, backtest.n);
  // 지표 하나하나의 성적도 같이 센다. 멈춰 있던 변동성 지수는 표를 던진 날이 없다
  assert.deepEqual(backtest.voters.spx, { n: backtest.n, hit: backtest.n });
  assert.deepEqual(backtest.voters.vix, { n: 0, hit: 0 });
  const stats = pairStats(series.stocks[0].bars, series.stocks[0].pair);
  assert.equal(stats[4].up, stats[4].n); // 짝이 1~2% 오른 다음 날은 늘 올랐다
  assert.equal(stats[1].up, 0);
});

test('데이터 만들기: 아침에 예보, 같은 아침에 다시 돌려도 그대로, 마감 뒤에 결과', () => {
  const series = fakeSeries();
  const last = series.kospi[series.kospi.length - 1].d;
  const prev = series.kospi[series.kospi.length - 2].d;

  // 미국장이 확정되기 전에는 예보가 없다
  const tooEarly = step({ series, history: EMPTY_HISTORY, nowMs: kstTimeMs(last, 5, 0), holidays: NONE });
  assert.equal(tooEarly.today.forecast, null);

  assert.equal(tooEarly.today.next?.targetDate, last); // 예보가 없어도 찍을 장은 알려 준다
  assert.deepEqual(tooEarly.today.next?.items, [{ id: 'samsung', name: '삼성전자', pairName: '필라델피아 반도체' }]);

  const morning = step({ series, history: EMPTY_HISTORY, nowMs: kstTimeMs(last, 6, 40), holidays: NONE });
  assert.equal(morning.today.forecast?.targetDate, last);
  assert.equal(morning.today.next?.targetDate, last);
  assert.equal(morning.today.results.length, 0);
  assert.ok(parseData(JSON.parse(JSON.stringify(morning.today))));
  // 아침 예보는 전날까지의 봉만 썼다(오늘 봉을 미리 보지 않는다)
  const prevClose = series.kospi.find((bar) => bar.d === prev)!.c;
  const lastClose = series.kospi.find((bar) => bar.d === last)!.c;
  assert.equal(morning.today.forecast?.kospi.dir, lastClose > prevClose ? 'up' : 'down');
  // 표를 던지는 지표 11개와 참고 지표 4개, 표의 수, 지표마다의 지난 성적이 실린다
  const kospi = morning.today.forecast!.kospi;
  assert.equal(kospi.indicators.length, 11);
  assert.deepEqual(kospi.refs.map((ref) => ref.id), ['oil', 'dxy', 'tnx', 'gold']);
  assert.equal(kospi.votes!.up + kospi.votes!.down, 10);
  assert.equal(kospi.indicators.filter((indicator) => indicator.vote === kospi.dir).length, 10);
  assert.equal(kospi.indicators.find((indicator) => indicator.id === 'vix')?.vote, null);
  assert.ok(kospi.indicators.find((indicator) => indicator.id === 'spx')!.stat!.n > 0);
  assert.ok(morning.today.backtest.levels?.sunny);
  const parsed = parseData(JSON.parse(JSON.stringify(morning.today)))!;
  assert.deepEqual(parsed.forecast?.kospi.votes, kospi.votes);
  assert.equal(parsed.forecast?.kospi.indicators[0].vote, kospi.indicators[0].vote);

  const again = step({ series, history: morning.history, nowMs: kstTimeMs(last, 8, 30), holidays: NONE });
  assert.deepEqual(again.history.forecasts[last], morning.history.forecasts[last]);

  // 장중에는 결과가 없다
  const midday = step({ series, history: again.history, nowMs: kstTimeMs(last, 13, 0), holidays: NONE });
  assert.equal(midday.today.results.length, 0);

  const evening = step({ series, history: midday.history, nowMs: kstTimeMs(last, 16, 30), holidays: NONE });
  assert.equal(evening.today.results.length, 1);
  assert.equal(evening.today.results[0].date, last);
  assert.deepEqual(evening.today.record, { since: last, n: 1, hit: 1 });
  assert.equal(evening.today.forecast?.targetDate, last);
  assert.deepEqual(evening.history.forecasts[last], morning.history.forecasts[last]);
  assert.ok(evening.today.results[0].items.samsung);
  // 결과가 붙으면 다음 장으로 넘어간다
  assert.equal(evening.today.next?.targetDate, nextTradingDay(last, NONE));
  assert.ok(parseData(JSON.parse(JSON.stringify(evening.today))));
});

test('데이터 만들기: 예보를 못 낸 날도 결과는 싣는다(미리 찍은 것을 정산해야 한다)', () => {
  const series = fakeSeries();
  const last = series.kospi[series.kospi.length - 1].d;
  const prev = series.kospi[series.kospi.length - 2].d;
  // 전날 저녁에 처음 돌았고(다음 장 = last), 아침 실행이 모두 빠졌다
  const night = step({ series, history: EMPTY_HISTORY, nowMs: kstTimeMs(prev, 20, 0), holidays: NONE });
  assert.equal(night.today.next?.targetDate, last);
  assert.equal(night.today.forecast, null);
  const evening = step({ series, history: night.history, nowMs: kstTimeMs(last, 16, 30), holidays: NONE });
  assert.equal(evening.today.forecast, null);
  assert.equal(evening.today.results.length, 1);
  assert.equal(evening.today.results[0].date, last);
  assert.equal(evening.today.results[0].forecastDir, null);
  assert.deepEqual(evening.today.record, { since: null, n: 0, hit: 0 });
});

test('데이터 만들기: 주말에는 토요일 아침에 월요일 예보가 나온다', () => {
  const series = fakeSeries();
  const friday = '2026-12-04';
  const monday = '2026-12-07';
  assert.ok(series.kospi.some((bar) => bar.d === friday));
  const fridayNight = step({ series, history: EMPTY_HISTORY, nowMs: kstTimeMs(friday, 20, 0), holidays: NONE });
  assert.equal(fridayNight.today.next?.targetDate, monday);
  assert.equal(fridayNight.today.forecast, null);
  const saturday = step({ series, history: fridayNight.history, nowMs: kstTimeMs('2026-12-05', 6, 40), holidays: NONE });
  assert.equal(saturday.today.forecast?.targetDate, monday);
  const mondayMorning = step({ series, history: saturday.history, nowMs: kstTimeMs(monday, 6, 40), holidays: NONE });
  assert.deepEqual(mondayMorning.history.forecasts[monday], saturday.history.forecasts[monday]);
});

test('데이터 만들기: 개장 뒤에 처음 돌리면 그날 예보는 만들지 않는다', () => {
  const series = fakeSeries();
  const last = series.kospi[series.kospi.length - 1].d;
  const late = step({ series, history: EMPTY_HISTORY, nowMs: kstTimeMs(last, 9, 30), holidays: NONE });
  assert.equal(late.today.forecast, null);
});

test('데이터 만들기: 예보를 냈는데 장이 서지 않으면 무효가 되고 다음 거래일로 넘어간다', () => {
  const series = fakeSeries();
  const last = series.kospi[series.kospi.length - 1].d;
  const holiday = nextTradingDay(last, NONE); // 휴장 목록에 없는 휴장일
  const morning = step({ series, history: EMPTY_HISTORY, nowMs: kstTimeMs(holiday, 6, 40), holidays: NONE });
  assert.equal(morning.today.forecast?.targetDate, holiday);
  const night = step({ series, history: morning.history, nowMs: kstTimeMs(holiday, 18, 0), holidays: NONE });
  assert.deepEqual(night.history.voids, [holiday]);
  assert.deepEqual(night.today.results, [{ date: holiday, void: true, items: {}, forecastDir: null }]);
  assert.deepEqual(night.today.record, { since: holiday, n: 0, hit: 0 });
  const next = nextTradingDay(holiday, NONE);
  assert.equal(night.today.next?.targetDate, next);
  const nextMorning = step({ series, history: night.history, nowMs: kstTimeMs(next, 6, 40), holidays: NONE });
  assert.equal(nextMorning.today.forecast?.targetDate, next);
});

test('데이터 만들기: 예보 없이 지나간 휴장일도 건너뛰고, 봉이 늦게 들어오면 되살린다', () => {
  const series = fakeSeries();
  const last = series.kospi[series.kospi.length - 1].d;
  const prev = series.kospi[series.kospi.length - 2].d;
  const withoutLast: Series = { ...series, kospi: series.kospi.slice(0, -1), stocks: series.stocks.map((stock) => ({ ...stock, bars: stock.bars.slice(0, -1) })) };
  // last 날의 봉이 18시까지 안 들어왔다: 휴장으로 보고 다음 날로 넘어간다
  const night = step({ series: withoutLast, history: EMPTY_HISTORY, nowMs: kstTimeMs(last, 18, 5), holidays: NONE });
  assert.deepEqual(night.history.voids, [last]);
  assert.equal(night.today.next?.targetDate, nextTradingDay(last, NONE));
  // 다음 실행에서 그날 봉이 들어와 있으면 무효를 푼다
  const fixed = step({ series, history: { ...night.history, since: prev }, nowMs: kstTimeMs(last, 19, 0), holidays: NONE });
  assert.deepEqual(fixed.history.voids, []);
  assert.equal(fixed.today.results.at(-1)?.date, last);
  assert.equal(fixed.today.results.at(-1)?.void, false);
});

test('일봉 합치기: 빠진 날을 채우고, 겹치는 날은 믿는 쪽 값을 쓴다', () => {
  // 야후가 2026-12-22 코스피 종가를 비워서 준 실제 경우
  const yahoo = bars([['2026-12-21', 5290.33984375], ['2026-12-23', 5223.43994140625]]);
  const naver = bars([['2026-12-21', 5290.34], ['2026-12-22', 5173.41], ['2026-12-23', 5223.44]]);
  const merged = mergeDays(yahoo, naver);
  assert.deepEqual(merged, naver);
  assert.ok(Math.abs(resultOn(merged, '2026-12-22')!.ret - -0.0221) < 1e-4);
  assert.equal(resultOn(merged, '2026-12-23')!.dir, 'up');
  // 네이버에 없는 오래된 날은 그대로 둔다
  assert.equal(mergeDays(bars([['2020-01-02', 2175]]), naver).length, 4);
});
