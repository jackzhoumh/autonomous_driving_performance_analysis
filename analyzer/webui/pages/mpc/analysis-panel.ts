import {analysisVersion} from '../../../../components/analysis/statistics/signals';
import {cycleSource} from '../../curve-source';
import type {AnalysisProfile} from '../../../../components/contracts/types';
import {bindChartDownload} from '../../chart-download';
import {comparisonTable} from './model-comparison';
import {modelControls} from './model-controls';
import { currentButton, trackButtonWork } from '../../logging/button-timing';
import type { CycleMeta, CycleView, HeadingDirection, LoadState, Series } from '../../../../components/contracts/types';
import {continuousDegrees, controlDirection, degrees, displayNodes, headingAxis, projectHeading} from '../../../../components/analysis/heading/display';
import { finite, json } from '../../../../base/util';
import { t } from '../../../../base/i18n/i18n';
import { chartFor, renderLegend, type Curve } from '../../../../ui/chart';
import { signalColor } from '../../../../ui/palette';
import { costAmount } from '../../../../ui/cost-table';
import { $, text, buttonById } from '../../../../ui/ui';
import { download } from '../../../../components/security/download';
import { MpcParameterEditor } from './parameter-editor';
import { MpcCostPanel } from './cost-panel';
import { compareMpc } from '../../../../components/analysis/mpc/comparison';
import type { RecordedMpc } from '../../../../components/analysis/mpc/recorded';
import type { Options } from '../../../../components/analysis/mpc/parameters';
import type { MpcSolveResult } from '../../../../components/analysis/mpc/solver';

function recordedStatus(record: RecordedMpc) {
  const s = record.summary;
  if (record.validity === 'conflict') return t('冲突');
  if (record.validity === 'failed') return t('失败');
  if (s.attempted === false) return t('未求解');
  if (s.succeeded === true) return t('求解成功');
  if (s.succeeded === false) return t('失败');
  return t('状态未记录');
}
interface HeadingPoint { t: number; body?: number; speed?: number; }

export class MpcAnalysisPanel {
  readonly chart = chartFor('solver');
  private readonly costs = new MpcCostPanel();
  private readonly editor = new MpcParameterEditor(() => this.runStatus());
  private record?: RecordedMpc;
  private result?: MpcSolveResult;
  private selected?: CycleMeta;
  private file?: number;
  private version = 0;
  private pendingRead = false;
  private pendingRun = false;
  private frame: 'map' | 'ego' = 'map';
  private cycle?: CycleView;

  private compareReference = false;
  private readonly drawComparison = comparisonTable($('mpcReferenceTable'));
  private readonly drawModels: (cycle?:string) => void;
  constructor(private readonly read: (id:string)=>Promise<RecordedMpc>, private readonly solve: (id:string, options:Options)=>Promise<MpcSolveResult>,
    private readonly onError:(reason:unknown)=>void, private readonly clearError:()=>void,
    private readonly reportLoad: (state: LoadState) => void,
    call: (kind:string,data:Record<string,unknown>) => Promise<any>, private readonly profile: () => AnalysisProfile) {
    this.drawModels = modelControls($('modelRegistration'),call,(id,reference) => {
      this.compareReference = reference;
      $('fourWsExperiment').hidden = id !== 'century-4ws';
      if (this.result) this.runStatus();
    });
    this.drawModels();
    $('solverRun').onclick = () => trackButtonWork(this.run());
    $('solverExport').onclick = () => {
      if (!this.record) return;
      const origin = this.cycle?.initialHeading;
      const headingDisplay = {frame: this.frame, originControlId: this.selected?.id,
        originHeadingDeg: finite(origin) ? origin * degrees : null,
        curves: this.headingCurves().map(c => ({id: c.id, points: c.points.map(p => ({t: p.t, headingDeg: finite(p.y) ? p.y : null}))}))};
      download('control-solver-experiment.json',json({ ...this.result, analysisVersion, cycle:this.record.cycle, recorded:this.record, headingDisplay,
        comparison:this.result && compareMpc(this.record,this.result) }));
    };
    bindChartDownload($('solverSvg'),'control-solver-experiment.svg',()=>this.chart.export(t('MPC分析') + ' · ' + t('控制序号 {0}', this.selected?.seq ?? '—')));
  }
  resetDataset() { this.file = undefined; this.editor.reset(); this.select(undefined, true); }
  select(meta?: CycleMeta, force = false) {
    if (!force && meta?.id === this.selected?.id) return;
    if (meta && this.file !== undefined && meta.file !== this.file) this.editor.reset();
    if (meta) this.file = meta.file;
    this.selected = meta; this.cycle = undefined; this.record = undefined; this.result = undefined;
    this.pendingRead = false; this.pendingRun = false; this.version++;
    this.reportLoad('ready');
    if (!$('solverPage').hidden) this.draw(true);
  }
  suspend() { this.version++; this.pendingRead = false; this.pendingRun = false; }
  show(cycle: CycleView | undefined, frame: 'map' | 'ego', reset: boolean) {
    this.frame = frame;
    this.cycle = cycle?.meta.id === this.selected?.id ? cycle : undefined;
    if (!cycle || cycle.meta.id !== this.selected?.id) { this.draw(reset); return; }
    if (this.record || this.pendingRead) { this.draw(reset); return; }
    const token = this.version;
    this.pendingRead = true;
    this.reportLoad('loading');
    this.draw(reset);
    void trackButtonWork(this.read(cycle.meta.id).then(record => {
      if (token !== this.version || !window.centuryAccess.allowed('page')) return;
      this.pendingRead = false;
      this.record = record;
      this.draw(true);
      this.reportLoad('ready');
    }).catch(reason => {
      if (token !== this.version) return;
      this.pendingRead = false; this.draw(false); this.onError(reason); this.reportLoad('failed');
    }));
  }
  private async run() {
    const action = currentButton();
    if (!this.record || this.pendingRun) return;
    const token = this.version;
    try {
      this.clearError();
      const options = {...this.editor.options(),compareReference:this.compareReference};
      this.pendingRun = true; this.runStatus();
      const result = await this.solve(this.record.cycle.id,options);
      if (token !== this.version || !window.centuryAccess.allowed('page')) { action?.mark('cancelled'); return; }
      this.result = result;
      this.draw(true);
    } catch (reason) {
      action?.mark(token === this.version ? 'failed' : 'cancelled');
      if (token === this.version) this.onError(reason);
    } finally {
      if (token === this.version) { this.pendingRun = false; this.runStatus(); }
    }
  }
  private runStatus() {
    buttonById('solverReset').disabled = this.pendingRun;
    buttonById('solverRun').disabled = !this.record || this.pendingRun;
    $('mpcRunStatus').textContent = this.pendingRun ? t('正在复算…') :
      this.result && (!this.editor.matches(this.result.options) || Boolean(this.result.options.compareReference) !== this.compareReference) ? t('参数已修改，待重新计算') : '';
  }
  private draw(reset: boolean) {
    this.drawModels(this.selected?.id);
    const record = this.record, run = this.result;
    const validation = run?.validation?.comparison;
    this.drawComparison(validation);
    $('mpcReferenceStatus').textContent = run ? [
      'acados/HPIPM', validation && 'ACADO/qpOASES · ' +
          t(validation.status === 'failed' ? '失败' : validation.status === 'passed' ? '通过' : '未验证'),
      validation && validation.status === 'unverified' ? t('尚未登记逐量差值上限。') : '',
    ].filter(Boolean).join(' · ') : '';
    $('mpcSourceStatus').textContent = record
      ? ['F'+(this.selected!.file+1),t('控制序号 {0}',record.cycle.seq ?? '—'),this.selected!.id,recordedStatus(record), t('复算输入来源 {0}',t(record.inputSource))].join(' · ')
      : t(this.pendingRead ? '读取录包结果…' : '选择控制周期查看录包结果。');
    this.editor.update(record); this.runStatus();
    this.costs.update(record,run);
    buttonById('solverExport').disabled = !record;
    const root = $('solverResult'), open = !!root.querySelector('details[open]');
    root.replaceChildren();
    if (record) {
      const s = record.summary, sim = run?.summary;
      const table = document.createElement('table'), header = table.createTHead().insertRow(), body = table.createTBody();
      for (const label of ['指标','录包结果','离线复算结果']) header.append(text('th',t(label)));
      const metrics: [string, string|number|undefined, string|number|undefined][] = [
        ['求解状态',recordedStatus(record),sim && t(!sim.success ? '失败' : sim.converged ? '已收敛' : '迭代上限（未收敛）')],
        ['目标函数',this.loggedNumber(s.objective,record.objectiveLimited),sim && costAmount(sim.objective)],
        ['最优性残差',this.loggedNumber(s.kkt,record.kktLimited),sim && costAmount(sim.kkt)],
        ['求解尝试次数',s.attemptCount,undefined],['QP 工作集重算次数',s.workingSetRecalculations,run?.trace.at(-1)?.workingSetRecalculations],
        ['非线性迭代次数',undefined,sim?.iterations],['准备阶段返回码',s.preparation,run?.trace.at(-1)?.preparation],
        ['反馈阶段返回码',s.feedback,run?.trace.at(-1)?.feedback],['最近准备耗时（ms）',s.preparationMs,undefined],
        ['最近反馈耗时（ms）',s.feedbackMs,undefined],['最近求解耗时（ms）',s.optimizationMs,undefined],
        ['累计求解耗时（ms）',s.totalOptimizationMs,undefined],
      ];
      if (sim) metrics.push(['车身误差均方根（°）',undefined,sim.bodyErrorDeg.rms],['最大绝对差（°）',undefined,
        sim.bodyErrorDeg.count ? Math.max(Math.abs(sim.bodyErrorDeg.min),Math.abs(sim.bodyErrorDeg.max)) : undefined],
        ['终端差（°）',undefined,sim.terminalErrorDeg ?? undefined],['速率参考裁剪节点',undefined,sim.referenceRateClippedNodes]);
      for (const [label,raw,calculated] of metrics) {
        const tr = body.insertRow(); tr.append(text('th',t(label)));
        for (const v of [raw,calculated]) tr.append(text('td',typeof v === 'number' ? costAmount(v) : v ?? '—'));
      }
      root.append(table);
      if (run) {
        const details = document.createElement('details'); details.open = open;
        const summary = text('summary', t('代价分解与迭代详情'));
        summary.dataset.jump = '';
        details.append(summary,text('pre',json({ costs:run.summary.costComponents, trace:run.trace, effectiveControlBounds:run.effectiveControlBounds })));
        root.append(details,text('p',t(run.note),'muted'));
      }
    }
    this.drawChart(reset);
  }
  private loggedNumber(value?: number, limited = false) {
    return finite(value) ? costAmount(value) + (limited ? ' · ' + t('录包值可能已限幅') : '') : t('无数据');
  }
  private headingCurves(): Curve[] {
    const record = this.record, cycle = this.cycle, curves: Curve[] = [];
    if (!record || !cycle) return curves;
    const origin = cycle.initialHeading, view = cycle.headingDisplay;
    const series = (key: string) => view.series.find(s => s.key === key)!;
    const reference = series('reference_body'), target = series('target_body');
    const add = (id: string, label: string, times: number[], values: (number | null)[], color: string, dash?: string, fields: string[] = [], detail?:Curve['details']) => {
      const points = values.map((v, i) => ({x: times[i], t: times[i], y: v ?? NaN, note: t(headingAxis(this.frame, true))}));
      if (points.some(p => finite(p.y))) curves.push({id, signal:'solver.'+id, label: t(label), color, dash, points,details:(p,i,add,list,hit)=>{
          add(t('求解周期'),cycle.meta.seq);
          add(t('车头原点'),origin,'rad');
          add(t('连续显示航向'),p.y,'°');
          return detail?.(p,i,add,list,hit);
        },
        provenance: cycleSource(cycle, id === '控制参考' && record.referenceSource === 'reconstructed' ? ['planning','control'] : ['control'], [t(label), ...fields], '°')});
    };
    const recorded = (id: string, label: string, s: Series, color: string, dash?: string) => {
      const nodes = displayNodes(s, this.frame, origin);
      add(id, label, s.t, nodes.map(n => n.degrees), color, dash, nodes.filter(n => finite(n.degrees)).map(n => n.rawPath ?? t(n.source)),(_,i,add)=>{
        const node=nodes[i];
        add(t('取值依据'),t(node.source)); add(t('原始航向'),node.rawHeading,'rad');
        add(t('原始字段'),node.rawPath);
        for (const [name,input] of Object.entries(node.inputs ?? {})) add(name,input);
      });
    };
    const solver = (id: string, label: string, rows: HeadingPoint[], directions: Map<number, HeadingDirection | undefined>,
      color: string, dash?: string) => {
      const projected = rows.map(row => {
        if (!finite(row.body)) return null;
        if (this.frame === 'ego') return projectHeading(row.body, 'vehicle', undefined, 'ego', 0);
        if (!finite(origin)) return null;
        const direction = finite(row.speed) ? controlDirection(view.controlGear, row.speed)
          : directions.has(row.t) ? directions.get(row.t) : view.controlGear;
        return projectHeading(row.body + origin, 'vehicle', direction, 'map');
      });
      const fields = id === '空间插值参考' ? ['references[][2]', t('离线空间插值'), t(this.result!.inputSource)]
        : id === '复算控制目标' ? ['states[][2]', t('离线求解状态'), t(this.result!.inputSource)]
        : [this.profile().bindings.acadoInformation.path, id === '控制参考' ? 'acadoVariables.y / yN' : 'acadoVariables.x'];
      if (id === '空间插值参考' || id === '复算控制目标') {
        const b = this.profile().bindings;
        if (this.result?.inputSource === 'ACADO 快照') fields.push(b.acadoInformation.path);
        else fields.push(b.anchorHeading.path, b.initialSpeed.path, cycle.trajectorySources.reference.path ??
          b[cycle.trajectorySources.reference.binding ?? 'matchedReference'].path);
      }
      add(id, label, rows.map(row => row.t), continuousDegrees(projected), color, dash, fields,(_,i,add)=>{
        add(t('原始航向'),rows[i].body,'rad');
        add(t('带符号整车速度'),rows[i].speed,'m/s');
        add(t('节点索引'),i);
        if (id==='空间插值参考' || id==='复算控制目标') {
          add(t('取值依据'),t(this.result!.inputSource));
          add('references['+i+']',this.result?.references[i]?.join(' / '));
          add('states['+i+']',this.result?.states[i]?.join(' / '));
        }
      });
    };
    const directions = (s: Series) => new Map(s.t.map((t, i) => [t, s.evidence![i].direction]));
    const refDirections = directions(reference), targetDirections = directions(series('target_travel'));
    const refLabel = record.referenceSource === 'reconstructed' ? '控制参考（重建）' :
      record.referenceSource === 'ACADO 快照' ? '控制参考（快照）' : '控制参考（录包）';
    if (record.referenceFrame === 'ego') solver('控制参考', refLabel, record.reference, refDirections, signalColor.reference);
    else recorded('控制参考', refLabel, reference, signalColor.reference);
    const targetLabel = record.targetFrame === 'ego' ? '控制目标（快照）' :
      record.targetSource.quality === 'reconstructed' ? '控制目标（时间重建）' : '控制目标（录包）';
    if (record.targetFrame === 'ego') solver('控制目标（录包）', targetLabel, record.trajectory, targetDirections, signalColor.prediction, '8 4');
    else if (record.trajectory.length) recorded('控制目标（录包）', targetLabel, target, signalColor.prediction, '8 4');
    if (this.result) for (const curve of this.result.curves) {
      const referenceCurve = curve.label === '空间插值参考';
      if (!referenceCurve && curve.label !== '复算控制目标') continue;
      const rows = curve.values.map((body, i) => ({body, t: i * .1,
        speed: referenceCurve ? this.result!.references[i]?.[4] : this.result!.states[i]?.[3]}));
      solver(curve.label, curve.label, rows, referenceCurve ? refDirections : targetDirections,
        referenceCurve ? signalColor.reference : signalColor.prediction, referenceCurve ? '4 4' : '9 3 2 3');
    }
    return curves;
  }

  private drawChart(reset: boolean) {
    const curves = this.headingCurves();
    this.chart.setPoses(this.cycle, this.frame);
    this.chart.reading={clock:'prediction',context:this.result ?? this.cycle,unit:'°'};
    this.chart.set(curves, [t('预测时间（s）'), t(headingAxis(this.frame, true))], false, reset);
    renderLegend($('solverLegend'),curves);
    buttonById('solverSvg').disabled = !curves.length;
  }
}
