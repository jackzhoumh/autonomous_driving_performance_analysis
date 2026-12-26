import {seriesFilter} from '../../../../ui/series-filter';
import {inputColumns, inputPaths, inputValues, issueText, jerkMethods, planningInputs} from '../../planning-readout';
import type {Fields} from '../../../../ui/chart-readout';
import {cycleSource, qualitySources} from '../../curve-source';
import {bindChartDownload} from '../../chart-download';
import { integrationAnchors, type AnalysisProfile, type CycleView, type Quality, type SpeedSample } from '../../../../components/contracts/types';
import { finite, predictionTimeRange } from '../../../../base/util';
import { t } from '../../../../base/i18n/i18n';
import { chartFor, swatch } from '../../../../ui/chart';
import { headingColor, signalColor } from '../../../../ui/palette';
import { $, numberText, text, buttonById } from '../../../../ui/ui';
import {analysisVersion} from '../../../../components/analysis/statistics/signals';
import { downloadCsv } from '../../../../components/security/download';
import { PlanningIntegrationHelp } from '../heading/planning-heading-help';

const series = [
  { key: 'planning', label: '规划输出自车车速', color: signalColor.planning, dash: '2 4' },
  { key: 'integrated', label: '规划积分自车车速', color: headingColor.integratedBody, dash: '14 5' },
  { key: 'reference', label: '控制参考自车车速', color: signalColor.reference, dash: '' },
  { key: 'target', label: '控制目标自车车速', color: signalColor.prediction, dash: '8 4' },
] as const;
type Key = typeof series[number]['key'];
const qualityLabels = { recorded: '录包', reconstructed: '重建', estimated: '估算', unavailable: '不可用' };
function qualityOf(points: SpeedSample[]): Quality {
  if (points.some(p => p.quality === 'recorded')) return 'recorded';
  return points.some(p => finite(p.v)) ? 'reconstructed' : 'unavailable';
}

export class SpeedPanel {
  private readonly updateFilter:()=>void;
  private readonly chart = chartFor('speed');
  private readonly cards = new Map<Key, { input: HTMLInputElement; name: HTMLElement; badge: HTMLElement }>();
  constructor(private cycle: () => CycleView | undefined, private frame: () => 'map' | 'ego', private profile: () => AnalysisProfile,
    private help: PlanningIntegrationHelp) {
    for (const item of series) {
      const label = text('label', '', 'series-item');
      const input = document.createElement('input'), name = text('span', item.label, 'series-name'), badge = text('span', '', 'quality');
      input.setAttribute('id', 'speed-' + item.key); input.type = 'checkbox'; input.checked = true;
      input.onchange = () => this.render();
      label.append(input, swatch(item), name, badge);
      const card = item.key === 'integrated' ? help.card(label, input, 'speedIntegrationAnchor', item.label, () => this.helpContent()) : label;
      this.cards.set(item.key, { input, name, badge });
      $('speedSwitches').append(card);
    }
    this.updateFilter=seriesFilter($('speedSwitches'),()=>this.render(false));
    $('speedCsv').onclick = () => this.exportCsv();
    bindChartDownload($('speedSvg'),'control-speeds.svg',()=>this.chart.export(t('速度序列') + ' · ' + t('控制序号 {0}', this.cycle()?.meta.seq ?? '—')));
  }

  private get mode() { return this.profile().defaults.speedIntegrationAnchor; }

  private points(key: Key) {
    const speed = this.cycle()?.speed;
    return (key === 'integrated' ? speed?.integrated[this.mode].points : speed?.[key]) ?? [];
  }

  render(reset = true) {
    const cycle = this.cycle();
    const all = series.flatMap(item => {
      const points = this.points(item.key), card = this.cards.get(item.key)!, quality = qualityOf(points);
      card.name.textContent = t(item.label);
      const mixed = quality === 'recorded' && points.some(p => p.quality === 'reconstructed');
      card.badge.textContent = mixed ? t('录包') + ' / ' + t('重建') : t(qualityLabels[quality]);
      card.badge.className = 'quality ' + quality;
      const reason = item.key === 'integrated' ? issueText(cycle?.speed.integrated[this.mode]) : '';
      const roles = item.key === 'planning' ? ['planning'] : ['control'];
      const valid = points.filter(p => finite(p.v));
      const used = valid.map(p => p.source);
      const planPath = this.profile().bindings.planningPoints.path;
      if (item.key === 'integrated' || used.some(path => path.startsWith(planPath + '['))) roles.push('planning');
      const initial = item.key === 'integrated' ? cycle?.speed.integrated[this.mode].initial : undefined;
      const snapshot = used.some(path => /acadoVariables|ACADO/.test(path)) ? this.profile().bindings.acadoInformation.path : undefined;
      const branches = [...new Set(points.map(p=>p.jerkMethod).filter(v=>v!==undefined))].map(v=>t(jerkMethods[v]));
      const inputs = item.key === 'integrated' ? inputPaths(this.profile().bindings, cycle?.planningIntegrals[this.mode].origin, 'speed') : [];
      const provenance = cycleSource(cycle, roles, [reason, ...branches, ...inputs,
        item.key === 'integrated' ? t(integrationAnchors[this.mode]) : undefined, initial?.timeSource, initial?.vSource, initial?.aSource,
        snapshot, !valid.length && cycle ? t('没有有效样本') : undefined, ...qualitySources(valid.length ? valid : points,p=>t(p.source))], 'm/s');
      const label = card.input.closest('label')!;
      label.dataset.curveSource = provenance; label.dataset.signal = 'speed.'+item.key;

      return [{ id: item.key, signal:label.dataset.signal, provenance, label: t(item.label), color: item.color, dash: item.dash,
        unit:'m/s',details:(_:unknown,i:number,add:Fields)=>{
          const p=points[i];
          add(t('带符号整车速度'),p.v,'m/s');
          if (item.key==='planning') {
            const q=cycle?.planning.find(q=>q.t===p.t);
            add(t('原始车速'),q?.speed,'m/s');
            add('a',q?.acceleration,'m/s²'); add('jerk',p.recordedJerk,'m/s³');
          }
          if (p.residual) {
            add('y[4]',p.residual.reference,'m/s'); add('Dy[4]',p.residual.delta,'m/s');
          }
          if (initial) {
            add(t('速度积分起点'),t(integrationAnchors[this.mode]));
            add('t₀',initial.t,'s'); add('v₀',initial.v,'m/s'); add('a₀',initial.a,'m/s²');
          }
          if (p.step) {
            add(t('段首累计车速'),p.step.v,'m/s');
            planningInputs(add,p.step.input,p.step.dt,false);
            add('Δv = aᵢΔt + ½jᵢΔt²',p.v!-p.step.v,'m/s');
          }
        },points: points.map(p => ({ x: p.t, t: p.t, breakBefore:p.breakBefore, y: p.v ?? NaN, quality: p.quality, source: p.source,
          note: [t(qualityLabels[p.quality]), p.jerkMethod && t(jerkMethods[p.jerkMethod])].filter(Boolean).join(' · ') })) }];
    });
    const curves=all.filter(c=>this.cards.get(c.id)!.input.checked && c.points.some(p=>finite(p.y)));
    this.updateFilter();
    const svg = buttonById('speedSvg');
    svg.dataset.empty = String(!curves.length);
    svg.disabled = !cycle || !curves.length;
    buttonById('speedCsv').disabled = !cycle;
    this.chart.setPoses(cycle, this.frame());
    this.chart.reading={context:cycle,clock:'prediction',all,unit:'m/s'};
    this.chart.set(curves, [t('相对参考匹配起点 / 本周期节点的时间（s）'), t('自车纵向车速（m/s）')], false, reset,
      predictionTimeRange(curves, cycle?.horizon ?? 3));
    const integral = cycle?.speed.integrated[this.mode];
    const notes = [t('速度积分起点'), t(integrationAnchors[this.mode])];
    if (integral?.initial) notes.push(t('预测时间 {0} s', numberText(integral.initial.t, 6)));
    if (integral?.differences.length) notes.push(t('加速度差分 {0} 段', integral.differences.length));
    if (integral?.issue) notes.push(issueText(integral));
    $('speedNote').textContent = cycle ? notes.join(' · ') : t('打开数据包后，选择控制周期查看。');
    this.help.refresh();
  }

  private helpContent() {
    const cycle = this.cycle(), result = cycle?.speed.integrated[this.mode], initial = result?.initial, b = this.profile().bindings;
    const planning = this.mode === 'planning';
    const path = cycle?.planningIntegrals[this.mode].coordinates.source.path ?? b[planning ? 'cilqrInitialState' : this.mode === 'position' ? 'positionMatchPoint' : 'timeMatchPoint'].path;
    const paragraphs = [
      text('p', planning ? t('规划起始点取 {0} 的 v、a 和首段 jerk。用初始位置对应的零里程规划节点对齐预测时间，车速和导数按挡位换算。', path) : t('所选匹配点 {0}。绝对时间优先，只有相对时间时加上同一规划的消息头时间。图上时间相对于本周期参考起点。', path)),
    ];
    if (!planning) paragraphs.push(text('p', t('起点读取 velocity_mps（m/s）和 acceleration_mps2（m/s²）。缺项取同一规划中不晚于起点的最近节点。规划车速 {0}、加速度 {1}、加加速度 {2} 按挡位换算，倒挡车速为负。控制匹配点已带符号。',
        b.planSpeed.path, b.planAcceleration.path, b.planJerk.path)));
    if (initial) {
      paragraphs.push(text('p', t('本周期起点在 {0} s，v₀ = {1} m/s，a₀ = {2} m/s²。', numberText(initial.t, 6), numberText(initial.v, 6), numberText(initial.a, 6))));
      const paths = document.createElement('details');
      paths.append(text('summary', t('查看起点与规划节点的字段路径')),
        text('p', 't₀ ← ' + initial.timeSource), text('p', 'v₀ ← ' + initial.vSource), text('p', 'a₀ ← ' + initial.aSource),
        text('p', 'tᵢ ← ' + b.planningTime.path + ' + ' + b.planningPoints.path + '[].' + b.planTime.path));
      paragraphs.push(paths);
    }
    paragraphs.push(text('p', t('只累积车速。每段重读段首加速度与加加速度，按实际节点间隔递推。首段优先使用起点记录的加加速度。')),
      text('pre', 'Δt = tᵢ₊₁ − tᵢ\nv̂ᵢ₊₁ = v̂ᵢ + aᵢ Δt + ½ jᵢ Δt²'),
      text('p', t('加加速度缺失时，取相邻原始规划点的 Δa/Δt。显式零参与积分。差分条件不足时止于最后有效点。起点在窗口前时先累计到零点，窗口内只显示至规划末点与预测域末端中的较早者。')));
    if (result?.differences.length) {
      const intervals = document.createElement('details');
      intervals.append(text('summary', t('查看 {0} 段加速度差分区间（s）', result.differences.length)),
        text('p', result.differences.map(([a, z]) => `[${numberText(a, 6)}, ${numberText(z, 6)}]`).join(' · ')));
      paragraphs.push(intervals);
    }
    if (result?.issue) paragraphs.push(text('p', issueText(result)));
    return paragraphs;
  }

  private exportCsv() {
    const cycle = this.cycle();
    if (!cycle) return;
    const integral = cycle.speed.integrated[this.mode];
    const rows: unknown[][] = [['control_seq', 'series_key', 'series', 'prediction_time_s', 'speed_mps', 'quality', 'source',
      'integration_anchor', 'anchor_time_s', 'jerk_method', 'jerk_mps3', 'stop_time_s', 'issue', ...inputColumns, 'accumulated_speed_start_mps','control_id','file_id','channel','solve_validity','break_before','analysis_version']];
    for (const item of series) {
      const points = this.points(item.key), integrated = item.key === 'integrated';
      for (const p of points.length ? points : [undefined]) rows.push([cycle.meta.seq, item.key, item.label, p?.t, p?.v,
        p?.quality ?? 'unavailable', p?.source, integrated ? this.mode : '', integrated ? integral.initial?.t : '', p?.jerkMethod, p?.jerk,
        integrated ? integral.stoppedAt : '', integrated ? integral.issue : '', ...inputValues(integrated ? cycle.planningIntegrals[this.mode].origin : undefined, p?.step?.input,p?.step?.dt),p?.step?.v,cycle.meta.id,cycle.meta.file,cycle.meta.channel,cycle.solveValidity,!!p?.breakBefore,analysisVersion]);
    }
    downloadCsv('control-speeds.csv', rows);
  }
}
