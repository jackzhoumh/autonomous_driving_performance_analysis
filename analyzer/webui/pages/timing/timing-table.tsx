import {Checkbox} from 'antd';
import {t} from '../../../../base/i18n/i18n';
import type {TimingSeries} from '../../../../components/analysis/timing/timing';
import {dataTable,type DataRow} from '../../../../ui/data-table';
import {numberText} from '../../../../ui/ui';

const titles=['曲线','组件','计时项目','来源','计数','均值（ms）','P95（ms）','最大（ms）','最近（ms）'];
export function timingSource(row: TimingSeries, filename?: string) {
  return [filename ?? ('F' + (row.file + 1)), row.topic+' ['+row.channel+']', row.path,
    row.report ? t('计时报告均值') : t('调用耗时'), t('单位：{0}', (row.sourceUnit ?? 'ms')+' → ms')].join('\n');
}
export function timingTable(host:HTMLElement) {
  const draw = dataTable(host);
  return (series:TimingSeries[],missing:string[],selected:Set<string>,label:(row:TimingSeries)=>string,
      change:(id:string,on:boolean)=>void,empty:string, files: readonly {name: string}[]) => {
    const rows:DataRow[] = series.map(row=>{
      const title=label(row), component=t(row.component);
      let latest = t('录包时间 {0} s',row.latest.t.toFixed(6));
      if (row.report) latest += ' · '+t('本报告最小 {0} ms，最大 {1} ms',numberText(row.latest.minMs,3),numberText(row.latest.maxMs,3));
      return {key:row.id,cells:[
        <span data-series-label={title} data-curve-source={timingSource(row, files[row.file]?.name)}><Checkbox checked={selected.has(row.id)} aria-label={t('显示 {0} 曲线','F'+(row.file+1)+' · '+component+' · '+title)}
            onChange={e=>change(row.id,e.target.checked)}/></span>,component,title,
        <>{'F'+(row.file+1)+' · '+row.topic+' ['+row.channel+']'}<div className="muted timing-field">{row.path}</div></>,
        row.report ? t('{0} 份报告 · {1} 次',row.count,row.calls):String(row.count),
        numberText(row.mean,3),numberText(row.p95,3),numberText(row.max,3),
        <span title={latest}>{numberText(row.latest.ms,3)}</span>,
      ]};
    });
    for (const name of missing) rows.push({key:'missing/'+name,cells:['',t(name),t('本时窗未记录耗时')],
      spans:{2:7,3:0,4:0,5:0,6:0,7:0,8:0}});
    draw(titles.map(title=>t(title)),rows,empty,rows.length>15 ? 360 : undefined);
  };
}
