import { computeRegime } from './regime.ts';
import type { Bundle, RiskFlag, RiskMode } from './regime.ts';

export type Dir = 'up' | 'down';
/** 실제 결과. 종가가 직전 종가와 같으면 보합 */
export type Outcome = Dir | 'flat';
export type Level = 'sunny' | 'partly' | 'cloudy' | 'rain' | 'storm' | 'none';

export const LEVELS: readonly Level[] = ['sunny', 'partly', 'cloudy', 'rain', 'storm', 'none'];

/** 맑음·비를 가르는 EWY 등락의 크기 */
const STRONG_MOVE = 0.01;
/** 위험 신호 점수가 이 값 이하이고 방향이 내림이면 천둥 */
const STORM_SCORE = -2.5;

export interface KospiCall {
  /** 예보의 방향. 미국장이 쉬었거나 EWY 가 0% 면 null(예보 없음) */
  dir: Dir | null;
  level: Level;
  riskScore: number;
  riskMode: RiskMode;
  flags: RiskFlag[];
}

/**
 * 코스피 예보. 방향은 간밤 미국장의 한국 ETF(EWY) 등락 방향이다.
 * 2016-12~2026-12 야후 일봉으로 재면 이 방향이 코스피 종가 방향과 60.6% 맞았다
 * (무조건 "오른다"는 54.8%). 근거는 PRD 부록.
 */
export function kospiCall(bundle: Bundle): KospiCall {
  const regime = computeRegime(bundle);
  const base = { riskScore: regime.score, riskMode: regime.mode, flags: regime.flags };
  const ewy = bundle.ewy;
  if (ewy === null || !Number.isFinite(ewy) || ewy === 0) return { dir: null, level: 'none', ...base };
  if (ewy > 0) return { dir: 'up', level: ewy >= STRONG_MOVE ? 'sunny' : 'partly', ...base };
  if (regime.score <= STORM_SCORE) return { dir: 'down', level: 'storm', ...base };
  return { dir: 'down', level: ewy <= -STRONG_MOVE ? 'rain' : 'cloudy', ...base };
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
