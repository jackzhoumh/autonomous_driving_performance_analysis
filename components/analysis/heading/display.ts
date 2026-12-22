import {finite, num, wrap} from '../../../base/util';
import type {Binding, HeadingBasis, HeadingDirection, Message, NativeFrame, NodeEvidence, Quality, Series} from '../../contracts/types';

export type HeadingFrame = 'map' | 'ego';
export const degrees = 180 / Math.PI;

export function gearDirection(gear: unknown): HeadingDirection | undefined {
  if (gear === 'GEAR_REVERSE' || gear === 1) return 'reverse';
  if (gear === 'GEAR_DRIVE' || gear === 'GEAR_LOW' || gear === 3 || gear === 4) return 'forward';
}

/** A positive planning speed can be a magnitude. Only pass signed control speeds here. */
export function controlDirection(gear: HeadingDirection | undefined, speed?: number): HeadingDirection | undefined {
  if (!finite(speed) || Math.abs(speed) <= 1e-6) return gear;
  const motion = speed < 0 ? 'reverse' : 'forward';
  return gear && gear !== motion ? undefined : motion;
}

export interface HeadingNode extends NodeEvidence { value: number | null; }

export function recordedHeading(row: Message | undefined, binding: Binding, origin: number | undefined,
  rawPath: string, basis: HeadingBasis, direction?: HeadingDirection): HeadingNode {
  const rawHeading = num(row, binding);
  const offset = binding.frame === 'ego' ? origin : 0;
  const value = finite(rawHeading) && finite(offset) ? rawHeading + offset : null;
  return {value, basis, direction, quality: finite(value) ? 'recorded' : 'unavailable',
    source: rawPath, rawHeading, rawPath: finite(rawHeading) ? rawPath : undefined,
    rawFrame: finite(rawHeading) ? binding.frame : undefined};
}

/** Input angles share map axes; the basis identifies which end points forward in reverse. */
export function projectHeading(value: number | null | undefined, basis: HeadingBasis,
  direction: HeadingDirection | undefined, frame: HeadingFrame, origin?: number): number | null {
  if (!finite(value)) return null;
  if (frame === 'map' && basis === 'planning') return value;
  if (frame === 'ego' && !finite(origin)) return null;
  if (frame === 'ego' && basis === 'vehicle') return wrap(value - origin!);
  if (!direction) return null;
  const offset = direction === 'reverse' ? Math.PI : 0;
  return frame === 'map' ? wrap(value - offset) : wrap(value + offset - origin!);
}

/** Keep the recorded branch of each segment's first map angle. */
export function continuousDegrees(values: (number | null)[], starts?: readonly boolean[]): (number | null)[] {
  let previous: number | undefined;
  return values.map((value, i) => {
    if (!finite(value)) { previous = undefined; return null; }
    if (!finite(previous) || starts?.[i]) previous = value;
    else previous += wrap(value - previous);
    return previous * degrees;
  });
}

export function displayNodes(series: Series, frame: HeadingFrame, origin?: number, tangents?: Map<number, number>) {
  const nodes = series.t.map((time, i): HeadingNode => {
    const evidence = series.evidence![i]!;
    const value = series.values[i];
    const projected = projectHeading(value, evidence.basis!, evidence.direction, frame, origin);
    if (finite(projected)) return {...evidence, value: projected};

    const tangent = series.allowXY ? tangents?.get(time) : undefined;
    const estimate = projectHeading(tangent, 'planning', evidence.direction, frame, origin);
    if (finite(estimate)) {
      return {value: estimate, basis: 'planning', direction: evidence.direction,
        quality: 'estimated', source: '优化 XY 时序切线估算'};
    }
    const source = finite(value) || finite(tangent) ? '缺少可靠的行进方向或坐标原点' : evidence.source;
    return {...evidence, value: null, quality: 'unavailable', source};
  });
  const angles = continuousDegrees(nodes.map(n => n.value), nodes.map(n => !!n.breakBefore));
  return nodes.map((n, i) => ({...n, degrees: angles[i]}));
}

export interface RangeHeadingRow {
  id: string; fileIndex: number; channel?: string; time: number; bodyReference: number | null; bodyState: number | null;
  rawBody: number | null; stateDirection: HeadingDirection | null; referenceDirection: HeadingDirection | null;
}

export function rangeHeadingSeries(samples: RangeHeadingRow[], key: 'bodyReference' | 'bodyState' | 'rawBody',
  rawFrame: NativeFrame, frame: HeadingFrame, origin?: number) {
  const direction = (r: RangeHeadingRow) => key === 'bodyReference' ? r.referenceDirection : r.stateDirection;
  const starts = samples.map((r, i) => i > 0 && (r.fileIndex !== samples[i-1].fileIndex || r.channel !== samples[i-1].channel
    || (frame === 'map' && direction(r) !== direction(samples[i-1]))));
  const projected = samples.map(r => {
    let value = r[key];
    if (!finite(value)) return null;
    if (key === 'rawBody' && rawFrame === 'ego') {
      if (!finite(r.bodyState)) return null;
      value += r.bodyState;
    }
    return projectHeading(value / degrees, 'vehicle', direction(r) ?? undefined, frame, origin);
  });
  return {starts, values: continuousDegrees(projected, starts)};
}

export function headingAxis(frame: HeadingFrame, bodyOnly = false) {
  if (bodyOnly) return frame === 'ego' ? '车身航向（°，自车坐标，车头为正）' : '车身航向（°，地图坐标，规划发布方向）';
  return frame === 'ego' ? '航向角（°，自车坐标，车头为正）' : '航向角（°，地图坐标，规划发布方向）';
}

export function headingEvidence(nodes: HeadingNode[]): Quality {
  if (nodes.some(n => finite(n.value) && n.quality === 'reconstructed')) return 'reconstructed';
  return nodes.some(n => finite(n.value)) ? 'recorded' : 'unavailable';
}
