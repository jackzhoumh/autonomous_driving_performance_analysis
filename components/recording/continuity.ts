import type {StateSample} from '../contracts/types';

export function comparableStateCycles(previous: StateSample, current: StateSample): boolean {
  if (previous.file !== current.file || BigInt(previous.logNs) >= BigInt(current.logNs)) return false;
  const from = String(previous.seq ?? ''), to = String(current.seq ?? '');
  return !/^\d+$/.test(from) || !/^\d+$/.test(to) || BigInt(to) === BigInt(from) + 1n;
}
