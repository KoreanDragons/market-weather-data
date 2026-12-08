/**
 * 간밤 위험 신호 점수. 원래 투자앱의 core/overnight_regime.py
 * compute_overnight_regime 을 옮긴 것이다. 임계값과 점수는 원본 _DEFAULT_CONFIG 그대로다.
 *
 * 원본의 일곱 규칙 가운데 다섯 개만 쓴다. KOSPI200 야간선물과 원/달러 규칙은
 * 무료 일봉으로 "직전 코스피 마감 → 오늘 개장 전" 구간을 맞출 수 없어 뺐다.
 * 그래서 점수의 최솟값은 −3.5 이고 원본의 panic(−4.0 이하)에는 닿지 않는다.
 */
export type RiskKey = 'ewy' | 'oil' | 'vix' | 'dxy' | 'semi';
export type RiskMode = 'normal' | 'cautious' | 'risk_off' | 'panic';

/** 간밤 등락(소수, 0.012 = +1.2%). 값이 없으면 null */
export type Bundle = Record<RiskKey, number | null>;

interface Rule {
  key: RiskKey;
  direction: 'below' | 'above';
  threshold: number;
  score: number;
  /** 화면에 보여 줄 말 */
  label: string;
}

export const RISK_RULES: readonly Rule[] = [
  { key: 'ewy', direction: 'below', threshold: -0.01, score: -1.0, label: '한국 ETF 급락' },
  { key: 'oil', direction: 'above', threshold: 0.02, score: -1.0, label: '유가 급등' },
  { key: 'vix', direction: 'above', threshold: 0.1, score: -0.5, label: '변동성 지수 급등' },
  { key: 'dxy', direction: 'above', threshold: 0.006, score: -0.5, label: '달러 강세' },
  { key: 'semi', direction: 'below', threshold: -0.015, score: -0.5, label: '반도체 지수 급락' },
];

/** 점수가 이 값 이하면 그 단계다. 낮은 값부터 본다 */
const MODE_THRESHOLDS: ReadonlyArray<readonly [number, RiskMode]> = [
  [-4.0, 'panic'],
  [-2.5, 'risk_off'],
  [-1.0, 'cautious'],
];

export interface RiskFlag {
  id: RiskKey;
  label: string;
}

export interface Regime {
  mode: RiskMode;
  score: number;
  flags: RiskFlag[];
}

export function computeRegime(bundle: Bundle): Regime {
  let score = 0;
  const flags: RiskFlag[] = [];
  for (const rule of RISK_RULES) {
    const value = bundle[rule.key];
    if (value === null || !Number.isFinite(value)) continue; // 데이터 없음은 0점
    const triggered = rule.direction === 'below' ? value <= rule.threshold : value >= rule.threshold;
    if (!triggered) continue;
    score += rule.score;
    flags.push({ id: rule.key, label: rule.label });
  }
  let mode: RiskMode = 'normal';
  for (const [threshold, name] of MODE_THRESHOLDS) {
    if (score <= threshold) {
      mode = name;
      break;
    }
  }
  return { mode, score: Math.round(score * 100) / 100, flags };
}
