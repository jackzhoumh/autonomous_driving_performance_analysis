import assert from 'node:assert/strict';
import test from 'node:test';
import protobuf from 'protobufjs';
import {DEFAULT_PROFILE} from '../../../analyzer/common/profile';
import {fixture,snapshot} from '../../../testing/fixtures/travel-fixture';
import {buildRoadHeadings,roadSeries} from './road-headings';
import {readRoadMap} from './road-map';
import {degrees,displayNodes} from './display';

function sample(xs:(number|undefined)[]=[0,.5,1,1.5,2],reverse=false) {
  const f=fixture(476,reverse);
  f.plan.trajectory_point=xs.map((x,i)=>({relative_time:i*.1,path_point:{x,y:0,theta:0}}));
  const points=[179,-179,-178].map((theta,x)=>({x,y:0,s:x,theta:theta/degrees}));
  f.plan.debug={planning_data:{path:[{name:'planning_reference_line',path_point:points}]}};
  return f;
}

const route={path:'debug.planning_data.routing.',data:{
  road:[{passage:[{segment:[{id:'a'}]}]}],
  road_points:[{x:2,y:0},{x:1,y:0},{x:1,y:0},{x:0,y:0}],
}};

async function map(end=2) {
  const type=protobuf.parse([
    'syntax="proto2";message Id{optional string id=1;}',
    'message P{optional double x=1; optional double y=2;}',
    'message Line{repeated P point=1;}message S{optional Line line=1;}',
    'message Curve{repeated S segment=1;}message L{optional Id id=1; optional Curve curve=2;}',
    'message M{repeated L lane=4;}',
  ].join('\n')).root.lookupType('M');
  const bytes=type.encode({lane:[{id:{id:'a'},curve:{segment:[{line:{point:[
    {x:0,y:0},{x:0,y:0},{x:end,y:0},
  ]}}]}}]}).finish();
  return readRoadMap(new File([Uint8Array.from(bytes)],'base_map.bin'));
}

test('segment-start matches exact vertices, angle interpolation wraps and raw evidence stays separate',()=>{
  const cycle=snapshot(sample());
  const result=buildRoadHeadings(cycle,DEFAULT_PROFILE);
  assert.equal(result.source,'reference');
  const [lane,ref]=roadSeries(result,'start');
  assert.deepEqual(lane.values,ref.values);
  assert.equal(lane.evidence![0].rawHeading,undefined);
  assert.deepEqual(ref.values.map(x=>Math.round(x!*degrees)),[179,179,-179,-179,-178]);
  const [other,smooth]=roadSeries(result,'interpolate');
  assert.deepEqual(other.values,smooth.values);
  assert.equal(smooth.evidence![1].quality,'reconstructed');
  assert.equal(smooth.evidence![1].rawHeading,undefined);
  assert.equal(smooth.evidence![2].quality,'recorded');
  assert.deepEqual(displayNodes(smooth,'map').map(n=>Number(n.degrees!.toFixed(2))),[179,180,181,181.5,182]);
});

test('binary map and routing fallback apply to the entire cycle, missing XY stays missing',async()=>{
  const cycle=snapshot(sample([0,undefined,1,2]));
  const m=await map();
  assert.equal(m.lanes.get('a')!.points.length,2);
  const result=buildRoadHeadings(cycle,DEFAULT_PROFILE,m,route);
  assert.equal(result.source,'map');
  assert.deepEqual(result.lane!.values,[0,null,0,0]);
  for (const incomplete of [undefined,await map(1.2),{...m,lanes:new Map()}]) {
    const r=buildRoadHeadings(cycle,DEFAULT_PROFILE,incomplete,route);
    assert.equal(r.source,'route');
    assert.equal(r.lane!.values[1],null);
    assert.equal(r.lane!.evidence![2].projection?.flipped,true);
    assert.equal(r.lane!.quality,'estimated');
    assert(Math.abs(r.lane!.values[0]!)<1e-12);
  }
  const mismatched=buildRoadHeadings(cycle,DEFAULT_PROFILE,{...m,version:'a'},{...route,data:{...route.data,map_version:'b'}});
  assert.equal(mismatched.source,'route');
  assert(mismatched.reasons.includes('地图版本不匹配'));
  const partial={...route,data:{...route.data,road_points:[{x:0,y:0},{x:1,y:0}]}};
  assert.equal(buildRoadHeadings(cycle,DEFAULT_PROFILE,undefined,partial).source,'reference');
  await assert.rejects(readRoadMap(new File(['invalid'],'base_map.bin')),/地图无效/);
});
test('no unrelated road, nearest unrestricted lane or body fallback is used',async()=>{
  const f=sample();
  delete f.plan.debug;
  const cycle=snapshot(f);
  const none=buildRoadHeadings(cycle,DEFAULT_PROFILE,await map());
  assert.equal(none.source,'none');
  assert(roadSeries(none,'start').every(s=>s.values.every(v=>v===null)));
  assert.equal(buildRoadHeadings(cycle,DEFAULT_PROFILE,undefined,route).source,'route');
  const rev=buildRoadHeadings(snapshot(sample([0,1,2],true)),DEFAULT_PROFILE,undefined,route);
  assert(displayNodes(rev.lane!,'ego',Math.PI).every(n=>Math.abs(n.degrees!)<1e-8));
});
test('failed projection and duplicate references are gaps, not connections across bad input',()=>{
  const f=sample();
  const path=f.plan.debug.planning_data.path[0];
  delete path.path_point[1].x;
  assert.equal(buildRoadHeadings(snapshot(f),DEFAULT_PROFILE).source,'none');
  path.path_point[1].x=1;
  f.plan.debug.planning_data.path.push(path);
  assert.equal(buildRoadHeadings(snapshot(f),DEFAULT_PROFILE).source,'none');
  const g=sample();
  const crossing={path:'',data:{road_points:[{x:0,y:-1},{x:2,y:1},{x:0,y:1},{x:2,y:-1}]}};
  assert.equal(buildRoadHeadings(snapshot(g),DEFAULT_PROFILE,undefined,crossing).source,'reference');
});

test('a projection just past a shared vertex belongs to the next segment',()=>{
  const f=sample([1+9e-7]);
  f.plan.trajectory_point[0].path_point.y=4.8;
  const path=f.plan.debug.planning_data.path[0].path_point;
  path[0].y=-.01;
  const r=buildRoadHeadings(snapshot(f),DEFAULT_PROFILE);
  assert.equal(r.reference.start.evidence![0].projection?.a.index,1);
  assert.equal(r.reference.start.values[0],path[1].theta);
});
