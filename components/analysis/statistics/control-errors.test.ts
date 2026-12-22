import assert from 'node:assert/strict';
import test from 'node:test';
import {DEFAULT_PROFILE, validateProfile} from '../../../analyzer/common/profile';
import {controlErrorReading, errorDistribution} from './control-errors';

test('error distributions use all finite cycles, signed density and exact absolute-error ECDF', () => {
  const d = errorDistribution([-2,-1,0,1,2,null,NaN,Infinity]);
  assert.equal(d.count,5); assert.equal(d.mean,0); assert.equal(d.rms,Math.SQRT2);
  assert.equal(d.p95,2); assert.equal(d.p99,2);
  assert.deepEqual(d.cumulative,[{x:0,count:1},{x:1,count:3},{x:2,count:5}]);
  assert.equal(d.bins.reduce((n,b) => n + b.count,0),5);
  assert(Math.abs(d.bins.reduce((a,b) => a + (b.high-b.low)*b.density,0)-1)<1e-12);
  const area = d.density.slice(1).reduce((a,p,i) => a + (p.x-d.density[i].x)*(p.y+d.density[i].y)/2,0);
  assert(Math.abs(area-1)<1e-12);
  for (const values of [[0],[-4,-4,-4],[0,0,0]]) {
    const point = errorDistribution(values);
    assert.equal(point.width,0); assert.equal(point.bins[0].count,values.length);
    assert.deepEqual(point.density,[]); assert.equal(point.cumulative.length,1);
  }
  assert.equal(errorDistribution([null,NaN]).count,0);
  const skew = errorDistribution([...Array(100).fill(0),1,1e5]);
  assert(skew.width>0 && skew.bins.length <= 80);
  for (const b of skew.bins) assert(Number.isFinite(b.density));
});

test('axle speeds require recorded speed semantics and an actual measurement', () => {
  const profile = structuredClone(DEFAULT_PROFILE);
  delete profile.bindings.longitudinalError;
  const p = validateProfile(profile);
  const control = {target_torque_2axis:-3,target_torque_3axis:0,target_steering_angle_1axis:5,
    debug:{simple_mpc_debug:{longitudinal_error:0,station_error:-.1,front_steering_angle_error_rad:Math.PI/180}}};
  const chassis = {front_drive_wheel_speed:-2,back_drive_wheel_speed:0,bridge_1_left_wheel_angle:2,bridge_1_right_wheel_angle:4};
  const read = (mode?: number | string, selected?: number) => controlErrorReading({...control,lqr_mpc_selected_controller:selected},
    {...chassis,current_walking_mode:mode},p);
  assert.equal(read().values.frontSpeedError,null);
  assert.equal(read(undefined,1).basis.front,'mpc');
  assert.equal(read(0).values.frontSpeedError,1); assert.equal(read('WALKINGMODE_VELOCITY').values.rearSpeedError,0);
  for (const mode of [1,2,3,'WALKINGMODE_TORQUE']) assert.equal(read(mode,1).values.frontSpeedError,null);
  const r = read(0);
  assert.equal(r.values.longitudinalError,0); assert.equal(r.values.stationError,-.1);
  assert.equal(r.values.frontTrackingError,1); assert(Math.abs(r.values.frontCommandAngleError!-2)<1e-12);
  assert.equal(controlErrorReading(control,undefined,p).values.frontCommandAngleError,null);
  assert.equal(controlErrorReading(control,{bridge_1_left_wheel_angle:2},p).values.frontCommandAngleError,null);
  p.bindings.frontSpeedCommand.path='dedicated';
  assert.equal(controlErrorReading({...control,dedicated:4},chassis,p).values.frontSpeedError,2);
});

test('body heading rate wraps at pi, uses two matching clocks and honors a recorded zero', () => {
  const p = structuredClone(DEFAULT_PROFILE);
  Object.assign(p.bindings.bodyError,{path:'error', unit:'deg'});
  p.bindings.solveTime.path = 'solve';
  p.bindings.bodyRateError.path = 'direct';
  const previousControl = {error:179,solve:10};
  const h = {time:2.05, previousTime:2, previousControl};
  const read = (raw: Record<string,number>) => controlErrorReading(raw,undefined,p,h);
  const r = read({error:-179,solve:10.1});
  assert(Math.abs(r.values.bodyRateError! - 20)<1e-8);
  assert.equal(r.basis.bodyRate,'solve');
  const fallback = read({error:-179});
  assert(Math.abs(fallback.values.bodyRateError! - 40)<1e-8);
  assert.equal(fallback.basis.bodyRate,'header');
  for (const solve of [9,10,11]) assert.equal(read({error:2,solve}).values.bodyRateError,null);
  assert.equal(read({direct:0}).values.bodyRateError,0);
  assert.equal(read({direct:0}).basis.bodyRate,'field');
  assert.equal(r.values.travelRateError,null);
});

test('MPC actuator commands require candidate evidence on each axle and the actual applied offset', () => {
  const p = structuredClone(DEFAULT_PROFILE);
  for (const key of ['frontMpcCommand','rearArbitrationAngle','rearAppliedOffset','mpcAvailable','rearMpcSpeedCommand'])
    p.bindings[key].path = key;
  const raw = {mpcAvailable:true,frontMpcCommand:5,rearArbitrationAngle:2,rearAppliedOffset:-1,
    rearMpcSpeedCommand:-4,target_steering_angle_1axis:6,target_torque_3axis:2,lqr_mpc_selected_controller:1};
  const chassis = {bridge_1_left_wheel_angle:2,bridge_1_right_wheel_angle:2,
    bridge_4_left_wheel_angle:1,bridge_4_right_wheel_angle:1,back_drive_wheel_speed:-2};
  const h = {time:1.1,previousTime:1, previousControl:{...raw,frontMpcCommand:3,target_steering_angle_1axis:2},
    chassisTime:2.05,previousChassisTime:2,previousChassis:{...chassis,bridge_1_left_wheel_angle:1,bridge_1_right_wheel_angle:1}};
  const r = controlErrorReading(raw,chassis,p,h);
  assert.deepEqual([r.basis.frontAngle,r.basis.rearAngle],['field','arbitration']);
  assert.equal(r.values.rearMpcSpeedError,2); assert.equal(r.values.rearSpeedError,0);
  assert(Math.abs(r.values.frontMpcRateError!)<1e-8);
  assert(Math.abs(r.values.frontCommandRateError!-20)<1e-8);
  assert.equal(r.values.rearMpcAngleError,0);
  const zero = controlErrorReading({...raw,rearAppliedOffset:0,rearMpcSpeedCommand:0,lqr_mpc_selected_controller:2},
    {...chassis,current_walking_mode:1,back_drive_wheel_speed:0},p,h);
  assert.equal(zero.values.rearSpeedError,null); assert.equal(zero.values.rearMpcSpeedError,0);
  assert(Math.abs(zero.values.rearMpcAngleError!-1)<1e-8);
  const missing = controlErrorReading({...raw,rearAppliedOffset:undefined,rear_wheel_zero_offset_deg:0},chassis,p,h);
  assert.equal(missing.basis.rearAngle,'offsetMissing'); assert.equal(missing.values.rearMpcAngleError,null);
  assert.equal(controlErrorReading({...raw,mpcAvailable:false},chassis,p,h).values.frontMpcAngleError,null);
  assert.equal(controlErrorReading({...raw,frontMpcCommand:undefined},chassis,p,h).values.frontMpcAngleError,null);
});
