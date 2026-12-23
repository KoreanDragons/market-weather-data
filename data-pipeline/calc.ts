/**
 * 데이터 파일을 만드는 계산. 네트워크와 파일을 모르는 순수 함수만 둔다(테스트는 tests/calc.test.ts).
 * 예보 규칙은 앱과 같은 파일(src/lib/forecast.ts)을 쓴다.
 */
import { bucketOf, INDICATORS, kospiCall, outcomeOf, VOTERS, voteOf } from '../src/lib/forecast.ts';
import type { Dir, IndicatorKey, Level, Outcome, Overnight, VoterKey } from '../src/lib/forecast.ts';
import { addDays, isWeekend, kstTimeMs, lastWeekdayOnOrBefore, marketOpenMs } from '../src/lib/kst.ts';
import type { Day } from '../src/lib/kst.ts';

/** 일봉 하나. d 는 그 거래소의 현지 날짜, c 는 종가 */
export interface Bar {
  d: Day;
  c: number;
}

/** 그 날짜까지(포함)의 마지막 종가 */
export function closeAsOf(bars: readonly Bar[], day: Day): number | null {
  let lo = 0;
  let hi = bars.length - 1;
  let found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (bars[mid].d <= day) {
      found = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return found >= 0 ? bars[found].c : null;
}

/**
 * 간밤 등락: 직전 코스피 거래일(prev) 장 마감 뒤부터 대상 날짜(target) 개장 전까지 열린
 * 미국 정규장들의 누적 등락. 미국 날짜로는 prev 일 ~ target 전날의 세션이다.
 */
export function overnightRet(usBars: readonly Bar[], prev: Day, target: Day): number | null {
  const before = closeAsOf(usBars, addDays(prev, -1));
  const after = closeAsOf(usBars, addDays(target, -1));
  if (before === null || after === null || before <= 0) return null;
  return after / before - 1;
}

/** 미국 일봉이 확정되는 시각: 그날 21:15 UTC(겨울 정규장 마감 21:00 UTC 뒤) */
export function usBarFinalMs(day: Day): number {
  return kstTimeMs(day, 21, 15) + 9 * 60 * 60 * 1000;
}

/** 한국 일봉이 확정되는 시각: 그날 16:00 KST(마감 15:30 뒤) */
export function krBarFinalMs(day: Day): number {
  return kstTimeMs(day, 16);
}

/** 아직 끝나지 않은 날의 봉을 뺀다 */
export function finalBars(bars: readonly Bar[], nowMs: number, finalMs: (day: Day) => number): Bar[] {
  return bars.filter((bar) => finalMs(bar.d) <= nowMs);
}

/**
 * 두 곳에서 받은 일봉을 합친다. 같은 날이면 trusted 의 값을 쓴다.
 * 야후 ^KS11 이 장이 선 날의 종가를 비워서 줄 때가 있다(2026-12-22). 그날을 휴장으로 넘기면 채점이 틀리고 다음 날 등락도 이틀치가 된다.
 */
export function mergeDays(bars: readonly Bar[], trusted: readonly Bar[]): Bar[] {
  const byDay = new Map<Day, number>(bars.map((bar) => [bar.d, bar.c]));
  for (const bar of trusted) byDay.set(bar.d, bar.c);
  return [...byDay].map(([d, c]) => ({ d, c })).sort((a, b) => (a.d < b.d ? -1 : 1));
}

/** 시간봉(초 단위 시각과 종가) → 거래소 현지 날짜마다의 마지막 값 */
export function lastOfDay(timestamps: readonly number[], closes: ReadonlyArray<number | null | undefined>, offsetSec: number): Map<Day, number> {
  const out = new Map<Day, number>();
  timestamps.forEach((seconds, i) => {
    const close = closes[i];
    if (typeof close === 'number' && Number.isFinite(close) && close > 0) out.set(new Date((seconds + offsetSec) * 1000).toISOString().slice(0, 10), close);
  });
  return out;
}

/** 일봉에서 빈 날(holes)을 다른 곳의 값으로 채운다. 값이 없는 날은 그대로 둔다(장이 서지 않은 날) */
export function fillGaps(bars: readonly Bar[], holes: readonly Day[], values: ReadonlyMap<Day, number>): Bar[] {
  const found = holes.filter((d) => values.has(d)).map((d) => ({ d, c: values.get(d)! }));
  return mergeDays(found, bars);
}

/** 다음 거래일(주말과 휴장일을 건너뛴다) */
export function nextTradingDay(day: Day, holidays: ReadonlySet<Day>): Day {
  let next = addDays(day, 1);
  while (isWeekend(next) || holidays.has(next)) next = addDays(next, 1);
  return next;
}

/**
 * target 날짜의 예보를 지금 만들어도 되는가.
 * 개장(9시) 전이어야 하고, 개장 전 마지막 미국 세션(target 전날 이전의 마지막 평일)이 확정된 뒤여야 한다.
 * 평일 아침이면 06:15 KST 부터 09:00 KST 사이다.
 */
export function canForecast(target: Day, nowMs: number): boolean {
  if (nowMs >= marketOpenMs(target)) return false;
  return nowMs >= usBarFinalMs(lastWeekdayOnOrBefore(addDays(target, -1)));
}

/** 지표마다의 미국 일봉. 받지 못한 지표는 빈 목록이다(그 지표는 표를 던지지 않는다) */
export type UsSeries = Record<IndicatorKey, readonly Bar[]>;

export function bundleFor(us: UsSeries, prev: Day, target: Day): Overnight {
  const overnight = {} as Overnight;
  for (const def of INDICATORS) overnight[def.id] = overnightRet(us[def.id] ?? [], prev, target);
  return overnight;
}

export interface Backtest {
  n: number;
  hit: number;
  /** 같은 날들 가운데 코스피가 오른 날 */
  baseUp: number;
  byLevel: Record<Level, { n: number; hit: number }>;
  /** 표를 던지는 지표 하나하나의 성적: 표를 던진 n일 가운데 코스피가 그 표대로 간 hit일 */
  voters: Record<VoterKey, { n: number; hit: number }>;
}

/** 같은 예보 규칙을 지난 코스피 거래일 전부에 적용한 성적. 예보가 없는 날과 보합인 날은 뺀다 */
export function backtestKospi(kospi: readonly Bar[], us: UsSeries): Backtest {
  const byLevel: Backtest['byLevel'] = {
    sunny: { n: 0, hit: 0 },
    partly: { n: 0, hit: 0 },
    cloudy: { n: 0, hit: 0 },
    rain: { n: 0, hit: 0 },
    storm: { n: 0, hit: 0 },
    none: { n: 0, hit: 0 },
  };
  const voters = Object.fromEntries(VOTERS.map((def) => [def.id, { n: 0, hit: 0 }])) as Backtest['voters'];
  let n = 0;
  let hit = 0;
  let baseUp = 0;
  for (let i = 1; i < kospi.length; i += 1) {
    const overnight = bundleFor(us, kospi[i - 1].d, kospi[i].d);
    const call = kospiCall(overnight);
    const actual = outcomeOf(kospi[i - 1].c, kospi[i].c);
    if (actual === 'flat') continue;
    for (const def of VOTERS) {
      const vote = voteOf(def, overnight[def.id]);
      if (vote === null) continue;
      const tally = voters[def.id as VoterKey];
      tally.n += 1;
      tally.hit += vote === actual ? 1 : 0;
    }
    if (call.dir === null) continue;
    const right = call.dir === actual;
    n += 1;
    hit += right ? 1 : 0;
    baseUp += actual === 'up' ? 1 : 0;
    byLevel[call.level].n += 1;
    byLevel[call.level].hit += right ? 1 : 0;
  }
  return { n, hit, baseUp, byLevel, voters };
}

/** 종목 통계: 짝 지표의 간밤 등락 구간(6개)마다 그 다음 날 종목이 오른 날 수. 보합은 뺀다 */
export function pairStats(stock: readonly Bar[], pair: readonly Bar[]): Array<{ n: number; up: number }> {
  const stats = Array.from({ length: 6 }, () => ({ n: 0, up: 0 }));
  for (let i = 1; i < stock.length; i += 1) {
    const bucket = bucketOf(overnightRet(pair, stock[i - 1].d, stock[i].d));
    const actual = outcomeOf(stock[i - 1].c, stock[i].c);
    if (bucket === null || actual === 'flat') continue;
    stats[bucket].n += 1;
    stats[bucket].up += actual === 'up' ? 1 : 0;
  }
  return stats;
}

/** 그 날짜의 결과(직전 봉 대비). 그날 봉이 없으면 null */
export function resultOn(bars: readonly Bar[], day: Day): { dir: Outcome; ret: number } | null {
  const index = bars.findIndex((bar) => bar.d === day);
  if (index < 1) return null;
  const prev = bars[index - 1].c;
  const close = bars[index].c;
  if (prev <= 0) return null;
  return { dir: outcomeOf(prev, close), ret: Math.round((close / prev - 1) * 1e5) / 1e5 };
}

/** 등락을 소수 다섯째 자리까지만 남긴다(가격을 되짚을 수 없게, 파일도 작게) */
export function roundRet(ret: number | null): number | null {
  return ret === null || !Number.isFinite(ret) ? null : Math.round(ret * 1e5) / 1e5;
}

export { lastWeekdayOnOrBefore };
export type { Dir };
