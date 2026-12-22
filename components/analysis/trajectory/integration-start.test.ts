import assert from 'node:assert/strict';
import test from 'node:test';
import { fixture, snapshot } from '../../../testing/fixtures/travel-fixture';
import { DEFAULT_PROFILE, validateProfile } from '../../../analyzer/common/profile';
import { integrationSettingKeys } from '../../contracts/types';
import { wrap } from '../../../base/util';

function origins(reverse = false) {
  const f = fixture(50, reverse, 'empty'), stamp = f.plan.header.timestamp_sec, sign = reverse ? -1 : 1;
  f.plan.trajectory_point = [-.5, 0, .5, 1, 1.5].map(t => ({
    relative_time: t, v: 2, a: 0, da: 0, path_point: { x: 2 * t, y: 3, theta: 0, s: 2 * t - 1, kappa: 0 },
  }));
  f.plan.debug = { cilqr_data: { x0: { x: 1, y: 3, theta: 0, v: 2, a: 0, jerk: 0, kappa: 0, dkappa: 0 } } };
  const match = (t: number, x: number, y: number) => ({ absolute_timestamp_sec: stamp + t, x_m: x, y_m: y,
    traj_heading_rad: reverse ? Math.PI : 0, velocity_mps: sign * 2, acceleration_mps2: 0, jerk_mps3: 0, curvature_per_m: 0 });
  const raw = f.control.debug.simple_mpc_debug.raw_input_debug;
  raw.trajectory_match = { time_match_point: match(0, 0, 4), position_match_point: match(.25, .5, 5) };
  return f;
}
const close = (v: number | null | undefined, expected: number) => assert(v != null && Math.abs(v - expected) < 1e-9, `${v} ≠ ${expected}`);

test('all three starts give the same time to XY, both headings and signed speed; reverse moves along the recorded path', () => {
  for (const reverse of [false, true]) {
    const s = snapshot(origins(reverse));
    for (const [mode, t0, x0, y0] of [['planning', .5, 1, 3], ['time', 0, 0, 4], ['position', .25, .5, 5]] as const) {
      const group = s.planningIntegrals[mode], speed = s.speed.integrated[mode];
      close(group.start, t0);
      const first = group.coordinates.points[0], last = group.coordinates.points.at(-1)!;
      close(first.t, t0); close(first.x, x0); close(first.y, y0);
      close(last.x, x0 + 2 * (last.t - t0)); close(last.y, y0);
      for (const h of group.headings) { close(h.t[0], t0); assert.equal(h.quality, 'reconstructed'); }
      close(wrap(group.headings[0].values[0]! - (reverse ? Math.PI : 0)), 0);
      close(group.headings[1].values[0], 0); close(speed.initial?.t, t0); close(speed.initial?.v, reverse ? -2 : 2);
      assert.equal(speed.points[1].jerkMethod, mode === 'planning' ? 'x0' : 'match');
    }
  }
});

test('a start before the visible window accumulates to zero including an angle wrap', () => {
  const f = origins(), match = f.control.debug.simple_mpc_debug.raw_input_debug.trajectory_match.time_match_point;
  match.absolute_timestamp_sec -= .5; match.traj_heading_rad = 3.13; match.curvature_per_m = .2;
  for (const p of f.plan.trajectory_point) p.path_point.kappa = .2;
  const group = snapshot(f).planningIntegrals.time;
  close(group.start, -.5);
  for (const h of group.headings) { close(h.t[0], 0); close(h.values[0], wrap(3.13 + .4 * .5)); }
  close(group.coordinates.points[0].t, 0); assert(group.coordinates.points[0].x! < -.9);
});

test('partial x0 fields affect only the integrals that use them; the selected origin is never substituted', () => {
  const f = origins(), x0 = f.plan.debug.cilqr_data.x0;
  delete x0.dkappa;
  let s = snapshot(f);
  assert.equal(s.planningIntegrals.planning.coordinates.source.quality, 'reconstructed');
  close(s.planningIntegrals.planning.coordinates.steps[1]?.input.dkappa, 0);
  assert(s.planningIntegrals.planning.headings.every(h => h.quality === 'reconstructed'));
  close(s.speed.integrated.planning.initial?.v, 2);
  f.plan.debug = { planning_data: { cilqr_data: { x0 } } };
  s = snapshot(f); assert.equal(s.planningIntegrals.planning.coordinates.source.path, 'debug.planning_data.cilqr_data.x0');
  x0.x = 55;
  s = snapshot(f); assert.match(s.speed.integrated.planning.issue!, /零里程/);
  assert(s.planningIntegrals.planning.headings.every(h => h.quality === 'unavailable'));
  assert(s.planningIntegrals.position.coordinates.points.length);
});

test('three v1 preferences default independently and an existing speed selection survives import', () => {
  const profile = structuredClone(DEFAULT_PROFILE);
  for (const key of integrationSettingKeys) assert.equal(profile.defaults[key], 'planning');
  const legacy = JSON.parse(JSON.stringify(profile));
  delete legacy.defaults.trajectoryIntegrationAnchor; delete legacy.defaults.headingIntegrationAnchor;
  legacy.defaults.speedIntegrationAnchor = 'time';
  const migrated = validateProfile(legacy);
  assert.deepEqual(integrationSettingKeys.map(k => migrated.defaults[k]), ['planning', 'planning', 'time']);
  migrated.defaults.trajectoryIntegrationAnchor = 'time'; migrated.defaults.headingIntegrationAnchor = 'position';
  const cycle = snapshot(origins(), migrated);
  close(cycle.integratedPlanning[0].t, 0);
  close(cycle.series.find(s => s.key === 'planning_integrated_body')!.t[0], .25);
  for (const key of integrationSettingKeys) {
    const invalid = JSON.parse(JSON.stringify(migrated)); invalid.defaults[key] = '__proto__';
    assert.throws(() => validateProfile(invalid), /积分起点配置无效/);
  }
});
