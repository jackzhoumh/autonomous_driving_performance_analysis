import type { AnalysisProfile, IntegrationAnchor, Message, Point, SpeedIntegral, SpeedSample, SpeedSequences } from '../../contracts/types';
import { finite, get, lowerBound, num, predictionHorizonScope } from '../../../base/util';
import { dumpRow, readCurrentSolve, solverIndex, solverTimes, stageRows } from '../mpc/acado-snapshot';

import { fieldPath, planningPointAt, type IntegrationPlan } from '../trajectory/integration-start';

type Bindings = AnalysisProfile['bindings'];
type Solve = ReturnType<typeof readCurrentSolve>;
const tolerance = 1e-6;
function speedSample(t: number, v: number | undefined, source: string, reconstructed = false): SpeedSample {
  return { t, v: finite(v) ? v : undefined, source, quality: !finite(v) ? 'unavailable' : reconstructed ? 'reconstructed' : 'recorded' };
}

function planningOutput(points: Point[], ordered: boolean, horizon: number, source: string) {
  const bracketsZero = ordered && points.length > 0 && points[0]!.t < 0 && points.at(-1)!.t > 0;
  const scoped = bracketsZero
    ? points.filter(p => p.t >= 0 && p.t <= horizon)
    : predictionHorizonScope(points, horizon, p => finite(p.speed));
  const visible = scoped.map(p => speedSample(p.t, p.speed, source));
  if (!ordered) return visible;
  for (const t of new Set([0, horizon])) {
    if (visible.some(p => p.t === t) || t <= points[0]!.t || t >= points.at(-1)!.t) continue;
    const boundary = speedSample(t, planningPointAt(points, t)?.speed, source, true);
    if (t === 0) visible.unshift(boundary); else visible.push(boundary);
  }
  return visible;
}

function integrateSpeed(mode: IntegrationAnchor, plan: IntegrationPlan, b: Bindings): SpeedIntegral {
  const result: SpeedIntegral = { points: [], differences: [] };
  const stop = (issue: string, stoppedAt?: number) => Object.assign(result, { issue, stoppedAt });
  const { points, horizon } = plan, origin = plan.starts[mode];
  if (!origin.point) return stop(origin.issue!);
  const { t: start, speed: v0, acceleration: a0, jerk: firstJerk } = origin.point;
  if (!finite(v0) || !finite(a0)) return stop(mode === 'planning' ? '规划起始点缺少车速或加速度。' : '匹配点缺少可确定的初始车速或加速度。');
  result.initial = { t: start, v: v0, a: a0, timeSource: origin.timeSource!, vSource: origin.vSource!, aSource: origin.aSource! };
  const end = Math.min(horizon, points.at(-1)!.t);
  if (end < Math.max(0, start)) return stop('积分起点之后与预测域没有重叠。');
  if (start >= 0 && start <= horizon) result.points.push(speedSample(start, v0, result.initial.vSource, true));
  let t = start, v = v0, a = a0;
  const jerkPath = fieldPath(b, 'planningPoints', 'planJerk');
  const differencePath = 'Δ(' + fieldPath(b, 'planningPoints', 'planAcceleration') + ')/Δt';
  // Use the full original interval for acceleration differences, even at a clipped boundary.
  let rightIndex = Math.max(1, lowerBound(points, start, p => p.t));
  if (points[rightIndex]?.t <= start) rightIndex++;
  for (let i = rightIndex; i < points.length && t < end; i++) {
    const left = points[i - 1]!, right = points[i]!, next = Math.min(right.t, end);
    let method: SpeedSample['jerkMethod'] = 'planning';
    let j = left.jerk, source = jerkPath;
    if (i === rightIndex && finite(firstJerk)) { j = firstJerk; method = mode === 'planning' ? 'x0' : 'match'; source = origin.jerkSource!; }
    if (!finite(j)) {
      if (!finite(left.acceleration) || !finite(right.acceleration)) return stop('加加速度缺失，且相邻规划加速度不足以差分。', t);
      j = (right.acceleration - left.acceleration) / (right.t - left.t);
      method = 'difference';
      source = differencePath;
    }
    const velocity = (dt: number) => v + a * dt + .5 * j * dt * dt;
    const nextV = velocity(next - t), nextA = a + j * (next - t);
    if (!finite(nextV) || !finite(nextA)) return stop('速度积分结果超出有效数值范围。', t);
    if (method === 'difference') result.differences.push([t, next]);
    const add = (time: number, value: number) => result.points.push({ ...speedSample(time, value, source, true), jerk: j, jerkMethod: method });
    if (t < 0 && next > 0) add(0, velocity(-t));
    if (next >= 0) add(next, nextV);
    v = nextV; a = nextA; t = next;
  }
  return result;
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
  const rebuild = input.canRebuildReference && plan.ordered && plan.samePlan;
  const hasRefTable = solve.useDump && (solve.dump.tables.has('acadoVariables.y') || solve.dump.tables.has('acadoVariables.yN'));
  const refGrid = hasRefTable ? solverTimes : !refs.size && rebuild ? input.times : [];
  for (const t of nodeTimes(refs, refGrid, horizon, finite(firstV))) {
    const i = solverIndex(t), row = solve.useDump && i !== undefined ? stageRows(solve.dump, i).ref : undefined;
    const direct = refs.get(t);
    if (row) reference.push(speedSample(t, row[4], i === 30 ? 'acadoVariables.yN[4]' : `acadoVariables.y[${i}][4]`));
    else if (direct && finite(direct.v)) reference.push(direct);
    else if (Math.abs(t) <= tolerance && finite(firstV)) reference.push(speedSample(t, firstV, b.matchedReference.path + '.velocity_mps'));
    else if (rebuild) reference.push(speedSample(t, planningPointAt(plan.points, t)?.speed, planPath, true));
    else reference.push(direct ?? speedSample(t, undefined, ''));
  }
  if (!solve.accepted) return { reference, target };
  for (const t of nodeTimes(targets, solve.hasOutput ? solverTimes : [], horizon, solve.dump.fixedInitial)) {
    const direct = targets.get(t), i = solverIndex(t);
    const row = solve.useDump && i !== undefined ? stageRows(solve.dump, i) : undefined;
    if (direct && finite(direct.v)) target.push(direct);
    else if (row?.ref && row.residual) target.push(speedSample(t, row.ref[4] + row.residual[4], i === 30 ? 'yN[4] + DyN[4]' : `y[${i}][4] + Dy[${i}][4]`, true));
    else if (row?.state) target.push(speedSample(t, row.state[3], `acadoVariables.x[${i}][3]`));
    else if (Math.abs(t) <= tolerance && solve.dump.fixedInitial) {
      const x0 = solve.useDump ? dumpRow(solve.dump, 'acadoVariables.x0', 0) : undefined;
      target.push(speedSample(t, x0?.[3] ?? num(raw, b.initialSpeed), x0 ? 'acadoVariables.x0[3]' : b.initialSpeed.path, true));
    } else target.push(direct ?? speedSample(t, undefined, ''));
  }
  return { reference, target };
}

export function buildSpeedSequences(input: SpeedInputs, plan: IntegrationPlan): SpeedSequences {
  const b = input.bindings, path = fieldPath(b, 'planningPoints', 'planSpeed');
  return { planning: planningOutput(plan.points, plan.ordered, plan.horizon, path), ...controlSpeeds(input, plan, path),
    integrated: { position: integrateSpeed('position', plan, b), time: integrateSpeed('time', plan, b), planning: integrateSpeed('planning', plan, b) } };
}
