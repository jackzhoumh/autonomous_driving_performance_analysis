import {t} from '../../../../base/i18n/i18n';
import {errorInputs, errorMethod, type ControlErrorRow, type ErrorDistribution, type ErrorKey} from '../../../../components/analysis/statistics/control-errors';
import {Chart, renderLegend, type Curve} from '../../../../ui/chart';
import {metricColors, signalColor} from '../../../../ui/palette';
import {text} from '../../../../ui/ui';
import {bindingPaths, sourceText} from '../../curve-source';
import type {PageState} from '../../page-state';

export interface Figure {
  chart: Chart; legend: HTMLElement; heading: HTMLElement;
}
export function figure(host: HTMLElement, id: string, height: number): Figure {
  const heading = text('strong', '', 'error-figure-title');
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('id', id + 'Chart');
  const hover = text('div', '', 'hover'), legend = text('div', '', 'legend');
  host.append(heading, svg, hover, legend);
  return {heading, chart:new Chart(svg, hover, height, 680), legend};
}

export function drawFigure(fig: Figure, title: string, data: Curve[], axes: [string, string],
    reset: boolean, range?: [number,number]) {
  fig.heading.textContent = title;
  fig.chart.svg.setAttribute('aria-label', title);
  fig.chart.set(data, axes, false, reset, range);
  renderLegend(fig.legend, data);
  fig.chart.tooltip.textContent = '';
}

const rateLabels = {field:'直接记录', solve:'按 SolveTime 差分', header:'按控制消息头时间差分', missing:'缺少有效速率依据'};
const candidateLabels = {field:'实录执行器候选角', arbitration:'仲裁比较角加本周期实际应用的零偏',
  offsetMissing:'缺少本周期实际应用的转角零偏', unavailable:'MPC 候选不可用', missing:'未记录可核实的 MPC 候选转角'};
const speedLabels = {mode:'底盘速度模式', mpc:'最终选中 MPC 的速度别名', field:'专用速度字段', unknown:'速度语义无法确认'};

export function emptyReason(key: ErrorKey, rows: ControlErrorRow[]) {
  const angle = key.startsWith('front') ? 'frontAngle' : 'rearAngle';
  if (/Mpc(Angle|Rate)Error$/.test(key)) {
    if (rows.some(r=>r.basis[angle]==='offsetMissing')) return t(candidateLabels.offsetMissing);
    if (rows.every(r=>r.basis[angle]==='unavailable')) return t(candidateLabels.unavailable);
    if (rows.every(r=>r.basis[angle]==='missing' || r.basis[angle]==='unavailable')) return t(candidateLabels.missing);
  }
  if (key.endsWith('MpcSpeedError')) {
    const source = key.startsWith('front') ? 'frontMpcSpeed' : 'rearMpcSpeed';
    if (rows.every(r=>r.basis[source]==='unavailable')) return t(candidateLabels.unavailable);
    if (!rows.some(r=>r.basis[source]==='field')) return t('未记录可核实的 MPC 候选速度');
    return t('请核对 MPC 候选速度与消费底盘帧。');
  }
  if (key.endsWith('SpeedError')) return t('请核对速度依据及消费底盘帧。');
  if (key.endsWith('CommandAngleError') || key.endsWith('MpcAngleError')) return t('请核对指令角、消费底盘帧及左右轮角。');
  if (key.endsWith('RateError') && key!=='travelRateError') return t('请核对相邻有效样本及其时间间隔。');
  return t('请核对录包字段和信号映射。');
}

export function timeCurves(state: PageState, groups: ControlErrorRow[][], key: ErrorKey,
    label: string, unit: string, index: number) {
  const keys = errorInputs(key), method = t(errorMethod(key));
  const side = key.startsWith('front') ? 'front' : 'rear';
  const speed = key.endsWith('SpeedError'), mpc = key.includes('Mpc');
  const axle = /^(front|rear)/.test(key);
  const curves: Curve[] = groups.map((rows, stream) => {
    const row = rows[0], basis = new Set<string>(), inputs = new Set(keys);
    if (axle) {
      inputs.add('consumedChassis');
      for (const sample of rows) {
        if (sample.chassisFile !== undefined) basis.add((state.dataset?.files[sample.chassisFile]?.name ?? '') + ' · ' + sample.chassisTopic);
        else basis.add(t(sample.chassisStatus === 'ambiguous' ? '消费底盘帧有歧义' : '缺少消费底盘帧'));
        if (speed && !mpc) {
          const source = sample.basis[side];
          basis.add(t(speedLabels[source]));
          if (source==='mode') inputs.add('chassisWalkingMode');
          if (source==='mpc') inputs.add('finalController');
        }
        if (speed && mpc) {
          const kind = sample.basis[side==='front'?'frontMpcSpeed':'rearMpcSpeed'];
          basis.add(t(kind==='field'?'实录 MPC 候选速度':kind==='unavailable'?candidateLabels.unavailable:'未记录可核实的 MPC 候选速度'));
        }
      }
      if (!speed && mpc) {
        const kinds = new Set(rows.map(r=>r.basis[side==='front'?'frontAngle':'rearAngle']));
        if (key.endsWith('RateError')) {
          for (const r of rows) if (r.values[key]!==null) kinds.add(r.basis[side==='front'?'previousFrontAngle':'previousRearAngle']);
        }
        for (const kind of kinds) basis.add(t(candidateLabels[kind]));
        const comparison = kinds.has('arbitration') || kinds.has('offsetMissing');
        if (comparison && !kinds.has('field')) inputs.delete(side+'MpcCommand');
        if (kinds.has('field') && !comparison) {
          inputs.delete(side+'ArbitrationAngle'); inputs.delete(side+'AppliedOffset');
        }
      }
      if (key.endsWith('RateError')) {
        basis.add(row.topic+' · '+state.profile.sources.control.timestamp);
        const chassis = state.profile.sources.chassis;
        if (chassis) {
          const topics = new Set(rows.flatMap(sample=>sample.chassisTopic ? [sample.chassisTopic] : []));
          for (const topic of topics.size ? topics : chassis.topics) basis.add(topic+' · '+chassis.timestamp);
        }
      }
    }
    if (key==='bodyRateError') {
      const clocks = new Set(rows.map(r=>r.basis.bodyRate));
      for (const clock of clocks) basis.add(t(rateLabels[clock]));
      if (!clocks.has('field')) inputs.delete('bodyRateError');
      if (clocks.size===1 && clocks.has('field')) inputs.delete('bodyError');
      if (!clocks.has('solve')) inputs.delete('solveTime');
      if (clocks.has('header')) basis.add(row.topic+' · '+state.profile.sources.control.timestamp);
    }
    const streamLabel = 'F' + (row.file + 1) + ' · ' + row.topic + ' [' + row.channel + ']';
    return {signal:'controlErrors.'+key, id:key + '/' + row.file + '/' + row.channel, label:groups.length > 1 ? label + ' · ' + streamLabel : label,
      color:metricColors[index % metricColors.length], dash:['','8 4','3 4','10 4 2 4'][stream % 4],
      provenance:sourceText([state.dataset?.files[row.file]?.name, streamLabel, ...bindingPaths(state.profile,[...inputs]), method, ...basis, t('单位：{0}', unit)]),
      points:rows.map(s => ({x:s.time, y:s.values[key] ?? NaN}))};
  });
  return {curves, source:sourceText(curves.length ? curves.map(c => c.provenance) : [...bindingPaths(state.profile,keys), method, t('没有有效样本')])};
}

export function distributionCurves(d: ErrorDistribution | undefined, source: string, unit: string): {pdf: Curve[]; cdf: Curve[]} {
  if (!d?.count) return {pdf:[], cdf:[]};
  const n = d.count;
  const bins: Curve = {id:'histogram', signal:'distribution.histogram', label:t(d.width ? '误差直方图' : '集中值'), color:signalColor.measured,
    mark:'bins', total:n, provenance:sourceText([source, t('有效样本 {0}，箱宽 {1} {2}', n, d.width.toPrecision(5), unit)]),
    points:d.bins.map((b, i) => {
      const interval = d.width ? '[' + b.low.toPrecision(6) + ', ' + b.high.toPrecision(6) + (i + 1 === d.bins.length ? ']' : ')') : String(b.low);
      return {x:b.low + (b.high - b.low) / 2, low:b.low, high:b.high, count:b.count, y:d.width ? b.density : 100,
        note:t('{0} {1} · {2} / {3} ({4}%)', interval, unit, b.count, n, (100 * b.count / n).toFixed(2))};
    })};
  const pdf = [bins];
  if (d.density.length) pdf.push({id:'density', signal:'distribution.density', label:t('估计密度'), color:signalColor.reference, mark:'density',
    points:d.density, provenance:sourceText([source, t('三角核密度估计，带宽 {0} {1}', d.width.toPrecision(5), unit)])});
  const points = d.cumulative.map(p => ({...p, y:100 * p.count / n}));
  // Anchor the staircase at zero without losing a possible atom at zero.
  points.unshift({x:0,y:0,count:0});
  return {pdf, cdf:[{id:'ecdf', signal:'distribution.ecdf', label:t('绝对误差累计分布'), color:signalColor.planning, mark:'cdf', total:n,
    points, provenance:sourceText([source,t('绝对误差不超过阈值的有效样本比例')])}]};
}
