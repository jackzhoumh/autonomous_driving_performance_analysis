import type { AnalysisProfile, Message } from '../../contracts/types';
import { finite, num, validInterval } from '../../../base/util';

export const degrees = 180 / Math.PI;
const directUnits = {
  bodyError: '°', travelError: '°', stationError: 'm', lateralError: 'm',
  speedError: 'm/s', accelerationError: 'm/s²', frontTrackingError: '°', rearTrackingError: '°',
} as const;
export const directErrors = Object.keys(directUnits) as (keyof typeof directUnits)[];
export const chassisSignals = ['frontSpeedFeedback', 'rearSpeedFeedback', 'frontLeftAngle', 'frontRightAngle', 'rearLeftAngle', 'rearRightAngle'];
export const axleControlSignals = ['frontCommand', 'rearCommand', 'frontSpeedCommand', 'rearSpeedCommand', 'frontRateReference', 'rearRateReference'];
export interface Metric { key: string; label: string; unit: string; }

export function errorMetrics(profile: AnalysisProfile): Metric[] {
  const metrics: Metric[] = directErrors.map(key => ({ key, label: profile.bindings[key]!.label, unit: directUnits[key] }));
  for (const [side, axle] of [['front', '前轴'], ['rear', '后轴']]) {
    metrics.push(
      { key: side + 'SpeedError', label: axle + '车速误差', unit: 'm/s' },
      { key: side + 'CommandAngleError', label: axle + '执行指令转角误差', unit: '°' },
      { key: side + 'TrackingRateError', label: axle + '控制参考转角变化率误差', unit: '°/s' },
      { key: side + 'CommandRateError', label: axle + '执行指令转角变化率误差', unit: '°/s' },
    );
  }
  return metrics;
}

export function directErrorValues(raw: Message, profile: AnalysisProfile) {
  const values: Record<string,number|null> = {};
  for (const key of directErrors) {
    const value = num(raw,profile.bindings[key]);
    values[key] = finite(value) ? value * (directUnits[key] === '°' ? degrees : 1) : null;
  }
  return values;
}

export interface AxleSample {
  time?: number;
  frontAngle?: number; rearAngle?: number;
  frontSpeed?: number; rearSpeed?: number;
}
export function chassisSample(raw: Message, profile: AnalysisProfile, time?: number): AxleSample {
  function averageAngle(side: string) {
    const left = num(raw, profile.bindings[side + 'LeftAngle']);
    const right = num(raw, profile.bindings[side + 'RightAngle']);
    if (finite(left) && finite(right)) return (left + right) * .5;
  }
  return {
    time, frontAngle: averageAngle('front'), rearAngle: averageAngle('rear'),
    frontSpeed: num(raw, profile.bindings.frontSpeedFeedback), rearSpeed: num(raw, profile.bindings.rearSpeedFeedback),
  };
}

export function commandSample(raw: Message, profile: AnalysisProfile, time?: number): AxleSample {
  return {
    time, frontAngle: num(raw, profile.bindings.frontCommand), rearAngle: num(raw, profile.bindings.rearCommand),
    frontSpeed: num(raw, profile.bindings.frontSpeedCommand), rearSpeed: num(raw, profile.bindings.rearSpeedCommand),
  };
}

function angleRate(sample: AxleSample | undefined, previous: AxleSample | undefined, key: 'frontAngle' | 'rearAngle', maxGap: number) {
  if (!finite(sample?.time) || !finite(previous?.time)) return;
  const dt = sample.time - previous.time;
  const angle = sample[key], old = previous[key];
  if (validInterval(sample.time, previous.time, maxGap) && finite(angle) && finite(old)) return (angle - old) / dt;
}

/** Compare each axle on its native acquisition clock. All inputs use SI units. */
export function axleErrors(raw: Message, profile: AnalysisProfile, cmd: AxleSample, previousCmd?: AxleSample,
  feedback?: AxleSample, previousFeedback?: AxleSample): Record<string, number | null> {
  const out: Record<string, number | null> = {};
  const angleDifference = (a?: number, b?: number) => finite(a) && finite(b) ? (a - b) * degrees : null;
  for (const side of ['front', 'rear'] as const) {
    const angle = `${side}Angle` as const, speed = `${side}Speed` as const;
    const actual = feedback?.[speed], target = cmd[speed];
    const measuredRate = angleRate(feedback, previousFeedback, angle, profile.sources.chassis?.maxAge ?? 0);
    const commandRate = angleRate(cmd, previousCmd, angle, profile.sources.control.maxAge);
    const referenceRate = num(raw, profile.bindings[side + 'RateReference']);
    out[side + 'SpeedError'] = finite(actual) && finite(target) ? Math.abs(target) - Math.abs(actual) : null;
    out[side + 'CommandAngleError'] = angleDifference(cmd[angle], feedback?.[angle]);
    out[side + 'TrackingRateError'] = angleDifference(referenceRate, measuredRate);
    out[side + 'CommandRateError'] = angleDifference(commandRate, measuredRate);
  }
  return out;
}
