import { build } from 'esbuild';
import {createHash} from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import assert from 'node:assert/strict';
import path from 'node:path';
import {pathToFileURL} from 'node:url';

async function buildAndLoad(entry, name) {
  const outfile = path.resolve('artifacts', name);
  await build({entryPoints: [entry], bundle: true, platform: 'node', format: 'esm',
    target: 'node22', loader: {'.wasm': 'binary'}, outfile, logLevel: 'silent'});
  return import(pathToFileURL(outfile).href);
}
const {solveSnapshot:recalculate} = await buildAndLoad('components/analysis/mpc/solver.ts', 'solver-node.mjs');
const solveSnapshot = (snapshot,profile,options) => recalculate(snapshot,profile,{...options,backend:'acado'});
const {DEFAULT_PROFILE} = await buildAndLoad('analyzer/common/profile.ts', 'profile-node.mjs');
const snapshot=JSON.parse(await fs.readFile('artifacts/cycle-23278.json','utf8'));
const bounds={maxSteerRate:.2618,maxJerk:5,minAcceleration:-2,maxAcceleration:1,maxWheel:.576,maxSlip:.576,maxLateralSpeed:2,maxCommon:.576,maxDifferential:.0873,speedFactor:1.1};
// Identical motion with an enum name or numeric reverse gear must feed
// identical signed references and bounds to the actual WASM backend.
async function reverseInputs(gear) {
  const frame=structuredClone(snapshot);
  const planning=frame.associations.find(item=>item.role==='planning').data;
  planning.gear=gear;
  const raw=frame.raw.debug.simple_mpc_debug.raw_input_debug;
  delete raw.acado_information;
  raw.initial_state.velocity_mps=-2;
  frame.reference=Array.from({length:31},(_,i)=>({t:i*.1,x:frame.anchor.x,y:frame.anchor.y,
    body:frame.anchor.heading,travel:frame.anchor.heading+Math.PI,bodyKappa:0,speed:2,acceleration:0,jerk:0}));
  return (await solveSnapshot(frame,DEFAULT_PROFILE,{variant:'baseline',multiplier:1,iterations:1,bounds})).effectiveInputs;
}
const numericReverse=await reverseInputs(1);
assert.deepEqual(numericReverse,await reverseInputs('GEAR_REVERSE'));
assert(numericReverse.reference.every(row=>Math.abs(row[3])<1e-12 && row[4]===-2));
assert(numericReverse.affineUpper.every(row=>row[0]===0));
const reports=[];
for(const variant of ['baseline','zero_rate','body_weight','smooth']){
 const result=await solveSnapshot(snapshot,DEFAULT_PROFILE,{variant,multiplier:10,iterations:8,bounds});
 assert(result.summary.success);assert(result.summary.converged);assert(result.summary.kkt<1e-10);
 assert.deepEqual(result.trace.map(s => s.iteration), Array.from({length:result.summary.iterations}, (_, i) => i + 1));
 for (const step of [result.initialCost, ...result.trace]) {
   const costs = Object.values(step.costComponents);
   assert.equal(costs.length, 13);
   assert(costs.every(Number.isFinite));
   assert(Math.abs(costs.reduce((sum, n) => sum + n, 0) - step.objective) < 1e-10);
 }
 assert.deepEqual(result.summary.costComponents, result.trace.at(-1).costComponents);
 if(variant==='baseline'){assert(Math.abs(result.summary.objective-.01112780866)<2e-6);assert(Math.abs(result.summary.bodyErrorDeg.min+.38774616)<.003);}
 if(variant==='smooth')assert(result.summary.bodyErrorDeg.rms<.02);
 console.log(JSON.stringify(result.summary));reports.push(result);
}
const limited=await solveSnapshot(snapshot,DEFAULT_PROFILE,{variant:'baseline',multiplier:10,iterations:1,bounds});
assert(limited.summary.success);assert.equal(limited.summary.converged,false);
assert.deepEqual(limited.initialCost, reports[0].initialCost);
assert.deepEqual(limited.trace[0], reports[0].trace[0]);
for (const step of reports[0].trace.slice(1, -1)) {
 const prefix = await solveSnapshot(snapshot, DEFAULT_PROFILE, {variant:'baseline', multiplier:10, iterations:step.iteration, bounds});
 assert.deepEqual(step.costComponents, prefix.summary.costComponents);
 assert.equal(step.objective, prefix.summary.objective);
}
const failed = await solveSnapshot(snapshot, DEFAULT_PROFILE, {
 variant:'baseline', multiplier:10, iterations:8, bounds:{ ...bounds, jerkLower:10, jerkUpper:10 },
});
assert.equal(failed.summary.success, false);
assert.equal(failed.trace.length, 1);
assert.notEqual(failed.trace[0].feedback, 0);
assert(Math.abs(Object.values(failed.trace[0].costComponents).reduce((sum, n) => sum + n, 0) - failed.trace[0].objective) < 1e-8);
// Exercise the recording layout written by acado_sprintInformation2, including
// per-stage diagonal W and the row-wise view of the split affine-bound arrays.
function printBlock(name, rows) {
 return 'acadoVariables.' + name + ': (Size ' + rows.length * rows[0].length + ')\n[\n' +
   rows.map(row=>row.join(' ')).join('\n') + '\n]';
}
const full = structuredClone(snapshot), frozen = structuredClone(reports[0].effectiveInputs);
frozen.weights[1][2] *= 2; frozen.weights[30][2] *= 3;
frozen.lower[5][0] = -.19; frozen.affineUpper[11][8] = .191; frozen.affineUpper[17][2] = .27;
const terminalW=frozen.weights[30].map((v,i)=>Array.from({length:10},(_,k)=>i===k?v:0));
const arrays={x0:[frozen.x0],od:frozen.od,y:frozen.reference.slice(0,30),yN:[frozen.reference[30].slice(0,10)],
 W:frozen.weights.slice(0,30),WN:terminalW,lbValues:frozen.lower,ubValues:frozen.upper,lbAValues:frozen.affineLower,ubAValues:frozen.affineUpper};
const raw=full.raw.debug.simple_mpc_debug.raw_input_debug;
raw.acado_information=Object.entries(arrays).map(([name,rows])=>printBlock(name,rows));
delete raw.initial_state; delete full.anchor; full.reference=[];
const snapshotRun=await solveSnapshot(full,DEFAULT_PROFILE,{variant:'baseline',multiplier:1,iterations:8,bounds:{}});
assert.equal(snapshotRun.inputSource,'ACADO 快照');
assert.deepEqual(snapshotRun.effectiveInputs.weights,frozen.weights);
assert.deepEqual(snapshotRun.effectiveInputs.affineUpper,frozen.affineUpper);
assert.deepEqual(snapshotRun.effectiveInputs.lower,frozen.lower);
assert(Object.values(snapshotRun.comparisonBasis).every(v=>v==='same'));
for(const step of [snapshotRun.initialCost,...snapshotRun.trace]) assert(Math.abs(Object.values(step.costComponents).reduce((a,b)=>a+b,0)-step.objective)<1e-10);
const qOverride=Array(10).fill(null);qOverride[2]=0;
const tuned=await solveSnapshot(full,DEFAULT_PROFILE,{variant:'baseline',multiplier:1,iterations:4,bounds:{q:qOverride,r:[null,0,null],jerkLower:-.5,maxSlip:.3}});
assert.equal(tuned.comparisonBasis.body,'different');assert.equal(tuned.comparisonBasis.speed,'same');
assert(tuned.effectiveInputs.weights.every(row=>row[2]===0));
assert(tuned.effectiveInputs.weights.slice(0,30).every(row=>row[11]===0));
assert.deepEqual(tuned.effectiveInputs.weights.map(row=>row[4]),frozen.weights.map(row=>row[4]));
assert(tuned.effectiveInputs.lower.every(row=>row[0]===-.5));assert(tuned.effectiveInputs.affineUpper.every(row=>row[4]===.3));
assert.equal(tuned.effectiveInputs.affineUpper[11][8],.191);
await fs.writeFile('artifacts/wasm-validation.json',JSON.stringify(reports,null,2));

// Exercise the production dispatch and a registration with a different horizon,
// state vector, input vector and cost. Production acceptance limits come only
// from its registration. The analytic fixture has an exact zero solution.
const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'adpa-model-replay-'));
try {
  const file = path.join(temp, 'registered.mjs');
  await build({entryPoints:['components/analysis/mpc/registered-solver.ts'], bundle:true,
    platform:'node',format:'esm',target:'node22',loader:{'.wasm':'binary'},outfile:file});
  const {registeredModels, runRegisteredModel, runRegisteredReference} = await import(pathToFileURL(file));
  const replay = await recalculate(snapshot, DEFAULT_PROFILE,
      {variant:'baseline',multiplier:10,iterations:8,bounds:{},compareReference:true});
  assert(replay.summary.success && replay.summary.converged);
  for (const step of [replay.initialCost,...replay.trace]) {
    const sum=Object.values(step.costComponents).reduce((a,b)=>a+b,0);
    assert(Math.abs(sum-step.objective)<=32*Number.EPSILON*Math.max(1,Math.abs(sum),Math.abs(step.objective)),
        'Initial and iteration objectives must agree with the recorded stage weights');
  }
  assert.equal(replay.backend,'acados');
  assert.equal(replay.validation.comparison.status,'unverified');
  assert.equal(replay.validation.comparison.states.length,7);
  assert.equal(replay.validation.comparison.controls.length,3);
  const registration = JSON.parse(await fs.readFile('components/analysis/mpc/prebuilt/models/century-4ws/model.json','utf8'));
  const hashFile = async file => createHash('sha256').update(await fs.readFile(file)).digest('hex');
  const generator = 'components/analysis/mpc/models/century-4ws/mpc_4ws.cpp';
  const acado = registration.backends.acado;
  assert.equal(await hashFile(generator),acado.generatorSha256);
  assert.equal(await hashFile('components/analysis/mpc/native/generated/acado_solver.c'),acado.solverSha256);
  assert.equal(await hashFile('components/analysis/mpc/native/generated/acado_integrator.c'),acado.integratorSha256);
  const production = {cycle:replay.cycle.seq, inputSource:replay.inputSource, inputsSha256:await hashFile('artifacts/cycle-23278.json'),
    model:registration.model.id, generatorSha256:acado.generatorSha256, referenceSolverSha256:acado.solverSha256,
    referenceIntegratorSha256:acado.integratorSha256, iterations:replay.summary.iterations,
    initialObjective:replay.initialCost.objective,
    initialComponentSum:Object.values(replay.initialCost.costComponents).reduce((a,b)=>a+b,0),
    acados:replay.summary.objective, acado:replay.validation.reference.objective, comparison:replay.validation.comparison};
  const {model,backends} = registeredModels.find(r=>r.model.id==='double-integrator');
  const fixture = [];
  for (const position of [0,1]) {
    const inputs = {x0:[position,0],stages:model.timeGrid.map((_,i)=>{
      const terminal = i === model.timeGrid.length-1;
      return {p:[],yref:terminal?[0,0]:[0,0,0],weights:terminal?[1,1]:[1,1,1],
        ...(!terminal && {lbu:[-2],ubu:[2]})};
    })};
    const b = await runRegisteredModel(model,backends.acados,inputs,8);
    const a = await runRegisteredReference(model,backends.acado,inputs,8);
    assert.equal(b.final.feedback,0); assert.equal(a.trace.at(-1).feedback,0);
    assert.deepEqual(b.final.states.map(node=>node.length),Array(9).fill(2));
    assert.deepEqual(b.final.controls.map(node=>node.length),Array(8).fill(1));
    assert(Math.abs(b.final.objective-a.objective)<1e-10);
    if (!position) assert.equal(b.final.objective,0);
    else assert(b.final.objective>0 && b.final.controls[0][0]<0);
    fixture.push({x0:inputs.x0,acados:b.final.objective,acado:a.objective,
      firstControl:{acados:b.final.controls[0],acado:a.controls[0]}});
  }
  const evidence = 'artifacts/ant-design-validation';
  await fs.mkdir(evidence,{recursive:true});
  await fs.writeFile(path.join(evidence,'models.json'),JSON.stringify({production,fixture},null,2)+'\n');
  console.log('Validated both registered solver backends on the recording and two fixture states.');
} finally {
  await fs.rm(temp,{recursive:true,force:true});
}
