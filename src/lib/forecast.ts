import { computeRegime } from './regime.ts';
import type { RiskFlag, RiskMode } from './regime.ts';

export type Dir = 'up' | 'down';
/** 실제 결과. 종가가 직전 종가와 같으면 보합 */
export type Outcome = Dir | 'flat';
export type Level = 'sunny' | 'partly' | 'cloudy' | 'rain' | 'storm' | 'none';

export const LEVELS: readonly Level[] = ['sunny', 'partly', 'cloudy', 'rain', 'storm', 'none'];

/** 표를 던지는 지표 11개 */
export type VoterKey = 'spx' | 'ndq' | 'dow' | 'rut' | 'semi' | 'ewy' | 'eem' | 'ewt' | 'ewj' | 'hyg' | 'vix';
/** 표 없이 참고로만 보여 주는 지표. 지난 10년 코스피 방향과 반반이라 표를 주지 않았다 */
export type RefKey = 'oil' | 'dxy' | 'tnx' | 'gold';
export type IndicatorKey = VoterKey | RefKey;

/** 간밤 등락(소수, 0.012 = +1.2%). 값이 없으면 null */
export type Overnight = Record<IndicatorKey, number | null>;

export interface IndicatorDef {
  id: IndicatorKey;
  /** 화면에 보여 줄 이름 */
  name: string;
  voter: boolean;
  /** true 면 오를 때 내림 표를 던진다(변동성 지수) */
  inverse: boolean;
}

/**
 * 예보에 쓰는 간밤 지표. 2016-12~2026-12 야후 일봉으로 재서, 하나만으로도 코스피 종가 방향을
 * 60% 넘게 맞힌 것 11개에 표를 줬다(S&P 500 63.7%, 한국 ETF 60.6% 등. 근거는 PRD 부록).
 */
export const INDICATORS: readonly IndicatorDef[] = [
  { id: 'spx', name: 'S&P 500', voter: true, inverse: false },
  { id: 'ndq', name: '나스닥', voter: true, inverse: false },
  { id: 'dow', name: '다우', voter: true, inverse: false },
  { id: 'rut', name: '러셀 2000(중소형주)', voter: true, inverse: false },
  { id: 'semi', name: '필라델피아 반도체', voter: true, inverse: false },
  { id: 'ewy', name: '미국 상장 한국 ETF', voter: true, inverse: false },
  { id: 'eem', name: '신흥국 ETF', voter: true, inverse: false },
  { id: 'ewt', name: '대만 ETF', voter: true, inverse: false },
  { id: 'ewj', name: '일본 ETF', voter: true, inverse: false },
  { id: 'hyg', name: '하이일드 채권 ETF', voter: true, inverse: false },
  { id: 'vix', name: '변동성 지수(VIX)', voter: true, inverse: true },
  { id: 'oil', name: '유가(WTI)', voter: false, inverse: false },
  { id: 'dxy', name: '달러 지수', voter: false, inverse: false },
  { id: 'tnx', name: '미국 10년 금리', voter: false, inverse: false },
  { id: 'gold', name: '금', voter: false, inverse: false },
];

export const VOTERS: readonly IndicatorDef[] = INDICATORS.filter((def) => def.voter);

/** 값이 하나도 없는 간밤 */
export const NO_OVERNIGHT: Overnight = {
  spx: null,
  ndq: null,
  dow: null,
  rut: null,
  semi: null,
  ewy: null,
  eem: null,
  ewt: null,
  ewj: null,
  hyg: null,
  vix: null,
  oil: null,
  dxy: null,
  tnx: null,
  gold: null,
};

/** 한쪽으로 몰렸다고 보는 표의 비율. 11개가 모두 표를 던지면 9개 이상이다 */
const STRONG_SHARE = 0.8;
/** 위험 신호 점수가 이 값 이하이고 방향이 내림이면 천둥 */
const STORM_SCORE = -2.5;

/** 그 지표의 표. 값이 없거나 0%(미국장 휴장 포함)면 표가 없다. 참고 지표도 표가 없다 */
export function voteOf(def: IndicatorDef, ret: number | null): Dir | null {
  if (!def.voter || ret === null || !Number.isFinite(ret) || ret === 0) return null;
  return ret > 0 !== def.inverse ? 'up' : 'down';
}

export function tallyVotes(overnight: Overnight): { up: number; down: number } {
  let up = 0;
  let down = 0;
  for (const def of VOTERS) {
    const vote = voteOf(def, overnight[def.id]);
    if (vote === 'up') up += 1;
    else if (vote === 'down') down += 1;
  }
  return { up, down };
}

export interface KospiCall {
  /** 예보의 방향. 미국장이 쉬어 표가 하나도 없으면 null(예보 없음) */
  dir: Dir | null;
  level: Level;
  votes: { up: number; down: number };
  riskScore: number;
  riskMode: RiskMode;
  flags: RiskFlag[];
}

/**
 * 코스피 예보. 지표 11개가 오름·내림에 한 표씩 던지고 많은 쪽이 예보의 방향이다.
 * 표가 같으면 한국 ETF 를 따른다. 표가 한쪽으로 80% 이상 몰리면 맑음·비, 아니면 구름 조금·흐림이다.
 * 2016-12~2026-12 야후 일봉으로 재면 코스피 종가 방향과 64.3% 맞았다(한국 ETF 하나로는 60.6%,
 * 무조건 "오른다"는 54.8%). 맑음 72%, 구름 조금 60%, 흐림 50%, 비 65%, 천둥 77%. 근거는 PRD 부록.
 */
export function kospiCall(overnight: Overnight): KospiCall {
  const regime = computeRegime({ ewy: overnight.ewy, oil: overnight.oil, vix: overnight.vix, dxy: overnight.dxy, semi: overnight.semi });
  const votes = tallyVotes(overnight);
  const base = { votes, riskScore: regime.score, riskMode: regime.mode, flags: regime.flags };
  const total = votes.up + votes.down;
  let dir: Dir | null = null;
  if (votes.up > votes.down) dir = 'up';
  else if (votes.down > votes.up) dir = 'down';
  else if (total > 0) dir = voteOf(VOTERS.find((def) => def.id === 'ewy')!, overnight.ewy);
  if (dir === null) return { dir: null, level: 'none', ...base };
  const strong = (dir === 'up' ? votes.up : votes.down) / total >= STRONG_SHARE;
  if (dir === 'up') return { dir, level: strong ? 'sunny' : 'partly', ...base };
  if (regime.score <= STORM_SCORE) return { dir, level: 'storm', ...base };
  return { dir, level: strong ? 'rain' : 'cloudy', ...base };
}

export const LEVEL_NAME: Record<Level, string> = {
  sunny: '맑음',
  partly: '구름 조금',
  cloudy: '흐림',
  rain: '비',
  storm: '천둥',
  none: '예보 없음',
};

/** 종목 통계의 구간. 짝 지표의 간밤 등락을 여섯으로 나눈다 */
export const BUCKET_LABELS: readonly string[] = [
  '2% 넘게 내린',
  '1~2% 내린',
  '1% 안쪽으로 내린',
  '1% 안쪽으로 오른',
  '1~2% 오른',
  '2% 넘게 오른',
];

/** 등락이 어느 구간인가. 0%(미국장 휴장 포함)와 값 없음은 구간이 없다 */
export function bucketOf(ret: number | null): number | null {
  if (ret === null || !Number.isFinite(ret) || ret === 0) return null;
  if (ret <= -0.02) return 0;
  if (ret <= -0.01) return 1;
  if (ret < 0) return 2;
  if (ret < 0.01) return 3;
  if (ret < 0.02) return 4;
  return 5;
}

/** 직전 종가와 오늘 종가로 결과를 정한다 */
export function outcomeOf(prevClose: number, close: number): Outcome {
  if (close > prevClose) return 'up';
  if (close < prevClose) return 'down';
  return 'flat';
}
