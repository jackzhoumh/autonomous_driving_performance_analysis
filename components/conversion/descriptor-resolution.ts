import {message, type UiMessage} from '../../base/i18n/i18n';
import type {Channel, MessageRef} from '../contracts/types';
import type {RecordedFile} from '../recording/readers';
import type {ConversionSchema} from './conversion-schema';
import {digestHex} from '../security/crypto-platform';

/** Public cyber_record provenance for one original topic in one input shard. */
export type DescriptorResolution = {
  method: 'payload' | 'same_type';
  schema_sha256: string;
  message_count: number;
  evidence_topics: Record<string, number>;
  candidates: Record<string, string[]>;
};

export type ResolutionEntry = {
  output: string;
  inputIndex: number;
  source: string;
  topic: string;
  type: string;
  evidence: DescriptorResolution;
};

export interface Candidate {
  schema: ConversionSchema;
  sources: string[];
}

export interface DescriptorConflict {
  missing: Channel[];
  candidates: Candidate[];
}

interface Peer {
  channel: Channel;
  count: number;
  matches: Candidate[];
}

function explains(schema: ConversionSchema, payload: Uint8Array): boolean {
  try {
    schema.payload.validate(payload, true);
    return true;
  } catch {
    return false;
  }
}

export async function resolveConflicts(
    file: RecordedFile, refs: readonly MessageRef[], conflicts: Map<string, DescriptorConflict>,
    cancelled: () => boolean, reject: (topic: string, reason: UiMessage) => void) {
  const resolved = new Map<Channel, {schema: ConversionSchema; evidence: DescriptorResolution}>();
  if (!conflicts.size) return resolved;

  const byKey = new Map<string, Peer>();
  const byType = new Map<string, Peer[]>();
  for (const [key, channel] of file.channels) {
    const group = conflicts.get(channel.type);
    if (!group) continue;
    const declaration = file.originalSchema(channel);
    const matches = group.candidates.filter(candidate => !declaration?.problem &&
      (!declaration?.bytes?.length || candidate.sources.includes(channel.topic)));
    const peer = {channel, count: 0, matches};
    byKey.set(key, peer);
    const siblings = byType.get(channel.type);
    if (siblings) siblings.push(peer);
    else byType.set(channel.type, [peer]);
  }

  // Use the physical index before convertRecordings applies the export filters.
  for (const ref of refs) {
    if (cancelled()) throw Error('操作已取消');
    const peer = byKey.get(ref.channel);
    if (!peer) continue;
    peer.count++;
    if (!peer.matches.length) continue;
    const payload = await file.rawMessage(ref);
    peer.matches = peer.matches.filter(candidate => explains(candidate.schema, payload));
  }

  for (const [type, group] of conflicts) {
    const peers = byType.get(type)!;
    const nonempty = peers.filter(peer => peer.count > 0);
    const first = nonempty[0]?.matches[0];
    const consensus = nonempty.every(p => p.matches.length === 1 && p.matches[0] === first) ? first : undefined;
    const digests = new Map<Candidate, string>();
    for (const candidate of group.candidates) {
      digests.set(candidate, await digestHex('SHA-256', Uint8Array.from(candidate.schema.bytes)));
    }
    const candidates = Object.fromEntries([...digests].sort((a, b) => a[1].localeCompare(b[1]))
      .map(([candidate, digest]) => [digest, candidate.sources]));
    const sources = group.candidates.flatMap(candidate => candidate.sources).sort().join(', ');
    for (const channel of group.missing) {
      const peer = byKey.get(channel.topic)!;
      const choice = peer.count ? (peer.matches.length === 1 ? peer.matches[0] : undefined) : consensus;
      if (!choice) {
        reject(channel.topic, peer.count
          ? message('类型 {0} 的 {1} 个候选通过全部 {2} 条消息核验。候选来源 {3}', type, peer.matches.length, peer.count, sources)
          : message('空话题缺少同分片同类型频道的一致判定。类型 {0}，候选来源 {1}', type, sources));
        continue;
      }
      const witnesses = peer.count ? [peer] : nonempty;
      const evidenceTopics = Object.fromEntries(witnesses.map(p => [p.channel.topic, p.count] as const)
        .sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0));
      resolved.set(channel, {schema: choice.schema, evidence: {
        method: peer.count ? 'payload' : 'same_type', schema_sha256: digests.get(choice)!,
        message_count: peer.count, evidence_topics: evidenceTopics, candidates,
      }});
    }
  }
  return resolved;
}
