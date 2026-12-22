import test from 'node:test';
import assert from 'node:assert/strict';
import { AnalysisEngine } from '../session/engine';
import { DEFAULT_PROFILE, readProfileDocument, validateProfile } from './profile';
import { normalizeTabLayout } from './tab-layout';
import { faultRows } from '../../components/analysis/faults/faults';
import { upgradeFixture } from '../../testing/fixtures/upgrade-fixture';
import type { FaultFilter, FaultFormat } from '../../components/contracts/types';

async function dataset(twice = false, walkingMode?:number) {
  const blob = await upgradeFixture(false, undefined, [], {walkingMode});
  const file = { name: 'fixture.mcap', size: blob.size, slice: (a?: number, b?: number) => blob.slice(a, b) };
  const engine = new AnalysisEngine(structuredClone(DEFAULT_PROFILE));
  const info = await engine.open(twice ? [file, file] : [file], () => {});
  return { engine, info };
}

test('tab layout restores previous visibility and appends omitted tabs in template order', () => {
  const order = ['trajectory', 'heading', 'timing', 'solver'] as const;
  assert.deepEqual(normalizeTabLayout(undefined, order), { tabOrder: order, hiddenTabs: [], startupTab: 'trajectory' });
  assert.deepEqual(normalizeTabLayout({ hiddenTabs: ['solver'] }, order),
    { tabOrder: order, hiddenTabs: ['solver'], startupTab: 'trajectory' });
  assert.deepEqual(normalizeTabLayout({
    tabOrder: ['solver', 'removed', 'solver', null, 'timing'], hiddenTabs: ['removed', 'timing', 'timing'], startupTab: 'removed',
  }, order), { tabOrder: ['solver', 'timing', 'trajectory', 'heading'], hiddenTabs: ['timing'], startupTab: 'trajectory' });
});
test('component states use native consecutive messages, actual associations and the configured field', async () => {
  const first = await upgradeFixture(false, undefined, [0, 1, 2], { chassis: [0, 1, 2, undefined], planning: [0, 1, 2] });
  const second = await upgradeFixture(false, undefined, [], { chassis: [9, undefined, 3, 4] });
  const files = [first, second].map((blob, i) => ({ name: 'states' + i + '.mcap', size: blob.size, slice: (a: number, b: number) => blob.slice(a,b) }));
  const engine = new AnalysisEngine(structuredClone(DEFAULT_PROFILE));
  const info = await engine.open(files, () => {});
  const graph = info.observedStates!.chassis!;
  assert.deepEqual(graph.transitions, [['0','1'], ['1','2'], ['3','4']]);
  const cycle = info.cycles.find(c => c.file === 0 && c.seq === 2)!;
  const observation = (await engine.cycleView(cycle.id)).componentStates.chassis;
  const planning = (await engine.cycleView(cycle.id)).componentStates.planning;
  assert.deepEqual([planning.previous?.seq, planning.previous?.state, planning.current.seq, planning.current.state], [100, 'DEFAULT', 101, 'PREPARE']);
  assert.deepEqual([observation.previous?.seq, observation.previous?.state, observation.current.seq, observation.current.state], [12, '1', 13, '2']);
  const profile = structuredClone(DEFAULT_PROFILE);
  profile.bindings.chassisState.path = 'front_drive_wheel_speed';
  const { data } = await engine.prepareConfiguration(profile, () => {}, () => false);
  assert.deepEqual(data.observedStates?.chassis, { states: ['-2'], transitions: [] });
  assert.deepEqual(info.observedStates?.chassis, graph);
  engine.close();
});

test('v1 profile documents carry layout separately and older imports keep the current draft', () => {
  const order = ['trajectory', 'heading', 'timing'] as const;
  const draft = normalizeTabLayout({ tabOrder: ['heading'], hiddenTabs: ['heading'], startupTab: 'heading' }, order);
  const legacy = readProfileDocument(DEFAULT_PROFILE, draft, order);
  assert.deepEqual(legacy.tabLayout, draft);
  const portable = { ...legacy.profile, tabLayout: { ...draft, startupTab: 'timing' } };
  const restored = readProfileDocument(JSON.parse(JSON.stringify(portable)), draft, order);
  assert.deepEqual(restored.tabLayout, portable.tabLayout);
  assert.deepEqual(restored.profile, legacy.profile);
  assert(!Object.hasOwn(restored.profile, 'tabLayout'));
  assert.throws(() => readProfileDocument({ version: 1, tabLayout: draft }, draft, order), /配置结构不完整/);
});
async function collect(engine: AnalysisEngine, id?: string, filter?: FaultFilter, format: FaultFormat = 'json') {
  let text = '';
  const counts = await engine.exportDiagnostics(format, id, filter, async bytes => { text += new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes); }, () => {}, () => false);
  return { text, counts };
}
test('axle errors use measured axle speeds and native consecutive timestamps, with a predecessor outside the interval', async () => {
  const { engine } = await dataset(false, 0);
  const stats = await engine.statistics(.101, .103, () => {});
  assert.equal(stats.count, 1);
  const row = stats.samples[0];
  for (const [key, expected] of Object.entries({ frontSpeedError: 1.5, rearSpeedError: -1, frontCommandAngleError: 5, rearCommandAngleError: -1,
    frontTrackingRateError: 20, rearTrackingRateError: 10, frontCommandRateError: 10, rearCommandRateError: 0, lateralError: 0 })) {
    assert(Math.abs(row[key] - expected) < 1e-8, key);
    assert.notEqual(row[key], null, key);
  }
  const all = await engine.statistics(0, 1, () => {});
  for (const i of [0, 2, 3]) assert.equal(all.samples[i].frontTrackingRateError, null);
  const repeated = await engine.statistics(.121, .123, () => {});
  assert.equal(repeated.samples[0].frontTrackingRateError, null);
  assert.equal(all.samples[3].rearCommandRateError, null);
  assert.equal(all.stats['横向误差（m）'].count, 4);
});
test('control error rates use the same physical predecessors for single-cycle and interval reads', async () => {
  const {engine,info} = await dataset(true);
  try {
    const all = await engine.controlErrors(0,1,undefined,undefined,()=>{},()=>false);
    for (const c of info.cycles) {
      const full = all.samples.find(r=>r.id===c.id)!;
      const one = await engine.controlErrors(c.t,c.t,c.file,c.id,()=>{},()=>false);
      assert.equal(one.samples.length,1);
      assert.deepEqual(one.samples[0].values,full.values);
      assert.deepEqual((await engine.cycleView(c.id)).controlErrors?.values,full.values);
      if (c.seq===2) assert(Math.abs(full.values.frontCommandRateError!-10)<1e-8);
      else assert.equal(full.values.frontCommandRateError,null);
    }
  } finally { engine.close(); }
});
test('whole diagnostics include intermediate source events once per file; filtered cycle and dataset exports retain all fields', async () => {
  const { engine, info } = await dataset(true);
  for (const cycle of info.cycles) {
    const previous = cycle.previousControlIndex === undefined ? undefined : info.cycles[cycle.previousControlIndex];
    if (cycle.seq === 1) assert.equal(previous, undefined);
    else { assert.equal(previous?.file, cycle.file); assert.equal(previous?.seq, Number(cycle.seq) - 1); }
  }
  const filter: FaultFilter = { sources: ['monitor'], state: 'abnormal', search: '' };
  const full = JSON.parse((await collect(engine, undefined, filter)).text);
  const events = full.faults.filter((r: any) => r.path === 'fault_data.0');
  assert.equal(events.length, 4);
  assert.equal(new Set(events.map((r: any) => r.messageId)).size, 4);
  assert.equal(events.filter((r: any) => r.value === 'BETWEEN').length, 2);
  assert.equal(events[0].timestampNs, '1000020000000');
  assert.equal(events[0].component, '规划'); assert.equal(events[0].physicalMeaning, '规划,"超时"\n诊断');
  assert.equal(events[0].level, 'ERROR'); assert.equal(events[0].blocking, null);
  const cycleId = info.cycles.find(c => c.seq === 2 && c.file === 0)!.id;
  const current = JSON.parse((await collect(engine, cycleId, filter)).text);
  assert.equal(current.faults.filter((r: any) => r.path === 'fault_data.0').length, 1);
  assert(current.faults.every((r: any) => r.controlSeq === 2 && r.source === 'monitor' && r.fileIndex === 0));
  const highFilter: FaultFilter = { sources: ['control'], state: 'abnormal', search: '127' };
  const high = JSON.parse((await collect(engine, cycleId, highFilter)).text).faults[0];
  assert.equal(high.value, '9223372036854775809'); assert.equal(high.bit, 127); assert.equal(high.physicalMeaning, '未映射');
  const csv = await collect(engine, undefined, filter, 'csv');
  assert.equal(csv.counts.rowCount, full.faults.length); assert(csv.text.includes('"规划,""超时""\n诊断"'));
  assert.equal(JSON.parse((await collect(engine, undefined, { ...filter, sources: [] })).text).rowCount, 0);
  await assert.rejects(engine.exportDiagnostics('csv', undefined, undefined, async () => {}, () => {}, () => true), /取消/);
});

test('nested bitmap owns its status and the default v1 profile recovers omitted registry slot 62', () => {
  const profile = structuredClone(DEFAULT_PROFILE);
  delete profile.dictionaries.control['62'];
  delete profile.dictionaries.physical;
  const restored = validateProfile(profile);
  assert.equal(restored.dictionaries.control['62'], 'solver_reference_trajectory.prediction.front_wheel_angle_rate');
  restored.dictionaries.physical['control.debug.mpc_fault_debug.fault_flags_low#62'] = '前轴参考角速度诊断';
  const raw = { debug: { mpc_fault_debug: { fault_flags_low: String(1n << 62n) },
    simple_mpc_debug: { raw_input_debug: { solver_status: { predicted_state_horizon_reasons: '0' } } } } };
  const rows = faultRows([{ role: 'control', mode: 'consumed', stale: false, data: raw }], restored);
  const reasons = rows.filter(r => r.path.endsWith('predicted_state_horizon_reasons'));
  assert.equal(reasons.length, 1); assert.equal(reasons[0].state, 'normal');
  assert.equal(rows.find(r => r.bit === 62)?.physicalMeaning, '前轴参考角速度诊断');
  assert.equal(rows.find(r => r.bit === 62)?.blocking, undefined);
});

test('display snapshots omit raw messages and retain the original per-role data for explicit requests', async () => {
  const { engine, info } = await dataset(true);
  for (const cycle of info.cycles) {
    const full = await engine.cycle(cycle.id), view = await engine.cycleView(cycle.id);
    assert(!Object.hasOwn(view, 'raw'));
    assert(view.associations.every(a => !Object.hasOwn(a, 'data')));
    assert.deepEqual(view.faults, full.faults);
    assert.deepEqual(view.associations, full.associations.map(({data, ...relation}) => relation));
    for (const a of full.associations) assert.deepEqual(await engine.cycleRaw(cycle.id, a.role), a.data);
  }
});
