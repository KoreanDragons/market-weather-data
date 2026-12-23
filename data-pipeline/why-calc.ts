/**
 * "왜 움직였나"에 쓸 값을 만든다. 네트워크와 파일을 모르는 순수 함수만 둔다(테스트는 tests/why.test.ts).
 * 나누는 식은 앱과 같은 파일(src/lib/why.ts)을 쓴다.
 */
import type { Bar } from './calc.ts';
import type { Day } from '../src/lib/kst.ts';
import { groupRetWithout, marketRet } from '../src/lib/why.ts';
import type { Groups, MarketMove, WhyModel } from '../src/lib/why.ts';

/** 네이버 업종 분류에서 업종이 아닌 것(기타: ETF·스팩 등) */
export const NOT_GROUP = new Set(['25']);
/** 시장·업종을 따라가는 정도를 재는 거래일 수 */
export const BETA_DAYS = 120;
const MIN_BETA_DAYS = 60;
/** 업종으로 칠 최소 종목 수 */
export const MIN_MEMBERS = 4;

/** 네이버 업종 이름을 짧고 쉬운 말로. 없으면 네이버 이름 그대로 */
const NAMES: Record<string, string> = {
  '261': '제약', '262': '생명과학', '263': '게임', '264': '백화점·상점', '265': '판매업체', '266': '화장품', '267': 'IT서비스', '268': '식품',
  '269': '디스플레이 장비', '270': '자동차 부품', '271': '레저용품', '272': '화학', '273': '자동차', '274': '섬유·의류', '275': '담배', '276': '지주·복합기업',
  '277': '창업투자', '278': '반도체', '279': '건설', '280': '부동산', '281': '의료기기', '282': '전자부품', '283': '전기제품', '284': '우주항공·방산',
  '285': '방송·엔터', '286': '바이오', '287': '소프트웨어', '288': '의료기술', '289': '건축자재', '290': '교육', '291': '조선', '292': '휴대폰 부품',
  '293': '컴퓨터', '294': '통신장비', '295': '에너지 장비', '296': '운송 시설', '297': '가정용품', '298': '가전', '299': '기계', '300': '인터넷',
  '301': '은행', '302': '마트·편의점', '303': '가구', '304': '철강', '305': '항공사', '306': '전기장비', '307': '전자제품', '308': '온라인 쇼핑',
  '309': '음료', '310': '광고', '311': '포장재', '312': '가스', '313': '석유·가스', '314': '출판', '315': '손해보험', '316': '의료 서비스',
  '317': '호텔·레저', '318': '종이·목재', '319': '기타 금융', '320': '건축제품', '321': '증권', '322': '비철금속', '323': '해운', '324': '상업 서비스',
  '325': '전기', '326': '물류', '327': '디스플레이', '328': '전문 소매', '329': '육상 운송', '330': '생명보험', '331': '복합 전력', '332': '문구',
  '333': '통신사', '334': '무역', '336': '유선 통신', '337': '카드', '338': '사무용품', '339': '소비자 서비스',
};

export function groupName(id: string, naverName: string): string {
  return NAMES[id] ?? naverName.replaceAll(',', '·').slice(0, 24);
}

export interface WhyStock {
  code: string;
  cap: number;
  /** 업종 id. 없으면 null */
  group: string | null;
  bars: readonly Bar[];
  /** 마지막 날의 등락(네이버가 준 값). 없으면 일봉으로 잰다 */
  ret?: number;
}

function round(value: number, digits: number): number {
  const k = 10 ** digits;
  return Math.round(value * k) / k + 0;
}

const clamp = (value: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, value));

export interface WhyData {
  groups: Groups;
  /** 마지막 날의 업종별 등락 */
  move: MarketMove;
  models: Map<string, WhyModel>;
}

export interface WhyHistory extends WhyData {
  days: Day[];
  /** 날짜 순서대로의 업종별 등락 */
  moves: Array<Record<string, number>>;
  /** 종목 → 날짜 순서대로의 등락(없으면 NaN) */
  rets: Map<string, number[]>;
}

/** 업종 시가총액: 값이 있는 종목의 합. 종목이 너무 적거나 업종이 아닌 것은 뺀다 */
function groupsOf(stocks: readonly WhyStock[], names: Record<string, string>): { groups: Groups; members: Map<string, WhyStock[]> } {
  const members = new Map<string, WhyStock[]>();
  for (const stock of stocks) {
    if (!stock.group || NOT_GROUP.has(stock.group)) continue;
    members.set(stock.group, [...(members.get(stock.group) ?? []), stock]);
  }
  const groups: Groups = {};
  for (const [id, list] of members) groups[id] = { n: groupName(id, names[id] ?? id), cap: list.reduce((sum, stock) => sum + stock.cap, 0) };
  return { groups, members };
}

/**
 * 최근 날들의 업종 등락을 종목 일봉으로 되살리고, 종목마다 시장·업종을 따라가는 정도를 잰다.
 * days 는 재는 데 쓸 거래일(마지막이 asOf). 업종 등락의 무게는 지금 시가총액을 쓴다(지난 시가총액은 없다).
 */
export function buildWhy(stocks: readonly WhyStock[], names: Record<string, string>, asOf: Day, span = BETA_DAYS + 1): WhyHistory {
  const count = new Map<Day, number>();
  for (const stock of stocks) for (const bar of stock.bars.slice(-(span + 5))) count.set(bar.d, (count.get(bar.d) ?? 0) + 1);
  // 몇 종목에만 있는 날짜(거래정지가 풀린 종목의 옛 봉 등)는 거래일로 치지 않는다
  const days = [...count]
    .filter(([day, n]) => day <= asOf && n >= stocks.length * 0.3)
    .map(([day]) => day)
    .sort()
    .slice(-(span + 1));
  if (days.at(-1) !== asOf) throw new Error(`왜 움직였나: ${asOf} 종가가 모자란다`);

  const rets = new Map<string, number[]>();
  for (const stock of stocks) {
    const closes = new Map(stock.bars.slice(-(span + 30)).map((bar) => [bar.d, bar.c]));
    rets.set(
      stock.code,
      days.map((day, i) => {
        if (i === 0) return NaN;
        const before = closes.get(days[i - 1]);
        const after = closes.get(day);
        const ret = before && after ? after / before - 1 : NaN;
        // 하루 제한폭(±30%)을 넘으면 액면분할·거래 재개다
        return Math.abs(ret) < 0.31 ? ret : NaN;
      }),
    );
  }

  // 마지막 날은 네이버가 준 등락을 쓴다. 일봉의 전날 값은 정규장 종가이고 등락의 기준은 20:00 종가라, 일봉으로 재면 어긋난다
  // (2026-12-23: 자동차 업종이 실제 +1.3% 인데 +2.5% 로 나왔다)
  for (const stock of stocks) {
    const list = rets.get(stock.code)!;
    if (stock.ret !== undefined && Number.isFinite(stock.ret)) list[list.length - 1] = Math.abs(stock.ret) < 0.31 ? stock.ret : NaN;
  }

  const { groups, members } = groupsOf(stocks, names);
  const moves = days.map((_, i) => {
    const g: Record<string, number> = {};
    if (i === 0) return g;
    for (const [id, list] of members) {
      let sum = 0;
      let weight = 0;
      for (const stock of list) {
        const ret = rets.get(stock.code)![i];
        if (!Number.isFinite(ret)) continue;
        sum += ret * stock.cap;
        weight += stock.cap;
      }
      if (weight > 0) g[id] = round(sum / weight, 5);
    }
    return g;
  });
  const market = moves.map((g) => marketRet(groups, g) ?? NaN);

  const models = new Map<string, WhyModel>();
  for (const stock of stocks) {
    const own = rets.get(stock.code)!;
    const id = stock.group && groups[stock.group] && (members.get(stock.group)?.length ?? 0) >= MIN_MEMBERS ? stock.group : null;
    const side = own.map((ret, i) => (id && Number.isFinite(ret) && moves[i][id] !== undefined ? (groupRetWithout(moves[i][id], groups[id].cap, ret, stock.cap) ?? NaN) : NaN));
    // 마지막 날은 재는 데 쓰지 않는다(그날의 등락을 그날로 설명하지 않게)
    const used = days.map((_, i) => i).filter((i) => i > 0 && i < days.length - 1 && Number.isFinite(own[i]) && Number.isFinite(market[i]));
    if (used.length < MIN_BETA_DAYS) continue;
    let mm = 0;
    let mr = 0;
    for (const i of used) {
      mm += market[i] ** 2;
      mr += market[i] * own[i];
    }
    if (!(mm > 0)) continue;
    const bm = clamp(mr / mm, 0, 3);
    let bg = 0;
    let bs = 0;
    const both = used.filter((i) => Number.isFinite(side[i]));
    if (id && both.length >= MIN_BETA_DAYS) {
      let gm = 0;
      let bmm = 0;
      for (const i of both) {
        gm += market[i] * side[i];
        bmm += market[i] ** 2;
      }
      bg = clamp(gm / bmm, 0, 3);
      let ee = 0;
      let er = 0;
      for (const i of both) {
        const e = side[i] - bg * market[i];
        ee += e * e;
        er += e * (own[i] - bm * market[i]);
      }
      bs = ee > 0 ? clamp(er / ee, 0, 2) : 0;
    }
    models.set(stock.code, { g: bs > 0 ? id : null, bm: round(bm, 2), bg: round(bg, 2), bs: round(bs, 2) });
  }

  let up = 0;
  let down = 0;
  for (const list of rets.values()) {
    const ret = list.at(-1)!;
    if (ret > 0) up += 1;
    else if (ret < 0) down += 1;
  }
  return { groups, move: { d: asOf, g: moves.at(-1)!, up, down }, models, days, moves, rets };
}
