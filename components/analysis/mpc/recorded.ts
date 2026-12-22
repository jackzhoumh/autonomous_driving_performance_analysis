import type { AnalysisProfile, CycleSnapshot, Message } from '../../contracts/types';
import { finite, get, num } from '../../../base/util';
import { readSolverDump, solveValidity, dumpRow, stageRows, type Matrix, type SolverDump } from './acado-snapshot';
import { mpcCostKeys, mpcOutputs, type MpcCostKey } from './cost';
import { controlLower, controlUpper, defaultLimits } from './parameters';

export interface SolverInputs {
  x0: number[]; od: number[][]; reference: number[][]; weights: number[][];
  lower: number[][]; upper: number[][]; affineLower: number[][]; affineUpper: number[][];
}
export interface ParameterHint { min?: number; max?: number; bounds?: [number, number]; source: 'snapshot' | 'recorded' | 'default' | 'missing'; }
export type Basis = Record<MpcCostKey, 'same' | 'different' | 'unknown'>;
const optionalNumber = (v: unknown) => finite(v) ? v : undefined;

function matrix(dump: SolverDump, name: Matrix, count: number): number[][] | undefined {
  const rows = Array.from({length: count}, (_, i) => dumpRow(dump, name, i));
  return rows.every((row): row is number[] => row !== undefined) ? rows : undefined;
}
function terminalWeight(dump: SolverDump, k: number) {
  const row = dumpRow(dump, 'acadoVariables.WN', k);
  return row && row[k]! >= 0 && row.every((v, i) => i === k || v === 0) ? row[k] : undefined;
}
function validBounds(lower: number[][], upper: number[][]) {
  return lower.every((row, i) => row.every((v, k) => v <= upper[i]![k]!));
}
export function recordedInputs(dump: SolverDump): SolverInputs | undefined {
  const x0 = dumpRow(dump, 'acadoVariables.x0', 0), od = matrix(dump, 'acadoVariables.od', 31);
  const ys = matrix(dump, 'acadoVariables.y', 30), yn = dumpRow(dump, 'acadoVariables.yN', 0);
  const ws = matrix(dump, 'acadoVariables.W', 30), wn = Array.from({length:10}, (_, k) => terminalWeight(dump, k));
  const lower = matrix(dump, 'acadoVariables.lbValues', 30), upper = matrix(dump, 'acadoVariables.ubValues', 30);
  const affineLower = matrix(dump, 'acadoVariables.lbAValues', 30), affineUpper = matrix(dump, 'acadoVariables.ubAValues', 30);
  if (!dump.fixedInitial || !x0 || !od?.every(row => row.every(v => v > 0)) || !ys || !yn ||
      !ws?.every(row => row.every(v => v >= 0)) || !wn.every(finite) || !lower || !upper || !affineLower || !affineUpper ||
      !validBounds(lower, upper) || !validBounds(affineLower, affineUpper)) return undefined;
  if (![x0, ...ys, yn, ...od, ...ws, ...lower, ...upper, ...affineLower, ...affineUpper].every(row => row.every(finite))) return undefined;
  return { x0, od, reference: [...ys, yn], weights: [...ws, wn], lower, upper, affineLower, affineUpper };
}

const dumpCache = new WeakMap<CycleSnapshot,{source:string; dump:SolverDump}>();
export function cycleDump(s: CycleSnapshot, p: AnalysisProfile): SolverDump {
  const status: Message | undefined = get(s.raw, p.bindings.solverStatus?.path ?? '');
  const source = status?.attempted === false ? undefined : get(s.raw,p.bindings.acadoInformation?.path ?? '');
  const text = Array.isArray(source) && source.every(line=>typeof line==='string') ? source.join('\n') : source;
  const cached = dumpCache.get(s);
  const dump = typeof text==='string' && cached?.source===text ? cached.dump : readSolverDump(text,true);
  if (typeof text==='string') dumpCache.set(s,{source:text,dump});
  const targets = get(s.raw,p.bindings.targetPoints?.path ?? '');
  if (dump.tables.size && Array.isArray(targets) && (targets.length > 31 || targets.some((point,i) => {
    const time = num(point,p.bindings.targetTime);
    return finite(time) && Math.abs(time - i * .1) > 1e-6;
  }))) return { tables:new Map(), fixedInitial:false, warning:'录包轨迹时间网格与 ACADO 快照不匹配' };
  return dump;
}

// Bound loss of precision when the residual itself is absent and two rounded
// quantities must be subtracted. Steering can cancel in either common mode or slip.
function predictionRoundoff(k: number, v: number, state: number[] | undefined, rel: number) {
  if (!state || ![3,8,9].includes(k)) return Math.abs(v) * rel;
  const front = state[5]!, rear = state[6]!;
  if (k !== 3) return (Math.abs(front) + Math.abs(rear)) * rel / 2;
  const angle = Math.max(Math.abs(front), Math.abs(rear));
  if (angle * (1 + rel) >= Math.PI / 2 || rel >= 1) return Infinity;
  return angle * rel / Math.cos(angle * (1 + rel)) ** 2
    + 2 * rel * Math.abs(Math.tan(front) - Math.tan(rear)) / (1 - rel);
}

export function recordedCosts(dump: SolverDump) {
  const parts: Partial<Record<MpcCostKey, number>> = {};
  let roundoff = 0;
  if (!dump.tables.size) return { parts, roundoff };
  const sums = Array<number>(13).fill(0), rel = 10 ** -(dump.precision ?? 5);
  for (let i = 0; i <= 30; i++) {
    const { ref, residual, state, od } = stageRows(dump, i);
    const weights = i === 30 ? Array.from({length:10}, (_, k) => terminalWeight(dump, k)) : dumpRow(dump, 'acadoVariables.W', i);
    const outputs = residual ? [] : mpcOutputs(state,dumpRow(dump,'acadoVariables.u',i),od?.[0],od?.[1]);
    for (let k = 0; k < (i === 30 ? 10 : 13); k++) {
      const prediction = outputs[k], target = ref?.[k], weight = weights?.[k];
      const r = residual?.[k] ?? (finite(prediction) && finite(target) ? prediction - target : undefined);
      if (!finite(r) || !finite(weight) || weight < 0) { sums[k] = NaN; continue; }
      const cost = .5 * weight * r ** 2;
      sums[k] += cost;
      if (weight === 0) continue;
      const dr = residual ? Math.abs(r) * rel : predictionRoundoff(k,prediction!,state,rel) + Math.abs(target!) * rel;
      roundoff += .5 * weight * (1 + rel) * (Math.abs(r) + dr) ** 2 - cost;
    }
  }
  for (const [k,key] of mpcCostKeys.entries()) if (finite(sums[k])) parts[key] = sums[k];
  return { parts, roundoff };
}

/** Compare objective definitions, independently of a coincidental match in objective values or changed bounds. */
export function comparisonBasis(dump: SolverDump, input: Pick<SolverInputs, 'reference'|'weights'|'od'|'x0'>): Basis {
  const basis = {} as Basis;
  const x0 = dumpRow(dump, 'acadoVariables.x0', 0);
  const aligned = dump.fixedInitial && !!x0 && x0.every((v,k) => v === input.x0[k]);
  if (!dump.tables.size) return Object.fromEntries(mpcCostKeys.map(key=>[key,'unknown'])) as Basis;
  for (const [k, key] of mpcCostKeys.entries()) {
    let known = aligned, different = false;
    for (let i = 0; i < (k < 10 ? 31 : 30); i++) {
      const { ref, od } = stageRows(dump, i);
      const w = i === 30 ? terminalWeight(dump,k) : dumpRow(dump,'acadoVariables.W',i)?.[k];
      if (!ref || !finite(w)) known = false;
      else if (ref[k] !== input.reference[i]![k] || w !== input.weights[i]![k]) different = true;
      if (key === 'slip') {
        if (!od) known = false;
        else if (od.some((v,j) => v !== input.od[i]![j])) different = true;
      }
    }
    basis[key] = different ? 'different' : known ? 'same' : 'unknown';
  }
  return basis;
}

function hint(values: (number | undefined)[], source: ParameterHint['source']): ParameterHint {
  const present = values.filter(finite);
  return present.length ? { min: Math.min(...present), max: Math.max(...present), source } : { source: 'missing' };
}
function parameterHints(s: CycleSnapshot, p: AnalysisProfile, full?: SolverInputs) {
  const hints: Record<string, ParameterHint> = {};
  const q = get(s.raw, p.bindings.stateWeights?.path ?? ''), r = get(s.raw, p.bindings.controlWeights?.path ?? '');
  for (const [i,key] of mpcCostKeys.entries()) {
    hints[key] = full ? hint(full.weights.map(row => row[i]), 'snapshot') : hint([i < 10 ? q?.[i] : r?.[i-10]], 'recorded');
  }
  for (const [key,v] of Object.entries(defaultLimits)) hints[key] = {min:v,max:v,source:'default'};
  for (const [i,key] of controlLower.entries()) {
    const max = i === 0 ? defaultLimits.maxJerk : defaultLimits.maxSteerRate;
    for (const [name, rows, fallback] of [[key,full?.lower,-max],[controlUpper[i]!,full?.upper,max]] as const) {
      const value = num(s.raw,p.bindings[name]);
      hints[name] = rows ? hint(rows.map(row => row[i]),'snapshot') : hint([value ?? fallback],value === undefined ? 'default' : 'recorded');
    }
  }
  if (full) {
    // These are effective bounds; a scheduling multiplier cannot be recovered from its output.
    const limit = (lower: number[], upper: number[]): ParameterHint => lower.every((v,i)=>v === -upper[i]!)
      ? hint(upper,'snapshot') : {source:'snapshot', bounds:[Math.min(...lower), Math.max(...upper)]};
    const affine = (...columns: number[]) => limit(full.affineLower.flatMap(row=>columns.map(k=>row[k]!)),
      full.affineUpper.flatMap(row=>columns.map(k=>row[k]!)));
    Object.assign(hints, {
      minAcceleration: hint(full.affineLower.map(row=>row[1]),'snapshot'), maxAcceleration: hint(full.affineUpper.map(row=>row[1]),'snapshot'),
      maxWheel: affine(2,3), maxSlip: affine(4), maxLateralSpeed: affine(5), maxCommon: affine(6), maxDifferential: affine(7),
      maxSteerRate: affine(8,9), maxJerk: limit(full.lower.map(row=>row[0]!), full.upper.map(row=>row[0]!)),
      speedFactor: { source: 'snapshot' },
    });
  }
  return hints;
}

export function readRecordedMpc(s: CycleSnapshot, p: AnalysisProfile) {
  const raw: Message = get(s.raw,p.bindings.solverStatus?.path ?? '') ?? {};
  const attempted = typeof raw.attempted === 'boolean' ? raw.attempted : undefined;
  const succeeded = typeof raw.succeeded === 'boolean' && attempted !== false ? raw.succeeded : undefined;
  const numeric = (name: string) => attempted === false ? undefined : optionalNumber(raw[name]);
  const summary = { attempted, succeeded, attemptCount:optionalNumber(raw.attempt_count), preparation:numeric('preparation_status'),
    feedback:numeric('feedback_status'), workingSetRecalculations:numeric('iterations'), kkt:numeric('kkt'), objective:numeric('objective'),
    preparationMs:numeric('latest_preparation_time_ms'), feedbackMs:numeric('latest_feedback_time_ms'),
    optimizationMs:numeric('latest_optimization_time_ms'), totalOptimizationMs:numeric('total_optimization_time_ms') };
  const dump = cycleDump(s,p), full = recordedInputs(dump);
  const {parts:costComponents, roundoff} = recordedCosts(dump);
  const complete = mpcCostKeys.every(k => finite(costComponents[k]));
  const componentTotal = complete ? mpcCostKeys.reduce((a,k)=>a+costComponents[k]!,0) : undefined;
  const precision = dump.precision ?? 5;
  const objectiveLimited = summary.objective === 100, kktLimited = summary.kkt === 100;
  const mismatch = finite(componentTotal) && finite(summary.objective) && !objectiveLimited &&
    Math.abs(componentTotal-summary.objective) > roundoff + 32*Number.EPSILON * Math.max(Math.abs(componentTotal),Math.abs(summary.objective),Number.MIN_VALUE);
  const snapshotRef = Array.from({length:31},(_,i)=>stageRows(dump,i).ref?.[2]);
  const recordedReference = snapshotRef.every(finite);
  const validity = solveValidity(raw, s.target.length);
  const accepted = validity === 'success' || validity === 'legacy';
  const snapshotStates = validity === 'success' && !s.target.length ? matrix(dump,'acadoVariables.x',31) : undefined;
  const trajectory = snapshotStates
    ? snapshotStates.map(([x,y,body,speed,acceleration],i)=>({t:i*.1,x,y,body,speed,acceleration}))
    : accepted ? s.target : [];
  const reference = recordedReference ? snapshotRef.map((body,i)=>({t:i*.1,body})) : s.reference.map(({t,body})=>({t,body}));
  return { cycle:s.meta, validity, summary, rawStatus:raw, costComponents, componentTotal, objectiveLimited, kktLimited, precision, roundoff, mismatch,
    snapshotWarning:dump.warning ?? (!full && dump.tables.size ? '快照输入不完整或不兼容，复算采用结构化输入' : undefined),
    inputSource:full ? 'ACADO 快照' : '结构化字段与重建参考', inputSnapshot:full, parameterHints:parameterHints(s,p,full),
    trajectory, targetFrame:snapshotStates ? 'ego' as const : 'map' as const,
    targetSource:snapshotStates ? {quality:'recorded' as const,note:'ACADO 快照'} : s.trajectorySources.target,
    reference, referenceFrame:recordedReference ? 'ego' as const : 'map' as const,
    referenceSource:recordedReference ? 'ACADO 快照' : s.trajectorySources.reference.quality, anchor:s.anchor };
}
export type RecordedMpc = ReturnType<typeof readRecordedMpc>;
