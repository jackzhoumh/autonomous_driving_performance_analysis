import {finite, get, num, predictionHorizonScope} from '../../base/util';
import type {AnalysisProfile, Anchor, Association, DisplayHeadings, IntegrationAnchor, Message, Point, Quality, Series} from '../../components/contracts/types';
import {controlDirection, gearDirection, recordedHeading, type HeadingNode} from '../../components/analysis/heading/display';
import {integratePlanningHeadings, makeHeadingSeries, resolveTravelHeadings} from '../../components/analysis/heading/travel-heading';
import {readCurrentSolve, solverIndex, stageRows} from '../../components/analysis/mpc/acado-snapshot';
import type {PlanningWindows} from '../../components/analysis/trajectory/planning-motion';
import {fieldPath, prepareIntegrationPlan} from '../../components/analysis/trajectory/integration-start';
import {reconstructReference} from './planning-reference';

interface Inputs {
  windows: PlanningWindows;
  profile: AnalysisProfile; raw: Message; association?: Association; gear: unknown; consumedGear: unknown;
  origin?: number; planningAnchor?: Anchor; planning: Point[]; planningRows: Message[];
  target: Point[]; targetRows: Message[]; reference: Point[]; explicitReference: boolean; referenceQuality: Quality; targetQuality: Quality;
  diagonal: boolean; canUsePlanning: boolean; assumedTargetTimes: boolean; times: number[]; horizon: number;
  timelineBase?: number; cycleSolve: ReturnType<typeof readCurrentSolve>;
}

/** Adapt recorder and solver angles before any configurable legacy reverse offsets. */
export function buildDisplayHeadings(input: Inputs): DisplayHeadings {
  const {profile, raw, association, diagonal, horizon, planningAnchor, origin, cycleSolve} = input;
  const b = profile.bindings, plan = association?.data;
  const planDirection = gearDirection(input.gear);
  const planningOrigin = num(plan, b.planningAnchorHeading);
  const gear = input.consumedGear;
  const controlGear = gearDirection(gear);
  const sourceRows = input.planningRows.filter(row => finite(num(row, b.planTime)));
  const samples = input.planning.map((point, i) => {
    const row = sourceRows[i];
    const read = (key: string) => recordedHeading(row, b[key], planningOrigin,
      fieldPath(b, 'planningPoints', key), 'planning', planDirection);
    const travel = read('planTravel');
    let body = diagonal ? read('planBody') : travel;
    if (diagonal && !finite(body.rawHeading)) {
      body = recordedHeading(plan, b.planningBodyScalar, planningOrigin,
        b.planningBodyScalar.path, 'planning', planDirection);
    }
    if (point.breakBefore) { body.breakBefore = true; travel.breakBefore = true; }
    return {t: point.t, body, travel};
  });
  const series: Series[] = [];
  for (const field of ['body', 'travel'] as const) {
    const scoped = predictionHorizonScope(samples, horizon, row => finite(row[field].value));
    series.push(makeHeadingSeries('planning_' + field, scoped.map(row => row.t), scoped.map(row => row[field])));
  }
  const planning = input.planning.map((q, i) => ({...q, body: samples[i].body.value ?? undefined,
    travel: samples[i].travel.value ?? undefined}));
  const direct = get(raw, b.referencePoints.path);
  const unchanged = !input.planning.some((q,i) => q.body !== planning[i].body || q.travel !== planning[i].travel);
  const reference = input.explicitReference || unchanged ? input.reference : input.canUsePlanning
    ? reconstructReference(planning, input.times, diagonal, planDirection === 'reverse') : [];
  const targetBodies = input.target.map((q, i) => {
    const n = recordedHeading(input.targetRows[i], b.targetBody, origin, fieldPath(b, 'targetPoints', 'targetBody'),
      'vehicle', controlDirection(controlGear, q.speed));
    if (finite(n.value)) n.quality = input.targetQuality;
    return n;
  });
  const target = input.target.map((q, i) => ({...q, body: targetBodies[i].value ?? undefined}));
  const travel = resolveTravelHeadings({profile, raw, gear, origin, nativeHeadings: true,
    reference, explicitReference: input.explicitReference, referenceQuality: input.referenceQuality,
    planningReference: input.canUsePlanning ? planning : [], target, targetRaw: input.targetRows,
    assumedTargetTimes: input.assumedTargetTimes, times: input.times}, cycleSolve);
  const sourceReference = new Map(reference.map((q, i) => [q.t, i]));
  const refBody = travel.refSeries.t.map((t, i): HeadingNode => {
    const direction = travel.refSeries.evidence![i].direction;
    const index = solverIndex(t);
    const stage = cycleSolve.useDump && index !== undefined ? stageRows(cycleSolve.dump, index).ref : undefined;
    if (finite(stage?.[2]) && finite(origin)) {
      const path = index === 30 ? 'acadoVariables.yN[2]' : 'acadoVariables.y[' + index + '][2]';
      return {value: origin + stage[2], basis: 'vehicle', direction, rawHeading: stage[2],
        rawFrame: 'ego', rawPath: path, source: path, quality: 'recorded'};
    }
    const pos = sourceReference.get(t);
    if (input.explicitReference && pos !== undefined) {
      const n = recordedHeading(direct?.[pos], b.referenceBody, origin, fieldPath(b, 'referencePoints', 'referenceBody'), 'vehicle', direction);
      if (finite(n.value)) n.quality = input.referenceQuality;
      return n;
    }
    if (t === 0 && cycleSolve.attempted) {
      const first = recordedHeading(raw, b.bodyReferenceRelative, origin, b.bodyReferenceRelative.path, 'vehicle', direction);
      if (finite(first.value)) return first;
    }
    const value = pos !== undefined ? reference[pos].body : undefined;
    return {value: value ?? null, basis: 'planning', direction, quality: finite(value) ? 'reconstructed' : 'unavailable',
      source: '实际消费规划 · 按参考匹配起点重建'};
  });
  const bodyTimes = cycleSolve.hasOutput ? travel.targetSeries.t : target.map(q => q.t);
  const byTime = new Map(target.map((q, i) => [q.t, targetBodies[i]]));
  const bodyNodes = bodyTimes.map((t, i): HeadingNode => {
    const recorded = byTime.get(t);
    if (recorded && finite(recorded.rawHeading)) return recorded;
    const index = solverIndex(t);
    const stage = cycleSolve.hasOutput && index !== undefined ? stageRows(cycleSolve.dump, index) : undefined;
    const value = stage?.state?.[2];
    const direction = travel.targetSeries.evidence?.[i]?.direction;
    if (finite(value) && finite(origin)) {
      const path = 'acadoVariables.x[' + index + '][2]';
      return {value: origin + value, basis: 'vehicle', direction, rawHeading: value, rawFrame: 'ego',
        rawPath: path, source: path, quality: 'recorded'};
    }
    const ref = stage?.ref?.[2], residual = stage?.residual?.[2];
    if (finite(ref) && finite(residual) && finite(origin)) {
      return {value: origin + ref + residual, basis: 'vehicle', direction,
        inputs:{'y[2] (rad)':ref,'Dy[2] (rad)':residual}, source: 'ACADO 车身航向参考与残差', quality: 'reconstructed'};
    }
    return recorded ?? {value: null, basis: 'vehicle', direction, source: '缺少同节点求解依据', quality: 'unavailable'};
  });
  for (const [i,n] of refBody.entries()) {
    if (reference[sourceReference.get(travel.refSeries.t[i]) ?? -1]?.breakBefore && n.basis === 'planning') n.breakBefore = true;
  }
  series.push(makeHeadingSeries('reference_body', travel.refSeries.t, refBody), travel.refSeries,
    makeHeadingSeries('target_body', bodyTimes, bodyNodes), travel.targetSeries);

  const bindings = {...b, planBody: {...b.planBody, reverseOffset: 0}, planTravel: {...b.planTravel, reverseOffset: 0}};
  const integration = prepareIntegrationPlan(raw, bindings, association, input.timelineBase, planning, planningAnchor, horizon, true);
  function integrate(mode: IntegrationAnchor) {
    const headings = integratePlanningHeadings(input.windows[mode], integration.starts[mode]);
    for (const s of headings) for (const e of s.evidence!) {
      e.basis = 'planning';
      e.direction = planDirection;
    }
    return headings;
  }
  return {series, integrated: {planning: integrate('planning'), time: integrate('time'), position: integrate('position')}, controlGear};
}
