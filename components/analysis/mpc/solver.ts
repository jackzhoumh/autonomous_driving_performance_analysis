import {gearDirection} from '../heading/display';
import {workerBytes} from '../../../base/worker-binaries';
import {fourWsInputs} from './four-ws-input';
import {registeredModels, runRegisteredModel, type RunPoint} from './registered-solver';
import {compareModelRuns} from './model-contract';
import { message, UiError } from '../../../base/i18n/i18n';
import { mpcCostComponents } from './cost';
import { comparisonBasis, cycleDump, recordedInputs, type SolverInputs } from './recorded';
import { controlLower, controlUpper, defaultLimits, readOverrides, type Options, type Overrides } from './parameters';
import createModule from './prebuilt/acado.mjs';
import wasmBinary from './prebuilt/acado.wasm';
import provenance from './prebuilt/provenance.json';
import type { AnalysisProfile, CycleSnapshot, Point } from '../../contracts/types';
import { finite, get, lowerBound, num, sample, stats, wrap } from '../../../base/util';
let modulePromise: Promise<any> | undefined;
const names = ['x', 'u', 'od', 'y', 'yN', 'W', 'WN', 'x0', 'lbValues', 'ubValues', 'lbAValues', 'ubAValues'];
const sizes = [217, 90, 62, 390, 10, 5070, 100, 7, 90, 90, 300, 300];
function spatialReference(s: CycleSnapshot, p: AnalysisProfile): Point[] {
  const planning = s.associations.find(a => a.role === 'planning')?.data;
  if (get(planning, p.bindings.planningDiagonal?.path ?? '') !== true) throw Error('空间航向插值实验适用于斜行逐点参考。');
  const path = (get(planning, 'debug.planning_data.path') as any[])?.find(q => q.name === 'planning_reference_line')?.path_point;
  if (!Array.isArray(path) || path.length < 2) throw Error('未记录 planning_reference_line，不能进行空间插值实验。');
  const reverse = gearDirection(get(planning, p.bindings.planningGear?.path ?? '')) === 'reverse';
  const points = s.planning.map(q => {
    if (!finite(q.x) || !finite(q.y)) return { ...q, body: undefined };
    let best = Infinity, heading: number | undefined;
    for (let i = 0; i < path.length - 1; i++) { const a = path[i], b = path[i + 1], dx = b.x - a.x, dy = b.y - a.y, length = dx * dx + dy * dy; if (!(length > 1e-12)) continue; const alpha = Math.max(0, Math.min(1, ((q.x - a.x) * dx + (q.y - a.y) * dy) / length)), distance = (q.x - a.x - alpha * dx) ** 2 + (q.y - a.y - alpha * dy) ** 2; if (distance < best) { best = distance; heading = wrap(a.theta + alpha * wrap(b.theta - a.theta) + (reverse ? p.bindings.planBody?.reverseOffset ?? Math.PI : 0)); } }
    return { ...q, body: heading };
  });
  return s.reference.map(ref => {
    const q = sample(points, ref.t); if (!q || !finite(q.station)) return { t: ref.t };
    const i = Math.max(0, Math.min(points.length - 2, lowerBound(points, q.station + 1e-12, a => a.station ?? NaN) - 1)), a = points[i]!, b = points[i + 1]!, ds = b.station! - a.station!;
    q.bodyKappa = ds > 1e-6 && finite(a.body) && finite(b.body) ? (reverse ? -1 : 1) * wrap(b.body - a.body) / ds : undefined;
    return q;
  });
}
function references(points: Point[], s: CycleSnapshot, p: AnalysisProfile, od: number[][]): number[][] {
  const origin = s.anchor!, plan = s.associations.find(a => a.role === 'planning')?.data, reverse = gearDirection(get(plan, p.bindings.planningGear?.path ?? '')) === 'reverse';
  const c = Math.cos(origin.heading), sin = Math.sin(origin.heading), sign = reverse ? -1 : 1;
  const output = points.map((q, i) => {
    if (![q.x, q.y, q.body, q.travel, q.speed, q.acceleration, q.bodyKappa].every(finite)) throw Error('复算所需完整位置、航向、速度、加速度或车身曲率缺失。');
    const dx = q.x! - origin.x, dy = q.y! - origin.y, beta = wrap(q.travel! - q.body! + (reverse ? Math.PI : 0));
    const [lf, lr] = od[i]!;
    const f = Math.atan(Math.tan(beta) + lf! * q.bodyKappa! / Math.cos(beta));
    const r = Math.atan(Math.tan(beta) - lr! * q.bodyKappa! / Math.cos(beta));
    return [c * dx + sin * dy, -sin * dx + c * dy, wrap(q.body! - origin.heading), beta, sign * Math.abs(q.speed!), sign * q.acceleration!, f, r, (f + r) / 2, (f - r) / 2, sign * (q.jerk ?? 0), 0, 0];
  });
  const recorded = get(s.raw, p.bindings.matchedReference?.path ?? '');
  if (finite(recorded?.jerk_mps3)) output[0]![10] = recorded.jerk_mps3;
  for (let i = 0; i < 31; i++) { const a = i === 30 ? 29 : i, b = a + 1; output[i]![11] = (output[b]![6]! - output[a]![6]!) / .1; output[i]![12] = (output[b]![7]! - output[a]![7]!) / .1; }
  return output;
}
function effectiveInputs(s: CycleSnapshot, p: AnalysisProfile, options: Options, overrides: Overrides, full?: SolverInputs) {
  const limits = { ...defaultLimits, ...overrides };
  const od = full?.od ?? Array.from({length:31}, () => [p.defaults.frontLength, p.defaults.rearLength]);
  const validReference = !s.trajectorySources?.target?.evidenceOnly && s.anchor && s.reference.length === 31 && s.reference.every((q,i) => Math.abs(q.t-i*.1) <= 1e-6);
  if (!full && s.trajectorySources?.target?.evidenceOnly) throw Error('求解无效，仅保留原始目标作为诊断证据。');
  if (!full && !validReference) throw Error('内置四轮转向适配器需要有效自车原点及 0.1 s × 30 区间的完整参考。');
  if (options.variant === 'smooth' && !validReference) throw Error('空间航向插值缺少当前周期的完整控制参考');
  const originalReference = full?.reference ?? references(s.reference, s, p, od);
  const reference = options.variant === 'smooth' ? references(spatialReference(s,p), s,p,od) : originalReference.map(row => [...row]);
  const initial = full?.x0 ?? [0, 0, 0, ...['initialSpeed','initialAcceleration','initialFront','initialRear'].map(key => num(s.raw,p.bindings[key]))];
  if (!initial.every(finite)) throw Error('未记录完整求解初始速度、加速度与前后轮角');
  const nominalQ = get(s.raw,p.bindings.stateWeights?.path ?? ''), nominalR = get(s.raw,p.bindings.controlWeights?.path ?? '');
  const weights = reference.map((_,i) => Array.from({length:i === 30 ? 10 : 13}, (_,k) => {
    const base = full?.weights[i]?.[k] ?? (k < 10 ? nominalQ?.[k] : nominalR?.[k-10]);
    const value = (k < 10 ? overrides.q?.[k] : overrides.r?.[k-10]) ?? base;
    if (!finite(value) || value < 0) throw Error('需要 10 项 Q 和 3 项 R；未记录时请在约束 JSON 中显式填写 q/r。');
    const effective = k === 2 && options.variant === 'body_weight' ? value * options.multiplier : value;
    if (!finite(effective)) throw new UiError(message('无效约束 {0}', 'Q/R'));
    return effective;
  }));
  const gear = get(s.associations.find(a=>a.role==='planning')?.data, p.bindings.planningGear?.path ?? '');
  const reverse = gearDirection(gear) === 'reverse';
  const maxSpeed = Math.max(...reference.map(row=>Math.abs(row[4]!))) * limits.speedFactor;
  const lower: number[][] = [], upper: number[][] = [], affineLower: number[][] = [], affineUpper: number[][] = [];
  let clipped = 0;
  for (let i=0; i<30; i++) {
    const bound = (key: typeof controlLower[number] | typeof controlUpper[number], k: number, sign: number) => {
      const maxKey = k === 0 ? 'maxJerk' : 'maxSteerRate';
      const recorded = sign < 0 ? full?.lower[i]?.[k] : full?.upper[i]?.[k];
      return overrides[key] ?? (overrides[maxKey] !== undefined ? sign * limits[maxKey] : undefined)
        ?? recorded ?? num(s.raw,p.bindings[key]) ?? sign * limits[maxKey];
    };
    lower.push(controlLower.map((key,k)=>bound(key,k,-1)));
    upper.push(controlUpper.map((key,k)=>bound(key,k,1)));
    if (lower[i]!.some((v,k)=>!finite(v) || !finite(upper[i]![k]) || v > upper[i]![k]!)) throw Error('记录或配置的控制上下界无效');
    const common = reference[i]![8]!;
    const lo = full ? [...full.affineLower[i]!] : Array<number>(10);
    const hi = full ? [...full.affineUpper[i]!] : Array<number>(10);
    if (!full || overrides.speedFactor !== undefined) {
      const allowReverse = full ? lo[0]! < 0 : reverse, allowForward = full ? hi[0]! > 0 : !reverse;
      lo[0] = allowReverse ? -maxSpeed : 0; hi[0] = allowForward ? maxSpeed : 0;
      if (i === 0) { lo[0] = Math.min(lo[0],initial[3]!); hi[0] = Math.max(hi[0],initial[3]!); }
    }
    if (!full || overrides.minAcceleration !== undefined) lo[1] = limits.minAcceleration;
    if (!full || overrides.maxAcceleration !== undefined) hi[1] = limits.maxAcceleration;
    const symmetric = (k: number, key: keyof typeof defaultLimits) => {
      if (!full || overrides[key] !== undefined) { lo[k] = -limits[key]; hi[k] = limits[key]; }
    };
    symmetric(2,'maxWheel'); symmetric(3,'maxWheel'); symmetric(4,'maxSlip'); symmetric(5,'maxLateralSpeed');
    if (!full || overrides.maxCommon !== undefined) {
      lo[6] = Math.max(-limits.maxCommon,common-limits.maxCommon); hi[6] = Math.min(limits.maxCommon,common+limits.maxCommon);
    }
    symmetric(7,'maxDifferential'); symmetric(8,'maxSteerRate'); symmetric(9,'maxSteerRate');
    if (lo.some((v,k)=>!finite(v) || !finite(hi[k]) || v > hi[k]!)) throw Error('状态或路径约束上下界无效');
    affineLower.push(lo); affineUpper.push(hi);
  }
  for (const [i,row] of reference.entries()) {
    if (full && i === 30) continue;
    const stage = Math.min(i,29), lo = lower[stage]!, hi = upper[stage]!;
    if (!full || options.variant === 'smooth') {
      if (row[11]! < lo[1]! || row[11]! > hi[1]! || row[12]! < lo[2]! || row[12]! > hi[2]!) clipped++;
      for (let k=0;k<3;k++) row[10+k] = Math.max(lo[k]!,Math.min(hi[k]!,row[10+k]!));
    }
    if (options.variant === 'zero_rate') { row[11]=0; row[12]=0; }
  }
  return { input:{ x0:initial, od, reference, weights, lower, upper, affineLower, affineUpper }, originalReference, clipped };
}

async function runAcado(input: SolverInputs, iterations: number) {
  const {reference,weights,od} = input;
  const buffers: Record<string, Float64Array> = Object.fromEntries(names.map((name, i) => [name, new Float64Array(sizes[i]!)]));
  buffers.x0!.set(input.x0);
  od.forEach((row,i)=>buffers.od!.set(row,2*i));
  for (let i=0; i<30; i++) {
    buffers.y!.set(reference[i]!,i*13);
    weights[i]!.forEach((v,k)=>{ buffers.W![i*169+k*14]=v; });
    buffers.lbValues!.set(input.lower[i]!,i*3); buffers.ubValues!.set(input.upper[i]!,i*3);
    for (const [buffer,rows] of [[buffers.lbAValues!,input.affineLower],[buffers.ubAValues!,input.affineUpper]] as const) {
      buffer.set(rows[i]!.slice(0,4),i*4);
      buffer.set(rows[i]!.slice(4),120+i*6);
    }
  }
  buffers.yN!.set(reference[30]!.slice(0,10));
  weights[30]!.forEach((v,k)=>{ buffers.WN![k*11]=v; });
  modulePromise ??= workerBytes(wasmBinary as Uint8Array<ArrayBuffer>).then(bytes => createModule({ instantiateWasm: (imports: WebAssembly.Imports, receive: (instance: WebAssembly.Instance) => void) => {
    const instance = new WebAssembly.Instance(new WebAssembly.Module(bytes.buffer), imports);
    receive(instance); return instance.exports;
  }, print: () => {}, printErr: () => {} })).catch(reason => { modulePromise = undefined; throw reason; });
  const module = await modulePromise; module._acado_initializeSolver();
  for (let i = 0; i < names.length; i++) module.HEAPF64.set(buffers[names[i]!]!, module._analysis_buffer(i) / 8);
  module.HEAPF64.set(buffers.x0!, module._analysis_buffer(0) / 8); module._acado_initializeNodesByForwardSimulation();
  const stateOffset = module._analysis_buffer(0) / 8, controlOffset = module._analysis_buffer(1) / 8;
  const readCost = () => {
    const objective: number = module._acado_getObjective();
    const heap: Float64Array = module.HEAPF64;
    const costComponents = mpcCostComponents(heap.subarray(stateOffset, stateOffset + buffers.x!.length),
      heap.subarray(controlOffset, controlOffset + buffers.u!.length), reference, weights, od);
    return { objective, costComponents };
  };
  const initialCost = readCost();
  const trace = [];
  for (let i = 0; i < iterations; i++) {
    const preparation: number = module._acado_preparationStep();
    const feedback: number = module._acado_feedbackStep();
    const kkt: number = module._acado_getKKT();
    trace.push({ iteration: i + 1, preparation, feedback, kkt, converged:finite(kkt) && kkt < 1e-12, ...readCost(), workingSetRecalculations: module._acado_getNWSR() });
    if (preparation || feedback || (i > 0 && kkt < 1e-12)) break;
  }
  const heap: Float64Array = module.HEAPF64;
  const states = Array.from({ length: 31 }, (_, i) => Array.from(heap.subarray(stateOffset + i * 7, stateOffset + (i + 1) * 7)));
  const controls = Array.from({ length: 30 }, (_, i) => Array.from(heap.subarray(controlOffset + i * 3, controlOffset + (i + 1) * 3)));
  return {states, controls, initialCost, trace, provenance};
}

async function runAcados(input: SolverInputs, iterations: number) {
  const entry = registeredModels.find(item => item.model.id === 'century-4ws');
  if (!entry?.backends.acados) throw Error('Unregistered century-4ws acados model');
  const run = await runRegisteredModel(entry.model,entry.backends.acados,fourWsInputs(input,entry.model.timeGrid),iterations);
  const costs = (point: RunPoint) => ({
    objective:point.objective, costComponents:mpcCostComponents(Float64Array.from(point.states.flat()),
      Float64Array.from(point.controls.flat()),input.reference,input.weights,input.od),
  });
  return {states:run.final.states, controls:run.final.controls, initialCost:costs(run.initial),
    trace:run.steps.map(step=>({iteration:step.iteration, preparation:step.preparation, feedback:step.feedback,
      kkt:step.kkt,converged:step.converged,residuals:step.residuals,...costs(step),workingSetRecalculations:undefined})),
    provenance:{backend:run.backend, model:run.model, revision:run.revision, sha256:run.digest}};
}

export type MpcSolveResult = Awaited<ReturnType<typeof solveSnapshot>>;

export async function solveSnapshot(s: CycleSnapshot, p: AnalysisProfile, options: Options) {
  if (!['baseline', 'zero_rate', 'body_weight', 'smooth'].includes(options.variant) || !Number.isInteger(options.iterations) || options.iterations < 1 || options.iterations > 100 || !finite(options.multiplier) || options.multiplier < 0) throw Error('实验设置无效');
  const overrides = readOverrides(options.bounds);
  const dump = cycleDump(s,p), full = recordedInputs(dump);
  const { input, originalReference, clipped } = effectiveInputs(s,p,options,overrides,full);
  const { reference, weights, od } = input;
  const q = weights[0]!.slice(0,10), r = weights[0]!.slice(10);
  const selected = options.backend === 'acado' ? 'acado' : 'acados';
  const {states, controls, initialCost, trace, provenance:origin} =
    await (selected === 'acado' ? runAcado : runAcados)(input, options.iterations);
  const entry = registeredModels.find(item => item.model.id === 'century-4ws')!;
  const validation = selected === 'acados' && options.compareReference ? await (async () => {
    const a = await runAcado(input,options.iterations);
    const reference = {states:a.states, controls:a.controls, objective:a.trace.at(-1)!.objective};
    const b = trace.at(-1)!;
    const comparison = compareModelRuns(entry.model,reference,{states,controls,objective:b.objective});
    if (a.trace.at(-1)!.feedback !== 0 || a.trace.at(-1)!.preparation !== 0 || b.feedback !== 0 || ![0,5].includes(b.preparation)) comparison.status = 'failed';
    return {referenceBackend:'ACADO/qpOASES',reference, trace:a.trace, comparison};
  })() : undefined;
  const differences = states.map((x, i) => wrap(reference[i]![2]! - x[2]!) * 180 / Math.PI);
  const final = trace.at(-1)!;
  const success = (final.preparation === 0 || selected === 'acados' && final.preparation === 5) && final.feedback === 0 && finite(final.objective) && states.every(row => row.every(finite)) && controls.every(row => row.every(finite));
  const summary = { success, converged: success && final.converged, variant: options.variant, iterations: trace.length, kkt: final.kkt, objective: final.objective, bodyErrorDeg: stats(success ? differences : []), terminalErrorDeg: success ? differences[30] : null, referenceRateClippedNodes: clipped, costComponents: final.costComponents };
  const inputSource = full ? 'ACADO 快照' : '结构化字段与重建参考';
  const note = full ? '复算采用录包的逐节点输入快照，以零控制前向积分初始化。' : '复算采用当前周期结构化输入及重建参考，首节点 Q/R 和控制界用于全域，以零控制前向积分初始化。';
  return { summary, note, cycle: s.meta, options, inputSource, overrides, comparisonBasis: comparisonBasis(dump,input),
    effectiveInputs: input, effectiveControlBounds: { lower:input.lower[0]!, upper:input.upper[0]! },
    geometry: { ...p.defaults, frontLength:od[0]![0], rearLength:od[0]![1] }, q, r, states, controls, references: reference, initialCost, trace, provenance:origin, backend:selected, validation,
    curves: [{ label: '控制参考', values: originalReference.map(x => x[2]) }, { label: '控制目标（录包）', values: (s.trajectorySources?.target?.evidenceOnly ? [] : s.target).map(x => finite(x.body) && s.anchor ? wrap(x.body - s.anchor.heading) : NaN) }, ...(options.variant === 'smooth' ? [{ label: '空间插值参考', values: reference.map(x => x[2]) }] : []), ...(success ? [{ label: '复算控制目标', values: states.map(x => x[2]) }] : [])] };
}
