import assert from 'node:assert/strict';
import test from 'node:test';
import { DEFAULT_PROFILE, validateProfile } from '../../../analyzer/common/profile';
import { readTiming } from './timing';
import type { Channel, Message } from '../../contracts/types';

const origin = 1700000000000000000n;

function recording(entries: Array<{ topic: string; type: string; message: Message; fields?: string[] }>) {
  const channels = new Map<string, Channel>();
  for (const [i, entry] of entries.entries()) {
    channels.set(String(i), { id: '0:' + i, topic: entry.topic, type: entry.type, schemaId: String(i), encoding: 'protobuf' });
  }
  const file = {
    channels,
    fields: (channel: string) => entries[Number(channel)].fields ?? [],
    message: async (ref: { entry: number }) => entries[ref.entry].message,
  };
  const refs = entries.map((_, i) => ({ file: 0, channel: String(i), chunk: 0, entry: i, time: origin + BigInt(i) * 1000000000n, id: '0:' + i }));
  return { file, refs };
}

test('runtime timing distinguishes native durations, report windows and unmeasured components', async () => {
  const summary = (average: number, maximum: number, count: number) => ({
    latency_name: '/century/localization',
    latency_stat: { min_duration: '0', max_duration: String(maximum), aver_duration: String(average), sample_size: count },
  });
  const { file, refs } = recording([
    { topic: '/century/control', type: 'century.control.ControlCommand', message: {
      latency_stats: { total_time_ms: 0, controller_time_ms: [3] },
      debug: { simple_mpc_debug: { raw_input_debug: { solver_status: { attempted: true, latest_preparation_time_ms: 1, latest_feedback_time_ms: 2, total_optimization_time_ms: 9 } } } },
    } },
    { topic: '/century/planning', type: 'century.planning.ADCTrajectory', message: {
      latency_stats: { init_frame_time_ms: 2, task_stats: [{ name: 'Path Optimizer', time_ms: 5 }] },
    } },
    { topic: '/century/planning/cilqr_debug', type: 'century.planning.CilqrDebugInfo', message: { timing: { backward_pass_ms: 7 } } },
    { topic: '/century/planning/cilqr_metrics', type: 'century.planning.CilqrMetrics', message: { has_metrics: false, planning_time_ms: 0 } },
    { topic: '/century/common/latency_records', type: 'century.common.LatencyRecordMap', message: {
      module_name: '/century/perception',
      latency_records: [
        { begin_time: origin.toString(), end_time: (origin + 1500000n).toString() },
        { begin_time: (origin + 5n).toString(), end_time: origin.toString() },
      ],
    } },
    { topic: '/century/common/latency_reports', type: 'century.common.LatencyReport', message: {
      modules_latency: { latency_track: [summary(2000000, 5000000, 10)] },
      e2es_latency: { latency_track: [{ ...summary(9000000, 10000000, 40), latency_name: 'E2E' }] },
    } },
    { topic: '/century/common/latency_reports', type: 'century.common.LatencyReport', message: {
      modules_latency: { latency_track: [summary(6000000, 8000000, 30)] },
    } },
    { topic: '/century/prediction', type: 'century.prediction.PredictionObstacles', message: {
      header: { module_name: 'SimPrediction' }, start_timestamp: 10, end_timestamp: 15,
    } },
    { topic: '/test/local', type: 'sample.Sensor', fields: ['latency_stats.total_time_ms'], message: { latency_stats: { total_time_ms: 8 } } },
    { topic: '/test/function', type: 'sample.Stage', message: { debug: { compute_us: 1250 } } },
  ]);
  // The two aggregation windows are published on the same physical channel.
  refs[6].channel = refs[5].channel;
  const profile = validateProfile({ ...DEFAULT_PROFILE, timingSignals: [{
    topic: '/test/function', path: 'debug.compute_us', label: '额外函数', component: '控制', group: 'control', unit: 'us',
  }] });
  const result = await readTiming([file], refs, profile, origin, 0, undefined, undefined, () => {}, () => false);
  const rows = result.series;
  const field = (path: string) => rows.find(r => r.path === path);
  assert.equal(rows.find(r => r.component === '控制' && r.group === 'component')?.mean, 0);
  assert.equal(field('latency_stats.controller_time_ms[0]')?.mean, 3);
  assert.equal(rows.find(r => r.label === 'Path Optimizer')?.mean, 5);
  assert.equal(field('timing.backward_pass_ms')?.mean, 7);
  assert.equal(field('planning_time_ms'), undefined);
  assert.equal(rows.find(r => r.component === '感知')?.mean, 1.5);
  assert.equal(rows.find(r => r.component === '感知')?.count, 1);
  const report = rows.find(r => r.report)!;
  assert.equal(report.mean, 5);
  assert.equal(report.calls, 40);
  assert.equal(report.max, 8);
  assert.equal(report.p95, undefined);
  assert.equal(result.components.includes('E2E'), false);
  assert.equal(result.components.includes('预测'), true);
  assert(!rows.some(r => r.component === '预测'));
  assert.equal(rows.find(r => r.topic === '/test/local')?.mean, 8);
  assert.equal(field('debug.compute_us')?.mean, 1.25);
  assert.equal(result.end, 9);
  assert.equal(result.unreadable, 0);
});

test('window filtering counts original timing samples and chart thinning retains spikes', async () => {
  const samples = Array.from({ length: 3100 }, (_, i) => ({
    begin_time: origin.toString(), end_time: (origin + BigInt(i === 1279 ? 80000000 : 1000000)).toString(),
  }));
  const { file, refs } = recording([
    { topic: '/latency', type: 'fixture.LatencyRecordMap', message: { module_name: 'loc', latency_records: samples } },
    { topic: '/latency', type: 'fixture.LatencyRecordMap', message: { module_name: 'other', latency_records: samples } },
  ]);
  const complete=new Map<string,import('./timing').TimingPoint[]>();
  const result = await readTiming([file], refs, DEFAULT_PROFILE, origin, 0, .5, 0, () => {}, () => false,
    undefined,(id,points)=>complete.set(id,points));
  const raw=complete.get(result.series[0].id)!;
  assert.equal(raw.length,3100);
  assert.equal(raw[1279].begin,origin.toString());
  assert.equal(raw[1279].raw,'80000000');
  assert.equal(raw[1279].ms,80);
  assert.equal(raw[1279].ref,refs[0].id);
  assert.equal(result.series.length, 1);
  assert.equal(result.series[0].count, samples.length);
  assert.equal(result.series[0].max, 80);
  assert(result.series[0].points.length <= 1400);
  assert(result.series[0].points.some(point => point.ms === 80));
  await assert.rejects(readTiming([file], refs, DEFAULT_PROFILE, origin, 2, 1, 0, () => {}, () => false), /范围无效/);
  await assert.rejects(readTiming([file], refs, DEFAULT_PROFILE, origin, 0, undefined, 0, () => {}, () => true), /已取消/);
});

test('separate indices on the same file expose only channels observed in each input', async () => {
  const { file, refs } = recording([
    { topic: '/a', type: 'test.A', fields: ['latency_stats.total_time_ms'], message: { latency_stats: { total_time_ms: 0 } } },
    { topic: '/b', type: 'test.B', fields: ['latency_stats.total_time_ms'], message: { latency_stats: { total_time_ms: 2 } } },
  ]);
  for (const [i, ref] of refs.entries()) {
    const result = await readTiming([file], [ref], DEFAULT_PROFILE, origin, 0, undefined, undefined, () => {}, () => false);
    assert.deepEqual(result.series.map(s => s.mean), [i * 2]);
  }
});

test('one field per physical channel and rule, with no payload reads for unrelated channels', async () => {
  const topic='/century/control';
  const entry={topic,type:'century.control.ControlCommand',message:{latency_stats:{total_time_ms:4}}};
  const {file,refs}=recording([entry,entry,{topic:'/other',type:'test.Unmeasured',message:{}}]);
  const rule={topic,path:'latency_stats.total_time_ms',component:'控制',label:'组件总耗时',group:'component',unit:'ms'};
  const profile=validateProfile({...DEFAULT_PROFILE,timingSignals:[rule,rule]});
  let calls=0;
  const result=await readTiming([{...file,message:async ref=>{calls++;return file.message(ref);}}],refs,profile,
    origin,0,undefined,undefined,()=>{},()=>false);
  assert.equal(calls,2);
  assert.deepEqual(result.series.map(s=>[s.channel,s.count,s.mean]),[['0',1,4],['1',1,4]]);
  assert.equal(result.end,2);
});

test('timing projections preserve zeros and repeated tasks, misses fall back to live reads', async () => {
  const {TimingIndex}=await import('./timing');
  const entries=[
    {topic:'/century/control',type:'a.ControlCommand',message:{header:{sequence_num:0},
      latency_stats:{total_time_ms:0,controller_time_ms:[1,2]}}},
    {topic:'/century/planning',type:'a.ADCTrajectory',message:{header:{sequence_num:2},
      latency_stats:{task_stats:[{name:'pass',time_ms:2},{name:'pass',time_ms:3}]}}},
    {topic:'/century/control',type:'a.ControlCommand',message:{latency_stats:{total_time_ms:4}}},
    {topic:'/century/prediction',type:'a.PredictionObstacles',message:{header:{module_name:'prediction'},
      start_timestamp:128,end_timestamp:129}},
  ];
  const {file,refs}=recording(entries);
  const index=new TimingIndex(DEFAULT_PROFILE);
  const reads:string[]=[];
  const input={...file,project:(key:string)=>{
    if(key==='2')throw Error('not available during scan');
    return entries[Number(key)]!.message;
  },message:async (ref:typeof refs[number])=>{reads.push(ref.channel);return file.message(ref);}};
  for(const ref of refs)index.capture(input,ref,file.channels.get(ref.channel)!,new Uint8Array());
  const expected=await readTiming([file],refs,DEFAULT_PROFILE,origin,0,3,undefined,()=>{},()=>false);
  const actual=await readTiming([input],refs,DEFAULT_PROFILE,origin,0,3,undefined,()=>{},()=>false,undefined,undefined,index);
  assert.deepEqual(actual,expected);
  assert.deepEqual(reads,['2','3']);
});
