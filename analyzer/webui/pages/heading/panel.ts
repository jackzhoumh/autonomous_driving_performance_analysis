import {localizationEvidence, localizationKey, localizationReading, localizationSeries} from '../../localization-headings';
import {inputColumns, inputPaths, inputValues, issueText, planningInputs} from '../../planning-readout';
import {RoadControls,roadKey,type RoadPorts} from './road-controls';
import {laneKey,referenceKey} from '../../../../components/analysis/heading/road-headings';
import type {Fields} from '../../../../ui/chart-readout';
import {cycleSource, qualitySources} from '../../curve-source';
import {bindChartDownload} from '../../chart-download';
import product from '../../../../base/i18n/product.json';
import { chartFor, swatch, type Curve } from '../../../../ui/chart';
import {seriesFilter} from '../../../../ui/series-filter';
import { headingSeriesLabels, t } from '../../../../base/i18n/i18n';
import { headingColor, signalColor } from '../../../../ui/palette';
import { finite, predictionTimeRange } from '../../../../base/util';
import { $, text, inputById, buttonById } from '../../../../ui/ui';
import {analysisVersion} from '../../../../components/analysis/statistics/signals';
import { downloadCsv } from '../../../../components/security/download';
import {degrees, displayNodes, headingAxis} from '../../../../components/analysis/heading/display';
import { optionalTangents } from '../../../../components/analysis/heading/travel-heading';
import { PlanningIntegrationHelp } from './planning-heading-help';
import { type Series } from '../../../../components/contracts/types';
import {qualityLabels, type PageState} from '../../page-state';

const headingStyles = {
  [localizationKey]: {color:signalColor.measured},
  [laneKey]: {color:headingColor.lane,dash:'16 4 3 4'},
  [referenceKey]: {color:headingColor.road,dash:'4 3'},
  planning_body: { color: headingColor.planningBody, dash: '2 4' },
  planning_integrated_body: { color: headingColor.integratedBody, dash: '14 5' },
  reference_body: { color: headingColor.referenceBody },
  target_body: { color: headingColor.targetBody, dash: '8 4' },
  planning_travel: { color: headingColor.planningTravel, dash: '2 3 2 6' },
  planning_integrated_travel: { color: headingColor.integratedTravel, dash: '10 3 2 3' },
  reference_travel: { color: headingColor.referenceTravel, dash: '12 5' },
  target_travel: { color: headingColor.targetTravel, dash: '8 3 2 3' },
} as Record<string, Pick<Curve, 'color' | 'dash'>>;
export function createHeadingPanel(state: PageState, integrationHelp: PlanningIntegrationHelp, integralHelpContent: (setting: 'trajectoryIntegrationAnchor' | 'headingIntegrationAnchor', field?: 'body' | 'travel') => HTMLElement[], ports:RoadPorts) {
  const {selection} = state;
  const seriesKeys = Object.keys(headingSeriesLabels);
  const heading = chartFor('heading');
  const roads = new RoadControls(state,ports,renderHeading);
  function xyFill() {
    const target = state.cycle?.headingDisplay.series.find(s => s.key === 'target_travel');
    return optionalTangents(state.cycle?.target ?? [], !!target?.allowXY && inputById('estimateTargetTravel').checked);
  }
  function qualityText(s: Series, nodes: ReturnType<typeof displayNodes>) {
    if (s.key === 'target_body' && state.cycle?.trajectorySources.target.evidenceOnly) return t('仅诊断');
    if (roadKey(s.key)) {
      const count=nodes.filter(n=>finite(n.degrees)).length;
      if (!count) return t('不可用');
      return roads.label(s.key)+(count!==nodes.length?' · '+count+'/'+nodes.length:'');
    }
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
    if (series.key === localizationKey) return localizationEvidence(state, true);
    if (roadKey(series.key)) return roads.evidence(series.key);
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
      const anchor = state.profile.defaults.headingIntegrationAnchor;
      details.push(...inputPaths(b, state.cycle?.planningIntegrals[anchor].origin, 'heading'), issueText(series));
      if (anchor !== 'planning') roles.push('control');
    }
    return cycleSource(state.cycle, roles, [headingSource(series.note), ...details], '°');
  }
  function headingCurves(includeHidden = false, fill = xyFill(), selected = selectedHeadings(), projected = new Map<string,ReturnType<typeof displayNodes>>()) {
    if (!state.cycle) return [];
    const origin = state.cycle.initialHeading, recorded = state.localizationHeadings;
    const visible = selected.filter(s => includeHidden || selection.visible[s.key]);
    visible.sort((a, b) => seriesKeys.indexOf(a.key) - seriesKeys.indexOf(b.key));
    return visible.map(s => {
      const nodes = projected.get(s.key) ?? displayNodes(s, selection.frame, origin, fill);
      return {
        details: (_:unknown, i:number, add:Fields)=>{
          const n=nodes[i];
          if (s.key === localizationKey) localizationReading(recorded, i, add);
          add(t('原始航向'),n.rawHeading,'rad');
          add(t('原始字段'),n.rawPath);
          add(t('车头原点'),origin,'rad');
          add(t('行进方向'),n.direction && t(n.direction==='reverse'?'倒车':'前进'));
          add(t('斜行模式'),state.cycle?.planningModeValue);
          add(t('连续显示航向'),n.degrees,'°');
          if (s.key.startsWith('planning_integrated_')) {
            const mode=state.profile.defaults.headingIntegrationAnchor;
            const initial=state.cycle?.planningIntegrals[mode].origin;
            add(t('航向积分起点'),initial?.path);
            add('t₀',initial?.point?.t,'s');
            add('v₀',initial?.point?.speed,'m/s');
            add('κ₀',initial?.point?.kappa,'1/m');
          }
          if (n.integration) {
            const {input,dt,initial,delta}=n.integration;
            add(t('段首航向'),initial,'rad');
            planningInputs(add,input,dt,true);
            add('Δθ = ∫ v(τ)κ(τ) dτ',delta,'rad');
            add(t('累计航向'),initial+delta,'rad');
          }
          for (const [field,value] of Object.entries(n.inputs ?? {})) add(field,value);
          if (roadKey(s.key)) roads.detail(s.key,i,n.projection,add);
        },
        estimateMarkers:s.key!==laneKey, id: s.key, signal:'heading.'+s.key, provenance: evidence(s, nodes), label: t(s.label) + ' · ' + qualityText(s, nodes), ...headingStyles[s.key],
        points: nodes.map((n, i) => ({
          x: s.t[i], y: n.degrees ?? NaN, t: s.t[i], quality: n.quality, source: n.source,
          breakBefore:n.breakBefore, rowId:s.key === localizationKey ? recorded?.samples[i]?.id : undefined,
          projection:n.projection, rawHeading: n.rawHeading, rawFrame: n.rawFrame, rawPath: n.rawPath,
          note: t(qualityLabels[n.quality]) + ' · ' + t(headingAxis(selection.frame)),
        })),
      };
    });
  }
  function selectedHeadings() {
    if (!state.cycle) return [];
    const headings = state.cycle.headingDisplay;
    const recorded = state.localizationHeadings;
    return [...headings.series, ...(recorded ? [localizationSeries(recorded)] : []), ...headings.integrated[state.profile.defaults.headingIntegrationAnchor], ...roads.series];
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
  let updateFilter:(()=>void)|undefined;
  function renderHeading(reset = true) {
    roads.refresh(reset);
    const fill = xyFill(), selected = selectedHeadings();
    const projected = new Map<string,ReturnType<typeof displayNodes>>();
    const unavailable: string[] = [];
    let targetEstimated = false;
    for (const key of seriesKeys) {
      const series = selected.find(s => s.key === key), input = inputById('series-' + key);
      const label = input.closest('label')!, badge = label.querySelector<HTMLElement>('.quality')!;
      input.checked = selection.visible[key] ?? true;
      label.querySelector('.series-name')!.textContent = t(headingSeriesLabels[key]);
      const nodes = series ? displayNodes(series, selection.frame, state.cycle?.initialHeading, fill) : [];
      if (series) projected.set(key,nodes);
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
    const curves = headingCurves(true, fill,selected,projected);
    const all = curves.map(curve => ({ ...curve, points: curve.points.map(p => ({ ...p, source: p.source ? headingSource(p.source) : undefined })) }));
    const plotted=all.filter(c=>selection.visible[c.id]);
    updateFilter?.();
    buttonById('headingSvg').dataset.empty=String(!plotted.some(c=>c.points.some(p=>finite(p.y))) && !state.cycle?.vehiclePoses);
    if (buttonById('headingSvg').dataset.empty==='true') buttonById('headingSvg').disabled=true;
    heading.reading={all,context:state.cycle,clock:'prediction',unit:'°'};
    heading.setPoses(state.cycle, selection.frame);
    heading.set(plotted, [t('相对参考匹配起点 / 本周期节点的时间（s）'), t(headingAxis(selection.frame))], false,
      reset || heading.isAtFitBounds(),
      predictionTimeRange(plotted, state.cycle?.horizon ?? 3));
    if (!state.cycle) { $('notes').textContent = t('打开数据包后，选择控制周期查看。'); return; }
    if (!state.localizationHeadings) {
      buttonById('headingCsv').disabled = true;
      buttonById('headingSvg').disabled = true;
    }
    const notes = [t('地图航向采用规划发布方向，自车航向以车头为正。倒挡方向由录包判定。'), ...state.cycle.notes.map(note => t(note)), ...unavailable];
    const solve = state.localizationHeadings?.start, match = state.cycle.referenceStart;
    if (selection.visible[localizationKey] && finite(solve) && finite(match) && Math.abs(match - solve) > 1e-6) {
      notes.push(t('定位以求解时刻为零，参考匹配起点相对求解时刻为 {0} s。', (match - solve).toFixed(6)));
    }
    if (selected.some(s => s.key.startsWith('planning_integrated_') && selection.visible[s.key] && s.quality === 'reconstructed')) {
      notes.push(t('两条积分曲线各取对应的规划航向为初值，按带符号的车速乘曲率逐段积分。斜行时两条曲线延续各积分段起算时的航向差。'));
    }
    if (selection.visible[laneKey] && roads.result) {
      if (roads.reason) notes.push(t('车道线航向角')+' · '+roads.reason);
      if (roads.source==='reference') notes.push(t('当前车道线与参考线同源'));
      if (roads.source==='route') notes.push(t('路由点可能稀疏，折线方向仅为估算。'));
    }
    if (targetEstimated) {
      notes.push(t('空心菱形和细点线标出切线估算的节点及相邻线段。'));
    }
    for (const s of selected) {
      if (s.issue) notes.push(t(s.label) + ' · ' + issueText(s));
      else if (s.quality === 'unavailable' && s.note) notes.push(t(s.label) + ' · ' + headingSource(s.note));
    }
    $('notes').textContent = notes.join('\n');
  }
  function bind() {
    initializeHeadingSwitches();
    updateFilter=seriesFilter($('seriesSwitches'),()=>{
      for (const key of seriesKeys) selection.visible[key]=inputById('series-'+key).checked;
      renderHeading(false);
    });
    roads.bind();
    for (const [id, condition] of [['roadOnly', roadKey], ['showAll', () => true], ['hideAll', () => false], ['bodyOnly', (k: string) => k.endsWith('body')], ['travelOnly', (k: string) => k.endsWith('travel')]] as const) $(id).onclick = () => { for (const key of seriesKeys) selection.visible[key] = condition(key); renderHeading(); };
    bindChartDownload($('headingSvg'),'control-headings.svg',()=>heading.export(t(product['zh-CN']) + ' · ' + t('控制序号 {0}', state.cycle?.meta.seq ?? '—')));
    $('headingCsv').onclick = () => {
      if (!state.cycle) return;
      const rows: unknown[][] = [['control_seq', 'series', 'quality', 'frame', 'prediction_time_s', 'heading_deg', 'source', 'series_key', 'raw_heading_deg', 'raw_frame', 'raw_field',
        'road_source','reference_method','map_file','lane_id','projection_s_m','projection_distance_m','projection_x_m',
        'projection_y_m','projection_fraction','original_direction_deg','direction_adjustment_deg','match_note',
        ...inputColumns, 'segment_speed_mps', 'jerk_method', 'jerk_mps3', 'segment_kappa_per_m', 'left_kappa_per_m',
        'right_kappa_per_m', 'dkappa_per_m_s', 'initial_heading_rad', 'delta_heading_rad', 'stop_time_s', 'issue',
        'localization_file','localization_topic','localization_seq','sample_time_s','sample_clock','solve_time_s','control_id','file_id','channel','solve_validity','evidence_only','break_before','analysis_version','sample_id','sample_channel']];
      for (const curve of headingCurves(true)) {
        const label = headingSeriesLabels[curve.id];
        const mode = state.profile.defaults.headingIntegrationAnchor;
        const integral = state.cycle.headingDisplay.integrated[mode].find(s=>s.key===curve.id);
        const anchor = integral && state.cycle.planningIntegrals[mode].origin;
        for (const [i,p] of curve.points.entries()) {
          const window = curve.id === localizationKey ? state.localizationHeadings : undefined;
          const sample = window?.samples[i];
          const step = integral?.evidence?.[i]?.integration, input = step?.input;
          rows.push([state.cycle.meta.seq, label, p.quality, selection.frame, p.x, finite(p.y) ? p.y : null, p.source, curve.id,
            finite(p.rawHeading) ? p.rawHeading * degrees : null, p.rawFrame ?? '', p.rawPath ?? '', ...roads.csv(curve.id,p.projection),
            ...inputValues(anchor,input,step?.dt), input?.v, input?.jerkMethod, input?.jerk, input?.kappa, input?.leftK,
            input?.rightK, input?.dkappa, step?.initial, step?.delta, integral?.stoppedAt, integral?.issue,
            window?.file,window?.topic,sample?.seq,sample?.time,sample?.clock,window?.start,state.cycle.meta.id,state.cycle.meta.file,state.cycle.meta.channel,
            state.cycle.solveValidity,curve.id==='target_body' && !!state.cycle.trajectorySources.target.evidenceOnly,
            !!p.breakBefore,analysisVersion,sample?.id,window?.channel]);
        }
      }
      downloadCsv('control-headings.csv', rows);
    };
  }
  return {bind, renderHeading, xyFill, roads};
}
