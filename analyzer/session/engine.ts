import {yieldTask} from '../../base/yield-task';
import {ObstacleSession} from './obstacles';
import {controlDirection, gearDirection} from '../../components/analysis/heading/display';
import {distributions,prepareQueryDatabase,orderRecordingRefs,sparseIterationDeltas} from '../../components/recording/query-database';
import {consumedBindings, MessageIndex, messageTime} from '../../components/recording/message-index';
import { CilqrCostIndex } from '../../components/analysis/cilqr/cost';
import {referenceSourceKind} from '../../components/analysis/trajectory/integration-start';
import { compareRecordingRefs, RecordingTimeIndex, timeWindow } from '../../components/recording/time-index';
import { recordedAebLevel, recordedReplan, timelineRuns } from '../../components/recording/replans';
import { RecordedFile } from '../../components/recording/readers';
import { adaptCycle } from './adapter';
import type {RecordingIntake} from '../common/worker-protocol';
import { finite, get, num, unwrap, wrap } from '../../base/util';
import { distribution, spectral, correlation } from '../../components/analysis/statistics/metrics';
import {controlErrorReading, errorDistribution, errorInputs, errorKeys, type ControlErrorRow, type ControlErrorResult} from '../../components/analysis/statistics/control-errors';
import { axleControlSignals, axleErrors, chassisSample, chassisSignals, commandSample, directErrors, directErrorValues, errorMetrics, type AxleSample } from '../../components/analysis/statistics/tracking';
import { faultRows } from '../../components/analysis/faults/faults';
import { legacyPath, recordedSeverity, tieredPath } from '../../components/analysis/faults/mpc-diagnostics';
import { writeDiagnostics, type DiagnosticBatch } from '../../components/analysis/faults/fault-export';
import { readTiming } from '../../components/analysis/timing/timing';
import { comparableStateCycles, componentStatePath, stateChange, stateValue, type StateMachine, type StateTransition } from '../../components/analysis/runtime_state/state-machine';
import { ProjectProtoCatalog } from '../../components/recording/proto-project';
import { errorNotice, message, translate, UiError, type UiMessage } from '../../base/i18n/i18n';
import type { FaultFilter, FaultFormat, MpcDiagnosticSchema, ReplanEndpoint, AnalysisProfile, Association, Channel, CycleMeta, CycleSnapshot, CycleView, DatasetInfo, FileLike, IndexedMessage, Message, MessageRef, ObservedStateGraph, ProjectProtoInput, ProjectProtoReport, StateObservation, StateSample, TimelineEvents, TimelineSource } from '../../components/contracts/types';

import { StartingGuardWindow, confirmedGuard, hasMpcGuardRules, type StateEvent } from '../../components/analysis/runtime_state/state-evidence';

const timelineSignals = { planning: 'planningReplan', aeb: 'aebWarningLevel' } as const;
const timelineSources = ['planning', 'aeb'] as const;
async function duplicateRecording(file: FileLike, sameName: readonly FileLike[], cancelled: () => boolean) {
  const chunkSize = 1024 * 1024;
  for (const prior of sameName) {
    if (prior.size !== file.size) continue;
    let equal = true;
    for (let start = 0; start < file.size && equal; start += chunkSize) {
      if (cancelled()) throw Error('操作已取消');
      const end = Math.min(start + chunkSize, file.size);
      try {
        const [left, right] = await Promise.all([prior.slice(start, end).arrayBuffer(), file.slice(start, end).arrayBuffer()]);
        const bytes = new Uint8Array(right);
        equal = left.byteLength === end - start && bytes.length === left.byteLength &&
          new Uint8Array(left).every((value, i) => value === bytes[i]);
      } catch {
        // Only a verified match is skipped. The reader reports failures for the selected file.
        equal = false;
      }
    }
    if (equal) return true;
  }
  return false;
}
function emptyTimeline(): TimelineEvents { return { endpoints: [], byCycle: {} }; }

function stateSample(ref: IndexedMessage): StateSample {
  return { file: ref.file, logNs: ref.time.toString(), seq: ref.seq, state: ref.state };
}

async function yieldStateQuery(cancelled: () => boolean) {
  await yieldTask();
  if (cancelled()) throw Error('状态事件查询已取消。');
}

function configuredTypes(profile: AnalysisProfile) {
  const matches = new Map<string, Set<string>>();
  for (const source of Object.values(profile.sources)) {
    const type = typeof source.type === 'string' ? source.type.trim().replace(/^\./, '') : '';
    if (!type) continue;
    for (const topic of source.topics) {
      const names = matches.get(topic) ?? new Set<string>();
      names.add(type);
      matches.set(topic, names);
    }
  }
  const single = new Map<string, string>();
  for (const [topic, names] of matches) if (names.size === 1) single.set(topic, names.values().next().value!);
  return single;
}

// Configuration candidates share these finished indexes as one immutable snapshot.
function cycleIndex() {
  return {
    metaById: new Map<string, CycleMeta>(),
    messages: new MessageIndex(),
    controls: new Map<string, IndexedMessage>(),
    nativeStateChanges: new Map<string, IndexedMessage[]>(),
    previousByMessage: new Map<string, IndexedMessage>(),
    observedStates: Object.create(null) as Record<string, ObservedStateGraph>,
  };
}

export class AnalysisEngine {
  private index = cycleIndex();
  private filePaths: string[] = [];
  private obstacleSession?: ObstacleSession;
  obstacles() {
    return this.obstacleSession ??= new ObstacleSession(
      this.files, this.filePaths, this.timeIndex, this.index.messages.roles,
      this.profile.sources.chassis?.maxAge,
    );
  }
  recordingPaths() {return this.filePaths;}
  files: RecordedFile[] = [];
  cycles: CycleMeta[] = [];
  origin = 0n;
  private refs: MessageRef[] = [];
  private timeIndex = new RecordingTimeIndex([], 0);
  private cilqrCostIndex?: CilqrCostIndex;
  private readonly pathsByRole = new Map<string, string[]>();
  private readonly roleByChannel = new WeakMap<Channel, { type: string; role?: string }>();
  private readonly firstAssociatedCycle = new Map<string, Map<string, number>>();
  private timelineEvents = { planning: emptyTimeline(), aeb: emptyTimeline() };
  private snapshots = new Map<string, CycleSnapshot>();
  private projectProto?: ProjectProtoReport;
  private aborted = false;
  private readonly consumedFields: {role:string; path:string; sequence:string; timestamp:string}[];
  private readonly faultPath?: string;
  constructor(public profile: AnalysisProfile) {
    this.faultPath = profile.faults.find(r => r.source === 'control' && r.path.endsWith('has_fault'))?.path;
    this.consumedFields = Object.entries(consumedBindings).flatMap(([role,binding]) => {
      const source = profile.sources[role], path = profile.bindings[binding]?.path;
      return source && path ? [{role,path,sequence:source.sequence.split('.').at(-1)!,timestamp:source.timestamp.split('.').at(-1)!}] : [];
    });
  }
  cancel() { this.aborted = true; }
  close() {
    this.cancel();
    for (const file of this.files) file.clearCache();
    this.files = [];
    this.refs = [];
    this.cycles = [];
    this.index = cycleIndex();
    this.timeIndex = new RecordingTimeIndex([], 0);
    this.timelineEvents = {planning: emptyTimeline(), aeb: emptyTimeline()};
    this.obstacleSession = undefined; this.filePaths = [];
    this.cilqrCostIndex = undefined;
    this.projectProto = undefined;
    this.firstAssociatedCycle.clear();
    this.snapshots.clear();
  }
  private role(topic: string, type: string): string | undefined {
    return Object.entries(this.profile.sources).find(([role, source]) => {
      if (role === 'aeb') {
        const resultType = source.type?.trim().replace(/^\./, '') || 'century.planning.AebResult';
        return type.replace(/^\./, '') === resultType && (!source.topics.length || source.topics.includes(topic));
      }
      return source.topics.length ? source.topics.includes(topic) : source.type === type;
    })?.[0];
  }
  private channelRole(channel: Channel) {
    const cached = this.roleByChannel.get(channel);
    if (cached && cached.type === channel.type) return cached.role;
    const role = this.role(channel.topic, channel.type);
    this.roleByChannel.set(channel, { type: channel.type, role });
    return role;
  }
  private indexPaths(role: string): string[] {
    const cached = this.pathsByRole.get(role);
    if (cached) return cached;
    const source = this.profile.sources[role]!;
    const paths = [source.sequence, source.timestamp, componentStatePath(this.profile, role), ...(role === 'control' ? [...this.consumedFields.flatMap(f=>[f.path+'.'+f.sequence,f.path+'.'+f.timestamp]), this.profile.bindings.solveTime?.path ?? '', tieredPath + '.severity', legacyPath + '.has_blocking_fault', ...this.profile.faults.filter(r => r.source === 'control' && r.path.endsWith('has_fault')).map(r => r.path)] : [])].filter(Boolean);
    if (role === 'planning' || role === 'aeb') {
      const path = this.profile.bindings[timelineSignals[role]]?.path;
      if (path) paths.push(path);
    }
    if (role === 'planning' && this.profile.bindings.planningGear?.path) paths.push(this.profile.bindings.planningGear.path);
    if (role === 'localization') paths.push('measurement_time', 'pose.position.x', 'pose.position.y', 'pose.heading');
    Object.freeze(paths);
    this.pathsByRole.set(role, paths);
    return paths;
  }
  private add(ref: MessageRef, data: Message, role: string) {
    const source = this.profile.sources[role]!;
    const seq = get(data, source.sequence), stampRaw = get(data, source.timestamp), stamp = Number(stampRaw) * ({ s: 1, ms: .001, ns: 1e-9 }[source.timeUnit ?? 's']);
    const item: IndexedMessage = {file:ref.file,channel:ref.channel,chunk:ref.chunk,entry:ref.entry,time:ref.time,id:ref.id,role,seq: typeof seq === 'number' || typeof seq === 'string' ? seq : undefined, stamp: stampRaw != null && finite(stamp) ? stamp : undefined };
    const value = stateValue(get(data, componentStatePath(this.profile, role)));
    if (value !== undefined) item.state = value;
    if (role === 'localization') {
      item.inspectionPose = {t:data.measurement_time ?? item.stamp, x:data.pose?.position?.x, y:data.pose?.position?.y, heading:data.pose?.heading};
    }
    if (role === 'planning') {
      item.planningReplan = recordedReplan(get(data, this.profile.bindings.planningReplan?.path ?? ''));
      item.planningDirection = gearDirection(get(data, this.profile.bindings.planningGear?.path ?? ''));
    }
    if (role === 'aeb') item.aebLevel = recordedAebLevel(get(data, this.profile.bindings.aebWarningLevel?.path ?? ''));
    this.index.messages.add(item);
    if (role === 'control') {
      for (const field of this.consumedFields) {
        const header = get(data,field.path);
        if (header) (item.consumedHeaders ??= {})[field.role] = {
          [field.sequence]:header[field.sequence], [field.timestamp]:header[field.timestamp],
        };
      }
      this.index.controls.set(ref.id, item);
      const level = recordedSeverity(get(data, tieredPath + '.severity'));
      const fault = level ? level === 'WARNING' || level === 'ERROR' : this.faultPath && get(data,this.faultPath);
      const blocking = level ? level === 'ERROR' : get(data, legacyPath + '.has_blocking_fault');
      const solveTime=num(data,this.profile.bindings.solveTime);
      if (solveTime===undefined && item.stamp!==undefined) item.usesHeaderClock=true;
      this.cycles.push({ id: ref.id, index: 0, file: ref.file, seq: item.seq, logNs: ref.time.toString(), t: 0, solve: solveTime ?? item.stamp,
        state: value ?? '未记录', hasFault: typeof fault === 'boolean' ? fault : undefined,
        hasBlockingFault: typeof blocking === 'boolean' ? blocking : undefined });
    }
  }
  private async finish(cancelled: () => boolean): Promise<DatasetInfo> {
    this.cycles.sort((a, b) => compareRecordingRefs(this.index.controls.get(a.id)!, this.index.controls.get(b.id)!));
    const previousControl = new Map<string, number>(), controlChanges: IndexedMessage[] = [];
    this.index.nativeStateChanges.set('control',controlChanges);
    this.cycles.forEach((cycle, index) => {
      this.index.metaById.set(cycle.id, cycle);
      cycle.index = index;
      cycle.t = Number(BigInt(cycle.logNs) - this.origin) / 1e9;
      const stream = cycle.file + ':' + this.index.controls.get(cycle.id)!.channel;
      cycle.previousControlIndex = previousControl.get(stream);
      if (cycle.previousControlIndex !== undefined && stateChange(undefined,this.cycles[cycle.previousControlIndex],cycle,true).changed) {
        controlChanges.push(this.index.controls.get(cycle.id)!);
      }
      previousControl.set(stream, index);
    });
    for (const messages of this.index.messages.roles.values()) messages.sort((a, b) => a.time < b.time ? -1 : a.time > b.time ? 1 : a.file - b.file);
    this.index.previousByMessage.clear();
    for (const [role, messages] of this.index.messages.roles) {
      if (role !== 'control' && (role === 'planning' || role === 'chassis' || componentStatePath(this.profile, role))) this.indexComponentStates(role, messages);
    }
    await this.index.messages.prepare(this.profile);
    for (const role of timelineSources) this.timelineEvents[role] = await this.indexTimeline(role, cancelled);
    return this.describe();
  }
  private indexComponentStates(role: string, messages: IndexedMessage[]) {
    const last = new Map<string, IndexedMessage>(), states = new Set<string>();
    const transitions = new Map<string, [string, string]>(), changes: IndexedMessage[] = [];
    this.index.nativeStateChanges.set(role,changes);
    for (const ref of messages) {
      const stream = ref.file + ':' + ref.channel, previous = last.get(stream);
      last.set(stream, ref);
      if (previous) this.index.previousByMessage.set(ref.id, previous);
      if (ref.state === undefined) continue;
      states.add(ref.state);
      if (previous?.state !== undefined && previous.state !== ref.state && comparableStateCycles(stateSample(previous), stateSample(ref))) {
        changes.push(ref);
        const direction: [string, string] = [previous.state, ref.state];
        transitions.set(JSON.stringify(direction), direction);
      }
    }
    if (states.size) this.index.observedStates[role] = { states: [...states], transitions: [...transitions.values()] };
  }
  private describe(): DatasetInfo {
    return { perceptionFrameCount:this.index.messages.roles.get('perception')?.length, files: this.files.map(f => {
      const refs = this.timeIndex.perFile[f.index];
      const complete = refs.length === f.count && f.warnings.every(w =>
        w.key === 'MCAP 无可用完整索引，按记录块扫描。' || w.key === 'record 未完成或缺少索引，扫描可恢复的完整块。');
      const metadata = complete ? { topics: [...new Set([...f.channels.values()].map(c => c.topic))].sort(),
        firstNs: refs[0]?.time.toString(), lastNs: refs.at(-1)?.time.toString() } : undefined;
      return { name: f.file.name, size: f.file.size, format: f.format, count: f.count, ...(f.scanFailed ? {failed:true} : {}), warnings: f.warnings, metadata };
    }),
      channels: this.files.flatMap(f => [...f.channels.values()]), cycles: this.cycles, originNs: this.origin.toString(), totalMessages: this.files.reduce((s, f) => s + f.count, 0),
      projectProto: this.projectProto, observedStates: this.index.observedStates,
      replans: this.timelineEvents.planning.endpoints.filter((e): e is typeof e & ReplanEndpoint => e.kind !== 'middle'),
      timelineEvents: this.timelineEvents };
  }
  async open(files: FileLike[], progress: (copy: UiMessage, fraction: number) => void,
    projectInput?: ProjectProtoInput, cancelled = () => false, paths: string[] = [], intake?: RecordingIntake): Promise<DatasetInfo> {
    this.close(); this.aborted = false;
    const isCancelled = () => this.aborted || cancelled();
    let preparingDatabase = false;
    const catalog = projectInput ? await ProjectProtoCatalog.load(projectInput, progress, isCancelled) : undefined;
    this.projectProto = catalog?.report;
    const project = catalog?.hasMessages ? catalog : undefined;
    const types = project ? configuredTypes(this.profile) : undefined;
    const known = new Map<string, FileLike[]>();
    const cachePerFile = this.profile.defaults.cacheMiB * 1024 ** 2 / Math.max(1, files.length);
    for (const [inputIndex, source] of files.entries()) {
      const file = new RecordedFile(source, this.files.length, cachePerFile, project, types);
      const start = this.refs.length, cycleStart = this.cycles.length;
      const retry: {ref: MessageRef; role: string}[] = [];
      try {
        if (intake && inputIndex >= intake.retained && await duplicateRecording(source, known.get(source.name) ?? [], isCancelled)) {
          intake.duplicates.push(inputIndex);
          continue;
        }
        await file.scan((ref, bytes, channel) => {
          if (!preparingDatabase) {
            // Admit the format decoder first. The XZ decoder serializes streams; DuckDB can now overlap the scan.
            preparingDatabase = true;
            void prepareQueryDatabase().catch(() => {});
          }
          this.refs.push(ref);
          const role = this.channelRole(channel); if (!role) return;
          try {
            const data=file.project(ref.channel, bytes, this.indexPaths(role));
            if (channel.schema?.source==='project' && ['perception','prediction','localization'].includes(role)) retry.push({ref,role});
            else this.add(ref,data,role);
          }
          catch (error) {
            channel.error = String(error);
            if (['perception','prediction','localization'].includes(role)) retry.push({ref,role});
          }
        }, fraction => progress(message('正在索引 {0} · {1} 条消息', file.file.name, file.count.toLocaleString()), (inputIndex + fraction) / files.length), isCancelled);
        if (isCancelled()) throw Error('操作已取消');
        for (const [key,channel] of file.channels) {
          const role=this.channelRole(channel);
          if (role==='perception' || role==='prediction' || role==='localization') {
            file.resolveSameFileDefinition(key,role==='perception'?'perception_obstacle':role==='prediction'?'prediction_obstacle':'pose');
          }
        }
        for (const {ref,role} of retry) {
          if (isCancelled()) throw Error('操作已取消');
          const channel=file.channels.get(ref.channel)!;
          if (channel.definitionTopic || channel.schema?.source==='project') {
            try {this.add(ref,await file.projectedMessage(ref,this.indexPaths(role)),role); continue;}
            catch (error) {channel.error=String(error);}
          }
          this.add(ref,{},role);
        }
        file.resolveProjectChannels();
      } catch (reason) {
        if (isCancelled() || (!intake && files.length === 1)) throw reason;
        file.scanFailed=true; file.warnings.push(errorNotice(reason));
        for (const cycle of this.cycles.splice(cycleStart)) this.index.controls.delete(cycle.id);
        this.index.messages.discardFile(file.index);
        this.refs.length=start; file.count=0;
        if (intake) {
          intake.failures.push({index: inputIndex, reason: errorNotice(reason)});
          continue;
        }
      } finally {file.clearCache();}
      this.files.push(file);
      this.filePaths.push(paths[inputIndex] || source.name);
      if (intake) {
        intake.accepted.push(inputIndex);
        const matches = known.get(source.name) ?? [];
        matches.push(source); known.set(source.name, matches);
      }
    }
    if (this.files.length && this.files.every(f=>f.scanFailed)) throw new UiError(this.files[0]!.warnings.at(-1)!);
    this.timeIndex = new RecordingTimeIndex(await orderRecordingRefs(this.refs), this.files.length, true);
    this.origin=this.timeIndex.all[0]?.time??0n;
    return this.finish(isCancelled);
  }
  async prepareConfiguration(profile: AnalysisProfile, progress: (copy: UiMessage, fraction: number) => void, cancelled: () => boolean) {
    const indexConfig = (p: AnalysisProfile) => JSON.stringify({ sources: Object.fromEntries(Object.entries(p.sources).map(([k, s]) => [k, { topics: s.topics, type: s.type, timestamp: s.timestamp, sequence: s.sequence, timeUnit: s.timeUnit, state: componentStatePath(p, k) }])), bindings: ['solveTime', 'state', 'planningGear', ...Object.values(timelineSignals), ...Object.values(consumedBindings)].map(k => ({ path: p.bindings[k]?.path, unit: p.bindings[k]?.unit })), faults: p.faults.filter(r => r.source === 'control' && r.path.endsWith('has_fault')).map(r => r.path) });
    const next = new AnalysisEngine(profile);
    next.filePaths = this.filePaths;
    next.files = this.files; next.refs = this.refs; next.timeIndex = this.timeIndex; next.origin = this.origin; next.projectProto = this.projectProto;
    if (indexConfig(this.profile) === indexConfig(profile)) {
      // Finished indices are read-only until a new candidate is committed.
      if (profile.sources.chassis?.maxAge === this.profile.sources.chassis?.maxAge) {
        next.obstacleSession = this.obstacleSession;
      }
      next.cycles = this.cycles;
      next.index = this.index;
      for (const role of timelineSources) {
        next.timelineEvents[role] = profile.sources[role]?.maxAge === this.profile.sources[role]?.maxAge
          ? this.timelineEvents[role] : await next.indexTimeline(role, cancelled);
      }
      return { next, data: next.describe() };
    }
    let i = 0;
    for (const ref of this.refs) {
      if (cancelled()) throw Error('操作已取消');
      const file = this.files[ref.file]!, channel = file.channels.get(ref.channel)!;
      const role = next.channelRole(channel);
      if (role) { try {
        if (role==='perception' || role==='prediction') file.resolveSameFileDefinition(ref.channel,role==='perception'?'perception_obstacle':'prediction_obstacle');
        next.add(ref, await file.projectedMessage(ref, next.indexPaths(role)), role); } catch (error) { channel.error = String(error); if (role==='perception'||role==='prediction'||role==='localization') next.add(ref,{},role); } }
      if (++i % 500 === 0) progress(message('正在应用字段映射'), i / this.refs.length);
    }
    return { next, data: await next.finish(cancelled) };
  }
  private async indexTimeline(role: TimelineSource, cancelled: () => boolean): Promise<TimelineEvents> {
    const frames = this.index.messages.roles.get(role) ?? [];
    const { endpoints, moments } = timelineRuns(role, frames, this.refs);
    const byCycle: TimelineEvents['byCycle'] = {};
    if (!endpoints.length) return { endpoints, byCycle };
    const destinations = new Map(endpoints.map(event => [event.messageId, event]));
    const sequences = new Set(frames.filter(f => moments.has(f.id)).map(f => String(f.seq)));
    const sequenceKey = this.profile.sources[role]!.sequence.split('.').at(-1)!;
    for (const cycle of this.cycles) {
      if (cycle.index % 512 === 0) {
        await yieldTask();
        if (cancelled()) throw Error('操作已取消');
      }
      const control = this.index.controls.get(cycle.id)!, header = control.consumedHeaders?.[role];
      if (header && !sequences.has(String(header[sequenceKey]))) continue;
      const link = await this.index.messages.associated(this.profile, this.files, role, control, header, cycle.solve ?? messageTime(control));
      if (!link.ref || link.stale || (link.mode !== 'consumed' && link.mode !== 'time')) continue;
      const moment = moments.get(link.ref.id);
      if (!moment) continue;
      byCycle[cycle.index] = moment;
      const endpoint = destinations.get(link.ref.id);
      if (endpoint && (!endpoint.target || (endpoint.target.mode === 'time' && link.mode === 'consumed'))) {
        endpoint.target = { index: cycle.index, mode: link.mode };
      }
    }
    return { endpoints, byCycle };
  }

  private async stateDestinations(role: string, cancelled: () => boolean) {
    const cached = this.firstAssociatedCycle.get(role);
    if (cached) return cached;
    const targets = new Map<string, number>();
    for (const cycle of this.cycles) {
      if (cycle.index % 512 === 0) { await yieldStateQuery(cancelled); }
      const control = this.index.controls.get(cycle.id)!;
      const link = await this.index.messages.associated(this.profile, this.files, role, control, control.consumedHeaders?.[role], cycle.solve ?? messageTime(control));
      if (link.ref && !link.stale && !targets.has(link.ref.id)) targets.set(link.ref.id, cycle.index);
    }
    this.firstAssociatedCycle.set(role, targets);
    return targets;
  }

  async stateEvents(role: string, machine?: StateMachine, cancelled = () => false): Promise<StateEvent[]> {
    if (!componentStatePath(this.profile, role)) return [];
    const evidence = machine?.evidence, fields = evidence && [...new Set([evidence.revisionPath, evidence.branchPath, ...Object.values(evidence.inputs)].filter((p): p is string => !!p))];
    const eligible = this.files.map(file => !evidence?.recordings.length || (evidence.recordings.some(r => r.name === file.file.name && r.size === file.file.size) &&
      this.files.filter(f => f.file.name === file.file.name && f.file.size === file.file.size).length === 1));
    const starting = role === 'control' && machine?.preset === 'control' && hasMpcGuardRules(evidence?.revision);
    const windows = new Map<string, StartingGuardWindow>(), directions = new Map<string, StateTransition[]>();
    for (const branch of machine?.transitions ?? []) {
      const key = JSON.stringify([branch.from, branch.to]);
      const list = directions.get(key) ?? []; list.push(branch); directions.set(key, list);
    }
    const control = role === 'control', events: StateEvent[] = [];
    const visitAll = starting || (!!evidence?.branchPath && machine?.transitions.some(g => g.from === g.to && g.guardId && !g.disabled));
    const list = (visitAll ? this.index.messages.roles : this.index.nativeStateChanges).get(role) ?? [];
    for (let i = 0; i < list.length; i++) {
      if (i % 512 === 0) await yieldStateQuery(cancelled);
      const current = control && visitAll ? this.index.controls.get(this.cycles[i].id)! : list[i];
      const meta = control ? this.index.metaById.get(current.id) : undefined;
      const previous = meta?.previousControlIndex !== undefined ? this.index.controls.get(this.cycles[meta.previousControlIndex].id) : this.index.previousByMessage.get(current.id);
      const change = stateChange(machine, previous && stateSample(previous), stateSample(current), control);
      const stream = current.file + ':' + current.channel;
      if (!change.comparable) { windows.delete(stream); continue; }
      const from = change.former?.id ?? change.prior!, to = change.state?.id ?? change.raw!;
      const alternatives = directions.get(JSON.stringify([from,to])) ?? [];
      let guard: StateEvent['guard'];
      if (evidence && fields?.length && eligible[current.file] && ((starting && (from === 'STARTING' || to === 'STARTING')) ||
        (alternatives.length && (change.changed || evidence.branchPath)))) {
        const raw = await this.files[current.file].projectedMessage(current, fields).catch(() => undefined);
        if (raw && (!evidence.revisionPath || get(raw, evidence.revisionPath) === evidence.revision)) {
          let window = windows.get(stream);
          if (starting && (from === 'STARTING' || to === 'STARTING')) {
            if (!window) windows.set(stream, window = new StartingGuardWindow());
          } else { windows.delete(stream); window = undefined; }
          guard = confirmedGuard(alternatives, raw, evidence, change.changed, window?.observe(from, to, raw, evidence));
          if (guard) guard.detail += ' · ' + evidence.revision;
        } else windows.delete(stream);
      }
      if (change.changed || guard) events.push({ messageId: current.id, file: current.file, seq: current.seq, logNs: current.time.toString(),
        from, to, entry: change.changed, cycleIndex: meta?.index, guard });
    }
    if (!control && events.length) {
      const targets = await this.stateDestinations(role, cancelled);
      for (const event of events) event.cycleIndex = targets.get(event.messageId);
    }
    return events;
  }

  async cycle(id: string): Promise<CycleSnapshot> {
    const previous = this.snapshots.get(id); if (previous) { this.snapshots.delete(id); this.snapshots.set(id, previous); return previous; }
    const control = this.index.controls.get(id), meta = this.index.metaById.get(id);
    if (!control || !meta) throw Error('没有该控制周期');
    const raw = await this.files[control.file]!.message(control), time = num(raw, this.profile.bindings.solveTime) ?? messageTime(control);
    const associations = await Promise.all(Object.keys(this.profile.sources).map(async (role): Promise<Association> => {
      const header = get(raw, this.profile.bindings[consumedBindings[role] ?? '']?.path ?? '');
      const { ref, ...association } = await this.index.messages.associated(this.profile, this.files, role, control, header, time);
      if (!ref) return association;
      const file = this.files[ref.file]!;
      const onDemand = (role==='perception' || role==='prediction') && !this.profile.faults.some(f=>f.source===role) && !componentStatePath(this.profile,role);
      return { ...association, timestamp: messageTime(ref), headerTimeSec: ref.stamp, logNs: ref.time.toString(), messageId: ref.id,
        sequence: ref.seq, fileIndex: ref.file, file: file.file.name, topic: file.channels.get(ref.channel)?.topic,
        data: role === 'control' ? raw : onDemand ? undefined : await file.message(ref) };
    }));
    const snapshot = adaptCycle(meta, raw, associations, this.profile, this.files[control.file]!.controlDiagnosticSchema(control.channel));
    this.snapshots.set(id, snapshot); while (this.snapshots.size > 12) this.snapshots.delete(this.snapshots.keys().next().value!);
    return snapshot;
  }
  async cycleView(id: string): Promise<CycleView> {
    const { raw, associations, ...view } = await this.cycle(id);
    const bindings = this.profile.bindings;
    const planning = associations.find(a => a.role === 'planning');
    const componentStates: Record<string, StateObservation> = Object.create(null);
    for (const a of associations) {
      const path = componentStatePath(this.profile, a.role);
      if (a.role === 'control' || !path || a.stale || !a.messageId || a.fileIndex === undefined || !a.logNs) continue;
      const previous = this.index.previousByMessage.get(a.messageId);
      componentStates[a.role] = { current: { state: stateValue(get(a.data, path)), file: a.fileIndex, logNs: a.logNs, seq: a.sequence },
        previous: previous && stateSample(previous) };
    }
    const {values,basis} = await this.controlErrorReader()(view.meta,raw);
    return {
      ...view, componentStates, controlErrors:{values,basis},
      associations: associations.map(({ data, ...meta }) => meta),
      planningModeValue: get(planning?.data, bindings.planningDiagonal?.path ?? ''),
      planningReplanValue: get(planning?.data, bindings.planningReplan?.path ?? ''),
      planningReplan: !planning?.stale ? recordedReplan(get(planning?.data, bindings.planningReplan?.path ?? '')) : undefined,
      historyReference: referenceSourceKind(get(raw, bindings.referenceSource?.path ?? '')) === 'history',
      initialHeading: num(raw, bindings.anchorHeading),
    };
  }
  async cilqrCost(id: string) {
    const snapshot = await this.cycle(id);
    const planning = snapshot.associations.find(a => a.role === 'planning');
    this.cilqrCostIndex ??= new CilqrCostIndex(this.index.messages.roles);
    const frame = await this.cilqrCostIndex.read(planning, this.index.previousByMessage.get(planning?.messageId ?? ''),
      this.profile.sources.cilqr?.maxAge ?? this.profile.sources.planning!.maxAge,
      this.index.messages.bySequence, ref => this.files[ref.file]!.message(ref),
      this.profile.bindings.cilqrInitialState?.path ?? 'debug.cilqr_data.x0');
    const values = Object.entries(frame.rows).flatMap(([id,row])=>
      Object.entries({total:row.total,...row.parts}).map(([key,value])=>({index:Number(id),key,value})));
    for (const {index,key,delta} of await sparseIterationDeltas(values)) {
      const row = frame.rows[index]!;
      (row.deltas ??= {})[key as keyof NonNullable<typeof row.deltas>] = delta;
    }
    return frame;
  }
  async cycleRaw(id: string, role: string) {
    const snapshot = await this.cycle(id);
    if (role === 'control') return snapshot.raw;
    const source=snapshot.associations.find(a => a.role===role);
    if (source?.data || !source?.messageId) return source?.data;
    const ref=this.index.messages.roles.get(role)?.find(r=>r.id===source.messageId);
    return ref && this.files[ref.file]!.message(ref);
  }
  async fields(id: string) {
    const [fileText, ...parts] = id.split(':'), file = this.files[Number(fileText)], key = parts.join(':');
    if (!file) throw Error('未找到消息源');
    const ref = this.refs.find(r => r.file === file.index && r.channel === key);
    const fields = file.fields(key), sample = ref ? await file.message(ref) : undefined;
    return { fields, sample, schema: file.channels.get(key)?.schema };
  }
  timing(start: number, end: number | undefined, fileId: number | undefined,
    progress: (copy: UiMessage, fraction: number) => void, cancelled: () => boolean) {
    return readTiming(this.files, this.refs, this.profile, this.origin, start, end, fileId, progress, cancelled, this.timeIndex);
  }
  async exportDiagnostics(format: FaultFormat, cycleId: string | undefined, filter: FaultFilter | undefined,
    write: (chunk: Uint8Array<ArrayBuffer>) => Promise<void>, progress: (copy: UiMessage, fraction: number) => void,
    cancelled: () => boolean) {
    const metadata: Record<string, unknown> = {
      scope: cycleId ? 'cycle' : 'dataset', profile: this.profile, filter: filter ?? null,
      files: this.files.map((file, index) => ({ index, name: file.file.name,
        warnings: file.warnings.map(copy => [translate(copy, 'zh-CN'), copy.detail].filter(Boolean).join(' · ')) })),
    };
    let batches: Iterable<DiagnosticBatch> | AsyncIterable<DiagnosticBatch>;
    if (cycleId) {
      const snapshot = await this.cycle(cycleId);
      const sources = snapshot.associations.filter(a => !filter || filter.sources.includes(a.role));
      metadata.cycle = snapshot.meta;
      metadata.associations = sources.map(({ data, ...association }) =>
        filter && (filter.state !== 'all' || filter.search || (filter.blocking && filter.blocking !== 'all')) ? association : { ...association, data });
      batches = sources.map(association => ({
        association, cycle: snapshot.meta, rows: snapshot.faults.filter(row => row.source === association.role),
      }));
    } else {
      batches = this.diagnosticMessages(filter, progress, cancelled);
    }
    return writeDiagnostics(format, metadata, batches, filter, async chunk => {
      if (cancelled()) throw Error('诊断导出已取消');
      await write(chunk);
    });
  }

  /** Visit each original message once, including those between Control cycles. */
  private async *diagnosticMessages(filter: FaultFilter | undefined, progress: (copy: UiMessage, fraction: number) => void,
    cancelled: () => boolean): AsyncGenerator<DiagnosticBatch> {
    const roles = this.files.map(file => {
      const channels = new Map<string, string>();
      for (const [id, channel] of file.channels) {
        const role = this.role(channel.topic, channel.type);
        if (role && (!filter || filter.sources.includes(role))) channels.set(id, role);
      }
      return channels;
    });
    const refs = this.timeIndex.all.filter(ref => roles[ref.file].has(ref.channel));
    for (const [i, ref] of refs.entries()) {
      if (i % 128 === 0) {
        progress(message('正在导出来源消息 {0} / {1}', i.toLocaleString(), refs.length.toLocaleString()), i / refs.length);
        await yieldTask();
      }
      if (cancelled()) throw Error('诊断导出已取消');
      const file = this.files[ref.file], role = roles[ref.file].get(ref.channel)!;
      const a: Association = { role, mode: 'recorded', stale: false, fileIndex: ref.file, file: file.file.name,
        topic: file.channels.get(ref.channel)?.topic, logNs: ref.time.toString(), messageId: ref.id };
      let schema: MpcDiagnosticSchema | undefined;
      try {
        const source = this.profile.sources[role];
        if (role === 'control') schema = file.controlDiagnosticSchema(ref.channel);
        a.data = await file.message(ref);
        a.sequence = get(a.data, source.sequence);
        a.headerTimeSec = num(a.data, { path: source.timestamp, unit: source.timeUnit ?? 's' });
      } catch (error) {
        a.note = '来源消息解码失败 · ' + String(error);
      }
      yield { association: a, rows: faultRows([a], this.profile, schema) };
    }
  }
  /** The same sampler serves a single-cycle view and a filtered interval, including the first row's predecessors. */
  private controlErrorReader() {
    const bindings = this.profile.bindings;
    const paths = (keys: string[]) => Object.freeze([...new Set(keys.map(key => bindings[key]?.path).filter(Boolean))]);
    const controlPaths = paths([...directErrors, 'longitudinalError', 'finalController', ...axleControlSignals,
      ...errorKeys.flatMap(errorInputs).filter(key=>bindings[key]?.source==='control')]);
    const feedbackPaths = paths([...chassisSignals, 'chassisWalkingMode']);
    const cache = new Map<string, Message>();
    const read = async (ref?: IndexedMessage) => {
      if (!ref) return;
      const known = cache.get(ref.id);
      if (known) return known;
      const raw = await this.files[ref.file].projectedMessage(ref, ref.role === 'control' ? controlPaths : feedbackPaths);
      cache.set(ref.id, raw);
      if (cache.size > 64) cache.delete(cache.keys().next().value!);
      return raw;
    };
    const consumed = (ref?: IndexedMessage) => {
      const header = ref?.consumedHeaders?.chassis;
      return ref && header ? this.index.messages.consumed(this.profile, this.files, 'chassis', header, ref.file) : undefined;
    };
    return async (cycle: CycleMeta, current?: Message): Promise<ControlErrorRow> => {
      const ref = this.index.controls.get(cycle.id)!;
      const previous = cycle.previousControlIndex === undefined ? undefined : this.index.controls.get(this.cycles[cycle.previousControlIndex].id);
      const match = await consumed(ref), observed = match === 'ambiguous' ? undefined : match;
      const last = await consumed(previous);
      const inOrder = !last || (last !== 'ambiguous' && observed?.file === last.file && observed.channel === last.channel &&
        finite(last.stamp) && finite(observed.stamp) && observed.stamp > last.stamp);
      const prior = observed && inOrder ? this.index.previousByMessage.get(observed.id) : undefined;
      const raw = current ?? (await read(ref))!;
      const reading = controlErrorReading(raw, await read(observed), this.profile, {
        time: ref.stamp, previousControl: await read(previous), previousTime: previous?.stamp,
        chassisTime: observed?.stamp, previousChassis: await read(prior), previousChassisTime: prior?.stamp,
      });
      return {...reading, id: ref.id, seq: cycle.seq, time: cycle.t, file: ref.file, channel: ref.channel,
        topic: this.files[ref.file].channels.get(ref.channel)!.topic, chassisId: observed?.id, chassisFile: observed?.file,
        chassisTopic: observed && this.files[observed.file].channels.get(observed.channel)!.topic,
        chassisStatus: observed ? 'consumed' : match === 'ambiguous' ? 'ambiguous' : 'missing'};
    };
  }

  async controlErrors(start: number, end: number, fileId: number | undefined, cycleId: string | undefined,
      progress: (copy: UiMessage, fraction: number) => void, cancelled: () => boolean): Promise<ControlErrorResult> {
    if (!finite(start) || !finite(end) || start < 0 || start > end) throw Error('统计时间范围无效');
    const [first, stop] = timeWindow(this.cycles, start, end, c => c.t);
    const read = this.controlErrorReader();
    const samples: ControlErrorRow[] = [];
    for (let i = first; i < stop; i++) {
      if ((i - first) % 64 === 0) {
        progress(message('正在读取控制误差'), (i - first) / Math.max(1, stop - first));
        await yieldTask();
      }
      if (cancelled()) throw Error('操作已取消');
      const cycle = this.cycles[i];
      if ((fileId !== undefined && cycle.file !== fileId) || (cycleId !== undefined && cycle.id !== cycleId)) continue;
      samples.push(await read(cycle));
    }
    const distributions = {} as ControlErrorResult['distributions'];
    for (const key of errorKeys) {
      if (cancelled()) throw Error('操作已取消');
      distributions[key] = errorDistribution(samples.map(row => row.values[key]));
      if (samples.length > 2048) await yieldTask();
    }
    return {samples, distributions};
  }

  async statistics(start: number, end: number, progress: (copy: UiMessage, fraction: number) => void, fileId?: number, superseded = () => false) {
    this.aborted = false;
    if (!finite(start) || !finite(end) || start > end) throw Error('统计时间范围无效');
    const [first, stop] = timeWindow(this.cycles, start - 5, end + 5, c => c.t);
    const window = this.cycles.slice(first, stop);
    const selected = fileId === undefined ? window : window.filter(c => c.file === fileId);
    const signalSources = {control: new Set<string>(), chassis: new Set<string>()};
    const contextSamples: any[] = [], b = this.profile.bindings;
    const extra = ['frontReference', 'rearReference', 'frontCommand', 'rearCommand', 'frontFeedback', 'rearFeedback', 'rawBody'];
    const paths = [...directErrors, 'anchorHeading', 'solveTime', ...extra, ...axleControlSignals].map(k => b[k]?.path ?? '');
    const chassis = this.profile.sources.chassis;
    const chassisHeader = b.consumedChassis?.path;
    if (chassis && chassisHeader) {
      for (const path of [chassis.sequence, chassis.timestamp]) paths.push(chassisHeader + '.' + path.split('.').at(-1));
    }
    const chassisPaths = Object.freeze(chassisSignals.map(k => b[k]?.path ?? ''));
    const cache = new Map<string, AxleSample>();
    const readAxles = async (ref?: IndexedMessage) => {
      if (!ref) return;
      let sample = cache.get(ref.id);
      if (!sample) {
        const values = await this.files[ref.file]!.projectedMessage(ref, chassisPaths);
        sample = chassisSample(values, this.profile, ref.stamp);
        cache.set(ref.id, sample);
        if (cache.size > 64) cache.delete(cache.keys().next().value!);
      }
      return sample;
    };
    const previousCommands = new Map<string, AxleSample>();
    const lastObservations = new Map<string, IndexedMessage | undefined>();
    const planSequencePath = (b.consumedPlanning?.path ?? '') + '.' + (this.profile.sources.planning?.sequence.split('.').at(-1) ?? 'sequence_num'); paths.push(planSequencePath);
    paths.push(b.bodyReferenceRelative?.path ?? '', b.initialSpeed.path, b.referenceSource.path, b.matchedReference.path + '.velocity_mps');
    Object.freeze(paths);
    let nextYield = 0;
    for (let i = 0; i < selected.length; i++) {
      if (i % 16 === 0 && performance.now() >= nextYield) {
        await yieldTask();
        nextYield = performance.now() + 5;
      }
      if (this.aborted || superseded()) throw Error('操作已取消');
      const c = selected[i]!, ref = this.index.controls.get(c.id)!, raw = await this.files[c.file]!.projectedMessage(ref, paths);
      const row: any = { id: c.id, fileIndex: c.file, time: c.t, solve: num(raw, b.solveTime), seq: c.seq };
      row.solveRelative = finite(row.solve) ? row.solve - Number(this.origin) / 1e9 : null;
      row.planningSeq = get(raw, planSequencePath) ?? null;
      for (const key of extra) { const value = num(raw, b[key]); row[key] = finite(value) ? value * 180 / Math.PI : null; }
      Object.assign(row, directErrorValues(raw, this.profile));
      const stream = ref.file + ':' + ref.channel;
      const cmd = commandSample(raw, this.profile, ref.stamp);
      const header = get(raw, chassisHeader ?? '');
      const matched = header ? await this.index.messages.consumed(this.profile, this.files, 'chassis', header, c.file) : undefined;
      const observed = matched === 'ambiguous' ? undefined : matched;
      if (c.t >= start && c.t <= end) {
        signalSources.control.add(this.files[c.file].file.name + ' · ' + this.files[c.file].channels.get(ref.channel)!.topic);
        if (observed) signalSources.chassis.add(this.files[observed.file].file.name + ' · ' + this.files[observed.file].channels.get(observed.channel)!.topic);
        const feedback = await readAxles(observed);
        const prior = lastObservations.get(stream);
        const repeatedOrOlder = prior && prior.file === observed?.file && prior.channel === observed.channel &&
          finite(prior.stamp) && finite(observed.stamp) && observed.stamp <= prior.stamp;
        const previous = observed && !repeatedOrOlder ? await readAxles(this.index.previousByMessage.get(observed.id)) : undefined;
        Object.assign(row, axleErrors(raw, this.profile, cmd, previousCommands.get(stream), feedback, previous));
      }
      lastObservations.set(stream, observed);
      previousCommands.set(stream, cmd);
      const state = num(raw, b.anchorHeading), relative = num(raw, b.bodyReferenceRelative);
      row.bodyState = finite(state) ? state * 180 / Math.PI : null; row.bodyReference = finite(relative) && (finite(state) || b.bodyReferenceRelative?.frame === 'map') ? (relative + (b.bodyReferenceRelative?.frame === 'map' ? 0 : state!)) * 180 / Math.PI : null;
      const consumed = ref.consumedHeaders?.planning;
      const trajectorySource = get(raw, b.referenceSource.path);
      const isCurrent = referenceSourceKind(trajectorySource) === 'current';
      const plan = consumed && isCurrent ? await this.index.messages.consumed(this.profile, this.files, 'planning', consumed, c.file) : undefined;
      const gear = plan && plan !== 'ambiguous' ? plan.planningDirection : undefined;
      row.stateDirection = controlDirection(gear, num(raw, b.initialSpeed)) ?? null;
      row.referenceDirection = controlDirection(gear, get(raw, b.matchedReference.path)?.velocity_mps) ?? null;
      contextSamples.push(row); if (i % 100 === 0) progress(message('正在计算区间指标与频谱上下文'), i / Math.max(1, selected.length));
    }
    const samples = contextSamples.filter(s => s.time >= start && s.time <= end);
    const metrics = errorMetrics(this.profile);
    const names = Object.fromEntries(metrics.map(m => [m.key, m.label + '（' + m.unit + '）']));
    const resultStats = await distributions(metrics.map(m=>({name:names[m.key]!,values:samples.map(s=>s[m.key])})));
    const spectra: any[] = [], bands: Record<string, number[]> = {}; const notes: string[] = [];
    for (const key of ['bodyError', 'travelError', 'bodyReference', 'bodyState']) {
      await yieldTask();
      if (this.aborted || superseded()) throw Error('操作已取消');
      const points = contextSamples.filter(s => finite(s[key]) && finite(s.solveRelative));
      const continuous = unwrap(points.map(s => s[key] * Math.PI / 180), (points[0]?.[key] ?? 0) * Math.PI / 180).map(v => v! * 180 / Math.PI);
      const result = spectral(points.map(s => s.solveRelative), continuous, 5, 20, [start, end]);
      if (result) { bands[key] = result.band; spectra.push({ key, label: ({ ...names, bodyReference: '车身参考（节点 0）', bodyState: '初始车身航向' } as any)[key], ...result }); }
    }
    if (!spectra.length) notes.push('数据不足、时间重复/存在缺口或区间过长，未生成频谱；可缩小区间或检查多包重叠。');
    if (spectra.some(s => !s.bandAvailable)) notes.push('部分信号采样率不足或有效区间过短，不能计算完整 5–20 Hz 带内分量；不自动裁窄频段。');
    notes.push('统计按录包时间选取并保留原值。频谱按求解时间重采样并展开角度。带内分量采用四阶巴特沃思双向带通滤波、前后各 5 s 可用上下文及 27 点奇对称延拓。功率谱密度采用线性去趋势和汉宁窗快速傅里叶变换。发布误差可能包含显示滤波。');
    const correlate = (key: string) => { const a = spectra.find(s => s.key === 'bodyError'), b = spectra.find(s => s.key === key); return a && b && a.time.length === b.time.length && a.time.every((t: number, i: number) => Math.abs(t - b.time[i]) < 1e-6) ? correlation(a.band, b.band) : null; };
    const previousByStream = new Map<string, typeof samples[number]>();
    const angleChange = (now: number, before: number) => finite(now) && finite(before)
      ? wrap((now - before) * Math.PI / 180) * 180 / Math.PI : null;
    const updates = samples.flatMap(row => {
      const ref = this.index.controls.get(row.id)!;
      const stream = ref.file + ':' + ref.channel;
      const previous = previousByStream.get(stream);
      previousByStream.set(stream, row);
      if (previous?.planningSeq == null || row.planningSeq == null || row.planningSeq === previous.planningSeq) return [];
      return [{
        time: row.time, control: row.seq, oldPlanning: previous.planningSeq, newPlanning: row.planningSeq,
        referenceDeltaDeg: angleChange(row.bodyReference, previous.bodyReference),
        stateDeltaDeg: angleChange(row.bodyState, previous.bodyState),
        publishedErrorDeltaDeg: finite(row.bodyError) && finite(previous.bodyError) ? row.bodyError - previous.bodyError : null,
      }];
    });
    return { signalSources: {control:[...signalSources.control], chassis:[...signalSources.chassis]}, start, end, fileId, count: samples.length, contextCount: contextSamples.length, metrics, stats: resultStats, samples, referenceUpdates: updates, spectra, notes, bandCorrelations: { errorReference: correlate('bodyReference'), errorState: correlate('bodyState') } };
  }
}
