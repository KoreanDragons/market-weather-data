import assert from 'node:assert/strict';
import { test } from 'node:test';

import { bucketOf, kospiCall, NO_OVERNIGHT, outcomeOf, tallyVotes, VOTERS } from '../src/lib/forecast.ts';
import type { Overnight, VoterKey } from '../src/lib/forecast.ts';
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

/** 표를 던지는 지표 가운데 앞의 ups 개는 오름 표, 그다음 downs 개는 내림 표, 나머지는 값이 없다 */
function night(ups: number, downs: number, extra: Partial<Overnight> = {}): Overnight {
  const overnight: Overnight = { ...NO_OVERNIGHT, oil: 0, dxy: 0, tnx: 0, gold: 0 };
  // 변동성 지수는 맨 뒤에 있고, 내려야 오름 표다
  const ids = VOTERS.map((def) => def.id as VoterKey);
  ids.forEach((id, index) => {
    const vote = index < ups ? 1 : index < ups + downs ? -1 : 0;
    if (vote !== 0) overnight[id] = (id === 'vix' ? -vote : vote) * 0.004;
  });
  return { ...overnight, ...extra };
}

test('표: 오르면 오름 표, 변동성 지수는 거꾸로, 0%와 값 없음과 참고 지표는 표가 없다', () => {
  assert.equal(VOTERS.length, 11);
  assert.deepEqual(tallyVotes({ ...NO_OVERNIGHT, spx: 0.01, ndq: -0.01, vix: 0.05, dow: 0, oil: 0.05, gold: -0.05 }), { up: 1, down: 2 });
  assert.deepEqual(tallyVotes({ ...NO_OVERNIGHT, vix: -0.05 }), { up: 1, down: 0 });
});

test('코스피 예보: 표가 많은 쪽이 방향이고, 80% 이상 몰리면 맑음·비', () => {
  assert.deepEqual(pick(kospiCall(night(11, 0))), ['up', 'sunny']);
  assert.deepEqual(pick(kospiCall(night(9, 2))), ['up', 'sunny']);
  assert.deepEqual(pick(kospiCall(night(8, 3))), ['up', 'partly']);
  assert.deepEqual(pick(kospiCall(night(6, 5))), ['up', 'partly']);
  assert.deepEqual(pick(kospiCall(night(5, 6))), ['down', 'cloudy']);
  assert.deepEqual(pick(kospiCall(night(3, 8))), ['down', 'cloudy']);
  assert.deepEqual(pick(kospiCall(night(2, 9))), ['down', 'rain']);
  assert.deepEqual(kospiCall(night(8, 3)).votes, { up: 8, down: 3 });
});

test('코스피 예보: 값이 빠진 지표는 빼고 센다', () => {
  // 다섯 개만 표를 던졌고 넷이 오름: 80% 라 맑음
  assert.deepEqual(pick(kospiCall(night(4, 1))), ['up', 'sunny']);
  assert.deepEqual(pick(kospiCall(night(3, 2))), ['up', 'partly']);
});

test('코스피 예보: 표가 같으면 한국 ETF 를 따른다', () => {
  // night(5, 5) 에서 한국 ETF(여섯째)는 내림 표다
  assert.deepEqual(pick(kospiCall(night(5, 5))), ['down', 'cloudy']);
  assert.deepEqual(pick(kospiCall(night(5, 5, { ewy: null, vix: -0.01 }))), ['up', 'partly']); // 5:4
  // 한국 ETF 가 표를 못 던졌는데 동수면 예보가 없다
  assert.deepEqual(pick(kospiCall(night(5, 5, { ewy: null, vix: 0.01 }))), [null, 'none']); // 5:5 (변동성 지수가 내림 표)
});

test('코스피 예보: 내림이고 위험 점수 −2.5 이하면 천둥', () => {
  assert.deepEqual(pick(kospiCall(night(0, 11, { ewy: -0.02, oil: 0.03, vix: 0.2 }))), ['down', 'storm']);
  assert.deepEqual(pick(kospiCall(night(0, 11, { ewy: -0.02, oil: 0.03 }))), ['down', 'rain']);
  // 오름 쪽이면 위험 신호가 겹쳐도 천둥이 아니다
  assert.deepEqual(pick(kospiCall(night(8, 3, { ewy: -0.02, oil: 0.03, vix: 0.2 }))).at(1), 'partly');
});

test('코스피 예보: 미국장이 쉬어 표가 하나도 없으면 예보 없음', () => {
  assert.deepEqual(pick(kospiCall(night(0, 0))), [null, 'none']);
  assert.deepEqual(pick(kospiCall({ ...NO_OVERNIGHT, spx: 0, ndq: 0, ewy: 0 })), [null, 'none']);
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
