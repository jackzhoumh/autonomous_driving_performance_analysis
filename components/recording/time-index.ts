import type { MessageRef } from '../contracts/types';
import { lowerBound } from '../../base/util';

export function timeWindow<T>(sorted: T[], start: number, end: number | undefined, time: (value: T) => number) {
  const first = lowerBound(sorted, start, time);
  let lo = first, hi = sorted.length;
  if (end === undefined) return [first, hi] as const;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (time(sorted[mid]!) <= end) lo = mid + 1; else hi = mid;
  }
  return [first, lo] as const;
}

export function compareRecordingRefs(a: MessageRef, b: MessageRef): number {
  if (a.time !== b.time) return a.time < b.time ? -1 : 1;
  return a.file - b.file || a.chunk - b.chunk || a.entry - b.entry;
}

export class RecordingTimeIndex {
  readonly all: MessageRef[];
  readonly perFile: MessageRef[][];
  readonly channels: Set<string>[];
  constructor(refs: MessageRef[], fileCount: number, ordered = false) {
    this.all = ordered ? refs : [...refs].sort(compareRecordingRefs);
    this.perFile = Array.from({ length: fileCount }, () => []);
    this.channels = Array.from({ length: fileCount }, () => new Set());
    if (fileCount === 1) this.perFile[0] = this.all;
    for (const ref of this.all) {
      if (fileCount > 1) this.perFile[ref.file]!.push(ref);
      this.channels[ref.file]!.add(ref.channel);
    }
  }
}
