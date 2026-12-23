import type { Level } from './forecast.ts';
import { isDay } from './kst.ts';
import type { Day } from './kst.ts';

/**
 * "왜 움직였나": 종목의 하루 등락을 시장 몫·업종 몫·이 종목 몫으로 나눈다.
 * 주가로만 계산한다. 어떤 사건 때문인지는 말하지 않는다.
 *
 * - 시장: 업종들의 등락을 업종 시가총액의 제곱근으로 무게를 둔 평균(큰 업종 하나가 시장을 다 차지하지 않게)
 * - 업종: 같은 업종 종목들의 시가총액 가중 등락에서 이 종목을 뺀 것. 시장이 움직인 만큼은 뺀다
 * - 이 종목: 나머지
 * 종목마다 시장·업종을 얼마나 따라가는지(bm, bs, bg)는 데이터 작업(data-pipeline/why-calc.ts)이 최근 120거래일로 잰다.
 */

/** 업종 id → 이름과 시가총액(억 원) */
export type Groups = Record<string, { n: string; cap: number }>;

/** 하루(또는 지금)의 업종별 등락과 오른·내린 종목 수. 등락은 소수 */
export interface MarketMove {
  /** 어느 날의 값인가. 실시간 값이면 받은 쪽에서 오늘 날짜를 넣는다 */
  d: Day;
  g: Record<string, number>;
  up: number;
  down: number;
}

/** 종목이 시장·업종을 따라가는 정도 */
export interface WhyModel {
  /** 업종 id. 견줄 업종이 없으면 null */
  g: string | null;
  /** 시장이 1 움직일 때 이 종목 */
  bm: number;
  /** 시장이 1 움직일 때 이 업종(이 종목을 뺀) */
  bg: number;
  /** 업종이 시장과 따로 1 움직일 때 이 종목 */
  bs: number;
}

export interface Parts {
  market: number;
  group: number;
  own: number;
}

export type WhyKind = 'market' | 'group' | 'own' | 'mixed' | 'calm';

export interface Why {
  kind: WhyKind;
  up: boolean;
  /** 가장 큰 몫이 등락의 2/3 넘게 차지한다("우리 집만"이라고 말해도 되는가) */
  only: boolean;
  ret: number;
  parts: Parts;
  /** 업종 이름. 견줄 업종이 없으면 null */
  groupName: string | null;
  /** 이 종목을 뺀 업종의 등락 */
  groupRet: number | null;
}

/** 이보다 작게 움직인 날은 까닭을 가르지 않는다 */
export const CALM_RET = 0.01;
/** 가장 큰 몫이 등락의 절반이 안 되면 섞인 것으로 본다 */
const TOP_SHARE = 0.5;
const ONLY_SHARE = 2 / 3;
/** 이 종목이 업종 시가총액에서 차지하는 비율이 이보다 크면 업종과 견줄 수 없다 */
export const MAX_SELF_SHARE = 0.85;

/** 시장 등락. 값이 있는 업종만으로 잰다 */
export function marketRet(groups: Groups, g: Record<string, number>): number | null {
  let sum = 0;
  let weight = 0;
  for (const [id, ret] of Object.entries(g)) {
    const cap = groups[id]?.cap;
    if (!cap) continue;
    const w = Math.sqrt(cap);
    sum += w * ret;
    weight += w;
  }
  return weight > 0 ? sum / weight : null;
}

/** 이 종목을 뺀 업종 등락 */
export function groupRetWithout(groupRet: number, groupCap: number, ret: number, cap: number): number | null {
  if (!(groupCap > 0) || cap / groupCap > MAX_SELF_SHARE) return null;
  return (groupRet * groupCap - ret * cap) / (groupCap - cap);
}

/** 등락 하나를 나눈다. 시장 값이 없으면 null */
export function whyOf(model: WhyModel | null, cap: number, ret: number, move: Pick<MarketMove, 'g'> | null, groups: Groups): Why | null {
  if (!model || !move) return null;
  const m = marketRet(groups, move.g);
  if (m === null) return null;
  const info = model.g ? groups[model.g] : undefined;
  const raw = model.g ? move.g[model.g] : undefined;
  const groupRet = info && raw !== undefined ? groupRetWithout(raw, info.cap, ret, cap) : null;
  const market = model.bm * m;
  const group = groupRet === null ? 0 : model.bs * (groupRet - model.bg * m);
  const parts: Parts = { market, group, own: ret - market - group };
  const up = ret > 0;
  const base = { up, ret, parts, groupName: groupRet === null ? null : (info?.n ?? null), groupRet };
  if (Math.abs(ret) < CALM_RET) return { ...base, kind: 'calm', only: false };
  const sign = up ? 1 : -1;
  const sorted = (['market', 'group', 'own'] as const).map((key) => ({ key, share: (parts[key] * sign) / Math.abs(ret) })).sort((a, b) => b.share - a.share);
  const top = sorted[0];
  if (top.share < TOP_SHARE) return { ...base, kind: 'mixed', only: false };
  // 두 번째 몫도 같은 쪽으로 크면 "만"이라고 하지 않는다
  return { ...base, kind: top.key, only: top.share >= ONLY_SHARE && sorted[1].share < 1 - TOP_SHARE };
}

/** 이만큼(같은 방향으로) 움직인 날이 최근 1년에 며칠 있었나. closes 는 오래된 것부터, 견줄 날 자신은 넣지 않는다 */
export function daysLikeThis(closes: readonly number[], ret: number): { n: number; days: number } | null {
  if (closes.length < 121) return null;
  let n = 0;
  let days = 0;
  for (let i = Math.max(1, closes.length - 250); i < closes.length; i += 1) {
    const r = closes[i] / closes[i - 1] - 1;
    days += 1;
    if (ret > 0 ? r >= ret : r <= ret) n += 1;
  }
  return { n, days };
}

// ---------- 말로 옮기기 ----------

function hasFinal(word: string): boolean {
  const code = word.charCodeAt(word.length - 1);
  return code >= 0xac00 && code <= 0xd7a3 && (code - 0xac00) % 28 !== 0;
}

/** 날씨 한마디: '전국에 비', '우리 동네만 맑음' */
export function whyHeadline(why: Why): string {
  const sky = why.up ? '맑음' : '비';
  switch (why.kind) {
    case 'calm':
      return '잔잔한 날';
    case 'mixed':
      return why.up ? '대체로 맑음' : '여기저기 비';
    case 'market':
      return why.up ? '전국이 맑음' : '전국에 비';
    case 'group':
      return why.only ? `우리 동네만 ${sky}` : why.up ? '우리 동네가 더 맑음' : '우리 동네에 더 큰 비';
    case 'own':
      return why.only ? `우리 집만 ${sky}` : why.up ? '우리 집이 더 맑음' : '우리 집에 더 큰 비';
  }
}

/** 까닭을 나타내는 날씨 그림. 5% 넘게 내린 날은 천둥 */
export function whyLevel(why: Why): Level {
  if (why.kind === 'calm') return 'partly';
  if (why.up) return why.kind === 'mixed' ? 'partly' : 'sunny';
  return why.ret <= -0.05 ? 'storm' : 'rain';
}

/** 풀이 한 줄: '시장이 다 같이 내렸어요' */
export function whyLine(why: Why): string {
  const moved = why.up ? '올랐어요' : '내렸어요';
  switch (why.kind) {
    case 'calm':
      return '크게 움직이지 않았어요';
    case 'mixed':
      return '시장·업종·종목 몫이 섞여 있어요';
    case 'market':
      return `시장이 다 같이 ${moved}`;
    case 'group': {
      const name = why.groupName ?? '같은 업종';
      const subject = `${name}${hasFinal(name) ? '이' : '가'}`;
      // 업종 몫은 시장보다 얼마나 더 움직였나다. 업종 자체는 반대로 움직였을 수 있다
      if (why.groupRet !== null && why.groupRet > 0 === why.up) return `${subject} 같이 ${moved}`;
      return `${subject} 시장보다 ${why.up ? '강했어요' : '약했어요'}`;
    }
    case 'own':
      return why.only ? '이 종목만의 일이에요' : `이 종목이 더 ${moved}`;
  }
}

/** 평년값 한 줄 */
export function normalText(like: { n: number; days: number }, up: boolean): { text: string; tag: string } {
  const verb = up ? '오른' : '내린';
  const share = like.n / like.days;
  const tag = share >= 0.1 ? '흔한 일' : share > 0.02 ? '가끔 있는 일' : '드문 일';
  if (like.n === 0) return { tag: '드문 일', text: `최근 1년 동안 이보다 크게 ${verb} 날이 없었어요.` };
  return { tag, text: `이만큼 ${verb} 날은 최근 1년에 ${like.n}일 있었어요.` };
}

// ---------- 형식 검사 ----------

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const GROUP_RE = /^\d{1,5}$/;

function isBeta(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && Math.abs(value) <= 5;
}

export function parseGroups(value: unknown): Groups | null {
  if (!isObject(value)) return null;
  const out: Groups = {};
  for (const [id, raw] of Object.entries(value)) {
    if (!GROUP_RE.test(id) || !isObject(raw) || typeof raw.n !== 'string' || raw.n.length === 0 || raw.n.length > 24) return null;
    if (typeof raw.cap !== 'number' || !(raw.cap > 0) || !Number.isFinite(raw.cap)) return null;
    out[id] = { n: raw.n, cap: raw.cap };
  }
  return Object.keys(out).length > 0 ? out : null;
}

function isCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value < 10000;
}

/** 업종별 등락. day 를 주면 그 날짜로 읽는다(실시간 값에는 날짜가 없다) */
export function parseMove(value: unknown, day?: Day): MarketMove | null {
  if (!isObject(value) || !isObject(value.g) || !isCount(value.up) || !isCount(value.down)) return null;
  const d = day ?? value.d;
  if (!isDay(d)) return null;
  const g: Record<string, number> = {};
  for (const [id, ret] of Object.entries(value.g)) {
    if (GROUP_RE.test(id) && typeof ret === 'number' && Number.isFinite(ret) && Math.abs(ret) < 0.6) g[id] = ret;
  }
  // 업종이 몇 개뿐이면 시장이라고 부를 수 없다
  if (Object.keys(g).length < 30) return null;
  return { d, g, up: value.up, down: value.down };
}

/** 목록 파일의 한 칸 [업종 id | 0, bm, bg, bs] */
export function parseModel(value: unknown): WhyModel | null {
  if (!Array.isArray(value) || value.length !== 4) return null;
  const [g, bm, bg, bs] = value;
  if (!(g === 0 || (typeof g === 'number' && Number.isInteger(g) && g > 0)) || !isBeta(bm) || !isBeta(bg) || !isBeta(bs)) return null;
  return { g: g === 0 ? null : String(g), bm, bg, bs };
}
