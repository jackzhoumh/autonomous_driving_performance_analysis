import { message, UiError, type UiMessage } from '../../../base/i18n/i18n';
import { detectRecording, type ConversionInput, type InputKind } from '../../../components/conversion/conversion-options';
import type { ConversionResultFile } from '../../../components/conversion/conversion-store';

export function relativeName(file: File) {
  return file.webkitRelativePath?.split('/').slice(1).join('/') || file.name;
}
const recordSegment = /\.record(?:\.\d+)?$/;
const comparePaths = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
export function directoryRecords(files: File[], recursive: boolean, includeMcap = false) {
  return files.filter(f => (recordSegment.test(f.name) || (includeMcap && /\.mcap$/i.test(f.name))) && (recursive || !relativeName(f).includes('/')))
    .sort((a,b) => comparePaths(relativeName(a), relativeName(b)));
}
interface LocatedFile { file: File; path: string }
export type RecordingGroup = { name: string; kind: InputKind; files: LocatedFile[] } | { issue: UiMessage };

export function pickedRecordings(files: File[], directory: boolean, recursive: boolean): RecordingGroup[] {
  if (!files.length) return [];
  if (!directory) return files.map(file => ({ name: file.name, kind: 'file', files: [{ file, path: file.name }] }));
  const name = files[0].webkitRelativePath?.split('/')[0] || '';
  return [{ name, kind: 'directory', files: directoryRecords(files, recursive).map(file => ({ file, path: relativeName(file) })) }];
}

function inputFailure(kind: InputKind | undefined, name: string, path: string, reason: unknown): UiMessage {
  const detail = reason instanceof Error ? reason.message : String(reason);
  if (!kind) return { ...message('无法读取拖入项「{0}」。请通过「添加文件」或「添加文件夹」重新选择。', name || message('未命名项目')), detail };
  const problem = reason instanceof UiError && reason.notice.key === '无法识别录包文件 {0}'
    ? message('无法识别录包文件 {0}', path) : message('无法读取「{0}」', path);
  const notice = kind === 'directory'
    ? message('文件夹「{0}」未加入。{1}。请点击「添加文件夹」重新选择原目录。', name || message('所选文件夹'), problem)
    : message('文件「{0}」未加入。{1}。请点击「添加文件」重新选择。', name, problem);
  return { ...notice, detail };
}

type DirectoryHandle = FileSystemDirectoryHandle & { values(): AsyncIterable<FileSystemFileHandle | DirectoryHandle> };
type LegacyEntry = FileSystemDirectoryEntry | FileSystemFileEntry;
type DropEntry = DirectoryHandle | FileSystemFileHandle | LegacyEntry;
type DropItem = DataTransferItem & { getAsFileSystemHandle?(): Promise<DirectoryHandle | FileSystemFileHandle | null> };
const isFolder = (entry: DropEntry): entry is DirectoryHandle | FileSystemDirectoryEntry =>
  'kind' in entry ? entry.kind === 'directory' : entry.isDirectory;
const entryFile = (entry: FileSystemFileHandle | FileSystemFileEntry) =>
  'getFile' in entry ? entry.getFile() : new Promise<File>((resolve, reject) => entry.file(resolve, reject));

async function* children(directory: DirectoryHandle | FileSystemDirectoryEntry): AsyncGenerator<DropEntry> {
  if ('values' in directory) { yield* directory.values(); return; }
  const reader = directory.createReader();
  for (;;) {
    const entries = await new Promise<FileSystemEntry[]>((resolve, reject) => reader.readEntries(resolve, reject));
    if (!entries.length) return;
    yield* entries as (FileSystemDirectoryEntry | FileSystemFileEntry)[];
  }
}

async function readDropItem(item: DropItem, recursive: boolean, cancelled: () => boolean): Promise<RecordingGroup> {
  let name = '', location = '', kind: InputKind | undefined;
  const files: LocatedFile[] = [];
  function check() { if (cancelled()) throw new DOMException('Cancelled', 'AbortError'); }
  async function visit(directory: DirectoryHandle | FileSystemDirectoryEntry, prefix: string) {
    const directoryPath = prefix ? name + '/' + prefix : name;
    location = directoryPath;
    for await (const child of children(directory)) {
      check();
      const path = prefix ? prefix + '/' + child.name : child.name;
      location = name + '/' + path;
      if (isFolder(child)) {
        if (recursive) await visit(child, path);
      } else if (recordSegment.test(child.name)) {
        files.push({ file: await entryFile(child), path });
      }
      check();
      location = directoryPath;
    }
  }
  try {
    // All three accessors must be called in the drop event's readable turn.
    const file = item.getAsFile();
    let legacy: LegacyEntry | null = null;
    try { legacy = item.webkitGetAsEntry?.() as LegacyEntry | null; } catch { /* A native handle can still be readable. */ }
    name = location = legacy?.name || file?.name || '';
    if (legacy) kind = legacy.isDirectory ? 'directory' : 'file';
    const entry = await item.getAsFileSystemHandle?.() ?? legacy;
    check();
    name = location = entry?.name || name;
    if (entry && isFolder(entry)) {
      kind = 'directory';
      await visit(entry, '');
      files.sort((a, b) => comparePaths(a.path, b.path));
    } else {
      const selected = file ?? (entry && await entryFile(entry));
      if (!selected) throw Error('Missing dropped file');
      kind = 'file';
      files.push({ file: selected, path: selected.name });
    }
    return { name, kind, files };
  } catch (reason) {
    check();
    return { issue: inputFailure(kind, name, location, reason) };
  }
}

export async function droppedRecordings(transfer: DataTransfer, recursive: boolean, cancelled: () => boolean) {
  const items = Array.from(transfer.items).filter(item => item.kind === 'file');
  if (!items.length) return pickedRecordings(Array.from(transfer.files), false, recursive);
  // Start every handle request before awaiting any of them. Return roots in drag order.
  return Promise.all(items.map(item => readDropItem(item, recursive, cancelled)));
}

export async function inspectRecordingGroups(groups: RecordingGroup[], cancelled: () => boolean) {
  type Recording = ConversionInput & { file: File; displayPath: string };
  const files: Recording[] = [], issues: UiMessage[] = [];
  for (const group of groups) {
    if (cancelled()) throw new DOMException('Cancelled', 'AbortError');
    if ('issue' in group) { issues.push(group.issue); continue; }
    const { kind, name } = group;
    if (!group.files.length) {
      issues.push(message('文件夹「{0}」中未找到匹配的 record 分段。', name || message('所选文件夹')));
      continue;
    }
    const staged: Recording[] = [];
    let displayPath = name;
    try {
      for (const { file, path } of group.files) {
        if (cancelled()) throw new DOMException('Cancelled', 'AbortError');
        displayPath = kind === 'directory' && name ? name + '/' + path : path;
        staged.push({ file, kind, path, displayPath, format: await detectRecording(file) });
      }
    } catch (reason) {
      if (cancelled()) throw reason;
      issues.push(inputFailure(kind, name, displayPath, reason));
      continue;
    }
    for (const entry of staged) files.push(entry);
  }
  return { files, issues };
}
async function existingFile(dir: FileSystemDirectoryHandle, name: string) {
  try { return await dir.getFileHandle(name); }
  catch (error) {
    if ((error as DOMException).name === 'NotFoundError') return;
    if ((error as DOMException).name === 'TypeMismatchError') throw new UiError(message('输出目标已存在 {0}', name));
    throw error;
  }
}
type Created = { dir: FileSystemDirectoryHandle; name: string; handle: FileSystemHandle; size?: number; modified?: number };
export async function publishConversion(root: FileSystemDirectoryHandle, files: ConversionResultFile[], signal: AbortSignal) {
  const created: Created[] = [];
  async function parent(parts: string[], create: boolean) {
    let dir = root;
    for (const name of parts) {
      signal.throwIfAborted();
      try { dir = await dir.getDirectoryHandle(name); }
      catch (error) {
        if ((error as DOMException).name !== 'NotFoundError') throw error;
        if (!create) return;
        const next = await dir.getDirectoryHandle(name, { create: true });
        created.push({ dir, name, handle: next }); dir = next;
      }
    }
    return dir;
  }
  const plans = files.map(file => {
    const parts = file.path.split('/');
    if (parts.some(p => !p || p === '.' || p === '..' || p.includes('\\'))) throw new UiError(message('无效输出路径 {0}', file.path));
    return { file, name: parts.pop()!, parts };
  });
  try {
    for (const { file, name, parts } of plans) {
      const dir = await parent(parts, false);
      if (dir && await existingFile(dir, name)) throw new UiError(message('输出目标已存在 {0}', file.path));
    }
    for (const { file, name, parts } of plans) {
      const dir = (await parent(parts, true))!;
      signal.throwIfAborted();
      if (await existingFile(dir, name)) throw new UiError(message('输出目标已存在 {0}', file.path));
      const handle = await dir.getFileHandle(name, { create: true }), before = await handle.getFile();
      if (before.size) throw new UiError(message('输出目标已存在 {0}', file.path));
      const item: Created = { dir, name, handle, size: before.size, modified: before.lastModified }; created.push(item);
      const stream = await handle.createWritable();
      await file.blob.stream().pipeTo(stream, { signal });
      const finished = await handle.getFile(); item.size = finished.size; item.modified = finished.lastModified;
    }
    signal.throwIfAborted();
  } catch (error) {
    const leftovers: string[] = [];
    for (const item of created.reverse()) {
      try {
        const handle = item.handle.kind === 'file' ? await item.dir.getFileHandle(item.name) : await item.dir.getDirectoryHandle(item.name);
        if (!await handle.isSameEntry(item.handle)) { leftovers.push(item.name); continue; }
        if (handle.kind === 'file') {
          const current = await (handle as FileSystemFileHandle).getFile();
          if (current.size !== item.size || current.lastModified !== item.modified) { leftovers.push(item.name); continue; }
        }
        await item.dir.removeEntry(item.name);
      } catch (reason) { if ((reason as DOMException).name !== 'NotFoundError') leftovers.push(item.name); }
    }
    if (leftovers.length) throw new UiError(message('保存中断，需检查以下输出项 {0}', leftovers.join(', ')));
    throw error;
  }
}
