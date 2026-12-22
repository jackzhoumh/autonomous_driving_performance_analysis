import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_PROFILE, validateProfile } from '../../../analyzer/common/profile';
import { readSolverDump, dumpRow } from '../mpc/acado-snapshot';
import {planningWindow} from '../trajectory/planning-motion';
import { integratePlanningHeadings, optionalTangents, shownNode, travelErrors } from './travel-heading';
import { fixture, matrices, recordSpec, snapshot, table } from '../../../testing/fixtures/travel-fixture';
import { wrap } from '../../../base/util';
import type { CycleSnapshot } from '../../contracts/types';
const near=(a:number|null|undefined,b:number,tol=1e-6)=>assert(a!=null && Math.abs(wrap(a-b))<tol, `${a} versus ${b}`);
const getSeries=(s:CycleSnapshot,k:string)=>s.series.find(q=>q.key===k)!;
test('trajectory provenance distinguishes recorded points, reconstructed times and unavailable targets', () => {
  const f = fixture(41);
  const profile = structuredClone(DEFAULT_PROFILE);
  profile.bindings.referencePoints.path = 'recorded_reference';
  f.control.recorded_reference = [{ relative_time: 0, x_m: 0, y_m: 0 }, { relative_time: .1, x_m: 1, y_m: .1 }];
  const recorded = snapshot(f, profile);
  assert.equal(recorded.trajectorySources.reference.quality, 'recorded');
  assert.equal(recorded.trajectorySources.reference.binding, 'referencePoints');
  assert.equal(recorded.trajectorySources.target.quality, 'recorded');
  delete f.control.recorded_reference[1].relative_time;
  const targets = f.control.debug.simple_mpc_debug.optimized_trajectory;
  delete targets[1].relative_time;
  const rebuilt = snapshot(f, profile);
  assert.equal(rebuilt.reference[1].t, .1);
  assert.equal(rebuilt.trajectorySources.reference.quality, 'reconstructed');
  assert.equal(rebuilt.trajectorySources.reference.binding, 'referencePoints');
  assert.equal(rebuilt.trajectorySources.target.quality, 'reconstructed');
  targets[1].relative_time = 0;
  const invalid = snapshot(f, profile);
  assert.equal(invalid.target.length, 0);
  assert.equal(invalid.trajectorySources.target.quality, 'unavailable');
  assert.match(invalid.trajectorySources.target.note, /非递增/);
});
for(const reverse of [false,true]) test('full ACADO reference and optimized stage/terminal directions, reverse='+reverse,()=>{
  const s=snapshot(fixture(40,reverse)), ref=getSeries(s,'reference_travel'),target=getSeries(s,'target_travel');
  assert.equal(s.series.length,8);assert.equal(ref.t.length,31);assert.equal(target.t.length,31);
  for(let i=0;i<31;i++){
    const v=recordSpec(i,reverse);
    near(ref.values[i],v.reference);near(target.values[i],v.target);
    assert.match(ref.evidence![i].source,i===30?/yN/:/y\[/);assert.match(target.evidence![i].source,i===30?/yN \+ DyN/:/y \+ Dy/);
  }
  assert.equal(travelErrors(ref,target).errors.length,31);
});
test('partial split ranges and missing residuals leave gaps; XY fills missing entries only',()=>{
  const s=snapshot(fixture(43,false,'partial')), ref=getSeries(s,'reference_travel'),t=getSeries(s,'target_travel');
  assert.equal(ref.values.filter(v=>v!=null).length,31);
  assert.equal(t.values.filter(v=>v!=null).length,10); assert.equal(t.values[30],null);
  const fill=optionalTangents(s.target,true);assert.equal(shownNode(t,9,fill).quality,'reconstructed');
  assert.equal(shownNode(t,10,fill).quality,'estimated');assert.equal(shownNode(t,10).value,null);
  assert.equal(travelErrors(ref,t,fill).estimatedCount,21);
});
test('optimized states use model axle distances and accepted text alone can supply all target nodes',()=>{
  const f=fixture(41,true), raw=f.control.debug.simple_mpc_debug.raw_input_debug;
  const m=matrices(true); raw.acado_information=[table('acadoVariables.x',m.x),table('acadoVariables.od',m.od)];
  f.control.debug.simple_mpc_debug.optimized_trajectory=[];
  const t=getSeries(snapshot(f),'target_travel');assert.equal(t.t.length,31);
  for(let i=0;i<=30;i++){near(t.values[i],recordSpec(i,true).target);assert.match(t.evidence![i].source,/x 优化状态.*od/);}
});
test('y alone supplies only the reference and the independently recorded fixed first node',()=>{
  const f=fixture(41,false,'yOnly'),s=snapshot(f),t=getSeries(s,'target_travel');
  assert.equal(t.values.filter(v=>v!=null).length,1);assert.match(t.evidence![0].source,/initial_state/);
  const ri=f.control.debug.simple_mpc_debug.raw_input_debug.initial_state;delete ri.front_wheel_angle_rad;
  assert.equal(getSeries(snapshot(f),'target_travel').values.filter(v=>v!=null).length,0);
});
test('a failed or unattempted cycle provides no optimized directions, even if stale data remain',()=>{
  for(const kind of ['failed','idle']){
    const s=snapshot(fixture(41,false,kind)),t=getSeries(s,'target_travel');
    assert(t.values.every(v=>v===null));assert.equal(t.allowXY,false);
    const fill=optionalTangents(s.target,true);assert.equal(shownNode(t,0,fill).value,null);
    if(kind==='idle')assert(getSeries(s,'reference_travel').evidence!.every(n=>!n.source.includes('acadoVariables')));
  }
});
test('direct point angle, structured slip, fixed x0 and configured paths honor frames and zero values',()=>{
  const p=structuredClone(DEFAULT_PROFILE);p.bindings.targetTravel.path='heading';p.bindings.targetSlip.path='beta';
  p.bindings.acadoInformation.path='custom.solver_log';
  const f=fixture(41,true),d=f.control.debug.simple_mpc_debug;f.control.custom={solver_log:d.raw_input_debug.acado_information};delete d.raw_input_debug.acado_information;
  d.optimized_trajectory[2].heading=0;
  let t=getSeries(snapshot(f,p),'target_travel');near(t.values[2],0);assert.equal(t.evidence![2].quality,'recorded');assert.match(t.evidence![3].source,/y \+ Dy/);
  f.control.custom.solver_log=[];d.optimized_trajectory[3].beta=0;
  t=getSeries(snapshot(f,p),'target_travel');near(t.values[3],d.optimized_trajectory[3].path_point.theta+Math.PI); assert.equal(t.values[4],null);
  const m=matrices(true); f.control.custom.solver_log=[table('acadoVariables.x0',[m.x[0]]),table('acadoVariables.od',m.od)];
  delete d.raw_input_debug.initial_state.front_wheel_angle_rad;
  t=getSeries(snapshot(f,p),'target_travel'); near(t.values[0],recordSpec(0,true).target);assert.match(t.evidence![0].source,/x0/);
});
test('wrong dimensions, unclosed blocks, conflicts and overflow preserve only independently valid rows',()=>{
  const m=matrices(false),key='acadoVariables.y' as const;
  const part=table(key,m.y,3,8,true),other=structuredClone(m.y);other[4][2]+=1;
  assert(!dumpRow(readSolverDump('ACADO_N: 17\n'+part),key,3));
  assert(!dumpRow(readSolverDump(part.replace(']','')),key,3));
  assert(!dumpRow(readSolverDump(part.replace('Size 390','Size 389')),key,3));
  const d=readSolverDump([part,table(key,other,4,5,true)]);
  assert(d.warning && !dumpRow(d,key,4) && dumpRow(d,key,3) && dumpRow(d,key,5));
  const invalid=table(key,m.y,3,4,true).replace(m.y[3][2].toExponential(5),'overflow');
  assert(Number.isNaN(dumpRow(readSolverDump(invalid),key,3)?.[2]));
});
test('snapshot time-grid mismatch cannot overwrite recorded direct angles',()=>{
  const f=fixture(41,false),d=f.control.debug.simple_mpc_debug;
  d.optimized_trajectory.forEach((p:any,i:number)=>p.relative_time=i*.2);
  const s=snapshot(f),t=getSeries(s,'target_travel');assert.equal(t.values.filter(v=>v!=null).length,1);assert(s.notes.some(n=>n.includes('时间网格')));
});
test('stationary geometry never produces a tangent fallback; paired errors take the shortest arc',()=>{
  assert.equal(optionalTangents([{t:0,x:0,y:0,speed:0},{t:.1,x:1,y:0,speed:0}],true).size,0);
  const s=snapshot(fixture(41)),ref=getSeries(s,'reference_travel'),t=getSeries(s,'target_travel');
  ref.values=[Math.PI-.01]; t.values=[-Math.PI+.01];ref.t=[0];t.t=[0];
  assert(Math.abs(travelErrors(ref,t).errors[0] + .02*180/Math.PI)<1e-9);
});

test('headings use signed segment-start motion with independent initial angles and clipped observations', () => {
  const points = [
    {t: -.2, speed: 2, kappa: .1, body: -.6, travel: .4, acceleration: 0, jerk: 0},
    {t: .2, speed: 4, kappa: .3, body: -.4, travel: .6, acceleration: 0, jerk: 0},
    {t: .7, speed: -2, kappa: .2, body: 2.4, travel: 2.3, acceleration: 0, jerk: 0},
    {t: 1.3, speed: 0, kappa: .2, body: 2.4, travel: 2.3, acceleration: 0},
  ];
  const [body, travel] = integratePlanningHeadings(planningWindow(points, 1,
    {path: 'x0', binding: 'cilqrInitialState', point: points[0]}));
  assert.deepEqual(body.t, [0, .2, .7, 1]);
  assert.deepEqual(travel.t, body.t);
  for (const [i, theta] of [.46, .56, 1.06, .94].entries()) {
    near(travel.values[i], theta);
    near(body.values[i], theta - 1);
  }
  assert.equal(body.quality, 'reconstructed');
  assert.equal(body.evidence![0].integration!.input.t, -.2);
  assert.equal(body.evidence![1].integration!.initial, -.6);
  near(body.evidence![2].integration!.delta, .5);
});

test('planning integration retains zero rates, wraps angles and stops before an unsupported difference', () => {
  const points = [
    {t: 0, speed: 1, kappa: .2, body: 3.13, travel: 0},
    {t: 1, speed: 0, kappa: .2},
    {t: 2, speed: 0, kappa: 0},
    {t: 3, speed: 1, body: 1, travel: 0},
    {t: 4, speed: 1, kappa: .4, body: .2},
    {t: 5, speed: 1, kappa: .4, travel: .3},
  ].map(point => ({...point, acceleration: 0, jerk: 0}));
  const [body, travel] = integratePlanningHeadings(planningWindow(points, 6,
    {path: 'x0', binding: 'cilqrInitialState', point: points[0]}));
  assert.deepEqual(body.t, [0, 1, 2]);
  near(body.values[1], wrap(3.33));
  near(body.values[2], wrap(3.33));
  near(travel.values[2], .2);
  assert.equal(travel.stoppedAt, 2);
  assert.match(body.issue!, /曲率/);
});

test('v1 profiles restore fixed heading names and preserve editable signal mappings', () => {
  const profile = structuredClone(DEFAULT_PROFILE);
  const prior = '规划输出期望轨迹航向角';
  profile.bindings.planTravel.label = profile.bindings.planTravel.meaning = prior;
  const { labels, ...editable } = profile;
  const migrated = validateProfile({ ...editable, labels: { planning_travel: prior } });
  assert.equal(migrated.labels.planning_travel, '规划输出轨迹航向角');
  assert.equal(migrated.bindings.planTravel.label, migrated.labels.planning_travel);
  assert.equal(migrated.bindings.planTravel.meaning, migrated.labels.planning_travel);
  assert.deepEqual(migrated.labels, labels);
  assert.equal(JSON.stringify(validateProfile(editable)), JSON.stringify(migrated));
  editable.bindings.planTravel.label = '自定义信号';
  const custom = { ...editable, labels: { ...Object.fromEntries(Object.keys(labels).map(key => [key, '旧名称'])), extra: '额外项' } };
  const normalized = validateProfile(custom);
  assert.deepEqual(normalized.labels, labels);
  assert.equal(normalized.bindings.planTravel.label, '自定义信号');
  const series = snapshot(fixture(41), custom).series;
  // Roads and the full-rate localization window are separate from the control snapshot.
  const {lane_line_heading, planning_reference_line_heading, localization_body, ...controlLabels} = labels;
  assert.equal(localization_body, '定位输出车身航向角');
  assert.equal(lane_line_heading,'车道线航向角');
  assert.equal(planning_reference_line_heading,'参考线航向角');
  assert.deepEqual(Object.fromEntries(series.map(s => [s.key, s.label])), controlLabels);
});
