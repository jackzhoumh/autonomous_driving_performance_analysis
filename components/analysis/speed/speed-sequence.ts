import type { AnalysisProfile, Message, Point, SpeedIntegral, SpeedSample, SpeedSequences } from '../../contracts/types';
import { finite, get, num, predictionHorizonScope } from '../../../base/util';
import { dumpRow, readCurrentSolve, solverIndex, solverTimes, stageRows } from '../mpc/acado-snapshot';

import {longitudinalInput, segmentTimes, type PlanningWindow, type PlanningWindows} from '../trajectory/planning-motion';
import { fieldPath, planningPointAt, type IntegrationPlan } from '../trajectory/integration-start';

type Bindings = AnalysisProfile['bindings'];
type Solve = ReturnType<typeof readCurrentSolve>;
const tolerance = 1e-6;
function speedSample(t: number, v: number | undefined, source: string, reconstructed = false): SpeedSample {
  return { t, v: finite(v) ? v : undefined, source, quality: !finite(v) ? 'unavailable' : reconstructed ? 'reconstructed' : 'recorded' };
}

function planningOutput(points: Point[], ordered: boolean, horizon: number, source: string, reverse: boolean) {
  const bracketsZero = ordered && points.length > 0 && points[0]!.t < 0 && points.at(-1)!.t > 0;
  const scoped = bracketsZero
    ? points.filter(p => p.t >= 0 && p.t <= horizon)
    : predictionHorizonScope(points, horizon, p => finite(p.speed));
  const visible: SpeedSample[] = scoped.map(p => ({...speedSample(p.t, p.speed, source),
    ...(p.breakBefore ? {breakBefore:true} : {}), recordedJerk: reverse && finite(p.jerk) ? -p.jerk : p.jerk}));
  if (!ordered) return visible;
  for (const t of new Set([0, horizon])) {
    if (visible.some(p => p.t === t) || t <= points[0]!.t || t >= points.at(-1)!.t) continue;
    const boundary = speedSample(t, planningPointAt(points, t)?.speed, source, true);
    if (t === 0) visible.unshift(boundary); else visible.push(boundary);
  }
  return visible;
}

function integrateSpeed(window: PlanningWindow, b: Bindings): SpeedIntegral {
  const result: SpeedIntegral = {points: [], differences: []};
  const stop = (issue: string, stoppedAt?: number) => Object.assign(result, {issue, stoppedAt});
  const {origin} = window;
  if (!origin.point || (window.issue && window.stoppedAt === undefined)) return stop(window.issue!);
  const {t: start, speed: v0, acceleration: a0} = origin.point;
  if (!finite(v0)) return stop('段首缺少有效车速。');
  result.initial = {t: start, v: v0, a: a0, timeSource: origin.timeSource!, vSource: origin.vSource!, aSource: origin.aSource!};
  if (start >= 0) result.points.push(speedSample(start, v0, result.initial.vSource, true));
  let v = v0;
  const jerkPath = fieldPath(b, 'planningPoints', 'planJerk');
  const differencePath = 'Δ(' + fieldPath(b, 'planningPoints', 'planAcceleration') + ')/Δt';
  for (const {input, end} of window.intervals) {
    const {t, jerk, jerkMethod} = input, motion = longitudinalInput(input);
    if (!motion.deltaV) return stop(motion.issue, t);
    const source = jerkMethod === 'difference' ? differencePath : jerkMethod === 'planning' ? jerkPath : origin.jerkSource!;
    if (jerkMethod === 'difference') result.differences.push([input.left, input.right]);
    const previous = v;
    for (const time of segmentTimes(t, end)) {
      const dt = time - t;
      v = previous + motion.deltaV(dt);
      if (!finite(v)) return stop('速度积分结果超出有效数值范围。', result.points.at(-1)?.t ?? t);
      if (time >= 0) result.points.push({...speedSample(time, v, source, true),
        jerk, jerkMethod, step: {input, v: previous, dt}});
    }
  }
  return window.issue ? stop(window.issue, window.stoppedAt) : result;
}

interface SpeedInputs {
  bindings: Bindings; raw: Message; horizon: number;
  times: number[]; reference: Point[]; target: Point[]; solve: Solve; canRebuildReference: boolean;
}

function directSpeeds(points: Point[], raw: unknown, b: Bindings, prefix: 'reference' | 'target') {
  const samples = new Map<number, SpeedSample>();
  if (!Array.isArray(raw) || !raw.length || !points.every((p, i) => !i || p.t > points[i - 1]!.t)) return samples;
  const source = fieldPath(b, prefix + 'Points', prefix + 'Speed');
  points.forEach((point, i) => samples.set(point.t, speedSample(point.t, num(raw[i], b[prefix + 'Speed']), source, !finite(num(raw[i], b[prefix + 'Time'])))));
  return samples;
}

function nodeTimes(direct: Map<number, SpeedSample>, grid: number[], horizon: number, includeStart: boolean) {
  const times = new Set(direct.keys());
  const recordedGridTimes = new Map<number, number>();
  for (const t of times) {
    const i = solverIndex(t);
    if (i !== undefined) recordedGridTimes.set(i, t);
  }
  // Keep real sample times and explicit gaps in a partially recorded solver table.
  for (const t of includeStart ? [0, ...grid] : grid) {
    const i = solverIndex(t);
    times.add(i === undefined ? t : recordedGridTimes.get(i) ?? t);
  }
  return [...times].filter(t => finite(t) && t >= 0 && t <= horizon).sort((a, z) => a - z);
}

function controlSpeeds(input: SpeedInputs, plan: IntegrationPlan, planPath: string) {
  const { raw, bindings: b, solve, horizon } = input;
  const refs = directSpeeds(input.reference, get(raw, b.referencePoints.path), b, 'reference');
  const targets = directSpeeds(input.target, get(raw, b.targetPoints.path), b, 'target');
  const firstRef = get(raw, b.matchedReference.path);
  const firstV = num(firstRef, { path: 'velocity_mps', unit: 'm/s' });
  const reference: SpeedSample[] = [], target: SpeedSample[] = [];
  const rebuild = input.canRebuildReference && plan.samePlan;
  const hasRefTable = solve.useDump && (solve.dump.tables.has('acadoVariables.y') || solve.dump.tables.has('acadoVariables.yN'));
  const refGrid = hasRefTable ? solverTimes : !refs.size && rebuild ? input.times : [];
  for (const t of nodeTimes(refs, refGrid, horizon, finite(firstV))) {
    const i = solverIndex(t), row = solve.useDump && i !== undefined ? stageRows(solve.dump, i).ref : undefined;
    const direct = refs.get(t);
    if (row && finite(row[4])) reference.push(speedSample(t, row[4], i === 30 ? 'acadoVariables.yN[4]' : `acadoVariables.y[${i}][4]`));
    else if (direct && finite(direct.v)) reference.push(direct);
    else if (Math.abs(t) <= tolerance && finite(firstV)) reference.push(speedSample(t, firstV, b.matchedReference.path + '.velocity_mps'));
    else if (rebuild) {
      const point = planningPointAt(plan.points, t);
      const value = speedSample(t, point?.speed, planPath, true);
      const previous = reference.at(-1);
      if (point?.breakBefore || (previous && plan.points.some(q => q.breakBefore && q.t > previous.t && q.t <= t))) value.breakBefore = true;
      reference.push(value);
    }
    else reference.push(direct ?? speedSample(t, undefined, ''));
  }
  if (!solve.accepted) return { reference, target };
  for (const t of nodeTimes(targets, solve.hasOutput ? solverTimes : [], horizon, solve.dump.fixedInitial)) {
    const direct = targets.get(t), i = solverIndex(t);
    const row = solve.useDump && i !== undefined ? stageRows(solve.dump, i) : undefined;
    if (direct && finite(direct.v)) target.push(direct);
    else if (row?.ref && row.residual && finite(row.ref[4] + row.residual[4])) target.push({...speedSample(t, row.ref[4] + row.residual[4], i === 30 ? 'yN[4] + DyN[4]' : `y[${i}][4] + Dy[${i}][4]`, true),residual:{reference:row.ref[4],delta:row.residual[4]}});
    else if (row?.state && finite(row.state[3])) target.push(speedSample(t, row.state[3], `acadoVariables.x[${i}][3]`));
    else if (Math.abs(t) <= tolerance && solve.dump.fixedInitial) {
      const x0 = solve.useDump ? dumpRow(solve.dump, 'acadoVariables.x0', 0) : undefined;
      target.push(speedSample(t, finite(x0?.[3]) ? x0[3] : num(raw, b.initialSpeed), finite(x0?.[3]) ? 'acadoVariables.x0[3]' : b.initialSpeed.path, true));
    } else target.push(direct ?? speedSample(t, undefined, ''));
  }
  return { reference, target };
}

export function buildSpeedSequences(input: SpeedInputs, plan: IntegrationPlan, windows: PlanningWindows): SpeedSequences {
  const b = input.bindings, path = fieldPath(b, 'planningPoints', 'planSpeed');
  return { planning: planningOutput(plan.points, plan.ordered, plan.horizon, path, plan.reverse), ...controlSpeeds(input, plan, path),
    integrated: { position: integrateSpeed(windows.position, b), time: integrateSpeed(windows.time, b), planning: integrateSpeed(windows.planning, b) } };
}
