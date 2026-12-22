import {bufDecoder} from './buf-decoder';
import {recordCodec} from './record-codec';
import { recordLog } from '../logging/runtime-log';
import { errorNotice, message, UiError, type UiMessage } from '../../base/i18n/i18n';
import { McapByteReader, McapIndexedReader, parseRecord } from '@mcap/core';
import protobuf from 'protobufjs';
import descriptor from 'protobufjs/ext/descriptor/index.js';
import {decompressBoundedZstd, maxRecordingBlockBytes} from './bounded-zstd';
import { decompress as lz4 } from 'lz4js';
import bz2 from 'seek-bzip';
import { crc32, crc32Init, crc32Update, crc32Final } from '@foxglove/crc';
import catalog from './catalog.json';
import { compileProjection, type Projector } from './projection';
import { lowerBound } from '../../base/util';
import { protobufRootFromDescriptor, resolveProjectSchema, type ProjectProtoCatalog } from './proto-project';
import type { Channel, FileLike, Message, MessageRef, MpcDiagnosticSchema } from '../contracts/types';

interface Envelope { channel: string; time: bigint; data: Uint8Array; entry: number; }
interface Block { offset: number; size: number; kind: 'mcap' | 'record'; }
interface CachedBlock { messages: Envelope[]; bytes: number; cursor?: number; }

// A block owns its immutable buffer until all of its envelopes have been consumed.
class BlockReader extends McapByteReader {
  override u8ArrayCopy(length: number) { return this.u8ArrayBorrow(length); }
}
interface StoredSchema { name: string; encoding: string; bytes?: Uint8Array; originalBytes?: Uint8Array; problem?: unknown; }
interface ChannelDecoder { type: protobuf.Type; recorded?: protobuf.Type; diagnostics?: MpcDiagnosticSchema | null; }
const root = protobuf.Root.fromJSON(catalog.record);
export const recordType = (name: string) => root.lookupType('century.cyber.proto.' + name);
const internal = recordType;
const object = (type: any, data: Uint8Array): Message => type.toObject(type.decode(data), { longs: String, enums: String, bytes: String, defaults: false });
const safeSize = (value: bigint, max: number): number => { if (value < 0n || value > BigInt(max) || value > BigInt(Number.MAX_SAFE_INTEGER)) throw Error('数据块长度越界'); return Number(value); };
type ZstdDecoder = (data: Uint8Array, expected: number) => Uint8Array;
let wasmDecoder: Promise<ZstdDecoder | undefined> | undefined;
let fallbackReported = false;
async function decodeZstd(data: Uint8Array, expected: number) {
  if (typeof WebAssembly !== 'undefined' && typeof DecompressionStream !== 'undefined') {
    wasmDecoder ??= import('@foxglove/wasm-zstd').then(async codec => {
      await codec.isLoaded;
      return codec.decompress;
    }).catch(() => undefined);
    const decode = await wasmDecoder;
    if (decode) {
      try { return decode(data, expected); }
      catch { /* The JS decoder also supports frames that exceed the available WASM heap. */ }
    }
  }
  if (!fallbackReported) { fallbackReported = true; recordLog('WARNING', message('已启用备用 Zstandard 解码器。')); }
  return decompressBoundedZstd(data, expected);
}
async function decodeCompression(data: Uint8Array, compression: string, expected: number): Promise<Uint8Array> {
  if (expected > maxRecordingBlockBytes) throw Error('单个解压块超过 1 GiB，无法安全读取');
  const out = !compression ? data : compression === 'zstd' ? await decodeZstd(data, expected) : compression === 'lz4' ? lz4(data, expected) : compression === 'bz2' ? bz2.decode(data, expected) : undefined;
  if (!out) throw new UiError(message('不支持的压缩方式 {0}', compression));
  if (out.length !== expected) throw Error('解压长度与记录不一致');
  return out;
}
function descriptorSet(protoDesc: Uint8Array): Uint8Array {
  const desc = internal('ProtoDesc').decode(protoDesc) as any;
  const files = new Map<string, any>();
  function collect(d: any, depth: number) {
    if (depth > 100) throw Error('描述符依赖层级过深');
    for (const child of d.dependencies ?? []) collect(child, depth + 1);
    const file = (descriptor as any).FileDescriptorProto.decode(d.desc);
    if (files.has(file.name) && JSON.stringify(files.get(file.name)) !== JSON.stringify(file)) throw new UiError(message('描述符名称冲突 {0}', file.name));
    files.set(file.name, file);
  }
  collect(desc, 0);
  return (descriptor as any).FileDescriptorSet.encode({ file: [...files.values()] }).finish();
}

export class RecordedFile {
  readonly channels = new Map<string, Channel>();
  readonly warnings: UiMessage[] = [];
  readonly blocks: Block[] = [];
  format = ''; count = 0;
  private schemas = new Map<string, StoredSchema>();
  private readonly schemaTypes = new WeakMap<StoredSchema,protobuf.Type>();
  private rawDecoders = new WeakMap<protobuf.Type, ReturnType<typeof bufDecoder>>();
  private decoders = new Map<string, ChannelDecoder>();
  private cache = new Map<number, CachedBlock>();
  private readonly projections = new WeakMap<readonly string[], WeakMap<protobuf.Type, Projector>>();
  private pendingBlocks = new Map<number, Promise<CachedBlock>>();
  private cacheBytes = 0;
  private recentChunk = -1;
  private readWindow?: {offset:number; bytes:Uint8Array<ArrayBuffer>};
  private recordCompression = '';
  private conversionScan = false;
  readonly conversionChannelErrors = new Map<string, UiMessage>();
  recordHeader?: Record<string, any>;
  readonly skippedBlocks: number[] = [];
  scanFailed = false;
  private readonly checkedDefinitions=new Set<string>();
  private readonly definitionFailures=new Map<string,UiError>();
  private readonly repeatedProjections = new WeakMap<readonly string[], WeakMap<protobuf.Type, Projector>>();
  private readonly recordedProjections = new WeakMap<readonly string[], WeakMap<protobuf.Type, Projector>>();
  private readonly borrowed = new Map<string, StoredSchema>();
  readonly recordMetadata = new Map<string, string>();
  originalSchema(channel: Channel) { return this.schemas.get(channel.schemaId); }
  mcapIndex() {
    return McapIndexedReader.Initialize({ readable: { size: async () => BigInt(this.file.size),
      read: (offset: bigint, size: bigint) => this.bytes(Number(offset), Number(size)) } });
  }
  constructor(readonly file: FileLike, readonly index: number, public cacheBudget = 192 * 1024 * 1024,
    private readonly projectCatalog?: ProjectProtoCatalog, private readonly configuredTypes?: ReadonlyMap<string, string>) {}

  private async bytes(offset: number, length: number): Promise<Uint8Array> {
    if (offset < 0 || length < 0 || offset + length > this.file.size) throw Error('文件被截断或数据块长度无效');
    const window = this.readWindow;
    if (window && offset >= window.offset && offset+length <= window.offset+window.bytes.length) {
      const start=offset-window.offset;
      return window.bytes.subarray(start,start+length);
    }
    // Adjacent headers and blocks share one browser file read. Larger blocks retain exact-size reads.
    const readAhead=Math.min(4*1024*1024,Math.floor(this.cacheBudget/16));
    if (length >= readAhead || !length) return new Uint8Array(await this.file.slice(offset,offset+length).arrayBuffer());
    const bytes=new Uint8Array(await this.file.slice(offset,Math.min(this.file.size,offset+readAhead)).arrayBuffer());
    this.readWindow={offset,bytes};
    return bytes.subarray(0,length);
  }
  private async verifyDataCrc(end: number, expected: number, cancelled: () => boolean) {
    if (!expected) return;
    const batch = 4 * 1024 * 1024;
    let crc = crc32Init();
    for (let offset = 0; offset < end; offset += batch) {
      if (cancelled()) throw Error('操作已取消');
      crc = crc32Update(crc, await this.bytes(offset, Math.min(batch, end - offset)));
    }
    if (crc32Final(crc) !== expected) throw Error('MCAP 数据块 CRC 校验失败');
  }
  private mcapChannel(c: any) {
    const key = String(c.id), schemaId = String(c.schemaId);
    const type = this.schemas.get(schemaId)?.name || (this.projectCatalog && c.messageEncoding === 'protobuf' ? this.configuredTypes?.get(c.topic) : '') || '';
    const previous = this.channels.get(key);
    const same = previous && previous.topic === c.topic && previous.schemaId === schemaId && previous.encoding === c.messageEncoding && previous.type === type;
    if (same) return;
    if (this.conversionScan && previous) {
      // Reusing one ID for different topics makes message ownership ambiguous.
      if (previous.topic !== c.topic) throw new UiError(message('通道定义冲突 {0}', c.topic));
      if (previous.schemaId !== schemaId || previous.encoding !== c.messageEncoding)
        this.conversionChannelErrors.set(key, message('通道定义冲突 {0}', c.topic));
    }
    if (!same) this.decoders.delete(key);
    this.channels.set(key, { id: `${this.index}:${c.id}`, topic: c.topic, type, schemaId, encoding: c.messageEncoding });
  }
  private schema(s: any) {
    const previous = this.schemas.get(String(s.id));
    if (previous && (previous.name !== s.name || previous.encoding !== s.encoding || previous.bytes?.length !== s.data.length || previous.bytes?.some((v, i) => v !== s.data[i]))) {
      const conflict = new UiError(message('MCAP 模式编号 {0} 的定义冲突', s.id));
      if (!this.conversionScan) throw conflict;
      previous.problem = conflict;
    }
    if (previous) return;
    const id = String(s.id);
    this.schemas.set(id, { name: s.name, encoding: s.encoding, bytes: s.data.slice() });
    if (this.projectCatalog && !previous) {
      for (const [key, channel] of this.channels) {
        if (channel.schemaId !== id) continue;
        channel.type = s.name;
        channel.schema = undefined;
        this.decoders.delete(key);
      }
    }
  }
  private recordChannel(c: any) {
    const key = String(c.name);
    const type = c.message_type || (this.projectCatalog ? this.configuredTypes?.get(key) : '') || '';
    const schema: StoredSchema = { name: c.message_type, encoding: 'protobuf' };
    schema.originalBytes = c.proto_desc;
    try { schema.bytes = this.conversionScan ? c.proto_desc : descriptorSet(c.proto_desc); }
    catch (problem) {
      if (this.conversionScan) throw problem;
      schema.problem = problem;
    }
    const previous = this.schemas.get(key);
    if (this.conversionScan && previous && (previous.name !== schema.name || previous.bytes?.length !== schema.bytes?.length ||
        previous.bytes?.some((v, i) => v !== schema.bytes?.[i]))) {
      previous.problem = new UiError(message('通道定义冲突 {0}', key));
      return;
    }
    if (this.conversionScan && previous) return;
    this.schemas.set(key, schema);
    this.decoders.delete(key);
    this.channels.set(key, { id: `${this.index}:${key}`, topic: key, type, schemaId: key, encoding: 'protobuf' });
  }
  private parseMcap(data: Uint8Array) { return parseRecord(new McapByteReader(new DataView(data.buffer, data.byteOffset, data.byteLength)), true); }
  setCacheBudget(bytes: number) {
    if (bytes === this.cacheBudget) return;
    this.cacheBudget = bytes;
    this.workingBlock = undefined;
    this.readWindow = undefined;
    this.evict(0);
  }
  private evict(incoming: number) {
    while (this.cache.size && this.cacheBytes + incoming > this.cacheBudget) {
      const oldest = this.cache.keys().next().value!;
      this.cacheBytes -= this.cache.get(oldest)!.bytes;
      this.cache.delete(oldest);
    }
  }
  private async readBlock(index: number): Promise<CachedBlock> {
    const cached = this.cache.get(index);
    if (cached) { this.cache.delete(index); this.cache.set(index, cached); return cached; }
    const pending = this.pendingBlocks.get(index);
    if (pending) return pending;
    const loading = this.loadBlock(index,true).then(block => {
      this.evict(block.bytes);
      // One oversized active block is needed for sequential access. It is released
      // on the next block instead of being retained by the LRU.
      if (block.bytes > this.cacheBudget) {
        this.workingBlock = {index, block};
        return block;
      }
      this.cache.set(index, block);
      this.cacheBytes += block.bytes;
      return block;
    });
    this.pendingBlocks.set(index, loading);
    try { return await loading; } finally { this.pendingBlocks.delete(index); }
  }
  private async loadBlock(index: number, retain=false): Promise<CachedBlock> {
    const block = this.blocks[index]!;
    let data = await this.bytes(block.offset, block.size);
    // Stored views must charge only their own block, even for a small uncompressed record in a read-ahead window.
    if (retain && data.byteLength < data.buffer.byteLength) data = data.slice();
    const messages: Envelope[] = [];
    if (block.kind === 'record') {
      let compression = this.recordCompression;
      if (data.length >= 12 && data[8] === 0x28 && data[9] === 0xb5 && data[10] === 0x2f && data[11] === 0xfd) compression = 'zstd';
      if (compression === 'zstd') (await recordCodec()).checkZstd(data.subarray(8));
      if (compression) { const size = safeSize(new DataView(data.buffer, data.byteOffset, 8).getBigUint64(0, true), 1024 ** 3); data = await decodeCompression(data.subarray(8), compression, size); }
      const messages = (await recordCodec()).readChunk(data);
      return {messages, bytes:data.length + messages.length * 80};
    } else {
      const record = parseRecord(new BlockReader(new DataView(data.buffer, data.byteOffset, data.byteLength)), true);
      if (record?.type === 'Message') messages.push({ channel: String(record.channelId), time: record.logTime, data: record.data, entry: 0 });
      else if (record?.type === 'Chunk') {
        data = await decodeCompression(record.records, record.compression, safeSize(record.uncompressedSize, 1024 ** 3));
        if (record.uncompressedCrc && crc32(data) !== record.uncompressedCrc) throw Error('MCAP 数据块 CRC 校验失败');
        const cursor = new BlockReader(new DataView(data.buffer, data.byteOffset, data.byteLength));
        while (cursor.bytesRemaining()) {
          const entry = cursor.offset, child = parseRecord(cursor, true);
          if (!child) throw Error('MCAP 数据块中的记录被截断');
          if (child.type === 'Schema') this.schema(child);
          if (child.type === 'Channel') this.mcapChannel(child);
          if (child.type === 'Message') messages.push({ channel: String(child.channelId), time: child.logTime, data: child.data, entry });
        }
      } else throw Error('无效 MCAP 数据块');
    }
    return { messages, bytes: data.byteLength + messages.length * 80 };
  }
  private recordedType(channel: Channel, schema?: StoredSchema) {
    if (schema?.problem) throw schema.problem;
    if (!schema?.bytes || schema.encoding !== 'protobuf') {
      throw new UiError(message('消息主题 {0} 需要嵌入 Protobuf 描述符', channel.topic));
    }
    const cached = this.schemaTypes.get(schema);
    if (cached) return cached;
    // The MCAP helper decodes with its own protobuf.js runtime.
    const type = protobufRootFromDescriptor(schema.bytes).lookupType(schema.name);
    this.rawDecoders.set(type, bufDecoder(schema.bytes,schema.name,type));
    this.schemaTypes.set(schema,type);
    return type;
  }

  /** A missing definition may be supplied by agreeing declarations in this file. */
  resolveSameFileDefinition(channel: string, requiredField: string) {
    const own = this.channels.get(channel)!;
    if (!own.type || own.encoding !== 'protobuf') return;
    const checkedKey=JSON.stringify([channel,requiredField]);
    if (this.checkedDefinitions.has(checkedKey)) return;
    this.checkedDefinitions.add(checkedKey);
    const schema = this.originalSchema(own);
    try {
      if (this.projectCatalog) this.recordedType(own,schema);
      else if (!this.decoders.has(channel)) this.recordedType(own,schema);
      // A usable recorded declaration that omits this field is authoritative.
      return;
    } catch { /* Check the declared types after the file's channel sections have been read. */ }
    let selected: {topic: string; schema: StoredSchema; bytes: Uint8Array} | undefined;
    for (const donor of this.channels.values()) {
      if (donor === own || donor.type !== own.type || donor.encoding !== 'protobuf') continue;
      const definition = this.originalSchema(donor);
      const bytes = definition?.originalBytes ?? definition?.bytes;
      if (!bytes?.length || !definition) continue;
      try { if (!this.recordedType(donor,definition).fields[requiredField]) continue; }
      catch { continue; }
      if (selected && (selected.bytes.length !== bytes.length || bytes.some((v,i) => selected!.bytes[i] !== v))) {
        this.definitionFailures.set(channel,new UiError(message('同文件同类型描述符冲突')));
        own.error = '同文件同类型描述符冲突'; return;
      }
      selected ??= {topic: donor.topic,schema:definition,bytes};
    }
    if (selected) {
      this.borrowed.set(channel,selected.schema);
      this.decoders.delete(channel); own.definitionTopic = selected.topic; delete own.error;
    }
  }

  enumNumber(channel: string, field: string, value: string|number|undefined) {
    if (typeof value !== 'string') return value;
    const enumeration = this.decoder(channel).type.fields[field]?.resolve().resolvedType as protobuf.Enum | undefined;
    return enumeration?.values?.[value] ?? value;
  }
  hasField(channel: string, field: string) {return !!this.decoder(channel).type.fields[field];}

  hasRepeatedMessageField(channel: string, name: string) {
    const { type, recorded } = this.decoder(channel);
    const field = (recorded ?? type).fields[name]?.resolve();
    return field?.repeated === true && 'fieldsArray' in (field.resolvedType ?? {});
  }

  hasFieldPath(channel: string, path: string) {
    let type: protobuf.Type | undefined = this.decoder(channel).type;
    const parts = path.split('.');
    for (let i = 0; i < parts.length; i++) {
      const field: protobuf.Field | undefined = type?.fields?.[parts[i]!];
      if (!field) return false;
      if (i === parts.length - 1) return true;
      type = field.resolve().resolvedType as protobuf.Type | undefined;
    }
    return false;
  }

  private decoder(channel: string): ChannelDecoder {
    const conflict=this.definitionFailures.get(channel);
    if (conflict) throw conflict;
    const existing = this.decoders.get(channel);
    if (existing) return existing;
    const c = this.channels.get(channel); if (!c) throw new UiError(message('消息缺少通道定义 {0}', channel));
    if (c.encoding !== 'protobuf') throw new UiError(message('消息主题 {0} 需要嵌入 Protobuf 描述符', c.topic));
    const schema = this.borrowed.get(channel) ?? this.schemas.get(c.schemaId);
    if (!this.projectCatalog) {
      const decoder = { type: this.recordedType(c, schema) };
      c.type = schema!.name;
      this.decoders.set(channel, decoder);
      return decoder;
    }

    let recorded: protobuf.Type | undefined, recordedError: unknown;
    try { recorded = this.recordedType(c, schema); recorded.resolveAll(); }
    catch (reason) { recorded = undefined; recordedError = reason; }
    const effective = resolveProjectSchema(recorded, c.type, this.projectCatalog);
    c.schema = effective.info;
    if (!effective.type) throw recordedError ?? new UiError(message('消息主题 {0} 无可用的 Protobuf 定义', c.topic));
    if (!this.rawDecoders.has(effective.type)) {
      const root = effective.type.root as protobuf.Root & {toDescriptor(syntax:string):unknown};
      const bytes = effective.descriptor ??
          (descriptor as any).FileDescriptorSet.encode(root.toDescriptor('proto2')).finish();
      this.rawDecoders.set(effective.type,
          bufDecoder(bytes, effective.type.fullName, effective.type, !effective.descriptor));
    }
    const decoder = { type: effective.type, recorded: effective.type !== recorded ? recorded : undefined };
    this.decoders.set(channel, decoder);
    return decoder;
  }

  controlDiagnosticSchema(channel: string): MpcDiagnosticSchema | undefined {
    const decoder = this.decoder(channel);
    if (decoder.diagnostics === undefined) {
      const type = decoder.recorded ?? decoder.type;
      const debug = type.fields.debug?.resolve().resolvedType as protobuf.Type | undefined;
      const summary = debug?.fields?.mpc_diagnostic_debug?.resolve().resolvedType as protobuf.Type | undefined;
      // The publisher's enums belong to this channel. A project overlay may have renumbered its slots.
      const slots = (name: string) => ({ ...(summary?.get(name) as protobuf.Enum | null)?.valuesById });
      decoder.diagnostics = summary ? { kind: 'tiered', faults: slots('FaultSlot'), info: slots('InfoSlot') }
        : debug?.fields?.mpc_fault_debug ? { kind: 'legacy' } : null;
    }
    return decoder.diagnostics ?? undefined;
  }

  private readMessage(channel: string, read: (type: protobuf.Type) => Message): Message {
    const { type, recorded } = this.decoder(channel);
    try { return read(type); }
    catch (reason) {
      if (!recorded) throw reason;
      const info = this.channels.get(channel)?.schema;
      if (info && !info.notes.some(note => note.key === '部分消息使用录包定义解码')) {
        info.notes.push({ ...message('部分消息使用录包定义解码'), detail: String(reason) });
      }
      return read(recorded);
    }
  }

  decode(channel: string, bytes: Uint8Array): Message {
    return this.readMessage(channel,type => {
      const read = this.rawDecoders.get(type);
      return read ? read(bytes) : object(type,bytes);
    });
  }
  project(channel: string, bytes: Uint8Array, paths: readonly string[], projection: boolean | 'recorded' = false): Message {
    const repeated = projection !== false;
    const prepare = (type: protobuf.Type) => compileProjection(type, paths, !!this.projectCatalog || repeated, repeated,
      projection === 'recorded' ? this.rawDecoders.get(type) : undefined);
    // A caller can edit a mutable path list between reads. Query-owned frozen lists are reusable.
    if (!Object.isFrozen(paths)) {
      return this.readMessage(channel, type => prepare(type)(bytes));
    }
    const cache = projection === 'recorded' ? this.recordedProjections : repeated ? this.repeatedProjections : this.projections;
    let plans = cache.get(paths);
    if (!plans) { plans = new WeakMap(); cache.set(paths, plans); }
    return this.readMessage(channel, type => {
      let read = plans.get(type);
      if (!read) {
        read = prepare(type);
        plans.set(type, read);
      }
      return read(bytes);
    });
  }
  private envelope(ref: MessageRef, block: CachedBlock): Envelope {
    const messages = block.messages;
    let index = this.blocks[ref.chunk]?.kind === 'record' ? ref.entry : block.cursor ?? 0;
    if (messages[index]?.entry !== ref.entry) {
      if (messages[index + 1]?.entry === ref.entry) index++;
      else index = lowerBound(messages, ref.entry, message => message.entry);
    }
    const item = messages[index];
    if (item?.entry !== ref.entry || item.channel !== ref.channel) throw Error('消息索引与文件内容不一致');
    block.cursor = index;
    return item;
  }
  private workingBlock?: {index:number; block:CachedBlock};
  private messageBlock(chunk: number) {
    if (this.workingBlock?.index === chunk) return this.workingBlock.block;
    this.workingBlock = undefined;
    if (this.recentChunk === chunk) {
      const hit = this.cache.get(chunk);
      if (hit) return hit;
    }
    this.recentChunk = chunk;
    return this.readBlock(chunk);
  }
  async projectedMessage(ref: MessageRef, paths: readonly string[], projection: boolean | 'recorded' = false): Promise<Message> {
    const block = this.messageBlock(ref.chunk);
    const item = this.envelope(ref, block instanceof Promise ? await block : block);
    return this.project(item.channel, item.data, paths, projection);
  }
  async message(ref: MessageRef): Promise<Message> {
    const block = this.messageBlock(ref.chunk);
    const item = this.envelope(ref, block instanceof Promise ? await block : block);
    return this.decode(item.channel, item.data);
  }
  async rawMessage(ref: MessageRef) {
    const block = this.messageBlock(ref.chunk);
    return this.envelope(ref, block instanceof Promise ? await block : block).data;
  }
  fields(channel: string): string[] {
    const output: string[] = [];
    function visit(type: any, prefix: string, depth: number, seen: Set<string>) {
      if (depth > 9 || output.length > 15000 || seen.has(type.fullName)) return;
      const next = new Set(seen); next.add(type.fullName); type.resolveAll();
      for (const field of type.fieldsArray) {
        const path = prefix + field.name; output.push(path);
        if (field.resolvedType?.fieldsArray) visit(field.resolvedType, path + (field.repeated ? '[].' : field.map ? '[key].' : '.'), depth + 1, next);
      }
    }
    visit(this.decoder(channel).type, '', 0, new Set()); return output;
  }
  resolveProjectChannels() {
    if (!this.projectCatalog) return;
    for (const [key, c] of this.channels) {
      if (c.encoding !== 'protobuf') continue;
      try { this.decoder(key); }
      catch (reason) { c.error ??= String(reason); }
    }
  }
  async scan(onMessage: (ref: MessageRef, data: Uint8Array, channel: Channel) => void, progress: (fraction: number) => void,
    cancelled: () => boolean, conversion?: { requireIndex: boolean; undeclaredRecordMessage?: (ref: MessageRef) => void }): Promise<void> {
    this.conversionScan = !!conversion;
    const indexSections = new Map<number, number>();
    let verifiedIndex = false, dataEnd = false;
    const first = await this.bytes(0, Math.min(16, this.file.size));
    const isMcap = first.length >= 8 && [...first.subarray(0, 8)].join(',') === '137,77,67,65,80,48,13,10';
    this.format = isMcap ? 'MCAP' : 'record';
    let position = isMcap ? 8 : 2064;
    if (isMcap) {
      if (conversion) {
        const footer = await this.bytes(this.file.size - 37, 37);
        if (footer[0] !== 2 || new DataView(footer.buffer, footer.byteOffset).getBigUint64(1, true) !== 20n ||
            !footer.subarray(29).every((v, i) => v === first[i])) throw Error('文件末尾截断。');
      }
      try {
        const reader = await this.mcapIndex();
        for (const s of reader.schemasById.values()) this.schema(s);
        for (const c of reader.channelsById.values()) this.mcapChannel(c);
      } catch { this.warnings.push(message('MCAP 无可用完整索引，按记录块扫描。')); }
    } else {
      if (first.length < 16 || new DataView(first.buffer).getUint32(0, true) !== 0) throw Error('不是可识别的 record/MCAP 文件');
      if (conversion && this.file.size < 2064) throw Error('文件末尾截断。');
      const size = safeSize(new DataView(first.buffer).getBigUint64(8, true), Math.min(2048, this.file.size - 16));
      const header = internal('Header').decode(await this.bytes(16, size)) as any;
      if (header.major_version !== 1) throw new UiError(message('不支持的 record 主版本 {0}', header.major_version));
      this.recordHeader = header;
      this.recordCompression = ({ 0: '', 1: 'bz2', 3: 'zstd' } as Record<number, string>)[header.compress];
      if (this.recordCompression === undefined) throw new UiError(message('不支持的 record 压缩方式 {0}', header.compress));
      if (!header.is_complete || header.index_position?.toString() === '0') this.warnings.push(message('record 未完成或缺少索引，扫描可恢复的完整块。'));
    }
    let prefixStart = -1;
    let prefixBytes: Uint8Array = new Uint8Array();
    let lastProgress = performance.now();
    progress(0);
    while (position < this.file.size - (isMcap ? 8 : 0)) {
      if (cancelled()) throw Error('操作已取消');
      const prefixSize = isMcap ? 9 : 16;
      if (position + prefixSize > this.file.size) {
        if (conversion) throw Error('文件末尾截断。');
        this.warnings.push(message('文件末尾截断。')); break;
      }
      if (prefixStart < 0 || position + prefixSize > prefixStart + prefixBytes.length) {
        prefixStart = position;
        prefixBytes = await this.bytes(position, Math.min(16 * 1024, this.file.size - position));
      }
      const view = new DataView(prefixBytes.buffer, prefixBytes.byteOffset + position - prefixStart, prefixSize);
      const opcode = isMcap ? view.getUint8(0) : view.getUint32(0, true);
      if (conversion && !isMcap && opcode === 3 && !conversion.requireIndex) break;
      let size: number;
      try { size = safeSize(view.getBigUint64(isMcap ? 1 : 8, true), this.file.size - position - prefixSize); }
      catch (error) { if (conversion) throw error; this.warnings.push(message('文件末尾含不完整数据块，已保留前面的记录。')); break; }
      if (isMcap && [2, 15].includes(opcode)) {
        dataEnd = opcode === 15 && size === 4;
        if (conversion && dataEnd) {
          const checksum = await this.bytes(position + prefixSize, 4);
          await this.verifyDataCrc(position, new DataView(checksum.buffer, checksum.byteOffset).getUint32(0, true), cancelled);
        }
        break;
      }
      if (conversion?.requireIndex && !isMcap) {
        if ([1, 2, 4].includes(opcode)) indexSections.set(position, opcode);
        if (opcode === 3) {
          const index = internal('Index').decode(await this.bytes(position + prefixSize, size)) as any;
          verifiedIndex = this.recordHeader?.is_complete && String(this.recordHeader?.index_position) === String(position);
          for (const entry of index.indexes ?? []) {
            const offset = Number(entry.position);
            if (indexSections.get(offset) !== entry.type || !indexSections.delete(offset)) verifiedIndex = false;
          }
          verifiedIndex = verifiedIndex && !indexSections.size;
        }
      }
      if (conversion && isMcap && opcode === 12) {
        const meta = this.parseMcap(await this.bytes(position, size + prefixSize));
        if (meta?.type === 'Metadata' && meta.name === 'cyber_record.header.v1') {
          for (const [key, value] of meta.metadata) this.recordMetadata.set(key, value);
        }
      }
      const isBlock = isMcap ? [5, 6].includes(opcode) : opcode === 2;
      if (isBlock) {
        const blockId = this.blocks.length;
        this.blocks.push({ offset: position + (isMcap ? 0 : prefixSize), size: size + (isMcap ? prefixSize : 0), kind: isMcap ? 'mcap' : 'record' });
        try {
          const block = await this.loadBlock(blockId);
          for (const item of block.messages) {
            this.count++;
            const channel = this.channels.get(item.channel);
            const ref = { file: this.index, channel: item.channel, chunk: blockId, entry: item.entry, time: item.time, id: `${this.index}:${blockId}:${item.entry}` };
            if (!channel) {
              if (!isMcap && conversion?.undeclaredRecordMessage) { conversion.undeclaredRecordMessage(ref); continue; }
              if (conversion) throw new UiError(message('缺少消息通道 {0}', item.channel));
              this.warnings.push(message('缺少消息通道 {0}', item.channel)); continue;
            }
            onMessage(ref, item.data, channel);
          }
        } catch (error) {
          if (conversion) throw error;
          this.skippedBlocks.push(blockId);
          const cause = errorNotice(error);
          this.warnings.push({ ...message('数据块 {0} 读取失败 · {1}', position, cause), detail: cause.detail });
        }
      } else if (isMcap && [3, 4].includes(opcode)) {
        const record = this.parseMcap(await this.bytes(position, size + prefixSize));
        if (record?.type === 'Schema') this.schema(record);
        if (record?.type === 'Channel') this.mcapChannel(record);
      } else if (!isMcap && opcode === 4) this.recordChannel(internal('Channel').decode(await this.bytes(position + prefixSize, size)));
      position += prefixSize + size;
      const now = performance.now();
      if (now - lastProgress >= 100) { progress(position / this.file.size); lastProgress = now; }
    }
    if (conversion && isMcap && !dataEnd) throw Error('文件末尾截断。');
    if (conversion?.requireIndex && !isMcap && !verifiedIndex) throw new UiError(message('需要有效的 record 索引。'));
    if (conversion && this.recordHeader?.is_complete && BigInt(this.recordHeader.message_number.toString()) !== BigInt(this.count))
      throw new UiError(message('录包头部与实际读取的消息数不一致。'));
    this.warnings.splice(100);
    progress(1);
  }
  clearCache() { this.workingBlock = undefined; this.cache.clear(); this.cacheBytes = 0; this.readWindow = undefined; this.recentChunk = -1; }
}
