import type { Association, IndexedMessage, Message } from '../../contracts/types';
import { costSumMismatch, finite, get } from '../../../base/util';
import { timeWindow } from '../../recording/time-index';

export const costTerms = {
  tracking: '横向跟踪', heading: '航向', speed: '速度', terminal: '终端',
  accel: '加速度', jerk: '加加速度', curvature: '曲率', curvature_rate: '曲率变化率',
  control_increment: '控制增量', obstacle: '障碍物', behavior: '行为',
  soft_constraints: '软约束', corridor: '走廊',
} as const;
export type CostTerm = keyof typeof costTerms;
export const costKeys = Object.keys(costTerms) as CostTerm[];
export type CostStatus = '初始解' | '已接受候选' | '线搜索未接受候选' | '反向求解失败' | '状态未记录';
export interface CostRow {
  conflict?: CostRow[];
  total?: number;
  deltas?: Partial<Record<CostTerm | 'total',number>>;
  parts: Partial<Record<CostTerm, number>>;
  status: CostStatus;
}
export interface CostFrame {
  match: '规划帧序号匹配' | '规划起点核对通过' | '按时间关联' | '未找到消费的规划帧' | '未找到同帧调试数据' | '同帧候选不唯一' | '规划起点不一致';
  planningSeq?: string | number;
  optimizerSeq?: string | number;
  attempts?: number;
  lowerBound?: number;
  final?: number;
  rows: Record<number, CostRow>;
}

function value(raw: unknown) { return finite(raw) ? raw : undefined; }
function count(raw: unknown) { return finite(raw) && Number.isSafeInteger(raw) && raw >= 0 ? raw : undefined; }

function readRow(total: unknown, breakdown: Message | undefined, status: CostStatus): CostRow {
  const parts: CostRow['parts'] = {};
  for (const key of costKeys) {
    const amount = value(breakdown?.[key === 'jerk' ? 'control' : key]);
    if (amount !== undefined) parts[key] = amount;
  }
  return { total: value(total) ?? value(breakdown?.total), parts, status };
}

function outcome(record: Message): CostStatus {
  if (record.backward_pass_success === false) return '反向求解失败';
  if (finite(record.accepted_step) && record.accepted_step > 0) return '已接受候选';
  if (record.backward_pass_success === true && record.accepted_step === 0) return '线搜索未接受候选';
  return '状态未记录';
}

export function recordedCosts(frame: CostFrame, debug?: Message, metrics?: Message): CostFrame {
  const cost = debug?.cost;
  if (cost && (finite(cost.initial_cost) || cost.initial_breakdown)) {
    frame.rows[0] = readRow(cost.initial_cost, cost.initial_breakdown, '初始解');
  }
  frame.final = value(cost?.final_cost);
  frame.attempts = count(debug?.optimization?.iteration_count)
    ?? (metrics?.has_metrics === true ? count(metrics.iteration_count) : undefined);
  for (const row of debug?.iterations ?? []) {
    const id = count(row.index);
    if (id === undefined || id === 0) continue;
    frame.lowerBound = Math.max(frame.lowerBound ?? 0, id);
    const next = readRow(row.cost, row.retained_breakdown, outcome(row));
    const previous = frame.rows[id];
    if (!previous) frame.rows[id] = next;
    else {
      const evidence = previous.conflict ?? [previous];
      if (!evidence.some(item => item.status === next.status && item.total === next.total &&
          costKeys.every(key => item.parts[key] === next.parts[key]))) {
        frame.rows[id] = {status: '状态未记录', parts: {}, conflict: [...evidence, next]};
      }
    }
  }
  // A sparse recording proves at least its largest index was attempted.
  if ((frame.attempts ?? Infinity) < (frame.lowerBound ?? 0)) frame.attempts = undefined;
  return frame;
}

export function selectableCostIterations(frame: CostFrame): number[] {
  const attempted = frame.attempts;
  const recorded = Object.keys(frame.rows).map(Number).sort((a, b) => a - b);
  if (attempted === undefined) return recorded;
  // A malformed scalar count can be billions. Keep every recorded index and
  // the reported last attempt without allocating a menu full of missing rows.
  if (attempted - recorded.length > 10_000) {
    if (recorded.at(-1) !== attempted) recorded.push(attempted);
    return recorded;
  }
  const indices = Array.from({ length: attempted }, (_, i) => i + 1);
  if (frame.rows[0]) indices.unshift(0);
  return indices;
}

export function inconsistentCost(row?: CostRow) {
  return row !== undefined && costSumMismatch(row.total, costKeys.map(key => row.parts[key]));
}

export { costDelta } from '../../../base/util';

type Source = 'cilqr' | 'cilqrMetrics';
const stamp = (ref: IndexedMessage) => ref.stamp ?? Number(ref.time) / 1e9;

/** Built on first use. A control timestamp does not delimit an optimizer frame. */
export class CilqrCostIndex {
  private readonly streams = new Map<string, IndexedMessage[]>();
  constructor(roles: Map<string, IndexedMessage[]>) {
    for (const role of ['cilqr', 'cilqrMetrics']) {
      for (const ref of roles.get(role) ?? []) {
        const key = role + ':' + ref.file;
        let stream = this.streams.get(key);
        if (!stream) this.streams.set(key, stream = []);
        stream.push(ref);
      }
    }
    for (const stream of this.streams.values()) stream.sort((a, b) => stamp(a) - stamp(b));
  }

  async read(planning: Association | undefined, previous: IndexedMessage | undefined, maxAge: number,
    bySequence: Map<string, IndexedMessage[]>, decode: (ref: IndexedMessage) => Promise<Message>,
    x0Path: string): Promise<CostFrame> {
    if (planning?.mode !== 'consumed' || !planning.data || planning.fileIndex === undefined || !planning.logNs) {
      return { match: '未找到消费的规划帧', rows: {} };
    }
    const end = planning.headerTimeSec ?? Number(planning.logNs) / 1e9;
    const start = Math.max(end - maxAge, previous ? stamp(previous) : -Infinity);
    const key = get(planning.data, 'debug.cilqr_data.optimizer_frame_sequence_num');
    const candidates = (role: Source, sequence = key): IndexedMessage[] => {
      if (sequence !== undefined) return (bySequence.get(role + ':' + sequence) ?? []).filter(r => r.file === planning.fileIndex);
      const stream = this.streams.get(role + ':' + planning.fileIndex) ?? [];
      const [a, b] = timeWindow(stream, start, end, stamp);
      return stream.slice(a, b).filter(r => !previous || stamp(r) > stamp(previous));
    };
    const frame: CostFrame = { planningSeq: planning.sequence, optimizerSeq: key, match: '未找到同帧调试数据', rows: {} };
    const debugRefs = candidates('cilqr');
    if (debugRefs.length > 1) return { ...frame, match: '同帧候选不唯一' };
    const ref = debugRefs[0];
    const debug = ref ? await decode(ref) : undefined;
    if (debug) {
      frame.optimizerSeq = ref.seq ?? key;
      frame.match = key !== undefined ? '规划帧序号匹配' : '按时间关联';
      if (key === undefined) {
        const x0 = get(planning.data, x0Path);
        const point = debug.output?.optimized_trajectory?.[0];
        const axes = ['x', 'y', 'theta', 'v', 'a', 'kappa'];
        const shared = axes.filter(k => finite(x0?.[k]) && finite(point?.[k]));
        if (shared.some(k => x0[k] !== point[k])) return { ...frame, match: '规划起点不一致' };
        if (shared.length === axes.length) frame.match = '规划起点核对通过';
      }
      if (count(debug.optimization?.iteration_count) !== undefined) return recordedCosts(frame, debug);
    }
    const metricRefs = candidates('cilqrMetrics', frame.optimizerSeq);
    if (metricRefs.length > 1 && !debug) return { ...frame, match: '同帧候选不唯一' };
    const metrics = metricRefs.length === 1 ? await decode(metricRefs[0]!) : undefined;
    if (!debug && metrics?.has_metrics === true) {
      frame.optimizerSeq = metricRefs[0]!.seq;
      frame.match = key !== undefined ? '规划帧序号匹配' : '按时间关联';
    }
    return recordedCosts(frame, debug, metrics);
  }
}
