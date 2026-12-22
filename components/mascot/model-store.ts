/**
 * Repository for user-imported Live2D Cubism 3/4/5/6 models stored locally in IndexedDB (Dexie).
 * Falls back to session memory storage when IndexedDB is restricted (e.g. private browsing).
 */

import Dexie, { type Table } from 'dexie';
import { message, UiError } from '../../base/i18n/i18n';
import { parseModelFileList, parseModelZip, type ParsedModelPackage } from './model-package';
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

class MascotDatabase extends Dexie {
  models!: Table<MascotModelRecord, string>;
  blobs!: Table<StoredModelBlob, string>;

  constructor(name: string) {
    super(name);
    this.version(1).stores({
      models: '&id, importedAt, name',
      blobs: '&key, modelId',
    });
  }
}

export interface MascotModelRepository {
  readonly persistent: boolean;
  listImported(): Promise<MascotModelRecord[]>;
  getImported(id: string): Promise<MascotModelRecord | undefined>;
  importFiles(files: readonly File[], customName?: string): Promise<MascotModelRecord[]>;
  importZip(data: ZipInput, customName?: string): Promise<MascotModelRecord[]>;
  renameImported(id: string, name: string): Promise<MascotModelRecord>;
  deleteImported(id: string): Promise<void>;
  clearImported(): Promise<void>;
  storageUsageBytes(): Promise<number>;
  loadImportedBundle(id: string): Promise<ModelAssetBundle | undefined>;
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
  private db?: MascotDatabase;
  private memoryOnly = false;
  private readonly memModels = new Map<string, MascotModelRecord>();
  private readonly memBlobs = new Map<string, Map<string, Uint8Array<ArrayBuffer>>>();

  constructor(private readonly beginWrite: () => ModelWriteAccess,
    private readonly dbName = 'adpa-mascot-models-v1') {}

  get persistent(): boolean {
    return !this.memoryOnly;
  }

  private async ensureDb(): Promise<MascotDatabase | null> {
    if (this.memoryOnly) return null;
    if (this.db) return this.db;
    try {
      if (typeof indexedDB === 'undefined') {
        this.memoryOnly = true;
        return null;
      }
      const db = new MascotDatabase(this.dbName);
      await db.open();
      this.db = db;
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

  private async write<T>(access: ModelWriteAccess, memory: () => T,
    persist: (db: MascotDatabase) => Promise<T>): Promise<T> {
    const db = await this.ensureDb();
    access.check();
    if (!db) return memory();
    let abortTransaction: (() => void) | undefined;
    try {
      return await db.transaction('rw', db.models, db.blobs, async transaction => {
        abortTransaction = () => transaction.abort();
        access.signal.addEventListener('abort', abortTransaction, {once: true});
        access.check();
        const value = await persist(db);
        access.check();
        return value;
      });
    } finally {
      if (abortTransaction) access.signal.removeEventListener('abort', abortTransaction);
    }
  }

  private async savePackages(packages: ParsedModelPackage[], access: ModelWriteAccess) {
    try {
      await this.write(access, () => {
        const staged = packages.map(pkg => ({
          record: structuredClone(pkg.record),
          files: new Map([...pkg.files].map(([path, bytes]) => [path, bytes.slice()] as const)),
        }));
        access.check();
        for (const {record, files} of staged) {
          this.memModels.set(record.id, record);
          this.memBlobs.set(record.id, files);
        }
      }, async db => {
        for (const {record, files} of packages) {
          access.check();
          await db.models.put(record);
          const rows = [...files].map(([path, bytes]) => ({
            key: `${record.id}::${path}`, modelId: record.id, path,
            blob: new Blob([bytes], {type: mimeForPath(path)}),
          }));
          await db.blobs.bulkPut(rows);
        }
      });
    } catch (error) {
      if (error instanceof Error && error.name === 'QuotaExceededError') {
        throw new UiError(message('浏览器本地存储空间不足，无法保存此模型。请清理旧模型后重试。'));
      }
      throw error;
    }
    return packages.map(pkg => pkg.record);
  }

  async importFiles(files: readonly File[], customName?: string) {
    const access = this.beginWrite();
    const packages = await parseModelFileList(files, customName, access.signal);
    return this.savePackages(packages, access);
  }

  async importZip(data: ZipInput, customName?: string) {
    const access = this.beginWrite();
    const packages = await parseModelZip(data, customName, access.signal);
    return this.savePackages(packages, access);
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

  async loadImportedBundle(id: string): Promise<ModelAssetBundle | undefined> {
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
      files.set(row.path, new Uint8Array(await row.blob.arrayBuffer()));
    }
    return { id, origin: 'imported', entryFile: record.entryFile, files };
  }
}
