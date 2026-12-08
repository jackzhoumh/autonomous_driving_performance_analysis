import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHash } from 'node:crypto';
import { McapWriter } from '@mcap/core';
import { convertRecordings } from './convert';
import { conversionModes, outputPaths, timeBounds, type ConversionInput, type ConversionOptions } from './conversion-options';
import { RecordedFile } from '../recording/readers';
import {ConversionSchema, recordedSchemas} from './conversion-schema';
import type {MessageRef} from '../contracts/types';
import { zipConversionResults } from './conversion-zip';
import { openProfileFile, sealProfileFile } from '../../analyzer/common/profile-file';
import {sampleRecord, sampleDefinition, sampleTree, evidenceCarrier, evidenceRecording, missingEvidence, integerWire, stringWire} from '../../testing/fixtures/conversion';
import { droppedRecordings, inspectRecordingGroups } from '../../analyzer/webui/conversion/conversion-directory';
import { translate } from '../../base/i18n/i18n';

const defaults: ConversionOptions = {mode:'mcap',topics:[],start:'',end:'',timeUnit:'ns',requireIndex:false,strictSchema:false,deduplicate:false};
const input = (file: File, kind: 'file'|'directory' = 'file'): ConversionInput =>
  ({file,path:file.name,format:file.name.endsWith('.mcap')?'MCAP':'record',kind});
const early = 9007199254740995n, late = 0xffffffffffffffffn;
const a = sampleRecord('a.record',[{t:late,data:[]},{t:early,data:[8,1]},{t:early,data:[8,1]},{t:0n,data:[]}]);
const b = sampleRecord('b.record.00001',[{t:early,data:[8,1]},{t:early,data:[8,129,0]},{t:0n,data:[]}]);

test('folder drops exhaust legacy pages when the handle API is missing or returns null', async () => {
  for (const modern of [{}, {getAsFileSystemHandle: async () => null}]) {
    let reads = 0;
    const leaf = (file: File) => ({isFile: true, name: file.name, file: (done: (file: File) => void) => done(file)});
    const pages = [[leaf(b)], [leaf(a)], []];
    const dir = {name: 'root', isDirectory: true, createReader: () => ({
      readEntries: (done: (entries: unknown[]) => void) => done(pages[reads++]),
    })};
    const item = { ...modern, kind: 'file', getAsFile: () => null, webkitGetAsEntry: () => dir };
    const groups = await droppedRecordings({items: [item], files: []} as unknown as DataTransfer, true, () => false);
    const result = await inspectRecordingGroups(groups, () => false);
    assert.deepEqual(result.files.map(file => file.displayPath), ['root/' + a.name, 'root/' + b.name]);
    assert.equal(reads, 3);
    assert.deepEqual(result.issues, []);
  }
});

test('directory access errors identify the failing path, keep siblings and distinguish empty folders', async () => {
  const legacy = {name: 'denied', isDirectory: true, createReader() { assert.fail('retried denied handle'); }};
  const modernItem = (name: string, handle: () => Promise<unknown>) => ({
    kind: 'file', getAsFile: () => null, webkitGetAsEntry: () => ({...legacy, name}), getAsFileSystemHandle: handle,
  });
  const denied = modernItem('denied', async () => { throw new DOMException('denied', 'NotAllowedError'); });
  const root = modernItem('root', async () => ({ name: 'root', kind: 'directory', async *values() {
    yield {kind: 'file', name: a.name, getFile: () => a};
    yield {kind: 'directory', name: 'sub', async *values() {
      yield {kind: 'file', name: 'failed.record', getFile: () => { throw new DOMException('gone', 'NotFoundError'); }};
    }};
  }}));
  const empty = modernItem('empty', async () => ({name: 'empty', kind: 'directory', async *values() {}}));
  const legacyError = {kind: 'file', getAsFile: () => null, webkitGetAsEntry: () => ({isDirectory: true, name: 'old',
    createReader: () => ({readEntries: (_done: unknown, fail: (e: Error) => void) => fail(new DOMException('bad uri', 'EncodingError'))}),
  })};
  const direct = {kind: 'file', getAsFile: () => b};
  const groups = await droppedRecordings({items: [root, denied, legacyError, empty, direct], files: []} as unknown as DataTransfer, true, () => false);
  const result = await inspectRecordingGroups(groups, () => false);
  assert.deepEqual(result.files.map(file => file.path), [b.name]);
  const errors = result.issues.map(issue => translate(issue, 'en'));
  assert.match(errors[0], /root\/sub\/failed\.record.*Add folder/);
  assert.match(errors[1], /denied.*Add folder/);
  assert.match(errors[2], /old.*Add folder/);
  assert.match(errors[3], /No matching.*empty/);
});
test('ZIP downloads keep empty files, reject invalid entry names and propagate read failures', async () => {
  const progress: number[] = [], file = { path:'run/空文件.mcap', blob:new Blob([]) };
  const zip = await zipConversionResults([file], value => progress.push(value));
  assert.equal(zip.name,'空文件.mcap.zip');
  assert.equal(zip.blob.type,'application/zip');
  assert.equal(progress.at(-1),1);
  await assert.rejects(zipConversionResults([],()=>{}),/没有可下载/);
  for (const path of ['/bad','../bad','folder\\bad','C:/bad','a//b']) {
    await assert.rejects(zipConversionResults([{...file,path}],()=>{}),/无效输出路径/);
  }
  const unreadable = new Blob(['data']);
  unreadable.stream = () => new ReadableStream({ start(controller) { controller.error(Error('unreadable output')); } });
  await assert.rejects(zipConversionResults([{...file,blob:unreadable}],()=>{}),/unreadable output/);
});
async function convert(inputs: ConversionInput[], settings: Partial<ConversionOptions> = {}) {
  const outputs = new Map<string,Uint8Array<ArrayBuffer>[]>();
  const stats = await convertRecordings(inputs,{...defaults,...settings}, name => {
    let offset = 0n; const parts: Uint8Array<ArrayBuffer>[] = [];
    outputs.set(name,parts);
    return {position:()=>offset, async write(bytes) {offset += BigInt(bytes.length);parts.push(Uint8Array.from(bytes));},
      async replaceHeader(bytes) {parts[0]=Uint8Array.from(bytes);} };
  },()=>{},()=>false);
  return {stats,files:[...outputs].map(([name,bytes])=>new File(bytes,name))};
}
async function read(file:File) {
  const rows: [string,bigint,number[]][] = [];
  const reader = new RecordedFile(file,0);
  await reader.scan((ref,bytes,ch)=>rows.push([ch.topic,ref.time,[...bytes]]),()=>{},()=>false,{requireIndex:true});
  return {rows,reader};
}
test('conversion keeps exact wire bytes, chronological uint64 ties, and earliest-file multiplicity',async()=>{
  const all = await convert([input(a),input(b)],{mode:'merge'});
  assert.deepEqual(all.stats,{read:7,written:7,filtered:0,skipped:0,deduplicated:0,warnings:[]});
  const exact = await convert([input(a),input(b)],{mode:'merge',deduplicate:true});
  const {rows} = await read(exact.files[0]);
  assert.deepEqual(rows.map(([,t,bytes])=>[t,bytes]),[[0n,[]],[early,[8,1]],[early,[8,1]],[early,[8,129,0]],[late,[]]]);
  const restored = await convert([input(exact.files[0])],{mode:'record',start:String(early),end:String(early)});
  assert.deepEqual((await read(restored.files[0])).rows,rows.slice(1,4));
  assert.deepEqual((await convert([input(a)],{end:'0'})).stats,{read:4,written:1,filtered:3,skipped:0,deduplicated:0,warnings:[]});
  assert.equal((await convert([input(a)],{start:'1',end:'2'})).stats.written,0);
});
test('folder and file selection, shard paths, exact relative bounds and invalid data',async()=>{
  assert.deepEqual(conversionModes([input(a),input(b,'directory')]),['separate']);
  assert.deepEqual(outputPaths([input(a),{...input(b,'directory'),path:'night/'+b.name}],'separate'),['a.mcap','night/b.00001.mcap']);
  assert.deepEqual(timeBounds({timeUnit:'relative',start:'0.000000001',end:'0.000000001'},early),{start:early+1n,end:early+1n});
  assert.throws(()=>timeBounds({timeUnit:'ns',start:String(late+1n),end:''},0n));
  await assert.rejects(convert([input(a)],{requireIndex:true}),/索引/);
  await assert.rejects(convert([input(a),input(a)],{mode:'separate'}),/重名/);
  await assert.rejects(convert([input(new File([a.slice(0,-1)],a.name))]),/越界|截断/);
  await assert.rejects(convert([input(new File([a.slice(0,100)],a.name))]),/截断/);
  const onlyBad = input(sampleRecord('bad.record',[{t:1n,data:[8,128]}]));
  for (const mode of ['mcap', 'record'] as const) {
    const { files, stats } = await convert([onlyBad], {mode});
    const { rows, reader } = await read(files[0]);
    assert.deepEqual(rows, []); assert.equal(reader.channels.size, 0);
    assert.equal(stats.skipped, 1); assert.equal(stats.warnings.length, 1);
    assert.match(translate(stats.warnings[0].reason, 'en'), /1 ns/);
  }
  const bytes=new Uint8Array(await (await convert([input(a)])).files[0].arrayBuffer());
  const view=new DataView(bytes.buffer);
  for(let offset=8;offset<bytes.length-8;offset+=9+Number(view.getBigUint64(offset+1,true))) {
    if(bytes[offset]===15){bytes[offset+9]^=0x40;break;}
  }
  await assert.rejects(convert([input(new File([bytes],'bad-crc.mcap'))],{mode:'record'}),/CRC/);
});
test('compatible coverers use an existing schema, strict conflicts skip the original topic, incompatible topics receive deterministic suffixes',async()=>{
  const version = (type:number, extra=false) => input(sampleRecord(type+'.record',[{t:early,data:[]}],
    [{topic:'/packet',type:'example.Packet',schema:sampleTree(sampleDefinition('Packet',type,extra))}]));
  const original=version(5), extended=version(5,true), changed=version(9);
  const compatible=await convert([original,extended],{mode:'merge',deduplicate:true});
  assert.deepEqual((await read(compatible.files[0])).rows.map(row=>row[0]),['/packet','/packet']);
  const strict = await convert([original,extended],{mode:'merge',strictSchema:true});
  assert.equal(strict.stats.skipped, 2); assert.equal(strict.stats.warnings.length, 1);
  assert.match(translate(strict.stats.warnings[0].reason), /冲突/);
  assert.equal((await read(strict.files[0])).reader.channels.size, 0);
  const split=await convert([changed,original],{mode:'merge'});
  const channels=[...(await read(split.files[0])).reader.channels.values()];
  assert.equal(channels.length,2);
  for (const c of channels) assert.match(c.topic,/^\/packet\/__schema_[\da-f]{12}$/);
  const def=sampleDefinition(); const explicit=sampleDefinition();
  Object.assign(explicit.messageType[0].field[0],{defaultValue:'0'});
  const first=await ConversionSchema.parse('example.Packet',sampleTree(def),true);
  const second=await ConversionSchema.parse('example.Packet',sampleTree(explicit),true);
  assert(first.covers(second)); assert(second.covers(first));
});
test('missing descriptors use an unselected carrier in the same file, and never a neighboring file',async()=>{
  const missing={topic:'/missing',type:'example.Packet',schema:new Uint8Array()};
  const carrier=sampleDefinition('Carrier');
  const file=sampleRecord('donor.record',[{topic:'/missing',t:0n,data:[]}],[missing,
    {topic:'/carrier',type:'example.Carrier',schema:sampleTree({...carrier,dependency:['Packet.proto']},[sampleDefinition()])}]);
  assert.equal((await convert([input(file)],{topics:['/missing']})).stats.written,1);
  const isolated = await convert([input(sampleRecord('alone.record',[],[missing])),input(a)],{mode:'merge'});
  assert.equal(isolated.stats.written, 4); assert.equal(isolated.stats.warnings[0].skipped, 0);
  assert.match(translate(isolated.stats.warnings[0].reason, 'en'), /Missing same-file descriptor for example.Packet/);
});

test('a late payload failure removes the complete original topic only in its output, before deduplication', async () => {
  const channels = ['/keep','/bad'].map(topic => ({ topic, type:'example.Packet', schema:sampleTree(sampleDefinition()) }));
  const row = (topic:string,t:bigint,data=[8,1]) => ({ topic,t,data });
  const first = input(sampleRecord('first.record',[row('/keep',0n),row('/bad',4n),row('/keep',6n)],channels));
  const last = input(sampleRecord('last.record',[row('/bad',4n),row('/keep',6n),row('/bad',9n,[0])],channels));
  const merged = await convert([first,last],{mode:'merge',start:'1',deduplicate:true});
  const {warnings,...counts} = merged.stats;
  assert.deepEqual(counts,{read:6,filtered:1,skipped:3,deduplicated:1,written:1});
  assert.deepEqual(warnings.map(w=>[w.output,w.source,w.topic,w.skipped]),[['merged.mcap','last.record','/bad',3]]);
  const {rows, reader} = await read(merged.files[0]);
  assert.deepEqual(rows,[['/keep',6n,[8,1]]]);
  const summary = await reader.mcapIndex();
  assert.deepEqual([...summary.channelsById.values()].map(c=>c.topic),['/keep']);
  const entry = await summary.readMetadata({name:'cyber_record.merge.v1'}).next();
  assert(!entry.done);
  const metadata = entry.value.metadata;
  assert.equal(JSON.parse(metadata.get('skipped_topics')!)['/bad'].source,'last.record');
  assert.deepEqual(JSON.parse(metadata.get('sources')!).map((s:any)=>s.skipped_messages),[1,2]);
  assert(JSON.parse(metadata.get('schema_map')!).every((c:any)=>c.original_topic==='/keep'));
  const batch = await convert([first,last],{mode:'separate',start:'1'});
  assert.equal(batch.stats.skipped,2); assert.equal(batch.stats.warnings.length,1);
  assert.equal(batch.stats.warnings[0].output,'last.mcap');
  assert.deepEqual((await read(batch.files[0])).rows.map(r=>r[0]),['/bad','/keep']);
  assert.deepEqual((await read(batch.files[1])).rows.map(r=>r[0]),['/keep']);
  const bounded = await convert([first,last],{mode:'merge',end:'6'});
  assert.equal(bounded.stats.written,5); assert.deepEqual(bounded.stats.warnings,[]);
});

test('bundled roots require unambiguous imports from their own shard and preserve empty declarations', async () => {
  const headerPath = 'modules/common/proto/header.proto', rootPath = 'modules/planning/proto/lane_borrow_response.proto';
  const header = {name:headerPath,package:'century.common',messageType:[{name:'Header'}]};
  const missing = {topic:'/response',type:'century.planning.BorrowResponse',schema:new Uint8Array()};
  const carrier = {topic:'/header',type:'century.common.Header',schema:sampleTree(header)};
  const broken = {...carrier,topic:'/broken',schema:new Uint8Array([255])};
  const good = input(sampleRecord('good.record',[],[missing,carrier,broken]));
  const single = await convert([good],{topics:['/response']});
  assert.deepEqual(single.stats.warnings,[]);
  const summary = await (await read(single.files[0])).reader.mcapIndex();
  const [channel] = summary.channelsById.values();
  assert.equal(channel.topic,'/response');
  assert.equal(channel.metadata.get('cyber_record.bundled_root'),rootPath);
  const another = {...carrier,topic:'/other',schema:sampleTree({...header,messageType:[...header.messageType,{name:'Another'}]})};
  for (const declarations of [[missing], [missing,carrier,another], [missing,carrier,
    {topic:'/occupied',type:'example.Other',schema:sampleTree({...sampleDefinition('Other'),name:rootPath})}]]) {
    const failed = await convert([good,input(sampleRecord('bad.record',[],declarations))],{mode:'merge',topics:['/response']});
    assert.equal(failed.stats.warnings.length,1);
    assert.equal(failed.stats.warnings[0].source,'bad.record');
    assert.equal((await read(failed.files[0])).reader.channels.size,0);
  }
});

test('required fields, undeclared record topics and promoted target schemas are checked within the chosen range', async () => {
  const required = sampleDefinition();
  required.messageType[0].field[0].label=2;
  const f = input(sampleRecord('required.record',[{t:1n,data:[],topic:'/unknown'},{t:2n,data:[8,0]},{t:3n,data:[]}],
    [{topic:'/packet',type:'example.Packet',schema:sampleTree(required)}]));
  const within = await convert([f],{start:'2',end:'2'});
  assert.deepEqual(within.stats,{read:3,filtered:2,skipped:0,deduplicated:0,written:1,warnings:[]});
  const failed = await convert([f]);
  assert.deepEqual(failed.stats.warnings.map(w=>[w.topic,w.skipped]),[['/unknown',1],['/packet',2]]);
  const old = sampleDefinition(), newer = sampleDefinition();
  Object.assign(newer.messageType[0],{field:[...old.messageType[0].field,
    {name:'child',number:2,label:1,type:11,typeName:'.example.Child'}]});
  newer.messageType.push({name:'Child',field:[{name:'value',number:1,label:1,type:5}]});
  const v1 = input(sampleRecord('v1.record',[{t:1n,data:[18,1,128]}]));
  const v2 = input(sampleRecord('v2.record',[],[{topic:'/packet',type:'example.Packet',schema:sampleTree(newer)}]));
  const promoted = await convert([v1,v2],{mode:'merge'});
  assert.equal(promoted.stats.skipped,1); assert.equal(promoted.stats.warnings[0].source,'v1.record');
});

test('MCAP to record drops a whole bad topic and preserves representable opaque bytes and legacy declarations', async () => {
  const parts: Uint8Array<ArrayBuffer>[] = [];
  let position = 0n;
  const writer = new McapWriter({writable:{position:()=>position, async write(bytes) {
    position += BigInt(bytes.length); parts.push(Uint8Array.from(bytes));
  }}});
  await writer.start({library:'test',profile:''});
  const legacy = sampleTree(sampleDefinition());
  const schema = await ConversionSchema.parse('example.Packet',legacy,true);
  const id = await writer.registerSchema({name:schema.name, encoding:'protobuf', data:schema.bytes});
  const old = await writer.registerSchema({name:schema.name, encoding:'cyber', data:legacy});
  const channel = (topic:string,schemaId:number,messageEncoding:string) =>
    writer.registerChannel({topic,schemaId,messageEncoding,metadata:new Map()});
  const bad = await channel('/bad',id,'protobuf'), keep = await channel('/bytes',0,'raw');
  const recorded = await channel('/legacy',old,'cyber');
  const missing = await channel('/missing',0,'protobuf');
  for (const [channelId, data] of [[bad,[8,1]],[keep,[255,0]],[recorded,[8,0]],[missing,[]],[bad,[8,128]]] as const) {
    await writer.addMessage({channelId,data:Uint8Array.from(data),logTime:3n,publishTime:7n,sequence:0});
  }
  await writer.end();
  const result = await convert([input(new File(parts,'test.mcap'))],{mode:'record'});
  assert.equal(result.stats.skipped,3); assert.equal(result.stats.warnings.length,2);
  const {rows, reader} = await read(result.files[0]);
  assert.deepEqual(rows,[['/bytes',3n,[255,0]],['/legacy',3n,[8,0]]]);
  assert.deepEqual([...reader.channels.keys()],['/bytes','/legacy']);
  assert.deepEqual([...reader.originalSchema(reader.channels.get('/legacy')!)!.bytes!],[...legacy]);
});

test('topic warnings arrive once even when a later write fails the entire operation', async () => {
  const topics:string[] = [];
  const broken = input(sampleRecord('bad.record',[{t:1n,data:[0]},{t:2n,data:[0]}]));
  await assert.rejects(convertRecordings([broken],defaults,()=>({
    position:()=>0n, write:async()=>{throw Error('storage unavailable');}, replaceHeader:async()=>{},
  }),()=>{},()=>false,w=>topics.push(w.topic)),/storage unavailable/);
  assert.deepEqual(topics,['/packet']);
});
test('portable SHA-512 covers every setting and the layout while accepting formatting and unsigned v1 documents',async()=>{
  const signed = await sealProfileFile({version:1,name:'ABC',tabLayout:{tabOrder:['a','b']}});
  const expected = '{"integrity":{"algorithm":"SHA-512"},"name":"ABC","profileFileVersion":2,"tabLayout":{"tabOrder":["a","b"]},"version":1}';
  assert.equal(signed.integrity.digest,createHash('sha512').update(expected).digest('hex'));
  const json=JSON.stringify(Object.fromEntries(Object.entries(signed).reverse()),null,4);
  assert.equal((await openProfileFile(json)).legacy,false);
  assert.equal((await openProfileFile('{"version":1}')).legacy,true);
  await assert.rejects(openProfileFile(json.replace('"ABC"','"other"')),/校验失败/);
  await assert.rejects(openProfileFile(JSON.stringify({...signed,integrity:undefined})),/校验信息/);
  await assert.rejects(openProfileFile('{"name":"a","\\u006eame":"b"}'),/结构无效/);
  await assert.rejects(openProfileFile('{'),/JSON 格式/);
});

test('full-shard payload evidence and same-type consensus survive topic and time filters in all record output modes', async () => {
  const f = input(evidenceRecording());
  for (const mode of ['mcap', 'separate', 'merge', 'record'] as const) {
    const inputs = mode === 'merge' ? [f, input(sampleRecord('other.record', []))] : [input(evidenceRecording(), mode === 'separate' ? 'directory' : 'file')];
    const result = await convert(inputs, {mode, topics: ['/data', '/empty', '/list'], end: '0'});
    assert.equal(result.stats.written, 1);
    assert.equal(result.stats.filtered, 1);
    assert.equal(result.stats.skipped, 0);
    assert.deepEqual(result.stats.warnings.map(w => w.topic), ['/list']);
    const entries = result.stats.resolutions!;
    assert.equal(entries.length, 2);
    const {rows, reader} = await read(result.files[0]);
    assert.deepEqual(rows, [['/data', 0n, [16, 129, 0]]]);
    assert.deepEqual([...reader.channels.values()].map(c => c.topic).sort(), ['/data', '/empty']);
    for (const {topic, evidence} of entries) {
      assert.equal(evidence.method, topic === '/data' ? 'payload' : 'same_type');
      assert.equal(evidence.message_count, topic === '/data' ? 2 : 0);
      assert.deepEqual(evidence.evidence_topics, {'/data': 2});
      assert.equal(Object.keys(evidence.candidates).length, 2);
      assert.equal(evidence.candidates[evidence.schema_sha256].length, 2);
      if (mode === 'record') {
        const declaration = reader.originalSchema(reader.channels.get(topic)!)!;
        const schema = await ConversionSchema.parse(declaration.name, declaration.bytes!, true);
        assert.equal(createHash('sha256').update(schema.bytes).digest('hex'), evidence.schema_sha256);
      } else {
        const index = await reader.mcapIndex();
        const channel = [...index.channelsById.values()].find(c => c.topic === topic)!;
        assert.equal(createHash('sha256').update(index.schemasById.get(channel.schemaId)!.data).digest('hex'), evidence.schema_sha256);
        if (mode === 'merge') {
          const it = await index.readMetadata({name: 'cyber_record.merge.v1'}).next();
          assert(!it.done);
          assert.deepEqual(JSON.parse(it.value.metadata.get('sources')!)[0].descriptor_resolutions[topic], evidence);
        } else assert.deepEqual(JSON.parse(channel.metadata.get('cyber_record.descriptor_resolution')!), evidence);
      }
    }
  }
  const emptyOnly = await convert([f], {topics: ['/empty'], start: '10'});
  assert.equal(emptyOnly.stats.written, 0);
  assert.deepEqual(emptyOnly.stats.resolutions![0].evidence.evidence_topics, {'/data': 2});
});

test('all candidates and physical rows participate, while ambiguous nonempty peers prevent empty-channel reuse', async () => {
  const defs = [missingEvidence('/data'), missingEvidence('/peer'), missingEvidence('/empty'),
    evidenceCarrier('/fixed', 7), evidenceCarrier('/text', 9), evidenceCarrier('/int', 5)];
  const broken = input(sampleRecord('late.record', [
    {topic: '/data', t: 0n, data: integerWire}, {topic: '/data', t: 3n, data: stringWire},
    {topic: '/peer', t: 1n, data: []},
  ], defs));
  const failed = await convert([broken], {topics: ['/data', '/empty', '/peer'], end: '1'});
  assert.equal(failed.stats.skipped, 2); assert.equal(failed.stats.filtered, 1);
  assert.deepEqual(failed.stats.warnings.map(w => w.topic).sort(), ['/data', '/empty', '/peer']);
  assert.match(translate(failed.stats.warnings.find(w => w.topic === '/data')!.reason, 'en'), /0 candidate.*all 2/);
  assert.match(translate(failed.stats.warnings.find(w => w.topic === '/peer')!.reason, 'en'), /3 candidate.*all 1/);
  const peers = input(sampleRecord('peers.record', [
    {topic: '/data', t: 1n, data: integerWire}, {topic: '/peer', t: 2n, data: stringWire},
  ], defs));
  const result = await convert([peers], {topics: ['/data', '/empty', '/peer']});
  assert.deepEqual(result.stats.warnings.map(w => w.topic), ['/empty']);
  assert.equal(result.stats.written, 2);
  assert.notEqual(result.stats.resolutions![0].evidence.schema_sha256, result.stats.resolutions![1].evidence.schema_sha256);
});

test('declared peers only witness their own version and sources from another shard cannot resolve an empty topic', async () => {
  const defs = [missingEvidence('/empty'), evidenceCarrier('/a', 5, 'evidence.Target'), evidenceCarrier('/b', 9, 'evidence.Target')];
  const first = input(sampleRecord('direct.record', [{topic: '/a', t: 0n, data: [16, 1]}], defs));
  const lone = await convert([first], {topics: ['/empty']});
  assert.deepEqual(lone.stats.resolutions![0].evidence.evidence_topics, {'/a': 1});
  const invalid = input(sampleRecord('invalid.record', [{topic: '/b', t: 0n, data: integerWire}], defs));
  const empty = input(sampleRecord('empty.record', [], defs));
  for (const next of [invalid, empty]) {
    const batch = await convert([first, next], {mode: 'separate', topics: ['/empty']});
    assert.equal(batch.stats.warnings[0].source, next.path);
    assert.equal(batch.stats.resolutions!.length, 1);
    const merged = await convert([first, next], {mode: 'merge', topics: ['/empty']});
    assert.equal(merged.stats.skipped, 0); assert.equal(merged.stats.resolutions, undefined);
    assert.equal((await read(merged.files[0])).reader.channels.size, 0);
  }
});

test('resolved per-shard versions still obey strict and compatible merge policies', async () => {
  const defs = [missingEvidence('/data'), evidenceCarrier('/int', 5), evidenceCarrier('/str', 9)];
  const inputs = [integerWire, stringWire].map((data, i) => input(sampleRecord(i + '.record', [{topic: '/data', t: 1n, data}], defs)));
  const split = await convert(inputs, {mode: 'merge', topics: ['/data']});
  assert.equal(split.stats.resolutions!.length, 2);
  assert((await read(split.files[0])).rows.every(r => r[0].startsWith('/data/__schema_')));
  const strict = await convert(inputs, {mode: 'merge', topics: ['/data'], strictSchema: true});
  assert.equal(strict.stats.skipped, 2); assert.equal(strict.stats.warnings.length, 1);
  assert.equal(strict.stats.resolutions, undefined);
});

test('only conflicts read evidence and each relevant message is read at most once, including unselected witnesses', async () => {
  const file = new RecordedFile(evidenceRecording(), 0);
  const refs: MessageRef[] = [];
  await file.scan(ref => refs.push(ref), () => {}, () => false, {requireIndex: false});
  const raw = file.rawMessage.bind(file);
  const visits: string[] = [];
  file.rawMessage = async ref => { visits.push(ref.id); return raw(ref); };
  await recordedSchemas(file, new Set(['/ints']), refs, () => false, () => assert.fail());
  assert.deepEqual(visits, []);
  await recordedSchemas(file, new Set(['/data', '/empty', '/list']), refs, () => false, () => {});
  assert.deepEqual(visits, refs.map(ref => ref.id));
  file.rawMessage = async () => { throw Error('input no longer readable'); };
  await assert.rejects(recordedSchemas(file, new Set(['/empty']), refs, () => false, () => {}), /no longer readable/);
  await assert.rejects(recordedSchemas(file, new Set(['/empty']), refs, () => true, () => {}), /取消/);
});

test('bounded record encoding preserves the wire bytes of repeated ChunkBody entries', async () => {
  const {recordCodec}=await import('../recording/record-codec');
  const codec=await recordCodec();
  const rows=Array.from({length:70},(_,i)=>({channel_name:i%2?'/a':'/b',time:String(1790000000000000000n+BigInt(i)),
    content:new Uint8Array(i===33?140000:i===0?0:4100).fill(i)}));
  const expected=Buffer.concat(rows.map(row=>codec.writeChunk([row])));
  const encoded=codec.writeChunk(rows);
  assert(Buffer.from(encoded).equals(expected));
  assert.deepEqual(codec.readChunk(encoded).map(e=>[e.channel,String(e.time),e.data.byteLength]),
    rows.map(r=>[r.channel_name,r.time,r.content.byteLength]));
});
