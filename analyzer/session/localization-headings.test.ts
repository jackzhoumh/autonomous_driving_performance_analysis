import assert from 'node:assert/strict';
import test from 'node:test';
import {wrap} from '../../base/util';
import {degrees, displayNodes} from '../../components/analysis/heading/display';
import {poseComparison, publishedBody, vehiclePoses} from '../../components/analysis/localization/vehicle-poses';
import type {CycleView, IndexedMessage} from '../../components/contracts/types';
import type {RecordedFile} from '../../components/recording/readers';
import {fixture, snapshot} from '../../testing/fixtures/travel-fixture';
import {localizationPoseFixture} from '../../testing/fixtures/localization-pose';
import {DEFAULT_PROFILE, validateProfile} from '../common/profile';
import {localizationSeries, trajectoryBodyCurve} from '../webui/localization-headings';
import type {PageState} from '../webui/page-state';
import {AnalysisEngine} from './engine';
import {LocalizationHeadingIndex} from './localization-headings';

const near = (n: number | undefined | null, expected: number) =>
  assert(n != null && Math.abs(n - expected) < 1e-9, String(n) + ' vs ' + expected);

test('vehicle symbols preserve measured pose, signed motion and millimeter separation', () => {
  const profile = structuredClone(DEFAULT_PROFILE);
  const f = fixture(1, true);
  const init = f.control.debug.simple_mpc_debug.raw_input_debug.initial_state;
  Object.assign(init, {x_m: 10, y_m: 20, body_heading_rad: 0, front_wheel_angle_rad: .1, rear_wheel_angle_rad: .1});
  const cycle = snapshot(f, profile);
  const velocity = {x: -2, y: -1};
  const pose = {position: {x: 10.003, y: 20.004}, heading: 0, euler_angles: {z: 1}, linear_velocity: velocity};
  cycle.associations.push({role: 'localization', mode: 'consumed', stale: false, fileIndex: 0,
    data: {measurement_time: init.control_timestamp_sec - .01, pose}});
  const pair = vehiclePoses(cycle, profile);
  near(pair.initial.travel, wrap(Math.PI + .1));
  near(pair.localization?.body, 0);
  near(pair.localization?.travel, Math.atan2(-1, -2));
  const display = poseComparison({anchor:cycle.anchor, vehiclePoses:pair} as CycleView, 'ego')!;
  near(display.dx, .003);
  near(display.dy, .004);
  near(display.distance, .005);
  near(display.dt, -.01);
  near(display.initial.x, 0);
  near(display.initial.y, 0);
  init.velocity_mps = 0;
  velocity.x = velocity.y = 0;
  const still = vehiclePoses(cycle, profile);
  assert.equal(still.initial.travel, undefined);
  assert.equal(still.localization?.travel, undefined);
  assert.equal(still.initial.body, 0);
  assert.equal(still.initial.travelIssue, 'stationary');
  assert.equal(still.localization?.travelIssue, 'stationary');
  init.velocity_mps = 1;
  delete init.rear_wheel_angle_rad;
  assert.equal(vehiclePoses(cycle, profile).initial.travelIssue, 'steering');
  velocity.y = 1;
  pose.heading = 1;
  profile.bindings.localizationVelocityX.frame = profile.bindings.localizationVelocityY.frame = 'map';
  near(vehiclePoses(cycle, profile).localization?.travel, Math.PI / 2);
  cycle.associations.at(-1)!.stale = true;
  assert.equal(vehiclePoses(cycle, profile).localization, undefined);
});

test('v1 migration, recorded yaw fallback, custom units and absent source are distinct', () => {
  const profile = structuredClone(DEFAULT_PROFILE);
  delete profile.bindings.localizationBodyHeading;
  const b = validateProfile(profile).bindings;
  assert.equal(b.localizationBodyHeading.path, 'pose.heading');
  const input = {pose:{euler_angles:{z:0}, custom:90}};
  assert.equal(publishedBody(input, b)?.angle, 0);
  Object.assign(b.localizationBodyHeading, {path:'pose.custom', unit:'deg'});
  near(publishedBody(input,b)?.angle, Math.PI / 2);
  assert.equal(publishedBody({pose:{heading:1}}, b), undefined);
});

test('one localization stream per cycle, native frame count and no synthesized solve time', async () => {
  const profile = structuredClone(DEFAULT_PROFILE);
  const engine = new AnalysisEngine(profile);
  try {
    const fixture = await localizationPoseFixture({secondLocalizationChannel:true});
    const info = await engine.open([fixture], () => {});
    const id = info.cycles[0].id;
    const cycle = await engine.cycle(id);
    assert.equal((await engine.localizationHeadings(id))!.samples.length, 0);
    cycle.trajectorySources.target.timeBase = 120.05;
    cycle.horizon = .25;
    const result = await engine.localizationHeadings(id);
    assert.deepEqual(result?.samples.map(p => p.angle), [0,0,0]);
    assert.equal(result?.channel, cycle.associations.find(a => a.role === 'localization')?.channel);
    near(result?.samples[0].t, .05);
    near(result?.samples[2].t, .25);
    assert.equal(await engine.localizationHeadings(id, () => true), undefined);
  } finally { engine.close(); }
});

test('native clocks, skipped blocks, repeated timestamps, gaps and reverse display stay separate', async () => {
  const profile = structuredClone(DEFAULT_PROFILE);
  const cycle = snapshot(fixture(1,true),profile);
  const start = cycle.trajectorySources.target.timeBase!;
  const times = [-.01, .01, .02, .03, .03, .7, .8, 3, 3.01];
  const refs = times.map((t, i): IndexedMessage => ({
    role:'localization', file:0, channel:'physical', chunk:i < 3 ? 0 : 2, entry:i, time:BigInt(i),
    id:'loc-' + i, seq:i, stamp:start + t, inspectionPose:{t:start + t, measured:i !== 2, heading:(i===1 ? 179 : -179)/degrees},
  }));
  const file = {skippedBlocks:[1], channels:new Map([['physical',{topic:'/test'}]]), file:{name:'test.mcap'}} as unknown as RecordedFile;
  const data = (await new LocalizationHeadingIndex(profile,[file],refs).read(cycle,()=>false))!;
  assert.deepEqual(data.samples.map(p => p.seq), [1,2,3,4,5,6,7]);
  assert.deepEqual(data.samples.map(p => p.breakBefore), [false,false,true,true,true,false,true]);
  assert.equal(data.samples[1].clock, 'header.timestamp_sec');
  const map = displayNodes(localizationSeries(data), 'map');
  near(map[0].degrees, -1);
  near(map[1].degrees, 1);
  near(map[1].rawHeading, -179/degrees);
  const points = trajectoryBodyCurve({selection:{frame:'map'}, localizationHeadings:data, profile} as PageState).points;
  near(points[0].y, 179);
  near(points[1].y, 181);
  near(points[2].y, -179);
  assert.equal(points[0].rowId, 'loc-1');
});
