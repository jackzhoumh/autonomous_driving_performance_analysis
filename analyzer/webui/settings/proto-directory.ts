import {directoryVersion,listProtos} from '../../../components/recording/proto-directory';
import { chooseButtonFile, pickerTime, selectedButtonFile, trackButtonWork } from '../logging/button-timing';
import { showStatus } from '../appearance';
import { message } from '../../../base/i18n/i18n';
import type { ProjectProtoInput } from '../../../components/contracts/types';
import { $, inputById, buttonById } from '../../../ui/ui';

export type ProtoDirectorySelection = Exclude<ProjectProtoInput, { issue: unknown }>;
type ReadableDirectory = FileSystemDirectoryHandle & {
  queryPermission?(options: { mode: 'read' }): Promise<PermissionState>;
  requestPermission?(options: { mode: 'read' }): Promise<PermissionState>;
};
type FolderPicker = (options: { mode: 'read'; id: string }) => Promise<ReadableDirectory>;
const permission = { mode: 'read' } as const;

async function directoryStore<T>(mode: IDBTransactionMode, operation: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const opening = indexedDB.open('century-control-analysis-proto-v1', 1);
  opening.onupgradeneeded = () => opening.result.createObjectStore('settings');
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    opening.onsuccess = () => resolve(opening.result);
    opening.onerror = () => reject(opening.error);
  });
  try {
    const transaction = db.transaction('settings', mode);
    const request = operation(transaction.objectStore('settings'));
    return await new Promise<T>((resolve, reject) => {
      transaction.oncomplete = () => resolve(request.result);
      transaction.onabort = () => reject(transaction.error ?? request.error);
    });
  } finally { db.close(); }
}

async function canRead(handle: ReadableDirectory) {
  try { return !handle.queryPermission || await handle.queryPermission(permission) === 'granted'; }
  catch { return false; }
}

/** The browser grant belongs to this installation, independently of portable analysis profiles. */
export class ProtoDirectory {
  private active?: ProtoDirectorySelection;
  private draft?: ProtoDirectorySelection;
  private revision = 0;
  private fallback = false;
  private memoryOnly = false;
  private readonly ready = directoryStore('readonly', store => store.get('directory')).then((handle?: ReadableDirectory) => {
    if (handle?.kind === 'directory') this.active = { name: handle.name, handle };
  }).catch(() => { /* The settings can still be used in the current page. */ });

  constructor() {
    const input = inputById('protoDirectoryFiles');
    $('chooseProtoDirectory').onclick = () => { void trackButtonWork(this.choose()); };
    $('clearProtoDirectory').onclick = () => this.clearDraft();
    $('authorizeProtoDirectory').onclick = () => { void trackButtonWork(this.authorize()); };
    input.onchange = () => selectedButtonFile(input, () => {
      const files = Array.from(input.files ?? []);
      const name = files[0]?.webkitRelativePath.split('/')[0];
      this.setDraft(name ? { name, files: files.filter(file => file.name.endsWith('.proto')).map(file => ({
        path: file.webkitRelativePath.split('/').slice(1).join('/'), file,
      })) } : undefined);
      input.value = '';
    });
  }

  begin() {
    const revision = ++this.revision;
    this.draft = this.active;
    this.render();
    void this.ready.then(() => {
      if (this.revision === revision) {
        this.draft = this.active;
        this.render();
      }
    });
  }

  clearDraft() { this.setDraft(undefined); }

  async selection() { await this.ready; return this.draft; }

  async input(selection?: ProtoDirectorySelection, useDraft = false): Promise<ProjectProtoInput | undefined> {
    await this.ready;
    const source = useDraft ? selection : this.active;
    if (!source || !('handle' in source) || await canRead(source.handle)) return source;
    return { name: source.name, issue: message('项目目录需要重新授权，使用录包定义。') };
  }

  async changedOnDisk(version:string|undefined,signal:AbortSignal) {
    const active=this.active;
    if (!active || !('handle' in active)) return false;
    if (!await canRead(active.handle)) return version!==undefined;
    if (version===undefined) return true;
    const files=await listProtos(active,{name:active.name,files:0,issues:[]},()=>signal.aborted);
    signal.throwIfAborted();
    return version!==directoryVersion(files);
  }

  refreshRequired(selection?: ProtoDirectorySelection) { return !!(selection || this.active); }

  selectionChanged(selection = this.draft) { return selection !== this.active; }

  async commit(selection?: ProtoDirectorySelection) {
    const previous = this.active;
    this.active = selection;
    this.memoryOnly = false;
    if (!(selection && 'handle' in selection) && !(previous && 'handle' in previous)) return;
    try {
      const handle = selection && 'handle' in selection ? selection.handle : undefined;
      if (handle) await directoryStore('readwrite', store => store.put(handle, 'directory'));
      else await directoryStore('readwrite', store => store.delete('directory'));
    } catch {
      this.memoryOnly = true;
      this.render();
    }
  }

  private setDraft(selection?: ProtoDirectorySelection) {
    this.revision++;
    this.memoryOnly = false;
    this.draft = selection;
    this.render();
  }

  private async choose() {
    const picker = (window as Window & { showDirectoryPicker?: FolderPicker }).showDirectoryPicker;
    if (!picker || this.fallback) { chooseButtonFile(inputById('protoDirectoryFiles')); return; }
    const revision = ++this.revision;
    try {
      const handle = await pickerTime(() => picker.call(window, { ...permission, id: 'century-project-proto' }));
      await this.ready;
      const active = this.active;
      const same = active && 'handle' in active && (active.handle === handle || await handle.isSameEntry?.(active.handle).catch(() => false));
      if (this.revision === revision) this.setDraft(same ? active : { name: handle.name, handle });
    } catch (reason) {
      if (this.revision !== revision || reason instanceof DOMException && reason.name === 'AbortError') return;
      this.fallback = true;
      showStatus('protoDirectoryStatus', message('目录授权不可用。再次选择目录可在当前页面读取。'));
    }
  }

  private async authorize() {
    const chosen = this.draft;
    if (!chosen || !('handle' in chosen)) return;
    try { await (chosen.handle as ReadableDirectory).requestPermission?.(permission); }
    catch { /* Keep the selected directory available for retry or replacement. */ }
    if (this.draft === chosen) this.render();
  }

  private render() {
    const selection = this.draft, authorize = $('authorizeProtoDirectory');
    showStatus('protoDirectoryName', selection ? message('{0}', selection.name) : message('未选择项目目录'));
    buttonById('clearProtoDirectory').disabled = !selection;
    authorize.hidden = true;
    if (this.memoryOnly) {
      showStatus('protoDirectoryStatus', message('浏览器未能保存目录设置。当前页面已应用。'));
    } else if (selection && 'files' in selection) {
      showStatus('protoDirectoryStatus', message('目录仅在当前页面有效。文件变动后请重新选择。'));
    } else {
      showStatus('protoDirectoryStatus');
    }
    if (!selection || !('handle' in selection)) return;
    void canRead(selection.handle).then(granted => {
      if (this.draft !== selection) return;
      authorize.hidden = granted;
      if (!granted) showStatus('protoDirectoryStatus', message('项目目录需要重新授权，使用录包定义。'));
    });
  }
}
