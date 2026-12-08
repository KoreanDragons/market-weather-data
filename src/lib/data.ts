import { LEVELS } from './forecast.ts';
import type { Dir, Level, Outcome } from './forecast.ts';
import { isDay } from './kst.ts';
import type { Day } from './kst.ts';
import type { RiskMode } from './regime.ts';

/**
 * 데이터 파일(today.json)의 모양. data-pipeline/build.mjs 가 만들고 앱이 받는다.
 * 등락은 모두 소수다(0.012 = +1.2%). 가격 원본은 싣지 않는다.
 */
export const KOSPI_ID = 'kospi';

export interface Indicator {
  id: string;
  name: string;
  ret: number | null;
  /** 이 지표가 던진 표. 표가 없는 지표(참고용, 값 없음, 예전 형식)는 null */
  vote: Dir | null;
  /** 지난 10년 이 지표가 표를 던진 n일 가운데 코스피가 그 표대로 간 hit일 */
  stat: Tally | null;
}

export interface Tally {
  n: number;
  hit: number;
}

export interface KospiForecast {
  dir: Dir | null;
  level: Level;
  /** 표를 던지는 지표 */
  indicators: Indicator[];
  /** 표 없이 참고로 보여 주는 지표. 예전 형식에는 없다(빈 목록) */
  refs: Indicator[];
  /** 오름·내림 표의 수. 예전 형식(한국 ETF 하나로 정하던 때)에는 없다(null) */
  votes: { up: number; down: number } | null;
  flags: Array<{ id: string; label: string }>;
  riskScore: number;
  riskMode: RiskMode;
  /** 지난 10년 이 날씨였던 날의 예보 성적 */
  levelStat: Tally | null;
}

export interface StockItem {
  id: string;
  name: string;
  /** 간밤에 견줘 볼 해외 지표의 이름과 등락 */
  pairName: string;
  pairRet: number | null;
  /** 지난 10년 짝 지표가 같은 구간으로 움직인 다음 날: n일 가운데 up일 올랐다 */
  stat: { bucket: number; n: number; up: number } | null;
}

export interface Forecast {
  targetDate: Day;
  madeAt: string;
  kospi: KospiForecast;
  items: StockItem[];
}

export interface DayResult {
  date: Day;
  /** 장이 서지 않은 날(찍은 것은 버린다) */
  void: boolean;
  items: Record<string, { dir: Outcome; ret: number }>;
  /** 그날 코스피 예보의 방향. 예보를 올리지 못한 날은 null */
  forecastDir: Dir | null;
}

/** 찍을 수 있는 항목의 이름. 예보가 아직 없어도 찍을 수 있게 따로 싣는다 */
export interface ItemName {
  id: string;
  name: string;
  pairName: string;
}

/** 다음에 열릴(또는 지금 열려 있는) 장. 결과가 올라오면 그다음 거래일로 넘어간다 */
export interface NextDay {
  targetDate: Day;
  items: ItemName[];
}

export interface DayData {
  v: 1;
  /** 개발용 견본이면 true. 화면에 견본이라고 밝힌다 */
  sample: boolean;
  generatedAt: string;
  /** 가장 최근에 낸 예보. next 와 날짜가 같으면 그 장의 예보이고, 다르면 지난 장의 것이다 */
  forecast: Forecast | null;
  /** 예전 형식의 파일에는 없다(null) */
  next: NextDay | null;
  /** 날짜 오름차순 */
  results: DayResult[];
  /** 출시 뒤 코스피 예보의 누적 성적 */
  record: { since: Day | null; n: number; hit: number };
  /** 지난 10년에 같은 규칙을 적용한 성적. baseUp 은 그 기간에 코스피가 오른 날 수 */
  backtest: { n: number; hit: number; baseUp: number; levels: Partial<Record<Level, Tally>> | null };
}

const RISK_MODES: readonly string[] = ['normal', 'cautious', 'risk_off', 'panic'];

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0;
}

function isRet(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && Math.abs(value) < 5;
}

function isRetOrNull(value: unknown): value is number | null {
  return value === null || isRet(value);
}

function isName(value: unknown, max = 24): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= max;
}

function isId(value: unknown): value is string {
  return typeof value === 'string' && /^[a-z0-9_-]{1,24}$/.test(value);
}

function isDirOrNull(value: unknown): value is Dir | null {
  return value === null || value === 'up' || value === 'down';
}

function parseTally(value: unknown): Tally | null {
  if (!isObject(value) || !isCount(value.n) || !isCount(value.hit) || value.hit > value.n) return null;
  return { n: value.n, hit: value.hit };
}

function parseIndicators(value: unknown): Indicator[] | null {
  if (!Array.isArray(value) || value.length > 12) return null;
  const parsed: Indicator[] = [];
  for (const item of value) {
    if (!isObject(item) || !isId(item.id) || !isName(item.name) || !isRetOrNull(item.ret)) return null;
    const vote = item.vote === undefined ? null : item.vote;
    if (!isDirOrNull(vote)) return null;
    const stat = item.stat === null || item.stat === undefined ? null : parseTally(item.stat);
    if (item.stat !== null && item.stat !== undefined && !stat) return null;
    parsed.push({ id: item.id, name: item.name, ret: item.ret, vote, stat });
  }
  return parsed;
}

function parseKospi(value: unknown): KospiForecast | null {
  if (!isObject(value)) return null;
  const { dir, level, indicators, refs, votes, flags, riskScore, riskMode, levelStat } = value;
  if (!isDirOrNull(dir) || typeof level !== 'string' || !LEVELS.includes(level as Level)) return null;
  if ((dir === null) !== (level === 'none')) return null;
  if (!Array.isArray(flags) || flags.length > 12) return null;
  if (typeof riskScore !== 'number' || !Number.isFinite(riskScore)) return null;
  if (typeof riskMode !== 'string' || !RISK_MODES.includes(riskMode)) return null;
  const parsedIndicators = parseIndicators(indicators);
  const parsedRefs = refs === undefined ? [] : parseIndicators(refs);
  if (!parsedIndicators || !parsedRefs) return null;
  let parsedVotes: KospiForecast['votes'] = null;
  if (votes !== undefined && votes !== null) {
    if (!isObject(votes) || !isCount(votes.up) || !isCount(votes.down) || votes.up + votes.down > 12) return null;
    parsedVotes = { up: votes.up, down: votes.down };
  }
  const parsedFlags: Array<{ id: string; label: string }> = [];
  for (const item of flags) {
    if (!isObject(item) || !isId(item.id) || !isName(item.label)) return null;
    parsedFlags.push({ id: item.id, label: item.label });
  }
  const stat = levelStat === null || levelStat === undefined ? null : parseTally(levelStat);
  if (levelStat !== null && levelStat !== undefined && !stat) return null;
  return {
    dir,
    level: level as Level,
    indicators: parsedIndicators,
    refs: parsedRefs,
    votes: parsedVotes,
    flags: parsedFlags,
    riskScore,
    riskMode: riskMode as RiskMode,
    levelStat: stat,
  };
}

function parseStock(value: unknown): StockItem | null {
  if (!isObject(value)) return null;
  const { id, name, pairName, pairRet, stat } = value;
  if (!isId(id) || id === KOSPI_ID || !isName(name) || !isName(pairName) || !isRetOrNull(pairRet)) return null;
  let parsedStat: StockItem['stat'] = null;
  if (stat !== null && stat !== undefined) {
    if (!isObject(stat) || !isCount(stat.bucket) || stat.bucket > 5 || !isCount(stat.n) || !isCount(stat.up)) return null;
    if (stat.up > stat.n) return null;
    parsedStat = { bucket: stat.bucket, n: stat.n, up: stat.up };
  }
  return { id, name, pairName, pairRet, stat: parsedStat };
}

function parseForecast(value: unknown): Forecast | null {
  if (!isObject(value) || !isDay(value.targetDate) || typeof value.madeAt !== 'string') return null;
  const kospi = parseKospi(value.kospi);
  if (!kospi || !Array.isArray(value.items) || value.items.length > 12) return null;
  const items: StockItem[] = [];
  const seen = new Set<string>();
  for (const raw of value.items) {
    const item = parseStock(raw);
    if (!item || seen.has(item.id)) return null;
    seen.add(item.id);
    items.push(item);
  }
  return { targetDate: value.targetDate, madeAt: value.madeAt, kospi, items };
}

function parseNext(value: unknown): NextDay | null {
  if (!isObject(value) || !isDay(value.targetDate) || !Array.isArray(value.items) || value.items.length > 12) return null;
  const items: ItemName[] = [];
  const seen = new Set<string>();
  for (const raw of value.items) {
    if (!isObject(raw) || !isId(raw.id) || raw.id === KOSPI_ID || seen.has(raw.id) || !isName(raw.name) || !isName(raw.pairName)) return null;
    seen.add(raw.id);
    items.push({ id: raw.id, name: raw.name, pairName: raw.pairName });
  }
  return { targetDate: value.targetDate, items };
}

function parseResult(value: unknown): DayResult | null {
  if (!isObject(value) || !isDay(value.date) || !isObject(value.items) || !isDirOrNull(value.forecastDir)) return null;
  const items: DayResult['items'] = {};
  for (const [id, raw] of Object.entries(value.items)) {
    if (!isId(id) || !isObject(raw) || !isRet(raw.ret)) return null;
    if (raw.dir !== 'up' && raw.dir !== 'down' && raw.dir !== 'flat') return null;
    items[id] = { dir: raw.dir, ret: raw.ret };
  }
  return { date: value.date, void: value.void === true, items, forecastDir: value.forecastDir };
}

/** 받은 값을 검사한다. 하나라도 어긋나면 null(못 받은 것으로 친다) */
export function parseData(value: unknown): DayData | null {
  if (!isObject(value) || value.v !== 1 || typeof value.generatedAt !== 'string') return null;
  const forecast = value.forecast === null ? null : parseForecast(value.forecast);
  if (value.forecast !== null && !forecast) return null;
  const hasNext = value.next !== null && value.next !== undefined;
  const next = hasNext ? parseNext(value.next) : null;
  if (hasNext && !next) return null;
  if (!Array.isArray(value.results) || value.results.length > 400) return null;
  const results: DayResult[] = [];
  for (const raw of value.results) {
    const result = parseResult(raw);
    if (!result) return null;
    if (results.length > 0 && results[results.length - 1].date >= result.date) return null; // 오름차순, 중복 없음
    results.push(result);
  }
  const record = value.record;
  if (!isObject(record) || !(record.since === null || isDay(record.since))) return null;
  const recordTally = parseTally(record);
  const backtest = value.backtest;
  if (!recordTally || !isObject(backtest) || !isCount(backtest.baseUp)) return null;
  const backtestTally = parseTally(backtest);
  if (!backtestTally || backtest.baseUp > backtestTally.n) return null;
  let levels: DayData['backtest']['levels'] = null;
  if (backtest.levels !== undefined && backtest.levels !== null) {
    if (!isObject(backtest.levels)) return null;
    levels = {};
    for (const [level, raw] of Object.entries(backtest.levels)) {
      const tally = parseTally(raw);
      if (!LEVELS.includes(level as Level) || !tally) return null;
      levels[level as Level] = tally;
    }
  }
  return {
    v: 1,
    sample: value.sample === true,
    generatedAt: value.generatedAt,
    forecast,
    next,
    results,
    record: { since: record.since as Day | null, ...recordTally },
    backtest: { ...backtestTally, baseUp: backtest.baseUp, levels },
  };
}

export function resultOf(data: DayData, date: Day): DayResult | null {
  return data.results.find((result) => result.date === date) ?? null;
}

/** 가장 최근에 끝난 장의 결과(무효인 날은 건너뛴다) */
export function lastResult(data: DayData): DayResult | null {
  for (let i = data.results.length - 1; i >= 0; i -= 1) {
    if (!data.results[i].void && data.results[i].items[KOSPI_ID]) return data.results[i];
  }
  return null;
}
