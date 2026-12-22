import {workerBytes} from '../../base/worker-binaries';
import {message, UiError} from '../../base/i18n/i18n';
import createLibzip from './prebuilt/conversion_zip.mjs';
import type {ConversionResultFile} from './conversion-store';

declare const __OFFLINE_PRODUCT__: boolean;
async function zipBinary() {
  if (typeof __OFFLINE_PRODUCT__ !== 'undefined' && __OFFLINE_PRODUCT__) {
    return await workerBytes(require('./prebuilt/conversion_zip.wasm'));
  }
  const {readFile} = await import('node:fs/promises');
  return readFile(new URL('./prebuilt/conversion_zip.wasm', import.meta.url));
}

/** libzip seeks back to amend local headers. Only the touched pages are replaced. */
class ZipPages {
  private readonly pages: Blob[] = [];
  private readonly pageSize = 256 * 1024;

  private tail = new Uint8Array(this.pageSize);
  private length = 0;

  write(offset: number, bytes: Uint8Array<ArrayBuffer>) {
    for (let i = 0; i < bytes.length;) {
      const index = Math.floor(offset / this.pageSize);
      const start = offset % this.pageSize;
      const count = Math.min(bytes.length - i, this.pageSize - start);
      const piece = bytes.subarray(i, i + count);
      if (index === this.pages.length) {
        this.tail.set(piece, start);
        if (start + count === this.pageSize) this.pages.push(new Blob([this.tail]));
      } else {
        const previous = this.pages[index]!;
        this.pages[index] = new Blob([previous.slice(0,start),piece,previous.slice(start+count)]);
      }
      i += count;
      offset += count;
    }
    this.length = Math.max(this.length, offset);
    return bytes.length;
  }

  finish() {
    const remaining = this.length % this.pageSize;
    return new Blob([...this.pages,this.tail.subarray(0,remaining)], {type:'application/zip'});
  }
}

export async function zipConversionResults(files: readonly ConversionResultFile[], progress: (fraction: number) => void) {
  if (!files.length) throw new UiError(message('没有可下载的转换结果。'));
  for (const {path} of files) {
    if (/^[a-z]:/i.test(path) || /[\\\0]/.test(path) ||
        path.split('/').some(part => !part || part === '.' || part === '..')) {
      throw new UiError(message('无效输出路径 {0}', path));
    }
  }
  const output = new ZipPages();
  const total = files.reduce((sum, file) => sum + file.blob.size, 0);
  let done = 0;
  let sourceError: unknown;
  let lastProgress = 0;
  const streams = new Map<number, {reader:ReadableStreamDefaultReader<Uint8Array>; tail:Uint8Array}>();
  const zipIO = {
    open(index: number) {
      streams.set(index, {reader:files[index]!.blob.stream().getReader(), tail:new Uint8Array()});
    },
    async read(index: number, heap: Uint8Array, pointer: number, size: number) {
      try {
        const stream = streams.get(index)!;
        while (!stream.tail.length) {
          const next = await stream.reader.read();
          if (next.done) return 0;
          stream.tail = next.value;
        }
        const count = Math.min(size, stream.tail.length);
        heap.set(stream.tail.subarray(0, count), pointer);
        stream.tail = stream.tail.subarray(count);
        done += count;
        if (done-lastProgress>=1024*1024 || done===total) {
          lastProgress=done;
          progress(total ? done / total : 0);
        }
        return count;
      } catch (error) { sourceError = error; return -1; }
    },
    write: (offset: number, bytes: Uint8Array<ArrayBuffer>) => output.write(offset, bytes),
  };
  const lib = await createLibzip({wasmBinary:await zipBinary(), zipIO});
  let archive = lib._adpa_zip_open();
  if (!archive) throw new Error('zip_open_from_source');
  try {
    for (const [i, file] of files.entries()) {
      if (lib.ccall('adpa_zip_add', 'number', ['number','number','string','number'],
          [archive, i, file.path, file.blob.size]) !== 0) {
        throw new Error(lib.ccall('zip_strerror','string',['number'],[archive]));
      }
    }
    const status = await lib.ccall('zip_close','number',['number'],[archive],{async:true});
    if (status !== 0) throw sourceError ?? new Error(lib.ccall('zip_strerror','string',['number'],[archive]));
    archive = 0;
    progress(1);
    const name = files.length === 1 ? files[0]!.path.split('/').at(-1) + '.zip' : 'conversion-results.zip';
    return {name, blob:output.finish()};
  } finally {
    if (archive) lib._zip_discard(archive);
    for (const stream of streams.values()) {
      await stream.reader.cancel().catch(() => {});
      stream.reader.releaseLock();
    }
  }
}
