import type { CycleSnapshot, TrajectoryKind } from '../../contracts/types';
import { finite, lowerBound } from '../../../base/util';

type Preview = Pick<CycleSnapshot, TrajectoryKind | 'horizon' | 'trajectorySources'>;
type Position = { x: number; y: number };
type Node = Position & { t: number };
type Track = { runs: Node[][]; start: number; end: number };
export interface PositionComparison {
  duration?: number;
  count: number;
  rms?: number;
  maximum?: number;
  issue?: string;
}
type Measured = PositionComparison & { duration: number };

function track(cycle: Preview, kind: TrajectoryKind, offset: number, fullPlanning: boolean): Track | string {
  const source = cycle.trajectorySources[kind], points = cycle[kind];
  if (!finite(source.timeBase)) return '缺少可确认的轨迹绝对时间基准。';
  if (!points.length) return source.note;
  const runs: Node[][] = [], support = source.coordinateSupport;
  let run: Node[] | undefined;
  let previous = -Infinity, interval = 0;
  for (const point of points) {
    if (!finite(point.t) || point.t <= previous) return '轨迹节点时间缺失或非递增。';
    previous = point.t;
    if (!finite(point.x) || !finite(point.y)) { run = undefined; continue; }
    if (support) {
      while (interval < support.length && point.t > support[interval]![1]) { interval++; run = undefined; }
      if (interval === support.length || point.t < support[interval]![0]) { run = undefined; continue; }
    }
    if (!run) { run = []; runs.push(run); }
    run.push({ t: offset + point.t, x: point.x, y: point.y });
  }
  if (!runs.length) return '缺少有效平面坐标。';
  const clip = kind === 'planning' && !fullPlanning;
  return { runs, start: clip ? offset : -Infinity, end: clip ? offset + cycle.horizon : Infinity };
}

const nodeTime = (point: Node) => point.t;
function at(nodes: Node[], time: number): Position {
  const i = lowerBound(nodes, time, nodeTime), right = nodes[i];
  if (!right) return nodes[nodes.length - 1]!;
  if (i === 0 || right.t === time) return right;
  const left = nodes[i - 1]!, f = (time - left.t) / (right.t - left.t);
  return { x: left.x + (right.x - left.x) * f, y: left.y + (right.y - left.y) * f };
}

/** Both polylines are affine between consecutive knots in their union. */
function accumulate(a: Node[], b: Node[], start: number, end: number, total: Measured): number {
  const times = new Set([start, end]);
  for (const nodes of [a, b]) {
    for (let i = lowerBound(nodes, start, nodeTime); i < nodes.length && nodes[i]!.t < end; i++) times.add(nodes[i]!.t);
  }
  let integral = 0, previous: Node | undefined;
  for (const time of [...times].sort((x, y) => x - y)) {
    // Equivalent source knots may differ by a few floating-point ulps after rebasing.
    const tolerance = 8 * Number.EPSILON * Math.max(1, Math.abs(time));
    if (previous && time !== end && (time - previous.t <= tolerance || end - time <= tolerance)) continue;
    const p = at(a, time), q = at(b, time);
    const x = q.x - p.x, y = q.y - p.y;
    total.count++;
    total.maximum = Math.max(total.maximum ?? 0, Math.hypot(x, y));
    if (previous) {
      const dt = time - previous.t;
      // Simpson's formula integrates the squared linear displacement exactly.
      integral += dt / 6 * (previous.x ** 2 + previous.y ** 2 + (previous.x + x) ** 2 + (previous.y + y) ** 2 + x ** 2 + y ** 2);
    }
    previous = { t: time, x, y };
  }
  total.duration += end - start;
  return integral;
}

export function comparePositions(primary: Preview, overlay: Preview, kind: TrajectoryKind, fullPlanning: boolean): PositionComparison {
  const total: Measured = { duration: 0, count: 0 };
  const primaryBase = primary.trajectorySources[kind].timeBase, overlayBase = overlay.trajectorySources[kind].timeBase;
  // Subtract epoch-sized clocks before adding the subsecond node offsets.
  const a = track(primary, kind, 0, fullPlanning);
  if (typeof a === 'string') return { count: 0, issue: a };
  const b = track(overlay, kind, finite(primaryBase) && finite(overlayBase) ? overlayBase - primaryBase : 0, fullPlanning);
  if (typeof b === 'string') return { count: 0, issue: b };
  let i = 0, j = 0, integral = 0;
  while (i < a.runs.length && j < b.runs.length) {
    const left = a.runs[i]!, right = b.runs[j]!;
    const leftEnd = left.at(-1)!.t, rightEnd = right.at(-1)!.t;
    const start = Math.max(left[0]!.t, right[0]!.t, a.start, b.start);
    const end = Math.min(leftEnd, rightEnd, a.end, b.end);
    if (start <= end) integral += accumulate(left, right, start, end, total);
    if (leftEnd <= rightEnd) i++;
    if (rightEnd <= leftEnd) j++;
  }
  if (total.duration > 0) total.rms = Math.sqrt(integral / total.duration);
  else if (!total.count) total.issue = '没有共同的有效轨迹时段。';
  return total;
}
