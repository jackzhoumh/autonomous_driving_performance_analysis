import type {IndexedMessage, Message} from '../../components/contracts/types';

/** Subset of the scalar projection already visited by the recording scan. Numeric
 * columns use NaN for absence. Enums, strings and booleans keep their exact type.
 * Unsupported paths and values fall back to the ordinary file projection. */
export class ScalarIndex {
  private readonly keys:string[][];
  private readonly rows = new WeakMap<IndexedMessage,number>();
  private readonly pages:Float64Array[] = [];
  private readonly types: Uint8Array[] = [];
  private readonly symbols: (string|boolean|undefined)[] = [undefined];
  private readonly codes = new Map<string|boolean,number>();
  private size = 0;
  private bytes = 0;
  private readonly stride: number;
  private readonly pageSize = 512;

  constructor(readonly paths:readonly string[], private readonly limit:number) {
    this.keys = paths.map(path=>path.split('.'));
    this.stride = paths.length;
  }
  get available() { return this.bytes < this.limit; }

  capture(ref:IndexedMessage, data:Message) {
    if (!this.available) return;
    const offset = (this.size % this.pageSize) * this.stride;
    if (!offset && this.pages.length === this.size / this.pageSize) {
      const page = new Float64Array(this.pageSize*this.stride);
      this.pages.push(page);
      this.types.push(new Uint8Array(page.length));
      this.bytes += page.byteLength + page.length;
    }
    const page = this.pages.at(-1)!;
    const types = this.types.at(-1)!;
    for (let j=0; j<this.stride; j++) {
      let value:any = data;
      for (const key of this.keys[j]) {
        if (value == null) { value=undefined; break; }
        value=value[key];
      }
      types[offset+j] = 0;
      page[offset+j] = typeof value==='number' ? value : NaN;
      if (value == null || Number.isFinite(value)) continue;
      if (typeof value!=='boolean' && !(typeof value==='string' && value.length<=128)) {
        return;
      }
      let code = this.codes.get(value);
      if (!code) {
        if (this.symbols.length >= 256) return;
        code = this.symbols.push(value)-1;
        this.codes.set(value,code);
      }
      types[offset+j]=code;
    }
    this.rows.set(ref,this.size++);
    this.bytes += 40;
  }
  read(ref:IndexedMessage) {
    const index = this.rows.get(ref);
    if (index === undefined) return;
    const page = this.pages[Math.floor(index / this.pageSize)];
    const types=this.types[Math.floor(index / this.pageSize)];
    const offset = (index % this.pageSize)*this.stride;
    const data:Message = Object.create(null);
    for (let j=0;j<this.stride;j++) {
      const n = page[offset+j];
      const value = Number.isFinite(n) ? n : this.symbols[types[offset+j]];
      if (value === undefined) continue;
      const parts=this.keys[j];
      let owner=data;
      for (let k=0;k<parts.length-1;k++) owner=owner[parts[k]] ??= Object.create(null);
      owner[parts[parts.length-1]]=value;
    }
    return data;
  }
}
