import {finite, num, toEgo, wrap} from '../../../base/util';
import type {AnalysisProfile, Association, CycleSnapshot, CycleView, Message} from '../../contracts/types';
import {fourWheelSteeringMotion} from '../vehicle/four-wheel-steering';

export interface VehiclePose {
  x?: number;
  y?: number;
  body?: number;
  travel?: number;
  travelIssue?: 'speed' | 'stationary' | 'heading' | 'steering' | 'frame';
  time?: number;
  clock?: string;
  fields: string[];
  velocityFrame?: 'map' | 'ego';
  lengths?: [number, number];
}
export interface VehiclePoses {
  localization?: VehiclePose;
  initial: VehiclePose;
}

type Bindings = AnalysisProfile['bindings'];
const minimumSpeed = 1e-6;

export function associatedLocalization(cycle: CycleSnapshot): Association | undefined {
  return cycle.associations.find(a => a.role === 'localization' && !a.stale &&
    (a.mode === 'consumed' || (a.mode === 'time' && a.fileIndex === cycle.meta.file)));
}

/** Only published fields qualify as a recorded body angle. Never substitute an integrated angle. */
export function publishedBody(raw: Message | undefined, bindings: Bindings) {
  const primary = bindings.localizationBodyHeading;
  const candidates = primary.path === 'pose.heading' ? [primary, bindings.localizationPoseYaw] : [primary];
  for (const binding of candidates) {
    const angle = num(raw, binding);
    if (binding.frame === 'map' && finite(angle)) return {angle, binding};
  }
}

function fieldNames(bindings: Bindings, keys: string[]) {
  return keys.map(key => bindings[key]).filter(b => b?.path).map(b => b.path + ' (' + b.unit + ')');
}

function localizationPose(association: Association, profile: AnalysisProfile): VehiclePose {
  const raw = association.data, b = profile.bindings;
  const heading = publishedBody(raw, b);
  const measurement = raw?.measurement_time;
  const x = b.localizationPoseX.frame === 'map' ? num(raw, b.localizationPoseX) : undefined;
  const y = b.localizationPoseY.frame === 'map' ? num(raw, b.localizationPoseY) : undefined;
  const vx = num(raw, b.localizationVelocityX), vy = num(raw, b.localizationVelocityY);
  const frame = b.localizationVelocityX.frame;
  const velocityFrame = frame === b.localizationVelocityY.frame && frame !== 'none' ? frame : undefined;
  const offset = velocityFrame === 'map' ? 0 : velocityFrame === 'ego' ? heading?.angle : undefined;
  let travel: number | undefined, travelIssue: VehiclePose['travelIssue'];
  if (!finite(vx) || !finite(vy)) travelIssue = 'speed';
  else if (!velocityFrame) travelIssue = 'frame';
  else if (Math.hypot(vx, vy) <= minimumSpeed) travelIssue = 'stationary';
  else if (!finite(offset)) travelIssue = 'heading';
  else travel = wrap(offset + Math.atan2(vy, vx));
  const fields = fieldNames(b, ['localizationPoseX', 'localizationPoseY', 'localizationVelocityX', 'localizationVelocityY']);
  if (heading) fields.push(heading.binding.path + ' (' + heading.binding.unit + ')');
  return {x, y, body: heading?.angle, travel, travelIssue, fields, velocityFrame,
    time: finite(measurement) ? measurement : association.headerTimeSec,
    clock: finite(measurement) ? 'measurement_time' : profile.sources.localization.timestamp};
}

export function vehiclePoses(cycle: CycleSnapshot, profile: AnalysisProfile): VehiclePoses {
  const {raw} = cycle, b = profile.bindings;
  const association = associatedLocalization(cycle);
  const initial: VehiclePose = {
    x: num(raw, b.anchorX), y: num(raw, b.anchorY), body: num(raw, b.anchorHeading),
    time: num(raw, b.solveTime), clock: b.solveTime.path,
    fields: fieldNames(b, ['anchorX', 'anchorY', 'anchorHeading', 'initialSpeed', 'initialFront', 'initialRear']),
  };
  const speed = num(raw, b.initialSpeed), front = num(raw, b.initialFront), rear = num(raw, b.initialRear);
  if (!finite(speed)) initial.travelIssue = 'speed';
  else if (Math.abs(speed) <= minimumSpeed) initial.travelIssue = 'stationary';
  else if (!finite(initial.body)) initial.travelIssue = 'heading';
  else if (!finite(front) || !finite(rear)) initial.travelIssue = 'steering';
  else {
    const lengths: [number, number] = cycle.prediction.find(p => Math.abs(p.t) <= 1e-6)?.axleDistances ??
      [profile.defaults.frontLength, profile.defaults.rearLength];
    const {vx, vy} = fourWheelSteeringMotion(speed, initial.body, front, rear, ...lengths);
    if (finite(vx) && finite(vy)) initial.travel = Math.atan2(vy, vx);
    else initial.travelIssue = 'steering';
    initial.lengths = lengths;
  }
  return {initial, localization: association?.data ? localizationPose(association, profile) : undefined};
}

export function poseComparison(cycle: CycleView | undefined, frame: 'map' | 'ego') {
  if (!cycle?.vehiclePoses) return;
  const anchor = frame === 'ego' ? cycle.anchor : undefined;
  function project(pose: VehiclePose) {
    return anchor ? toEgo({...pose, t: 0}, anchor) : pose;
  }
  const {initial, localization} = cycle.vehiclePoses;
  const a = project(initial), b = localization && project(localization);
  const dx = finite(b?.x) && finite(a.x) ? b.x - a.x : undefined;
  const dy = finite(b?.y) && finite(a.y) ? b.y - a.y : undefined;
  return {cycle, frame: anchor ? 'ego' as const : 'map' as const, initial: a, localization: b, dx, dy,
    distance: finite(dx) && finite(dy) ? Math.hypot(dx, dy) : undefined,
    dt: finite(localization?.time) && finite(initial.time) ? localization.time - initial.time : undefined};
}
export type PoseComparison = NonNullable<ReturnType<typeof poseComparison>>;
