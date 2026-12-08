/**
 * 받아 온 일봉과 지난 예보 기록으로 오늘의 데이터 파일을 만든다. 네트워크와 파일을 모른다.
 * 아침에 돌리면 예보가 생기고, 장 마감 뒤에 돌리면 결과가 붙는다. 몇 번을 돌려도 한 번 쓴 예보는 바뀌지 않는다.
 */
import { backtestKospi, bundleFor, canForecast, finalBars, krBarFinalMs, nextTradingDay, overnightRet, pairStats, resultOn, roundRet, usBarFinalMs } from './calc.ts';
import type { Bar, UsSeries } from './calc.ts';
import { KOSPI_ID } from '../src/lib/data.ts';
import type { DayData, DayResult, Forecast, StockItem } from '../src/lib/data.ts';
import { bucketOf, kospiCall } from '../src/lib/forecast.ts';
import { kstTimeMs } from '../src/lib/kst.ts';
import type { Day } from '../src/lib/kst.ts';

export interface StockSeries {
  id: string;
  name: string;
  pairName: string;
  bars: readonly Bar[];
  pair: readonly Bar[];
}

export interface Series {
  kospi: readonly Bar[];
  us: UsSeries;
  nasdaq: readonly Bar[];
  stocks: readonly StockSeries[];
}

export interface History {
  v: 1;
  /** 대상 날짜 → 그날 아침에 낸 예보. 한 번 쓰면 고치지 않는다 */
  forecasts: Record<Day, Forecast>;
  /** 예보를 냈지만 장이 서지 않은 날 */
  voids: Day[];
}

export const EMPTY_HISTORY: History = { v: 1, forecasts: {}, voids: [] };

/** 데이터 파일에 싣는 결과의 최대 날 수 */
export const RESULT_WINDOW = 60;

const INDICATOR_NAMES = {
  ewy: '미국 상장 한국 ETF',
  semi: '필라델피아 반도체',
  nasdaq: '나스닥',
  vix: '변동성 지수(VIX)',
  oil: '유가(WTI)',
  dxy: '달러 지수',
} as const;

function finalSeries(series: Series, nowMs: number): Series {
  const us = (bars: readonly Bar[]) => finalBars(bars, nowMs, usBarFinalMs);
  const kr = (bars: readonly Bar[]) => finalBars(bars, nowMs, krBarFinalMs);
  return {
    kospi: kr(series.kospi),
    us: { ewy: us(series.us.ewy), oil: us(series.us.oil), vix: us(series.us.vix), dxy: us(series.us.dxy), semi: us(series.us.semi) },
    nasdaq: us(series.nasdaq),
    stocks: series.stocks.map((stock) => ({ ...stock, bars: kr(stock.bars), pair: us(stock.pair) })),
  };
}

export interface StepInput {
  series: Series;
  history: History;
  nowMs: number;
  holidays: ReadonlySet<Day>;
  sample?: boolean;
}

export function step(input: StepInput): { history: History; today: DayData } {
  const { nowMs, holidays } = input;
  const series = finalSeries(input.series, nowMs);
  const kospi = series.kospi;
  if (kospi.length < 2) throw new Error('코스피 일봉이 모자란다');
  const lastK = kospi[kospi.length - 1].d;
  const kospiDays = new Set(kospi.map((bar) => bar.d));

  const forecasts = { ...input.history.forecasts };
  const voids = new Set(input.history.voids);

  // 예보를 냈는데 장이 서지 않은 날: 그날 봉이 없고, 더 뒤의 봉이 있거나 그날 18시가 지났다
  for (const date of Object.keys(forecasts)) {
    if (kospiDays.has(date) || voids.has(date)) continue;
    if (date < lastK || nowMs >= kstTimeMs(date, 18)) voids.add(date);
  }

  const backtest = backtestKospi(kospi, series.us);

  // 다음 거래일의 예보. 이미 있으면 건드리지 않는다
  const closed = new Set<Day>([...holidays, ...voids]);
  const target = nextTradingDay(lastK, closed);
  if (!forecasts[target] && canForecast(target, nowMs)) {
    const bundle = bundleFor(series.us, lastK, target);
    const call = kospiCall(bundle);
    const levelStat = call.level === 'none' ? null : backtest.byLevel[call.level];
    const items: StockItem[] = series.stocks.map((stock) => {
      const pairRet = overnightRet(stock.pair, lastK, target);
      const bucket = bucketOf(pairRet);
      const stat = bucket === null ? null : { bucket, ...pairStats(stock.bars, stock.pair)[bucket] };
      return { id: stock.id, name: stock.name, pairName: stock.pairName, pairRet: roundRet(pairRet), stat };
    });
    forecasts[target] = {
      targetDate: target,
      madeAt: new Date(nowMs).toISOString(),
      kospi: {
        dir: call.dir,
        level: call.level,
        indicators: [
          { id: 'ewy', name: INDICATOR_NAMES.ewy, ret: roundRet(bundle.ewy) },
          { id: 'semi', name: INDICATOR_NAMES.semi, ret: roundRet(bundle.semi) },
          { id: 'nasdaq', name: INDICATOR_NAMES.nasdaq, ret: roundRet(overnightRet(series.nasdaq, lastK, target)) },
          { id: 'vix', name: INDICATOR_NAMES.vix, ret: roundRet(bundle.vix) },
          { id: 'oil', name: INDICATOR_NAMES.oil, ret: roundRet(bundle.oil) },
          { id: 'dxy', name: INDICATOR_NAMES.dxy, ret: roundRet(bundle.dxy) },
        ],
        flags: call.flags,
        riskScore: call.riskScore,
        riskMode: call.riskMode,
        levelStat,
      },
      items,
    };
  }

  // 결과와 누적 성적
  const dates = Object.keys(forecasts).sort();
  const results: DayResult[] = [];
  let n = 0;
  let hit = 0;
  for (const date of dates) {
    if (voids.has(date)) {
      results.push({ date, void: true, items: {}, forecastDir: null });
      continue;
    }
    const kospiResult = resultOn(kospi, date);
    if (!kospiResult) continue; // 아직 결과가 없다
    const items: DayResult['items'] = { [KOSPI_ID]: kospiResult };
    for (const stock of series.stocks) {
      const result = resultOn(stock.bars, date);
      if (result) items[stock.id] = result;
    }
    const forecastDir = forecasts[date].kospi.dir;
    results.push({ date, void: false, items, forecastDir });
    if (forecastDir && kospiResult.dir !== 'flat') {
      n += 1;
      hit += forecastDir === kospiResult.dir ? 1 : 0;
    }
  }

  const live = dates.filter((date) => !voids.has(date));
  const latest = live.length > 0 ? forecasts[live[live.length - 1]] : null;

  return {
    history: { v: 1, forecasts, voids: [...voids].sort() },
    today: {
      v: 1,
      sample: input.sample === true,
      generatedAt: new Date(nowMs).toISOString(),
      forecast: latest,
      results: results.slice(-RESULT_WINDOW),
      record: { since: dates[0] ?? null, n, hit },
      backtest: { n: backtest.n, hit: backtest.hit, baseUp: backtest.baseUp },
    },
  };
}
