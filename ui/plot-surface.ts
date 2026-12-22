import {Chart as Plot} from '@ant-design/plots/es/core/base/chart';
import type {Mark} from '@antv/g2';
import {Renderer} from '@antv/g-svg';
import {Canvas} from '@antv/g';
import type {Curve} from './chart';

export interface PlotBounds {xmin:number; xmax:number; ymin:number; ymax:number;}
export interface PlotSeries {curve:Curve; points:Curve['points']; color:string;}

const scenes=new WeakMap<SVGSVGElement,{chart:InstanceType<typeof Plot>; container:HTMLDivElement; width:number; height:number; generation:number; pending:Promise<unknown>}>();
export function releasePlot(host:SVGSVGElement) {
  const scene=scenes.get(host);
  if (scene) {scenes.delete(host);scene.generation++;void scene.pending.finally(()=>scene.chart.destroy()).catch(()=>{});}
}

/** Render both the displayed window and vector exports with Ant Design Charts' G2 runtime. */
export async function renderPlot(series: PlotSeries[], bounds: PlotBounds, width:number, height:number, viewport?:SVGSVGElement) {
  let scene=viewport && scenes.get(viewport);
  if (scene && (scene.width !== width || scene.height !== height)) {
    releasePlot(viewport!);
    scene = undefined;
  }
  if (!scene) {
    const container=document.createElement('div');
    // The scene is an offscreen, non-animated SVG snapshot. Flush its renderer before publishing the image.
    const renderer=new Renderer({enableAutoRendering:false});
    const canvas=new Canvas({container,width,height,renderer,
      requestAnimationFrame:callback=>window.setTimeout(()=>callback(performance.now()),0),
      cancelAnimationFrame:handle=>window.clearTimeout(handle)});
    const chart=new Plot({container,width,height,autoFit:false,canvas,renderer});
    scene={chart,container,width,height,generation:0,pending:Promise.resolve()};
    if (viewport) scenes.set(viewport,scene);
  }
  const {chart,container}=scene, generation=++scene.generation, previous=scene.pending;
  const run=async () => {
    await previous.catch(()=>{});
    if (generation!==scene.generation) return;

    const identities: {id:string;style:number}[] = [];
    const marks = series.flatMap<Mark>(({curve,points,color}, i) => {
      if (curve.mark === 'polygon') {
        const polygons: {x:number[]; y:number[]}[]=[];
        let current: {x:number[]; y:number[]}|undefined;
        for (const point of points) {
          if (!Number.isFinite(point.x+point.y)) {current=undefined; continue;}
          if (!current) {current={x:[],y:[]}; polygons.push(current);}
          current.x.push(point.x); current.y.push(point.y);
        }
        identities.push({id:curve.id,style:0});
        return [{type:'polygon',key:'polygon-'+i,data:polygons,encode:{x:'x',y:'y'},
          style:{fill:color,fillOpacity:.14,stroke:color,lineWidth:2},animate:false,tooltip:false}];
      }
      if (curve.mark === 'bins' && points.some(p => p.high !== p.low)) {
        identities.push({id:curve.id, style:0});
        return [{type:'rect', key:'bins-' + i, data:points.map(p => ({...p, base:0})),
          encode:{x:'low', x1:'high', y:'y', y1:'base'}, style:{fill:color, fillOpacity:.55, stroke:color},
          animate:false, tooltip:false}];
      }
      type Row = {x:number; y:number; group:number};
      const paths: [Row[],Row[]] = [[],[]];
      let last: (typeof points)[number] | undefined;
      let part = 0, lastStyle = -1;
      const row = (p: (typeof points)[number]) => ({
        x: p.x, y: p.y, group: part,
      });
      for (const point of points) {
        if (point.breakBefore) {last = undefined; lastStyle = -1;}
        if (!Number.isFinite(point.x + point.y)) {last = undefined; lastStyle = -1; continue;}
        if (last) {
          const style = curve.estimateMarkers!==false && (point.quality === 'estimated' || last.quality === 'estimated') ? 1 : 0;
          if (style !== lastStyle) { part++; paths[style].push(row(last)); }
          if (curve.mark === 'cdf') paths[style].push({...row(point), y:last.y});
          paths[style].push(row(point));
          lastStyle = style;
        }
        last = point;
      }
      return paths.flatMap((data, style) => {
        if (!data.length) return [];
        identities.push({id:curve.id,style});
        return [{
        type:'line' as const, key:'series-'+i+'-'+style, data, encode:{x:'x', y:'y', series:'group'},
        style:{stroke:color, lineWidth:style ? 1.5 : 2,
          lineDash:style ? [2,5] : curve.dash?.split(/[ ,]+/).map(Number) ?? []},
        animate:false as const, tooltip:false as const,
      }]; });
    });
    chart.options({type:'view', width,height,padding:0,margin:0,inset:0,autoFit:false,
      axis:false,legend:false,interaction:{tooltip:false},animate:false,
      scale:{x:{type:'linear',domain:[bounds.xmin,bounds.xmax],nice:false},
        y:{type:'linear',domain:[bounds.ymin,bounds.ymax],nice:false}}, children:marks});
    await chart.render();
    chart.getContext().canvas!.render();
    const svg = container.querySelector('svg');
    if (!svg) throw Error('Ant Design Charts SVG renderer returned no image');
    const snapshot = svg.cloneNode(true) as SVGSVGElement;
    const layers=snapshot.getElementsByClassName('main-layer');
    for (const [i, identity] of identities.entries()) {
      const layer=layers.item(i);
      if (!layer) continue;
      layer.setAttribute('data-series',identity.id);
      layer.setAttribute('data-mark-kind',series.find(s => s.curve.id === identity.id)?.curve.mark ?? 'line');
      if (identity.style) layer.setAttribute('data-quality','estimated');
    }
    snapshot.setAttribute('width',String(width));
    snapshot.setAttribute('height',String(height));
    snapshot.setAttribute('aria-hidden','true');
    snapshot.style.pointerEvents = 'none';
    return snapshot;
  };
  const pending=run();
  scene.pending=pending;
  try {return await pending;} finally {if (!viewport) chart.destroy();}
}
