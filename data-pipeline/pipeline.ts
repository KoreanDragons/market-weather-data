/**
 * 받아 온 일봉과 지난 예보 기록으로 오늘의 데이터 파일을 만든다. 네트워크와 파일을 모른다.
 * 아침에 돌리면 예보가 생기고, 장 마감 뒤에 돌리면 결과가 붙는다. 몇 번을 돌려도 한 번 쓴 예보는 바뀌지 않는다.
 * 다음에 열릴 장(next)은 예보가 없어도 늘 싣는다. 앱은 그것으로 장이 끝난 직후부터 다음 장을 미리 찍게 한다.
 */
import { backtestKospi, bundleFor, canForecast, finalBars, krBarFinalMs, nextTradingDay, overnightRet, pairStats, resultOn, roundRet, usBarFinalMs } from './calc.ts';
import type { Bar, UsSeries } from './calc.ts';
import { KOSPI_ID } from '../src/lib/data.ts';
import type { DayData, DayResult, Forecast, StockItem } from '../src/lib/data.ts';
import { bucketOf, INDICATORS, kospiCall, voteOf } from '../src/lib/forecast.ts';
import type { VoterKey } from '../src/lib/forecast.ts';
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
  stocks: readonly StockSeries[];
}

export interface History {
  v: 1;
  /** 대상 날짜 → 그날 아침에 낸 예보. 한 번 쓰면 고치지 않는다 */
  forecasts: Record<Day, Forecast>;
  /** 장이 서지 않은 날(휴장 목록에 없던 휴장) */
  voids: Day[];
  /** 결과를 싣기 시작한 날. 이날부터는 예보를 못 낸 날도 결과를 싣는다(미리 찍은 것을 정산해야 한다) */
  since?: Day;
}

export const EMPTY_HISTORY: History = { v: 1, forecasts: {}, voids: [] };

/** 봉이 없는 날을 휴장으로 넘기는 최대 횟수. 이보다 많으면 시세가 끊긴 것으로 보고 멈춘다 */
const MAX_SKIPPED_DAYS = 10;

/** 데이터 파일에 싣는 결과의 최대 날 수 */
export const RESULT_WINDOW = 60;

function finalSeries(series: Series, nowMs: number): Series {
  const us = (bars: readonly Bar[]) => finalBars(bars, nowMs, usBarFinalMs);
  const kr = (bars: readonly Bar[]) => finalBars(bars, nowMs, krBarFinalMs);
  return {
    kospi: kr(series.kospi),
    us: Object.fromEntries(INDICATORS.map((def) => [def.id, us(series.us[def.id] ?? [])])) as UsSeries,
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
  // 무효로 적어 둔 날이라도 나중에 그날 봉이 들어오면 되살린다(시세가 늦게 잡힌 날)
  const voids = new Set(input.history.voids.filter((date) => !kospiDays.has(date)));

  // 예보를 냈는데 장이 서지 않은 날: 그날 봉이 없고, 더 뒤의 봉이 있거나 그날 18시가 지났다
  for (const date of Object.keys(forecasts)) {
    if (kospiDays.has(date) || voids.has(date)) continue;
    if (date < lastK || nowMs >= kstTimeMs(date, 18)) voids.add(date);
  }

  const backtest = backtestKospi(kospi, series.us);

  // 다음에 열릴 장. 장이 섰어야 할 날인데 18시가 지나도록 봉이 없으면 휴장으로 보고 그다음 날로 넘어간다
  const closed = new Set<Day>([...holidays, ...voids]);
  let target = nextTradingDay(lastK, closed);
  for (let skipped = 0; nowMs >= kstTimeMs(target, 18); skipped += 1) {
    if (skipped >= MAX_SKIPPED_DAYS) throw new Error('코스피 일봉이 너무 오래됐다');
    voids.add(target);
    closed.add(target);
    target = nextTradingDay(target, closed);
  }
  const firstForecast = Object.keys(forecasts).sort()[0];
  const since = input.history.since ?? firstForecast ?? target;

  // 그 장의 예보. 이미 있으면 건드리지 않는다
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
        // 표를 던지는 지표. 예전 판의 앱도 읽을 수 있게 12개를 넘기지 않는다
        indicators: INDICATORS.filter((def) => def.voter).map((def) => ({
          id: def.id,
          name: def.name,
          ret: roundRet(bundle[def.id]),
          vote: voteOf(def, bundle[def.id]),
          stat: backtest.voters[def.id as VoterKey],
        })),
        refs: INDICATORS.filter((def) => !def.voter).map((def) => ({ id: def.id, name: def.name, ret: roundRet(bundle[def.id]), vote: null, stat: null })),
        votes: call.votes,
        flags: call.flags,
        riskScore: call.riskScore,
        riskMode: call.riskMode,
        levelStat,
      },
      items,
    };
  }

  // 결과와 누적 성적. 예보를 못 낸 날도 결과는 싣는다(forecastDir 가 null)
  const dates = Object.keys(forecasts).sort();
  const resultDates = [...new Set([...kospi.filter((bar) => bar.d >= since).map((bar) => bar.d), ...voids])].sort();
  const results: DayResult[] = [];
  let n = 0;
  let hit = 0;
  for (const date of resultDates) {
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
    const forecastDir = forecasts[date]?.kospi.dir ?? null;
    results.push({ date, void: false, items, forecastDir });
    if (forecastDir && kospiResult.dir !== 'flat') {
      n += 1;
      hit += forecastDir === kospiResult.dir ? 1 : 0;
    }
  }

  const live = dates.filter((date) => !voids.has(date));
  const latest = live.length > 0 ? forecasts[live[live.length - 1]] : null;

  return {
    history: { v: 1, forecasts, voids: [...voids].sort(), since },
    today: {
      v: 1,
      sample: input.sample === true,
      generatedAt: new Date(nowMs).toISOString(),
      forecast: latest,
      next: { targetDate: target, items: series.stocks.map((stock) => ({ id: stock.id, name: stock.name, pairName: stock.pairName })) },
      results: results.slice(-RESULT_WINDOW),
      record: { since: dates[0] ?? null, n, hit },
      backtest: {
        n: backtest.n,
        hit: backtest.hit,
        baseUp: backtest.baseUp,
        levels: { sunny: backtest.byLevel.sunny, partly: backtest.byLevel.partly, cloudy: backtest.byLevel.cloudy, rain: backtest.byLevel.rain, storm: backtest.byLevel.storm },
      },
    },
  };
}
