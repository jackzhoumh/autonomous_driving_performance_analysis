import {t} from '../base/i18n/i18n';
import {exitChartFullscreen,type Chart} from './chart';
import {text} from './ui';

export interface FigureChoice {
  chart:Chart;
  label:()=>string;
  legend?:HTMLElement;
  enabled?:()=>boolean;
}

const layouts = ['完整页面','单图','上下对比','左右对比'] as const;

/** Move the original plots, never clone data, canvases or interaction handlers. */
export class ChartComparison {
  private readonly bar=document.createElement('div');
  private readonly grid=document.createElement('div');
  private readonly mode=document.createElement('select');
  private readonly first=document.createElement('select');
  private readonly second=document.createElement('select');
  private readonly link=document.createElement('input');
  private readonly linkLabel=document.createElement('label');
  private readonly caption=document.createTextNode('');
  private readonly release:(()=>void)[]=[];
  private readonly restore:(()=>void)[]=[];
  private paint=0;
  private readonly byId=new Map<string,FigureChoice>();
  constructor(anchor:HTMLElement, private readonly choices:FigureChoice[]) {
    this.bar.dataset.compareToolbar='';
    this.grid.dataset.compareGrid='';
    this.grid.dataset.jumpList='';
    this.link.type='checkbox';
    this.linkLabel.append(this.link,this.caption);
    this.bar.append(this.mode,this.first,this.second,this.linkLabel);
    anchor.after(this.bar,this.grid);
    layouts.forEach((_,i)=>this.mode.add(new Option('',String(i))));
    for(const entry of choices) {
      this.byId.set(entry.chart.svg.id,entry);
      for(const select of [this.first,this.second])select.add(new Option('',entry.chart.svg.id));
    }
    this.second.selectedIndex=1;
    for(const input of [this.mode,this.first,this.second,this.link]) {
      input.dataset.help='compare-plots';
      input.onchange=()=>this.arrange();
    }
    this.refresh();
  }
  refresh() {
    this.mode.setAttribute('aria-label',t('图表布局'));
    this.first.setAttribute('aria-label',t('图表 A'));
    this.second.setAttribute('aria-label',t('图表 B'));
    this.caption.textContent=t('同步横轴');
    layouts.forEach((key,i)=>this.mode.options[i]!.label=t(key));
    for (const select of [this.first,this.second]) {
      for (const opt of select.options) {
        const item=this.byId.get(opt.value)!;
        const label=item.label();
        if (opt.label!==label) opt.label=label;
        const disabled=item.enabled?.()===false;
        if (opt.disabled!==disabled) opt.disabled=disabled;
      }
    }
    if(this.mode.selectedIndex && (!this.available(this.first) || this.mode.selectedIndex>1 && !this.available(this.second))) {
      this.mode.selectedIndex=0;
    }
    if (this.mode.selectedIndex || this.release.length) this.arrange();
    else this.first.hidden=this.second.hidden=this.linkLabel.hidden=this.grid.hidden=true;
  }
  stop() {
    this.mode.selectedIndex=0;
    this.arrange();
  }
  private available(select:HTMLSelectElement) {
    const item=this.byId.get(select.value);
    return !!item && item.enabled?.()!==false;
  }
  private arrange() {
    if(this.release.length)exitChartFullscreen();
    cancelAnimationFrame(this.paint);
    for(const undo of this.release.splice(0)) undo();
    this.grid.replaceChildren();
    const active=this.mode.selectedIndex>0, pair=this.mode.selectedIndex>1;
    this.first.hidden=!active;
    this.second.hidden=this.linkLabel.hidden=!pair;
    this.grid.hidden=!active;
    this.grid.dataset.layout=this.mode.selectedIndex===3?'columns':'rows';
    if(!active) {
      for(const reset of this.restore.splice(0))reset();
      return;
    }
    if (!this.available(this.first)) this.first.value=this.choices.find(c=>c.enabled?.()!==false)?.chart.svg.id ?? '';
    for(const opt of this.second.options) opt.disabled=opt.value===this.first.value || this.byId.get(opt.value)?.enabled?.()===false;
    if (!this.available(this.second)||this.first.value===this.second.value) {
      this.second.value=Array.from(this.second.options).find(opt=>!opt.disabled)?.value ?? '';
    }
    if(!this.first.value || pair && !this.second.value) {
      this.mode.selectedIndex=0;
      this.arrange();
      return;
    }
    const picked=(pair?[this.first,this.second]:[this.first]).map(el=>this.byId.get(el.value)!);
    if(!this.restore.length) this.restore.push(...this.choices.map(item=>item.chart.saveViewport()));
    for(const entry of this.choices) {
      const {chart,legend}=entry, frame=chart.container;
      if(!picked.includes(entry)) {
        frame.dataset.excluded='';
        if(legend)legend.dataset.excluded='';
        this.release.push(()=>{
          delete frame.dataset.excluded;
          if(legend)delete legend.dataset.excluded;
        });
      }
    }
    for(const {chart,legend,label} of picked) {
      const box=document.createElement('section');
      box.dataset.compareTile='';
      if (!chart.container.querySelector('.chart-heading h3, .chart-heading h4')) {
        box.append(text('strong',label()));
      }
      const marker=document.createComment('chart'), frame=chart.container;
      frame.before(marker);
      box.append(frame);
      if(chart.poseElement) box.append(chart.poseElement);
      this.grid.append(box);
      this.release.push(()=>{
        marker.replaceWith(frame);
        if (chart.poseElement) frame.after(chart.poseElement);
        chart.onHorizontalChange=undefined;
      });
      if(legend) {
        const marker=document.createComment('legend');
        legend.before(marker);
        box.append(legend);
        this.release.push(()=>marker.replaceWith(legend));
      }
    }
    const a=picked[0]!.chart, b=picked[1]?.chart;
    this.link.disabled=!b || !a.xClock || a.xClock!==b.xClock || !a.reading.context ||
        a.reading.context!==b.reading.context || !['prediction','record','solve','frequency'].includes(a.xClock);
    if (this.link.disabled) this.link.checked=false;
    if (b && this.link.checked) {
      const sync=(origin:Chart)=>{
        cancelAnimationFrame(this.paint);
        this.paint=requestAnimationFrame(()=> (origin===a ? b : a).followHorizontal(origin));
      };
      a.onHorizontalChange=b.onHorizontalChange=sync;
      sync(a);
    }
  }
}
