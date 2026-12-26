import {ChartComparison} from '../../../../ui/chart-comparison';
import {Button, Checkbox, InputNumber, Select} from 'antd';
import {createRoot} from 'react-dom/client';
import {t, errorNotice, translate} from '../../../../base/i18n/i18n';
import {analysisVersion,displayUnit} from '../../../../components/analysis/statistics/signals';
import {finite} from '../../../../base/util';
import {controlMetrics, commandKey, candidateKeys, type ControlErrorResult, type ControlErrorRow, type ErrorKey} from '../../../../components/analysis/statistics/control-errors';
import type {CycleMeta, DatasetInfo, LoadState} from '../../../../components/contracts/types';
import {downloadCsv} from '../../../../components/security/download';
import {AntProvider} from '../../../../ui/ant-provider';
import {dataTable} from '../../../../ui/data-table';
import {exportChartReport, type ReportRow} from '../../../../ui/chart-report';
import {type Curve} from '../../../../ui/chart';
import {$, buttonById, numberText, text} from '../../../../ui/ui';
import {currentButton, duringButton, type ButtonTiming} from '../../logging/button-timing';
import {bindChartDownload} from '../../chart-download';
import type {PageState} from '../../page-state';
import {drawFigure, distributionCurves, emptyReason, figure, timeCurves, type Figure} from './figures';

type WindowMode = 'single' | 'follow' | 'custom' | 'all';
type Metric = typeof controlMetrics[number];
interface Detail {host: HTMLElement; heading: HTMLElement; notice: HTMLElement; time: Figure; density: Figure; cumulative: Figure}
interface Query {start: number; end: number; cycleId?: string; fileId?: number}
const units = ['m','deg','mps','degps'];
const headers = ['指标','单位','当前值','有效／总数','均值','标准差','RMS','P95 |误差|','P99 |误差|','最大绝对误差'];
const modeLabels: Record<WindowMode,string> = {single:'仅当前周期', follow:'跟随当前周期', custom:'自定义起止', all:'全包'};
const timeAxis = '录包相对时间（s）';

export class ControlErrorsPanel {
  private active = false;
  private mode: WindowMode = 'follow';
  private file: number | undefined;
  private mpc = false;
  private start = 0;
  private end = 10;
  private readonly draft = {start:0, end:10, before:5, after:5};
  private before = 5;
  private after = 5;
  private version = 0;
  private requested = '';
  private timer = 0;
  private result?: ControlErrorResult;
  private dataset?: DatasetInfo;
  private groups: ControlErrorRow[][] = [];
  private readonly selected = new Set<ErrorKey>(controlMetrics.map(m => m.key));
  private readonly sources = new Map<ErrorKey, string>();
  private readonly trends = new Map<string, Figure>();
  private readonly details = new Map<ErrorKey, Detail>();
  private readonly controls = $('controlErrorsControls');
  private readonly controlRoot = createRoot(this.controls);
  private readonly table = dataTable($('controlErrorsTable'));
  private loadedWindow?: Query;
  private status = '';
  private endAction?: ReturnType<ButtonTiming['hold']>;
  private drawn = false;
  private compare?: ChartComparison;
  private touched=false;
  private expand?:HTMLButtonElement;
  constructor(private readonly state: PageState, private readonly current: () => CycleMeta | undefined,
      private readonly query: (q: Query) => Promise<ControlErrorResult>, private readonly cancel: () => void,
      private readonly load: (state: LoadState) => void) {
    $('controlErrorsCsv').onclick = () => this.csv();
    bindChartDownload($('controlErrorsSvg'), 'control-errors.svg', () => this.exportReport());
  }
  setDataset(value?: DatasetInfo) {
    this.invalidate();
    this.compare?.stop();
    this.touched=false;
    this.dataset = value;
    this.file = undefined;
    this.loadedWindow = undefined; this.result = undefined; this.groups = []; this.sources.clear();
    this.status = ''; this.drawn = false;
    if (this.active) this.refresh();
    else if (this.details.size) this.draw(true);
  }
  private invalidate() {
    this.endAction?.('cancelled'); this.endAction = undefined;
    clearTimeout(this.timer); this.version++; this.requested = ''; this.cancel();
  }
  setActive(active: boolean) {
    if (this.active === active) return;
    this.active = active;
    if (active) this.refresh();
    else this.invalidate();
  }
  private initFigures() {
    if (this.details.size) return;
    for (const [i, unit] of units.entries()) {
      const host = document.createElement('div'); $('controlErrorsTrends').append(host);
      this.trends.set(unit, figure(host, 'errorsSummary' + i, 225));
    }
    for (const m of controlMetrics) {
      const host = document.createElement('section'), heading = text('h3',''), notice = text('p','','muted');
      host.dataset.errorMetric = m.key;
      const grid = text('div','','error-pair'), timeHost = text('div','','error-time');
      const densityHost = text('div',''), cumulativeHost = text('div','');
      grid.append(timeHost, densityHost, cumulativeHost);
      const toggle=document.createElement('button');
      toggle.type='button'; toggle.dataset.metricExpand='';toggle.dataset.help='metric-detail';
      grid.hidden=true;
      toggle.onclick=()=>{
        this.touched=true;
        grid.hidden=!grid.hidden;
        toggle.setAttribute('aria-expanded',String(!grid.hidden));
        this.expandLabel();
      };
      host.append(heading,toggle,notice,grid);
      $('controlErrorsDetails').append(host);
      this.details.set(m.key, {host,heading,notice,time:figure(timeHost, 'errorsTime' + m.key, 425),
        density:figure(densityHost, 'errorsDensity' + m.key, 260), cumulative:figure(cumulativeHost, 'errorsCdf' + m.key, 260)});
    }
    this.compare=new ChartComparison($('controlErrorsTable'),[
      ...(['time','density','cumulative'] as const).flatMap(kind=>controlMetrics.map(m=>{
        const f=this.details.get(m.key)![kind];
        return {chart:f.chart,legend:f.legend,enabled:()=>this.selected.has(m.key),
          label:()=>kind==='time' ? this.label(m) : this.label(m)+' · '+f.heading.textContent};
      })),
      ...[...this.trends.values()].map(f=>({chart:f.chart,legend:f.legend,label:()=>f.heading.textContent!})),
    ]);
    const expand=document.createElement('button');
    this.expand=expand;
    expand.dataset.help='metric-detail';expand.type='button';
    expand.onclick=()=>{
      this.touched=true;
      const open=Array.from(this.details.values()).some(d=>!d.host.hidden && d.host.querySelector('.error-pair')?.hasAttribute('hidden'));
      for(const d of this.details.values()) {
        d.host.querySelector<HTMLElement>('.error-pair')!.hidden=!open;
        d.host.querySelector('button')!.setAttribute('aria-expanded',String(open));
      }
      expand.textContent=t(open?'全部收起':'全部展开');
    };
    $('controlErrorsDetails').before(expand);
  }
  private expandLabel() {
    if (!this.expand) return;
    const shown=[...this.details.values()].filter(d=>!d.host.hidden);
    this.expand.disabled=!shown.length;
    this.expand.textContent=t(shown.length && shown.every(d=>!d.host.querySelector<HTMLElement>('.error-pair')!.hidden)
      ? '全部收起' : '全部展开');
  }
  private window(): Query | undefined {
    const cycles = this.dataset?.cycles, center = this.current();
    if (!cycles?.length) return;
    if (this.mode === 'all') return {start:0,end:cycles.at(-1)!.t,fileId:this.file};
    if (this.mode === 'custom') return {start:this.start,end:this.end,fileId:this.file};
    if (!center) return;
    let start = this.start, end = this.end;
    if (this.mode === 'follow') { start = Math.max(0, center.t - this.before); end = Math.min(cycles[cycles.length - 1].t, center.t + this.after); }
    if (this.mode === 'single') start = end = center.t;
    return {start,end,fileId:this.file,cycleId:this.mode === 'single' ? center.id : undefined};
  }
  refresh(language = false) {
    if (!this.active) return;
    this.initFigures(); this.renderControls();
    const q = this.window();
    if (!q) {
      this.invalidate();
      this.result = undefined; this.loadedWindow = undefined; this.groups = []; this.sources.clear();
      this.status = this.dataset ? t('当前时刻无有效控制周期') : '';
      this.draw(true); this.load('ready'); return;
    }
    if (language || !this.drawn) this.draw(!this.drawn);
    else { this.drawTable(); this.updateCursor(); }
    const key = JSON.stringify(q);
    if (this.requested === key) return;
    if (this.loadedWindow && JSON.stringify(this.loadedWindow) === key) {
      this.invalidate(); this.status = ''; this.draw(false); this.load('ready'); return;
    }
    this.invalidate();
    this.requested = key;
    const token = this.version;
    const action = currentButton();
    this.endAction = action?.hold();
    buttonById('controlErrorsCsv').disabled = true;
    buttonById('controlErrorsSvg').disabled = true;
    this.status = t('正在读取控制误差'); this.showStatus(); this.load('loading');
    this.timer = window.setTimeout(async () => {
      try {
        const result = await duringButton(action, () => this.query(q));
        if (token !== this.version) return;
        this.result = result; this.loadedWindow = q; this.status = '';
        const streams = new Map<string,ControlErrorRow[]>();
        for (const row of result.samples) {
          const id = row.file + ':' + row.channel;
          const group = streams.get(id);
          if (group) group.push(row); else streams.set(id, [row]);
        }
        this.groups = [...streams.values()];
        this.draw(true); this.load('ready'); this.endAction?.(); this.endAction = undefined;
      } catch (reason) {
        if (token !== this.version) return;
        this.requested = ''; this.status = translate(errorNotice(reason)); this.showStatus(); this.load('failed'); this.endAction?.('failed'); this.endAction = undefined;
      }
    }, 80);
  }
  private showStatus() {
    const q = this.loadedWindow;
    const summary = q ? t('录包时间 {0} ～ {1} s · {2} 个控制周期', q.start.toFixed(6), q.end.toFixed(6), this.result?.samples.length ?? 0) : '';
    $('controlErrorsStatus').textContent = [this.status, summary].filter(Boolean).join(' · ') ||
      t('打开数据包后，选择控制周期查看。');
  }
  private renderControls() {
    const options = Object.entries(modeLabels).map(([value,label]) => ({value,label:t(label)}));
    const field = (key: 'start'|'end'|'before'|'after', label: string) => <label key={key}>{t(label)} <InputNumber
      aria-label={t(label)} min={0} step={0.1} defaultValue={this.draft[key]} onChange={v => { this.draft[key] = v ?? NaN; }}
      onPressEnter={() => this.applyWindow()}/> s</label>;
    this.controlRoot.render(<AntProvider container={this.controls}><div className="row options" data-help="error-window">
      <label>{t('来源')} <Select aria-label={t('来源')} value={this.file ?? -1}
        options={[{value:-1,label:t('全部来源（保留重复）')}, ...(this.dataset?.files ?? []).map((f,i) => ({value:i,label:'F' + (i+1) + ' · ' + f.name}))]}
        onChange={value => { this.file = value < 0 ? undefined : value; this.refresh(); }}/></label>
      <label>{t('时窗')} <Select aria-label={t('时窗')} value={this.mode} options={options}
        onChange={mode => { this.mode = mode; this.applyWindow(); }}/></label>
      {this.mode === 'custom' && [field('start','开始'),field('end','结束')]}
      {this.mode === 'follow' && [field('before','向前时长'),field('after','向后时长')]}
      {(this.mode === 'custom' || this.mode === 'follow') && <Button onClick={() => this.applyWindow()}>{t('应用时窗')}</Button>}
      <label data-help="command-basis">{t('指令误差口径')} <Select aria-label={t('指令误差口径')} value={this.mpc ? 'mpc' : 'command'}
        options={[{value:'command',label:t('最终指令')},{value:'mpc',label:t('MPC 指令')}]}
        onChange={value => {this.mpc = value === 'mpc'; this.renderControls(); this.draw(true);}}/></label>
    </div></AntProvider>);
  }
  private applyWindow() {
    this.renderControls();
    const draft = this.draft;
    const range = this.mode === 'custom' ? [draft.start,draft.end] : [draft.before,draft.after];
    if ((this.mode === 'custom' || this.mode === 'follow') &&
        (!range.every(v => finite(v) && v >= 0) || (this.mode === 'custom' && draft.start > draft.end))) {
      this.invalidate(); this.status = t('统计时间范围无效'); this.showStatus(); this.load('failed');
      buttonById('controlErrorsCsv').disabled = true; buttonById('controlErrorsSvg').disabled = true; return;
    }
    if (this.mode === 'custom') { this.start = draft.start; this.end = draft.end; }
    if (this.mode === 'follow') { this.before = draft.before; this.after = draft.after; }
    this.refresh();
  }
  private basisLabel() { return t(this.mpc ? 'MPC 指令' : '最终指令'); }
  private label(m: Metric) {
    return t(m.label) + (Object.hasOwn(candidateKeys,m.key) ? ' · ' + this.basisLabel() : '');
  }
  private metricRows() {
    const cycle = this.state.cycle, meta = this.current();
    const current = cycle?.meta.id === meta?.id && (this.file === undefined || meta?.file === this.file) ? cycle?.controlErrors : undefined;
    return controlMetrics.map(metric => {
      const key = commandKey(metric.key,this.mpc), d = this.result?.distributions[key];
      const stats = [d?.mean,d?.std,d?.rms,d?.p95,d?.p99,d?.maxAbs];
      const cells = [this.label(metric),displayUnit(metric.unit),numberText(current?.values[key],6),
        (d?.count ?? 0) + ' / ' + (this.result?.samples.length ?? 0),...stats.map(v=>numberText(v,6))];
      return {metric,key,stats,cells};
    });
  }
  private drawTable() {
    const titles = headers.map(k=>t(k));
    this.table(titles,this.metricRows().map(({metric,key,cells,stats})=>({
      key:metric.key,cells:[<span data-signal={'controlErrors.'+key} data-series-label={cells[0]} data-curve-source={this.sources.get(metric.key) ?? t('没有有效样本')}>
        <Checkbox checked={this.selected.has(metric.key)} onChange={e=>{
          if (e.target.checked) this.selected.add(metric.key); else this.selected.delete(metric.key);
          this.draw(false,metric);
        }}>{cells[0]}</Checkbox>
        <Button size="small" type="link" data-help="metric-detail" disabled={!this.selected.has(metric.key)}
          onClick={()=>{
            const host=this.details.get(metric.key)!.host, button=host.querySelector('button')!;
            if(button.getAttribute('aria-expanded')!=='true')button.click();
            button.scrollIntoView({block:'start'});button.focus({preventScroll:true});
          }}>{t('详情')}</Button></span>,...cells.slice(1).map((value,i)=><>
          <span className="error-stat-label" aria-hidden="true">{titles[i+1]}</span>
          <span title={finite(stats[i-3]) ? String(stats[i-3]) : undefined}>{value}</span></>)]
    })));
  }
  private exportReport() {
    const q = this.loadedWindow, result = this.result;
    if (!q || !result || !this.dataset) return Promise.resolve(undefined);
    const rows: ReportRow[] = [];
    const active = units.filter(unit=>controlMetrics.some(m=>m.unit===unit && this.selected.has(m.key)));
    for (let i=0;i<active.length;i+=2) {
      rows.push({figures:active.slice(i,i+2).map(unit=>{
        const f = this.trends.get(unit)!;
        return {chart:f.chart,title:f.heading.textContent!,height:270};
      })});
    }
    for (const m of controlMetrics.filter(m=>this.selected.has(m.key))) {
      const d=this.details.get(m.key)!, valid=result.distributions[commandKey(m.key,this.mpc)].count;
      const empty = valid ? undefined : d.notice.textContent!;
      rows.push({heading:this.label(m)+' · '+(valid ? d.notice.textContent : '0 / '+result.samples.length),
        figures:[{chart:d.time.chart,title:t('误差时序'),height:360,empty}]},
      {figures:[d.density,d.cumulative].map(f=>({chart:f.chart,title:f.heading.textContent!,height:280,empty}))});
    }
    const files = this.dataset.files.flatMap((f,i)=>q.fileId===undefined || q.fileId===i ? ['F'+(i+1)+' · '+f.name] : []);
    const selectedCycle = this.current();
    const cycleLabel = t('控制序号 {0}',selectedCycle?.seq??'—') + (selectedCycle ? ' · F'+(selectedCycle.file+1)+' @ '+selectedCycle.t.toFixed(6)+' s' : '');
    return exportChartReport({title:t('控制误差'),summary:[t('来源')+' · '+files.join(' / '),
      t('录包时间 {0} ～ {1} s · {2} 个控制周期',q.start.toFixed(6),q.end.toFixed(6),result.samples.length),
      cycleLabel+' · '+t('指令误差口径')+' · '+this.basisLabel()],
      table:{headers:headers.map(k=>t(k)),rows:this.metricRows().filter(r=>this.selected.has(r.metric.key)).map(r=>r.cells)},rows});
  }
  private updateCursor() {
    const cycle = this.current();
    const time = this.file === undefined || this.file === cycle?.file ? cycle?.t : undefined;
    const view = time !== undefined && this.state.cycle?.meta.id === cycle?.id ? this.state.cycle : undefined;
    const update = (figure: Figure) => {
      figure.chart.setCursor(time);
      figure.chart.setPoses(view, this.state.selection.frame);
    };
    this.trends.forEach(update);
    this.details.forEach(d => update(d.time));
  }
  private draw(reset: boolean, changed?:Metric) {
    if (!this.details.size) return;
    const grouped = new Map<string,Curve[]>(), candidates = new Map<string,Curve[]>();
    const q = this.loadedWindow, range: [number,number] | undefined = q && q.end > q.start ? [q.start,q.end] : undefined;
    let opened=false;
    for (const [i, metric] of controlMetrics.entries()) {
      if (changed && metric.unit!==changed.unit) continue;
      const key = commandKey(metric.key, this.mpc), detail = this.details.get(metric.key)!;
      const label = this.label(metric), unit = metric.unit;
      const series = timeCurves(this.state, this.groups, key, label, unit, i);
      this.sources.set(metric.key, series.source); detail.heading.textContent = label;
      const sameUnit=candidates.get(unit) ?? [];
      sameUnit.push(...series.curves);
      candidates.set(unit,sameUnit);
      detail.host.hidden = !this.selected.has(metric.key);
      if (detail.host.hidden) continue;
      const d = this.result?.distributions[key];
      const grid=detail.host.querySelector<HTMLElement>('.error-pair')!;
      if (!this.touched && !changed) {
        grid.hidden=opened || !d?.count;
        if (!grid.hidden) opened=true;
      }
      const toggle=detail.host.querySelector('button')!;
      toggle.setAttribute('aria-expanded',String(!grid.hidden));
      toggle.setAttribute('aria-label',t('展开或收起 {0}',label));
      detail.notice.textContent = d?.count ? t('有效样本 {0} / {1}',d.count,this.result!.samples.length) :
        !this.result ? t('打开数据包后，选择控制周期查看。') : !this.result.samples.length ? t('所选来源在该时窗内没有控制周期') :
        t('没有有效样本') + ' · ' + emptyReason(key,this.result.samples);
      const values = grouped.get(unit) ?? []; values.push(...series.curves); grouped.set(unit,values);
      if (changed && changed.key!==metric.key) continue;
      detail.time.chart.reading={context:this.result,clock:'record',unit};
      for (const fig of [detail.density,detail.cumulative]) fig.chart.reading={context:this.result,clock:'distribution',unit};
      drawFigure(detail.time, label + ' · ' + t('误差时序'), series.curves, [t(timeAxis),displayUnit(unit)], reset, range);
      const {pdf,cdf} = distributionCurves(d,series.source,displayUnit(unit));
      drawFigure(detail.density, t('误差直方图与密度'), pdf, [t('有符号误差（{0}）',displayUnit(unit)),d?.width === 0 ? t('占比（%）') : t('概率密度（1/{0}）',displayUnit(unit))],reset);
      const max = d?.maxAbs;
      drawFigure(detail.cumulative, t('绝对误差累计分布'),cdf,[t('绝对误差（{0}）',displayUnit(unit)),t('累计占比（%）')],reset,
        finite(max) && max > 0 ? [0,max] : undefined);
    }
    for (const unit of units) {
      if (changed && unit!==changed.unit) continue;
      this.trends.get(unit)!.chart.reading={context:this.result,clock:'record',unit,all:candidates.get(unit)};
      drawFigure(this.trends.get(unit)!,t('误差总览（{0}）',displayUnit(unit)),grouped.get(unit) ?? [],[t(timeAxis),displayUnit(unit)],reset,range);
    }
    this.compare?.refresh();
    this.expandLabel();
    this.drawTable(); if (!changed) this.updateCursor(); this.showStatus(); this.drawn = true;
    buttonById('controlErrorsCsv').disabled = !!this.status || !this.result?.samples.length;
    buttonById('controlErrorsSvg').disabled = !!this.status || !this.result?.samples.length || !this.selected.size;
  }
  private csv() {
    if (!this.result) return;
    const csvUnit = displayUnit;
    const columns: [ErrorKey,string][] = controlMetrics.slice(0,9).map(m=>[m.key,csvUnit(m.unit)]);
    columns.push(['frontTrackingError','°'],['rearTrackingError','°']);
    for (const m of controlMetrics.slice(9)) columns.push([m.key,csvUnit(m.unit)]);
    for (const m of controlMetrics.filter(m=>Object.hasOwn(candidateKeys,m.key))) columns.push([commandKey(m.key,true),csvUnit(m.unit)]);
    downloadCsv('control-errors.csv', [['control_id','file','channel','topic','control_seq','log_time_s','chassis_id','chassis_file','chassis_topic',
      'chassis_match','front_speed_basis','rear_speed_basis',...columns.map(([key,unit]) => key + ' [' + unit + ']'),'body_rate_basis','front_mpc_angle_basis','rear_mpc_angle_basis','display_command_basis',
      'front_mpc_speed_source','rear_mpc_speed_source','analysis_version','file_id','log_ns'],
      ...this.result.samples.map(r => [r.id,this.dataset?.files[r.file]?.name,r.channel,r.topic,r.seq,r.time,r.chassisId,
        r.chassisFile === undefined ? '' : this.dataset?.files[r.chassisFile]?.name,r.chassisTopic,r.chassisStatus,r.basis.front,r.basis.rear,
        ...columns.map(([key]) => r.values[key]),r.basis.bodyRate,r.basis.frontAngle,r.basis.rearAngle,this.mpc?'mpc':'final',
        r.basis.frontMpcSpeed==='field'?this.state.profile.bindings.frontMpcSpeedCommand.path:'',
        r.basis.rearMpcSpeed==='field'?this.state.profile.bindings.rearMpcSpeedCommand.path:'',analysisVersion,r.file,r.logNs])]);
  }
}
