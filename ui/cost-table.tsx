import { costDelta, finite } from '../base/util';
import { t } from '../base/i18n/i18n';
import {Table, type TableColumnsType} from 'antd';
import type {HTMLAttributes, ReactNode} from 'react';
import {flushSync} from 'react-dom';
import {createRoot, type Root} from 'react-dom/client';
import {AntProvider} from './ant-provider';

const roots = new WeakMap<HTMLElement, Root>();
function tableRoot(host: HTMLElement) {
  const existing = roots.get(host);
  if (existing) return existing;
  const root = createRoot(host);
  roots.set(host, root);
  return root;
}

export function clearCostTable(host: HTMLElement) {
  const root = roots.get(host);
  if (root) flushSync(() => root.render(null));
}

export function costAmount(value?: number, signed = false) {
  if (!finite(value)) return t('无数据');
  return (signed && value > 0 ? '+' : '') + Number(value.toPrecision(9)).toString();
}

export function renderCostRows<Key extends string>(body: HTMLElement, labels: Readonly<Record<Key, string>>,
  current: Partial<Record<Key, number>> | undefined, previous: Partial<Record<Key, number>> | undefined,
  compare: boolean, sortBy: string, recorded?: {
    parts: Partial<Record<Key, number>>; rankRecorded: boolean;
    cross?: Partial<Record<Key, number>>; reasons?: Partial<Record<Key, string>>;
  }, deltas?: Partial<Record<Key, number>>) {
  const rows = (Object.keys(labels) as Key[]).map(key => {
    const value = current?.[key], delta = deltas ? deltas[key] : costDelta(value, previous?.[key]);
    const rank = compare && sortBy === 'change' ? (delta === undefined ? undefined : Math.abs(delta)) : recorded?.rankRecorded ? recorded.parts[key] : value;
    return { key, value, delta, rank: finite(rank) ? rank : -Infinity };
  }).sort((a, b) => b.rank - a.rank);
  type Row = typeof rows[number];
  const mpc = recorded !== undefined;
  const columns: TableColumnsType<Row> = [{
    key:'term', title:t('代价分项'), rowScope:'row',
    render:(_,row)=><><span>{t(labels[row.key])}</span><code>{row.key}</code></>,
  }];
  function numeric(key:string, title:ReactNode, read:(row:Row)=>number|undefined,
      signed=false, reason?:(row:Row)=>string|undefined) {
    columns.push({key,title,
      onCell:row=>({'data-cost':key,title:finite(read(row)) ? String(read(row)) : ''}),
      render:(_,row)=>finite(read(row)) ? costAmount(read(row),signed) : t(reason?.(row) ?? '无数据'),
    });
  }
  if (recorded) numeric('recorded',t('录包最终值'),row=>recorded.parts[row.key]);
  numeric('current',t(mpc ? '复算本轮值' : '本轮代价'),row=>row.value);
  if (compare) numeric('previous',mpc ? <span id="mpcCostDeltaHeader">{t('复算较上一轮')}</span> :
    <span id="cilqrDeltaHeader">{t('较上一轮')}</span>,row=>row.delta,true);
  if (recorded?.cross) numeric('cross',<span id="mpcCrossHeader">{t('复算减录包')}</span>,
    row=>recorded.cross?.[row.key],true,row=>recorded.reasons?.[row.key]);
  const root = tableRoot(body);
  flushSync(()=>root.render(<AntProvider container={body}>
    <Table<Row> size="small" pagination={false} rowKey="key" dataSource={rows} columns={columns}
      components={{body:{wrapper:mpc ? MpcBody : CilqrBody}}}/>
  </AntProvider>));
}

const MpcBody = (props:HTMLAttributes<HTMLTableSectionElement>) => <tbody {...props} id="mpcCostBody"/>;
const CilqrBody = (props:HTMLAttributes<HTMLTableSectionElement>) => <tbody {...props} id="cilqrCostBody"/>;
