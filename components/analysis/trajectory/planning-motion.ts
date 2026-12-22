import {finite, lowerBound, wrap} from '../../../base/util';
import type {IntegrationAnchor, Point} from '../../contracts/types';
import type {IntegrationPlan, IntegrationStart} from './integration-start';

export type JerkMethod = 'match' | 'planning' | 'difference' | 'x0';
export interface PlanningInput {
  t: number;
  index: number;
  left: number;
  right: number;
  leftA?: number;
  rightA?: number;
  leftK?: number;
  rightK?: number;
  v?: number;
  a?: number;
  jerk?: number;
  jerkMethod: JerkMethod;
  kappa?: number;
  dkappa?: number;
  travel?: number;
  direction?: number;
}

export interface IntegrationStatus {
  issue?: string;
  stoppedAt?: number;
}

export interface PlanningWindow extends IntegrationStatus {
  origin: IntegrationStart;
  intervals: {input: PlanningInput; end: number}[];
}
export type PlanningWindows = Record<IntegrationAnchor, PlanningWindow>;

function slope(from: number | undefined, to: number | undefined, dt: number) {
  if (finite(from) && finite(to) && dt > 0) return (to - from) / dt;
}

/** Only the two derivative estimates may use the next recorded state. */
function segmentInput(points: Point[], index: number, reverse: boolean, first?: IntegrationStart): PlanningInput {
  const left = points[index], right = points[index + 1], dt = right.t - left.t;
  const state = first?.point ?? left;
  let jerk = first?.point?.jerk;
  let jerkMethod: JerkMethod = first?.binding === 'cilqrInitialState' ? 'x0' : 'match';
  if (!finite(jerk)) {
    jerk = left.jerk;
    jerkMethod = 'planning';
  }
  if (!finite(jerk)) {
    jerk = slope(left.acceleration, right.acceleration, dt);
    jerkMethod = 'difference';
  }
  // Planning headings follow the path. Signed reverse speeds need the opposite projection axis.
  const direction = finite(state.travel) ? wrap(state.travel + (reverse ? Math.PI : 0)) : undefined;
  return {
    t: state.t, index, left: left.t, right: right.t,
    leftA: left.acceleration, rightA: right.acceleration, leftK: left.kappa, rightK: right.kappa,
    v: state.speed, a: state.acceleration, kappa: state.kappa, travel: state.travel, direction, jerk, jerkMethod,
    dkappa: slope(left.kappa, right.kappa, dt),
  };
}

/** Keep the original bracket even when the anchor or the horizon clips it. */
export function planningWindow(points: Point[], horizon: number, origin: IntegrationStart,
    reverse = false, brokenTime = false): PlanningWindow {
  const result: PlanningWindow = {origin, intervals: []};
  if (!origin.point) return {...result, issue: origin.issue};
  const start = origin.point.t;
  const tail = points.at(-1)?.t;
  if (!finite(tail) || Math.min(tail, horizon) < Math.max(0, start)) {
    return {...result, issue: '积分起点之后与预测域没有重叠。'};
  }
  const right = lowerBound(points, start, p => p.t);
  const first = points[right]?.t === start ? right : right - 1;
  if (first < 0) return {...result, issue: '匹配点在规划时间范围之外。'};
  for (let i = first; i + 1 < points.length && points[i].t < horizon; ++i) {
    const input = segmentInput(points, i, reverse, i === first ? origin : undefined);
    const end = Math.min(points[i + 1].t, horizon);
    if (end > input.t) result.intervals.push({input, end});
  }
  if (brokenTime && tail < horizon) {
    result.issue = '规划时间缺失或非递增，积分在最后有效节点停止。';
    result.stoppedAt = tail;
  }
  return result;
}

export function planningWindows(plan: IntegrationPlan): PlanningWindows {
  const make = (mode: IntegrationAnchor) => planningWindow(plan.validPoints, plan.horizon,
    plan.starts[mode], plan.reverse, !plan.ordered);
  return {planning: make('planning'), time: make('time'), position: make('position')};
}

/** Zero is an observation within the segment, never a new motion sample. */
export function segmentTimes(start: number, end: number): number[] {
  return start < 0 && end > 0 ? [0, end] : [end];
}

export function longitudinalInput(input: PlanningInput) {
  const {a, jerk} = input;
  if (!finite(a)) return {issue: '段首缺少有效加速度。'} as const;
  if (!finite(jerk)) return {issue: '加加速度缺失，且相邻规划加速度不足以差分。'} as const;
  return {a, jerk, deltaV: (dt: number) => dt * (a + 0.5 * jerk * dt)};
}

/** Exact integral of (v + aτ + jτ²/2)(κ + κ̇τ) over a single interval. */
// Inputs belong to an immutable planning window. Its three layers share the
// same polynomial and reuse the angular increment at a common observation.
const motions = new WeakMap<PlanningInput, ReturnType<typeof compileMotion>>();
export function planarInput(input: PlanningInput) {
  let motion = motions.get(input);
  if (!motion) motions.set(input,motion=compileMotion(input));
  return motion;
}
function compileMotion(input: PlanningInput) {
  const {v, kappa, dkappa} = input;
  if (!finite(v)) return {issue: '段首缺少有效车速。'} as const;
  if (!finite(kappa) || !finite(dkappa)) return {issue: '缺少段首曲率或相邻规划曲率不足以差分。'} as const;
  const longitudinal = longitudinalInput(input);
  if (!longitudinal.deltaV) return {issue: longitudinal.issue};
  const {a, jerk} = longitudinal;
  const c1 = v * kappa;
  const c2 = (v * dkappa + a * kappa) / 2;
  const c3 = (a * dkappa + 0.5 * jerk * kappa) / 3;
  const c4 = jerk * dkappa / 8;
  let lastTime = NaN, lastValue = NaN;
  return {
    speed: (dt: number) => v + longitudinal.deltaV(dt),
    deltaHeading(dt: number) {
      if (dt !== lastTime) {
        lastTime=dt;
        lastValue=dt * (c1 + dt * (c2 + dt * (c3 + dt * c4)));
      }
      return lastValue;
    },
  };
}
