import assert from 'node:assert/strict';
import test from 'node:test';
import { faultHistoryFixture } from '../../testing/fixtures/fault-history';
import { upgradeFixture } from '../../testing/fixtures/upgrade-fixture';
import { convertRecordings } from '../../components/conversion/convert';
import { controlBlockingId } from '../../components/analysis/faults/fault-history';
import { DEFAULT_PROFILE } from '../common/profile';
import { AnalysisEngine } from './engine';

const noProgress = () => {};
const running = () => false;

test('fault and blocking histories use independent transitions and nanosecond intervals', async () => {
  const engine = new AnalysisEngine(DEFAULT_PROFILE);
  const info = await engine.open([await faultHistoryFixture({ implicitPresence: true })], noProgress);
  const summary = await engine.faultHistorySummary(noProgress, running);
  const gear = summary.items.find(item => item.row.slotId === 'CHASSIS_INPUT_GEAR')!;
  const control = summary.items.find(item => item.id === controlBlockingId)!;
  assert.equal(summary.unreadable, 1);
  assert.deepEqual(gear.counts.fault, { runs: 3, active: 7, clear: 4, unknown: 3 });
  const { firstConflict: gearConflict, ...gearCounts } = gear.counts.blocking;
  assert.deepEqual(gearCounts, { runs: 4, active: 5, clear: 6, unknown: 3, durationNs: '40000000', conflicts: 1 });
  assert.equal(gearConflict?.frame.seq, 11);
  assert.equal(gearConflict?.evidence.conflict?.path, 'debug.mpc_diagnostic_debug.warning_flags_low');
  const { firstConflict: controlConflict, ...controlCounts } = control.counts.blocking;
  assert.deepEqual(controlCounts, { runs: 3, active: 7, clear: 4, unknown: 3, durationNs: '80000000', conflicts: 1 });
  assert.equal(controlConflict?.frame.seq, 12);
  assert.equal(info.cycles.find(frame => frame.seq === 12)?.hasBlockingFault, undefined);
  const blockers = info.cycles.filter(frame => frame.hasBlockingFault);
  assert.equal(blockers.length, controlCounts.active);
  const times = engine.faultHistoryEvents({ id: gear.id, mode: 'blocking', offset: 0 }).events;
  assert.deepEqual(times.map(event => [event.start.frame.seq, event.release?.frame.seq, event.frames, event.durationNs, event.gap]),
    [[3, 7, 2, '20000000', true], [8, 9, 1, '20000000', false], [12, 14, 1, '0', true], [15, undefined, 1, '0', false]]);
  assert.equal(times[0]!.start.frame.logNs, String(BigInt(info.originNs) + 40000000n));
  assert.equal(times[0]!.release?.frame.id, info.cycles.find(frame => frame.seq === 7)?.id);
  assert.equal(engine.faultHistoryEvents({ id: gear.id, mode: 'blocking', offset: 0,
    seek: { logNs: times[1]!.start.frame.logNs, direction: -1 } }).target, 1);
  engine.close();
});

test('source snapshots, code changes and logs preserve original occurrences', async () => {
  const engine = new AnalysisEngine(DEFAULT_PROFILE);
  const file = await faultHistoryFixture({ control: false });
  const info = await engine.open([file, new File([file], 'second.record.00001')], noProgress);
  assert.equal(info.cycles.length, 0);
  const summary = await engine.faultHistorySummary(noProgress, running);
  const monitor = summary.items.find(item => item.code === 'M42')!;
  assert.deepEqual(monitor.counts.fault, { runs: 4, active: 10, clear: 2, unknown: 2 });
  assert.deepEqual(monitor.files[1]!.counts.fault, { runs: 2, active: 5, clear: 1, unknown: 1 });
  const occurrences = engine.faultHistoryEvents({ id: monitor.id, mode: 'fault', offset: 0, file: 1 }).events;
  assert.deepEqual(occurrences.map(event => [event.start.frame.seq, event.frames, event.gap, event.alreadyActive]),
    [[1, 4, true, true], [7, 1, false, false]]);
  const sourceFrames = await engine.timelineFrames('monitor');
  assert(sourceFrames.some(frame => frame.id === occurrences[0]!.start.frame.id));
  const code = summary.items.find(item => item.code === '11')!;
  assert.deepEqual(code.files[0]!.counts.fault, { runs: 1, active: 1, clear: 3, unknown: 0 });
  const log = summary.items.find(item => item.kind === 'log')!;
  assert.equal(log.counts.logs, 6);
  const logs = engine.faultHistoryEvents({ id: log.id, mode: 'log', offset: 0, file: 0 }).events;
  assert.deepEqual(logs.map(event => event.start.evidence.path), ['item.0.msg', 'item.1.msg', 'item.0.msg']);
  assert.equal(logs[0]!.start.frame.id, logs[1]!.start.frame.id);
  assert.notEqual(logs[1]!.start.frame.id, logs[2]!.start.frame.id);
  assert.equal(logs[1]!.start.frame.logNs, logs[2]!.start.frame.logNs);
  engine.close();
});

test('a cancelled scan can be retried and legacy flags leave individual blocking unknown', async () => {
  const engine = new AnalysisEngine(DEFAULT_PROFILE);
  const raw = await upgradeFixture();
  await engine.open([new File([raw], 'legacy.mcap')], noProgress);
  await assert.rejects(engine.faultHistorySummary(noProgress, () => true), /全包统计已取消/);
  assert.throws(() => engine.faultHistoryEvents({ id: controlBlockingId, mode: 'blocking', offset: 0 }), /请先完成全包统计/);
  const summary = await engine.faultHistorySummary(noProgress, running);
  const overall = summary.items.find(item => item.id === controlBlockingId)!;
  const slot = summary.items.find(item => item.row.slotGroup === 'fault' && item.counts.fault.active === 4)!;
  assert.equal(overall.counts.blocking.clear, 4);
  assert.equal(slot.counts.blocking.unknown, 4);
  assert.equal(slot.counts.blocking.clear, 0);
  const between = summary.items.find(item => item.code === 'BETWEEN')!;
  assert.equal(between.counts.fault.runs, 1);
  assert.equal(engine.faultHistoryEvents({ id: between.id, mode: 'fault', offset: 0 }).events[0]?.start.frame.t, 0.02);
  engine.close();
});

test('equivalent MCAP and Cyber record payloads yield the same histories', async () => {
  const input = await faultHistoryFixture({ corrupt: false });
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  let offset = 0n, name = '';
  const converted = await convertRecordings([{ file: input, path: input.name, format: 'MCAP', kind: 'file' }],
    { mode: 'record', topics: [], start: '', end: '', timeUnit: 'ns', requireIndex: false, strictSchema: false, deduplicate: false },
    path => {
      name = path;
      return {
        position: () => offset,
        async write(bytes) { offset += BigInt(bytes.length); chunks.push(new Uint8Array(bytes)); },
        async replaceHeader(bytes) { chunks[0] = new Uint8Array(bytes); },
      };
    }, noProgress, running);
  assert.equal(converted.written, 27);
  const records = await Promise.all([input, new File(chunks, name)].map(async file => {
    const engine = new AnalysisEngine(DEFAULT_PROFILE);
    await engine.open([file], noProgress);
    const summary = await engine.faultHistorySummary(noProgress, running);
    const ids = [controlBlockingId, summary.items.find(item => item.row.slotId === 'CHASSIS_INPUT_GEAR')!.id];
    const events = ids.map(id => engine.faultHistoryEvents({ id, mode: 'blocking', offset: 0 }).events.map(event =>
      [event.start.frame.logNs, event.release?.frame.logNs, event.frames, event.durationNs, event.gap]));
    engine.close();
    return events;
  }));
  assert.deepEqual(records[0], records[1]);
});
