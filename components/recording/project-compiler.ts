import {workerBytes} from '../../base/worker-binaries';
import {createFileRegistry, fromBinary} from '@bufbuild/protobuf';
import {FileDescriptorProtoSchema, FileDescriptorSetSchema} from '@bufbuild/protobuf/wkt';

declare const __OFFLINE_PRODUCT__: boolean;
type Reply = Uint8Array | {error: string};
interface ProjectCompiler {
  parse(path: string, text: string): Reply;
  compile(files: Map<string, string>, path: string): Reply;
}
interface GoRuntime {
  importObject: WebAssembly.Imports;
  run(module: WebAssembly.Instance): Promise<void>;
}
const worker = globalThis as typeof globalThis & {
  Go: new () => GoRuntime;
  adpaProjectProto?: ProjectCompiler;
};
let startup: Promise<ProjectCompiler> | undefined;

async function start() {
  await import('./prebuilt/wasm_exec.js');
  const bytes = typeof __OFFLINE_PRODUCT__ !== 'undefined' && __OFFLINE_PRODUCT__ ?
      await workerBytes(require('./prebuilt/protocompile.wasm')) :
      await (await import('node:fs/promises')).readFile(new URL('./prebuilt/protocompile.wasm', import.meta.url));
  const runtime = new worker.Go();
  const result = await WebAssembly.instantiate(bytes as BufferSource, runtime.importObject);
  const running = runtime.run(result.instance);
  void running.finally(() => { startup = undefined; });
  if (!worker.adpaProjectProto) throw new Error('protocompile initialization failed');
  return worker.adpaProjectProto;
}

function result(reply: Reply) {
  if ('error' in reply) throw new Error(reply.error);
  return reply;
}

export async function projectCompiler() {
  startup ??= start().catch(error => { startup = undefined; throw error; });
  const compiler = await startup;
  return {
    parse: (path: string, source: string) =>
        fromBinary(FileDescriptorProtoSchema, result(compiler.parse(path, source))),
    descriptors: (files: Map<string, string>, entry: string) => {
      const bytes = result(compiler.compile(files, entry));
      // Resolve the linked schema with the same descriptor registry used by Buf.
      const registry = createFileRegistry(fromBinary(FileDescriptorSetSchema, bytes));
      return {bytes, registry};
    },
  };
}
