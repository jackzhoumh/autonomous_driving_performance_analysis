import xz from 'xz-decompress';
import type {Bytes} from './crypto-platform';
import type { Expand } from './release-payload';

/** One XZ stream per release section, with CRC32 and a checked decoded length. */
const decodeNative: Expand = async (compressed, length) => {
  if (compressed.length < 32 || compressed.length % 4 || compressed[0] !== 0xfd ||
      compressed[6] !== 0 || compressed[7] !== 1 || compressed.at(-2) !== 0x59 || compressed.at(-1) !== 0x5a ||
      !Number.isSafeInteger(length) || length < 0) throw Error('Invalid XZ section');
  const reader = new xz.XzReadableStream(new Blob([compressed]).stream()).getReader();
  const output = new Uint8Array(length);
  let offset = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      if (value.length > length - offset) { await reader.cancel(); throw Error('Oversized XZ section'); }
      output.set(value, offset); offset += value.length;
    }
    if (offset !== length) throw Error('Truncated XZ section');
    return output;
  } finally { reader.releaseLock(); }
};

type Decoder = typeof import('../../third_party/xz-decompress/prebuilt/decoder.generated.js');

/** Mirrors the upstream XzContext layout: buffer size, in ptr/pos/size, out ptr/pos. */
function decodeSoftware(core: Decoder, input: Bytes, size: number): Bytes {
  if (!Number.isSafeInteger(size) || size < 0 || input.length < 32 || input.length % 4 ||
      input[6] !== 0 || input[7] !== 1 || input.at(-4) !== 0 || input.at(-3) !== 1) {
    throw Error('无效的 XZ/CRC32 资源');
  }
  const output = new Uint8Array(size);
  const context = core.create_context();
  if (!context) throw Error('无法分配 XZ 解码上下文');
  let supplied = 0, written = 0;
  try {
    for (;;) {
      let state = new Uint32Array(core.memory.buffer, context, 6);
      if (state[2] === state[3]) {
        const length = Math.min(input.length - supplied, state[0]);
        new Uint8Array(core.memory.buffer, state[1], length).set(input.subarray(supplied, supplied + length));
        core.supply_input(context, length);
        supplied += length;
        state = new Uint32Array(core.memory.buffer, context, 6);
      }
      const position = state[2];
      const result = core.get_next_output(context);
      // The allocator may grow or replace the underlying memory during decoding.
      state = new Uint32Array(core.memory.buffer, context, 6);
      if (result !== 0 && result !== 1) throw Error('XZ 数据或 CRC32 校验失败');
      const count = state[5];
      if (count > state[0] || count > size - written) throw Error('XZ 输出超出发布长度');
      output.set(new Uint8Array(core.memory.buffer, state[4], count), written);
      written += count;
      state[5] = 0;
      if (result === 1) {
        if (written !== size || supplied !== input.length || state[2] !== state[3]) throw Error('XZ 资源长度不符');
        return output;
      }
      if (!count && state[2] === position) throw Error('XZ 输入提前结束');
    }
  } finally { core.destroy_context(context); }
}

// Select a decoder using a known XZ/CRC32 stream before reading any release section.
async function selectDecoder(): Promise<Expand> {
  const probe = Uint8Array.from(atob('/Td6WFoAAAFpIt42AgAhARYAAAB0L+WjAQARZm91ci1vcGVyYXRpb25zLXh6AAAAt/XjKAABJhJHR+EQkEKZDQEAAAAAAVla'), c => c.charCodeAt(0));
  const expected = 'four-operations-xz';
  async function checked(decode: Expand): Promise<Expand> {
    if (new TextDecoder().decode(await decode(probe, expected.length)) !== expected) {
      throw Error('XZ decoder self-check failed');
    }
    return decode;
  }
  try {
    return await checked(decodeNative);
  } catch {
    const core = await import('../../third_party/xz-decompress/prebuilt/decoder.generated.js');
    return checked(async (bytes, size) => decodeSoftware(core, bytes, size));
  }
}

let decoder: Promise<Expand> | undefined;

export const expand: Expand = async (bytes, size) => {
  decoder ??= selectDecoder();
  return (await decoder)(bytes, size);
};
