import {bindingPaths, sourceText} from '../../curve-source';
import {errorInputs} from '../../../../components/analysis/statistics/control-errors';
import {exportChartReport} from '../../../../ui/chart-report';
import {bindChartDownload} from '../../chart-download';
import { DEFAULT_PROFILE } from '../../../common/profile';
import { Chart, chartFor, renderLegend, type Curve } from '../../../../ui/chart';
import { defaultText, t } from '../../../../base/i18n/i18n';
import { metricColors, signalColor } from '../../../../ui/palette';
import type { Metric } from '../../../../components/analysis/statistics/tracking';
import { finite, json } from '../../../../base/util';
import { appendHeaders, $, numberText, text, inputById } from '../../../../ui/ui';
import { download, downloadCsv } from '../../../../components/security/download';
import { distribution } from '../../../../components/analysis/statistics/metrics';
import {degrees, headingAxis, rangeHeadingSeries, type RangeHeadingRow} from '../../../../components/analysis/heading/display';
import { displayHeadingErrors } from '../../../../components/analysis/heading/travel-heading';
import { predictionErrors } from '../../../../components/analysis/statistics/prediction-deviation';
import type {PageState} from '../../page-state';

export function createStatisticsPanel(state: PageState, xyFill: () => Map<number, number>, updateLoadStatus: () => void) {
  const {selection} = state;
  let rangeResult: any;
  let rangeRender: boolean | undefined;
  let updateFrame = 0;
  let displayedFrame: 'map' | 'ego' | undefined;
  let displayedOrigin: number | undefined;
  const recordTime = '录包相对时间（s）';
  const errorTime = chartFor('errorTime');
  const bodyTime = chartFor('bodyTime');
  const wheelTime = chartFor('wheelTime');
  const spectrum = chartFor('spectrum');
  const bands = chartFor('band');

  const unitFigures = [
    { id: 'distanceError', title: '里程与横向误差', unit: 'm' },
    { id: 'speedError', title: '整车与分轴车速误差', unit: 'm/s' },
    { id: 'accelerationError', title: '加速度误差', unit: 'm/s²' },
    { id: 'rateError', title: '前后轴转角变化率误差', unit: '°/s' },
  ].map(({ id, title, unit }) => {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('id', id + 'Chart');
    svg.setAttribute('aria-label', title);
    const hover = text('div', '', 'hover'), legend = text('div', '', 'legend');
    legend.setAttribute('id', id + 'Legend');
    const heading = text('h3', title);
    $('errorUnitFigures').append(heading, svg, hover, legend);
    return { chart: new Chart(svg, hover), heading, title, unit, legend: legend.id };
  });
  const statsFigures = [
    { chart: errorTime, title: '航向与转角误差' }, ...unitFigures,
    { chart: bodyTime, title: '车身参考与状态' }, { chart: wheelTime, title: '轮角参考、命令与反馈' },
    { chart: spectrum, title: '误差频谱' }, { chart: bands, title: '5～20 Hz 带内分量' },
  ];

  function emptyRangeCharts() {
    for (const figure of unitFigures) {
      figure.chart.set([], [t(recordTime), figure.unit]);
      $(figure.legend).replaceChildren();
    }
    errorTime.set([], [t(recordTime), t('误差（{0}）', '°')]);
    bodyTime.set([], [t(recordTime), t('航向（°）')]);
    wheelTime.set([], [t(recordTime), t('轮角（°）')]);
    spectrum.set([], [t('频率（Hz）'), t('功率谱密度的常用对数')]);
    bands.set([], [t('时间（s）'), t('5–20 Hz 分量（°）')]);
  }
  function clearRangeView() {
    rangeResult = undefined; rangeRender = undefined;
    cancelAnimationFrame(updateFrame);
    updateFrame = 0;
    for (const id of ['rangeStats', 'spectralSummary', 'referenceUpdates', 'errorTimeLegend', 'bodyTimeLegend', 'timeSeriesLegend', 'spectrumLegend', 'bandLegend']) $(id).replaceChildren();
    emptyRangeCharts();
  }
  function statTable(values: Record<string, Record<string, number>>, labelFor = t): HTMLElement {
    const table = document.createElement('table'), header = document.createElement('tr'); appendHeaders(header, ['信号', '数量', '均值', '均方根', '最小值', '最大值', '标准差', 'P95 |误差|', 'P99 |误差|', 'μ±3σ 覆盖', 'μ±6σ 覆盖']); table.append(header);
    for (const [name, s] of Object.entries(values)) { const row = document.createElement('tr'); row.append(text('td', labelFor(name))); for (const key of ['count', 'mean', 'rms', 'min', 'max', 'std', 'p95', 'p99', 'coverage3Sigma', 'coverage6Sigma']) row.append(text('td', key === 'count' ? String(s[key] ?? 0) : key.startsWith('coverage') ? finite(s[key]) ? (s[key]! * 100).toFixed(2) + '%' : '—' : numberText(s[key], 6))); table.append(row); }
    return table;
  }
  function renderStatistics() {
    if (!state.cycle) return;
    if (rangeResult && displayedFrame !== selection.frame) drawRangeHeadings(true);
    else if (rangeResult && selection.frame === 'ego' && displayedOrigin !== state.cycle.initialHeading) {
      drawRangeHeadings(bodyTime.isAtFitBounds());
    }
    const snapshot = state.cycle;
    const series = (key: string) => snapshot.headingDisplay.series.find(s => s.key === key)!;
    const body = displayHeadingErrors(series('reference_body'), series('target_body'));
    const reference = series('reference_travel'), target = series('target_travel');
    const strict = displayHeadingErrors(reference, target);
    const rows: Record<string, Record<string, number>> = {
      '车身航向差（°）': distribution(body.errors),
      '轨迹航向差（°，仅有求解依据）': distribution(strict.errors),
    };
    const tangents = inputById('estimateTargetTravel').checked ? xyFill() : undefined;
    if (tangents) {
      const combined = displayHeadingErrors(reference, target, tangents);
      rows[t('轨迹航向差（°，含切线估算 {0} 点）', combined.estimatedCount)] = distribution(combined.errors);
    }
    const deviations = predictionErrors(snapshot.prediction, snapshot.anchor, snapshot.initialHeading, tangents);
    const fields = [
      ['平面位置差（m）', 'planar'],
      ['纵向位置偏差（m）', 'longitudinal'],
      ['横向位置偏差（m）', 'lateral'],
      ['速度误差（m/s）', 'speed'],
      ['加速度误差（m/s²）', 'acceleration'],
      ['前轴转角误差（°，有求解依据）', 'front'],
      ['后轴转角误差（°，有求解依据）', 'rear'],
    ] as const;
    for (const [label, key] of fields) rows[label] = distribution(deviations.samples.map(sample => sample[key]));
    if (tangents) {
      rows[t('前轴转角误差（°，含模型估算 {0} 点）', deviations.estimatedFrontCount)] = distribution(deviations.samples.map(s => s.frontWithEstimate));
      rows[t('后轴转角误差（°，含模型估算 {0} 点）', deviations.estimatedRearCount)] = distribution(deviations.samples.map(s => s.rearWithEstimate));
    }
    $('horizonStats').replaceChildren(
      text('p', t('同一预测时刻参考减目标。位置沿求解起点车头、车左方向分解。速度和加速度保留求解器符号。'), 'muted'),
      statTable(rows),
    );
  }
  function metricLabel(label: string, key: string) {
    return state.profile.bindings[key] ? defaultText(label, DEFAULT_PROFILE.bindings[key]?.label) : t(label);
  }
  const bodySignals = [
    {key: 'bodyReference', label: '车身参考', color: signalColor.reference},
    {key: 'bodyState', label: '求解初始航向', color: signalColor.state, dash: '7 4'},
    {key: 'rawBody', label: '原始定位航向', color: signalColor.measured, dash: '3 4'},
  ] as const;

  function rangeHeadingView() {
    const samples: RangeHeadingRow[] = rangeResult.samples;
    const frame = selection.frame, origin = state.cycle?.initialHeading;
    const curves = bodySignals.map(signal => ({...signal,
      ...rangeHeadingSeries(samples, signal.key, state.profile.bindings.rawBody.frame, frame, origin)}));
    return {frame, originControlId: state.cycle?.meta.id, originHeadingDeg: finite(origin) ? origin * degrees : null, curves};
  }

  function provenance(key: string, unit: string, method?: string) {
    const keys = errorInputs(key);
    const roles = new Set(keys.map(k => state.profile.bindings[k]?.source));
    return sourceText([...Array.from(roles).flatMap(role => rangeResult.signalSources?.[role ?? ''] ?? []),
      ...bindingPaths(state.profile, keys), method, t('单位：{0}', unit)]);
  }
  function drawRangeHeadings(reset: boolean) {
    const view = rangeHeadingView();
    displayedFrame = selection.frame;
    displayedOrigin = state.cycle?.initialHeading;
    const curves = view.curves.map(s => {
      const points: Curve['points'] = [];
      s.values.forEach((v, i) => {
        const x = rangeResult.samples[i].time;
        if (s.starts[i]) points.push({x, y: NaN});
        points.push({x, y: v ?? NaN, note: t(headingAxis(view.frame, true))});
      });
      return {id:s.key, signal:'metric.'+s.key, provenance: provenance(s.key, '°'), label: t(s.label), color: s.color, dash: 'dash' in s ? s.dash : undefined, points};
    });
    bodyTime.set(curves, [t(recordTime), t(headingAxis(view.frame, true))], false, reset);
    renderLegend($('bodyTimeLegend'), curves);
  }

  function renderRangeResult(reset = true) {
    if (!rangeResult) return;
    if (selection.tab !== 'statistics') { rangeRender = reset || !!rangeRender; return; }
    rangeRender = undefined;
    const metricLabels = new Map<string, string>(rangeResult.metrics.map((metric: Metric) => [
      `${metric.label}（${metric.unit}）`, t('{0}（{1}）', metricLabel(metric.label, metric.key), metric.unit),
    ]));
    const labelFor = (label: string) => metricLabels.get(label) ?? t(label);
    $('rangeStats').replaceChildren(statTable(rangeResult.stats, labelFor));
    for (const note of rangeResult.notes ?? []) $('rangeStats').append(text('p', t(note), 'muted'));
    const line = (key: string, label: string, color: string, dash = ''): Curve => ({
      id: key, signal:'metric.'+key, label, color, dash, provenance: provenance(key, rangeResult.metrics.find((m: Metric) => m.key === key)?.unit ?? '°',
        key.endsWith('SpeedError') ? t('速度指令幅值减实测幅值') : key.endsWith('CommandAngleError') ? t('最终指令减左右轮实测均值') : key.endsWith('RateError') ? t('转角变化率与实测后向差分之差') : undefined), points: rangeResult.samples.map((r: any) => ({ x: r.time, y: finite(r[key]) ? r[key] : NaN })),
    });
    for (const figure of [{ chart: errorTime, legend: 'errorTimeLegend', unit: '°' }, ...unitFigures]) {
      const metrics: Metric[] = rangeResult.metrics.filter((m: Metric) => m.unit === figure.unit);
      const curves = metrics.map((m, i) => line(m.key, metricLabel(m.label, m.key), metricColors[i % metricColors.length]!, m.key.includes('Command') ? '6 4' : ''));
      figure.chart.set(curves, [t(recordTime), t('误差（{0}）', figure.unit)], false, reset);
      renderLegend($(figure.legend), curves);
    }
    drawRangeHeadings(reset);
    const wheels = [
      line('frontReference', t('前轮参考'), signalColor.reference),
      line('rearReference', t('后轮参考'), signalColor.reference, '9 4'),
      line('frontCommand', t('最终前轮命令'), signalColor.reference, '2 4'),
      line('rearCommand', t('最终后轮命令'), signalColor.reference, '9 3 2 3'),
      line('frontFeedback', t('前轮原始反馈'), signalColor.measured),
      line('rearFeedback', t('后轮原始反馈'), signalColor.measured, '9 4'),
    ];
    wheelTime.set(wheels, [t(recordTime), t('轮角（°）')], false, reset);
    renderLegend($('timeSeriesLegend'), wheels);
    renderReferenceUpdates();
    const palette: Record<string, string> = { bodyError: metricColors[0], travelError: metricColors[4], bodyReference: signalColor.reference, bodyState: signalColor.state };
    const spectralCurves = (rangeResult.spectra ?? []).map((s: any) => ({ id:s.key, signal:'spectrum.'+s.key, provenance: provenance(s.key, '°²/Hz', t('汉宁窗单边功率谱密度的常用对数')), label: labelFor(s.label), color: palette[s.key], points: s.frequency.map((f: number, k: number) => ({ x: f, y: Math.log10(Math.max(1e-20, s.power[k])) })) }));
    const bandCurves = (rangeResult.spectra ?? []).filter((s: any) => s.key !== 'travelError').map((s: any) => ({ id:s.key, signal:'band.'+s.key, provenance: provenance(s.key, '°', t('5–20 Hz 双向巴特沃思带通')), label: labelFor(s.label), color: palette[s.key], points: s.time.map((time: number, k: number) => ({ x: time, y: s.band[k] })) }));
    spectrum.set(spectralCurves, [t('频率（Hz）'), t('功率谱密度的常用对数')], false, reset);
    renderLegend($('spectrumLegend'), spectralCurves);
    bands.set(bandCurves, [t('相对录包起点的求解时间（s）'), t('5–20 Hz 分量（°）')], false, reset);
    renderLegend($('bandLegend'), bandCurves);
    const summaries = (rangeResult.spectra ?? []).map((s: any) => t('{0}的带内均方根为 {1}，谱峰为 {2} Hz。',
      labelFor(s.label), numberText(s.bandRms, 6), s.peaksHz.map((x: number) => x.toFixed(2)).join(' / ')));
    summaries.push(t('误差与参考的带内相关系数为 {0}，误差与初始航向的带内相关系数为 {1}。',
      numberText(rangeResult.bandCorrelations?.errorReference, 6), numberText(rangeResult.bandCorrelations?.errorState, 6)));
    $('spectralSummary').textContent = summaries.join(' ');
  }
  function renderReferenceUpdates() {
    cancelAnimationFrame(updateFrame);
    updateFrame = 0;
    const container = $('referenceUpdates'), details = container.closest('details')!;
    container.replaceChildren();
    if (!rangeResult || !details.open || selection.tab !== 'statistics') { updateLoadStatus(); return; }
    const rows = rangeResult.referenceUpdates ?? [], table = document.createElement('table'), header = table.insertRow();
    appendHeaders(header, ['时间（s）', '控制序号', '旧规划序号', '新规划序号', '参考变化（°）', '初始航向变化（°）', '发布误差变化（°）']);
    container.append(table);
    let index = 0;
    const drawRows = () => {
      updateFrame = 0;
      if (!table.isConnected || !details.open || selection.tab !== 'statistics' || !window.centuryAccess.allowed('page')) return;
      const stop = Math.min(rows.length, index + 128), batch = document.createDocumentFragment();
      for (; index < stop; index++) {
        const row = rows[index], tr = document.createElement('tr');
        for (const key of ['time', 'control', 'oldPlanning', 'newPlanning', 'referenceDeltaDeg', 'stateDeltaDeg', 'publishedErrorDeltaDeg']) {
          tr.append(text('td', key.includes('Planning') || key === 'control' ? String(row[key]) : numberText(row[key], 6)));
        }
        batch.append(tr);
      }
      table.append(batch);
      if (index < rows.length) updateFrame = requestAnimationFrame(drawRows);
      updateLoadStatus();
    };
    drawRows();
  }
  function refreshChartLanguage() {
    for (const item of unitFigures) {
      item.heading.textContent = t(item.title);
      item.chart.svg.setAttribute('aria-label', t(item.title));
    }
    for (const { chart } of statsFigures) chart.tooltip.textContent = '';
  }
  function bindExports() {
    $('statsExport').onclick = () => {
      if (!rangeResult) return;
      const {curves, ...meta} = rangeHeadingView();
      const headingDisplay = {...meta, samples: rangeResult.samples.map((r: RangeHeadingRow, i: number) => ({
        id: r.id, time: r.time, ...Object.fromEntries(curves.map(s => [s.key + 'Deg', s.values[i]])),
      }))};
      download('control-statistics.json', json({...rangeResult, headingDisplay}));
    };
    $('statsCsv').onclick = () => {
      if (!rangeResult?.samples?.length) return;
      const view = rangeHeadingView(), keys = Object.keys(rangeResult.samples[0]);
      const header = [...keys, 'heading_frame', 'heading_origin_control_id', 'heading_origin_deg', ...view.curves.map(s => 'display_' + s.key + '_deg')];
      downloadCsv('control-statistics.csv', [header, ...rangeResult.samples.map((row: any, i: number) =>
        [...keys.map(key => row[key]), view.frame, view.originControlId, view.originHeadingDeg, ...view.curves.map(s => s.values[i])])]);
    };
    bindChartDownload($('statsSvg'),'control-statistics.svg',async () => {
      if (!rangeResult) return;
      const [time,distance,speed,acceleration,rate,body,wheels,spectrum,band] =
        statsFigures.map(({chart,title})=>({chart,title:t(title)}));
      return exportChartReport({title:t('误差统计与频谱'),summary:[
        t('录包时间 {0} ～ {1} s · {2} 个控制周期',rangeResult.start,rangeResult.end,rangeResult.samples.length)],
        rows:[[time],[distance,speed],[acceleration,rate],[body],[wheels],[spectrum,band]].map(figures=>({figures}))});
    });
  }
  function applyRange(result: unknown) {
    rangeResult = result;
    renderRangeResult();
  }
  function showPendingRange() {
    if (rangeRender !== undefined) renderRangeResult(rangeRender);
    else if ($('referenceUpdates').closest('details')!.open) renderReferenceUpdates();
  }
  return {applyRange, bindExports, clearRangeView, emptyRangeCharts, refreshChartLanguage, renderRangeResult, renderReferenceUpdates, renderStatistics, showPendingRange, get pendingRows() { return updateFrame !== 0; }, get hasRange() { return !!rangeResult; }};
}
