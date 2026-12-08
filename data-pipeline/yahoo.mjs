// 야후 일봉을 받아 { d: 'YYYY-MM-DD'(거래소 현지 날짜), c: 종가 } 목록으로 만든다.
// 설치할 것이 없다(Node 24 의 fetch).
const HEADERS = { 'User-Agent': 'Mozilla/5.0' };

function pad(value) {
  return String(value).padStart(2, '0');
}

async function fetchJson(url) {
  let lastError;
  for (let attempt = 0; attempt < 4; attempt += 1) {
    try {
      const response = await fetch(url, { headers: HEADERS, signal: AbortSignal.timeout(30_000) });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return await response.json();
    } catch (error) {
      lastError = error;
      await new Promise((resolve) => setTimeout(resolve, 2000 * (attempt + 1)));
    }
  }
  throw lastError;
}

/** 한 종목의 일봉(기본 10년). 종가가 빈 날은 뺀다 */
export async function fetchBars(symbol, range = '10y') {
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?range=${range}&interval=1d`;
  const json = await fetchJson(url);
  const result = json?.chart?.result?.[0];
  if (!result?.timestamp) throw new Error(`${symbol}: 일봉이 없다`);
  const offset = result.meta?.gmtoffset ?? 0;
  const closes = result.indicators?.quote?.[0]?.close ?? [];
  const bars = [];
  const seen = new Set();
  for (let i = 0; i < result.timestamp.length; i += 1) {
    const close = closes[i];
    if (typeof close !== 'number' || !Number.isFinite(close) || close <= 0) continue;
    const local = new Date((result.timestamp[i] + offset) * 1000);
    const d = `${local.getUTCFullYear()}-${pad(local.getUTCMonth() + 1)}-${pad(local.getUTCDate())}`;
    if (seen.has(d)) continue;
    seen.add(d);
    bars.push({ d, c: close });
  }
  if (bars.length < 300) throw new Error(`${symbol}: 일봉이 ${bars.length}개뿐이다`);
  return bars;
}

/** 필요한 일봉을 모두 받는다. items 는 items.json 의 목록 */
export async function fetchSeries(items) {
  const cache = new Map();
  const get = async (symbol) => {
    if (!cache.has(symbol)) {
      cache.set(symbol, await fetchBars(symbol));
      await new Promise((resolve) => setTimeout(resolve, 300));
    }
    return cache.get(symbol);
  };
  const series = {
    kospi: await get('^KS11'),
    us: {
      ewy: await get('EWY'),
      semi: await get('^SOX'),
      vix: await get('^VIX'),
      oil: await get('CL=F'),
      dxy: await get('DX-Y.NYB'),
    },
    nasdaq: await get('^IXIC'),
    stocks: [],
  };
  for (const item of items) {
    series.stocks.push({
      id: item.id,
      name: item.name,
      pairName: item.pairName,
      bars: await get(item.symbol),
      pair: await get(item.pairSymbol),
    });
  }
  return series;
}
