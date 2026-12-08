import { trackButtonWork } from '../../logging/button-timing';
import { t, errorNotice, translate, type UiMessage } from '../../../../base/i18n/i18n';
import type { DatasetInfo, LoadState } from '../../../../components/contracts/types';
import { appendCells, text } from '../../../../ui/ui';
import { lowerBound } from '../../../../base/util';
import { isPseudostate } from './state-machine-layout';
import type { StateMachine, StateTransition } from '../../../../components/analysis/runtime_state/state-machine';
import type { StateEvent } from '../../../../components/analysis/runtime_state/state-evidence';

export interface StateNavigation {
  read(role: string, machine?: StateMachine): Promise<StateEvent[]>;
  jump(index: number): void;
  loadChanged(): void;
}
const stateKey = (id: string) => JSON.stringify([id]);
const edgeKey = (from: string, to: string) => JSON.stringify([from,to]);
const pageSize = 128;

export class StateNavigator {
  private readonly target: HTMLSelectElement;
  private readonly guard: HTMLSelectElement;
  private readonly list: HTMLDetailsElement;
  private readonly rows: HTMLElement;
  private readonly before: HTMLButtonElement;
  private readonly after: HTMLButtonElement;
  private readonly more: HTMLButtonElement;
  private readonly status: HTMLElement;
  private readonly picker: HTMLElement;
  private info?: DatasetInfo;
  private key?: object;
  private machine?: StateMachine;
  private locale = '';
  private events: StateEvent[] = [];
  private byId = new Map<string, StateEvent>();
  private filtered: StateEvent[] = [];
  private linked: StateEvent[] = [];
  private currentIndex = -1;
  private messageId?: string;
  private pending = false;
  private failure?: UiMessage;
  private shown = 0;
  private request = 0;
  private readonly groups = new Map<string,StateTransition[]>();
  private readonly labels = new Map<string,string>();
  private readonly guardNames = new Map<string,string>();

  constructor(root: HTMLElement, private role: string, private actions: StateNavigation, private ready: () => void) {
    const part = <T extends HTMLElement>(id: string) => root.querySelector<T>('[data-part="' + id + '"]')!;
    this.target = part('stateEventFilter'); this.guard = part('stateGuardFilter'); this.picker = part('stateGuardPicker');
    this.list = part('stateEventList'); this.rows = part('stateEventRows'); this.status = part('stateEventStatus');
    this.before = part('previousStateEvent'); this.after = part('nextStateEvent'); this.more = part('moreStateEvents');
    this.target.onchange = () => { this.setGuards(); this.filter(); };
    this.guard.onchange = () => this.filter();
    this.before.onclick = () => this.step(-1); this.after.onclick = () => this.step(1);
    this.list.ontoggle = () => { this.shown = 0; this.rows.replaceChildren(); this.appendPage(); };
    this.more.onclick = () => this.appendPage();
  }

  get loadState(): LoadState { return this.pending ? 'loading' : this.failure ? 'failed' : 'ready'; }

  releaseDataset() {
    ++this.request;
    this.info = undefined; this.key = undefined; this.machine = undefined; this.locale = '';
    this.events = []; this.byId.clear(); this.filtered = []; this.linked = [];
    this.pending = false; this.failure = undefined; this.shown = 0;
    this.rows.replaceChildren(); this.groups.clear(); this.guardNames.clear(); this.labels.clear();
  }

  refresh(info: DatasetInfo | undefined, currentIndex: number | undefined, messageId: string | undefined, key: object | undefined, machine?: StateMachine) {
    this.currentIndex = currentIndex ?? -1; this.messageId = messageId;
    const changed = this.info !== info || this.key !== key, locale = document.documentElement.lang;
    if (changed || this.locale !== locale) {
      this.locale = locale; this.info = info; this.key = key; this.machine = machine;
      if (changed) {
        const request = ++this.request;
        this.events = []; this.byId.clear(); this.failure = undefined; this.pending = !!info;
        this.actions.loadChanged();
        if (info) void trackButtonWork(this.actions.read(this.role, machine).then(events => {
          if (request !== this.request) return;
          this.events = events; this.byId = new Map(events.map(e => [e.messageId,e]));
        }).catch(reason => { if (request === this.request) this.failure = errorNotice(reason); }).finally(() => {
          if (request !== this.request) return;
          this.pending = false; this.options(); this.ready(); this.actions.loadChanged();
        }));
      }
      this.options();
    } else this.position();
    return messageId ? this.byId.get(messageId) : undefined;
  }

  private options() {
    const chosen = this.target.value, guard = this.guard.value;
    this.labels.clear(); this.guardNames.clear(); this.groups.clear();
    for (const s of this.machine?.states ?? []) if (!isPseudostate(s.id)) this.labels.set(s.id, s.label.replaceAll('\n',' · '));
    for (const e of this.events) if (e.entry && !this.labels.has(e.to)) this.labels.set(e.to,e.to);
    const states = document.createElement('optgroup'); states.label = t('进入状态');
    for (const [id,label] of this.labels) states.append(new Option(label, stateKey(id)));
    const edges = document.createElement('optgroup'); edges.label = t('状态转移');
    for (const g of this.machine?.transitions ?? []) {
      if (isPseudostate(g.from) || isPseudostate(g.to)) continue;
      const key = edgeKey(g.from,g.to), existing = this.groups.get(key);
      if (existing) existing.push(g);
      else { this.groups.set(key,[g]); edges.append(new Option(this.direction(g.from,g.to),key)); }
      if (g.guardId) this.guardNames.set(g.guardId,g.label || g.guardId);
    }
    this.target.replaceChildren(new Option(t('全部状态进入'),''), states, edges);
    if ([...this.target.options].some(o => o.value === chosen)) this.target.value = chosen;
    this.setGuards(guard); this.filter();
  }

  private direction(from: string, to: string) { return (this.labels.get(from) ?? from) + ' → ' + (this.labels.get(to) ?? to); }
  private setGuards(preferred = '') {
    const choices = this.groups.get(this.target.value) ?? [];
    this.picker.hidden = !choices.some(g => g.label || g.guardId);
    this.guard.replaceChildren(new Option(t('选择具体条件'),''), ...choices.map((g,i) => new Option(g.label || g.guardId || '—', String(i))));
    this.guard.value = choices.length === 1 ? '0' : preferred;
    if (this.guard.selectedIndex < 0) this.guard.value = '';
  }
  chooseState(id: string) { this.target.value = stateKey(id); this.setGuards(); this.filter(); }
  chooseEdge(from: string, to: string, condition?: number) {
    this.target.value = edgeKey(from,to); this.setGuards(condition === undefined ? '' : String(condition));
    this.filter();
    if (!this.picker.hidden && this.guard.value === '') this.guard.focus({ preventScroll: true });
  }

  private filter() {
    const key = this.target.value, directions = this.groups.get(key);
    const parts: string[] = key ? JSON.parse(key) : [];
    if (!key) this.filtered = this.events.filter(e => e.entry);
    else if (!directions) this.filtered = this.events.filter(e => e.entry && e.to === parts[0]);
    else {
      const selected = this.guard.value === '' ? undefined : directions[Number(this.guard.value)];
      this.filtered = this.events.filter(e => e.from === parts[0] && e.to === parts[1] &&
        (this.picker.hidden ? e.entry : !!selected?.guardId && e.guard?.id === selected.guardId));
    }
    this.linked = this.filtered.filter(e => e.cycleIndex !== undefined).sort((a,b) => a.cycleIndex! - b.cycleIndex!);
    this.shown = 0; this.rows.replaceChildren(); this.appendPage();
    this.status.textContent = this.failure ? translate(this.failure) : this.pending ? t('正在查找录包事件…') : !this.info ? t('打开数据包后，选择控制周期查看。')
      : !this.picker.hidden && this.guard.value === '' ? t('请选择此方向的具体条件。')
      : !this.filtered.length ? t('没有可确认的命中时刻。') : t('共 {0} 次命中，{1} 次可定位到控制周期。',this.filtered.length,this.linked.length);
    this.position();
  }

  private neighbor(direction: number) {
    const at = lowerBound(this.linked, this.currentIndex + (direction > 0 ? 1 : 0), e => e.cycleIndex!);
    return this.linked[direction > 0 ? at : at - 1];
  }
  private step(direction: number) { const target = this.neighbor(direction); if (target) this.actions.jump(target.cycleIndex!); }
  private position() {
    this.before.disabled = !this.neighbor(-1); this.after.disabled = !this.neighbor(1);
    for (const row of this.rows.children) row.classList.toggle('is-current-event', (row as HTMLElement).dataset.message === this.messageId);
  }

  private appendPage() {
    this.more.hidden = true;
    if (!this.list.open || !this.info) return;
    const batch = document.createDocumentFragment(), stop = Math.min(this.shown + pageSize,this.filtered.length);
    for (let i=this.shown; i<stop; i++) {
      const e = this.filtered[i], row = document.createElement('tr'), ns = BigInt(e.logNs) - BigInt(this.info.originNs);
      row.dataset.message = e.messageId; row.classList.toggle('is-current-event',e.messageId === this.messageId);
      const cell = text('td', ''), reason = text('td',t('具体条件未知'));
      if (e.guard) {
        const details = document.createElement('details');
        details.append(text('summary',t(e.guard.kind === 'recorded' ? '录包确认' : '按定义复判') + ' · ' + (this.guardNames.get(e.guard.id) || e.guard.id)), text('code',e.guard.detail));
        reason.replaceChildren(details);
      }
      if (e.cycleIndex !== undefined) {
        const cycle = this.info.cycles[e.cycleIndex], jump = document.createElement('button'); jump.type = 'button';
        jump.textContent = cycle.seq !== undefined ? t('控制序号 {0}', cycle.seq) : t('周期 {0}',cycle.index+1);
        jump.onclick = () => this.actions.jump(cycle.index); cell.append(jump);
      } else cell.textContent = t('无关联控制周期');
      appendCells(row, this.info.files[e.file].name, (ns / 1000000000n) + '.' + String(ns % 1000000000n).padStart(9,'0'), String(e.seq ?? '—'), this.direction(e.from,e.to), reason, cell); batch.append(row);
    }
    this.rows.append(batch); this.shown = stop; this.more.hidden = stop >= this.filtered.length;
  }
}

