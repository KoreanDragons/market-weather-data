import assert from 'node:assert/strict';
import { test } from 'node:test';
import { deflateRawSync } from 'node:zlib';

import {
  commonCodeOf,
  corpMapOf,
  corpPairsOf,
  dartAmount,
  disclosuresOf,
  dividendsOf,
  financialsOf,
  hasConsolidated,
  mergeDisclosures,
  ownersFinancials,
  ownersOf,
  unzipFirst,
} from '../data-pipeline/dart-calc.ts';

/** 파일 하나가 든 zip(deflate)을 만든다 */
function zipOf(name: string, text: string): Uint8Array {
  const data = deflateRawSync(Buffer.from(text, 'utf8'));
  const nameBuf = Buffer.from(name);
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(8, 8);
  local.writeUInt32LE(data.length, 18);
  local.writeUInt16LE(nameBuf.length, 26);
  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt16LE(8, 10);
  central.writeUInt32LE(data.length, 20);
  central.writeUInt16LE(nameBuf.length, 28);
  central.writeUInt32LE(0, 42);
  const cdOffset = local.length + nameBuf.length + data.length;
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(central.length + nameBuf.length, 12);
  end.writeUInt32LE(cdOffset, 16);
  return Buffer.concat([local, nameBuf, data, central, nameBuf, end]);
}

test('고유번호 묶음: zip 을 풀어 상장사만 종목코드 → 고유번호', () => {
  const xml = `<result>
<list><corp_code>00126380</corp_code><corp_name>삼성전자</corp_name><stock_code>005930</stock_code></list>
<list><corp_code>00999999</corp_code><corp_name>비상장</corp_name><stock_code> </stock_code></list>
</result>`;
  const text = unzipFirst(zipOf('CORPCODE.xml', xml)).toString('utf8');
  assert.deepEqual(corpMapOf(text), { '005930': '00126380' });
});

test('금액 글자', () => {
  assert.equal(dartAmount('1,234,000'), 1234000);
  assert.equal(dartAmount('-5,000'), -5000);
  assert.equal(dartAmount('-'), null);
  assert.equal(dartAmount(undefined), null);
});

const NI = '당기순이익(손실)';

test('최근 1년 순이익 = 직전 연간 + 올해 누적 − 작년 같은 기간 누적, 연결을 먼저', () => {
  const annual = [
    { fs_div: 'OFS', sj_div: 'IS', account_nm: NI, thstrm_amount: '999' },
    { fs_div: 'CFS', sj_div: 'IS', account_nm: NI, thstrm_amount: '45,000' },
    { fs_div: 'CFS', sj_div: 'BS', account_nm: '자본총계', thstrm_amount: '400,000' },
  ];
  const q3 = [
    { fs_div: 'CFS', sj_div: 'IS', account_nm: NI, thstrm_amount: '80,000', thstrm_add_amount: '194,000', frmtrm_add_amount: '25,600' },
    { fs_div: 'CFS', sj_div: 'BS', account_nm: '자본총계', thstrm_amount: '520,000' },
  ];
  assert.deepEqual(financialsOf(annual, { rows: q3, year: 2026, code: '11014' }, 2025), { ni: 213400, equity: 520000, basis: '2026년 3분기' });
  // 분기 보고서가 아직 없으면 연간 그대로
  assert.deepEqual(financialsOf(annual, null, 2025), { ni: 45000, equity: 400000, basis: '2025년 연간' });
  // 별도만 있는 회사
  const ofsOnly = [{ fs_div: 'OFS', sj_div: 'IS', account_nm: '당기순이익', thstrm_amount: '-10' }];
  assert.equal(financialsOf(ofsOnly, null, 2025)?.ni, -10);
  assert.equal(financialsOf(null, null, 2025), null);
});

test('배당: 보통주·우선주 주당 현금배당금', () => {
  const rows = [
    { se: '주당액면가액(원)', stock_knd: '', thstrm: '100' },
    { se: '주당 현금배당금(원)', stock_knd: '보통주', thstrm: '1,446' },
    { se: '주당 현금배당금(원)', stock_knd: '우선주', thstrm: '1,447' },
  ];
  assert.deepEqual(dividendsOf(rows), { common: 1446, pref: 1447 });
  assert.deepEqual(dividendsOf([{ se: '주당 현금배당금(원)', stock_knd: '보통주', thstrm: '-' }]), { common: null, pref: null });
});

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

test('지주회사: 비지배지분을 뺀 지배기업 소유주 몫으로 다시 계산', () => {
  // SK 2025 연간·2026 3분기 연결 재무제표에서 옮긴 값(조 원 단위로 줄임)
  const annual = ownersOf([
    { sj_div: 'BS', account_id: 'ifrs-full_EquityAttributableToOwnersOfParent', account_nm: '지배기업소유주에 귀속되는 자본', thstrm_amount: '25,187' },
    { sj_div: 'CIS', account_id: 'ifrs-full_ComprehensiveIncomeAttributableToOwnersOfParent', account_nm: '지배기업소유주지분', thstrm_amount: '1,608' },
    { sj_div: 'CIS', account_id: 'ifrs-full_ProfitLoss', account_nm: '연결당기순이익', thstrm_amount: '3,555' },
    { sj_div: 'CIS', account_id: 'ifrs-full_ProfitLossAttributableToOwnersOfParent', account_nm: '지배기업소유주지분', thstrm_amount: '1,597' },
    { sj_div: 'SCE', account_id: 'ifrs-full_ProfitLoss', account_nm: '연결당기순이익', thstrm_amount: '9' },
  ]);
  assert.deepEqual(annual, { cum: 1597, prevCum: null, equity: 25187 });
  const q3 = ownersOf([
    { sj_div: 'BS', account_id: 'ifrs-full_EquityAttributableToOwnersOfParent', thstrm_amount: '40,657' },
    { sj_div: 'CIS', account_id: 'ifrs-full_ProfitLossAttributableToOwnersOfParent', thstrm_amount: '5,626', thstrm_add_amount: '14,971', frmtrm_add_amount: '3,847' },
  ]);
  assert.deepEqual(ownersFinancials(annual!, q3, '2026년 3분기'), { ni: 1597 + 14971 - 3847, equity: 40657, basis: '2026년 3분기' });
  assert.deepEqual(ownersFinancials(annual!, null, '2025년 연간'), { ni: 1597, equity: 25187, basis: '2025년 연간' });
  // 표준 계정 코드를 쓰지 않은 회사는 이름으로 찾는다
  assert.equal(ownersOf([{ sj_div: 'IS', account_id: '-표준계정코드 미사용-', account_nm: '지배기업의 소유주에게 귀속되는 당기순이익', thstrm_amount: '7' }])?.cum, 7);
  assert.equal(ownersOf([{ sj_div: 'IS', account_id: 'ifrs-full_ProfitLoss', account_nm: '당기순이익', thstrm_amount: '7' }]), null);
  assert.equal(hasConsolidated([{ fs_div: 'OFS' }]), false);
  assert.equal(hasConsolidated([{ fs_div: 'OFS' }, { fs_div: 'CFS' }]), true);
});

test('공시에서 고유번호 모으기', () => {
  assert.deepEqual(corpPairsOf([{ stock_code: '005930', corp_code: '00126380' }, { stock_code: '', corp_code: '00999999' }, { stock_code: '000660', corp_code: 'x' }]), {
    '005930': '00126380',
  });
});
