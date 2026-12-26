import {Button, InputNumber} from 'antd';
import {createRoot} from 'react-dom/client';
import {errorNotice, message, t, translate, type UiMessage} from '../../../../base/i18n/i18n';
import {finite} from '../../../../base/util';
import {displayPoseStreams, poseDisplayOrigin, type DisplayPoseStream, type PoseOrigin} from '../../../../components/analysis/localization/display';
import {isPoseAngle, poseAxes, poseAxisLabels, poseBinding, poseSources, poseSourceSupports, poseSteeringKeys, poseVelocityKeys, poseAngularKeys,
  recordedPoseFields, validPoseDuration,
  type LocalizationPoseWindow, type PoseAxis, type PoseBranch, type PoseSource, type PoseStream} from '../../../../components/analysis/localization/pose';
import type {AnalysisProfile, CycleView, LoadState, Quality, TimelineFrame} from '../../../../components/contracts/types';
import {AntProvider} from '../../../../ui/ant-provider';
import {Chart, renderLegend, swatch, type Curve} from '../../../../ui/chart';
import {headingColor, signalColor} from '../../../../ui/palette';
import {svgElement} from '../../../../ui/svg';
import {$, numberText, text} from '../../../../ui/ui';
import {bindingPaths, sourceText} from '../../curve-source';
import {qualityLabels} from '../../page-state';
import {poseQuantityLabels, poseSeriesLabel, poseSourceLabels} from '../../help/signals';
import {poseDetails, poseCurveId, posePlotValue, poseSourceSuffix, poseUnit} from './readout';

const appearance = {
  raw: {color: signalColor.measured, dash: ''},
  chassis: {color: headingColor.integratedBody, dash: '9 4'},
  localization: {color: signalColor.prediction, dash: '3 4'},
} as const;
const issues = {anchor: '缺少可用的定位初始位姿', chassis: '起点附近缺少连续底盘帧', clock: '消息时间不连续',
  steering: '底盘车速或转角缺失或无效', omega: '缺少可用的三轴角速度', velocity: '缺少可用于该方向的线速度',
  projectionAttitude: '缺少位移所需的实录定位姿态', projectionStale: '位移所需的实录定位航向已过期',
  projectionGap: '位移所需的实录定位航向与底盘输入之间有录包断点'};

interface Figure {
  chart: Chart;
  switches: HTMLElement;
  title: HTMLElement;
  legend: HTMLElement;
  cards: Map<PoseSource, {label: HTMLLabelElement; check: HTMLInputElement; name: HTMLElement; badge: HTMLElement}>;
  curves: Curve[];
}
interface Ports {
  cycle(): CycleView | undefined;
  profile(): AnalysisProfile;
  cursor(): {frame: TimelineFrame; role: string} | undefined;
  query(frame: TimelineFrame, role: string, duration: number): Promise<LocalizationPoseWindow | undefined>;
  cancel(): void;
  frame(): 'map' | 'ego';
  originChanged(): void;
  save(value: number, update: (notice?: UiMessage) => void): void;
  load(state: LoadState): void;
}

function makeFigure(axis: PoseAxis, rerender: () => void): Figure {
  const host = text('section', '', 'pose-figure');
  const switches = text('div', '', 'series-switches');
  switches.setAttribute('role', 'group');
  const legend = text('div', '', 'legend');
  const title = text('h3', poseAxisLabels[axis]);
  title.setAttribute('data-jump-ignore', '');
  const svg = svgElement('svg', {id: 'localizationPose-' + axis, 'data-pose-axis': axis}) as SVGSVGElement;
  const hover = text('div', '', 'hover pose-readout');
  hover.dataset.poseReadout = axis;
  hover.setAttribute('role', 'region');
  host.append(switches, legend, title, svg, hover);
  if(axis==='x'||axis==='yaw') {
    const group=text('h3',t(axis==='x'?'位置序列':'姿态序列'));
    group.dataset.jumpIgnore='';
    $('localizationPoseCharts').append(group);
  }
  $('localizationPoseCharts').append(host);
  const cards: Figure['cards'] = new Map();
  for (const source of poseSources.filter(key => poseSourceSupports(axis, key))) {
    const label = document.createElement('label');
    label.className = 'series-item';
    label.dataset.signal = `localizationPose.${axis}.${source}`;
    const check = document.createElement('input');
    check.type = 'checkbox';
    check.checked = true;
    check.onchange = rerender;
    const name = text('span', '', 'series-name');
    const badge = text('span', '', 'quality');
    label.append(check, swatch(appearance[source]), name, badge);
    switches.append(label);
    cards.set(source, {label, check, name, badge});
  }
  const chart = new Chart(svg, hover, 330, 900);
  const figure: Figure = {chart, switches, title, legend, cards, curves: []};
  return figure;
}

function stopText(branch: PoseBranch, axis: PoseAxis) {
  return branch.stops.filter(stop => !stop.axes || stop.axes.includes(axis)).map(stop =>
    finite(stop.t) ? t('递推于 {0} s 停止。{1}', numberText(stop.t, 9), message(issues[stop.reason])) : t(issues[stop.reason]));
}

export class LocalizationPosePanel {
  private readonly controls = $('localizationPoseControls');
  private readonly root = createRoot(this.controls);
  private readonly figures = new Map(poseAxes.map(axis => [axis, makeFigure(axis, () => this.render(false))]));
  private duration: number;
  private draft: number | null;
  private active = false;
  private version = 0;
  private timer = 0;
  private status?: UiMessage;
  private result?: LocalizationPoseWindow;
  private origin?: PoseOrigin;
  private missingOrigin: PoseAxis[] = [];
  private display?: {origin?: PoseOrigin; streams: DisplayPoseStream[]};
  private requested = '';
  private savePending = false;
  private controlNotice?: UiMessage;

  constructor(private readonly ports: Ports) {
    this.duration = this.draft = ports.profile().defaults.localizationPoseDurationSec;
    this.renderControls();
    this.render(true);
  }

  setActive(active: boolean) {
    if (active === this.active) return;
    this.active = active;
    if (active) {
      this.refresh();
      if (this.result) this.render(true);
    }
    else this.invalidate(false);
  }

  get hasOrigin() { return !!this.origin; }

  refreshPoses() {
    if (!this.active) return;
    for (const {chart} of this.figures.values()) chart.setPoses(this.ports.cycle(), this.ports.frame());
  }

  refreshCoordinates() {
    if (this.active) this.render(true);
  }

  reset() {
    this.invalidate(true);
    this.render(true);
  }

  applyDefault() {
    this.duration = this.draft = this.ports.profile().defaults.localizationPoseDurationSec;
    this.controlNotice = undefined;
    this.renderControls();
    this.refresh();
  }

  refreshLanguage() {
    this.renderControls();
    this.render(false);
  }

  private invalidate(clear: boolean) {
    ++this.version;
    window.clearTimeout(this.timer);
    this.ports.cancel();
    if (clear) {
      this.result = undefined;
      this.origin = undefined;
      this.display = undefined;
      this.missingOrigin = [];
      this.ports.originChanged();
    }
    if (!this.result) this.requested = '';
    this.status = undefined;
  }

  refresh() {
    if (!this.active) return;
    const cursor = this.ports.cursor();
    const key = cursor && JSON.stringify([cursor.role, cursor.frame.id, this.duration]);
    if (key && key === this.requested) return;
    this.invalidate(true);
    if (!cursor) {
      this.render(true);
      this.ports.load('ready');
      return;
    }
    this.requested = key!;
    this.status = message('正在读取定位位姿…');
    this.ports.load('loading');
    this.render(true);
    const version = this.version, duration = this.duration;
    this.timer = window.setTimeout(async () => {
      try {
        const result = await this.ports.query(cursor.frame, cursor.role, duration);
        if (version !== this.version) return;
        this.result = result;
        this.display = undefined;
        if (result) {
          const channel = cursor.role === 'localization' ? cursor.frame.channel : undefined;
          const origin = poseDisplayOrigin(result.streams, this.ports.profile().sources.localization?.topics ?? [], channel);
          this.origin = origin.origin;
          this.missingOrigin = origin.missing;
          this.ports.originChanged();
        }
        this.status = undefined;
        if (!result) this.requested = '';
        this.render(true);
        this.ports.load('ready');
      } catch (reason) {
        if (version !== this.version) return;
        this.requested = '';
        this.status = errorNotice(reason);
        this.render(true);
        this.ports.load('failed');
      }
    }, 65);
  }

  private apply(save: boolean) {
    if (!validPoseDuration(this.draft)) {
      this.controlNotice = message('请输入有效的正数时长（秒）。');
      this.renderControls();
      return;
    }
    const duration = this.draft;
    this.controlNotice = undefined;
    this.duration = duration;
    this.refresh();
    if (save && !this.savePending) this.ports.save(duration, notice => {
      this.savePending = !notice;
      this.controlNotice = notice;
      this.renderControls();
    });
    this.renderControls();
  }

  private renderControls() {
    const label = t('向后显示时长（s）');
    this.root.render(<AntProvider container={this.controls}>
      <div className="row options" data-help="poseDuration">
        <label>{label} <InputNumber aria-label={label} value={this.draft} step={0.1}
          onChange={value => {this.draft = value; this.renderControls();}} onPressEnter={() => this.apply(false)}/></label>
        <Button onClick={() => this.apply(false)}>{t('应用时窗')}</Button>
        <Button loading={this.savePending} onClick={() => this.apply(true)}>{t('保存为默认时长')}</Button>
        <span className="muted" role="status">{this.controlNotice && translate(this.controlNotice)}</span>
      </div>
    </AntProvider>);
  }

  private provenance(axis: PoseAxis, source: PoseSource, stream?: PoseStream) {
    const profile = this.ports.profile();
    const path = source === 'raw' ? bindingPaths(profile, [poseBinding[axis]])
      : source === 'chassis' ? bindingPaths(profile, ['localizationChassisSpeed', 'localizationChassisGear', ...poseSteeringKeys])
        : [...bindingPaths(profile, [...poseVelocityKeys]), ...this.angularPaths(stream)];
    const topic = source === 'chassis' ? stream?.chassisTopic : stream?.topic;
    const configured = profile.sources[source === 'chassis' ? 'chassis' : 'localization']?.topics ?? [];
    const ego = this.ports.frame() === 'ego' && this.origin;
    const rawAxes: readonly PoseAxis[] = ego ? isPoseAngle(axis) ? ['yaw', 'pitch', 'roll'] : ['x', 'y', 'z'] : [axis];
    const precise = source === 'raw' && stream ? stream.curves.raw.points.flatMap(point =>
      recordedPoseFields(point, rawAxes, !!ego && isPoseAngle(axis))) : [];
    const projection = source !== 'raw' && !isPoseAngle(axis) && stream
      ? stream.curves[source].points.flatMap(point => finite(point.values[axis]) ? point.step?.projection?.fields ?? [] : [])
      : [];
    const clocks = source === 'chassis' ? stream?.chassisClocks : stream?.localizationClocks;
    return sourceText([this.result?.file, topic || configured.join(' · '),
      source === 'chassis' ? stream?.topic : undefined, ...path,
      projection.length && stream ? t('位移投影用定位姿态 · {0}', stream.topic) : undefined,
      ...[...precise, ...projection].map(field => field.path + (field.unit ? ' (' + field.unit + ')' : '')),
      clocks?.length ? t('采样时钟 {0}', clocks.join(' / ')) : undefined,
      source !== 'raw' && stream?.anchor ? t('递推起点 {0} s', numberText(stream.anchor.t, 9)) : undefined,
      ego ? this.originNote(ego) : undefined,
      ego ? t('位置以 R₀ᵀ(p − p₀) 投影，姿态以 q₀⁻¹ ⊗ q 换算。') : undefined,
      ego && source === 'chassis' ? t('车辆模型换算使用该路起算高度、俯仰和横滚。') : undefined,
      ...(source === 'chassis' ? [t('前轴距 {0} m，后轴距 {1} m', profile.defaults.frontLength, profile.defaults.rearLength)] : []),
      ...(stream ? stopText(stream.curves[source], axis) : []), t('单位：{0}', isPoseAngle(axis) ? '°' : 'm')]);
  }

  private angularPaths(stream?: PoseStream) {
    const profile = this.ports.profile();
    if (!stream?.angularPaths.length) return bindingPaths(profile, [...poseAngularKeys]);
    const bindings = poseAngularKeys.map(key => profile.bindings[key]);
    return stream.angularPaths.filter(Boolean).map(path => {
      const unit = bindings.find(binding => binding?.path === path)?.unit ?? 'rad/s';
      return unit ? `${path} (${unit})` : path;
    });
  }

  private originNote(origin: PoseOrigin) {
    const {stream} = origin;
    return t('自车坐标原点 {0} s · {1}', numberText(stream.anchor!.t, 9), stream.topic);
  }

  private render(reset: boolean) {
    const result = this.result;
    const origin = this.ports.frame() === 'ego' ? this.origin : undefined;
    if (!this.display || this.display.origin !== origin) {
      this.display = {origin, streams: displayPoseStreams(result?.streams ?? [], origin)};
    }
    const displayed = this.display.streams;
    const view = result ? t('录包时间 {0} ～ {1} s', numberText(result.start, 9), numberText(result.end, 9)) : '';
    const notes = new Set<string>();
    for (const stream of result?.streams ?? []) {
      const anchor = stream.anchor;
      if (anchor && (anchor.t !== result!.start || anchor.interpolated)) {
        notes.add(t(anchor.interpolated ? '用定位插值在 {0} s 起算' : '从首个有效定位帧 {0} s 起算', numberText(anchor.t, 9)));
      }
      for (const source of ['chassis', 'localization'] as const) {
        for (const stop of stream.curves[source].stops) {
          const when = finite(stop.t) ? t('{0} s', numberText(stop.t, 9)) : '';
          const affected = stop.axes?.map(axis => poseAxisLabels[axis]).join(' / ');
          notes.add([t(poseSourceLabels[source]), when, affected, t(issues[stop.reason])].filter(Boolean).join(' · '));
        }
      }
    }
    const empty = result && !result.streams.some(stream => stream.curves.raw.points.some(point => Object.values(point.values).some(finite)));
    const frameNote = origin ? this.originNote(origin) : this.origin ? t('地图坐标')
      : t('缺少完整自车原点（{0}），显示地图坐标。', this.missingOrigin.map(axis => t(poseQuantityLabels[axis])).join(' / '));
    $('localizationPoseStatus').textContent = this.status ? translate(this.status) : result
      ? [view, result.file, frameNote, empty && t('时窗内没有可读定位位姿。'), ...notes].filter(Boolean).join(' · ')
      : t('打开录包后，在主时间轴选择起始帧。');
    const headings=$('localizationPoseCharts').querySelectorAll(':scope > h3');
    headings.forEach((h,i)=>h.textContent=t(i?'姿态序列':'位置序列'));
    const brief=$('poseSummary');
    brief.replaceChildren(...displayed.map(({stream,points})=>{
      const first=points.raw[0];
      const line=text('div','');
      const motion=stream.curves.localization.points.find(p=>p.step?.kind==='localization')?.step;
      const v=(values:readonly (number|undefined)[])=>values.map(v=>numberText(v,4)).join(' / ');
      line.append(text('strong',stream.topic+' ['+stream.channel+']'));
      if(first)line.append(text('span',numberText(first.point.t,9)+' s'),
        text('span','XYZ  '+v(['x','y','z'].map(k=>posePlotValue(first,k as PoseAxis,'raw')))+' m'),
        text('span','Yaw / Pitch / Roll  '+v(['yaw','pitch','roll'].map(k=>posePlotValue(first,k as PoseAxis,'raw')))+' °'));
      if(motion?.kind==='localization')line.append(text('span',t('递推输入')+' @ '+numberText(motion.input.t,9)+' s'),
        text('span','v ('+(motion.velocityFrame ?? '—')+')  '+v(motion.velocity)+' m/s'),
        text('span','ω ('+(motion.omegaFrame ?? '—')+')  '+v(motion.omega)+' rad/s'));
      return line;
    }));
    this.refreshPoses();
    for (const [axis, figure] of this.figures) {
      const title = `${t(poseQuantityLabels[axis])} (${poseUnit(axis)})`;
      figure.title.textContent = title;
      figure.switches.dataset.jump = title;
      figure.switches.setAttribute('aria-label', t('选择{0}曲线', t(poseQuantityLabels[axis])));
      figure.chart.svg.setAttribute('aria-label', title);
      figure.chart.tooltip.setAttribute('aria-label', t('节点读数 · {0}', title));
      figure.curves = [];
      const curves: Curve[] = [];
      for (const [source, card] of figure.cards) {
        const label = poseSeriesLabel(axis, source);
        card.name.textContent = label;
        const provenance: string[] = [];
        const qualities = new Set<Quality>();
        for (const {stream, points: samples} of displayed) {
          let previous: number | undefined;
          const points: Curve['points'] = [];
          const details = this.provenance(axis, source, stream);
          let available = false;
          for (const [index,sample] of samples[source].entries()) {
            const {point} = sample;
            const evidence = point.evidence?.[axis];
            const value = posePlotValue(sample, axis, source);
            const angle = isPoseAngle(axis) ? value : undefined;
            if (point.breakBefore || (finite(angle) && finite(previous) && Math.abs(angle - previous) > 180)) {
              points.push({x: point.t, y: NaN});
            }
            const angleFallback = origin && isPoseAngle(axis) && (point.attitudeInputs?.length ||
              (['yaw', 'pitch', 'roll'] as const).some(key => point.evidence?.[key]?.converted));
            const sampleQuality = source === 'raw' && !evidence?.converted && !angleFallback ? 'recorded' : 'reconstructed';
            if (finite(value)) {available = true; qualities.add(sampleQuality);}
            const plotted: Curve['points'][number] = {x: point.t, y: value ?? NaN, index, breakBefore:point.breakBefore,
              quality: finite(value) ? sampleQuality : 'unavailable'};
            points.push(plotted);
            previous = angle;
          }
          provenance.push(details);
          const curve:Curve = {id: poseCurveId(source, stream.channel), signal: card.label.dataset.signal,
            pose:{source,channel:stream.channel},provenance:details,
            details:(_,i,add,list)=>{
              add(t('来源文件'),result?.file);
              poseDetails(list,axis,source,samples[source][i],{stream,points:samples},origin?'ego':'map');
            },
            ...appearance[source], label: label + poseSourceSuffix(stream, displayed), points};
          figure.curves.push(curve);
          if (available && card.check.checked) curves.push(curve);
        }
        if (!qualities.size) qualities.add('unavailable');
        card.badge.textContent = [...qualities].map(quality => t(qualityLabels[quality])).join(' / ');
        card.badge.className = 'quality ' + (qualities.has('recorded') ? 'recorded' : [...qualities][0]);
        card.label.dataset.curveSource = sourceText(provenance.length ? provenance : [this.provenance(axis, source)]);
      }
      if (!poseSourceSupports(axis,'chassis')) {
        for (const {stream} of displayed) {
          figure.curves.push({id:poseCurveId('chassis',stream.channel),...appearance.chassis,points:[],
            pose:{source:'chassis',channel:stream.channel},emptyLabel:t('车辆模型无此输出'),
            label:poseSeriesLabel(axis,'chassis')+poseSourceSuffix(stream,displayed)});
        }
      }
      renderLegend(figure.legend, (result?.streams.length ?? 0) > 1 ? curves : []);
      figure.legend.hidden = !figure.legend.childElementCount;
      figure.chart.reading={clock:'record',context:result,all:figure.curves,unit:poseUnit(axis),
        summary:(time,add)=>{
          if (!result) return;
          add(t('预测时长（s）'),numberText(time-result.start,9));
          add(t('窗口总时长（s）'),numberText(result.end-result.start,9));
          add(t('显示坐标'),t(origin?'自车坐标':'地图坐标'));
        }};
      figure.chart.set(curves, [t('录包相对时间（s）'), title], false, reset, result && [result.start, result.end]);
    }
  }
}
