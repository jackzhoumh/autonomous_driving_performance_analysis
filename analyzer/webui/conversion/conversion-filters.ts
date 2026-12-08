import {randomUuid} from '../../../components/security/crypto-platform';
import type { FileLike, RecordingMetadata } from '../../../components/contracts/types';
import { type ButtonTiming, currentButton, duringButton } from '../logging/button-timing';
import { $, text, inputById, selectById, dialogById } from '../../../ui/ui';
import { showStatus } from '../appearance';
import { errorNotice, message, t, UiError, type UiMessage } from '../../../base/i18n/i18n';
import { formatConversionTime, parseConversionTime, type ConversionInput, type ConversionOptions } from '../../../components/conversion/conversion-options';

type Unit = ConversionOptions['timeUnit'];
interface Inspection { id: string; input: ConversionInput; worker?: Worker; action?: ButtonTiming; end?: ReturnType<ButtonTiming['hold']> }

export class ConversionFilters {
  private readonly advanced = $<HTMLDetailsElement>('conversionAdvanced');
  private readonly start = inputById('conversionStart');
  private readonly end = inputById('conversionEnd');
  private readonly unitPicker = selectById('conversionTimeUnit');
  private readonly search = inputById('conversionTopicSearch');
  private inputs: ConversionInput[] = [];
  private cache = new WeakMap<FileLike, RecordingMetadata>();
  private errors = new WeakMap<FileLike, UiMessage>();
  private pending?: Inspection;
  // Undefined selects all topics, including future additions. An empty Set selects none.
  private chosen?: Set<string>;
  private available: string[] = [];
  private complete = false;
  private origin?: bigint;
  private last?: bigint;
  private unit: Unit = 'relative';
  private manualStart = '';
  private manualEnd = '';

  constructor(private worker: () => Promise<Worker>, private changed: () => void) {
    this.advanced.ontoggle = () => this.sync(this.inputs);
    this.search.oninput = () => this.renderTopics();
    $('conversionTopicsAll').onclick = () => { this.chosen = undefined; this.sync(this.inputs); };
    $('conversionTopicsNone').onclick = () => { this.chosen = new Set(); this.sync(this.inputs); };
    $('conversionRetryIndex').onclick = () => {
      for (const { file } of this.inputs) this.errors.delete(file);
      this.sync(this.inputs);
    };
    this.start.oninput = () => { this.manualStart = this.start.value; showStatus('conversionTimeStatus'); };
    this.end.oninput = () => { this.manualEnd = this.end.value; showStatus('conversionTimeStatus'); };
    this.start.onblur = this.end.onblur = () => this.renderTimes();
    this.unitPicker.onchange = () => this.changeUnit(this.unitPicker.value as Unit);
  }
  seed(file: FileLike, info: RecordingMetadata) { this.cache.set(file, info); }
  clearData() {
    this.stopReading();
    this.cache = new WeakMap(); this.errors = new WeakMap();
    this.inputs = []; this.manualStart = ''; this.manualEnd = '';
    showStatus('conversionTimeStatus');
  }
  resetSettings() {
    this.chosen = undefined; this.search.value = '';
    this.unitPicker.value = this.unit = 'relative';
    this.manualStart = ''; this.manualEnd = '';
    showStatus('conversionTimeStatus');
  }
  stopReading() {
    const request = this.pending;
    this.pending = undefined;
    request?.end?.('cancelled');
    request?.worker?.postMessage({ kind: 'cancelInspect', id: request.id });
  }
  receive(id: string, metadata?: RecordingMetadata, error?: UiMessage) {
    if (!this.pending || this.pending.id !== id) return;
    const { input, action, end } = this.pending;
    this.pending = undefined;
    if (error) this.errors.set(input.file, error);
    else if (metadata) this.seed(input.file, metadata);
    try { duringButton(action, () => this.sync(this.inputs)); }
    finally { end?.(error ? 'failed' : 'finished'); }
  }
  private async inspect(input: ConversionInput) {
    const action = currentButton();
    const request: Inspection = { input, id: randomUuid(), action, end: action?.hold() };
    this.pending = request;
    try {
      const worker = await this.worker();
      if (this.pending !== request) return;
      request.worker = worker;
      worker.postMessage({ kind: 'inspect', id: request.id, input: { file: input.file, format: input.format, path: input.path, kind: input.kind } });
    } catch (error) { this.receive(request.id, undefined, errorNotice(error)); }
  }
  sync(inputs: ConversionInput[], read = true) {
    this.inputs = inputs;
    if (this.pending && !inputs.some(input => input.file === this.pending!.input.file)) this.stopReading();
    const topics = new Set<string>();
    let first: bigint | undefined, last: bigint | undefined, missing: ConversionInput | undefined, failed: ConversionInput | undefined;
    for (const input of inputs) {
      const info = this.cache.get(input.file);
      if (!info) {
        if (this.errors.has(input.file)) failed ??= input;
        else missing ??= input;
        continue;
      }
      for (const name of info.topics) topics.add(name);
      if (info.firstNs !== undefined && info.lastNs !== undefined) {
        const a = BigInt(info.firstNs), b = BigInt(info.lastNs);
        if (first === undefined || a < first) first = a;
        if (last === undefined || b > last) last = b;
      }
    }
    this.complete = !missing && !failed;
    this.available = [...topics].sort();
    this.origin = this.complete ? first : undefined;
    this.last = this.complete ? last : undefined;
    if (read && !this.pending && missing && this.isOpen() && (this.advanced.open || this.chosen !== undefined) && window.centuryAccess.allowed('page'))
      void this.inspect(missing);
    const cause = failed && this.errors.get(failed.file);
    const status = failed && cause ? { ...message('无法读取 {0} 的索引。{1}', failed.path, cause), detail: cause.detail }
      : missing ? message('正在读取话题和时间范围…') : inputs.length && first === undefined ? message('录包中没有消息时间。') : undefined;
    showStatus('conversionIndexStatus', status);
    $('conversionRetryIndex').hidden = !failed;
    this.renderTimes(); this.renderTopics(); this.changed();
  }
  private isOpen() { return dialogById('conversionDialog').open; }
  get topics(): string[] | undefined {
    if (!this.chosen) return [];
    if (!this.complete) return undefined;
    const names = this.available.filter(name => this.chosen!.has(name));
    return names.length ? names : undefined;
  }
  get blockedHint() {
    if (!this.chosen || !this.inputs.length) return '';
    if (!this.chosen.size) return t('请至少勾选一个话题。');
    if (!this.complete) return t('请在高级选项中查看话题索引。');
    return this.topics ? '' : t('当前录包与手选话题没有交集，请重新勾选。');
  }
  get times() {
    // Automatic endpoints describe the input, but do not clip messages if a recorder's header is inaccurate.
    return { start: this.manualStart, end: this.manualEnd, timeUnit: this.unit };
  }
  private renderTimes() {
    const auto = (value?: bigint) => value === undefined || this.origin === undefined ? '' : formatConversionTime(value, this.unit, this.origin);
    this.start.value = this.manualStart || auto(this.origin);
    this.end.value = this.manualEnd || auto(this.last);
  }
  private changeUnit(next: Unit) {
    try {
      const convert = (raw: string) => {
        if (!raw.trim()) return '';
        if (this.origin === undefined) throw new UiError(message('请先读完录包时间范围再切换手填时间的单位。'));
        return formatConversionTime(parseConversionTime(raw, this.unit, this.origin)!, next, this.origin);
      };
      const start = convert(this.manualStart), end = convert(this.manualEnd);
      this.manualStart = start; this.manualEnd = end; this.unit = next;
      showStatus('conversionTimeStatus'); this.renderTimes();
    } catch (error) {
      this.unitPicker.value = this.unit;
      showStatus('conversionTimeStatus', errorNotice(error));
    }
  }
  private renderTopics() {
    const list = $('conversionTopics');
    const focus = list.contains(document.activeElement) ? (document.activeElement as HTMLInputElement).value : undefined;
    const scroll = list.scrollTop, query = this.search.value.trim().toLowerCase();
    const rows = document.createDocumentFragment();
    let nextFocus: HTMLInputElement | undefined;
    if (this.advanced.open && this.isOpen()) for (const name of this.available) {
      if (!name.toLowerCase().includes(query)) continue;
      const box = document.createElement('input'), label = text('label', '', 'chip');
      box.type = 'checkbox'; box.value = name; box.disabled = !this.complete;
      box.checked = !this.chosen || this.chosen.has(name);
      box.onchange = () => {
        this.chosen ??= new Set(this.available);
        if (box.checked) this.chosen.add(name); else this.chosen.delete(name);
        this.renderCount(); this.changed();
      };
      if (focus === name) nextFocus = box;
      label.append(box, text('span', name)); rows.append(label);
    }
    list.replaceChildren(rows); list.scrollTop = scroll; nextFocus?.focus({ preventScroll: true });
    this.renderCount();
  }
  private renderCount() {
    const count = this.chosen ? this.available.filter(name => this.chosen!.has(name)).length : this.available.length;
    $('conversionTopicCount').textContent = this.complete ? t('已选 {0} / {1} 个话题', count, this.available.length) : '';
  }
}
