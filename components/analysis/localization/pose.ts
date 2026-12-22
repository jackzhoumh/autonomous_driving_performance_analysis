import {finite, interpolate, lowerBound} from '../../../base/util';
import {fourWheelSteeringTurn} from '../vehicle/four-wheel-steering';

export const poseAxes = ['x', 'y', 'z', 'yaw', 'pitch', 'roll'] as const;
export type PoseAxis = typeof poseAxes[number];
export const poseSources = ['raw', 'chassis', 'localization'] as const;
export type PoseSource = typeof poseSources[number];
export const poseAxisLabels = {x: 'X', y: 'Y', z: 'Z', yaw: 'Yaw', pitch: 'Pitch', roll: 'Roll'};
export const isPoseAngle = (axis: PoseAxis) => axis === 'yaw' || axis === 'pitch' || axis === 'roll';
export const poseSourceSupports = (axis: PoseAxis, source: PoseSource) => source !== 'chassis' || axis === 'x' || axis === 'y' || axis === 'yaw';
export const poseBinding = {
  x: 'localizationPoseX', y: 'localizationPoseY', z: 'localizationPoseZ',
  yaw: 'localizationPoseYaw', pitch: 'localizationPosePitch', roll: 'localizationPoseRoll',
} as const;
export const poseVelocityKeys = ['localizationVelocityX', 'localizationVelocityY', 'localizationVelocityZ'] as const;
export const poseAngularKeys = ['localizationOmegaX', 'localizationOmegaY', 'localizationOmegaZ'] as const;
export const poseSteeringKeys = ['frontLeftAngle', 'frontRightAngle', 'rearLeftAngle', 'rearRightAngle'] as const;
export const poseDurationDefault = 5;
export const validPoseDuration = (value: unknown): value is number =>
  finite(value) && value >= 1e-9 && Number.isFinite(value * 1e9);

export type PoseVector = [number | undefined, number | undefined, number | undefined];
export type Quaternion = [number, number, number, number]; // x, y, z, w in FLU to map convention
export type PoseValues = Partial<Record<PoseAxis, number>>;
export interface PoseField {path: string; unit: string; value?: number | string;}
export interface PoseEvidence extends PoseField {value: number; converted?: boolean; inputs?: PoseField[];}
export interface PosePoint {
  t: number;
  values: PoseValues;
  attitude?: Quaternion;
  attitudeInputs?: PoseField[];
  sample?: PoseSample;
  step?: PoseStep;
  evidence?: Partial<Record<PoseAxis, PoseEvidence>>;
  breakBefore?: boolean;
}
export interface PoseSample {
  id: string;
  t: number;
  clock: number;
  clockPath: string;
  seq?: number | string;
}
export interface MotionFrame extends PoseSample {
  partition: number;
  fields?: PoseField[];
}
export interface LocalizationPoseFrame extends MotionFrame {
  pose: PosePoint;
  attitude?: Quaternion;
  velocity: PoseVector;
  omega: PoseVector;
  velocityFrame?: 'ego' | 'map';
  omegaFrame?: 'ego' | 'map';
  omegaPaths: string[];
}
export interface ChassisPoseFrame extends MotionFrame {
  speed?: number;
  front?: number;
  rear?: number;
}
interface PoseStepBase {
  start: number;
  dt: number;
  input: PoseSample;
  next: PoseSample;
  fields: PoseField[];
  startValues: PoseValues;
}
interface PoseProjection {
  sample: PoseSample;
  fields: PoseField[];
}
type ChassisPoseProjection = PoseProjection & {yaw: number};
export type PoseStep = PoseStepBase & (
  {kind: 'chassis'; speed: number; front: number; rear: number; frontLength: number; rearLength: number;
    slip: number; yawRate: number; mapVelocity: PoseVector; projection?: ChassisPoseProjection} |
  {kind: 'localization'; velocity: PoseVector; omega: PoseVector; velocityFrame?: 'ego' | 'map'; omegaFrame?: 'ego' | 'map';
    mapVelocity: PoseVector; midpoint?: Quaternion; projection?: PoseProjection & {attitude: Quaternion}});
export interface PoseAnchor {
  t: number;
  values: PoseValues;
  attitude?: Quaternion;
  interpolated: boolean;
  inputs: PosePoint[];
  id?: string;
}
export type PoseIssue = 'anchor' | 'chassis' | 'clock' | 'steering' | 'omega' | 'velocity' |
  'projectionAttitude' | 'projectionStale' | 'projectionGap';
export interface PoseBranch {points: PosePoint[]; stops: {reason: PoseIssue; t?: number; axes?: PoseAxis[]}[];}
export interface PoseStream {
  channel: string;
  topic: string;
  chassisTopic?: string;
  anchor?: PoseAnchor;
  localizationClocks: string[];
  chassisClocks: string[];
  angularPaths: string[];
  curves: Record<PoseSource, PoseBranch>;
}
export interface LocalizationPoseWindow {start: number; end: number; file: string; streams: PoseStream[];}

export function normalizedQuaternion(values: readonly (number | undefined)[]): Quaternion | undefined {
  if (values.length !== 4 || !values.every(finite)) return;
  const norm = Math.hypot(...values);
  if (!finite(norm) || norm < 1e-12) return;
  return values.map(value => value / norm) as Quaternion;
}

export function multiplyPoseAttitudes(a: Quaternion, b: Quaternion): Quaternion {
  const [x, y, z, w] = a, [i, j, k, s] = b;
  return [w * i + x * s + y * k - z * j,
    w * j - x * k + y * s + z * i, w * k + x * j - y * i + z * s,
    w * s - x * i - y * j - z * k];
}

export function fluFromRfu(q: Quaternion): Quaternion {
  return multiplyPoseAttitudes(q, [0, 0, Math.SQRT1_2, Math.SQRT1_2]);
}

export function poseEuler(q: Quaternion): PoseValues {
  const [x, y, z, w] = q;
  return {
    yaw: Math.atan2(2 * (w * z + x * y), 1 - 2 * (y * y + z * z)),
    pitch: Math.asin(Math.max(-1, Math.min(1, 2 * (w * y - z * x)))),
    roll: Math.atan2(2 * (w * x + y * z), 1 - 2 * (x * x + y * y)),
  };
}

export function poseAttitude({roll, pitch, yaw}: PoseValues): Quaternion | undefined {
  if (!finite(roll) || !finite(pitch) || !finite(yaw)) return;
  const cr = Math.cos(roll / 2), sr = Math.sin(roll / 2);
  const cp = Math.cos(pitch / 2), sp = Math.sin(pitch / 2);
  const cy = Math.cos(yaw / 2), sy = Math.sin(yaw / 2);
  return [sr * cp * cy - cr * sp * sy, cr * sp * cy + sr * cp * sy,
    cr * cp * sy - sr * sp * cy, cr * cp * cy + sr * sp * sy];
}

function slerp(a: Quaternion, b: Quaternion, fraction: number): Quaternion {
  const dot = a.reduce((sum, value, i) => sum + value * b[i]!, 0);
  const sign = dot < 0 ? -1 : 1;
  const angle = Math.acos(Math.min(1, Math.abs(dot)));
  const sine = Math.sin(angle);
  const left = sine > 1e-8 ? Math.sin((1 - fraction) * angle) / sine : 1 - fraction;
  const right = sine > 1e-8 ? Math.sin(fraction * angle) / sine : fraction;
  return normalizedQuaternion(a.map((value, i) => left * value + sign * right * b[i]!))!;
}

export function rotatePoseVector(q: Quaternion, v: PoseVector): PoseVector {
  const [x, y, z, w] = q;
  const rows = [[1 - 2 * (y * y + z * z), 2 * (x * y - w * z), 2 * (x * z + w * y)],
    [2 * (x * y + w * z), 1 - 2 * (x * x + z * z), 2 * (y * z - w * x)],
    [2 * (x * z - w * y), 2 * (y * z + w * x), 1 - 2 * (x * x + y * y)]];
  return rows.map(row => {
    let sum = 0;
    for (const [i, weight] of row.entries()) {
      if (Math.abs(weight) <= 1e-14) continue;
      const value = v[i];
      if (!finite(value)) return undefined;
      sum += weight * value;
    }
    return sum;
  }) as PoseVector;
}

function rotateAttitude(q: Quaternion, omega: PoseVector, frame: MotionFrameName, dt: number) {
  if (!frame || !omega.every(finite)) return;
  const [x, y, z] = omega as [number, number, number];
  const magnitude = Math.hypot(x, y, z);
  if (!magnitude) return q;
  const angle = magnitude * (dt / 2);
  const k = Math.sin(angle) / magnitude;
  const step: Quaternion = [x * k, y * k, z * k, Math.cos(angle)];
  return normalizedQuaternion(frame === 'map' ? multiplyPoseAttitudes(step, q) : multiplyPoseAttitudes(q, step));
}
type MotionFrameName = LocalizationPoseFrame['omegaFrame'];

const timeTolerance = 1e-6;
function elapsed(a: MotionFrame, b: MotionFrame, maxGap: number): number | undefined {
  const dt = b.clock - a.clock, logDt = b.t - a.t;
  if (a.partition !== b.partition || a.clockPath !== b.clockPath || !(dt > 0) || !(logDt > 0) ||
      dt > maxGap + timeTolerance || logDt > maxGap + timeTolerance) return;
  return dt;
}

const positions = ['x', 'y', 'z'] as const;
const angles = ['yaw', 'pitch', 'roll'] as const;
function planar(pose: PoseValues) { return finite(pose.x) && finite(pose.y) && finite(pose.yaw); }
function sampleOf({id, t, clock, clockPath, seq}: MotionFrame): PoseSample {
  return {id, t, clock, clockPath, seq};
}

export function recordedPoseFields(point: PosePoint, axes: readonly PoseAxis[], includeAttitude = false): PoseField[] {
  const fields = axes.flatMap(axis => {
    const evidence = point.evidence?.[axis];
    return evidence ? evidence.inputs ?? [evidence] : [];
  });
  return includeAttitude ? [...fields, ...(point.attitudeInputs ?? [])] : fields;
}

function findAnchor(frames: LocalizationPoseFrame[], start: number, end: number, frameId: string, maxGap: number): PoseAnchor | undefined {
  const index = lowerBound(frames, start, frame => frame.t);
  const left = frames[index - 1], right = frames[index];
  let exact = right?.t === start ? right : undefined;
  for (let i = index; frames[i]?.t === start; i++) {
    if (frames[i]!.id === frameId) { exact = frames[i]; break; }
  }
  const fromFrame = (frame: LocalizationPoseFrame): PoseAnchor => ({t: frame.t, values: frame.pose.values,
    attitude: frame.attitude, interpolated: false, id: frame.id, inputs: [frame.pose]});
  let atStart: PoseAnchor | undefined;
  if (exact) atStart = fromFrame(exact);
  else if (left && right && elapsed(left, right, maxGap) !== undefined) {
    const fraction = (start - left.t) / (right.t - left.t);
    const values = Object.fromEntries(poseAxes.map(key =>
      [key, interpolate(left.pose.values[key], right.pose.values[key], fraction, isPoseAngle(key))]));
    const attitude = left.attitude && right.attitude && slerp(left.attitude, right.attitude, fraction);
    if (attitude) Object.assign(values, poseEuler(attitude));
    atStart = {t: start, values, attitude, interpolated: true, inputs: [left.pose, right.pose]};
  }
  if (atStart && planar(atStart.values)) return atStart;
  let partial = atStart && poseAxes.some(key => finite(atStart!.values[key])) ? atStart : undefined;
  for (let i = index; i < frames.length && frames[i]!.t <= end; i++) {
    const frame = frames[i]!;
    if (planar(frame.pose.values)) return fromFrame(frame);
    if (!partial && poseAxes.some(key => finite(frame.pose.values[key]))) partial = fromFrame(frame);
  }
  return partial;
}

/** Iterate real adjacent source intervals, clipping their first and last contributions to the view. */
function* steps<T extends MotionFrame>(frames: T[], anchor: PoseAnchor, end: number, maxGap: number) {
  let index = Math.max(0, lowerBound(frames, anchor.t, frame => frame.t) - 1);
  if (anchor.id) {
    for (let i = index; i < frames.length && frames[i]!.t <= anchor.t; i++) {
      if (frames[i]!.id === anchor.id) { index = i; break; }
    }
  }
  let t = anchor.t;
  for (; index + 1 < frames.length && t < end; index++) {
    const a = frames[index]!, b = frames[index + 1]!;
    if (b.t <= anchor.t && a.id !== anchor.id) continue;
    const dt = elapsed(a, b, maxGap);
    const next = Math.min(end, b.t);
    if (a.t > t || dt === undefined || next <= t) {
      yield {t: Math.max(t, Math.min(a.t, end)), start: t, input: a, next: b, dt: undefined};
      return;
    }
    yield {t: next, start: t, input: a, next: b, dt: dt * (next - t) / (b.t - a.t)};
    t = next;
  }
}

function integrateLocalization(frames: LocalizationPoseFrame[], anchor: PoseAnchor, end: number, maxGap: number): PoseBranch {
  const points: PosePoint[] = [{t: anchor.t, values: anchor.values, attitude: anchor.attitude}];
  const stops: PoseBranch['stops'] = [];
  let attitude = anchor.attitude;
  let current = anchor.values;
  if (!attitude) stops.push({reason: 'anchor', t: anchor.t, axes: [...angles]});
  for (const {t, start, input, next: clockEnd, dt} of steps(frames, anchor, end, maxGap)) {
    if (dt === undefined) { stops.push({reason: 'clock', t}); break; }
    const recordedAttitude = input.velocityFrame === 'ego' && positions.some(axis => finite(current[axis]))
      ? input.attitude : undefined;
    const midpoint = recordedAttitude && rotateAttitude(recordedAttitude, input.omega, input.omegaFrame, dt / 2);
    const projection = midpoint && recordedAttitude ? {sample: sampleOf(input), attitude: recordedAttitude,
      fields: input.pose.attitudeInputs ?? recordedPoseFields(input.pose, angles)} : undefined;
    const next = attitude && rotateAttitude(attitude, input.omega, input.omegaFrame, dt);
    if (attitude && !next) stops.push({reason: 'omega', t, axes: [...angles]});
    const velocity: PoseVector = input.velocityFrame === 'map' ? input.velocity
      : input.velocityFrame === 'ego' && midpoint ? rotatePoseVector(midpoint, input.velocity) : [undefined, undefined, undefined];
    const values: PoseValues = next ? poseEuler(next) : {};
    const missing: PoseAxis[] = [];
    for (const [i, axis] of positions.entries()) {
      const previous = current[axis], speed = velocity[i];
      if (!finite(previous)) continue;
      if (finite(speed) && finite(previous + speed * dt)) values[axis] = previous + speed * dt;
      else missing.push(axis);
    }
    if (missing.length) {
      let reason: PoseIssue = 'velocity';
      if (input.velocityFrame === 'ego' && !midpoint) reason = recordedAttitude ? 'omega' : 'projectionAttitude';
      stops.push({reason, t: reason === 'projectionAttitude' ? start : t, axes: missing});
    }
    points.push({t, values, attitude: next, step: {kind: 'localization', start, dt, input: sampleOf(input), next: sampleOf(clockEnd),
      fields: input.fields ?? [], startValues: current, velocity: input.velocity, omega: input.omega, velocityFrame: input.velocityFrame,
      omegaFrame: input.omegaFrame, mapVelocity: velocity, midpoint, projection}});
    current = values;
    attitude = next;
  }
  return {points, stops};
}

interface PoseCurveConfig {
  localizationGap: number;
  chassisGap: number;
  frontLength: number;
  rearLength: number;
}

function integrateChassis(frames: ChassisPoseFrame[], localization: LocalizationPoseFrame[], anchor: PoseAnchor,
  end: number, {chassisGap, localizationGap, frontLength, rearLength}: PoseCurveConfig): PoseBranch {
  if (!frames.length || frames[0]!.t > anchor.t || (frames.at(-1)!.t <= anchor.t && end > anchor.t)) {
    return {points: [], stops: [{reason: 'chassis'}]};
  }
  const {x, y, yaw} = anchor.values;
  if (!finite(x) || !finite(y) || !finite(yaw)) return {points: [], stops: [{reason: 'anchor'}]};
  let current: PoseValues & {yaw: number} = {x, y, yaw};
  const points: PosePoint[] = [{t: anchor.t, values: current}];
  const stops: PoseBranch['stops'] = [];
  let locIndex = lowerBound(localization, anchor.t, frame => frame.t) - 1;
  for (const {t, start, input, next, dt} of steps(frames, anchor, end, chassisGap)) {
    const {speed, front, rear} = input;
    if (dt === undefined) { stops.push({reason: 'clock', t}); break; }
    if (!finite(speed) || !finite(front) || !finite(rear) || [front, rear].some(a => Math.abs(a) >= Math.PI / 2)) {
      stops.push({reason: 'steering', t});
      break;
    }
    const {yawRate, slip} = fourWheelSteeringTurn(speed, front, rear, frontLength, rearLength);
    const halfTurn = yawRate * dt / 2;
    const values: typeof current = {yaw: current.yaw + 2 * halfTurn};
    let projection: ChassisPoseProjection | undefined;
    const mapVelocity: PoseVector = [undefined, undefined, undefined];
    if (finite(current.x) && finite(current.y)) {
      let selected: LocalizationPoseFrame | undefined;
      while (localization[locIndex + 1] && localization[locIndex + 1]!.t <= start) {
        const frame = localization[++locIndex]!;
        if (frame.t === start && frame.id === anchor.id) selected = frame;
      }
      const recorded = selected ?? localization[locIndex];
      const recordedYaw = recorded?.pose.values.yaw;
      const crossedGap = recorded && recorded.partition !== input.partition;
      const stale = recorded && start - recorded.t > localizationGap + timeTolerance;
      if (recorded && finite(recordedYaw) && !crossedGap && !stale) {
        projection = {sample: sampleOf(recorded), yaw: recordedYaw, fields: recordedPoseFields(recorded.pose, ['yaw'])};
        // Integrate the constant-curvature arc from the recorded heading.
        const direction = recordedYaw + slip + halfTurn;
        const midVx = speed * Math.cos(direction), midVy = speed * Math.sin(direction);
        const scale = dt * (halfTurn === 0 ? 1 : Math.sin(halfTurn) / halfTurn);
        values.x = current.x + scale * midVx;
        values.y = current.y + scale * midVy;
        mapVelocity[0] = midVx;
        mapVelocity[1] = midVy;
      } else {
        const reason = crossedGap ? 'projectionGap' : stale ? 'projectionStale' : 'projectionAttitude';
        stops.push({reason, t: start, axes: ['x', 'y']});
      }
    }
    if (!finite(values.yaw) || projection && (!finite(values.x) || !finite(values.y))) {
      stops.push({reason: 'steering', t});
      break;
    }
    points.push({t, values, step: {kind: 'chassis', start, dt, input: sampleOf(input), next: sampleOf(next),
      fields: input.fields ?? [], startValues: current, speed, front, rear, frontLength, rearLength, slip, yawRate,
      mapVelocity, projection}});
    current = values;
  }
  return {points, stops};
}

export function buildPoseCurves(localization: LocalizationPoseFrame[], chassis: ChassisPoseFrame[],
  start: number, end: number, frameId: string, config: PoseCurveConfig) {
  const {localizationGap} = config;
  const points = localization.flatMap((frame, i) => {
    if (frame.t < start || frame.t > end) return [];
    const prior = localization[i - 1];
    return [{...frame.pose, attitude: frame.attitude, sample: sampleOf(frame),
      breakBefore: prior !== undefined && elapsed(prior, frame, localizationGap) === undefined}];
  });
  const anchor = findAnchor(localization, start, end, frameId, localizationGap);
  const unavailable: PoseBranch = {points: [], stops: [{reason: 'anchor'}]};
  return {
    anchor,
    curves: {
      raw: {points, stops: []},
      chassis: anchor ? integrateChassis(chassis, localization, anchor, end, config) : unavailable,
      localization: anchor ? integrateLocalization(localization, anchor, end, localizationGap) : unavailable,
    } satisfies Record<PoseSource, PoseBranch>,
  };
}
