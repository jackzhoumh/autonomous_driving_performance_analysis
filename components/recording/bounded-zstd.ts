import {Decompress} from 'fzstd';

export const maxRecordingBlockBytes = 1024 ** 3;

/** Inspect one RFC 8878 frame before the streaming decoder allocates its history window. */
function frameBounds(view: DataView, start: number, remaining: number) {
  const magic = view.getUint32(start, true);
  if ((magic >>> 4) === 0x184d2a5) {
    const end = start + 8 + view.getUint32(start + 4, true);
    if (end > view.byteLength) throw Error('Zstandard 帧不完整。');
    return {end, skip: true};
  }
  if (magic !== 0xfd2fb528) throw Error('Zstandard 帧头或数据块无效。');
  const flags = view.getUint8(start + 4);
  if (flags & 8) throw Error('Zstandard 帧头或数据块无效。');
  const single = (flags & 32) !== 0;
  let cursor = start + 5;
  if (!single) {
    const descriptor = view.getUint8(cursor++);
    const base = 2 ** (10 + (descriptor >>> 3));
    const window = base + base / 8 * (descriptor & 7);
    if (window > maxRecordingBlockBytes) throw Error('Zstandard 历史窗口超过录包解码上限。');
  }
  cursor += [0, 1, 2, 4][flags & 3]!;
  const sizeBytes = [single ? 1 : 0, 2, 4, 8][flags >>> 6]!;
  let contentBytes: number | undefined;
  if (sizeBytes) {
    let size = 0n;
    for (let i = sizeBytes - 1; i >= 0; i--) size = (size << 8n) + BigInt(view.getUint8(cursor + i));
    if (sizeBytes === 2) size += 256n;
    if (size > BigInt(remaining)) throw Error('Zstandard 实际或声明输出超过录包长度预算。');
    contentBytes = Number(size);
    cursor += sizeBytes;
  }
  let last: boolean;
  do {
    const header = view.getUint16(cursor, true) + view.getUint8(cursor + 2) * 65536;
    const kind = (header >>> 1) & 3;
    const length = header >>> 3;
    if (kind === 3 || length > 128 * 1024) throw Error('Zstandard 帧头或数据块无效。');
    cursor += 3 + (kind === 1 ? 1 : length);
    last = (header & 1) !== 0;
  } while (!last && cursor < view.byteLength);
  const end = cursor + ((flags & 4) ? 4 : 0);
  if (!last || end > view.byteLength) throw Error('Zstandard 帧不完整。');
  return {end, skip: false, contentBytes};
}

export function decompressBoundedZstd(input: Uint8Array, expected: number): Uint8Array {
  if (!Number.isSafeInteger(expected) || expected < 0 || expected > maxRecordingBlockBytes) {
    throw Error('Zstandard 实际或声明输出超过录包长度预算。');
  }
  const view = new DataView(input.buffer, input.byteOffset, input.byteLength);
  let out: Uint8Array | undefined;
  let written = 0;
  for (let start = 0; start < input.length;) {
    const {end, skip, contentBytes} = frameBounds(view, start, expected - written);
    if (!skip) {
      const before = written;
      const decoder = new Decompress(chunk => {
        if (!chunk.length) return;
        if (chunk.length > expected - written) throw Error('Zstandard 实际或声明输出超过录包长度预算。');
        out ??= new Uint8Array(expected);
        out.set(chunk, written);
        written += chunk.length;
      });
      decoder.push(input.subarray(start, end), true);
      if (contentBytes !== undefined && written - before !== contentBytes) throw Error('解压长度与记录不一致');
    }
    start = end;
  }
  if (written !== expected) throw Error('解压长度与记录不一致');
  return out ?? new Uint8Array(0);
}
