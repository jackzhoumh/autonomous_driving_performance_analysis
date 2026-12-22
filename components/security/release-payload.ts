/** Public boot metadata describes decoded byte counts, including binary members. */
export interface WorkerAssets {
  binaries?: {id:string; tools:('analysis'|'conversion')[]; bytes:Uint8Array<ArrayBuffer>}[];
  logging?: string;
  glogWasm?: Uint8Array<ArrayBuffer>;
  analysis: string;
  conversion: string;
  recordWasm: Uint8Array<ArrayBuffer>;
  solverWasm: Uint8Array<ArrayBuffer>;
}
export const featureIds = ['plot','diagram','rails'] as const;
export type FeatureId = typeof featureIds[number];
export interface BusinessPayload extends WorkerAssets { body: string; css: string; js: string; features?: Partial<Record<FeatureId,string>>; }
export type Expand = (compressed: Uint8Array<ArrayBuffer>, length: number) => Promise<Uint8Array<ArrayBuffer>>;

export interface MascotModelFileEntry {
  path: string;
  bytes: Uint8Array<ArrayBuffer>;
}

export interface MascotModelPack {
  entryFile: string;
  files: MascotModelFileEntry[];
}

export interface MascotPanelPayload {
  js: string;
  catalogJson: string;
}

export interface MascotBuildPayload {
  panelJs: string;
  catalogJson: string;
  runtimeJs: string;
  models: Record<string, MascotModelPack>;
}

// Printable ASCII except double quote, backslash and '<'. Safe in JSON inside HTML script raw text.
const alphabet = Array.from({ length: 94 }, (_, i) => String.fromCharCode(33 + i))
  .filter(c => c !== '"' && c !== '\\' && c !== '<').join('');

export function encode91(bytes: Uint8Array): string {
  const parts: string[] = [];
  let bits = 0, queue = 0, part = '';
  for (const byte of bytes) {
    queue |= byte << bits; bits += 8;
    if (bits <= 13) continue;
    const width = (queue & 8191) > 88 ? 13 : 14;
    const word = queue & ((1 << width) - 1);
    part += alphabet[word % 91] + alphabet[Math.floor(word / 91)];
    bits -= width; queue >>>= width;
    if (part.length >= 8192) { parts.push(part); part = ''; }
  }
  if (bits) {
    part += alphabet[queue % 91];
    if (bits > 7 || queue > 90) part += alphabet[Math.floor(queue / 91)];
  }
  return parts.join('') + part;
}

export function decode91(text: string, length: number): Uint8Array<ArrayBuffer> {
  if (typeof text !== 'string' || !Number.isSafeInteger(length) || length < 0 || length > text.length)
    throw Error('Invalid encoded section length');
  const table = new Int16Array(128).fill(-1);
  for (let i = 0; i < alphabet.length; i++) table[alphabet.charCodeAt(i)] = i;
  const bytes = new Uint8Array(length);
  let first = -1, offset = 0, bits = 0, queue = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i), digit = table[c];
    if (c > 126 || digit < 0) throw Error('Invalid section alphabet');
    if (first < 0) { first = digit; continue; }
    const word = first + digit * 91;
    queue |= word << bits; bits += (word & 8191) > 88 ? 13 : 14; first = -1;
    while (bits >= 8) { bytes[offset++] = queue & 255; queue >>>= 8; bits -= 8; }
  }
  if (first >= 0) {
    if (!bits || first >>> (8 - bits)) throw Error('Invalid section tail');
    bytes[offset++] = queue | (first << bits);
  }
  if (offset !== length) throw Error('Incorrect encoded section length');
  return bytes;
}

export function packBusiness(p: BusinessPayload): Uint8Array<ArrayBuffer> {
  const utf8 = new TextEncoder();
  const members = [p.body, p.css, p.js, p.analysis, p.conversion].map(s => utf8.encode(s)).concat(p.recordWasm, p.solverWasm);
  if (p.logging !== undefined || p.glogWasm !== undefined) {
    if (!p.logging || !p.glogWasm?.length) throw Error('Incomplete logging assets');
    members.push(utf8.encode(p.logging), p.glogWasm);
  }
  const features = featureIds.filter(id=>p.features?.[id] !== undefined);
  if (p.binaries?.length || features.length) {
    if (!p.logging) throw Error('Missing logging section before binary directory');
    const binaries = p.binaries ?? [];
    members.push(utf8.encode(JSON.stringify(binaries.map(({id,tools})=>({id,tools})))));
    for (const binary of binaries) members.push(binary.bytes);
    if (features.length) {
      members.push(utf8.encode(JSON.stringify(features)));
      for (const id of features) members.push(utf8.encode(p.features![id]));
    }
  }
  const bytes = new Uint8Array(members.reduce((size, item) => size + 4 + item.length, 0));
  const view = new DataView(bytes.buffer);
  let offset = 0;
  for (const member of members) {
    view.setUint32(offset, member.length, true);
    bytes.set(member, offset + 4); offset += 4 + member.length;
  }
  return bytes;
}

export function readBusiness(bytes: Uint8Array): BusinessPayload {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const utf8 = new TextDecoder('utf-8', { fatal: true });
  let offset = 0;
  const member = () => {
    if (offset + 4 > bytes.length) throw Error('Truncated section header');
    const size = view.getUint32(offset, true); offset += 4;
    if (size > bytes.length - offset) throw Error('Truncated section member');
    const value = bytes.subarray(offset, offset + size); offset += size; return value;
  };
  const text = () => utf8.decode(member());
  const result: BusinessPayload = { body: text(), css: text(), js: text(), analysis: text(), conversion: text(),
    recordWasm: member().slice(), solverWasm: member().slice() };
  if (offset < bytes.length) { result.logging = text(); result.glogWasm = member().slice(); }
  if (offset < bytes.length) {
    const directory:unknown = JSON.parse(text());
    if (!Array.isArray(directory) || (!directory.length && offset === bytes.length)) throw Error('Invalid binary directory');
    const seen = new Set<string>();
    result.binaries = directory.map(({id,tools})=>{
      if (typeof id !== 'string' || !/^[a-f0-9]{64}$/.test(id) || seen.has(id) ||
          !Array.isArray(tools) || !tools.length || tools.some(t=>t!=='analysis' && t!=='conversion')) {
        throw Error('Invalid worker binary entry');
      }
      seen.add(id);
      return {id,tools,bytes:member().slice()};
    });
  }
  if (offset < bytes.length) {
    const ids: unknown = JSON.parse(text());
    if (!Array.isArray(ids) || !ids.length || new Set(ids).size !== ids.length || ids.some(id=>!featureIds.includes(id)))
      throw Error('Invalid inline feature directory');
    result.features = Object.fromEntries(ids.map(id=>[id,text()]));
  }
  if (offset !== bytes.length) throw Error('Unexpected trailing section data');
  return result;
}

export function packMascotPanel(panel: MascotPanelPayload): Uint8Array<ArrayBuffer> {
  const utf8 = new TextEncoder();
  const jsBytes = utf8.encode(panel.js);
  const catalogBytes = utf8.encode(panel.catalogJson);
  const out = new Uint8Array(8 + jsBytes.length + catalogBytes.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, jsBytes.length, true);
  out.set(jsBytes, 4);
  view.setUint32(4 + jsBytes.length, catalogBytes.length, true);
  out.set(catalogBytes, 8 + jsBytes.length);
  return out;
}

export function readMascotPanel(bytes: Uint8Array): MascotPanelPayload {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const utf8 = new TextDecoder('utf-8', { fatal: true });
  if (bytes.length < 8) throw Error('Truncated mascot panel section');
  const jsSize = view.getUint32(0, true);
  if (4 + jsSize + 4 > bytes.length) throw Error('Truncated mascot panel script');
  const js = utf8.decode(bytes.subarray(4, 4 + jsSize));
  const catalogOffset = 4 + jsSize;
  const catalogSize = view.getUint32(catalogOffset, true);
  if (catalogOffset + 4 + catalogSize !== bytes.length) throw Error('Truncated mascot catalog');
  const catalogJson = utf8.decode(bytes.subarray(catalogOffset + 4, catalogOffset + 4 + catalogSize));
  return { js, catalogJson };
}

export function packModelPack(pack: MascotModelPack): Uint8Array<ArrayBuffer> {
  const utf8 = new TextEncoder();
  const header = utf8.encode(JSON.stringify({
    entryFile: pack.entryFile,
    paths: pack.files.map(file => file.path),
  }));
  const members: Uint8Array[] = [header, ...pack.files.map(file => file.bytes)];
  const out = new Uint8Array(members.reduce((sum, item) => sum + 4 + item.length, 0));
  const view = new DataView(out.buffer);
  let offset = 0;
  for (const item of members) {
    view.setUint32(offset, item.length, true);
    out.set(item, offset + 4);
    offset += 4 + item.length;
  }
  return out;
}

export function readModelPack(bytes: Uint8Array): MascotModelPack {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const utf8 = new TextDecoder('utf-8', { fatal: true });
  let offset = 0;
  const nextMember = () => {
    if (offset + 4 > bytes.length) throw Error('Truncated mascot model header');
    const size = view.getUint32(offset, true);
    offset += 4;
    if (size > bytes.length - offset) throw Error('Truncated mascot model member');
    const slice = bytes.subarray(offset, offset + size);
    offset += size;
    return slice;
  };
  const meta = JSON.parse(utf8.decode(nextMember())) as { entryFile?: unknown; paths?: unknown };
  if (typeof meta.entryFile !== 'string' || !Array.isArray(meta.paths) || meta.paths.some(p => typeof p !== 'string')) {
    throw Error('Invalid mascot model pack directory');
  }
  const files: MascotModelFileEntry[] = (meta.paths as string[]).map(filePath => ({
    path: filePath,
    bytes: nextMember().slice(),
  }));
  if (offset !== bytes.length) throw Error('Unexpected trailing mascot model data');
  return { entryFile: meta.entryFile, files };
}
