import createGlog from '../../../components/logging/prebuilt/glog.mjs';
import { logLevels, type LogEntry } from '../../../components/logging/runtime-log';

type Glog = { _initialize_log(): void; ccall(name: string, result: null, types: string[], args: unknown[]): void };
let wasm: Uint8Array;
let instance: Glog | undefined;
let active: LogEntry | undefined;
let delivered = false;
let queue = Promise.resolve();
self.onmessage = ({ data }) => {
  if (data instanceof Uint8Array) { wasm = data; return; }
  queue = queue.then(async () => {
    if (data.barrier !== undefined) { self.postMessage({ barrier: data.barrier }); return; }
    try {
      if (!instance) {
        instance = await createGlog({ wasmBinary: wasm, locateFile: (name: string) => name, printErr: () => {}, deliver: (severity: number, message: string) => {
          if (!active) return;
          self.postMessage({ entry: { ...active, level: logLevels[severity], message } });
          delivered = true;
        } }) as Glog;
        instance._initialize_log();
      }
      active = data.entry;
      delivered = false;
      instance.ccall('write_log', null, ['number', 'number', 'string'], [data.minimum, logLevels.indexOf(active!.level), active!.message]);
    } catch {
      // A native FATAL delivers to the sink synchronously before aborting this instance.
      instance = undefined;
      if (!delivered || active?.level !== 'FATAL') self.postMessage({ failed: true });
    } finally { active = undefined; delivered = false; }
  });
};
