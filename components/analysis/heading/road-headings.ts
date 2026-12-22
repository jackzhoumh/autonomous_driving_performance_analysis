import {finite, get, interpolate, num, predictionHorizonScope, wrap} from '../../../base/util';
import type {AnalysisProfile, CycleSnapshot, HeadingDirection, Message, Point, Series} from '../../contracts/types';
import {gearDirection, type HeadingNode} from './display';
import {makeHeadingSeries} from './travel-heading';
import {laneWidth, type RoadMap, type Vertex} from './road-map';

export const laneKey = 'lane_line_heading';
export const referenceKey = 'planning_reference_line_heading';
export const referencePath = 'debug.planning_data.path[name=planning_reference_line].path_point';
export const roadMethods = {start:'规划段首取值', interpolate:'连续角度插值'};
export type RoadMethod = keyof typeof roadMethods;
export const roadLabels = {map:'地图中心线', route:'路由折线估算', reference:'参考线回退', none:'不可用'};
type LaneSource = keyof typeof roadLabels;
export interface RoutingInput {data: Message; path: string; file?: string; topic?: string; seq?: number}
export interface RoadProjection {
  x: number; y: number; distance: number; s: number; a: Vertex; b: Vertex;
  fraction: number; original?: number; flipped?: boolean; lane?: string;
}
export interface RoadHeadings {
  reference: Record<RoadMethod, Series>;
  lane?: Series;
  source: LaneSource;
  reasons: string[];
  mapFile?: string;
  route?: Omit<RoutingInput,'data'>;
  planning: Point[];
}
type XY = Point & {x:number; y:number};
const located = (q:Point):q is XY => finite(q.x) && finite(q.y);
const epsilon = 1e-9;

function vertices(rows?: Message[]): Vertex[] {
  if (!Array.isArray(rows)) return [];
  let s = 0;
  return rows.map((p,i) => {
    const prev = rows[i-1];
    if (i && finite(prev?.x) && finite(prev?.y) && finite(p?.x) && finite(p?.y)) {
      s += Math.hypot(p.x-prev.x,p.y-prev.y);
    }
    return {index:i,x:p?.x,y:p?.y,theta:p?.theta,s:finite(p?.s) ? p.s : s};
  });
}

/** Compare segments before rejecting extrapolation. Never bridge an invalid vertex. */
function project(q: XY, path: Vertex[]): RoadProjection | undefined {
  let best: RoadProjection | undefined, ambiguous = false, outside = false;
  for (let i=1; i<path.length; ++i) {
    const a=path[i-1], b=path[i];
    if (![a.x,a.y,b.x,b.y].every(finite)) continue;
    const dx=b.x-a.x, dy=b.y-a.y, length2=dx*dx+dy*dy;
    if (length2 <= 1e-14 || !finite(length2)) continue;
    const u=((q.x-a.x)*dx+(q.y-a.y)*dy)/length2;
    const fraction=Math.min(1,Math.max(0,u));
    const x=a.x+fraction*dx, y=a.y+fraction*dy;
    const distance=Math.hypot(q.x-x,q.y-y);
    if (!finite(distance) || best && distance>best.distance+epsilon) continue;
    const s=a.s!+fraction*(b.s!-a.s!);
    if (best && Math.abs(distance-best.distance)<=epsilon) {
      // A foot just inside a segment can be numerically equidistant from its
      // neighboring endpoint. Prefer the interior foot, then the outgoing edge.
      const adjacent=best.b.index===a.index;
      if (adjacent && (best.fraction===1 || fraction===0)) {
        if (best.fraction!==1) continue;
      } else if (Math.abs(s-best.s)>epsilon) {
        ambiguous=true;
        continue;
      } else if (fraction!==0 || best.fraction!==1) continue;
    } else ambiguous=false;
    best={a,b,x,y,s,distance,fraction};
    const prev=path[i-2], next=path[i+1];
    outside=u < -epsilon && (!prev || !finite(prev.x) || !finite(prev.y)) ||
      u > 1+epsilon && (!next || !finite(next.x) || !finite(next.y));
  }
  return !ambiguous && !outside ? best : undefined;
}

function mapProjection(q:XY, ids:string[], map:RoadMap, travel?:number, previous?:string) {
  let nearest:RoadProjection|undefined, tie=false, alignment=-1;
  for (const id of ids) {
    const lane=map.lanes.get(id);
    if (!lane) continue;
    const p=project(q,lane.points);
    if (!p) continue;
    const cross=(p.b.x-p.a.x)*(q.y-p.y)-(p.b.y-p.a.y)*(q.x-p.x);
    const width=laneWidth(cross>=0 ? lane.left : lane.right,p.s);
    if (finite(width) && p.distance>width+epsilon) continue;
    const tangent=referenceAngle(p,'interpolate');
    const score=finite(travel)&&finite(tangent)?Math.abs(Math.cos(travel-tangent)):0;
    if (nearest && Math.abs(p.distance-nearest.distance)<=epsilon) {
      if (score<alignment-epsilon) continue;
      if (Math.abs(score-alignment)<=epsilon) {
        if (previous===nearest.lane) continue;
        if (previous!==id) {tie=true; continue;}
      }
    } else if (nearest && p.distance>nearest.distance) continue;
    nearest={...p,lane:id};
    alignment=score;
    tie=false;
  }
  return tie ? undefined : nearest;
}

function referenceAngle(p:RoadProjection, method:RoadMethod) {
  if (p.fraction===1) return p.b.theta;
  if (method==='start' || p.fraction===0) return p.a.theta;
  return interpolate(p.a.theta,p.b.theta,p.fraction,true);
}

function noNode(source:string):HeadingNode {
  return {value:null,quality:'unavailable',basis:'planning',source};
}
function laneNode(p:RoadProjection|undefined, travel:number|undefined, direction:HeadingDirection|undefined,
    source:string, route:boolean):HeadingNode {
  if (!p || !finite(travel)) return noNode('缺少位置、方向或唯一投影');
  const original=route ? Math.atan2(p.b.y-p.a.y,p.b.x-p.a.x) : referenceAngle(p,'interpolate');
  if (!finite(original)) return noNode('缺少位置、方向或唯一投影');
  const flipped=Math.cos(original-travel)<0;
  const value=travel+wrap(original+(flipped?Math.PI:0)-travel);
  return {value,quality:route?'estimated':'reconstructed',basis:'planning',direction,source,
    projection:{...p,original,flipped}};
}

export function roadSeries(result:RoadHeadings, method:RoadMethod):Series[] {
  const reference=result.reference[method];
  const lane=result.lane ?? {...reference,key:laneKey,label:'车道线航向角',
    quality:result.source==='none'?'unavailable' as const:'estimated' as const,
    evidence:reference.evidence!.map(e=>({...e,quality:e.quality==='unavailable'?'unavailable' as const:'estimated' as const,
      source:referencePath+'[].theta',rawHeading:undefined,rawFrame:undefined,rawPath:undefined}))};
  return [lane,reference];
}

export function buildRoadHeadings(cycle:CycleSnapshot, profile:AnalysisProfile,
    map?:RoadMap, routing?:RoutingInput):RoadHeadings {
  const association=cycle.associations.find(a=>a.role==='planning');
  const plan=association?.stale ? undefined : association?.data;
  const b=profile.bindings;
  const direction=gearDirection(get(plan,b.planningGear.path));
  const raw=get(plan,b.planningPoints.path);
  const rows:Message[]=Array.isArray(raw)?raw.filter(row=>finite(num(row,b.planTime))):[];
  const scoped=predictionHorizonScope(cycle.planning.map((q,i)=>({...q,i})),cycle.horizon,located);
  const times=scoped.map(q=>q.t);
  const paths=plan?.debug?.planning_data?.path;
  const matches=Array.isArray(paths)?paths.filter(p=>p?.name==='planning_reference_line'):[];
  const ref=vertices(matches.length===1 ? matches[0].path_point : undefined);
  const projections=scoped.map(q=>located(q)?project(q,ref):undefined);
  const issue=matches.length>1?'存在多条同名规划参考线':'缺少规划参考线或有效投影';
  function reference(method:RoadMethod) {
    const nodes=projections.map((p):HeadingNode=>{
      if (!p) return noNode(issue);
      const value=referenceAngle(p,method);
      if (!finite(value)) return noNode('参考线航向字段缺失');
      const exact=method==='start' || p.fraction===0 || p.fraction===1;
      const source=referencePath+'['+(p.fraction===1?p.b.index:p.a.index)+'].theta';
      return {value,quality:exact?'recorded':'reconstructed',basis:'planning',direction,
        source:exact?source:'连续角度插值',projection:{...p,original:value},
        ...(exact?{rawHeading:value,rawPath:source,rawFrame:'map' as const}:{})};
    });
    const series=makeHeadingSeries(referenceKey,times,nodes);
    series.note=series.quality==='unavailable'?issue:roadMethods[method];
    return series;
  }
  const reasons:string[]=[];
  const result:RoadHeadings={source:'none',reasons,mapFile:map?.file,
    planning:scoped,reference:{start:reference('start'),interpolate:reference('interpolate')}};
  if (!plan || !scoped.some(located)) {
    reasons.push('当前周期无可用的规划轨迹点。');
    return result;
  }
  if (association?.mode==='time') reasons.push('仅时间关联的规划');
  if (routing) {
    const {data,...details}=routing;
    result.route=details;
  }
  const route=routing?.data;
  const published=Array.isArray(plan.lane_id)?plan.lane_id.map((v:Message)=>v.id).filter(Boolean):[];
  const routed=Array.isArray(route?.road)?route.road.flatMap((r:Message)=>
    Array.isArray(r.passage)?r.passage.flatMap((p:Message)=>Array.isArray(p.segment)?
      p.segment.map((s:Message)=>s.id).filter(Boolean):[]):[]):[];
  const ids=Array.from(new Set<string>(published.length?published:routed));
  const travel=cycle.headingDisplay.series.find(s=>s.key==='planning_travel');
  const byTime=new Map(travel?.t.map((t,i)=>[t,travel.values[i]]));
  const headings=scoped.map((q,i)=>byTime.get(q.t) ?? result.reference.start.values[i] ?? undefined);
  function accept(nodes:HeadingNode[], source:'map'|'route') {
    if (nodes.some((n,i)=>located(scoped[i]) && !finite(n.value))) return false;
    result.lane=makeHeadingSeries(laneKey,times,nodes);
    result.lane.quality=source==='map'?'reconstructed':'estimated';
    result.source=source;
    return true;
  }
  if (!map) reasons.push('未导入地图');
  else if (map.version && route?.map_version && map.version!==route.map_version) reasons.push('地图版本不匹配');
  else {
    if (!map.version || !route?.map_version) reasons.push('地图版本未经确认');
    let previous:string|undefined;
    const nodes=scoped.map((q,i)=>{
      const pointId=rows[q.i]?.path_point?.lane_id;
      const p=located(q)?mapProjection(q,pointId?[pointId]:ids,map,headings[i],previous):undefined;
      previous=p?.lane;
      return laneNode(p,headings[i],direction,'lane[].central_curve.segment[].line_segment.point[]',false);
    });
    if (accept(nodes,'map')) return result;
    reasons.push('车道 ID 或几何投影未能覆盖本周期');
  }
  const line=vertices(route?.road_points);
  if (line.length>=2 && accept(scoped.map((q,i)=>laneNode(located(q)?project(q,line):undefined,
    headings[i],direction,routing!.path+'road_points[]',true)),'route')) return result;
  reasons.push('路由折线缺失或投影不完整');
  if (result.reference.start.values.some(finite)) result.source='reference';
  return result;
}
