import {digestHex} from '../security/crypto-platform';
import type {ModelBatch, ParsedModelPackage} from './model-package';
import type {ModelSyncResult} from './model-directory';
import type {MascotModelRecord, ModelAssetBundle} from './types';

export interface StoredModel extends MascotModelRecord {
  contentHash?: string;
  sources?: string[];
}

type ResourceMap = ParsedModelPackage['files'];

export interface LibraryChanges {
  records: StoredModel[];
  resources: Map<string, ResourceMap>;
  removed: string[];
  result: ModelSyncResult;
}

/** Packaging, folder names, archive timestamps and user labels do not affect identity. */
async function contentHash(entry: string, files: ResourceMap, signal: AbortSignal) {
  const parts: [string, string][] = [];
  for (const [path, bytes] of files) {
    signal.throwIfAborted();
    parts.push([path === entry ? '' : path, await digestHex('SHA-256', bytes)]);
  }
  parts.sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
  return digestHex('SHA-256', new TextEncoder().encode(JSON.stringify(parts)));
}

/** Plan all aliases before updating a record, so split sources cannot overwrite one another. */
export async function mergeModels(
  existing: StoredModel[], batch: ModelBatch, directoryId: string | undefined,
  activeId: string, load: (id: string) => Promise<ModelAssetBundle | undefined>, signal: AbortSignal,
): Promise<LibraryChanges> {
  const groups = new Map<string, {pkg: ParsedModelPackage; sources: string[]}>();
  const incoming = new Map<string, string>();
  for (const pkg of batch.packages) {
    const hash = await contentHash(pkg.record.entryFile, pkg.files, signal);
    let group = groups.get(hash);
    if (!group) groups.set(hash, group = {pkg, sources: []});
    if (directoryId) {
      const key = directoryId + ':' + JSON.stringify([pkg.archive ?? '', pkg.manifestPath]);
      incoming.set(key, hash);
      group.sources.push(key);
    }
  }

  const changes = new Map<string, StoredModel>();
  const resources = new Map<string, ResourceMap>();
  const removed: string[] = [];
  const candidates = new Map<string, StoredModel[]>();
  const originals = new Map(existing.map(record => [record.id, record]));
  const sizes = new Set(batch.packages.map(pkg => pkg.record.totalBytes));
  for (const old of existing) {
    signal.throwIfAborted();
    let hash = old.contentHash;
    // Only read v1 assets which could actually match an incoming model.
    if (!hash && sizes.has(old.totalBytes)) {
      const bundle = await load(old.id);
      if (bundle) {
        hash = await contentHash(bundle.entryFile, bundle.files, signal);
        changes.set(old.id, {...old, contentHash: hash});
      }
    }
    const sources = old.sources ?? [];
    // Only the last folder can be rescanned. A previously selected folder should
    // not pin a shared record to an obsolete copy after switching folders.
    const retained = sources.filter(key => !incoming.has(key) && (!directoryId || key.startsWith(directoryId + ':')));
    const matched = sources.filter(key => incoming.has(key));
    const current = changes.get(old.id) ?? old;
    // Prefer the original source even if two files swap contents. When a shared
    // model splits, keep its ID on the unchanged copy, including a cached one.
    const unchanged = matched.some(key => incoming.get(key) === hash);
    const target = matched.length && !retained.length && !unchanged ? incoming.get(matched[0]!) :
      hash && groups.has(hash) ? hash : undefined;
    if (retained.length !== sources.length) changes.set(old.id, {...current, sources: retained});
    if (target) {
      const list = candidates.get(target) ?? [];
      list.push({...current, sources: retained});
      candidates.set(target, list);
    }
  }

  const records: StoredModel[] = [];
  let added = 0, updated = 0;
  for (const [hash, {pkg, sources}] of groups) {
    const matches = candidates.get(hash) ?? [];
    const old = matches.find(item => item.id === activeId) ??
      matches.find(item => item.contentHash === hash) ?? matches[0];
    const aliases = new Set(sources);
    for (const item of matches) {
      for (const key of item.sources ?? []) aliases.add(key);
      if (item !== old) {
        removed.push(item.id);
        changes.delete(item.id);
      }
    }
    // An identical manifest can be repackaged under a different filename.
    // Keep the stored entry path aligned with the unchanged blob keys.
    const record: StoredModel = {
      ...(old?.contentHash === hash ? old : pkg.record), id: old?.id ?? pkg.record.id, name: old?.name ?? pkg.record.name,
      importedAt: old?.importedAt ?? pkg.record.importedAt, contentHash: hash, sources: [...aliases].sort(),
    };
    if (!old || old.contentHash !== hash) {
      if (old) updated++;
      else added++;
      resources.set(record.id, pkg.files);
    }
    records.push(record);
    const original = originals.get(record.id);
    if (original && original.contentHash === hash &&
        JSON.stringify(record.sources) === JSON.stringify(original.sources)) {
      changes.delete(record.id);
    } else {
      changes.set(record.id, record);
    }
  }
  return {
    records: [...changes.values()], resources, removed,
    result: {records, changedIds: [...resources.keys()], added, updated,
      duplicates: batch.packages.length - added - updated, skipped: batch.skipped,
      failed: batch.issues.length, issues: batch.issues},
  };
}
