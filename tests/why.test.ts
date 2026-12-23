import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { Bar } from '../data-pipeline/calc.ts';
import { buildWhy } from '../data-pipeline/why-calc.ts';
import type { WhyStock } from '../data-pipeline/why-calc.ts';
import { addDays, isWeekend } from '../src/lib/kst.ts';
import { daysLikeThis, groupRetWithout, marketRet, normalText, parseGroups, parseModel, parseMove, whyHeadline, whyLine, whyOf } from '../src/lib/why.ts';
import type { Groups, WhyModel } from '../src/lib/why.ts';

// 업종 40개. 278 반도체만 크다
const groups: Groups = Object.fromEntries(Array.from({ length: 40 }, (_, i) => [String(260 + i), { n: `업종${i}`, cap: 100 }]));
groups['278'] = { n: '반도체', cap: 10000 };
const flat = (ret: number, semi = ret) => ({ g: { ...Object.fromEntries(Object.keys(groups).map((id) => [id, ret])), '278': semi } });
const model: WhyModel = { g: '278', bm: 1, bg: 1, bs: 1 };

test('업종에서 이 종목을 뺀 등락, 혼자 다 차지하면 견주지 않는다', () => {
  // 시총 100 가운데 40 인 종목이 +10%, 나머지 60 은 0% → 업종 +4%
  assert.ok(Math.abs(groupRetWithout(0.04, 100, 0.1, 40)!) < 1e-12);
  assert.equal(groupRetWithout(0.04, 100, 0.04, 90), null);
});

test('시장 등락: 큰 업종 하나가 시장을 다 차지하지 않는다', () => {
  const m = marketRet(groups, flat(0, 0.1).g)!;
  assert.ok(m > 0 && m < 0.025, String(m)); // 시가총액 가중이면 0.072
  assert.equal(marketRet(groups, {}), null);
});

test('시장이 다 같이 내린 날', () => {
  const why = whyOf(model, 100, -0.031, flat(-0.03), groups)!;
  assert.equal(why.kind, 'market');
  assert.equal(whyHeadline(why), '전국에 비');
  assert.equal(whyLine(why), '시장이 다 같이 내렸어요');
  assert.ok(Math.abs(why.parts.market + why.parts.group + why.parts.own - -0.031) < 1e-12);
});

test('업종만 내린 날, 이 종목만 내린 날', () => {
  const group = whyOf(model, 100, -0.05, flat(0, -0.05), groups)!;
  assert.equal(group.kind, 'group');
  assert.equal(whyHeadline(group), '우리 동네만 비');
  assert.equal(whyLine(group), '반도체가 같이 내렸어요');
  const own = whyOf(model, 100, -0.06, flat(0), groups)!;
  assert.equal(own.kind, 'own');
  assert.equal(own.only, true);
  assert.equal(whyHeadline(own), '우리 집만 비');
  assert.equal(whyHeadline(whyOf(model, 100, 0.06, flat(0), groups)!), '우리 집만 맑음');
});

test('이 종목 몫이 가장 크지만 시장도 내린 날은 "만"이라고 하지 않는다', () => {
  const why = whyOf(model, 100, -0.05, flat(-0.02), groups)!;
  assert.equal(why.kind, 'own');
  assert.equal(why.only, false);
  assert.equal(whyHeadline(why), '우리 집에 더 큰 비');
});

test('업종이 시장보다 덜 올랐을 뿐이면 업종이 내렸다고 하지 않는다', () => {
  const why = whyOf({ g: '278', bm: 0.2, bg: 1, bs: 1 }, 100, -0.02, flat(0.04, 0.005), groups)!;
  assert.equal(why.kind, 'group');
  assert.equal(whyLine(why), '반도체가 시장보다 약했어요');
});

test('작게 움직인 날, 섞인 날, 값이 없는 날', () => {
  assert.equal(whyOf(model, 100, -0.009, flat(-0.03), groups)!.kind, 'calm');
  const mixed = whyOf({ g: '278', bm: 1, bg: 0, bs: 1 }, 100, -0.045, flat(-0.015, -0.015), groups)!;
  assert.equal(mixed.kind, 'mixed');
  assert.equal(whyOf(null, 100, -0.05, flat(0), groups), null);
  assert.equal(whyOf(model, 100, -0.05, null, groups), null);
});

test('견줄 업종이 없으면 시장과 이 종목으로만 나눈다', () => {
  const why = whyOf({ g: null, bm: 1, bg: 0, bs: 0 }, 100, -0.05, flat(-0.01), groups)!;
  assert.equal(why.groupName, null);
  assert.equal(why.parts.group, 0);
  assert.equal(why.kind, 'own');
});

test('평년값: 같은 방향으로 이만큼 움직인 날만 센다', () => {
  const closes = [100];
  for (let i = 0; i < 200; i += 1) closes.push(closes[closes.length - 1] * (i % 20 === 0 ? 0.94 : i % 20 === 1 ? 1.07 : 1));
  assert.deepEqual(daysLikeThis(closes, -0.05), { n: 10, days: 200 });
  assert.deepEqual(daysLikeThis(closes, 0.08), { n: 0, days: 200 });
  assert.equal(daysLikeThis(closes.slice(0, 100), -0.05), null);
  assert.equal(normalText({ n: 54, days: 249 }, false).tag, '흔한 일');
  assert.equal(normalText({ n: 7, days: 249 }, false).tag, '가끔 있는 일');
  assert.equal(normalText({ n: 3, days: 249 }, true).text, '이만큼 오른 날은 최근 1년에 3일 있었어요.');
  assert.equal(normalText({ n: 0, days: 249 }, true).tag, '드문 일');
});

test('형식 검사: 틀린 값은 버린다', () => {
  assert.deepEqual(parseModel([278, 1.1, 1, 0.5]), { g: '278', bm: 1.1, bg: 1, bs: 0.5 });
  assert.equal(parseModel([0, 1, 0, 0])!.g, null);
  for (const bad of [undefined, [278, 1, 1], [278, 9, 1, 1], ['278', 1, 1, 1]]) assert.equal(parseModel(bad), null);
  assert.equal(parseGroups({ '278': { n: '반도체', cap: 0 } }), null);
  assert.equal(parseMove({ d: '2026-12-23', g: { '278': 0.01 }, up: 1, down: 2 }), null); // 업종이 너무 적다
  assert.equal(parseMove({ g: flat(0.01).g, up: 1638, down: 916 }, '2026-12-23')!.d, '2026-12-23');
  assert.equal(parseMove({ g: flat(0.01).g, up: 1638, down: 916 }), null); // 날짜가 없다
});

test('데이터 만들기: 시장을 두 배로 따라가는 종목의 값을 되찾는다', () => {
  const days: string[] = [];
  for (let day = '2026-06-01'; days.length < 130; day = addDays(day, 1)) if (!isWeekend(day)) days.push(day);
  const path = (rets: number[]): Bar[] => {
    let c = 10000;
    return days.map((d, i) => ({ d, c: (c *= 1 + (i === 0 ? 0 : rets[i])) }));
  };
  const market = days.map((_, i) => 0.012 * Math.sin(i * 1.7));
  const stocks: WhyStock[] = [];
  for (let g = 0; g < 10; g += 1) for (let k = 0; k < 5; k += 1) stocks.push({ code: `00${g}${k}00`, cap: 100, group: String(280 + g), bars: path(market) });
  stocks.push({ code: '999990', cap: 1, group: null, bars: path(market.map((r, i) => (i === days.length - 1 ? -0.1 : r * 2))) });
  const asOf = days.at(-1)!;
  const why = buildWhy(stocks, { '280': '부동산' }, asOf);
  assert.equal(why.move.d, asOf);
  assert.equal(why.groups['280'].n, '부동산');
  const model2 = why.models.get('999990')!;
  assert.equal(model2.g, null);
  assert.ok(Math.abs(model2.bm - 2) < 0.05, String(model2.bm)); // 마지막 날의 -10% 는 재는 데 쓰지 않는다
  assert.throws(() => buildWhy(stocks, {}, '2030-01-01'));
});
