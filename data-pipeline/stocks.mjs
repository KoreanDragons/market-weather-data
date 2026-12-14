// 종목 데이터 파일을 만든다: node data-pipeline/stocks.mjs --out <폴더> [--now <ISO 시각>] [--limit <종목 수>]
// 네이버 증권 시가총액 순위에서 대형주(코스피 상위 200 + 코스닥 상위 150)를 고르고,
// 종목마다 야후 일봉 5년 치와 네이버 종목 정보를 받아 <폴더>/stocks.json 과 <폴더>/s/<코드>.json 을 쓴다.
// 장 마감 뒤(16:35 KST)에 돌면 그날 종가가 들어가고, 아침(06:40 KST)에 돌면 간밤 미국장 등락이 붙는다.
// 설치할 것이 없다(Node 24 의 fetch, 타입 지우기).
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

import { finalBars, krBarFinalMs, usBarFinalMs } from './calc.ts';
import { buildStock, fundamentalsOf, listingRow, NO_FUNDAMENTALS, overnightAfter, PAIRS } from './stocks-calc.ts';
import { parseStockDetail, parseStockList } from '../src/lib/stocks.ts';
import { fetchBars } from './yahoo.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const HEADERS = { 'User-Agent': 'Mozilla/5.0' };
/** 시장마다 받을 종목 수 */
const UNIVERSE = { KOSPI: { market: 'KS', count: 200 }, KOSDAQ: { market: 'KQ', count: 150 } };
/** 동시에 받는 종목 수. 두 사이트에 부담을 주지 않게 작게 둔다 */
const CONCURRENCY = 3;
/** 이보다 많이 빠지면 파일을 쓰지 않는다(앱은 지난 파일을 계속 본다) */
const MAX_MISSING_SHARE = 0.2;

function argOf(name) {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function fetchJson(url) {
  let lastError;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const response = await fetch(url, { headers: HEADERS, signal: AbortSignal.timeout(20_000) });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return await response.json();
    } catch (error) {
      lastError = error;
      await sleep(1500 * (attempt + 1));
    }
  }
  throw lastError;
}

/** 시가총액 순위 목록. 주식만 남긴다(ETF·ETN·리츠 제외) */
async function fetchListing(category, market, count) {
  const rows = [];
  for (let page = 1; rows.length < count && page <= 5; page += 1) {
    const json = await fetchJson(`https://m.stock.naver.com/api/stocks/marketValue/${category}?page=${page}&pageSize=100`);
    const stocks = Array.isArray(json?.stocks) ? json.stocks : [];
    if (stocks.length === 0) break;
    for (const raw of stocks) {
      const row = listingRow(raw, market, rows.length + 1);
      if (row) rows.push({ row, tradedAt: raw.localTradedAt });
      if (rows.length >= count) break;
    }
    await sleep(300);
  }
  return rows;
}

/** 작업을 limit 개씩 동시에 돌린다 */
async function pool(items, limit, worker) {
  const results = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: limit }, async () => {
      while (next < items.length) {
        const index = next;
        next += 1;
        results[index] = await worker(items[index], index);
      }
    }),
  );
  return results;
}

const outDir = path.resolve(argOf('--out') ?? path.join(here, 'out'));
const nowMs = argOf('--now') ? Date.parse(argOf('--now')) : Date.now();
if (!Number.isFinite(nowMs)) throw new Error('--now 값을 읽지 못했다');
const limit = argOf('--limit') ? Number(argOf('--limit')) : Infinity;
const holidays = new Set(JSON.parse(await readFile(path.join(here, 'holidays.json'), 'utf8')));

// 1. 대형주 목록
const listing = [];
for (const [category, { market, count }] of Object.entries(UNIVERSE)) {
  listing.push(...(await fetchListing(category, market, count)));
}
if (listing.length < 100) throw new Error(`시가총액 순위를 ${listing.length}개밖에 받지 못했다`);
// 종가의 날짜: 가장 많은 종목이 가리키는 거래 시각의 날짜(한국 시간)
const dayCount = new Map();
for (const { tradedAt } of listing) {
  const day = typeof tradedAt === 'string' ? tradedAt.slice(0, 10) : null;
  if (day && /^\d{4}-\d{2}-\d{2}$/.test(day)) dayCount.set(day, (dayCount.get(day) ?? 0) + 1);
}
const asOf = [...dayCount.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
if (!asOf) throw new Error('종가 날짜를 알 수 없다');
const universe = listing.slice(0, Math.min(listing.length, limit)).map(({ row }) => row);

// 2. 짝 지표 후보의 미국 일봉
const usById = {};
for (const pair of PAIRS) {
  try {
    usById[pair.id] = finalBars(await fetchBars(pair.symbol, '5y'), nowMs, usBarFinalMs);
  } catch (error) {
    usById[pair.id] = [];
    console.warn(`짝 지표 ${pair.id}(${pair.symbol})를 받지 못했다: ${error.message ?? error}`);
  }
  await sleep(300);
}
const missingPairs = PAIRS.filter((pair) => usById[pair.id].length === 0);
if (missingPairs.length > 4) throw new Error(`짝 지표를 ${missingPairs.length}개 받지 못했다`);

// 3. 종목마다 일봉과 종목 정보
let missing = 0;
const built = await pool(universe, CONCURRENCY, async (row) => {
  let bars = [];
  try {
    // 새로 상장한 종목도 차트는 보이게 일봉이 짧아도 받는다(짝 지표는 300일이 넘어야 고른다)
    bars = finalBars(await fetchBars(`${row.code}.${row.market}`, '5y', 2), nowMs, krBarFinalMs);
  } catch (error) {
    missing += 1;
    console.warn(`${row.name}(${row.code}) 일봉을 받지 못했다: ${error.message ?? error}`);
  }
  let fundamentals = NO_FUNDAMENTALS;
  try {
    fundamentals = fundamentalsOf(await fetchJson(`https://m.stock.naver.com/api/stock/${row.code}/integration`));
  } catch (error) {
    console.warn(`${row.name}(${row.code}) 종목 정보를 받지 못했다: ${error.message ?? error}`);
  }
  await sleep(200);
  return buildStock({ listing: row, asOf, bars, fundamentals, usById, nowMs, holidays });
});
if (missing > universe.length * MAX_MISSING_SHARE) throw new Error(`일봉을 ${missing}/${universe.length}개 받지 못했다`);

// 4. 검사하고 쓴다. 앱이 받을 수 없는 파일은 올리지 않는다
const pairs = Object.fromEntries(PAIRS.map((pair) => [pair.id, pair.name]));
const usDate = overnightAfter(usById.spx ?? [], asOf, nowMs, holidays).usDate;
const list = built.map(({ row }) => row).sort((a, b) => b.cap - a.cap);
const stockList = { v: 1, generatedAt: new Date(nowMs).toISOString(), asOf, usDate, pairs, list };
const checked = parseStockList(JSON.parse(JSON.stringify(stockList)));
if (!checked || checked.list.length !== list.length) throw new Error('만든 stocks.json 이 형식 검사를 통과하지 못했다');

await mkdir(path.join(outDir, 's'), { recursive: true });
for (const { detail } of built) {
  if (!parseStockDetail(JSON.parse(JSON.stringify(detail)))) throw new Error(`${detail.c} 상세가 형식 검사를 통과하지 못했다`);
  await writeFile(path.join(outDir, 's', `${detail.c}.json`), `${JSON.stringify(detail)}\n`);
}
await writeFile(path.join(outDir, 'stocks.json'), `${JSON.stringify(stockList)}\n`);

const withPair = built.filter(({ detail }) => detail.pair).length;
const pairCount = {};
for (const { detail } of built) if (detail.pair) pairCount[detail.pair.name] = (pairCount[detail.pair.name] ?? 0) + 1;
console.log(
  [
    `종가 날짜 ${asOf} · 간밤 미국장 ${usDate ?? '아직'}`,
    `종목 ${list.length}개 (일봉 못 받음 ${missing}, 짝 지표 있음 ${withPair})`,
    `짝 지표: ${Object.entries(pairCount)
      .sort((a, b) => b[1] - a[1])
      .map(([name, n]) => `${name} ${n}`)
      .join(', ')}`,
  ].join('\n'),
);
