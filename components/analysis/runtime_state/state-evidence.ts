import {assign,getInitialSnapshot,setup,transition} from 'xstate';
import { get } from '../../../base/util';
import { message, UiError } from '../../../base/i18n/i18n';
import type { Message } from '../../contracts/types';
import type { StateTransition } from './state-machine';

type Scalar = string | number | boolean;
export interface GuardTest {
  input: string; op: 'eq' | 'lt' | 'le' | 'gt' | 'ge' | 'absLt'; value?: Scalar; parameter?: string;
}
export interface GuardRule { guardId?: string; guardValue?: Scalar; when?: GuardTest[]; }
export interface StateEvidence {
  revision: string; recordings: { name: string; size: number }[]; revisionPath?: string; branchPath?: string;
  inputs: Record<string, string>; parameters: Record<string, number>;
}
export interface GuardHit { id: string; kind: 'recorded' | 'reconstructed'; detail: string; }
export interface StateEvent {
  messageId: string; file: number; seq?: number | string; logNs: string; from: string; to: string;
  entry: boolean; cycleIndex?: number; guard?: GuardHit;
}

const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const name = (v: unknown): v is string => typeof v === 'string' && !!v.trim();
const scalar = (v: unknown): v is Scalar => typeof v === 'string' || typeof v === 'boolean' || Number.isFinite(v);
const path = (v: unknown): v is string => name(v) && v.split('.').every(k => /^[A-Za-z_]\w*$/.test(k) && !['__proto__','constructor','prototype'].includes(k));
function invalid(): never { throw new UiError(message('状态机条件证据定义无效。请核对版本、录包、字段和条件标识。')); }

export function readGuardRule(row: Record<string, unknown>): GuardRule {
  if (row.guardId === undefined && row.when === undefined && row.guardValue === undefined) return {};
  if (!name(row.guardId) || (row.guardValue !== undefined && !scalar(row.guardValue))) invalid();
  const rule: GuardRule = { guardId: row.guardId.trim() };
  if (row.guardValue !== undefined) rule.guardValue = row.guardValue;
  if (row.when !== undefined) {
    if (!Array.isArray(row.when) || !row.when.length) invalid();
    rule.when = row.when.map((test: unknown) => {
      if (!object(test) || !name(test.input) || !['eq','lt','le','gt','ge','absLt'].includes(String(test.op)) ||
        (test.value === undefined) === (test.parameter === undefined) ||
        (test.value !== undefined && (!scalar(test.value) || (test.op !== 'eq' && !Number.isFinite(test.value)))) ||
        (test.parameter !== undefined && !name(test.parameter))) invalid();
      return { input: test.input, op: test.op as GuardTest['op'], value: test.value as Scalar | undefined, parameter: test.parameter as string | undefined };
    });
  }
  return rule;
}

export function readEvidence(value: unknown): StateEvidence | undefined {
  if (value === undefined) return undefined;
  if (!object(value) || !name(value.revision) || (value.recordings !== undefined && !Array.isArray(value.recordings)) ||
    (value.revisionPath !== undefined && !path(value.revisionPath)) || (value.branchPath !== undefined && !path(value.branchPath))) invalid();
  const recordings = (value.recordings ?? []).map((r: unknown) => {
    if (!object(r) || !name(r.name) || !Number.isSafeInteger(r.size) || (r.size as number) < 0) invalid();
    return { name: r.name, size: r.size as number };
  });
  if (!recordings.length && !value.revisionPath) invalid();
  const inputs = value.inputs ?? {}, parameters = value.parameters ?? {};
  if (!object(inputs) || !Object.values(inputs).every(path) || !object(parameters) || !Object.values(parameters).every(Number.isFinite)) invalid();
  return { revision: value.revision.trim(), recordings, branchPath: value.branchPath as string | undefined, revisionPath: value.revisionPath as string | undefined,
    inputs: inputs as Record<string,string>, parameters: parameters as Record<string,number> };
}

// SHA-256 of controller/mpc_controller.cc in the corresponding Century checkout.
export const mpcGuardRevision = 'd64eca21580fbf6dfca544d69d28b7a99c918c5af529faad2893cfa32fe3fab8';
export const mpcGuardRevision801d3b53f = '0e4ccb1d9602488ce0ac81abe5c1c117e9b97262f8a3009ac62aa211ce670f9f';
export const legacyMpcGuardRevision = '414c1a46384b0c3e0a9e6951c498108bd3d85b618aaca6951e2b33c58cd5fa4a';
export function hasMpcGuardRules(revision?: string): boolean {
  return revision === mpcGuardRevision || revision === mpcGuardRevision801d3b53f || revision === legacyMpcGuardRevision;
}
export const planningGuardRevision = 'ab3a342d9d1131fba3b84bec5898f55b39e150478ac450dd3e35182dc6797433+c5714de453d38807f220c499414462a318a60c9c669a7e98d51689370a027725';
export const startingMaximum = 'STARTING.NORMAL.maximum_duration';
export const startingConverged = 'STARTING.NORMAL.errors_confirmed';
/** Input names denote the scheduler's decision-time values, supplied by the matching evidence map. */
export function presetGuardTests(role: string, revision: string, branch: StateTransition): GuardTest[] | undefined {
  const flag = (input: string, value = true): GuardTest => ({ input, op: 'eq', value });
  if (role === 'planning' && revision === planningGuardRevision) {
    switch (branch.guardId) {
      case 'PREPARE.TURN': return [flag('historyOvertakeSignal'), flag('laneChanging')];
      case 'RETURN.FINISH': return [flag('laneChanging',false)];
      case 'FINISH.DEFAULT': return [{ input:'stateTicks',op:'ge',value:10 }];
      case 'FAIL.DEFAULT': return [{ input:'stateTicks',op:'ge',value:30 }];
    }
  }
  if (role !== 'control' || !hasMpcGuardRules(revision)) return;
  if (branch.guardId === 'STATIONARY.OFF') return [flag('automationValid'),flag('automationEnabled',false),flag('stopped'),flag('parkingGearConfirmed')];
  switch (branch.guardId?.split('.')[2]) {
    case 'takeover': return [flag('takeoverFaultActive')];
    case 'invalid_gear': return branch.from === 'OFF' ? [flag('gearInputsValidForState',false),flag('waitingInitialChassis',false)] : [flag('gearInputsValidForState',false)];
    case 'blocking_fault': return [flag('newUnhandledFaults')];
    case 'station_fault': return [flag('reachedStation'),flag('newUnhandledFaults')];
    case 'automation_exit': return [flag('automationValid'),flag('automationEnabled',false)];
    case 'station_approach': return [flag('reachedStation'),flag('stopped',false)];
    case 'station_standstill': return [flag('reachedStation'),flag('stopped')];
    case 'gear_change': return [flag('planningGearChangedFromAccepted')];
    case 'endpoint_distance': return [flag('externalTrajectoryUsable'),flag('terminalDistanceValid'),
      ...(revision === legacyMpcGuardRevision ? [] : [flag('terminalMotionRequested', false)]),
      { input:'terminalDistance',op:revision === mpcGuardRevision ? 'lt' : 'le',parameter:'stoppingDistance' }];
    case 'moving_endpoint_distance': return [flag('externalTrajectoryUsable'), flag('terminalDistanceValid'),
      flag('terminalMotionRequested'), { input: 'terminalDistance', op: 'lt', parameter: 'movingStoppingDistance' }];
    case 'near_shift_standstill': return [flag('automationValid'), flag('automationEnabled'), flag('exitPending', false),
      flag('reachedStation', false), flag('stoppingTrajectoryReady'), flag('directionRequested'),
      flag('nearRestartShiftPending'), flag('stopped')];
    case 'standstill': return [flag('stopped'),flag('precisionStopPending',false)];
    case 'stopping_input_fault': return [flag('stoppingTrajectoryFault')];
  }
}
const mapped = (raw: Message, ev: StateEvidence, key: string) => Object.hasOwn(ev.inputs, key) ? get(raw, ev.inputs[key]) : undefined;
const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** Mirror UpdateStartingStationErrorConfirmation and DetermineStartingTransition at a recorded STARTING exit. */
export class StartingGuardWindow {
  private entry?: number;
  private confirmation?: number;
  private previousTime?: number;
  observe(from: string | undefined, to: string | undefined, raw: Message, ev: StateEvidence): GuardHit | undefined {
    const time = mapped(raw, ev, 'clock');
    if (from !== 'STARTING') {
      this.entry = (from === 'STATIONARY' || from === 'STOPPING') && to === 'STARTING' && finite(time) ? time : undefined;
      this.previousTime = this.entry; this.confirmation = undefined;
      return;
    }
    if (!finite(time) || this.entry === undefined || time < this.entry) { this.confirmation = undefined; return; }
    const p = ev.parameters, elapsed = time - this.entry;
    const station = mapped(raw, ev, 'stationError'), speedError = mapped(raw, ev, 'speedError');
    const within = finite(p.minimumDuration) && p.minimumDuration > 0 && elapsed >= p.minimumDuration &&
      mapped(raw, ev, 'stationErrorValid') === true && mapped(raw, ev, 'speedErrorValid') === true &&
      finite(station) && finite(speedError) && Math.abs(station) < p.stationThreshold && Math.abs(speedError) < p.speedThreshold;
    if (!within) this.confirmation = undefined;
    else if (this.confirmation === undefined || (this.previousTime !== undefined && time < this.previousTime)) this.confirmation = time;
    this.previousTime = time;
    if (to !== 'NORMAL' || !finite(p.maximumDuration) || p.maximumDuration <= 0 || (finite(p.minimumDuration) && p.maximumDuration < p.minimumDuration)) return;
    const clockEvidence = ev.inputs.clock + ' = ' + time + ', t₀ = ' + this.entry + ', Δt = ' + elapsed + ', max = ' + p.maximumDuration;
    if (elapsed >= p.maximumDuration) return { id: startingMaximum, kind: 'reconstructed', detail: clockEvidence };
    if (this.confirmation === undefined || !finite(p.confirmationDuration) || p.confirmationDuration <= 0 ||
      time < this.confirmation + p.confirmationDuration || !finite(mapped(raw, ev, 'speed')) ||
      !['referenceUsable','feedbackUsable','speedValid'].every(k => mapped(raw, ev, k) === true) || mapped(raw, ev, 'stopped') !== false) return;
    const inputs = ['stationErrorValid','speedErrorValid','referenceUsable','feedbackUsable','speedValid','speed','stopped']
      .map(key => ev.inputs[key] + ' = ' + mapped(raw, ev, key)).join(', ');
    return { id: startingConverged, kind: 'reconstructed', detail: clockEvidence + ', t₁ = ' + this.confirmation +
      ', min = ' + p.minimumDuration + ', hold = ' + p.confirmationDuration + ', |' + ev.inputs.stationError + '| = ' + Math.abs(station as number) +
      ' < ' + p.stationThreshold + ', |' + ev.inputs.speedError + '| = ' + Math.abs(speedError as number) + ' < ' + p.speedThreshold + ', ' + inputs };
  }
}

function testGuard(test: GuardTest, raw: Message, ev: StateEvidence): boolean | undefined {
  const actual = mapped(raw, ev, test.input);
  const threshold = test.parameter === undefined ? test.value : ev.parameters[test.parameter];
  if (!scalar(actual) || !scalar(threshold) || typeof actual !== typeof threshold) return;
  if (test.op === 'eq') return actual === threshold;
  if (!finite(actual) || !finite(threshold)) return;
  switch (test.op) {
    case 'lt': return actual < threshold;
    case 'le': return actual <= threshold;
    case 'gt': return actual > threshold;
    case 'ge': return actual >= threshold;
    case 'absLt': return Math.abs(actual) < threshold;
  }
}

interface Observation {
  type:'assess';
  alternatives:StateTransition[];
  raw:Message;
  evidence:StateEvidence;
  entered:boolean;
  starting?:GuardHit;
}
function assess(event:Observation, direct:boolean): GuardHit | undefined {
  const {alternatives,raw,evidence:ev,entered,starting} = event;
  const branches = alternatives.filter(g => !g.disabled);
  const verdict = (g: StateTransition) => {
    const tests = g.when?.map(test => testGuard(test, raw, ev));
    if (tests?.includes(false)) return false;
    return tests && !tests.includes(undefined) ? true : undefined;
  };
  const recorded = ev.branchPath ? get(raw, ev.branchPath) : undefined;
  if (direct) {
    const matches = alternatives.filter(g => g.guardId && (g.guardValue ?? g.guardId) === recorded);
    if (matches.length !== 1 || matches[0].disabled) return;
    const selected = matches[0];
    if ((starting && starting.id !== selected.guardId) || verdict(selected) === false ||
        branches.slice(0,branches.indexOf(selected)).some(g => verdict(g) === true)) return;
    return { id: matches[0].guardId!, kind: 'recorded', detail: ev.branchPath + ' = ' + JSON.stringify(recorded) };
  }
  // A sampled stay cannot distinguish a self-transition from ordinary residence.
  if (!entered) return;
  if (starting) return branches.some(g => g.guardId === starting.id) ? starting : undefined;
  for (const g of branches) {
    if (!g.guardId || !g.when) return;
    const passed = verdict(g);
    if (passed === false) continue;
    if (passed === undefined) return;
    const detail = g.when.map(test => ev.inputs[test.input] + ' = ' + JSON.stringify(mapped(raw, ev, test.input)) + ' (' +
      test.op + ' ' + (test.parameter ? test.parameter + '=' + ev.parameters[test.parameter] : JSON.stringify(test.value)) + ')').join(', ');
    return { id: g.guardId, kind: 'reconstructed', detail };
  }
}



// Observing a state transition and proving its guard are different questions.
// A recorded branch is authoritative, including a conflicting observation that
// cannot be confirmed. Only a missing branch permits input-based reconstruction.
const evidenceMachine = setup({
  types:{context:{} as {hit?:GuardHit}, events:{} as Observation},
  guards:{
    hasBranch:({event}) => {
      const value = event.evidence.branchPath && get(event.raw,event.evidence.branchPath);
      return value !== undefined && value !== null && Boolean(event.evidence.branchPath);
    },
    entered:({event}) => event.entered,
  },
  actions:{
    direct:assign({hit:({event})=>assess(event,true)}),
    reconstruct:assign({hit:({event})=>assess(event,false)}),
  },
}).createMachine({
  context:{},initial:'observing',states:{
    observing:{on:{assess:[{guard:'hasBranch',target:'reviewed',actions:'direct'},
      {guard:'entered',target:'reviewed',actions:'reconstruct'},{target:'unknown'}]}},
    reviewed:{always:[{guard:({context})=>context.hit!==undefined,target:'confirmed'},{target:'unknown'}]},
    confirmed:{type:'final'},unknown:{type:'final'},
  },
});
const observationStart = getInitialSnapshot(evidenceMachine);
export function confirmedGuard(alternatives:StateTransition[],raw:Message,evidence:StateEvidence,entered:boolean,starting?:GuardHit) {
  const [outcome] = transition(evidenceMachine,observationStart,{type:'assess',alternatives,raw,evidence,entered,starting});
  return outcome.context.hit;
}
