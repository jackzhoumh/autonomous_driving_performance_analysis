import { Readable } from 'node:stream';
import { buffer } from 'node:stream/consumers';
import lzma from 'lzma-native';

export const releaseCompression = Object.freeze({ format: 'xz', algorithm: 'lzma2', preset: 6, check: 'crc32' });
export function compressXz(bytes, preset = releaseCompression.preset) {
  const encoder = lzma.createStream('easyEncoder', { preset, check: lzma.CHECK_CRC32, synchronous: true });
  return buffer(Readable.from([bytes]).pipe(encoder));
}
