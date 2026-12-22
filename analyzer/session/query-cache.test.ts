import assert from 'node:assert/strict';
import test from 'node:test';
import {QueryCache} from './query-cache';
import {diagnosticGroups} from '../../components/analysis/faults/grouping';
import {faultRows} from '../../components/analysis/faults/faults';
import {DEFAULT_PROFILE} from '../common/profile';

test('queries coalesce live work, detach cancelled clients and never revive invalidated results', async () => {
  const cache = new QueryCache(10);
  let calls = 0, cancelled = false;
  const run = async () => ++calls;
  const read = (key:string) => cache.query(key,()=>false,run,()=>6);
  const first = cache.query('A',()=>cancelled,run,()=>6);
  const second = read('A');
  cancelled = true;
  await assert.rejects(first,/取消/);
  assert.equal(await second,1);
  assert.equal(await read('A'),1);
  assert.equal(await read('B'),2);
  assert.equal(await read('A'),3);
  const pending = read('C');
  cache.clear();
  await assert.rejects(pending,/取消/);
  const retry = await read('C');
  assert.equal(await read('C'),retry);
});

test('one monitor code groups its leaf fields, independent logs and summary flags stay distinct', () => {
  const monitor={code:'ALERT',module_type:3,level:3,code_msg:'late'};
  const rows=faultRows([{role:'monitor',mode:'recorded',stale:false,data:{fault_data:[monitor]}},
    {role:'monitorLog',mode:'recorded',stale:false,data:{item:[{msg:'late',log_level:'ERROR'},{msg:'late',log_level:'ERROR'}]}}],
    DEFAULT_PROFILE);
  const grouped=diagnosticGroups(rows,{sources:['monitor'],search:'',state:'all'});
  assert.equal(grouped.items.length,1);
  assert.equal(grouped.abnormalItems,1);
  assert.equal(grouped.abnormalFields,3);
  assert.equal(grouped.items[0].fields.length,5);
  const filtered=diagnosticGroups(rows,{sources:['monitor'],search:'ALERT',state:'abnormal'});
  assert.equal(filtered.items.length,1);
  assert.equal(filtered.items[0].fields.length,5);
  assert.equal(diagnosticGroups(rows,{sources:['monitorLog'],search:'',state:'all'}).items.length,2);
  assert.equal(diagnosticGroups(rows,{sources:['monitor'],search:'',state:'all'},new Set(['monitor'])).abnormalItems,0);
});
