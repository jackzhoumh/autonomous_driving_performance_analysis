import type { Association, FaultRow, Message, MessageRef, MpcDiagnosticSchema, TimelineFrame } from '../../contracts/types';
import { comparableStateCycles } from '../../recording/continuity';
import { compareRecordingRefs } from '../../recording/time-index';
import { controlBlockingEvidence, isMpcSummary } from './mpc-diagnostics';

export const controlBlockingId = 'control-blocking';
export const faultHistoryPageSize = 25;
export type FaultHistoryMode = 'fault' | 'blocking' | 'log';
type Evidence = Pick<FaultRow, 'path' | 'value' | 'bit' | 'level' | 'conflict' | 'episode'>;

export interface FaultMoment {
  role: string;
  topic?: string;
  frame: TimelineFrame;
  evidence: Evidence;
}

export interface FaultHistoryEvent {
  start: FaultMoment;
  release?: FaultMoment;
  frames: number;
  durationNs: string;
  gap: boolean;
  alreadyActive: boolean;
}

interface Counts { runs: number; active: number; clear: number; unknown: number; }
export interface FaultHistoryCounts {
  fault: Counts;
  blocking: Counts & { durationNs: string; conflicts: number; firstConflict?: FaultMoment };
  logs: number;
}

export interface FaultHistoryItem {
  id: string;
  kind: 'fault' | 'log' | 'control';
  row: FaultRow;
  code?: string;
  paths: string[];
  bits: number[];
  unmappedChannel?: { file: number; channel: string };
  counts: FaultHistoryCounts;
  files: { file: number; counts: FaultHistoryCounts }[];
}

export interface FaultHistorySummary { items: FaultHistoryItem[]; unreadable: number; }
export interface FaultHistoryQuery {
  id: string;
  file?: number;
  mode: FaultHistoryMode;
  offset: number;
  seek?: { logNs: string; direction: -1 | 1 };
}
export interface FaultHistoryPage { events: FaultHistoryEvent[]; offset: number; total: number; target?: number; }

interface Sample {
  ref: MessageRef;
  frame: TimelineFrame;
  role: string;
  topic?: string;
  position: number;
  adjacent: boolean;
}
interface Run {
  order: MessageRef;
  start: FaultMoment;
  release?: FaultMoment;
  frames: number;
  duration: bigint;
  gap: boolean;
  alreadyActive: boolean;
}

function moment(sample: Sample, evidence: Evidence): FaultMoment {
  const { path, value, bit, level, conflict, episode } = evidence;
  return { frame: sample.frame, topic: sample.topic, role: sample.role, evidence: { path, value, bit, level, conflict, episode } };
}

class Runs {
  readonly events: Run[] = [];
  active = 0;
  clear = 0;
  duration = 0n;
  private last?: Sample;
  private open?: Run;

  observe(value: boolean | undefined, sample: Sample, evidence: Evidence, previousClear?: Sample, clearBefore = false, countClear = true) {
    if (value === undefined) return;
    const previous = this.last && (!previousClear || this.last.position >= previousClear.position) ? this.last : previousClear;
    const adjacent = sample.adjacent && previous?.position === sample.position - 1;
    if (this.open) {
      if (adjacent) {
        const interval = sample.ref.time - previous.ref.time;
        this.open.duration += interval;
        this.duration += interval;
      } else this.open.gap = true;
    }
    if (value) {
      this.active++;
      if (!this.open) {
        this.open = { order: sample.ref, start: moment(sample, evidence), frames: 0, duration: 0n,
          gap: sample.position > 1 && !adjacent, alreadyActive: !previous && !clearBefore };
        this.events.push(this.open);
      }
      this.open.frames++;
    } else {
      if (countClear) this.clear++;
      if (this.open) this.open.release = moment(sample, evidence);
      this.open = undefined;
    }
    this.last = sample;
  }

  finish(frames: number) {
    if (this.open && this.last?.position !== frames) this.open.gap = true;
  }
}

interface Stream {
  file: number;
  channel: string;
  frames: number;
  last?: TimelineFrame;
  tracks: Map<string, Track>;
  groups: Map<string, Coverage>;
}
interface Coverage {
  complete: number;
  last?: Sample;
  open: Set<Track>;
}
interface Track {
  fault: Runs;
  blocking: Runs;
  logs: Run[];
  overrides: number;
  lastOverride?: number;
  conflicts: number;
  firstConflict?: FaultMoment;
}
interface Item {
  kind: FaultHistoryItem['kind'];
  row: FaultRow;
  code?: string;
  group?: string;
  paths: Set<string>;
  bits: Set<number>;
  streams: Map<Stream, Track>;
  visible: boolean;
}
interface Observation {
  id: string;
  row: FaultRow;
  fault?: boolean;
  blocking?: boolean;
  visible: boolean;
  code?: string;
  group?: string;
  kind: Item['kind'];
}
interface Snapshot { complete: boolean; evidence: Evidence; present: Set<Track>; }
interface Totals {
  frames: number;
  fault: Omit<Counts, 'unknown'>;
  blocking: Omit<Counts, 'unknown'>;
  duration: bigint;
  conflicts: number;
  firstConflict?: FaultMoment;
  logs: number;
}

function totals(): Totals {
  return { frames: 0, fault: { runs: 0, active: 0, clear: 0 }, blocking: { runs: 0, active: 0, clear: 0 },
    duration: 0n, conflicts: 0, logs: 0 };
}

function counts(total: Totals): FaultHistoryCounts {
  const count = (value: Totals['fault']) => ({ ...value, unknown: total.frames - value.active - value.clear });
  return { fault: count(total.fault), blocking: { ...count(total.blocking), durationNs: String(total.duration),
    conflicts: total.conflicts, firstConflict: total.firstConflict }, logs: total.logs };
}

function accumulate(total: Totals, frames: number, track?: Track, coverage?: Coverage) {
  total.frames += frames;
  total.fault.clear += (coverage?.complete ?? 0) - (track?.overrides ?? 0);
  if (!track) return;
  for (const kind of ['fault', 'blocking'] as const) {
    total[kind].runs += track[kind].events.length;
    total[kind].active += track[kind].active;
    total[kind].clear += track[kind].clear;
  }
  total.duration += track.blocking.duration;
  total.conflicts += track.conflicts;
  if (track.firstConflict && (!total.firstConflict ||
    BigInt(track.firstConflict.frame.logNs) < BigInt(total.firstConflict.frame.logNs))) total.firstConflict = track.firstConflict;
  total.logs += track.logs.length;
}

function faultState(row: FaultRow) {
  return row.state === 'abnormal' ? true : row.state === 'normal' ? false : undefined;
}

function unmappedBit(row: FaultRow) {
  return row.bit !== undefined && !row.slotId && row.name === 'bit_' + row.bit + '（未映射）';
}

function rowId(row: FaultRow, sample: Sample) {
  if (row.slotGroup === 'fault') {
    if (unmappedBit(row)) return JSON.stringify([row.source, 'slot', sample.ref.file, sample.ref.channel, row.bit]);
    const slot = row.slotId ?? row.name.toUpperCase().replaceAll('.', '_');
    return JSON.stringify([row.source, 'slot', slot]);
  }
  return JSON.stringify([row.source, row.component, row.path, row.bit]);
}

function scalarCode(row: FaultRow): row is FaultRow & { value: string | number } {
  return /(?:^|\.)(?:error_code|code)$/.test(row.path) &&
    (typeof row.value === 'string' || typeof row.value === 'number') && row.bit === undefined;
}

const logLevels = ['INFO', 'WARN', 'ERROR', 'FATAL'] as const;
function logEntries(rows: FaultRow[], data: Message | undefined, visit: (observation: Observation) => void) {
  const reported = new Map<number, FaultRow>();
  for (const row of rows) {
    const match = /^item\.(\d+)\.(msg|log_level)$/.exec(row.path);
    if (!match) continue;
    const index = Number(match[1]);
    if (match[2] === 'msg' || !reported.has(index)) reported.set(index, row);
  }
  for (const [index, row] of reported) {
    const entry = data?.item?.[index], level = entry?.log_level;
    const name = typeof level === 'number' ? logLevels[level] : level;
    if (name !== 'WARN' && name !== 'ERROR' && name !== 'FATAL') continue;
    const value = typeof entry.msg === 'string' ? entry.msg : null;
    const id = JSON.stringify([row.source, 'log', row.component, value]);
    visit({ id, kind: 'log', row: { ...row, name: value?.trim() ? value : '日志文本为空', level: name }, visible: true });
  }
}

export class FaultHistoryBuilder {
  private readonly streams = new Map<string, Stream>();
  private readonly streamsByRole = new Map<string, Stream[]>();
  private readonly items = new Map<string, Item>();
  private unreadable = 0;
  // Row templates are scoped to a single scan. A stable clear bit still
  // advances both state machines, including the first release after a gap.
  private readonly clearBits = new WeakMap<FaultRow,{stream:Stream; track:Track}>();

  constructor(private readonly origin: bigint, private readonly valuePaths: ReadonlySet<string>) {}

  append(ref: MessageRef, association: Association, rows: FaultRow[], schema?: MpcDiagnosticSchema, completeMonitorList = false) {
    const { role, data, topic, sequence } = association;
    if (!data) this.unreadable++;
    const streamId = ref.file + ':' + ref.channel;
    let stream = this.streams.get(streamId);
    if (!stream) {
      stream = { file: ref.file, channel: ref.channel, frames: 0, tracks: new Map(), groups: new Map() };
      this.streams.set(streamId, stream);
      let sources = this.streamsByRole.get(role);
      if (!sources) this.streamsByRole.set(role, sources = []);
      sources.push(stream);
    }
    const frame: TimelineFrame = { id: ref.id, file: ref.file, channel: ref.channel, seq: sequence,
      logNs: String(ref.time), t: Number(ref.time - this.origin) / 1e9 };
    const sample: Sample = { ref, frame, role, topic, position: ++stream.frames,
      adjacent: stream.last !== undefined && comparableStateCycles(stream.last, frame) };
    stream.last = frame;
    const observations = new Map<string, Observation>();
    const snapshots = new Map<string, Snapshot>();
    const monitor = role === 'monitor' || role === 'monitorArm';
    const monitorGroup = JSON.stringify([role, 'fault_data']);
    if (monitor && (completeMonitorList || Array.isArray(data?.fault_data))) {
      const entries: unknown = data?.fault_data;
      snapshots.set(monitorGroup, {
        complete: !!data && (entries === undefined || (Array.isArray(entries) &&
          entries.every(item => typeof item?.code === 'string' && !!item.code.trim()))),
        evidence: { path: 'fault_data', value: [] }, present: new Set(),
      });
    }

    if (role === 'control') {
      const { blocking, conflict, path, value } = controlBlockingEvidence(data, schema);
      const row: FaultRow = { source: role, path, value, component: '控制器', name: '控制整周期阻断',
        physicalMeaning: '控制周期的录包阻断状态', state: blocking === undefined ? 'unknown' : blocking ? 'abnormal' : 'normal',
        blocking, conflict: conflict ? { path, value } : undefined };
      observations.set(controlBlockingId, { id: controlBlockingId, kind: 'control', row, blocking, visible: true });
    }

    if (role === 'monitorLog') logEntries(rows, data, observation => this.record(stream, sample, observation));
    for (const row of rows) {
      if (!row.path || row.slotGroup === 'info' || isMpcSummary(row)) continue;
      if (role === 'monitorLog' && /^item(?:\.|$)/.test(row.path)) continue;
      if (monitor && /^fault_data(?:\.|$)/.test(row.path)) {
        const match = /^fault_data\.(\d+)(\.code)?$/.exec(row.path);
        if (!match || typeof row.value !== 'string' || !row.value.trim()) continue;
        const id = JSON.stringify([monitorGroup, row.component, row.value]);
        const level = data?.fault_data?.[Number(match[1])]?.level;
        const fault = [2, 3, 4, 'WARN', 'WARNING', 'ERROR', 'FATAL'].includes(level) ? true :
          [1, 'INFO', 'OK'].includes(level) ? false : undefined;
        const entry = match[2] ? { ...row, name: row.physicalMeaning } : row;
        // Multiple occurrences of the code in one snapshot still describe one source frame.
        const prior = observations.get(id);
        if (!prior || (prior.fault !== true && fault !== false)) observations.set(id,
          { id, kind: 'fault', row: entry, fault, code: row.value, group: monitorGroup, visible: true });
        continue;
      }
      if (row.bit !== undefined && row.state === 'normal') {
        const cached=this.clearBits.get(row);
        if (cached?.stream===stream) {
          cached.track.fault.observe(false,sample,row);
          cached.track.blocking.observe(row.blocking,sample,row);
          continue;
        }
      }
      const id = rowId(row, sample), fault = faultState(row);
      const visible = fault === true || row.blocking === true || !!row.conflict || (!unmappedBit(row) &&
        (fault === false || row.slotGroup === 'fault' || this.valuePaths.has(role + '.' + row.path)));
      if (!observations.has(id) || fault === true) observations.set(id,
        { id, kind: 'fault', row, fault, blocking: row.blocking, visible });
      if (!scalarCode(row) || fault === undefined) continue;
      snapshots.set(id, { complete: true, evidence: row, present: new Set() });
      if (fault) {
        const code = String(row.value), variant = JSON.stringify([id, code]);
        observations.set(variant, { id: variant, kind: 'fault', row, fault, code, group: id, visible: true });
      }
    }

    for (const [key, snapshot] of snapshots) if (snapshot.complete) this.group(stream, key).complete++;
    for (const observation of observations.values()) {
      const snapshot = observation.group ? snapshots.get(observation.group) : undefined;
      this.record(stream, sample, observation, snapshot);
    }
    for (const [key, snapshot] of snapshots) {
      if (!snapshot.complete) continue;
      const group = stream.groups.get(key)!;
      for (const track of group.open) {
        if (snapshot.present.has(track)) continue;
        track.fault.observe(false, sample, snapshot.evidence, undefined, false, false);
        group.open.delete(track);
      }
      group.last = sample;
    }
  }

  private group(stream: Stream, key: string) {
    let group = stream.groups.get(key);
    if (!group) {
      group = { complete: 0, open: new Set() };
      stream.groups.set(key, group);
    }
    return group;
  }

  private record(stream: Stream, sample: Sample, observation: Observation, snapshot?: Snapshot) {
    const { id, row, kind, code, visible, fault, blocking } = observation;
    let item = this.items.get(id);
    if (!item) {
      item = { kind, row, code, group: observation.group, paths: new Set(), bits: new Set(), streams: new Map(), visible };
      this.items.set(id, item);
    } else if ((!item.visible && visible) || (item.row.state !== 'abnormal' && row.state === 'abnormal')) item.row = row;
    item.visible ||= visible;
    // Report positions of monitor entries belong to the original evidence, not to their identity.
    item.paths.add(row.path.startsWith('fault_data.') && observation.group ? 'fault_data' : kind === 'log' ? 'item' : row.path);
    if (row.bit !== undefined) item.bits.add(row.bit);
    let track = stream.tracks.get(id);
    if (!track) {
      track = { fault: new Runs(), blocking: new Runs(), logs: [], overrides: 0, conflicts: 0 };
      stream.tracks.set(id, track);
      item.streams.set(stream, track);
    }
    if (row.bit!==undefined && row.state==='normal') this.clearBits.set(row,{stream,track});
    if (kind === 'log') {
      track.logs.push({ order: sample.ref, start: moment(sample, row), frames: 1, duration: 0n, gap: false, alreadyActive: false });
      return;
    }
    const group = observation.group ? this.group(stream, observation.group) : undefined;
    const previousClear = group?.last && group.last.position > (track.lastOverride ?? 0) ? group.last : undefined;
    const pastClear = group !== undefined && group.complete - Number(!!snapshot?.complete) > track.overrides;
    if (snapshot?.complete) track.overrides++;
    if (group) {
      track.lastOverride = sample.position;
      snapshot?.present.add(track);
      if (fault === true) group.open.add(track);
      else if (fault === false) group.open.delete(track);
    }
    track.fault.observe(fault, sample, row, previousClear, pastClear);
    track.blocking.observe(blocking, sample, row);
    if (row.conflict) {
      track.conflicts++;
      track.firstConflict ??= moment(sample, row);
    }
  }

  async finish(checkpoint: () => Promise<void>) {
    const items: FaultHistoryItem[] = [], timelines = new Map<string, EventLists>();
    let scanned = 0;
    for (const [id, item] of this.items) {
      if (scanned++ % 64 === 0) await checkpoint();
      if (!item.visible) continue;
      const events: EventLists = { fault: [], blocking: [], log: [] };
      const full = totals(), files = new Map<number, Totals>();
      const add = (file: number, stream: Stream, track?: Track, coverage?: Coverage) => {
        let fileTotal = files.get(file);
        if (!fileTotal) files.set(file, fileTotal = totals());
        accumulate(full, stream.frames, track, coverage);
        accumulate(fileTotal, stream.frames, track, coverage);
        if (!track) return;
        track.fault.finish(stream.frames);
        track.blocking.finish(stream.frames);
        for (const event of track.fault.events) events.fault.push(event);
        for (const event of track.blocking.events) events.blocking.push(event);
        for (const event of track.logs) events.log.push(event);
      };
      const unmapped = item.row.slotGroup === 'fault' && unmappedBit(item.row) ? item.streams.keys().next().value : undefined;
      const sources = unmapped || item.kind === 'log' ? item.streams.keys() : this.streamsByRole.get(item.row.source) ?? [];
      for (const stream of sources) {
        add(stream.file, stream, item.streams.get(stream), item.group ? stream.groups.get(item.group) : undefined);
      }
      for (const eventsOfMode of Object.values(events)) eventsOfMode.sort((a, b) => compareRecordingRefs(a.order, b.order));
      if (events.fault.length || events.blocking.length || events.log.length) timelines.set(id, events);
      items.push({ id, kind: item.kind, row: item.row, code: item.code, paths: [...item.paths], bits: [...item.bits],
        unmappedChannel: unmapped && { file: unmapped.file, channel: unmapped.channel },
        counts: counts(full), files: [...files].map(([file, total]) => ({ file, counts: counts(total) })) });
    }
    return new FaultHistoryIndex({ items, unreadable: this.unreadable }, timelines);
  }
}

type EventLists = Record<FaultHistoryMode, Run[]>;

export class FaultHistoryIndex {
  private fileEvents?: { id: string; mode: FaultHistoryMode; file: number; events: Run[] };

  constructor(readonly summary: FaultHistorySummary, private readonly timelines: Map<string, EventLists>) {}

  page({ id, file, mode, offset, seek }: FaultHistoryQuery): FaultHistoryPage {
    let events = this.timelines.get(id)?.[mode] ?? [];
    if (file !== undefined) {
      if (this.fileEvents?.id !== id || this.fileEvents.file !== file || this.fileEvents.mode !== mode) {
        this.fileEvents = { id, file, mode, events: events.filter(event => event.order.file === file) };
      }
      events = this.fileEvents.events;
    }
    let target: number | undefined;
    if (seek) {
      const time = BigInt(seek.logNs);
      let low = 0, high = events.length;
      while (low < high) {
        const middle = (low + high) >>> 1, recorded = events[middle]!.order.time;
        if (recorded < time || (seek.direction === -1 && recorded === time)) low = middle + 1;
        else high = middle;
      }
      const index = low + (seek.direction === -1 ? -1 : 0);
      if (index >= 0 && index < events.length) offset = target = index;
    }
    const last = Math.max(0, Math.floor((events.length - 1) / faultHistoryPageSize) * faultHistoryPageSize);
    offset = Number.isFinite(offset) ? Math.min(last, Math.max(0, Math.floor(offset / faultHistoryPageSize) * faultHistoryPageSize)) : 0;
    return { events: events.slice(offset, offset + faultHistoryPageSize).map(({ order, duration, ...event }) =>
      ({ ...event, durationNs: String(duration) })), offset, total: events.length, target };
  }
}
