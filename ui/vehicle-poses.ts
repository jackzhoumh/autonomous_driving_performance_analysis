import {t} from '../base/i18n/i18n';
import {finite} from '../base/util';
import {degrees} from '../components/analysis/heading/display';
import type {PoseComparison, VehiclePose} from '../components/analysis/localization/vehicle-poses';
import {headingColor, signalColor} from './palette';
import {svgElement as svg} from './svg';
import {text} from './ui';

const kinds = ['localization', 'initial'] as const;
type Kind = typeof kinds[number];
const colors = {localization: signalColor.measured, initial: headingColor.integratedBody};
const names = {localization: '定位', initial: '求解初始'};
const travelIssues = {speed: '缺少速度', stationary: '静止', heading: '缺少车身航向', steering: '轮角不可用', frame: '速度坐标系不一致'};
type XY = {x: number; y: number};

export function positionedPoses(data: PoseComparison) {
  return kinds.flatMap(kind => {
    const p = data[kind];
    return finite(p?.x) && finite(p?.y) ? [{kind, x: p.x, y: p.y, body: p.body, travel: p.travel}] : [];
  });
}

/** Centers use data coordinates. Symbols are sized in screen pixels, never in vehicle meters. */
export function drawVehicles(parent: SVGElement, data: PoseComparison, project: (point: XY) => XY,
    scale = 1, xScale = 1, yScale = 1) {
  const rotation = (angle: number) => Math.atan2(-Math.sin(angle) * yScale, Math.cos(angle) * xScale) * degrees;
  for (const p of positionedPoses(data)) {
    const {x, y} = project(p);
    const group = svg('g', {'data-vehicle': p.kind, 'data-x': p.x, 'data-y': p.y, 'pointer-events':'none',
      transform: 'translate(' + x + ' ' + y + ') scale(' + scale + ')', 'stroke-width': 1.6,
      stroke: colors[p.kind], fill: 'none', 'stroke-linejoin': 'round'});
    if (finite(p.body)) {
      group.append(svg('rect', {x: -10, y: -5, width: 20, height: 10, rx: 1.5,
        'stroke-dasharray': p.kind === 'initial' ? '4 2' : 'none', transform: 'rotate(' + rotation(p.body) + ')'}));
    }
    for (const field of ['travel','body'] as const) {
      const angle = p[field];
      if (!finite(angle)) continue;
      const body = field === 'body';
      const arrow = svg('g', {'data-arrow': field, 'data-radians': angle, transform: 'rotate(' + rotation(angle) + ')'});
      arrow.append(svg('path', {d:body ? 'M0 0H17' : 'M0 0H26', 'stroke-dasharray':body ? 'none' : '3 2'}),
        svg('path', {d:body ? 'M13 -2.5L18 0L13 2.5Z' : 'M21 -3L26 0L21 3', fill: body ? colors[p.kind] : 'none'}));
      group.append(arrow);
    }
    group.append(svg('circle', {r: 1.6, fill: colors[p.kind], stroke:'none'}));
    parent.append(group);
  }
}

const width = 166, height = 108;
export function poseDetail(data: PoseComparison) {
  const inset = svg('svg', {viewBox:'0 0 ' + width + ' ' + height, width, height,
    'data-pose-detail':'', role:'img', 'aria-label':t('位姿局部放大图（等比例）')});
  const poses = positionedPoses(data);
  if (!poses.length) return inset;
  // Subtract large map coordinates before scaling millimeter offsets.
  const first = poses[0], other = poses[1] ?? first;
  const dx = other.x - first.x, dy = other.y - first.y;
  const factor = Math.min((width - 60) / Math.abs(dx), (height - 60) / Math.abs(dy));
  const k = finite(factor) ? factor : 1;
  const project = (p: XY) => ({x: width / 2 + (p.x - first.x - dx / 2) * k,
    y: height / 2 - (p.y - first.y - dy / 2) * k});
  const a = project(first), b = project(other);
  inset.append(svg('path', {d:'M0 54H166M83 0V108', stroke:'var(--chart-grid)', fill:'none'}),
    svg('line', {x1:a.x,y1:a.y,x2:b.x,y2:b.y,stroke:'var(--muted)','stroke-dasharray':'2 3'}));
  drawVehicles(inset, data, project);
  return inset;
}

function unit(value: number | undefined, digits: number, suffix: string) {
  return finite(value) ? value.toFixed(digits) + suffix : '—';
}
function angle(value: number | undefined) {
  return unit(finite(value) ? value * degrees : undefined, 4, '°');
}
function evidence(data: PoseComparison, kind: Kind, pose?: VehiclePose) {
  const a = data.cycle.associations.find(row => row.role === (kind === 'initial' ? 'control' : 'localization'));
  const method = kind === 'initial' ? t('按初始轮角、轴距和有符号车速计算行进方向。') :
    t(pose?.velocityFrame === 'map' ? '地图速度方向 atan2(vy, vx)' : '车身航向 + atan2(vy, vx)，速度为前、左分量。');
  return [[a?.file,a?.topic,a?.sequence === undefined ? '' : '#' + a.sequence].filter(Boolean).join(' · '),
    a?.mode === 'time' ? t('仅按时间关联') : '', pose?.clock && pose.clock + ' · ' + unit(pose.time, 9, ' s'),
    ...(pose?.fields ?? []), method, pose?.lengths && 'lf / lr = ' + pose.lengths.join(' / ') + ' m',
    t('静止或输入不足时，轨迹方向不可用。')].filter(Boolean).join('\n');
}

export function poseRows(data: PoseComparison) {
  const title = [t('自车位姿'), t(data.frame === 'map' ? '地图坐标' : '相对求解初始位姿'),
    t('控制序号 {0}',data.cycle.meta.seq ?? '—')].join(' · ');
  const rows = kinds.map(kind => {
    const p = data[kind];
    const raw = data.cycle.vehiclePoses?.[kind];
    const direction = raw?.travelIssue ? '— ' + t(travelIssues[raw.travelIssue]) : angle(p?.travel);
    const values = p ? ['X ' + unit(p.x, 6, ' m'), 'Y ' + unit(p.y, 6, ' m'),
      t('车身') + ' ▸ ' + angle(p.body), t('轨迹') + ' ⇢ ' + direction] : [t('不可用')];
    return {kind, label: t(names[kind]), values, color:colors[kind],
      hint:evidence(data, kind, raw)};
  });
  const delta = [t('定位 − 求解初始'), 'ΔX ' + unit(data.dx, 6, ' m'), 'ΔY ' + unit(data.dy, 6, ' m'),
    t('距离') + ' ' + unit(data.distance, 6, ' m'), 'Δt ' + unit(finite(data.dt) ? data.dt * 1000 : undefined, 3, ' ms')];
  return {title, rows, delta};
}

export function posePanel(data: PoseComparison) {
  const {title, rows, delta} = poseRows(data);
  const host = text('section', '', 'vehicle-poses');
  host.setAttribute('aria-label', title);
  const values = text('div', '', 'vehicle-values');
  values.append(text('strong', title));
  for (const row of rows) {
    const line = text('div', '', 'vehicle-row');
    line.dataset.poseSource = row.kind;
    const label = text('strong', row.label);
    label.tabIndex = 0;
    label.style.color = row.color;
    label.dataset.curveSource = row.hint;
    line.append(label, ...row.values.map(value => text('span', value)));
    values.append(line);
  }
  const difference = text('div', '', 'vehicle-difference');
  difference.append(...delta.map(v => text('span', v)));
  values.append(difference);
  host.append(poseDetail(data), values);
  return host;
}
