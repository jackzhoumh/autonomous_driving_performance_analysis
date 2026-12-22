import assert from 'node:assert/strict';
import test from 'node:test';
import {nearestReading,distributionPoint} from './chart-readout';
import type {Curve} from './chart';

test('XY overlays match physical time, not x, with ties to the earlier node',()=>{
  const points=[{x:5,t:0,y:0},{x:2,t:.2,y:12},{x:3,t:.3,y:14}];
  assert.equal(nearestReading(points,.1),points[0]);
  assert.equal(nearestReading(points,.25),points[1]);
  assert.equal(nearestReading(points,-1),undefined);
  assert.equal(nearestReading(points,.31),undefined);
  const base=1_700_000_000.3374834, peer=base-.020145893096923828;
  const q={x:101,t:1.0097167205810549,y:200};
  assert.equal(nearestReading([q],.989570827484131+(base-peer)),q);
});
test('gaps stay empty, duplicate message IDs select the actual sample and zero survives',()=>{
  const p=[{x:1,y:NaN},{x:1,y:0,rowId:'a'},{x:1,y:3,rowId:'b'},{x:2,y:1,breakBefore:true},{x:3,y:NaN}];
  assert.equal(nearestReading(p,1),p[1]);
  assert.equal(nearestReading(p,1,{x:1,y:5,rowId:'b'}),p[2]);
  assert.equal(nearestReading(p,1.1),undefined);
  assert.equal(nearestReading(p,2.7),undefined);
  assert(Number.isNaN(nearestReading(p,3)?.y));
});
test('distribution readouts respect half-open bins, kernel samples and the mass at zero',()=>{
  const curve:Curve={id:'test',label:'test',color:'black',mark:'bins',
    points:[{x:.5,y:.5,low:0,high:1},{x:1.5,y:1,low:1,high:2}]};
  assert.equal(distributionPoint(curve,1),curve.points[1]);
  assert.equal(distributionPoint(curve,2),curve.points[1]);
  assert.equal(distributionPoint({...curve,mark:'density'},1)?.y,.75);
  const cdf:Curve={...curve,mark:'cdf',total:4,points:[{x:0,y:0,count:0},{x:0,y:25,count:1},{x:1,y:100,count:4}]};
  assert.equal(distributionPoint(cdf,0)?.count,1);
  assert.equal(distributionPoint(cdf,.7)?.y,25);
  assert.equal(distributionPoint(cdf,1)?.y,100);
});
