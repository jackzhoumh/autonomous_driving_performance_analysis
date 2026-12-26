import {t} from '../base/i18n/i18n';
import {finite, lowerBound, clockPrecision} from '../base/util';
import type {ChartReadoutNode, Curve, CurvePoint} from './chart';

export type Fields = (name:string, value:unknown, unit?:string) => void;
export interface ReadingOptions {
  /** Change the context when the backing query or selected cycle changes. */
  context?: unknown;
  clock?: 'record'|'prediction'|'absolute'|'solve'|'frequency'|'iteration'|'geometry'|'distribution';
  unit?: string;
  /** All sources in selector order, including those hidden on the plot. */
  all?: Curve[];
  prompt?: string;
  onPick?: (curve:Curve,point:CurvePoint)=>void;
  summary?: (time:number, add:Fields)=>void;
}
const populated = (point?:CurvePoint) => !!point && finite(point.x) && finite(point.y);
export const sampleTime = (p:CurvePoint) => p.t ?? p.x;
const seconds = (n:number)=>n.toFixed(9);
const quality = {recorded:'录包',reconstructed:'重建',estimated:'估算',unavailable:'不可用'};
const hosts = new WeakMap<Element, ChartReadout>();
const markerOwner = new WeakMap<Element, ChartReadout>();

function element<K extends keyof HTMLElementTagNameMap>(tag:K, parent:HTMLElement, name?:string) {
  const child=document.createElement(tag);
  if (name) child.className=name;
  parent.append(child);
  return child;
}
function fields(list:HTMLElement):Fields {
  return (label,value,unit='')=>{
    if (value==null || value==='' || typeof value==='number' && !finite(value)) return;
    element('dt',list).textContent=label;
    element('dd',list).textContent=String(value)+(unit?' '+unit:'');
  };
}

export function nearestReading(points:CurvePoint[], time:number, preferred?:CurvePoint):CurvePoint|undefined {
  const i=lowerBound(points,time,sampleTime);
  const a=points[i-1], b=points[i];
  if (b && sampleTime(b)===time) {
    let match=b;
    for (let j=i; j<points.length && sampleTime(points[j])===time; ++j) {
      const p=points[j];
      if (preferred && (p===preferred || p.rowId!=null && p.rowId===preferred.rowId)) return p;
      if (!populated(match) && populated(p)) match=p;
    }
    return match;
  }
  if (!populated(a) || !populated(b) || b.breakBefore) return;
  return Math.round((time-sampleTime(a))*1e9)<=Math.round((sampleTime(b)-time)*1e9) ? a : b;
}

/** Full readouts visit every series. Avoid a linear scan of each long time series. */
function sourceIndex(curve:Curve, point:CurvePoint) {
  if (point.index!==undefined) return point.index;
  const points=curve.points;
  const i=lowerBound(points,sampleTime(point),sampleTime);
  return points[i]===point ? i : points.indexOf(point);
}

/** Histogram bins are left closed. The last one includes its upper bound. */
export function distributionPoint(curve:Curve,x:number):CurvePoint|undefined {
  const points=curve.points;
  if (curve.mark==='bins') return points.find((p,i)=>p.low!==undefined && p.high!==undefined &&
    x>=p.low && (x<p.high || i===points.length-1 && x<=p.high));
  let i=lowerBound(points,x,p=>p.x);
  if (curve.mark==='cdf') {
    while (i<points.length && points[i].x<=x) ++i;
    const count=points[i-1]?.count ?? 0;
    return {x,y:100*count/(curve.total || 1),count};
  }
  const a=points[i-1],b=points[i];
  if (b?.x===x) return b;
  if (a && b && b.x>a.x) return {x,y:a.y+(b.y-a.y)*(x-a.x)/(b.x-a.x)};
}

interface Reading {
  details:HTMLDetailsElement; title:HTMLElement; output:HTMLElement; timing:HTMLElement;
  data:HTMLElement;
}
interface Cursor {time:number; curveId?:string; point?:CurvePoint; base?:number; role?:string}

/** A page shares one hit marker. Each chart owns its panel and manual folds. */
export class ChartReadout {
  private readonly head:HTMLElement;
  private readonly toggle:HTMLButtonElement;
  private readonly caption:HTMLElement;
  private readonly content:HTMLElement;
  private readonly summary:HTMLElement;
  private readonly cards:HTMLElement;
  private readonly readings=new Map<string,Reading>();
  private curves:Curve[]=[];
  private shown=new Set<string>();
  private options:ReadingOptions={};
  private cursor?:Cursor;
  private lastCurve?:string;
  private expanded=false;
  private manualSmall=false;
  private planar=false;
  private version=0;
  private axes:string[]=[];

  constructor(private host:HTMLElement, private svg:SVGSVGElement, private layoutChanged?: () => void) {
    hosts.set(host,this);
    host.classList.add('chart-readout');
    host.dataset.chartReadout='';
    host.setAttribute('role','region');
    host.replaceChildren();
    this.head=element('div',host,'reading-header');
    this.caption=element('span',this.head,'reading-caption');
    this.toggle=element('button',this.head,'reading-toggle');
    this.toggle.type='button';
    this.toggle.dataset.help='chart-readout';
    this.toggle.onclick=()=>{
      if (this.expanded) {
        this.manualSmall=true;
        this.show(false);
      } else {
        this.manualSmall=false;
        this.activate();
        if (!this.cursor) {
          const curve=this.curves.find(c=>this.shown.has(c.id) && c.points.some(populated)) ??
            this.curves.find(c=>c.points.some(populated));
          const point=curve?.points.find(populated);
          if (curve && point) {
            this.lastCurve=curve.id;
            this.cursor={time:sampleTime(point),point,curveId:curve.id,base:curve.base};
          }
        } else if (!this.cursor.curveId) {
          const curve=this.curves.find(c=>c.id===this.lastCurve) ??
            this.curves.find(c=>this.shown.has(c.id) && populated(this.at(c)));
          if (curve) {
            const point=this.at(curve);
            this.cursor={time:this.cursor.time,point,curveId:curve.id,base:curve.base};
            this.lastCurve=curve.id;
          }
        }
        this.refresh();
        this.sync();
      }
    };
    this.content=element('div',host,'reading-content');
    this.content.setAttribute('id',svg.id+'-readings');
    this.toggle.setAttribute('aria-controls',this.content.id);
    this.summary=element('dl',this.content,'pose-readout-summary');
    this.cards=element('div',this.content,'pose-readout-sources');
    this.show(false);
  }
  private page() { return this.host.closest('.page') ?? this.host.ownerDocument.body; }
  private show(value:boolean) {
    this.expanded=value;
    if (!value) ++this.version;
    this.content.hidden=!value;
    this.host.dataset.expanded=String(value);
    this.layoutChanged?.();
    this.toggle.setAttribute('aria-expanded',String(value));
    this.toggle.setAttribute('aria-label',t(value?'收起节点读数':'展开节点读数'));
    this.toggle.textContent=value?'▴ '+t('收起'):'▾ '+t('展开');
    if (value) this.host.tabIndex=0;
    else {
      this.host.removeAttribute('tabindex');
      this.host.scrollTop=0;
    }
  }
  private activate() {
    const page=this.page(), previous=markerOwner.get(page);
    if (previous!==this) {
      previous?.mark(false);
      markerOwner.set(page,this);
      this.mark(true);
    }
    if (!this.expanded && !this.manualSmall) this.show(true);
  }
  private mark(on:boolean) {
    this.host.parentElement?.toggleAttribute('data-reading-active',on);
  }
  private sync() {
    if (!this.cursor || !['record','prediction','solve'].includes(this.options.clock ?? '')) return;
    for (const host of this.page().querySelectorAll<HTMLElement>('[data-chart-readout]')) {
      const other=hosts.get(host);
      if (!other || other===this || other.options.clock!==this.options.clock ||
          other.options.context!==this.options.context || host.closest('[hidden]')) continue;
      other.cursor={time:this.cursor.time,point:this.cursor.point};
      other.refresh();
    }
  }
  bind(visible:Curve[], axes:string[], planar:boolean, options:ReadingOptions) {
    if (this.options.context!==options.context || !visible.length && !options.all?.length) {
      if (markerOwner.get(this.page())===this) markerOwner.delete(this.page());
      this.manualSmall=false;
      this.mark(false);
      this.expanded=false;
      this.cursor=undefined;
      this.lastCurve=undefined;
      this.cards.replaceChildren();
      this.readings.clear();
      delete this.host.dataset.poseReadingTime;
      delete this.host.dataset.readingTime;
    } else if (this.cursor) {
      // Re-resolve the node in the new coordinate frame without retaining old sample objects.
      const hit=options.all?.find(c=>c.id===this.cursor!.curveId) ?? visible.find(c=>c.id===this.cursor!.curveId);
      if (hit && this.cursor.curveId && (hit.mark==='path' || hit.mark==='polygon')) {
        const old=this.cursor.point;
        this.cursor.point=hit.points.find(p=>p.note===old?.note && p.index===old?.index && p.rowId===old?.rowId);
      } else if (hit && this.cursor.curveId && !hit.mark) {
        this.cursor.point=nearestReading(hit.points,this.cursor.time,this.cursor.point);
      }
    }
    this.host.setAttribute('aria-label',t('节点读数 · {0}',this.svg.getAttribute('aria-label') || axes[1]));
    this.options=options;
    this.axes=axes;
    this.planar=planar;
    this.curves=options.all ?? visible;
    this.shown=new Set(visible.map(c=>c.id));
    const ids=new Set(this.curves.map(c=>c.id));
    for (const [id,r] of this.readings) {
      if (!ids.has(id)) { r.details.remove(); this.readings.delete(id); }
    }
    this.show(this.expanded);
    this.refresh();
    const curve=visible.find(c=>c.id===this.cursor?.curveId);
    const point=this.cursor?.point;
    if (curve && point && populated(point)) return {curve,point};
  }
  fail(reason:unknown) {
    this.show(false);
    this.caption.textContent=String(reason);
  }
  select(node:ChartReadoutNode, explicit:boolean, role:string, x?:number) {
    if (!explicit && this.cursor?.point===node.point && this.cursor?.curveId===node.curve.id &&
        markerOwner.get(this.page())===this && (x===undefined || x===this.cursor.time)) return;
    this.caption.setAttribute('aria-live',explicit?'polite':'off');
    this.lastCurve=node.curve.id;
    this.cursor={curveId:node.curve.id,point:node.point,time:x ?? sampleTime(node.point),base:node.curve.base,role};
    if (explicit) this.manualSmall=false;
    this.activate();
    this.refresh();
    this.host.dispatchEvent(new Event('chart-reading',{bubbles:true}));
    this.sync();
  }
  private at(curve:Curve):CurvePoint|undefined {
    const hit=this.cursor!;
    if (curve.id===hit.curveId && hit.point) return hit.point;
    if (this.options.clock==='geometry') return;
    if (this.options.clock==='distribution') return distributionPoint(curve,hit.time);
    let time=hit.time;
    if (this.options.clock==='absolute') {
      if (!finite(curve.base) || !finite(hit.base)) return;
      time+=hit.base-curve.base;
      const epsilon = clockPrecision(hit.base,curve.base);
      const i=lowerBound(curve.points,time,sampleTime);
      const knot=[curve.points[i],curve.points[i-1]].find(p=>p && Math.abs(sampleTime(p)-time)<=epsilon);
      if (knot) time=sampleTime(knot);
    }
    return nearestReading(curve.points,time,hit.point);
  }
  private value(curve:Curve, point?:CurvePoint) {
    if (!point && this.options.clock==='geometry') return t('未选取该图层的节点');
    if (!point || !populated(point)) return curve.emptyLabel || t('缺测');
    if (this.planar) return 'x='+point.x.toFixed(6)+' m · y='+point.y.toFixed(6)+' m';
    return point.y.toFixed(6)+' '+(curve.unit ?? this.options.unit ?? '');
  }
  private createCard(curve:Curve):Reading {
    const details=element('details',this.cards,'pose-readout-source');
    details.open=true;
    details.dataset.readingCurve=curve.id;
    if (curve.pose) {
      details.dataset.poseReadingSource=curve.pose.source;
      details.dataset.poseReadingChannel=curve.pose.channel;
    }
    const head=element('summary',details);
    head.dataset.help=curve.pose?'pose-time-readout':'chart-readout';
    const title=element('strong',head),output=element('span',head,'reading-value');
    const timing=element('span',head,'pose-readout-time');
    const data=element('dl',details,'pose-readout-values');
    const card:Reading={details,title,output,timing,data};
    head.onclick=event=>{
      event.preventDefault();
      details.open=!details.open;
      this.refresh();
    };
    this.readings.set(curve.id,card);
    return card;
  }
  private refresh() {
    const revision=++this.version;
    const hit=this.cursor;
    this.toggle.disabled=!this.curves.some(c=>c.points.length);
    if (!hit) {
      this.caption.removeAttribute('aria-label');
      this.caption.textContent=this.options.prompt ?? t('悬停或点按节点查看数值。聚焦图表后可用方向键逐点查看。');
      this.summary.replaceChildren();
      return;
    }
    const clock=this.options.clock;
    const first=this.curves.find(c=>c.id===this.lastCurve) ??
      this.curves.find(c=>this.shown.has(c.id) && populated(this.at(c))) ??
      this.curves.find(c=>populated(this.at(c))) ?? this.curves[0];
    if (!first) return;
    const chosen=this.at(first);
    const axis=clock==='iteration'?'#':clock==='frequency'?'Hz':clock==='distribution'?this.options.unit:clock==='geometry'?'':'s';
    const time=axis?seconds(hit.time)+' '+axis:'';
    this.host.dataset.readingTime=seconds(hit.time);
    if (first.pose) this.host.dataset.poseReadingTime=seconds(hit.time);
    this.caption.replaceChildren();
    this.caption.setAttribute('aria-label',[first.label,time,this.value(first,chosen)].filter(Boolean).join(' · '));
    const name=element('span',this.caption,'reading-name');
    name.textContent=first.label+(this.shown.has(first.id)?'':' · '+t('图中未显示'));
    const actual=axis==='s' && chosen ? seconds(sampleTime(chosen))+' s' : time;
    const stamp=element('span',this.caption,'reading-stamp');
    stamp.textContent=actual;
    const main=element('strong',this.caption);
    main.textContent=this.value(first,chosen);
    if (!this.expanded) return;
    this.summary.replaceChildren();
    const add=fields(this.summary);
    if (axis) add(clock==='frequency'?t('频率（Hz）'):clock==='distribution'?this.axes[0]:
      clock==='prediction'||clock==='absolute'?t('预测时间（s）'):clock==='solve'?t('相对录包起点的求解时间（s）'):t('时间（s）'), seconds(hit.time));
    if (finite(hit.base)) add(t('绝对时刻'),seconds(hit.base+hit.time),'s');
    if (hit.role) add(t('关键节点'),hit.role);
    if (chosen && !first.pose) {
      const value=clock==='geometry'?'X='+chosen.x.toFixed(6)+' m · Y='+chosen.y.toFixed(6)+' m':
        'x='+chosen.x.toFixed(6)+' · y='+chosen.y.toFixed(6);
      add(t('节点读数'),value);
    }
    this.options.summary?.(hit.time,add);
    for (const [position,curve] of this.curves.entries()) {
      const point=this.at(curve);
      const r=this.readings.get(curve.id) ?? this.createCard(curve);
      // Reuse the native disclosure element. Its open state and keyboard focus
      // survive selection, visibility changes and insertions ahead of it.
      const current=this.cards.children.item(position);
      if (current!==r.details) this.cards.insertBefore(r.details,current);
      const hidden=!this.shown.has(curve.id);
      r.details.toggleAttribute('data-reading-hidden',hidden);
      r.title.textContent=curve.label;
      r.title.style.color=curve.color;
      r.output.textContent=this.value(curve,point)+(hidden&&!curve.emptyLabel?' · '+t('图中未显示'):'');
      if (curve.pose) r.output.dataset.poseReadingValue=populated(point)?String(point!.y):'';
      r.timing.textContent=point && axis==='Hz'?point.x.toFixed(6)+' Hz':'';
      if (point && axis==='s') {
        const dt=sampleTime(point)-hit.time+(finite(hit.base)&&finite(curve.base)?curve.base-hit.base:0);
        const signed=(dt>0?'+':'')+seconds(dt);
        r.timing.textContent=t('节点 {0} s · 时差 {1} s · {2}',seconds(sampleTime(point)),signed,t(Math.abs(dt)<.5e-9?'同刻':'近邻'));
        if (curve.pose) r.details.dataset.poseSampleTime=seconds(sampleTime(point));
      } else delete r.details.dataset.poseSampleTime;
      if (!r.details.open && !r.data.childElementCount) continue;
      r.data.replaceChildren();
      if (!r.details.open) continue;
      const append=fields(r.data);
      if (point) {
        const i=sourceIndex(curve,point);
        if (i>=0) append(t('节点索引'),i);
        append(t('显示值'),this.value(curve,point));
        if (finite(curve.base)) append(t('绝对时刻'),seconds(curve.base+sampleTime(point)),'s');
        if (point.quality) append(t('数据质量'),t(quality[point.quality]));
        append(t('节点说明'),point.note);
        append(t('取值依据'),point.source);
        const list=r.data;
        const guarded:Fields=(...args)=>{if (this.version===revision) append(...args);};
        const task=curve.details?.(point,i,guarded,list,hit.point);
        if (task) void task.catch(()=>guarded(t('节点说明'),t('明细读取失败')));
      } else append(t('节点说明'),this.value(curve,point));
      append(t('信号来源'),curve.provenance);
    }
  }
}
