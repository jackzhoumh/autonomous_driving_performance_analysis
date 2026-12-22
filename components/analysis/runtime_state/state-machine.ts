import {comparableStateCycles} from '../../recording/continuity';
export {comparableStateCycles} from '../../recording/continuity';
import { message, UiError } from '../../../base/i18n/i18n';
import type { AnalysisProfile, ObservedStateGraph, StateSample } from '../../contracts/types';

import { readEvidence, readGuardRule, presetGuardTests, hasMpcGuardRules, startingMaximum, startingConverged, type StateEvidence, type GuardRule } from './state-evidence';

export interface StateNode { id: string; label: string; values: string[]; actions: string[]; }
export interface StateTransition extends GuardRule { from: string; to: string; label: string; caption?: string; disabled?: boolean; }
export interface StateMachine { evidence?: StateEvidence; preset?: string; title: string; transitionNotes?: string[]; states: StateNode[]; transitions: StateTransition[]; }
export interface StateEdge { from: string; to: string; labels: string[]; caption?: string; disabled?: boolean; }

export const initialStateId = '[*] initial';
export const finalStateId = '[*] final';
// MPCControllerState in modules/control/proto/control_cmd.proto.
export const controllerStates = [
  ['OFF', 0, '关闭'], ['STATIONARY', 1, '静止'], ['STARTING', 2, '启动中'],
  ['NORMAL', 3, '正常'], ['STOPPING', 4, '停车中'], ['ERROR', 5, '错误'],
] as const;
export const controllerStateLabels: Record<string, string> = Object.fromEntries(
  controllerStates.flatMap(([id, value, label]) => [[`MPC_CONTROLLER_STATE_${id}`, label], [id, label], [String(value), label]]),
);

export function componentStatePath(profile: AnalysisProfile, role: string): string {
  const binding = profile.bindings[role === 'control' ? 'state' : role + 'State'];
  return binding?.source === role ? binding.path : '';
}

export function stateValue(value: unknown): string | undefined {
  if (typeof value === 'string') return value || undefined;
  if (typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value))) return String(value);
  return undefined;
}

export function recordedState(cycle?: StateSample): string | undefined {
  return cycle?.state && cycle.state !== '未记录' ? cycle.state : undefined;
}



const lookups = new WeakMap<StateMachine, { values: Map<string, StateNode>; ids: Map<string, StateNode> }>();
export function matchingState(machine: StateMachine | undefined, raw: string | undefined, control = true) {
  if (!machine || !raw) return undefined;
  let lookup = lookups.get(machine);
  if (!lookup) {
    const values = new Map<string, StateNode>(), ids = new Map<string, StateNode>();
    for (const node of machine.states) {
      if (node.id === initialStateId || node.id === finalStateId) continue;
      ids.set(node.id, node);
      for (const value of node.values) if (!values.has(value)) values.set(value,node);
    }
    lookups.set(machine, lookup = { ids, values });
  }
  return lookup.values.get(raw) ?? lookup.ids.get(raw) ?? (control ? lookup.ids.get(raw.replace(/^MPC_CONTROLLER_STATE_/, '')) : undefined);
}

/** The event index and current card use the same adjacency and alias rules. */
export function stateChange(machine: StateMachine | undefined, before: StateSample | undefined, now: StateSample | undefined, control: boolean) {
  const raw = control ? recordedState(now) : now?.state, prior = control ? recordedState(before) : before?.state;
  const state = matchingState(machine, raw, control), former = matchingState(machine, prior, control);
  const comparable = !!(before && now && prior && raw && comparableStateCycles(before, now));
  const changed = comparable && prior !== raw && (!former || former !== state);
  return { raw, prior, state, former, comparable, changed };
}

export function stateEdges(machine: StateMachine): StateEdge[] {
  const edges = new Map<string, StateEdge>();
  for (const transition of machine.transitions) {
    const { from, to, label } = transition;
    const key = JSON.stringify([from, to]);
    const edge: StateEdge = edges.get(key) ?? { from, to, labels: [] };
    if (!edges.has(key) && transition.disabled) edge.disabled = true;
    if (!transition.disabled) delete edge.disabled;
    if (transition.caption) edge.caption = transition.caption;
    if (label && !edge.labels.includes(label)) edge.labels.push(label);
    edges.set(key, edge);
  }
  return [...edges.values()];
}

const node = (id: string, label = id): StateNode => ({ id, label, values: [], actions: [] });
const nonempty = (value: unknown): value is string => typeof value === 'string' && !!value.trim();
const endpoint = (id: string, pseudostate: string) => id === '[*]' ? pseudostate : id;
const lineBreaks = (label: string) => label.replace(/<br\s*\/?\s*>/gi, '\n').trim();

export function observedStateMachine(graph: ObservedStateGraph): StateMachine {
  // A recorded string can itself look like a UML pseudostate. Give samples separate internal IDs.
  const id = (value: string) => value === initialStateId || value === finalStateId || value.startsWith('recorded:') ? 'recorded:' + value : value;
  return { title: '', states: graph.states.map(value => ({ ...node(id(value), value), values: [value] })),
    transitions: graph.transitions.map(([from, to]) => ({ from: id(from), to: id(to), label: '' })) };
}

function machineOf(title: string, regular: StateNode[], transitions: StateTransition[]): StateMachine {
  if (!regular.length) throw new UiError(message('状态机文件没有状态定义。'));
  const states = [...regular];
  if (transitions.some(e => e.from === initialStateId)) states.push(node(initialStateId));
  if (transitions.some(e => e.to === finalStateId)) states.push(node(finalStateId));
  const ids = new Set(states.map(s => s.id));
  for (const edge of transitions) {
    if (!ids.has(edge.from) || !ids.has(edge.to)) {
      throw new UiError(message('转移 {0} → {1} 引用了未定义的状态。', edge.from, edge.to));
    }
  }
  return { title, states, transitions };
}

type PresetInput = { role: string; create: (revision?: string) => StateMachine };
function parseJson(content: string, preset?: PresetInput): StateMachine {
  let source: any;
  try { source = JSON.parse(content); }
  catch { throw new UiError(message('状态机文件的 JSON 语法无效。')); }
  const evidence = readEvidence(source?.evidence);
  if (source?.preset !== undefined) {
    if (!preset || source.preset !== preset.role || !evidence || source.states !== undefined || source.transitions !== undefined) {
      throw new UiError(message('证据文件的内置状态机与当前组件不匹配。'));
    }
    const machine = preset.create(evidence.revision);
    for (const branch of machine.transitions) branch.when = presetGuardTests(preset.role,evidence.revision,branch);
    const overrides = source.guards ?? {};
    if (!overrides || typeof overrides !== 'object' || Array.isArray(overrides)) throw new UiError(message('状态机守卫标识无效或重复。'));
    for (const [id, rule] of Object.entries(overrides)) {
      const matches = machine.transitions.filter(g => g.guardId === id && !g.disabled);
      if (matches.length !== 1 || !rule || typeof rule !== 'object' || Array.isArray(rule)) throw new UiError(message('状态机守卫标识无效或重复。'));
      const override = readGuardRule({ ...rule, guardId: id });
      const timed = preset.role === 'control' && hasMpcGuardRules(evidence.revision) && [startingMaximum,startingConverged].includes(id);
      if (override.when && (matches[0].when || timed)) throw new UiError(message('匹配源码的内置条件只接受录包值和字段映射。'));
      Object.assign(matches[0], override);
    }
    return { ...machine, evidence, preset: preset.role };
  }
  if (!Array.isArray(source?.states) || !Array.isArray(source?.transitions)) {
    throw new UiError(message('状态机 JSON 需要 states 和 transitions 数组。'));
  }
  const claimed = new Set([initialStateId, finalStateId, '[*]']);
  const states = source.states.map((row: any, i: number) => {
    if (!nonempty(row?.id) || (row.label !== undefined && !nonempty(row.label)) ||
      (row.actions !== undefined && (!Array.isArray(row.actions) || !row.actions.every(nonempty))) ||
      (row.values !== undefined && (!Array.isArray(row.values) || row.values.some((v: unknown) => !nonempty(v) && !Number.isSafeInteger(v))))) {
      throw new UiError(message('状态机 JSON 第 {0} 项状态定义无效。', i + 1));
    }
    const state = node(row.id.trim(), row.label?.trim() ?? row.id.trim());
    if (row.actions) state.actions = row.actions.map((action: string) => action.trim());
    state.values = [...new Set<string>(row.values?.map((v: string | number) => String(v).trim()) ?? [])];
    for (const value of new Set([state.id, ...state.values])) {
      if (claimed.has(value)) throw new UiError(message('状态标识或录包值 {0} 重复。', value));
      claimed.add(value);
    }
    return state;
  });
  const transitions = source.transitions.map((row: any, i: number) => {
    if (!nonempty(row?.from) || !nonempty(row?.to) || (row.label !== undefined && typeof row.label !== 'string')) {
      throw new UiError(message('状态机 JSON 第 {0} 项转移定义无效。', i + 1));
    }
    return { from: endpoint(row.from.trim(), initialStateId), to: endpoint(row.to.trim(), finalStateId), label: row.label?.trim() ?? '', ...readGuardRule(row) };
  });
  const ids = transitions.flatMap((g: StateTransition) => g.guardId ? [g.guardId] : []);
  if (new Set(ids).size !== ids.length) throw new UiError(message('状态机守卫标识无效或重复。'));
  return { ...machineOf(nonempty(source.title) ? source.title.trim() : '', states, transitions), evidence };
}

const header = /^[\t ]*stateDiagram(?:-v2)?[\t ]*\r?$/m;
const stateId = '[\\p{L}\\p{N}_.-]+';
const edgeEnd = `(\\[\\*\\]|${stateId})`;
const edgeLine = new RegExp(`^${edgeEnd}\\s*-->\\s*${edgeEnd}\\s*(?::\\s*(.*))?$`, 'u');
const aliasLine = new RegExp(`^state\\s+"([^"]+)"\\s+as\\s+(${stateId})$`, 'u');
const nodeLine = new RegExp(`^(?:state\\s+)?(${stateId})(?:\\s*:\\s*(.+))?$`, 'u');

function parseMermaid(content: string): StateMachine {
  const mark = header.exec(content)!;
  const lines = content.slice(mark.index + mark[0].length).split(/\r?\n/);
  const states = new Map<string, StateNode>(), transitions: StateTransition[] = [];
  const get = (id: string) => {
    const existing = states.get(id);
    if (existing) return existing;
    const added = node(id);
    states.set(id, added);
    return added;
  };
  let title = '', inNote = false;
  for (const source of lines) {
    const row = source.trim();
    if (inNote) { if (row === 'end note') inNote = false; continue; }
    if (/^note\s+(?:left|right)\s+of\s+/.test(row)) { inNote = !row.includes(':'); continue; }
    if (row.startsWith('accTitle:')) { title = row.slice(9).trim(); continue; }
    if (!row || /^(?:%%|direction\s|classDef\s|class\s|accDescr:)/.test(row)) continue;
    const edge = edgeLine.exec(row);
    if (edge) {
      if (edge[1] !== '[*]') get(edge[1]!);
      if (edge[2] !== '[*]') get(edge[2]!);
      transitions.push({ from: endpoint(edge[1]!, initialStateId), to: endpoint(edge[2]!, finalStateId), label: lineBreaks(edge[3] ?? '') });
      continue;
    }
    const alias = aliasLine.exec(row);
    if (alias) { get(alias[2]!).label = lineBreaks(alias[1]!); continue; }
    const state = nodeLine.exec(row);
    if (state) {
      const entry = get(state[1]!);
      if (state[2]) entry.actions.push(lineBreaks(state[2]));
      continue;
    }
    throw new UiError(message('平面 Mermaid 状态图不支持语句 {0}', row));
  }
  if (inNote) throw new UiError(message('Mermaid 状态图的注释缺少结束标记。'));
  return machineOf(title, [...states.values()], transitions);
}

export function readStateMachines(name: string, content: string, preset?: PresetInput): StateMachine[] {
  const extension = name.split('.').at(-1)?.toLowerCase();
  const input = content.replace(/^\uFEFF/, '');
  if (extension === 'json') return [parseJson(input, preset)];
  const blocks = extension === 'md' || extension === 'markdown'
    ? [...input.matchAll(/^[\t ]*(`{3,}|~{3,})[\t ]*mermaid[\t ]*\r?\n([\s\S]*?)^[\t ]*\1[\t ]*\r?$/gm)].map(m => m[2]!)
    : [input];
  const machines = new Map<string, StateMachine>();
  for (const block of blocks.filter(b => header.test(b))) {
    const current = parseMermaid(block);
    const nodes = current.states.filter(s => s.id !== initialStateId && s.id !== finalStateId);
    const key = JSON.stringify(nodes.map(s => s.id).sort());
    const previous = machines.get(key);
    if (!previous) { machines.set(key, current); continue; }
    const states = previous.states.filter(s => s.id !== initialStateId && s.id !== finalStateId).map(s => {
      const next = nodes.find(n => n.id === s.id)!;
      return { ...s, label: s.label === s.id ? next.label : s.label, actions: [...new Set([...s.actions, ...next.actions])] };
    });
    const edges = new Map([...previous.transitions, ...current.transitions].map(e => [JSON.stringify(e), e]));
    machines.set(key, machineOf(previous.title || current.title, states, [...edges.values()]));
  }
  if (!machines.size) throw new UiError(message('文件中没有可读取的 Mermaid 状态图。'));
  return [...machines.values()];
}
