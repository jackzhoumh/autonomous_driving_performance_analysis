import {ComparisonTable} from './model-comparison';
import {Alert, Button, Checkbox, Form, Input, InputNumber, Select, Space, Table} from 'antd';
import {useEffect, useRef, useState} from 'react';
import {createRoot} from 'react-dom/client';
import {t, translate} from '../../../../base/i18n/i18n';
import type {ModelContract} from '../../../../components/analysis/mpc/model-contract';
import type {RegisteredInputs, RunPoint} from '../../../../components/analysis/mpc/registered-solver';
import {download} from '../../../../components/security/download';
import {AntProvider} from '../../../../ui/ant-provider';
import {trackButtonWork} from '../../logging/button-timing';

declare const __REGISTERED_MODELS__: {model:ModelContract; reference:boolean}[];
type Rpc = (kind:string,data:Record<string, unknown>) => Promise<any>;
interface Inputs { x0:(number|null)[]; inputs?:RegisteredInputs; }
interface Props { host:HTMLElement; cycle?:string; call:Rpc; change:(model:string, reference:boolean)=>void; }

function Custom({model,cycle,reference,call}: {model:ModelContract; cycle?:string; reference:boolean; call:Rpc}) {
  const [initial,setInitial] = useState<(number|null)[]>([]);
  const [parameters,setParameters] = useState('');
  const [iterations,setIterations] = useState(8);
  const [status,setStatus] = useState('');
  const [result,setResult] = useState<any>();
  const [busy,setBusy] = useState(false);
  const [edited,setEdited] = useState(false);
  const generation = useRef(0);
  const runVersion = useRef(0);
  useEffect(() => {
    runVersion.current++;
    if (result || busy) setStatus('参数已修改，待重新计算');
    setResult(undefined);
    setBusy(false);
  },[reference]);
  function invalidate() {
    generation.current++;
    setBusy(false); setEdited(true); setResult(undefined);
    setStatus('参数已修改，待重新计算');
  }
  useEffect(() => {
    const token = ++generation.current;
    setBusy(false); setResult(undefined); setInitial([]); setParameters(''); setEdited(false); setStatus('');
    if (!cycle) return;
    void call('registeredInput',{modelId:model.id,cycleId:cycle}).then((raw:Inputs) => {
      if (token !== generation.current) return;
      setInitial(raw.inputs?.x0 ?? raw.x0);
      const stages = raw.inputs?.stages ?? model.timeGrid.map((_,i) => {
        const count = (i+1===model.timeGrid.length ? model.terminalOutputs : model.stageOutputs).length;
        return {p:model.parameters.map(()=>null),yref:Array(count).fill(0),weights:Array(count).fill(1)};
      });
      setParameters(JSON.stringify(stages,null,2));
      setStatus(raw.inputs ? '录包' : '手动实验初值；参考默认为零，权重默认为一。');
    }).catch(error=>{if (token===generation.current) setStatus(String(error));});
    return () => {generation.current++;};
  },[cycle,model,call]);
  async function run() {
    const token = ++generation.current;
    const version = ++runVersion.current;
    setBusy(true); setResult(undefined);
    try {
      const data = await call('registeredSolve',{modelId:model.id,cycleId:cycle,
        inputs:{x0:initial,stages:JSON.parse(parameters)},options:{iterations,compareReference:reference}});
      if (token === generation.current && version === runVersion.current && window.centuryAccess.allowed('page')) {
        setResult(data); setStatus(data.run.final.feedback === 0 ? '求解成功' : '失败');
      }
    } catch (error) { if (token===generation.current && version===runVersion.current) setStatus(String(error)); }
    finally { if (token===generation.current && version===runVersion.current) setBusy(false); }
  }
  const final = result?.run.final as RunPoint | undefined;
  return <Form layout="vertical">
    <Form.Item label={t('初始状态')}><Space wrap>{model.states.map((c,i) =>
      <label key={c.id} data-help="model-initial">{c.id} ({c.unit}) <InputNumber aria-label={c.id} value={initial[i]}
        onChange={value=>{invalidate(); const next=[...initial];next[i]=value;setInitial(next);}}/></label>)}</Space></Form.Item>
    <Form.Item label={t('逐节点参数、参考、权重及约束 JSON')}>
      <Input.TextArea data-help="model-parameters" rows={5} value={parameters} onChange={e=>{invalidate();setParameters(e.target.value);}}/>
    </Form.Item>
    <Space wrap><label>{t('迭代上限')} <InputNumber value={iterations} min={1} max={100} precision={0}
      onChange={v=>{invalidate();setIterations(v ?? 1);}}/></label>
      <Button type="primary" disabled={!cycle || initial.length !== model.states.length || initial.some(v=>v===null)}
          loading={busy} onClick={()=>void trackButtonWork(run())}>{t('重新计算')}</Button>
      <Button disabled={!result} onClick={()=>download(model.id+'.json', JSON.stringify({...result,model,
        inputSource:edited ? 'manual' : 'registered-or-explicit-defaults',inputs:{x0:initial,stages:JSON.parse(parameters)}},null,2))}>
        {t('导出结果 JSON')}
      </Button>
    </Space>
    {status && <p role="status">{t(status)}</p>}
    {result?.referenceError && <Alert type="warning" title={'ACADO/qpOASES · '+t('未验证')}
      description={[translate(result.referenceError),result.referenceError.detail].filter(Boolean).join(' ')}/>}
    {result && <Alert type={result.comparison?.status==='failed'?'error':'info'} title={t('模型对照')+' · '+
        t(result.comparison?.status==='passed'?'通过':result.comparison?.status==='failed'?'失败':'未验证')}/>}
    {result?.comparison && <ComparisonTable result={result.comparison}/>}
    {final && <Table pagination={false} size="small" rowKey="node" scroll={{x:true}}
        dataSource={model.timeGrid.map((time,node)=>({node,time,state:final.states[node],control:final.controls[node]}))}
        columns={[{title:'t (s)',dataIndex:'time'},...model.states.map((c,i)=>({
          title:c.id+' ('+c.unit+')',render:(_:unknown,row:{state?:number[]})=>row.state?.[i]})),
        ...model.controls.map((c,i)=>({title:c.id+' ('+c.unit+')',render:(_:unknown,row:{control?:number[]})=>row.control?.[i]}))]}/>}
  </Form>;
}

function Controls({host,cycle,call,change}:Props) {
  const [id,setId] = useState('century-4ws'), [reference,setReference] = useState(false);
  const item = __REGISTERED_MODELS__.find(r=>r.model.id===id);
  if (!item) return null;
  return <AntProvider container={host}><Space orientation="vertical" style={{width:'100%'}}>
    <Space wrap><label htmlFor="registeredModel">{t('复算模型')}</label>
      <Select virtual={false} id="registeredModel" value={id} options={__REGISTERED_MODELS__.map(r=>({value:r.model.id,label:r.model.id}))}
        onChange={next=>{setId(next);setReference(false);change(next,false);}}/>
      <Checkbox id="compareAcado" checked={reference} disabled={!item.reference} onChange={ev=>{
        setReference(ev.target.checked);change(id,ev.target.checked);
      }}>{t('同时计算 ACADO 对照')}</Checkbox>
    </Space>
    {id!=='century-4ws' && <Custom key={id+'/'+(cycle??'')} model={item.model} cycle={cycle} reference={reference} call={call}/>}
  </Space></AntProvider>;
}
export function modelControls(host:HTMLElement,call:Rpc,change:Props['change']) {
  const root = createRoot(host);
  return (cycle?:string)=>root.render(<Controls host={host} call={call} change={change} cycle={cycle}/>);
}
