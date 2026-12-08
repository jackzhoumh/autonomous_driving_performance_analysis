// Browser entry for the locked Zstandard module. Both workers receive the same packaged binary on initialization.
import createModule from '@foxglove/wasm-zstd/dist/wasm-zstd.js';
import { recordWasm, workerBytes } from '../../base/worker-binaries';

let codec: Awaited<ReturnType<typeof createModule>>;
export const isLoaded = (async () => {
  codec = await createModule({ wasmBinary: await workerBytes(recordWasm) });
})();

export function decompress(source: Uint8Array, size: number) {
  return transform(source, size);
}
export function compress(source: Uint8Array, level = 3) {
  return transform(source, codec._compressBound(source.length), level);
}
function transform(source: Uint8Array, size: number, level?: number) {
  const input = codec._malloc(Math.max(1, source.length));
  if (!input) throw RangeError('Zstandard input allocation failed');
  let output = 0;
  try {
    output = codec._malloc(Math.max(1, size));
    if (!output) throw RangeError('Zstandard output allocation failed');
    codec.HEAPU8.set(source, input);
    const written = level === undefined ? codec._decompress(output, size, input, source.length)
      : codec._compress(output, size, input, source.length, level);
    if (written < 0 || written > size || (level === undefined && written !== size)) throw Error('Zstandard codec length mismatch');
    return codec.HEAPU8.slice(output, output + written);
  } finally {
    if (output) codec._free(output);
    codec._free(input);
  }
}
