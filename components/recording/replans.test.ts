import assert from 'node:assert/strict';
import test from 'node:test';
import { AnalysisEngine } from '../../analyzer/session/engine';
import { recordedAebLevel, recordedReplan, timelineRuns } from './replans';
import type { IndexedMessage } from '../contracts/types';
import { DEFAULT_PROFILE, validateProfile } from '../../analyzer/common/profile';
import { replanFixture } from '../../testing/fixtures/replans';

test('replan runs respect physical stream boundaries, timestamp ties, gaps, unreadable and missing flags', () => {
  const frame = (id: number, seq: number | undefined, t: number, flag: unknown, file = 0, channel = 'p'): IndexedMessage =>
    ({ id: String(id), seq, file, channel, time: BigInt(t), entry: id, chunk: 0, role: 'planning', planningReplan: recordedReplan(flag) });
  const rows = [frame(0, 0, 0, true), frame(1, 6, 1, true, 1), frame(2, 0, 2, true, 0, 'q'),
    frame(3, 1, 3, true), frame(4, 2, 3, true), frame(5, 3, 4, 'true'), frame(6, 4, 5, true),
    frame(7, 5, 6, undefined), frame(8, 6, 7, true), frame(9, 8, 8, true), frame(10, undefined, 9, true),
    frame(11, 10, 10, false)];
  assert.deepEqual(timelineRuns('planning', rows.filter(f => f.entry !== 7), rows).endpoints.map(e => [e.messageId, e.kind]),
    [['0','start'],['1','single'],['2','single'],['3','end'],['4','single'],['6','single'],['8','single'],['9','start'],['10','end']]);
  assert.equal(recordedReplan(1), undefined);
  assert.equal(recordedReplan(false), false);
});

test('timeline destinations prefer actual consumption, retain orphans, and follow configuration', async () => {
  const profile = structuredClone(DEFAULT_PROFILE);
  delete profile.bindings.planningReplan;
  const engine = new AnalysisEngine(validateProfile(profile));
  const file = replanFixture(), info = await engine.open([file], () => {});
  assert.deepEqual(info.replans.map(e => [e.seq, e.kind, e.target && info.cycles[e.target.index].seq, e.target?.mode]),
    [[20,'start',2,'consumed'],[22,'end',4,'consumed'],[25,'single',undefined,undefined],[27,'single',8,'time']]);
  const values = [];
  for (const c of info.cycles) values.push((await engine.cycleView(c.id)).planningReplan);
  assert.deepEqual(values, [true,true,true,true,true,false,undefined,true,undefined]);
  const changed = structuredClone(engine.profile);
  changed.sources.planning!.maxAge = 0;
  const aged = await engine.prepareConfiguration(changed, () => {}, () => false);
  assert.equal(aged.data.replans.at(-1)?.target, undefined);
  assert.equal(info.replans.at(-1)?.target?.mode, 'time');
  changed.bindings.planningReplan!.path = 'need_diagonal';
  const mapped = await engine.prepareConfiguration(changed, () => {}, () => false);
  assert.deepEqual(mapped.data.replans.map(e => e.seq), [23]);
  changed.bindings.planningReplan!.path = 'header.sequence_num';
  const invalid = await engine.prepareConfiguration(changed, () => {}, () => false);
  assert.deepEqual(invalid.data.replans, []);
  assert.equal((await invalid.next.cycleView(info.cycles[0].id)).planningReplan, undefined);
  const multi = await engine.open([file, file], () => {});
  assert.equal(multi.replans.length, 8);
  for (const e of multi.replans) if (e.target) assert.equal(multi.cycles[e.target.index].file, e.file);
  const planOnly = await engine.open([replanFixture({ only: 'planning' })], () => {});
  assert.equal(planOnly.cycles.length, 0);
  assert.equal(planOnly.replans.length, 4);
  assert(planOnly.replans.every(e => !e.target));
  engine.close();
});

test('AEB uses the recorded result level and the associated physical frame throughout each event', async () => {
  for (const value of [false, true, null, undefined, 0, 4, 1.5, '1', 'WARNING_LEVEL_NONE', 'OTHER']) assert.equal(recordedAebLevel(value), undefined);
  assert.deepEqual([1, 2, 3, 'WARNING_LEVEL_HIGH'].map(recordedAebLevel), ['LOW','MEDIUM','HIGH','HIGH']);
  const old = structuredClone(DEFAULT_PROFILE);
  delete old.sources.aeb; delete old.bindings.aebWarningLevel; delete old.bindings.consumedAeb;
  const engine = new AnalysisEngine(validateProfile(old)), file = replanFixture();
  const info = await engine.open([file], () => {});
  const { endpoints, byCycle } = info.timelineEvents.aeb;
  assert.deepEqual(endpoints.map(e => [e.seq, e.segment, e.kind, e.previousLevel, e.level, e.target && info.cycles[e.target.index].seq, e.target?.mode]), [
    [100,1,'start',undefined,'LOW',2,'consumed'], [101,1,'middle','LOW','HIGH',3,'consumed'], [102,1,'end','HIGH','LOW',4,'consumed'],
    [105,2,'single',undefined,'MEDIUM',undefined,undefined], [107,3,'single',undefined,'HIGH',8,'time'],
  ]);
  assert.deepEqual(info.cycles.map(c => byCycle[c.index]?.position), ['start','start','middle','end','end',undefined,undefined,'single',undefined]);
  assert.deepEqual([byCycle[2].previousLevel, byCycle[2].messageId], ['LOW', endpoints[1].messageId]);
  assert.deepEqual(byCycle[4], byCycle[3]);
  assert.equal(byCycle[4].messageId, endpoints[2].messageId);
  assert.equal(info.timelineEvents.planning.byCycle[2].position, 'middle');
  assert.equal(info.timelineEvents.planning.byCycle[4].position, 'end');
  const changed = structuredClone(engine.profile);
  changed.sources.aeb!.maxAge = 0;
  const aged = await engine.prepareConfiguration(changed, () => {}, () => false);
  assert.deepEqual(Object.keys(aged.data.timelineEvents.aeb.byCycle), ['1','2','3','4']);
  assert.equal(aged.data.timelineEvents.planning, info.timelineEvents.planning);
  assert.equal(byCycle[7].segment, 3);
  changed.bindings.aebWarningLevel!.path = 'alternate_level';
  const mapped = await engine.prepareConfiguration(changed, () => {}, () => false);
  assert.deepEqual(mapped.data.timelineEvents.aeb.endpoints.map(e => [e.seq, e.level]), [[103,'MEDIUM']]);
  changed.bindings.consumedAeb!.path = 'debug.input_debug.trajectory_header';
  const unmatched = await engine.prepareConfiguration(changed, () => {}, () => false);
  assert.equal(unmatched.data.timelineEvents.aeb.endpoints[0].target, undefined);
  assert.deepEqual(unmatched.data.timelineEvents.aeb.byCycle, {});
  changed.sources.aeb!.type = 'different.Result';
  const wrongType = await engine.prepareConfiguration(changed, () => {}, () => false);
  assert.equal(wrongType.data.timelineEvents.aeb.endpoints.length, 0);
  const both = await engine.open([file, file], () => {});
  assert.equal(both.timelineEvents.aeb.endpoints.length, 10);
  for (const e of both.timelineEvents.aeb.endpoints) if (e.target) assert.equal(both.cycles[e.target.index].file, e.file);
  const only = await engine.open([replanFixture({ only: 'aeb' })], () => {});
  assert.deepEqual([only.cycles.length, only.replans.length, only.timelineEvents.aeb.endpoints.length], [0,0,5]);
  assert(only.timelineEvents.aeb.endpoints.every(e => !e.target));
});

test('every AEB level change uses its new frame exactly once within the same continuous run', () => {
  const values = [1,3,3,1,2,1,3,2,0,3,undefined,1,9,3];
  const frames: IndexedMessage[] = values.map((level, i) => ({ file: 0, channel: 'a', chunk: 0, entry: i,
    id: String(i), time: BigInt(i), seq: i, role: 'aeb', aebLevel: recordedAebLevel(level) }));
  // Dropped sequence numbers also split two adjacent active records.
  frames.push({ ...frames.at(-1)!, id:'gap', time:14n, seq:15, entry:14, aebLevel:'LOW' });
  const { moments, endpoints } = timelineRuns('aeb', frames, frames);
  assert.deepEqual(endpoints.filter(e => e.previousLevel).map(e => [e.seq, e.previousLevel, e.level, e.kind, e.segment]), [
    [1,'LOW','HIGH','middle',1], [3,'HIGH','LOW','middle',1], [4,'LOW','MEDIUM','middle',1],
    [5,'MEDIUM','LOW','middle',1], [6,'LOW','HIGH','middle',1], [7,'HIGH','MEDIUM','end',1],
  ]);
  assert.deepEqual(endpoints.map(e => e.seq), [0,1,3,4,5,6,7,9,11,13,15]);
  assert.equal(moments.get('2')?.previousLevel, undefined);
  assert.equal(moments.get('6')?.messageId, '6');
});

test('a physical AEB timestamp rollback breaks consecutive active source frames', () => {
  const physical: IndexedMessage[] = [10, 30, 20].map((ms, i) => ({ file: 0, channel: 'a', chunk: 0, entry: i, id: String(i),
    time: BigInt(ms), seq: i, role: 'aeb', aebLevel: 'LOW' }));
  const chronological = [physical[0], physical[2], physical[1]];
  const { endpoints } = timelineRuns('aeb', chronological, physical);
  assert.deepEqual(endpoints.map(e => [e.seq, e.kind, e.segment]), [[0,'start',1],[2,'single',2],[1,'end',1]]);
});
