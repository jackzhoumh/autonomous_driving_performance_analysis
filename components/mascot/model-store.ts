/**
 * Repository for user-imported Live2D Cubism 3/4/5/6 models stored locally in IndexedDB (Dexie).
 * Falls back to session memory storage when IndexedDB is restricted (e.g. private browsing).
 */

import Dexie, { type Table } from 'dexie';
import {errorNotice, message, UiError} from '../../base/i18n/i18n';
import {findMocPath, parseModelSelection, parseModelZip, type ModelBatch} from './model-package';
import {directoryPermission, identifyDirectory, readModelDirectory, type FolderInput, type FolderSnapshot,
  type ModelDirectory, type ModelSyncResult} from './model-directory';
import {mergeModels, type StoredModel} from './model-merge';
import type { MascotModelRecord, ModelAssetBundle } from './types';
import type {ZipInput} from './zip-reader';

export interface ModelWriteAccess {
  readonly signal: AbortSignal;
  check(): void;
}

interface StoredModelBlob {
  readonly key: string;
  readonly modelId: string;
  readonly path: string;
  readonly blob: Blob;
}

interface LibraryState {
  key: 'library';
  revision: number;
  directory?: ModelDirectory;
}

class MascotDatabase extends Dexie {
  state!: Table<LibraryState, string>;
  models!: Table<StoredModel, string>;
  blobs!: Table<StoredModelBlob, string>;

  constructor(name: string) {
    super(name);
    this.version(1).stores({
      models: '&id, importedAt, name',
      blobs: '&key, modelId',
    });
    this.version(2).stores({state: '&key'});
  }
}

export interface MascotModelRepository {
  readonly persistent: boolean;
  folderSnapshot(): FolderSnapshot;
  subscribeFolder(listener: () => void): () => void;
  restoreDirectory(): Promise<void>;
  syncDirectory(input: FolderInput | undefined, activeId: string, automatic?: boolean): Promise<ModelSyncResult | undefined>;
  cancelDirectorySync(): void;
  forgetDirectory(): Promise<void>;
  listImported(): Promise<MascotModelRecord[]>;
  getImported(id: string): Promise<MascotModelRecord | undefined>;
  importFiles(files: readonly File[], customName?: string, activeId?: string): Promise<MascotModelRecord[]>;
  importFileBatch(files: readonly File[], activeId: string, customName?: string): Promise<ModelSyncResult>;
  importZip(data: ZipInput, customName?: string): Promise<MascotModelRecord[]>;
  renameImported(id: string, name: string): Promise<MascotModelRecord>;
  deleteImported(id: string): Promise<void>;
  clearImported(): Promise<void>;
  storageUsageBytes(): Promise<number>;
  loadImportedMoc(record: MascotModelRecord): Promise<Uint8Array<ArrayBuffer> | undefined>;
  loadImportedBundle(id: string, current?: () => boolean): Promise<ModelAssetBundle | undefined>;
}

function mimeForPath(filePath: string): string {
  const lower = filePath.toLowerCase();
  if (lower.endsWith('.png')) return 'image/png';
  if (lower.endsWith('.webp')) return 'image/webp';
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg';
  if (lower.endsWith('.json')) return 'application/json';
  return 'application/octet-stream';
}

export class IndexedDbModelStore implements MascotModelRepository {
  private opening?: Promise<MascotDatabase | null>;
  private folder: FolderSnapshot = {busy: false};
  private readonly listeners = new Set<() => void>();
  private scan?: AbortController;
  private memoryState: LibraryState = {key: 'library', revision: 0};
  private memoryOnly = false;
  private readonly memModels = new Map<string, StoredModel>();
  private readonly memBlobs = new Map<string, Map<string, Uint8Array<ArrayBuffer>>>();

  constructor(private readonly beginWrite: () => ModelWriteAccess,
    private readonly dbName = 'adpa-mascot-models-v1') {}

  get persistent(): boolean {
    return !this.memoryOnly;
  }

  private async ensureDb(): Promise<MascotDatabase | null> {
    if (this.memoryOnly) return null;
    return this.opening ??= this.openDb();
  }

  private async openDb() {
    try {
      if (typeof indexedDB === 'undefined') {
        this.memoryOnly = true;
        return null;
      }
      const db = new MascotDatabase(this.dbName);
      await db.open();
      return db;
    } catch {
      this.memoryOnly = true;
      return null;
    }
  }

  async listImported(): Promise<MascotModelRecord[]> {
    const db = await this.ensureDb();
    if (!db) {
      return [...this.memModels.values()].sort((a, b) => b.importedAt - a.importedAt);
    }
    try {
      return await db.models.orderBy('importedAt').reverse().toArray();
    } catch {
      this.memoryOnly = true;
      return [...this.memModels.values()].sort((a, b) => b.importedAt - a.importedAt);
    }
  }

  async getImported(id: string): Promise<MascotModelRecord | undefined> {
    const db = await this.ensureDb();
    if (!db) return this.memModels.get(id);
    try {
      return await db.models.get(id);
    } catch {
      return this.memModels.get(id);
    }
  }

  private async state(): Promise<LibraryState> {
    const db = await this.ensureDb();
    if (!db) return this.memoryState;
    return await db.state.get('library') ?? {key: 'library', revision: 0};
  }

  private async write<T>(access: ModelWriteAccess, memory: () => T,
    persist: (db: MascotDatabase) => Promise<T>, expected?: number, directory?: ModelDirectory | null): Promise<T> {
    const db = await this.ensureDb();
    access.check();
    const next = (state: LibraryState): LibraryState => {
      if (expected !== undefined && state.revision !== expected) {
        throw new UiError(message('模型库已在其他操作中更新，请重新加载。'));
      }
      return {key: 'library', revision: state.revision + 1,
        directory: directory === undefined ? state.directory : directory ?? undefined};
    };
    if (!db) {
      const state = next(this.memoryState);
      const value = memory();
      this.memoryState = state;
      return value;
    }
    let abortTransaction: (() => void) | undefined;
    try {
      return await db.transaction('rw', db.state, db.models, db.blobs, async transaction => {
        abortTransaction = () => transaction.abort();
        access.signal.addEventListener('abort', abortTransaction, {once: true});
        access.check();
        const state = next(await db.state.get('library') ?? {key: 'library', revision: 0});
        await db.state.put(state);
        const value = await persist(db);
        access.check();
        return value;
      });
    } finally {
      if (abortTransaction) access.signal.removeEventListener('abort', abortTransaction);
    }
  }

  private async saveBatch(batch: ModelBatch, state: LibraryState, access: ModelWriteAccess,
    activeId: string, directory?: ModelDirectory): Promise<ModelSyncResult> {
    if (!batch.packages.length) {
      return {records: [], changedIds: [], added: 0, updated: 0, duplicates: 0,
        skipped: batch.skipped, failed: batch.issues.length, issues: batch.issues};
    }
    const db = await this.ensureDb();
    const existing = db ? await db.models.toArray() : [...this.memModels.values()];
    const changes = await mergeModels(existing, batch, directory?.handle ? directory.id : undefined, activeId,
      id => this.loadImportedBundle(id), access.signal);
    const {records, resources, removed, result} = changes;
    if (directory) {
      const {added, updated, duplicates, skipped, failed} = result;
      directory.last = {added, updated, duplicates, skipped, failed};
    }
    const commit = () => this.write(access, () => {
      const staged = new Map<string, Map<string, Uint8Array<ArrayBuffer>>>();
      for (const [id, files] of resources) {
        staged.set(id, new Map([...files].map(([path, bytes]) => [path, bytes.slice()] as const)));
      }
      const copies = structuredClone(records);
      access.check();
      for (const id of removed) { this.memModels.delete(id); this.memBlobs.delete(id); }
      for (const record of copies) this.memModels.set(record.id, record);
      for (const [id, files] of staged) this.memBlobs.set(id, files);
    }, async database => {
      for (const id of removed) await database.models.delete(id);
      for (const id of [...removed, ...resources.keys()]) {
        await database.blobs.where('modelId').equals(id).delete();
      }
      for (const record of records) {
        access.check();
        await database.models.put(record);
        const files = resources.get(record.id);
        if (!files) continue;
        const rows = [...files].map(([path, bytes]) => ({
          key: `${record.id}::${path}`, modelId: record.id, path,
          blob: new Blob([bytes], {type: mimeForPath(path)}),
        }));
        await database.blobs.bulkPut(rows);
      }
    }, state.revision, directory);
    try {
      try { await commit(); }
      catch (error) {
        if (!directory?.handle || !(error instanceof Error) || error.name !== 'DataCloneError') throw error;
        // Some hosts allow selection but cannot persist a native handle.
        delete directory.handle;
        await commit();
      }
    } catch (error) {
      if (error instanceof Error && error.name === 'QuotaExceededError') {
        throw new UiError(message('浏览器本地存储空间不足，无法保存此模型。请清理旧模型后重试。'));
      }
      throw error;
    }
    return result;
  }

  readonly folderSnapshot = () => this.folder;

  readonly subscribeFolder = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  private publish(snapshot: FolderSnapshot) {
    this.folder = snapshot;
    for (const listener of this.listeners) listener();
  }

  async restoreDirectory() {
    const before = this.folder;
    if (before.busy) return;
    const {directory} = await this.state();
    if (before !== this.folder) return;
    if (directory?.id !== before.directory?.id) this.publish({directory, busy: false});
  }

  cancelDirectorySync() {
    this.scan?.abort();
    this.scan = undefined;
    if (this.folder.busy) this.publish({...this.folder, busy: false});
  }

  async forgetDirectory() {
    this.cancelDirectorySync();
    const access = this.beginWrite();
    const state = await this.state();
    if (state.directory?.id !== this.folder.directory?.id) {
      await this.restoreDirectory();
      throw new UiError(message('模型库已在其他操作中更新，请重新加载。'));
    }
    await this.write(access, () => {
      for (const record of this.memModels.values()) delete record.sources;
    }, async db => {
      await db.models.toCollection().modify(record => { delete record.sources; });
    }, state.revision, null);
    this.publish({busy: false});
  }

  async syncDirectory(input: FolderInput | undefined, activeId: string, automatic = false) {
    if (automatic && this.scan) return;
    this.cancelDirectorySync();
    const grant = this.beginWrite();
    const scan = this.scan = new AbortController();
    const signal = AbortSignal.any([grant.signal, scan.signal]);
    const access = {signal, check() { signal.throwIfAborted(); grant.check(); }};
    this.publish({...this.folder, busy: true, error: undefined});
    try {
      const state = await this.state();
      access.check();
      const previous = state.directory;
      if (this.folder.directory?.id !== previous?.id) {
        this.publish({directory: previous, busy: true});
      }
      const directory = input ? await identifyDirectory(input, previous) : previous && {...previous};
      if (!directory || (!input && !directory.handle)) {
        this.publish({directory, busy: false});
        return;
      }
      if (directory.handle) {
        const permission = await directoryPermission(directory.handle);
        access.check();
        if (permission !== 'granted') {
          if (input) throw new UiError(message('无法读取所选文件夹，请重新选择。'));
          this.publish({directory, permission, busy: false});
          return;
        }
      }
      const batch = await readModelDirectory(input ?? directory.handle!, signal);
      access.check();
      const result = await this.saveBatch(batch, state, access, activeId, directory);
      access.check();
      if (!result.records.length) this.publish({...this.folder, directory: previous, busy: false, result});
      else this.publish({directory, busy: false, result, permission: directory.handle ? 'granted' : 'unavailable'});
      return result;
    } catch (error) {
      if (signal.aborted) return;
      const denied = error instanceof DOMException && error.name === 'NotAllowedError';
      const reason = error instanceof DOMException && ['NotAllowedError', 'NotFoundError'].includes(error.name)
        ? message('无法读取所选文件夹，请重新选择。') : errorNotice(error);
      this.publish({...this.folder, error: reason, busy: false,
        permission: denied && !input ? 'denied' : this.folder.permission});
      return;
    } finally {
      if (this.scan === scan) {
        this.scan = undefined;
        if (this.folder.busy) this.publish({...this.folder, busy: false});
      }
    }
  }

  async importFiles(files: readonly File[], customName?: string, activeId = '') {
    if (files.some(file => file.webkitRelativePath)) {
      return (await this.syncDirectory(files, activeId))?.records ?? [];
    }
    const result = await this.importFileBatch(files, activeId, customName);
    if (!result.records.length) throw new UiError(result.issues[0]!.reason);
    return result.records;
  }

  async importFileBatch(files: readonly File[], activeId: string, customName?: string) {
    const access = this.beginWrite();
    const state = await this.state();
    const batch = await parseModelSelection(files, customName, access.signal);
    access.check();
    return this.saveBatch(batch, state, access, activeId);
  }

  async importZip(data: ZipInput, customName?: string) {
    const access = this.beginWrite();
    const state = await this.state();
    const packages = await parseModelZip(data, customName, access.signal);
    return (await this.saveBatch({packages, skipped: 0, issues: []}, state, access, '')).records;
  }

  async renameImported(id: string, name: string) {
    const access = this.beginWrite();
    const trimmed = name.trim();
    if (!trimmed) throw new UiError(message('模型名称不能为空。'));
    const renamed = (record?: MascotModelRecord) => {
      if (!record) throw new UiError(message('未找到指定外部模型。'));
      return {...record, name: trimmed.slice(0, 120)};
    };
    return this.write(access, () => {
      const updated = renamed(this.memModels.get(id));
      this.memModels.set(id, updated);
      return updated;
    }, async db => {
      const updated = renamed(await db.models.get(id));
      await db.models.put(updated);
      return updated;
    });
  }

  async deleteImported(id: string): Promise<void> {
    await this.write(this.beginWrite(), () => {
      this.memModels.delete(id);
      this.memBlobs.delete(id);
    }, async db => {
      await db.models.delete(id);
      await db.blobs.where('modelId').equals(id).delete();
    });
  }

  async clearImported(): Promise<void> {
    await this.write(this.beginWrite(), () => {
      this.memModels.clear();
      this.memBlobs.clear();
    }, async db => {
      await db.models.clear();
      await db.blobs.clear();
    });
  }

  async storageUsageBytes(): Promise<number> {
    const items = await this.listImported();
    return items.reduce((sum, item) => sum + item.totalBytes, 0);
  }

  /** Fetch the manifest and its Moc only. Texture blobs can be hundreds of MiB. */
  async loadImportedMoc(record: MascotModelRecord) {
    const {id, entryFile} = record;
    const db = await this.ensureDb();
    if (!db) {
      const files = this.memBlobs.get(id);
      const manifest = files?.get(entryFile);
      return files && manifest ? files.get(findMocPath(manifest, [...files.keys()]))?.slice() : undefined;
    }
    const prefix = id + '::';
    const manifest = await db.blobs.get(prefix + entryFile);
    if (!manifest) return;
    const paths = (await db.blobs.where('modelId').equals(id).primaryKeys()).map(key => key.slice(prefix.length));
    const path = findMocPath(new Uint8Array(await manifest.blob.arrayBuffer()), paths);
    const row = await db.blobs.get(prefix + path);
    return row && new Uint8Array(await row.blob.arrayBuffer());
  }

  async loadImportedBundle(id: string, current = () => true): Promise<ModelAssetBundle | undefined> {
    const db = await this.ensureDb();
    if (!db) {
      const record = this.memModels.get(id);
      const files = this.memBlobs.get(id);
      if (!record || !files) return undefined;
      return { id, origin: 'imported', entryFile: record.entryFile, files };
    }
    const record = await db.models.get(id);
    if (!record) return undefined;
    const rows = await db.blobs.where('modelId').equals(id).toArray();
    const files = new Map<string, Uint8Array<ArrayBuffer>>();
    for (const row of rows) {
      if (!current()) throw new DOMException('Cancelled', 'AbortError');
      files.set(row.path, new Uint8Array(await row.blob.arrayBuffer()));
    }
    return { id, origin: 'imported', entryFile: record.entryFile, files };
  }
}
