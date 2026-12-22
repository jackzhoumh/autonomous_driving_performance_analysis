import Dexie from 'dexie';
import type {OutputStream} from './conversion-writers';

export interface ConversionResultFile { path: string; blob: Blob; }
interface ResultOutput extends OutputStream { finish():Promise<Blob>; close():void; }
interface SyncFile {
  write(bytes:Uint8Array, options:{at:number}):number;
  flush():void;
  close():void;
}
type WorkerFile = FileSystemFileHandle & {createSyncAccessHandle():Promise<SyncFile>};
const partSize = 2 * 1024 * 1024;
const tempName = /^adpa-conversion-[a-f0-9-]{36}$/;
async function privateDirectory() {
  if (typeof navigator === 'undefined' || !navigator.storage?.getDirectory) return undefined;
  try { return await navigator.storage.getDirectory(); }
  catch { return undefined; }
}

export async function deleteConversionStore(name: string) {
  if (!tempName.test(name)) throw Error('Invalid conversion store name');
  const opfs = await privateDirectory();
  if (opfs) {
    try { await opfs.removeEntry(name,{recursive:true}); }
    catch (error) { if ((error as DOMException).name !== 'NotFoundError') throw error; }
  }
  await Dexie.delete(name);
}

export async function cleanInterruptedConversions() {
  if (!navigator.locks) return;
  const names = new Set<string>();
  if (indexedDB.databases) for (const {name} of await indexedDB.databases()) {
    if (name && tempName.test(name)) names.add(name);
  }
  const root = await privateDirectory() as (FileSystemDirectoryHandle & {keys(): AsyncIterable<string>}) | undefined;
  if (root?.keys) for await (const name of root.keys()) if (tempName.test(name)) names.add(name);
  for (const name of names) {
    await navigator.locks.request(name,{ifAvailable:true},async lock => {
      if (lock) await deleteConversionStore(name);
    });
  }
}

class PrivateOutput implements ResultOutput {
  private offset = 0;
  private access?: SyncFile;
  private handle?: FileSystemFileHandle;
  constructor(private directory: FileSystemDirectoryHandle, private name: string) {}
  position() { return BigInt(this.offset); }
  private async file() {
    if (!this.access) {
      const handle = await this.directory.getFileHandle(this.name,{create:true}) as WorkerFile;
      this.handle = handle;
      this.access = await handle.createSyncAccessHandle();
    }
    return this.access;
  }
  private async put(data: Uint8Array, offset: number) {
    const file = await this.file();
    for (let i = 0; i < data.length;) {
      const written = file.write(data.subarray(i),{at:offset + i});
      if (written <= 0) throw Error('Incomplete OPFS write');
      i += written;
    }
  }
  async write(bytes: Uint8Array) {
    await this.put(bytes,this.offset);
    this.offset += bytes.length;
  }
  async replaceHeader(bytes: Uint8Array) { await this.put(bytes,0); }
  close() { this.access?.close(); this.access = undefined; }
  async finish() {
    await this.file();
    this.access!.flush();
    this.close();
    const file = await this.handle!.getFile();
    // A consumed stream creates an independent browser blob. OPFS can then
    // release the temporary input without a second file-sized JS byte array.
    if (typeof Response !== 'undefined' && typeof file.stream==='function') {
      const blob=await new Response(file.stream(),{headers:{'Content-Type':'application/octet-stream'}}).blob();
      if (blob.size!==file.size) throw Error('Incomplete OPFS snapshot');
      return blob;
    }
    const chunks: Blob[] = [];
    // Returned downloads must survive deletion of the job's temporary directory.
    for (let at = 0; at < file.size; at += partSize) {
      chunks.push(new Blob([await file.slice(at,at+partSize).arrayBuffer()]));
    }
    return new Blob(chunks,{type:'application/octet-stream'});
  }
}

class DatabaseOutput implements ResultOutput {
  private offset = 0n;
  private next = 0;
  private buffered = 0;
  private parts: Blob[] = [];
  constructor(private db: Dexie, private id: number) {}
  position() { return this.offset; }
  async write(bytes: Uint8Array) {
    this.offset += BigInt(bytes.length);
    this.parts.push(new Blob([bytes as Uint8Array<ArrayBuffer>]));
    this.buffered += bytes.length;
    if (!this.next || this.buffered >= partSize) await this.flush();
  }
  private async flush() {
    if (!this.parts.length) return;
    // Some WebKit stores accept binary buffers but reject Blob values inside a Worker.
    const part = await new Blob(this.parts).arrayBuffer();
    await this.db.table('parts').put(part, [this.id, this.next]);
    this.next++;
    this.parts = [];
    this.buffered = 0;
  }
  async replaceHeader(bytes: Uint8Array) {
    await this.db.table('parts').put(Uint8Array.from(bytes).buffer, [this.id,0]);
  }
  close() {}
  async finish() {
    await this.flush();
    const parts = await this.db.table<Blob | ArrayBuffer>('parts').where(':id')
      .between([this.id,0],[this.id,this.next]).toArray();
    return new Blob(parts,{type:'application/octet-stream'});
  }
}

export class ConversionStore {
  private outputs = new Map<string, ResultOutput>();
  private constructor(private db?: Dexie, private directory?: FileSystemDirectoryHandle) {}
  static async open(name: string) {
    if (!tempName.test(name)) throw Error('Invalid conversion store name');
    const root = await privateDirectory();
    if (root) {
      try {
        const directory = await root.getDirectoryHandle(name,{create:true});
        const probe = await directory.getFileHandle('probe',{create:true}) as WorkerFile;
        const access = await probe.createSyncAccessHandle();
        access.close();
        await directory.removeEntry('probe');
        return new ConversionStore(undefined,directory);
      } catch {
        try { await root.removeEntry(name,{recursive:true}); } catch { /* No OPFS allocation. */ }
      }
    }
    const db = new Dexie(name);
    db.version(1).stores({parts:''});
    await db.open();
    return new ConversionStore(db);
  }
  create(path: string) {
    const id = this.outputs.size;
    const output = this.directory ? new PrivateOutput(this.directory,String(id)) : new DatabaseOutput(this.db!,id);
    this.outputs.set(path,output);
    return output;
  }
  async results() {
    const result: ConversionResultFile[] = [];
    for (const [path,output] of this.outputs) result.push({path, blob:await output.finish()});
    return result;
  }
  close() {
    for (const output of this.outputs.values()) output.close();
    this.db?.close();
  }
}
