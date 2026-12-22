import {samples} from '../../../build/recording-samples';
import { existsSync, openAsBlob } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { createHash } from 'node:crypto';
import { AnalysisEngine } from '../../session/engine';
import {RecordedFile} from '../../../components/recording/readers';
import { comparePositions } from '../../../components/analysis/trajectory/consistency';
import { comparisonCases } from '../../../testing/fixtures/trajectory-consistency';
import { DEFAULT_PROFILE } from '../../common/profile';
import { predictionErrors } from '../../../components/analysis/statistics/prediction-deviation';
import { optionalTangents } from '../../../components/analysis/heading/travel-heading';
import { finite, get, sample, wrap } from '../../../base/util';
import { builtInMpcStateMachine } from '../../../components/analysis/runtime_state/mpc-state-machine';
import { comparableStateCycles } from '../../../components/analysis/runtime_state/state-machine';
import { centuryRoot } from '../../../build/paths';
// Simpson quadrature is exact for the cubic angular rate. This oracle is independent of the polynomial implementation.
function turn(v: number, a: number, j: number, k: number, dk: number, dt: number) {
  const rate = (t: number) => (v + t * a + .5 * j * t * t) * (k + dk * t);
  return dt * (rate(0) + 4 * rate(dt / 2) + rate(dt)) / 6;
}

const root = centuryRoot() ?? process.cwd();
await fs.mkdir('artifacts', { recursive: true });
const names = process.argv.slice(2);
if (!names.length) {
  const id = ['sample-a', 'sample-b'].find(stem =>
    ['mcap', 'record'].every(ext => existsSync(samples.resolve(stem + '.' + ext))));
  assert(id, 'Configure a complete sample-a or sample-b pair for the recording tests.');
  names.push(id + '.mcap', id + '.record');
}
const report = [];
let pairedFaultHash: string | undefined;
let pairedSpeedHash: string | undefined;
let pairedIntegralsHash: string | undefined;
const pairedReplans = new Map<string, string>();
// Independent MCAP/protobuf decoding of sequence, old/new level, segment, position and consuming Control sequences.
const aebChangesReference: Record<string, { listed: number; digest: string }> = {
  'sample-g.mcap': { listed: 33, digest: '46f9a430e165a7d6c57c67c2d6bc11572f5e76fa045f391482c9f82b3ec58d09' },
  'sample-f.mcap': { listed: 80, digest: '8d67cc3b163fba5b372f6c5a0f32343dd6f123789e539e6d34835b3424258616' },
};
for (const arg of names) {
  const {file: filePath, name} = samples.input(arg, root);
  const blob = await openAsBlob(filePath), start = performance.now();
  const engine = new AnalysisEngine(structuredClone(DEFAULT_PROFILE));
  const info = await engine.open([{ name, size: blob.size, slice: (a, b) => blob.slice(a, b) }], () => {});
  assert(info.cycles.length > 0, JSON.stringify(info.channels));
  const selected = info.cycles.find(c => Number(c.seq) === 23278) ?? info.cycles[Math.floor(info.cycles.length / 2)]!;
  const indexed = performance.now(), snapshot = await engine.cycle(selected.id), loaded = performance.now();
  assert(snapshot.series.length === 8);
  const result = { file: name, messages: info.totalMessages, cycles: info.cycles.length, warnings: info.files[0]!.warnings,
    indexSec: (indexed - start) / 1000, cycleMs: loaded - indexed, selected: selected.seq,
    reference: snapshot.reference.length, target: snapshot.target.length, faults: snapshot.faults.length, notes: snapshot.notes,
    peakHeapMiB: process.memoryUsage().heapUsed / 1024 ** 2 };
  if (name.endsWith('sample-o.mcap')) {
    const cycle = await engine.cycle(info.cycles.find(c => Number(c.seq) === 127332)!.id);
    const association = cycle.associations.find(a => a.role === 'planning')!;
    assert.equal(Number(association.sequence), 25467);
    assert.equal(association.mode, 'consumed');
    assert.equal(association.data!.gear, 'GEAR_REVERSE');
    const errors: Record<string, number> = {};
    for (const mode of ['planning', 'time', 'position'] as const) {
      const group = cycle.planningIntegrals[mode];
      const xy = group.coordinates.points;
      assert.equal(xy.at(-1)!.t, 3);
      assert.equal(group.coordinates.source.issue, undefined);
      const residuals = xy.map((point, i) => {
        const reference = sample(cycle.planning, point.t)!;
        if (i) {
          const prev = xy[i - 1], theta = sample(cycle.planning, prev.t)!.travel!;
          assert((point.x! - prev.x!) * Math.cos(theta) + (point.y! - prev.y!) * Math.sin(theta) > 0);
          const input = group.coordinates.steps[i]!.input;
          assert(input.v! < 0);
          if (i > 1) assert.equal(input.v, -cycle.planning[input.index].speed!);
          assert.equal(cycle.speed.integrated[mode].points[i].step!.input, input);
          for (const series of cycle.headingDisplay.integrated[mode]) assert.equal(series.evidence![i].integration!.input, input);
        }
        return Math.hypot(reference.x! - point.x!, reference.y! - point.y!);
      });
      errors[mode] = Math.max(...residuals);
      assert(errors[mode] < .0014);
    }
    Object.assign(result, {reverseCycle: 127332, maxXYErrorM: errors});
  }
  if (['sample-k.mcap', 'sample-l.record'].includes(path.basename(name))) {
    const {bindings, sources} = DEFAULT_PROFILE;
    const paths = [bindings.referenceSource.path, bindings.matchMode.path];
    const counts: Record<string, number> = {};
    const rejected: string[] = [];
    const reader = new RecordedFile({name, size: blob.size, slice: (a, b) => blob.slice(a, b)}, 0);
    await reader.scan((ref, bytes, channel) => {
      if (!sources.control.topics.includes(channel.topic)) return;
      const raw = reader.project(ref.channel, bytes, paths);
      const source = get(raw, paths[0]!), mode = get(raw, paths[1]!);
      const key = source + '/' + mode;
      counts[key] = (counts[key] ?? 0) + 1;
      if (mode === 'MPC_DEBUG_MATCH_UNAVAILABLE' && source !== 'MPC_DEBUG_TRAJECTORY_SOURCE_TRUSTED_HISTORY') rejected.push(ref.id);
    }, () => {}, () => false);
    reader.clearCache();
    for (const id of rejected) {
      const s = await engine.cycle(id);
      assert.equal(s.reference.length, 0, String(s.meta.seq));
      assert.equal(s.trajectorySources.reference.quality, 'unavailable');
    }
    if (name.endsWith('.mcap')) {
      assert.equal(rejected.length, 70);
      const positive = await engine.cycle(info.cycles.find(c => Number(c.seq) === 363744)!.id);
      assert.equal(positive.reference.filter(q => finite(q.x) && finite(q.y)).length, 31);
    } else {
      assert.equal(info.cycles.length, 29538);
      assert.equal(counts['MPC_DEBUG_TRAJECTORY_SOURCE_CURRENT_EXTERNAL/MPC_DEBUG_MATCH_TIME'], 29434);
      assert.equal(counts['MPC_DEBUG_TRAJECTORY_SOURCE_TRUSTED_HISTORY/MPC_DEBUG_MATCH_TIME'], 104);
    }
    Object.assign(result, {referenceSourcesAndModes: counts, suppressedReconstructions: rejected.length});
  }
  const replanSample = /(sample-b|sample-d)\.(mcap|record)$/.exec(name)?.[1];
  if (replanSample) {
    assert.deepEqual(info.timelineEvents.aeb.endpoints, []);
    const endpoints = [];
    for (const event of info.replans) {
      assert.equal(event.target?.mode, 'consumed');
      const cycle = info.cycles[event.target!.index], view = await engine.cycleView(cycle.id);
      assert.equal(view.planningReplan, true);
      assert.equal(view.associations.find(a => a.role === 'planning')?.messageId, event.messageId);
      endpoints.push([event.kind, event.seq, String(BigInt(event.logNs) - BigInt(info.originNs)), cycle.seq, String(BigInt(cycle.logNs) - BigInt(info.originNs))]);
    }
    if (replanSample === 'sample-b') {
      assert.deepEqual(endpoints, [['single',234,'1935919707',1122,'2007111866']]);
      assert.equal((await engine.cycleView(info.cycles.find(c => c.seq === 1123)!.id)).planningReplan, true);
      for (const seq of [1122,1123]) assert.equal(info.timelineEvents.planning.byCycle[info.cycles.find(c => c.seq === seq)!.index].position, 'single');
    } else {
      assert.equal(endpoints.length, 28);
      assert.equal(endpoints.filter(e => e[0] === 'start').length, 14);
      assert.deepEqual(endpoints.slice(0,2), [['start',267,'13268545582',1336,'13283284260'],['end',270,'13523360633',1349,'13547123922']]);
    }
    const signature = JSON.stringify(endpoints);
    if (pairedReplans.has(replanSample)) assert.equal(signature, pairedReplans.get(replanSample));
    pairedReplans.set(replanSample, signature);
    Object.assign(result, { replanEndpoints: endpoints });
  }
  if (path.basename(name) === 'sample-e.mcap') {
    const events = info.timelineEvents.aeb;
    const recorded = events.endpoints.map(e => [e.seq, e.kind, e.level, e.target?.mode, e.target && info.cycles[e.target.index].seq]);
    assert.deepEqual(recorded, [[54287,'single','MEDIUM','consumed',273757],[54303,'single','MEDIUM','consumed',273836],
      [54310,'single','MEDIUM','consumed',273871],[54802,'single','MEDIUM','consumed',276331]]);
    const eventCycles = events.endpoints.map(e => info.cycles.filter(c => events.byCycle[c.index]?.segment === e.segment).map(c => c.seq));
    assert.deepEqual(eventCycles, [[273757,273758,273759,273760],[273836,273837,273838,273839,273840],
      [273871,273872,273873,273874,273875],[276331,276332,276333,276334]]);
    Object.assign(result, { aebEndpoints: recorded, aebControlCycles: eventCycles });
  }
  const aebReference = aebChangesReference[path.basename(name)];
  if (aebReference) {
    const { endpoints, byCycle } = info.timelineEvents.aeb;
    assert.equal(endpoints.length, aebReference.listed);
    assert.equal(new Set(endpoints.map(e => e.messageId)).size, endpoints.length);
    const changes = [], timeOnly = [];
    for (const e of endpoints.filter(e => e.previousLevel)) {
      const consumers = [];
      for (const cycle of info.cycles.filter(c => byCycle[c.index]?.messageId === e.messageId)) {
        const association = (await engine.cycleView(cycle.id)).associations.find(a => a.role === 'aeb')!;
        assert.equal(association.messageId, e.messageId);
        assert.equal(association.stale, false);
        if (association.mode === 'consumed') consumers.push(cycle.seq);
        else {
          assert.equal(association.mode, 'time');
          timeOnly.push([e.seq, cycle.seq]);
        }
      }
      assert.equal(e.target?.mode, 'consumed');
      assert.equal(info.cycles[e.target!.index].seq, consumers[0]);
      changes.push([e.seq, e.previousLevel, e.level, e.segment, e.kind, consumers]);
    }
    assert.deepEqual(timeOnly, path.basename(name) === 'sample-f.mcap'
      ? [198179,198180,198181,198182].map(seq => [39686,seq]) : []);
    const digest = createHash('sha256').update(JSON.stringify(changes)).digest('hex');
    assert.equal(digest, aebReference.digest);
    Object.assign(result, { aebListed: endpoints.length, aebLevelChanges: changes, aebTimeOnly: timeOnly, aebLevelChangesSha256: digest });
  }
  if (/sample-b\.(mcap|record)$/.test(name)) {
    const load = (seq: number) => engine.cycle(info.cycles.find(c => Number(c.seq) === seq)!.id);
    const primary = await load(22665);
    const comparisons = [];
    for (const [seq, kind, full, duration, count, rms, max, distinct] of comparisonCases) {
      const overlay = await load(seq), measured = comparePositions(primary, overlay, kind, full);
      assert.equal(overlay.associations.find(a => a.role === 'planning')?.sequence, seq === 22664 ? 4498 : 4499);
      assert.equal(measured.rawCount ?? measured.count,count);
      assert.equal(measured.count,distinct ?? count);
      assert(Math.abs(measured.duration! - duration) < 1e-9 && Math.abs(measured.rms! - rms) < 1e-10 && Math.abs(measured.maximum! - max) < 1e-10);
      comparisons.push({ seq, kind, full, ...measured });
    }
    Object.assign(result, { comparisonPrimary: primary.meta.seq, comparisons });
    const entries = await engine.stateEvents('control', builtInMpcStateMachine());
    const observed = entries.map(e => [e.seq, e.to, (BigInt(e.logNs) - BigInt(info.originNs)).toString()]);
    assert.deepEqual(observed, [[1106,'STATIONARY','1688109172'],[1107,'ERROR','1704564545'],[1119,'STATIONARY','1945867982'],
      [1122,'STARTING','2007111866'],[1248,'NORMAL','4526724730']]);
    for (const event of entries) {
      const selected = info.cycles[event.cycleIndex!];
      assert.equal(selected.id, event.messageId);
      assert.equal((await engine.cycleView(selected.id)).meta.seq, event.seq);
      assert.equal(event.guard, undefined);
    }
    Object.assign(result, { stateEventEntries: observed });
    const slots = snapshot.faults.filter(row => row.slotGroup);
    assert.equal(slots.length, 101);
    assert.equal(slots.find(row => row.slotGroup === 'fault' && row.bit === 36)?.name, 'aeb.input.ready');
    const hash = createHash('sha256').update(JSON.stringify(snapshot.faults)).digest('hex');
    if (pairedFaultHash) assert.equal(hash, pairedFaultHash);
    pairedFaultHash = hash;
    Object.assign(result, { controlSlots: slots.length, faultRowsSha256: hash });
    const cycle = await engine.cycle(info.cycles.find(c => Number(c.seq) === 1248)!.id);
    const { speed } = cycle, matches = cycle.raw.debug.simple_mpc_debug.raw_input_debug.trajectory_match;
    const plan = cycle.associations.find(a => a.role === 'planning')!.data!;
    const offset = cycle.referenceStart! - plan.header.timestamp_sec;
    const rows = plan.trajectory_point.filter((p: { relative_time: number }) => p.relative_time >= offset && p.relative_time <= offset + cycle.horizon);
    assert.equal(rows.length, 75);
    assert.equal(rows.filter((p: { da?: number }) => p.da === undefined).length, 17);
    const x0 = plan.debug.cilqr_data.x0;
    const zero = plan.trajectory_point.find((row: any) => row.path_point.s === 0 && Math.hypot(row.path_point.x - x0.x, row.path_point.y - x0.y) < 1e-6);
    assert(zero);
    for (const mode of ['planning', 'time', 'position'] as const) {
      const integral = speed.integrated[mode], match = mode === 'planning' ? { velocity_mps: x0.v, acceleration_mps2: x0.a, jerk_mps3: x0.jerk,
        x_m: x0.x, y_m: x0.y, traj_heading_rad: zero.path_point.theta } : matches[mode + '_match_point'];
      const t0 = mode === 'planning' ? zero.relative_time - offset : match.absolute_timestamp_sec - cycle.referenceStart!;
      const group = cycle.planningIntegrals[mode];
      assert.deepEqual(group.coordinates.points[0], { t: t0, x: match.x_m, y: match.y_m });
      for (const s of group.headings) { assert.equal(s.t[0], t0); assert(s.values.every(finite)); }
      assert(Math.abs(wrap(group.headings[1].values[0]! - match.traj_heading_rad)) < 1e-12);
      if (mode === 'planning') assert(Math.abs(wrap(group.headings[0].values[0]! - x0.theta)) < 1e-12);
      assert.equal(integral.issue, undefined);
      assert.equal(integral.points[0].t, t0);
      assert.equal(integral.points[0].v, match.velocity_mps);
      assert.equal(integral.points.at(-1)!.t, cycle.horizon);
      assert(integral.differences.length > 0);
      let v = match.velocity_mps;
      for (let i = 1; i < integral.points.length; i++) {
        const next = integral.points[i], previous = integral.points[i - 1], dt = next.t - previous.t;
        const bracket = plan.trajectory_point.findIndex((p: { relative_time: number }) => p.relative_time - offset > (previous.t + next.t) / 2);
        const left = plan.trajectory_point[bracket - 1], right = plan.trajectory_point[bracket];
        const full = right.relative_time - left.relative_time;
        const j = (i === 1 ? match.jerk_mps3 : undefined) ?? left.da ?? (right.a - left.a) / full;
        const a = i === 1 ? match.acceleration_mps2 : left.a;
        const speedAtStart = i === 1 ? match.velocity_mps : left.v;
        const k = i === 1 ? (mode === 'planning' ? x0.kappa : match.curvature_per_m) : left.path_point.kappa;
        const dk = (right.path_point.kappa - left.path_point.kappa) / full;
        assert(Math.abs(next.jerk! - j) < 1e-9);
        const delta = turn(speedAtStart, a, j, k, dk, dt);
        const xy = group.coordinates.steps[i]!;
        assert(Math.abs(xy.input.dkappa! - dk) < 1e-9);
        assert.equal(xy.input, next.step!.input);
        for (const s of cycle.headingDisplay.integrated[mode]) {
          assert(Math.abs(wrap(s.values[i]! - s.values[i - 1]! - delta)) < 1e-10);
        }
        const direction = i === 1 ? match.traj_heading_rad : left.path_point.theta;
        for (const [axis, project] of [['x', Math.cos], ['y', Math.sin]] as const) {
          const velocity = (t: number) => (speedAtStart + a * t + .5 * j * t * t) *
              project(direction + turn(speedAtStart, a, j, k, dk, t));
          const displacement = dt * (velocity(0) + 4 * velocity(dt / 2) + velocity(dt)) / 6;
          assert(Math.abs(group.coordinates.points[i][axis]! - group.coordinates.points[i - 1][axis]! - displacement) < 1e-9);
        }
        v += (a + .5 * j * dt) * dt;
        assert(Math.abs(next.v! - v) < 1e-9);
      }
    }
    const speedHash = createHash('sha256').update(JSON.stringify(speed)).digest('hex');
    if (pairedSpeedHash) assert.equal(speedHash, pairedSpeedHash);
    pairedSpeedHash = speedHash;
    const integralsHash = createHash('sha256').update(JSON.stringify(cycle.planningIntegrals)).digest('hex');
    if (pairedIntegralsHash) assert.equal(integralsHash, pairedIntegralsHash);
    pairedIntegralsHash = integralsHash;
    Object.assign(result, { speedCycle: 1248, speedSha256: speedHash, coordinateHeadingSha256: integralsHash, speedAnchors: Object.fromEntries(
      Object.entries(speed.integrated).map(([key, s]) => [key, { t: s.initial!.t, v: s.initial!.v, differences: s.differences.length, endV: s.points.at(-1)!.v }])) });
  }
  if (name === 'sample-m.mcap') {
    for (const [seq, signal, blocking] of [[158, 'chassis.input.gear', true], [0, 'imu.input.source_missing', false]] as const) {
      const rows = (await engine.cycle(info.cycles.find(cycle => cycle.seq === seq)!.id)).faults;
      const item = rows.find(row => row.name === signal)!;
      assert.equal(item.blocking, blocking);
      assert.equal(item.episode?.signal, signal);
    }
  }
  if (name.endsWith('sample-n.mcap')) {
    const rows = (await engine.cycle(info.cycles.find(cycle => cycle.seq === 219345)!.id)).faults;
    assert.equal(rows.find(row => row.path.endsWith('.has_blocking_fault'))?.blocking, true);
    assert.equal(rows.filter(row => row.slotGroup && row.blocking === undefined).length, 95);
  }
  if (name.startsWith('sample-a.')) {
    assert.equal(info.totalMessages, 205055); assert.equal(info.cycles.length, 29551);
    const enteredNormal = info.cycles.find(c => c.seq === 2066)!;
    const starting = info.cycles[enteredNormal.previousControlIndex!]!;
    assert(comparableStateCycles(starting, enteredNormal));
    assert.equal(starting.seq, 2065);
    assert.equal(starting.state, 'MPC_CONTROLLER_STATE_STARTING');
    assert.equal(enteredNormal.state, 'MPC_CONTROLLER_STATE_NORMAL');
    const componentStates = (await engine.cycleView(enteredNormal.id)).componentStates;
    assert.deepEqual([componentStates.planning.current.seq, componentStates.planning.current.state], [421, undefined]);
    assert.deepEqual([componentStates.chassis.previous?.seq, componentStates.chassis.current.seq,
      componentStates.chassis.current.state], [4858, 4859, 'COMPLETE_AUTO_DRIVE']);
    assert.equal(componentStates.localization.current.state, 'NORMAL');
    assert.equal(componentStates.cilqr.current.state, 'kSuccess');
    Object.assign(result, { runtimeStateTransition: { from: starting.state, to: enteredNormal.state, t: enteredNormal.t, seq: enteredNormal.seq } });
    const travel = snapshot.series.find(s => s.key === 'target_travel')!;
    assert.equal(travel.values.filter(v => v != null).length, 1);
    assert(Math.abs(travel.values[0]! * 180 / Math.PI + 134.468964455) < 1e-8);
    assert.equal(snapshot.target[1].travel, undefined);
    const bodyIntegral = snapshot.series.find(s => s.key === 'planning_integrated_body')!;
    const travelIntegral = snapshot.series.find(s => s.key === 'planning_integrated_travel')!;
    const x0 = snapshot.associations.find(a => a.role === 'planning')!.data!.debug.cilqr_data.x0;
    const initialPlan = snapshot.planning.find(p => p.station === 0 && Math.hypot(p.x! - x0.x, p.y! - x0.y) < 1e-6)!;
    for (const [integral, initialHeading] of [[bodyIntegral, x0.theta], [travelIntegral, initialPlan.travel]] as const) {
      assert.equal(integral.t[0], initialPlan.t);
      assert.equal(integral.t.at(-1), snapshot.horizon);
      assert(integral.values.length > 31 && integral.values.every(finite));
      assert(Math.abs(wrap(integral.values[0]! - initialHeading!)) < 1e-10);
    }
    const firstPlanNode = snapshot.planning.find(p => p.t > initialPlan.t)!;
    const firstDt = firstPlanNode.t - initialPlan.t;
    const integratedStep = turn(x0.v, x0.a, x0.jerk ?? initialPlan.jerk ?? (firstPlanNode.acceleration! - initialPlan.acceleration!) / firstDt,
      x0.kappa, (firstPlanNode.kappa! - initialPlan.kappa!) / firstDt, firstDt);
    assert(Math.abs(wrap(travelIntegral.values[1]! - initialPlan.travel! - integratedStep)) < 1e-10);
    const prediction = predictionErrors(snapshot.prediction, snapshot.anchor, snapshot.anchor?.heading, optionalTangents(snapshot.target, true));
    for (const key of ['longitudinal', 'lateral', 'speed', 'acceleration'] as const) assert.equal(prediction.samples.filter(row => Number.isFinite(row[key])).length, 31, key);
    assert.equal(prediction.samples.filter(row => Number.isFinite(row.front)).length, 1);
    assert.equal(prediction.samples.filter(row => Number.isFinite(row.rear)).length, 1);
    assert(Math.abs(prediction.samples[0]!.front! + 4.188327493491537) < 1e-8);
    assert(Math.abs(prediction.samples[0]!.rear! - 4.004012876892689) < 1e-8);
    assert.equal(prediction.estimatedFrontCount, 30);
    assert.equal(prediction.estimatedRearCount, 30);
    assert.equal(snapshot.target.length, 31); assert.equal(snapshot.reference.length, 31);
    const integratedXY = snapshot.integratedPlanning, origin = snapshot.planning.find(q => q.station === 0)!;
    assert.equal(snapshot.trajectorySources.integratedPlanning.quality, 'reconstructed');
    assert.equal(snapshot.trajectorySources.integratedPlanning.path, 'debug.cilqr_data.x0');
    assert(Math.abs(origin.t - .271761417388916) < 1e-9);
    assert.deepEqual(integratedXY[0], { t: origin.t, x: origin.x, y: origin.y });
    assert.equal(integratedXY.at(-1)!.t, snapshot.horizon);
    assert(integratedXY.length > 31 && integratedXY.every(q => finite(q.x) && finite(q.y)));
    Object.assign(result, { integratedTrajectoryStartS: origin.t, integratedTrajectoryNodes: integratedXY.length });
    const source = samples.resolve('horizons');
    const lines = (await fs.readFile(source, 'utf8')).trim().split(/\r?\n/), columns = lines[0]!.split(',');
    const golden = lines.slice(1).map(line => Object.fromEntries(line.split(',').map((v, i) => [columns[i]!, v]))).filter(r => Number(r.control_seq) === 23278);
    let residual = 0;
    for (let i = 0; i < 31; i++) {
      residual = Math.max(residual, Math.abs(snapshot.reference[i]!.body! * 180 / Math.PI - Number(golden[i]!.ref_body_deg)));
      assert(Math.abs(snapshot.target[i]!.body! * 180 / Math.PI - Number(golden[i]!.optimized_body_deg)) < 1e-9);
    }
    assert(residual < 1e-5, String(residual)); Object.assign(result, { referenceResidualDeg: residual });
    await fs.writeFile('artifacts/cycle-23278.json', JSON.stringify(snapshot));
    const timing = await engine.timing(430, 450, undefined, () => {}, () => false);
    const controlTiming = timing.series.find(row => row.component === '控制' && row.group === 'component')!;
    assert.equal(controlTiming.count, 1000);
    assert(Math.abs(controlTiming.mean - 3.661720057) < 1e-9);
    assert(!timing.series.some(row => row.component === '规划' && row.group === 'component'));
    const cilqr = timing.series.find(row => row.path === 'timing.total_execute_ms')!;
    assert.equal(cilqr.count, 200);
    assert(Math.abs(cilqr.mean - 17.793747965) < 1e-9);
    assert.equal(timing.series.find(row => row.path.endsWith('total_optimization_time_ms'))?.count, 1000);
    assert.equal(timing.unreadable, 0);
    const analysis = await engine.statistics(430, 450, () => {});
    assert.equal(analysis.count, 1000); assert(analysis.bandCorrelations.errorReference! > .99);
    for (const [key, expected] of Object.entries({
      stationError: .00249615, lateralError: .00098531, accelerationError: .00674368,
      frontTrackingError: .71732901, rearTrackingError: .69856977,
    })) {
      const metric = analysis.metrics.find(item => item.key === key)!;
      const values = analysis.stats[metric.label + '（' + metric.unit + '）'];
      assert.equal(values.count, 1000); assert(Math.abs(values.rms - expected) < 1e-7, key);
    }
    for (const key of ['frontSpeedError', 'rearSpeedError']) assert(analysis.samples.every(row => row[key] === null), key);
    for (const key of ['frontCommandAngleError', 'rearCommandAngleError', 'frontTrackingRateError', 'rearTrackingRateError', 'frontCommandRateError', 'rearCommandRateError']) {
      assert(analysis.samples.every(row => Number.isFinite(row[key])), key);
    }
    const state = analysis.spectra.find(s => s.key === 'bodyState'); assert(state); assert(state.bandRms < .001);
    Object.assign(result, { bodyReferenceBandCorrelation: analysis.bandCorrelations.errorReference, initialHeadingBandRmsDeg: state.bandRms });
    await fs.writeFile('artifacts/statistics-validation.json', JSON.stringify(analysis, null, 2));
  }
  console.log(JSON.stringify(result)); report.push(result); engine.close();
}
await fs.mkdir('artifacts', { recursive: true });
await fs.writeFile(process.env.ADPA_RECORD_REPORT ?? 'artifacts/record-validation.json', JSON.stringify(report, null, 2));
