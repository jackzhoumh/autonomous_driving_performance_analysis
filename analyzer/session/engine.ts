import {buildRoadHeadings, type RoutingInput} from '../../components/analysis/heading/road-headings';
import type {RoadMap} from '../../components/analysis/heading/road-map';
import {yieldBackground,yieldTask} from '../../base/yield-task';
import {ObstacleSession} from './obstacles';
import {LocalizationPoseSession} from './localization-pose';
import {controlDirection, gearDirection} from '../../components/analysis/heading/display';
import {distributions,prepareQueryDatabase,orderRecordingRefs,sparseIterationDeltas} from '../../components/recording/query-database';
import {vehiclePoses} from '../../components/analysis/localization/vehicle-poses';
import {LocalizationHeadingIndex} from './localization-headings';
import {consumedBindings, MessageIndex, messageTime} from '../../components/recording/message-index';
import { CilqrCostIndex } from '../../components/analysis/cilqr/cost';
import {referenceSourceKind} from '../../components/analysis/trajectory/integration-start';
import { compareRecordingRefs, RecordingTimeIndex, timeWindow } from '../../components/recording/time-index';
import { recordedAebLevel, recordedReplan, timelineRuns } from '../../components/recording/replans';
import { RecordedFile } from '../../components/recording/readers';
import { adaptCycle } from './adapter';
import type {RecordingIntake} from '../common/worker-protocol';
import { finite, get, num, unwrap, wrap } from '../../base/util';
import {QueryCache} from './query-cache';
import {ScalarIndex} from './scalar-index';
import {ControlSampleStore, extraAngles, type Sample} from './control-samples';
import {streamId, analysisVersion, type SpectrumStream} from '../../components/analysis/statistics/signals';
import { spectral, correlation } from '../../components/analysis/statistics/metrics';
import {controlErrorReading, errorDistribution, errorInputs, errorKeys, type ControlErrorRow, type ControlErrorResult, type ReadingFrame, type ReadingInputs} from '../../components/analysis/statistics/control-errors';
import { axleControlSignals, chassisSignals, directErrors, errorMetrics, degrees } from '../../components/analysis/statistics/tracking';
import { faultRows, HistoryTemplates } from '../../components/analysis/faults/faults';
import { controlBlockingEvidence, cycleBlockingPaths, recordedSeverity, tieredPath } from '../../components/analysis/faults/mpc-diagnostics';
import { writeDiagnostics, type DiagnosticBatch } from '../../components/analysis/faults/fault-export';
import { FaultHistoryBuilder, type FaultHistoryIndex, type FaultHistoryQuery } from '../../components/analysis/faults/fault-history';
import { readTiming, TimingIndex, type TimingPoint } from '../../components/analysis/timing/timing';
import { comparableStateCycles, componentStatePath, stateChange, stateValue, type StateMachine, type StateTransition } from '../../components/analysis/runtime_state/state-machine';
import { ProjectProtoCatalog } from '../../components/recording/proto-project';
import { errorNotice, message, translate, UiError, type UiMessage } from '../../base/i18n/i18n';
import type { FaultFilter, FaultFormat, MpcDiagnosticSchema, ReplanEndpoint, AnalysisProfile, Association, Channel, CycleMeta, CycleSnapshot, CycleView, DatasetInfo, FileLike, IndexedMessage, Message, MessageRef, ObservedStateGraph, ProjectProtoInput, ProjectProtoReport, StateObservation, StateSample, TimelineEvents, TimelineFrame, TimelineSource } from '../../components/contracts/types';

import { StartingGuardWindow, confirmedGuard, hasMpcGuardRules, type StateEvent } from '../../components/analysis/runtime_state/state-evidence';

const timelineSignals = { planning: 'planningReplan', aeb: 'aebWarningLevel' } as const;
const timelineSources = ['planning', 'aeb'] as const;
type DiagnosticProgress = (copy: UiMessage, fraction: number) => void;
interface RecordedDiagnostic extends DiagnosticBatch {
  ref: MessageRef;
  schema?: MpcDiagnosticSchema;
  monitorList?: boolean;
}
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
    unreadable: new Map<string, IndexedMessage[]>(),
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
  private headingIndex?: LocalizationHeadingIndex;
  private poseSession?: LocalizationPoseSession;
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
  private faultHistory?: FaultHistoryIndex;
  private readonly basePaths = new Map<string,readonly string[]>();
  private readonly pathsByRole = new Map<string, string[]>();
  private readonly roleByChannel = new WeakMap<Channel, { type: string; role?: string }>();
  private readonly firstAssociatedCycle = new Map<string, Map<string, number>>();
  private timelineEvents = { planning: emptyTimeline(), aeb: emptyTimeline() };
  private routingRefs?: MessageRef[];
  private snapshots = new Map<string, CycleSnapshot>();
  private projectProto?: ProjectProtoReport;
  private aborted = false;
  private readonly consumedFields: {role:string; path:string; sequence:string; timestamp:string}[];
  private readonly faultPath?: string;
  private controlScalars!: ScalarIndex;
  private chassisScalars!: ScalarIndex;
  private readonly samples: ControlSampleStore;
  private readonly queries: QueryCache;
  private timingIndex?: TimingIndex;
  constructor(public profile: AnalysisProfile) {
    const budget = Math.min(64, profile.defaults.cacheMiB / 3) * 1024 ** 2;
    this.samples = new ControlSampleStore(budget * .22);
    this.queries = new QueryCache(budget * .55);
    this.resetScalarIndex();
    this.faultPath = profile.faults.find(r => r.source === 'control' && r.path.endsWith('has_fault'))?.path;
    this.consumedFields = Object.entries(consumedBindings).flatMap(([role,binding]) => {
      const source = profile.sources[role], path = profile.bindings[binding]?.path;
      return source && path ? [{role,path,sequence:source.sequence.split('.').at(-1)!,timestamp:source.timestamp.split('.').at(-1)!}] : [];
    });
  }
  private resetScalarIndex() {
    const bindings = this.profile.bindings;
    const paths = (keys: string[]) => Object.freeze([...new Set(keys.map(key => bindings[key]?.path).filter(Boolean))]);
    const controlPaths = Object.freeze([...new Set([...paths(['bodyReferenceRelative','anchorHeading','solveTime',
      ...extraAngles,...directErrors,'longitudinalError','finalController','initialSpeed','referenceSource',...axleControlSignals,
      ...errorKeys.flatMap(errorInputs).filter(key=>bindings[key]?.source==='control')]),
      bindings.matchedReference.path + '.velocity_mps'])]);
    const feedbackPaths = paths([...chassisSignals, 'chassisWalkingMode']);
    const budget = Math.min(14, this.profile.defaults.cacheMiB/12) * 1024 ** 2;
    const index = (fields:readonly string[], bytes:number) =>
      new ScalarIndex(fields,fields.every(path=>/^[a-zA-Z_0-9.]+$/.test(path)) ? bytes : 0);
    this.controlScalars = index(controlPaths,budget*.61);
    this.chassisScalars = index(feedbackPaths,budget*.39);
  }
  commitCacheBudget() {
    const bytes = this.profile.defaults.cacheMiB * 1024 ** 2 / Math.max(1,this.files.length);
    for (const file of this.files) file.setCacheBudget(bytes);
  }
  cancel() { this.aborted = true; }
  close() {
    this.cancel();
    for (const file of this.files) file.clearCache();
    this.files = [];
    this.refs = [];
    this.routingRefs = undefined;
    this.timingSamples.clear();
    this.samples.clear();
    this.resetScalarIndex();
    this.queries.clear();
    this.timingIndex=undefined;
    this.pathsByRole.clear();
    this.basePaths.clear();
    this.cycles = [];
    this.index = cycleIndex();
    this.timeIndex = new RecordingTimeIndex([], 0);
    this.timelineEvents = {planning: emptyTimeline(), aeb: emptyTimeline()};
    this.obstacleSession = undefined; this.filePaths = [];
    this.poseSession = undefined;
    this.headingIndex = undefined;
    this.cilqrCostIndex = undefined;
    this.faultHistory = undefined;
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
    const paths = [source.sequence, source.timestamp, componentStatePath(this.profile, role), ...(role === 'control' ? [...this.consumedFields.flatMap(f=>[f.path+'.'+f.sequence,f.path+'.'+f.timestamp]), this.profile.bindings.solveTime?.path ?? '', ...cycleBlockingPaths, ...this.profile.faults.filter(r => r.source === 'control' && r.path.endsWith('has_fault')).map(r => r.path)] : [])].filter(Boolean);
    if (role === 'planning' || role === 'aeb') {
      const path = this.profile.bindings[timelineSignals[role]]?.path;
      if (path) paths.push(path);
    }
    if (role === 'planning' && this.profile.bindings.planningGear?.path) paths.push(this.profile.bindings.planningGear.path);
    if (role === 'localization') paths.push('measurement_time', 'pose.position.x', 'pose.position.y', 'pose.heading');
    const scalar = role==='control' ? this.controlScalars : role==='chassis' ? this.chassisScalars : undefined;
    if (scalar?.available) {
      this.basePaths.set(role,Object.freeze([...paths]));
      paths.push(...scalar.paths);
    }
    Object.freeze(paths);
    this.pathsByRole.set(role, paths);
    return paths;
  }
  private add(ref: MessageRef, data: Message, role: string, diagnosticSchema?: MpcDiagnosticSchema, capture=true) {
    const source = this.profile.sources[role]!;
    const seq = get(data, source.sequence), stampRaw = get(data, source.timestamp), stamp = Number(stampRaw) * ({ s: 1, ms: .001, ns: 1e-9 }[source.timeUnit ?? 's']);
    const item: IndexedMessage = {file:ref.file,channel:ref.channel,chunk:ref.chunk,entry:ref.entry,time:ref.time,id:ref.id,role,seq: typeof seq === 'number' || typeof seq === 'string' ? seq : undefined, stamp: stampRaw != null && finite(stamp) ? stamp : undefined };
    const value = stateValue(get(data, componentStatePath(this.profile, role)));
    if (value !== undefined) item.state = value;
    if (role === 'localization') {
      item.inspectionPose = {t:data.measurement_time ?? item.stamp, measured:finite(data.measurement_time), x:data.pose?.position?.x, y:data.pose?.position?.y, heading:data.pose?.heading};
    }
    if (role === 'planning') {
      item.planningReplan = recordedReplan(get(data, this.profile.bindings.planningReplan?.path ?? ''));
      item.planningDirection = gearDirection(get(data, this.profile.bindings.planningGear?.path ?? ''));
    }
    if (role === 'aeb') item.aebLevel = recordedAebLevel(get(data, this.profile.bindings.aebWarningLevel?.path ?? ''));
    this.index.messages.add(item);
    if (capture && role === 'control') this.controlScalars.capture(item,data);
    if (capture && role === 'chassis') this.chassisScalars.capture(item,data);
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
      const { blocking } = controlBlockingEvidence(data, diagnosticSchema);
      const solveTime=num(data,this.profile.bindings.solveTime);
      if (solveTime===undefined && item.stamp!==undefined) item.usesHeaderClock=true;
      this.cycles.push({ id: ref.id, index: 0, file: ref.file, channel: ref.channel, seq: item.seq, logNs: ref.time.toString(), t: 0, solve: solveTime ?? item.stamp,
        state: value ?? '未记录', hasFault: typeof fault === 'boolean' ? fault : undefined, hasBlockingFault: blocking });
    }
  }
  private addUnreadable(ref: MessageRef, role: string) {
    if (role === 'control') return;
    const unreadable = this.index.unreadable.get(role) ?? [];
    if (!this.index.unreadable.has(role)) this.index.unreadable.set(role, unreadable);
    unreadable.push({...ref, role});
  }

  private sourceFrames(role: string) {
    const readable = this.index.messages.roles.get(role) ?? [];
    const unreadable = this.index.unreadable.get(role) ?? [];
    return unreadable.length ? [...readable, ...unreadable].sort(compareRecordingRefs) : readable;
  }

  async timelineFrames(role: string, cancelled = () => false): Promise<TimelineFrame[]> {
    if (!Object.hasOwn(this.profile.sources, role)) return [];
    const frames = this.sourceFrames(role);
    const result: TimelineFrame[] = [];
    for (const [index, frame] of frames.entries()) {
      if (index % 4096 === 0) {
        await yieldTask();
        if (cancelled()) return [];
      }
      result.push({id: frame.id, file: frame.file, channel: frame.channel, seq: frame.seq,
        logNs: frame.time.toString(), t: Number(frame.time - this.origin) / 1e9});
    }
    return result;
  }

  localizationPose(frame: TimelineFrame, role: string, duration: number, cancelled = () => false) {
    this.poseSession ??= new LocalizationPoseSession(this.files, this.profile, this.origin,
      new Map(['localization', 'chassis'].map(key => [key, this.sourceFrames(key)])));
    return this.poseSession.read(frame, role, duration, cancelled);
  }
  private async finish(cancelled: () => boolean): Promise<DatasetInfo> {
    this.cycles.sort((a, b) => compareRecordingRefs(this.index.controls.get(a.id)!, this.index.controls.get(b.id)!));
    const previousControl = new Map<string, number>(), controlChanges: IndexedMessage[] = [];
    this.index.nativeStateChanges.set('control',controlChanges);
    this.cycles.forEach((cycle, index) => {
      this.index.metaById.set(cycle.id, cycle);
      cycle.index = index;
      const indexed = this.index.controls.get(cycle.id)!;
      cycle.t = Number(indexed.time - this.origin) / 1e9;
      const stream = cycle.file + ':' + indexed.channel;
      cycle.previousControlIndex = previousControl.get(stream);
      const prior = cycle.previousControlIndex === undefined ? undefined : this.cycles[cycle.previousControlIndex];
      if (prior && prior.state !== cycle.state && stateChange(undefined,prior,cycle,true).changed) {
        controlChanges.push(indexed);
      }
      previousControl.set(stream, index);
    });
    for (const messages of this.index.messages.roles.values()) messages.sort(compareRecordingRefs);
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
    const timelineSources = Object.keys(this.profile.sources).flatMap(role => {
      const count = (this.index.messages.roles.get(role)?.length ?? 0) + (this.index.unreadable.get(role)?.length ?? 0);
      return count ? [{role, count}] : [];
    });
    return { timelineSources, perceptionFrameCount:this.index.messages.roles.get('perception')?.length, files: this.files.map(f => {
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
    const catalog = projectInput ? await ProjectProtoCatalog.load(projectInput, progress, isCancelled) : undefined;
    this.projectProto = catalog?.report;
    const project = catalog?.hasMessages ? catalog : undefined;
    const types = project ? configuredTypes(this.profile) : undefined;
    this.timingIndex=projectInput ? undefined : new TimingIndex(this.profile);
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
          this.refs.push(ref);
          const role = this.channelRole(channel);
          const paths = role ? this.indexPaths(role) : undefined;
          const combined = this.timingIndex?.capture(file,ref,channel,bytes,paths);
          if (!role || !paths) return;
          try {
            let data:Message;
            try { data=combined ?? file.project(ref.channel,bytes,paths); }
            catch (reason) {
              // Optional signal projections must not remove a readable timeline frame.
              const required=this.basePaths.get(role);
              if (!required) throw reason;
              this.add(ref,file.project(ref.channel,bytes,required),role,
                role==='control' ? file.controlDiagnosticSchema(ref.channel) : undefined,false);
              return;
            }
            if (channel.schema?.source==='project' && ['perception','prediction','localization'].includes(role)) retry.push({ref,role});
            else this.add(ref, data, role, role === 'control' ? file.controlDiagnosticSchema(ref.channel) : undefined);
          }
          catch (error) {
            channel.error = String(error);
            if (['perception','prediction','localization'].includes(role)) retry.push({ref,role});
            else this.addUnreadable(ref, role);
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
        for (const [role, frames] of this.index.unreadable) this.index.unreadable.set(role, frames.filter(frame => frame.file !== file.index));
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
      if (this.profile.defaults.cacheMiB===profile.defaults.cacheMiB) {
        if (JSON.stringify(this.controlScalars.paths)===JSON.stringify(next.controlScalars.paths)) next.controlScalars=this.controlScalars;
        if (JSON.stringify(this.chassisScalars.paths)===JSON.stringify(next.chassisScalars.paths)) next.chassisScalars=this.chassisScalars;
      }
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
        const diagnostic = role === 'control' ? file.controlDiagnosticSchema(ref.channel) : undefined;
        try { next.add(ref, await file.projectedMessage(ref, next.indexPaths(role)), role, diagnostic); }
        catch (reason) {
          const required=next.basePaths.get(role);
          if (!required) throw reason;
          next.add(ref,await file.projectedMessage(ref,required),role,diagnostic,false);
        }
      } catch (error) { channel.error = String(error); if (role==='perception'||role==='prediction'||role==='localization') next.add(ref,{},role); else next.addUnreadable(ref,role); } }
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
      return { ...association, channel: ref.channel, timestamp: messageTime(ref), headerTimeSec: ref.stamp, logNs: ref.time.toString(), messageId: ref.id,
        sequence: ref.seq, fileIndex: ref.file, file: file.file.name, topic: file.channels.get(ref.channel)?.topic,
        data: role === 'control' ? raw : onDemand ? undefined : await file.message(ref) };
    }));
    const snapshot = adaptCycle(meta, raw, associations, this.profile, this.files[control.file]!.controlDiagnosticSchema(control.channel));
    this.snapshots.set(id, snapshot); while (this.snapshots.size > 12) this.snapshots.delete(this.snapshots.keys().next().value!);
    return snapshot;
  }
  private readonly routes = new WeakMap<Message,Promise<RoutingInput|undefined>>();
  private planningRoute(plan:Message) {
    let result=this.routes.get(plan);
    if (!result) {
      result=this.lookupRoute(plan);
      this.routes.set(plan,result);
      result.catch(()=>this.routes.delete(plan));
    }
    return result;
  }
  private async lookupRoute(plan: Message): Promise<RoutingInput|undefined> {
    const header=plan.routing_header;
    const route=plan.debug?.planning_data?.routing;
    const match=(h?:Message)=>h && h.sequence_num===header?.sequence_num && finite(h.timestamp_sec) &&
      finite(header?.timestamp_sec) && Math.abs(h.timestamp_sec-header.timestamp_sec)<1e-6;
    const embedded = route && (!header || !route.header || match(route.header)) ?
      {data:route,path:'debug.planning_data.routing.'} : undefined;
    if (embedded?.data?.road_points?.length || header?.sequence_num==null || !finite(header.timestamp_sec)) return embedded;
    this.routingRefs ??= this.refs.filter(r=>this.files[r.file].channels.get(r.channel)?.topic==='/century/routing_response');
    let found:RoutingInput|undefined;
    for (const ref of this.routingRefs) {
      const file=this.files[ref.file];
      const data=await file.message(ref).catch(()=>undefined);
      if (!match(data?.header)) continue;
      if (found && JSON.stringify(data)!==JSON.stringify(found.data)) return embedded;
      found={data:data!,file:file.file.name,topic:'/century/routing_response',seq:header.sequence_num,path:''};
    }
    return found ?? embedded;
  }

  async roadHeadings(id:string,map?:RoadMap) {
    const cycle=await this.cycle(id);
    const plan=cycle.associations.find(a=>a.role==='planning' && !a.stale)?.data;
    return buildRoadHeadings(cycle,this.profile,map,plan && await this.planningRoute(plan));
  }

  async localizationHeadings(id: string, cancelled = () => false) {
    const cycle = await this.cycle(id);
    this.headingIndex ??= new LocalizationHeadingIndex(this.profile, this.files, this.index.messages.roles.get('localization') ?? []);
    return this.headingIndex.read(cycle, cancelled);
  }

  async cycleView(id: string): Promise<CycleView> {
    const snapshot = await this.cycle(id);
    const { raw, associations, ...view } = snapshot;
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
    const {row:{values,basis}} = await this.controlErrorReader()(view.meta,raw);
    return {
      ...view, componentStates, vehiclePoses: vehiclePoses(snapshot, this.profile), controlErrors:{values,basis},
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
  private timingSamples=new Map<string,TimingPoint[]>();
  fullTiming(id:string) {return this.timingSamples.get(id);}
  async timing(start: number, end: number | undefined, fileId: number | undefined,
    progress: (copy: UiMessage, fraction: number) => void, cancelled: () => boolean) {
    if (!finite(start) || (end !== undefined && !finite(end))) throw Error('耗时查询时间范围无效');
    const key = JSON.stringify(['timing',start,end,fileId]);
    const {result,samples} = await this.queries.query(key,cancelled,async stop => {
      const samples = new Map<string,TimingPoint[]>();
      const result = await readTiming(this.files, this.refs, this.profile, this.origin, start, end, fileId, progress, stop,
        this.timeIndex,(id,points)=>samples.set(id,points),this.timingIndex);
      return {result,samples};
    }, ({result}) => result.series.reduce((bytes,s) => bytes + 512 + s.count*144, 512));
    if (!cancelled()) this.timingSamples=samples;
    return result;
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
      batches = this.diagnosticMessages({ filter, progress, cancelled });
    }
    return writeDiagnostics(format, metadata, batches, filter, async chunk => {
      if (cancelled()) throw Error('诊断导出已取消');
      await write(chunk);
    });
  }

  async faultHistorySummary(progress: DiagnosticProgress, cancelled: () => boolean) {
    if (this.faultHistory) return this.faultHistory.summary;
    const valuePaths = new Set(this.profile.faults.filter(rule => rule.kind === 'value').map(rule => rule.source + '.' + rule.path));
    const builder = new FaultHistoryBuilder(this.origin, valuePaths);
    const checkpoint = async () => {
      await yieldBackground();
      if (cancelled() || this.aborted) throw new UiError(message('全包统计已取消'));
    };
    for await (const { ref, association, rows, schema, monitorList } of this.diagnosticMessages({
      progress, cancelled: () => this.aborted || cancelled(), history: true,
    })) builder.append(ref, association, rows, schema, monitorList);
    progress(message('正在汇总故障和阻断'), 1);
    await checkpoint();
    const index = await builder.finish(checkpoint);
    if (cancelled() || this.aborted) throw new UiError(message('全包统计已取消'));
    this.faultHistory = index;
    return index.summary;
  }

  faultHistoryEvents(query: FaultHistoryQuery) {
    if (!this.faultHistory) throw new UiError(message('请先完成全包统计'));
    return this.faultHistory.page(query);
  }

  /** Both consumers read original messages, including reports between control cycles. */
  private async *diagnosticMessages({ filter, progress, cancelled, history = false }: {
    filter?: FaultFilter; progress: DiagnosticProgress; cancelled: () => boolean; history?: boolean;
  }): AsyncGenerator<RecordedDiagnostic> {
    const files = this.files, profile = this.profile;
    const diagnosticRoles = new Set(profile.faults.map(rule => rule.source));
    const diagnosticPaths = new Map<string, readonly string[]>();
    const monitorLists = new Map<Channel, boolean>();
    const templates = new Map<Channel,HistoryTemplates>();
    const roles = files.map(file => {
      const channels = new Map<string, string>();
      for (const [id, channel] of file.channels) {
        const role = this.channelRole(channel);
        if (!role || (filter && !filter.sources.includes(role))) continue;
        if (history && role !== 'control' && !diagnosticRoles.has(role)) {
          try { if (!file.hasFieldPath(id, profile.sources[role]!.header + '.status')) continue; }
          catch { continue; }
        }
        if (history && (role === 'control' || role === 'cilqr')) templates.set(channel,new HistoryTemplates());
        channels.set(id, role);
      }
      return channels;
    });
    // Duration is evaluated in physical order, which preserves gaps and clock rollbacks.
    const refs = history ? this.refs : this.timeIndex.all.filter(ref => roles[ref.file].has(ref.channel));
    let nextYield = 0;
    for (const [i, ref] of refs.entries()) {
      if (i % 64 === 0 && performance.now() >= nextYield) {
        progress(message(history ? '正在检查录包消息 {0} / {1}' : '正在导出来源消息 {0} / {1}',
          i.toLocaleString(), refs.length.toLocaleString()), i / refs.length);
        await yieldBackground();
        nextYield = performance.now() + 7;
      }
      if (cancelled()) throw new UiError(message(history ? '全包统计已取消' : '诊断导出已取消'));
      const file = files[ref.file]!, role = roles[ref.file]!.get(ref.channel);
      if (!role) continue;
      const channel = file.channels.get(ref.channel)!;
      const a: Association = { role, channel:ref.channel, mode: 'recorded', stale: false, fileIndex: ref.file, file: file.file.name,
        topic: channel.topic, logNs: ref.time.toString(), messageId: ref.id };
      let schema: MpcDiagnosticSchema | undefined;
      let monitorList = false;
      try {
        const source = profile.sources[role]!;
        if (role === 'control') schema = file.controlDiagnosticSchema(ref.channel);
        if (!history) {
          a.data = await file.message(ref);
          a.headerTimeSec = num(a.data, { path: source.timestamp, unit: source.timeUnit ?? 's' });
        } else if (role !== 'control' || this.index.controls.has(ref.id)) {
          let paths = diagnosticPaths.get(role);
          if (!paths) {
            paths = Object.freeze([...new Set([source.sequence, source.header + '.status',
              ...profile.faults.filter(rule => rule.source === role).map(rule => rule.path),
              ...(role === 'control' ? [tieredPath, ...cycleBlockingPaths] : [])])]);
            diagnosticPaths.set(role, paths);
          }
          a.data = await file.projectedMessage(ref, paths, 'recorded');
        }
        if (history && (role === 'monitor' || role === 'monitorArm')) {
          if (!monitorLists.has(channel)) {
            const configured = profile.faults.some(rule => rule.source === role && rule.path === 'fault_data' && rule.kind === 'tree');
            monitorLists.set(channel, configured && file.hasRepeatedMessageField(ref.channel, 'fault_data'));
          }
          monitorList = monitorLists.get(channel) ?? false;
        }
        const sequence = get(a.data, source.sequence);
        a.sequence = typeof sequence === 'string' || typeof sequence === 'number' ? sequence : undefined;
      } catch (error) {
        a.note = '来源消息解码失败 · ' + String(error);
      }
      yield { ref, association: a, schema, monitorList, rows: faultRows([a], profile, schema, history, templates.get(channel)) };
    }
  }
  /** The same sampler serves a single-cycle view and a filtered interval, including the first row's predecessors. */
  async readingInputs(id:string):Promise<ReadingInputs|undefined> {
    const cycle=this.index.metaById.get(id);
    if (!cycle) return;
    let inputs:ReadingInputs|undefined;
    await this.controlErrorReader(result=>{inputs=result;})(cycle);
    return inputs;
  }
  private controlErrorReader(evidence?:(inputs:ReadingInputs)=>void) {
    const bindings = this.profile.bindings;
    const controlPaths = this.controlScalars.paths, feedbackPaths = this.chassisScalars.paths;
    const cache = new Map<string, Message>();
    const read = async (ref?: IndexedMessage) => {
      if (!ref) return;
      const known = cache.get(ref.id);
      if (known) return known;
      const raw = (ref.role==='control' ? this.controlScalars : this.chassisScalars).read(ref) ??
        await this.files[ref.file].projectedMessage(ref, ref.role === 'control' ? controlPaths : feedbackPaths);
      cache.set(ref.id, raw);
      if (cache.size > 64) cache.delete(cache.keys().next().value!);
      return raw;
    };
    let lastRef: IndexedMessage | undefined;
    let lastMatch: IndexedMessage | 'ambiguous' | undefined;
    const consumed = (ref?: IndexedMessage) => {
      const header = ref?.consumedHeaders?.chassis;
      return ref && header ? this.index.messages.consumed(this.profile, this.files, 'chassis', header, ref.file) : undefined;
    };
    return async (cycle: CycleMeta, current?: Message): Promise<Sample> => {
      if (!evidence) {
        const cached = this.samples.get(cycle);
        if (cached) return cached;
      }
      const ref = this.index.controls.get(cycle.id)!;
      const previous = cycle.previousControlIndex === undefined ? undefined : this.index.controls.get(this.cycles[cycle.previousControlIndex].id);
      const match = await consumed(ref), observed = match === 'ambiguous' ? undefined : match;
      const last = previous === lastRef ? lastMatch : await consumed(previous);
      lastRef = ref;
      lastMatch = match;
      const inOrder = !last || (last !== 'ambiguous' && observed?.file === last.file && observed.channel === last.channel &&
        finite(last.stamp) && finite(observed.stamp) && observed.stamp > last.stamp);
      const prior = observed && inOrder ? this.index.previousByMessage.get(observed.id) : undefined;
      const raw = current ?? (await read(ref))!;
      if (evidence) {
        const frame=async (m:IndexedMessage):Promise<ReadingFrame>=>{
          const data=await read(m);
          const values:ReadingFrame['values']={};
          for (const [key,b] of Object.entries(bindings)) {
            if (b.source!==m.role || !b.path) continue;
            const v=get(data,b.path);
            if (typeof v==='boolean' || typeof v==='number' || typeof v==='string' && v.length<128) values[key]=v;
          }
          return {id:m.id,file:this.files[m.file].file.name,topic:this.files[m.file].channels.get(m.channel)?.topic,
            stamp:m.stamp,seq:m.seq,values};
        };
        evidence({control:await frame(ref),chassis:observed && await frame(observed),
          previousControl:previous && await frame(previous),previousChassis:prior && await frame(prior)});
      }
      const reading = controlErrorReading(raw, await read(observed), this.profile, {
        time: ref.stamp, previousControl: await read(previous), previousTime: previous?.stamp,
        chassisTime: observed?.stamp, previousChassis: await read(prior), previousChassisTime: prior?.stamp,
      });
      const row: ControlErrorRow = {...reading, logNs:cycle.logNs, id: ref.id, seq: cycle.seq, time: cycle.t, file: ref.file, channel: ref.channel,
        topic: this.files[ref.file].channels.get(ref.channel)!.topic, chassisId: observed?.id, chassisFile: observed?.file,
        chassisTopic: observed && this.files[observed.file].channels.get(observed.channel)!.topic,
        chassisStatus: observed ? 'consumed' : match === 'ambiguous' ? 'ambiguous' : 'missing'};
      const angles:Sample['angles'] = {solve:num(raw,bindings.solveTime) ?? null};
      for (const key of extraAngles) {
        const n = num(raw,bindings[key]);
        angles[key] = finite(n) ? n * 180 / Math.PI : null;
      }
      const state = num(raw,bindings.anchorHeading), relative = num(raw,bindings.bodyReferenceRelative);
      const map = bindings.bodyReferenceRelative.frame === 'map';
      angles.bodyState = finite(state) ? state * 180 / Math.PI : null;
      angles.bodyReference = finite(relative) && (finite(state) || map) ? (relative + (map ? 0 : state!)) * 180 / Math.PI : null;
      const header = ref.consumedHeaders?.planning;
      const seqKey = this.profile.sources.planning?.sequence.split('.').at(-1) ?? 'sequence_num';
      const plan = header && referenceSourceKind(get(raw,bindings.referenceSource.path)) === 'current'
        ? await this.index.messages.consumed(this.profile,this.files,'planning',header,cycle.file) : undefined;
      const gear = plan && plan !== 'ambiguous' ? plan.planningDirection : undefined;
      const sample: Sample = {row, angles, planningSeq:header?.[seqKey] ?? null,
        stateDirection: controlDirection(gear,num(raw,bindings.initialSpeed)) ?? null,
        referenceDirection: controlDirection(gear,get(raw,bindings.matchedReference.path)?.velocity_mps) ?? null};
      this.samples.set(cycle,sample);
      return sample;
    };
  }

  async controlErrors(start: number, end: number, fileId: number | undefined, cycleId: string | undefined,
      progress: (copy: UiMessage, fraction: number) => void, cancelled: () => boolean): Promise<ControlErrorResult> {
    if (!finite(start) || !finite(end) || start < 0 || start > end) throw Error('统计时间范围无效');
    const key=JSON.stringify(['errors',start,end,fileId,cycleId]);
    return this.queries.query(key,cancelled,stop=>this.calculateErrors(start,end,fileId,cycleId,progress,stop),
      result=>result.samples.length*1350+Object.values(result.distributions).reduce((n,d)=>
        n+d.cumulative.length*56+d.density.length*48+d.bins.length*80,2048));
  }
  private async calculateErrors(start:number,end:number,fileId:number|undefined,cycleId:string|undefined,
      progress:DiagnosticProgress,cancelled:()=>boolean):Promise<ControlErrorResult> {
    const [first, stop] = timeWindow(this.cycles, start, end, c => c.t);
    const read = this.controlErrorReader();
    const samples: ControlErrorRow[] = [];
    let nextYield = 0;
    for (let i = first; i < stop; i++) {
      if ((i - first) % 64 === 0 && performance.now()>=nextYield) {
        nextYield=performance.now()+8;
        progress(message('正在读取控制误差'), (i - first) / Math.max(1, stop - first));
        await yieldBackground();
      }
      if (cancelled()) throw Error('操作已取消');
      const cycle = this.cycles[i];
      if ((fileId !== undefined && cycle.file !== fileId) || (cycleId !== undefined && cycle.id !== cycleId)) continue;
      samples.push((await read(cycle)).row);
    }
    const distributions = {} as ControlErrorResult['distributions'];
    for (const key of errorKeys) {
      if (cancelled()) throw Error('操作已取消');
      distributions[key] = errorDistribution(samples.map(row => row.values[key]));
      if (samples.length > 2048) await yieldBackground();
    }
    return {samples, distributions};
  }

  async statistics(start: number, end: number, progress: DiagnosticProgress, fileId?: number,
      superseded = () => false, spectrumStream?: string) {
    if (!finite(start) || !finite(end) || start > end) throw Error('统计时间范围无效');
    const key = JSON.stringify(['statistics',start,end,fileId,spectrumStream]);
    return this.queries.query(key, superseded,
      cancel => this.calculateStatistics(start,end,progress,fileId,cancel,spectrumStream),
      result => 4096 + result.samples.length * 1200 + result.referenceUpdates.length * 256 +
        result.spectra.reduce((sum,s) => sum + (s.time.length + s.frequency.length)*24,0));
  }

  private async calculateStatistics(start:number, end:number, progress:DiagnosticProgress, fileId:number|undefined,
      superseded:()=>boolean, requestedStream?:string) {
    const [first,stop] = timeWindow(this.cycles,start,end,c=>c.t);
    const streams = new Map<string,SpectrumStream>();
    for (let i=first;i<stop;i++) {
      const c = this.cycles[i];
      if (fileId !== undefined && c.file !== fileId) continue;
      const id = streamId(c.file,c.channel);
      if (!streams.has(id)) streams.set(id,{id, file:c.file,channel:c.channel!,
        topic:this.files[c.file].channels.get(c.channel!)!.topic});
    }
    // The query will need aggregates. Overlap initialization with sample projection.
    if (streams.size) void prepareQueryDatabase().catch(()=>{});
    const spectrumStreams = [...streams.values()];
    const spectrumStream = streams.size === 1 ? spectrumStreams[0].id :
      requestedStream && streams.has(requestedStream) ? requestedStream : undefined;
    const [from,to] = spectrumStream ? timeWindow(this.cycles,start-5,end+5,c=>c.t) : [first,stop];
    const signalSources = {control: new Set<string>(), chassis: new Set<string>()};
    const samples: any[] = [], contextSamples: any[] = [];
    const read = this.controlErrorReader(), metrics = errorMetrics(this.profile);
    const contextPaths = Object.freeze(['bodyError','travelError','bodyReferenceRelative','anchorHeading','solveTime']
      .map(k=>this.profile.bindings[k]?.path).filter(Boolean));
    const originSec = Number(this.origin / 1000000000n), originFraction = Number(this.origin % 1000000000n)/1e9;
    const relative = (solve:number|null) => finite(solve) ? solve - originSec - originFraction : null;
    let nextYield = 0;
    for (let i=from; i<to; i++) {
      if ((i-from)%32===0 && performance.now()>=nextYield) {
        progress(message('正在计算区间指标与频谱上下文'), (i-from)/Math.max(1,to-from));
        await yieldBackground();
        nextYield = performance.now()+3;
      }
      if (this.aborted || superseded()) throw Error('操作已取消');
      const c = this.cycles[i];
      if (fileId !== undefined && c.file !== fileId) continue;
      const stream = streamId(c.file,c.channel);
      if (i<first || i>=stop) {
        if (stream !== spectrumStream) continue;
        const cached = this.samples.get(c);
        if (cached) {
          const {angles,row} = cached;
          contextSamples.push({bodyError:row.values.bodyError,travelError:row.values.travelError,
            bodyReference:angles.bodyReference,bodyState:angles.bodyState,solveRelative:relative(angles.solve)});
        } else {
          const control=this.index.controls.get(c.id)!;
          const raw = this.controlScalars.read(control) ?? await this.files[c.file].projectedMessage(control,contextPaths);
          const angle = (key:string) => {
            const value = num(raw,this.profile.bindings[key]);
            return finite(value) ? value * degrees : null;
          };
          const state = num(raw,this.profile.bindings.anchorHeading), ref = num(raw,this.profile.bindings.bodyReferenceRelative);
          const offset = this.profile.bindings.bodyReferenceRelative.frame === 'map' ? 0 : state;
          contextSamples.push({bodyError:angle('bodyError'),travelError:angle('travelError'),
            bodyReference:finite(ref) && finite(offset) ? (ref + offset) * 180 / Math.PI : null,
            bodyState:finite(state) ? state * 180 / Math.PI : null,
            solveRelative:relative(num(raw,this.profile.bindings.solveTime) ?? null)});
        }
        continue;
      }
      const {row:r,angles,planningSeq,stateDirection,referenceDirection} = await read(c);
      signalSources.control.add(this.files[c.file].file.name + ' · ' + r.topic);
      if (r.chassisFile !== undefined) signalSources.chassis.add(this.files[r.chassisFile].file.name + ' · ' + r.chassisTopic);
      const row:any = {id:c.id,fileIndex:c.file,time:c.t,solve:angles.solve ?? undefined,seq:c.seq,
        solveRelative:relative(angles.solve),planningSeq};
      for (const key of extraAngles) row[key] = angles[key];
      for (const metric of metrics) row[metric.key] = (r.values as Record<string,number|null>)[metric.key];
      Object.assign(row,{bodyState:angles.bodyState,bodyReference:angles.bodyReference,stateDirection,referenceDirection,
        channel:c.channel,topic:r.topic,logNs:c.logNs,chassisId:r.chassisId,chassisStatus:r.chassisStatus,
        frontSpeedBasis:r.basis.front,rearSpeedBasis:r.basis.rear,streamId:stream});
      samples.push(row);
      if (stream === spectrumStream) contextSamples.push(row);
    }
    const names = Object.fromEntries(metrics.map(m => [m.key,m.label+'（'+m.unit+'）']));
    if (samples.length > 2048) {
      await yieldBackground();
      if (this.aborted || superseded()) throw Error('操作已取消');
    }
    const statsByKey = await distributions(metrics.map(m=>({name:m.key,values:samples.map(s=>s[m.key])})));
    const resultStats: typeof statsByKey = {};
    for (const {key} of metrics) {
      const name = names[key];
      resultStats[Object.hasOwn(resultStats,name) ? name+' ['+key+']' : name] = statsByKey[key];
    }
    const spectra: (NonNullable<ReturnType<typeof spectral>> & {key:string;label:string})[] = [];
    const notes: string[] = [];
    const missingSpectra:string[] = [];
    const spectrumIssues: Record<string,string> = {};
    if (spectrumStream) for (const key of ['bodyError', 'travelError', 'bodyReference', 'bodyState']) {
      await yieldBackground();
      if (this.aborted || superseded()) throw Error('操作已取消');
      const points = contextSamples.filter(s => finite(s[key]) && finite(s.solveRelative));
      const continuous = unwrap(points.map(s => s[key] * Math.PI / 180), (points[0]?.[key] ?? 0) * Math.PI / 180).map(v => v! * 180 / Math.PI);
      const result = spectral(points.map(s => s.solveRelative), continuous, 5, 20, [start, end]);
      if (!result) {
        missingSpectra.push(key);
        spectrumIssues[key]=points.length<16 ? 'insufficientSamples' :
          points.some((p,i)=>i>0 && p.solveRelative<=points[i-1].solveRelative) ? 'nonIncreasingClock' :
          'gapOrWindow';
      } else if (!result.bandAvailable) spectrumIssues[key]=result.samplingHz<=40 ? 'lowSamplingRate' : 'shortFilterContext';
      if (result) { spectra.push({ key, label: ({ ...names, bodyReference: '车身参考（节点 0）', bodyState: '初始车身航向' } as any)[key], ...result }); }
    }
    if (streams.size>1 && !spectrumStream) notes.push('多来源汇总已保留，请选择单一物理控制流计算频谱。');
    else if (!spectra.length) notes.push('数据不足、时间重复/存在缺口或区间过长，未生成频谱；可缩小区间或检查多包重叠。');
    if (spectra.some(s => !s.bandAvailable)) notes.push('部分信号采样率不足或有效区间过短，不能计算完整 5–20 Hz 带内分量；不自动裁窄频段。');
    notes.push('统计按录包时间选取并保留原值。频谱按求解时间重采样并展开角度。带内分量采用四阶巴特沃思双向带通滤波、前后各 5 s 可用上下文及 27 点奇对称延拓。功率谱密度采用线性去趋势和汉宁窗快速傅里叶变换。发布误差可能包含显示滤波。');
    const correlate = (key: string) => { const a = spectra.find(s => s.key === 'bodyError'), b = spectra.find(s => s.key === key); return a?.bandAvailable && b?.bandAvailable && a.time.length === b.time.length && a.time.every((t: number, i: number) => Math.abs(t - b.time[i]) < 1e-6) ? correlation(a.band, b.band) : null; };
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
        time: row.time, control: row.seq, controlId:row.id, streamId:row.streamId, oldPlanning: previous.planningSeq, newPlanning: row.planningSeq,
        referenceDeltaDeg: angleChange(row.bodyReference, previous.bodyReference),
        stateDeltaDeg: angleChange(row.bodyState, previous.bodyState),
        publishedErrorDeltaDeg: finite(row.bodyError) && finite(previous.bodyError) ? row.bodyError - previous.bodyError : null,
      }];
    });
    return { analysisVersion, spectrumIssues, statsByKey, spectrumStreams, spectrumStream, missingSpectra, signalSources: {control:[...signalSources.control], chassis:[...signalSources.chassis]}, start, end, fileId, count: samples.length, contextCount: contextSamples.length, metrics, stats: resultStats, samples, referenceUpdates: updates, spectra, notes, bandCorrelations: { errorReference: correlate('bodyReference'), errorState: correlate('bodyState') } };
  }
}
