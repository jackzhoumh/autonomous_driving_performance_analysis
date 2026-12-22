import type {CycleMeta, TimelineFrame} from '../../components/contracts/types';

export function nearestFrameIndex(frames: readonly TimelineFrame[], targetNs: bigint) {
  let left = 0, right = frames.length;
  while (left < right) {
    const mid = (left + right) >>> 1;
    if (BigInt(frames[mid]!.logNs) < targetNs) left = mid + 1;
    else right = mid;
  }
  if (!left) return 0;
  if (left === frames.length) return left - 1;
  return 2n * targetNs <= BigInt(frames[left - 1]!.logNs) + BigInt(frames[left]!.logNs) ? left - 1 : left;
}

/** The control candidates belong to the cursor's file and are in physical recording order. */
export function controlAtCursor(cycles: readonly CycleMeta[], cursor: TimelineFrame, maxAge: number) {
  const time = BigInt(cursor.logNs);
  let left = 0, right = cycles.length;
  while (left < right) {
    const mid = (left + right) >>> 1;
    if (BigInt(cycles[mid]!.logNs) <= time) left = mid + 1;
    else right = mid;
  }
  const candidate = cycles[left - 1];
  if (candidate?.file === cursor.file && Number(time - BigInt(candidate.logNs)) / 1e9 <= maxAge) return candidate;
}
