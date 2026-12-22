import assert from 'node:assert/strict';
import test from 'node:test';
import {buildPoseCurves, poseAttitude, poseEuler, type ChassisPoseFrame, type LocalizationPoseFrame, type PoseValues} from './pose';

const geometry = {frontLength: 4.65, rearLength: 4.65, localizationGap: 1, chassisGap: 1};
const origin = {x: 0, y: 0, z: 1, yaw: 0, pitch: 0, roll: 0};
const sampleTimes = [0, .25, 1];
function odometry(values: PoseValues = origin, yawRate = 0, times = sampleTimes): LocalizationPoseFrame[] {
  return times.map((time, i) => ({id: String(i), t: time, clock: time, clockPath: 'measurement_time', partition: 0,
    pose: {t: time, values}, attitude: poseAttitude(values), velocity: [2, 0, .5], omega: [0, 0, yawRate],
    velocityFrame: 'ego', omegaFrame: 'ego', omegaPaths: []}));
}
function chassis(front = 0, rear = 0, speed = 2, times = sampleTimes): ChassisPoseFrame[] {
  return times.map((time, i) => ({id: 'c' + i, t: time, clock: time, clockPath: 'header.timestamp_sec', partition: 0, speed, front, rear}));
}
function updateRecordedPose(frame: LocalizationPoseFrame, values: PoseValues) {
  frame.pose.values = {...frame.pose.values, ...values};
  frame.attitude = poseAttitude(frame.pose.values);
}
const near = (actual: number | undefined, expected: number, tolerance = 1e-12) => {
  assert(actual !== undefined && Math.abs(actual - expected) <= tolerance, `${actual} should equal ${expected}`);
};

test('independent vehicle-center 4WS carries straight, reverse, crab and turning motion', () => {
  const angle = Math.PI / 18;
  const straight = buildPoseCurves(odometry(), chassis(), 0, 1, '0', geometry).curves;
  assert.deepEqual(straight.chassis.points.at(-1)!.values, {x: 2, y: 0, yaw: 0});
  assert.deepEqual(straight.localization.points.at(-1)!.values, {...origin, x: 2, z: 1.5});
  const crab = buildPoseCurves(odometry(), chassis(angle, angle), 0, 1, '0', geometry).curves.chassis.points.at(-1)!.values;
  near(crab.x, 2 * Math.cos(angle)); near(crab.y, 2 * Math.sin(angle)); near(crab.yaw, 0);
  const yaw = 4 * Math.tan(angle) / 9.3;
  const turn = (speed: number) => {
    const localization = odometry();
    for (const frame of localization) updateRecordedPose(frame, {yaw: Math.sign(speed) * yaw * frame.t});
    return buildPoseCurves(localization, chassis(angle, -angle, speed), 0, 1, '0', geometry).curves.chassis.points.at(-1)!.values;
  };
  const forward = turn(2), reverse = turn(-2);
  near(forward.yaw, yaw); near(reverse.yaw, -yaw);
  near(forward.x, 2 * Math.sin(yaw) / yaw); near(reverse.x, -forward.x!);
  near(forward.y, 2 * (1 - Math.cos(yaw)) / yaw); near(reverse.y, forward.y!);
});

test('localization integrates a body-frame rotation and projects vertical velocity into map Z', () => {
  const frames = odometry(origin, .3);
  const output = buildPoseCurves(frames, [], 0, 1, '0', geometry).curves;
  near(output.localization.points.at(-1)!.values.yaw, .3);
  near(output.localization.points.at(-1)!.values.z, 1.5);
  assert.equal(output.chassis.stops[0]?.reason, 'chassis');
  // For a tilted body, a forward vector alone contributes to map vertical velocity.
  const tilted = odometry({...origin, pitch: Math.PI / 6});
  for (const frame of tilted) frame.velocity = [2, 0, 0];
  near(buildPoseCurves(tilted, [], 0, 1, '0', geometry).curves.localization.points.at(-1)!.values.z, 0);
  const rotating = odometry();
  for (const frame of rotating) frame.omega = [.1, -.2, .3];
  const moved = buildPoseCurves(rotating, [], 0, 1, '0', geometry).curves.localization.points.at(-1)!.values;
  const length = Math.hypot(.1, -.2, .3), scale = Math.sin(length / 2) / length;
  const expected = poseEuler([.1 * scale, -.2 * scale, .3 * scale, Math.cos(length / 2)]);
  near(moved.roll, expected.roll!); near(moved.pitch, expected.pitch!); near(moved.yaw, expected.yaw!);
});

test('recorded heading controls only displacement while motion inputs update at each segment start', () => {
  const times = [0, 1, 2];
  const localization = odometry(origin, 0, times);
  const vehicle = chassis(0, 0, 0, times);
  for (const [i, speed] of [1, 3, 5].entries()) {
    const frame = localization[i]!;
    updateRecordedPose(frame, {x: 100 * i, yaw: i ? Math.PI / 2 : 0});
    frame.velocity = [speed, 0, 0];
    vehicle[i]!.speed = speed;
  }
  const {curves} = buildPoseCurves(localization, vehicle, 0, 2, '0', geometry);
  assert.deepEqual(curves.raw.points.map(point => point.values.x), [0, 100, 200]);
  for (const branch of [curves.chassis, curves.localization]) {
    const [, first, last] = branch.points;
    near(first?.values.x, 1);
    near(first?.values.y, 0);
    near(last?.values.x, 1);
    near(last?.values.y, 3);
    near(last?.values.yaw, 0);
    assert.equal(last?.step?.startValues.x, 1);
    assert.equal(last?.step?.startValues.yaw, 0);
    assert.equal(last?.step?.projection?.sample.id, '1');
  }
});

test('body-frame displacement uses the recorded attitude advanced by half a step', () => {
  const localization = odometry(origin, 0, [0, 1, 2]);
  for (const frame of localization) frame.velocity = [1, 0, 0];
  updateRecordedPose(localization[1]!, {yaw: Math.PI / 2});
  localization[1]!.omega = [0, 0, Math.PI / 2];
  const last = buildPoseCurves(localization, [], 0, 2, '0', geometry).curves.localization.points.at(-1)!;
  near(last.values.x, 1 - Math.SQRT1_2);
  near(last.values.y, Math.SQRT1_2);
  near(last.values.yaw, Math.PI / 2);
  const step = last.step;
  assert(step?.kind === 'localization' && step.midpoint);
  assert.deepEqual(step.projection?.attitude, localization[1]!.attitude);
  near(poseEuler(step.midpoint).yaw, 3 * Math.PI / 4);
});

test('chassis orientation aligns to the clipped step start and expires on the recording clock', () => {
  const localization = odometry(origin, 0, [0, .25, .5, 1.5]);
  updateRecordedPose(localization[1]!, {yaw: Math.PI / 2});
  const vehicle = chassis(0, 0, 2, [0, .5, .75, 1, 1.25, 1.5]);
  const {curves} = buildPoseCurves(localization, vehicle, .375, 1.375, 'other', {...geometry, localizationGap: .25});
  const branch = curves.chassis;
  const first = branch.points[1]!;
  assert.deepEqual([first.step?.input.t, first.step?.start, first.step?.projection?.sample.t], [0, .375, .25]);
  near(first.values.x, 0);
  near(first.values.y, .25);
  const lastPosition = branch.points[3]!;
  assert.equal(lastPosition.step?.projection?.sample.t, .5);
  near(lastPosition.values.x, 1);
  near(lastPosition.values.y, .25);
  assert.deepEqual(branch.stops, [{reason: 'projectionStale', t: 1, axes: ['x', 'y']}]);
  assert.deepEqual(Object.keys(branch.points.at(-1)!.values), ['yaw']);
  near(branch.points.at(-1)?.values.yaw, Math.PI / 4);
  assert.equal(branch.points.at(-1)?.t, 1.375);
});

test('missing recorded attitude stops dependent positions while yaw and map velocity remain usable', () => {
  const times = [0, .25, .5, 1];
  const localization = odometry(origin, .3, times);
  updateRecordedPose(localization[1]!, {yaw: undefined});
  const steeringAngle = Math.PI / 18;
  const vehicle = chassis(steeringAngle, -steeringAngle, 2, times);
  const {curves} = buildPoseCurves(localization, vehicle, 0, 1, '0', geometry);
  assert.deepEqual(curves.localization.stops, [{reason: 'projectionAttitude', t: .25, axes: ['x', 'y', 'z']}]);
  assert.deepEqual(curves.chassis.stops, [{reason: 'projectionAttitude', t: .25, axes: ['x', 'y']}]);
  assert.deepEqual(Object.keys(curves.localization.points.at(-1)!.values), ['yaw', 'pitch', 'roll']);
  near(curves.localization.points.at(-1)?.values.yaw, .3);
  assert.equal(curves.chassis.points.at(-1)?.values.x, undefined);
  near(curves.chassis.points.at(-1)?.values.yaw, 4 * Math.tan(steeringAngle) / 9.3);

  for (const frame of localization) frame.velocityFrame = 'map';
  const map = buildPoseCurves(localization, [], 0, 1, '0', geometry).curves.localization;
  assert.deepEqual(map.stops, []);
  assert.equal(map.points.at(-1)?.values.x, 2);
  assert.equal(map.points.at(-1)?.values.z, 1.5);
  assert.equal(map.points.at(-1)?.step?.projection, undefined);

  for (const frame of vehicle) frame.partition = 1;
  const separated = buildPoseCurves(localization, vehicle, 0, 1, '0', geometry).curves.chassis;
  assert.deepEqual(separated.stops, [{reason: 'projectionGap', t: 0, axes: ['x', 'y']}]);
  near(separated.points.at(-1)?.values.yaw, 4 * Math.tan(steeringAngle) / 9.3);
});

test('split at clock gaps, keep unaffected map derivatives, and interpolate window edges', () => {
  const frames = odometry({...origin, yaw: 179 * Math.PI / 180});
  frames[1]!.pose.values = {...origin, yaw: -179 * Math.PI / 180};
  frames[1]!.attitude = poseAttitude(frames[1]!.pose.values);
  const short = buildPoseCurves(frames, chassis(), .125, .5, 'other', geometry);
  assert.equal(short.anchor?.t, .125);
  assert.equal(short.anchor.interpolated, true);
  assert.deepEqual(short.anchor.inputs, [frames[0]!.pose, frames[1]!.pose]);
  near(Math.abs(short.curves.chassis.points[0]!.values.yaw!), Math.PI);
  const clipped = short.curves.chassis.points.at(-1)!.step;
  assert(clipped?.kind === 'chassis');
  assert.deepEqual([clipped.start, clipped.dt, clipped.input.id, clipped.next.id], [.25, .25, 'c1', 'c2']);
  const step = short.curves.localization.points[1]!.step;
  assert(step?.kind === 'localization');
  assert.deepEqual([step.start, step.dt, step.input.id, step.omegaFrame], [.125, .125, '0', 'ego']);
  assert(step.midpoint);
  assert.equal(short.curves.localization.points.at(-1)!.t, .5);
  for (const frame of frames) {
    frame.velocityFrame = 'map';
    frame.velocity[2] = undefined;
    frame.omega[0] = undefined;
  }
  frames[2]!.clock = frames[1]!.clock;
  const stopped = buildPoseCurves(frames, chassis(), 0, 1, '0', geometry).curves;
  assert.deepEqual(stopped.localization.points.at(-1)!.values, {x: .5, y: 0});
  assert.deepEqual(stopped.localization.stops.map(stop => stop.reason), ['omega', 'velocity', 'clock']);
  assert(stopped.raw.points.at(-1)!.breakBefore);
  assert.equal(stopped.chassis.points.at(-1)!.t, 1);
});

test('motion at the end of an asynchronous interval affects only the following interval', () => {
  const loc = odometry(), wheels = chassis(0, 0, 2, [0, .4, 1]);
  const run = () => buildPoseCurves(loc, wheels, 0, 1, '0', geometry).curves;
  const original = run();
  loc[1].velocity = [4, 0, 0];
  loc[1].omega = [0, 0, .5];
  updateRecordedPose(loc[1], {x: 123, y: -456, yaw: Math.PI / 2});
  wheels[1].speed = 3;
  const changed = run();
  for (const source of ['chassis', 'localization'] as const) {
    assert.deepEqual(changed[source].points[1].values, original[source].points[1].values);
  }
  near(changed.chassis.points[2].values.x, .8);
  near(changed.chassis.points[2].values.y, 1.8);
  near(changed.chassis.points[2].values.yaw, 0);
  near(changed.localization.points[2].values.yaw, .375);
  near(changed.localization.points[2].values.x, .5 - 3 * Math.sin(.1875));
});
