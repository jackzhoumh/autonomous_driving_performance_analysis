import test from 'node:test';
import assert from 'node:assert/strict';
import { readSolverDump } from './acado-snapshot';
import { recordedCosts, readRecordedMpc } from './recorded';
import { compareMpc } from './comparison';
import { readOverrides } from './parameters';
import { DEFAULT_PROFILE } from '../../../analyzer/common/profile';
import { mpcCostKeys } from './cost';
import type { MpcSolveResult } from './solver';
import type { CycleSnapshot } from '../../contracts/types';

function block(name: string, rows: number[][]) {
  return name + ': (Size ' + rows.length * rows[0]!.length + ')\n[\n' + rows.map(row=>row.join(' ')).join('\n') + '\n]';
}
const rows = (height:number,width:number,v:number) => Array.from({length:height},()=>Array(width).fill(v));
const diag = (v:number) => rows(10,10,0).map((row,i)=>{row[i]=v;return row;});
function cycle(status: object, dump: string[] = []) {
  return {meta:{id:'f0:ctrl1',seq:727},raw:{debug:{simple_mpc_debug:{raw_input_debug:{solver_status:status,acado_information:dump}}}},
    target:[{t:0,body:1}],reference:[],trajectorySources:{target:{quality:'recorded'},reference:{quality:'unavailable'}}} as unknown as CycleSnapshot;
}
const data = [block('acadoWorkspace.Dy',rows(30,13,2)),block('acadoVariables.W',rows(30,13,1)),block('acadoWorkspace.DyN',rows(1,10,3)),block('acadoVariables.WN',diag(2))];

test('raw solver status preserves false, zero, attempts and QP NWSR; no full snapshot needed', () => {
  const r=readRecordedMpc(cycle({attempted:true,succeeded:true,attempt_count:1,iterations:0,objective:0,kkt:0}),DEFAULT_PROFILE);
  assert.equal(r.summary.objective,0);assert.equal(r.summary.kkt,0);assert.equal(r.summary.workingSetRecalculations,0);
  assert.equal(r.summary.attemptCount,1);assert.equal(r.trajectory.length,1);assert.deepEqual(r.costComponents,{});
  const idle=readRecordedMpc(cycle({attempted:false,succeeded:false,attempt_count:0,objective:12},data),DEFAULT_PROFILE);
  assert.equal(idle.summary.objective,undefined);assert.equal(idle.summary.attemptCount,0);assert.deepEqual(idle.costComponents,{});assert.equal(idle.trajectory.length,0);
  const missing=readRecordedMpc(cycle({}),DEFAULT_PROFILE);
  assert.equal(missing.summary.succeeded,undefined);assert.equal(missing.summary.objective,undefined);
  const failed=readRecordedMpc(cycle({attempted:true,succeeded:false,kkt:100,objective:100,feedback_status:32}),DEFAULT_PROFILE);
  assert(failed.objectiveLimited && failed.kktLimited);assert.equal(failed.summary.feedback,32);assert.deepEqual(failed.trajectory,[]);
});
test('snapshot costs use all nodes, real variable weights, separate terminal and printing precision', () => {
  const r=readRecordedMpc(cycle({attempted:true,succeeded:true,objective:870.00001},['ACADO_PRINT_PRECISION: 5',...data]),DEFAULT_PROFILE);
  assert.equal(r.costComponents.x,69);assert.equal(r.costComponents.rearRate,60);assert.equal(r.componentTotal,870);assert.equal(r.mismatch,false);
  const partial=recordedCosts(readSolverDump(data.slice(0,2),true)).parts;
  assert.equal(partial.frontRate,60);assert.equal(partial.body,undefined);
  const invalid=readSolverDump(['ACADO_NX: 9',...data],true);
  assert.deepEqual(recordedCosts(invalid).parts,{});
  const two=readSolverDump(['Print MPC Internal Information.','Print MPC Internal Information.',...data],true);
  assert.deepEqual(recordedCosts(two).parts,{});
  const dupe=readSolverDump([...data,block('acadoWorkspace.Dy',rows(30,13,0))],true);
  assert.deepEqual(recordedCosts(dupe).parts,{});
});
test('mismatched recorded target time grid still exposes the raw objective but excludes the snapshot', () => {
  const s=cycle({attempted:true,succeeded:true,objective:12},data);
  s.raw.debug.simple_mpc_debug.optimized_trajectory=[{relative_time:0},{relative_time:.2}];
  const r=readRecordedMpc(s,DEFAULT_PROFILE);
  assert.equal(r.summary.objective,12);assert.deepEqual(r.costComponents,{});
  assert.match(r.snapshotWarning!,/时间网格/);
});
test('uses recorded solver states when a successful cycle only carries a snapshot', () => {
  const s=cycle({attempted:true,succeeded:true},[block('acadoVariables.x',rows(31,7,1))]);s.target=[];
  const record=readRecordedMpc(s,DEFAULT_PROFILE);
  assert.equal(record.targetFrame,'ego');assert.equal(record.trajectory.length,31);assert.equal(record.trajectory[30]!.t,3);
});

test('precision check accounts for subtracting two rounded states and references', () => {
  const source = rows(31,7,0);source.forEach(row=>row[0]=1000.01);
  const target = rows(30,13,0);target.forEach(row=>row[0]=1000);
  const terminal=rows(1,10,0);terminal[0]![0]=1000;
  const blocks=[block('acadoVariables.x',source),block('acadoVariables.y',target),block('acadoVariables.yN',terminal),
    block('acadoVariables.od',rows(31,2,3)),block('acadoVariables.u',rows(30,3,0)),block('acadoVariables.W',rows(30,13,1)),block('acadoVariables.WN',diag(1))];
  const r=readRecordedMpc(cycle({succeeded:true,objective:.0017},blocks),DEFAULT_PROFILE);
  assert.equal(Object.keys(r.costComponents).length,13);assert.equal(r.mismatch,false);
  assert.equal(readRecordedMpc(cycle({succeeded:true,objective:1},blocks),DEFAULT_PROFILE).mismatch,true);
});

test('cross-source differences use verified channel objectives and preserve real zero', () => {
  const record=readRecordedMpc(cycle({succeeded:true,attempted:true,objective:870},data),DEFAULT_PROFILE);
  const basis=Object.fromEntries(mpcCostKeys.map(k=>[k,'same']));
  const run={cycle:record.cycle,comparisonBasis:basis,summary:{objective:870,success:true,costComponents:record.costComponents}} as unknown as MpcSolveResult;
  assert.equal(compareMpc(record,run).total,0);assert.equal(compareMpc(record,run).parts.body,0);
  basis.body='different';assert.equal(compareMpc(record,run).total,undefined);assert.equal(compareMpc(record,run).parts.body,undefined);
  assert.equal(compareMpc(record,run).parts.speed,0);basis.body='unknown';assert.equal(compareMpc(record,run).reason,'口径未核实');
  assert.equal(compareMpc({...record,objectiveLimited:true},run).reason,'录包值可能已限幅');
  assert.equal(compareMpc(record,{...run,cycle:{...run.cycle,id:'another file'}}).total,undefined);
});
test('override draft accepts individual inherited weights and zero, rejects invalid shapes and numbers', () => {
  assert.deepEqual(readOverrides({q:null,r:[null,0,null],rearRateUpper:null}),{r:[null,0,null]});
  for(const v of [{r:[1,2]}, {r:[0,-1,2]}, {q:'bad'}, {foo:1}, {maxWheel:Infinity}, {maxWheel:0}, {jerkLower:'2'}]) assert.throws(()=>readOverrides(v));
});
