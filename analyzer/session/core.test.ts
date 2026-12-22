import test from 'node:test';
import assert from 'node:assert/strict';
import protobuf from 'protobufjs';
import { McapWriter } from '@mcap/core';
import { protobufToDescriptor } from '@mcap/support';
import { RecordedFile } from '../../components/recording/readers';
import { DEFAULT_PROFILE, validateProfile } from '../common/profile';
import { adaptCycle } from './adapter';
import {readRecordedMpc} from '../../components/analysis/mpc/recorded';
import { faultRows } from '../../components/analysis/faults/faults';
import { sample, tangent, toEgo, toMap, wrap } from '../../base/util';
import { distribution, spectral, butterworthBand } from '../../components/analysis/statistics/metrics';
import catalog from '../../components/recording/catalog.json';
import { spawnSync } from 'node:child_process';
import { analysisPython } from '../../build/paths';
import { AnalysisEngine } from './engine';
import type {RecordingIntake} from '../common/worker-protocol';
import { fixture as headingFrame, headingStreamFile, snapshot } from '../../testing/fixtures/travel-fixture';
import { tiedControlFile } from '../../testing/fixtures/conversion';
import {decompressBoundedZstd} from '../../components/recording/bounded-zstd';
import zstandard from '@foxglove/wasm-zstd';
import { compress as lz4Compress } from 'lz4js';
import { comparableStateCycles, initialStateId, matchingState, readStateMachines, recordedState, stateEdges } from '../../components/analysis/runtime_state/state-machine';
import { builtInMpcStateMachine } from '../../components/analysis/runtime_state/mpc-state-machine';
import { builtInPlanningStateMachine } from '../../components/analysis/runtime_state/planning-state-machine';
import { stateDiagramLayout } from '../webui/pages/runtime_state/state-machine-layout';

test('reference reconstruction needs an eligible source, match mode and clock', () => {
  const frame = headingFrame(1, false, 'empty');
  const raw = frame.control.debug.simple_mpc_debug.raw_input_debug;
  const stamp = frame.plan.header.timestamp_sec;
  assert.equal(snapshot(frame).reference.length, 31); // Legacy capture without match diagnostics.
  for (const [source, mode] of [[0, 1], [1, 0], [2, 1], ['unknown', 1], [1, 2]]) {
    raw.trajectory_match = {trajectory_source: source, selected_mode: mode};
    assert.equal(snapshot(frame).reference.length, 0);
  }
  raw.trajectory_match.position_match_point = {
    state: 'MPC_DEBUG_POINT_INVALID', absolute_timestamp_sec: stamp, relative_time_sec: 0,
  };
  assert.equal(snapshot(frame).reference.length, 31);
  raw.trajectory_match.position_match_point.relative_time_sec = 1;
  assert.equal(snapshot(frame).reference.length, 0);
  const explicit = structuredClone(DEFAULT_PROFILE);
  explicit.bindings.referencePoints.path = 'recordedReference';
  frame.control.recordedReference = [{relative_time: 0}];
  assert.equal(snapshot(frame, explicit).reference.length, 1);
  for (const [kind, expected] of [['empty', 0], ['full', 31]] as const) {
    const f = headingFrame(1, false, kind);
    f.control.debug.simple_mpc_debug.raw_input_debug.trajectory_match = {trajectory_source: 0, selected_mode: 0};
    const s = snapshot(f);
    assert.equal(s.reference.length, 0);
    assert.equal(s.headingDisplay.series.find(row => row.key === 'reference_body')!.values.filter(Number.isFinite).length, expected);
    assert.equal(s.speed.reference.filter(point => Number.isFinite(point.v)).length, expected);
    assert.equal(s.prediction.filter(pair => pair.reference.position != null).length, expected);
    assert.equal(readRecordedMpc(s, DEFAULT_PROFILE).reference.length, expected);
  }
});

test('sampling an original knot preserves measured fields including zero next to a gap', () => {
  const points = [{t: 0, x: 0, y: 0}, {t: 0.1, y: 1}, {t: 0.2, x: 2, y: 2}];
  assert.equal(sample(points, 0)?.x, 0);
  assert.equal(sample(points, 0.2)?.x, 2);
  assert.equal(sample(points, 0.05)?.x, undefined);
  assert.equal(sample(points, 0.05)?.y, 0.5);
  assert.equal(sample(points, NaN), undefined);
});

test('recording intake gives readable files stable IDs and distinguishes identical names by content', async () => {
  const late = await headingStreamFile('run.mcap', [51, 52], [12, 13]);
  const early = await headingStreamFile('run.mcap', [21, 22], [12, 13]);
  assert.equal(early.size, late.size);
  const original = new AnalysisEngine(DEFAULT_PROFILE);
  const previous = await original.open([late], () => {});
  const inputs = [late, new File(['bad'], 'bad.record'), new File([late], late.name), early, new File([early], 'copy.mcap')];
  const paths = ['trip/run.mcap', 'bad.record', 'run.mcap', 'new/run.mcap', 'copy.mcap'];
  const intake: RecordingIntake = {retained: 1, accepted: [], duplicates: [], failures: []};
  const combined = new AnalysisEngine(DEFAULT_PROFILE);
  const result = await combined.open(inputs, () => {}, undefined, undefined, paths, intake);
  assert.deepEqual(intake.accepted, [0, 3, 4]);
  assert.deepEqual(intake.duplicates, [2]);
  assert.deepEqual(intake.failures.map(item => item.index), [1]);
  assert.deepEqual(combined.recordingPaths(), [paths[0], paths[3], paths[4]]);
  assert.deepEqual(result.files.map(file => file.name), ['run.mcap', 'run.mcap', 'copy.mcap']);
  assert.deepEqual(result.cycles.filter(c => c.file === 0).map(c => c.id), previous.cycles.map(c => c.id));
  assert(BigInt(result.originNs) < BigInt(previous.originNs));
  original.close(); combined.close();
});

test('equal-time control cycles retain numeric physical order and stream predecessors', async () => {
  const seqs = Array.from({length: 12}, (_, i) => i + 1);
  const engine = new AnalysisEngine(structuredClone(DEFAULT_PROFILE));
  const {cycles} = await engine.open([tiedControlFile()], () => {});
  assert.deepEqual(cycles.map(c => c.seq), seqs);
  assert.deepEqual(cycles.map(c => c.previousControlIndex), seqs.map((_, i) => i ? i - 1 : undefined));
  engine.close();
});

test('control error windows retain physical duplicates and exact consumed chassis boundaries', async () => {
  const {upgradeFixture} = await import('../../testing/fixtures/upgrade-fixture');
  const data = await upgradeFixture();
  const engine = new AnalysisEngine(structuredClone(DEFAULT_PROFILE));
  try {
    const info = await engine.open([new File([data], 'first.mcap'), new File([data], 'second.mcap')], () => {});
    const all = await engine.controlErrors(0, 1, undefined, undefined, () => {}, () => false);
    assert.equal(all.samples.length, info.cycles.length);
    assert.equal(new Set(all.samples.map(s => s.id)).size, info.cycles.length);
    assert.equal(all.distributions.lateralError.count, info.cycles.length);
    assert.equal(all.distributions.longitudinalError.count, 0);
    assert.equal(all.distributions.frontSpeedError.count, 0);
    const second = all.samples.find(s => s.file === 1 && s.seq === 2)!;
    assert.equal(second.chassisStatus, 'consumed');
    assert.equal(second.chassisFile, 1);
    assert(Math.abs(second.values.frontCommandAngleError! - 5) < 1e-9);
    const one = await engine.controlErrors(second.time, second.time, undefined, second.id, () => {}, () => false);
    assert.deepEqual(one.samples, [second]);
    const filtered = await engine.controlErrors(second.time, second.time, 0, second.id, () => {}, () => false);
    assert.deepEqual(filtered.samples, []);
    assert.equal(filtered.distributions.stationError.count, 0);
    await assert.rejects(engine.controlErrors(0, 1, undefined, undefined, () => {}, () => true), /取消/);
  } finally {engine.close();}
});

test('statistics compares same-stream planning updates and reindexes edited gear mappings', async () => {
  const files = [await headingStreamFile('a.mcap', [1, 3, 5, 7], [100, 100, undefined, 103]),
    await headingStreamFile('b.mcap', [2, 4, 6], [200, 200, 201])];
  const p = structuredClone(DEFAULT_PROFILE);
  const engine = new AnalysisEngine(p);
  await engine.open(files, () => {});
  const all = await engine.statistics(0, 1, () => {});
  assert.deepEqual(all.referenceUpdates.map(e => [e.oldPlanning, e.newPlanning]), [[200, 201]]);
  const edited = structuredClone(p);
  edited.bindings.planningGear.path = 'alternate_gear';
  const warm = (await engine.prepareConfiguration(edited, () => {}, () => false)).next;
  const fresh = new AnalysisEngine(edited);
  await fresh.open(files, () => {});
  const directions = async (source: AnalysisEngine) =>
    (await source.statistics(0, 1, () => {})).samples.map(row => row.stateDirection);
  assert.equal((await directions(warm))[0], 'reverse');
  assert.deepEqual(await directions(warm), await directions(fresh));
  fresh.close();
  warm.close();
});
const internal = protobuf.Root.fromJSON(catalog.record);
test('bounded Zstandard fallback accounts for actual output across standard frames', async () => {
  await zstandard.isLoaded;
  const payload = Uint8Array.of(7, 8, 9);
  const frame = zstandard.compress(payload);
  const packed = Buffer.concat([frame, frame]);
  assert.deepEqual([...decompressBoundedZstd(packed, 6)], [7, 8, 9, 7, 8, 9]);
  assert.throws(() => decompressBoundedZstd(packed, 5));
  assert.throws(() => decompressBoundedZstd(packed, 7));
  assert.throws(() => decompressBoundedZstd(packed, 1024 ** 3 + 1));
  const unknownSize = spawnSync(analysisPython, ['-c',
    'import sys,zstandard;sys.stdout.buffer.write(zstandard.ZstdCompressor(write_content_size=False).compress(sys.stdin.buffer.read()))',
  ], {input: payload});
  assert.equal(unknownSize.status, 0);
  assert.deepEqual([...decompressBoundedZstd(unknownSize.stdout, 3)], [...payload]);
  assert.throws(() => decompressBoundedZstd(unknownSize.stdout, 2), /输出超过录包长度预算/);
});
const enc = (name: string, value: any) => internal.lookupType('century.cyber.proto.' + name).encode(value).finish();
function section(type: number, data: Uint8Array) { const out = new Uint8Array(16 + data.length), v = new DataView(out.buffer); v.setUint32(0, type, true); v.setBigUint64(8, BigInt(data.length), true); out.set(data, 16); return out; }
function fixture(compression = 0, truncated = false) {
  const root = protobuf.parse('syntax="proto2";package fixture;message Sample{optional uint64 flags=1; optional double zero=2;}').root;
  const type = root.lookupType('fixture.Sample'), payload = type.encode({ flags: '9223372036854775809', zero: 0 }).finish();
  const desc: any = protobufToDescriptor(root as any), proto = enc('ProtoDesc', { desc: (requireDescriptor()).FileDescriptorProto.encode(desc.file[0]).finish() });
  let body = enc('ChunkBody', { messages: [{ channel_name: '/test', time: '0', content: payload }] });
  if (compression) { const py = compression === 1 ? 'import sys,bz2;sys.stdout.buffer.write(bz2.compress(sys.stdin.buffer.read()))' : 'import sys,zstandard;sys.stdout.buffer.write(zstandard.ZstdCompressor().compress(sys.stdin.buffer.read()))'; const compressed = spawnSync(analysisPython, ['-c', py], { input: body }); assert.equal(compressed.status, 0); const out = new Uint8Array(8 + compressed.stdout.length); new DataView(out.buffer).setBigUint64(0, BigInt(body.length), true); out.set(compressed.stdout, 8); body = out; }
  const header = section(0, enc('Header', { major_version: 1, minor_version: 0, compress: compression, is_complete: false })), padded = new Uint8Array(2064); padded.set(header);
  const blob = new Blob([padded, section(4, enc('Channel', { name: '/test', message_type: 'fixture.Sample', proto_desc: proto })), section(2, body), ...(truncated ? [new Uint8Array([2, 0])] : [])]);
  return { name: 'fixture.record.00001', size: blob.size, slice: (a?: number, b?: number) => blob.slice(a, b) };
}
import descriptor from 'protobufjs/ext/descriptor/index.js';
function requireDescriptor(): any { return descriptor; }
for (const compression of [0, 1, 3]) test(`record codec ${compression}, missing index, exact uint64 and zero`, async () => {
  const reader = new RecordedFile(fixture(compression, true), 0); const refs: any[] = [];
  await reader.scan(ref => refs.push(ref), () => {}, () => false); assert.equal(reader.count, 1); assert.equal(refs[0].time, 0n);
  const value = await reader.message(refs[0]); assert.equal(value.flags, '9223372036854775809'); assert.equal(value.zero, 0); assert(reader.warnings.length > 0);
});
test('MCAP without summary remains readable', async () => {
  const chunks: Uint8Array[] = []; let position = 0n;
  const writer = new McapWriter({ writable: { position: () => position, write: async data => { chunks.push(data.slice()); position += BigInt(data.length); } }, useChunks: false, useStatistics: false, useSummaryOffsets: false, repeatSchemas: false, repeatChannels: false, useChunkIndex: false, useMessageIndex: false, useAttachmentIndex: false, useMetadataIndex: false });
  await writer.start({ profile: '', library: 'test' });
  const root = protobuf.parse('syntax="proto2";package fixture;message Sample{optional uint64 flags=1;}').root;
  const schema = await writer.registerSchema({ name: 'fixture.Sample', encoding: 'protobuf', data: (descriptor as any).FileDescriptorSet.encode(protobufToDescriptor(root as any)).finish() });
  const channelId = await writer.registerChannel({ topic: '/test', schemaId: schema, messageEncoding: 'protobuf', metadata: new Map() });
  await writer.addMessage({ channelId, sequence: 0, logTime: 10n, publishTime: 10n, data: root.lookupType('fixture.Sample').encode({ flags: '18446744073709551615' }).finish() }); await writer.end();
  const blob = new Blob(chunks.map(c => new Uint8Array(c).buffer)), file = { name: 'fixture.mcap', size: blob.size, slice: (a?: number, b?: number) => blob.slice(a, b) }, reader = new RecordedFile(file, 0), refs: any[] = [];
  await reader.scan(ref => refs.push(ref), () => {}, () => false); assert.equal(reader.count, 1); assert.equal((await reader.message(refs[0])).flags, '18446744073709551615');
});
test('map/ego round trip, shortest angular arc and stationary tangent', () => {
  const anchor = { x: 1234, y: -567, heading: 3.13 }, p = { t: 0, x: 1250, y: -600, body: -3.12, travel: 3.1 };
  const back = toMap(toEgo(p, anchor), 'ego', anchor); assert(Math.abs(back.x! - p.x) < 1e-10); assert(Math.abs(back.y! - p.y) < 1e-10); assert(Math.abs(wrap(back.body! - p.body)) < 1e-10);
  const middle = sample([{ t: 0, body: 3.13 }, { t: 1, body: -3.13 }], .5); assert(Math.abs(Math.abs(middle!.body!) - Math.PI) < .001);
  assert.equal(tangent([{ t: 0, x: 1, y: 1 }, { t: 1, x: 1, y: 1 }])[0], undefined);
});
test('high fault word and unknown bits are never truncated', () => {
  const rows = faultRows([{ role: 'control', mode: 'consumed', stale: false, data: { debug: { mpc_fault_debug: { fault_flags_high: '9223372036854775809', has_fault: true } } } }], DEFAULT_PROFILE);
  assert(rows.some(r => r.bit === 64)); assert(rows.some(r => r.bit === 127 && r.name.includes('未映射')));
});
test('failure/no trajectory remains a usable diagnostic cycle', () => {
  const meta = { id: 'x', index: 0, file: 0, logNs: '10', t: 0, state: 'ERROR' };
  const result = adaptCycle(meta, {}, [{ role: 'planning', mode: 'missing', stale: false }], DEFAULT_PROFILE);
  assert.equal(result.target.length, 0); assert.equal(result.series.length, 8); assert(result.faults.length > 0); assert.equal(result.anchor, undefined);
  assert(Object.values(result.trajectorySources).every(source => source.quality === 'unavailable'));
});
test('CILQR reproduces a continuously accelerating turn from consistent segment-start samples', () => {
  const meta = { id: 'cilqr', index: 0, file: 0, logNs: '0', t: 0, solve: 10.25 };
  const profile = structuredClone(DEFAULT_PROFILE);
  profile.defaults.step = .25;
  profile.defaults.nodes = 6;
  const state = { x: 0, y: 0, theta: .2, v: 1, a: 2, kappa: .3, dkappa: 77, jerk: 0 };
  const plan = {
    header: { timestamp_sec: 10 }, need_diagonal: false, debug: { cilqr_data: { x0: state } },
    trajectory_point: [
      { relative_time: .25, path_point: { x: 0, y: 0, s: -.25, theta: 0 } },
      ...Array.from({ length: 36 }, (_, i) => {
        const t = i / 32;
        return {relative_time: .5 + t, v: 1 + 2 * t, a: 2, da: 0, path_point: {x: t, y: 0, s: t,
          theta: .2 + .3 * t + .5 * t ** 2 + .8 / 3 * t ** 3, kappa: .3 + .4 * t}};
      }),
    ],
  };
  const cycle = () => adaptCycle(meta, {}, [{ role: 'planning', mode: 'consumed', stale: false, data: plan }], profile);
  const result = cycle();
  assert.equal(result.trajectorySources.integratedPlanning.quality, 'reconstructed');
  assert.deepEqual(result.integratedPlanning[0], { t: .25, x: 0, y: 0 });
  assert.equal(result.integratedPlanning.length, 33);
  assert.equal(result.integratedPlanning.at(-1)!.t, 1.25);
  // Independent adaptive quadrature of the Cartesian velocity with v=1+2t.
  const expectedX = 1.4936264295195256, expectedY = 1.1803580211591518;
  assert(Math.abs(result.integratedPlanning.at(-1)!.x! - expectedX) < 1e-6);
  assert(Math.abs(result.integratedPlanning.at(-1)!.y! - expectedY) < 1e-6);
  plan.need_diagonal = true;
  for (const row of plan.trajectory_point) row.path_point.theta += Math.PI / 2;
  const crab = cycle().integratedPlanning.at(-1)!;
  assert(Math.abs(crab.x! + expectedY) < 1e-6);
  assert(Math.abs(crab.y! - expectedX) < 1e-6);
});
test('CILQR coordinates keep zero inputs, stop at the plan tail and require a matching origin', () => {
  const meta = { id: 'cilqr', index: 0, file: 0, logNs: '0', t: 0, solve: 11 };
  const state: Record<string, number> = { x: 0, y: 0, theta: 0, v: 2, a: 0, kappa: 0, dkappa: 0 };
  const plan = {
    header: { timestamp_sec: 10 }, debug: { planning_data: { cilqr_data: { x0: state } } },
    trajectory_point: [
      { relative_time: .5, a: 0, path_point: { x: 0, y: 0, s: 0, kappa: 0 } },
      { relative_time: 1.75, a: 0, path_point: { x: 2.5, y: 0, s: 2.5, kappa: 0 } },
    ],
  };
  const oldProfile = structuredClone(DEFAULT_PROFILE);
  delete oldProfile.bindings.cilqrInitialState;
  const profile = validateProfile(oldProfile);
  const cycle = () => adaptCycle(meta, {}, [{ role: 'planning', mode: 'time', stale: false, data: plan }], profile);
  const result = cycle();
  assert.deepEqual(result.integratedPlanning, [{ t: 0, x: 1, y: 0 }, { t: .75, x: 2.5, y: 0 }]);
  assert.equal(result.trajectorySources.integratedPlanning.path, 'debug.planning_data.cilqr_data.x0');
  state.x = 1;
  assert.match(cycle().trajectorySources.integratedPlanning.note, /零里程节点/);
  state.x = 0;
  delete state.dkappa;
  assert.deepEqual(cycle().integratedPlanning, result.integratedPlanning);
  plan.trajectory_point[1].path_point.kappa = NaN;
  const missing = cycle();
  assert.equal(missing.trajectorySources.integratedPlanning.quality, 'unavailable');
  assert.equal(missing.integratedPlanning.length, 0);
  assert.equal(missing.trajectorySources.planning.quality, 'recorded');
});
test('signed statistics retain zeros; FFT locates a known tone', () => {
  const result = distribution([0, 1, -1, undefined]); assert.equal(result.count, 3); assert.equal(result.mean, 0);
  const times = Array.from({ length: 1000 }, (_, i) => i / 50), values = times.map(t => Math.sin(2 * Math.PI * 10 * t));
  const signal = spectral(times, values)!; assert(Math.abs(signal.peaksHz[0]! - 10) < .06); assert(signal.bandRms > .69 && signal.bandRms < .72);
});
test('profiles reject invalid analysis defaults', () => { const p = structuredClone(DEFAULT_PROFILE); p.defaults.step = 0; assert.throws(() => validateProfile(p)); });
test('the shared tooltip delay upgrades saved profiles and preserves zero', () => {
  const { tooltipDelaySec, ...oldDefaults } = DEFAULT_PROFILE.defaults;
  assert.equal(tooltipDelaySec, 1);
  const load = (delayFields: Record<string, unknown>) => validateProfile({ ...DEFAULT_PROFILE, defaults: { ...oldDefaults, ...delayFields } }).defaults;
  assert.equal(load({}).tooltipDelaySec, tooltipDelaySec);
  assert.equal(load({ trajectoryHelpDelaySec: .5 }).tooltipDelaySec, 1);
  assert.equal(load({ trajectoryHelpDelaySec: 1.2 }).tooltipDelaySec, 1.2);
  assert.equal(load({ trajectoryHelpDelaySec: 0 }).tooltipDelaySec, 0);
  const current = load({ tooltipDelaySec: 0, trajectoryHelpDelaySec: 1.2 });
  assert.equal(current.tooltipDelaySec, 0);
  assert(!Object.hasOwn(current, 'trajectoryHelpDelaySec'));
  for (const invalid of [-.1, Infinity, 2147484, null]) {
    assert.throws(() => load({ tooltipDelaySec: invalid }), /浏览器计时范围/);
    assert.throws(() => load({ trajectoryHelpDelaySec: invalid }), /浏览器计时范围/);
  }
});
test('control-state comparison uses ordered same-file records and requires consecutive available numeric sequences', () => {
  const previous = { id: 'a', index: 0, file: 0, seq: '18446744073709551614', t: 0, logNs: '100', state: 'MPC_CONTROLLER_STATE_STARTING' };
  const current = { ...previous, id: 'b', index: 1, seq: '18446744073709551615', t: .02, logNs: '200', state: 'MPC_CONTROLLER_STATE_NORMAL' };
  assert(comparableStateCycles(previous, current));
  assert(!comparableStateCycles(previous, { ...current, file: 1 }));
  assert(!comparableStateCycles(previous, { ...current, logNs: previous.logNs }));
  assert(!comparableStateCycles({ ...previous, seq: '18446744073709551613' }, current));
  assert.equal(recordedState({ ...current, state: '未记录' }), undefined);
  assert.equal(recordedState({ ...current, state: '0' }), '0');
});
test('built-in MPC topology matches the control lifecycle and its recorded enum values', () => {
  const machine = builtInMpcStateMachine();
  const outgoing: Record<string, string[]> = {
    [initialStateId]: ['OFF'],
    OFF: ['STATIONARY', 'ERROR'], STATIONARY: ['OFF', 'STARTING', 'ERROR'],
    STARTING: ['NORMAL', 'STOPPING', 'STATIONARY', 'ERROR'], NORMAL: ['STOPPING', 'STATIONARY', 'ERROR'],
    STOPPING: ['STATIONARY', 'STARTING', 'ERROR'], ERROR: ['OFF', 'STATIONARY'],
  };
  assert.deepEqual(new Set(machine.states.map(node => node.id)), new Set(Object.keys(outgoing)));
  const edges = stateEdges(machine);
  assert.equal(edges.length, 18);
  for (const [id, destinations] of Object.entries(outgoing)) {
    const actual = edges.filter(edge => edge.from === id);
    assert.deepEqual(new Set(actual.map(edge => edge.to)), new Set(destinations));
    assert(actual.every(edge => edge.labels.length));
  }
  for (const [value, id] of ['OFF', 'STATIONARY', 'STARTING', 'NORMAL', 'STOPPING', 'ERROR'].entries()) {
    const state = matchingState(machine, id);
    assert.equal(state?.id, id);
    assert.equal(matchingState(machine, `MPC_CONTROLLER_STATE_${id}`), state);
    assert.equal(matchingState(machine, String(value)), state);
  }
  assert.equal(matchingState(machine, '6'), undefined);
  assert.equal(matchingState(machine, undefined), undefined);
});
test('state-machine JSON binds recorded values and rejects invalid directed edges', () => {
  const definition = { states: [{ id: 'OFF', values: [0] }, { id: 'NORMAL', label: '跟踪', values: ['FOLLOW'] }],
    transitions: [{ from: '[*]', to: 'OFF' }, { from: 'OFF', to: 'NORMAL', label: '条件甲' }, { from: 'OFF', to: 'NORMAL', label: '条件乙' }] };
  const [machine] = readStateMachines('control.json', JSON.stringify(definition));
  assert.equal(matchingState(machine, 'MPC_CONTROLLER_STATE_NORMAL')?.id, 'NORMAL');
  assert.equal(matchingState(machine, 'FOLLOW')?.id, 'NORMAL');
  assert.equal(matchingState(machine, '0')?.id, 'OFF');
  assert.deepEqual(stateEdges(machine!), [{ from: initialStateId, to: 'OFF', labels: [] }, { from: 'OFF', to: 'NORMAL', labels: ['条件甲', '条件乙'] }]);
  definition.transitions.push({ from: 'OFF', to: 'MISSING' });
  assert.throws(() => readStateMachines('control.json', JSON.stringify(definition)), /未定义的状态/);
});
test('planning overtake diagram preserves report enum values, stay actions and constant-false guards', () => {
  const machine = builtInPlanningStateMachine(), edges = stateEdges(machine);
  const names = ['DEFAULT','PREPARE','TURN','OVERTAKE','RETURN','HOLD','FINISH','FAIL'];
  for (const [value, name] of names.entries()) {
    const state = matchingState(machine, String(value), false);
    assert.equal(state?.id, name);
    assert.equal(matchingState(machine, name, false), state);
    assert(state?.actions.some(action => action.startsWith('do / ')));
  }
  assert.equal(edges.length, 15);
  assert.deepEqual(edges.filter(edge => edge.disabled).map(edge => [edge.from,edge.to]),
    [['OVERTAKE','FAIL'],['RETURN','HOLD'],['HOLD','FAIL'],['HOLD','RETURN']]);
  assert.deepEqual(edges.filter(edge => !edge.disabled).map(edge => [edge.from, edge.to]), [
    [initialStateId,'DEFAULT'],['DEFAULT','PREPARE'],['PREPARE','DEFAULT'],['PREPARE','TURN'],['TURN','RETURN'],
    ['TURN','OVERTAKE'],['OVERTAKE','FINISH'],['OVERTAKE','RETURN'],['RETURN','FINISH'],['FINISH','DEFAULT'],['FAIL','DEFAULT'],
  ]);
});
test('UML layout keeps reverse, cyclic and self transitions outside the state boxes', () => {
  const machine = readStateMachines('cycle.mmd', 'stateDiagram-v2\n[*] --> A\nA --> B\nB --> C\nC --> A\nA --> C\nB --> B\nC --> D\nD --> [*]')[0];
  for (const width of [238, 308, 899, 900, 1440]) {
    const {boxes, paths, compact} = stateDiagramLayout(machine.states, stateEdges(machine), width,
      (value, title) => value.length * (title ? 9 : 8));
    assert.equal(compact, width < 900);
    assert(boxes.every((box, i) => box.x === width / 2 && (!i || box.y > boxes[i - 1].y)));
    assert(paths.every(path => path.labelX - path.labelWidth / 2 >= 0 && path.labelX + path.labelWidth / 2 <= width));
    assert.equal(boxes[0].state.id, initialStateId);
    assert.equal(paths.length, 8);
    for (const { edge, points } of paths) {
      for (let i = 1; i < points.length; i++) {
        const p = points[i-1], q = points[i];
        assert(p.x === q.x || p.y === q.y);
        assert(p.x !== q.x || p.y !== q.y);
        for (const box of boxes) {
          assert(Math.max(p.x,q.x) <= box.x - box.width/2 || Math.min(p.x,q.x) >= box.x + box.width/2 ||
            Math.max(p.y,q.y) <= box.y - box.height/2 || Math.min(p.y,q.y) >= box.y + box.height/2, edge.from + ' → ' + edge.to);
        }
      }
    }
  }
  assert.equal(matchingState(machine, 'MPC_CONTROLLER_STATE_A', false), undefined);
});
test('Markdown combines complementary flat Mermaid diagrams with the same states', () => {
  const block = (source: string) => '```mermaid\n' + source + '\n```';
  const document = [
    block('---\nconfig:\n  theme: base\n---\nstateDiagram-v2\naccTitle: 控制\nstate "起步<br/>Starting" as STARTING\n[*] --> STARTING\nSTARTING --> NORMAL : 收敛\nNORMAL : entry / 清状态'),
    block('stateDiagram-v2\nNORMAL --> STARTING : 重启\nnote right of NORMAL\n说明\nend note'),
    block('stateDiagram-v2\nB --> H : 停止'),
  ].join('\n\n');
  const [main, separate] = readStateMachines('control.md', document);
  assert.equal(main!.title, '控制');
  assert.deepEqual(main!.states.map(s => s.id), ['STARTING', 'NORMAL', initialStateId]);
  assert.equal(main!.states[0]!.label, '起步\nStarting');
  assert.deepEqual(main!.states[1]!.actions, ['entry / 清状态']);
  assert.equal(main!.transitions.length, 3);
  assert.equal(separate!.transitions.length, 1);
});
test('unavailable bands and oversized spectral intervals are explicit', () => {
  const times = Array.from({ length: 100 }, (_, i) => i / 20);
  const result = spectral(times, times.map(t => Math.sin(2 * Math.PI * 6 * t)))!;
  assert.equal(result.bandAvailable, false); assert(result.power.length > 0); assert(Number.isNaN(result.bandRms));
  assert.equal(butterworthBand(Array(27).fill(0), 50), undefined);
  const longTimes = Array.from({ length: 200000 }, (_, i) => i / 50);
  assert.equal(spectral(longTimes, Array(longTimes.length).fill(0)), undefined);
});
test('reverse direction, absent optimized travel and history reference boundaries', () => {
  const points = Array.from({ length: 31 }, (_, i) => ({ relative_time: i * .1, v: 1, a: 0, path_point: { x: i * .1, y: 0, theta: 0, kappa: 0, s: i * .1 } }));
  const plan = { header: { timestamp_sec: 100 }, gear: 'GEAR_REVERSE', need_diagonal: false, trajectory_point: points };
  const raw = { debug: { simple_mpc_debug: { raw_input_debug: { initial_state: { x_m: 0, y_m: 0, body_heading_rad: Math.PI, control_timestamp_sec: 100 }, trajectory_match: { selected_mode: 'MPC_DEBUG_MATCH_TIME', trajectory_source: 'MPC_DEBUG_TRAJECTORY_SOURCE_CURRENT_EXTERNAL' } }, optimized_trajectory: points.map(p => ({ ...p, path_point: { ...p.path_point, theta: Math.PI }, v: -1 })) } } };
  const meta = { id: 'r', index: 0, file: 0, logNs: '100000000000', t: 0, solve: 100 };
  const association = { role: 'planning', mode: 'consumed' as const, stale: false, data: plan };
  const result = adaptCycle(meta, raw, [association], DEFAULT_PROFILE);
  assert.equal(result.trajectorySources.planning.quality, 'recorded');
  assert.equal(result.trajectorySources.reference.quality, 'reconstructed');
  assert.equal(result.trajectorySources.reference.binding, 'planningPoints');
  assert.equal(result.trajectorySources.target.quality, 'recorded');
  assert(Math.abs(wrap(result.reference[0]!.body! - Math.PI)) < 1e-10); assert(Math.abs(result.reference[0]!.travel!) < 1e-10); assert.equal(result.target[10]!.travel, undefined); assert.equal(result.series.find(s => s.key === "target_travel")!.allowXY, true);
  raw.debug.simple_mpc_debug.raw_input_debug.trajectory_match.trajectory_source = 'MPC_DEBUG_TRAJECTORY_SOURCE_TRUSTED_HISTORY';
  const history = adaptCycle(meta, raw, [association], DEFAULT_PROFILE);
  assert.equal(history.reference.length, 0);
  assert.equal(history.trajectorySources.reference.quality, 'unavailable');
});
test('not-attempted solver is not falsely called a failed solve; Monitor carries explicit level', () => {
  const rows = faultRows([{ role: 'control', mode: 'consumed', stale: false, data: { debug: { simple_mpc_debug: { raw_input_debug: { solver_status: { attempted: false, succeeded: false } } } } } }, { role: 'monitor', mode: 'time', stale: false, data: { fault_data: [{ code: '42', code_msg: '设备状态', level: 3 }] } }], DEFAULT_PROFILE);
  assert.equal(rows.find(r => r.path.endsWith('.succeeded'))?.state, 'unknown'); assert(rows.some(r => r.level === 'ERROR' && r.value === '42'));
});
test('LZ4 MCAP and causal context selection exclude future-published messages', async () => {
  const chunks: Uint8Array[] = []; let position = 0n;
  const writer = new McapWriter({ writable: { position: () => position, write: async data => { chunks.push(data.slice()); position += BigInt(data.length); } }, useChunks: true, compressChunk: data => ({ compression: 'lz4', compressedData: lz4Compress(data) }) });
  await writer.start({ profile: '', library: 'causal-fixture' });
  const schemaRoot = protobuf.parse('syntax="proto2";package fixture;message Header{optional double timestamp_sec=1; optional uint32 sequence_num=2;}message Data{optional Header header=1; optional string message=2;}', new protobuf.Root(), { keepCase: true }).root;
  const schemaId = await writer.registerSchema({ name: 'fixture.Data', encoding: 'protobuf', data: (descriptor as any).FileDescriptorSet.encode(protobufToDescriptor(schemaRoot as any)).finish() });
  const control = await writer.registerChannel({ topic: '/century/control', schemaId, messageEncoding: 'protobuf', metadata: new Map() });
  const monitor = await writer.registerChannel({ topic: '/century/monitor', schemaId, messageEncoding: 'protobuf', metadata: new Map() });
  const type = schemaRoot.lookupType('fixture.Data');
  for (const [channelId, log, stamp, name] of [[monitor, 9.5, 9, 'before'], [control, 10, 10, 'control'], [monitor, 10.5, 9.9, 'future']] as const) await writer.addMessage({ channelId, sequence: 1, logTime: BigInt(log * 1e9), publishTime: BigInt(log * 1e9), data: type.encode({ header: { timestamp_sec: stamp, sequence_num: 1 }, message: name }).finish() });
  await writer.end(); const blob = new Blob(chunks.map(c => new Uint8Array(c).buffer)), engine = new AnalysisEngine(DEFAULT_PROFILE);
  const info = await engine.open([{ name: 'causal.mcap', size: blob.size, slice: (a, b) => blob.slice(a, b) }], () => {});
  assert.equal(info.totalMessages, 3); assert.equal(info.cycles.length, 1);
  const snapshot = await engine.cycle(info.cycles[0]!.id); assert.equal(snapshot.associations.find(a => a.role === 'monitorLog')?.data?.message, 'before');
});
test('native planning ego coordinates use the planning origin, not the control origin', () => {
  const profile = structuredClone(DEFAULT_PROFILE); profile.bindings.planX!.frame = 'ego'; profile.bindings.planY!.frame = 'ego'; profile.bindings.planTravel!.frame = 'ego';
  profile.bindings.planningAnchorX!.path = 'origin.x'; profile.bindings.planningAnchorY!.path = 'origin.y'; profile.bindings.planningAnchorHeading!.path = 'origin.heading';
  const raw = { debug: { simple_mpc_debug: { raw_input_debug: { initial_state: { x_m: 12, y_m: 15, body_heading_rad: 0, control_timestamp_sec: 10 } } } } };
  const plan = { header: { timestamp_sec: 10 }, origin: { x: 10, y: 20, heading: Math.PI / 2 }, gear: 'GEAR_DRIVE', trajectory_point: [{ relative_time: 0, path_point: { x: 0, y: 0, theta: 0 } }, { relative_time: 1, path_point: { x: 1, y: 0, theta: 0 } }] };
  const result = adaptCycle({ id: 'p', index: 0, file: 0, t: 0, logNs: '0' }, raw, [{ role: 'planning', mode: 'consumed', stale: false, data: plan }], profile);
  assert(Math.abs(result.planning[1]!.x! - 10) < 1e-10); assert(Math.abs(result.planning[1]!.y! - 21) < 1e-10);
});
test('Butterworth forward/backward result agrees with SciPy including slow trends', () => {
  const values = Array.from({ length: 1500 }, (_, i) => -136 + .001 * i + .5 * Math.sin(i / 230) + .005 * Math.sin(2 * Math.PI * 10 * i / 50));
  const expected = spawnSync(analysisPython, ['-c', 'import json,sys;from scipy.signal import butter,sosfiltfilt;x=json.load(sys.stdin);print(json.dumps(sosfiltfilt(butter(4,[5,20],btype="bandpass",fs=50,output="sos"),x).tolist()))'], { input: JSON.stringify(values), encoding: 'utf8' });
  assert.equal(expected.status, 0, expected.stderr); const reference = JSON.parse(expected.stdout), actual = butterworthBand(values, 50)!;
  assert.equal(actual.length, values.length); assert(Math.max(...actual.map((x, i) => Math.abs(x - reference[i]))) < 1e-10);
});

test('record ZSTD uses the JS fallback when the optional embedded decoder cannot initialize', async () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'DecompressionStream')!;
  Object.defineProperty(globalThis, 'DecompressionStream', { value: undefined, configurable: true });
  try {
    const file = new RecordedFile(fixture(3), 0), refs: any[] = [];
    await file.scan(ref => refs.push(ref), () => {}, () => false);
    assert.equal((await file.message(refs[0])).flags, '9223372036854775809');
  } finally { Object.defineProperty(globalThis, 'DecompressionStream', original); }
});
