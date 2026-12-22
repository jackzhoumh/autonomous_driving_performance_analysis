import assert from 'node:assert/strict';
import test from 'node:test';
import { adaptCycle } from '../../../analyzer/session/adapter';
import { DEFAULT_PROFILE } from '../../../analyzer/common/profile';
import { predictionErrors } from './prediction-deviation';
import { optionalTangents } from '../heading/travel-heading';
import { fixture, matrices, origin, snapshot, table } from '../../../testing/fixtures/travel-fixture';
import type { Anchor, PredictionPair } from '../../contracts/types';

const deg = 180 / Math.PI;
const close = (actual: number | undefined, expected: number, tolerance = 1e-9) =>
  assert(finite(actual) && Math.abs(actual - expected) <= tolerance, `${actual} !== ${expected}`);
const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const predict = (s: ReturnType<typeof snapshot>, estimates = false) =>
  predictionErrors(s.prediction, s.anchor, s.anchor?.heading, estimates ? optionalTangents(s.target, true) : undefined);

test('same-solve residuals give all six signed differences through the terminal node, in D and R', () => {
  for (const reverse of [false, true]) {
    const f = fixture(77, reverse), m = matrices(reverse);
    f.control.debug.simple_mpc_debug.optimized_trajectory = [];
    for (const group of [m.y, m.yn]) {
      for (const y of group) { y[4] = reverse ? -5 : 5; y[5] = reverse ? -.5 : .5; }
    }
    for (const group of [m.dy, m.dyn]) {
      for (const dy of group) { dy[0] = 2; dy[1] = -3; dy[4] = reverse ? 1 : -1; dy[5] = reverse ? -.25 : .25; dy[6] = .1; dy[7] = -.2; }
    }
    m.dyn[0][0] = -7; m.dyn[0][1] = 11; m.dyn[0][6] = .3;
    f.control.debug.simple_mpc_debug.raw_input_debug.acado_information = [
      table('acadoVariables.y', m.y), table('acadoVariables.yN', m.yn),
      table('acadoWorkspace.Dy', m.dy, 0, 16, true), table('acadoWorkspace.Dy', m.dy, 16, 30, true), table('acadoWorkspace.DyN', m.dyn),
    ];
    const { samples } = predict(snapshot(f));
    assert.equal(samples.length, 31);
    for (const s of samples.slice(0, 30)) {
      close(s.longitudinal, -2); close(s.lateral, 3); close(s.planar, Math.sqrt(13));
      close(s.speed, reverse ? -1 : 1); close(s.acceleration, reverse ? .25 : -.25);
      close(s.front, -.1 * deg); close(s.rear, .2 * deg);
    }
    close(samples[30].longitudinal, 7); close(samples[30].lateral, -11);
    close(samples[30].front, -.3 * deg);
  }
});

test('map differences use the fixed starting car axes, with mixed-frame and missing-origin cases', () => {
  const anchor: Anchor = { x: 120, y: 230, heading: .7 };
  const ref = { x: anchor.x + 2 * Math.cos(.7) - 3 * Math.sin(.7), y: anchor.y + 2 * Math.sin(.7) + 3 * Math.cos(.7), frame: 'map' as const };
  const target = { x: anchor.x, y: anchor.y, frame: 'map' as const };
  const pair: PredictionPair = {
    t: .2, reference: { position: ref, bodyHeading: -2.1, speed: 0 },
    target: { position: target, bodyHeading: 1.9, speed: 0 }, axleDistances: [1, 2],
  };
  let sample = predictionErrors([pair], anchor).samples[0];
  close(sample.longitudinal, 2); close(sample.lateral, 3); close(sample.planar, Math.sqrt(13)); close(sample.speed, 0);
  sample = predictionErrors([pair]).samples[0];
  assert.equal(sample.longitudinal, undefined); assert.equal(sample.lateral, undefined);
  close(sample.planar, Math.sqrt(13));
  pair.reference.position = { x: 2, y: 3, frame: 'ego' };
  sample = predictionErrors([pair], anchor).samples[0]; close(sample.longitudinal, 2); close(sample.lateral, 3);
  assert.equal(predictionErrors([pair], undefined, .7).samples[0].planar, undefined);
});

test('recorded optimized values take priority and raw x supplies a missing residual', () => {
  const f = fixture(9), m = matrices(false);
  m.dy[1][4] = 3; m.dy[1][5] = 4; m.x[1][6] = .25; m.dy[1][7] = NaN;
  f.control.debug.simple_mpc_debug.raw_input_debug.acado_information = [
    table('acadoVariables.y', m.y), table('acadoWorkspace.Dy', m.dy), table('acadoVariables.x', m.x),
  ];
  f.control.debug.simple_mpc_debug.optimized_trajectory[1].a = -.25;
  f.control.debug.simple_mpc_debug.optimized_trajectory[1].v = 0;
  const [row, pair] = [predict(snapshot(f)).samples[1], snapshot(f).prediction[1]];
  close(row.speed, 2); close(row.acceleration, .25); close(row.rear, -.25 * deg);
  assert.equal(pair.target.position?.frame, 'map');
});

test('legacy reverse planning is normalized once and only the first fixed node has recorded steering', () => {
  const f = fixture(44, true, 'empty');
  const raw = f.control.debug.simple_mpc_debug.raw_input_debug;
  raw.solver_reference_point = { x_m: 1, y_m: 0, velocity_mps: -3, acceleration_mps2: -.4, front_wheel_angle_rad: .2, rear_wheel_angle_rad: -.25 };
  for (const p of f.plan.trajectory_point) { p.v = 3; p.a = .4; }
  for (const p of f.control.debug.simple_mpc_debug.optimized_trajectory) p.a = -.2;
  const s = snapshot(f), rows = predict(s).samples;
  close(rows[0].longitudinal, 1); close(rows[0].lateral, 0);
  assert.equal(rows.length, 31);
  for (const row of rows) { close(row.speed, -1); close(row.acceleration, -.2); }
  close(rows[0].front, (.2 - .08) * deg); close(rows[0].rear, (-.25 + .04) * deg);
  assert(rows.slice(1).every(q => q.front === undefined && q.rear === undefined));
});

test('inferred reverse wheel angles supplement missing data, preserve a recorded zero and skip stops', () => {
  const front = .13, rear = -.09, lf = 1.5, lr = 3.6;
  const slip = Math.atan((lr * Math.tan(front) + lf * Math.tan(rear)) / (lf + lr));
  const curvature = Math.cos(slip) * (Math.tan(front) - Math.tan(rear)) / (lf + lr);
  const backwardHeading = origin + slip + Math.PI;
  const pair: PredictionPair = {
    t: .3, reference: { front: 0, rear: 0 },
    target: { speed: -2, bodyHeading: origin, bodyCurvature: curvature }, axleDistances: [lf, lr],
  };
  const { samples, estimatedFrontCount, estimatedRearCount } = predictionErrors([pair], undefined, undefined, new Map([[.3, backwardHeading]]));
  assert.equal(samples[0].front, undefined); assert.equal(samples[0].rear, undefined);
  close(samples[0].frontWithEstimate, -front * deg); close(samples[0].rearWithEstimate, -rear * deg);
  assert.equal(estimatedFrontCount, 1); assert.equal(estimatedRearCount, 1);
  pair.target.front = 0;
  let row = predictionErrors([pair], undefined, undefined, new Map([[.3, backwardHeading]])).samples[0];
  close(row.frontWithEstimate, 0); close(row.rearWithEstimate, -rear * deg);
  pair.target.speed = 0;
  row = predictionErrors([pair], undefined, undefined, new Map([[.3, backwardHeading]])).samples[0];
  assert.equal(row.rearWithEstimate, undefined); close(row.frontWithEstimate, 0);
});

test('failed solves, missing residuals, mismatched time grids and unconfirmed plan sources remain missing', () => {
  for (const kind of ['failed', 'idle']) assert.equal(snapshot(fixture(77, false, kind)).prediction.length, 0);
  const partial = snapshot(fixture(77, false, 'partial'));
  assert.equal(predict(partial).samples.filter(q => finite(q.front)).length, 10);
  const f = fixture(77, false);
  f.control.debug.simple_mpc_debug.optimized_trajectory.forEach((p: any, i: number) => { p.relative_time = i * .2; });
  const mismatched = predict(snapshot(f)).samples;
  assert.equal(mismatched.filter(q => finite(q.front)).length, 0);
  const noPlan = fixture(99, true, 'empty');
  const s = adaptCycle({ id: 'm', index: 0, file: 0, t: 0, logNs: '0', seq: 99 }, noPlan.control,
    [{ role: 'planning', mode: 'time', stale: false, data: noPlan.plan }], DEFAULT_PROFILE);
  assert(predict(s).samples.every(q => q.speed === undefined && q.planar === undefined));
});
