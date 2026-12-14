// 종목 데이터 파일을 만든다:
//   node data-pipeline/stocks.mjs --out <폴더> [--cache <폴더>] [--now <ISO 시각>] [--limit <종목 수>] [--budget <분>]
// 코스피·코스닥 전 종목(ETF·ETN·리츠 제외)의 <폴더>/stocks.json 과 <폴더>/s/<코드>.json 을 쓴다.
//
// 어디서 무엇을 받나
// - 네이버 증권: 전 종목 목록과 종가, 일봉(차트·1년 수익률·간밤 짝 지표 통계), 52주 범위, 투자자별 순매수
// - 금융감독원 DART(OPEN_DART_API_KEY): 최근 1년 순이익·자본총계(PER·PBR), 주당 배당금, 최근 공시
// - 야후: 짝 지표 후보인 미국 지수·종목의 일봉
//
// 매번 전부 받지 않는다. --cache 폴더(GitHub Actions 캐시)에 쌓아 두고 바뀐 것만 받는다.
// - 일봉: 처음 한 번 5년 치. 그 뒤에는 목록의 종가를 이어 붙이고, 전일 종가가 어긋나면(액면분할 등) 다시 받는다
// - 52주·순매수: 종가 날짜가 바뀌었을 때만
// - 재무: 6일마다 / 지배주주 몫: 새 보고서가 나온 회사만 / 배당: 종목마다 30일마다 / 공시: 돌 때마다 지난번 뒤로
// - DART 는 한 번에 22분까지만 쓰고, 연결 재무제표·배당은 각 10분까지만 받는다(처음 채우는 데 하루쯤 걸린다)
// 처음 캐시를 채우는 날은 오래 걸리므로 --budget(기본 30분)이 지나면 남은 종목은 다음 번에 받는다.
// 장 마감 뒤(16:35 KST)에 돌면 그날 종가가 들어가고, 아침(06:40 KST)에 돌면 간밤 미국장 등락이 붙는다.
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

import { finalBars, nextTradingDay, usBarFinalMs } from './calc.ts';
import { commonCodeOf, dividendsOf, financialsOf, hasConsolidated, mergeDisclosures, ownersFinancials, ownersOf } from './dart-calc.ts';
import { dartBlocked, dartKey, fetchCorpMap, fetchDisclosures, fetchDividend, fetchFullConsolidated, fetchMultiAcnt } from './dart.mjs';
import { fetchHistory, fetchIntegration, fetchListing } from './naver.mjs';
import { buildStock, fundamentalsOf, historyNeed, mergeBars, NO_FUNDAMENTALS, overnightAfter, PAIRS, prevTradingDay, STAT_YEARS } from './stocks-calc.ts';
import { addDays, kstDay } from '../src/lib/kst.ts';
import { parseStockDetail, parseStockList } from '../src/lib/stocks.ts';
import { fetchBars } from './yahoo.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
/** 네이버에 동시에 보내는 요청 수. 부담을 주지 않게 작게 둔다 */
const NAVER_CONCURRENCY = 4;
/** 받으려다 실패한 비율이 이보다 크면 파일을 쓰지 않는다(앱은 지난 파일을 계속 본다) */
const MAX_FAIL_SHARE = 0.2;
const DAY_MS = 86_400_000;

function argOf(name) {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const ymd = (day) => day.replaceAll('-', '');

async function readJson(file, fallback) {
  try {
    return JSON.parse(await readFile(file, 'utf8'));
  } catch {
    return fallback;
  }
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
const cacheDir = path.resolve(argOf('--cache') ?? path.join(here, '.cache'));
const nowMs = argOf('--now') ? Date.parse(argOf('--now')) : Date.now();
if (!Number.isFinite(nowMs)) throw new Error('--now 값을 읽지 못했다');
const limit = argOf('--limit') ? Number(argOf('--limit')) : Infinity;
const deadline = Date.now() + Number(argOf('--budget') ?? 30) * 60_000;
const holidays = new Set(JSON.parse(await readFile(path.join(here, 'holidays.json'), 'utf8')));
const timeLeft = () => deadline - Date.now();
await mkdir(path.join(cacheDir, 'hist'), { recursive: true });

// 1. 전 종목 목록과 종가
const listing = [];
for (const [category, market] of [['KOSPI', 'KS'], ['KOSDAQ', 'KQ']]) listing.push(...(await fetchListing(category, market)));
if (listing.length < 1500) throw new Error(`종목 목록을 ${listing.length}개밖에 받지 못했다`);
// 종가의 날짜: 가장 많은 종목이 가리키는 거래 시각의 날짜(한국 시간)
const dayCount = new Map();
for (const { tradedAt } of listing) {
  const day = typeof tradedAt === 'string' ? tradedAt.slice(0, 10) : null;
  if (day && /^\d{4}-\d{2}-\d{2}$/.test(day)) dayCount.set(day, (dayCount.get(day) ?? 0) + 1);
}
const asOf = [...dayCount.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
if (!asOf) throw new Error('종가 날짜를 알 수 없다');
// 큰 종목부터 처리한다(시간이 모자라면 작은 종목이 다음 번으로 밀린다)
const universe = listing.sort((a, b) => b.row.cap - a.row.cap).slice(0, Math.min(listing.length, limit));
const prevDay = prevTradingDay(asOf, holidays);
const since = addDays(asOf, -365 * STAT_YEARS - 20);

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

// 3. DART: 재무·공시·배당. 키가 없거나 실패하면 쌓아 둔 값을 그대로 쓴다
const dartFile = path.join(cacheDir, 'dart.json');
const dart = await readJson(dartFile, {});
dart.fin ??= { at: null, data: {} };
dart.own ??= {};
dart.div ??= {};
dart.disc ??= { until: null, data: {} };
// 종목코드 → 고유번호. 공시에서 모으고, 고유번호 묶음 전체는 남는 시간에만 받는다(러너에서 몇 분 걸린다)
dart.corps ??= { map: {}, fullAt: null, tryAt: null };
const key = dartKey();
const year = Number(asOf.slice(0, 4));
const ageDays = (iso) => (iso ? (nowMs - Date.parse(iso)) / DAY_MS : Infinity);
const corpOf = (code) => dart.corps.map[code] ?? null;
const dartLog = [];
if (!key) {
  console.warn('OPEN_DART_API_KEY 가 없어 재무·배당·공시를 새로 받지 않는다');
} else {
  try {
    // DART 는 22분까지만 쓴다(네이버 일봉·수급에 시간을 남긴다). 러너에서는 호출 하나에 0.8초쯤 걸린다
    const dartDeadline = Math.min(deadline - 8 * 60_000, Date.now() + 22 * 60_000);
    // 공시: 지난번 받은 날부터 오늘까지(처음이면 최근 45일: 11월 중순 분기보고서가 들어가 거의 모든 상장사의 고유번호도 모인다)
    const today = kstDay(nowMs);
    const from = dart.disc.until && dart.disc.until > addDays(today, -85) ? dart.disc.until : addDays(today, -45);
    const added = await fetchDisclosures(ymd(from), ymd(today), key);
    for (const [code, items] of Object.entries(added.byCode)) dart.disc.data[code] = mergeDisclosures(dart.disc.data[code], items);
    Object.assign(dart.corps.map, added.corps);
    dart.disc.until = today;
    dartLog.push(`공시 ${from}~${today} ${Object.keys(added.byCode).length}개 회사`);

    const commons = universe.map(({ row }) => row.code).filter((code) => corpOf(code));

    // 재무: 직전 사업연도 연간 + 그 뒤 가장 최근 분기. 직전 연도 사업보고서가 아직 없으면 한 해 더 앞을 쓴다.
    // 6일마다, 또는 고유번호를 아는 회사가 10% 넘게 늘었을 때 다시 계산한다
    if (ageDays(dart.fin.at) > 6 || commons.length > (dart.fin.n ?? 0) * 1.1) {
      const corps = (codes) => codes.map(corpOf);
      const annual = await fetchMultiAcnt(corps(commons), year - 1, '11011', key);
      const older = commons.filter((code) => !annual[code]);
      const annualOld = older.length > 0 ? await fetchMultiAcnt(corps(older), year - 2, '11011', key) : {};
      const latest = {};
      for (const [group, y] of [[commons.filter((c) => annual[c]), year], [older.filter((c) => annualOld[c]), year - 1]]) {
        let left = group;
        for (const code of ['11014', '11012', '11013']) {
          if (left.length === 0) break;
          const got = await fetchMultiAcnt(corps(left), y, code, key);
          for (const c of left) if (got[c]) latest[c] = { rows: got[c], year: y, code };
          left = left.filter((c) => !got[c]);
        }
      }
      // 연결재무제표가 있는 회사는 아래에서 지배기업 소유주 몫으로 다시 계산한다(지주회사의 비지배지분을 뺀다)
      const data = {};
      for (const code of commons) {
        const rows = annual[code] ?? annualOld[code];
        if (!rows) continue;
        const annualYear = annual[code] ? year - 1 : year - 2;
        const fin = financialsOf(rows, latest[code] ?? null, annualYear);
        if (!fin) continue;
        const l = latest[code];
        data[code] = { ...fin, annualYear, latest: l ? `${l.year}-${l.code}` : null, cfs: hasConsolidated(rows) };
      }
      if (Object.keys(data).length < commons.length * 0.5) throw new Error(`재무를 ${Object.keys(data).length}/${commons.length}개만 계산했다`);
      dart.fin = { at: new Date(nowMs).toISOString(), n: commons.length, data };
      dartLog.push(`재무 ${Object.keys(data).length}/${commons.length}`);
    }

    // 지배기업 소유주 몫: 회사마다 연간·최근 분기 연결 전체 재무제표. 새 보고서가 나왔을 때만 받는다. 10분까지만 쓴다
    const ownDeadline = Math.min(dartDeadline, Date.now() + 10 * 60_000);
    const wanted = (code) => {
      const fin = dart.fin.data[code];
      return fin?.cfs ? [`${fin.annualYear}-11011`, fin.latest].filter(Boolean) : [];
    };
    const ownDue = commons.filter((code) => wanted(code).some((k) => !(k in (dart.own[code] ?? {}))));
    let ownDone = 0;
    await pool(ownDue, 1, async (code) => {
      if (Date.now() > ownDeadline) return;
      const keep = {};
      try {
        for (const k of wanted(code)) {
          if (k in (dart.own[code] ?? {})) {
            keep[k] = dart.own[code][k];
            continue;
          }
          const [y, report] = k.split('-');
          keep[k] = ownersOf(await fetchFullConsolidated(corpOf(code), y, report, key));
        }
        dart.own[code] = keep;
        ownDone += 1;
      } catch (error) {
        console.warn(`${code} 연결 재무제표를 받지 못했다: ${error.message ?? error}`);
      }
    });
    dartLog.push(`지배주주 몫 ${ownDone}/${ownDue.length}`);

    // 배당: 종목마다 30일에 한 번. 시간을 10분까지만 쓴다(처음엔 며칠에 나눠 채운다)
    const divDeadline = Math.min(dartDeadline, Date.now() + 10 * 60_000);
    const due = commons.filter((code) => ageDays(dart.div[code]?.at) > 30);
    let done = 0;
    await pool(due, 1, async (code) => {
      if (Date.now() > divDeadline) return;
      try {
        let rows = await fetchDividend(corpOf(code), year - 1, key);
        if (rows.length === 0) rows = await fetchDividend(corpOf(code), year - 2, key);
        const { common, pref } = dividendsOf(rows);
        // 사업보고서가 있는데 배당금이 비었으면 배당하지 않은 것이다
        dart.div[code] = { at: new Date(nowMs).toISOString(), common: rows.length > 0 ? (common ?? 0) : null, pref };
        done += 1;
      } catch (error) {
        console.warn(`${code} 배당을 받지 못했다: ${error.message ?? error}`);
      }
    });
    dartLog.push(`배당 ${done}/${due.length}`);
    if (dartBlocked()) dartLog.push('연결이 끊겨 도중에 멈춤');

    // 고유번호 묶음 전체: 30일에 한 번, 하루에 한 번만 시도, DART 시간이 6분 넘게 남았을 때만. 실패해도 그만이다
    const left = dartDeadline - Date.now();
    if (ageDays(dart.corps.fullAt) > 30 && ageDays(dart.corps.tryAt) > 1 && left > 6 * 60_000 && !dartBlocked()) {
      dart.corps.tryAt = new Date(nowMs).toISOString();
      try {
        Object.assign(dart.corps.map, await fetchCorpMap(key, Math.min(540_000, left - 60_000)));
        dart.corps.fullAt = new Date(nowMs).toISOString();
        dartLog.push(`고유번호 묶음 ${Object.keys(dart.corps.map).length}개`);
      } catch (error) {
        dartLog.push(`고유번호 묶음 못 받음(${error.message ?? error})`);
      }
    }
  } catch (error) {
    console.warn(`DART 를 받다 멈췄다(쌓아 둔 값을 쓴다): ${error.message ?? error}`);
    dartLog.push(`도중에 멈춤(${error.message ?? error})`);
  }
  await writeFile(dartFile, `${JSON.stringify(dart)}\n`);
}

/** 회사 하나의 재무. 연결 회사는 지배기업 소유주 몫을 받아 뒀으면 그것으로, 아니면 전체 순이익으로 */
function financialsFor(code) {
  const fin = dart.fin.data[code];
  if (!fin) return null;
  const plain = { ni: fin.ni, equity: fin.equity, basis: fin.basis };
  if (!fin.cfs) return plain;
  const own = dart.own[code] ?? {};
  const annual = own[`${fin.annualYear}-11011`];
  const latest = fin.latest ? own[fin.latest] : null;
  if (!annual || (fin.latest && !latest)) return plain;
  return ownersFinancials(annual, latest, fin.basis);
}

/** 종목 하나의 DART 값. 우선주는 보통주 회사의 배당(우선주)과 공시를 쓰고 PER·PBR 은 싣지 않는다 */
function dartInfoOf(code) {
  const parent = !corpOf(code) ? commonCodeOf(code) : null;
  if (parent && corpOf(parent)) {
    const div = dart.div[parent];
    return { fin: null, dps: div ? (div.pref ?? (div.common === null ? null : 0)) : null, disc: dart.disc.data[parent] ?? [] };
  }
  return { fin: financialsFor(code), dps: dart.div[code]?.common ?? null, disc: dart.disc.data[code] ?? [] };
}

// 4. 종목마다 일봉과 52주·순매수(네이버). 쌓아 둔 것을 쓰고 모자란 것만 받는다
const naverFile = path.join(cacheDir, 'naver.json');
const naverInfo = await readJson(naverFile, {});
let tried = 0;
let failed = 0;
let skipped = 0;
const built = await pool(universe, NAVER_CONCURRENCY, async ({ row, prevClose }) => {
  const histFile = path.join(cacheDir, 'hist', `${row.code}.json`);
  const hist = await readJson(histFile, { checked: null, bars: [] });
  let bars = hist.bars.map(([d, c]) => ({ d, c }));
  let fetched = false;
  if (hist.checked !== asOf) {
    const need = historyNeed(bars, asOf, prevDay, prevClose);
    if (need !== 'ok' && timeLeft() <= 0) {
      skipped += 1;
    } else {
      try {
        if (need === 'gap') {
          tried += 1;
          const last = bars.filter((bar) => bar.d < asOf).at(-1).d;
          bars = mergeBars(bars, await fetchHistory(row.code, ymd(last), ymd(asOf)), since);
          fetched = true;
        }
        if (need === 'full' || (need === 'gap' && historyNeed(bars, asOf, prevDay, prevClose) === 'full')) {
          tried += 1;
          bars = mergeBars([], await fetchHistory(row.code, ymd(since), ymd(asOf)), since);
          fetched = true;
        }
        // 오늘 종가는 목록 값으로 붙인다(일봉 주소는 장 마감 직후 늦게 바뀐다)
        bars = mergeBars(bars, [{ d: asOf, c: row.price }], since);
        await writeFile(histFile, JSON.stringify({ checked: asOf, bars: bars.map(({ d, c }) => [d, c]) }));
      } catch (error) {
        failed += 1;
        console.warn(`${row.name}(${row.code}) 일봉을 받지 못했다: ${error.message ?? error}`);
      }
    }
  }

  let info = naverInfo[row.code];
  if (info?.at !== asOf && timeLeft() > 0) {
    tried += 1;
    try {
      info = { at: asOf, ...fundamentalsOf(await fetchIntegration(row.code)) };
      naverInfo[row.code] = info;
      fetched = true;
    } catch (error) {
      failed += 1;
      console.warn(`${row.name}(${row.code}) 종목 정보를 받지 못했다: ${error.message ?? error}`);
    }
  }
  if (fetched) await sleep(100);
  const fundamentals = info ? { hi52: info.hi52, lo52: info.lo52, flows: info.flows } : NO_FUNDAMENTALS;
  return buildStock({ listing: row, asOf, bars, fundamentals, dart: dartInfoOf(row.code), usById, nowMs, holidays });
});
await writeFile(naverFile, `${JSON.stringify(naverInfo)}\n`);
if (tried >= 50 && failed > tried * MAX_FAIL_SHARE) throw new Error(`네이버에서 ${failed}/${tried}번 받지 못했다`);

// 5. 검사하고 쓴다. 앱이 받을 수 없는 파일은 올리지 않는다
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

const count = (test) => built.filter(({ detail }) => test(detail)).length;
console.log(
  [
    `종가 날짜 ${asOf} · 다음 장 ${nextTradingDay(asOf, holidays)} · 간밤 미국장 ${usDate ?? '아직'}`,
    `종목 ${list.length}개 · 받기 ${tried}번(실패 ${failed}) · 시간이 모자라 미룬 일봉 ${skipped}`,
    `차트 있음 ${count((d) => d.chart.length > 1)} · 짝 지표 ${count((d) => d.pair)} · PER ${count((d) => d.per !== null)} · PBR ${count((d) => d.pbr !== null)} · 배당 ${count((d) => d.div !== null)} · 공시 ${count((d) => d.disc.length > 0)}`,
    dartLog.length > 0 ? `DART: ${dartLog.join(' · ')}` : 'DART: 새로 받지 않음',
  ].join('\n'),
);
