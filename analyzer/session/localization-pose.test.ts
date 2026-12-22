import assert from 'node:assert/strict';
import test from 'node:test';
import {localizationPoseFixture} from '../../testing/fixtures/localization-pose';
import {DEFAULT_PROFILE, validateProfile} from '../common/profile';
import {controlAtCursor, nearestFrameIndex} from '../common/timeline-frame';
import {normalizeTabLayout} from '../common/tab-layout';
import {AnalysisEngine} from './engine';

test('timeline sources retain independent frame time, identity and same-file control association', async () => {
  const engine = new AnalysisEngine(structuredClone(DEFAULT_PROFILE));
  const recordings = await Promise.all([localizationPoseFixture(), localizationPoseFixture({onlyLocalization: true, name: 'only.mcap'})]);
  try {
    const data = await engine.open(recordings, () => {});
    assert.deepEqual(data.timelineSources, [
      {role: 'control', count: 3}, {role: 'planning', count: 11}, {role: 'chassis', count: 11}, {role: 'localization', count: 22},
    ]);
    const frames = await engine.timelineFrames('localization');
    assert.deepEqual(frames.slice(0, 4).map(frame => [frame.file, frame.seq, frame.t]),
      [[0, 100, 0], [1, 100, 0], [0, 101, .1], [1, 101, .1]]);
    assert.equal(nearestFrameIndex(frames, 120_000_000_000n), 0);
    assert.equal(nearestFrameIndex(frames, 120_050_000_000n), 1);
    assert.equal(controlAtCursor(data.cycles, frames[2]!, .2)?.seq, 200);
    assert.equal(controlAtCursor(data.cycles, frames[3]!, .2), undefined);
    assert.equal(controlAtCursor(data.cycles, frames.find(frame => frame.file === 0 && frame.seq === 104)!, .2)?.seq, 202);
    assert.equal(controlAtCursor(data.cycles, frames.find(frame => frame.file === 0 && frame.seq === 105)!, .2), undefined);
    const result = await engine.localizationPose(frames[0]!, 'localization', 1);
    assert.equal(result.streams.length, 1);
    const {curves} = result.streams[0]!;
    assert.deepEqual(curves.raw.points.at(-1)!.values, {x: 3, y: 4, z: 1, yaw: 0, pitch: 0, roll: 0});
    assert(Math.abs(curves.chassis.points.at(-1)!.values.x! - 1.969615506) < 1e-9);
    assert(Math.abs(curves.chassis.points.at(-1)!.values.y! - .347296355) < 1e-9);
    assert(Math.abs(curves.localization.points.at(-1)!.values.z! - .25) < 1e-9);
    const vehicle = curves.chassis.points[1]!.step;
    assert(vehicle?.kind === 'chassis');
    assert.equal(vehicle.input.seq, 400);
    assert.equal(vehicle.next.seq, 401);
    assert.deepEqual(vehicle.fields.find(field => field.path === 'bridge_4_left_wheel_angle'),
      {path: 'bridge_4_left_wheel_angle', unit: 'deg', value: 8});
    assert.equal(vehicle.projection?.sample.id, frames[0]!.id);
    assert.equal(vehicle.projection.yaw, 0);
    assert.deepEqual(vehicle.projection.fields, [{path: 'pose.euler_angles.z', unit: 'rad', value: 0}]);
    const other = await engine.localizationPose(frames[1]!, 'localization', 2);
    assert.equal(other.end, 2);
    assert.equal(other.streams[0]!.curves.localization.points.at(-1)!.t, 1);
    assert.equal(other.streams[0]!.curves.chassis.points.length, 0);
  } finally { engine.close(); }
});

test('SimControl heading and quaternion fallbacks retain their separate sources', async () => {
  const engine = new AnalysisEngine(structuredClone(DEFAULT_PROFILE));
  try {
    await engine.open([await localizationPoseFixture({onlyLocalization: true, simulated: true})], () => {});
    const frame = (await engine.timelineFrames('localization'))[0]!;
    const result = await engine.localizationPose(frame, 'localization', 1);
    const stream = result.streams[0]!, {values, evidence} = stream.curves.raw.points[0]!;
    assert.equal(values.yaw, 0);
    assert.equal(evidence?.yaw?.path, 'pose.heading');
    assert.equal(evidence?.pitch?.path, 'pose.orientation (qx, qy, qz, qw)');
    assert.equal(evidence?.roll?.converted, true);
    assert.equal(evidence?.roll?.inputs?.find(input => input.path === 'pose.orientation.qw')?.value, Math.SQRT1_2);
    assert.deepEqual(stream.angularPaths, ['pose.angular_velocity.x', 'pose.angular_velocity.y', 'pose.angular_velocity.z']);
    const step = stream.curves.localization.points[1]!.step;
    assert(step?.kind === 'localization');
    assert.equal(step.omegaFrame, 'map');
    assert.deepEqual(step.fields.at(-1), {path: 'pose.angular_velocity.z', unit: 'rad/s', value: 0});
    assert.equal(step.projection?.sample.seq, 100);
    assert.deepEqual(new Set(step.projection.fields.map(field => field.path)),
      new Set(['pose.heading', 'pose.orientation.qx', 'pose.orientation.qy', 'pose.orientation.qz', 'pose.orientation.qw']));
    assert(stream.curves.localization.points.at(-1)!.values.x! > .99);
  } finally { engine.close(); }
});

test('v1 settings supply the default duration and add the tab at its navigation position', () => {
  const profile = structuredClone(DEFAULT_PROFILE);
  const {localizationPoseDurationSec: _missing, ...defaults} = profile.defaults;
  assert.equal(validateProfile({...profile, defaults}).defaults.localizationPoseDurationSec, 5);
  assert.equal(validateProfile({...profile, defaults: {...defaults, localizationPoseDurationSec: 1.25}}).defaults.localizationPoseDurationSec, 1.25);
  assert.throws(() => validateProfile({...profile, defaults: {...defaults, localizationPoseDurationSec: 0}}));
  const order = ['trajectory', 'localizationPose', 'heading', 'solver'] as const;
  const layout = normalizeTabLayout({tabOrder: ['solver', 'trajectory', 'heading'], startupTab: 'heading'}, order);
  assert.deepEqual(layout, {tabOrder: ['solver', 'trajectory', 'localizationPose', 'heading'], startupTab: 'heading', hiddenTabs: []});
});
