import {errorNotice, message, UiError, type UiMessage} from '../../base/i18n/i18n';
import {randomUuid} from '../security/crypto-platform';
import {parseModelBatch, selectedFiles, type ModelImportIssue, type ModelInputFile} from './model-package';
import type {MascotModelRecord} from './types';

export type ModelDirectoryHandle = FileSystemDirectoryHandle & {
  entries(): AsyncIterableIterator<[string, FileSystemDirectoryHandle | FileSystemFileHandle]>;
  queryPermission(options: {mode: 'read'}): Promise<PermissionState>;
  requestPermission(options: {mode: 'read'}): Promise<PermissionState>;
};

export type FolderInput = ModelDirectoryHandle | readonly File[];

export interface SyncCounts {
  added: number;
  updated: number;
  duplicates: number;
  skipped: number;
  failed: number;
}

export interface ModelSyncResult extends SyncCounts {
  records: MascotModelRecord[];
  changedIds: string[];
  issues: ModelImportIssue[];
}

/** Local browser state only. This never enters portable analysis profiles. */
export interface ModelDirectory {
  id: string;
  name: string;
  handle?: ModelDirectoryHandle;
  last?: SyncCounts;
}

export interface FolderSnapshot {
  directory?: ModelDirectory;
  permission?: PermissionState | 'unavailable';
  busy: boolean;
  error?: UiMessage;
  result?: ModelSyncResult;
}

export async function directoryPermission(handle?: ModelDirectoryHandle) {
  if (!handle) return 'unavailable' as const;
  try { return await handle.queryPermission({mode: 'read'}); }
  catch { return 'unavailable' as const; }
}

export async function identifyDirectory(input: FolderInput, previous?: ModelDirectory): Promise<ModelDirectory> {
  if ('kind' in input) {
    const same = previous?.handle && (previous.handle === input ||
      await input.isSameEntry(previous.handle).catch(() => false));
    return {id: same ? previous.id : randomUuid(), name: input.name, handle: input};
  }
  const name = input[0]?.webkitRelativePath?.split('/')[0];
  if (!name) throw new UiError(message('未选择任何模型文件。'));
  return {id: randomUuid(), name};
}

export async function readModelDirectory(input: FolderInput, signal: AbortSignal) {
  if (!('kind' in input)) return parseModelBatch(selectedFiles(input), signal);
  const files: ModelInputFile[] = [];
  const issues: ModelImportIssue[] = [];
  const pending = [{handle: input, prefix: ''}];
  while (pending.length) {
    signal.throwIfAborted();
    const {handle, prefix} = pending.pop()!;
    for await (const [name, child] of handle.entries()) {
      signal.throwIfAborted();
      const path = prefix + name;
      if (child.kind === 'directory') {
        pending.push({handle: child as ModelDirectoryHandle, prefix: path + '/'});
      } else {
        try { files.push({path, file: await child.getFile()}); }
        catch (error) {
          signal.throwIfAborted();
          if (error instanceof DOMException && error.name === 'NotAllowedError') throw error;
          issues.push({path, reason: errorNotice(error)});
        }
      }
    }
  }
  files.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
  const batch = await parseModelBatch(files, signal);
  batch.issues.push(...issues);
  return batch;
}
