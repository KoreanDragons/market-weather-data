/**
 * 금융감독원 DART OpenAPI 공시검색 응답을 앱 데이터로 옮기는 계산. 네트워크를 모르는 순수 함수만 둔다(테스트는 tests/dart-calc.test.ts).
 */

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

/** 지난 공시와 새 공시를 합쳐 최근 것부터 keep 개만 남긴다(캐시에는 넉넉히 둔다) */
export function mergeDisclosures(before: readonly Disclosure[] | undefined, added: readonly Disclosure[] | undefined, keep = 20): Disclosure[] {
  const byNo = new Map<string, Disclosure>();
  for (const item of [...(before ?? []), ...(added ?? [])]) byNo.set(item.no, item);
  return [...byNo.values()].sort((a, b) => (a.no < b.no ? 1 : a.no > b.no ? -1 : 0)).slice(0, keep);
}

/** 우선주(끝자리가 0이 아닌 코드: 005935, 00104K)의 보통주 코드. 보통주면 null */
export function commonCodeOf(code: string): string | null {
  return /^[0-9A-Z]{5}[1-9A-Z]$/.test(code) ? `${code.slice(0, 5)}0` : null;
}

/** 화면에 보일 공시: 같은 날 같은 이름(정정 공시를 여러 건 낸 경우 등)은 하나만, 최근 것부터 count 개 */
export function distinctDisclosures(items: readonly Disclosure[], count = 5): Disclosure[] {
  const seen = new Set<string>();
  const out: Disclosure[] = [];
  for (const item of items) {
    const key = `${item.d}|${item.t}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(item);
    if (out.length >= count) break;
  }
  return out;
}
