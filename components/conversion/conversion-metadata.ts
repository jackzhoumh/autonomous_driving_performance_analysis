import type { FileLike, MessageRef, RecordingMetadata } from '../contracts/types';
import type { ConversionInput } from './conversion-options';
import { RecordedFile, recordType } from '../recording/readers';

function metadata(topics: Iterable<string>, first?: bigint, last?: bigint): RecordingMetadata {
  return { topics: [...new Set(topics)].sort(), firstNs: first?.toString(), lastNs: last?.toString() };
}

async function fromMcapIndex(file: RecordedFile) {
  const { channelsById, statistics, chunkIndexes } = await file.mcapIndex();
  if (!statistics || channelsById.size !== statistics.channelCount) return;
  const { messageCount, messageStartTime: first, messageEndTime: last, channelMessageCounts } = statistics;
  if (first > last) return;
  let counted = 0n;
  for (const [id, count] of channelMessageCounts) {
    if (!channelsById.has(id)) return;
    counted += count;
  }
  if (channelMessageCounts.size && counted !== messageCount) return;
  for (const chunk of chunkIndexes) {
    if (chunk.messageIndexOffsets.size && (chunk.messageStartTime < first || chunk.messageEndTime > last)) return;
    for (const id of chunk.messageIndexOffsets.keys()) if (!channelsById.has(id)) return;
  }
  const topics = [...channelsById.values()].map(channel => channel.topic);
  return messageCount ? metadata(topics, first, last) : metadata(topics);
}

// A complete Cyber index repeats each channel declaration and the boundaries of each chunk.
// Missing caches (including a missing scalar whose default happens to be zero) need a scan.
async function fromRecordIndex(file: FileLike) {
  const prefix = new Uint8Array(await file.slice(0, 2064).arrayBuffer());
  if (prefix.length !== 2064) return;
  const view = new DataView(prefix.buffer);
  const length = view.getBigUint64(8, true);
  if (view.getUint32(0, true) !== 0 || length > 2048n) return;
  const header = recordType('Header').decode(prefix.subarray(16, 16 + Number(length))) as any;
  const index = BigInt(header.index_position.toString());
  if (header.major_version !== 1 || !header.is_complete || index < 2064n || index + 16n > BigInt(file.size)) return;
  const offset = Number(index);
  const section = new DataView(await file.slice(offset, offset + 16).arrayBuffer());
  const size = section.getBigUint64(8, true);
  if (section.getUint32(0, true) !== 3 || size > BigInt(file.size - offset - 16)) return;
  const bytes = await file.slice(offset + 16, offset + 16 + Number(size)).arrayBuffer();
  const { indexes } = recordType('Index').decode(new Uint8Array(bytes)) as any;
  const topics = new Set<string>(), positions = new Set<number>();
  let first: bigint | undefined, last: bigint | undefined;
  let channelMessages = 0n, chunkMessages = 0n, headers = 0, bodies = 0;
  for (const item of indexes) {
    const position = Number(item.position);
    if (position < 2064 || position >= offset || positions.has(position)) return;
    positions.add(position);
    if (item.type === 4) {
      const cache = item.channel_cache;
      if (!cache?.name || topics.has(cache.name) || !Object.hasOwn(cache, 'message_number')) return;
      topics.add(cache.name);
      channelMessages += BigInt(cache.message_number.toString());
    } else if (item.type === 1) {
      const cache = item.chunk_header_cache;
      if (!cache || !Object.hasOwn(cache, 'message_number')) return;
      headers++;
      const count = BigInt(cache.message_number.toString());
      chunkMessages += count;
      if (!count) continue;
      if (!Object.hasOwn(cache, 'begin_time') || !Object.hasOwn(cache, 'end_time')) return;
      const start = BigInt(cache.begin_time.toString()), end = BigInt(cache.end_time.toString());
      if (end < start) return;
      if (first === undefined || start < first) first = start;
      if (last === undefined || end > last) last = end;
    } else if (item.type === 2) bodies++;
    else return;
  }
  const count = BigInt(header.message_number.toString());
  if (topics.size !== Number(header.channel_number) || headers !== bodies || channelMessages !== count || chunkMessages !== count) return;
  if (count && (first?.toString() !== header.begin_time.toString() || last?.toString() !== header.end_time.toString())) return;
  return metadata(topics, first, last);
}

export async function readConversionMetadata(input: ConversionInput, cancelled: () => boolean): Promise<RecordingMetadata> {
  const file = new RecordedFile(input.file, 0, 0);
  let indexed: RecordingMetadata | undefined;
  try { indexed = input.format === 'MCAP' ? await fromMcapIndex(file) : await fromRecordIndex(input.file); }
  catch { /* Partial summaries and unfinished records can still contain full channel declarations. */ }
  if (cancelled()) throw new DOMException('Cancelled', 'AbortError');
  if (indexed) return indexed;
  let first: bigint | undefined, last: bigint | undefined;
  const undeclared = new Set<string>();
  function observe(ref: MessageRef) {
    if (first === undefined || ref.time < first) first = ref.time;
    if (last === undefined || ref.time > last) last = ref.time;
  }
  await file.scan(observe, () => {}, cancelled, { requireIndex: false,
    undeclaredRecordMessage(ref) { undeclared.add(ref.channel); observe(ref); } });
  return metadata([...undeclared, ...[...file.channels.values()].map(channel => channel.topic)], first, last);
}
