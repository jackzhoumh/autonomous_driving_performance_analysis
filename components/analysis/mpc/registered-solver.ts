import {registeredModels, type Backend} from './prebuilt/model-registry.mjs';
import {validateModel, type ModelContract} from './model-contract';

export {registeredModels};
export interface ModelStage {
  p: number[];
  yref: number[];
  weights: number[];
  x?: number[];
  u?: number[];
  lbx?: number[]; ubx?: number[];
  lbu?: number[]; ubu?: number[];
  lh?: number[]; uh?: number[];
}
export interface RegisteredInputs { x0:number[]; stages:ModelStage[]; }
export interface RunPoint {
  objective:number; states:number[][]; controls:number[][];
}
export interface Step extends RunPoint {
  iteration:number; preparation:number; feedback:number | undefined; kkt:number; residuals:number[]; converged:boolean;
}

const instances = new WeakMap<Backend, Promise<any>>();
const fields = ['x','u','p','yref','W','lbx','ubx','lbu','ubu','lh','uh'] as const;
type Field = typeof fields[number];
const finiteArray = (v: unknown): v is number[] => Array.isArray(v) && v.every(Number.isFinite);

function checkInputs(model: ModelContract, input: RegisteredInputs) {
  if (!input || !finiteArray(input.x0) || input.x0.length !== model.states.length ||
      !Array.isArray(input.stages) || input.stages.length !== model.timeGrid.length) throw Error('Invalid initial state or horizon');
  input.stages.forEach((stage, k) => {
    const ny = (k + 1 === input.stages.length ? model.terminalOutputs : model.stageOutputs).length;
    if (!stage || !finiteArray(stage.p) || stage.p.length !== model.parameters.length ||
        !finiteArray(stage.yref) || stage.yref.length !== ny || !finiteArray(stage.weights) ||
        stage.weights.length !== ny || stage.weights.some(w => w < 0)) throw Error('Invalid model stage '+k);
    for (const kind of ['x','u','lbx','ubx','lbu','ubu','lh','uh'] as const) {
      if (stage[kind] !== undefined && !finiteArray(stage[kind])) throw Error('Invalid '+kind+' at stage '+k);
    }
    for (const [lo, hi] of [['lbx','ubx'],['lbu','ubu'],['lh','uh']] as const) {
      if (stage[lo] && stage[hi] && (stage[lo]!.length !== stage[hi]!.length ||
          stage[lo]!.some((v,i) => v > stage[hi]![i]!))) throw Error('Inconsistent bounds at stage '+k);
    }
  });
}

export async function runRegisteredModel(model: ModelContract, backend: Backend, input: RegisteredInputs, iterations: number) {
  validateModel(model);
  checkInputs(model,input);
  if (!Number.isInteger(iterations) || iterations < 1 || iterations > 100) throw Error('Invalid iteration count');
  if (!instances.has(backend)) instances.set(backend,backend.load().then(({factory, bytes}) =>
    factory({wasmBinary:bytes, print:()=>{}, printErr:()=>{}})).catch(error => {instances.delete(backend); throw error;}));
  const lib = await instances.get(backend)!;
  const capsule = lib._adpa_create();
  if (!capsule) throw Error('acados solver initialization failed');
  const pathSize = input.stages.reduce((size, stage) =>
    Math.max(size, stage.lh?.length ?? 0, stage.uh?.length ?? 0), 0);
  const capacity = Math.max(1,model.states.length,model.controls.length,model.parameters.length,
    model.stageOutputs.length ** 2,model.terminalOutputs.length ** 2,pathSize);
  const buffer = lib._malloc(capacity * 8);
  if (!buffer) {lib._adpa_destroy(capsule); throw Error('acados buffer allocation failed');}
  function set(k: number, key: Field, row: number[]) {
    if (row.length > capacity) throw Error('Invalid length: '+key);
    lib.HEAPF64.set(row,buffer / 8);
    if (lib._adpa_set(capsule,k,fields.indexOf(key),buffer,row.length)) throw Error('Invalid '+key+' at stage '+k);
  }
  function read(control: boolean) {
    const size = control ? model.controls.length : model.states.length;
    return Array.from({length:model.timeGrid.length - (control ? 1 : 0)}, (_,i) => {
      if (lib._adpa_get(capsule,i,control ? 1 : 0,buffer,size)) throw Error('Invalid model output dimension');
      return Array.from((lib.HEAPF64 as Float64Array).subarray(buffer/8,buffer/8+size));
    });
  }
  const readPoint = (): RunPoint => ({
    objective:lib._adpa_objective(capsule), states:read(false), controls:read(true),
  });
  try {
    for (const [k, stage] of input.stages.entries()) {
      if (stage.p.length) set(k,'p',stage.p);
      set(k,'yref',stage.yref);
      const weights = Array(stage.weights.length ** 2).fill(0);
      stage.weights.forEach((w,i) => {weights[i*(stage.weights.length+1)] = w;});
      set(k,'W',weights);
      set(k,'x',stage.x ?? input.x0);
      if (k + 1 < input.stages.length) set(k,'u',stage.u ?? Array(model.controls.length).fill(0));
      for (const key of ['lbx','ubx','lbu','ubu','lh','uh'] as const) if (stage[key]) set(k,key,stage[key]!);
    }
    set(0,'lbx',input.x0);
    set(0,'ubx',input.x0);
    // Updating W invalidates the least-squares factorization. The initial
    // objective must use the same stage weights as subsequent RTI iterations.
    if (lib._adpa_precompute(capsule)!==0) throw Error('acados 预计算失败。');
    const initial = readPoint();
    const steps: Step[] = [];
    for (let i = 0; i < iterations; i++) {
      const preparation = lib._adpa_step(capsule,1);
      const prepared = preparation === 0 || preparation === 5;  // ACADOS_READY after the RTI preparation phase.
      const feedback = prepared ? lib._adpa_step(capsule,2) : undefined;
      const kkt = lib._adpa_residual(capsule);
      const residuals = Array.from({length:4},(_,j)=>lib._adpa_residual_value(j) as number);
      const converged = feedback === 0 && residuals.every((v,j) => Number.isFinite(v) && v <= backend.tolerances?.[j]!);
      steps.push({...readPoint(), iteration:i+1, preparation, feedback, kkt, residuals, converged});
      if (!prepared || feedback !== 0 || (i > 0 && converged)) break;
    }
    return {model:model.id, revision:model.revision, backend:'acados/HPIPM', digest:backend.digest,
      initial, steps, final:steps[steps.length-1]!};
  } finally { lib._free(buffer); lib._adpa_destroy(capsule); }
}

/** Read dimensions from the registered ACADO bridge before copying user data. */
export async function runRegisteredReference(model:ModelContract, backend:Backend, input:RegisteredInputs, iterations:number) {
  validateModel(model);
  checkInputs(model,input);
  if (!Number.isInteger(iterations) || iterations < 1 || iterations > 100) throw Error('Invalid iteration count');
  const {factory,bytes} = await backend.load();
  const compiled = await WebAssembly.compile(new Uint8Array(bytes).buffer);
  const lib = await factory({instantiateWasm:(imports:WebAssembly.Imports, receive:(instance:WebAssembly.Instance)=>void) => {
    const instance = new WebAssembly.Instance(compiled,imports);
    receive(instance);
    return instance.exports;
  },print:()=>{},printErr:()=>{}});
  if (!lib._analysis_buffer_size) throw Error('Reference buffer dimensions unavailable');
  lib._acado_initializeSolver();
  const n = model.timeGrid.length-1, nx = model.states.length, nu = model.controls.length;
  const path = input.stages.slice(0,n), terminal = input.stages[n]!;
  function buffer(id:number, values:number[]) {
    const length = lib._analysis_buffer_size(id);
    if (length !== values.length) throw Error('Reference buffer size mismatch '+id);
    if (length) lib.HEAPF64.set(values,lib._analysis_buffer(id)/8);
  }
  const diagonal = (row:number[]) => Array.from({length:row.length**2},(_,i) => i%(row.length+1) ? 0 : row[i/(row.length+1)]!);
  buffer(0,Array((n+1)*nx).fill(0)); buffer(1,Array(n*nu).fill(0));
  buffer(2,input.stages.flatMap(s=>s.p)); buffer(3,path.flatMap(s=>s.yref)); buffer(4,terminal.yref);
  buffer(5,path.flatMap(s=>diagonal(s.weights))); buffer(6,diagonal(terminal.weights)); buffer(7,input.x0);
  for (const [id,key] of [[8,'lbu'],[9,'ubu']] as const) if (lib._analysis_buffer_size(id)) buffer(id,path.flatMap(s=>s[key]??[]));
  for (const [id,bx,h] of [[10,'lbx','lh'],[11,'ubx','uh']] as const) if (lib._analysis_buffer_size(id)) {
    buffer(id,[...input.stages.slice(1).flatMap(s=>s[bx]??[]),...path.flatMap(s=>s[h]??[])]);
  }
  lib._acado_initializeNodesByForwardSimulation();
  buffer(0,input.stages.flatMap(s=>s.x ?? input.x0));
  buffer(1,path.flatMap(s=>s.u ?? Array(nu).fill(0)));
  function read(id:number,k:number,size:number) {
    const start = lib._analysis_buffer(id)/8+k*size;
    return Array.from((lib.HEAPF64 as Float64Array).subarray(start,start+size));
  }
  const trace = [];
  for (let i=0;i<iterations;i++) {
    const preparation = lib._acado_preparationStep();
    const feedback = preparation === 0 ? lib._acado_feedbackStep() : undefined;
    const kkt = lib._acado_getKKT();
    trace.push({preparation,feedback,kkt,objective:lib._acado_getObjective() as number});
    if (preparation || feedback !== 0 || (i>0 && kkt < 1e-12)) break;
  }
  return {trace, states:input.stages.map((_,k)=>read(0,k,nx)), controls:path.map((_,k)=>read(1,k,nu)), objective:trace.at(-1)!.objective};
}
