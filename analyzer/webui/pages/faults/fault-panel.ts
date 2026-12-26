import {createTaskProgress} from '../../../../ui/task-progress';
import {faultTable} from './fault-table';
import { currentButton, duringButton, pickerTime, trackButtonWork } from '../../logging/button-timing';
import { logFailure } from '../../../../components/logging/runtime-log';
import type { AnalysisProfile, CycleView, Message, DatasetInfo, FaultFilter, FaultFormat, LoadState } from '../../../../components/contracts/types';
import {diagnosticGroups} from '../../../../components/analysis/faults/grouping';
import { sourceNames } from '../../../../components/analysis/faults/faults';
import { tieredPath } from '../../../../components/analysis/faults/mpc-diagnostics';
import { associationNames } from '../../../../components/analysis/faults/fault-export';
import { $, numberText, text, tree, inputById, selectById, buttonById } from '../../../../ui/ui';
import { download } from '../../../../components/security/download';
import { showStatus } from '../../appearance';
import { errorNotice, message, t, translate, type UiMessage } from '../../../../base/i18n/i18n';
import { profileName } from '../../../common/profile';
import { requireAccess } from '../../../../components/security/access';

type Context = { info?: DatasetInfo; current?: CycleView; profile: AnalysisProfile };

type ExportRequest = (format: FaultFormat, cycleId: string | undefined, filter: FaultFilter | undefined,
  sink: WritableStream<Uint8Array<ArrayBuffer>>, progress: (copy: UiMessage, fraction: number) => void) => Promise<{ rowCount: number }>;

export class FaultPanel {
  private readonly progress = createTaskProgress($('faultExportProgress'), $('faultExportStatus'));
  private readonly table = faultTable($('faultBody'));
  private rawVersion = 0;
  private page = 0;
  private sources = new Set<string>();
  private exporting?: AbortController;
  constructor(private context: () => Context, private request: ExportRequest, private cancelWorker: () => void,
    private raw: (cycle: CycleView, role: string) => Promise<Message | undefined>, private reportLoad: (state: LoadState) => void) {
    $('faultSources').onchange = event => {
      const input = event.target as HTMLInputElement;
      if (input.checked) this.sources.add(input.value);
      else this.sources.delete(input.value);
      this.refresh();
    };
    $('faultSourcesAll').onclick = () => this.selectSources(true);
    $('faultSourcesNone').onclick = () => this.selectSources(false);
    $('faultFilter').onchange = () => this.refresh();
    $('faultBlocking').onchange = () => this.refresh();
    $('resetFaultFilters').onclick=()=>{
      inputById('faultSearch').value='';
      selectById('faultFilter').value='all';
      selectById('faultBlocking').value='all';
      this.selectSources(true);
      inputById('faultSearch').focus({preventScroll:true});
    };
    $('faultSearch').oninput = () => this.refresh();
    $('faultPrev').onclick = () => { this.page--; this.render(); };
    $('faultNext').onclick = () => { this.page++; this.render(); };
    $('rawTree').closest('details')!.ontoggle = () => { void this.renderRaw(); };
    $('rawSource').onchange = () => this.renderRaw();
    $('faultScope').onchange = () => {
      inputById('faultApplyFilter').checked = selectById('faultScope').value === 'cycle';
      this.buttons();
    };
    $('faultCsv').onclick = () => { void trackButtonWork(this.export('csv')); };
    $('faultJson').onclick = () => { void trackButtonWork(this.export('json')); };
    $('faultCancel').onclick = () => this.cancel();
  }

  reset() {
    this.cancel();
    this.exporting = undefined;
    const list = $('faultSources');
    list.replaceChildren();
    this.sources.clear();
    for (const role of Object.keys(this.context().profile.sources)) {
      this.sources.add(role);
      const label = text('label', '', 'chip'), input = document.createElement('input');
      input.type = 'checkbox'; input.value = role; input.checked = true;
      label.append(input, text('span', t(sourceNames[role] ?? role)));
      list.append(label);
    }
    showStatus('faultExportStatus');
    this.progress(0);
    this.refresh();
  }

  private selectSources(all: boolean) {
    for (const input of $('faultSources').querySelectorAll<HTMLInputElement>('input')) {
      input.checked = all;
      if (all) this.sources.add(input.value);
      else this.sources.delete(input.value);
    }
    this.refresh();
  }
  private filter(): FaultFilter {
    return { sources: [...this.sources], state: selectById('faultFilter').value as FaultFilter['state'],
      blocking: selectById('faultBlocking').value as FaultFilter['blocking'], search: inputById('faultSearch').value.trim() };
  }
  refresh() { this.page = 0; this.render(); }
  refreshLanguage() { this.render(); }
  translateSources() {
    for (const input of $('faultSources').querySelectorAll<HTMLInputElement>('input')) {
      input.nextElementSibling!.textContent = t(sourceNames[input.value] ?? input.value);
    }
  }
  private buttons() {
    const { info, current } = this.context();
    const isCycle = selectById('faultScope').value === 'cycle';
    const disabled = !!this.exporting || (isCycle ? !current : !info);
    for (const id of ['faultCsv', 'faultJson']) buttonById(id).disabled = disabled;
    $('faultCancel').hidden = !this.exporting;
    $('faultExportProgress').hidden = !this.exporting;
  }
  async renderRaw() {
    const container = $('rawTree'), version = ++this.rawVersion, current = this.context().current;
    const selected = selectById('rawSource').value;
    container.replaceChildren();
    if (!current || !selected || $('faultsPage').hidden || !container.closest('details')!.open) {
      this.reportLoad('ready');
      return;
    }
    this.reportLoad('loading');
    try {
      const data = await this.raw(current, selected);
      if (version !== this.rawVersion || current !== this.context().current || $('faultsPage').hidden) return;
      tree(container, data ?? null, t('消息'));
      this.reportLoad('ready');
    } catch (reason) {
      if (version !== this.rawVersion || current !== this.context().current || !window.centuryAccess.allowed('page')) return;
      container.textContent = translate(errorNotice(reason));
      this.reportLoad('failed');
    }
  }
  private render() {
    this.buttons();
    const { current, profile } = this.context(), filter = this.filter();
    const associations = (current?.associations ?? []).filter(a => this.sources.has(a.role));
    $('associations').replaceChildren(...associations.map(a => {
      const panel = text('div', '', 'association ' + (a.stale ? 'stale' : a.mode));
      panel.append(text('strong', t(sourceNames[a.role] ?? a.role) + ' · ' + t(associationNames[a.mode])),
        text('div', a.topic ?? ''), text('div', t('消息年龄 {0} s', numberText(a.age, 3)) + (a.stale ? ' · ' + t('时间无效或已过期') : '')));
      if (a.note) panel.append(text('div', t(a.note)));
      return panel;
    }));
    const allRows = current?.faults ?? [];
    const stale = new Set(associations.filter(a => a.stale).map(a => a.role));
    const {items,abnormalItems,abnormalFields,blocking,unknown}=diagnosticGroups(allRows,filter,stale);
    const entries=blocking ? [{blockingCount:blocking},...items] : items;
    let name = profileName(profile.name);
    if (allRows.some(row => row.path === tieredPath + '.severity')) {
      name = t('通道槽位定义（故障 {0} 项，信息 {1} 项）', allRows.filter(row => row.slotGroup === 'fault' && row.slotId).length,
        allRows.filter(row => row.slotGroup === 'info' && row.slotId).length);
    } else if (allRows.some(row => row.slotGroup === 'fault')) name = t('旧版控制位号 · 配置字典');
    $('faultSummary').textContent = current ? t('筛选命中 {0} 项 · 异常故障 {1} 项 · 异常字段 {2} 条 · 阻断 {3} 项 · 未知或过期 {4} 项 · 故障映射 {5}', items.length,abnormalItems,abnormalFields,blocking,unknown,name) : '';
    const size = 100, pages = Math.max(1, Math.ceil(entries.length / size));
    this.page = Math.min(Math.max(0, this.page), pages - 1);
    $('faultCount').textContent = items.length || !current ? t('{0} 条',items.length) : t('没有匹配项。');
    this.table(entries.slice(this.page*size,(this.page+1)*size),stale);
    $('faultPageNumber').textContent = `${this.page + 1} / ${pages}`;
    buttonById('faultPrev').disabled = this.page === 0;
    buttonById('faultNext').disabled = this.page === pages - 1;
    const select = selectById('rawSource'), old = select.value;
    select.replaceChildren(...associations.map(a => new Option(t(sourceNames[a.role] ?? a.role), a.role)));
    if (associations.some(a => a.role === old)) select.value = old;
    void trackButtonWork(this.renderRaw());
  }
  cancel() {
    if (!this.exporting) return;
    this.exporting.abort();
    this.cancelWorker();
    showStatus('faultExportStatus', message('正在取消导出…'));
  }
  private async export(format: FaultFormat) {
    const action = currentButton();
    if (!window.centuryAccess.allowed('page')) return;
    const { info, current } = this.context();
    const all = selectById('faultScope').value === 'dataset';
    if (this.exporting || !info || (!all && !current)) return;
    const cycleId = all ? undefined : current!.meta.id;
    const filter = inputById('faultApplyFilter').checked ? this.filter() : undefined;
    const name = `control-faults-${all ? 'full' : 'cycle-' + (current!.meta.seq ?? current!.meta.index)}.${format}`;
    const mime = format === 'json' ? 'application/json' : 'text/csv';
    const task = new AbortController();
    this.exporting = task;
    this.buttons();
    showStatus('faultExportStatus', message('正在准备导出…'));
    this.progress(0);
    const parts: Blob[] = [];
    let file: FileSystemWritableFileStream | undefined;
    try {
      // A file chosen by the user can be streamed without retaining a full dataset export in memory.
      if (all && typeof (window as any).showSaveFilePicker === 'function') {
        try {
          const handle = await pickerTime<any>(() => (window as any).showSaveFilePicker({ suggestedName: name,
            types: [{ description: format.toUpperCase(), accept: { [mime]: ['.' + format] } }] }));
          task.signal.throwIfAborted();
          requireAccess('page');
          file = await handle.createWritable();
        } catch (err) {
          if (!(err instanceof DOMException && ['SecurityError', 'NotAllowedError'].includes(err.name))) throw err;
        }
      }
      task.signal.throwIfAborted();
      let sink!: WritableStream<Uint8Array<ArrayBuffer>>;
      // A transferred writer can finish before the receiving browser sink has drained.
      const delivered = new Promise<void>((resolve, reject) => {
        task.signal.addEventListener('abort', () => reject(task.signal.reason), { once: true });
        sink = new WritableStream({
          async write(chunk) {
            try {
              requireAccess('page'); task.signal.throwIfAborted();
              if (file) await file.write(chunk);
              else parts.push(new Blob([chunk]));
            } catch (reason) { reject(reason); throw reason; }
          },
          close: resolve,
          abort: reject,
        });
      });
      const requested = duringButton(action, () => this.request(format, cycleId, filter, sink, (copy, fraction) => {
        if (this.exporting !== task || task.signal.aborted) return;
        showStatus('faultExportStatus', copy);
        this.progress(fraction);
      }));
      const [result] = await Promise.all([requested, delivered]);
      task.signal.throwIfAborted();
      requireAccess('page');
      if (file) await file.close();
      else download(name, new Blob(parts, { type: mime }));
      if (this.exporting === task) showStatus('faultExportStatus', message('已导出 {0} 条诊断', result.rowCount.toLocaleString()));
    } catch (err) {
      action?.mark(task.signal.aborted || (err as Error)?.name === 'AbortError' ? 'cancelled' : 'failed');
      logFailure(err, { operation: 'exportFaults', format });
      if (file) await file.abort().catch(() => {});
      if (this.exporting === task) {
        const copy = errorNotice(err);
        showStatus('faultExportStatus', task.signal.aborted || (err instanceof DOMException && err.name === 'AbortError')
          ? message('导出已取消') : { ...message('导出失败 · {0}', copy), detail: copy.detail });
      }
    } finally {
      if (this.exporting === task) { this.exporting = undefined; this.buttons(); }
    }
  }
}
