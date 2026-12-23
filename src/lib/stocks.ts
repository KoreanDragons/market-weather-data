import { isDay } from './kst.ts';
import type { Day } from './kst.ts';
import { parseGroups, parseModel, parseMove } from './why.ts';
import type { Groups, MarketMove, WhyModel } from './why.ts';

/**
 * 종목 데이터 파일의 모양. data-pipeline/stocks.mjs 가 만들고 앱이 받는다.
 * - stocks.json: 검색과 첫 화면에 쓰는 코스피·코스닥 전 종목 목록(주식만, 시가총액 큰 순)
 * - s/<종목코드>.json: 종목 하나의 상세
 * 등락은 모두 소수다(0.012 = +1.2%). 가격은 원, 시가총액은 억 원.
 */
export type Market = 'KS' | 'KQ';

export interface StockRow {
  /** 종목코드(6자리. 2024년 뒤 상장 종목은 영문이 섞인다) */
  c: string;
  n: string;
  m: Market;
  /** 종가 */
  p: number;
  /** 직전 거래일보다 등락 */
  r: number;
  /** 시가총액(억 원) */
  cap: number;
  /** 짝 미국 지표 id(pairs 의 키). 고르지 못했으면 null */
  pair: string | null;
  /** 짝 지표의 간밤 등락. 아직 미국장이 끝나지 않았거나 값이 없으면 null */
  pr: number | null;
  /** 시장·업종을 따라가는 정도("왜 움직였나"). 없으면 null */
  w: WhyModel | null;
}

export interface StockList {
  v: 1;
  generatedAt: string;
  /** 종가의 날짜(가장 최근에 끝난 한국 장) */
  asOf: Day;
  /** 간밤 등락을 잰 마지막 미국 장의 날짜. 그 미국 장이 아직 끝나지 않았으면 null */
  usDate: Day | null;
  /** 짝 지표 id → 이름 */
  pairs: Record<string, string>;
  /** 업종 이름과 시가총액. 12/24 에 더했다. 없으면 null */
  groups: Groups | null;
  /** asOf 날의 업종별 등락과 오른·내린 종목 수. 없으면 null */
  move: MarketMove | null;
  /**
   * 짝 지표들의 간밤 등락. before: asOf 장이 열리기 전 밤, after: asOf 뒤 다음 장이 열리기 전 밤(아직이면 null).
   * 12/24 에 더했다. 없으면 null
   */
  us: { before: Record<string, number>; after: Record<string, number> | null } | null;
  /** 시가총액 큰 순 */
  list: StockRow[];
}

/** 하루의 투자자별 순매수 수량(주). 양수면 산 쪽이 많았다 */
export interface Flow {
  d: Day;
  /** 외국인 */
  f: number;
  /** 기관 */
  o: number;
  /** 개인 */
  i: number;
}

export interface PairInfo {
  id: string;
  name: string;
  /** 간밤 등락. 아직이면 null */
  ret: number | null;
  /** 간밤 등락이 속한 구간(forecast.ts 의 BUCKET_LABELS). 등락이 없거나 0%면 null */
  bucket: number | null;
  /** 지난 years 년 동안 짝 지표가 같은 구간으로 움직인 다음 날: n일 가운데 up일 올랐다 */
  n: number;
  up: number;
  years: number;
}

export interface StockDetail {
  v: 1;
  c: string;
  n: string;
  m: Market;
  asOf: Day;
  p: number;
  r: number;
  cap: number;
  /** 그 시장 안 시가총액 순위 */
  rank: number | null;
  hi52: number | null;
  lo52: number | null;
  per: number | null;
  pbr: number | null;
  /** 배당수익률(%) 3.36 = 3.36% */
  div: number | null;
  /** 1년 전 종가보다 등락 */
  y1: number | null;
  /** 최근 1년 종가(오래된 것부터) */
  chart: number[];
  /** 최근 거래일부터 거꾸로 */
  flows: Flow[];
  /** 최근 공시(DART), 최근 것부터 */
  disc: Notice[];
  pair: PairInfo | null;
  /** 그날 거래대금(억 원). 모르면 null */
  tv: number | null;
  /** 외국인 보유 비율(%) 45.64 = 45.64%. 모르면 null */
  fr: number | null;
  /** 주당순이익·주당순자산·주당배당금(원). 모르면 null */
  eps: number | null;
  bps: number | null;
  dps: number | null;
  /** 기간별 등락(소수): 1주·1달·3달·6달 전 종가보다. 그만큼 일봉이 없으면 null */
  rets: PeriodRets;
  /** 네이버 증권 종목 뉴스, 최근 것부터 */
  news: NewsItem[];
  /** 뉴스를 모은 시각(ISO). 모으지 못했으면 null */
  newsAt: string | null;
}

export interface PeriodRets {
  w1: number | null;
  m1: number | null;
  m3: number | null;
  m6: number | null;
}

export const NO_RETS: PeriodRets = { w1: null, m1: null, m3: null, m6: null };

/** 뉴스 하나 */
export interface NewsItem {
  /** 제목(네이버가 줄인 제목은 … 로 끝난다) */
  t: string;
  /** 언론사 */
  o: string;
  /** 쓴 시각(한국 시간) 'YYYY-MM-DDTHH:mm' */
  at: string;
  /** 네이버 뉴스 기사 번호 '<언론사 3자리>/<기사 10자리>' */
  u: string;
}

/** 기사 주소. 네이버 뉴스 모바일 */
export function newsUrl(item: NewsItem): string {
  return `https://n.news.naver.com/mnews/article/${item.u}`;
}

/** 공시 하나: 보고서 이름과 접수일 */
export interface Notice {
  t: string;
  d: Day;
}

export const MARKET_NAME: Record<Market, string> = { KS: '코스피', KQ: '코스닥' };

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isCode(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9A-Z]{6}$/.test(value);
}

function isName(value: unknown, max = 40): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= max;
}

function isMarket(value: unknown): value is Market {
  return value === 'KS' || value === 'KQ';
}

function isPositive(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

function isRet(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && Math.abs(value) < 50;
}

function isNumOrNull(value: unknown): value is number | null {
  return value === null || (typeof value === 'number' && Number.isFinite(value));
}

function isCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0;
}

function isPairId(value: unknown): value is string {
  return typeof value === 'string' && /^[a-z0-9]{1,12}$/.test(value);
}

function parseRow(value: unknown, pairs: Record<string, string>): StockRow | null {
  if (!isObject(value)) return null;
  const { c, n, m, p, r, cap, pair, pr } = value;
  if (!isCode(c) || !isName(n) || !isMarket(m) || !isPositive(p) || !isRet(r) || !isPositive(cap)) return null;
  if (pair !== null && !(isPairId(pair) && pairs[pair])) return null;
  if (pr !== null && !isRet(pr)) return null;
  return { c, n, m, p, r, cap, pair, pr, w: parseModel(value.w) };
}

function parseRets(value: unknown, pairs: Record<string, string>): Record<string, number> | null {
  if (!isObject(value)) return null;
  const out: Record<string, number> = {};
  for (const [id, ret] of Object.entries(value)) if (pairs[id] && isRet(ret)) out[id] = ret;
  return Object.keys(out).length > 0 ? out : null;
}

/** 받은 목록을 검사한다. 어긋난 줄은 빼고, 틀이 어긋나면 null */
export function parseStockList(value: unknown): StockList | null {
  if (!isObject(value) || value.v !== 1 || typeof value.generatedAt !== 'string' || !isDay(value.asOf)) return null;
  if (value.usDate !== null && !isDay(value.usDate)) return null;
  if (!isObject(value.pairs) || !Array.isArray(value.list) || value.list.length > 4000) return null;
  const pairs: Record<string, string> = {};
  for (const [id, name] of Object.entries(value.pairs)) {
    if (!isPairId(id) || !isName(name, 24)) return null;
    pairs[id] = name;
  }
  const list: StockRow[] = [];
  const seen = new Set<string>();
  for (const raw of value.list) {
    const row = parseRow(raw, pairs);
    if (!row || seen.has(row.c)) continue;
    seen.add(row.c);
    list.push(row);
  }
  if (list.length === 0) return null;
  const groups = parseGroups(value.groups);
  const move = groups ? parseMove(value.move) : null;
  const before = isObject(value.us) ? parseRets(value.us.before, pairs) : null;
  const us = before && isObject(value.us) ? { before, after: parseRets(value.us.after, pairs) } : null;
  return { v: 1, generatedAt: value.generatedAt, asOf: value.asOf, usDate: value.usDate, pairs, groups: move ? groups : null, move, us, list };
}

function parseFlow(value: unknown): Flow | null {
  if (!isObject(value) || !isDay(value.d)) return null;
  const { f, o, i } = value;
  if (![f, o, i].every((x) => typeof x === 'number' && Number.isFinite(x))) return null;
  return { d: value.d, f: f as number, o: o as number, i: i as number };
}

function parsePair(value: unknown): PairInfo | null {
  if (!isObject(value)) return null;
  const { id, name, ret, bucket, n, up, years } = value;
  if (!isPairId(id) || !isName(name, 24) || !(ret === null || isRet(ret))) return null;
  if (!(bucket === null || (isCount(bucket) && bucket <= 5))) return null;
  if (!isCount(n) || !isCount(up) || up > n || !isCount(years) || years < 1) return null;
  return { id, name, ret, bucket, n, up, years };
}

/** 받은 상세를 검사한다. 하나라도 어긋나면 null */
export function parseStockDetail(value: unknown): StockDetail | null {
  if (!isObject(value) || value.v !== 1) return null;
  const { c, n, m, asOf, p, r, cap, rank, hi52, lo52, per, pbr, div, y1, chart, flows, pair } = value;
  const disc = value.disc ?? [];
  if (!Array.isArray(disc) || disc.length > 10) return null;
  const parsedDisc: Notice[] = [];
  for (const raw of disc) {
    if (!isObject(raw) || !isName(raw.t, 80) || !isDay(raw.d)) return null;
    parsedDisc.push({ t: raw.t, d: raw.d });
  }
  if (!isCode(c) || !isName(n) || !isMarket(m) || !isDay(asOf) || !isPositive(p) || !isRet(r) || !isPositive(cap)) return null;
  if (!(rank === null || (isCount(rank) && rank > 0))) return null;
  if (![hi52, lo52, per, pbr, div].every(isNumOrNull)) return null;
  if (!(y1 === null || isRet(y1))) return null;
  if (!Array.isArray(chart) || chart.length > 400 || !chart.every(isPositive)) return null;
  if (!Array.isArray(flows) || flows.length > 20) return null;
  const parsedFlows: Flow[] = [];
  for (const raw of flows) {
    const flow = parseFlow(raw);
    if (!flow) return null;
    parsedFlows.push(flow);
  }
  const parsedPair = pair === null ? null : parsePair(pair);
  if (pair !== null && !parsedPair) return null;
  // 12/16 에 더한 값들. 그 전 파일에는 없으니 빠져 있으면 비운다
  const extra = { tv: value.tv ?? null, fr: value.fr ?? null, eps: value.eps ?? null, bps: value.bps ?? null, dps: value.dps ?? null };
  if (!Object.values(extra).every(isNumOrNull)) return null;
  const rawRets = value.rets ?? NO_RETS;
  if (!isObject(rawRets)) return null;
  const rets = { w1: rawRets.w1 ?? null, m1: rawRets.m1 ?? null, m3: rawRets.m3 ?? null, m6: rawRets.m6 ?? null };
  if (!Object.values(rets).every((x) => x === null || isRet(x))) return null;
  const news = value.news ?? [];
  if (!Array.isArray(news) || news.length > 10) return null;
  const parsedNews: NewsItem[] = [];
  for (const raw of news) {
    if (!isObject(raw) || !isName(raw.t, 100) || !isName(raw.o, 20)) return null;
    if (typeof raw.at !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(raw.at)) return null;
    if (typeof raw.u !== 'string' || !/^\d{3}\/\d{10}$/.test(raw.u)) return null;
    parsedNews.push({ t: raw.t, o: raw.o, at: raw.at, u: raw.u });
  }
  const newsAt = value.newsAt ?? null;
  if (!(newsAt === null || (typeof newsAt === 'string' && Number.isFinite(Date.parse(newsAt))))) return null;
  return {
    v: 1,
    c,
    n,
    m,
    asOf,
    p,
    r,
    cap,
    rank: rank as number | null,
    hi52: hi52 as number | null,
    lo52: lo52 as number | null,
    per: per as number | null,
    pbr: pbr as number | null,
    div: div as number | null,
    y1: y1 as number | null,
    chart: chart as number[],
    flows: parsedFlows,
    disc: parsedDisc,
    pair: parsedPair,
    tv: extra.tv as number | null,
    fr: extra.fr as number | null,
    eps: extra.eps as number | null,
    bps: extra.bps as number | null,
    dps: extra.dps as number | null,
    rets: rets as PeriodRets,
    news: parsedNews,
    newsAt: newsAt as string | null,
  };
}

// ---------- 찾기 ----------

const CHOSEONG = ['ㄱ', 'ㄲ', 'ㄴ', 'ㄷ', 'ㄸ', 'ㄹ', 'ㅁ', 'ㅂ', 'ㅃ', 'ㅅ', 'ㅆ', 'ㅇ', 'ㅈ', 'ㅉ', 'ㅊ', 'ㅋ', 'ㅌ', 'ㅍ', 'ㅎ'];

/** 한글 음절은 첫소리로 바꾸고 나머지 글자는 그대로 둔다. '삼성전자' → 'ㅅㅅㅈㅈ' */
export function choseongOf(text: string): string {
  let out = '';
  for (const ch of text) {
    const code = ch.charCodeAt(0);
    out += code >= 0xac00 && code <= 0xd7a3 ? CHOSEONG[Math.floor((code - 0xac00) / 588)] : ch;
  }
  return out;
}

function normalize(text: string): string {
  return text.replace(/\s+/g, '').toLowerCase();
}

/**
 * 이름·종목코드·초성으로 찾는다. 앞에서부터 맞는 것을 먼저, 그다음은 시가총액 큰 순.
 * 'ㅅㅅ' → 삼성전자·삼성SDI…, '하이닉' → SK하이닉스, '0059' → 삼성전자
 */
export function searchStocks(list: readonly StockRow[], query: string, limit = 30): StockRow[] {
  const q = normalize(query);
  if (q === '') return [];
  const initialsOnly = /^[ㄱ-ㅎ]+$/.test(q);
  const scored: Array<{ row: StockRow; score: number; index: number }> = [];
  list.forEach((row, index) => {
    const name = normalize(row.n);
    let score = -1;
    if (name.startsWith(q) || row.c.toLowerCase().startsWith(q)) score = 0;
    else if (name.includes(q)) score = 1;
    else if (initialsOnly) {
      const initials = choseongOf(name);
      if (initials.startsWith(q)) score = 2;
      else if (initials.includes(q)) score = 3;
    }
    if (score >= 0) scored.push({ row, score, index });
  });
  scored.sort((a, b) => a.score - b.score || a.index - b.index);
  return scored.slice(0, limit).map((item) => item.row);
}

// ---------- 말로 옮기기 ----------

/** '175,200원' */
export function priceText(price: number): string {
  return `${Math.round(price).toLocaleString('ko-KR')}원`;
}

/** 억 원 → '1,024조', '8,520억' */
export function capText(eok: number): string {
  if (eok >= 10000) {
    const jo = eok / 10000;
    return `${(jo >= 100 ? Math.round(jo) : Math.round(jo * 10) / 10).toLocaleString('ko-KR')}조`;
  }
  return `${Math.round(eok).toLocaleString('ko-KR')}억`;
}

/** 52주 최저~최고 사이 어디쯤인가(0~1). 값이 없거나 폭이 없으면 null */
export function rangePosition(price: number, lo: number | null, hi: number | null): number | null {
  if (lo === null || hi === null || !(hi > lo)) return null;
  return Math.min(1, Math.max(0, (price - lo) / (hi - lo)));
}

/** 최근 며칠 가운데 산 쪽이 많았던 날과 판 쪽이 많았던 날 */
export function flowDays(flows: readonly Flow[], who: 'f' | 'o' | 'i'): { buy: number; sell: number; n: number } {
  let buy = 0;
  let sell = 0;
  for (const flow of flows) {
    if (flow[who] > 0) buy += 1;
    else if (flow[who] < 0) sell += 1;
  }
  return { buy, sell, n: flows.length };
}

/** 뉴스 시각을 말로: 1시간 안 '방금', 하루 안 'N시간 전', 그 밖 '12/9' */
export function newsTimeText(at: string, nowMs: number): string {
  const ms = Date.parse(`${at}:00+09:00`);
  if (!Number.isFinite(ms)) return '';
  const hours = Math.floor((nowMs - ms) / 3600_000);
  if (hours < 1) return '방금';
  if (hours < 24) return `${hours}시간 전`;
  const [, m, d] = at.slice(0, 10).split('-').map(Number);
  return `${m}/${d}`;
}

/** 모은 시각을 말로: 오늘이면 '오후 9시', 아니면 '12/16 오후 9시' */
export function hourText(iso: string, nowMs: number): string {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return '';
  const at = new Date(ms + 9 * 3600_000);
  const hour = at.getUTCHours();
  const time = `${hour < 12 ? '오전' : '오후'} ${hour % 12 === 0 ? 12 : hour % 12}시`;
  const sameDay = at.toISOString().slice(0, 10) === new Date(nowMs + 9 * 3600_000).toISOString().slice(0, 10);
  return sameDay ? time : `${at.getUTCMonth() + 1}/${at.getUTCDate()} ${time}`;
}
