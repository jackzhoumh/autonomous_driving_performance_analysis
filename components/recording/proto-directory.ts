import {message, UiError, type UiMessage} from '../../base/i18n/i18n';
import type {ProjectProtoFile,ProjectProtoInput,ProjectProtoReport} from '../contracts/types';

type DirectoryEntries = FileSystemDirectoryHandle & {
  entries(): AsyncIterableIterator<[string, FileSystemDirectoryHandle | FileSystemFileHandle]>;
};
export function detail(copy: UiMessage, reason: unknown): UiMessage {
  return { ...copy, detail: reason instanceof Error ? reason.message : String(reason) };
}

export function checkCancelled(cancelled: () => boolean) {
  if (cancelled()) throw new UiError(message('操作已取消'));
}

export async function listProtos(input: ProjectProtoInput, report: ProjectProtoReport, cancelled: () => boolean) {
  if ('issue' in input) { report.issues.push(input.issue); return []; }
  if ('files' in input) return input.files;
  const files: ProjectProtoFile[] = [];
  const pending = [{ directory: input.handle, prefix: '' }];
  while (pending.length) {
    const { directory, prefix } = pending.pop()!;
    try {
      for await (const [name, entry] of (directory as DirectoryEntries).entries()) {
        checkCancelled(cancelled);
        const path = prefix + name;
        if (entry.kind === 'directory') {
          pending.push({ directory: entry as FileSystemDirectoryHandle, prefix: path + '/' });
        } else if (name.endsWith('.proto')) {
          try { files.push({ path, file: await (entry as FileSystemFileHandle).getFile() }); }
          catch (reason) { report.issues.push(detail(message('无法读取项目协议 {0}', path), reason)); }
        }
      }
    } catch (reason) {
      checkCancelled(cancelled);
      report.issues.push(detail(message('无法读取项目目录 {0}', prefix || input.name), reason));
    }
  }
  return files;
}

/** Local metadata only. Never include directory handles or absolute paths in settings. */
export function directoryVersion(files:readonly ProjectProtoFile[]) {
  return JSON.stringify(files.map(({path,file})=>[path,file.size,(file as File).lastModified])
      .sort(([a],[b])=>String(a).localeCompare(String(b))));
}
