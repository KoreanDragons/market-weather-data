// 야후 일봉을 받아 { d: 'YYYY-MM-DD'(거래소 현지 날짜), c: 종가 } 목록으로 만든다.
// 설치할 것이 없다(Node 24 의 fetch).
import { fillGaps, lastOfDay } from './calc.ts';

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

/** 빈 날을 채울 최근 기간(일). 야후 시간봉은 한 달 치를 받는다 */
const FILL_DAYS = 25;

/**
 * 한 종목의 일봉(기본 10년). 일봉이 minBars 개보다 적으면 실패로 친다.
 * 최근 평일의 종가가 비어 있으면 같은 종목의 시간봉에서 그날 마지막 값으로 채운다. 비워 두면 다음 날 등락이 이틀치가 된다
 * (2026-12-22: 코스피와 미국 지표 전부의 종가가 비어서 왔다). 시간봉에도 없는 날은 장이 서지 않은 날이다.
 * 시간봉을 받지 못하면 틀린 등락을 내는 대신 실패로 친다.
 */
export async function fetchBars(symbol, range = '10y', minBars = 300) {
  const { bars, gaps } = await fetchBarsAndGaps(symbol, range, minBars);
  const recent = new Date(Date.now() - FILL_DAYS * 86400_000).toISOString().slice(0, 10);
  const holes = gaps.filter((d) => d >= recent && ![0, 6].includes(new Date(`${d}T00:00:00Z`).getUTCDay()));
  if (holes.length === 0) return bars;
  const json = await fetchJson(`https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?range=1mo&interval=60m`);
  const result = json?.chart?.result?.[0];
  if (!result?.timestamp) throw new Error(`${symbol}: ${holes.join(', ')} 종가가 비었고 시간봉도 없다`);
  const filled = fillGaps(bars, holes, lastOfDay(result.timestamp, result.indicators?.quote?.[0]?.close ?? [], result.meta?.gmtoffset ?? 0));
  if (filled.length > bars.length) console.log(`${symbol}: 빈 종가를 시간봉으로 채웠다(${holes.join(', ')})`);
  return filled;
}

/** 일봉과, 야후에 날짜는 있는데 종가가 빈 날(gaps) */
export async function fetchBarsAndGaps(symbol, range = '10y', minBars = 300) {
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?range=${range}&interval=1d`;
  const json = await fetchJson(url);
  const result = json?.chart?.result?.[0];
  if (!result?.timestamp) throw new Error(`${symbol}: 일봉이 없다`);
  const offset = result.meta?.gmtoffset ?? 0;
  const closes = result.indicators?.quote?.[0]?.close ?? [];
  const dayOf = (seconds) => {
    const local = new Date((seconds + offset) * 1000);
    return `${local.getUTCFullYear()}-${pad(local.getUTCMonth() + 1)}-${pad(local.getUTCDate())}`;
  };
  // 한국 종목은 장이 끝난 밤부터 다음 개장 전까지 마지막 날의 종가 칸이 비어서 온다(2026-12-09 0시 확인).
  // 그때는 같은 날짜의 최근 체결가(meta.regularMarketPrice)가 그날 종가다. 비워 두면 아침 예보가 하루 전 종가를 기준으로 잡는다.
  const last = result.timestamp.length - 1;
  const lastPrice = result.meta?.regularMarketPrice;
  const lastTime = result.meta?.regularMarketTime;
  const lastFallback =
    typeof lastPrice === 'number' && Number.isFinite(lastPrice) && lastPrice > 0 && typeof lastTime === 'number' && dayOf(lastTime) === dayOf(result.timestamp[last])
      ? lastPrice
      : null;
  const bars = [];
  const gaps = [];
  const seen = new Set();
  for (let i = 0; i < result.timestamp.length; i += 1) {
    let close = closes[i];
    if (i === last && (typeof close !== 'number' || !Number.isFinite(close) || close <= 0) && lastFallback !== null) close = lastFallback;
    const d = dayOf(result.timestamp[i]);
    if (typeof close !== 'number' || !Number.isFinite(close) || close <= 0) {
      gaps.push(d);
      continue;
    }
    if (seen.has(d)) continue;
    seen.add(d);
    bars.push({ d, c: close });
  }
  if (bars.length < minBars) throw new Error(`${symbol}: 일봉이 ${bars.length}개뿐이다`);
  return { bars, gaps: gaps.filter((d) => !seen.has(d)) };
}

/** 예보 지표(src/lib/forecast.ts 의 INDICATORS)마다의 야후 종목 기호 */
export const US_SYMBOLS = {
  spx: '^GSPC',
  ndq: '^IXIC',
  dow: '^DJI',
  rut: '^RUT',
  semi: '^SOX',
  ewy: 'EWY',
  eem: 'EEM',
  ewt: 'EWT',
  ewj: 'EWJ',
  hyg: 'HYG',
  vix: '^VIX',
  oil: 'CL=F',
  dxy: 'DX-Y.NYB',
  tnx: '^TNX',
  gold: 'GC=F',
};

/** 받지 못해도 되는 지표의 최대 수. 이보다 많이 빠지면 예보를 만들지 않는다 */
const MAX_MISSING = 3;

/**
 * 필요한 일봉을 모두 받는다. items 는 items.json 의 목록.
 * 코스피와 한국 ETF 는 꼭 있어야 한다. 그 밖의 지표는 몇 개 빠져도 빈 목록으로 두고 계속한다(그 지표는 표를 던지지 않는다).
 * 일봉을 받지 못한 종목은 그날 목록에서 뺀다.
 */
export async function fetchSeries(items) {
  const cache = new Map();
  const get = async (symbol) => {
    if (!cache.has(symbol)) {
      cache.set(symbol, await fetchBars(symbol));
      await new Promise((resolve) => setTimeout(resolve, 300));
    }
    return cache.get(symbol);
  };
  const kospi = await fetchBarsAndGaps('^KS11');
  const series = { kospi: kospi.bars, kospiGaps: kospi.gaps, us: {}, stocks: [] };
  const missing = [];
  for (const [id, symbol] of Object.entries(US_SYMBOLS)) {
    try {
      series.us[id] = await get(symbol);
    } catch (error) {
      if (id === 'ewy') throw error;
      missing.push(id);
      series.us[id] = [];
      console.warn(`지표 ${id}(${symbol})를 받지 못했다: ${error.message ?? error}`);
    }
  }
  if (missing.length > MAX_MISSING) throw new Error(`지표를 ${missing.length}개 받지 못했다: ${missing.join(', ')}`);
  for (const item of items) {
    try {
      series.stocks.push({
        id: item.id,
        name: item.name,
        pairName: item.pairName,
        bars: await get(item.symbol),
        pair: await get(item.pairSymbol),
      });
    } catch (error) {
      console.warn(`종목 ${item.id}를 받지 못해 뺐다: ${error.message ?? error}`);
    }
  }
  if (items.length > 0 && series.stocks.length === 0) throw new Error('종목 일봉을 하나도 받지 못했다');
  return series;
}
