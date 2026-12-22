import assert from 'node:assert/strict';
import test from 'node:test';
import {fixture, snapshot} from '../../../testing/fixtures/travel-fixture';
import {wrap} from '../../../base/util';

function near(actual: number | null | undefined, expected: number, tolerance = 1e-10) {
  assert(actual != null && Math.abs(actual - expected) <= tolerance, `${actual} ≠ ${expected}`);
}

function sequence(reverse = false) {
  const f = fixture(44, reverse, 'empty');
  const rows = [0, .5, 1.25, 2, 3].map((t, i) => ({
    relative_time: t, v: i + 2, a: i + 1, da: 0,
    path_point: {x: 100 * i, y: 200 * i, theta: i === 1 ? Math.PI / 2 : 0, kappa: 0, s: i, dkappa: 99},
  }));
  f.plan.trajectory_point = rows;
  f.plan.debug = {cilqr_data: {x0: {x: 0, y: 0, theta: 0, v: 2, a: 1, kappa: 0, jerk: 0, dkappa: 99}}};
  return f;
}

test('each quantity carries only its own result and re-reads the other inputs at each node', () => {
  for (const reverse of [false, true]) {
    const f = sequence(reverse), sign = reverse ? -1 : 1;
    const base = snapshot(f), group = base.planningIntegrals.planning;
    const xy = group.coordinates.points, speeds = base.speed.integrated.planning.points;
    near(xy[1].x, 1.125);
    near(xy[2].x, 1.125);
    near(xy[2].y, 3 * .75 + .5 * 2 * .75 ** 2);
    near(speeds[2].v, sign * 4);
    near(group.headings[1].values[2], 0);
    const row = f.plan.trajectory_point[1];
    Object.assign(row.path_point, {x: 1234, y: -250, dkappa: -1000});
    assert.deepEqual(snapshot(f).integratedPlanning, xy);
    row.v = 7;
    const changed = snapshot(f);
    near(changed.integratedPlanning[1].x, xy[1].x!);
    near(changed.integratedPlanning[2].y, xy[2].y! + 4 * .75);
    near(changed.speed.integrated.planning.points[2].v, speeds[2].v!);
    row.a = 10;
    const acceleration = snapshot(f);
    near(acceleration.speed.integrated.planning.points[2].v, sign * 10);
    near(acceleration.speed.integrated.planning.points[3].v, sign * 12.25);
    row.path_point.theta = 0;
    const direction = snapshot(f);
    near(direction.integratedPlanning[2].y, 0);
    near(direction.planningIntegrals.planning.headings[1].values[2], 0);
    near(direction.speed.integrated.planning.points[2].v, sign * 10);
  }
});

test('high-order segment agrees with independent quadrature including the jerk and curvature-rate cross term', () => {
  const f = sequence(), x0 = f.plan.debug.cilqr_data.x0;
  x0.jerk = 4;
  f.plan.trajectory_point[1].path_point.kappa = .6;
  const result = snapshot(f), shared = result.planningIntegrals.planning;
  // A two-point Gauss rule integrates the cubic angular rate exactly.
  const speed = (u: number) => 2 + u + 2 * u ** 2;
  const rate = (u: number) => speed(u) * 1.2 * u;
  const turn = (u: number) => u / 2 * (rate(u / 2 * (1 - 1 / Math.sqrt(3))) + rate(u / 2 * (1 + 1 / Math.sqrt(3))));
  near(shared.headings[0].values[1], turn(.5));
  near(shared.headings[1].values[1], turn(.5));
  near(result.speed.integrated.planning.points[1].v, speed(.5));
  for (const [axis, project] of [['x', Math.cos], ['y', Math.sin]] as const) {
    const velocity = (u: number) => speed(u) * project(turn(u));
    near(shared.coordinates.points[1][axis], (velocity(0) + 4 * velocity(.25) + velocity(.5)) / 12);
  }
  const step = shared.coordinates.steps[1]!;
  near(step.input.dkappa, 1.2);
  assert.equal(step.input.jerkMethod, 'x0');
  const next = f.plan.trajectory_point[1];
  Object.assign(next, {v: 100, a: 99, da: 45});
  next.path_point.theta = 2;
  assert.deepEqual(snapshot(f).integratedPlanning[1], shared.coordinates.points[1]);
});

test('only derivative calculations use the right node and clipping preserves the complete bracket', () => {
  const f = sequence(), rows = f.plan.trajectory_point;
  delete rows[0].da;
  rows[1].path_point.kappa = .2;
  const mpc = f.control.debug.simple_mpc_debug;
  mpc.raw_input_debug.trajectory_match = {position_match_point: {relative_time_sec: .2, x_m: 1, velocity_mps: 5}};
  mpc.optimized_trajectory = [{relative_time: 0}, {relative_time: .4}];
  const cycle = snapshot(f), {origin, coordinates, headings} = cycle.planningIntegrals.position;
  assert.equal(origin?.fallback?.index, 0);
  assert.deepEqual(origin?.fallback?.fields, ['planY', 'planTravel', 'planAcceleration', 'planKappa']);
  const step = coordinates.steps[1]!;
  near(step.input.t, .2);
  near(step.dt, .2);
  near(step.input.v, 5);
  near(step.input.a, 1);
  near(step.input.jerk, 2);
  near(step.input.dkappa, .4);
  near(step.input.left, 0);
  near(step.input.right, .5);
  assert.deepEqual(cycle.speed.integrated.position.differences, [[0, .5]]);
  assert.equal(headings[1].evidence![1].integration!.input, step.input);
  near(cycle.speed.integrated.position.points[1].v, 5.24);
  rows[0].da = 0;
  const next = snapshot(f);
  near(next.speed.integrated.position.points[1].v, 5.2);
  assert.equal(next.speed.integrated.position.points[1].jerkMethod, 'planning');
});

test('missing inputs stop only dependent integrals, without reseeding later in the horizon', () => {
  const f = sequence(), rows = f.plan.trajectory_point;
  delete rows[1].path_point.theta;
  let cycle = snapshot(f);
  assert.deepEqual(cycle.integratedPlanning.map(p => p.t), [0, .5]);
  near(cycle.trajectorySources.integratedPlanning.stoppedAt, .5);
  assert.match(cycle.trajectorySources.integratedPlanning.issue!, /方向/);
  assert.equal(cycle.planningIntegrals.planning.headings[0].values.length, 5);
  assert.equal(cycle.speed.integrated.planning.points.length, 5);
  rows[1].path_point.theta = 0;
  delete rows[2].v;
  cycle = snapshot(f);
  near(cycle.integratedPlanning.at(-1)?.t, 1.25);
  near(cycle.headingDisplay.integrated.planning[1].stoppedAt, 1.25);
  assert.equal(cycle.speed.integrated.planning.points.length, 5);
  rows[2].v = 1;
  delete rows[2].a;
  cycle = snapshot(f);
  near(cycle.speed.integrated.planning.stoppedAt, 1.25);
  near(cycle.integratedPlanning.at(-1)?.t, 1.25);
  rows[2].a = 0;
  rows[3].relative_time = rows[2].relative_time;
  cycle = snapshot(f);
  for (const status of [cycle.speed.integrated.planning, cycle.trajectorySources.integratedPlanning,
    ...cycle.headingDisplay.integrated.planning]) {
    near(status.stoppedAt, 1.25);
    assert.match(status.issue!, /非递增/);
  }
  delete rows[3].relative_time;
  near(snapshot(f).integratedPlanning.at(-1)?.t, 1.25);
});

test('the same angular increment preserves independent body and travel initial angles in crab mode', () => {
  const f = sequence(true);
  f.plan.need_diagonal = true;
  f.plan.debug.cilqr_data.x0.theta = -.4;
  f.plan.trajectory_point[1].path_point.kappa = .2;
  const integrated = snapshot(f).headingDisplay.integrated.planning;
  for (let i = 0; i < integrated[0].t.length; ++i) {
    near(wrap(integrated[1].values[i]! - integrated[0].values[i]!), .4);
  }
});
