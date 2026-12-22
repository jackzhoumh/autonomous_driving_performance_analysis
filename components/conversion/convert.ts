import { crc32 } from '@foxglove/crc';
import { RecordedFile } from '../recording/readers';
import { RecordingTimeIndex } from '../recording/time-index';
import { recordedSchemas, sameBytes, type ConversionSchema } from './conversion-schema';
import type {DescriptorResolution, ResolutionEntry} from './descriptor-resolution';
import { cyberWriter, mcapWriter, type OutputStream, type OutputChannel } from './conversion-writers';
import { outputPaths, timeBounds, type ConversionInput, type ConversionOptions } from './conversion-options';
import type { MessageRef } from '../contracts/types';
import { message, translate, UiError, type UiMessage } from '../../base/i18n/i18n';

export interface ConversionCounts { read: number; filtered: number; skipped: number; deduplicated: number; written: number }
export interface TopicWarning { output: string; source: string; topic: string; reason: UiMessage }
export interface ConversionWarning extends TopicWarning { skipped: number }
export type ConversionStage = 'reading' | 'validating' | 'writing';
const emptyCounts = (): ConversionCounts => ({ read: 0, filtered: 0, skipped: 0, deduplicated: 0, written: 0 });
interface SourceChannel extends OutputChannel { file: number; target: string }
interface Source {
  input: ConversionInput; file: RecordedFile; refs: MessageRef[]; undeclared: Set<MessageRef>;
  channels: Map<string, SourceChannel>; counts: ConversionCounts;
}
interface Destination { path: string; failures: Map<string, ConversionWarning>; onWarning?: (warning: TopicWarning) => void }

function reject(output: Destination, source: string, topic: string, reason: UiMessage) {
  if (output.failures.has(topic)) return;
  const warning = { output: output.path, source, topic, reason };
  output.failures.set(topic, { ...warning, skipped: 0 });
  output.onWarning?.(warning);
}

function equivalent(a: SourceChannel, b: SourceChannel) {
  if (a.type !== b.type || a.schema?.fingerprint !== b.schema?.fingerprint) return false;
  if (!a.opaque && !b.opaque) return true;
  const left = a.opaque ?? a.schema?.cyberTree(), right = b.opaque ?? b.schema?.cyberTree();
  return !!left && !!right && sameBytes(left, right);
}

function outputChannels(channels: SourceChannel[], allowVariants: boolean, inputs: ConversionInput[], output: Destination) {
  const byTopic = new Map<string, SourceChannel[]>();
  for (const c of channels) {
    if (output.failures.has(c.topic)) continue;
    c.target = c.topic;
    const group = byTopic.get(c.topic);
    if (group) group.push(c); else byTopic.set(c.topic, [c]);
  }
  const occupied = new Set(byTopic.keys()), targets = new Map<string, OutputChannel>();
  for (const topic of [...byTopic.keys()].sort()) {
    const group = byTopic.get(topic)!, first = group[0];
    const conflict = group.find(c => !equivalent(first, c));
    if (!conflict) { targets.set(topic, first); continue; }
    if (!allowVariants) {
      reject(output, inputs[conflict.file].path, topic, message('消息定义冲突 {0} · {1}', topic,
        [...new Set([inputs[first.file].path, inputs[conflict.file].path])].join(', ')));
      continue;
    }
    const schemas = new Map(group.map(c => [c.schema!.fingerprint, c.schema!]));
    const variants: { schema: ConversionSchema; covered: ConversionSchema[] }[] = [];
    while (schemas.size) {
      const rest = [...schemas.values()].sort((a,b) => a.fingerprint.localeCompare(b.fingerprint));
      const candidates = rest.map(schema => ({ schema, covered: rest.filter(source => schema.covers(source)) }));
      const best = candidates.sort((a,b) => b.covered.length - a.covered.length)[0];
      variants.push(best);
      for (const c of best.covered) schemas.delete(c.fingerprint);
    }
    const assigned: string[] = [];
    for (const { schema, covered } of variants) {
      let name = topic;
      if (variants.length > 1) {
        let length = 12;
        do { name = topic + '/__schema_' + schema.fingerprint.slice(0, length); length += 4; }
        while (occupied.has(name) && length <= 64);
        if (occupied.has(name)) {
          reject(output, inputs[first.file].path, topic, message('通道定义冲突 {0}', topic));
          for (const assignedName of assigned) { occupied.delete(assignedName); targets.delete(assignedName); }
          break;
        }
        occupied.add(name); assigned.push(name);
      }
      for (const c of group) if (covered.some(s => s.fingerprint === c.schema!.fingerprint)) c.target = name;
      targets.set(name, { topic: name, type: schema.name, schema });
    }
  }
  return targets;
}

function recordHeader(file: RecordedFile) {
  const header = new Map<string, string>(), raw = file.recordHeader;
  if (raw) {
    header.set('version', raw.major_version + '.' + raw.minor_version);
    for (const key of ['chunk_interval','segment_interval','chunk_raw_size','segment_raw_size']) header.set(key, String(raw[key]));
    header.set('chunk_threshold', String(raw.chunk_raw_size));
  }
  return header;
}

function mergeMetadata(sources: Source[], targets: Map<string, OutputChannel>, output: Destination, options: ConversionOptions) {
  const schemaMap = [];
  const rows = [];
  for (const { input, file, counts, channels } of sources) {
    const roots = new Map<string, string>();
    const resolutions = new Map<string, DescriptorResolution>();
    for (const c of channels.values()) {
      if (output.failures.has(c.topic)) continue;
      if (c.bundledRoot) roots.set(c.topic, c.bundledRoot);
      if (c.evidence) resolutions.set(c.topic, c.evidence);
      schemaMap.push({ original_topic: c.topic, source_file_indices: [c.file], message_type: c.type,
        source_schema: c.schema!.fingerprint, output_topic: c.target, target_schema: targets.get(c.target)!.schema!.fingerprint });
    }
    rows.push({ input_index: file.index, path: input.path, read_messages: counts.read, filtered_messages: counts.filtered,
      output_messages: counts.written, deduplicated_messages: counts.deduplicated,
      skipped_messages: output.failures.size ? counts.skipped : undefined,
      bundled_schema_roots: roots.size ? Object.fromEntries(roots) : undefined,
      descriptor_resolutions: resolutions.size ? Object.fromEntries(resolutions) : undefined });
  }
  const meta = new Map(Object.entries({ sources: JSON.stringify(rows), schema_map: JSON.stringify(schemaMap),
    ordering: 'timestamp,input_index,source_message_ordinal', deduplicate: String(options.deduplicate),
    schema_policy: options.strictSchema ? 'strict' : 'compatible' }));
  if (output.failures.size) meta.set('skipped_topics', JSON.stringify(Object.fromEntries(
    [...output.failures].map(([topic, w]) => [topic, { source: w.source, reason: translate(w.reason, 'en') }]))));
  return meta;
}

export async function convertRecordings(inputs: ConversionInput[], options: ConversionOptions,
  createOutput: (path: string) => OutputStream, progress: (stage: ConversionStage, fraction: number) => void, cancelled: () => boolean,
  onWarning?: (warning: TopicWarning) => void) {
  const outputs: Destination[] = outputPaths(inputs, options.mode).map(path => ({ path, failures: new Map(), onWarning }));
  const merge = options.mode === 'merge', separate = options.mode === 'separate';
  const topics = new Set(options.topics), sources: Source[] = [];
  let origin: bigint | undefined, total = 0;
  for (const [index, input] of inputs.entries()) {
    const output = outputs[separate ? index : 0];
    const file = new RecordedFile(input.file, index, 160 * 1024 * 1024 / inputs.length);
    const source: Source = { input, file, counts: emptyCounts(), refs: [], undeclared: new Set(), channels: new Map() };
    function observe(ref: MessageRef) {
      source.refs.push(ref);
      if (origin === undefined || ref.time < origin) origin = ref.time;
    }
    try {
      await file.scan(observe, fraction => progress('reading', (index + fraction) / inputs.length), cancelled,
        { requireIndex: options.requireIndex, undeclaredRecordMessage(ref) { source.undeclared.add(ref); observe(ref); } });
      if (file.format !== input.format) throw new UiError(message('无法识别录包文件 {0}', input.path));
      const schemas = await recordedSchemas(file, topics, source.refs, cancelled, (topic, reason) => reject(output, input.path, topic, reason));
      for (const [key, channel] of file.channels) {
        if (topics.size && !topics.has(channel.topic)) continue;
        const resolved = schemas.get(channel), raw = file.originalSchema(channel);
        source.channels.set(key, { file: index, topic: channel.topic, target: channel.topic, ...resolved,
          type: resolved?.schema.name || raw?.name || channel.encoding,
          opaque: raw?.encoding !== 'protobuf' && raw?.bytes?.length ? raw.bytes : undefined });
      }
      source.counts.read = file.count;
      total += file.count; sources.push(source);
    } catch (e) { throw new UiError(message('录包处理失败 {0} · {1}', input.path, e instanceof UiError ? e.notice : String(e))); }
  }
  const { start, end } = timeBounds(options, origin ?? 0n);
  const plans = outputs.map((output, i) => {
    const members = separate ? [sources[i]] : sources;
    const channels = members.flatMap(s => [...s.channels.values()]);
    return { output, members, channels, targets: outputChannels(channels, merge && !options.strictSchema, inputs, output) };
  });

  // Validate before registering any output channel. A late bad payload removes its earlier rows and every mapped variant.
  let validated = 0, selected = 0;
  progress('validating', 0);
  for (const plan of plans) {
    const { output, members, targets } = plan;
    const before = output.failures.size;
    for (const source of members) {
      let retained = 0;
      for (const ref of source.refs) {
        if (cancelled()) throw Error('操作已取消');
        if (++validated % 1024 === 0) progress('validating', validated / total);
        const channel = source.channels.get(ref.channel);
        const topic = channel?.topic ?? source.file.channels.get(ref.channel)?.topic ?? ref.channel;
        if ((topics.size && !topics.has(topic)) || (start !== undefined && ref.time < start) || (end !== undefined && ref.time > end)) {
          source.counts.filtered++; continue;
        }
        source.refs[retained++] = ref;
        if (output.failures.has(topic)) continue;
        if (!channel || source.undeclared.has(ref)) {
          reject(output, source.input.path, topic, message('缺少消息通道 {0}', topic)); continue;
        }
        if (!channel.schema) continue;
        const target = targets.get(channel.target)!.schema!;
        // A payload-selected schema already passed both wire and required-field
        // checks for every message on this physical channel, including out-of-window rows.
        const witnessed = channel.evidence?.method === 'payload';
        if (witnessed && target.fingerprint === channel.schema.fingerprint) continue;
        const bytes = await source.file.rawMessage(ref);
        try {
          if (!witnessed) channel.schema.payload.validate(bytes);
          if (target.fingerprint !== channel.schema.fingerprint) target.payload.validate(bytes);
        } catch (e) {
          reject(output, source.input.path, topic, message('消息在 {0} ns 解码失败 · {1}', String(ref.time), String(e)));
        }
      }
      source.refs.length = retained;
      selected += retained;
    }
    if (output.failures.size !== before) plan.targets = outputChannels(plan.channels, merge && !options.strictSchema, inputs, output);
  }
  progress('validating', 1);
  let processed = 0;
  for (const { output, members, targets } of plans) {
    if (cancelled()) throw Error('操作已取消');
    const file = members[0].file, sink = createOutput(output.path), header = recordHeader(file);
    const declarations = [...targets.values()];
    const writer = options.mode === 'record' ? await cyberWriter(sink, declarations, file.recordMetadata.size ? file.recordMetadata : header)
      : await mcapWriter(sink, declarations, merge ? undefined : header);
    const refs = merge || file.format === 'MCAP'
      ? new RecordingTimeIndex(members.flatMap(s => s.refs), sources.length).all : members[0].refs;
    const duplicates = new Map<string, MessageRef[]>();
    let stamp: bigint | undefined;
    for (const ref of refs) {
      if (cancelled()) throw Error('操作已取消');
      if (++processed % 1024 === 0) progress('writing', processed / selected);
      const source = sources[ref.file], channel = source.channels.get(ref.channel);
      const failure = output.failures.get(channel?.topic ?? ref.channel);
      if (failure) { failure.skipped++; source.counts.skipped++; continue; }
      const bytes = await source.file.rawMessage(ref);
      if (merge && options.deduplicate) {
        if (ref.time !== stamp) { stamp = ref.time; duplicates.clear(); }
        const key = JSON.stringify([channel!.topic, channel!.schema!.fingerprint, bytes.length, crc32(bytes)]);
        const prior = duplicates.get(key) ?? [];
        let match: MessageRef | undefined;
        for (const p of prior) if (sameBytes(bytes, await sources[p.file].file.rawMessage(p))) { match = p; break; }
        if (match && match.file < ref.file) { source.counts.deduplicated++; continue; }
        if (!match) { prior.push(ref); duplicates.set(key, prior); }
      }
      await writer.add(channel!.target, ref.time, bytes); source.counts.written++;
    }
    await writer.end(merge ? mergeMetadata(members, targets, output, options) : undefined);
    for (const source of members) source.file.clearCache();
  }
  progress('writing', 1);
  const sums = emptyCounts();
  for (const { counts } of sources) {
    sums.read += counts.read; sums.filtered += counts.filtered; sums.skipped += counts.skipped;
    sums.deduplicated += counts.deduplicated; sums.written += counts.written;
  }
  const resolutions: ResolutionEntry[] = [];
  for (const {output, channels} of plans) {
    for (const c of channels) {
      if (c.evidence && !output.failures.has(c.topic)) resolutions.push({
        output: output.path, inputIndex: c.file, source: inputs[c.file].path, topic: c.topic, type: c.type, evidence: c.evidence,
      });
    }
  }
  return { ...sums, warnings: outputs.flatMap(o => [...o.failures.values()]), ...(resolutions.length ? {resolutions} : {}) };
}
