import assert from 'node:assert/strict';
import test from 'node:test';
import type {Series} from '../../contracts/types';
import {DEFAULT_PROFILE} from '../../../analyzer/common/profile';
import {fixture, snapshot} from '../../../testing/fixtures/travel-fixture';
import {controlDirection, continuousDegrees, degrees, displayNodes, gearDirection, projectHeading, rangeHeadingSeries, type RangeHeadingRow} from './display';
import {displayHeadingErrors} from './travel-heading';

function near(value: number | null | undefined, expected: number) {
  assert(value != null && Math.abs(value - expected) < 1e-8, String(value) + ' vs ' + expected);
}
function sample(reverse = true) {
  const f = fixture(1, reverse, 'empty');
  f.plan.need_diagonal = true;
  const debug = f.control.debug.simple_mpc_debug.raw_input_debug;
  debug.initial_state.body_heading_rad = 0;
  for (const q of f.plan.trajectory_point) {
    q.path_point.theta = 30 / degrees;
    q.diagonal_heading = 10 / degrees;
    q.v = 2;
  }
  return f;
}

test('map preserves published angles and ego uses the forward-facing axis in both gears', () => {
  for (const reverse of [true, false]) {
    const f = sample(reverse);
    for (const override of [0, Math.PI / 2, Math.PI]) {
      const p = structuredClone(DEFAULT_PROFILE);
      for (const k of ['planBody','planTravel','targetBody','referenceBody','referenceTravel']) p.bindings[k].reverseOffset = override;
      const s = snapshot(f, p);
      for (const [key, expected, path] of [['planning_body',10,'diagonal_heading'],['planning_travel',30,'path_point.theta']] as const) {
        const series = s.headingDisplay.series.find(v => v.key === key)!;
        const map = displayNodes(series,'map')[0], ego = displayNodes(series,'ego',0)[0];
        near(map.degrees,expected);
        near(ego.degrees,expected - (reverse ? 180 : 0));
        near(map.rawHeading! * degrees,expected);
        assert.equal(map.rawFrame,'map');
        assert.equal(map.rawPath,'trajectory_point[].' + path);
      }
      if (reverse) near(s.planning[0].travel!,Math.atan2(Math.sin(30/degrees+override),Math.cos(30/degrees+override)));
    }
  }
});

test('normal, unknown mode and legacy crab resolve the actual contributing field including zero', () => {
  const f = sample();
  const body = () => displayNodes(snapshot(f).headingDisplay.series.find(s => s.key === 'planning_body')!, 'map')[0];
  f.plan.need_diagonal = false;
  near(body().degrees,30);
  delete f.plan.need_diagonal;
  assert.equal(body().rawPath,'trajectory_point[].path_point.theta');
  f.plan.need_diagonal = true;
  f.plan.diagonal_heading = 0;
  delete f.plan.trajectory_point[0].diagonal_heading;
  near(body().degrees,0);
  assert.equal(body().rawPath,'diagonal_heading');
  delete f.plan.diagonal_heading;
  assert.equal(body().degrees,null);
  f.plan.trajectory_point[0].diagonal_heading = 0;
  f.plan.diagonal_heading = 1;
  assert.equal(body().rawPath,'trajectory_point[].diagonal_heading');
  near(body().degrees,0);
});

test('unknown direction, zero speed, conflicts and missing frame origins are independent', () => {
  assert.equal(gearDirection('GEAR_NEUTRAL'),undefined);
  assert.equal(gearDirection(1),'reverse');
  assert.equal(controlDirection('reverse',0),'reverse');
  assert.equal(controlDirection(undefined,-2),'reverse');
  assert.equal(controlDirection(undefined,0),undefined);
  assert.equal(controlDirection('reverse',1),undefined);
  assert.equal(projectHeading(1,'vehicle',undefined,'map'),null);
  near(projectHeading(1,'vehicle',undefined,'ego',1),0);
  near(projectHeading(1,'planning',undefined,'map'),1);
  assert.equal(projectHeading(1,'planning',undefined,'ego',0),null);
  assert.equal(projectHeading(1,'vehicle','forward','ego'),null);
  const f = sample();
  delete f.plan.gear;
  const s = snapshot(f).headingDisplay.series.find(v => v.key === 'planning_travel')!;
  near(displayNodes(s,'map')[0].degrees,30);
  assert.equal(displayNodes(s,'ego',0)[0].degrees,null);
});

test('published map angles unwrap continuously from the first raw branch and start afresh after gaps', () => {
  const f = sample();
  const rows = f.plan.trajectory_point;
  rows[0].path_point.theta = 179 / degrees;
  rows[1].path_point.theta = -179 / degrees;
  delete rows[2].path_point.theta;
  rows[3].path_point.theta = 190 / degrees;
  const s = snapshot(f).headingDisplay.series.find(v => v.key === 'planning_travel')!;
  const map = displayNodes(s,'map');
  near(map[0].degrees,179); near(map[1].degrees,181);
  near(map[1].rawHeading! * degrees,-179);
  assert.equal(map[2].degrees,null); near(map[3].degrees,190);
  assert.deepEqual(continuousDegrees([0,Math.PI,null],[false,true,false]),[0,180,null]);
});

test('crab integration at all three anchors follows the same policy without the legacy offsets', () => {
  const f = sample();
  const q = f.plan.trajectory_point[0];
  f.plan.debug = {cilqr_data:{x0:{x:q.path_point.x,y:q.path_point.y,theta:10/degrees,v:2,kappa:0,a:0,dkappa:0}}};
  const match = {absolute_timestamp_sec:f.plan.header.timestamp_sec,relative_time_sec:0,
    traj_heading_rad:-150/degrees, velocity_mps:-2, curvature_per_m:0};
  f.control.debug.simple_mpc_debug.raw_input_debug.trajectory_match = {time_match_point:match,position_match_point:match};
  const p = structuredClone(DEFAULT_PROFILE);
  p.bindings.planBody.reverseOffset = Math.PI / 3;
  p.bindings.planTravel.reverseOffset = Math.PI / 3;
  const result = snapshot(f,p);
  for (const pair of Object.values(result.headingDisplay.integrated)) {
    const map = pair.map(s => displayNodes(s,'map')[0]);
    near(map[0].degrees,10); near(map[1].degrees,30);
    assert.equal(map[0].rawHeading,undefined);
    near(displayNodes(pair[0],'ego',0)[0].degrees,-170);
    near(displayNodes(pair[1],'ego',0)[0].degrees,-150);
  }
});

test('signed solver references and geometric XY estimates convert once and compare on a common axis', () => {
  const f = sample();
  const p = structuredClone(DEFAULT_PROFILE);
  const d = f.control.debug.simple_mpc_debug;
  d.raw_input_debug.solver_reference_point = {traj_heading_rad:-150/degrees,body_heading_rad:-170/degrees,velocity_mps:-2};
  const result = snapshot(f,p);
  const series = (key: string) => result.headingDisplay.series.find(v => v.key === key)!;
  near(displayNodes(series('reference_travel'),'map')[0].degrees,30);
  near(displayNodes(series('reference_body'),'ego',0)[0].degrees,-170);
  const fill = new Map([[.1,30/degrees]]);
  const n = displayNodes(series('target_travel'),'ego',0,fill)[1];
  // The fixed initial state supports t=0. Only the next node needs a tangent.
  assert.equal(n.quality,'estimated');
  near(n.value! * degrees,-150);
  near(n.degrees,210);
  assert.equal(n.rawHeading,undefined);
  near(displayHeadingErrors(series('reference_travel'), series('target_travel'),fill).errors.at(-1),0);
});

test('interval heading keeps the selected origin, breaks map gear changes, and leaves physical samples intact', () => {
  const rows: RangeHeadingRow[] = ['forward','reverse',null,'reverse'].map((dir, i) => ({
    id: String(i), fileIndex: 0, time: i, bodyReference: 178, bodyState: 178+i, rawBody: 1,
    stateDirection: dir as RangeHeadingRow['stateDirection'], referenceDirection: dir as RangeHeadingRow['referenceDirection'],
  }));
  const prior = structuredClone(rows);
  const map = rangeHeadingSeries(rows,'bodyState','map','map');
  assert.deepEqual(map.starts,[false,true,true,true]);
  near(map.values[0],178); near(map.values[1],-1); assert.equal(map.values[2],null); near(map.values[3],1);
  const ego = rangeHeadingSeries(rows,'bodyState','map','ego',179/degrees);
  ego.values.forEach((v,i) => near(v,i-1));
  const raw = rangeHeadingSeries(rows,'rawBody','ego','ego',179/degrees);
  raw.values.forEach((v,i) => near(v,i));
  assert.deepEqual(rows,prior);
});

test('a remapped ego planning angle needs only its own orientation to recover map axes', () => {
  const f = sample();
  f.plan.plan_yaw = 1;
  const p = structuredClone(DEFAULT_PROFILE);
  p.bindings.planningAnchorHeading.path = 'plan_yaw';
  p.bindings.planBody.frame = 'ego';
  const series = snapshot(f,p).headingDisplay.series.find(v => v.key === 'planning_body')!;
  const first = displayNodes(series,'map')[0];
  near(first.degrees,10+degrees);
  near(first.rawHeading! * degrees,10);
  assert.equal(first.rawFrame,'ego');
});

test('a geometric tangent can fill a map-only gap without fabricating a raw source or a direction', () => {
  const s: Series = {key: 'target_travel', label: '', note: '', t: [0], values: [0], quality: 'recorded',
    evidence: [{basis: 'vehicle', quality: 'recorded', source: 'local solver axis', rawHeading: 0, rawFrame: 'ego'}], allowXY: true};
  const tangents = new Map([[0,30/degrees]]);
  const map = displayNodes(s,'map',0,tangents)[0], ego = displayNodes(s,'ego',0,tangents)[0];
  near(map.degrees,30); assert.equal(map.quality,'estimated'); assert.equal(map.rawHeading,undefined);
  near(ego.degrees,0); assert.equal(ego.quality,'recorded'); assert.equal(ego.rawHeading,0);
  assert.equal(displayNodes(s,'map',0)[0].degrees,null);
});
