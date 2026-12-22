import {quantileSorted} from './metrics';
import {finite, get, num, stats, validInterval, wrap} from '../../../base/util';
import type {AnalysisProfile, Message} from '../../contracts/types';
import {axleErrors, chassisSample, commandSample, degrees, directErrorValues, type AxleSample} from './tracking';

export const controlMetrics = [
  {key: 'stationError', label: '里程误差', unit: 'm'},
  {key: 'longitudinalError', label: '纵向误差', unit: 'm'},
  {key: 'lateralError', label: '横向误差', unit: 'm'},
  {key: 'bodyError', label: '车身航向误差', unit: 'deg'},
  {key: 'travelError', label: '轨迹航向误差', unit: 'deg'},
  {key: 'frontSpeedError', label: '前轴车速误差', unit: 'mps'},
  {key: 'rearSpeedError', label: '后轴车速误差', unit: 'mps'},
  {key: 'frontCommandAngleError', label: '前轴转角误差', unit: 'deg'},
  {key: 'rearCommandAngleError', label: '后轴转角误差', unit: 'deg'},
  {key: 'bodyRateError', label: '车身航向角变化率误差', unit: 'degps'},
  {key: 'travelRateError', label: '轨迹航向角变化率误差', unit: 'degps'},
  {key: 'frontCommandRateError', label: '前轴转角速率误差', unit: 'degps'},
  {key: 'rearCommandRateError', label: '后轴转角速率误差', unit: 'degps'},
] as const;
export type MetricKey = typeof controlMetrics[number]['key'];
export const candidateKeys = {
  frontSpeedError: 'frontMpcSpeedError', rearSpeedError: 'rearMpcSpeedError',
  frontCommandAngleError: 'frontMpcAngleError', rearCommandAngleError: 'rearMpcAngleError',
  frontCommandRateError: 'frontMpcRateError', rearCommandRateError: 'rearMpcRateError',
} as const;
export type ErrorKey = MetricKey | typeof candidateKeys[keyof typeof candidateKeys] | 'frontTrackingError' | 'rearTrackingError';
export const errorKeys: ErrorKey[] = [...controlMetrics.map(m => m.key), 'frontTrackingError', 'rearTrackingError', ...Object.values(candidateKeys)];
export function commandKey(key: MetricKey, mpc: boolean): ErrorKey {
  return mpc && Object.hasOwn(candidateKeys, key) ? candidateKeys[key as keyof typeof candidateKeys] : key;
}
export type SpeedBasis = 'mode' | 'mpc' | 'field' | 'unknown';
export type AngleBasis = 'field' | 'arbitration' | 'offsetMissing' | 'unavailable' | 'missing';
type CandidateSpeedBasis = 'field' | 'unavailable' | 'missing';
export type RateBasis = 'field' | 'solve' | 'header' | 'missing';
export interface ControlErrorReading {
  values: Record<ErrorKey, number | null>;
  basis: {front: SpeedBasis; rear: SpeedBasis; frontAngle: AngleBasis; rearAngle: AngleBasis;
    previousFrontAngle: AngleBasis; previousRearAngle: AngleBasis; frontMpcSpeed: CandidateSpeedBasis;
    rearMpcSpeed: CandidateSpeedBasis; bodyRate: RateBasis};
}
export interface ControlErrorRow extends ControlErrorReading {
  id: string;
  file: number;
  channel: string;
  topic: string;
  time: number;
  logNs?: string;
  seq?: string | number;
  chassisId?: string;
  chassisFile?: number;
  chassisTopic?: string;
  chassisStatus: 'consumed' | 'ambiguous' | 'missing';
}

function speedBasis(profile: AnalysisProfile, side: string, mode: unknown, selected: unknown): SpeedBasis {
  const command = profile.bindings[side + 'SpeedCommand'];
  if (!command?.path || command.unit !== 'm/s' || profile.bindings[side + 'SpeedFeedback']?.unit !== 'm/s') return 'unknown';
  if (!['target_torque_2axis', 'target_torque_3axis'].includes(command.path)) return 'field';
  if (mode === 0 || mode === 'WALKINGMODE_VELOCITY') return 'mode';
  if (mode == null && (selected === 1 || selected === 'LQR_MPC_SELECTED_MPC')) return 'mpc';
  return 'unknown';
}

export interface ReadingFrame {
  id:string; file:string; topic?:string; seq?:number|string; stamp?:number;
  values:Record<string, number|string|boolean>;
}
export interface ReadingInputs {
  control:ReadingFrame; chassis?:ReadingFrame; previousControl?:ReadingFrame; previousChassis?:ReadingFrame;
}
interface ErrorHistory {
  time?: number; previousControl?: Message; previousTime?: number;
  chassisTime?: number; previousChassis?: Message; previousChassisTime?: number;
}

function candidateAngle(raw: Message | undefined, binding: AnalysisProfile['bindings'][string]) {
  return binding.unit === 'deg' || binding.unit === 'rad' ? num(raw,binding) : undefined;
}

function candidateCommand(raw: Message | undefined, profile: AnalysisProfile, time?: number) {
  const b = profile.bindings, command: AxleSample = {time};
  const basis: Pick<ControlErrorReading['basis'],'frontAngle'|'rearAngle'|'frontMpcSpeed'|'rearMpcSpeed'> = {
    frontAngle:'missing', rearAngle:'missing', frontMpcSpeed:'missing', rearMpcSpeed:'missing',
  };
  const available = get(raw, b.mpcAvailable.path);
  for (const side of ['front', 'rear'] as const) {
    const angle = `${side}Angle` as const;
    const speedBasis = `${side}MpcSpeed` as const;
    if (available === false) { basis[angle] = 'unavailable'; basis[speedBasis] = 'unavailable'; continue; }
    const speed = b[side + 'MpcSpeedCommand'];
    const target = speed.unit === 'm/s' ? num(raw,speed) : undefined;
    if (finite(target)) { command[`${side}Speed`] = target; basis[speedBasis] = 'field'; }
    const direct = candidateAngle(raw,b[side + 'MpcCommand']);
    if (finite(direct)) { command[angle] = direct; basis[angle] = 'field'; continue; }
    const comparison = candidateAngle(raw,b[side + 'ArbitrationAngle']);
    if (available !== true || !finite(comparison)) continue;
    // Arbitration subtracts the offset actually applied in this cycle. Learned offsets can differ.
    const offset = candidateAngle(raw,b[side + 'AppliedOffset']);
    basis[angle] = finite(offset) ? 'arbitration' : 'offsetMissing';
    if (finite(offset)) command[angle] = comparison + offset;
  }
  return {command, basis};
}

function bodyRate(raw: Message, profile: AnalysisProfile, h: ErrorHistory): [number | null, RateBasis] {
  const b = profile.bindings, direct = num(raw, b.bodyRateError);
  if (finite(direct)) return [direct * degrees, 'field'];
  const current = num(raw, b.bodyError), previous = num(h.previousControl, b.bodyError);
  const now = num(raw, b.solveTime), old = num(h.previousControl, b.solveTime);
  const solveClock = finite(now) && finite(old);
  const dt = solveClock ? now - old : finite(h.time) && finite(h.previousTime) ? h.time - h.previousTime : NaN;
  const valid = solveClock ? validInterval(now, old, profile.sources.control.maxAge)
    : finite(h.time) && finite(h.previousTime) && validInterval(h.time, h.previousTime, profile.sources.control.maxAge);
  if (!finite(current) || !finite(previous) || !valid) return [null, 'missing'];
  return [wrap(current - previous) * degrees / dt, solveClock ? 'solve' : 'header'];
}

/** Feedback and predecessors belong to their own physical channels and native clocks. */
export function controlErrorReading(control: Message, chassis: Message | undefined, profile: AnalysisProfile, h: ErrorHistory = {}): ControlErrorReading {
  const b = profile.bindings, direct = directErrorValues(control, profile);
  const feedback = chassis && chassisSample(chassis, profile, h.chassisTime);
  const previousFeedback = h.previousChassis && chassisSample(h.previousChassis, profile, h.previousChassisTime);
  const final = axleErrors(control, profile, commandSample(control, profile, h.time),
    h.previousControl && commandSample(h.previousControl, profile, h.previousTime), feedback, previousFeedback);
  const candidate = candidateCommand(control, profile, h.time);
  const previous = candidateCommand(h.previousControl, profile, h.previousTime);
  const mpc = axleErrors(control, profile, candidate.command, previous.command,
    feedback, previousFeedback);
  const mode = get(chassis, b.chassisWalkingMode.path), selected = get(control, b.finalController.path);
  const [rate, clock] = bodyRate(control, profile, h);
  const basis = {front: speedBasis(profile, 'front', mode, selected), rear: speedBasis(profile, 'rear', mode, selected),
    ...candidate.basis, previousFrontAngle:previous.basis.frontAngle, previousRearAngle:previous.basis.rearAngle, bodyRate: clock};
  const values = {...direct, ...final} as ControlErrorReading['values'];
  values.longitudinalError = num(control, b.longitudinalError) ?? null;
  values.bodyRateError = rate;
  const travelRate = num(control, b.travelRateError);
  values.travelRateError = finite(travelRate) ? travelRate * degrees : null;
  for (const [key, candidateKey] of Object.entries(candidateKeys)) values[candidateKey] = mpc[key];
  if (basis.front === 'unknown') values.frontSpeedError = null;
  if (basis.rear === 'unknown') values.rearSpeedError = null;
  for (const side of ['front', 'rear'] as const) {
    if (b[side + 'SpeedFeedback'].unit !== 'm/s') values[`${side}MpcSpeedError`] = null;
  }
  return {values, basis};
}

interface DensityPoint {x: number; y: number}
export interface ErrorBin {low: number; high: number; count: number; density: number}
export interface ErrorDistribution {
  count: number; mean?: number; std?: number; rms?: number; p95?: number; p99?: number; maxAbs?: number;
  width: number; bins: ErrorBin[]; density: DensityPoint[]; cumulative: {x: number; count: number}[];
}
export interface ControlErrorResult {
  samples: ControlErrorRow[];
  distributions: Record<ErrorKey, ErrorDistribution>;
}

/** Each recorded cycle has unit weight. The plotted density integrates to one in physical units. */
export function errorDistribution(values: readonly (number | null)[]): ErrorDistribution {
  const sorted = values.filter(finite).sort((a, b) => a - b);
  const n = sorted.length;
  const result: ErrorDistribution = {count: n, width: 0, bins: [], density: [], cumulative: []};
  if (!n) return result;
  const magnitudes = sorted.map(Math.abs).sort((a, b) => a - b);
  const summary = stats(sorted);
  result.mean = summary.mean; result.std = summary.std; result.rms = summary.rms;
  result.p95 = quantileSorted(magnitudes, .95);
  result.p99 = quantileSorted(magnitudes, .99);
  result.maxAbs = magnitudes[n - 1];
  magnitudes.forEach((x, i) => {
    if (magnitudes[i + 1] !== x) result.cumulative.push({x, count: i + 1});
  });
  const min = sorted[0], max = sorted[n - 1];
  if (min === max) {
    result.bins.push({low: min, high: max, count: n, density: 0});
    return result;
  }
  const h = 2 * (quantileSorted(sorted, .75) - quantileSorted(sorted, .25)) / Math.cbrt(n);
  const binCount = Math.min(80, n, Math.max(1, h > 0 ? Math.ceil((max - min) / h) : 1 + Math.ceil(Math.log2(n))));
  const width = (max - min) / binCount;
  result.width = width;
  result.bins = Array.from({length: binCount}, (_, i) => ({
    low: min + i * width, high: i + 1 === binCount ? max : min + (i + 1) * width, count: 0, density: 0,
  }));
  // Four grid intervals per bandwidth. Include both kernel tails.
  const step = width / 4;
  result.density = Array.from({length: 4 * binCount + 9}, (_, i) => ({x: min + (i - 4) * step, y: 0}));
  for (const value of sorted) {
    let bin = Math.min(binCount - 1, Math.floor((value - min) / width));
    if (bin + 1 < binCount && value >= result.bins[bin].high) bin++;
    else if (bin > 0 && value < result.bins[bin].low) bin--;
    result.bins[bin].count++;
    const center = (value - min) / step + 4;
    for (let i = Math.max(0, Math.ceil(center - 4)); i <= Math.min(result.density.length - 1, center + 4); i++) {
      result.density[i].y += (1 - Math.abs(i - center) / 4) / (n * width);
    }
  }
  for (const bin of result.bins) bin.density = bin.count / (n * width);
  return result;
}

/** Logical binding keys used by the error and actuator plots. */
export function errorInputs(key: string): string[] {
  const side = key.startsWith('front') ? 'front' : 'rear';
  if (key === 'bodyRateError') return ['bodyRateError', 'bodyError', 'solveTime'];
  if (key === 'travelRateError') return ['travelRateError'];
  if (key.endsWith('MpcSpeedError')) return [side + 'MpcSpeedCommand', side + 'SpeedFeedback', 'mpcAvailable'];
  if (key.endsWith('MpcAngleError') || key.endsWith('MpcRateError'))
    return [side + 'MpcCommand', side + 'ArbitrationAngle', side + 'AppliedOffset', 'mpcAvailable', side + 'LeftAngle', side + 'RightAngle'];
  if (key.endsWith('SpeedError') && key !== 'speedError') return [side + 'SpeedCommand', side + 'SpeedFeedback'];
  if (key.endsWith('CommandAngleError')) return [side + 'Command', side + 'LeftAngle', side + 'RightAngle'];
  if (key.endsWith('RateError')) return [side + (key.endsWith('TrackingRateError') ? 'RateReference' : 'Command'), side + 'LeftAngle', side + 'RightAngle'];
  if (key === 'bodyReference') return ['bodyReferenceRelative', 'anchorHeading'];
  if (key === 'bodyState') return ['anchorHeading'];
  return [key];
}

export function errorMethod(key: string) {
  if (key === 'bodyRateError') return '优先读取实录速率误差，否则取相邻车身航向误差的最短角差除以时间差。';
  if (key === 'travelRateError') return '读取实录轨迹航向角变化率误差并换算为度每秒。';
  if (key.endsWith('SpeedError')) return '速度指令幅值减实测幅值';
  if (key.endsWith('RateError')) return '指令角按控制消息头时间差分，左右轮实测均角按底盘消息头时间差分，两者相减。';
  if (key.endsWith('MpcAngleError')) return 'MPC 候选执行器转角减左右轮实测均值';
  if (key.endsWith('CommandAngleError')) return '最终指令减左右轮实测均值';
  return '读取控制诊断发布的有符号误差，按绑定换算显示单位。';
}
