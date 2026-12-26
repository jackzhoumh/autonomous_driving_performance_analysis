import {timingSource, timingTable} from './timing-table';
import { type ButtonTiming, currentButton, duringButton } from '../../logging/button-timing';
import { showStatus } from '../../appearance';
import { Chart, renderLegend, type Curve } from '../../../../ui/chart';
import { errorNotice, message, t, type UiMessage } from '../../../../base/i18n/i18n';
import { metricColors } from '../../../../ui/palette';
import type { DatasetInfo, LoadState, TimingGroup } from '../../../../components/contracts/types';
import type { TimingResult, TimingSeries, TimingPoint } from '../../../../components/analysis/timing/timing';
import { $, text, inputById, selectById, buttonById } from '../../../../ui/ui';
import { finite } from '../../../../base/util';

type RequestTiming = (start: number, end: number | undefined, fileId: number | undefined,
  progress: (copy: UiMessage) => void) => Promise<TimingResult>;
interface TimingFigure { panel: HTMLElement; title: HTMLElement; legend: HTMLElement; chart: Chart; }
const timingTables = [
  ['component', 'timingComponents'], ['planning', 'timingPlanning'], ['control', 'timingControl'],
] as const;
function timingLabel(row: TimingSeries) {
  const call = /^控制器调用 (\d+)$/.exec(row.label);
  return call ? t('控制器调用 {0}', call[1]) : t(row.label);
}

function nearestFigure(container: HTMLElement, previous: Element[], index: number): Element {
  for (let distance = 1; distance < previous.length; distance++) {
    const next = previous[index + distance], prior = previous[index - distance];
    if (next?.isConnected) return next;
    if (prior?.isConnected) return prior;
  }
  return container.children[Math.min(index, container.childElementCount - 1)] ?? container;
}

export class TimingPanel {
  private readonly tables = new WeakMap<HTMLElement,ReturnType<typeof timingTable>>();
  private readonly figures = new Map<string, TimingFigure>();
  private nextFigureId = 0;
  private readonly mode = selectById('timingChartMode');
  private readonly source = selectById('timingSource');
  private readonly window = selectById('timingWindow');
  private readonly start = inputById('timingStart');
  private readonly end = inputById('timingEnd');
  private readonly read = buttonById('timingRun');
  private readonly selected = new Set<string>();
  private readonly displayed = new Set<string>();
  private dataset?: DatasetInfo;
  private active = false;
  private center?: number;
  private result?: TimingResult & { fileId?: number };
  private needsQuery = true;
  private datasetEnd?:number;
  private version = 0;
  private timer?: ReturnType<typeof setTimeout>;
  private endAction?: ReturnType<ButtonTiming['hold']>;

  constructor(private request: RequestTiming, private cancelRequest: () => void, private reportLoad: (state: LoadState) => void,
      private samples:(id:string)=>Promise<TimingPoint[]|undefined>,
      private locate:(file:number,time:number,ref?:string)=>void) {
    this.source.onchange = () => this.schedule();
    this.window.onchange = () => this.schedule();
    this.start.oninput = this.end.oninput = () => {
      this.window.value = 'custom';
      this.invalidate('ready');
      this.needsQuery = true;
      this.queryStatus(message('点击“读取耗时”查看所选区间。'));
    };
    this.read.onclick = () => this.schedule(0);
    $('timingCancel').onclick = () => {
      this.invalidate('cancelled');
      this.queryStatus(message('已取消耗时查询。'));
    };
    this.mode.onchange = () => this.renderCharts(false);
    $('timingSort').onchange = () => this.renderTables();
    $('timingFilter').oninput = () => this.renderTables();
  }

  setDataset(dataset?: DatasetInfo) {
    this.invalidate('ready');
    this.dataset = dataset;
    this.center = undefined;
    this.selected.clear(); this.displayed.clear();
    this.source.replaceChildren(new Option(t('全部来源'), ''));
    for (const [i, file] of (dataset?.files ?? []).entries()) this.source.add(new Option(`F${i + 1} · ${file.name}`, String(i)));
    this.window.value = dataset && !dataset.cycles.length ? 'all' : 'current';
    this.start.value = '0';
    this.end.value = '';
    this.read.disabled = !dataset;
    this.result = undefined;
    this.needsQuery = true;
    this.renderResult();
    this.nextFigureId = 0;
    this.queryStatus(message(dataset ? '选择时窗后查看耗时。' : '打开数据包后查看运行耗时。'));
    if (this.active && dataset) this.schedule();
  }

  setActive(active: boolean) {
    if (this.active === active) return;
    this.active = active;
    if (!active) this.invalidate();
    else if (this.needsQuery) this.schedule();
  }

  selectTime(time: number) {
    const changed = time !== this.center;
    this.center = time;
    if (this.window.value !== 'current') return;
    if (changed) this.needsQuery = true;
    if (this.active && this.needsQuery) this.schedule();
  }

  refreshLanguage() {
    this.source.options[0].textContent = t('全部来源');
    this.renderTables();
    this.renderCharts(false);
  }

  /** Keep the first visible table or figure in place across synchronous layout changes. */
  preserveReadingPosition(update: () => void) {
    if (!this.active || !this.result) return update();
    const page = $('timingPage'), navigation = $('analysisNavigation');
    const visibleTop = navigation.getBoundingClientRect().bottom;
    if (page.getBoundingClientRect().top >= visibleTop) return update();
    const container = $('timingFigures'), figures = [...container.children];
    const sections = [...page.querySelectorAll('.table-scroll'), ...figures];
    const anchor = sections.find(section => {
      const rect = section.getBoundingClientRect();
      return rect.height > 0 && rect.bottom > visibleTop && rect.top < window.innerHeight;
    });
    if (!anchor) return update();
    const top = anchor.getBoundingClientRect().top;
    update();
    const target = anchor.isConnected ? anchor : nearestFigure(container, figures, figures.indexOf(anchor));
    const rect = target.getBoundingClientRect(), navBottom = navigation.getBoundingClientRect().bottom;
    const desiredTop = top + rect.height <= navBottom ? navBottom : top;
    const delta = rect.top - desiredTop;
    if (Math.abs(delta) >= 0.5) window.scrollBy({ top: delta, behavior: 'instant' });
  }

  private invalidate(state?: LoadState) {
    buttonById('timingLocate').disabled = true;
    $('timingLocate').onclick = null;
    this.version++;
    clearTimeout(this.timer);
    this.endAction?.('cancelled'); this.endAction = undefined;
    this.cancelRequest();
    if (state) this.reportLoad(state);
  }

  private queryStatus(copy: UiMessage, canCancel = false) {
    this.preserveReadingPosition(() => {
      $('timingCancel').hidden = !canCancel;
      const shown = this.result;
      if (shown) {
        const source = shown.fileId === undefined ? message('全部来源') : this.source.options[shown.fileId + 1].text;
        const status = message('{0} · 当前显示 {1} ～ {2} s（{3}）', copy, shown.start.toFixed(6), shown.end.toFixed(6), source);
        showStatus('timingStatus', { ...status, detail: copy.detail });
      } else showStatus('timingStatus', copy);
    });
  }

  private schedule(delay = 120) {
    if (!this.dataset || !this.active) return;
    this.invalidate('loading');
    this.needsQuery = true;
    const version = this.version;
    this.queryStatus(message('正在准备耗时查询…'));
    const timing = currentButton(), end = timing?.hold();
    this.endAction = end;
    this.timer = setTimeout(() => {
      void duringButton(timing, () => this.run(version, timing)).finally(() => {
        end?.();
        if (this.endAction === end) this.endAction = undefined;
      });
    }, delay);
  }

  private showCompleted(result:TimingResult) {
    $('timingCancel').hidden=true;
    const counts = result.series.length ? message('{0} 项耗时', result.series.length) : message('该时窗未记录可识别的运行耗时');
    const interval = message('{0} ～ {1} s · {2}', result.start.toFixed(6), result.end.toFixed(6), counts);
    showStatus('timingStatus', result.unreadable ? message('{0} · {1} 条消息无法读取', interval, result.unreadable) : interval);
  }
  private async run(version: number, action?: ButtonTiming) {
    const mode = this.window.value;
    const centered = mode === 'current' && finite(this.center);
    const start = centered ? Math.max(0, this.center! - .5) : mode === 'custom' ? this.start.valueAsNumber : 0;
    const end = centered ? this.center! + .5 : mode === 'custom' ? this.end.valueAsNumber : undefined;
    if (finite(start)) this.start.value = start.toFixed(6);
    if (finite(end)) this.end.value = end.toFixed(6);
    const fileId = this.source.value === '' ? undefined : Number(this.source.value);
    if (this.result && !this.result.unreadable && this.result.fileId===fileId && this.result.start===start &&
        (this.result.end===end || end===undefined && this.result.end===this.datasetEnd)) {
      this.needsQuery=false;
      this.reportLoad('ready');
      this.showCompleted(this.result);
      return;
    }
    this.queryStatus(message('正在准备耗时查询…'), true);
    try {
      const result = await this.request(start, end, fileId, copy => {
        if (version === this.version) this.queryStatus(copy, true);
      });
      if (version !== this.version) return;
      this.preserveReadingPosition(() => {
        this.datasetEnd = end === undefined ? result.end : undefined;
        this.result = { ...result, fileId };
        this.displayed.clear();
        this.end.value = result.end.toFixed(6);
        const initial = result.series.find(row => row.group === 'component') ?? result.series[0];
        if (initial && !this.selected.size) this.selected.add(initial.id);
        this.renderResult();
        this.needsQuery = false;
        this.showCompleted(result);
        if (result.unreadable) action?.mark('failed');
        this.reportLoad(result.unreadable ? 'failed' : 'ready');
      });
    } catch (error) {
      if (version !== this.version) return;
      action?.mark('failed'); this.queryStatus(errorNotice(error));
      this.reportLoad('failed');
    }
  }

  private renderResult() {
    this.renderTables();
    this.renderCharts();
    // Detached charts belong to the previous window, including their zoom and observed SVG.
    for (const [key, figure] of this.figures) {
      if (figure.panel.isConnected) continue;
      figure.chart.set([], ['', '']);
      this.figures.delete(key);
    }
  }

  private renderTables() {
    for (const [group, id] of timingTables) this.renderTable(group, $(id));
  }

  private renderTable(group: TimingGroup, container: HTMLElement) {
    let draw = this.tables.get(container);
    if (!draw) { draw = timingTable(container); this.tables.set(container,draw); }
    const filter = inputById('timingFilter').value.trim().toLowerCase();
    const rows = this.result?.series.filter(row=>row.group===group) ?? [];
    const matches = (value:string)=>value.toLowerCase().includes(filter);
    const shown = rows.filter(row=>matches([row.component,t(row.component),row.label,timingLabel(row),row.topic,row.path].join(' ')));
    const sort=selectById('timingSort').value;
    if (sort==='mean' || sort==='max' || sort==='p95' || sort==='count') {
      shown.sort((a,b)=>(b[sort] ?? -Infinity) - (a[sort] ?? -Infinity));
    }
    const measured = new Set(rows.map(row=>row.component));
    const missing = group==='component' ? (this.result?.components ?? []).filter(name=>
      !measured.has(name) && matches(name+' '+t(name))) : [];
    draw(shown,missing,this.selected,timingLabel,(id,on)=>{
      if (on) this.selected.add(id);
      else this.selected.delete(id);
      this.renderTable(group,container);
      this.renderCharts();
    },t(filter ? '没有匹配项。':'本时窗未记录此类耗时。'), this.dataset?.files ?? []);
  }

  private readonly loadingSamples=new WeakSet<TimingSeries>();
  private renderCharts(reset = true) {
    const container = $('timingFigures'), compare = this.mode.value === 'compare';
    const groups = new Map<string, Curve[]>();
    const rows = this.result?.series ?? [];
    const order = new Map(timingTables.flatMap(([group]) => rows.filter(row => row.group===group))
      .map((row,index)=>[row.id,index]));
    for (const [index, row] of rows.entries()) {
      if (this.selected.has(row.id)) this.displayed.add(row.id);
      if (!this.displayed.has(row.id)) continue;
      if (row.count>row.points.length && !this.loadingSamples.has(row)) {
        const result=this.result;
        this.loadingSamples.add(row);
        void this.samples(row.id).then(samples=>{
          if (result!==this.result || !samples || samples.length!==row.count) return;
          row.points=samples;
          if (this.displayed.has(row.id)) this.renderCharts(false);
        }).catch(()=>this.loadingSamples.delete(row));
      }
      const key = compare ? '' : row.component;
      let curves = groups.get(key);
      if (!curves) groups.set(key, curves = []);
      curves.push({
        id: row.id, provenance: timingSource(row, this.dataset?.files[row.file]?.name), label: `F${row.file + 1} · ${t(row.component)} · ${timingLabel(row)}`,
        color: metricColors[index % metricColors.length],
        dash: row.report ? '6 4' : ['', '9 4', '4 4', '10 4 2 4'][Math.floor(index / metricColors.length) % 4],
        details:(_,i,add)=>{
          const sample=row.points[i];
          add(t('来源序号'),sample.seq);
          add(t('消息标识'),sample.ref); add(t('物理通道'),row.channel);
          add(t('原始字段'),row.path);
          add(t('原始数值'),sample.raw ?? sample.ms,row.sourceUnit ?? 'ms');
          add('t₀',sample.begin,row.sourceUnit); add('t₁',sample.end,row.sourceUnit);
          add(t('耗时'),sample.ms,'ms');
          add(t('调用次数'),sample.calls);
          add(t('最小值'),sample.minMs,'ms'); add(t('最大值'),sample.maxMs,'ms');
          add('P95',row.p95,'ms');
          add(t('换算系数'),({s:1000,ms:1,us:.001,ns:.000001})[row.sourceUnit ?? 'ms'],'ms/'+(row.sourceUnit ?? 'ms'));
        },
        points: row.points.map(p => ({
          x: p.t, y: p.ms,rowId:p.ref,
          note: row.report ? t('报告均值 · {0} 次', p.calls ?? 0) : undefined,
        })),
      });
    }
    const panels: HTMLElement[] = [];
    for (const [key, all] of groups) {
      const curves=all.filter(c=>this.selected.has(c.id));
      if (!curves.length && !this.figures.has(key)) continue;
      const figure = this.figures.get(key) ?? this.createFigure(key);
      const title = key ? t('{0}耗时', message(key)) : t('组件耗时对比');
      figure.title.textContent = title;
      figure.chart.svg.setAttribute('aria-label', title);
      const readings = all.slice().sort((a,b)=>order.get(a.id)! - order.get(b.id)!);
      figure.chart.reading={clock:'record',context:this.result,unit:'ms',all:readings,onPick:(curve,p)=>{
        const row=rows.find(r=>r.id===curve.id);
        const button=buttonById('timingLocate');
        button.disabled=!row || !this.dataset?.timelineSources?.length;
        if(row)button.onclick=()=>this.locate(row.file,p.x,p.rowId);
      }};
      figure.chart.set(curves, [t('录包相对时间（s）'), t('耗时（ms）')], false, reset);
      renderLegend(figure.legend, curves);
      panels.push(figure.panel);
    }
    if (!panels.length) {
      const instruction = this.result?.series.length ? '勾选上方项目以显示曲线。' : '当前没有可绘制的耗时样本。';
      panels.push(text('p', t(instruction), 'muted'));
    }
    panels.forEach((panel, index) => {
      const current = container.children.item(index);
      if (panel !== current) container.insertBefore(panel, current);
    });
    while (container.childElementCount > panels.length) container.lastElementChild!.remove();
  }

  private createFigure(key: string) {
    const panel = text('section', '', 'timing-figure');
    panel.dataset.component = key;
    const title = text('h4', '');
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('id', key ? 'timingChart-' + this.nextFigureId++ : 'timingChart');
    const tooltip = text('div', '', 'hover'), legend = text('div', '', 'legend');
    panel.append(title, svg, tooltip, legend);
    const chart = new Chart(svg, tooltip);
    const figure = { panel, title, legend, chart };
    this.figures.set(key, figure);
    return figure;
  }
}
