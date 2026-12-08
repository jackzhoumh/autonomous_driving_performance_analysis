import assert from 'node:assert/strict';
import test from 'node:test';
import {AnalysisEngine} from '../../../analyzer/session/engine';
import {DEFAULT_PROFILE, validateProfile} from '../../../analyzer/common/profile';
import {obstacle, obstacleFixture, type FixtureOptions} from '../../../testing/fixtures/obstacles';
import {
  alignedFrame,
  defaultInspection as settings,
  inspectionSettings,
  packageSeconds,
  recordingSegments,
} from './model';
import {lineSummary} from './rules';
import {closest, footprint, shape} from './geometry';

async function session(options: FixtureOptions, rest: File[] = []) {
  const engine = new AnalysisEngine(DEFAULT_PROFILE);
  const info = await engine.open([await obstacleFixture(options), ...rest], () => {});
  assert.equal(info.cycles.length, 0);
  return engine.obstacles();
}
const check = (s: Awaited<ReturnType<typeof session>>, params = settings) =>
  s.check(
    params,
    () => {},
    () => false,
  );
test('record, MCAP and same-file schema donor preserve physical frames, raw zero and missing velocity', async () => {
  const options: FixtureOptions = {
    objects: (i) => [{...obstacle(0, i * 0.24), velocity: i === 1 ? {x: 0} : {x: 0, y: 0}}],
  };
  const digests = [];
  for (const format of ['record', 'mcap'] as const) {
    const s = await session({...options, format, missingSchema: true});
    const a = await check(s),
      scene = await s.scene(s.catalog.frames[1]!.id, settings);
    assert.equal(scene.objects[0]!.id, 0);
    assert.equal(scene.objects[0]!.vx, 0);
    assert.equal(scene.objects[0]!.vy, undefined);
    assert.equal(scene.frame.index, 2);
    if (format === 'record') assert.equal(scene.frame.definition, '/near');
    digests.push(a.events.map((e) => [e.rule, e.frame.index, e.ids, e.ordinal]));
  }
  assert.deepEqual(digests[0], digests[1]);
  assert.deepEqual(digests[0], [
    ['velocity', 2, [0], 0],
    ['position', 3, [0], undefined],
  ]);
});
test('record and MCAP scenes use current chassis gear with inclusive recorded-time and age limits', async () => {
  const samples = [
    [{gear: 3, offset: 0.003}],
    [{gear: 4, offset: 0.001}],
    [{gear: 1, offset: 0.001}],
    [],
    [],
    [],
    [{gear: 2}],
    [{gear: 3}, {gear: 1}],
    [{gear: 3}, {gear: 3}],
    [{gear: 0}],
    [{gear: 3}, {offset: 0.001}],
    [{gear: 5}],
  ];
  for (const format of ['record', 'mcap'] as const) {
    const s = await session({format, count: samples.length, chassis: (i) => samples[i]!});
    const scenes = await Promise.all(s.catalog.frames.map((frame) => s.scene(frame.id, settings)));
    assert.deepEqual(scenes.map((scene) => scene.travel?.direction), [
      undefined, 'forward', 'reverse', 'reverse', 'reverse', undefined,
      undefined, undefined, 'forward', undefined, undefined, undefined,
    ]);
    assert.equal(scenes[1]!.travel!.gear, 'GEAR_LOW');
    assert.equal(scenes[1]!.travel!.source.ns, scenes[1]!.frame.ns);
    assert.equal(scenes[8]!.travel!.gear, 'GEAR_DRIVE');
    assert.equal(scenes[8]!.travel!.source.topic, '/century/canbus/chassis');
  }
});
test('strict displacement, inclusive wraparound heading, actual object clearance and path continuity', async () => {
  const s = await session({
    count: 4,
    objects: (i) => [
      obstacle(1, [0, 0.2, 0.401, 0.602][i]!, 0, ((i === 0 ? 179 : -179) * Math.PI) / 180),
      obstacle(2, 2.5, 0.1),
    ],
    prediction: (i) =>
      i === 0
        ? [
            {
              perception_obstacle: {id: 1},
              trajectory: [
                {trajectory_point: [{path_point: {x: 0, y: 0}}, {path_point: {x: 1, y: 0}}]},
              ],
            },
          ]
        : [],
  });
  const a = await check(s);
  assert.deepEqual(
    a.events.filter((e) => e.rule === 'position').map((e) => e.frame.index),
    [3, 4],
  );
  assert.equal(a.events.filter((e) => e.rule === 'heading').length, 1);
  assert.equal(a.events.filter((e) => e.rule === 'conflict').length, 4);
  assert.equal(a.events.filter((e) => e.rule === 'prediction').length, 5);
  assert.equal(
    lineSummary(
      [
        [
          [0, 0],
          [NaN, 0],
          [1, 0],
        ],
        [
          [0, 0],
          [0, 0],
        ],
      ],
      settings,
    ).hasLine,
    false,
  );
  const first = shape([
    [0, 0],
    [2, 0],
    [2, 2],
    [0, 2],
  ]);
  assert.equal(
    closest(
      first,
      shape([
        [0.5, 0.5],
        [1, 0.5],
        [1, 1],
      ]),
    ).distance,
    0,
  );
  assert.equal(
    footprint({
      ...obstacle(1, 0),
      ordinal: 0,
      poly: [
        [0, 0],
        [1, 0],
        [2, 0],
      ],
      x: 0,
      y: 0,
    }).source,
    '有向矩形',
  );
});
test('late and disappearing objects retain trigger, prior absence and confirmation frames', async () => {
  const s = await session({
    count: 13,
    objects: (i) =>
      i === 0 || i === 12 ? [] : i === 2 ? [obstacle(1, 5), obstacle(2, 8)] : [obstacle(1, 5)],
  });
  const a = await check(s),
    late = a.events.find((e) => e.rule === 'late')!,
    gone = a.events.filter((e) => e.rule === 'disappearance');
  assert.equal(late.frame.index, 2);
  assert.deepEqual(
    late.evidence.map((x) => x.frame.index),
    [1, 2, 11],
  );
  assert.deepEqual(
    gone.map((e) => e.frame.index),
    [4, 13],
  );
  assert(gone[0]!.evidence.some((x) => x.role === '出现前缺失帧'));
  const boundary = await session({count: 3, objects: (i) => (i === 1 ? [obstacle(2, 30)] : [])});
  assert.equal((await check(boundary)).events.length, 0);
});
test('unknown prediction, missing localization, conflicting donors and duplicate identity retain coverage', async () => {
  for (const options of [
    {duplicatePrediction: true},
    {predictionStatus: 2},
    {skipPose: true},
    {missingSchema: true, conflictSchema: true},
  ]) {
    const s = await session({...options, objects: () => [obstacle(1, 2, 0.5)]}),
      a = await check(s);
    assert.equal(a.events.filter((e) => e.rule === 'prediction').length, 0);
    assert(a.coverage.length > 0);
    if (options.skipPose) {
      assert.equal(a.stats.paired, 3);
      assert.equal(a.stats.checked, 0);
      assert.equal((await s.scene(s.catalog.frames[0]!.id, settings)).objects[0]!.inside, undefined);
    }
  }
  const duplicate = await session({objects: () => [obstacle(0, 1), obstacle(0, 2)]});
  assert((await check(duplicate)).coverage.some((c) => c.reason.key === '同帧重复障碍物 ID'));
});
test('continuity uses source identity, grouping, wraparound and explicit file gaps', async () => {
  const a = await obstacleFixture({
    format: 'mcap',
    name: 'a.mcap',
    count: 1,
    sequence: [4294967295],
    objects: () => [obstacle(1, 1)],
    chassis: () => [{gear: 1}],
  });
  const b = await obstacleFixture({
    format: 'mcap',
    name: 'b.mcap',
    start: 100.1,
    count: 1,
    sequence: [0],
    objects: () => [obstacle(1, 1.3)],
  });
  const engine = new AnalysisEngine(DEFAULT_PROFILE);
  await engine.open([b, a], () => {});
  const s = engine.obstacles();
  assert.equal((await check(s)).events[0]?.rule, 'position');
  assert.equal((await check(s, {...settings, join: false})).events.length, 0);
  const later = s.catalog.frames.find((frame) => frame.file === 'b.mcap')!;
  assert.equal((await s.scene(later.id, settings)).travel?.source.file, 'a.mcap');
  assert.equal((await s.scene(later.id, {...settings, join: false})).travel, undefined);
  const profile = structuredClone(DEFAULT_PROFILE);
  profile.sources.chassis!.maxAge = 0.09;
  const {next} = await engine.prepareConfiguration(profile, () => {}, () => false);
  assert.equal((await next.obstacles().scene(later.id, settings)).travel, undefined);
  const spans = s.catalog.files;
  assert.equal(recordingSegments([{...spans[0]!, group: 'x'}, spans[1]!], settings).length, 2);
  assert.equal(
    recordingSegments([{...spans[0]!, beginNs: spans[1]!.beginNs}, spans[1]!], settings).length,
    2,
  );
  assert.equal(
    packageSeconds({ns: '1796016233349483565', beginNs: '1796016233349483560'}),
    '0.000000005',
  );
  const first = s.catalog.frames[0]!,
    cycle = {id: 'control', index: 0, file: first.fileId, t: 0, logNs: first.ns, solve: first.t};
  assert.equal(alignedFrame(s.catalog, settings, cycle, 'sample').frame?.id, first.id);
  assert.equal(
    alignedFrame(
      {...s.catalog, frames: [first, {...first, id: 'duplicate'}]},
      settings,
      cycle,
      'sample',
    ).ambiguous,
    true,
  );
  await assert.rejects(
    s.check(
      settings,
      () => {},
      () => true,
    ),
  );
});
test('mixed invalid file, settings boundaries and an empty main perception frame', async () => {
  const s = await session({objects: () => []}, [new File(['broken'], 'bad.mcap')]);
  const a = await check(s);
  assert.equal(a.stats.checked, 3);
  assert.equal(a.events.length, 0);
  assert(a.coverage.some((c) => c.file === 'bad.mcap'));
  assert.throws(() => inspectionSettings({linePoints: 1}));
  assert.throws(() => inspectionSettings({enabled: {velocity: 0}}));
  assert.equal(inspectionSettings({staticJump: 0, enabled: {velocity: false}}).staticJump, 0);
});

test('moving and stationary equality thresholds are evaluated on the current observation', async () => {
  for (const [distance, speed, expected] of [
    [0.1999, 0, 0],
    [0.2, 0, 0],
    [0.2001, 0, 1],
    [1.999, 0.1, 0],
    [2, 0.1, 0],
    [2.001, 0.1, 1],
  ]) {
    const s = await session({count: 2, objects: (i) => [obstacle(4, i * distance, i ? speed : 0)]});
    assert.equal((await check(s)).events.filter((e) => e.rule === 'position').length, expected);
  }
  for (const [edgeDistance, expected] of [
    [0.4999, 1],
    [0.5, 1],
    [0.5001, 0],
  ]) {
    const s = await session({
      count: 1,
      objects: () => [obstacle(1, 0), obstacle(2, 2 + edgeDistance, 0.1)],
    });
    assert.equal((await check(s)).events.filter((e) => e.rule === 'conflict').length, expected);
  }
});

test('late detection needs the full run and a near edge, and contour contact includes the boundary', async () => {
  for (const [count, gap, expected] of [
    [10, 20, 0],
    [11, 20, 1],
    [11, 20.0001, 0],
  ]) {
    const s = await session({count, objects: (i) => (i ? [obstacle(5, 7.5 + 1 + gap)] : [])});
    assert.equal((await check(s)).events.filter((e) => e.rule === 'late').length, expected);
  }
  const s = await session({count: 1, objects: () => [obstacle(1, 31), obstacle(2, 31.001)]});
  const scene = await s.scene(s.catalog.frames[0]!.id, settings);
  assert.deepEqual(
    scene.objects.map((o) => o.inside),
    [true, false],
  );
});
test('superseded inspection stops between batches and cached input supports a new trial', async () => {
  const s = await session({count: 80});
  let cancelled = false;
  await assert.rejects(
    s.check(
      settings,
      (n) => {
        if (n > 0.2) cancelled = true;
      },
      () => cancelled,
    ),
    /取消/,
  );
  const result = await check(s);
  assert.equal(result.stats.frames, 80);
  const moved = await s.scene(s.catalog.frames[0]!.id, {...settings, egoOffsetX: 1, egoOffsetY: -2});
  assert.deepEqual([moved.ego?.x, moved.ego?.y], [1, -2]);
});

test('legacy v1 profiles add the new defaults and retain custom sources and explicit zero', () => {
  const source = structuredClone(DEFAULT_PROFILE);
  delete source.sources.perception;
  delete source.sources.prediction;
  delete source.obstacleInspection;
  source.sources.localization!.topics = ['/my-pose'];
  const migrated = validateProfile(source);
  assert.deepEqual(migrated.sources.localization!.topics, ['/my-pose']);
  assert.equal(migrated.sources.perception!.topics[0], '/century/perception/obstacles');
  assert.deepEqual(migrated.obstacleInspection, settings);
  const custom = {
    ...migrated,
    obstacleInspection: {...settings, staticJump: 0, enabled: {...settings.enabled, velocity: false}},
  };
  assert.deepEqual(
    validateProfile(JSON.parse(JSON.stringify(custom))).obstacleInspection,
    custom.obstacleInspection,
  );
});
