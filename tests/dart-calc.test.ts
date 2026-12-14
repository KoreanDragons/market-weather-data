import assert from 'node:assert/strict';
import { test } from 'node:test';

import { commonCodeOf, disclosuresOf, mergeDisclosures } from '../data-pipeline/dart-calc.ts';

test('공시: 종목코드별로 모으고, 합치면 최근 것부터 5개', () => {
  const by = disclosuresOf([
    { stock_code: '005930', report_nm: '  분기보고서   (2026.09) ', rcept_dt: '20261114', rcept_no: '20261114000001' },
    { stock_code: '', report_nm: '비상장', rcept_dt: '20261114', rcept_no: '20261114000002' },
  ]);
  assert.deepEqual(by, { '005930': [{ t: '분기보고서 (2026.09)', d: '2026-11-14', no: '20261114000001' }] });
  const old = Array.from({ length: 5 }, (_, i) => ({ t: `옛 공시 ${i}`, d: '2026-10-01', no: `2026100100000${i}` }));
  const merged = mergeDisclosures(old, [...by['005930'], by['005930'][0]]);
  assert.equal(merged.length, 5);
  assert.equal(merged[0].no, '20261114000001');
  assert.equal(merged.filter((item) => item.no === '20261114000001').length, 1);
});

test('우선주의 보통주 코드', () => {
  assert.equal(commonCodeOf('005935'), '005930');
  assert.equal(commonCodeOf('00104K'), '001040');
  assert.equal(commonCodeOf('005930'), null);
  assert.equal(commonCodeOf('0101C0'), null);
});
