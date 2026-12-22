import {GraphicComponent} from 'echarts/components';
import {getInstanceByDom, init, use} from 'echarts/core';
import {SVGRenderer} from 'echarts/renderers';

use([GraphicComponent, SVGRenderer]);

const polygons = {
  single:[[0,0],[3,4],[0,8],[-3,4]], start:[[0,0],[5,4],[0,8]],
  end:[[0,0],[-5,4],[0,8]], up:[[0,0],[3,8],[-3,8]], down:[[-3,0],[3,0],[0,8]],
};
export type Glyph = {x:number; kind:keyof typeof polygons};
export interface Target { left:number; right:number; activate():void; label:string; }

export function drawEventRail(host: HTMLElement, glyphs: Glyph[], targets: Target[], top: number) {
  const width = host.clientWidth, height = host.clientHeight;
  if (!width || !height) return;
  const chart = getInstanceByDom(host) ?? init(host, undefined, {renderer:'svg', width, height});
  if (chart.getWidth() !== width || chart.getHeight() !== height) chart.resize({width,height});
  const fill = getComputedStyle(host).color;
  chart.setOption({animation:false, graphic:[
    ...glyphs.map(({x, kind}) => ({type:'polygon', silent:true,
      shape:{points:polygons[kind].map(([dx, dy]) => [x + dx!, top + dy!])}, style:{fill}})),
    ...targets.map(target => ({type:'rect', shape:{x:target.left, y:0,
      width:target.right - target.left, height}, style:{fill:'rgba(0,0,0,0)'},
      cursor:'pointer', onclick:(event:{cancelBubble:boolean;event?:Event})=>{
        event.cancelBubble=true;
        event.event?.stopPropagation();
        target.activate();
      }})),
  ]}, {notMerge:true});
}

export function drawFaultRail(host: HTMLElement, pixels: Map<number, boolean>) {
  const width = host.clientWidth, height = host.clientHeight;
  if (!width || !height) return;
  const chart = getInstanceByDom(host) ?? init(host, undefined, {renderer:'svg', width, height});
  if (chart.getWidth() !== width || chart.getHeight() !== height) chart.resize({width,height});
  chart.setOption({animation:false,graphic:[...pixels].map(([x, blocking]) => ({
    type:'rect', silent:true, shape:{x,y:0,width:2,height}, style:{fill:blocking ? '#bd322b' : '#d99a46'},
  }))}, {notMerge:true});
}

export function clearRail(host: HTMLElement) { getInstanceByDom(host)?.dispose(); }
