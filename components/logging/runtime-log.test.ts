import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import createGlog from './prebuilt/glog.mjs';
import { defaultLogSettings, logLevels, readLogSettings, type LogEntry, type LogLevel } from './runtime-log';
import { LogStore, compressEntries, decompressEntries, expiredBlocks, type BlockInfo } from './log-store';
import { message } from '../../base/i18n/i18n';

test('glog 0.7.1 emits through the native sink, filters all four thresholds and delivers FATAL before abort', async () => {
  const binary = await readFile(new URL('./prebuilt/glog.wasm', import.meta.url));
  for (let threshold = 0; threshold <= 3; threshold++) {
    const received: [number,string][] = [];
    const glog = await createGlog({ wasmBinary: binary, locateFile: (name: string) => name, printErr() {},
      deliver: (severity: number, text: string) => received.push([severity, text]) });
    glog._initialize_log();
    const write = (severity: number) => glog.ccall('write_log', null, ['number','number','string'], [threshold, severity, '原生 ' + severity]);
    for (let severity = 0; severity < 3; severity++) write(severity);
    assert.throws(() => write(3), WebAssembly.RuntimeError);
    assert.deepEqual(received, [0,1,2,3].slice(threshold).map(i => [i, '原生 ' + i]));
  }
});
test('log settings migrate missing configuration, preserve null and reject invalid limits', () => {
  assert.deepEqual(readLogSettings(undefined), defaultLogSettings);
  for (const bad of [{ maxMiB: 0 }, { days: -1 }, { sessions: 1.1 }, { level: 'DEBUG' }, { persist: 1 }]) assert.throws(() => readLogSettings(bad));
  assert.deepEqual(readLogSettings({ persist: true, days: 7, sessions: 4 }), { ...defaultLogSettings, persist: true, days: 7, sessions: 4 });
});
test('session and history block representation is gzip with lossless UTF-8 and compressed byte accounting', async () => {
  const rows: LogEntry[] = Array.from({ length: 45 }, (_, seq) => ({ time: 100 + seq, started: 100, source: 'analysis', level: 'INFO',
    session: 's1', seq, message: '控制周期就绪', notice: message('控制周期就绪'), context: { seq } }));
  const block = await compressEntries(rows);
  assert.deepEqual([...new Uint8Array(await block.blob.slice(0, 2).arrayBuffer())], [31,139]);
  assert.deepEqual(block.levelCounts, { INFO: rows.length });
  assert(block.size < JSON.stringify(rows).length); assert.equal(block.size, block.blob.size);
  assert.deepEqual(await decompressEntries(block.blob), rows);
});

test('display severity pages skip nonmatching blocks and preserve order, scope and the full export snapshot', async () => {
  const store = new LogStore('current', 'unused-session-storage', defaultLogSettings);
  const original: LogEntry[] = [];
  const addBlock = async (levels: LogLevel[]) => {
    for (const level of levels) {
      const seq = original.length + 1;
      const row: LogEntry = { session:'current', started:1, seq, time:seq, level, source:'page', message:'row', notice:message('row') };
      store.append(row); original.push(row);
    }
    await store.flush();
  };
  await addBlock(['FATAL', 'ERROR']);
  const mixed: LogLevel[] = Array.from({length:84}, (_, i) => i % 3 === 0 ? 'INFO' : i % 3 === 1 ? 'WARNING' : 'ERROR');
  for (let i = 0; i < 3; i++) await addBlock(mixed);
  for (let i = 0; i < 2; i++) await addBlock(Array<LogLevel>(85).fill('INFO'));
  const page = (levels: LogLevel[], before?: string, scope = 'current') => store.page(scope, before, new Set(levels), () => true);
  const selected: LogLevel[] = ['WARNING', 'ERROR'];
  const latest = await page(selected);
  assert(latest.hasOlder && latest.first);
  const older = await page(selected, latest.first);
  assert(!older.hasOlder);
  assert.deepEqual([...older.entries, ...latest.entries], original.filter(row => selected.includes(row.level)));
  assert.deepEqual((await page(['FATAL'], undefined, 'all')).entries, [original[0]]);
  assert.deepEqual((await page([], undefined, 'all')).entries, []);
  assert.deepEqual((await page([...logLevels], undefined, 'missing')).entries, []);
  const exported = await Promise.all((await store.snapshot('all')).map(b => decompressEntries(b.blob)));
  assert.deepEqual(exported.flat(), original);
});
test('age, session count and compressed capacity intersect, removing old sessions before the current tail', () => {
  const now = 10 * 86400000;
  const block = (session: string, started: number, first: number, size: number): BlockInfo => ({
    id: session + first, session, started, endTime: started, first, count: 1, size });
  const blocks = [block('old', 2, 0, 1200), block('past', now-9000, 0, 100000), block('current', now, 1, 700000), block('current', now, 2, 600000)];
  const policy = { ...defaultLogSettings, persist: true, maxMiB: 1, days: 2, sessions: 2 };
  assert.deepEqual([...expiredBlocks(blocks, policy, 'current', now)].sort(), ['current1','old0','past0']);
  assert.deepEqual([...expiredBlocks(blocks, { ...policy, maxMiB: 2, days: null, sessions: 1 }, 'current', now)].sort(), ['old0','past0']);
});

test('a session alone rolls at the compressed byte limit and a clear ordered behind a pending flush keeps later entries', async () => {
  const policy = { ...defaultLogSettings, maxMiB: 1 };
  const store = new LogStore('current', 'unused-session-storage', policy);
  let seq = 0;
  const append = (value: string) => store.append({ level:'INFO', source:'page', started:1, time:2, session:'current',
    seq:++seq, message:value, notice:message('fixture') });
  for (let i = 0; i < 75; i++) append(randomBytes(20000).toString('base64'));
  await store.flush();
  const blocks = await store.snapshot('current');
  assert(blocks[0].first > 1);
  assert(blocks.reduce((bytes,b) => bytes+b.size,0) <= 1048576);
  assert.equal(blocks.reduce((n,b) => n+b.count,0) + store.dropped, 75);
  append('before clear');
  const cleared = store.clear('all', () => {});
  append('after clear');
  await cleared;
  const left = await store.snapshot('all');
  assert.deepEqual((await Promise.all(left.map(b=>decompressEntries(b.blob)))).flat().map(e=>e.message), ['after clear']);
});

test('overlapping button tasks keep their own duration, status and activation key', async () => {
  const { ButtonTiming, trackButtonWork } = await import('../../analyzer/webui/logging/button-timing');
  const { installLogWriter } = await import('./runtime-log');
  const events: import('./runtime-log').LogEvent[] = [];
  installLogWriter(event => events.push(event), 'page');
  const first = new ButtonTiming('分析区间', '统计分析', 'keyboard', 'Enter');
  let resume!: () => void;
  const pending = new Promise<void>(resolve => { resume = resolve; });
  trackButtonWork(pending, first);
  first.end();
  const other = new ButtonTiming('打开数据包', '工作区', 'pointer');
  const end = other.hold();
  other.pickerWait(0); other.end(); end('cancelled'); end();
  assert.equal(events.length, 1);
  assert.equal(events[0].context?.actionId, other.id);
  assert.equal(events[0].context?.pickerWaitMs, 0);
  assert.equal(events[0].context?.outcome, 'cancelled');
  resume(); await pending;
  assert.equal(events.length, 2);
  assert.equal(events[1].context?.actionId, first.id);
  assert.equal(events[1].context?.key, 'Enter');
  assert.equal(events[1].context?.outcome, 'finished');
  assert(Number.isFinite(events[1].context?.durationMs));
  first.hold()('cancelled'); first.end(); assert.equal(events.length, 2);
  const failed = new ButtonTiming('复算', 'MPC', 'pointer');
  const rejected = trackButtonWork(Promise.reject(Error('solver error')), failed);
  failed.end(); await assert.rejects(rejected);
  assert.equal(events[2].context?.outcome, 'failed');
});
