import {randomUuid} from '../../../components/security/crypto-platform';
import {createTaskProgress} from '../../../ui/task-progress';
import {intakeView} from './intake-view';
import {deleteConversionStore} from '../../../components/conversion/conversion-store';
import { type ButtonTiming, chooseButtonFile, currentButton, duringButton, pickerTime, selectedButtonFile, trackButtonWork } from '../logging/button-timing';
import { logFailure, recordLog, markLogReported } from '../../../components/logging/runtime-log';
import { $, text, inputById, selectById, buttonById, dialogById } from '../../../ui/ui';
import { download } from '../../../components/security/download';
import { showStatus } from '../appearance';
import { errorNotice, message, t, translate, type UiMessage } from '../../../base/i18n/i18n';
import { requireAccess } from '../../../components/security/access';
import { conversionModes, modeLabels, type ConversionInput, type ConversionMode, type ConversionOptions,
  type InputKind, type RecordingFormat } from '../../../components/conversion/conversion-options';
import type { ConversionCounts, ConversionStage, ConversionWarning, TopicWarning } from '../../../components/conversion/convert';
import type {ResolutionEntry} from '../../../components/conversion/descriptor-resolution';
import {methodLabel, ResolutionReport} from './resolution-report';
import type { RecordingMetadata } from '../../../components/contracts/types';
import type { ConversionResultFile } from '../../../components/conversion/conversion-store';
import { droppedRecordings, inspectRecordingGroups, pickedRecordings, publishConversion, relativeName, type RecordingGroup } from './conversion-directory';
import {launchLocalTool, recordingWorkerError} from '../../app/worker-asset';
import { ConversionFilters } from './conversion-filters';
import type { ConversionAction } from '../../workers/conversion/worker';

type Entry = ConversionInput & { analysis: boolean; checked: boolean; displayPath: string };
type Result = { id?: string; ready?: boolean; kind?: 'metadata'; metadata?: RecordingMetadata; stage?: ConversionStage | 'zip'; fraction?: number; counts?: ConversionCounts & { warnings: ConversionWarning[]; resolutions?: ResolutionEntry[] };
  files?: ConversionResultFile[]; zip?: { name: string; blob: Blob }; warning?: TopicWarning; error?: UiMessage };
type DirectoryPicker = (options: { mode: 'readwrite' }) => Promise<FileSystemDirectoryHandle>;
const picker = () => (window as Window & { showDirectoryPicker?: DirectoryPicker }).showDirectoryPicker;
const input = (id: string) => inputById(id);
const button = (id: string) => buttonById(id);

export class ConversionPanel {
  private readonly progress = createTaskProgress($('conversionProgress'), $('conversionStatus'));
  private readonly dialog = dialogById('conversionDialog');
  private readonly filters = new ConversionFilters(() => this.ensureWorker(), () => this.renderActions());
  private readonly resolutionReport = new ResolutionReport();
  private entries: Entry[] = [];
  private worker?: Worker;
  private loading?: Promise<Worker>;
  private workerReady?: ReturnType<ButtonTiming['hold']>;
  private generation = 0;
  private additions: Promise<void> = Promise.resolve();
  private adding = 0;
  private inputReport?: { count: number; issues: UiMessage[] };
  private job?: { id: string; kind: ConversionAction['kind']; end?: ReturnType<ButtonTiming['hold']> };
  private saving?: AbortController;
  private results: ConversionResultFile[] = [];
  private warnings: (TopicWarning | ConversionWarning)[] = [];
  constructor() {
    button('conversionClose').onclick = () => this.dialog.close();
    this.dialog.ondragover = e => e.preventDefault();
    this.dialog.ondrop = e => {
      e.preventDefault(); e.stopPropagation();
      if (!e.dataTransfer || !window.centuryAccess.allowed('page')) return;
      const version = this.generation;
      this.add(droppedRecordings(e.dataTransfer, input('conversionRecursive').checked, () => this.generation !== version));
    };
    for (const [field, directory] of [
      ['conversionFiles',false], ['conversionDirectory',true],
    ] as const) {
      input(field).onchange = () => selectedButtonFile(input(field), () => {
        const files = [...(input(field).files ?? [])]; input(field).value = '';
        if (!files.length) return;
        return this.add(Promise.resolve(pickedRecordings(files, directory, input('conversionRecursive').checked)));
      });
    }
    $('conversionMode').onchange = () => this.render();
    button('conversionRun').onclick = () => { void this.run(); };
    button('conversionCancel').onclick = () => { this.cancel(); showStatus('conversionStatus', message('操作已取消')); };
    const reset = () => { this.filters.resetSettings(); this.render(); };
    const clear = () => {
      this.cancel(); this.entries = []; this.results = []; this.warnings = []; this.inputReport = undefined;
      this.resolutionReport.set([]);
      this.filters.clearData();
      this.render(); showStatus('conversionStatus', message('转换列表已清空。'));
    };
    intakeView($('conversionIntake'),transfer=>{
      if (!window.centuryAccess.allowed('page')) return;
      const version = this.generation;
      this.add(droppedRecordings(transfer,input('conversionRecursive').checked,()=>this.generation!==version));
    },{
      files:()=>chooseButtonFile(input('conversionFiles')), directory:()=>chooseButtonFile(input('conversionDirectory')),
      reset,clear,
    });
    button('conversionSaveDirectory').onclick = () => { void trackButtonWork(this.save()); };
    button('conversionZip').onclick = () => { void this.startJob({ kind: 'zip', files: this.results }); };
    window.addEventListener('pagehide', () => this.cancel());
  }
  open() {
    requireAccess('page');
    this.dialog.showModal();
    this.render();
    void trackButtonWork(this.ensureWorker()).catch(error => this.report(error));
  }
  updateAnalysis(files: File[], formats: string[], kind: InputKind, append = false) {
    this.entries = [...(append ? this.entries.filter(e => e.analysis) : []),
      ...files.map((file,i) => this.entry(file, formats[i] as RecordingFormat, kind, true)),
      ...this.entries.filter(e => !e.analysis)];
    if (this.dialog.open) this.render();
  }
  private entry(file: File, format: RecordingFormat, kind: InputKind, analysis: boolean): Entry {
    return { file, format, kind, analysis, checked: true, path: kind === 'directory' ? relativeName(file) : file.name,
      displayPath: kind === 'directory' ? file.webkitRelativePath || file.name : file.name };
  }
  private add(selection: Promise<RecordingGroup[]>) {
    const version = this.generation, action = currentButton();
    // A slow directory enumeration can finish before a preceding addition.
    const pending = selection.then(groups => ({groups}), (error: unknown) => ({error}));
    this.adding++; this.render();
    this.additions = this.additions.then(async () => {
      try {
        const result = await pending;
        if ('error' in result) throw result.error;
        if (!result.groups.length || this.generation !== version) return;
        const { files, issues } = await inspectRecordingGroups(result.groups, () => this.generation !== version);
        if (this.generation !== version || !window.centuryAccess.allowed('page')) return;
        this.entries = this.entries.concat(files.map(file => ({ ...file, analysis: false, checked: true })));
        this.inputReport = { count: files.length, issues };
        if (!this.job && !this.saving) showStatus('conversionStatus');
      } catch (e) { if (this.generation === version) { action?.mark('failed'); this.report(e); } }
      finally { if (this.generation === version) { this.adding--; duringButton(action, () => this.render()); } else action?.mark('cancelled'); }
    });
    return this.additions;
  }
  private report(error: unknown) {
    logFailure(error, { operation: 'conversion' });
    if ((error as DOMException)?.name === 'AbortError') return;
    const notice = errorNotice(error);
    showStatus('conversionStatus', notice.detail ? message('转换操作失败 · {0}', notice.detail) : notice);
  }
  private selected() { return this.entries.filter(e => e.checked); }
  private ensureWorker() {
    if (this.worker) return Promise.resolve(this.worker);
    if (this.loading) return this.loading;
    const version = this.generation;
    const ready = currentButton()?.hold();
    this.workerReady = ready;
    const start = async () => {
      const worker = await launchLocalTool('conversion', () => version !== this.generation);
      this.worker = worker;
      worker.onmessage = (event: MessageEvent<Result>) => { if (worker === this.worker) this.receive(event.data); };
      worker.onerror = e => {
        if (worker !== this.worker) return;
        const reason = recordingWorkerError(e.message); markLogReported(reason);
        recordLog('FATAL', { ...message('转换 Worker 异常终止。'), detail: e.message }, undefined, 'conversion');
        this.cancel(false); this.report(reason);
      };
      return worker;
    };
    this.loading = start().catch(error => { ready?.('failed'); throw error; }).finally(() => { if (version === this.generation) this.loading = undefined; });
    return this.loading;
  }
  private receive(data: Result) {
    if (data.error) recordLog('ERROR', data.error, { request: data.id ?? '', operation: data.kind ?? this.job?.kind ?? 'conversion' }, 'conversion');
    if (data.kind === 'metadata' && data.id) { this.filters.receive(data.id, data.metadata, data.error); return; }
    if (data.ready) { this.workerReady?.(); this.workerReady = undefined; return; }
    if (!this.job || data.id !== this.job.id) return;
    if (!window.centuryAccess.allowed('page')) { this.cancel(); return; }
    if (data.warning) {
      this.warnings.push(data.warning);
      const list = $('conversionWarnings'); list.hidden = false; list.append(this.warningRow(data.warning));
      return;
    }
    if (data.stage) {
      if (data.stage === 'zip') { this.progress(data.fraction ?? 0); return; }
      const stages = { reading: [0, '正在读取转换输入…'], validating: [1, '正在校验所选话题…'], writing: [2, '正在写入转换结果…'] } as const;
      const [index, label] = stages[data.stage];
      this.progress((index + (data.fraction ?? 0)) / 3);
      showStatus('conversionStatus', message(label)); return;
    }
    const job = this.job; this.job = undefined;
    let failed = !!data.error;
    if (data.error) showStatus('conversionStatus', data.error.detail ? message('转换操作失败 · {0}', data.error.detail) : data.error);
    if (data.zip) {
      try { download(data.zip.name, data.zip.blob, 'application/zip'); }
      catch (error) { failed = true; this.report(error); }
    }
    if (data.files && data.counts) {
      this.results = data.files;
      const c = data.counts;
      this.warnings = c.warnings;
      const entries = c.resolutions ?? [];
      this.resolutionReport.set(entries);
      for (const entry of entries) {
        const proof = entry.evidence;
        recordLog('INFO', message('已恢复消息定义 · {0} · {1} · {2} 条原始消息',
          entry.topic, message(methodLabel(proof.method)), proof.message_count), {request: job.id}, 'conversion', entry);
      }
      showStatus('conversionStatus', message('读取 {0} · 筛除 {1} · 跳过 {2} · 去重 {3} · 写出 {4} 条消息', c.read,c.filtered,c.skipped,c.deduplicated,c.written));
    }
    try { this.render(); } finally { job.end?.(failed ? 'failed' : 'finished'); }
  }
  private run() {
    if (this.job || this.saving || this.adding) return;
    const inputs = this.selected().map(({ file, path, kind, format }) => ({ file, path, kind, format }));
    const mode = selectById('conversionMode').value as ConversionMode;
    if (!conversionModes(inputs).includes(mode)) return;
    const topics = this.filters.topics;
    if (!topics) return;
    const options: ConversionOptions = { mode, topics, ...this.filters.times,
      deduplicate: mode === 'merge' && input('conversionDedup').checked, strictSchema: mode === 'merge' && input('conversionStrict').checked,
      requireIndex: input('conversionIndex').checked };
    void this.startJob({ kind: 'convert', inputs, options });
  }
  private async startJob(action: ConversionAction) {
    if (this.job || this.saving || !window.centuryAccess.allowed('page')) return;
    const timing = currentButton();
    const job = { id: 'adpa-conversion-' + randomUuid(), kind: action.kind, end: timing?.hold() };
    this.job = job;
    if (action.kind === 'convert') {
      this.results = []; this.warnings = []; this.resolutionReport.set([]);
      showStatus('conversionStatus', message('正在读取转换输入…'));
    }
    this.render();
    this.progress(0);
    try {
      const worker = await this.ensureWorker();
      if (this.job !== job) return;
      requireAccess('page'); worker.postMessage({ ...action, id: job.id, actionId: timing?.id });
    } catch (error) { if (this.job === job) { this.cancel(false); this.report(error); } }
  }
  cancel(log = true) {
    if (log && this.job) recordLog('INFO', message('转换任务已取消。'), { request: this.job.id, operation: this.job.kind });
    this.job?.end?.(log ? 'cancelled' : 'failed');
    this.workerReady?.(log ? 'cancelled' : 'failed'); this.workerReady = undefined;
    const active = this.job || this.saving;
    this.filters.stopReading();
    this.generation++; this.adding = 0; this.additions = Promise.resolve();
    this.worker?.terminate(); this.worker = undefined; this.loading = undefined;
    this.saving?.abort();
    if (this.job?.kind === 'convert') { void deleteConversionStore(this.job.id).catch(() => {}); }
    this.job = undefined; this.render(false);
    if (active) showStatus('conversionStatus', message('操作已取消'));
  }
  private async save() {
    const choose = picker(); if (!choose || this.saving || this.job) return;
    const operation = new AbortController(); this.saving = operation;
    const action = currentButton(), files = this.results.slice(); this.render();
    try {
      requireAccess('page');
      const dir = await pickerTime(() => choose.call(window, { mode: 'readwrite' })); operation.signal.throwIfAborted(); requireAccess('page');
      const write = () => publishConversion(dir, files, operation.signal);
      if (navigator.locks) await navigator.locks.request('adpa-conversion-publish', { signal: operation.signal }, write);
      else await write();
      showStatus('conversionStatus', message('已保存 {0} 个转换文件。', files.length));
    } catch (e) { action?.mark(operation.signal.aborted || (e as Error)?.name === 'AbortError' ? 'cancelled' : 'failed'); this.report(e); }
    finally { this.saving = undefined; this.render(); }
  }
  private warningRow(w: TopicWarning | ConversionWarning) {
    const topic = w.topic || t('未命名话题');
    const label = 'skipped' in w
      ? t('警告 · {0} 已忽略话题 {1}（{2} 条消息）。来源 {3}。原因 {4}', w.output, topic, w.skipped, w.source, w.reason)
      : t('警告 · {0} 将忽略话题 {1}。来源 {2}。原因 {3}', w.output, topic, w.source, w.reason);
    return text('li', label);
  }
  render(readMetadata = true) {
    const report = $('conversionInputReport');
    report.replaceChildren();
    if (this.inputReport) {
      report.append(text('span', t('本次已加入 {0} 个录包。', this.inputReport.count)));
      if (this.inputReport.issues.length) {
        const list = document.createElement('ul');
        for (const issue of this.inputReport.issues) {
          const item = text('li', translate(issue));
          if (issue.detail) item.title = issue.detail;
          list.append(item);
        }
        report.append(list);
      }
    }
    const box = $('conversionInputs'); box.replaceChildren();
    if (!this.entries.length) box.append(text('p', t('选择或拖入录包文件和文件夹。'), 'muted'));
    for (const e of this.entries) {
      const label = document.createElement('label'), checkbox = document.createElement('input');
      checkbox.type = 'checkbox'; checkbox.checked = e.checked;
      checkbox.onchange = () => { e.checked = checkbox.checked; this.filters.sync(this.selected()); };
      label.append(checkbox, text('span', e.displayPath),
        text('small', [e.format, t(e.kind === 'directory' ? '文件夹' : '文件'), t(e.analysis ? '来自分析页' : '手动添加')].join(' · '), 'muted'));
      box.append(label);
    }
    this.filters.sync(this.selected(), readMetadata && !this.job && !this.saving);
    $('conversionResults').hidden = !this.results.length;
    this.resolutionReport.render();
    const warnings = $('conversionWarnings');
    warnings.hidden = !this.warnings.length;
    warnings.replaceChildren(...this.warnings.map(w => this.warningRow(w)));
    const paths = $('conversionPaths'); paths.replaceChildren();
    for (const file of this.results) paths.append(text('li', file.path));
    const zip = button('conversionZip');
    zip.textContent = t(this.job?.kind === 'zip' ? '正在打包 ZIP…' : '下载 ZIP 压缩包');
    zip.disabled = !!this.job || !!this.saving;
    button('conversionSaveDirectory').hidden = !this.results.length || !picker();
    button('conversionSaveDirectory').disabled = !!this.saving || !!this.job;
  }
  private renderActions() {
    const selected = this.selected(), modes = conversionModes(selected), select = selectById('conversionMode');
    const previous = select.value as ConversionMode;
    select.replaceChildren(...modes.map(m => new Option(t(modeLabels[m]), m)));
    if (modes.includes(previous)) select.value = previous;
    const mixed = new Set(selected.map(e => e.kind)).size > 1;
    if (mixed && selected.length > 1) {
      const unavailable = new Option(t(modeLabels.merge),'merge'); unavailable.disabled = true; select.add(unavailable);
    }
    const hints: string[] = [];
    if (this.filters.blockedHint) hints.push(this.filters.blockedHint);
    if (mixed) hints.push(t('同时勾选文件和文件夹时无法拼接。取消勾选其中一类即可拼接多个 record。'));
    if (selected.length && !modes.length) hints.push(t('请选择一个 MCAP 或一个及以上 record。'));
    if (selected.some(e => e.format === 'MCAP')) hints.push(t('record 使用 MCAP 录包时间。独立发布时间、序号、附件及自定义元数据无法写入此格式。'));
    $('conversionHint').textContent = hints.join(' ');
    button('conversionRun').disabled = !!this.job || !!this.saving || !!this.adding || !modes.length || !!this.filters.blockedHint;
    button('conversionCancel').hidden = !this.job && !this.saving;
    $('conversionProgress').hidden = !this.job;
    input('conversionDedup').disabled = input('conversionStrict').disabled = select.value !== 'merge';
  }
}
