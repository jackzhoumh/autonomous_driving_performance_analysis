import {Table} from 'antd';
import {createRoot} from 'react-dom/client';
import {t} from '../../../../base/i18n/i18n';
import type {compareModelRuns} from '../../../../components/analysis/mpc/model-contract';
import {AntProvider} from '../../../../ui/ant-provider';

type Result = ReturnType<typeof compareModelRuns>;
export function ComparisonTable({result}: {result:Result}) {
  const rows = [...result.states.map(row=>({...row,key:'x/'+row.id})),
    ...result.controls.map(row=>({...row,key:'u/'+row.id})),
    {key:'objective',id:t('目标函数'),unit:'',node:undefined,...result.objective}];
  return <Table scroll={{x:true}} size="small" pagination={false} dataSource={rows} rowKey="key"
      columns={[{title:t('字段'),dataIndex:'id'},{title:t('单位'),dataIndex:'unit'},
        {title:t('节点'),dataIndex:'node',render:v=>v??'—'},
        {title:t('最大绝对差'),dataIndex:'difference',render:v=>Number.isFinite(v)?v:'—'},
        {title:t('验收上限'),dataIndex:'limit',render:v=>v??'—'}]}/>;
}
export function comparisonTable(host:HTMLElement) {
  const root=createRoot(host);
  return (result?:Result) => root.render(result ? <AntProvider container={host}><ComparisonTable result={result}/></AntProvider> : null);
}
