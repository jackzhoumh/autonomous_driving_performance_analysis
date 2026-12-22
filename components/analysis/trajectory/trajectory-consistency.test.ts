import assert from 'node:assert/strict';
import test from 'node:test';
import { comparePositions } from './consistency';
import type { Point, TrajectorySource } from '../../contracts/types';
import { fixture, snapshot } from '../../../testing/fixtures/travel-fixture';

const point = (t: number, x = t, y = 0): Point => ({ t, x, y });
function preview(points: Point[], timeBase = 100, horizon = 3) {
  const source: TrajectorySource = { timeBase, quality: 'recorded', note: 'unavailable' };
  return { planning: points, reference: points, target: points, horizon,
    trajectorySources: { planning: source, integratedPlanning: source, reference: source, target: source } };
}

test('position RMS is the time integral and the peak includes knots from either input', () => {
  const fixed = preview([point(0, 0), point(1, 0)]);
  for (const grid of [[0, 1], [0, .01, .02, .1, .95, 1]]) {
    const move = preview(grid.map(t => point(t, 3 * t, 4 * t)));
    for (const [a, b] of [[fixed, move], [move, fixed]]) {
      const r = comparePositions(a, b, 'target', false);
      assert.equal(r.duration, 1); assert.equal(r.count, grid.length);
      assert(Math.abs(r.rms! - 5 / Math.sqrt(3)) < 1e-12); assert.equal(r.maximum, 5);
    }
  }
  const turn = preview([point(0, 0), point(.25, -4), point(1, 0)]);
  assert.equal(comparePositions(fixed, turn, 'target', false).maximum, 4);
});

test('absolute clocks, map coordinates and per-cycle planning ranges govern the overlap', () => {
  const clock = 1_700_000_000, a = preview([-1, 0, 1, 2, 3].map(t => point(t)), clock, 2);
  const b = preview([-1, 0, 1, 2, 3].map(t => point(t, t + .5)), clock + .5, 1);
  const clipped = comparePositions(a, b, 'planning', false);
  assert.equal(clipped.duration, 1); assert.equal(clipped.rms, 0);
  assert.equal(comparePositions(a, b, 'planning', true).duration, 3.5);
  assert.equal(comparePositions(a, b, 'target', false).duration, 3.5);
});

test('gaps, isolated points, duplicate times, missing clocks and zero values remain distinguishable', () => {
  const full = preview([0, 1, 2, 3, 4].map(t => point(t)));
  const gaps = preview([point(0), point(1), { t: 2 }, point(3), point(4)]);
  assert.deepEqual(comparePositions(full, gaps, 'target', false), { count: 4, duration: 2, rms: 0, maximum: 0 });
  full.trajectorySources.planning.coordinateSupport = [[0, 1], [2, 4]];
  assert.equal(comparePositions(full, full, 'planning', true).duration, 3);
  const touch = preview([point(4), point(5)]);
  assert.deepEqual(comparePositions(full, touch, 'target', false), { count: 1, duration: 0, maximum: 0 });
  const missing = preview([point(5), point(6)]);
  assert.match(comparePositions(full, missing, 'target', false).issue!, /没有共同/);
  assert.match(comparePositions(full, preview([point(1), point(1)]), 'target', false).issue!, /非递增/);
  assert.match(comparePositions(full, preview([{ t: 1 }]), 'target', false).issue!, /坐标/);
  delete missing.trajectorySources.target.timeBase;
  assert.match(comparePositions(full, missing, 'target', false).issue!, /绝对时间/);
});

test('position matching and optimization use different absolute clocks, and missing solver time stays missing', () => {
  const f = fixture(7), raw = f.control.debug.simple_mpc_debug.raw_input_debug;
  const solve = raw.initial_state.control_timestamp_sec, match = solve + .25;
  raw.trajectory_match = { selected_mode: 'POSITION', position_match_point: { absolute_timestamp_sec: match } };
  delete f.plan.trajectory_point[5].relative_time;
  const cycle = snapshot(f);
  const sources = cycle.trajectorySources;
  assert.equal(sources.target.timeBase, solve); assert.equal(sources.reference.timeBase, match);
  assert.deepEqual(sources.planning.coordinateSupport, [[cycle.planning[0].t, cycle.planning[4].t], [cycle.planning[5].t, cycle.planning.at(-1)!.t]]);
  assert.deepEqual(sources.reference.coordinateSupport, sources.planning.coordinateSupport);
  assert(comparePositions(cycle, cycle, 'reference', false).duration! < cycle.reference.at(-1)!.t - .3);
  assert.equal(sources.planning.timeBase! + cycle.planning[0].t, f.plan.header.timestamp_sec);
  delete raw.initial_state.control_timestamp_sec;
  assert.equal(snapshot(f).trajectorySources.target.timeBase, undefined);
});
