import {Measurement} from './measurement';
import {poseComparison, type PoseComparison} from '../components/analysis/localization/vehicle-poses';
import {drawVehicles, posePanel, positionedPoses} from './vehicle-poses';
import {ChartReadout, distributionPoint, sampleTime, type Fields, type ReadingOptions} from './chart-readout';
import {loadFeature} from './feature-loader';
import {quadtree, type Quadtree} from 'd3-quadtree';
import type {PixelSamples} from '../components/recording/query-database';
import type {PlotSeries} from './plot-surface';
import {exportChartReport} from './chart-report';
import {svgElement as element} from './svg';
import { finite, lowerBound, zeroTimeNode } from '../base/util';
import type { CycleView, Quality } from '../components/contracts/types';
import { t } from '../base/i18n/i18n';
/** Optional point time is relative to this curve's prediction origin, in seconds. */
export interface CurvePoint {
  x:number; y:number; low?:number; high?:number; count?:number; t?:number; note?:string;
  source?:string; quality?:Quality; rowId?:string; breakBefore?:boolean; index?:number;
}
export interface Curve {
  id:string; label:string; color:string; dash?:string; provenance?:string; signal?:string;
  mark?: 'bins'|'cdf'|'density'|'polygon'|'path'; total?:number; points:CurvePoint[];
  base?:number; unit?:string; emptyLabel?:string; estimateMarkers?:boolean;
  pose?:{source:string; channel:string};
  details?:(point:CurvePoint, index:number, add:Fields, list:HTMLElement, hit?:CurvePoint)=>void|Promise<void>;
}
export interface ChartReadoutNode {curve: Curve; point: CurvePoint;}
export interface CurveKeyNodes { first?: CurvePoint; zero?: CurvePoint; nodes: CurvePoint[]; }
interface Bounds { xmin: number; xmax: number; ymin: number; ymax: number; }
interface PlotRect { left: number; top: number; right: number; bottom: number; }
interface ChartOptions {
  orientation?: PlaneOrientation;
  heightFromContainer?: boolean;
  lazy?: boolean;
  headingAction?: HTMLElement;

}
type ZoomRegion = 'x' | 'y' | 'plot';
type FitAxis = 'x' | 'y' | 'both';
const NS = 'http://www.w3.org/2000/svg';
const axisTolerance = 8;
const dragThresholdPx = 4;
const horizontalPaddingFraction = 0.045;
export const minimumLateralSpanM = 0.01;
const markerPointLimit = 400;
const predictionStartScale = 1.75;
const paper = 'var(--chart-paper)', ink = 'var(--ink)', muted = 'var(--muted)', grid = 'var(--chart-grid)';
const zoomIconPath = 'M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14Zm0 4v6M8 11h6m2.5 5.5L21 21';
const fullscreenExpandPath = 'M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7';
const fullscreenCollapsePath = 'M4 14h6v6M20 10h-6V4M14 10l7-7M10 14l-7 7';
const fitActions = [
  { axis: 'x', label: '还原横轴', path: 'M3 6v12m18-12v12M6 12h12m-8-4-4 4 4 4m4-8 4 4-4 4' },
  { axis: 'y', label: '还原纵轴', path: 'M6 3h12M6 21h12M12 6v12m-4-8 4-4 4 4m-8 4 4 4 4-4' },
  { axis: 'both', label: '还原图表', path: 'M4 9V4h5m6 0h5v5m0 6v5h-5m-6 0H4v-5' },
] as const;

let activeFullscreen: Chart | undefined;
let savedFullscreenScrollY = 0;
let fullscreenEscapeBound = false;

function syncNavigationHeight() {
  const nav = document.getElementById('analysisNavigation');
  const workspace = document.getElementById('analysisWorkspace');
  if (nav && workspace) {
    workspace.style.setProperty('--navigation-height', nav.getBoundingClientRect().height + 'px');
  }
}

function dismissFloatingDetails() {
  for (const [details, trigger] of [
    [document.getElementById('controlStateDetails'), document.getElementById('cycleControlState')],
    [document.getElementById('modeDetails'), document.getElementById('trajectoryMode')],
    [document.getElementById('replanDetails'), document.getElementById('cycleReplan')],
  ] as const) {
    if (details) details.hidden = true;
    trigger?.setAttribute('aria-expanded', 'false');
  }
  const help = document.getElementById('planningHeadingHelp');
  if (help) help.hidden = true;
}

function ensureFullscreenEscape() {
  if (fullscreenEscapeBound || typeof document === 'undefined') return;
  fullscreenEscapeBound = true;
  document.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || !activeFullscreen || event.defaultPrevented) return;
    if (document.querySelector('dialog[open]')) return;
    const help = document.getElementById('planningHeadingHelp');
    if (help && !help.hidden) return;
    event.preventDefault();
    activeFullscreen.setFullscreen(false, true);
  });
}

export function exitChartFullscreen(restoreFocus = false) {
  activeFullscreen?.setFullscreen(false, restoreFocus);
}

function zoomInterval(min: number, max: number, ratio: number, factor: number): [number, number] {
  const fraction = Math.max(0, Math.min(1, ratio));
  const anchor = min + (max - min) * fraction;
  const lower = anchor + (min - anchor) * factor;
  const upper = anchor + (max - anchor) * factor;
  return Number.isFinite(lower) && Number.isFinite(upper) && upper > lower ? [lower, upper] : [min, max];
}

export function selectCurveKeyNodes(points: readonly CurvePoint[]): CurveKeyNodes {
  const valid = (point: CurvePoint) => finite(point.x) && finite(point.y);
  let first: CurvePoint | undefined;
  for (const point of points) {
    if (valid(point) && finite(point.t)) { first = point; break; }
  }
  const zero = zeroTimeNode(points, valid);
  const nodes: CurvePoint[] = [];
  if (first) nodes.push(first);
  if (zero && zero !== first) nodes.push(zero);
  return { first, zero, nodes };
}

export function keyNodeRole(isFirst: boolean, isZero: boolean): string {
  if (isFirst && isZero) return t('首点 · 0时刻点');
  if (isFirst) return t('首点');
  if (isZero) return t('0时刻点');
  return '';
}

function createControlButton(svgId: string, label: string, path: string) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'chart-fit-button';
  button.setAttribute('aria-controls', svgId);
  button.setAttribute('aria-label', t(label));
  button.disabled = true;
  const icon = element('svg', { viewBox: '0 0 24 24', 'aria-hidden': 'true' });
  const iconPath = element('path', { d: path });
  icon.append(iconPath);
  button.append(icon);
  return { button, iconPath };
}

function mountChartControls(svg: SVGSVGElement, tooltip: HTMLElement,
  actions: { toggleZoom: () => void; fit: (axis: FitAxis) => void; toggleFullscreen: () => void },
  headingAction?: HTMLElement) {
  const title = svg.previousElementSibling;
  const frame = document.createElement('div');
  frame.className = 'chart-frame';
  const row = document.createElement('div'), controls = document.createElement('div');
  row.className = 'chart-heading';
  controls.className = 'chart-fit-controls';
  controls.setAttribute('role', 'group');
  controls.setAttribute('aria-labelledby', svg.id);
  const fullscreenLegend = document.createElement('div');
  fullscreenLegend.className = 'legend chart-fullscreen-legend';
  svg.before(frame);
  if (title?.matches('h3, h4')) row.append(title);
  if (headingAction) row.append(headingAction);
  frame.append(row, controls, svg, fullscreenLegend, tooltip);

  const zoom = createControlButton(svg.id, '开启缩放', zoomIconPath);
  zoom.button.dataset.chartAction = 'zoom';
  zoom.button.setAttribute('aria-pressed', 'false');
  zoom.button.onclick = () => actions.toggleZoom();
  controls.append(zoom.button);

  const fitButtons = fitActions.map(({ axis, label, path }) => {
    const { button } = createControlButton(svg.id, label, path);
    button.dataset.fitAxis = axis;
    button.onclick = () => actions.fit(axis);
    controls.append(button);
    return { button, label };
  });

  const fullscreen = createControlButton(svg.id, '全屏显示', fullscreenExpandPath);
  fullscreen.button.dataset.chartAction = 'fullscreen';
  fullscreen.button.setAttribute('aria-pressed', 'false');
  fullscreen.button.onclick = () => actions.toggleFullscreen();
  controls.append(fullscreen.button);

  return { frame, row, fullscreenLegend, zoomButton: zoom.button, fitButtons,
    fullscreenButton: fullscreen.button, fullscreenIconPath: fullscreen.iconPath };
}

export function swatch(curve: Pick<Curve, 'color' | 'dash'>) {
  const icon = element('svg', { class: 'swatch', viewBox: '0 0 28 10', 'aria-hidden': 'true' });
  icon.append(element('line', { x1: 0, x2: 28, y1: 5, y2: 5,
    stroke: curve.color, 'stroke-width': 3, 'stroke-dasharray': curve.dash ?? '' }));
  return icon;
}

export function renderLegend(container: HTMLElement, curves: Curve[]) {
  container.replaceChildren(...curves.map(curve => {
    const item = document.createElement('span');
    item.tabIndex = 0;
    item.dataset.curveSource = curve.provenance ?? t('不可用');
    item.dataset.seriesLabel = curve.label;
    if (curve.signal) item.dataset.signal = curve.signal;
    item.append(swatch(curve), document.createTextNode(curve.label));
    return item;
  }));
}

/** Screen-only envelope for an ordered X series. Preserve transitions, gaps and clipped segment ends. */
export function screenPoints(points: Curve['points'], xmin: number, xmax: number, columns: number): Curve['points'] {
  if (points.length <= 2 * columns) return points;
  const first = Math.max(0, lowerBound(points, xmin, p => p.x) - 1);
  let beyond = lowerBound(points, xmax, p => p.x);
  while (beyond < points.length && points[beyond]!.x === xmax) beyond++;
  const stop = Math.min(points.length, beyond + 1);
  const result: Curve['points'] = [];
  let start = -1, min = 0, max = 0, last = 0, bucket = 0;
  function flush() {
    if (start < 0) return;
    result.push(points[start]!);
    const early = Math.min(min, max), late = Math.max(min, max);
    if (early > start && early < last) result.push(points[early]!);
    if (late !== early && late > start && late < last) result.push(points[late]!);
    if (last > start) result.push(points[last]!);
    start = -1;
  }
  const scale = columns / (xmax - xmin);
  for (let i = first; i < stop; i++) {
    const point = points[i]!;
    if (!Number.isFinite(point.y)) {
      flush();
      if (!result.length || Number.isFinite(result.at(-1)!.y)) result.push(point);
      continue;
    }
    const column = Math.floor((point.x - xmin) * scale);
    if (start < 0 || point.breakBefore || column !== bucket || points[last]!.quality !== point.quality) {
      flush(); start = min = max = i; bucket = column;
    } else {
      if (point.y < points[min]!.y) min = i;
      if (point.y > points[max]!.y) max = i;
    }
    last = i;
  }
  flush();
  return result;
}

type HoverSample = {curve:Curve; point:Curve['points'][number]; x:number; y:number; order:number;};
let plotChanged: (() => void) | undefined;
export function onPlotLoadChange(notify: () => void) { plotChanged = notify; }
function plotState(svg: SVGSVGElement, state:'loading'|'ready'|'failed') {
  if (svg.dataset.plotState === state) return;
  svg.dataset.plotState = state;
  plotChanged?.();
}
let sampleWindow: ((samples:PixelSamples) => Promise<Uint32Array>) | undefined;
export function setChartSampler(fn: (samples:PixelSamples) => Promise<Uint32Array>) { sampleWindow = fn; }

/** Group all visible pixel buckets in one SQL query. Distinct runs also separate curves. */
async function displayPoints(curves: Curve[], ordered: Set<Curve>, xmin:number, xmax:number, columns:number) {
  const points = curves.map(curve => curve.points);
  if (!sampleWindow || !columns) return points;
  const windows: {curve:number; first:number; end:number; offset:number}[] = [];
  let count = 0;
  for (const [i,curve] of curves.entries()) {
    if (!ordered.has(curve) || curve.points.length <= 2*columns) continue;
    const first = Math.max(0,lowerBound(curve.points,xmin,p=>p.x)-1);
    let end = lowerBound(curve.points,xmax,p=>p.x);
    while (end < curve.points.length && curve.points[end]!.x === xmax) end++;
    end = Math.min(end+1,curve.points.length);
    windows.push({curve:i,first,end,offset:count});
    count += end-first;
  }
  if (!count) return points;
  const y = new Float64Array(count), column = new Int32Array(count), run = new Uint32Array(count);
  const scale = columns/(xmax-xmin);
  let segment=0;
  for (const w of windows) {
    segment++;
    const source = points[w.curve]!;
    for (let i=w.first; i<w.end; i++) {
      const p=source[i]!, old=i>w.first ? source[i-1] : undefined, at=w.offset+i-w.first;
      if (old && (p.breakBefore || old.quality!==p.quality || Number.isFinite(old.y)!==Number.isFinite(p.y))) segment++;
      y[at]=p.y; run[at]=segment;
      column[at]=Number.isFinite(p.y) ? Math.max(-1,Math.min(columns,Math.floor((p.x-xmin)*scale))) : 0;
    }
  }
  const indices = await sampleWindow({y,column,run});
  let next=0;
  for (const w of windows) {
    const selected: Curve['points'] = [], source=points[w.curve]!, stop=w.offset+w.end-w.first;
    while (next<indices.length && indices[next]!<stop) selected.push(source[w.first+indices[next++]!-w.offset]!);
    points[w.curve]=selected;
  }
  return points;
}

export function chartFor(name: string, height?: number): Chart {
  const svg = document.getElementById(name + 'Chart') as unknown as SVGSVGElement;
  const tooltip = document.getElementById(name + 'Hover')!;
  return new Chart(svg, tooltip, height);
}

type PlaneOrientation = 'standard' | 'x-up-y-left';
type PlanarPoint = {x:number; y:number};

/** Chart coordinates increase right and up. The input remains the physical XY sample for readout. */
export function planarPlotPoint(point:PlanarPoint, orientation:PlaneOrientation):PlanarPoint {
  return orientation==='x-up-y-left' ? {x:point.y===0?0:-point.y,y:point.x} : point;
}

function pointBounds(points: readonly PlanarPoint[], orientation:PlaneOrientation): Bounds | undefined {
  const bounds={xmin:Infinity,xmax:-Infinity,ymin:Infinity,ymax:-Infinity};
  for (const raw of points) {
    const {x,y}=planarPlotPoint(raw,orientation);
    if (!finite(x) || !finite(y)) continue;
    bounds.xmin=Math.min(bounds.xmin,x); bounds.xmax=Math.max(bounds.xmax,x);
    bounds.ymin=Math.min(bounds.ymin,y); bounds.ymax=Math.max(bounds.ymax,y);
  }
  return bounds.xmin===Infinity ? undefined : bounds;
}

/** Center a rectangle at the requested aspect ratio inside the available plot area. */
function inscribePlot(plot: PlotRect, xSpan: number, ySpan: number): PlotRect {
  const width = plot.right - plot.left;
  const height = plot.bottom - plot.top;
  const scale = Math.min(width / xSpan, height / ySpan);
  const dx = (width - scale * xSpan) / 2;
  const dy = (height - scale * ySpan) / 2;
  return {left: plot.left + dx, right: plot.right - dx, top: plot.top + dy, bottom: plot.bottom - dy};
}

function wrappedTitle(title:string, width:number) {
  const context=document.createElement('canvas').getContext('2d');
  if (!context) return [title];
  context.font='15px system-ui,sans-serif';
  const lines:string[]=[];
  let current='';
  for (const character of title) {
    if (current && context.measureText(current+character).width>width) {
      lines.push(current.trimEnd()); current='';
    }
    current+=character;
  }
  lines.push(current.trimEnd());
  return lines;
}

export class Chart {
  private poses?: PoseComparison;
  private poseHost?: HTMLElement;
  private revision = 0;
  private hoverIndex?: Quadtree<HoverSample>;
  private previousPlot?: SVGSVGElement;
  private readonly viewCache = new Map<string,SVGSVGElement>();
  private axes?: {key:string; layer:SVGElement; x:SVGElement[]; y:SVGElement[]};
  private releaseSurface?: () => void;
  private visibility?:IntersectionObserver;
  private inView=true;
  private curves: Curve[] = []; private bounds?: Bounds; private fitBounds?: Bounds;
  private rawBounds?: Bounds; private planar = false; private xRange?: [number, number];
  private vehicleAxes = false;
  private ordered = new Set<Curve>();
  private readonly keyNodes = new Map<Curve, CurveKeyNodes>();
  private resize?: ResizeObserver;
  private fullscreenResize?: ResizeObserver;
  private drawnColumns = 0;
  private drag?: { pointerId: number; start: { x: number; y: number }; clientX: number; clientY: number;
    region?: ZoomRegion; bounds: Bounds; moved: boolean };
  private suppressClick = false;
  private zoomEnabled = false;
  private fullscreen = false;
  private readonly frame: HTMLDivElement;
  private readonly headingRow: HTMLDivElement;
  private readonly fullscreenLegend: HTMLDivElement;
  private readonly zoomButton: HTMLButtonElement;
  private readonly fitButtons: { button: HTMLButtonElement; label: string }[];
  private readonly fullscreenButton: HTMLButtonElement;
  private readonly fullscreenIconPath: SVGElement;
  private xLabel = ''; private yLabel = '';
  private cursor?: number;
  readonly readout:ChartReadout;
  reading:ReadingOptions={};
  private lastReadout?: ChartReadoutNode;
  private readonly measure:Measurement;
  onHorizontalChange?: (chart:Chart)=>void;
  get container() {return this.frame;}
  get poseElement() {return this.poseHost;}
  get xClock() {return this.planar ? undefined : this.reading.clock;}
  saveViewport() {
    const saved = this.bounds && {...this.bounds}, context=this.reading.context;
    return () => {
      if (saved && this.bounds && context===this.reading.context) {
        this.bounds=saved;
        this.draw();
      }
    };
  }
  followHorizontal(other:Chart) {
    if (!this.bounds || !other.bounds || !this.xClock || this.xClock!==other.xClock ||
        !this.reading.context || this.reading.context!==other.reading.context) return;
    const {xmin,xmax}=other.bounds;
    this.bounds={...this.bounds,xmin,xmax};
    this.draw();
  }
  private readoutNodes?: ChartReadoutNode[];
  readonly baseHeight: number;
  width = 1200;
  height: number;
  private readonly planeOrientation: PlaneOrientation;
  private readonly heightFromContainer: boolean;
  private canvasPlot!: PlotRect;
  private plot!: PlotRect;
  private plotWidth!: number;
  private plotHeight!: number;
  constructor(readonly svg: SVGSVGElement, readonly tooltip: HTMLElement, height = 550,
    readonly baseWidth = 1200, private readonly options: ChartOptions = {}) {
    this.baseHeight = height;
    this.height = height;
    this.planeOrientation = options.orientation ?? 'standard';
    this.heightFromContainer = options.heightFromContainer ?? false;
    this.applyCanvasSize(this.baseWidth, this.baseHeight);
    const controls = mountChartControls(svg, tooltip, {
      toggleZoom: () => this.setZoomEnabled(!this.zoomEnabled),
      fit: axis => this.fit(axis),
      toggleFullscreen: () => this.setFullscreen(!this.fullscreen),
    }, options.headingAction);
    this.frame = controls.frame;
    this.readout = new ChartReadout(tooltip,svg, () => this.placePoses());
    this.headingRow = controls.row;
    this.measure = new Measurement(controls.row,svg,()=>this.drawReadingMarker());
    this.fullscreenLegend = controls.fullscreenLegend;
    this.zoomButton = controls.zoomButton;
    this.fitButtons = controls.fitButtons;
    this.fullscreenButton = controls.fullscreenButton;
    this.fullscreenIconPath = controls.fullscreenIconPath;
    ensureFullscreenEscape();
    this.syncControls();
    // The axis and gesture surface lives longer than any asynchronous G2 mark
    // render. A second wheel event or a drag can arrive while marks are updating.
    this.bindViewport();
    if (options.lazy && typeof IntersectionObserver !== 'undefined') {
      this.inView=false;
      this.visibility=new IntersectionObserver(entries=>{
        const visible=entries.at(-1)?.isIntersecting ?? false;
        if (this.inView===visible) return;
        this.inView=visible;
        if (visible && this.bounds) this.draw();
        else if (!visible && !this.fullscreen) {
          this.revision++;
          this.releaseSurface?.();
          this.releaseSurface=undefined;
          this.viewCache.clear();
          this.previousPlot=undefined;
          plotState(this.svg,'ready');
        }
      },{rootMargin:'800px'});
      this.visibility.observe(svg);
    }
  }
  /** Additional context, separate from selectable curves and their key nodes. Set before planar data. */
  setPoses(cycle: CycleView | undefined, frame: 'map' | 'ego') {
    this.poses = poseComparison(cycle, frame);
    this.poseHost?.remove();
    this.poseHost = this.poses && posePanel(this.poses);
    this.placePoses();
  }
  private placePoses() {
    const panel = this.poseHost;
    if (!panel) return;
    // Keep the normal plot and its sticky toolbar together. On short screens reuse the
    // scrolling side panel instead of taking another row away from the plot.
    if (!this.fullscreen) {
      if (this.frame.nextElementSibling !== panel) this.frame.after(panel);
    } else if (this.tooltip.dataset.expanded === 'true' && matchMedia('(min-width:640px) and (max-height:540px)').matches) {
      if (panel.parentElement !== this.tooltip) this.tooltip.firstElementChild?.after(panel);
    } else if (panel.parentElement !== this.frame) {
      this.frame.append(panel);
    }
  }
  private applyCanvasSize(width: number, height: number) {
    if (this.plot && this.width === width && this.height === height) return false;
    const atFit = this.isAtFitBounds();
    this.width = width;
    this.height = height;
    const compact = this.baseWidth !== 1200 && width < 680;
    this.plot = this.canvasPlot = {left:compact ? Math.max(90, width * .15) : 100, top:compact ? 20 : 30,
      right:width - (compact ? 20 : 40), bottom:height - (compact ? 55 : 70)};
    this.plotWidth = this.plot.right - this.plot.left;
    this.plotHeight = this.plot.bottom - this.plot.top;
    this.previousPlot = undefined;
    this.svg.setAttribute('viewBox', `0 0 ${this.width} ${this.height}`);
    if (this.rawBounds && this.planeOrientation === 'standard') {
      this.fitBounds = this.computeFitBounds(this.rawBounds);
      if (atFit || !this.bounds) this.bounds = { ...this.fitBounds };
    }
    return true;
  }
  private normalSize(): [number, number] {
    const width = Math.max(300, this.svg.clientWidth);
    const height = this.heightFromContainer ? this.svg.clientHeight :
      Math.min(this.baseHeight, Math.round(width * this.baseHeight / this.baseWidth));
    return [width, Math.max(190, height)];
  }
  private layoutPlot() {
    const b = this.bounds;
    this.plot = b && this.planar && this.planeOrientation === 'x-up-y-left'
      ? inscribePlot(this.canvasPlot, b.xmax - b.xmin, b.ymax - b.ymin)
      : this.canvasPlot;
    this.plotWidth = this.plot.right - this.plot.left;
    this.plotHeight = this.plot.bottom - this.plot.top;
  }
  isAtFitBounds() {
    const b = this.bounds, f = this.fitBounds;
    if (!b || !f) return false;
    const near = (a: number, c: number) => Math.abs(a - c) <= 1e-9 * Math.max(1, Math.abs(a), Math.abs(c));
    return near(b.xmin, f.xmin) && near(b.xmax, f.xmax) && near(b.ymin, f.ymin) && near(b.ymax, f.ymax);
  }
  private computeFitBounds(raw: Bounds): Bounds {
    const { plotWidth, plotHeight, planar, xRange, vehicleAxes } = this;
    let { xmin, xmax, ymin, ymax } = raw;
    if (xRange) [xmin, xmax] = xRange;
    const xp = Math.max((xmax - xmin) * horizontalPaddingFraction, planar ? .1 : .02);
    const yp = Math.max((ymax - ymin) * .1, planar ? .1 : .004);
    let fit: Bounds = {
      xmin: xRange ? xmin : xmin - xp,
      xmax: xRange ? Math.max(xmax, xmin + 1e-6) : xmax + xp,
      ymin: ymin - yp,
      ymax: ymax + yp,
    };
    if (this.curves.some(curve => curve.mark === 'bins')) fit.ymin = 0;
    if (this.curves.some(curve => curve.mark === 'cdf')) { fit.ymin = 0; fit.ymax = 100; }
    if (planar && this.planeOrientation === 'standard') {
      const scale = Math.max((fit.xmax - fit.xmin) / plotWidth, (fit.ymax - fit.ymin) / plotHeight);
      const cx = (fit.xmin + fit.xmax) / 2, cy = (fit.ymin + fit.ymax) / 2;
      // In the vehicle frame, forward distance (x) is horizontal and lateral offset (y) fits vertically with a minimum span.
      const height = vehicleAxes ? Math.max(minimumLateralSpanM, (ymax - ymin) * (1 + 2 * horizontalPaddingFraction)) : scale * plotHeight;
      fit = {
        xmin: cx - scale * plotWidth / 2, xmax: cx + scale * plotWidth / 2,
        ymin: cy - height / 2, ymax: cy + height / 2,
      };
    }
    return fit;
  }
  private cancelDrag() {
    if (!this.drag) return;
    const { pointerId } = this.drag;
    this.drag = undefined;
    this.suppressClick = true;
    if (this.svg.hasPointerCapture(pointerId)) this.svg.releasePointerCapture(pointerId);
  }
  private syncControls() {
    const empty = !this.rawBounds || !this.curves.length;
    const zoomLabel = t(this.zoomEnabled ? '关闭缩放' : '开启缩放');
    if (this.zoomButton.disabled !== empty) this.zoomButton.disabled = empty;
    if (this.zoomButton.hidden !== empty) this.zoomButton.hidden = empty;
    this.zoomButton.setAttribute('aria-pressed', String(this.zoomEnabled));
    if (this.zoomButton.getAttribute('aria-label') !== zoomLabel) this.zoomButton.setAttribute('aria-label', zoomLabel);
    if (this.zoomEnabled) this.svg.dataset.zoomEnabled = 'true';
    else delete this.svg.dataset.zoomEnabled;

    for (const { button, label } of this.fitButtons) {
      const copy = t(label);
      if (button.disabled !== empty) button.disabled = empty;
      if (button.hidden !== empty) button.hidden = empty;
      if (button.getAttribute('aria-label') !== copy) button.setAttribute('aria-label', copy);
    }

    const hideFullscreen = empty && !this.fullscreen;
    let help = this.headingRow.querySelector<HTMLButtonElement>('[data-guide-open="chart"]');
    if (this.fullscreen) {
      if (!help) {
        help = document.createElement('button');
        help.type = 'button'; help.dataset.guideOpen = 'chart'; this.headingRow.append(help);
      }
      if (help.textContent !== t('帮助')) help.textContent = t('帮助');
    } else help?.remove();
    const fullscreenLabel = t(this.fullscreen ? '退出全屏' : '全屏显示');
    if (this.fullscreenButton.disabled !== hideFullscreen) this.fullscreenButton.disabled = hideFullscreen;
    if (this.fullscreenButton.hidden !== hideFullscreen) this.fullscreenButton.hidden = hideFullscreen;
    this.fullscreenButton.setAttribute('aria-pressed', String(this.fullscreen));
    if (this.fullscreenButton.getAttribute('aria-label') !== fullscreenLabel) {
      this.fullscreenButton.setAttribute('aria-label', fullscreenLabel);
    }
    this.fullscreenIconPath.setAttribute('d', this.fullscreen ? fullscreenCollapsePath : fullscreenExpandPath);
    this.headingRow.dataset.fullscreenTitle = this.svg.getAttribute('aria-label') ?? '';
  }
  private syncFullscreenLegend() {
    if (!this.fullscreen || !this.curves.length) {
      this.fullscreenLegend.replaceChildren();
      this.fullscreenLegend.hidden = true;
      return;
    }
    renderLegend(this.fullscreenLegend, this.curves);
    this.fullscreenLegend.hidden = false;
  }
  private syncFullscreenSize() {
    if (!this.fullscreen) return;
    this.placePoses();
    syncNavigationHeight();
    const rect = this.svg.getBoundingClientRect();
    if (!(rect.width > 0 && rect.height > 0)) return;
    const width = Math.max(760, Math.round(rect.width));
    const height = Math.max(260, Math.round(width * rect.height / rect.width));
    if (this.applyCanvasSize(width, height)) this.draw();
  }
  setZoomEnabled(enabled: boolean) {
    if (this.zoomEnabled === enabled) return;
    this.zoomEnabled = enabled;
    if (!enabled) this.cancelDrag();
    this.syncControls();
  }
  setFullscreen(active: boolean, restoreFocus = true) {
    if (this.fullscreen === active || (active && (!this.rawBounds || !this.svg.isConnected))) return;
    this.measure.fullscreen(this.headingRow,active);
    if (active) {
      if (activeFullscreen && activeFullscreen !== this) activeFullscreen.setFullscreen(false, false);
      savedFullscreenScrollY = window.scrollY;
      dismissFloatingDetails();
      this.fullscreen = true;
      activeFullscreen = this;
      this.frame.classList.add('is-fullscreen');
      document.documentElement.classList.add('chart-fullscreen');
      this.syncControls();
      this.syncFullscreenLegend();
      syncNavigationHeight();
      if (typeof ResizeObserver !== 'undefined') {
        this.fullscreenResize = new ResizeObserver(() => this.syncFullscreenSize());
        this.fullscreenResize.observe(this.svg);
        const nav = document.getElementById('analysisNavigation');
        if (nav) this.fullscreenResize.observe(nav);
      }
      this.syncFullscreenSize();
      return;
    }
    this.fullscreen = false;
    this.placePoses();
    if (activeFullscreen === this) activeFullscreen = undefined;
    this.fullscreenResize?.disconnect();
    this.fullscreenResize = undefined;
    this.frame.classList.remove('is-fullscreen');
    document.documentElement.classList.remove('chart-fullscreen');
    this.syncControls();
    this.syncFullscreenLegend();
    syncNavigationHeight();
    const size = this.heightFromContainer && this.svg.getClientRects().length
      ? this.normalSize() : [this.baseWidth, this.baseHeight] as const;
    if (this.applyCanvasSize(...size)) this.draw();
    const targetScrollY = savedFullscreenScrollY;
    window.scrollTo({ top: targetScrollY, behavior: 'instant' });
    requestAnimationFrame(() => {
      if (!activeFullscreen) {
        syncNavigationHeight();
        window.scrollTo({ top: targetScrollY, behavior: 'instant' });
      }
    });
    if (restoreFocus && this.fullscreenButton.isConnected && !this.fullscreenButton.disabled) {
      this.fullscreenButton.focus({ preventScroll: true });
    }
  }
  private bindViewport() {
    const svg=this.svg;
    svg.addEventListener('wheel', event => this.zoom(event), {passive:false});
    svg.addEventListener('pointerdown', event => {
      if (!this.zoomEnabled || !this.bounds || this.drag || !event.isPrimary || event.button !== 0) return;
      const start = this.position(event);
      this.suppressClick = false;
      this.drag = { start, pointerId: event.pointerId, clientX: event.clientX, clientY: event.clientY,
        region: this.zoomRegion(start.x, start.y, event.target), bounds: this.bounds, moved: false };
      svg.setPointerCapture(event.pointerId);
    });
    for (const event of ['pointerup', 'pointercancel', 'lostpointercapture'] as const) {
      svg.addEventListener(event, e => this.endDrag(e));
    }
    svg.addEventListener('pointermove', event => this.move(event));
    svg.addEventListener('click', event => {
      this.fitAt(event);
      const q=this.position(event);
      if (!this.bounds || !this.overPlot(q) || this.zoomEnabled && (this.suppressClick || this.pointerRegion(event)!=='plot')) return;
      const prior=this.lastReadout;
      this.readPointer(q, true);
      if (this.measure.active && this.lastReadout && this.lastReadout!==prior) this.measure.take(this.lastReadout);
    });
    svg.addEventListener('dblclick', event => this.fitAt(event));
    svg.addEventListener('keydown',event=>{
      if (event.key==='Enter' && this.measure.active && this.lastReadout) {
        event.preventDefault(); event.stopPropagation();
        this.measure.take(this.lastReadout);
      } else this.moveReadout(event);
    });
  }

  private readableCurves(): readonly Curve[] {
    return this.curves.length ? this.curves : this.reading.all ?? this.curves;
  }

  private selectReadout(node:ChartReadoutNode, explicit:boolean, x?:number) {
    this.lastReadout=node;
    const key=this.keyNodes.get(node.curve);
    this.drawReadingMarker();
    if(explicit)this.reading.onPick?.(node.curve,node.point);
    this.readout.select(node,explicit,keyNodeRole(node.point===key?.first,node.point===key?.zero),x);
  }
  /** Axis gesture tolerance must not exclude nodes on the prediction boundary. */
  private overPlot(q:{x:number;y:number}) {
    const {left,right,top,bottom}=this.plot;
    return q.x>=left-2 && q.x<=right+2 && q.y>=top-2 && q.y<=bottom+2;
  }
  private readPointer(q:{x:number;y:number},explicit:boolean) {
    const mark=this.curves.find(c=>c.mark==='bins' || c.mark==='cdf');
    if (mark && this.bounds && !(mark.mark==='bins' && mark.points.length===1 && mark.points[0].high===mark.points[0].low)) {
      const x=this.bounds.xmin+(q.x-this.plot.left)/this.plotWidth*(this.bounds.xmax-this.bounds.xmin);
      const density=this.curves.find(c=>c.mark==='density');
      const estimate=density && distributionPoint(density,x);
      const point=distributionPoint(mark,x);
      if (density && estimate && (!point || Math.abs(this.xy(estimate,this.plot).y-q.y)<Math.abs(this.xy(point,this.plot).y-q.y))) {
        this.selectReadout({curve:density,point:estimate},explicit,x);
        return;
      }
      if (point) this.selectReadout({curve:mark,point},explicit,x);
      return;
    }
    const hit=this.nearestNode(q);
    if (hit) this.selectReadout(hit,explicit);
  }
  private moveReadout(event:KeyboardEvent) {
    if (!this.bounds || event.altKey || event.ctrlKey || event.metaKey ||
        !['ArrowLeft','ArrowRight','ArrowUp','ArrowDown','Home','End'].includes(event.key)) return;
    event.preventDefault();
    event.stopPropagation();
    const visible=this.readableCurves();
    const current=this.lastReadout;
    const vertical=event.key==='ArrowUp'||event.key==='ArrowDown';
    const select=vertical ? visible[(visible.indexOf(current?.curve ?? visible[0])+
      (event.key==='ArrowUp'?-1:1)+visible.length)%visible.length] : current?.curve;
    if (!this.readoutNodes || vertical) {
      const nodes:ChartReadoutNode[]=[];
      for (const curve of visible) for (const point of curve.points) {
        if (!finite(point.x)||!finite(point.y)) continue;
        const p=this.plotPoint(point), b=this.bounds;
        if (p.x<b.xmin || p.x>b.xmax || p.y<b.ymin || p.y>b.ymax) continue;
        nodes.push({curve,point});
      }
      this.readoutNodes=nodes;
    }
    let nodes=this.readoutNodes.filter(n=>n.curve===select);
    if (!nodes.length) nodes=this.readoutNodes.filter(n=>n.curve===this.readoutNodes![0]?.curve);
    if (!nodes.length) return;
    let i=nodes.findIndex(n=>n.point===current?.point);
    if (vertical && current) {
      const time=sampleTime(current.point);
      let best=Infinity;
      nodes.forEach((n,k)=>{const d=Math.abs(sampleTime(n.point)-time);if (d<best) {best=d;i=k;}});
    } else if (event.key==='Home'||!current && event.key!=='End') i=0;
    else if (event.key==='End') i=nodes.length-1;
    else i+=event.key==='ArrowLeft'?-1:1;
    const node=nodes[Math.max(0,Math.min(nodes.length-1,i))];
    this.selectReadout(node,true);
  }
  private position(event: MouseEvent) {
    const transform = this.svg.getScreenCTM();
    if (transform) return new DOMPoint(event.clientX, event.clientY).matrixTransform(transform.inverse());
    const rect = this.svg.getBoundingClientRect();
    return { x: (event.clientX - rect.left) * this.width / rect.width, y: (event.clientY - rect.top) * this.height / rect.height };
  }
  private zoomRegion(x: number, y: number, target: EventTarget | null): ZoomRegion | undefined {
    const { plot } = this;
    if (!(x >= 0 && x <= this.width && y >= 0 && y <= this.height)) return;
    const onX = x >= plot.left - axisTolerance && x <= plot.right + axisTolerance && y >= plot.bottom - axisTolerance;
    const onY = x <= plot.left + axisTolerance && y >= plot.top - axisTolerance && y <= plot.bottom + axisTolerance;
    if (onX && onY) {
      return Math.abs(y - plot.bottom) <= Math.abs(x - plot.left) ? 'x' : 'y';
    }
    const axis = target instanceof Element ? target.closest('[data-zoom-axis]')?.getAttribute('data-zoom-axis') : undefined;
    if (axis === 'x' || axis === 'y') return axis;
    if (onX) return 'x';
    if (onY) return 'y';
    if (x >= plot.left && x <= plot.right && y >= plot.top && y <= plot.bottom) return 'plot';
  }
  private pointerRegion(event: MouseEvent) {
    const point = this.position(event);
    // Capture routes the release and click to the SVG, even over a tick label or outside the chart.
    const target = event.target === this.svg ? document.elementFromPoint(event.clientX, event.clientY) : event.target;
    if (target instanceof Element && this.svg.contains(target)) return this.zoomRegion(point.x, point.y, target);
  }
  private endDrag(event: PointerEvent) {
    const drag = this.drag;
    if (!drag || event.pointerId !== drag.pointerId) return;
    this.drag = undefined;
    this.suppressClick = event.type !== 'pointerup' || drag.moved ||
      Math.hypot(event.clientX - drag.clientX, event.clientY - drag.clientY) >= dragThresholdPx ||
      this.pointerRegion(event) !== drag.region;
  }
  private fitAt(event: MouseEvent) {
    if (!this.zoomEnabled || !this.bounds || this.suppressClick || event.button !== 0) return;
    const region = this.pointerRegion(event);
    if (event.type === 'click' && (region === 'x' || region === 'y')) this.fit(region);
    if (event.type === 'dblclick' && region === 'plot') this.fit();
  }
  private zoom(event: WheelEvent) {
    if (!this.zoomEnabled) return;
    const { plot, plotWidth, plotHeight } = this;
    const bounds = this.bounds;
    if (!bounds || !Number.isFinite(event.deltaY) || event.deltaY === 0) return;
    const point = this.position(event);
    const region = this.zoomRegion(point.x, point.y, event.target);
    if (!region) return;
    event.preventDefault();
    const factor = Math.exp(Math.max(-.6, Math.min(.6, event.deltaY * .001)));
    const next = { ...bounds };
    if ((this.planeOrientation==='x-up-y-left') || region !== 'y') {
      [next.xmin, next.xmax] = zoomInterval(bounds.xmin, bounds.xmax, (point.x - plot.left) / plotWidth, factor);
    }
    if ((this.planeOrientation==='x-up-y-left') || region !== 'x') {
      [next.ymin, next.ymax] = zoomInterval(bounds.ymin, bounds.ymax, (plot.bottom - point.y) / plotHeight, factor);
    }
    this.bounds = next;
    this.draw();
    if (region!=='y') this.onHorizontalChange?.(this);
  }
  set(curves: Curve[], labels: [string, string], planar = false, reset = true, xRange?: [number, number],
    vehicleAxes = false, viewportPoints?: readonly PlanarPoint[]) {
    if (this.fullscreen && !this.svg.isConnected) this.setFullscreen(false, false);
    this.viewCache.clear();
    this.measure.bind(this.reading,planar,curves,labels.join('|'));
    this.curves = curves; this.xLabel = labels[0]; this.yLabel = labels[1];
    this.readoutNodes = undefined;
    this.planar = planar; this.xRange = xRange;
    this.vehicleAxes = vehicleAxes;
    this.ordered.clear();
    this.keyNodes.clear();
    let xmin = Infinity, xmax = -Infinity, ymin = Infinity, ymax = -Infinity;
    for (const curve of this.readableCurves()) {
      let ordered = !planar && curve.points.length > markerPointLimit, previousX = -Infinity;
      for (const point of curve.points) {
        if (!Number.isFinite(point.x) || point.x < previousX) ordered = false;
        previousX = point.x;
        if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) continue;
        const p = this.plotPoint(point);
        xmin = Math.min(xmin, point.low ?? p.x); xmax = Math.max(xmax, point.high ?? p.x);
        ymin = Math.min(ymin, p.y); ymax = Math.max(ymax, p.y);
      }
      if (ordered) this.ordered.add(curve);
      const key = selectCurveKeyNodes(curve.points);
      if (key.nodes.length && curve.mark!=='polygon' && curve.mark!=='path') this.keyNodes.set(curve, key);
    }
    if (planar && this.poses && finite(xmin)) {
      for (const p of positionedPoses(this.poses)) {
        xmin = Math.min(xmin, p.x); xmax = Math.max(xmax, p.x);
        ymin = Math.min(ymin, p.y); ymax = Math.max(ymax, p.y);
      }
    }
    const resizeCanvas = this.baseWidth !== 1200 || this.heightFromContainer;
    if ((this.ordered.size || resizeCanvas || (planar && this.poses)) && typeof ResizeObserver !== 'undefined') {
      this.resize ??= new ResizeObserver(() => {
        if (!this.svg.getClientRects().length) return;
        if (resizeCanvas && !this.fullscreen && this.applyCanvasSize(...this.normalSize())) {
          this.draw();
          return;
        }
        if ((this.ordered.size || (this.planar && this.poses)) && this.columns() !== this.drawnColumns) this.draw();
      });
      this.resize.observe(this.svg);
    } else this.resize?.disconnect();
    const viewport = viewportPoints && pointBounds(viewportPoints, this.planeOrientation);
    this.rawBounds = viewport ?? (xmin === Infinity ? undefined : { xmin, xmax, ymin, ymax });
    this.lastReadout = this.readout.bind(curves,labels,planar,this.reading);
    this.svg.setAttribute('tabindex', this.rawBounds ? '0' : '-1');
    this.syncControls();
    this.syncFullscreenLegend();
    if (this.drag && (reset || xmin === Infinity)) this.cancelDrag();
    if (!this.rawBounds) { this.bounds = this.fitBounds = undefined; this.draw(); return; }
    this.fitBounds = viewport && viewport.xmax > viewport.xmin && viewport.ymax > viewport.ymin
      ? viewport : this.computeFitBounds(this.rawBounds);
    if (reset || !this.bounds) this.bounds = { ...this.fitBounds };
    this.draw();
  }
  focusPoints(points: readonly {x:number; y:number}[]) {
    const bounds=pointBounds(points,this.planeOrientation);
    if (!bounds) return;
    this.bounds=this.computeFitBounds(bounds);
    this.draw();
  }
  expandToPoints(points: readonly PlanarPoint[]) {
    const fit = this.fitBounds;
    const extra = pointBounds(points, this.planeOrientation);
    if (!fit || !extra) return;
    this.cancelDrag();
    this.bounds = {
      xmin: Math.min(fit.xmin, extra.xmin), xmax: Math.max(fit.xmax, extra.xmax),
      ymin: Math.min(fit.ymin, extra.ymin), ymax: Math.max(fit.ymax, extra.ymax),
    };
    this.draw();
  }
  fit(axis: FitAxis = 'both') {
    const current = this.bounds, fit = this.fitBounds;
    if (!current || !fit) return;
    if ((this.planeOrientation==='x-up-y-left') && axis!=='both') {
      const other=axis==='x'?(current.ymax+current.ymin)/2:(current.xmax+current.xmin)/2;
      const span=axis==='x'?(fit.ymax-fit.ymin)/2:(fit.xmax-fit.xmin)/2;
      this.bounds=axis==='x'?{...fit,ymin:other-span,ymax:other+span}:{...fit,xmin:other-span,xmax:other+span};
    } else if (axis === 'x') this.bounds = { ...current, xmin: fit.xmin, xmax: fit.xmax };
    else if (axis === 'y') this.bounds = { ...current, ymin: fit.ymin, ymax: fit.ymax };
    else this.bounds = { ...fit };
    this.draw();
    if (axis!=='y') this.onHorizontalChange?.(this);
  }
  private plotPoint(p: PlanarPoint) { return planarPlotPoint(p,this.planeOrientation); }
  private xy(point: { x: number; y: number }, plot = this.plot) {
    const plotWidth = plot.right - plot.left, plotHeight = plot.bottom - plot.top;
    const p = this.plotPoint(point), b = this.bounds!;
    return { x: plot.left + (p.x - b.xmin) / (b.xmax - b.xmin) * plotWidth, y: plot.bottom - (p.y - b.ymin) / (b.ymax - b.ymin) * plotHeight };
  }
  setCursor(time?: number) {
    this.cursor = time;
    this.drawCursor(this.svg);
  }
  private drawReadingMarker() {
    this.svg.querySelector('[data-hit-marker]')?.remove();
    this.svg.querySelectorAll('[data-probe]').forEach(node=>node.remove());
    if (this.bounds && this.measure.active) {
      for (const [i, sample] of this.measure.markers.entries()) {
        if (!sample) continue;
        const {x,y}=this.xy(sample.point,this.plot);
        if (x<this.plot.left || x>this.plot.right || y<this.plot.top || y>this.plot.bottom) continue;
        const tag=element('g',{'data-probe':i,transform:'translate('+x+' '+y+')','pointer-events':'none'});
        tag.append(element('circle',{r:6,fill:'var(--blue)'}),element('text',{x:9,y:-7,fill:ink,'font-size':17,'font-weight':700},i===0?'A':'B'));
        this.svg.append(tag);
      }
    }
    const hit=this.lastReadout;
    if (!hit || !this.bounds || !this.curves.includes(hit.curve)) return;
    const {x,y}=this.xy(hit.point,this.plot);
    if (x<this.plot.left || x>this.plot.right || y<this.plot.top || y>this.plot.bottom) return;
    const ring=element('circle',{'data-hit-marker':'',cx:x,cy:y,r:7,fill:'none',stroke:ink,
      'stroke-width':1.6,'vector-effect':'non-scaling-stroke','pointer-events':'none'});
    this.svg.append(ring);
  }
  private drawCursor(target: SVGSVGElement, plot = this.plot) {
    target.querySelector('[data-time-cursor]')?.remove();
    if (!finite(this.cursor) || !this.bounds || this.cursor < this.bounds.xmin || this.cursor > this.bounds.xmax) return;
    const x = this.xy({x:this.cursor, y:0},plot).x;
    target.append(element('line', {'data-time-cursor':'', x1:x, x2:x, y1:plot.top, y2:plot.bottom,
      stroke:muted, 'stroke-dasharray':'3 4', 'pointer-events':'none'}));
  }
  private move(event: PointerEvent) {
    const { plotWidth, plotHeight } = this;
    if (!this.bounds) return; const q = this.position(event);
    const drag = this.drag;
    if (drag) {
      if (drag.pointerId !== event.pointerId || (!drag.moved &&
          Math.hypot(event.clientX - drag.clientX, event.clientY - drag.clientY) < dragThresholdPx)) return;
      drag.moved = true;
      const b = drag.bounds;
      const dx = (q.x - drag.start.x) / plotWidth * (b.xmax - b.xmin);
      const dy = (q.y - drag.start.y) / plotHeight * (b.ymax - b.ymin);
      this.bounds = { xmin: b.xmin - dx, xmax: b.xmax - dx, ymin: b.ymin + dy, ymax: b.ymax + dy };
      this.draw();
      if (drag.region!=='y') this.onHorizontalChange?.(this);
      return;
    }
    if (event.pointerType!=='touch' && this.overPlot(q)) this.readPointer(q,false);
  }
  private nearestNode(q: {x: number; y: number}): ChartReadoutNode | undefined {
    if (!this.hoverIndex) {
      const samples: HoverSample[] = [];
      for (const curve of this.readableCurves()) for (const point of curve.points) {
        if (Number.isFinite(point.x + point.y)) {
          const position = this.xy(point);
          samples.push({curve,point,...position,order:samples.length});
        }
      }
      this.hoverIndex = quadtree<HoverSample>().x(p=>p.x).y(p=>p.y).addAll(samples);
    }
    let best: (ChartReadoutNode & {distance: number; order: number}) | undefined;
    // Coincident samples are linked leaves. Reproduce source order on exact distance ties.
    this.hoverIndex.visit((node,x0,y0,x1,y1) => {
      const radius = best ? Math.sqrt(best.distance) : 50;
      if (x0 > q.x+radius || x1 < q.x-radius || y0 > q.y+radius || y1 < q.y-radius) return true;
      if (!node.length) {
        for (let leaf: typeof node | undefined = node; leaf; leaf = leaf.next) {
          const p = leaf.data, distance = (p.x-q.x)**2 + (p.y-q.y)**2;
          if (distance < 2500 && (!best || distance < best.distance || distance === best.distance && p.order < best.order)) {
            best = {curve:p.curve,point:p.point,distance,order:p.order};
          }
        }
      }
      return false;
    });
    return best;
  }
  private columns() {
    return Math.max(1, Math.round(this.plotWidth * (this.svg.getScreenCTM()?.a || 1)));
  }
  private draw(target = this.svg, full = false, width = this.width, height = this.height, targetPlot?: PlotRect): Promise<void> {
    const version = full ? this.revision : ++this.revision;
    if (!full && this.options.lazy && !this.inView && !this.fullscreen && this.bounds && this.visibility) {
      target.replaceChildren();
      plotState(this.svg,'ready');
      return Promise.resolve();
    }
    if (!full) {
      this.hoverIndex = undefined;
      this.readoutNodes = undefined;
      const before = this.plot;
      this.layoutPlot();
      if (before.left !== this.plot.left || before.right !== this.plot.right ||
          before.top !== this.plot.top || before.bottom !== this.plot.bottom) this.previousPlot = undefined;
    }
    const plot = targetPlot ?? this.plot;
    const plotWidth = plot.right - plot.left, plotHeight = plot.bottom - plot.top;
    const middle = plot.top + plotHeight / 2;
    const columns = !full && this.ordered.size ? this.columns() : 0;
    if (!full) this.drawnColumns = this.planar && this.poses ? this.columns() : columns;
    target.replaceChildren();
    if (!this.bounds) {
      target.append(element('rect',{width,height,fill:paper}));
      target.append(element('text', { x: width / 2, y: middle, 'text-anchor': 'middle', fill: muted, 'font-size': 17 },
        t('所选周期没有可显示的序列，或曲线已关闭')));
      if (!full) { this.previousPlot = undefined; this.releaseSurface?.(); this.releaseSurface = undefined; plotState(this.svg,'ready'); }
      return Promise.resolve();
    }
    const b = this.bounds, clipId = target.id + '-clip', clipPadding = this.keyNodes.size ? 8 : 5;
    const compact = this.baseWidth !== 1200 && width < 680;
    const format = (v: number, range: number) => compact && v !== 0 && (range < .0001 || Math.abs(v) >= 1e5)
      ? v.toExponential(1) : v.toFixed(range < .1 ? 4 : range < 10 ? 2 : 1);
    const ticks = this.baseWidth !== 1200 && width < 560 ? 4 : 6;
    const axesKey=JSON.stringify([width,height,plot.left,plot.top,plotWidth,plotHeight,clipPadding,this.xLabel,this.yLabel]);
    let axes = full ? undefined : this.axes;
    if (!axes || axes.key!==axesKey) {
      const layer=element('g',{}),defs=element('defs',{}),clip=element('clipPath',{id:clipId});
      clip.append(element('rect',{x:plot.left-clipPadding,y:plot.top-clipPadding,width:plotWidth+2*clipPadding,height:plotHeight+2*clipPadding}));
      defs.append(clip); layer.append(element('rect',{width,height,fill:paper}),defs);
      axes={key:axesKey,layer,x:[],y:[]};
      for (let i=0;i<=ticks;i++) {
        const x=plot.left+i/ticks*plotWidth,y=plot.bottom-i/ticks*plotHeight;
        const xt=element('text',{x,y:plot.bottom+26,'data-zoom-axis':'x','text-anchor':'middle',fill:muted,'font-size':13});
        const yt=element('text',{x:plot.left-13,y:y+4,'data-zoom-axis':'y','text-anchor':'end',fill:muted,'font-size':13});
        axes.x.push(xt); axes.y.push(yt);
        layer.append(element('line',{x1:x,x2:x,y1:plot.top,y2:plot.bottom,stroke:grid}),
          element('line',{x1:plot.left,x2:plot.right,y1:y,y2:y,stroke:grid}),xt,yt);
      }
      const metricViewport = this.planar && this.planeOrientation === 'x-up-y-left';
      const yTitleX = metricViewport ? plot.left - 78 : compact ? 12 : 22;
      const xTitleY = metricViewport ? plot.bottom + 49 : height - 9;
      layer.append(element('text',{x:plot.left+plotWidth/2,y:xTitleY,'data-zoom-axis':'x','text-anchor':'middle',fill:ink,'font-size':14},this.xLabel),
        element('text',{x:yTitleX,y:middle,transform:`rotate(-90 ${yTitleX} ${middle})`,'data-zoom-axis':'y','text-anchor':'middle',fill:ink,'font-size':14},this.yLabel));
      if (!full) this.axes=axes;
    }
    for (let i=0;i<=ticks;i++) {
      const x=b.xmin+i/ticks*(b.xmax-b.xmin),y=b.ymin+i/ticks*(b.ymax-b.ymin);
      axes.x[i]!.textContent=format(this.planeOrientation==='x-up-y-left' ? -x : x,b.xmax-b.xmin);
      axes.y[i]!.textContent=format(y,b.ymax-b.ymin);
    }
    target.append(axes.layer);
    const holder = element('g', {'clip-path':'url(#'+clipId+')'});
    target.append(holder);
    if (!full && this.previousPlot) holder.append(this.previousPlot);
    const palette = getComputedStyle(this.svg);
    const colors=this.curves.map(curve=>curve.color.startsWith('var(') ? palette.getPropertyValue(curve.color.slice(4,-1)).trim() : curve.color);
    const curves=this.curves;
    for (const curve of curves) {
      const group = element('g', {'data-series':curve.id,'data-mark-kind':'nodes','clip-path':'url(#'+clipId+')'});
      const key = this.keyNodes.get(curve);
      const nodes = curve.mark && curve.points.length > 1 ? [] : curve.points.length <= markerPointLimit ? curve.points : key?.nodes ?? [];
      const radius = curve.points.length > 40 ? 2 : 3.2;
      for (const p of nodes) {
        if (!Number.isFinite(p.x + p.y)) continue;
        const q = this.xy(p,plot), attrs = { fill: paper, stroke: curve.color, 'stroke-width': 1.4 };
        const isFirst = p === key?.first, isZero = p === key?.zero;
        const start = isFirst || isZero, scale = start ? predictionStartScale : 1;
        const halfDiagonal = 4 * scale;
        const marker = p.quality === 'estimated' && curve.estimateMarkers!==false ? element('path', { ...attrs, 'data-node': 'xy',
          d: `M${q.x},${q.y - halfDiagonal}l${halfDiagonal},${halfDiagonal} ${-halfDiagonal},${halfDiagonal} ${-halfDiagonal},${-halfDiagonal}Z` })
          : element('circle', { ...attrs, cx: q.x, cy: q.y, r: radius * scale });
        if (start) marker.setAttribute('data-prediction-start', '');
        if (isFirst) marker.setAttribute('data-first-point', '');
        if (isZero) marker.setAttribute('data-zero-time', '');
        if (p.quality) marker.setAttribute('data-quality', p.quality);
        const title = [keyNodeRole(isFirst, isZero), full ? p.source : undefined].filter(Boolean).join(' · ');
        if (title) marker.append(element('title', {}, title));
        group.append(marker);
      }
      target.append(group);
    }
    if (this.planar && this.poses) {
      const overlay = element('g', {'data-vehicle-overlay':'', 'clip-path':'url(#'+clipId+')', 'pointer-events':'none'});
      const scale = full ? 1 : 1 / (this.svg.getScreenCTM()?.a || 1);
      drawVehicles(overlay, this.poses, p => this.xy(p, plot), scale,
        plotWidth / (b.xmax - b.xmin), plotHeight / (b.ymax - b.ymin));
      target.append(overlay);
    }
    this.drawCursor(target,plot);
    if (!full) this.drawReadingMarker();
    const valid = () => full || version === this.revision;
    const viewKey=full || !columns ? '' : JSON.stringify([columns,plotWidth,plotHeight,b.xmin,b.xmax,b.ymin,b.ymax,colors]);
    const saved = viewKey && this.viewCache.get(viewKey);
    if (saved) {
      holder.replaceChildren(saved); this.previousPlot=saved; plotState(this.svg,'ready');
      return Promise.resolve();
    }
    if (!full) plotState(this.svg,'loading');
    const render = async () => {
      const points = await displayPoints(curves,this.ordered,b.xmin,b.xmax,columns);
      const series: PlotSeries[] = curves.map((curve,i)=>({curve,color:colors[i]!,
        points:this.planeOrientation==='standard' ? points[i]! : points[i]!.map(point=>({...point,...this.plotPoint(point)}))}));
      if (!valid()) return;
      const {renderPlot,releasePlot} = await loadFeature<typeof import('./plot-surface')>('plot');
      if (!valid()) return;
      if (!full) this.releaseSurface = () => releasePlot(this.svg);
      const image = await renderPlot(series,b,plotWidth,plotHeight,full ? undefined : this.svg);
      if (!valid() || !image) return;
      image.setAttribute('x',String(plot.left)); image.setAttribute('y',String(plot.top));
      holder.replaceChildren(image);
      if (viewKey) {
        if (this.viewCache.size >= 3) this.viewCache.delete(this.viewCache.keys().next().value!);
        this.viewCache.set(viewKey,image);
      }
      if (!full) { this.previousPlot = image; plotState(this.svg,'ready'); }
    };
    if (full) return render();
    return render().catch(error => {if (valid()) { this.readout.fail(error); plotState(this.svg,'failed'); }});
  }
  export(title: string) {
    return exportChartReport({title,rows:[{figures:[{chart:this,title:''}]}]});
  }

  snapshotPlot(width: number, height: number) {
    let plot = {left:100, right:width-40, top:28, bottom:height-62};
    if (this.planar && !this.vehicleAxes) {
      // Preserve the screen viewport and its physical aspect ratio in a differently sized export.
      plot = inscribePlot(plot, this.plotWidth, this.plotHeight);
    }
    const styles = getComputedStyle(this.svg);
    const colors = new Map([paper,ink,muted,grid,'var(--series-measured)','var(--heading-integrated-body)',...this.curves.map(c=>c.color)].filter(c=>c.startsWith('var('))
      .map(c=>[c,styles.getPropertyValue(c.slice(4,-1)).trim()]));
    const legend = this.curves.map(({id,label,color,dash,provenance}) => ({id,label,color:colors.get(color)??color,dash,provenance}));
    const svg = element('svg',{id:this.svg.id,width,height,viewBox:'0 0 '+width+' '+height,
      'aria-label':this.svg.getAttribute('aria-label')??''}) as SVGSVGElement;
    const drawn = this.draw(svg,true,width,height,plot).then(()=>{
      for (const node of svg.querySelectorAll('[fill],[stroke]')) {
        for (const attr of ['fill','stroke']) {
          const color = colors.get(node.getAttribute(attr)??'');
          if (color) node.setAttribute(attr,color);
        }
      }
      return svg;
    });
    return {plot:drawn,legend,poses:this.poses};
  }

  async exportImage(title: string): Promise<string> {
    const curves = this.curves.slice();
    const width = this.width, canvasHeight = this.height;
    const svg = this.svg.cloneNode(false) as SVGSVGElement;
    svg.removeAttribute('data-zoom-enabled');
    svg.removeAttribute('data-plot-state');
    await this.draw(svg, true);
    const left=width<680 ? 16 : 100;
    const lines=wrappedTitle(title,width-left-12);
    const extra=(lines.length-1)*19, height = canvasHeight + 45 + extra + curves.length * 23;
    svg.setAttribute('xmlns', NS); svg.setAttribute('viewBox', `0 0 ${width} ${height}`); svg.setAttribute('style', 'font-family:system-ui,sans-serif');
    svg.prepend(element('rect', { width, height, fill: paper }));
    lines.forEach((line,i)=>svg.append(element('text', {x:left,y:canvasHeight+28+19*i,fill:ink,'font-size':15},line)));
    curves.forEach((curve, index) => {
      const y = canvasHeight + 46 + extra + index * 23;
      svg.append(element('line', { x1: left, x2: left+30, y1: y, y2: y, stroke: curve.color, 'stroke-width': 3, 'stroke-dasharray': curve.dash ?? '' }),
        element('text', { x: left+43, y: y + 5, fill: ink, 'font-size': 13 }, curve.label));
    });
    const style = getComputedStyle(this.svg);
    for (const node of svg.querySelectorAll('[fill], [stroke]')) {
      for (const name of ['fill', 'stroke']) {
        const value = node.getAttribute(name);
        if (value?.startsWith('var(')) node.setAttribute(name, style.getPropertyValue(value.slice(4, -1)).trim());
      }
    }
    return new XMLSerializer().serializeToString(svg);
  }
}
