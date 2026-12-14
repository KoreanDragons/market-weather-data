// 금융감독원 DART OpenAPI 를 부른다. 키는 환경 변수 OPEN_DART_API_KEY(GitHub Actions 비밀 값)에서 읽는다.
// 하루 호출 한도는 2만 번이다. 이 스크립트는 재무 주 1회(약 100번), 연결 재무제표(새 보고서가 나온 회사만), 배당 월 1회(종목 수만큼),
// 공시 매일(수십 번)만 부른다. 빨리 연달아 부르면 DART 가 이 IP 의 연결을 한동안 끊는다(2026-12-15 0시 30분쯤, 2개씩 동시에 부르다 이 PC 가 막힘).
// 그래서 한 번에 하나씩, 호출 사이를 MIN_GAP_MS 이상 띄우고, 연결이 연달아 끊기면 이번 실행에서는 더 부르지 않는다.
import { corpMapOf, corpPairsOf, disclosuresOf, unzipFirst } from './dart-calc.ts';

const BASE = 'https://opendart.fss.or.kr/api';
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const MIN_GAP_MS = 250;
/** 연결이 이만큼 연달아 끊기면 막힌 것으로 본다 */
const MAX_NETWORK_FAILS = 4;

let queue = Promise.resolve();
let lastAt = 0;
let networkFails = 0;

/** DART 가 이번 실행에서 막혔는지 */
export function dartBlocked() {
  return networkFails >= MAX_NETWORK_FAILS;
}

/** 호출을 한 줄로 세우고 사이를 띄운다 */
function throttled(task) {
  const run = queue.then(async () => {
    const wait = lastAt + MIN_GAP_MS - Date.now();
    if (wait > 0) await sleep(wait);
    try {
      return await task();
    } finally {
      lastAt = Date.now();
    }
  });
  queue = run.catch(() => {});
  return run;
}

export function dartKey() {
  const key = process.env.OPEN_DART_API_KEY?.trim();
  return key && /^[0-9a-f]{40}$/i.test(key) ? key : null;
}

async function call(path, params, key) {
  const query = new URLSearchParams({ crtfc_key: key, ...params });
  let lastError;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    if (dartBlocked()) throw new Error('DART 연결이 연달아 끊겨 이번에는 더 부르지 않는다');
    try {
      const response = await throttled(() => fetch(`${BASE}/${path}?${query}`, { signal: AbortSignal.timeout(30_000) }));
      networkFails = 0;
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const json = await response.json();
      // 000 정상, 013 조회된 데이터 없음. 020(한도 초과) 등은 실패로 친다
      if (json.status === '013') return { status: '013', list: [] };
      if (json.status !== '000') throw new Error(`DART ${json.status} ${json.message ?? ''}`);
      return json;
    } catch (error) {
      lastError = error;
      if (error.message === 'fetch failed' || error.name === 'TimeoutError') networkFails += 1;
      if (String(error.message).includes('DART 020') || String(error.message).includes('DART 010')) break;
      await sleep(1500 * (attempt + 1));
    }
  }
  throw lastError;
}

/**
 * 종목코드 → 고유번호 묶음 전체. 3.6MB 라 GitHub 러너(미국)에서는 3~5분 넘게 걸리고 시간이 다 돼 끊기기도 한다
 * (2026-12-15: 한 번은 18KB/s 로 202초, 한 번은 5분 넘김). 그래서 공시에서 모은 고유번호를 먼저 쓰고 이것은 남는 시간에만 받는다.
 */
export async function fetchCorpMap(key, timeoutMs) {
  const response = await throttled(() => fetch(`${BASE}/corpCode.xml?crtfc_key=${key}`, { signal: AbortSignal.timeout(timeoutMs) }));
  if (!response.ok) throw new Error(`corpCode HTTP ${response.status}`);
  const xml = unzipFirst(new Uint8Array(await response.arrayBuffer())).toString('utf8');
  const map = corpMapOf(xml);
  if (Object.keys(map).length < 1000) throw new Error('고유번호 묶음이 너무 작다');
  return map;
}

/** 여러 회사의 주요계정. 고유번호 100개씩 묶어 부른다. 돌려주는 값: 종목코드 → 그 회사의 줄 */
export async function fetchMultiAcnt(corpCodes, year, reportCode, key) {
  const byStock = {};
  for (let i = 0; i < corpCodes.length; i += 100) {
    const json = await call('fnlttMultiAcnt.json', { corp_code: corpCodes.slice(i, i + 100).join(','), bsns_year: String(year), reprt_code: reportCode }, key);
    for (const row of json.list ?? []) {
      const code = row.stock_code?.trim();
      if (code) (byStock[code] ??= []).push(row);
    }
  }
  return byStock;
}

/** 회사 하나의 배당에 관한 사항(사업보고서) */
export async function fetchDividend(corpCode, year, key) {
  const json = await call('alotMatter.json', { corp_code: corpCode, bsns_year: String(year), reprt_code: '11011' }, key);
  return json.list ?? [];
}

/** 기간 안의 유가증권(Y)·코스닥(K) 공시. byCode: 종목코드 → 공시 목록, corps: 종목코드 → 고유번호 */
export async function fetchDisclosures(fromYmd, toYmd, key) {
  const rows = [];
  for (const cls of ['Y', 'K']) {
    for (let page = 1; page <= 200; page += 1) {
      const json = await call('list.json', { bgn_de: fromYmd, end_de: toYmd, corp_cls: cls, page_count: '100', page_no: String(page) }, key);
      rows.push(...(json.list ?? []));
      if (!json.total_page || page >= json.total_page) break;
    }
  }
  return { byCode: disclosuresOf(rows), corps: corpPairsOf(rows) };
}

/** 회사 하나의 연결 전체 재무제표 */
export async function fetchFullConsolidated(corpCode, year, reportCode, key) {
  const json = await call('fnlttSinglAcntAll.json', { corp_code: corpCode, bsns_year: String(year), reprt_code: reportCode, fs_div: 'CFS' }, key);
  return json.list ?? [];
}
