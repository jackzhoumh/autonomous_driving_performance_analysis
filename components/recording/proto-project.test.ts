import assert from 'node:assert/strict';
import test from 'node:test';
import { AnalysisEngine } from '../../analyzer/session/engine';
import { DEFAULT_PROFILE } from '../../analyzer/common/profile';
import { controlProtoPath, projectInput, projectProtos, protoRecording, sharedProtoPath } from '../../testing/fixtures/proto-fixture';

for (const format of ['record', 'mcap'] as const) {
  test(`${format}: recorded fields retain values and compatible additions enter projection, live values and field tree`, async () => {
    const file = await protoRecording(format);
    const profile = structuredClone(DEFAULT_PROFILE);
    profile.bindings.solveTime.path = 'experimental.solve_time';
    const initial = await new AnalysisEngine(profile).open([file], () => {});
    assert.equal(initial.projectProto, undefined);
    assert.equal(initial.cycles[0].solve, 100.1);
    const engine = new AnalysisEngine(profile);
    const info = await engine.open([file], () => {}, projectInput());
    assert.equal(info.projectProto?.files, 5);
    assert.equal(info.projectProto?.issues.length, 0);
    assert.equal(info.cycles.length, 2);
    assert.equal(info.cycles[0].solve, 100.08 + 1 / 10);
    const source = info.channels[0].schema!;
    assert.equal(source.source, 'combined', JSON.stringify(source));
    assert.match(source.notes[0].detail ?? '', /renamed_rate #2/);
    const snapshot = await engine.cycle(info.cycles[0].id);
    assert.equal(snapshot.raw.legacy_rate, 0);
    assert.equal(snapshot.raw.renamed_rate, undefined);
    assert.equal(snapshot.raw.counter, '9007199254740993');
    assert.deepEqual(snapshot.raw.metrics, { active: false, new_rate: .25 });
    assert.equal(snapshot.raw.experimental.signal, 0);
    assert.equal(snapshot.raw.experimental.default_only, undefined);
    assert.equal(snapshot.raw.experimental.trail[0].x_m, 1.5);
    assert.equal(snapshot.raw.experimental.points_by_name.first.x_m, 2);
    assert.equal(snapshot.raw.nested_import.value_int, 12);
    const details = await engine.fields(info.channels[0].id);
    assert(details.fields.includes('experimental.trail[].x_m'));
    assert(details.fields.includes('experimental.points_by_name[key].x_m'));
    assert(details.fields.includes('metrics.new_rate'));
    assert(details.fields.includes('legacy_rate'));
    assert(!details.fields.includes('renamed_rate'));
    assert(!details.fields.includes('previously_reserved'));
    assert.deepEqual(details.sample, snapshot.raw);
  });

  test(`${format}: a uniquely matched project definition reads Protobuf without an embedded descriptor`, async () => {
    const engine = new AnalysisEngine(DEFAULT_PROFILE);
    const info = await engine.open([await protoRecording(format, false)], () => {}, projectInput());
    assert.equal(info.channels[0].schema?.source, 'project');
    assert.equal(info.cycles.length, 2);
    const { raw } = await engine.cycle(info.cycles[1].id);
    assert.equal(raw.renamed_rate, 'project-only');
    assert.equal(raw.experimental.signal, 0);
  });
}

test('empty projects and ambiguous or incomplete definitions use recorded schemas', async () => {
  const file = await protoRecording('mcap');
  const incomplete = Object.fromEntries(Object.entries(projectProtos).filter(([path]) => path !== sharedProtoPath));
  const cases: { files: Record<string, string>; reason?: string }[] = [
    { files: {}, reason: undefined },
    { files: { ...projectProtos, 'other/duplicate_control.proto': projectProtos[controlProtoPath] }, reason: '重复定义' },
    { files: incomplete, reason: '依赖不完整' },
    { files: { [controlProtoPath]: 'syntax = invalid' }, reason: undefined },
  ];
  for (const { files, reason } of cases) {
    const engine = new AnalysisEngine(DEFAULT_PROFILE);
    const info = await engine.open([file], () => {}, projectInput(files));
    assert.notEqual(info.channels[0].schema?.source, 'combined');
    assert.equal(info.cycles.length, 2);
    const { raw } = await engine.cycle(info.cycles[1].id);
    assert.equal(raw.legacy_rate, 0);
    assert.equal(raw.experimental, undefined);
    if (reason) assert(info.channels[0].schema?.notes.some(note => note.key.includes(reason)));
    else assert(info.projectProto?.issues.length);
  }
});

test('a cancelled directory scan stops before reading the recording', async () => {
  const engine = new AnalysisEngine(DEFAULT_PROFILE);
  let reachedRecording = false;
  const file = { name: 'cancel.mcap', size: 0, slice: () => { reachedRecording = true; return new Blob(); } };
  await assert.rejects(engine.open([file], () => {}, projectInput(), () => true), /操作已取消/);
  assert.equal(reachedRecording, false);
});
