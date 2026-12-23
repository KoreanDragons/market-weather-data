import assert from 'node:assert/strict';
import { test } from 'node:test';

import { fillGaps, lastOfDay } from '../data-pipeline/calc.ts';
import { overnightAll } from '../data-pipeline/stocks-calc.ts';
import { buildWhy } from '../data-pipeline/why-calc.ts';
import { addDays } from '../src/lib/kst.ts';

test('빈 날은 시간봉의 그날 마지막 값으로 채우고, 값이 없는 날(휴장)은 비워 둔다', () => {
  const t = (iso: string) => Date.parse(iso) / 1000;
  const values = lastOfDay([t('2026-12-22T14:30:00Z'), t('2026-12-22T20:30:00Z'), t('2026-12-23T14:30:00Z')], [100, 95, null], -5 * 3600);
  assert.deepEqual([...values], [['2026-12-22', 95]]);
  const bars = [{ d: '2026-12-21', c: 101 }, { d: '2026-12-23', c: 97 }];
  assert.deepEqual(fillGaps(bars, ['2026-12-22', '2026-12-25'], values).map((bar) => bar.c), [101, 95, 97]);
});

test('간밤 미국장: 그날 장이 열리기 전 밤과 다음 장이 열리기 전 밤을 따로 잰다', () => {
  const bars = [{ d: '2026-12-21', c: 100 }, { d: '2026-12-22', c: 97 }, { d: '2026-12-23', c: 99.91 }];
  const early = overnightAll({ ndq: bars.slice(0, 2) }, '2026-12-23', Date.parse('2026-12-23T20:10:00+09:00'), new Set());
  assert.deepEqual(early, { before: { ndq: -0.03 }, after: null });
  const morning = overnightAll({ ndq: bars }, '2026-12-23', Date.parse('2026-12-24T06:40:00+09:00'), new Set());
  assert.deepEqual(morning.after, { ndq: 0.03 });
});

test('마지막 날의 업종 등락은 일봉이 아니라 네이버가 준 등락으로 잰다', () => {
  const days = Array.from({ length: 90 }, (_, i) => addDays('2026-09-25', i));
  const stocks = Array.from({ length: 6 }, (_, k) => ({ code: `00000${k}`, cap: 100, group: '273', ret: 0.01, bars: days.map((d, i) => ({ d, c: i === days.length - 1 ? 105 : 100 + ((i + k) % 3) * 0.1 })) }));
  assert.equal(buildWhy(stocks, { 273: '자동차' }, days.at(-1)!).move.g['273'], 0.01);
});
