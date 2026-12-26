import assert from 'node:assert/strict';
import test from 'node:test';
import protobuf from 'protobufjs';
import descriptor from 'protobufjs/ext/descriptor/index.js';
import { protobufToDescriptor } from '@mcap/support';
import { McapRecordBuilder } from '@mcap/core';
import { AnalysisEngine } from './engine';
import { DEFAULT_PROFILE } from '../common/profile';
import { screenPoints, type Curve } from '../../ui/chart';
import { compileProjection } from '../../components/recording/projection';
import {m4Rows} from '../../components/recording/query-database';
import { RecordedFile } from '../../components/recording/readers';
import { RecordingTimeIndex, timeWindow } from '../../components/recording/time-index';
import { upgradeFixture } from '../../testing/fixtures/upgrade-fixture';

test('viewport envelope keeps temporal order, peaks, transitions, gaps and duplicate boundary times', () => {
  const points: Curve['points'] = Array.from({ length: 1001 }, (_, x) => ({ x, y: 0 }));
  points[45]!.y = 42; points[65]!.y = -99; points[120]!.y = NaN;
  points[80]!.quality = points[81]!.quality = 'estimated';
  points.splice(202, 0, { x: 201, y: 17 }, { x: 201, y: -55 });
  const visible = screenPoints(points, 10, 201, 2);
  for (const i of [9,45,65,79,80,81,82,119,120,121,202,203,204]) assert(visible.includes(points[i]!), String(i));
  assert.deepEqual(visible.map(p => points.indexOf(p)), visible.map(p => points.indexOf(p)).sort((a,b) => a-b));
  assert(visible.length < 25);
  assert.deepEqual(screenPoints(points, 43, 47, 1200), points);
});

test('compiled projection matches whole embedded messages, packed lists, oneofs, maps, and missing scalar fields', () => {
  const root = protobuf.parse('syntax="proto3"; message Sub { repeated double times=1; uint64 stamp=2; } message Sample { Sub sub=1; int32 count=2; oneof choice { int32 picked=3; } map<string, Sub> lookup=4; }').root;
  const type = root.lookupType('Sample');
  const encoded = type.encode(type.fromObject({ sub: { times: [0,3], stamp: '18446744073709551615' }, count: 0, picked: 0, lookup: { x:{ times:[.5] } } })).finish();
  assert.deepEqual(compileProjection(type, ['count'], true)(encoded), {});
  const bytes = Uint8Array.from([...encoded, 0x10, 0]); // An explicitly recorded zero in field 2.
  assert.deepEqual(compileProjection(type, ['sub','count','missing'], true)(bytes), { sub: { times:[0,3],stamp:'18446744073709551615' },count:0 });
  const full = type.toObject(type.decode(bytes), { longs: String, defaults: false });
  for (const paths of [['sub.times[0]'], ['sub.times'], ['picked'], ['lookup.x']]) assert.deepEqual(compileProjection(type, paths, true)(bytes), full);
  assert.deepEqual(compileProjection(type, ['sub.stamp'], true)(bytes), { sub:{stamp:'18446744073709551615'} });
  assert.deepEqual(compileProjection(type, ['count'], true)(Uint8Array.of(18, 1, 0)), {});
});

test('shared index includes both ends of a zero-width window and all tied messages across files', () => {
  const ref = (file: number, chunk: number, time: bigint) => ({ file, chunk, time, entry:0, channel:'c', id:file+':'+chunk });
  const refs = [ref(1,2,5n),ref(0,7,9n),ref(0,3,5n),ref(0,1,5n)];
  const index = new RecordingTimeIndex(refs, 2);
  const t = (r: typeof refs[number]) => Number(r.time);
  assert.deepEqual(index.all.slice(...timeWindow(index.all,5,5,t)).map(r=>r.id), ['0:1','0:3','1:2']);
  assert.deepEqual(index.perFile[0]!.slice(...timeWindow(index.perFile[0]!,6,undefined,t)).map(r=>r.id),['0:7']);
  assert.deepEqual(refs.map(r=>r.id), ['1:2','0:7','0:3','0:1']);
});

test('MCAP fast scan reports a damaged chunk CRC and preserves the final progress event', async () => {
  const fixture = await upgradeFixture(), bytes = new Uint8Array(await fixture.arrayBuffer());
  const view = new DataView(bytes.buffer);
  let offset = 8;
  while (bytes[offset] !== 6) offset += 9 + Number(view.getBigUint64(offset+1, true));
  const crc = offset + 9 + 24;
  view.setUint32(crc, view.getUint32(crc,true) === 1 ? 2 : (view.getUint32(crc,true) ^ 1), true);
  const blob = new Blob([bytes]), reader = new RecordedFile({name:'crc.mcap',size:blob.size,slice:(a,b)=>blob.slice(a,b)},0);
  const progress: number[] = [];
  await reader.scan(()=>{}, fraction=>progress.push(fraction), ()=>false);
  assert(reader.warnings.some(w=>JSON.stringify(w).includes('CRC')));
  assert.equal(progress[0],0); assert.equal(progress.at(-1),1);
});

test('a type-only source starts indexing when a late embedded schema resolves a channel', async () => {
  const schemaText = 'syntax="proto2"; package late; message Sample {optional uint32 seq=1;}';
  const root = protobuf.parse(schemaText).root, type = root.lookupType('late.Sample');
  const encoded = (descriptor as any).FileDescriptorSet.encode(protobufToDescriptor(root as any)).finish();
  const records = new McapRecordBuilder();
  records.writeMagic();
  records.writeHeader({ profile: '', library: 'test' });
  records.writeChannel({ id: 1, schemaId: 1, topic: '/late', messageEncoding: 'protobuf', metadata: new Map() });
  function append(seq: number) {
    records.writeMessage({ channelId: 1, sequence: seq, logTime: BigInt(seq), publishTime: BigInt(seq), data: type.encode({ seq }).finish() });
  }
  append(1);
  records.writeSchema({ id: 1, name: 'late.Sample', encoding: 'protobuf', data: encoded });
  append(2);
  records.writeDataEnd({ dataSectionCrc: 0 });
  records.writeMagic();
  const blob = new Blob([new Uint8Array(records.buffer)]);
  const profile = structuredClone(DEFAULT_PROFILE);
  Object.assign(profile.sources.control, { topics: [], type: 'late.Sample', sequence: 'seq' });
  const engine = new AnalysisEngine(profile);
  const result = await engine.open([{ name: 'late.mcap', size: blob.size, slice: (a, b) => blob.slice(a, b) }],
    () => {}, { name: 'project', files: [{ path: 'sample.proto', file: new Blob([schemaText]) }] });
  assert.equal(result.totalMessages, 2);
  assert.deepEqual(result.cycles.map(c => c.seq), [2]);
});


test('batched DuckDB M4 keeps the earliest equal extremum, gaps and each independent series', async () => {
  const y=Float64Array.from([4,1,1,9,9,4, NaN,NaN, 0,-Infinity,Infinity,0]);
  const rows=await m4Rows({y,column:new Int32Array(y.length),run:Uint32Array.from([1,1,1,1,1,1,2,2,3,3,3,3])});
  assert.deepEqual(Array.from(rows),[0,1,3,5,6,7,8,9,10,11]);
});

test('consumed lookup agrees for singleton, tiled and repeated-clock groups', async () => {
  const {MessageIndex} = await import('../../components/recording/message-index');
  const index = new MessageIndex();
  const header = (sequence_num:number,timestamp_sec:number) => ({sequence_num,timestamp_sec});
  const add = (seq:number,stamp:number,file:number,entry:number) => {
    const item = {id:file+':'+entry,file,entry,role:'chassis',channel:'chassis',chunk:0,time:BigInt(entry),seq,stamp};
    index.add(item);
    return item;
  };
  const first=add(1,0,0,0), local=add(1,0,1,1), second=add(2,3,0,3);
  add(2,2,0,2);
  add(3,7,0,6);
  add(3,7,0,5);
  const fourth=add(4,5,0,8);
  index.add({...first,id:'control',role:'control',consumedHeaders:{chassis:header(2,3)}});
  await index.prepare(DEFAULT_PROFILE);
  const file=new RecordedFile(new File([],'empty.mcap'),0);
  file.message=async ref=>({entry:ref.entry});
  const files=[file];
  const find=(seq:number,t:number,file=0)=>index.consumed(DEFAULT_PROFILE,files,'chassis',header(seq,t),file);
  assert.equal(await find(1,0),first);
  assert.equal(await find(1,0,1),local);
  assert.equal(await find(1,1e-6),undefined);
  assert.equal(await find(2,3),second);
  assert.equal(await find(3,7),'ambiguous');
  assert.equal(await find(4,5),fourth);
});

test('ordered M4 buckets preserve first extrema and the unsorted fallback preserves row order', async () => {
  const y=Float64Array.from([5,7,7,2,3,5, 0,2,2,1,4,0]);
  const run=Uint32Array.from(y,()=>1);
  const column=Int32Array.from(y,(_,i)=>i<6 ? 0 : 1);
  const ordered=await m4Rows({y,run,column});
  assert.deepEqual([...ordered],[0,1,3,5,6,10,11]);
  const reversed=Int32Array.from(column,c=>1-c);
  assert.deepEqual(await m4Rows({y,run,column:reversed}),ordered);
});

test('ordered sampling matches DuckDB for tied extrema, non-finite runs and reversed columns',async()=>{
  let seed=2743;
  const random=()=>(seed=(Math.imul(seed,1664525)+1013904223)>>>0);
  for(let round=0;round<12;round++){
    const n=22500, values=[NaN, Infinity, -Infinity,0,-0,2,2,4,-2];
    const y=Float64Array.from({length:n},()=>values[random()%values.length]!);
    const run=Uint32Array.from(y,(_,i)=>Math.floor(i/1500));
    const column=Int32Array.from(y,(_,i)=>Math.floor((i%1500)/(3+round)));
    const forward=await m4Rows({run,column,y});
    // Reverse labels without changing the physical membership of any group.
    const fallback=await m4Rows({run,column:column.map(c=>-c),y});
    assert.deepEqual(forward,fallback);
  }
});

test('record time sort preserves nanoseconds, numeric physical locations and stable ties',async()=>{
  const {orderRecordingRefs}=await import('../../components/recording/query-database');
  const record=(id:string, file:number, chunk:number, entry:number, t=0n)=>({
    id,file,chunk,entry,channel:'4',time:18446744073709551614n+t,
  });
  const rows=[record('late',0,0,0,1n),record('file',2,0,0),record('ten',0,10,1),
    record('first',0,2,1),record('tie',0,2,1),record('next',0,2,3)];
  const ids=rows.map(r=>r.id);
  assert.deepEqual((await orderRecordingRefs(rows)).map(r=>r.id),['first','tie','next','ten','file','late']);
  assert.deepEqual(rows.map(r=>r.id),ids);
});
