import {t} from '../../../../base/i18n/i18n';
import {finite, wrap} from '../../../../base/util';
import {type DisplayPosePoint, type DisplayPoseStream} from '../../../../components/analysis/localization/display';
import {isPoseAngle, poseAxes, recordedPoseFields,
  type PoseAxis, type PoseField, type PosePoint, type PoseSample, type PoseSource, type PoseStep} from '../../../../components/analysis/localization/pose';
import {text} from '../../../../ui/ui';
import {poseQuantityLabels} from '../../help/signals';

const degrees = 180 / Math.PI;
export const poseUnit = (axis: PoseAxis) => isPoseAngle(axis) ? '°' : 'm';
const number = (value?: number, digits = 6) => finite(value) ? value.toFixed(digits) : '—';
const seconds = (value: number) => number(value, 9);
const withUnit = (value: number | undefined, unit: string) => finite(value) ? `${number(value)} ${unit}` : '—';

export function posePlotValue(sample: DisplayPosePoint, axis: PoseAxis, source: PoseSource) {
  const value = sample.values[axis];
  if (!finite(value) || !isPoseAngle(axis)) return value;
  return (source === 'raw' && !sample.projected ? value : wrap(value)) * degrees;
}

export function poseSourceSuffix(stream: DisplayPoseStream['stream'], all: readonly DisplayPoseStream[]) {
  if (all.length < 2) return '';
  return ' · ' + stream.topic + (all.filter(other => other.stream.topic === stream.topic).length > 1 ? ' · ' + stream.channel : '');
}

export function poseCurveId(source: PoseSource, channel: string) {
  return `${source}:${channel}`;
}

function row(list: HTMLElement, label: string, value: string) {
  list.append(text('dt', label), text('dd', value));
}

function inputFields(list: HTMLElement, fields: readonly PoseField[]) {
  const seen = new Set<string>();
  for (const field of fields) {
    if (!field.path || seen.has(field.path)) continue;
    seen.add(field.path);
    row(list, field.path, field.value === undefined ? t('字段未记录') : `${field.value}${field.unit ? ' ' + field.unit : ''}`);
  }
}

function formatSample(sample: PoseSample) {
  return [`${seconds(sample.t)} s`, sample.seq === undefined ? undefined : t('来源序号 {0}', sample.seq),
    `${sample.clockPath} = ${seconds(sample.clock)} s`].filter(Boolean).join(' · ');
}

function velocityText(values: readonly (number | undefined)[], unit: string) {
  return values.map(value => withUnit(value, unit)).join(' / ');
}

function motionFrame(frame?: 'ego' | 'map') {
  return t(frame === 'ego' ? '车体系（前、左、上）' : frame === 'map' ? '地图坐标' : '不可用');
}

function poseValues(list: HTMLElement, values: PosePoint['values'], prefix = '') {
  for (const axis of poseAxes) {
    const value = values[axis];
    if (!finite(value)) continue;
    const label = t(poseQuantityLabels[axis]);
    row(list, prefix ? t(prefix, label) : label, withUnit(isPoseAngle(axis) ? value * degrees : value, poseUnit(axis)));
  }
}

function drawStep(list: HTMLElement, step: PoseStep, originTime: number | undefined, nodeTime: number, localizationTopic: string) {
  if (originTime !== undefined) row(list, t('递推起点（s）'), seconds(originTime));
  row(list, t('步进区间（s）'), `${seconds(step.start)} ～ ${seconds(nodeTime)}`);
  row(list, t('实际步长 Δt（s）'), seconds(step.dt));
  row(list, t('段首输入'), formatSample(step.input));
  row(list, t('后继采样时钟'), formatSample(step.next));
  poseValues(list, step.startValues, '段首地图{0}');
  inputFields(list, step.fields);
  if (step.kind === 'chassis') {
    row(list, t('带符号整车速度'), withUnit(step.speed, 'm/s'));
    row(list, t('前轴平均转角'), withUnit(step.front * degrees, '°'));
    row(list, t('后轴平均转角'), withUnit(step.rear * degrees, '°'));
    row(list, t('前、后轴距离'), velocityText([step.frontLength, step.rearLength], 'm'));
    row(list, t('侧偏角 β'), withUnit(step.slip * degrees, '°'));
    row(list, t('横摆角速度 ω'), withUnit(step.yawRate, 'rad/s'));
    row(list, t('中点地图速度 X / Y'), velocityText(step.mapVelocity.slice(0, 2), 'm/s'));
  } else {
    row(list, t('线速度 X / Y / Z'), `${motionFrame(step.velocityFrame)} · ${velocityText(step.velocity, 'm/s')}`);
    row(list, t('角速度 X / Y / Z'), `${motionFrame(step.omegaFrame)} · ${velocityText(step.omega, 'rad/s')}`);
    row(list, t('积分用地图速度 X / Y / Z'), velocityText(step.mapVelocity, 'm/s'));
    row(list, t('中点姿态四元数 X / Y / Z / W'), step.midpoint?.map(value => number(value)).join(' / ') ?? '—');
  }
  const {kind, projection} = step;
  if (projection) {
    row(list, t('位移投影用定位帧'), [localizationTopic, formatSample(projection.sample)].filter(Boolean).join(' · '));
    if (kind === 'chassis') row(list, t('位移投影用实录航向'), withUnit(projection.yaw * degrees, '°'));
    else row(list, t('位移投影用实录四元数 X / Y / Z / W'), projection.attitude.map(value => number(value)).join(' / '));
    inputFields(list, projection.fields);
  }
}

function drawOrigin(list: HTMLElement, anchor: NonNullable<DisplayPoseStream['stream']['anchor']>) {
  row(list, t('递推起点（s）'), seconds(anchor.t));
  row(list, t('初始化方式'), t(anchor.interpolated ? '相邻帧插值' : '实录定位帧'));
  poseValues(list, anchor.values);
  for (const input of anchor.inputs) {
    if (input.sample) row(list, t('起算定位样本'), formatSample(input.sample));
    inputFields(list, recordedPoseFields(input, poseAxes, true));
  }
}

export function poseDetails(data:HTMLElement, axis:PoseAxis, source:PoseSource, sample:DisplayPosePoint,
    display:DisplayPoseStream, frame:'map'|'ego') {
  const {stream}=display;
  const topic=source==='chassis'?stream.chassisTopic:stream.topic;
  if (topic) row(data,t('话题'),topic);
  const {point: node} = sample;
  if (node.sample) row(data, t('实录样本'), formatSample(node.sample));
  if (frame === 'ego' && finite(node.values[axis])) {
    const native = node.values[axis]!;
    row(data, t('地图值'), withUnit(isPoseAngle(axis) ? native * degrees : native, poseUnit(axis)));
  }
  if (source === 'raw') inputFields(data, recordedPoseFields(node,
    frame === 'ego' ? isPoseAngle(axis) ? ['yaw', 'pitch', 'roll'] : ['x', 'y', 'z'] : [axis], frame === 'ego' && isPoseAngle(axis)));
  else if (node.step) drawStep(data, node.step, stream.anchor?.t, node.t, stream.topic);
  else if (stream.anchor?.t === node.t) drawOrigin(data, stream.anchor);
}
