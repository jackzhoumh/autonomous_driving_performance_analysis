import {gearDirection} from '../../components/analysis/heading/display';
import {reconstructReference} from './planning-reference';
import {buildDisplayHeadings} from './heading-series';
import type { AnalysisProfile, Anchor, Association, CycleMeta, CycleSnapshot, IntegrationAnchor, Message, MpcDiagnosticSchema, Point, Quality, Series } from '../../components/contracts/types';
import { finite, get, num, predictionHorizonScope, toMap, wrap } from '../../base/util';
import { faultRows } from '../../components/analysis/faults/faults';
import { integratePlanningHeadings, resolveTravelHeadings } from '../../components/analysis/heading/travel-heading';
import { headingSeriesLabels } from '../../base/i18n/i18n';
import { readCurrentSolve } from '../../components/analysis/mpc/acado-snapshot';
import { buildPredictionPairs } from '../../components/analysis/statistics/prediction-deviation';
import {planningWindows} from '../../components/analysis/trajectory/planning-motion';
import { integratePlanningCoordinates } from '../../components/analysis/trajectory/cilqr-trajectory';
import { positionReferenceStart, prepareIntegrationPlan, referenceSourceKind } from '../../components/analysis/trajectory/integration-start';
import { buildSpeedSequences } from '../../components/analysis/speed/speed-sequence';

function coordinateSupport(points: Point[], breaks: Set<number>): [number, number][] | undefined {
  if (!breaks.size && points.every(q => finite(q.x) && finite(q.y))) return undefined;
  const intervals: [number, number][] = [];
  let interval: [number, number] | undefined;
  for (const [index, q] of points.entries()) {
    if (!finite(q.x) || !finite(q.y)) { interval = undefined; continue; }
    if (!interval || breaks.has(index)) { interval = [q.t, q.t]; intervals.push(interval); }
    else interval[1] = q.t;
  }
  return intervals;
}

export function adaptCycle(meta: CycleMeta, raw: Message, associations: Association[], p: AnalysisProfile, diagnosticSchema?: MpcDiagnosticSchema): CycleSnapshot {
  const b = p.bindings, notes: string[] = [];
  const x = num(raw, b.anchorX), y = num(raw, b.anchorY), heading = num(raw, b.anchorHeading);
  const anchor: Anchor | undefined = finite(x) && finite(y) && finite(heading) ? { x, y, heading } : undefined;
  if (!anchor) notes.push('缺少求解初始位置或车身航向，使用地图坐标。');
  const solve = num(raw, b.solveTime);
  const planningAssociation = associations.find(a => a.role === 'planning');
  const plan = planningAssociation?.data;
  const px = num(plan, b.planningAnchorX), py = num(plan, b.planningAnchorY), ph = num(plan, b.planningAnchorHeading);
  const planningAnchor = finite(px) && finite(py) && finite(ph) ? { x: px, y: py, heading: ph } : undefined;
  if (['planX', 'planY', 'planBody', 'planTravel'].some(k => b[k]?.frame === 'ego') && !planningAnchor) notes.push('规划原生自车坐标缺少原点。请在设置中配置规划坐标原点。');
  const gear = get(plan, b.planningGear?.path ?? '');
  const reverse = gearDirection(gear) === 'reverse';
  const diagonal = get(plan, b.planningDiagonal?.path ?? '') === true;
  const mode = get(raw, b.matchMode?.path ?? '');
  const source = referenceSourceKind(get(raw, b.referenceSource?.path ?? ''));
  const positionMode = mode === 'MPC_DEBUG_MATCH_POSITION' || mode === 'POSITION' || String(mode) === '2';
  const timeMode = mode == null || mode === 'MPC_DEBUG_MATCH_TIME' || mode === 'TIME' || String(mode) === '1';
  const referenceStart = positionMode ? positionReferenceStart(raw, b, planningAssociation) : timeMode ? solve : undefined;
  const timelineBase = referenceStart ?? solve ?? meta.solve;
  if (!finite(solve)) notes.push('本周期缺少求解时间，无法重建控制参考。');
  if (positionMode && finite(referenceStart)) notes.push('位置匹配：规划序列按记录中的匹配点时间与预测节点 0 对齐。');
  const angle = (obj: Message, key: string) => { const n = num(obj, b[key]); return finite(n) ? wrap(n + (reverse ? b[key]?.reverseOffset ?? 0 : 0)) : undefined; };
  const point = (obj: Message, prefix: 'plan' | 'target' | 'reference', t: number): Point => {
    const q: Point = { t, x: num(obj, b[prefix + 'X']), y: num(obj, b[prefix + 'Y']), body: angle(obj, prefix + 'Body'), travel: angle(obj, prefix + 'Travel'), station: num(obj, b[prefix + 'Station']), speed: num(obj, b[prefix + 'Speed']), acceleration: num(obj, b[prefix + 'Acceleration']), jerk: num(obj, b[prefix + 'Jerk']), kappa: num(obj, b[prefix + 'Kappa']) };
    const sourceAnchor = prefix === 'plan' ? planningAnchor : anchor;
    const xy = toMap(q, b[prefix + 'X']?.frame ?? 'map', sourceAnchor);
    for (const key of ['body', 'travel'] as const) if (finite(q[key])) xy[key] = b[prefix + (key === 'body' ? 'Body' : 'Travel')]?.frame === 'ego' ? sourceAnchor ? wrap(q[key]! + sourceAnchor.heading) : undefined : q[key];
    return xy;
  };
  const targetRaw = get(raw, b.targetPoints?.path ?? '');
  const assumedTargetTimes = Array.isArray(targetRaw) && targetRaw.some(q => !finite(num(q, b.targetTime)));
  const assumedTargetTimeNote = '目标节点时间缺失，已按配置步长推定，目标序列标记为重建。';
  const invalidTargetTimeNote = '控制目标节点时间非递增，已停用目标曲线。';
  const targetQuality: Quality = assumedTargetTimes ? 'reconstructed' : 'recorded';
  if (assumedTargetTimes) notes.push(assumedTargetTimeNote);
  const target: Point[] = Array.isArray(targetRaw) ? targetRaw.map((q, i) => point(q, 'target', num(q, b.targetTime) ?? i * p.defaults.step)) : [];
  const validTargetTimes = target.every((q, i) => finite(q.t) && (i === 0 || q.t > target[i - 1]!.t));
  if (!validTargetTimes) { notes.push(invalidTargetTimeNote); target.length = 0; }
  const recordedTargets = Array.isArray(targetRaw) ? targetRaw : [];
  const cycleSolve = readCurrentSolve(raw, b, target, recordedTargets.length);
  const evidenceOnly = !cycleSolve.accepted && recordedTargets.length > 0;
  if (evidenceOnly) notes.push('求解无效，仅保留原始目标作为诊断证据。');
  const times = target.length && cycleSolve.accepted ? target.map(q => q.t) : Array.from({ length: p.defaults.nodes }, (_, i) => i * p.defaults.step);
  let horizon = times.at(-1) ?? 0;
  if (!target.length) notes.push('缺少控制目标序列，参考范围取配置值。');
  const planning: Point[] = [];
  const planningBreaks = new Set<number>();
  let missingPlanTime = false;
  const planningRaw = get(plan, b.planningPoints?.path ?? ''), planStamp = num(plan, b.planningTime);
  if (Array.isArray(planningRaw) && finite(planStamp) && finite(timelineBase)) {
    for (const obj of planningRaw) {
      const relative = num(obj, b.planTime);
      if (!finite(relative)) { missingPlanTime = true; continue; }
      if (missingPlanTime && planning.length) planningBreaks.add(planning.length);
      missingPlanTime = false;
      const q = point(obj, 'plan', relative - (timelineBase - planStamp));
      if (planning.length && q.t <= planning.at(-1)!.t) planningBreaks.add(planning.length);
      if (planningBreaks.has(planning.length)) q.breakBefore = true;
      if (!finite(q.jerk) && finite(b.planJerk?.defaultValue)) q.jerk = b.planJerk.defaultValue;
      if (!diagonal) q.body = finite(q.travel) ? wrap(q.travel + (reverse ? b.planBody?.reverseOffset ?? Math.PI : 0)) : undefined;
      else if (!finite(q.body)) { const scalar = num(plan, b.planningBodyScalar); if (finite(scalar)) q.body = wrap(scalar + (reverse ? b.planBody?.reverseOffset ?? Math.PI : 0)); }
      planning.push(q);
    }
  }
  const increasing = planning.every((q, i) => i === 0 || q.t > planning[i - 1]!.t);
  if (!increasing) notes.push('规划时间非递增：保留原始点，停用参考重建。');
  let reference: Point[] = [], referenceQuality: Quality = 'unavailable';
  if (planningBreaks.size && increasing) notes.push('规划时间存在缺口，仅在连续段内重建。');
  const consumedCurrent = source === 'current' && planningAssociation?.mode === 'consumed' && !planningAssociation.stale;
  const canUsePlanning = consumedCurrent && finite(solve) && finite(referenceStart) && increasing && planning.length > 0;
  const direct = get(raw, b.referencePoints?.path ?? '');
  const explicitReference = Array.isArray(direct) && direct.length > 0;
  let missingReferenceNote = '完整控制参考轨迹缺少可确认的消费规划、匹配时间或有效采样。';
  if (source === 'history') missingReferenceNote = '本周期使用历史恢复轨迹。';
  else if (source === 'unavailable') missingReferenceNote = '控制消息中的参考轨迹来源不可用。';
  else if (!positionMode && !timeMode) missingReferenceNote = '控制消息中的参考匹配模式不可用。';
  else if (positionMode && !finite(referenceStart)) missingReferenceNote = '位置匹配时间缺失或不一致。';
  if (explicitReference) { reference = direct.map((q, i) => point(q, 'reference', num(q, b.referenceTime) ?? times[i] ?? i * p.defaults.step)); referenceQuality = direct.some(q => !finite(num(q, b.referenceTime))) ? 'reconstructed' : 'recorded'; }
  else if (canUsePlanning) {
    reference = reconstructReference(planning, times, diagonal, reverse, notes);
    referenceQuality = 'reconstructed';
  } else notes.push(missingReferenceNote);
  const consumedGear = consumedCurrent ? gear : undefined;
  const travel = resolveTravelHeadings({
    profile: p, raw, origin: heading, gear: consumedGear,
    reference, referenceQuality, explicitReference,
    planningReference: canUsePlanning ? planning : [], target, targetRaw: recordedTargets,
    assumedTargetTimes, times,
  }, cycleSolve);
  const prediction = buildPredictionPairs({
    profile: p, raw, solve: cycleSolve, originHeading: heading, gear: consumedGear, diagonal,
    reference, referenceRaw: Array.isArray(direct) ? direct : [],
    planning: canUsePlanning && finite(referenceStart) ? planning : [],
    target, targetRaw: recordedTargets, referenceTravel: travel.refSeries, targetTravel: travel.targetSeries,
  });
  if (travel.warning) notes.push(travel.warning);
  horizon = Math.max(horizon, travel.targetSeries.t.at(-1) ?? 0, travel.refSeries.t.at(-1) ?? 0);
  // Retain gaps in the solver-backed target. The optional XY layer exists only in the display.
  const byTime = new Map(travel.targetSeries.t.map((t, i) => [t, travel.targetSeries.values[i]]));
  for (const q of target) q.travel = byTime.get(q.t) ?? undefined;
  const series: Series[] = [];
  for (const [prefix, points, quality] of [['planning', planning, 'recorded'], ['reference', reference, referenceQuality], ['target', target, targetQuality]] as [string, Point[], Quality][]) {
    for (const field of ['body', 'travel'] as const) {
      if (field === 'travel' && prefix !== 'planning') {
        series.push(prefix === 'reference' ? travel.refSeries : travel.targetSeries);
        continue;
      }
      const scoped = prefix === 'planning' ? predictionHorizonScope(points, horizon, q => finite(q[field])) : points;
      const key = prefix + '_' + field, values = scoped.map(q => finite(q[field]) ? q[field]! : null);
      const kind = quality;
      series.push({ key, label: headingSeriesLabels[key], t: scoped.map(q => q.t), values, quality: values.some(finite) ? kind : 'unavailable', note: kind === 'estimated' ? '用优化后平面轨迹的二阶差分切线估算。静止节点留空。' : kind === 'reconstructed' ? '依据配置与已记录字段重建。' : '数据来自录包字段。规划车身方向按配置中的倒档约定归一化。' });
    }
  }
  const integration = prepareIntegrationPlan(raw, b, planningAssociation, timelineBase, planning, planningAnchor, horizon);
  const windows = planningWindows(integration);
  const integrate = (mode: IntegrationAnchor) => {
    const start = integration.starts[mode];
    return { origin:start, start: start.point?.t, coordinates: integratePlanningCoordinates(windows[mode]),
      headings: integratePlanningHeadings(windows[mode]) };
  };
  const planningIntegrals = { position: integrate('position'), time: integrate('time'), planning: integrate('planning') };
  series.push(...planningIntegrals[p.defaults.headingIntegrationAnchor].headings);
  const headingDisplay = buildDisplayHeadings({profile: p, windows, raw, association: planningAssociation, gear, consumedGear,
    origin: heading, planningAnchor, planning, planningRows: Array.isArray(planningRaw) ? planningRaw : [],
    target, targetRows: recordedTargets, reference, explicitReference, referenceQuality, targetQuality,
    diagonal, canUsePlanning, assumedTargetTimes, times, horizon, timelineBase, cycleSolve});

  const planNote = planningAssociation?.mode === 'consumed' ? '实际消费的规划'
    : planningAssociation?.mode === 'time' ? '仅时间关联的规划' : '录包中的规划轨迹点。';
  const referenceNote = explicitReference
    ? referenceQuality === 'reconstructed' ? '录包参考轨迹点的缺失时间由目标节点时间或配置补齐。' : '录包中的控制参考轨迹点。'
    : canUsePlanning ? '实际消费规划 · 按参考匹配起点重建' : missingReferenceNote;
  const targetNote = evidenceOnly ? '求解无效，仅保留原始目标作为诊断证据。'
    : !validTargetTimes ? invalidTargetTimeNote : !target.length ? '录包中没有控制目标轨迹点。'
    : assumedTargetTimes ? assumedTargetTimeNote : '录包中的控制目标轨迹点。';
  const integrated = planningIntegrals[p.defaults.trajectoryIntegrationAnchor].coordinates;
  const support = increasing ? coordinateSupport(planning, planningBreaks) : undefined;
  const trajectorySources: CycleSnapshot['trajectorySources'] = {
    planning: { quality: planning.length ? 'recorded' : 'unavailable', note: planning.length ? planNote : '当前周期无可用的规划轨迹点。', binding: 'planningPoints',
      timeBase: finite(planStamp) ? timelineBase : undefined, coordinateSupport: support },
    integratedPlanning: integrated.source,
    reference: { quality: referenceQuality, note: referenceNote, binding: explicitReference ? 'referencePoints' : canUsePlanning ? 'planningPoints' : undefined,
      timeBase: referenceStart, coordinateSupport: explicitReference ? undefined : support },
    target: { evidenceOnly, quality: target.length ? targetQuality : 'unavailable', note: targetNote, binding: 'targetPoints', timeBase: solve },
  };
  const speed = buildSpeedSequences({ bindings: b, raw, horizon, times, reference, target, solve: cycleSolve,
    canRebuildReference: canUsePlanning && finite(referenceStart) }, integration, windows);
  return { meta, solveValidity: cycleSolve.validity, anchor, horizon, series, headingDisplay, speed, planningIntegrals, planning, integratedPlanning: integrated.points, reference, target, trajectorySources, prediction, referenceStart, associations, faults: faultRows(associations, p, diagnosticSchema), notes, raw };
}
