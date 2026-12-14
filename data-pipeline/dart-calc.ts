/**
 * 금융감독원 DART OpenAPI 응답을 앱 데이터로 옮기는 계산. 네트워크를 모르는 순수 함수만 둔다(테스트는 tests/dart-calc.test.ts).
 * 금액은 원 단위 수다.
 */
import { inflateRawSync } from 'node:zlib';

/** 고유번호 묶음(corpCode.xml 이 든 zip)에서 첫 파일을 꺼낸다. 설치할 것 없이 zip 중앙 디렉터리만 읽는다 */
export function unzipFirst(zip: Uint8Array): Buffer {
  const buf = Buffer.from(zip);
  // 끝에서부터 중앙 디렉터리 끝 표시(0x06054b50)를 찾는다
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 65535); i -= 1) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error('zip 이 아니다');
  const cdOffset = buf.readUInt32LE(eocd + 16);
  if (buf.readUInt32LE(cdOffset) !== 0x02014b50) throw new Error('zip 중앙 디렉터리를 읽지 못했다');
  const method = buf.readUInt16LE(cdOffset + 10);
  const compressed = buf.readUInt32LE(cdOffset + 20);
  const localOffset = buf.readUInt32LE(cdOffset + 42);
  const nameLen = buf.readUInt16LE(localOffset + 26);
  const extraLen = buf.readUInt16LE(localOffset + 28);
  const start = localOffset + 30 + nameLen + extraLen;
  const data = buf.subarray(start, start + compressed);
  if (method === 0) return Buffer.from(data);
  if (method === 8) return inflateRawSync(data);
  throw new Error(`zip 압축 방식 ${method} 은 읽지 못한다`);
}

/** corpCode.xml → 종목코드 → 고유번호. 상장사(종목코드가 있는 회사)만 */
export function corpMapOf(xml: string): Record<string, string> {
  const map: Record<string, string> = {};
  for (const match of xml.matchAll(/<list>([\s\S]*?)<\/list>/g)) {
    const corp = /<corp_code>\s*(\d{8})\s*<\/corp_code>/.exec(match[1])?.[1];
    const stock = /<stock_code>\s*([0-9A-Z]{6})\s*<\/stock_code>/.exec(match[1])?.[1];
    if (corp && stock) map[stock] = corp;
  }
  return map;
}

/** DART 금액 글자 '1,234,000' '-5,000' → 수. 비었거나 '-' 면 null */
export function dartAmount(text: unknown): number | null {
  if (typeof text !== 'string') return null;
  const cleaned = text.replace(/[,\s]/g, '');
  if (!/^-?\d+(\.\d+)?$/.test(cleaned)) return null;
  return Number(cleaned);
}

/** 보고서 코드. 1분기 11013, 반기 11012, 3분기 11014, 사업보고서 11011 */
export type ReportCode = '11013' | '11012' | '11014' | '11011';

export const REPORT_NAME: Record<ReportCode, string> = { '11013': '1분기', '11012': '반기', '11014': '3분기', '11011': '연간' };

/** 다중회사 주요계정(fnlttMultiAcnt) 한 줄 */
export interface AcntRow {
  stock_code?: string;
  fs_div?: string;
  sj_div?: string;
  account_nm?: string;
  thstrm_amount?: string;
  thstrm_add_amount?: string;
  frmtrm_amount?: string;
  frmtrm_add_amount?: string;
}

function isNetIncome(name: string | undefined): boolean {
  return name !== undefined && /^당기순이익/.test(name.replace(/\s/g, ''));
}

/** 회사 하나의 줄에서 연결(CFS)을 먼저, 없으면 별도(OFS)를 쓴다 */
function pick(rows: readonly AcntRow[], sj: 'BS' | 'IS', test: (name: string | undefined) => boolean): AcntRow | null {
  for (const fs of ['CFS', 'OFS']) {
    const row = rows.find((r) => r.fs_div === fs && r.sj_div === sj && test(r.account_nm));
    if (row) return row;
  }
  return null;
}

export interface Financials {
  /** 최근 1년(4개 분기) 순이익. 계산하지 못하면 null */
  ni: number | null;
  /** 가장 최근 자본총계 */
  equity: number | null;
  /** '2026년 3분기' 처럼 어디까지의 숫자인지 */
  basis: string;
}

/**
 * 회사 하나의 재무. annual 은 직전 사업연도 사업보고서 줄, latest 는 그 뒤 가장 최근 분기 보고서 줄(없으면 null).
 * 최근 1년 순이익 = 직전 연간 + 올해 누적 − 작년 같은 기간 누적.
 */
export function financialsOf(annual: readonly AcntRow[] | null, latest: { rows: readonly AcntRow[]; year: number; code: ReportCode } | null, annualYear: number): Financials | null {
  const annualNi = annual ? dartAmount(pick(annual, 'IS', isNetIncome)?.thstrm_amount) : null;
  if (latest && latest.code !== '11011') {
    const row = pick(latest.rows, 'IS', isNetIncome);
    const cum = dartAmount(row?.thstrm_add_amount) ?? dartAmount(row?.thstrm_amount);
    const prevCum = dartAmount(row?.frmtrm_add_amount) ?? dartAmount(row?.frmtrm_amount);
    const equity = dartAmount(pick(latest.rows, 'BS', (n) => n === '자본총계')?.thstrm_amount);
    const ni = annualNi !== null && cum !== null && prevCum !== null ? annualNi + cum - prevCum : null;
    return { ni, equity, basis: `${latest.year}년 ${REPORT_NAME[latest.code]}` };
  }
  if (!annual) return null;
  const equity = dartAmount(pick(annual, 'BS', (n) => n === '자본총계')?.thstrm_amount);
  return { ni: annualNi, equity, basis: `${annualYear}년 연간` };
}

/** 배당에 관한 사항(alotMatter) 줄 → 주당 현금배당금(보통주, 우선주) */
export function dividendsOf(rows: ReadonlyArray<{ se?: string; stock_knd?: string; thstrm?: string }>): { common: number | null; pref: number | null } {
  let common: number | null = null;
  let pref: number | null = null;
  for (const row of rows) {
    if (!row.se || !/주당\s*현금배당금/.test(row.se)) continue;
    const amount = dartAmount(row.thstrm);
    if (row.stock_knd === '보통주') common = amount;
    else if (row.stock_knd === '우선주') pref = amount;
  }
  return { common, pref };
}

/** 공시 하나 */
export interface Disclosure {
  /** 보고서 이름(앞뒤 공백 정리) */
  t: string;
  /** 접수일 YYYY-MM-DD */
  d: string;
  /** 접수번호 */
  no: string;
}

/** 공시검색(list.json) 줄 → 종목코드별 공시. 같은 접수번호는 하나만 둔다 */
export function disclosuresOf(rows: ReadonlyArray<{ stock_code?: string; report_nm?: string; rcept_dt?: string; rcept_no?: string }>): Record<string, Disclosure[]> {
  const out: Record<string, Disclosure[]> = {};
  for (const row of rows) {
    const code = row.stock_code?.trim();
    const t = row.report_nm?.replace(/\s+/g, ' ').trim();
    const dt = row.rcept_dt;
    const no = row.rcept_no;
    if (!code || !/^[0-9A-Z]{6}$/.test(code) || !t || !dt || !/^\d{8}$/.test(dt) || !no) continue;
    (out[code] ??= []).push({ t: t.slice(0, 80), d: `${dt.slice(0, 4)}-${dt.slice(4, 6)}-${dt.slice(6, 8)}`, no });
  }
  return out;
}

/** 지난 공시와 새 공시를 합쳐 최근 것부터 keep 개만 남긴다 */
export function mergeDisclosures(before: readonly Disclosure[] | undefined, added: readonly Disclosure[] | undefined, keep = 5): Disclosure[] {
  const byNo = new Map<string, Disclosure>();
  for (const item of [...(before ?? []), ...(added ?? [])]) byNo.set(item.no, item);
  return [...byNo.values()].sort((a, b) => (a.no < b.no ? 1 : a.no > b.no ? -1 : 0)).slice(0, keep);
}

/** 우선주(끝자리가 0이 아닌 코드: 005935, 00104K)의 보통주 코드. 보통주면 null */
export function commonCodeOf(code: string): string | null {
  return /^[0-9A-Z]{5}[1-9A-Z]$/.test(code) ? `${code.slice(0, 5)}0` : null;
}

/** 단일회사 전체 재무제표(fnlttSinglAcntAll, 연결) 한 줄 */
export interface FullRow extends AcntRow {
  account_id?: string;
}

/** 지배기업 소유주 몫. 순이익은 그 보고서 기간(연간이면 1년, 분기면 누적), 자본은 기말 */
export interface OwnersPart {
  /** 이번 기간 누적 순이익 */
  cum: number | null;
  /** 작년 같은 기간 누적 순이익(분기 보고서만) */
  prevCum: number | null;
  equity: number | null;
}

const isOwnersIncome = (row: FullRow) =>
  (row.sj_div === 'IS' || row.sj_div === 'CIS') &&
  (row.account_id === 'ifrs-full_ProfitLossAttributableToOwnersOfParent' ||
    (row.account_id?.startsWith('ifrs-full_') !== true && /^지배기업.*(소유주|지분)/.test((row.account_nm ?? '').replace(/\s/g, '')) && !/포괄/.test(row.account_nm ?? '')));

const isOwnersEquity = (row: FullRow) =>
  row.sj_div === 'BS' &&
  (row.account_id === 'ifrs-full_EquityAttributableToOwnersOfParent' ||
    (row.account_id?.startsWith('ifrs-full_') !== true && /^지배기업.*(소유주|지분)/.test((row.account_nm ?? '').replace(/\s/g, ''))));

/** 연결 전체 재무제표에서 지배기업 소유주 몫을 꺼낸다. 순이익 줄이 없으면 null */
export function ownersOf(rows: readonly FullRow[]): OwnersPart | null {
  const income = rows.find(isOwnersIncome);
  if (!income) return null;
  const equity = rows.find(isOwnersEquity);
  return {
    cum: dartAmount(income.thstrm_add_amount) ?? dartAmount(income.thstrm_amount),
    prevCum: dartAmount(income.frmtrm_add_amount) ?? dartAmount(income.frmtrm_amount),
    equity: equity ? dartAmount(equity.thstrm_amount) : null,
  };
}

/** 지배기업 소유주 몫으로 다시 계산한 최근 1년 순이익과 자본. latest 가 null 이면 연간 그대로 */
export function ownersFinancials(annual: OwnersPart, latest: OwnersPart | null, basis: string): Financials {
  if (!latest) return { ni: annual.cum, equity: annual.equity, basis };
  const ni = annual.cum !== null && latest.cum !== null && latest.prevCum !== null ? annual.cum + latest.cum - latest.prevCum : null;
  return { ni, equity: latest.equity, basis };
}

/** 주요계정 줄에 연결재무제표가 있는지(있으면 비지배지분을 빼야 한다) */
export function hasConsolidated(rows: readonly AcntRow[] | null | undefined): boolean {
  return (rows ?? []).some((row) => row.fs_div === 'CFS');
}

/** 공시검색(list.json) 줄에서 종목코드 → 고유번호를 모은다(고유번호 묶음 없이도 대부분의 상장사를 안다) */
export function corpPairsOf(rows: ReadonlyArray<{ stock_code?: string; corp_code?: string }>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const row of rows) {
    const code = row.stock_code?.trim();
    const corp = row.corp_code?.trim();
    if (code && /^[0-9A-Z]{6}$/.test(code) && corp && /^\d{8}$/.test(corp)) out[code] = corp;
  }
  return out;
}
