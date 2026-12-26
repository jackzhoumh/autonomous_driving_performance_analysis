import type {MascotConfig} from './types';

export const DEFAULT_MINUTES = 60;
export const MAX_MINUTES = 48 * 60;
export type RotationMode = 'sequence' | 'random';
export interface RotationConfig {
  enabled: boolean;
  mode: RotationMode;
  scope: 'all' | 'custom';
  order: string[];
}

export const DEFAULT_ROTATION: RotationConfig = {enabled: false, mode: 'sequence', scope: 'all', order: []};

/** A local playback checkpoint, separate from the user's selected model and editable settings. */
export interface Playback {
  id: string;
  selectedId: string;
  startedAt: number;
  deadline: number;
  mode: RotationMode;
  members: string[];
  remaining: string[];
}

export const EMPTY_PLAYBACK: Playback = {
  id: '', selectedId: '', startedAt: 0, deadline: 0, mode: 'sequence', members: [], remaining: [],
};

export interface PlaybackStatus {
  current: string;
  deadline: number;
  failed: string[];
  stopped: boolean;
}

function modelId(value: unknown): string {
  return typeof value === 'string' && /^imported:\S{1,151}$/.test(value) ? value : '';
}

function uniqueIds(value: unknown): string[] {
  return Array.isArray(value) ? [...new Set(value.map(modelId).filter(Boolean))] : [];
}

export function normalizeRotation(raw: unknown): RotationConfig {
  const r = raw as Partial<RotationConfig> | undefined;
  return {
    enabled: r?.enabled === true,
    mode: r?.mode === 'random' ? 'random' : 'sequence',
    scope: r?.scope === 'custom' ? 'custom' : 'all',
    order: uniqueIds(r?.order),
  };
}

export function normalizePlayback(raw: unknown): Playback {
  const p = raw as Partial<Playback> | undefined;
  const id = modelId(p?.id);
  if (!p || !id || !Number.isSafeInteger(p.startedAt) || p.startedAt! <= 0 ||
      !Number.isSafeInteger(p.deadline) || p.deadline! < 0) return {...EMPTY_PLAYBACK};
  const members = uniqueIds(p.members);
  const elapsed = p.deadline! - p.startedAt!;
  if (!members.includes(id) || (members.length === 1 ? p.deadline !== 0 :
      !validMinutes(elapsed / 60000))) return {...EMPTY_PLAYBACK};
  const eligible = new Set(members);
  return {id, selectedId: modelId(p.selectedId), startedAt: p.startedAt!, deadline: p.deadline!,
    mode: p.mode === 'random' ? 'random' : 'sequence', members,
    remaining: uniqueIds(p.remaining).filter(key => key !== id && eligible.has(key))};
}

export function validMinutes(minutes: unknown): minutes is number {
  return typeof minutes === 'number' && Number.isInteger(minutes) && minutes >= 1 && minutes <= MAX_MINUTES;
}

export function durationMinutes(hours: number | null, minutes: number | null): number | undefined {
  if (hours === null || minutes === null || !Number.isInteger(hours) || !Number.isInteger(minutes) ||
      hours < 0 || hours > 48 || minutes < 0 || minutes >= 60) return;
  const total = hours * 60 + minutes;
  return validMinutes(total) ? total : undefined;
}

export function playlist(rotation: RotationConfig, available: readonly string[]): string[] {
  const present = new Set(available);
  return rotation.scope === 'all' ? [...present] : rotation.order.filter(id => present.has(id));
}

function shuffled(ids: string[], previous: string, random: () => number): string[] {
  const values = [...ids];
  for (let i = values.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [values[i], values[j]] = [values[j], values[i]];
  }
  if (values.length > 1 && values[0] === previous) {
    const j = 1 + Math.floor(random() * (values.length - 1));
    [values[0], values[j]] = [values[j], values[0]];
  }
  return values;
}

export interface Turn {
  id: string;
  remaining: string[];
  /** Only resuming the same display interval retains its start time. */
  startedAt?: number;
}

export function checkpoint(config: MascotConfig, members: string[], turn: Turn, now: number): Playback {
  const startedAt = turn.startedAt ?? now;
  const minutes = config.modelOverrides[turn.id]?.durationMinutes ?? DEFAULT_MINUTES;
  return {id: turn.id, selectedId: config.activeModelId, startedAt,
    deadline: members.length > 1 ? startedAt + minutes * 60000 : 0,
    mode: config.rotation.mode, members, remaining: turn.remaining};
}

/** Ordered candidates for one transition. Never replay missed intervals or retry a failed ID. */
export function* rotationTurns(config: MascotConfig, members: string[], previous: Playback, now: number,
  defer: boolean, random: () => number = Math.random): Generator<Turn> {
  if (!members.length) return;
  const selected = config.activeModelId;
  const manual = previous.selectedId !== selected && members.includes(selected);
  const resume = !manual && members.includes(previous.id);
  const current = resume ? previous.id : members.includes(selected) ? selected : members[0];
  const minutes = config.modelOverrides[current]?.durationMinutes ?? DEFAULT_MINUTES;
  const due = resume && !defer && members.length > 1 && previous.deadline > 0 &&
    now >= previous.startedAt + minutes * 60000;
  const start = resume && previous.deadline > 0 && previous.startedAt <= now ? previous.startedAt : undefined;
  if (config.rotation.mode === 'sequence') {
    // When the current record was deleted, continue from its next surviving neighbor.
    let first = current;
    if (!manual && !resume && previous.id) {
      const offset = previous.members.indexOf(previous.id) + 1;
      first = [...previous.members.slice(offset), ...previous.members.slice(0, offset)]
        .find(id => members.includes(id)) ?? current;
    }
    const offset = members.indexOf(first);
    for (let i = due ? 1 : 0; i < members.length; i++) {
      yield {id: members[(offset + i) % members.length], remaining: [], startedAt: i === 0 ? start : undefined};
    }
    return;
  }

  const continuing = !manual && previous.mode === 'random' && !!previous.id;
  const attempted = new Set<string>();
  const known = new Set(previous.members);
  const allowed = new Set(members);
  const pinned = resume || (!continuing && members.includes(selected));
  let bag = continuing
    ? [...previous.remaining.filter(id => allowed.has(id)), ...shuffled(members.filter(id => !known.has(id)), '', random)]
    : shuffled(pinned ? members.filter(id => id !== current) : members, '', random);
  if (pinned) {
    attempted.add(current);
    if (!due) yield {id: current, remaining: [...bag], startedAt: start};
  }
  // At most one refill, including when the tail of the current round fails.
  for (let pass = 0; pass < 2; pass++) {
    for (let i = 0; i < bag.length; i++) {
      const id = bag[i];
      if (attempted.has(id)) continue;
      attempted.add(id);
      yield {id, remaining: bag.slice(i + 1)};
    }
    if (attempted.size === members.length) break;
    bag = shuffled(members, previous.id, random);
  }
}
