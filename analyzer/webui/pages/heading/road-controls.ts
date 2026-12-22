import {t} from '../../../../base/i18n/i18n';
import {finite} from '../../../../base/util';
import {degrees} from '../../../../components/analysis/heading/display';
import {laneKey, referenceKey, referencePath, roadLabels, roadMethods, roadSeries,
  type RoadHeadings, type RoadMethod, type RoadProjection} from '../../../../components/analysis/heading/road-headings';
import type {CycleView, LoadState} from '../../../../components/contracts/types';
import type {Fields} from '../../../../ui/chart-readout';
import {$, buttonById, inputById, selectById} from '../../../../ui/ui';
import {cycleSource} from '../../curve-source';
import type {PageState} from '../../page-state';

export const roadKey=(key:string)=>key===laneKey || key===referenceKey;
export interface RoadPorts {
  query(id:string):Promise<RoadHeadings>;
  map(file?:File):Promise<number>;
  loading(state:LoadState):void;
  error(reason:unknown):void;
}
export class RoadControls {
  private results=new WeakMap<CycleView,RoadHeadings>();
  private pending?:CycleView;
  private failed?:CycleView;
  private revision=0;
  private importing=false;
  private count=0;
  file?:File;
  private method:RoadMethod='start';
  constructor(private state:PageState, private ports:RoadPorts,private render:(reset:boolean)=>void) {}
  get result() {return this.state.cycle && this.results.get(this.state.cycle);}
  get series() {return this.result ? roadSeries(this.result,this.method):[];}
  get reason() {return this.result?.reasons.map(s=>t(s)).join(' · ');}
  get source() {return this.result?.source ?? 'none';}
  get unavailable() {return this.importing || !!this.state.cycle && !this.result;}
  label(key:string) {
    return key===referenceKey?t(roadMethods[this.method]):t(roadLabels[this.source]);
  }
  bind() {
    const picker=inputById('roadMapFile');
    buttonById('roadImport').onclick=()=>picker.click();
    picker.onchange=()=>{
      const file=picker.files?.[0];
      picker.value='';
      if (file) void this.changeMap(file);
    };
    buttonById('roadRemove').onclick=()=>void this.changeMap();
    const select=selectById('roadMethod');
    select.onchange=()=>{
      this.method=select.value==='interpolate'?'interpolate':'start';
      this.render(false);
    };
    $('seriesSwitches').append($('roadMapControls'),$('roadMethodControls'));
  }
  reset(keepMap:boolean) {
    this.revision++;
    this.importing=false;
    if (!keepMap) {this.file=undefined;this.count=0;this.method='start';}
    this.failed=this.pending=undefined;
    this.results=new WeakMap();
  }
  private async changeMap(file?:File) {
    if (this.importing) return;
    const version=++this.revision;
    this.importing=true;
    this.pending=undefined;
    this.render(false);
    try {
      const count=await this.ports.map(file);
      if (version!==this.revision) return;
      this.file=file;
      this.count=count;
      this.results=new WeakMap();
      this.failed=undefined;
    } catch (e) {if (version===this.revision) this.ports.error(e);}
    finally {
      if (version===this.revision) {
        this.importing=false;
        this.render(true);
      }
    }
  }
  refresh(reset:boolean) {
    const cycle=this.state.cycle;
    const button=buttonById('roadImport');
    button.textContent=t(this.file?'更换地图':'导入地图');
    button.disabled=!this.state.dataset || this.importing;
    buttonById('roadRemove').disabled=!this.file || this.importing;
    $('roadMapStatus').textContent=this.importing?t('正在读取地图…'):this.file?
      this.file.name+' · '+t('{0} 条车道',this.count)+' · '+this.label(laneKey):t('未导入地图');
    selectById('roadMethod').value=this.method;
    buttonById('headingCsv').disabled=!cycle || this.unavailable;
    buttonById('headingSvg').disabled=!cycle || this.unavailable;
    if (this.importing || !cycle || this.result || this.failed===cycle) {
      this.ports.loading(this.importing?'loading':this.failed && this.failed===cycle?'failed':'ready');
      return;
    }
    if (cycle===this.pending) return;
    this.pending=cycle;
    this.ports.loading('loading');
    const version=this.revision;
    void this.ports.query(cycle.meta.id).then(result=>{
      if (version===this.revision) this.results.set(cycle,result);
    }).catch(reason=>{
      if (version===this.revision && cycle===this.state.cycle) {
        this.failed=cycle;
        this.ports.error(reason);
      }
    }).finally(()=>{
      if (version!==this.revision || cycle!==this.pending) return;
      this.pending=undefined;
      if (cycle===this.state.cycle) this.render(reset);
    });
  }
  evidence(key:string) {
    const r=this.result, b=this.state.profile.bindings;
    const map=key===laneKey && this.source==='map';
    const route=key===laneKey && this.source==='route';
    const input=map?'lane[].central_curve.segment[].line_segment.point[].x / y (m)':
      route?r?.route?.path+'road_points[].x / y (m) · atan2(Δy, Δx)':referencePath+'[].x / y (m) · theta (rad)';
    return cycleSource(this.state.cycle,['planning'],[this.label(key),input,
      b.planningPoints.path+'[].'+b.planX.path+' / '+b.planY.path+' (m)',b.planningGear.path,
      key===laneKey?r?.mapFile:undefined,key===laneKey?this.reason:undefined,
      key===laneKey && r?.route?.topic?[r.route.file,r.route.topic,'#'+r.route.seq].join(' · '):undefined,
      key===laneKey && this.source==='reference'?t('当前车道线与参考线同源'):undefined], '°');
  }
  detail(key:string,index:number,p:RoadProjection|undefined,add:Fields) {
    if (!p) return;
    const q=this.result?.planning[index];
    if (q) add(t('规划坐标'),[q.x,q.y].join(' / '),'m');
    add(t('投影坐标'),[p.x,p.y].join(' / '),'m');
    add(t('车道 ID'),p.lane);
    add(t('投影里程'),p.s,'m');
    add(t('投影距离'),p.distance,'m');
    add(t('投影比例'),p.fraction);
    for (const v of [p.a,p.b]) add('#'+v.index, v.x+' / '+v.y+' m'+(finite(v.theta)?' · θ '+v.theta+' rad':''));
    if (finite(p.original)) add(t('投影航向'),p.original*degrees,'°');
    add(t('方向调整'),p.flipped?180:0,'°');
    add(t('取值方式'),this.label(key));
    if (key===laneKey) add(t('匹配说明'),this.reason);
  }
  csv(key:string,p?:RoadProjection) {
    if (!roadKey(key)) return Array(12).fill('');
    const lane=key===laneKey;
    return [lane?this.source:'planning_reference_line',!lane||this.source==='reference'?this.method:'',
      lane?this.result?.mapFile:'',p?.lane,p?.s,p?.distance,p?.x,p?.y,p?.fraction,
      finite(p?.original)?p.original*degrees:null,p?p.flipped?180:0:null,lane?this.reason:''];
  }
}
