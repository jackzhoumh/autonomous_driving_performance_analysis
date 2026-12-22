import { installLogWriter, recordLog } from '../../../components/logging/runtime-log';
import { convertRecordings, type ConversionStage } from '../../../components/conversion/convert';
import type { ConversionInput, ConversionOptions } from '../../../components/conversion/conversion-options';
import { zipConversionResults } from '../../../components/conversion/conversion-zip';
import { readConversionMetadata } from '../../../components/conversion/conversion-metadata';
import { type ConversionResultFile, cleanInterruptedConversions, ConversionStore, deleteConversionStore } from '../../../components/conversion/conversion-store';
import {message} from '../../../base/i18n/i18n';
import {recordingErrorNotice} from '../recording-error';

installLogWriter(event => self.postMessage({ runtimeLog: event }), 'conversion');

type Convert = { kind: 'convert'; inputs: ConversionInput[]; options: ConversionOptions };
export type ConversionAction = Convert | { kind: 'zip'; files: ConversionResultFile[] };
type Request = (ConversionAction | { kind: 'inspect'; input: ConversionInput } | { kind: 'cancelInspect' }) & { id: string; actionId?: number };

function reportProgress(id: string) {
  let lastProgress = 0;
  return (stage: ConversionStage | 'zip', fraction: number) => {
    if (performance.now() - lastProgress < 100 && fraction < 1) return;
    lastProgress = performance.now();
    self.postMessage({ id, stage, fraction });
  };
}
async function run(data: Convert & { id: string }, task: { request: string; operation: string; actionId?: number }, started: number) {
  let store: ConversionStore | undefined;
  let result: object;
  try {
    store = await ConversionStore.open(data.id);
    const counts = await convertRecordings(data.inputs, data.options, path => store!.create(path), reportProgress(data.id), () => false,
      warning => {
        recordLog('WARNING', message('转换已跳过话题。{0}', warning.reason), { request: data.id, topic: warning.topic, source: warning.source, output: warning.output });
        self.postMessage({ id: data.id, warning });
      });
    const files = await store.results();
    result = { counts, files };
  } catch (reason) { result = {error: await recordingErrorNotice(reason)}; }
  finally { store?.close(); }
  if (store) {
    try { await deleteConversionStore(data.id); }
    catch (error) { result = {error: await recordingErrorNotice(error)}; }
  }
  if (!('error' in result)) recordLog('INFO', message('转换任务完成。'), { ...task, durationMs: Number((performance.now() - started).toFixed(3)) });
  self.postMessage({ id:data.id, ...result });
}
const cleanup = cleanInterruptedConversions().catch(() => {});
let inspection: string | undefined;
self.onmessage = async ({ data }: MessageEvent<Request>) => {
  if (data.kind === 'cancelInspect') {
    if (inspection === data.id) inspection = undefined;
    return;
  }
  if (data.kind === 'inspect') {
    inspection = data.id;
    const stale = () => inspection !== data.id;
    try {
      const metadata = await readConversionMetadata(data.input, stale);
      if (!stale()) self.postMessage({ id: data.id, kind: 'metadata', metadata });
    } catch (error) {
      const notice = await recordingErrorNotice(error);
      if (!stale()) self.postMessage({id: data.id, kind: 'metadata', error: notice});
    }
    finally { if (!stale()) inspection = undefined; }
    return;
  }
  const started = performance.now(), task = { request: data.id, operation: data.kind, ...(data.actionId === undefined ? {} : { actionId: data.actionId }) };
  recordLog('INFO', message('转换任务开始。'), task);
  await cleanup;
  try {
    if (data.kind === 'zip') {
      const progress = reportProgress(data.id);
      const zip = await zipConversionResults(data.files, fraction => progress('zip', fraction));
      recordLog('INFO', message('转换任务完成。'), { ...task, durationMs: Number((performance.now() - started).toFixed(3)) });
      self.postMessage({ id: data.id, zip });
      return;
    }
    if (navigator.locks) await navigator.locks.request(data.id, () => run(data, task, started));
    else await run(data, task, started);
  } catch (reason) { self.postMessage({id: data.id, error: await recordingErrorNotice(reason)}); }
};
self.postMessage({ ready: true });
