import type { AnalysisProfile, Anchor, Association, IntegrationAnchor, Message, Point, TrajectorySource } from '../../contracts/types';
import {gearDirection} from '../heading/display';
import { finite, get, lowerBound, num, sample, toMap, wrap } from '../../../base/util';

type Bindings = AnalysisProfile['bindings'];
type MatchMode = Exclude<IntegrationAnchor, 'planning'>;
const tolerance = 1e-6;
export const CILQR_INITIAL_STATE_PATH = 'debug.cilqr_data.x0';
export const positionMatchTimePath = 'debug.simple_mpc_debug.raw_input_debug.trajectory_match.position_match_point.absolute_timestamp_sec';

export interface IntegrationStart {
  path: string; binding: NonNullable<TrajectorySource['binding']>; issue?: string;
  point?: Point; timeSource?: string; vSource?: string; aSource?: string; jerkSource?: string;
  fallback?: {index: number; t: number; fields: string[]};
}
export interface IntegrationPlan {
  points: Point[]; validPoints: Point[]; reverse: boolean; ordered: boolean; samePlan: boolean; horizon: number;
  starts: Record<IntegrationAnchor, IntegrationStart>;
}

export function signedPlanningSpeed(v: number | undefined, gear: unknown) {
  if (!finite(v)) return undefined;
  if (gearDirection(gear) === 'reverse') return -Math.abs(v);
  if (gearDirection(gear) === 'forward') return Math.abs(v);
  return v;
}
export function signedPlanningDerivative(value: number | undefined, gear: unknown) {
  return finite(value) && (gearDirection(gear) === 'reverse') ? -value : value;
}
export function fieldPath(b: Bindings, group: string, field: string) {
  return [b[group]?.path, b[field]?.path].filter(Boolean).join('[].');
}

/** An exact node keeps its valid fields even if the adjacent node is incomplete. */
export function planningPointAt(points: Point[], t: number) {
  const i = lowerBound(points, t, p => p.t);
  for (const p of [points[i], points[i - 1]]) if (p && Math.abs(p.t - t) <= tolerance) return { ...p, t };
  return sample(points, t);
}

export function referenceSourceKind(value: unknown): 'current' | 'history' | 'unavailable' {
  if (value == null || String(value) === '1' || value === 'MPC_DEBUG_TRAJECTORY_SOURCE_CURRENT_EXTERNAL') return 'current';
  if (String(value) === '2' || value === 'MPC_DEBUG_TRAJECTORY_SOURCE_TRUSTED_HISTORY') return 'history';
  return 'unavailable';
}

function usesConsumedPlan(association: Association | undefined, raw: Message, b: Bindings) {
  return association?.mode === 'consumed' && !association.stale &&
    referenceSourceKind(get(raw, b.referenceSource.path)) === 'current';
}

function matchClock(mode: MatchMode, raw: Message, b: Bindings) {
  const binding = mode === 'position' ? 'positionMatchPoint' : 'timeMatchPoint';
  const path = b[binding].path, match = get(raw, path), nativePath = path + '.absolute_timestamp_sec';
  const oldClock = b.positionMatchTime;
  const useOldClock = mode === 'position' && (oldClock.path === nativePath || oldClock.path !== positionMatchTimePath);
  const configuredTime = useOldClock ? num(raw, oldClock) : undefined;
  const absolute = configuredTime ?? num(match, { path: 'absolute_timestamp_sec', unit: 's' });
  const relative = num(match, { path: 'relative_time_sec', unit: 's' });
  const timeSource = finite(configuredTime) ? oldClock.path : finite(absolute) ? nativePath : b.planningTime.path + ' + ' + path + '.relative_time_sec';
  return { binding, path, match, absolute, relative, timeSource } as const;
}

export function positionReferenceStart(raw: Message, b: Bindings, planning?: Association) {
  const { absolute, relative } = matchClock('position', raw, b);
  const stamp = num(planning?.data, b.planningTime);
  if (finite(absolute)) {
    if (finite(relative) && finite(stamp) && usesConsumedPlan(planning, raw, b) &&
        Math.abs(absolute - stamp - relative) > tolerance) return undefined;
    return absolute;
  }
  if (finite(relative) && finite(stamp) && usesConsumedPlan(planning, raw, b)) return stamp + relative;
}

interface Context {
  raw: Message; b: Bindings; association?: Association; base?: number; mapAnchor?: Anchor; gear: unknown; diagonal: boolean;
  points: Point[]; samePlan: boolean; publishedHeadings: boolean;
}
function matchedStart(mode: MatchMode, c: Context): IntegrationStart {
  const { b, points, base, gear } = c;
  const { binding, path, match, relative, absolute, timeSource } = matchClock(mode, c.raw, b);
  const unavailable = (issue: string) => ({ binding, path, issue });
  const stamp = num(c.association?.data, b.planningTime);
  if (!finite(absolute) && !finite(relative)) return unavailable('所选匹配点缺少时间。');
  if (!c.samePlan || !finite(stamp) || !finite(base)) return unavailable('无法将匹配点与本周期消费的规划时间对齐。');
  if (finite(absolute) && finite(relative) && Math.abs(absolute - stamp - relative) > tolerance) return unavailable('匹配点的绝对时间与规划相对时间冲突。');
  if (!c.points.length) return unavailable('规划时间缺失或非递增，无法积分。');
  if ([0, 2, 4, 5, 'MPC_DEBUG_POINT_MISSING', 'MPC_DEBUG_POINT_NONFINITE', 'MPC_DEBUG_POINT_NOT_EVALUATED', 'MPC_DEBUG_POINT_INVALID'].includes(match?.state))
    return unavailable('录包将所选匹配点标为无效。');
  const t = (absolute ?? stamp + relative!) - base;
  const right = lowerBound(points, t, p => p.t);
  const index = points[right]?.t === t ? right : right - 1;
  const plan = points[index];
  if (!plan || t > points.at(-1)!.t + tolerance) return unavailable('匹配点在规划时间范围之外。');
  const field = (name: string) => num(match, { path: name, unit: '' });
  const recorded = toMap({ t, x: field('x_m'), y: field('y_m'), travel: field('traj_heading_rad') }, b[binding].frame, c.mapAnchor);
  const reverse = gearDirection(gear) === 'reverse';
  const directionOffset = reverse ? Math.PI : 0;
  const useMatched = !c.publishedHeadings || gearDirection(gear) !== undefined;
  const matchedTravel = useMatched && finite(recorded.travel);
  const travel = matchedTravel ? wrap(recorded.travel! + directionOffset + (reverse ? b.planTravel.reverseOffset ?? 0 : 0)) : plan.travel;
  const body = !c.diagonal && finite(travel) ? wrap(travel + (reverse ? b.planBody.reverseOffset ?? Math.PI : 0)) : plan.body;
  const v = field('velocity_mps'), a = field('acceleration_mps2'), kappa = field('curvature_per_m'), jerk = field('jerk_mps3');
  const fields: string[] = [];
  if (!finite(recorded.x) && finite(plan.x)) fields.push('planX');
  if (!finite(recorded.y) && finite(plan.y)) fields.push('planY');
  if (!matchedTravel && finite(plan.travel)) fields.push('planTravel');
  if (c.diagonal && finite(body)) {
    const rows = get(c.association?.data, b.planningPoints.path);
    fields.push(finite(num(rows?.[index], b.planBody)) ? 'planBody' : 'planningBodyScalar');
  }
  if (!finite(v) && finite(plan.speed)) fields.push('planSpeed');
  if (!finite(a) && finite(plan.acceleration)) fields.push('planAcceleration');
  if (!finite(kappa) && finite(plan.kappa)) fields.push('planKappa');
  if (!finite(jerk) && finite(plan.jerk)) fields.push('planJerk');
  const point: Point = { t, x: recorded.x ?? plan.x, y: recorded.y ?? plan.y, body, travel,
    speed: v ?? plan.speed, acceleration: a ?? plan.acceleration, jerk, kappa: kappa ?? plan.kappa };
  return { path, binding, point, timeSource, vSource: finite(v) ? path + '.velocity_mps' : fieldPath(b, 'planningPoints', 'planSpeed'),
    aSource: finite(a) ? path + '.acceleration_mps2' : fieldPath(b, 'planningPoints', 'planAcceleration'), jerkSource: path + '.jerk_mps3',
    fallback: fields.length ? {index, t: plan.t, fields} : undefined };
}

function planningStart(c: Context): IntegrationStart {
  const { b, gear } = c, mapping = b.cilqrInitialState, plan = c.association?.data;
  let path = mapping?.path ?? '', state = get(plan, path);
  if (path === CILQR_INITIAL_STATE_PATH && state == null) {
    const alternate = 'debug.planning_data.cilqr_data.x0';
    if (get(plan, alternate) != null) { path = alternate; state = get(plan, path); }
  }
  const binding = 'cilqrInitialState' as const;
  const unavailable = (issue: string) => ({ binding, path, issue });
  if (!state) return unavailable('规划消息缺少积分初始状态。');
  if (!c.points.length) return unavailable('规划时间缺失或非递增，无法积分。');
  const field = (key: string) => num(state, { path: key, unit: '' });
  const pose = toMap({ t: 0, x: field('x'), y: field('y'), body: field('theta') }, mapping?.frame ?? 'map', c.mapAnchor);
  const { x, y, body: theta } = pose;
  if (!finite(x) || !finite(y)) return unavailable('规划起始点缺少可对齐的地图坐标。');
  const anchor = c.points.find(p => finite(p.station) && Math.abs(p.station) <= tolerance && finite(p.x) && finite(p.y) && Math.hypot(p.x - x, p.y - y) <= tolerance);
  if (!anchor) return unavailable('缺少与积分初始位置相符的规划零里程节点，无法对齐时间。');
  const v = field('v'), a = field('a'), kappa = field('kappa'), reverse = gearDirection(gear) === 'reverse';
  const point: Point = { t: anchor.t, x, y, body: finite(theta) ? wrap(theta + (reverse ? b.planBody.reverseOffset ?? Math.PI : 0)) : undefined,
    travel: c.diagonal ? anchor.travel : theta, speed: signedPlanningSpeed(v, gear), acceleration: signedPlanningDerivative(a, gear),
    jerk: signedPlanningDerivative(field('jerk'), gear), kappa: signedPlanningDerivative(kappa, gear) };
  return { path, binding, point, timeSource: fieldPath(b, 'planningPoints', 'planTime'), vSource: path + '.v', aSource: path + '.a', jerkSource: path + '.jerk' };
}

export function prepareIntegrationPlan(raw: Message, b: Bindings, association: Association | undefined, base: number | undefined,
  mapped: Point[], mapAnchor: Anchor | undefined, horizon: number, publishedHeadings = false): IntegrationPlan {
  const data = association?.data, rows = get(data, b.planningPoints.path), gear = get(data, b.planningGear.path);
  const points: Point[] = [];
  // Preserve the complete recorded sequence for display and the continuous prefix for integration.
  let brokenAt: number | undefined;
  if (mapped.length && Array.isArray(rows)) for (const row of rows) {
    if (!finite(num(row, b.planTime))) {
      brokenAt ??= points.length;
      continue;
    }
    const time = mapped[points.length]?.t;
    if (!finite(time) || (points.length && time <= points.at(-1)!.t)) brokenAt ??= points.length;
    points.push({ ...mapped[points.length], speed: signedPlanningSpeed(num(row, b.planSpeed), gear), acceleration: signedPlanningDerivative(num(row, b.planAcceleration), gear),
      jerk: signedPlanningDerivative(num(row, b.planJerk), gear), kappa: signedPlanningDerivative(num(row, b.planKappa), gear) });
  }
  const validPoints = brokenAt === undefined ? points : points.slice(0, brokenAt);
  const ordered = points.length > 0 && brokenAt === undefined;
  const samePlan = usesConsumedPlan(association, raw, b);
  const c = { raw, b, association, base, mapAnchor, gear, diagonal: get(data, b.planningDiagonal.path) === true, points: validPoints, samePlan, publishedHeadings };
  return { points, validPoints, reverse: gearDirection(gear) === 'reverse', ordered, samePlan, horizon, starts: { position: matchedStart('position', c), time: matchedStart('time', c), planning: planningStart(c) } };
}
