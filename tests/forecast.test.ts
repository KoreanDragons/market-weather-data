import assert from 'node:assert/strict';
import { test } from 'node:test';

import { bucketOf, kospiCall, outcomeOf } from '../src/lib/forecast.ts';
import { computeRegime } from '../src/lib/regime.ts';
import type { Bundle } from '../src/lib/regime.ts';

const calm: Bundle = { ewy: 0, oil: 0, vix: 0, dxy: 0, semi: 0 };

test('위험 신호: 아무것도 안 걸리면 0점 normal', () => {
  assert.deepEqual(computeRegime(calm), { mode: 'normal', score: 0, flags: [] });
});

test('위험 신호: 임계값에 딱 닿으면 걸린다', () => {
  assert.equal(computeRegime({ ...calm, ewy: -0.01 }).score, -1);
  assert.equal(computeRegime({ ...calm, ewy: -0.0099 }).score, 0);
  assert.equal(computeRegime({ ...calm, oil: 0.02 }).score, -1);
  assert.equal(computeRegime({ ...calm, vix: 0.1 }).score, -0.5);
  assert.equal(computeRegime({ ...calm, dxy: 0.006 }).score, -0.5);
  assert.equal(computeRegime({ ...calm, semi: -0.015 }).score, -0.5);
});

test('위험 신호: 방향이 반대면 안 걸린다', () => {
  assert.equal(computeRegime({ ewy: 0.05, oil: -0.05, vix: -0.3, dxy: -0.02, semi: 0.05 }).score, 0);
});

test('위험 신호: 점수 구간(원본 overnight_regime 과 같다)', () => {
  assert.equal(computeRegime({ ...calm, vix: 0.2 }).mode, 'normal'); // -0.5
  assert.equal(computeRegime({ ...calm, ewy: -0.02 }).mode, 'cautious'); // -1.0
  assert.equal(computeRegime({ ...calm, ewy: -0.02, oil: 0.03 }).mode, 'cautious'); // -2.0
  assert.equal(computeRegime({ ...calm, ewy: -0.02, oil: 0.03, vix: 0.2 }).mode, 'risk_off'); // -2.5
  const worst = computeRegime({ ewy: -0.05, oil: 0.05, vix: 0.5, dxy: 0.01, semi: -0.05 });
  assert.equal(worst.score, -3.5);
  assert.equal(worst.mode, 'risk_off');
  assert.deepEqual(worst.flags.map((flag) => flag.id), ['ewy', 'oil', 'vix', 'dxy', 'semi']);
});

test('위험 신호: 값이 없는 지표는 0점', () => {
  assert.equal(computeRegime({ ewy: null, oil: null, vix: null, dxy: null, semi: null }).score, 0);
});

test('코스피 예보: EWY 방향이 예보의 방향', () => {
  assert.deepEqual(pick(kospiCall({ ...calm, ewy: 0.012 })), ['up', 'sunny']);
  assert.deepEqual(pick(kospiCall({ ...calm, ewy: 0.01 })), ['up', 'sunny']);
  assert.deepEqual(pick(kospiCall({ ...calm, ewy: 0.0099 })), ['up', 'partly']);
  assert.deepEqual(pick(kospiCall({ ...calm, ewy: -0.0099 })), ['down', 'cloudy']);
  assert.deepEqual(pick(kospiCall({ ...calm, ewy: -0.01 })), ['down', 'rain']);
});

test('코스피 예보: 내림이고 위험 점수 −2.5 이하면 천둥', () => {
  assert.deepEqual(pick(kospiCall({ ...calm, ewy: -0.02, oil: 0.03, vix: 0.2 })), ['down', 'storm']);
  assert.deepEqual(pick(kospiCall({ ...calm, ewy: -0.02, oil: 0.03 })), ['down', 'rain']);
});

test('코스피 예보: EWY 가 0% 이거나 없으면 예보 없음', () => {
  assert.deepEqual(pick(kospiCall(calm)), [null, 'none']);
  assert.deepEqual(pick(kospiCall({ ...calm, ewy: null })), [null, 'none']);
});

test('구간: 경계', () => {
  assert.equal(bucketOf(-0.02), 0);
  assert.equal(bucketOf(-0.0199), 1);
  assert.equal(bucketOf(-0.01), 1);
  assert.equal(bucketOf(-0.0001), 2);
  assert.equal(bucketOf(0), null);
  assert.equal(bucketOf(null), null);
  assert.equal(bucketOf(0.0099), 3);
  assert.equal(bucketOf(0.01), 4);
  assert.equal(bucketOf(0.02), 5);
});

test('결과: 같으면 보합', () => {
  assert.equal(outcomeOf(100, 101), 'up');
  assert.equal(outcomeOf(100, 99), 'down');
  assert.equal(outcomeOf(100, 100), 'flat');
});

function pick(call: { dir: string | null; level: string }): [string | null, string] {
  return [call.dir, call.level];
}
