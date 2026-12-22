import {workerBytes} from '../../base/worker-binaries';
import createCodec from './prebuilt/record_codec.mjs';

declare const __OFFLINE_PRODUCT__: boolean;
let ready: ReturnType<typeof start> | undefined;
const utf8 = new TextDecoder();
async function start() {
  const binary = typeof __OFFLINE_PRODUCT__ !== 'undefined' && __OFFLINE_PRODUCT__ ?
    await workerBytes(require('./prebuilt/record_codec.wasm')) :
    await (await import('node:fs/promises')).readFile(new URL('./prebuilt/record_codec.wasm',import.meta.url));
  const wasm = await createCodec({wasmBinary:binary, printErr:()=>{}});
  const schemas = new Map<string,number>();
  // These bridge calls are synchronous. The module owns one reusable buffer for ordinary messages.
  const scratchLimit = 128 * 1024;
  let scratch = 0;
  function withBytes<T>(data:Uint8Array, operation:(ptr:number) => T) {
    const pooled = data.length <= scratchLimit;
    if (pooled && !scratch) scratch = wasm._malloc(scratchLimit);
    const ptr = pooled ? scratch : wasm._malloc(data.length);
    if (!ptr) throw Error('record codec allocation failed');
    try { wasm.HEAPU8.set(data,ptr); return operation(ptr); }
    finally { if (!pooled) wasm._free(ptr); }
  }
  return {
    checkZstd(bytes:Uint8Array) {
      if (!withBytes(bytes,p=>wasm._adpa_zstd_frame(p,bytes.length))) throw Error('Invalid ZSTD frame length or trailing data');
    },
    readChunk(bytes: Uint8Array) {
      const count = withBytes(bytes,p => wasm._adpa_read_chunk(p,bytes.length) as number);
      if (count < 0) throw new Error('Invalid record ChunkBody');
      const start = wasm._adpa_spans() / 4;
      const spans: Uint32Array = wasm.HEAPU32;
      const topics=new Map<string,string>();
      return Array.from({length:count},(_, entry) => {
        const i = start + entry * 6;
        const text = spans[i]!, data = spans[i+4]!;
        const name=utf8.decode(bytes.subarray(text,text+spans[i+1]!));
        const channel=topics.get(name) ?? name;
        if (topics.size<4096) topics.set(channel,channel);
        return {channel,
          time:(BigInt(spans[i+3]!) << 32n) | BigInt(spans[i+2]!),
          data:bytes.subarray(data,data+spans[i+5]!), entry};
      });
    },
    writeChunk(rows: readonly {channel_name:string; time:string; content:Uint8Array}[]) {
      // A ChunkBody contains one repeated field. Concatenating encoded runs keeps its wire bytes exact.
      const parts: Uint8Array[] = [];
      let total = 0;
      for (let first = 0; first < rows.length;) {
        wasm._adpa_begin_chunk();
        let rawBytes = 0, index = first;
        while (index < rows.length && index - first < 32) {
          const row = rows[index]!;
          if (index > first && rawBytes + row.content.length > 128 * 1024) break;
          const time = BigInt(row.time);
          withBytes(row.content, p => wasm.ccall('adpa_add_message','number',
            ['string','number','number','number','number'],
            [row.channel_name,Number(time & 0xffffffffn),Number(time >> 32n),p,row.content.length]));
          rawBytes += row.content.length;
          index++;
        }
        const ptr = wasm._adpa_chunk_bytes(), size = wasm._adpa_chunk_size();
        parts.push((wasm.HEAPU8 as Uint8Array).slice(ptr, ptr + size));
        total += size;
        first = index;
      }
      const encoded = new Uint8Array(total);
      let offset = 0;
      for (const part of parts) { encoded.set(part, offset); offset += part.length; }
      return encoded;
    },
    validate(name:string, descriptor:Uint8Array, key:string, bytes:Uint8Array, evidence:boolean) {
      let schema = schemas.get(key);
      if (schema) schemas.delete(key);
      else {
        schema = withBytes(descriptor,p => wasm.ccall('adpa_schema','number',
          ['number','number','string'],[p,descriptor.length,name])) as number;
        if (!schema) throw Error('Invalid Protobuf descriptor: '+name);
      }
      schemas.set(key,schema);
      if (schemas.size > 64) {
        const oldest = schemas.keys().next().value!;
        wasm._adpa_free_schema(schemas.get(oldest));
        schemas.delete(oldest);
      }
      const result = withBytes(bytes,p => wasm._adpa_validate(schema,p,bytes.length,evidence ? 1 : 0));
      if (result !== 1) throw Error(result === -2 ? 'Missing required Protobuf field' :
          result === -3 ? 'Unknown Protobuf field or wire type' : 'Invalid Protobuf payload');
    },
  };
}
export function recordCodec() { return ready ??= start().catch(error => {ready = undefined; throw error;}); }
