import {Tag} from 'antd';
import {t} from '../../../../base/i18n/i18n';
import type {FaultGroup} from '../../../../components/analysis/faults/grouping';
import {faultComponent,faultDescription,faultName,faultStateLabel,sourceNames} from '../../../../components/analysis/faults/faults';
import {unsignedWord} from '../../../../components/analysis/faults/mpc-diagnostics';
import {dataTable,type DataRow} from '../../../../ui/data-table';

const levels:Record<string,string> = {NONE:'无', INFO:'信息',WARNING:'警告',WARN:'警告',ERROR:'错误',FATAL:'致命',OK:'正常'};
const headings=['诊断项','等级','是否阻断','状态','报告来源','涉及组件','字段 / 位号','原始值','物理含义与记录详情'];
const badge=(v?:boolean)=><Tag color={v==null?'default':v?'error':'success'}>{t(v==null?'未知':v?'是':'否')}</Tag>;

export function faultTable(host:HTMLElement) {
  const draw = dataTable(host);
  return (entries:(FaultGroup|{blockingCount:number})[],stale:Set<string>) => {
    const rows:DataRow[]=entries.map(group=>{
      if ('blockingCount' in group) return {key:'summary',spans:{6:3,7:0,8:0},cells:[
        <strong>{t('汇总阻断状态')}</strong>,'—',badge(true),t('异常'),t('控制'),t('控制器'),
        t('当前筛选中有 {0} 项 MPC 阻断故障。',group.blockingCount)]};
      const row=group.representative;
      const name=faultName(row), reporter=t(sourceNames[row.source]??row.source);
      const word=row.slotGroup ? unsignedWord(row.value):undefined;
      const details=row.episode;
      return {key:group.id,cells:[
        <span title={row.slotId}><strong>{name}</strong>{row.slotGroup && <small>{t(row.slotGroup==='info'?'信息位 {0}':'故障位 {0}',row.bit!)}
          {row.name!==name && ' · '+row.name}</small>}</span>,t(levels[row.level??'']??row.level??'未知'),badge(row.blocking),
        <Tag color={row.level==='INFO'?'processing':row.state==='abnormal'?'error':row.state==='normal'?'success':'default'}>{t(faultStateLabel(row))}</Tag>,
        stale.has(row.source)?t('{0}（过期）',reporter):reporter,faultComponent(row.component),
        <>{group.fields.length>1 && <details data-help="fault-fields">
          <summary>{t('查看原始字段（{0}）',group.fields.length)}</summary>
          {group.fields.map((r,i)=><div key={i}><code>{r.path} = {typeof r.value==='string' ? r.value : JSON.stringify(r.value)}</code>
            <small>{t(faultStateLabel(r))} · {faultDescription(r)}</small></div>)}
        </details>}<code>{row.path}{row.bit==null?'':' · bit '+row.bit}</code>{row.unit && <small>{row.unit}</small>}</>,
        <><code>{row.value==null?t('未知'):typeof row.value==='string'?row.value:JSON.stringify(row.value)}</code>
          {word!==undefined && row.bit!==undefined && <small>{t('本位 {0}',Number(word>>BigInt(row.bit%64)&1n))}</small>}</>,
        <>{faultDescription(row)}{row.conflict && <div>{t('同一故障同时置于警告和错误位图。')}<small>{row.conflict.path+' = '+row.conflict.value}</small></div>}
          {details && <div>{[details.reasons,details.detail].filter(Boolean).join(' · ')}
            <small>{t('开始 {0} s · 持续 {1} s · 第 {2} 次',details.startSec,details.durationSec,details.count)}</small></div>}</>,
      ]};
    });
    draw(headings.map(label=>t(label)),rows,t('没有匹配项。'));
  };
}
