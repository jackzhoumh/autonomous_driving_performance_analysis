import type { AebLevel, IndexedMessage, MessageRef, TimelineEndpoint, TimelineMoment, TimelineSource } from '../contracts/types';
import { comparableStateCycles } from './continuity';

export function recordedReplan(value: unknown): boolean | undefined {
  return typeof value === 'boolean' ? value : undefined;
}

export function recordedAebLevel(value: unknown): AebLevel | undefined {
  switch (value) {
    case 'WARNING_LEVEL_LOW': case 'LOW': case 1: return 'LOW';
    case 'WARNING_LEVEL_MEDIUM': case 'MEDIUM': case 2: return 'MEDIUM';
    case 'WARNING_LEVEL_HIGH': case 'HIGH': case 3: return 'HIGH';
    default: return undefined;
  }
}

function sourceOrder(a: MessageRef, b: MessageRef) {
  return a.time < b.time ? -1 : a.time > b.time ? 1 : a.file - b.file || a.chunk - b.chunk || a.entry - b.entry;
}

/** Segment in physical stream order so an unreadable frame or a clock rollback breaks the run. */
export function timelineRuns(source: TimelineSource, frames: IndexedMessage[], records: MessageRef[]) {
  const flagged = new Map(frames.filter(f => source === 'planning' ? f.planningReplan === true : !!f.aebLevel).map(f => [f.id, f]));
  const moments = new Map<string, TimelineMoment>(), endpoints: TimelineEndpoint[] = [];
  if (!flagged.size) return { moments, endpoints };

  const runs: IndexedMessage[][] = [], active = new Map<string, IndexedMessage[]>();
  for (const ref of records) {
    const stream = ref.file + ':' + ref.channel, frame = flagged.get(ref.id);
    if (!frame) {
      active.delete(stream);
      continue;
    }
    let run = active.get(stream);
    const last = run?.at(-1);
    if (!last || !comparableStateCycles({ file: last.file, seq: last.seq, logNs: String(last.time) },
      { file: frame.file, seq: frame.seq, logNs: String(frame.time) })) {
      run = [];
      runs.push(run);
      active.set(stream, run);
    }
    run!.push(frame);
  }

  runs.sort((a, b) => sourceOrder(a[0]!, b[0]!));
  runs.forEach((run, index) => {
    const segment = index + 1;
    run.forEach((frame, i) => {
      const position = run.length === 1 ? 'single' : i === 0 ? 'start' : i === run.length - 1 ? 'end' : 'middle';
      const moment: TimelineMoment = { messageId: frame.id, segment, position, level: frame.aebLevel };
      const previous = run[i - 1]?.aebLevel;
      if (source === 'aeb' && previous && previous !== frame.aebLevel) moment.previousLevel = previous;
      moments.set(frame.id, moment);
    });
  });
  // The list stays in source time order even when segments from different files overlap.
  for (const frame of frames) {
    const moment = moments.get(frame.id);
    if (!moment || (moment.position === 'middle' && !moment.previousLevel)) continue;
    const { position, ...details } = moment;
    endpoints.push({ kind: position, ...details, file: frame.file, seq: frame.seq, logNs: String(frame.time) });
  }
  return { moments, endpoints };
}
