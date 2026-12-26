import {ChartComparison} from '../../../../ui/chart-comparison';
import {seriesFilter} from '../../../../ui/series-filter';
import {trajectoryBodyCurve} from '../../localization-headings';
import {inputPaths, issueText, planningInputs} from '../../planning-readout';
import {analysisVersion} from '../../../../components/analysis/statistics/signals';
import {cycleSource} from '../../curve-source';
import {bindChartDownload} from '../../chart-download';
import product from '../../../../base/i18n/product.json';
import type { CycleView, Point, TrajectoryKind, TrajectorySource } from '../../../../components/contracts/types';
import { chartFor, minimumLateralSpanM, renderLegend, swatch, type Curve } from '../../../../ui/chart';
import { comparePositions } from '../../../../components/analysis/trajectory/consistency';
import { t } from '../../../../base/i18n/i18n';
import { headingColor, signalColor } from '../../../../ui/palette';
import { finite, predictionHorizonScope, predictionTimeRange, toEgo } from '../../../../base/util';
import { $, numberText, text, inputById, buttonById } from '../../../../ui/ui';
import { downloadCsv } from '../../../../components/security/download';
import { PlanningIntegrationHelp } from '../heading/planning-heading-help';
import {qualityLabels, type PageState} from '../../page-state';

const trajectoryLabels = { planning: '规划期望轨迹', reference: '控制参考轨迹', target: '控制目标轨迹' } as const;
const trajectorySeries = [['planning', 'trajPlanning'], ['reference', 'trajReference'], ['target', 'trajTarget']] as const;
const trajectorySourceCards = [['planning', 'fullPlanning'], ...trajectorySeries] as const;
const trajectorySequenceSeries = [
  ['planning', 'sequencePlanning', '规划输出轨迹坐标'],
  ['integratedPlanning', 'sequenceIntegratedPlanning', '规划积分轨迹坐标'],
  ['reference', 'sequenceReference', '控制参考轨迹坐标'],
  ['target', 'sequenceTarget', '控制目标轨迹坐标'],
] as const;
const trajectoryStyle = {
  planning: { color: signalColor.planning, dash: '2 4' },
  integratedPlanning: { color: headingColor.integratedBody, dash: '14 5' },
  reference: { color: signalColor.reference, dash: '' },
  target: { color: signalColor.prediction, dash: '8 4' },
};

function planarChartHint(ego: boolean): string {
  return ego ? t('车头向右，车左在上。横向（纵轴）独立适配，默认总跨度至少 {0} m。悬停查看自车 x、y 坐标。', minimumLateralSpanM)
    : t('地图两轴默认等比例。悬停查看地图 x、y 坐标。');
}

export function createTrajectoryPanel(state: PageState, snapshots: Map<string, CycleView>, hiddenPins: Set<string>,
    integrationHelp: PlanningIntegrationHelp, integralHelpContent: (setting: 'trajectoryIntegrationAnchor' | 'headingIntegrationAnchor', field?: 'body' | 'travel') => HTMLElement[]) {
  const {selection} = state;
  const trajectory = chartFor('trajectory', 460);
  const trajectoryHeading = chartFor('trajectoryHeading', 380);
  const trajectorySequence = chartFor('trajectorySequence');
  const trajectoryCoordinates = {
    x: chartFor('trajectoryX', 380),
    y: chartFor('trajectoryY', 380),
  };
  function transformed(points: Point[]): Point[] { return selection.frame === 'ego' && state.cycle?.anchor ? points.map(p => toEgo(p, state.cycle!.anchor!)) : points; }
  function scopedPreviewPoints(cycle: CycleView, kind: TrajectoryKind, fullPlanning = selection.fullPlanning): Point[] {
    return kind === 'planning' && !fullPlanning
      ? predictionHorizonScope(cycle[kind], cycle.horizon, p => finite(p.x) && finite(p.y))
      : cycle[kind];
  }
  function trajectoryCycles(includeHidden = false): CycleView[] {
    if (!state.cycle) return [];
    return [state.cycle, ...selection.pinned.filter(id => id !== state.cycle!.meta.id && (includeHidden || !hiddenPins.has(id))).map(id => snapshots.get(id)).filter((s): s is CycleView => !!s)];
  }
  function enabledTrajectories() { return trajectorySeries.filter(([, id]) => inputById(id).checked); }
  function trajectoryDetails(cycle:CycleView, kind:TrajectoryKind|'integratedPlanning', points:Point[], preview=false):Curve['details'] {
    const origin=state.cycle?.anchor;
    const start=kind==='integratedPlanning'?cycle.planningIntegrals[state.profile.defaults.trajectoryIntegrationAnchor].origin:undefined;
    return (plotted,i,add,_list,hit)=>{
      const p=points[i];
      if (!p) return;
      add(t('控制序号 {0}',cycle.meta.seq ?? '—'),cycle.meta.id);
      add(t('显示坐标'),t(selection.frame==='ego'?'自车坐标':'地图坐标'));
      add('X',p.x,'m'); add('Y',p.y,'m');
      add('v',p.speed,'m/s'); add('a',p.acceleration,'m/s²'); add('κ',p.kappa,'1/m');
      add('θ',p.travel,'rad');
      if (origin) {
        const local=toEgo(p,origin);
        add(t('自车坐标原点'),origin.x+' / '+origin.y+' m · '+origin.heading+' rad');
        add('x',local.x,'m'); add('y',local.y,'m');
      }
      if (preview && hit && finite(plotted.x) && finite(plotted.y)) {
        add('ΔX / ΔY',(plotted.x-hit.x)+' / '+(plotted.y-hit.y),'m');
      }
      if (start) {
        add('t₀',start.point?.t,'s'); add('X₀',start.point?.x,'m'); add('Y₀',start.point?.y,'m');
        add('v₀',start.point?.speed,'m/s'); add('a₀',start.point?.acceleration,'m/s²');
        add('κ₀',start.point?.kappa,'1/m'); add('θ₀',start.point?.travel,'rad');
        add(t('坐标积分起点'),start.path);
        const integral=cycle.planningIntegrals[state.profile.defaults.trajectoryIntegrationAnchor].coordinates;
        const step=integral.steps[i];
        if (step) {
          add(t('段首累计坐标'),step.fromX+' / '+step.fromY,'m');
          planningInputs(add,step.input,step.dt,true);
          add(t('段首轨迹方向'),step.input.travel,'rad');
          add(t('段首投影方向'),step.input.direction,'rad');
          add('V₀ = (vₓ, vᵧ)',step.vx+' / '+step.vy,'m/s');
          add('V½',step.mx+' / '+step.my,'m/s'); add('V₁',step.ex+' / '+step.ey,'m/s');
          add('ΔP = Δt (V₀ + 4V½ + V₁) / 6',(p.x!-step.fromX)+' / '+(p.y!-step.fromY),'m');
        }
      }
    };
  }
  function trajectoryCurves(cycles = trajectoryCycles(), enabled = enabledTrajectories()): Curve[] {
    return cycles.flatMap(cycle => enabled.map(([kind]) => {
      const raw=scopedPreviewPoints(cycle,kind);
      const style = trajectoryStyle[kind], pin = selection.pinned.indexOf(cycle.meta.id);
      const dash = cycle === state.cycle || pin < 0 ? style.dash : `${10 + 2 * pin} 4 2 4`;
      return {
        signal:'trajectory.'+kind, provenance: trajectoryEvidence(cycle, cycle.trajectorySources[kind]),
        id: cycle.meta.id + ':' + kind, color: style.color, dash,
        label: `${cycleLabel(cycle)} · ${t(trajectoryLabels[kind])}${cycle.trajectorySources[kind].evidenceOnly ? ' · '+t('仅诊断') : ''}`,
        base:cycle.trajectorySources[kind].timeBase,details:trajectoryDetails(cycle,kind,raw,true),
        points:transformed(raw).map(p=>({x:p.x??NaN,y:p.y??NaN,t:p.t,breakBefore:p.breakBefore,quality:cycle.trajectorySources[kind].quality})),
      };
    }));
  }
  function cycleLabel(c: CycleView) { return `F${c.meta.file + 1} · ${c.meta.seq ?? '—'} @ ${c.meta.t.toFixed(3)} s`; }
  function trajectoryEvidence(cycle?: CycleView, source?: TrajectorySource) {
    const bindings = state.profile.bindings;
    const key = source?.binding;
    const parent = key && bindings[key];
    const prefix = key === 'planningPoints' ? 'plan' : key === 'targetPoints' ? 'target' : key === 'referencePoints' ? 'reference' : undefined;
    const paths = prefix && parent ? ['X','Y'].map(axis => parent.path + '[].' + bindings[prefix + axis].path) : [];
    const roles = parent ? [parent.source] : [];
    if (key === 'cilqrInitialState' || key === 'timeMatchPoint' || key === 'positionMatchPoint') {
      roles.push('planning');
      const origin = cycle?.planningIntegrals[state.profile.defaults.trajectoryIntegrationAnchor].origin;
      paths.push(...inputPaths(bindings, origin, 'position'), issueText(source));
    }
    const primary = state.cycle?.associations.find(a => a.role === 'control');
    if (selection.frame === 'ego' && primary) paths.push(t('自车坐标原点') + ' · ' + [primary.file, primary.topic, primary.sequence].filter(v => v !== undefined).join(' · '));
    return cycleSource(cycle, roles, [source && t(source.note), source?.path ?? parent?.path, ...paths,
      ...(selection.frame === 'ego' ? [bindings.anchorX.path, bindings.anchorY.path, bindings.anchorHeading.path] : [])], 'm');
  }
  function renderTrajectorySource(id: string, cycle: CycleView | undefined, source: TrajectorySource | undefined, available: boolean) {
    const card = $(id).closest('label')!, badge = card.querySelector<HTMLElement>('.quality')!;
    const quality = available && source ? source.quality : 'unavailable';
    badge.textContent = source?.evidenceOnly ? t('仅诊断') : t(qualityLabels[quality]);
    badge.className = 'quality ' + (source?.evidenceOnly ? 'unavailable' : quality);
    const role = source?.binding && state.profile.bindings[source.binding]?.source;
    const association = cycle?.associations.find(a => a.role === role);
    const kind = trajectorySourceCards.find(([,key])=>key===id)?.[0] ?? trajectorySequenceSeries.find(([,key])=>key===id)?.[0];
    card.dataset.signal = 'trajectory.'+kind;
    card.dataset.curveSource = [trajectoryEvidence(cycle, source), association?.stale && t('消息已过期'),
      !available && source && source.quality !== 'unavailable' && t('当前范围没有有效的平面坐标点。')].filter(Boolean).join('\n');
  }
  function renderTrajectorySources() {
    const cycle = state.cycle;
    for (const [kind, id] of trajectorySourceCards) {
      const points = cycle ? scopedPreviewPoints(cycle, kind, id === 'fullPlanning' || selection.fullPlanning) : [];
      const available = points.some(p => finite(p.x) && finite(p.y));
      renderTrajectorySource(id, cycle, cycle?.trajectorySources[kind], available);
    }
  }
  let previewFilter: (()=>void)|undefined, sequenceFilter: (()=>void)|undefined;
  let comparison:ChartComparison;
  function renderTrajectorySequence(reset = true) {
    const cycle = state.cycle, ego = selection.frame === 'ego';
    const integral = cycle?.planningIntegrals[state.profile.defaults.trajectoryIntegrationAnchor].coordinates;
    const all = trajectorySequenceSeries.flatMap(([kind, id, label]): Curve[] => {
      const sourcePoints = kind === 'integratedPlanning' ? integral?.points : cycle?.[kind];
      const scoped = cycle && sourcePoints ? predictionHorizonScope(sourcePoints, cycle.horizon, p => finite(p.x) && finite(p.y)) : [];
      const points = transformed(scoped);
      const available = points.some(p => finite(p.x) && finite(p.y));
      renderTrajectorySource(id, cycle, kind === 'integratedPlanning' ? integral?.source : cycle?.trajectorySources[kind], available);
      if (!cycle) return [];
      return [{ id: kind, signal:'trajectory.'+kind, label: t(label)+(cycle.trajectorySources[kind].evidenceOnly ? ' · '+t('仅诊断') : ''), provenance: trajectoryEvidence(cycle, kind === 'integratedPlanning' ? integral?.source : cycle?.trajectorySources[kind]), ...trajectoryStyle[kind],
        details:trajectoryDetails(cycle,kind,scoped),
        points:points.map(p=>({x:p.x??NaN,y:p.y??NaN,t:p.t,breakBefore:p.breakBefore,
          quality:kind==='integratedPlanning'?integral?.source.quality:cycle.trajectorySources[kind].quality})) }];
    });
    integrationHelp.refresh();
    const x = t(ego ? 'x（m，向前为正）' : '地图 X（m）');
    const y = t(ego ? 'y（m，向左为正）' : '地图 Y（m）');
    const visible=(c:Curve)=>inputById(trajectorySequenceSeries.find(([k])=>k===c.id)![1]).checked &&
      c.points.some(p=>finite(p.x)&&finite(p.y));
    const curves=all.filter(visible);
    trajectorySequence.reading={context:cycle,all,clock:'prediction',unit:'m',prompt:planarChartHint(ego)};
    const fit=buttonById('fitTrajectorySequence');
    const body = trajectoryBodyCurve(state);
    const recorded = body.points.some(p => finite(p.y)) ? [body] : [];
    trajectoryHeading.setPoses(cycle, selection.frame);
    trajectoryHeading.reading = {context:cycle, clock:'prediction', unit:'°', all:cycle ? [body] : []};
    trajectoryHeading.set(recorded, [t('相对求解时刻（s）'), t(ego ? '相对求解初始车头的定位航向（°）' : '地图实录车头方向（°）')],
      false, reset, cycle ? [0, cycle.horizon] : undefined);
    renderLegend($('trajectoryHeadingLegend'), recorded);
    $('trajectoryHeadingStatus').textContent = !cycle ? '' : !state.localizationHeadings ? t('正在读取定位航向…') :
      state.localizationHeadings.issue ? t(state.localizationHeadings.issue) : '';
    fit.disabled=curves.length===0 && !recorded.length;
    fit.hidden=fit.disabled;
    trajectorySequence.setPoses(cycle, selection.frame);
    trajectorySequence.set(curves, [x, y], true, reset, undefined, ego);
    for (const [axis, label] of [['x', x], ['y', y]] as const) {
      const chart = trajectoryCoordinates[axis];
      const axisAll = all.map(curve => ({ ...curve, points: curve.points.map(p => ({ ...p, x: p.t!, y: p[axis] })) }));
      const axisCurves=axisAll.filter(c=>curves.some(other=>c.id===other.id));
      chart.setPoses(cycle, selection.frame);
      chart.reading={context:cycle,all:axisAll,clock:'prediction',unit:'m'};
      chart.set(axisCurves, [t('预测时间（s）'), label], false, reset, cycle ? predictionTimeRange(axisCurves, cycle.horizon) : undefined);
    }
    sequenceFilter?.();
    comparison?.refresh();
  }
  function renderTrajectory(reset = true) {
    renderTrajectorySources();
    previewFilter?.();
    const cycles = trajectoryCycles(), enabled = enabledTrajectories();
    const candidates = trajectoryCurves(trajectoryCycles(true), [...trajectorySeries]);
    // Keep drawing and export order cycle-first. Group readouts by the signal switches.
    const all = trajectorySeries.flatMap(([key]) => candidates.filter(c => c.signal === 'trajectory.' + key));
    const visible = new Set(cycles.flatMap(c => enabled.map(([key]) => c.meta.id + ':' + key)));
    const curves = candidates.filter(c => visible.has(c.id)), ego = selection.frame === 'ego';
    const nodes = curves.some(c => c.points.some(p => finite(p.x) && finite(p.y)));
    const csv = buttonById('trajectoryCsv'), svg = buttonById('trajectorySvg');
    csv.dataset.empty = String(!nodes);
    svg.dataset.empty = String(!nodes && !state.cycle?.vehiclePoses);
    $('trajectoryScope').textContent = !state.dataset ? t('请先添加录包，再选择控制周期。')
      : !state.cycle ? t('当前时刻无有效控制周期')
      : !nodes ? t('请勾选有数据的轨迹后导出 CSV。')
      : [t('主选周期'),cycleLabel(state.cycle),t(ego?'自车坐标':'地图坐标'),
         t('CSV 包含 {0} 个可见周期的勾选轨迹，SVG 使用当前视窗。',cycles.length)].join(' · ');
    csv.disabled = !nodes;
    svg.disabled = svg.dataset.empty === 'true';
    buttonById('pin').disabled = !state.cycle || selection.pinned.includes(state.cycle.meta.id);
    buttonById('clearPins').disabled = !selection.pinned.length;
    renderTrajectoryComparison(cycles, enabled);
    trajectory.reading={context:state.cycle,all,clock:'absolute',unit:'m',prompt:planarChartHint(ego)};
    trajectory.setPoses(state.cycle, selection.frame);
    trajectory.set(curves, ego ? [t('x（m，向前为正）'), t('y（m，向左为正）')] : [t('地图 X（m）'), t('地图 Y（m）')], true, reset, undefined, ego);
    renderLegend($('trajectoryLegend'), curves);
    $('pinList').replaceChildren();
    for (const id of selection.pinned) {
      const cycle = snapshots.get(id);
      if (!cycle) continue;
      const chip = text('label', '', 'chip'), check = document.createElement('input');
      check.type = 'checkbox'; chip.dataset.help='pin-item';
      check.checked = id === state.cycle?.meta.id || !hiddenPins.has(id);
      check.disabled = id === state.cycle?.meta.id;
      check.onchange = () => { if (check.checked) hiddenPins.delete(id); else hiddenPins.add(id); renderTrajectory(); };
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.textContent = '×';
      remove.setAttribute('aria-label', t('移除叠加周期 {0}', cycleLabel(cycle)));
      remove.onclick = e => { e.preventDefault(); selection.pinned = selection.pinned.filter(x => x !== id); hiddenPins.delete(id); renderTrajectory(); };
      chip.append(check, text('span', cycleLabel(cycle)), remove);
      $('pinList').append(chip);
    }
  }
  function renderTrajectoryComparison(cycles: CycleView[], enabled: ReturnType<typeof enabledTrajectories>) {
    const section = $('trajectoryComparison'), primary = cycles[0], body = $('trajectoryComparisonRows');
    section.hidden = cycles.length < 2 || primary?.meta.id !== selection.primary;
    body.replaceChildren();
    if (section.hidden || !primary) return;
    const range = selection.fullPlanning ? '完整规划（含历史拼接段）' : '预测域';
    $('trajectoryComparisonScope').textContent = t('主选周期 {0} · 规划范围 {1} · 同一实际时刻，按有效时长加权。', cycleLabel(primary), t(range));
    if (!enabled.length) {
      const row = document.createElement('tr'), cell = row.insertCell();
      cell.colSpan = 7; cell.textContent = t('勾选轨迹来源以比较位置偏差。'); body.append(row);
    }
    for (const overlay of cycles.slice(1)) {
      for (const [kind] of enabled) {
        const result = comparePositions(primary, overlay, kind, selection.fullPlanning);
        const row = document.createElement('tr');
        row.dataset.cycle = overlay.meta.id; row.dataset.source = kind;
        const qualities = [primary, overlay].map(c => t(qualityLabels[c.trajectorySources[kind].quality])).join(' / ');
        const identity = row.insertCell();
        identity.textContent = cycleLabel(overlay);
        identity.title = t('周期 {0} / {1}', overlay.meta.index + 1, state.dataset?.cycles.length ?? '—') + ' · ' + overlay.meta.id;
        row.insertCell().textContent = t(trajectoryLabels[kind]);
        const quality = row.insertCell();
        quality.textContent = qualities;
        if (result.issue) quality.append(text('div', t(result.issue), 'muted'));
        if (result.rawCount!==undefined) {
          const detail=text('div',t('原始比较节点 {0} 个，近重合时刻合并计数。',result.rawCount),'muted');
          detail.dataset.rawKnots=String(result.rawCount);
          quality.append(detail);
        }
        for (const value of [numberText(result.duration, 6), result.count, numberText(result.rms, 6), numberText(result.maximum, 6)]) row.insertCell().textContent = String(value);
        body.append(row);
      }
    }
  }
  function bind() {
    $('pin').onclick = () => { if (state.cycle && state.cycle.meta.id === selection.primary && !selection.pinned.includes(state.cycle.meta.id)) selection.pinned.push(state.cycle.meta.id); renderTrajectory(); }; $('clearPins').onclick = () => { selection.pinned = []; hiddenPins.clear(); renderTrajectory(); };
    for (const [kind, id] of trajectorySourceCards) {
      const input = inputById(id);
      if (id !== 'fullPlanning') input.after(swatch(trajectoryStyle[kind]));
      input.closest('label')!.append(text('span', '', 'quality'));
      input.onchange = () => {
        if (id === 'fullPlanning') selection.fullPlanning = input.checked;
        renderTrajectory();
      };
    }
    for (const [kind, id, label] of trajectorySequenceSeries) {
      const input = document.createElement('input'), card = text('label', '', 'series-item');
      input.type = 'checkbox'; input.setAttribute('id', id); input.checked = true;
      input.onchange = () => renderTrajectorySequence();
      card.append(input, swatch(trajectoryStyle[kind]), text('span', label, 'series-name'), text('span', '', 'quality'));
      const choice = kind === 'integratedPlanning' ? integrationHelp.card(card, input, 'trajectoryIntegrationAnchor', label,
        () => integralHelpContent('trajectoryIntegrationAnchor')) : card;
      $('trajectorySequenceSwitches').append(choice);
    }
    previewFilter=seriesFilter($('trajPlanning').closest<HTMLElement>('.series-switches')!,()=>renderTrajectory(false));
    const sequenceHost=$('trajectorySequenceSwitches');
    sequenceFilter=seriesFilter(sequenceHost,()=>renderTrajectorySequence(false));
    comparison=new ChartComparison(sequenceHost,[
      {chart:trajectoryCoordinates.x,label:()=>t('X 坐标序列')},
      {chart:trajectoryCoordinates.y,label:()=>t('Y 坐标序列')},
      {chart:trajectorySequence,label:()=>t('平面轨迹图')},
      {chart:trajectoryHeading,label:()=>t('定位输出车身航向角'),legend:$('trajectoryHeadingLegend')},
    ]);
    $('fitTrajectorySequence').onclick = () => {
      trajectorySequence.fit(); trajectoryCoordinates.x.fit(); trajectoryCoordinates.y.fit(); trajectoryHeading.fit();
    };

    bindChartDownload($('trajectorySvg'),'control-trajectories.svg',()=>trajectory.export(t(product['zh-CN']) + ' · ' + t(selection.frame === 'ego' ? '自车坐标' : '地图坐标')));
    $('trajectoryCsv').onclick = () => {
      if (!state.cycle || buttonById('trajectoryCsv').disabled) return;
      const rows: unknown[][] = [['series', 'frame', 'prediction_time_s', 'x_m', 'y_m',
      'control_id','file_id','channel','series_key','time_base_s','quality','solve_validity','evidence_only','break_before','analysis_version']];
      for (const cycle of trajectoryCycles()) for (const c of trajectoryCurves([cycle])) {
        const key = c.signal!.slice('trajectory.'.length) as TrajectoryKind;
        const source = cycle.trajectorySources[key];
        for (const p of c.points) rows.push([c.label,selection.frame,p.t,finite(p.x)?p.x:null,finite(p.y)?p.y:null,
          cycle.meta.id,cycle.meta.file,cycle.meta.channel,key,source.timeBase,p.quality,cycle.solveValidity,
          !!source.evidenceOnly,!!p.breakBefore,analysisVersion]);
      }
      if (rows.length > 1) downloadCsv('control-trajectories.csv', rows); };
  }
  return {bind, renderTrajectory, renderTrajectorySequence};
}
