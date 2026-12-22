import assert from 'node:assert/strict';
import test from 'node:test';
import { AnalysisEngine } from '../../../analyzer/session/engine';
import { DEFAULT_PROFILE } from '../../../analyzer/common/profile';
import { faultRows, faultName, faultDescription, matchesFault } from './faults';
import { tieredRows, unsignedWord, isMpcSummary } from './mpc-diagnostics';
import { diagnosticFixture } from '../../../testing/fixtures/mpc-diagnostics';
import catalog from '../../recording/catalog.json';
import type { FaultFilter, FaultRow, MpcDiagnosticSchema } from '../../contracts/types';

const schema = { kind: 'tiered', faults: catalog.faultSlots, info: catalog.infoSlots } as const;
const onlyBlocking: FaultFilter = { sources: ['control'], state: 'all', search: '', blocking: 'yes' };
const slot = (rows: FaultRow[], bit: number) => rows.find(row => row.slotGroup === 'fault' && row.bit === bit)!;

test('recorded channel definitions govern all slots in mixed-version cycles and both export scopes', async () => {
  const engine = new AnalysisEngine(DEFAULT_PROFILE);
  const blobs = await Promise.all([diagnosticFixture(), diagnosticFixture(true)]);
  const info = await engine.open(blobs.map((blob, i) => ({ name: i + '.mcap', size: blob.size, slice: (a, b) => blob.slice(a, b) })), () => {});
  assert.equal(info.cycles.length, 12);
  const meta = (file: number, seq: number) => info.cycles.find(cycle => cycle.file === file && cycle.seq === seq)!;
  const first = (await engine.cycleView(meta(0, 1).id)).faults, older = (await engine.cycle(meta(1, 1).id)).faults;
  assert.equal(first.filter(row => row.slotGroup).length, 100);
  assert.equal(older.filter(row => row.slotGroup).length, 101);
  assert.deepEqual(first.filter(row => row.slotGroup === 'fault').map(r => r.bit), Array.from({ length: 97 }, (_, i) => i));
  assert.deepEqual([slot(first, 36).name, slot(older, 36).name], ['enhancer.status.cycle', 'aeb.input.ready']);
  assert.deepEqual([slot(first, 63).blocking, slot(first, 64).blocking], [false, true]);
  assert.equal(slot(first, 63).value, String((1n << 63n) | (1n << 36n)));
  assert.equal(slot(older, 64).name, slot(first, 63).name);
  assert.equal(slot(first, 64).episode?.durationSec, '0.000000');
  assert.equal(slot(first, 64).episode?.detail, 'out of range, "left"');
  assert.equal(first.filter(row => matchesFault(row, { ...onlyBlocking, blocking: 'no', state: 'info' })).length, 1);
  assert(first.filter(r => r.slotGroup).every(r => !/\p{Script=Han}/u.test(faultName(r, 'en') + faultDescription(r, 'en'))));
  const absent = (await engine.cycle(meta(0, 4).id)).faults;
  assert.equal(absent.filter(r => r.slotGroup && r.state === 'unknown' && r.blocking === undefined).length, 100);
  const summaryOnly = (await engine.cycle(meta(0, 5).id)).faults;
  assert.equal(summaryOnly.find(isMpcSummary)?.blocking, true);
  assert.equal(summaryOnly.filter(r => matchesFault(r, onlyBlocking)).length, 0);
  const recovered = (await engine.cycle(meta(0, 2).id)).faults;
  assert.deepEqual([slot(recovered, 64).level, slot(recovered, 64).blocking, slot(recovered, 64).episode], ['WARNING', false, undefined]);
  const clear = (await engine.cycle(meta(0, 3).id)).faults;
  assert(clear.filter(r => r.slotGroup).every(r => r.state === 'normal' && r.blocking === false));
  const conflict = (await engine.cycle(meta(0, 6).id)).faults;
  assert.deepEqual(slot(conflict, 0).conflict, { path: 'debug.mpc_diagnostic_debug.warning_flags_low', value: '1' });
  assert.equal(slot(conflict, 0).blocking, undefined);
  assert.equal(slot(conflict, 127).blocking, true);
  assert.equal(slot(conflict, 127).physicalMeaning, '未映射');
  async function exported(format: 'csv' | 'json', cycle?: string, filter?: FaultFilter) {
    const decoder = new TextDecoder();
    let result = '';
    await engine.exportDiagnostics(format, cycle, filter, async data => { result += decoder.decode(data, { stream: true }); }, () => {}, () => false);
    return result + decoder.decode();
  }
  const all = JSON.parse(await exported('json')).faults;
  assert.equal(all.filter((r: FaultRow) => r.slotGroup).length, 6 * (100 + 101) + 2);
  assert.equal(JSON.parse(await exported('json', meta(0, 1).id)).faults.filter((r: FaultRow) => r.slotGroup).length, 100);
  assert.equal(all.find((r: any) => r.fileIndex === 1 && r.sourceSeq === 1 && r.bit === 36).slotId, 'AEB_INPUT_READY');
  const filtered = JSON.parse(await exported('json', undefined, onlyBlocking)).faults;
  assert.deepEqual(filtered.map((r: FaultRow) => r.bit), [64, 64, 127, 127]);
  assert.equal(JSON.parse(await exported('json', meta(0, 4).id)).faults.find((r: FaultRow) => r.slotGroup).blocking, null);
  assert.match(await exported('csv', meta(0, 1).id, onlyBlocking), /"out of range, ""left"""/);
});

test('missing, invalid and clear words retain independent fault state and blocking evidence', () => {
  const rows = tieredRows({ severity: 3, error_flags_low: 0, warning_flags_high: '1', error_flags_high: 'bad' }, schema, {});
  assert.deepEqual([slot(rows, 0).state, slot(rows, 0).blocking], ['unknown', false]);
  assert.deepEqual([slot(rows, 64).state, slot(rows, 64).blocking], ['abnormal', false]);
  assert.equal(slot(rows, 65).blocking, undefined);
  assert.equal(rows.find(r => r.slotGroup === 'info')?.blocking, undefined);
  for (const value of [null, '', false, -1, 2 ** 54, 1n << 64n]) assert.equal(unsignedWord(value), undefined);
  assert.equal(unsignedWord('0x8000000000000000'), 1n << 63n);
  const noEnums: MpcDiagnosticSchema = { kind: 'tiered', faults: {}, info: {} };
  const unknown = tieredRows({ error_flags_low: '4' }, noEnums, {});
  assert.equal(slot(unknown, 2).name, 'bit_2（未映射）');
  assert.equal(slot(unknown, 2).blocking, true);
});

test('legacy cycle flags never identify a specific blocker, including an explicit false cycle flag', () => {
  for (const blocking of [true, false, undefined]) {
    const rows = faultRows([{ role: 'control', mode: 'consumed', stale: false,
      data: { debug: { mpc_fault_debug: { has_blocking_fault: blocking, fault_flags_low: '4', fault_flags_high: '0' } } } }], DEFAULT_PROFILE);
    assert.equal(rows.find(isMpcSummary)?.blocking, blocking);
    assert.equal(rows.filter(r => r.slotGroup).length, 95);
    assert.equal(slot(rows, 2).name, 'localization.input.timestamp');
    assert.equal(slot(rows, 2).state, 'abnormal');
    assert(rows.filter(r => r.slotGroup).every(r => r.blocking === undefined));
  }
});

test('an authorized project definition cannot relabel the publisher slot in a historical recording', async () => {
  const blob = await diagnosticFixture(true);
  const project = `syntax="proto2"; package fixture;
    message Diagnostic { enum FaultSlot { ENHANCER_STATUS_CYCLE=36; } optional uint32 extra_field=40; }
    message Debug { optional Diagnostic mpc_diagnostic_debug=6; }
    message Control { optional Debug debug=2; }`;
  const engine = new AnalysisEngine(DEFAULT_PROFILE);
  const info = await engine.open([{ name: 'historical.mcap', size: blob.size, slice: (a, b) => blob.slice(a, b) }], () => {},
    { name: 'project', files: [{ path: 'control.proto', file: new Blob([project]) }] });
  const result = await engine.cycle(info.cycles[0].id);
  assert.equal(slot(result.faults, 36).slotId, 'AEB_INPUT_READY');
  assert.equal(slot(result.faults, 36).blocking, false);
  assert.equal(info.channels[0].schema?.source, 'combined');
});
