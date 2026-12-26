import {createLogHost} from './log-host';
import { type ButtonTiming, currentButton, trackButtonWork } from './button-timing';
import { $, inputById, selectById, buttonById, dialogById } from '../../../ui/ui';
import {dataTable, type DataRow} from '../../../ui/data-table';
import { download } from '../../../components/security/download';
import { t, translate, currentLanguage, errorNotice } from '../../../base/i18n/i18n';
import { type LogSettings, type LogLevel, type LogEntry, defaultLogSettings, logFailure, logLevels } from '../../../components/logging/runtime-log';
import { requireAccess } from '../../../components/security/access';
import { decompressEntries, type LogBlock } from '../../../components/logging/log-store';
import type { RuntimeLogger } from '../../../components/logging/runtime-logger';

const input = (id: string) => inputById(id);
const sourceLabels = { page: '网页', analysis: '分析 Worker', conversion: '转换 Worker', storage: '日志存储' };
function messageText(row: LogEntry, locale = currentLanguage()) {
  const detail = row.notice.detail;
  return translate(row.notice, locale) + (detail ? ' · ' + detail : '');
}
function logDetails(row: LogEntry) {
  const fields = Object.entries(row.context ?? {}).map(([key, value]) => key + '=' + value);
  if (row.details) fields.push(JSON.stringify(row.details));
  return fields.join(' ');
}
const date = (time: number) => new Date(time).toLocaleString(currentLanguage(), { hour12: false, fractionalSecondDigits: 3,
  year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
export function logExport(blocks: LogBlock[], format: 'log' | 'jsonl', check: () => void) {
  let index = 0;
  const locale = currentLanguage();
  return new Response(new ReadableStream<Uint8Array>({
    async pull(controller) {
      check();
      if (index >= blocks.length) { controller.close(); return; }
      const rows = await decompressEntries(blocks[index++].blob);
      check();
      const lines = rows.map(row => {
        const time = new Date(row.time).toISOString(), message = messageText(row, locale);
        if (format === 'jsonl') return JSON.stringify({ ...row, time, message });
        const ctx = logDetails(row);
        return [time, row.level, row.source, row.session + '#' + row.seq, message, ctx].filter(Boolean).join(' ').replace(/[\r\n]+/g, ' ');
      });
      controller.enqueue(new TextEncoder().encode(lines.join('\n') + '\n'));
    },
  }), { headers: { 'Content-Type': format === 'jsonl' ? 'application/x-ndjson;charset=utf-8' : 'text/plain;charset=utf-8' } }).blob();
}

export class LogPanel {
  private scope: string;
  private displayLevels = new Set<LogLevel>(logLevels);
  private before?: string;
  private first?: string;
  private version = 0;
  private generation = 0;
  private frame = 0;
  private endFrame?: ReturnType<ButtonTiming['hold']>;
  private following = true;
  private lastScrollTop = 0;
  private viewportHeight = 0;
  private actionError = '';
  private readonly viewer = $('logViewer');
  private readonly floating = $('logFloat');
  private readonly scroll = $('logScroll');
  private readonly table = dataTable(this.scroll,'logRows');
  private renderTable(rows:DataRow[], empty:string) {
    this.table(['时间','等级','来源','消息'].map(label=>t(label)),rows,t(empty));
  }
  private readonly select = selectById('logScope');
  private readonly mountReader = createLogHost(this.viewer,this.scroll);
  constructor(private logger: RuntimeLogger) {
    this.scope = logger.session;
    this.renderTable([],'暂无日志。');
    logger.store.onChange = () => this.schedule();
    $('logRetention').onchange = () => this.fields();
    $('logDockButton').onclick = () => this.closeFloat();
    this.select.onchange = () => { this.scope = this.select.value; this.latest(); };
    const group = $('logDisplayLevels'), all = input('logAllLevels');
    const levels = [...group.querySelectorAll<HTMLInputElement>('input[value]')];
    group.onchange = event => {
      if (event.target === all) for (const level of levels) level.checked = all.checked;
      this.displayLevels = new Set(levels.filter(level => level.checked).map(level => level.value as LogLevel));
      all.checked = this.displayLevels.size === levels.length;
      all.indeterminate = this.displayLevels.size > 0 && !all.checked;
      this.renderTable([],this.displayLevels.size ? '正在筛选日志…' : '请选择要显示的日志等级。');
      buttonById('logOlder').disabled = true;
      this.latest();
    };
    $('logOlder').onclick = () => { this.before = this.first; this.following = false; this.schedule(true); };
    $('logLatest').onclick = () => this.latest();
    this.scroll.onscroll = () => {
      if (this.before || !this.visible() || !this.scroll.clientHeight) return;
      const top = this.scroll.scrollTop;
      const follows = top + this.scroll.clientHeight >= this.scroll.scrollHeight - 3;
      // Reparenting the reader and resizing a table can dispatch delayed scroll events.
      // Only a real move towards older records should suspend tail following.
      if (follows && !this.following) this.schedule(true);
      if (follows || (top < this.lastScrollTop && this.viewportHeight === this.scroll.clientHeight)) {
        this.following = follows;
      }
      this.trackViewport();
    };
    $('logClear').onclick = () => { requireAccess('settings'); $('logConfirm').hidden = false; $('logClearNo').focus(); };
    $('logClearNo').onclick = () => { $('logConfirm').hidden = true; };
    $('logClearYes').onclick = () => trackButtonWork(this.perform(async check => {
      $('logConfirm').hidden = true;
      await this.logger.clear(this.scope, check);
      this.latest();
    }));
    $('logTextExport').onclick = () => this.export('log');
    $('logJsonExport').onclick = () => this.export('jsonl');
    dialogById('settingsDialog').addEventListener('close', () => {
      if (!this.visible()) this.hide();
    });
    window.centuryAccess.onLock(() => { this.closeFloat(); this.hide(); });
  }
  private trackViewport() {
    this.lastScrollTop = this.scroll.scrollTop;
    this.viewportHeight = this.scroll.clientHeight;
  }
  private fields() {
    const sessionOnly = selectById('logRetention').value === 'session';
    input('logDays').disabled = input('logSessions').disabled = sessionOnly;
  }
  write(policy = defaultLogSettings) {
    selectById('logLevel').value = policy.level;
    selectById('logRetention').value = policy.persist ? 'local' : 'session';
    input('logCapacity').value = String(policy.maxMiB);
    input('logDays').value = String(policy.days ?? '');
    input('logSessions').value = String(policy.sessions ?? '');
    this.fields();
  }
  read(): LogSettings {
    const optional = (id: string) => input(id).validity.badInput || input(id).value !== '' ? input(id).valueAsNumber : null;
    return { level: selectById('logLevel').value as LogLevel, persist: selectById('logRetention').value === 'local',
      maxMiB: input('logCapacity').valueAsNumber, days: optional('logDays'), sessions: optional('logSessions') };
  }
  show() {
    if (!this.floating.hidden) this.closeFloat();
    void trackButtonWork(this.logger.store.refresh()).catch(error => this.report(error));
    this.schedule(true);
  }
  float() {
    requireAccess('settings');
    this.floating.hidden = false; this.mountReader(this.floating);
    $('logFloatButton').hidden = true; $('logDockButton').hidden = false;
    $('logDockButton').focus();
    if (this.following && !this.before) this.scroll.scrollTop = this.scroll.scrollHeight;
    this.trackViewport();
    this.schedule(true);
  }
  private closeFloat() {
    if (this.floating.hidden) return;
    this.mountReader($('logDock')); this.floating.hidden = true;
    $('logFloatButton').hidden = false; $('logDockButton').hidden = true;
    this.hide();
  }
  private visible() {
    return !this.floating.hidden || (dialogById('settingsDialog').open && !$('settings-logs').hidden);
  }
  leaveTab() { if (this.floating.hidden) this.hide(); }
  private hide() {
    this.version++; this.generation++;
    cancelAnimationFrame(this.frame); this.frame = 0; this.endFrame?.('cancelled'); this.endFrame = undefined;
    $('logConfirm').hidden = true; this.renderTable([],'暂无日志。');
    this.first = this.before = undefined; this.following = true;
    this.lastScrollTop = this.viewportHeight = 0;
  }
  private latest() { this.before = undefined; this.following = true; $('logConfirm').hidden = true; this.schedule(true); }
  private report(error: unknown) {
    logFailure(error, { operation: 'logs' });
    const issue = errorNotice(error); this.actionError = issue.detail ?? translate(issue); this.schedule();
  }
  private async perform(action: (check: () => void) => Promise<void>) {
    const generation = this.generation, timing = currentButton();
    const check = () => {
      requireAccess('settings');
      if (generation !== this.generation || !this.visible()) throw new DOMException('Cancelled', 'AbortError');
    };
    try { check(); this.actionError = ''; await action(check); }
    catch (error) { timing?.mark((error as Error).name === 'AbortError' ? 'cancelled' : 'failed'); if (generation === this.generation && (error as Error).name !== 'AbortError') this.report(error); }
  }
  private export(format: 'log' | 'jsonl') {
    void trackButtonWork(this.perform(async check => {
      const scope = this.scope;
      await this.logger.flush(); check();
      const blob = await logExport(await this.logger.store.snapshot(scope), format, check);
      check(); download('analysis-' + scope + '.' + format, blob, blob.type, 'settings');
    }));
  }
  schedule(force = false) {
    if (!this.visible()) return;
    if (force) { this.version++; cancelAnimationFrame(this.frame); this.frame = 0; this.endFrame?.('cancelled'); this.endFrame = undefined; }
    if (this.frame) return;
    const end = currentButton()?.hold();
    this.endFrame = end;
    this.frame = requestAnimationFrame(() => {
      this.frame = 0; this.endFrame = undefined;
      void this.render(force).then(() => end?.(), error => {
        end?.('failed');
        if (this.visible()) { $('logNotice').hidden = false; $('logNotice').textContent = translate(errorNotice(error)); }
      });
    });
  }
  private async render(force: boolean) {
    if (!this.visible() || !window.centuryAccess.allowed('settings')) return;
    const store = this.logger.store, blocks = store.index();
    const sessions = new Map(blocks.map(b => [b.session, b.started]));
    sessions.delete(this.logger.session);
    const choices = [[this.logger.session, t('当前会话')], ['all', t('全部会话')], ...[...sessions].reverse().map(([id, start]) => [id, date(start)])];
    if (!choices.some(([id]) => id === this.scope)) {
      this.scope = this.logger.session;
      this.before = undefined; this.following = true;
    }
    if (JSON.stringify([...this.select.options].map(o => [o.value, o.text])) !== JSON.stringify(choices))
      this.select.replaceChildren(...choices.map(([id, label]) => new Option(label, id)));
    this.select.value = this.scope;
    const size = blocks.reduce((n, b) => n + b.size, 0), count = blocks.reduce((n, b) => n + b.count, 0);
    $('logUsage').textContent = t('压缩占用 {0} MiB（{1} 字节） · {2} 条记录 · 本次已淘汰 {3} 条', (size / 1048576).toFixed(3), size, count, store.dropped);
    const warning = this.logger.unavailable ? t('glog 未能启动。') : store.compressionFailed ? t('日志压缩失败，未保存的条数已计入淘汰数量。') : store.storageFailed ? t('本机日志存储不可用，继续使用会话缓存。') : '';
    $('logNotice').textContent = this.actionError || warning; $('logNotice').hidden = !(this.actionError || warning);
    if (!force && !this.following) return;
    const v = ++this.version;
    const active = () => v === this.version && (force || this.following);
    const page = await store.page(this.scope, this.before, this.displayLevels, active);
    if (!active() || !this.visible() || !window.centuryAccess.allowed('settings')) return;
    const rows:DataRow[] = page.entries.map(row => {
      const detail = logDetails(row);
      return {key:row.session+'#'+row.seq,attributes:{'data-level':row.level},
        cells:[date(row.time),row.level,t(sourceLabels[row.source]),messageText(row)+(detail?'\n'+detail:'')]};
    });
    const empty = this.displayLevels.size === logLevels.length ? '暂无日志。' :
      this.displayLevels.size ? '所选范围内没有匹配等级的日志。' : '请选择要显示的日志等级。';
    this.renderTable(rows,empty);
    this.first = page.first;
    buttonById('logOlder').disabled = !page.hasOlder;
    if (!this.before && this.following) this.scroll.scrollTop = this.scroll.scrollHeight;
    else if (force && this.before) this.scroll.scrollTop = 0;
    this.trackViewport();
  }
}
