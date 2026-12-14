// 금융감독원 DART OpenAPI 에서 최근 공시를 받는다. 키는 환경 변수 OPEN_DART_API_KEY(GitHub Actions 비밀 값)에서 읽는다.
// 하루 호출 한도는 2만 번이고 이 스크립트는 돌 때마다 공시검색 수십 번만 부른다. 빨리 연달아 부르면 DART 가 이 IP 의 연결을 한동안 끊는다(2026-12-15 0시 30분쯤, 2개씩 동시에 부르다 이 PC 가 막힘).
// 그래서 한 번에 하나씩, 호출 사이를 MIN_GAP_MS 이상 띄우고, 연결이 연달아 끊기면 이번 실행에서는 더 부르지 않는다.
import { disclosuresOf } from './dart-calc.ts';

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

/** 기간 안의 유가증권(Y)·코스닥(K) 공시. 종목코드 → 공시 목록 */
export async function fetchDisclosures(fromYmd, toYmd, key) {
  const rows = [];
  for (const cls of ['Y', 'K']) {
    for (let page = 1; page <= 200; page += 1) {
      const json = await call('list.json', { bgn_de: fromYmd, end_de: toYmd, corp_cls: cls, page_count: '100', page_no: String(page) }, key);
      rows.push(...(json.list ?? []));
      if (!json.total_page || page >= json.total_page) break;
    }
  }
  return disclosuresOf(rows);
}

