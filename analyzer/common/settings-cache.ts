import {randomUuid} from '../../components/security/crypto-platform';
import type {AnalysisProfile} from '../../components/contracts/types';
import type {MascotConfig} from '../../components/mascot/types';
import type {Playback} from '../../components/mascot/rotation';
import type {TabLayout} from './tab-layout';

export const settingsDatabase = 'adpa-settings-v1';
export const settingsObjectStore = 'settings';
export const tabCacheKey = 'adpa-settings-tab-v1';
const legacyKeys = {
  appearance: 'century-control-analysis-ui-v1',
  profile: 'century-control-analysis-profile-v1',
  mascot: 'century-control-analysis-mascot-v1',
};

interface SettingsValues {
  appearance: Partial<TabLayout & {workbench: import('./workbench').WorkbenchLayout; locale: 'zh-CN' | 'en'; theme: 'light' | 'dark'; startupDiagnostics: boolean}>;
  profile: AnalysisProfile;
  mascot: MascotConfig;
  mascotPlayback: Playback;
}
type Group = keyof SettingsValues;
type Fields = Record<string, unknown>;
type Path = string[];
type Validators = Partial<{[K in Group]: (value: unknown) => SettingsValues[K]}>;
export type CacheLocation = 'indexedDB' | 'sessionStorage' | 'memory';
export interface SettingsChange {group: Group; before: object; after: object}
export interface CacheAccess {signal: AbortSignal; check(): void}

interface Edit {path: Path; writer: string; revision: number}
/** Revisions make a tab snapshot safe to replay after an interrupted cleanup or reload. */
interface Entry {value: Fields; pending: Edit[]; revisions: Record<string, number>}
type Entries = Partial<Record<Group, Entry>>;
interface Update {group: Group; value: Fields; paths: Path[]}
interface Save {updates: Update[]; writer: string; revision: number; access?: CacheAccess}

function fields(value: unknown): value is Fields {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function normalizeAppearance(raw: unknown): SettingsValues['appearance'] {
  const appearance = fields(raw) ? {...raw} : {};
  if (typeof appearance.startupDiagnostics !== 'boolean') delete appearance.startupDiagnostics;
  return appearance;
}

function readJson(storage: () => Storage, key: string): unknown {
  try { return JSON.parse(storage().getItem(key) ?? 'null'); } catch { return undefined; }
}

function tabEntries(): Entries {
  const raw = readJson(() => sessionStorage, tabCacheKey);
  return fields(raw) ? raw as Entries : {};
}

function tabEntry(raw: Entry | undefined): Entry | undefined {
  if (!fields(raw?.value) || !fields(raw.revisions) || !Array.isArray(raw.pending) ||
      !Object.values(raw.revisions).every(n => Number.isSafeInteger(n) && n > 0) ||
      !raw.pending.every(edit => edit && Array.isArray(edit.path) && edit.path.length &&
        edit.path.every(key => typeof key === 'string') && typeof edit.writer === 'string' &&
        Object.hasOwn(raw.revisions, edit.writer) && Number.isSafeInteger(edit.revision) &&
        edit.revision > 0 && edit.revision <= raw.revisions[edit.writer])) return;
  return raw;
}

function changedPaths(before: unknown, after: unknown, path: Path = []): Path[] {
  if (before === after) return [];
  if (fields(before) && fields(after)) {
    return [...new Set([...Object.keys(before), ...Object.keys(after)])].flatMap(key =>
      changedPaths(Object.hasOwn(before, key) ? before[key] : undefined,
          Object.hasOwn(after, key) ? after[key] : undefined, [...path, key]));
  }
  return JSON.stringify(before) === JSON.stringify(after) ? [] : [path];
}

function withPaths(base: Fields, source: Fields, paths: Path[]): Fields {
  if (!paths.length) return base;
  const value = structuredClone(base);
  for (const path of paths) {
    let target = value;
    let current: unknown = source;
    for (const [index, key] of path.entries()) {
      const present = fields(current) && Object.hasOwn(current, key);
      current = present ? (current as Fields)[key] : undefined;
      if (index + 1 === path.length) {
        if (present) Object.defineProperty(target, key, {
          value: structuredClone(current), enumerable: true, writable: true, configurable: true,
        });
        else delete target[key];
      } else {
        if (!Object.hasOwn(target, key) || !fields(target[key])) {
          Object.defineProperty(target, key, {value: {}, enumerable: true, writable: true, configurable: true});
        }
        target = target[key] as Fields;
      }
    }
  }
  return value;
}

function applyUpdates(entries: Entries, save: Save): Entries {
  const candidate = {...entries};
  for (const {group, value, paths} of save.updates) {
    const previous = candidate[group];
    const pending = (previous?.pending ?? []).filter(edit =>
      !paths.some(path => path.length <= edit.path.length && path.every((key, i) => key === edit.path[i])));
    pending.push(...paths.map(path => ({path, writer: save.writer, revision: save.revision})));
    const revisions = {...previous?.revisions};
    if (paths.length) revisions[save.writer] = save.revision;
    candidate[group] = {value: previous ? withPaths(previous.value, value, paths) : value, pending, revisions};
  }
  return candidate;
}

function openDatabase(create: true): Promise<IDBDatabase>;
function openDatabase(create: false): Promise<IDBDatabase | undefined>;
function openDatabase(create: boolean): Promise<IDBDatabase | undefined> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(settingsDatabase, 1);
    let abandoned = false;
    let missing = false;
    const stop = () => {
      abandoned = true;
      clearTimeout(timer);
      reject(new Error('Settings database unavailable'));
    };
    const timer = setTimeout(stop, 1500);
    request.onblocked = stop;
    request.onerror = () => {
      if (!missing) { stop(); return; }
      clearTimeout(timer);
      resolve(undefined);
    };
    request.onupgradeneeded = () => {
      missing = !create;
      if (abandoned || !create) request.transaction!.abort();
      else request.result.createObjectStore(settingsObjectStore);
    };
    request.onsuccess = () => {
      clearTimeout(timer);
      if (abandoned) request.result.close();
      else resolve(request.result);
    };
  });
}

/** Read and merge under the same transaction that writes the changed groups. */
function transact(db: IDBDatabase, groups: Group[], mode: IDBTransactionMode,
    entries: Entries, visit: (store: IDBObjectStore, group: Group, raw: unknown,
        committed: Record<string, number>) => void, access?: CacheAccess): Promise<void> {
  return new Promise((resolve, reject) => {
    access?.check();
    const tx = db.transaction(settingsObjectStore, mode);
    const store = tx.objectStore(settingsObjectStore);
    let failure: unknown;
    const abort = () => { try { tx.abort(); } catch { /* Already finished. */ } };
    const timer = setTimeout(abort, 2000);
    const finish = () => {
      clearTimeout(timer);
      access?.signal.removeEventListener('abort', abort);
    };
    tx.onabort = () => { finish(); reject(failure ?? tx.error ?? new Error('Settings transaction aborted')); };
    tx.oncomplete = () => { finish(); resolve(); };
    access?.signal.addEventListener('abort', abort, {once: true});
    try {
      for (const group of groups) {
        const committed: Record<string, number> = Object.create(null);
        for (const writer of Object.keys(entries[group]?.revisions ?? {})) {
          const receipt = store.get([group, writer]);
          receipt.onsuccess = () => { committed[writer] = receipt.result ?? 0; };
        }
        const read = store.get(group);
        read.onsuccess = () => {
          try { access?.check(); visit(store, group, read.result, committed); }
          catch (error) { failure = error; abort(); }
        };
      }
      if (mode === 'readwrite') {
        store.put(true, 'writable');
        store.delete('writable');
      }
    } catch (error) { failure = error; abort(); }
  });
}

/** Read only the appearance group, without creating storage or committing pending edits. */
export async function readCachedAppearance() {
  const fallback = tabEntry(tabEntries().appearance);
  let value = fallback?.value;
  let db: IDBDatabase | undefined;
  let read = false;
  try {
    db = await openDatabase(false);
    if (db) await transact(db, ['appearance'], 'readonly', {appearance: fallback}, (_store, _group, raw, committed) => {
      if (fields(raw)) value = fallback ? withPaths(raw, fallback.value, pendingPaths(fallback, committed)) : raw;
    });
    read = true;
  } catch { /* Use the available tab or legacy data until the settings repository restores. */ }
  finally { db?.close(); }
  return {appearance: normalizeAppearance(value ?? readJson(() => localStorage, legacyKeys.appearance)), read};
}

function pendingPaths(entry: Entry, committed: Record<string, number>) {
  return entry.pending.filter(edit => edit.revision > (committed[edit.writer] ?? 0)).map(edit => edit.path);
}

export class SettingsCache {
  private validators: Validators = {};
  private entries: Entries = {};
  private queue: Promise<void> = Promise.resolve();
  private readonly listeners = new Set<() => void>();
  private readonly saving = new Set<Save>();
  private readonly writer = randomUuid();
  private revision = 0;
  location: CacheLocation = 'memory';

  constructor() {
    window.addEventListener('pagehide', () => {
      if (!this.saving.size) return;
      let candidate = this.entries;
      for (const save of this.saving) {
        try { save.access?.check(); } catch { continue; }
        candidate = applyUpdates(candidate, save);
      }
      if (candidate !== this.entries) this.updateTab(Object.keys(candidate) as Group[], candidate, true);
    });
  }

  subscribe(listener: () => void) {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  read<K extends Group>(group: K): SettingsValues[K] | undefined {
    return structuredClone(this.entries[group]?.value) as SettingsValues[K] | undefined;
  }

  restore(validators: Validators, access?: CacheAccess) {
    return this.enqueue(async () => {
      const groups = Object.keys(validators) as Group[];
      const tab = tabEntries();
      const previous = this.validators;
      this.validators = {...previous, ...validators};
      const candidate = {...this.entries};
      for (const group of groups) {
        if (candidate[group]) continue;
        const entry = tabEntry(tab[group]);
        const value = this.valid(group, entry?.value);
        if (entry && value) candidate[group] = {...entry, value};
      }
      try { await this.store(candidate, groups, access); }
      catch (error) { this.validators = previous; throw error; }
    });
  }

  save(changes: SettingsChange[], access?: CacheAccess) {
    const updates = changes.map(({group, before, after}) => ({
      group, value: structuredClone(after) as Fields, paths: changedPaths(before, after),
    }));
    const save = {updates, writer: this.writer, revision: ++this.revision, access};
    this.saving.add(save);
    return this.enqueue(async () => {
      try { await this.store(applyUpdates(this.entries, save), updates.map(update => update.group), access); }
      finally { this.saving.delete(save); }
    });
  }

  private enqueue(work: () => Promise<void>) {
    const next = this.queue.then(work);
    this.queue = next.catch(() => {});
    return next;
  }

  private valid(group: Group, raw: unknown): Fields | undefined {
    if (!fields(raw)) return;
    try { return this.validators[group]?.(raw) as Fields | undefined; }
    catch { return undefined; }
  }

  private async store(candidate: Entries, requested: Group[], access?: CacheAccess) {
    access?.check();
    const all = access ? Object.keys(this.validators) as Group[] : requested;
    const groups = this.location === 'indexedDB' ? [...new Set(requested)] : all;
    const resolved = {...candidate};
    const reconcile = (group: Group, raw: unknown, committed: Record<string, number>) => {
      const stored = this.valid(group, raw);
      const local = candidate[group];
      const baseline = stored ?? local?.value ??
        (group === 'mascotPlayback' ? undefined : this.valid(group, readJson(() => localStorage, legacyKeys[group])));
      if (!baseline) return false;
      const paths = local ? pendingPaths(local, committed) : [];
      const value = local && stored ? withPaths(stored, local.value, paths) : baseline;
      resolved[group] = {value, pending: local?.pending ?? [], revisions: local?.revisions ?? {}};
      return !stored || paths.length > 0;
    };
    let db: IDBDatabase | undefined;
    let location: CacheLocation = 'indexedDB';
    try {
      db = await openDatabase(true);
      await transact(db, groups, 'readwrite', candidate, (store, group, raw, committed) => {
        if (reconcile(group, raw, committed)) store.put(resolved[group]!.value, group);
        for (const [writer, revision] of Object.entries(candidate[group]?.revisions ?? {})) {
          if (revision > (committed[writer] ?? 0)) store.put(revision, [group, writer]);
        }
      }, access);
      for (const group of groups) {
        if (resolved[group]) resolved[group] = {value: resolved[group]!.value, pending: [], revisions: {}};
      }
      this.updateTab(groups, {});
    } catch {
      access?.check();
      // Readable records can still be recovered when a write transaction is refused.
      if (db) {
        try { await transact(db, all, 'readonly', candidate, (_store, group, raw, committed) => {
          reconcile(group, raw, committed);
        }, access); }
        catch { /* Use the last readable snapshot. */ }
      }
      access?.check();
      for (const group of all) if (!resolved[group]) reconcile(group, undefined, {});
      location = this.updateTab(all, resolved, true) ? 'sessionStorage' : 'memory';
    } finally { db?.close(); }
    this.entries = resolved;
    if (this.location === location) return;
    this.location = location;
    for (const listener of this.listeners) listener();
  }

  private updateTab(groups: Group[], source: Entries, probe = false) {
    try {
      const old = sessionStorage.getItem(tabCacheKey);
      if (old === null && !probe && !Object.keys(source).length) return true;
      const next = {...tabEntries()};
      for (const group of groups) {
        if (source[group]) next[group] = source[group];
        else delete next[group];
      }
      if (probe || Object.keys(next).length) sessionStorage.setItem(tabCacheKey, JSON.stringify(next));
      if (!Object.keys(next).length) sessionStorage.removeItem(tabCacheKey);
      return true;
    } catch { return false; }
  }
}
