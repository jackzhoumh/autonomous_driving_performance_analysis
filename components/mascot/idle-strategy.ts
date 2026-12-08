/**
 * Strategy pattern for Live2D idle animation behavior:
 * - Built-in characters strictly drive their own native breath and eye-blink parameters.
 * - Externally imported models preferentially play their own declared Idle motions and fall back
 *   to native breath & eye-blink when no idle motion is available.
 */

import { type MascotModelOrigin, resolveIdleMotionGroup } from './types';

export interface ModelParameterDescriptor {
  readonly id: string;
  readonly min: number;
  readonly max: number;
  readonly defaultValue: number;
}

export interface BreathChannelSpec {
  readonly parameterId: string;
  readonly offset: number;
  readonly peak: number;
  readonly cycle: number;
  readonly weight: number;
}

export interface IdleStrategyOptions {
  readonly origin: MascotModelOrigin;
  readonly breathEnabled: boolean;
  readonly breathScale: number;
  readonly blinkEnabled: boolean;
  readonly blinkIntervalSec: number;
  readonly preferNativeIdleMotion: boolean;
  readonly fallbackBreathBlink: boolean;
  readonly preferredIdleGroup?: string;
}

export interface IdleBehaviorPlan {
  readonly kind: 'breath-blink' | 'motion-first' | 'motion-fallback';
  readonly idleMotionGroup: string | null;
  readonly breathChannels: readonly BreathChannelSpec[];
  readonly eyeBlinkParamIds: readonly string[];
  readonly applyBreath: boolean;
  readonly applyBlink: boolean;
}

interface CandidateBreathCurve {
  readonly ids: readonly string[];
  readonly offset: number;
  readonly peak: number;
  readonly cycle: number;
  readonly weight: number;
  readonly scaleWithRange: boolean;
}

const STANDARD_BREATH_CURVES: readonly CandidateBreathCurve[] = [
  { ids: ['ParamBreath', 'PARAM_BREATH'], offset: 0.5, peak: 0.5, cycle: 3.2345, weight: 1.0, scaleWithRange: true },
  { ids: ['ParamAngleX', 'PARAM_ANGLE_X'], offset: 0.0, peak: 12.0, cycle: 6.5345, weight: 0.5, scaleWithRange: false },
  { ids: ['ParamAngleY', 'PARAM_ANGLE_Y'], offset: 0.0, peak: 6.0, cycle: 3.5345, weight: 0.5, scaleWithRange: false },
  { ids: ['ParamAngleZ', 'PARAM_ANGLE_Z'], offset: 0.0, peak: 8.0, cycle: 5.5345, weight: 0.5, scaleWithRange: false },
  { ids: ['ParamBodyAngleX', 'PARAM_BODY_ANGLE_X'], offset: 0.0, peak: 3.5, cycle: 15.5345, weight: 0.5, scaleWithRange: false },
];

const FALLBACK_EYE_BLINK_IDS: readonly string[] = [
  'ParamEyeLOpen',
  'ParamEyeROpen',
  'PARAM_EYE_L_OPEN',
  'PARAM_EYE_R_OPEN',
];

/**
 * Resolves a model's actual breath channels directly from its own .moc3 parameter table.
 * Handles both Cubism 3/4/5 camelCase (ParamBreath) and legacy snake_case (Wanko's PARAM_BREATH),
 * as well as models without ParamBreath (Rice) using their existing posture parameters.
 */
export function resolveNativeBreathChannels(
  parameters: readonly ModelParameterDescriptor[],
  breathScale: number,
): BreathChannelSpec[] {
  const byId = new Map(parameters.map(param => [param.id, param]));
  const channels: BreathChannelSpec[] = [];
  const scale = Math.max(0, Math.min(2, breathScale));
  if (scale <= 0) return channels;

  for (const curve of STANDARD_BREATH_CURVES) {
    const matched = curve.ids.map(id => byId.get(id)).find((param): param is ModelParameterDescriptor => !!param);
    if (!matched) continue;
    const span = Math.max(0, matched.max - matched.min);
    if (span <= 0) continue;
    if (curve.scaleWithRange) {
      const mid = (matched.min + matched.max) * 0.5;
      const half = Math.min(span * 0.5, span * 0.5 * scale);
      channels.push({
        parameterId: matched.id,
        offset: mid,
        peak: half,
        cycle: curve.cycle,
        weight: curve.weight,
      });
    } else {
      const maxPeak = Math.min(curve.peak * scale, span * 0.35);
      channels.push({
        parameterId: matched.id,
        offset: curve.offset,
        peak: maxPeak,
        cycle: curve.cycle,
        weight: curve.weight,
      });
    }
  }
  return channels;
}

/** Resolves a model's actual EyeBlink parameter IDs from its model3.json Groups or .moc3 table. */
export function resolveNativeEyeBlinkParams(
  declaredEyeBlinkIds: readonly string[],
  parameters: readonly ModelParameterDescriptor[],
): string[] {
  const existing = new Set(parameters.map(param => param.id));
  const declaredValid = declaredEyeBlinkIds.filter(id => existing.has(id));
  if (declaredValid.length) return [...new Set(declaredValid)];
  return FALLBACK_EYE_BLINK_IDS.filter(id => existing.has(id));
}

export interface IIdleAnimationStrategy {
  readonly kind: 'breath-blink' | 'motion-first';
  plan(
    parameters: readonly ModelParameterDescriptor[],
    declaredEyeBlinkIds: readonly string[],
    availableMotionGroups: readonly string[],
    options: IdleStrategyOptions,
  ): IdleBehaviorPlan;
}

/** Strategy for built-in official models: strictly use the model's own breath & blink parameters. */
export class NativeBreathBlinkStrategy implements IIdleAnimationStrategy {
  readonly kind = 'breath-blink' as const;

  plan(
    parameters: readonly ModelParameterDescriptor[],
    declaredEyeBlinkIds: readonly string[],
    _availableMotionGroups: readonly string[],
    options: IdleStrategyOptions,
  ): IdleBehaviorPlan {
    const breathChannels = options.breathEnabled
      ? resolveNativeBreathChannels(parameters, options.breathScale)
      : [];
    const eyeBlinkParamIds = options.blinkEnabled
      ? resolveNativeEyeBlinkParams(declaredEyeBlinkIds, parameters)
      : [];
    return {
      kind: 'breath-blink',
      idleMotionGroup: null,
      breathChannels,
      eyeBlinkParamIds,
      applyBreath: options.breathEnabled && breathChannels.length > 0,
      applyBlink: options.blinkEnabled && eyeBlinkParamIds.length > 0,
    };
  }
}

/**
 * Strategy for externally imported models: preferentially loop the model's declared Idle motion
 * group, falling back to NativeBreathBlinkStrategy when no idle motion is available.
 */
export class MotionFirstIdleStrategy implements IIdleAnimationStrategy {
  readonly kind = 'motion-first' as const;
  private readonly fallback = new NativeBreathBlinkStrategy();

  plan(
    parameters: readonly ModelParameterDescriptor[],
    declaredEyeBlinkIds: readonly string[],
    availableMotionGroups: readonly string[],
    options: IdleStrategyOptions,
  ): IdleBehaviorPlan {
    const idleGroup = options.preferNativeIdleMotion
      ? resolveIdleMotionGroup(availableMotionGroups, options.preferredIdleGroup)
      : null;

    if (idleGroup) {
      const breathChannels = options.breathEnabled
        ? resolveNativeBreathChannels(parameters, options.breathScale)
        : [];
      const eyeBlinkParamIds = options.blinkEnabled
        ? resolveNativeEyeBlinkParams(declaredEyeBlinkIds, parameters)
        : [];
      return {
        kind: 'motion-first',
        idleMotionGroup: idleGroup,
        breathChannels,
        eyeBlinkParamIds,
        applyBreath: options.breathEnabled && breathChannels.length > 0,
        applyBlink: options.blinkEnabled && eyeBlinkParamIds.length > 0,
      };
    }

    if (!options.fallbackBreathBlink) {
      return {
        kind: 'motion-fallback',
        idleMotionGroup: null,
        breathChannels: [],
        eyeBlinkParamIds: [],
        applyBreath: false,
        applyBlink: false,
      };
    }

    const base = this.fallback.plan(parameters, declaredEyeBlinkIds, availableMotionGroups, options);
    return {
      ...base,
      kind: 'motion-fallback',
    };
  }
}

export function createIdleStrategy(origin: MascotModelOrigin): IIdleAnimationStrategy {
  return origin === 'builtin' ? new NativeBreathBlinkStrategy() : new MotionFirstIdleStrategy();
}
