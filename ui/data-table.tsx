import {Table} from 'antd';
import type {HTMLAttributes, ReactNode} from 'react';
import {flushSync} from 'react-dom';
import {createRoot} from 'react-dom/client';
import {AntProvider} from './ant-provider';

export interface DataRow {
  key:string;
  cells:ReactNode[];
  spans?:Record<number,number>;
  attributes?:Record<`data-${string}`,string>;
}
/** Preserve the first readable record and both table scroll offsets across a refresh. */
export function dataTable(host:HTMLElement, bodyId?:string) {
  const root=createRoot(host);
  const components = bodyId ? {body:{wrapper:(props:HTMLAttributes<HTMLTableSectionElement>)=>
    <tbody {...props} id={bodyId}/>}} : undefined;
  function scrollSurface() {
    let element = host.querySelector('tbody')?.parentElement;
    while (element && element !== host) {
      const style=getComputedStyle(element);
      if ((element.scrollHeight>element.clientHeight && /auto|scroll/.test(style.overflowY)) ||
          (element.scrollWidth>element.clientWidth && /auto|scroll/.test(style.overflowX))) return element;
      element = element.parentElement;
    }
    return host;
  }
  return (headers:string[],rows:DataRow[],empty?:string, height?:number) => {
    const surface = scrollSurface();
    const rect=surface.getBoundingClientRect();
    const original=surface.scrollTop, left=surface.scrollLeft;
    const anchors=original ? [...host.querySelectorAll<HTMLElement>('tr[data-row-key]')] : [];
    const anchor=anchors.find(row=>row.getBoundingClientRect().bottom>rect.top);
    const key=anchor?.dataset.rowKey;
    const offset=anchor ? anchor.getBoundingClientRect().top-rect.top : 0;
    flushSync(()=>root.render(<AntProvider container={host}>
      <Table size="small" pagination={false} rowKey="key" dataSource={rows} scroll={height ? {y:height,x:'max-content'} : undefined}
          components={components} onRow={row=>(row.attributes ?? {}) as HTMLAttributes<HTMLTableRowElement>}
          locale={{emptyText:empty}} columns={headers.map((title,i)=>({
            key:String(i),title,render:(_,row)=>row.cells[i],
            onCell:row=>row.spans?.[i] === undefined ? {} : {colSpan:row.spans[i]},
          }))}/>
    </AntProvider>));
    const row = key && [...host.querySelectorAll<HTMLElement>('tr[data-row-key]')].find(el=>el.dataset.rowKey===key);
    const next = scrollSurface();
    if (surface!==next) surface.removeAttribute('data-table-viewport');
    next.setAttribute('data-table-viewport','');
    const top=row ? next.scrollTop+row.getBoundingClientRect().top-next.getBoundingClientRect().top-offset : original;
    next.scrollTo(left,top);
  };
}
