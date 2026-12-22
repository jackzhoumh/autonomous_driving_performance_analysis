import type { AnalysisProfile, Anchor, Message, NativeFrame, Point, PredictionPair, PredictionState, Series } from '../../contracts/types';
import { dumpRow, readCurrentSolve, solverIndex, solverTimes, stageRows } from '../mpc/acado-snapshot';
import { finite, get, lowerBound, num, sample, wrap } from '../../../base/util';
import {gearDirection} from '../heading/display';
import { signedPlanningSpeed, signedPlanningDerivative } from '../trajectory/integration-start';

const timeTolerance = 1e-6;
const degrees = 180 / Math.PI;
type Position = NonNullable<PredictionState['position']>;
type Bindings = AnalysisProfile['bindings'];
type Solve = ReturnType<typeof readCurrentSolve>;

function position(x?: number, y?: number, frame?: NativeFrame): Position | undefined {
  if (finite(x) && finite(y)) return { x, y, frame: frame === 'ego' ? 'ego' : 'map' };
}

function fromSolverRow(row: number[] | undefined, heading: number | undefined, layout: 'stage' | 'state'): PredictionState {
  if (!row) return {};
  const velocity = layout === 'stage' ? 4 : 3;
  return {
    position: position(row[0], row[1], 'ego'),
    bodyHeading: finite(row[2]) && finite(heading) ? wrap(heading + row[2]) : undefined,
    ...(layout === 'stage' ? {slip: row[3]} : {}),
    speed: row[velocity], acceleration: row[velocity + 1], front: row[velocity + 2], rear: row[velocity + 3],
  };
}

function fromRecorded(row: Message | undefined, b: Bindings, prefix: 'reference' | 'target', heading?: number): PredictionState {
  if (!row) return {};
  const field = (key: string) => num(row, b[prefix + key]);
  const body = field('Body');
  const localBody = b[prefix + 'Body']?.frame === 'ego';
  const xFrame = b[prefix + 'X']?.frame, yFrame = b[prefix + 'Y']?.frame;
  const conflictingFrames = xFrame && yFrame && xFrame !== 'none' && yFrame !== 'none' && xFrame !== yFrame;
  return {
    position: conflictingFrames ? undefined : position(field('X'), field('Y'), xFrame === 'none' ? yFrame : xFrame ?? yFrame),
    speed: field('Speed'), acceleration: field('Acceleration'), front: field('Front'), rear: field('Rear'), slip: field('Slip'),
    bodyHeading: !localBody ? body : finite(body) && finite(heading) ? wrap(body + heading) : undefined,
    bodyCurvature: field('Kappa'),
  };
}

function fromFirstReference(row: Message | undefined, heading: number | undefined): PredictionState {
  const field = (path: string) => num(row, { path, unit: '' });
  const body = field('body_heading_rad');
  return {
    position: position(field('x_m'), field('y_m'), 'ego'),
    bodyHeading: finite(body) && finite(heading) ? wrap(body + heading) : undefined,
    slip: field('slip_angle_rad'), speed: field('velocity_mps'), acceleration: field('acceleration_mps2'),
    front: field('front_wheel_angle_rad'), rear: field('rear_wheel_angle_rad'),
  };
}

function fromInitial(raw: Message, b: Bindings, heading: number | undefined): PredictionState {
  return {
    position: position(num(raw, b.anchorX), num(raw, b.anchorY), 'map'),
    bodyHeading: heading, speed: num(raw, b.initialSpeed), acceleration: num(raw, b.initialAcceleration),
    front: num(raw, b.initialFront), rear: num(raw, b.initialRear),
  };
}

function fromPlanning(q: Point | undefined, gear: unknown, diagonal: boolean): PredictionState {
  if (!q) return {};
  const reverse = gearDirection(gear) === 'reverse';
  return {
    position: position(q.x, q.y, 'map'), bodyHeading: q.body, travelHeading: q.travel,
    speed: signedPlanningSpeed(q.speed, gear),
    acceleration: signedPlanningDerivative(q.acceleration, gear),
    bodyCurvature: q.bodyKappa ?? (!diagonal && finite(q.kappa) ? (reverse ? -q.kappa : q.kappa) : undefined),
  };
}

const scalarFields = ['bodyHeading', 'travelHeading', 'slip', 'speed', 'acceleration', 'front', 'rear', 'bodyCurvature'] as const;
function mergeStates(...states: PredictionState[]): PredictionState {
  const state: PredictionState = { position: states.find(s => s.position)?.position };
  for (const key of scalarFields) state[key] = states.map(s => s[key]).find(finite);
  return state;
}

function matchingIndex(times: number[], t: number): number | undefined {
  const i = lowerBound(times, t - timeTolerance, q => q);
  if (i < times.length && Math.abs(times[i] - t) <= timeTolerance) return i;
}

function headingAt(series: Series, t: number): number | undefined {
  const i = matchingIndex(series.t, t);
  const value = i === undefined ? undefined : series.values[i];
  return finite(value) ? value : undefined;
}

interface PredictionInputs {
  profile: AnalysisProfile;
  raw: Message;
  solve: Solve;
  originHeading?: number;
  gear: unknown;
  diagonal: boolean;
  reference: Point[];
  referenceRaw: Message[];
  planning: Point[];
  target: Point[];
  targetRaw: Message[];
  referenceTravel: Series;
  targetTravel: Series;
}

/** Pair reference and accepted optimal states within the same solve and prediction time. */
export function buildPredictionPairs(input: PredictionInputs): PredictionPair[] {
  const { profile, raw, solve, originHeading: heading, gear, diagonal, reference, target } = input;
  const { accepted, useDump, hasOutput, dump } = solve;
  if (!accepted) return [];
  const b = profile.bindings;
  const firstReference = fromFirstReference(get(raw, b.matchedReference.path), heading);
  const initial = dump.fixedInitial ? mergeStates(fromSolverRow(useDump ? dumpRow(dump, 'acadoVariables.x0', 0) : undefined, heading, 'state'),
    fromInitial(raw, b, heading)) : {};
  const targetTimes = target.map(q => q.t);
  const times = hasOutput ? solverTimes : target.length ? targetTimes : dump.fixedInitial ? [0] : [];
  const referenceTimes = reference.map(q => q.t);
  const orderedReference = referenceTimes.every((t, i) => finite(t) && (i === 0 || t > referenceTimes[i - 1]));

  return times.map(t => {
    const index = solverIndex(t), atStart = Math.abs(t) <= timeTolerance;
    const rows = useDump && index !== undefined ? stageRows(dump, index) : undefined;
    const referenceIndex = orderedReference ? matchingIndex(referenceTimes, t) : undefined;
    const targetIndex = matchingIndex(targetTimes, t);
    const refRaw = referenceIndex === undefined ? undefined : input.referenceRaw[referenceIndex];
    const optRaw = targetIndex === undefined ? undefined : input.targetRaw[targetIndex];

    // The adapter already rebuilt body curvature at the matched times for a consumed diagonal plan.
    const planned = input.planning.length
      ? !input.referenceRaw.length && referenceIndex !== undefined ? reference[referenceIndex] : sample(input.planning, t)
      : undefined;
    const ref = mergeStates(
      fromSolverRow(rows?.ref, heading, 'stage'),
      fromRecorded(refRaw, b, 'reference', heading),
      atStart ? firstReference : {},
      fromPlanning(planned, gear, diagonal),
    );
    const optimizedStage = rows?.ref && rows.residual
      ? rows.ref.map((value, i) => value + rows.residual![i])
      : undefined;
    const optimized = mergeStates(
      fromRecorded(optRaw, b, 'target', heading),
      fromSolverRow(optimizedStage, heading, 'stage'),
      fromSolverRow(rows?.state, heading, 'state'),
      atStart ? initial : {},
    );
    ref.travelHeading = headingAt(input.referenceTravel, t) ?? ref.travelHeading;
    optimized.travelHeading ??= headingAt(input.targetTravel, t);
    const [lf, lr] = rows?.od ?? [];
    const axleDistances: PredictionPair['axleDistances'] = finite(lf) && finite(lr) && lf > 0 && lr > 0
      ? [lf, lr]
      : [profile.defaults.frontLength, profile.defaults.rearLength];
    return { t, reference: ref, target: optimized, axleDistances };
  });
}

function project(x: number, y: number, heading: number) {
  const c = Math.cos(heading), s = Math.sin(heading);
  return { longitudinal: c * x + s * y, lateral: -s * x + c * y };
}

interface PositionError { planar: number; longitudinal?: number; lateral?: number; }
function positionErrors(a: Position | undefined, b: Position | undefined, anchor: Anchor | undefined, heading: number | undefined): PositionError | undefined {
  if (!a || !b) return;
  if (a.frame === 'map' && b.frame === 'map') {
    const dx = a.x - b.x, dy = a.y - b.y;
    const originHeading = heading ?? anchor?.heading;
    const axes = finite(originHeading) ? project(dx, dy, originHeading) : {};
    return { planar: Math.hypot(dx, dy), ...axes };
  }
  if (a.frame !== b.frame && !anchor) return;
  const inEgo = (q: Position) => q.frame === 'ego' ? { longitudinal: q.x, lateral: q.y }
    : project(q.x - anchor!.x, q.y - anchor!.y, anchor!.heading);
  const ref = inEgo(a), target = inEgo(b);
  const longitudinal = ref.longitudinal - target.longitudinal, lateral = ref.lateral - target.lateral;
  return { longitudinal, lateral, planar: Math.hypot(longitudinal, lateral) };
}

/** Invert the four-wheel model from signed speed, sideslip and body yaw curvature. */
function modelWheelAngles(state: PredictionState, distances: [number, number], tangent?: number) {
  const { speed, bodyHeading, travelHeading, bodyCurvature } = state;
  const [lf, lr] = distances;
  if (!finite(speed) || Math.abs(speed) <= 1e-6 || !finite(bodyCurvature) || !finite(lf) || !finite(lr) || lf <= 0 || lr <= 0) return;
  const travel = travelHeading ?? tangent;
  const slip = finite(state.slip) ? state.slip
    : finite(bodyHeading) && finite(travel) ? wrap(travel - bodyHeading - (speed < 0 ? Math.PI : 0)) : undefined;
  if (!finite(slip) || Math.cos(slip) <= 1e-6) return;
  const curvature = bodyCurvature / Math.cos(slip);
  return { front: Math.atan(Math.tan(slip) + lf * curvature), rear: Math.atan(Math.tan(slip) - lr * curvature) };
}

const difference = (ref?: number, target?: number, scale = 1) =>
  finite(ref) && finite(target) ? (ref - target) * scale : undefined;

/** Keep measured/solver-backed differences separate from optional inferred wheel angles. */
export function predictionErrors(pairs: PredictionPair[], anchor?: Anchor, heading?: number, tangents?: Map<number, number>) {
  const samples = pairs.map(pair => {
    const { t, reference, target, axleDistances } = pair;
    const complete = (s: PredictionState) => finite(s.front) && finite(s.rear);
    const estimateReference = tangents && !complete(reference) ? modelWheelAngles(reference, axleDistances) : undefined;
    const estimateTarget = tangents && !complete(target) ? modelWheelAngles(target, axleDistances, tangents.get(t)) : undefined;
    const front = difference(reference.front, target.front, degrees);
    const rear = difference(reference.rear, target.rear, degrees);
    return {
      t, ...positionErrors(reference.position, target.position, anchor, heading),
      speed: difference(reference.speed, target.speed),
      acceleration: difference(reference.acceleration, target.acceleration),
      front, rear,
      frontWithEstimate: front ?? difference(reference.front ?? estimateReference?.front, target.front ?? estimateTarget?.front, degrees),
      rearWithEstimate: rear ?? difference(reference.rear ?? estimateReference?.rear, target.rear ?? estimateTarget?.rear, degrees),
    };
  });
  return {
    samples,
    estimatedFrontCount: samples.filter(row => !finite(row.front) && finite(row.frontWithEstimate)).length,
    estimatedRearCount: samples.filter(row => !finite(row.rear) && finite(row.rearWithEstimate)).length,
  };
}
