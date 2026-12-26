/**
 * Offline ZIP reader for Live2D model packages using native browser DecompressionStream.
 * Supports Store (0) and Deflate (8), UTF-8 / CJK filenames, and path-traversal / zip-bomb guards.
 */

import {message, UiError} from '../../base/i18n/i18n';
import {formatImportSize, MAX_MODEL_IMPORT_BYTES, MAX_ZIP_ENTRIES, MAX_ZIP_ENTRY_BYTES} from './import-limits';

export interface ZipEntryData {
  readonly path: string;
  readonly bytes: Uint8Array<ArrayBuffer>;
}

export interface ZipReadLimits {
  readonly maxEntries?: number;
  readonly maxFileBytes?: number;
  readonly maxTotalBytes?: number;
}

interface ZipEntryHeader {
  readonly path: string;
  readonly method: number;
  readonly compressedSize: number;
  readonly expectedSize: number;
  readonly localOffset: number;
}

const EOCD_SIGNATURE = 0x06054b50;
const CD_SIGNATURE = 0x02014b50;
const LFH_SIGNATURE = 0x04034b50;

function decodeZipFilename(bytes: Uint8Array, utf8Flag: boolean): string {
  if (utf8Flag) return new TextDecoder('utf-8', { fatal: false }).decode(bytes);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    for (const encoding of ['gbk', 'shift-jis'] as const) {
      try {
        return new TextDecoder(encoding, { fatal: true }).decode(bytes);
      } catch {
        // Try next CJK encoding.
      }
    }
    return new TextDecoder('utf-8', { fatal: false }).decode(bytes);
  }
}

export function sanitizeArchivePath(rawPath: string): string | null {
  const normalized = rawPath.replaceAll('\\', '/').replace(/^\.\//, '');
  if (!normalized || normalized.endsWith('/')) return null;
  if (normalized.startsWith('/') || /^[a-zA-Z]:/.test(normalized) || normalized.includes('\0')) {
    throw new Error(`Unsafe archive path: ${rawPath}`);
  }
  const parts = normalized.split('/');
  if (parts.some(part => !part || part === '.' || part === '..')) {
    throw new Error(`Unsafe archive path: ${rawPath}`);
  }
  // Skip macOS AppleDouble metadata entries inside user-packaged ZIPs.
  if (parts[0] === '__MACOSX' || parts.at(-1)?.startsWith('._') || parts.at(-1) === '.DS_Store') {
    return null;
  }
  return parts.join('/');
}

export type ZipInput = Blob | ArrayBuffer | Uint8Array<ArrayBuffer>;

const readChunkBytes = 64 * 1024;

async function inflateRaw(
  compressed: ReadableStream<Uint8Array<ArrayBuffer>>,
  expectedSize: number,
  signal?: AbortSignal,
): Promise<Uint8Array<ArrayBuffer>> {
  if (typeof DecompressionStream === 'undefined') {
    throw new Error('Browser does not support DecompressionStream for ZIP extraction');
  }
  const reader = compressed.pipeThrough(new DecompressionStream('deflate-raw'), {signal}).getReader();
  const out = new Uint8Array(expectedSize);
  let written = 0;
  try {
    for (;;) {
      const {value, done} = await reader.read();
      signal?.throwIfAborted();
      if (done) break;
      if (value.length > out.length - written) throw new UiError(message('ZIP 条目实际长度与声明不一致。'));
      out.set(value, written);
      written += value.length;
    }
  } catch (error) {
    await reader.cancel(error).catch(() => {});
    throw error;
  } finally {
    reader.releaseLock();
  }
  if (written !== expectedSize) throw new UiError(message('ZIP 条目实际长度与声明不一致。'));
  return out;
}

function asView(bytes: Uint8Array): DataView {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

function findEocdOffset(bytes: Uint8Array, view: DataView): number {
  const minOffset = Math.max(0, bytes.byteLength - 65557);
  for (let offset = bytes.byteLength - 22; offset >= minOffset; offset--) {
    if (view.getUint32(offset, true) === EOCD_SIGNATURE) {
      const commentLen = view.getUint16(offset + 20, true);
      if (offset + 22 + commentLen === bytes.byteLength) return offset;
    }
  }
  return -1;
}

export interface InspectedZip {
  readonly declaredTotal: number;
  extract(): Promise<ZipEntryData[]>;
}

/** Inspect all declarations without inflating data. The caller can budget multiple archives. */
export async function inspectZip(
  input: ZipInput,
  limits: ZipReadLimits = {},
  signal?: AbortSignal,
): Promise<InspectedZip> {
  const source = input instanceof ArrayBuffer ? new Uint8Array(input) : input;
  const size = source instanceof Blob ? source.size : source.byteLength;
  async function read(offset: number, length: number): Promise<Uint8Array<ArrayBuffer>> {
    signal?.throwIfAborted();
    if (length < 0 || offset < 0 || length > size - offset) throw new Error('Truncated ZIP archive');
    if (!(source instanceof Blob)) return source.subarray(offset, offset + length);
    const data = new Uint8Array(await source.slice(offset, offset + length).arrayBuffer());
    signal?.throwIfAborted();
    return data;
  }

  if (size < 22) throw new Error('Invalid or truncated ZIP archive');
  const tailStart = Math.max(0, size - 65557);
  const tail = await read(tailStart, size - tailStart);
  const view = asView(tail);
  const eocd = findEocdOffset(tail, view);
  if (eocd < 0) throw new Error('Invalid ZIP archive: end of central directory not found');
  const maxEntries = limits.maxEntries ?? MAX_ZIP_ENTRIES;
  const maxFileBytes = limits.maxFileBytes ?? MAX_ZIP_ENTRY_BYTES;
  const maxTotalBytes = limits.maxTotalBytes ?? MAX_MODEL_IMPORT_BYTES;
  const entryCount = view.getUint16(eocd + 10, true);
  const cdSize = view.getUint32(eocd + 12, true);
  const cdOffset = view.getUint32(eocd + 16, true);
  if (entryCount === 0xffff || cdOffset === 0xffffffff || cdSize === 0xffffffff) {
    throw new Error('ZIP64 archives are not supported');
  }
  if (entryCount > maxEntries) {
    throw new UiError(message('ZIP 条目数量超过上限，共 {0} 项，最多允许 {1} 项。', entryCount, maxEntries));
  }
  const cdEnd = cdOffset + cdSize;
  if (cdEnd > tailStart + eocd) throw new Error('Corrupted ZIP central directory');

  // Reject an oversized batch before allocating even the first file's output buffer.
  const headers: ZipEntryHeader[] = [];
  let cursor = cdOffset;
  let declaredTotal = 0;
  for (let i = 0; i < entryCount; i++) {
    if (cursor + 46 > cdEnd) throw new Error('Truncated ZIP central directory entry');
    const header = asView(await read(cursor, 46));
    if (header.getUint32(0, true) !== CD_SIGNATURE) throw new Error('Invalid ZIP central directory entry');
    const flags = header.getUint16(8, true);
    const method = header.getUint16(10, true);
    const compressedSize = header.getUint32(20, true);
    const expectedSize = header.getUint32(24, true);
    const nameLen = header.getUint16(28, true);
    const nameStart = cursor + 46;
    cursor = nameStart + nameLen + header.getUint16(30, true) + header.getUint16(32, true);
    if (cursor > cdEnd) throw new Error('Truncated ZIP central directory metadata');
    const unixMode = (header.getUint32(38, true) >>> 16) & 0o170000;
    if (unixMode === 0o120000) continue;
    const path = sanitizeArchivePath(decodeZipFilename(await read(nameStart, nameLen), (flags & 0x0800) !== 0));
    if (!path) continue;
    if (flags & 1) throw new Error(`Encrypted ZIP entries are not supported: ${path}`);
    if (expectedSize > maxFileBytes) {
      throw new UiError(message('ZIP 条目超过单项解压上限\n{0}\n声明解压大小 {1}，单项上限 {2}。',
        path, formatImportSize(expectedSize), formatImportSize(maxFileBytes)));
    }
    declaredTotal += expectedSize;
    if (declaredTotal > maxTotalBytes) {
      throw new UiError(message('ZIP 条目累计超过总解压上限\n{0}\n计入此文件后累计解压大小 {1}，上限 {2}。',
        path, formatImportSize(declaredTotal), formatImportSize(maxTotalBytes)));
    }
    if (method !== 0 && method !== 8) throw new Error(`Unsupported ZIP compression method ${method} for ${path}`);
    if (method === 0 && compressedSize !== expectedSize) {
      throw new UiError(message('ZIP 条目实际长度与声明不一致。'));
    }
    headers.push({path, method, compressedSize, expectedSize, localOffset: header.getUint32(42, true)});
  }

  return {declaredTotal, extract};

  async function extract(): Promise<ZipEntryData[]> {
    // Store and Deflate must each produce exactly the size counted above.
    const results: ZipEntryData[] = [];
    for (const {path, method, compressedSize, expectedSize, localOffset} of headers) {
      if (localOffset + 30 > cdOffset) throw new Error(`Invalid ZIP local header: ${path}`);
      const local = asView(await read(localOffset, 30));
      if (local.getUint32(0, true) !== LFH_SIGNATURE) throw new Error(`Invalid ZIP local header: ${path}`);
      const start = localOffset + 30 + local.getUint16(26, true) + local.getUint16(28, true);
      const end = start + compressedSize;
      if (end > cdOffset) throw new Error(`Truncated ZIP entry payload: ${path}`);

      let bytes: Uint8Array<ArrayBuffer>;
      if (method === 0) {
        const payload = await read(start, expectedSize);
        bytes = source instanceof Blob ? payload : payload.slice();
      } else {
        let position = start;
        const stream = new ReadableStream<Uint8Array<ArrayBuffer>>({
          async pull(controller) {
            if (position === end) { controller.close(); return; }
            const chunk = await read(position, Math.min(readChunkBytes, end - position));
            position += chunk.length;
            controller.enqueue(chunk);
          },
        });
        bytes = await inflateRaw(stream, expectedSize, signal);
      }
      results.push({path, bytes});
    }
    return results;
  }
}

export async function readZipEntries(
  input: ZipInput,
  limits: ZipReadLimits = {},
  signal?: AbortSignal,
): Promise<ZipEntryData[]> {
  const archive = await inspectZip(input, limits, signal);
  return archive.extract();
}
