import {yieldBackground} from '../../../base/yield-task';
import {cilqrLabels, solverLabels, solverPath, totalPath} from './fields';
import {timingSummaries} from '../../recording/query-database';
import { message as uiMessage, type UiMessage } from '../../../base/i18n/i18n';
import { RecordingTimeIndex, timeWindow } from '../../recording/time-index';
import type { RecordedFile } from '../../recording/readers';
import type { AnalysisProfile, Channel, Message, MessageRef, TimingGroup, TimingSignal } from '../../contracts/types';
import { finite, get } from '../../../base/util';

export interface TimingPoint {
  ref?: string;
  seq?: string|number;
  raw?: number|string;
  begin?: number|string;
  end?: number|string;
  t: number;
  ms: number;
  minMs?: number;
  maxMs?: number;
  calls?: number;
}

interface TimingMetric {
  id: string;
  group: TimingGroup;
  component: string;
  label: string;
  topic: string;
  channel: string;
  path: string;
  file: number;
  report: boolean;
  sourceUnit?: TimingSignal['unit'];
}

export interface TimingSeries extends TimingMetric {
  count: number;
  calls: number;
  mean: number;
  p95?: number;
  max: number;
  latest: TimingPoint;
  points: TimingPoint[];
}

export interface TimingResult {
  start: number;
  end: number;
  components: string[];
  series: TimingSeries[];
  unreadable: number;
}

const componentLabels: Record<string, string> = {
  control: '控制', planning: '规划', prediction: '预测', perception: '感知', loc: '定位', localization: '定位',
  canbus: '底盘', chassis: '底盘', routing: '路由', monitor: '监控', dreamview: 'Dreamview',
  hmi: 'HMI', task_manager: '任务管理', mcloud: '云平台', relative_map: '相对地图', drivers: '传感器驱动',
};
const labelFor = (key: string) => Object.hasOwn(componentLabels, key) ? componentLabels[key] : undefined;
const unitToMs = { s: 1000, ms: 1, us: .001, ns: .000001 };
const maxUint64 = (1n << 64n) - 1n;

type SourceKind = 'control' | 'planning' | 'cilqr' | 'cilqrMetrics' | 'prediction' | 'records' | 'report' | 'total';
interface TimingSource {
  channel: Channel;
  component: string;
  kind?: SourceKind;
  custom: TimingSignal[];
}
type TimingFile = Pick<RecordedFile, 'channels' | 'fields' | 'message'> & Partial<Pick<RecordedFile, 'projectedMessage'>>;

const inputs: Record<SourceKind, string[]> = {
  control: ['latency_stats', solverPath],
  planning: ['latency_stats', 'debug.planning_data.open_space.time_latency'],
  cilqr: ['timing', 'budget.budget_used_ms'],
  cilqrMetrics: ['has_metrics', 'planning_time_ms', 'budget_used_ms'],
  prediction: ['header.module_name', 'start_timestamp', 'end_timestamp'],
  total: [totalPath],
  records: ['module_name', 'latency_records'],
  report: ['modules_latency'],
};
type TimingChannel = TimingSource & { paths: string[] };
const sourceCache = new WeakMap<AnalysisProfile, WeakMap<Set<string>, Map<string, TimingChannel>>>();

function timingChannels(file: TimingFile, profile: AnalysisProfile, observed: Set<string>) {
  let catalogs = sourceCache.get(profile);
  if (!catalogs) { catalogs = new WeakMap(); sourceCache.set(profile, catalogs); }
  let channels = catalogs.get(observed);
  if (!channels) {
    channels = new Map();
    for (const key of observed) {
      const channel = file.channels.get(key);
      if (!channel) continue;
      const source = sourceFor(file, key, channel, profile);
      const paths = source.kind || source.custom.length
        ? [...new Set(['header.sequence_num',...(source.kind ? inputs[source.kind] : []), ...source.custom.map(signal => signal.path)])]
        : [];
      Object.freeze(paths);
      channels.set(key, { ...source, paths });
    }
    catalogs.set(observed, channels);
  }
  return channels;
}

function componentName(channel: Channel) {
  const namespace = channel.type.replace(/^\./, '').split('.')[1];
  const parts = channel.topic.split('/').filter(Boolean);
  const prefix = parts[0] === 'century' ? parts[1] : parts[0];
  return labelFor(prefix) ?? labelFor(namespace) ?? namespace ?? prefix ?? channel.topic;
}

function reportedModule(name: string) {
  const normalized = name.replace(/^\/century\//, '');
  if (normalized === 'canbus/chassis') return '底盘';
  if (normalized === 'loc/pose') return '定位';
  return labelFor(normalized) ?? name;
}

function sourceFor(file: TimingFile, key: string, channel: Channel, profile: AnalysisProfile): TimingSource {
  const type = channel.type.replace(/^\./, '');
  const matches = (role: string) => profile.sources[role]?.topics.includes(channel.topic);
  const custom = (profile.timingSignals ?? []).filter(signal => signal.topic === channel.topic);
  const component = componentName(channel);
  if (type.endsWith('.LatencyRecordMap')) return { channel, component, kind: 'records', custom };
  if (type.endsWith('.LatencyReport')) return { channel, component, kind: 'report', custom };
  if (type.endsWith('.ControlCommand') || matches('control')) return { channel, component: '控制', kind: 'control', custom };
  if (type.endsWith('.ADCTrajectory') || matches('planning')) return { channel, component: '规划', kind: 'planning', custom };
  if (type.endsWith('.CilqrDebugInfo') || matches('cilqr')) return { channel, component: '规划', kind: 'cilqr', custom };
  if (type.endsWith('.CilqrMetrics')) return { channel, component: '规划', kind: 'cilqrMetrics', custom };
  if (type.endsWith('.PredictionObstacles')) return { channel, component: '预测', kind: 'prediction', custom };
  let kind: SourceKind | undefined;
  if (channel.encoding === 'protobuf') {
    try { if (file.fields(key).includes(totalPath)) kind = 'total'; }
    catch { /* This channel has no readable embedded schema. */ }
  }
  return { channel, component, kind, custom };
}

function duration(value: unknown) {
  if (typeof value !== 'number' && !(typeof value === 'string' && value.trim())) return;
  const n = Number(value);
  return finite(n) && n >= 0 ? n : undefined;
}

function uint64(value: unknown): bigint | undefined {
  if (typeof value === 'string' && /^\d{1,20}$/.test(value)) {
    const n = BigInt(value);
    return n <= maxUint64 ? n : undefined;
  }
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) return BigInt(value);
}

function array(value: unknown): Message[] {
  return Array.isArray(value) ? value : [];
}

type Add = (group: TimingGroup, component: string, label: string, path: string, value: unknown,
  aggregate?: Pick<TimingPoint, 'minMs' | 'maxMs' | 'calls' | 'begin' | 'end' | 'raw'>, sourceUnit?:TimingSignal['unit']) => void;

/** Keep component totals, internal stages and report windows as separate measurements. */
function collect(source: TimingSource, message: Message, add: Add) {
  const { kind, component } = source;
  if (kind === 'control' || kind === 'planning' || kind === 'total') {
    add('component', component, '组件总耗时', totalPath, get(message, totalPath));
  }
  if (kind === 'control') {
    const times = get(message, 'latency_stats.controller_time_ms');
    if (Array.isArray(times)) times.forEach((ms, i) =>
      add('control', component, '控制器调用 ' + (i + 1), `latency_stats.controller_time_ms[${i}]`, ms));
    const status = get(message, solverPath);
    if (status && status.attempted !== false) {
      for (const [key, label] of Object.entries(solverLabels)) add('control', component, label, solverPath + '.' + key, status[key]);
    }
  } else if (kind === 'planning') {
    add('planning', component, '初始化规划帧', 'latency_stats.init_frame_time_ms', get(message, 'latency_stats.init_frame_time_ms'));
    for (const task of array(get(message, 'latency_stats.task_stats'))) {
      if (typeof task?.name === 'string' && task.name.trim()) add('planning', component, task.name, 'latency_stats.task_stats[].time_ms', task.time_ms);
    }
    const openSpace = 'debug.planning_data.open_space.time_latency';
    add('planning', component, '开放空间轨迹计算', openSpace, get(message, openSpace));
  } else if (kind === 'cilqr') {
    const timing = message.timing;
    if (timing && typeof timing === 'object') {
      for (const [key, ms] of Object.entries(timing)) {
        if (key.endsWith('_ms')) add('planning', component, cilqrLabels[key] ?? 'CILQR · ' + key, 'timing.' + key, ms);
      }
    }
    add('planning', component, 'CILQR 预算已用耗时（调试）', 'budget.budget_used_ms', get(message, 'budget.budget_used_ms'));
  } else if (kind === 'cilqrMetrics' && message.has_metrics !== false) {
    add('planning', component, 'CILQR 规划耗时（指标）', 'planning_time_ms', message.planning_time_ms);
    add('planning', component, 'CILQR 预算已用耗时（指标）', 'budget_used_ms', message.budget_used_ms);
  } else if (kind === 'prediction') {
    // Simulation producers can reuse this schema for a trajectory's time interval.
    const producer = get(message, 'header.module_name');
    if (typeof producer === 'string' && producer.toLowerCase().split('/').at(-1) === 'prediction' &&
      finite(message.start_timestamp) && finite(message.end_timestamp)) {
      add('component', component, '组件总耗时', 'end_timestamp − start_timestamp', (message.end_timestamp - message.start_timestamp) * 1000, {begin:message.start_timestamp,end:message.end_timestamp,raw:message.end_timestamp-message.start_timestamp}, 's');
    }
  } else if (kind === 'records') {
    if (typeof message.module_name === 'string' && message.module_name.trim()) {
      for (const record of array(message.latency_records)) {
        const begin = uint64(record?.begin_time), end = uint64(record?.end_time);
        if (begin !== undefined && end !== undefined && end >= begin) {
          add('component', reportedModule(message.module_name), '组件计时', 'latency_records[].end_time − begin_time', Number(end - begin) * unitToMs.ns, {begin:begin.toString(),end:end.toString(),raw:(end-begin).toString()}, 'ns');
        }
      }
    }
  } else if (kind === 'report') {
    for (const item of array(get(message, 'modules_latency.latency_track'))) {
      if (typeof item?.latency_name !== 'string' || !item.latency_name.trim()) continue;
      const stat = item.latency_stat, calls = stat?.sample_size;
      const low = uint64(stat?.min_duration), high = uint64(stat?.max_duration), avg = uint64(stat?.aver_duration);
      if (!Number.isSafeInteger(calls) || calls <= 0 || low === undefined || high === undefined || avg === undefined || avg < low || avg > high) continue;
      add('component', reportedModule(item.latency_name), '组件耗时报告', 'modules_latency.latency_track[].latency_stat', Number(avg) * unitToMs.ns,
        { raw:avg.toString(),minMs: Number(low) * unitToMs.ns, maxMs: Number(high) * unitToMs.ns, calls }, 'ns');
    }
  }

  for (const signal of source.custom) {
    const value = duration(get(message, signal.path));
    if (value !== undefined) add(signal.group, signal.component, signal.label, signal.path, value * unitToMs[signal.unit], {raw:value}, signal.unit);
  }
}

interface TimingField { group:TimingGroup; component:string; label:string; path:string }
interface IndexedTiming { seq?:number|string; fields:TimingField[]; values:number[] }

/** Retain only scalar, built-in measurements while their recording block is already decoded.
 * Reports, custom bindings and exhausted budgets use the normal per-message projection.
 */
export class TimingIndex {
  private readonly plans = new WeakMap<Channel,TimingChannel|null>();
  private readonly rows = new WeakMap<MessageRef, IndexedTiming>();
  private readonly fields = new Map<string,TimingField>();
  private remaining:number;

  constructor(private readonly profile: AnalysisProfile) {
    this.remaining = Math.min(24,profile.defaults.cacheMiB / 8)*1024**2;
  }

  /** Shares the scan projection. A miss always lets the caller use its required index fields. */
  capture(file:TimingFile & Pick<RecordedFile,'project'>, ref:MessageRef, channel:Channel,
      bytes:Uint8Array, indexPaths:readonly string[]=[]):Message|undefined {
    if (this.remaining<=0) return;
    let source=this.plans.get(channel);
    if (source===undefined) {
      // Match exactly the built-in sources for which collect only emits scalar durations.
      const roles=['control','planning','cilqr','cilqrMetrics','prediction'];
      const relevant=roles.some(role=>this.profile.sources[role]?.topics.includes(channel.topic)) ||
        /\.(ControlCommand|ADCTrajectory|CilqrDebugInfo|CilqrMetrics|PredictionObstacles)$/.test(channel.type);
      source=null;
      if (relevant) {
        const match=sourceFor(file,ref.channel,channel,this.profile);
        if (match.kind && roles.includes(match.kind) && !match.custom.length) {
          const paths=[...new Set([...indexPaths,'header.sequence_num',...inputs[match.kind]])];
          Object.freeze(paths);
          source={...match,paths};
        }
      }
      this.plans.set(channel,source);
    }
    if (!source) return;
    try {
      const message=file.project(ref.channel,bytes,source.paths);
      const fields:TimingField[]=[], values:number[]=[];
      let supported=true;
      collect(source,message,(group,component,label,path,raw,aggregate,unit)=>{
        if (aggregate || (unit && unit!=='ms') || this.remaining<=0) {supported=false; return;}
        const value=duration(raw);
        if (value===undefined || !supported) return;
        let field=this.fields.get(path);
        if (!field || field.label!==label || field.component!==component || field.group!==group) {
          field={group,component,label,path};
          this.fields.set(path,field);
          this.remaining-=128+2*(label.length+path.length);
        }
        fields.push(field); values.push(value);
      });
      if (!supported) return message;
      const seq=message.header?.sequence_num;
      this.remaining-=208+fields.length*40+(typeof seq==='string'?seq.length*2:0);
      if(this.remaining>=0)this.rows.set(ref,{seq,fields,values});
      return message;
    } catch {
      // A bad optional timing projection must not drop a frame from the timeline.
      // The live query will report the original error in its unreadable count.
    }
  }
  get(ref:MessageRef,source:TimingChannel) {
    const plan = this.plans.get(source.channel);
    return plan && plan.kind===source.kind && !source.custom.length ? this.rows.get(ref) : undefined;
  }
}

const plotLimit = 1400;
function plotPoints(points: TimingPoint[]): TimingPoint[] {
  if (points.length <= plotLimit) return points;
  const result = [points[0]], buckets = (plotLimit - 2) / 2, size = points.length - 2;
  for (let i = 0; i < buckets; i++) {
    const start = 1 + Math.floor(size * i / buckets), stop = 1 + Math.floor(size * (i + 1) / buckets);
    let min = start, max = start;
    for (let j = start + 1; j < stop; j++) {
      if (points[j].ms < points[min].ms) min = j;
      if (points[j].ms > points[max].ms) max = j;
    }
    result.push(points[Math.min(min, max)]);
    if (min !== max) result.push(points[Math.max(min, max)]);
  }
  result.push(points.at(-1)!);
  return result;
}

function summarize(row: TimingMetric & { points: TimingPoint[] }, stats:Record<string,number>): TimingSeries {
  const points = row.points.sort((a,b)=>a.t-b.t);
  const {calls,mean,max,p95} = stats;
  return {...row, latest:points.at(-1)!, count:points.length, points:plotPoints(points),
    calls:calls!, mean:mean!, max:max!, ...(row.report ? {} : {p95})};
}

export async function readTiming(files: TimingFile[], refs: MessageRef[], profile: AnalysisProfile, origin: bigint,
  start: number, end: number | undefined, fileId: number | undefined,
  progress: (copy: UiMessage, fraction: number) => void, cancelled: () => boolean,
  index = new RecordingTimeIndex(refs, files.length), retain?:(id:string, points:TimingPoint[])=>void, timings?:TimingIndex): Promise<TimingResult> {
  if (!finite(start) || start < 0 || (end !== undefined && (!finite(end) || end < start))) throw Error('耗时查询时间范围无效');
  const components = new Set<string>();
  const channels = files.map((file, i) => {
    if (fileId !== undefined && fileId !== i) return;
    const sources = timingChannels(file, profile, index.channels[i]!);
    for (const source of sources.values()) {
      if (source.kind !== 'records' && source.kind !== 'report') components.add(source.component);
    }
    return sources;
  });
  const ordered = fileId === undefined ? index.all : index.perFile[fileId] ?? [];
  const relative = (ref: MessageRef) => Number(ref.time - origin) / 1e9;
  const [first, stop] = timeWindow(ordered, start, end, relative);
  const last = ordered.length ? Math.max(start, relative(ordered.at(-1)!)) : start;
  const metrics = new Map<string, TimingMetric & { points: TimingPoint[] }>();
  // Most consecutive samples reuse exactly the same series. Scope the cache to this channel/query.
  const lookup = new Map<TimingChannel, Map<string, TimingMetric & {points:TimingPoint[]}>>();
  let unreadable = 0, nextYield = 0;
  for (let i = first; i < stop; i++) {
    const ref = ordered[i]!, source = channels[ref.file]?.get(ref.channel);
    if ((i - first) % 32 === 0 && performance.now() >= nextYield) {
      progress(uiMessage('正在读取耗时消息 {0} / {1}', i - first, stop - first), (i - first) / (stop - first));
      await yieldBackground();
      nextYield = performance.now() + 10;
    }
    if (cancelled()) throw Error('耗时查询已取消');
    if (!source?.paths.length) continue;
    const t = relative(ref), file = files[ref.file]!;
    try {
      const indexed=timings?.get(ref,source);
      if (indexed && !indexed.fields.length) continue;
      const message = indexed ? undefined :
        file.projectedMessage ? await file.projectedMessage(ref, source.paths) : await file.message(ref);
      const seq=indexed ? indexed.seq : message?.header?.sequence_num;
      let series = lookup.get(source);
      if (!series) { series = new Map(); lookup.set(source,series); }
      const emitted = source.custom.length ? new Set<string>() : undefined;
      const emit:Add = (group, component, label, path, value, aggregate, sourceUnit='ms') => {
        const ms = duration(value);
        if (ms === undefined) return;
        const topic = source.channel.topic;
        if (emitted && !path.includes('[]')) {
          const key = JSON.stringify([path, group, component, label, sourceUnit]);
          if (emitted.has(key)) return;
          emitted.add(key);
        }
        let row = series.get(path);
        if (!row || row.sourceUnit !== sourceUnit || row.group !== group || row.component !== component || row.label !== label || row.report !== !!aggregate?.calls) {
          const id = JSON.stringify([ref.file, ref.channel, topic, group, component, label, path, sourceUnit, !!aggregate?.calls]);
          row = metrics.get(id);
          if (!row) {
            row = { id, group, component, label, path, topic, channel:ref.channel, file: ref.file, report: !!aggregate?.calls, sourceUnit, points: [] };
            metrics.set(id, row);
          }
          series.set(path,row);
        }
        row.points.push({t,ms,ref:ref.id,seq,...aggregate});
        if (group === 'component') components.add(component);
      };
      if (indexed) {
        for(let j=0;j<indexed.fields.length;++j) {
          const {group,component,label,path}=indexed.fields[j]!;
          emit(group,component,label,path,indexed.values[j]);
        }
      } else collect(source,message!,emit);
    } catch { unreadable++; }
  }
  if (cancelled()) throw Error('耗时查询已取消');
  const rows = [...metrics.values()];
  const summaries = await timingSummaries(rows);
  const series = rows.map((row,i)=>summarize(row,summaries[i]!)).sort((a, b) => a.component.localeCompare(b.component, 'zh-CN') ||
    a.topic.localeCompare(b.topic) || a.file - b.file);
  for (const row of rows) if (row.points.length>plotLimit) retain?.(row.id,row.points);
  return { start, end: end ?? last, components: [...components].sort((a, b) => a.localeCompare(b, 'zh-CN')), series, unreadable };
}
