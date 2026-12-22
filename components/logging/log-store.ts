import Dexie, {type Table} from 'dexie';
import { logLevels, type LogEntry, type LogLevel, type LogSettings } from './runtime-log';

type LevelCounts = Partial<Record<LogLevel, number>>;
export interface BlockInfo {
  id: string; session: string; started: number; first: number; endTime: number; count: number; size: number;
  levelCounts?: LevelCounts;
}
export interface LogBlock extends BlockInfo { blob: Blob }
interface LogPage { entries: LogEntry[]; first?: string; hasOlder: boolean }
const day = 86_400_000;
const compare = (a: BlockInfo, b: BlockInfo) => a.started - b.started || a.session.localeCompare(b.session) || a.first - b.first;
export function expiredBlocks(blocks: BlockInfo[], policy: LogSettings, current: string, now: number) {
  const ordered = [...blocks].sort(compare);
  const recent = [...new Set(ordered.map(b => b.session))].slice(-(policy.sessions ?? Infinity));
  const retained = new Set(recent);
  const expired = new Set<string>();
  let bytes = 0;
  for (const block of ordered) {
    if (policy.persist && (!retained.has(block.session) || policy.days !== null && block.endTime <= now - policy.days * day)) {
      expired.add(block.id);
    } else bytes += block.size;
  }
  // Preserve the live tail when an old session and the active session overlap.
  const oldestFirst = [...ordered.filter(b => b.session !== current), ...ordered.filter(b => b.session === current)];
  for (const b of oldestFirst) {
    if (bytes <= policy.maxMiB * 1048576) break;
    if (!expired.has(b.id)) { expired.add(b.id); bytes -= b.size; }
  }
  return expired;
}

function countLevels(rows: LogEntry[]): LevelCounts {
  const counts: LevelCounts = {};
  for (const { level } of rows) counts[level] = (counts[level] ?? 0) + 1;
  return counts;
}
export async function compressEntries(rows: LogEntry[]): Promise<LogBlock> {
  const first = rows[0];
  const bytes = new Blob(rows.map(row => JSON.stringify(row) + '\n'));
  const blob = await new Response(bytes.stream().pipeThrough(new CompressionStream('gzip'))).blob();
  return { id: first.session + '/' + first.seq, session: first.session, started: first.started, first: first.seq,
    endTime: Math.max(...rows.map(r => r.time)), count: rows.length, size: blob.size, levelCounts: countLevels(rows), blob };
}
export async function decompressEntries(blob: Blob): Promise<LogEntry[]> {
  const text = await new Response(blob.stream().pipeThrough(new DecompressionStream('gzip'))).text();
  return text.trimEnd().split('\n').map(line => JSON.parse(line) as LogEntry);
}
function metadata({ blob: _blob, ...info }: LogBlock): BlockInfo { return info; }
class HistoryDatabase extends Dexie {
  readonly index: Table<BlockInfo, string>;
  readonly blocks: Table<Blob, string>;

  constructor(name: string) {
    super(name);
    this.version(1).stores({index: 'id', blocks: ''});
    this.index = this.table('index');
    this.blocks = this.table('blocks');
  }
}
const matches = (scope: string, b: BlockInfo) => scope === 'all' || scope === b.session;

interface Pruning { removed: Set<string>; evicted: number }
function prune(blocks: BlockInfo[], policy: LogSettings, current: string, clear?: string): Pruning {
  const manual = new Set(clear === undefined ? [] : blocks.filter(b => matches(clear, b)).map(b => b.id));
  const remaining = manual.size ? blocks.filter(b => !manual.has(b.id)) : blocks;
  const expired = expiredBlocks(remaining, policy, current, Date.now());
  const evicted = remaining.reduce((count, b) => count + (expired.has(b.id) ? b.count : 0), 0);
  return { removed: new Set([...manual, ...expired]), evicted };
}

// Metadata and compressed bytes share one transaction, including eviction by competing tabs.
function updateHistory(db: HistoryDatabase, live: BlockInfo[], append: LogBlock | undefined,
    select: (blocks: BlockInfo[]) => Pruning, check?: () => void) {
  return db.transaction('rw', db.index, db.blocks, async () => {
    const disk = await db.index.toArray();
    check?.();
    const pruning = select([...disk, ...live]);
    if (append && !pruning.removed.has(append.id)) {
      const info = metadata(append);
      await db.index.put(info);
      await db.blocks.put(append.blob, append.id);
      disk.push(info);
    }
    const removed = [...pruning.removed];
    await db.index.bulkDelete(removed);
    await db.blocks.bulkDelete(removed);
    check?.();
    return {disk: disk.filter(info => !pruning.removed.has(info.id)), pruning};
  });
}

export class LogStore {
  private memory = new Map<string, LogBlock>();
  private disk: BlockInfo[] = [];
  private legacyCounts = new Map<string, LevelCounts>();
  private db?: HistoryDatabase;
  private tail: LogEntry[] = [];
  private tailBytes = 0;
  private timer?: ReturnType<typeof setTimeout>;
  private maintenance?: ReturnType<typeof setInterval>;
  private queue = Promise.resolve();
  dropped = 0;
  storageFailed = false;
  compressionFailed = false;
  onChange = () => {};
  onStorageFailure = () => {};
  constructor(readonly session: string, private name: string, private policy: LogSettings) {}

  private serial<T>(work: () => Promise<T>): Promise<T> {
    const result = this.queue.then(work);
    this.queue = result.then(() => {}, () => {});
    return result;
  }
  private async open() {
    if (this.db || this.storageFailed) return;
    try {
      const db = new HistoryDatabase(this.name);
      await db.open();
      this.db = db;
    }
    catch { this.failStorage(); }
  }
  private failStorage() {
    if (this.storageFailed) return;
    this.storageFailed = true;
    this.onStorageFailure();
    this.onChange();
  }
  append(row: LogEntry) {
    this.tail.push(row);
    this.tailBytes += JSON.stringify(row).length * 3;
    if (this.tailBytes >= 65536 || this.tail.length >= 96 || row.level === 'FATAL') { void this.flush(); return; }
    this.timer ??= setTimeout(() => { void this.flush(); }, this.policy.persist ? 0 : 100);
  }
  flush(): Promise<void> {
    clearTimeout(this.timer); this.timer = undefined;
    if (!this.tail.length) return this.queue;
    const count = this.tail.length;
    const packed = compressEntries(this.tail).catch(() => undefined);
    const policy = this.policy;
    this.tail = []; this.tailBytes = 0;
    return this.serial(async () => {
      const block = await packed;
      this.compressionFailed = !block;
      if (block) await this.update(policy, block);
      else { this.dropped += count; this.onChange(); }
    });
  }
  configure(policy: LogSettings) {
    void this.flush();
    this.policy = policy;
    clearInterval(this.maintenance);
    if (policy.persist && policy.days) this.maintenance = setInterval(() => { void this.refresh(); }, 60000);
    return this.serial(async () => {
      if (policy.persist) { this.storageFailed = false; await this.open(); }
      else if (!this.db && !this.storageFailed) {
        // A session-only launch can still have history from an earlier opt-in.
        try { if ((await indexedDB.databases()).some(db => db.name === this.name)) await this.open(); }
        catch { /* History is also checked when the user opens the viewer. */ }
      }
      await this.update(policy);
    });
  }
  refresh() {
    void this.flush();
    return this.serial(async () => {
      await this.open(); await this.update(this.policy);
      if (this.legacyCounts.size) {
        const retained = new Set(this.disk.map(b => b.id));
        for (const id of this.legacyCounts.keys()) if (!retained.has(id)) this.legacyCounts.delete(id);
      }
    });
  }
  clear(scope: string, check: () => void) {
    void this.flush();
    return this.serial(async () => { check(); await this.open(); check(); await this.update(this.policy, undefined, scope, check); });
  }

  private async update(policy: LogSettings, block?: LogBlock, clear?: string, check?: () => void) {
    const live = [...this.memory.values()];
    if (block) live.push(block);
    const select = (all: BlockInfo[]) => prune(all, policy, this.session, clear);
    let persisted = false, pruning: Pruning | undefined;
    if (this.db) {
      const append = policy.persist && !this.storageFailed ? block : undefined;
      try {
        const result = await updateHistory(this.db, live, append, select, check);
        this.disk = result.disk; pruning = result.pruning; persisted = !!append;
      } catch (error) {
        if (clear !== undefined) throw error;
        this.failStorage();
        if (append) {
          // Quota can reject a put while still allowing removal of the oldest history.
          try {
            const result = await updateHistory(this.db, live, undefined, select);
            this.disk = result.disk; pruning = result.pruning;
          } catch { /* The session still has its compressed buffer. */ }
        }
      }
    }
    if (!pruning) {
      const available = Math.max(0, policy.maxMiB - this.disk.reduce((n, b) => n + b.size, 0) / 1048576);
      pruning = prune(live, { ...policy, maxMiB: available }, this.session, clear);
    }
    if (block && !persisted) this.memory.set(block.id, block);
    for (const id of pruning.removed) { this.memory.delete(id); this.legacyCounts.delete(id); }
    this.dropped += pruning.evicted;
    this.onChange();
  }
  index() { return [...this.disk, ...this.memory.values()].sort(compare); }

  private blocksBefore(scope: string, before?: string) {
    const items = this.index().filter(b => matches(scope, b));
    const offset = before ? items.findIndex(b => b.id === before) : -1;
    return offset < 0 ? items : items.slice(0, offset);
  }
  async snapshot(scope: string, before?: string, count = Infinity): Promise<LogBlock[]> {
    await this.flush();
    const items = this.blocksBefore(scope, before);
    let start = items.length, rows = 0;
    while (start > 0 && rows < count) rows += items[--start].count;
    return this.readBlocks(items.slice(start));
  }

  async page(scope: string, before: string | undefined, levels: ReadonlySet<LogLevel>, active: () => boolean): Promise<LogPage> {
    const page: LogPage = { entries: [], hasOlder: false };
    if (!levels.size) return page;
    await this.flush();
    const blocks = this.blocksBefore(scope, before);
    const selected: BlockInfo[] = [];
    const all = levels.size === logLevels.length;
    let matchedRows = 0;
    for (let i = blocks.length - 1; i >= 0 && active(); i--) {
      const block = blocks[i];
      let count = block.count;
      if (!all) {
        let counts = block.levelCounts ?? this.legacyCounts.get(block.id);
        if (!counts) {
          // Older archives only have a total. Read them on demand and retain just the four counts.
          const [stored] = await this.readBlocks([block]);
          if (!stored || !active()) continue;
          counts = countLevels(await decompressEntries(stored.blob));
          this.legacyCounts.set(block.id, counts);
        }
        count = 0;
        for (const level of levels) count += counts[level] ?? 0;
      }
      if (!count) continue;
      if (matchedRows >= 120) { page.hasOlder = true; break; }
      selected.push(block);
      matchedRows += count;
    }
    if (!active()) return page;
    const batch = await this.readBlocks(selected.reverse());
    for (const block of batch) {
      if (!active()) return page;
      const rows = await decompressEntries(block.blob);
      page.entries.push(...(all ? rows : rows.filter(row => levels.has(row.level))));
    }
    page.first = batch[0]?.id;
    if (!page.first) page.hasOlder = false;
    return page;
  }

  // A readonly transaction pins just the compressed Blobs for the selected range.
  private async readBlocks(selected: BlockInfo[]): Promise<LogBlock[]> {
    const blobs = new Map<string, Blob>();
    for (const info of selected) {
      const block = this.memory.get(info.id);
      if (block) blobs.set(info.id, block.blob);
    }
    const missing = selected.filter(b => !blobs.has(b.id));
    if (this.db && missing.length) {
      const stored = await this.db.blocks.bulkGet(missing.map(info => info.id));
      stored.forEach((blob, index) => {
        if (blob) blobs.set(missing[index]!.id, blob);
      });
    }
    return selected.flatMap(info => {
      const blob = blobs.get(info.id);
      return blob ? [{ ...info, blob }] : [];
    });
  }
}
