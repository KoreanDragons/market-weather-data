// 데이터 파일을 만든다: node data-pipeline/build.mjs --out <폴더> [--now <ISO 시각>] [--sample]
// <폴더>/history.json(지난 예보 기록)을 읽고, 야후 일봉을 받아 계산한 뒤
// <폴더>/today.json 과 history.json 을 쓴다. 미국장이 끝난 아침(06:15 KST~개장 전)에 돌리면 예보가 생기고,
// 장 마감 뒤(16:00 KST~)에 돌리면 결과가 붙고 "다음 장"이 그다음 거래일로 넘어간다.
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

import { parseData } from '../src/lib/data.ts';
import { mergeDays } from './calc.ts';
import { fetchIndexCloses } from './naver.mjs';
import { EMPTY_HISTORY, step } from './pipeline.ts';
import { fetchSeries } from './yahoo.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));

function argOf(name) {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

async function readJson(file, fallback) {
  try {
    return JSON.parse(await readFile(file, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT' && fallback !== undefined) return fallback;
    throw error;
  }
}

const outDir = path.resolve(argOf('--out') ?? path.join(here, 'out'));
const nowMs = argOf('--now') ? Date.parse(argOf('--now')) : Date.now();
if (!Number.isFinite(nowMs)) throw new Error('--now 값을 읽지 못했다');

const items = await readJson(path.join(here, 'items.json'));
const holidays = new Set(await readJson(path.join(here, 'holidays.json')));
const history = await readJson(path.join(outDir, 'history.json'), EMPTY_HISTORY);

const series = await fetchSeries(items);
// 야후가 코스피 종가를 빠뜨린 날을 네이버 지수로 채운다. 두 곳 모두 값이 없는 날만 휴장으로 본다
try {
  series.kospi = mergeDays(series.kospi, await fetchIndexCloses('KOSPI'));
} catch (error) {
  // 네이버를 못 받았는데 야후에 최근 빈 날이 있으면 휴장으로 잘못 넘길 수 있어 만들지 않는다(앱은 지난 파일을 본다)
  const recent = series.kospi.at(-10)?.d ?? '';
  const holes = series.kospiGaps.filter((day) => day >= recent);
  if (holes.length > 0) throw new Error(`코스피 종가가 빈 날(${holes.join(', ')})을 채우지 못했다: ${error.message ?? error}`);
  console.warn(`네이버 코스피 지수를 받지 못해 야후 값만 쓴다: ${error.message ?? error}`);
}
const { history: nextHistory, today } = step({
  series,
  history,
  nowMs,
  holidays,
  sample: process.argv.includes('--sample'),
});

// 앱이 받을 수 없는 파일은 올리지 않는다
if (!parseData(JSON.parse(JSON.stringify(today)))) throw new Error('만든 today.json 이 형식 검사를 통과하지 못했다');

await mkdir(outDir, { recursive: true });
await writeFile(path.join(outDir, 'history.json'), `${JSON.stringify(nextHistory)}\n`);
await writeFile(path.join(outDir, 'today.json'), `${JSON.stringify(today)}\n`);

const forecast = today.forecast;
console.log(
  [
    `만든 시각 ${today.generatedAt}`,
    `다음 장 ${today.next?.targetDate}`,
    forecast ? `예보 대상 ${forecast.targetDate} · ${forecast.kospi.level} · ${forecast.kospi.dir ?? '없음'}` : '예보 없음',
    `결과 ${today.results.length}일 · 누적 ${today.record.hit}/${today.record.n}`,
    `지난 10년 ${today.backtest.hit}/${today.backtest.n}`,
  ].join('\n'),
);
