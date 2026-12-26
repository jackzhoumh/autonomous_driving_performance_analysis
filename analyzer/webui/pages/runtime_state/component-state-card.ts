import { chooseButtonFile, currentButton, duringButton, selectedButtonFile } from '../../logging/button-timing';
import { errorNotice, message, t, translate, type UiMessage } from '../../../../base/i18n/i18n';
import type { AnalysisProfile, CycleMeta, CycleView, DatasetInfo, ObservedStateGraph } from '../../../../components/contracts/types';
import { stateChange, componentStatePath, matchingState, observedStateMachine,
  readStateMachines, recordedState, stateEdges, type StateEdge, type StateMachine, type StateNode } from '../../../../components/analysis/runtime_state/state-machine';
import { clearStateDiagram, renderStateDiagram, stateLabel } from './state-machine-diagram';
import { StateNavigator, type StateNavigation } from './state-navigator';
import { isPseudostate, transitionRef } from './state-machine-layout';
import { builtInMpcStateMachine, controlStateLabel } from '../../../../components/analysis/runtime_state/mpc-state-machine';
import { builtInPlanningStateMachine } from '../../../../components/analysis/runtime_state/planning-state-machine';
import { appendCells, $, text } from '../../../../ui/ui';

export interface StateContext { profile: AnalysisProfile; info?: DatasetInfo; cycle?: CycleMeta; previous?: CycleMeta; view?: CycleView; }
interface MachineFile { name: string; machines: StateMachine[]; selected: number; }
interface Preset { create: (revision?: string) => StateMachine; name: string; source: string; }
const presets = new Map<string, Preset>([
  ['control', { create: builtInMpcStateMachine, name: '默认控制组件状态机', source: 'modules/control/controller/mpc_controller.cc · MPCControllerStateMachine' }],
  ['planning', { create: builtInPlanningStateMachine, name: '默认规划组件状态机', source: 'modules/planning/tasks/deciders/lane_overtake_decider/lane_overtake_fsm.cc · OverTakeFsm' }],
]);
interface Drawing {
  key: StateMachine | ObservedStateGraph | Preset; locale: string; machine: StateMachine; edges: StateEdge[];
  rows: Map<StateEdge, HTMLElement>; highlight: ReturnType<typeof renderStateDiagram>; active?: StateEdge;
}

export class ComponentStateCard {
  readonly root: HTMLElement;
  private readonly parts = new Map<string, Element>();
  private readonly preset: Preset | undefined;
  private readonly expanded = new WeakSet<ObservedStateGraph>();
  private file?: MachineFile;
  private pending?: symbol;
  private notice?: UiMessage;
  private locale = '';
  private multiple?: boolean;
  private drawing?: Drawing;
  private readonly navigator: StateNavigator;
  private readonly observedMachines = new WeakMap<ObservedStateGraph, StateMachine>();

  constructor(readonly role: string, serial: number, private context: () => StateContext, actions: StateNavigation,
    private onDefinitionChange?: () => void) {
    this.root = $<HTMLTemplateElement>('stateMachineCardTemplate').content.firstElementChild!.cloneNode(true) as HTMLElement;
    this.root.dataset.component = role;
    for (const element of this.root.querySelectorAll<HTMLElement>('[data-part]')) {
      const part = element.dataset.part!;
      element.setAttribute('id', role === 'control' ? part : 'component' + serial + '-' + part);
      this.parts.set(part, element);
    }
    this.root.setAttribute('aria-labelledby', this.part('componentName').id);
    this.preset = presets.get(role);
    this.navigator = new StateNavigator(this.root, role, actions, () => {
      if (this.root.isConnected) this.refresh(this.part('componentName').textContent!, !!this.multiple);
    });
    const input = this.part<HTMLInputElement>('stateMachineFile'), select = this.part<HTMLSelectElement>('stateMachineDefinition');
    this.part('chooseStateMachine').onclick = () => chooseButtonFile(input);
    input.onchange = () => selectedButtonFile(input, () => { const file = input.files?.[0]; input.value = ''; if (file) return this.load(file); });
    this.part('clearStateMachine').onclick = () => {
      this.pending = undefined; this.file = undefined; this.notice = undefined; this.definitionChanged();
    };
    select.onchange = () => { if (this.file) { this.file.selected = select.selectedIndex; this.definitionChanged(); } };
  }

  private part<T extends Element = HTMLElement>(name: string) { return this.parts.get(name)! as T; }

  get selectedDefinition() { return this.file?.machines[this.file.selected]; }
  get loadState() { return this.navigator.loadState; }

  private labelFor(raw: string, state?: StateNode): string | undefined {
    const imported = this.selectedDefinition;
    if (this.role === 'control') return controlStateLabel(raw, imported);
    const node = state ?? matchingState(imported, raw, false);
    if (!node) return undefined;
    const label = stateLabel(node);
    return !imported && this.preset && label.startsWith(node.id + '\n') ? label.slice(node.id.length + 1) : label.replaceAll('\n', ' · ');
  }

  private definitionChanged() {
    if (this.root.isConnected) this.refresh(this.part('componentName').textContent!, !!this.multiple);
    this.onDefinitionChange?.();
  }

  private async load(file: File) {
    const action = currentButton(), request = this.pending = Symbol();
    this.notice = message('正在读取状态机文件。');
    this.definitionChanged();
    try {
      const content = await file.text();
      if (this.pending !== request) return;
      const machines = readStateMachines(file.name, content, this.preset && { role: this.role, create: this.preset.create }), context = this.context();
      const raw = this.role === 'control' ? recordedState(context.cycle) : context.view?.componentStates[this.role]?.current.state;
      const selected = machines.findIndex(machine => matchingState(machine, raw, this.role === 'control'));
      this.file = { name: file.name, machines, selected: Math.max(0, selected) };
      this.notice = undefined;
    } catch (error) {
      if (this.pending === request) { action?.mark('failed'); this.notice = errorNotice(error); }
    } finally {
      if (this.pending === request) { this.pending = undefined; duringButton(action, () => this.definitionChanged()); }
      else action?.mark('cancelled');
    }
  }

  private draw(imported: StateMachine | undefined, graph: ObservedStateGraph | undefined, name: string) {
    const key = imported ?? this.preset ?? graph, body = this.part('stateMachineTransitions');
    const svg = this.part<HTMLElement>('runtimeStateDiagram');
    if (this.drawing && this.drawing.key === key && this.drawing.locale === this.locale) return this.drawing;
    this.drawing = undefined;
    body.replaceChildren(); this.part('stateMachineLoaded').hidden = !key;
    if (!key) { clearStateDiagram(svg); return; }
    let machine = imported ?? this.preset?.create() ?? this.observedMachine(graph!);
    if (imported?.preset && this.preset) {
      const localized = this.preset.create(imported.evidence?.revision);
      machine = { ...imported, title: localized.title, transitionNotes: localized.transitionNotes, states: localized.states, transitions: imported.transitions.map((g,i) => ({
        ...g, label: localized.transitions[i].label, caption: localized.transitions[i].caption })) };
    }
    const note = this.part('stateTransitionNote');
    note.replaceChildren(...(machine.transitionNotes ?? []).map(detail => text('p', detail)));
    note.hidden = !machine.transitionNotes?.length;
    const edges = stateEdges(machine), title = machine.title || name;
    this.part('stateDiagramName').textContent = title;
    const rows = new Map<StateEdge, HTMLElement>();
    const byDirection = new Map<string, typeof machine.transitions>();
    for (const g of machine.transitions) {
      const key = JSON.stringify([g.from,g.to]), group = byDirection.get(key) ?? [];
      group.push(g); byDirection.set(key,group);
    }
    const highlight = renderStateDiagram(svg, machine, edges, title, {
      state: id => this.navigator.chooseState(id), edge: (from,to) => {
        this.navigator.chooseEdge(from,to);
        if ((byDirection.get(JSON.stringify([from,to]))?.length ?? 0) > 1) {
          this.part<HTMLDetailsElement>('stateMachineEdgeTable').open = true;
          const edge = edges.find(e => e.from === from && e.to === to);
          if (edge) rows.get(edge)?.querySelector('button')?.focus();
        }
      } });
    const labels = new Map(machine.states.map(item => [item.id, stateLabel(item).replaceAll('\n', ' · ')]));
    const fragment = document.createDocumentFragment();
    for (const [i, edge] of edges.entries()) {
      const row = text('tr', '');
      const conditions = text('td','','state-edge-labels');
      const branches = byDirection.get(JSON.stringify([edge.from,edge.to]))!;
      if (isPseudostate(edge.from) || isPseudostate(edge.to) || !edge.labels.length) {
        conditions.textContent = edge.labels.join('\n') || (imported ? '—' : t('录包中已观测到此跳转。'));
      } else for (const [j,g] of branches.entries()) {
        const button = document.createElement('button'); button.type = 'button'; button.className = 'state-guard-link';
        button.textContent = g.label || g.guardId || '—'; button.title = g.guardId ?? '';
        if (g.guardId) button.dataset.guardId = g.guardId;
        button.onclick = () => this.navigator.chooseEdge(edge.from,edge.to,j); conditions.append(button);
      }
      appendCells(row, text('td', transitionRef(i), 'state-ref'), labels.get(edge.from)!, labels.get(edge.to)!, conditions);
      fragment.append(row); rows.set(edge, row);
    }
    body.append(fragment); this.part('stateMachineEdgeTable').hidden = !edges.length;
    return this.drawing = { key, locale: this.locale, machine, edges, rows, highlight };
  }

  releaseDataset() { this.navigator.releaseDataset(); }

  private observedMachine(graph: ObservedStateGraph) {
    let machine = this.observedMachines.get(graph);
    if (!machine) { machine = observedStateMachine(graph); this.observedMachines.set(graph,machine); }
    return machine;
  }

  refresh(name: string, multiple: boolean) {
    const context = this.context(), { profile, info, cycle, previous, view } = context;
    const role = this.role, control = role === 'control', file = this.file, imported = this.selectedDefinition;
    if (this.multiple !== multiple) {
      this.multiple = multiple;
      this.part<HTMLDetailsElement>('stateMachineEdgeTable').open = !multiple;
    }
    if (this.locale !== document.documentElement.lang) {
      this.locale = document.documentElement.lang;
      for (const node of this.root.querySelectorAll<HTMLElement>('[data-msg]')) node.textContent = t(node.dataset.msg!);
      this.part('stateViewport').setAttribute('aria-label', t('组件状态机图'));
      this.part('runtimeStateDiagram').setAttribute('aria-label', t('UML 状态机图'));
    }
    this.part('componentName').textContent = name;
    const graphs = info?.observedStates, graph = graphs && Object.hasOwn(graphs, role) ? graphs[role] : undefined;
    const large = graph && !this.preset && !imported && (graph.states.length > 64 || graph.transitions.length > 160);
    const collapsed = large && !this.expanded.has(graph!);
    const expand = this.part<HTMLButtonElement>('expandStateGraph');
    expand.hidden = !large;
    if (large) {
      expand.textContent = t(collapsed ? '展开完整状态图' : '收起完整状态图');
      expand.onclick = () => { if (collapsed) this.expanded.add(graph!); else this.expanded.delete(graph!); this.refresh(name, multiple); };
    } else expand.onclick = null;
    const source = this.part<HTMLInputElement>('stateMachinePath'), clear = this.part<HTMLButtonElement>('clearStateMachine');
    source.value = file?.name ?? t(this.preset?.name ?? (graph ? '录包观测的状态与跳转' : '未加载状态机'));
    source.title = file?.name ?? this.preset?.source ?? source.value;
    clear.disabled = !file && !this.pending;
    clear.textContent = t(this.preset ? '恢复内置状态机' : '清除自定义状态机');
    const select = this.part<HTMLSelectElement>('stateMachineDefinition');
    select.replaceChildren(...(file?.machines ?? []).map((item, i) => new Option(item.title || t('状态机 {0}', i + 1), String(i))));
    if (file) select.selectedIndex = file.selected;
    this.part('stateMachinePicker').hidden = !file || file.machines.length < 2;
    const status = this.part('stateMachineStatus');
    status.textContent = this.notice ? translate(this.notice) : ''; status.title = this.notice?.detail ?? '';
    const drawing = this.draw(imported, collapsed ? undefined : graph, file?.name ?? t('{0}的已观测状态', name));
    const empty = this.part('stateMachineEmpty');
    empty.hidden = !!drawing;
    if (!drawing) empty.textContent = collapsed ? t('录包中共观测到 {0} 个状态和 {1} 个跳转方向。', graph!.states.length, graph!.transitions.length)
      : t('可为此组件选择状态机文件，或打开含该组件状态字段的录包。');

    const observation = control && cycle ? { current: cycle, previous } : view?.componentStates[role];
    const now = observation?.current, before = observation?.previous;
    const machine = drawing?.machine ?? (graph && this.observedMachine(graph));
    const { raw, prior, state, former, comparable, changed } = stateChange(machine,before,now,control);
    const sourceId = control ? cycle?.id : view?.associations.find(a => a.role === role && !a.stale)?.messageId;
    const hit = this.navigator.refresh(info, cycle?.index, sourceId, imported ?? this.preset ?? graph, machine);
    const executed = changed || (!!hit?.guard && !hit.entry);
    const matched = executed && state && former ? drawing?.edges.find(e => e.from === former.id && e.to === state.id) : undefined;
    const edge = matched?.disabled ? undefined : matched;
    const path = componentStatePath(profile, role), current = this.part('runtimeStateValue');
    const currentLabel = raw ? this.labelFor(raw, state) ?? raw : t('未记录');
    this.part('runtimeStateLabel').textContent = t('当前{0}状态', name);
    current.textContent = currentLabel;
    current.className = raw ? 'runtime-state-value recorded' : 'runtime-state-value';
    this.part('runtimeStateRaw').textContent = raw ?? '—'; this.part('runtimeStateSignal').textContent = path || t('未配置字段');
    this.part('previousObservation').textContent = now ? [
      t('上一同源状态'), prior ? this.labelFor(prior,former) ?? prior : '—',
      before?.seq!==undefined ? '#'+before.seq : '',
      cycle ? t('录包时间 {0} s', cycle.t.toFixed(9)) : '',
      sourceId ?? '',
    ].filter(Boolean).join(' · ') : '';
    const transition = this.part('runtimeStateTransition');
    transition.classList.toggle('is-transition', executed);
    if (executed) {
      transition.replaceChildren(text('strong', t('状态跳转 {0} → {1}', this.labelFor(prior!, former) ?? prior!, currentLabel)),
        text('span', t('{0}序号 {1} → {2}', name, before?.seq ?? '—', now?.seq ?? '—')));
    } else {
      const association = view?.associations.find(a => a.role === role);
      const copy = !cycle ? '打开数据包后，选择控制周期查看。' : !path ? '请在信号映射中配置该组件的状态字段。' :
        !control && !view ? '正在读取所选周期的组件状态。' : !control && association?.stale ? '关联的组件消息已过期。' :
        !control && !now ? '当前周期缺少可用的组件消息。' :
        !raw ? (control ? '当前周期未记录控制状态。' : '组件消息未记录状态字段。') :
        !before ? (control ? '当前周期之前没有同源控制记录。' : '此前没有同源组件记录。') :
        !prior ? '上一条同源消息未记录状态。' : !comparable ? '相邻同源消息的时间或序号不连续。' :
        control ? '与上一周期状态相同。' : '与该组件上一条消息的状态相同。';
      transition.textContent = t(copy);
    }
    if (drawing) {
      drawing.highlight(state, edge);
      if (drawing.active) drawing.rows.get(drawing.active)?.classList.remove('is-transition');
      if (edge) drawing.rows.get(edge)?.classList.add('is-transition');
      for (const button of this.root.querySelectorAll<HTMLElement>('.state-guard-link.is-confirmed-guard')) button.classList.remove('is-confirmed-guard');
      if (hit?.guard) {
        const activeRow = edge ?? drawing.edges.find(e => e.from === hit.from && e.to === hit.to && !e.disabled);
        if (activeRow) for (const button of drawing.rows.get(activeRow)!.querySelectorAll<HTMLElement>('[data-guard-id]')) {
          button.classList.toggle('is-confirmed-guard', button.dataset.guardId === hit.guard.id);
        }
      }
      drawing.active = edge;
    }
    const notice = matched?.disabled ? '录包中的跳转方向在本版源码中被守卫禁用。' :
      drawing && raw && !state ? '当前状态机未定义此录包状态。' : drawing && executed && !edge ? '当前状态机未定义此录包跳转。' : '';
    this.part('stateMachineMatch').textContent = notice ? t(notice) : '';
    this.part('stateMachineMatch').hidden = !notice;
  }
}
