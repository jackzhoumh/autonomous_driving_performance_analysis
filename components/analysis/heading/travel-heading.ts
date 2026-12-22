import type { AnalysisProfile, Binding, HeadingBasis, HeadingDirection, Message, Point, Quality, Series } from '../../contracts/types';
import { finite, get, lowerBound, num, tangent, wrap } from '../../../base/util';
import { headingSeriesLabels } from '../../../base/i18n/i18n';
import { dumpRow, readCurrentSolve, solverIndex, solverTimes, stageRows } from '../mpc/acado-snapshot';
import {planarInput, segmentTimes, type PlanningWindow} from '../trajectory/planning-motion';
import {controlDirection, displayNodes, gearDirection, headingEvidence, recordedHeading, type HeadingNode} from './display';

const missing: HeadingNode = { value: null, quality: 'unavailable', source: '缺少同节点求解依据' };
const node = (angle: number, source: string, quality: Quality = 'reconstructed'): HeadingNode => ({ value: wrap(angle), quality, source });
const epsilon = 1e-6;

function direction(speed: number | undefined, gear: unknown): number | undefined {
  if (finite(speed) && Math.abs(speed) > epsilon) return speed < 0 ? Math.PI : 0;
  if (gearDirection(gear) === 'reverse') return Math.PI;
  if (gearDirection(gear) === 'forward') return 0;
}

function matching<T>(items: T[], t: number, time: (q: T) => number): T | undefined {
  const i = lowerBound(items, t - epsilon, time), q = items[i];
  if (q !== undefined && Math.abs(time(q) - t) <= epsilon) return q;
}

function referenceAt(points: Point[], t: number): { angle: number; exact: boolean } | undefined {
  const i = lowerBound(points, t - epsilon, q => q.t), b = points[i];
  if (!b) return;
  if (Math.abs(b.t - t) <= epsilon) return finite(b.travel) ? { angle: b.travel, exact: true } : undefined;
  const a = points[i - 1];
  if (a && !b.breakBefore && a.t < t && finite(a.travel) && finite(b.travel)) {
    return { angle: wrap(a.travel + (t - a.t) / (b.t - a.t) * wrap(b.travel - a.travel)), exact: false };
  }
}

function fieldNode(raw: Message | undefined, b: Binding | undefined, origin: number | undefined,
  travelDirection: number | undefined, basis?: HeadingBasis, path = b?.path ?? '') {
  if (basis && b) {
    const native = recordedHeading(raw, b, origin, path, basis);
    return finite(native.value) ? native : undefined;
  }
  const angle = num(raw, b);
  if (!finite(angle) || !b || (b.frame === 'ego' && !finite(origin))) return;
  if (b.reverseOffset && !finite(travelDirection)) return;
  const reverseOffset = travelDirection === Math.PI ? b.reverseOffset ?? 0 : 0;
  return node(angle + reverseOffset + (b.frame === 'ego' ? origin! : 0), b.path, 'recorded');
}

function wheelHeading(body: number | undefined, front: number | undefined, rear: number | undefined, offset: number | undefined,
  geometry: readonly number[], source: string): HeadingNode | undefined {
  const [lf, lr] = geometry;
  if (!finite(body) || !finite(front) || !finite(rear) || !finite(offset) || !finite(lf) || !finite(lr) || lf <= 0 || lr <= 0) return;
  const beta = Math.atan((lr * Math.tan(front) + lf * Math.tan(rear)) / (lf + lr));
  if (finite(beta)) return {...node(body + beta + offset, source),
    inputs:{'lf (m)':lf,'lr (m)':lr,'δf (rad)':front,'δr (rad)':rear,'ψ (rad)':body,'β (rad)':beta}};
}

export function makeHeadingSeries(key: string, times: number[], nodes: HeadingNode[]): Series {
  const valid = nodes.filter(v => finite(v.value));
  const quality = headingEvidence(nodes);
  return { key, label: headingSeriesLabels[key], quality, t: times, values: nodes.map(v => v.value), evidence: nodes.map(({value, ...evidence}) => evidence),
    note: [...new Set(valid.map(v => v.source))].join(' / ') };
}

/** Each heading keeps its own initial angle and shares the segment's angular increment. */
export function integratePlanningHeadings(window: PlanningWindow, origin = window.origin): Series[] {
  return (['body', 'travel'] as const).map(field => {
    const times: number[] = [], nodes: HeadingNode[] = [];
    const finish = (issue?: string, stoppedAt?: number) => {
      const series = makeHeadingSeries('planning_integrated_' + field, times, nodes);
      if (issue) {
        series.issue = issue;
        series.stoppedAt = stoppedAt;
        if (!nodes.length) series.note = issue;
      } else {
        series.note = '按段首运动状态积分航向增量。';
      }
      return series;
    };
    if (!origin.point || (window.issue && window.stoppedAt === undefined)) return finish(origin.issue ?? window.issue);
    let angle = origin.point[field];
    if (!finite(angle)) return finish('缺少规划车速、曲率或起算航向');
    if (origin.point.t >= 0) {
      times.push(origin.point.t);
      nodes.push(node(angle, '规划航向初值 · ' + origin.path));
    }
    for (const {input, end} of window.intervals) {
      const motion = planarInput(input);
      if (!motion.deltaHeading) return finish(motion.issue, input.t);
      const initial: number = angle;
      for (const time of segmentTimes(input.t, end)) {
        const dt = time - input.t, delta = motion.deltaHeading(dt);
        angle = initial + delta;
        if (!finite(angle)) return finish('规划积分结果超出有效数值范围。', times.at(-1) ?? input.t);
        if (time >= 0) {
          times.push(time);
          nodes.push({...node(angle, '按段首运动状态积分航向增量。'), integration: {input, dt, initial, delta}});
        }
      }
    }
    return finish(window.issue, window.stoppedAt);
  });
}

interface Inputs {
  nativeHeadings?: boolean;
  profile: AnalysisProfile; raw: Message; gear: unknown; origin?: number;
  reference: Point[]; referenceQuality: Quality; explicitReference: boolean; planningReference: Point[];
  target: Point[]; targetRaw: Message[]; assumedTargetTimes: boolean; times: number[];
}

/** Resolve travel directions using data belonging to this solve. Angles provided to the UI are in map coordinates. */
export function resolveTravelHeadings(input: Inputs, solve: ReturnType<typeof readCurrentSolve>) {
  const { profile, raw, gear, origin, reference, target, targetRaw } = input, b = profile.bindings;
  const { dump, attempted, accepted, targetAligned, useDump, hasOutput } = solve;
  const native = input.nativeHeadings, confirmedGear = gearDirection(gear);
  const refDirections: (HeadingDirection | undefined)[] = [], targetDirections: (HeadingDirection | undefined)[] = [];
  const hasReference = useDump && (dump.tables.has('acadoVariables.y') || dump.tables.has('acadoVariables.yN'));
  const firstRecorded = get(raw, b.matchedReference.path);
  const initialSpeed = num(raw, b.initialSpeed);
  const firstReference = attempted ? fieldNode(raw, b.firstReferenceTravel, origin, direction(firstRecorded?.velocity_mps, gear), native ? 'vehicle' : undefined) : undefined;
  const referenceTimes = hasReference ? solverTimes : reference.length ? reference.map(q => q.t) : firstReference ? input.times : [];
  const fixedNode = accepted && dump.fixedInitial && finite(origin) &&
    ((finite(num(raw, b.initialFront)) && finite(num(raw, b.initialRear))) || (useDump && !!dumpRow(dump, 'acadoVariables.x0', 0)));
  const targetTimes = hasOutput ? solverTimes : target.length ? target.map(q => q.t) : fixedNode ? input.times : [];
  const recordedPoints = input.explicitReference ? get(raw, b.referencePoints.path) : undefined;
  const recordedNodes = Array.isArray(recordedPoints) ? reference.map((_, i) =>
    fieldNode(recordedPoints[i], b.referenceTravel, origin, direction(num(recordedPoints[i], b.referenceSpeed), gear),
      native ? 'vehicle' : undefined, b.referencePoints.path + '[].' + b.referenceTravel.path)) : undefined;
  const fallbackPoints = recordedNodes ? reference.map((q, i) => ({...q, travel: recordedNodes[i]?.value ?? undefined})) : reference;
  const refSorted = reference.every((q, i) => !i || q.t > reference[i - 1].t);
  const refNodes = referenceTimes.map((t, position) => {
    const index = solverIndex(t);
    const ref = useDump && index !== undefined ? stageRows(dump, index).ref : undefined;
    if (native) {
      const q = reference[position];
      const speed = ref?.[4] ?? (q && Math.abs(q.t - t) <= epsilon && input.explicitReference ? q.speed : undefined)
        ?? (Math.abs(t) <= epsilon ? firstRecorded?.velocity_mps : undefined);
      refDirections.push(controlDirection(confirmedGear, speed));
    }
    if (ref && finite(origin)) {
      const offset = native ? 0 : direction(ref[4], gear);
      if (finite(ref[2]) && finite(ref[3]) && finite(offset)) {
        return {...node(origin + ref[2] + ref[3] + offset, index === 30 ? 'acadoVariables.yN[2] + yN[3]' : 'acadoVariables.y[2] + y[3]'),
          inputs:{'y[2] (rad)':ref[2],'β = y[3] (rad)':ref[3]}};
      }
    }
    const q = fallbackPoints[position];
    const fallback = q && Math.abs(q.t - t) <= epsilon && finite(q.travel) ? { angle: q.travel, exact: true }
      : refSorted ? referenceAt(fallbackPoints, t) : undefined;
    if (input.explicitReference && fallback) {
      if (native && fallback.exact) {
        const row = q && Math.abs(q.t - t) <= epsilon ? position : lowerBound(reference, t - epsilon, p => p.t);
        const direct = recordedNodes?.[row];
        if (direct) return {...direct, quality: input.referenceQuality};
      }
      return node(fallback.angle, b.referencePoints.path + ' / ' + b.referenceTravel.path, fallback.exact ? input.referenceQuality : 'reconstructed');
    }
    if (Math.abs(t) <= epsilon && firstReference) return firstReference;
    const planned = fallback ?? referenceAt(input.planningReference, t);
    return planned ? {...node(planned.angle, '实际消费规划 · 按参考匹配起点重建'), basis: 'planning' as const, breakBefore:q?.breakBefore} : missing;
  });

  const atTime = target.map((q, i) => ({ t: q.t, q, raw: targetRaw[i] }));
  const supported = targetTimes.map(t => {
    if (!accepted) return { ...missing, source: '当前周期无成功求解目标' };
    const observed = matching(atTime, t, item => item.t);
    const q = observed?.q, obj = observed?.raw, index = solverIndex(t);
    const rows = useDump && index !== undefined ? stageRows(dump, index) : undefined;
    const y = rows?.ref, dy = rows?.residual, x = rows?.state;
    const solvedSpeed = y && dy && finite(y[4]) && finite(dy[4]) ? y[4] + dy[4] : undefined;
    const velocity = finite(solvedSpeed) ? solvedSpeed : finite(x?.[3]) ? x[3] : q?.speed;
    const speed = velocity ?? (index === 0 ? initialSpeed : undefined);
    if (native) targetDirections.push(controlDirection(confirmedGear, speed));
    const offset = native ? 0 : direction(speed, gear);
    const direct = fieldNode(obj, b.targetTravel, origin, offset, native ? 'planning' : undefined,
      b.targetPoints.path + '[].' + b.targetTravel.path);
    if (direct) return input.assumedTargetTimes ? { ...direct, quality: 'reconstructed' as const, source: direct.source + '（节点时间按配置）' } : direct;
    if (y && dy && finite(offset) && finite(y[3]) && finite(dy[3])) {
      const body = finite(origin) && finite(y[2]) && finite(dy[2]) ? origin + y[2] + dy[2] : undefined;
      const inputs={'y[3] (rad)':y[3],'Dy[3] (rad)':dy[3],'β (rad)':y[3]+dy[3]};
      if (finite(body)) return {...node(body + y[3] + dy[3] + offset, index === 30 ? 'ACADO yN + DyN（车身航向与侧偏角）' : 'ACADO y + Dy（车身航向与侧偏角）'),
        inputs:{...inputs,'y[2] (rad)':y[2],'Dy[2] (rad)':dy[2],'ψ (rad)':body}};
      if (finite(q?.body)) return {...node(q.body + y[3] + dy[3] + offset, index === 30 ? '优化车身航向 + ACADO (yN + DyN) 侧偏角' : '优化车身航向 + ACADO (y + Dy) 侧偏角'),
        inputs:{...inputs,'ψ (rad)':q.body}};
    }
    const body = finite(q?.body) ? q.body : finite(origin) && finite(x?.[2]) ? origin + x[2] : undefined;
    const beta = num(obj, b.targetSlip);
    if (finite(body) && finite(beta) && finite(offset)) return {...node(body + beta + offset, '优化车身航向 + ' + b.targetSlip.path),inputs:{'ψ (rad)':body,'β (rad)':beta}};
    const geometry = rows?.od ?? [profile.defaults.frontLength, profile.defaults.rearLength];
    const lengths = rows?.od ? ' · acadoVariables.od 轴距参数' : ' · 配置轴距参数';
    const byWheels = wheelHeading(body, num(obj, b.targetFront), num(obj, b.targetRear), offset, geometry, '优化节点前后轮角' + lengths);
    if (byWheels) return byWheels;
    if (x) {
      const xBody = finite(origin) && finite(x[2]) ? origin + x[2] : body;
      const predicted = wheelHeading(xBody, x[5], x[6], offset, geometry, 'acadoVariables.x 优化状态' + lengths);
      if (predicted) return predicted;
    }
    if (index === 0 && dump.fixedInitial) {
      const x0 = useDump ? dumpRow(dump, 'acadoVariables.x0', 0) : undefined;
      if (x0) {
        const initial = wheelHeading(finite(origin) && finite(x0[2]) ? origin + x0[2] : body, x0[5], x0[6],
          native ? 0 : direction(x0[3], gear) ?? offset, geometry, 'acadoVariables.x0 固定初始状态' + lengths);
        if (initial) return initial;
      }
      const initial = wheelHeading(body ?? origin, num(raw, b.initialFront), num(raw, b.initialRear),
        offset, geometry, '固定初始状态 initial_state 前后轮角' + lengths);
      if (initial) return initial;
    }
    return missing;
  });
  if (native) {
    for (const [i, n] of refNodes.entries()) refNodes[i] = {...n, basis: n.basis ?? 'vehicle', direction: refDirections[i]};
    for (const [i, n] of supported.entries()) supported[i] = {...n, basis: n.basis ?? 'vehicle', direction: targetDirections[i]};
  }
  const refSeries = makeHeadingSeries('reference_travel', referenceTimes, refNodes);
  const targetSeries = makeHeadingSeries('target_travel', targetTimes, supported);
  targetSeries.allowXY = accepted && target.length >= 2;
  const warning = dump.warning ?? (dump.tables.size && !targetAligned ? '优化轨迹时间网格与 ACADO 快照不符，已跳过快照' : undefined);
  return { refSeries, targetSeries, warning };
}

/** XY tangents are evaluated only when the user requests gap filling. */
export function optionalTangents(target: Point[], enabled: boolean) {
  const result = new Map<number, number>();
  if (enabled) tangent(target).forEach((angle, i) => {
    const q = target[i];
    if (finite(angle) && !(finite(q.speed) && Math.abs(q.speed) <= epsilon)) result.set(q.t, angle);
  });
  return result;
}

export function shownNode(s: Series, i: number, fill?: Map<number, number>): HeadingNode {
  const value = s.values[i];
  if (finite(value)) return { value, quality: s.evidence?.[i]?.quality ?? s.quality, source: s.evidence?.[i]?.source ?? s.note };
  const xy = s.allowXY ? fill?.get(s.t[i]) : undefined;
  if (finite(xy)) return { value: xy, quality: 'estimated', source: '优化 XY 时序切线估算' };
  return { ...missing, source: s.evidence?.[i]?.source ?? '未记录' };
}

/** Pair matching prediction times; an absent reference or target never turns into a zero error. */
export function travelErrors(reference: Series, target: Series, fill?: Map<number, number>) {
  const errors: number[] = [];
  let estimatedCount = 0;
  const refs: Point[] = reference.t.map((t, i) => ({ t, travel: reference.values[i] ?? undefined }));
  if (!refs.every((q, i) => !i || q.t > refs[i - 1].t)) return { errors, estimatedCount };
  target.t.forEach((t, i) => {
    const ref = referenceAt(refs, t), actual = shownNode(target, i, fill);
    if (finite(ref?.angle) && finite(actual.value)) {
      errors.push(wrap(ref.angle - actual.value) * 180 / Math.PI);
      if (actual.quality === 'estimated') estimatedCount++;
    }
  });
  return { errors, estimatedCount };
}

/** A difference needs a common axis; two published angles can still be compared without a gear. */
export function displayHeadingErrors(reference: Series, target: Series, fill?: Map<number, number>) {
  const errors: number[] = [];
  const matched = new Set<number>();
  let estimatedCount = 0;
  for (const frame of ['ego', 'map'] as const) {
    if (matched.size === target.t.length) break;
    const nodes = displayNodes(reference, frame, 0);
    const refs = nodes.map((n, i) => ({t: reference.t[i], travel: n.value ?? undefined, breakBefore:n.breakBefore}));
    if (!refs.every((q, i) => !i || q.t > refs[i - 1].t)) break;
    displayNodes(target, frame, 0, fill).forEach((n, i) => {
      if (matched.has(i) || !finite(n.value)) return;
      const ref = referenceAt(refs, target.t[i]);
      if (!ref) return;
      errors.push(wrap(ref.angle - n.value) * 180 / Math.PI);
      matched.add(i);
      if (n.quality === 'estimated') estimatedCount++;
    });
  }
  return {errors, estimatedCount};
}
