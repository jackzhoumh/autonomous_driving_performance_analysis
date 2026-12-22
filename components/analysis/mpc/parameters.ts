import { finite } from '../../../base/util';
import { message, UiError } from '../../../base/i18n/i18n';

export const defaultLimits = {
  maxSteerRate: .2618, maxJerk: 5, minAcceleration: -2, maxAcceleration: 1,
  maxWheel: .576, maxSlip: .576, maxLateralSpeed: 2, maxCommon: .576, maxDifferential: .0873, speedFactor: 1.1,
};
export const controlLower = ['jerkLower', 'frontRateLower', 'rearRateLower'] as const;
export const controlUpper = ['jerkUpper', 'frontRateUpper', 'rearRateUpper'] as const;
export const constraintFields = {
  jerkLower: ['加加速度下界', 'm/s³'], jerkUpper: ['加加速度上界', 'm/s³'],
  frontRateLower: ['前轮转角变化率下界', 'rad/s'], frontRateUpper: ['前轮转角变化率上界', 'rad/s'],
  rearRateLower: ['后轮转角变化率下界', 'rad/s'], rearRateUpper: ['后轮转角变化率上界', 'rad/s'],
  maxJerk: ['最大加加速度', 'm/s³'], maxSteerRate: ['最大转角变化率', 'rad/s'],
  minAcceleration: ['最小加速度', 'm/s²'], maxAcceleration: ['最大加速度', 'm/s²'], maxWheel: ['最大轮角', 'rad'],
  maxSlip: ['最大侧偏角', 'rad'], maxLateralSpeed: ['最大横向速度', 'm/s'],
  maxCommon: ['最大共同转角', 'rad'], maxDifferential: ['最大差动转角', 'rad'], speedFactor: ['速度上限倍数', '×'],
} as const;
export type Constraint = keyof typeof constraintFields;
export type Weights = (number | null)[];
export type Overrides = Partial<Record<Constraint, number>> & { q?: Weights; r?: Weights };
export type Variant = 'baseline' | 'zero_rate' | 'body_weight' | 'smooth';
export interface Options { backend?: 'acados' | 'acado'; compareReference?: boolean; variant: Variant; multiplier: number; iterations: number; bounds: unknown; }

export function readOverrides(input: unknown): Overrides {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new UiError(message('优化参数必须是 JSON 对象'));
  const out: Overrides = {};
  for (const [key, value] of Object.entries(input)) {
    if (key === 'q' || key === 'r') {
      if (value === null) continue;
      const expected = key === 'q' ? 10 : 3;
      if (!Array.isArray(value) || value.length !== expected || !value.every(v => v === null || (finite(v) && v >= 0))) {
        throw new UiError(message('权重 {0} 需要 {1} 个非负数或 null', key, expected));
      }
      if (value.some(v => v !== null)) out[key] = [...value];
    } else {
      if (!Object.hasOwn(constraintFields, key)) throw new UiError(message('未知优化参数 {0}', key));
      if (value === null) continue;
      if (!finite(value) || ((key.startsWith('max') || key === 'speedFactor') && key !== 'maxAcceleration' && value <= 0)) {
        throw new UiError(message('无效约束 {0}', key));
      }
      out[key as Constraint] = value;
    }
  }
  return out;
}
