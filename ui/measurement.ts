import {t} from '../base/i18n/i18n';
import type {CurvePoint, ChartReadoutNode as Sample} from './chart';
import type {ReadingOptions} from './chart-readout';
import {sampleTime} from './chart-readout';

export function pointDifference(points:readonly CurvePoint[], a:CurvePoint, b:CurvePoint, degrees:boolean) {
  const start = points.indexOf(a), end = points.indexOf(b);
  const raw = b.y-a.y;
  let gap = start<0 || end<0;
  for (let i=Math.min(start,end)+1; !gap && i<=Math.max(start,end); ++i) {
    const p=points[i]!;
    gap=!!p.breakBefore || !Number.isFinite(p.x) || !Number.isFinite(p.y);
  }
  return {dt:sampleTime(b)-sampleTime(a),dx:b.x-a.x,dy:degrees ? ((raw+180)%360+360)%360-180 : raw,gap};
}

function button(copy:string) {
  const node=document.createElement('button');
  node.type='button';
  node.textContent=copy;
  node.dataset.help='measure-points';
  return node;
}

/** Keep sample identities within this chart. Screenshots and exports use the unmarked plot. */
export class Measurement {
  private readonly trigger=button('A/B');
  private readonly controls=document.createElement('div');
  private readonly result=document.createElement('output');
  private readonly a=button('A');
  private readonly b=button('B');
  private readonly reset=button('×');
  private next:0|1=0;
  private points:[Sample?,Sample?]=[];
  private context?:unknown;
  private planar=false;
  private scope='';
  private unit='';
  private hz=false;

  constructor(heading:HTMLElement, private svg:SVGSVGElement, private paint:()=>void) {
    this.trigger.dataset.measure='toggle';
    this.controls.dataset.measure='results';
    this.trigger.hidden=this.controls.hidden=true;
    this.controls.append(this.a,this.b,this.reset,this.result);
    heading.append(this.trigger);
    heading.parentElement!.append(this.controls);
    this.trigger.onclick=()=>{
      this.controls.hidden=!this.controls.hidden;
      this.trigger.setAttribute('aria-pressed',String(!this.controls.hidden));
      this.clear();
      if (this.active) this.svg.focus({preventScroll:true});
    };
    this.a.onclick=()=>this.arm(0);
    this.b.onclick=()=>this.arm(1);
    this.reset.onclick=()=>this.clear();
  }
  fullscreen(heading:HTMLElement, active:boolean) {
    (active ? heading : heading.parentElement!).append(this.controls);
  }
  get active() { return !this.controls.hidden; }
  get markers() { return this.points; }

  bind(reading:ReadingOptions,planar:boolean,curves:Sample['curve'][],frame:string) {
    this.trigger.hidden=!curves.length || !reading.clock || ['distribution','geometry','iteration'].includes(reading.clock);
    this.trigger.setAttribute('aria-label',t('两点测量'));
    this.reset.setAttribute('aria-label',t('清空测量'));
    this.a.setAttribute('aria-label',t('重选 {0} 点','A'));
    this.b.setAttribute('aria-label',t('重选 {0} 点','B'));
    const scope=[reading.clock,reading.unit,planar,frame].join('|');
    if (this.trigger.hidden || this.context!==reading.context || scope!==this.scope) {
      this.controls.hidden=true;
      this.trigger.setAttribute('aria-pressed','false');
      this.points=[];
      this.next=0;
      this.result.textContent='';
    } else if (this.points.length) {
      // Geometry, a binding or a signal may change without changing the cycle.
      for (const sample of this.points) if (sample) {
        const c=curves.find(c=>c.id===sample.curve.id);
        const p=c?.points[sample.curve.points.indexOf(sample.point)];
        if (!c || !p || p.x!==sample.point.x || p.y!==sample.point.y || p.rowId!==sample.point.rowId ||
            p.t!==sample.point.t || c.base!==sample.curve.base || c.unit!==sample.curve.unit) {
          this.points=[]; this.next=0;
          break;
        }
        sample.curve=c; sample.point=p;
      }
    }
    this.context=reading.context;
    this.scope=scope;
    this.planar=planar;
    this.hz=reading.clock==='frequency';
    this.unit=reading.unit ?? '';
    if(this.active)this.render();
  }
  private clear() {this.points=[]; this.next=0; this.render(); this.paint();}
  private arm(slot:0|1) {this.next=slot;this.render();this.svg.focus({preventScroll:true});}
  take(hit:Sample) {
    const other=this.points[this.next===0 ? 1 : 0];
    if (other && other.curve.id!==hit.curve.id) {
      this.result.textContent=t('请在同一条曲线上选点，或清空后重选。');
      return;
    }
    this.points[this.next]={...hit};
    this.next=this.next===0 ? 1 : 0;
    this.render();
    this.paint();
  }
  private render() {
    this.a.setAttribute('aria-pressed',String(this.next===0));
    this.b.setAttribute('aria-pressed',String(this.next===1));
    const [a,b]=this.points, first=a ?? b;
    const unit=first?.curve.unit ?? this.unit;
    const stamp=(p:CurvePoint)=>sampleTime(p).toFixed(9)+(this.hz?' Hz':' s');
    const value=(x:number,y:number)=>this.planar ? '('+x.toFixed(6)+', '+y.toFixed(6)+') m' : y.toFixed(6)+' '+unit;
    const lines=[first?.curve.label];
    for (const [i,sample] of this.points.entries()) if(sample) {
      const p=sample.point;
      lines.push((i===0?'A':'B')+'  '+stamp(p)+'  '+value(p.x,p.y));
    }
    if (a && b) {
      const d=pointDifference(a.curve.points,a.point,b.point,unit==='°'||unit==='deg');
      lines.push('B − A   '+d.dt.toFixed(9)+(this.hz?' Hz':' s')+'   '+value(d.dx,d.dy));
      if(d.gap)lines.push(t('跨越缺口，仅比较端点。'));
    } else lines.push(t('选择 {0} 点，或用方向键选点后按 Enter。',this.next===0?'A':'B'));
    this.result.textContent=lines.filter(Boolean).join('  ·  ');
  }
}
