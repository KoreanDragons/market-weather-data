/**
 * 종목 데이터 파일(stocks.json, s/<코드>.json)을 만드는 계산. 네트워크와 파일을 모르는 순수 함수만 둔다
 * (테스트는 tests/stocks-calc.test.ts).
 */
import { bucketOf } from '../src/lib/forecast.ts';
import { addDays, lastWeekdayOnOrBefore } from '../src/lib/kst.ts';
import type { Day } from '../src/lib/kst.ts';
import type { Flow, Market, PairInfo, StockDetail, StockRow } from '../src/lib/stocks.ts';
import { closeAsOf, nextTradingDay, overnightRet, usBarFinalMs } from './calc.ts';
import type { Bar } from './calc.ts';
import type { Disclosure, Financials } from './dart-calc.ts';

/**
 * 종목마다 견줘 볼 미국 지표 후보. 종목마다 최근 2년 동안 "간밤 등락"과 "다음 날 종목 등락"이
 * 가장 같이 움직인 것 하나를 고른다. 한국 ETF(EWY)는 한국 종목 전체를 따라가서 모든 종목의 짝이 되므로 넣지 않는다.
 */
export const PAIRS: ReadonlyArray<{ id: string; name: string; symbol: string }> = [
  { id: 'semi', name: '필라델피아 반도체', symbol: '^SOX' },
  { id: 'mu', name: '마이크론', symbol: 'MU' },
  { id: 'nvda', name: '엔비디아', symbol: 'NVDA' },
  { id: 'ndq', name: '나스닥', symbol: '^IXIC' },
  { id: 'spx', name: 'S&P 500', symbol: '^GSPC' },
  { id: 'fin', name: '미국 금융주', symbol: 'XLF' },
  { id: 'tsla', name: '테슬라', symbol: 'TSLA' },
  { id: 'lit', name: '2차전지·리튬 ETF', symbol: 'LIT' },
  { id: 'energy', name: '미국 에너지주', symbol: 'XLE' },
  { id: 'health', name: '미국 헬스케어주', symbol: 'XLV' },
  { id: 'bio', name: '미국 바이오주', symbol: 'IBB' },
  { id: 'indu', name: '미국 산업재주', symbol: 'XLI' },
  { id: 'cons', name: '미국 소비재주', symbol: 'XLY' },
  { id: 'mat', name: '미국 소재주', symbol: 'XLB' },
  { id: 'comm', name: '미국 통신·미디어주', symbol: 'XLC' },
  { id: 'defense', name: '미국 방산주', symbol: 'ITA' },
];

/** 짝을 고를 때 보는 최근 거래일 수(약 2년) */
export const PAIR_WINDOW = 500;
/** 통계를 세는 기간(년). 야후에서 5년 치를 받는다 */
export const STAT_YEARS = 5;
/** 차트에 싣는 최근 거래일 수(약 1년) */
export const CHART_DAYS = 250;

export interface DayMove {
  d: Day;
  /** 그날 종목 등락(직전 거래일 종가 대비) */
  kr: number;
  /** 직전 거래일 장 마감 뒤 ~ 그날 개장 전 미국장의 등락 */
  us: number | null;
}

/** 종목의 하루하루 등락과 그 전날 밤 미국 지표 등락을 짝지어 둔다 */
export function dayMoves(kr: readonly Bar[], us: readonly Bar[]): DayMove[] {
  const moves: DayMove[] = [];
  for (let i = 1; i < kr.length; i += 1) {
    const prev = kr[i - 1];
    const cur = kr[i];
    moves.push({ d: cur.d, kr: cur.c / prev.c - 1, us: overnightRet(us, prev.d, cur.d) });
  }
  return moves;
}

/** 두 수열의 상관계수. 길이가 짧거나 한쪽이 변하지 않으면 null */
export function correlation(xs: readonly number[], ys: readonly number[]): number | null {
  const n = Math.min(xs.length, ys.length);
  if (n < 30) return null;
  let sx = 0;
  let sy = 0;
  for (let i = 0; i < n; i += 1) {
    sx += xs[i];
    sy += ys[i];
  }
  const mx = sx / n;
  const my = sy / n;
  let cov = 0;
  let vx = 0;
  let vy = 0;
  for (let i = 0; i < n; i += 1) {
    const dx = xs[i] - mx;
    const dy = ys[i] - my;
    cov += dx * dy;
    vx += dx * dx;
    vy += dy * dy;
  }
  if (vx === 0 || vy === 0) return null;
  return cov / Math.sqrt(vx * vy);
}

/** 최근 window 거래일에서 미국장이 움직인 날만 골라 상관계수를 잰다 */
export function pairCorrelation(moves: readonly DayMove[], window = PAIR_WINDOW): number | null {
  const recent = moves.slice(-window).filter((move) => move.us !== null && move.us !== 0);
  if (recent.length < 200) return null;
  return correlation(
    recent.map((move) => move.us as number),
    recent.map((move) => move.kr),
  );
}

/** 후보 가운데 상관계수가 가장 큰 짝. 잴 수 있는 것이 없으면 null */
export function choosePair(kr: readonly Bar[], usById: Readonly<Record<string, readonly Bar[]>>): string | null {
  let best: string | null = null;
  let bestCorr = -Infinity;
  for (const { id } of PAIRS) {
    const us = usById[id];
    if (!us || us.length === 0) continue;
    const corr = pairCorrelation(dayMoves(kr, us));
    if (corr !== null && corr > bestCorr) {
      best = id;
      bestCorr = corr;
    }
  }
  return best;
}

/** 짝 지표가 bucket 구간으로 움직인 다음 날 종목이 오른 날 수. since 날짜부터 센다 */
export function pairStat(moves: readonly DayMove[], bucket: number, since: Day): { n: number; up: number } {
  let n = 0;
  let up = 0;
  for (const move of moves) {
    if (move.d < since || bucketOf(move.us) !== bucket) continue;
    n += 1;
    if (move.kr > 0) up += 1;
  }
  return { n, up };
}

/**
 * 종가 날짜(asOf) 뒤 다음 한국 장까지의 간밤 미국장 등락. 그 미국장이 아직 끝나지 않았으면 null.
 * usDate 는 잰 마지막 미국 장의 날짜다.
 */
export function overnightAfter(
  us: readonly Bar[],
  asOf: Day,
  nowMs: number,
  holidays: ReadonlySet<Day>,
): { ret: number | null; usDate: Day | null } {
  const target = nextTradingDay(asOf, holidays);
  const lastSession = lastWeekdayOnOrBefore(addDays(target, -1));
  if (nowMs < usBarFinalMs(lastSession)) return { ret: null, usDate: null };
  const ret = overnightRet(us, asOf, target);
  return { ret, usDate: ret === null ? null : lastSession };
}

/** 네이버 증권 값 글자를 수로. '5.51배' '3.36%' '5,913원' '+89,985' '-5,389,092' → 수, 'N/A'·'-' → null */
export function naverNumber(text: unknown): number | null {
  if (typeof text === 'number') return Number.isFinite(text) ? text : null;
  if (typeof text !== 'string') return null;
  const cleaned = text.replace(/[,\s원배%주+]/g, '');
  if (!/^-?\d+(\.\d+)?$/.test(cleaned)) return null;
  const value = Number(cleaned);
  return Number.isFinite(value) ? value : null;
}

/** '20261214' → '2026-12-14' */
export function naverDay(text: unknown): Day | null {
  if (typeof text !== 'string' || !/^\d{8}$/.test(text)) return null;
  return `${text.slice(0, 4)}-${text.slice(4, 6)}-${text.slice(6, 8)}`;
}

/** 네이버 시가총액 순위 목록의 한 줄 */
export interface ListingRow {
  code: string;
  name: string;
  market: Market;
  price: number;
  /** 소수 */
  ret: number;
  /** 억 원 */
  cap: number;
  /** 그 시장 안 순위 */
  rank: number;
}

/** 네이버 시가총액 순위 응답의 종목 한 줄을 읽는다. 주식이 아니거나 값이 빠졌으면 null */
export function listingRow(raw: unknown, market: Market, rank: number): ListingRow | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const item = raw as Record<string, unknown>;
  if (item.stockEndType !== 'stock') return null;
  const code = item.itemCode;
  const name = item.stockName;
  if (typeof code !== 'string' || !/^[0-9A-Z]{6}$/.test(code) || typeof name !== 'string' || name.length === 0) return null;
  const price = naverNumber(item.closePrice);
  const ratio = naverNumber(item.fluctuationsRatio);
  const cap = naverNumber(item.marketValue);
  if (price === null || price <= 0 || ratio === null || cap === null || cap <= 0) return null;
  return { code, name: name.slice(0, 40), market, price, ret: Math.round(ratio * 100) / 10000, cap, rank };
}

/** 네이버 종목 통합 정보에서 쓸 값(가격 쪽). 재무·배당은 DART 에서 따로 계산한다 */
export interface Fundamentals {
  hi52: number | null;
  lo52: number | null;
  flows: Flow[];
}

export const NO_FUNDAMENTALS: Fundamentals = { hi52: null, lo52: null, flows: [] };

/** 네이버 종목 통합 정보(api/stock/<코드>/integration) 응답을 읽는다 */
export function fundamentalsOf(raw: unknown): Fundamentals {
  if (typeof raw !== 'object' || raw === null) return NO_FUNDAMENTALS;
  const json = raw as { totalInfos?: unknown; dealTrendInfos?: unknown };
  const infos = new Map<string, unknown>();
  if (Array.isArray(json.totalInfos)) {
    for (const info of json.totalInfos) {
      if (typeof info === 'object' && info !== null && typeof (info as { code?: unknown }).code === 'string') {
        infos.set((info as { code: string }).code, (info as { value?: unknown }).value);
      }
    }
  }
  const flows: Flow[] = [];
  if (Array.isArray(json.dealTrendInfos)) {
    for (const deal of json.dealTrendInfos.slice(0, 5)) {
      if (typeof deal !== 'object' || deal === null) continue;
      const row = deal as Record<string, unknown>;
      const d = naverDay(row.bizdate);
      const f = naverNumber(row.foreignerPureBuyQuant);
      const o = naverNumber(row.organPureBuyQuant);
      const i = naverNumber(row.individualPureBuyQuant);
      if (d && f !== null && o !== null && i !== null) flows.push({ d, f, o, i });
    }
  }
  return { hi52: naverNumber(infos.get('highPriceOf52Weeks')), lo52: naverNumber(infos.get('lowPriceOf52Weeks')), flows };
}

/** DART 에서 온 값 */
export interface DartInfo {
  /** 보통주 재무. 우선주는 null(PER·PBR 을 싣지 않는다) */
  fin: Financials | null;
  /** 이 종목(보통주 또는 우선주)의 주당 현금배당금(원) */
  dps: number | null;
  disc: readonly Disclosure[];
}

export const NO_DART: DartInfo = { fin: null, dps: null, disc: [] };

export interface StockInput {
  listing: ListingRow;
  asOf: Day;
  /** 확정된 한국 일봉(야후). 받지 못했으면 빈 목록 */
  bars: readonly Bar[];
  fundamentals: Fundamentals;
  dart: DartInfo;
  /** 짝 지표마다의 확정된 미국 일봉 */
  usById: Readonly<Record<string, readonly Bar[]>>;
  nowMs: number;
  holidays: ReadonlySet<Day>;
}

const round = (value: number, digits: number) => Math.round(value * 10 ** digits) / 10 ** digits;

/** 종목 하나의 상세와 목록 한 줄을 만든다 */
export function buildStock(input: StockInput): { row: StockRow; detail: StockDetail } {
  const { listing, asOf, bars, fundamentals, dart, usById, nowMs, holidays } = input;
  // 야후 일봉이 하루 늦으면 네이버 종가를 마지막 날로 붙인다. 같은 날이면 네이버 값으로 바꾼다
  const kr = bars.filter((bar) => bar.d <= asOf).slice();
  if (kr.length > 0 && kr[kr.length - 1].d === asOf) kr[kr.length - 1] = { d: asOf, c: listing.price };
  else if (kr.length > 0) kr.push({ d: asOf, c: listing.price });

  let pair: PairInfo | null = null;
  const pairId = kr.length > 300 ? choosePair(kr, usById) : null;
  if (pairId) {
    const def = PAIRS.find((item) => item.id === pairId)!;
    const us = usById[pairId];
    const moves = dayMoves(kr, us);
    const { ret } = overnightAfter(us, asOf, nowMs, holidays);
    const bucket = bucketOf(ret);
    const since = addDays(asOf, -365 * STAT_YEARS);
    const stat = bucket === null ? { n: 0, up: 0 } : pairStat(moves, bucket, since);
    pair = { id: pairId, name: def.name, ret: ret === null ? null : round(ret, 4), bucket, ...stat, years: STAT_YEARS };
  }

  // 시가총액(억 원)을 원으로 바꿔 DART 금액과 견준다. 적자·자본잠식이면 싣지 않는다
  const capWon = listing.cap * 1e8;
  const fin = dart.fin;
  const per = fin && fin.ni !== null && fin.ni > 0 ? round(capWon / fin.ni, 2) : null;
  const pbr = fin && fin.equity !== null && fin.equity > 0 ? round(capWon / fin.equity, 2) : null;
  const div = dart.dps !== null && dart.dps > 0 ? round((dart.dps / listing.price) * 100, 2) : dart.dps === 0 ? 0 : null;

  const yearAgo = kr.length > 0 ? closeAsOf(kr, addDays(asOf, -365)) : null;
  const y1 = yearAgo !== null && kr[0].d <= addDays(asOf, -365) ? round(listing.price / yearAgo - 1, 4) : null;

  const detail: StockDetail = {
    v: 1,
    c: listing.code,
    n: listing.name,
    m: listing.market,
    asOf,
    p: listing.price,
    r: listing.ret,
    cap: listing.cap,
    rank: listing.rank,
    hi52: fundamentals.hi52,
    lo52: fundamentals.lo52,
    per: per !== null && per < 10000 ? per : null,
    pbr: pbr !== null && pbr < 1000 ? pbr : null,
    div,
    basis: fin && (per !== null || pbr !== null) ? fin.basis : null,
    y1,
    chart: kr.slice(-CHART_DAYS).map((bar) => round(bar.c, 2)),
    flows: fundamentals.flows,
    disc: dart.disc.slice(0, 5).map(({ t, d }) => ({ t, d })),
    pair,
  };
  const row: StockRow = {
    c: listing.code,
    n: listing.name,
    m: listing.market,
    p: listing.price,
    r: listing.ret,
    cap: listing.cap,
    pair: pair?.id ?? null,
    pr: pair?.ret ?? null,
  };
  return { row, detail };
}

/** 네이버 일봉(siseJson.naver) 응답 글자 → 종가 일봉. 응답이 JSON 이 아니라(작은따옴표 머리줄) 줄마다 읽는다 */
export function siseBars(text: string): Bar[] {
  const out: Bar[] = [];
  for (const match of text.matchAll(/\["(\d{8})",\s*(-?[\d.]+),\s*(-?[\d.]+),\s*(-?[\d.]+),\s*(-?[\d.]+)/g)) {
    const d = naverDay(match[1]);
    const c = Number(match[5]);
    if (d && Number.isFinite(c) && c > 0) out.push({ d, c });
  }
  return out.sort((a, b) => (a.d < b.d ? -1 : a.d > b.d ? 1 : 0));
}

/** day 바로 전 한국 거래일 */
export function prevTradingDay(day: Day, holidays: ReadonlySet<Day>): Day {
  let d = lastWeekdayOnOrBefore(addDays(day, -1));
  while (holidays.has(d)) d = lastWeekdayOnOrBefore(addDays(d, -1));
  return d;
}

/** 쌓아 둔 일봉으로 오늘 종가를 이어 붙일 수 있는지. 전일 종가가 0.5% 넘게 다르면(액면분할·수정주가) 처음부터 다시 받는다 */
export function historyNeed(cached: readonly Bar[], asOf: Day, prevDay: Day, prevClose: number | null): 'ok' | 'gap' | 'full' {
  const before = cached.filter((bar) => bar.d < asOf);
  const last = before[before.length - 1];
  if (!last) return 'full';
  if (last.d < prevDay) return 'gap';
  if (prevClose !== null && prevClose > 0 && Math.abs(last.c / prevClose - 1) > 0.005) return 'full';
  return 'ok';
}

/** 두 일봉을 날짜로 합친다(같은 날은 뒤의 것). since 보다 앞은 버린다 */
export function mergeBars(a: readonly Bar[], b: readonly Bar[], since: Day): Bar[] {
  const byDay = new Map<Day, number>();
  for (const bar of [...a, ...b]) if (bar.d >= since) byDay.set(bar.d, bar.c);
  return [...byDay.entries()].sort((x, y) => (x[0] < y[0] ? -1 : 1)).map(([d, c]) => ({ d, c }));
}
