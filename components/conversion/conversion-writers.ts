import {recordCodec} from '../recording/record-codec';
import { McapWriter } from '@mcap/core';
import { recordType } from '../recording/readers';
import type { ConversionSchema } from './conversion-schema';
import type {DescriptorResolution} from './descriptor-resolution';

export interface OutputStream {
  position(): bigint;
  write(bytes: Uint8Array): Promise<unknown>;
  replaceHeader(bytes: Uint8Array): Promise<void>;
}
export interface OutputChannel { topic: string; type: string; schema?: ConversionSchema; opaque?: Uint8Array; bundledRoot?: string; evidence?: DescriptorResolution }
export interface RecordingWriter {
  add(topic: string, stamp: bigint, data: Uint8Array): Promise<void>;
  end(mergeMetadata?: Map<string, string>): Promise<void>;
}

export async function mcapWriter(output: OutputStream, channels: OutputChannel[], header?: Map<string,string>): Promise<RecordingWriter> {
  const zstd = await import('@foxglove/wasm-zstd');
  await zstd.isLoaded;
  const writer = new McapWriter({ writable: output, chunkSize: 1024 * 1024,
    compressChunk: data => ({ compression: 'zstd', compressedData: zstd.compress(data) }) });
  await writer.start({ library: 'autonomous_driving_performance_analysis', profile: 'cyber_record' });
  if (header) await writer.addMetadata({ name: 'cyber_record.header.v1', metadata: header });
  const schemas = new Map<string, number>(), ids = new Map<string, number>();
  for (const channel of channels) {
    const schema = channel.schema!;
    let schemaId = schemas.get(schema.fingerprint);
    if (schemaId === undefined) {
      schemaId = await writer.registerSchema({ name: schema.name, encoding: 'protobuf', data: schema.bytes });
      schemas.set(schema.fingerprint, schemaId);
    }
    const metadata = new Map<string, string>();
    if (header && channel.bundledRoot) metadata.set('cyber_record.bundled_root', channel.bundledRoot);
    if (header && channel.evidence) metadata.set('cyber_record.descriptor_resolution', JSON.stringify(channel.evidence));
    ids.set(channel.topic, await writer.registerChannel({ topic: channel.topic, schemaId, metadata, messageEncoding: 'protobuf' }));
  }
  return {
    add: (topic, stamp, data) => writer.addMessage({ channelId: ids.get(topic)!, logTime: stamp, publishTime: stamp, sequence: 0, data }),
    async end(metadata) { if (metadata) await writer.addMetadata({ name: 'cyber_record.merge.v1', metadata }); await writer.end(); },
  };
}
function section(type: number, name: string, value: Record<string, unknown>, reserve = 0) {
  const proto = recordType(name);
  return sectionBytes(type, proto.encode(proto.fromObject(value)).finish(), reserve);
}
function sectionBytes(type: number, data: Uint8Array, reserve = 0) {
  const buffer = new Uint8Array(16 + (reserve || data.length)), view = new DataView(buffer.buffer);
  view.setUint32(0, type, true); view.setBigUint64(8, BigInt(data.length), true); buffer.set(data, 16);
  return buffer;
}

export async function cyberWriter(output: OutputStream, channels: OutputChannel[], metadata: Map<string,string>): Promise<RecordingWriter> {
  const codec = await recordCodec();
  const indexes: Record<string,unknown>[] = [], cache = new Map<string, Record<string,any>>();
  const header: Record<string,unknown> = { major_version: 1, minor_version: 0, compress: 0,
    chunk_interval: metadata.get('chunk_interval') ?? '20000000000', segment_interval: metadata.get('segment_interval') ?? '60000000000',
    chunk_raw_size: metadata.get('chunk_raw_size') ?? 209715200, segment_raw_size: metadata.get('segment_raw_size') ?? 2147483648 };
  await output.write(section(0, 'Header', header, 2048));
  for (const channel of channels) {
    const declaration = { name: channel.topic, message_type: channel.type, proto_desc: channel.opaque ?? channel.schema?.cyberTree() ?? new Uint8Array() };
    const item = { ...declaration, message_number: 0 };
    cache.set(channel.topic, item);
    indexes.push({ type: 4, position: output.position().toString(), channel_cache: item });
    await output.write(section(4, 'Channel', declaration));
  }
  let messages: { channel_name: string; time: string; content: Uint8Array }[] = [];
  let first: bigint | undefined, last = 0n, chunkMin = 0n, chunkMax = 0n, rawSize = 0, count = 0, chunks = 0;
  async function flush() {
    if (!messages.length) return;
    const chunk = { begin_time: chunkMin.toString(), end_time: chunkMax.toString(), message_number: messages.length, raw_size: rawSize };
    indexes.push({ type: 1, position: output.position().toString(), chunk_header_cache: chunk });
    await output.write(section(1, 'ChunkHeader', chunk));
    indexes.push({ type: 2, position: output.position().toString(), chunk_body_cache: { message_number: messages.length } });
    await output.write(sectionBytes(2,codec.writeChunk(messages)));
    messages = []; rawSize = 0; chunks++;
  }
  return {
    async add(topic, stamp, data) {
      if (!messages.length) { chunkMin = stamp; chunkMax = stamp; }
      if (stamp < chunkMin) chunkMin = stamp;
      if (stamp > chunkMax) chunkMax = stamp;
      if (first === undefined || stamp < first) first = stamp;
      if (stamp > last) last = stamp;
      // A small selected message can point into a large decompressed source block.
      messages.push({ channel_name: topic, time: stamp.toString(), content: Uint8Array.from(data) });
      rawSize += data.length; count++; cache.get(topic)!.message_number++;
      if (rawSize >= 4 * 1024 * 1024 || messages.length >= 16384) await flush();
    },
    async end() {
      await flush();
      const index = output.position().toString();
      await output.write(section(3, 'Index', { indexes }));
      await output.replaceHeader(section(0, 'Header', { ...header, is_complete: true, size: output.position().toString(),
        index_position: index, chunk_number: chunks, channel_number: channels.length, message_number: count,
        begin_time: (first ?? 0n).toString(), end_time: last.toString() }, 2048));
    },
  };
}
