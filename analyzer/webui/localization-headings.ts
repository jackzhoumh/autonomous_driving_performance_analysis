import {headingSeriesLabels, t} from '../../base/i18n/i18n';
import {finite, wrap} from '../../base/util';
import {continuousDegrees, degrees} from '../../components/analysis/heading/display';
import {makeHeadingSeries} from '../../components/analysis/heading/travel-heading';
import type {Curve} from '../../ui/chart';
import type {Fields} from '../../ui/chart-readout';
import {signalColor} from '../../ui/palette';
import type {LocalizationHeadingWindow} from '../session/localization-headings';
import {bindingPaths, sourceText} from './curve-source';
import type {PageState} from './page-state';

export const localizationKey = 'localization_body';

export function localizationSeries(data: LocalizationHeadingWindow) {
  const series = makeHeadingSeries(localizationKey, data.samples.map(p => p.t), data.samples.map(p => ({
    value:p.angle ?? null, rawHeading:p.angle, rawPath:p.path, rawFrame:'map', basis:'vehicle', direction:data.direction,
    breakBefore:p.breakBefore, quality:finite(p.angle) ? 'recorded' : 'unavailable', source:p.path ?? '字段未记录',
  })));
  series.note = data.issue ?? '';
  return series;
}

export function localizationEvidence(state: PageState, aligned: boolean) {
  const data = state.localizationHeadings;
  const fields = new Set(data?.samples.map(p => p.path && p.path + ' (' + p.unit + ')').filter(Boolean));
  const clocks = new Set(data?.samples.map(p => p.clock));
  const ego = state.selection.frame === 'ego', bindings = state.profile.bindings;
  return sourceText([data?.file, data?.topic, data?.channel,
    ...(fields.size ? [...fields] : bindingPaths(state.profile, ['localizationBodyHeading','localizationPoseYaw'])),
    ...clocks, bindings.solveTime.path, t('横轴为定位采样时间减本周期求解时间，保留预测域内的实录采样。'),
    ego ? bindings.anchorHeading.path : undefined,
    t(ego ? '相对求解初始车头的定位航向（°）' : aligned ? '地图航向按规划发布方向对齐，倒车转换 180°。' : '地图实录车头方向（°）'),
    data?.issue && t(data.issue)]);
}

export function localizationReading(data: LocalizationHeadingWindow | undefined, index: number, add: Fields) {
  const sample = data?.samples[index];
  if (!sample) return;
  add(t('来源文件'), data?.file);
  add(t('来源序号 {0}',sample.seq ?? '—'), data?.topic);
  add(sample.clock, sample.time, 's');
  add('SolveTime', data?.start, 's');
  add(t('定位输出车身航向角'), finite(sample.angle) ? sample.angle * degrees : undefined, '°');
}

/** This chart keeps physical body orientation in both frames, including reverse operation. */
export function trajectoryBodyCurve(state: PageState): Curve {
  const data = state.localizationHeadings, samples = data?.samples ?? [];
  const ego = state.selection.frame === 'ego', origin = state.cycle?.initialHeading;
  const values = continuousDegrees(samples.map(p => {
    if (!finite(p.angle)) return null;
    if (!ego) return p.angle;
    return finite(origin) ? wrap(p.angle - origin) : null;
  }), samples.map(p => p.breakBefore));
  return {
    id: localizationKey, signal: 'heading.' + localizationKey, label: t(headingSeriesLabels[localizationKey]) + ' · ' + t('录包'),
    color: signalColor.measured, provenance: localizationEvidence(state, false),
    points: samples.map((p, i) => ({x:p.t, y:values[i] ?? NaN, t:p.t, rowId:p.id, breakBefore:p.breakBefore,
      quality:finite(values[i]) ? 'recorded' : 'unavailable', source:p.path})),
    details: (_, i, add) => {
      localizationReading(data,i,add);
      add(t('原始字段'), samples[i]?.path);
      add(t('原始航向'), samples[i]?.angle, 'rad');
      if (ego) add(t('车头原点'), origin, 'rad');
    },
  };
}
