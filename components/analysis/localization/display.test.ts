import assert from 'node:assert/strict';
import test from 'node:test';
import {displayPoseStreams, nearestPosePoint, poseDisplayOrigin, projectPose, type DisplayPosePoint} from './display';
import {multiplyPoseAttitudes, poseAttitude, poseEuler, rotatePoseVector, type PosePoint, type PoseStream, type PoseValues} from './pose';

function stream(topic: string, values: PoseValues, channel = topic): PoseStream {
  const point = {t: 0, values, attitude: poseAttitude(values)};
  return {topic, channel, anchor: {...point, interpolated: false, inputs: [point]}, localizationClocks: [], chassisClocks: [],
    angularPaths: [], curves: {raw: {points: [point], stops: []}, chassis: {points: [], stops: []}, localization: {points: [], stops: []}}};
}

function near(value: number | undefined, expected: number) {
  assert(value !== undefined && Math.abs(value - expected) < 1e-12, `${value} should equal ${expected}`);
}

test('full body transform uses the same translation and inverse attitude for every displayed branch', () => {
  const initial = {x: 10, y: -20, z: 4, yaw: .7, pitch: .4, roll: -.2};
  const primary = stream('/first', initial);
  const {origin} = poseDisplayOrigin([primary], ['/first']);
  assert(origin);
  const atOrigin = projectPose(primary.anchor!, 'raw', origin);
  for (const value of Object.values(atOrigin)) near(value, 0);
  const attitude = poseAttitude(initial)!;
  const mapDelta = rotatePoseVector(attitude, [2, -1, .5]);
  const relativeEuler = {yaw: .31, pitch: -.25, roll: .15};
  const mapAttitude = multiplyPoseAttitudes(attitude, poseAttitude(relativeEuler)!);
  const point = {t: 1, attitude: mapAttitude, values: {x: initial.x + mapDelta[0]!, y: initial.y + mapDelta[1]!,
    z: initial.z + mapDelta[2]!, ...poseEuler(mapAttitude)}};
  const other = stream('/second', point.values);
  const result = displayPoseStreams([primary, other], origin)[1]!.points.raw[0]!.values;
  near(result.x, 2); near(result.y, -1); near(result.z, .5);
  near(result.yaw, relativeEuler.yaw); near(result.pitch, relativeEuler.pitch); near(result.roll, relativeEuler.roll);
  assert.strictEqual(displayPoseStreams([other])[0]!.points.raw[0]!.values, point.values);
});

test('topic priority, selected channel and incomplete initial pose determine the display origin', () => {
  const base = {x: 0, y: 0, z: 5, yaw: 0, pitch: Math.PI / 6, roll: 0};
  const primary = stream('/primary', base);
  const partial = stream('/incomplete', {x: 1, y: 2, yaw: 0});
  const other = stream('/secondary', {...base, x: 4});
  const {origin} = poseDisplayOrigin([other, partial, primary], [partial.topic, primary.topic, other.topic]);
  assert.equal(origin?.stream, primary);
  assert.deepEqual(poseDisplayOrigin([partial, primary], [primary.topic], partial.channel).missing, ['z', 'pitch', 'roll']);
  const chassis = projectPose({t: 1, values: {x: 2, y: 0, yaw: 0}}, 'chassis', origin!, primary.anchor);
  near(chassis.x, Math.sqrt(3)); near(chassis.y, 0); near(chassis.yaw, 0);
  assert(!Object.hasOwn(chassis, 'z'));
});

test('readout uses exact identity, earlier equidistant sample and contiguous physical coverage', () => {
  const make = (t: number, x?: number, breakBefore = false): DisplayPosePoint => {
    const point: PosePoint = {t, values: {x}, breakBefore};
    return {point, projected: false, values: point.values};
  };
  const a = make(.08, 0), b = make(.12, 1), duplicate = make(.12, 2), gap = make(.25, 3, true), missing = make(.28);
  const points = [a, b, duplicate, gap, missing];
  assert.equal(nearestPosePoint(points, .1, 'x'), a);
  assert.equal(nearestPosePoint(points, .12, 'x'), b);
  assert.equal(nearestPosePoint(points, .12, 'x', duplicate.point), duplicate);
  assert.equal(nearestPosePoint(points, .15, 'x'), undefined);
  assert.equal(nearestPosePoint(points, .27, 'x'), undefined);
  assert.equal(nearestPosePoint(points, .3, 'x'), undefined);
  assert.equal(nearestPosePoint(points, .28, 'x'), missing);
});
