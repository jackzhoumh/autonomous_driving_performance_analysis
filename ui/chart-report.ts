import {poseDetail, poseRows} from './vehicle-poses';
import type {Chart, Curve} from './chart';
import {svgElement as svg} from './svg';

export interface ReportFigure {
  chart: Chart;
  title: string;
  height?: number;
  empty?: string;
}
export interface ReportRow {figures: ReportFigure[]; heading?: string}
interface ReportTable {headers: string[]; rows: string[][]}
interface Report {title: string; summary?: string[]; table?: ReportTable; rows: ReportRow[]}

const width = 1360;
const margin = 32;
const gap = 24;
const contentWidth = width - 2 * margin;
const font = 'system-ui,sans-serif';

function wrapLines(value: string, limit: number, measure: (s: string) => number) {
  if (measure(value) <= limit) return [value];
  const lines: string[] = [];
  let line = '';
  for (const token of value.match(/\S+\s*|\s+/gu) ?? []) {
    if (line && measure(line + token.trimEnd()) > limit) {
      lines.push(line.trimEnd());
      line = '';
    }
    for (const ch of token) {
      if (line && measure(line + ch) > limit) {
        lines.push(line.trimEnd());
        line = '';
      }
      if (line || ch.trim()) line += ch;
    }
  }
  if (line.trim()) lines.push(line.trimEnd());
  return lines;
}

function reportText(ink: string) {
  const context = document.createElement('canvas').getContext('2d')!;
  function measure(value: string, size: number, bold = false) {
    context.font = (bold ? '600 ' : '') + size + 'px ' + font;
    return context.measureText(value).width;
  }
  function paragraph(parent: SVGElement, value: string, x: number, y: number, limit: number, size: number,
      bold = false, fill = ink, align: 'start'|'end' = 'start') {
    for (const line of wrapLines(value,limit,s=>measure(s,size,bold))) {
      parent.append(svg('text',{x,y:y+size,'font-size':size,'font-weight':bold?600:400,fill,'text-anchor':align},line));
      y += size + 5;
    }
    return y;
  }
  return {measure, paragraph};
}

function appendTable(root: SVGElement, data: ReportTable, y: number, text: ReturnType<typeof reportText>, rule: string) {
  const table = svg('g', {'data-report-table':'',role:'table','aria-label':data.headers[0]});
  root.append(table);
  const nameWidth = 278, unitWidth = 64;
  const numericWidth = (contentWidth - nameWidth - unitWidth) / (data.headers.length - 2);
  const widths = [nameWidth,unitWidth,...data.headers.slice(2).map(()=>numericWidth)];
  for (const [i, values] of [data.headers,...data.rows].entries()) {
    let x = margin, bottom = y;
    const row = svg('g', {role:'row'});
    table.append(row);
    for (const [col, value] of values.entries()) {
      const w = widths[col], align = col < 2 ? 'start' : 'end';
      const cell = svg('g',{role:i===0?'columnheader':'cell'});
      row.append(cell);
      const end = text.paragraph(cell,value,align==='start'?x+6:x+w-6,y+5,w-12,14,i===0,undefined,align);
      bottom = Math.max(bottom,end);
      x += w;
    }
    y = bottom + 5;
    row.append(svg('line',{x1:margin,x2:width-margin,y1:y,y2:y,stroke:rule}));
  }
  return y;
}

function appendLegend(group: SVGElement, curves: ReadonlyArray<Omit<Curve,'points'>>, tileWidth: number,
    y: number, text: ReturnType<typeof reportText>) {
  let x = 0, lineHeight = 0;
  for (const item of curves) {
    const itemWidth = Math.min(tileWidth,Math.ceil(text.measure(item.label,14))+51);
    if (x && x + itemWidth > tileWidth) {
      x = 0; y += lineHeight; lineHeight = 0;
    }
    const entry = svg('g', {'data-report-legend':item.id});
    if (item.provenance) entry.append(svg('title',{},item.provenance));
    entry.append(svg('line',{x1:x+2,x2:x+28,y1:y+10,y2:y+10,stroke:item.color,
      'stroke-width':3,'stroke-dasharray':item.dash??''}));
    const bottom = text.paragraph(entry,item.label,x+36,y,tileWidth-x-36,14);
    group.append(entry);
    x += itemWidth;
    lineHeight = Math.max(lineHeight,bottom-y+3);
  }
  return y + lineHeight;
}

/** Freeze all chart inputs, table values and text before awaiting any plot renderer. */
export async function exportChartReport(report: Report): Promise<string> {
  const root = svg('svg',{xmlns:'http://www.w3.org/2000/svg',width,role:report.rows.length===1 && !report.table?'img':'document','aria-label':report.title,
    style:'display:block;max-width:100%;height:auto;font-family:'+font});
  const style = getComputedStyle(document.documentElement);
  const color = (key: string) => style.getPropertyValue(key).trim();
  const background = color('--chart-paper'), muted = color('--muted');
  const paper = svg('rect',{width,height:0,fill:background});
  const text = reportText(color('--ink'));
  root.append(svg('title',{},report.title),paper);
  let y = text.paragraph(root,report.title,margin,margin,contentWidth,24,true) + 8;
  for (const line of report.summary ?? []) y = text.paragraph(root,line,margin,y,contentWidth,15,false,muted);
  if (report.table) y = appendTable(root,report.table,y+12,text,color('--line'));

  const pending: Promise<void>[] = [];
  for (const row of report.rows) {
    if (!row.figures.length) continue;
    y += gap;
    if (row.heading) y = text.paragraph(root,row.heading,margin,y,contentWidth,20,true) + 8;
    const tileWidth = (contentWidth - (row.figures.length-1)*gap) / row.figures.length;
    const tiles = row.figures.map((fig,i) => {
      const x = margin+i*(tileWidth+gap);
      const group = svg('g',{'data-report-figure':fig.title,transform:'translate('+x+' '+y+')'});
      root.append(group);
      const top = fig.title ? text.paragraph(group,fig.title,0,0,tileWidth,16,true)+4 : 0;
      return {fig,group,top};
    });
    const top = Math.max(...tiles.map(tile=>tile.top));
    let rowHeight = 0;
    for (const {fig,group} of tiles) {
      const height = fig.height ?? (tiles.length > 1 ? 280 : fig.chart.baseHeight);
      const {plot,legend,poses} = fig.chart.snapshotPlot(tileWidth,height);
      const holder = svg('g',{transform:'translate(0 '+top+')'});
      group.append(holder);
      const empty = fig.empty;
      pending.push(plot.then(image=>{
        if (empty) {
          image.setAttribute('data-report-missing','');
          image.replaceChildren(svg('rect',{width:tileWidth,height,fill:background}));
          text.paragraph(image,empty,16,height/2-14,tileWidth-32,15,false,muted);
        }
        holder.append(image);
      }));
      let bottom = appendLegend(group,legend,tileWidth,top+height+6,text);
      if (poses && !empty) {
        const {title, rows, delta} = poseRows(poses);
        const inset = poseDetail(poses);
        inset.setAttribute('y',String(bottom+4));
        const resolve = (value: string) => value.startsWith('var(') ? color(value.slice(4,-1)) : value;
        for (const mark of inset.querySelectorAll('[fill],[stroke]')) {
          for (const attr of ['fill','stroke']) {
            const value = mark.getAttribute(attr);
            if (value) mark.setAttribute(attr,resolve(value));
          }
        }
        group.append(inset);
        const x = 178, limit = tileWidth - x;
        let next = text.paragraph(group,title,x,bottom+6,limit,14,true);
        for (const row of rows) {
          next = text.paragraph(group,[row.label, ...row.values].join('   '),x,next,limit,13,false,resolve(row.color));
        }
        next = text.paragraph(group,delta.join('   '),x,next,limit,13,false,muted);
        bottom = Math.max(bottom+116,next);
      }
      rowHeight = Math.max(rowHeight,bottom);
    }
    y += rowHeight;
  }
  const height = Math.ceil(y + margin);
  root.setAttribute('height',String(height));
  root.setAttribute('viewBox','0 0 '+width+' '+height);
  paper.setAttribute('height',String(height));
  await Promise.all(pending);
  return new XMLSerializer().serializeToString(root);
}
