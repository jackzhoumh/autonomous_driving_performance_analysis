import {cycleSource, qualitySources} from '../../curve-source';
import {bindChartDownload} from '../../chart-download';
import product from '../../../../base/i18n/product.json';
import { chartFor, swatch, type Curve } from '../../../../ui/chart';
import { headingSeriesLabels, t } from '../../../../base/i18n/i18n';
import { headingColor } from '../../../../ui/palette';
import { finite, predictionTimeRange } from '../../../../base/util';
import { $, text, inputById } from '../../../../ui/ui';
import { downloadCsv } from '../../../../components/security/download';
import {degrees, displayNodes, headingAxis} from '../../../../components/analysis/heading/display';
import { optionalTangents } from '../../../../components/analysis/heading/travel-heading';
import { PlanningIntegrationHelp } from './planning-heading-help';
import { type Series } from '../../../../components/contracts/types';
import {qualityLabels, type PageState} from '../../page-state';

const headingStyles = {
  planning_body: { color: headingColor.planningBody, dash: '2 4' },
  planning_integrated_body: { color: headingColor.integratedBody, dash: '14 5' },
  reference_body: { color: headingColor.referenceBody },
  target_body: { color: headingColor.targetBody, dash: '8 4' },
  planning_travel: { color: headingColor.planningTravel, dash: '2 3 2 6' },
  planning_integrated_travel: { color: headingColor.integratedTravel, dash: '10 3 2 3' },
  reference_travel: { color: headingColor.referenceTravel, dash: '12 5' },
  target_travel: { color: headingColor.targetTravel, dash: '8 3 2 3' },
} as Record<string, Pick<Curve, 'color' | 'dash'>>;
export function createHeadingPanel(state: PageState, integrationHelp: PlanningIntegrationHelp, integralHelpContent: (setting: 'trajectoryIntegrationAnchor' | 'headingIntegrationAnchor', field?: 'body' | 'travel') => HTMLElement[]) {
  const {selection} = state;
  const seriesKeys = Object.keys(headingSeriesLabels);
  const heading = chartFor('heading');
  function xyFill() {
    const target = state.cycle?.headingDisplay.series.find(s => s.key === 'target_travel');
    return optionalTangents(state.cycle?.target ?? [], !!target?.allowXY && inputById('estimateTargetTravel').checked);
  }
  function qualityText(s: Series, nodes: ReturnType<typeof displayNodes>) {
    const supported = nodes.filter(n => finite(n.degrees) && n.quality !== 'estimated').length;
    const estimates = nodes.filter(n => n.quality === 'estimated').length;
    if (!supported && !estimates) return t('不可用');
    if (s.key !== 'target_travel' && supported === nodes.length && !s.key.startsWith('planning_integrated_')) {
      return t(qualityLabels[s.quality]);
    }
    const label = t(s.key === 'target_travel' ? '有依据' : '有效');
    return label + ' ' + supported + '/' + nodes.length + (estimates ? ' · ' + t('切线估算 {0} 点', estimates) : '');
  }
  function headingSource(source: string): string {
    const timeSuffix = '（节点时间按配置）';
    const slipPrefix = '优化车身航向 + ';
    if (source.endsWith(timeSuffix)) return t('{0}（节点时间按配置）', source.slice(0, -timeSuffix.length));
    if (source.startsWith(slipPrefix) && !source.includes('侧偏角')) return t('优化车身航向 + {0}', source.slice(slipPrefix.length));
    return source.split(' · ').map(part => t(part)).join(' · ');
  }
  function evidence(series: Series, nodes: ReturnType<typeof displayNodes>) {
    const roles = series.key.startsWith('planning') ? ['planning'] : ['control'];
    if (series.key.startsWith('reference') && state.cycle?.trajectorySources.reference.binding === 'planningPoints') roles.push('planning');
    const valid = nodes.filter(node => finite(node.degrees));
    const details = qualitySources(valid.length ? valid : nodes,node=>node.rawPath ?? headingSource(node.source));
    const b = state.profile.bindings;
    if (valid.some(node => /ACADO|acadoVariables/.test(node.source))) details.push(b.acadoInformation.path);
    if (valid.some(node => node.source.includes('实际消费规划'))) {
      const planning = state.cycle?.headingDisplay.series.find(s => s.key === (series.key.endsWith('travel') ? 'planning_travel' : 'planning_body'));
      for (const point of planning?.evidence ?? []) if (point.rawPath) details.push(point.rawPath);
      details.push(b.consumedPlanning.path, b.matchMode.path);
    }
    if (valid.some(node => node.quality === 'estimated')) {
      details.push(...[b.targetX,b.targetY].map(v => b.targetPoints.path + '[].' + v.path));
    }
    if (series.key.includes('integrated')) {
      const b = state.profile.bindings;
      details.push(b.planningPoints.path + '[].' + b.planSpeed.path, b.planningPoints.path + '[].' + b.planKappa.path);
      const anchor = state.profile.defaults.headingIntegrationAnchor;
      details.push(b[anchor === 'planning' ? 'cilqrInitialState' : anchor === 'time' ? 'timeMatchPoint' : 'positionMatchPoint'].path);
      if (anchor !== 'planning') roles.push('control');
    }
    return cycleSource(state.cycle, roles, [headingSource(series.note), ...details], '°');
  }
  function headingCurves(includeHidden = false, fill = xyFill()) {
    if (!state.cycle) return [];
    const origin = state.cycle.initialHeading;
    const visible = selectedHeadings().filter(s => includeHidden || selection.visible[s.key]);
    visible.sort((a, b) => seriesKeys.indexOf(a.key) - seriesKeys.indexOf(b.key));
    return visible.map(s => {
      const nodes = displayNodes(s, selection.frame, origin, fill);
      return {
        id: s.key, signal:'heading.'+s.key, provenance: evidence(s, nodes), label: t(s.label) + ' · ' + qualityText(s, nodes), ...headingStyles[s.key],
        points: nodes.map((n, i) => ({
          x: s.t[i], y: n.degrees ?? NaN, t: s.t[i], quality: n.quality, source: n.source,
          rawHeading: n.rawHeading, rawFrame: n.rawFrame, rawPath: n.rawPath,
          note: t(qualityLabels[n.quality]) + ' · ' + t(headingAxis(selection.frame)),
        })),
      };
    });
  }
  function selectedHeadings() {
    if (!state.cycle) return [];
    const headings = state.cycle.headingDisplay;
    return [...headings.series, ...headings.integrated[state.profile.defaults.headingIntegrationAnchor]];
  }
  function initializeHeadingSwitches() {
    for (const key of seriesKeys) {
      const label = text('label', '', 'series-item'), input = document.createElement('input');
      input.type = 'checkbox'; input.setAttribute('id', 'series-' + key);
      input.onchange = () => { selection.visible[key] = input.checked; renderHeading(); };
      label.append(input, swatch(headingStyles[key]), text('span', headingSeriesLabels[key], 'series-name'), text('span', '', 'quality'));
      const card = key.startsWith('planning_integrated_')
        ? integrationHelp.card(label, input, 'headingIntegrationAnchor', headingSeriesLabels[key],
          () => integralHelpContent('headingIntegrationAnchor', key.endsWith('body') ? 'body' : 'travel')) : label;
      $('seriesSwitches').append(card);
    }
  }
  function renderHeading(reset = true) {
    const fill = xyFill(), selected = selectedHeadings();
    const unavailable: string[] = [];
    let targetEstimated = false;
    for (const key of seriesKeys) {
      const series = selected.find(s => s.key === key), input = inputById('series-' + key);
      const label = input.closest('label')!, badge = label.querySelector<HTMLElement>('.quality')!;
      input.checked = selection.visible[key] ?? true;
      label.querySelector('.series-name')!.textContent = t(headingSeriesLabels[key]);
      const nodes = series ? displayNodes(series, selection.frame, state.cycle?.initialHeading, fill) : [];
      const estimated = nodes.some(n => n.quality === 'estimated');
      if (key === 'target_travel') targetEstimated = estimated;
      badge.textContent = series ? qualityText(series, nodes) : t('不可用');
      const supported = nodes.some(n => finite(n.degrees));
      badge.className = 'quality ' + (estimated ? 'estimated' : supported ? series!.quality : 'unavailable');
      const directionIssue = nodes.some(n => n.source === '缺少可靠的行进方向或坐标原点') ? t('缺少可靠的行进方向或坐标原点') : '';
      label.dataset.signal = 'heading.'+key;
      label.dataset.curveSource = series ? evidence(series, nodes) : t('打开数据包后，选择控制周期查看。');
      if (directionIssue) label.dataset.curveSource += '\n' + directionIssue;
      if (series && directionIssue && !supported) unavailable.push(t(series.label) + ' · ' + directionIssue);
    }
    integrationHelp.refresh();
    const curves = headingCurves(false, fill);
    const plotted = curves.map(curve => ({ ...curve, points: curve.points.map(p => ({ ...p, source: p.source ? headingSource(p.source) : undefined })) }));
    heading.set(plotted, [t('相对参考匹配起点 / 本周期节点的时间（s）'), t(headingAxis(selection.frame))], false, reset,
      predictionTimeRange(plotted, state.cycle?.horizon ?? 3));
    $('headingHover').textContent = t('悬停查看节点数值。');
    if (!state.cycle) { $('notes').textContent = t('打开数据包后，选择控制周期查看。'); return; }
    const notes = [t('地图航向采用规划发布方向，自车航向以车头为正。倒挡方向由录包判定。'), ...state.cycle.notes.map(note => t(note)), ...unavailable];
    if (selected.some(s => s.key.startsWith('planning_integrated_') && selection.visible[s.key] && s.quality === 'reconstructed')) {
      notes.push(t('两条积分曲线各取对应的规划航向为初值，按带符号的车速乘曲率逐段积分。斜行时两条曲线延续各积分段起算时的航向差。'));
    }
    if (targetEstimated) {
      notes.push(t('空心菱形和细点线标出切线估算的节点及相邻线段。'));
    }
    for (const s of selected) {
      if (s.quality === 'unavailable' && s.note) notes.push(t(s.label) + ' · ' + headingSource(s.note));
    }
    $('notes').textContent = notes.join('\n');
  }
  function bind() {
    initializeHeadingSwitches();
    for (const [id, condition] of [['showAll', () => true], ['hideAll', () => false], ['bodyOnly', (k: string) => k.endsWith('body')], ['travelOnly', (k: string) => k.endsWith('travel')]] as const) $(id).onclick = () => { for (const key of seriesKeys) selection.visible[key] = condition(key); renderHeading(); };
    bindChartDownload($('headingSvg'),'control-headings.svg',()=>heading.export(t(product['zh-CN']) + ' · ' + t('控制序号 {0}', state.cycle?.meta.seq ?? '—')));
    $('headingCsv').onclick = () => {
      if (!state.cycle) return;
      const rows: unknown[][] = [['control_seq', 'series', 'quality', 'frame', 'prediction_time_s', 'heading_deg', 'source', 'series_key', 'raw_heading_deg', 'raw_frame', 'raw_field']];
      for (const curve of headingCurves(true)) {
        const label = state.cycle.series.find(s => s.key === curve.id)!.label;
        for (const p of curve.points) rows.push([state.cycle.meta.seq, label, p.quality, selection.frame, p.x, finite(p.y) ? p.y : null, p.source, curve.id,
          finite(p.rawHeading) ? p.rawHeading * degrees : null, p.rawFrame ?? '', p.rawPath ?? '']);
      }
      downloadCsv('control-headings.csv', rows);
    };
  }
  return {bind, renderHeading, xyFill};
}
