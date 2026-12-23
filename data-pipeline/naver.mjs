// 네이버 증권(공식 API 가 아닌 모바일 웹이 쓰는 주소)에서 시세를 받는다.
// 시가총액 순위(전 종목 목록·종가), 종목 통합 정보(52주 범위·투자자별 순매수), 일봉(siseJson), 종목 뉴스.
import { listingRow, naverNumber, siseBars } from './stocks-calc.ts';
import { NOT_GROUP } from './why-calc.ts';

const HEADERS = { 'User-Agent': 'Mozilla/5.0' };
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function fetchText(url) {
  let lastError;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const response = await fetch(url, { headers: HEADERS, signal: AbortSignal.timeout(20_000) });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return await response.text();
    } catch (error) {
      lastError = error;
      await sleep(1500 * (attempt + 1));
    }
  }
  throw lastError;
}

const fetchJson = async (url) => JSON.parse(await fetchText(url));

/**
 * 한 시장의 전 종목(주식만, ETF·ETN·리츠 제외). 시가총액 순.
 * prevClose 는 등락률로 되돌린 전일 종가(일봉을 이어 붙여도 되는지 볼 때 쓴다).
 */
export async function fetchListing(category, market) {
  const rows = [];
  for (let page = 1; page <= 40; page += 1) {
    const json = await fetchJson(`https://m.stock.naver.com/api/stocks/marketValue/${category}?page=${page}&pageSize=100`);
    const stocks = Array.isArray(json?.stocks) ? json.stocks : [];
    if (stocks.length === 0) break;
    for (const raw of stocks) {
      const row = listingRow(raw, market, rows.length + 1);
      if (!row) continue;
      const ratio = naverNumber(raw.fluctuationsRatio);
      const prevClose = ratio !== null && ratio > -100 ? row.price / (1 + ratio / 100) : null;
      rows.push({ row, tradedAt: raw.localTradedAt, prevClose });
    }
    if (stocks.length < 100) break;
    await sleep(250);
  }
  return rows;
}

/** 지수의 최근 일봉 종가(최근 60거래일), 오래된 것부터 */
export async function fetchIndexCloses(code = 'KOSPI') {
  const rows = await fetchJson(`https://m.stock.naver.com/api/index/${code}/price?page=1&pageSize=60`);
  const bars = (Array.isArray(rows) ? rows : [])
    .map((row) => ({ d: String(row?.localTradedAt ?? '').slice(0, 10), c: naverNumber(row?.closePrice) }))
    .filter((bar) => /^\d{4}-\d{2}-\d{2}$/.test(bar.d) && bar.c !== null && bar.c > 0);
  if (bars.length < 20) throw new Error(`${code}: 지수 일봉이 ${bars.length}개뿐이다`);
  return bars.sort((a, b) => (a.d < b.d ? -1 : 1));
}

/**
 * 네이버 업종 분류. names: 업종 id → 이름, of: 종목코드 → 업종 id.
 * 요청이 백 번쯤이라 부르는 쪽(stocks.mjs)이 일주일에 한 번만 받는다.
 */
export async function fetchIndustries() {
  const names = {};
  const of = {};
  const first = await fetchJson('https://m.stock.naver.com/api/stocks/industry?page=1&pageSize=100');
  const groups = Array.isArray(first?.groups) ? first.groups : [];
  if (groups.length < 50) throw new Error(`업종을 ${groups.length}개밖에 받지 못했다`);
  for (const group of groups) {
    const id = String(group.no);
    // 기타(ETF·스팩 등)는 업종이 아니다
    if (NOT_GROUP.has(id)) continue;
    names[id] = String(group.name);
    for (let page = 1; page <= Math.ceil(group.totalCount / 100); page += 1) {
      const json = await fetchJson(`https://m.stock.naver.com/api/stocks/industry/${id}?page=${page}&pageSize=100`);
      for (const stock of Array.isArray(json?.stocks) ? json.stocks : []) of[stock.itemCode] = id;
      await sleep(80);
    }
  }
  return { names, of };
}

/** 종목 통합 정보 */
export function fetchIntegration(code) {
  return fetchJson(`https://m.stock.naver.com/api/stock/${code}/integration`);
}

/** 일봉 종가. from·to 는 'YYYYMMDD' */
export async function fetchHistory(code, from, to) {
  return siseBars(
    await fetchText(`https://api.finance.naver.com/siseJson.naver?symbol=${code}&requestType=1&startTime=${from}&endTime=${to}&timeframe=day`),
  );
}

/** 종목 뉴스 목록(최근 것부터). 응답 그대로 돌려준다(고르기는 stocks-calc.ts 의 newsOf) */
export function fetchNews(code) {
  return fetchJson(`https://m.stock.naver.com/api/news/stock/${code}?pageSize=15&page=1`);
}
