import assert from 'node:assert/strict';
import test from 'node:test';
import { adaptCycle } from '../../../analyzer/session/adapter';
import { DEFAULT_PROFILE, validateProfile } from '../../../analyzer/common/profile';
import { fixture, matrices, snapshot, table } from '../../../testing/fixtures/travel-fixture';
import type { Message } from '../../contracts/types';

function example(reverse = false) {
  const f = fixture(12, reverse, 'empty'), raw = f.control.debug.simple_mpc_debug.raw_input_debug;
  const stamp = f.plan.header.timestamp_sec, sign = reverse ? -1 : 1;
  f.plan.trajectory_point = [
    { relative_time: -.5, v: 1.5, a: 1, da: 0 },
    { relative_time: 0, v: 2, a: 1, da: 2 },
    { relative_time: .5, v: 2.75, a: 2 },
    { relative_time: .8, v: 3.305, a: 1.7, da: 0 },
    { relative_time: 1.1, v: 3.815, a: 9 },
  ];
  raw.trajectory_match = { selected_mode: 'MPC_DEBUG_MATCH_TIME', trajectory_source: 'MPC_DEBUG_TRAJECTORY_SOURCE_CURRENT_EXTERNAL',
    time_match_point: { absolute_timestamp_sec: stamp, velocity_mps: sign * 2, acceleration_mps2: sign, jerk_mps3: sign * 2 },
    position_match_point: { relative_time_sec: .25, velocity_mps: sign * 2.3125, acceleration_mps2: sign * 1.5, jerk_mps3: 0 } };
  return f;
}
function close(actual: number | undefined, expected: number) {
  assert(actual !== undefined && Math.abs(actual - expected) < 1e-9, `${actual} differs from ${expected}`);
}

test('speed integrates signed jerk over unequal intervals without resetting the accumulated state', () => {
  for (const reverse of [false, true]) {
    const speed = snapshot(example(reverse)).speed, sign = reverse ? -1 : 1;
    const { time, position } = speed.integrated;
    assert.deepEqual(time.points.map(p => p.t), [0, .5, .8, 1.1]);
    [2, 2.75, 3.305, 3.815].forEach((v, i) => close(time.points[i].v, sign * v));
    assert.deepEqual(time.differences, [[.5, .8]]);
    assert.equal(time.points[2].jerkMethod, 'difference'); close(time.points[2].jerk, -sign);
    assert.equal(time.points[3].jerkMethod, 'planning'); close(time.points[3].jerk, 0);
    close(position.points[0].t, .25); close(position.points[0].v, sign * 2.3125);
    close(position.points[1].v, sign * 2.6875); close(position.points[2].v, sign * 3.2425);
    assert.equal(position.points[1].jerkMethod, 'match'); close(position.points[1].jerk, 0);
    close(speed.planning[1].v, sign * 2.75);
  }
});

test('speed handles an early start, partial final interval, and exact zero with missing neighbours', () => {
  const f = example(), match = f.control.debug.simple_mpc_debug.raw_input_debug.trajectory_match;
  match.position_match_point = { relative_time_sec: -.25, velocity_mps: 0, acceleration_mps2: 2, jerk_mps3: 0 };
  f.control.debug.simple_mpc_debug.optimized_trajectory = [{ relative_time: 0, v: 0 }, { relative_time: .65, v: 0 }];
  const integral = snapshot(f).speed.integrated.position;
  close(integral.initial?.t, -.25);
  assert.deepEqual(integral.points.map(p => p.t), [0, .5, .65]);
  close(integral.points[0].v, .5); close(integral.points[1].v, 1.25);
  close(integral.points[2].v, 1.25 + 2 * .15 - .5 * .15 ** 2);
  match.position_match_point = { relative_time_sec: .5 };
  f.plan.trajectory_point[1].v = undefined;
  f.plan.trajectory_point[2].v = 0;
  const atNode = snapshot(f).speed.integrated.position;
  close(atNode.initial?.v, 0); close(atNode.initial?.a, 2); assert.match(atNode.initial!.vSource, /trajectory_point\[\]\.v/);
});

test('each speed anchor fails independently and missing jerk terminates at the last supported point', () => {
  const f = example(), match = f.control.debug.simple_mpc_debug.raw_input_debug.trajectory_match;
  delete match.position_match_point.relative_time_sec;
  delete f.plan.trajectory_point[3].a;
  const { time, position } = snapshot(f).speed.integrated;
  assert.match(position.issue!, /缺少时间/); assert.deepEqual(position.points, []);
  assert.deepEqual(time.points.map(p => p.t), [0, .5]); close(time.stoppedAt, .5);
  assert.match(time.issue!, /差分/);
  match.position_match_point = { relative_time_sec: .1, absolute_timestamp_sec: f.plan.header.timestamp_sec + .6 };
  assert.match(snapshot(f).speed.integrated.position.issue!, /冲突/);
  match.trajectory_source = 'MPC_DEBUG_TRAJECTORY_SOURCE_TRUSTED_HISTORY';
  assert.match(snapshot(f).speed.integrated.time.issue!, /消费/);
  delete match.trajectory_source;
  f.plan.trajectory_point[2].relative_time = 0;
  const broken = snapshot(f).speed.integrated.time;
  assert.match(broken.issue!, /非递增/);
  assert.deepEqual(broken.points.map(p => p.t), [0]);
});

test('active position matching aligns relative-only and custom clocks with the control horizon', () => {
  const f = example(), profile = structuredClone(DEFAULT_PROFILE);
  const match = f.control.debug.simple_mpc_debug.raw_input_debug.trajectory_match;
  match.selected_mode = 2;
  let cycle = snapshot(f, profile);
  close(cycle.referenceStart, f.plan.header.timestamp_sec + .25);
  close(cycle.speed.integrated.position.initial?.t, 0);
  close(cycle.speed.integrated.time.initial?.t, -.25);
  assert.equal(cycle.speed.integrated.time.points[0].t, 0);
  close(cycle.speed.integrated.time.points[0].v, 2.3125);
  profile.bindings.positionMatchTime.path = 'match_ms'; profile.bindings.positionMatchTime.unit = 'ms';
  delete match.position_match_point.relative_time_sec;
  f.control.match_ms = (f.plan.header.timestamp_sec + .125) * 1000;
  cycle = snapshot(f, profile);
  close(cycle.speed.integrated.position.initial?.t, 0);
  assert.equal(cycle.speed.integrated.position.initial?.timeSource, 'match_ms');
  const custom = structuredClone(DEFAULT_PROFILE); custom.bindings.positionMatchPoint.path = 'custom_match';
  f.control.custom_match = { relative_time_sec: .3 };
  match.position_match_point.absolute_timestamp_sec = f.plan.header.timestamp_sec + .1;
  close(snapshot(f, custom).referenceStart, f.plan.header.timestamp_sec + .3);
});

test('missing match scalars come from the preceding planning node even without a map pose', () => {
  const f = example(true), profile = structuredClone(DEFAULT_PROFILE);
  const match = f.control.debug.simple_mpc_debug.raw_input_debug.trajectory_match;
  match.position_match_point = { relative_time_sec: .25 };
  profile.bindings.planX.frame = 'ego'; profile.bindings.targetX.frame = 'ego';
  delete f.control.debug.simple_mpc_debug.raw_input_debug.initial_state.x_m;
  const speed = snapshot(f, profile).speed;
  close(speed.integrated.position.initial?.v, -2); close(speed.integrated.position.initial?.a, -1);
  close(speed.integrated.position.points[1].v, -2.3125);
  close(speed.planning[0].v, -2); assert(speed.target.some(p => Number.isFinite(p.v)));
  const incidental = adaptCycle({ id: 't', index: 0, file: 0, t: 0, logNs: '0' }, f.control,
    [{ role: 'planning', mode: 'time', stale: false, data: f.plan }], profile).speed;
  assert(incidental.planning.length); assert(!incidental.integrated.position.points.length);
});

test('control speeds respect solver/reference priority, terminal rows, missing times and explicit failed solves', () => {
  const f = fixture(21), m = matrices(false), profile = structuredClone(DEFAULT_PROFILE);
  const debug = f.control.debug.simple_mpc_debug, raw = debug.raw_input_debug;
  profile.bindings.referencePoints.path = 'recorded_refs';
  f.control.recorded_refs = [{ relative_time: 0, velocity_mps: 7 }, { relative_time: .1, velocity_mps: 8 }];
  m.y[0][4] = 12; m.yn[0][4] = 5; m.dyn[0][4] = -1; m.x[2][3] = 3;
  raw.acado_information = [table('acadoVariables.y', m.y, 0, 1, true), table('acadoVariables.yN', m.yn),
    table('acadoWorkspace.DyN', m.dyn), table('acadoVariables.x', m.x, 2, 3, true)];
  delete debug.optimized_trajectory[30].v; delete debug.optimized_trajectory[2].v;
  delete debug.optimized_trajectory[1].relative_time; debug.optimized_trajectory[1].v = 0;
  const s = snapshot(f, profile).speed;
  close(s.reference[0].v, 12); close(s.reference[1].v, 8); close(s.reference.at(-1)?.v, 5);
  close(s.target[1].v, 0); assert.equal(s.target[1].quality, 'reconstructed');
  close(s.target[2].v, 3); close(s.target.at(-1)?.v, 4);
  debug.optimized_trajectory = [];
  const partial = snapshot(f, profile).speed.target;
  assert.equal(partial.length, 31);
  assert.equal(partial[1].quality, 'unavailable'); close(partial[2].v, 3);
  assert.equal(partial[29].v, undefined); close(partial[30].v, 4);
  raw.solver_status.succeeded = false;
  assert.deepEqual(snapshot(f, profile).speed.target, []);
});

test('v1 speed anchor defaults and validation apply to both form and file configurations', () => {
  const old: Message = structuredClone(DEFAULT_PROFILE);
  delete old.defaults.speedIntegrationAnchor; delete old.bindings.timeMatchPoint;
  const restored = validateProfile(old);
  assert.equal(restored.defaults.speedIntegrationAnchor, 'planning');
  assert.equal(restored.bindings.timeMatchPoint.path, DEFAULT_PROFILE.bindings.timeMatchPoint.path);
  old.defaults.speedIntegrationAnchor = 'time'; assert.equal(validateProfile(old).defaults.speedIntegrationAnchor, 'time');
  old.defaults.speedIntegrationAnchor = 'auto'; assert.throws(() => validateProfile(old), /积分起点配置无效/);
});
