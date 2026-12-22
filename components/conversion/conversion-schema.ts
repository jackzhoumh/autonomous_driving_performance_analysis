import protobuf from 'protobufjs';
import descriptor from 'protobufjs/ext/descriptor/index.js';
import planningRoots from './century-planning-roots';
import { recordType, type RecordedFile } from '../recording/readers';
import type { Channel, MessageRef } from '../contracts/types';
import { message, UiError, type UiMessage } from '../../base/i18n/i18n';
import {resolveConflicts, type Candidate, type DescriptorConflict, type DescriptorResolution} from './descriptor-resolution';
import {recordCodec} from '../recording/record-codec';
import {digestHex} from '../security/crypto-platform';

const descriptorTypes = descriptor as unknown as Record<string, protobuf.Type>;
const fileType = descriptorTypes.FileDescriptorProto;
const treeType = recordType('ProtoDesc');
type Proto = Record<string, any>;
type FileDefinition = { proto: Proto; bytes: Uint8Array };
type Definition = { file: FileDefinition; proto: Proto; enumeration: boolean };
type Contract = { properties: string; members: Map<string, string>; required: Set<string>; enumNumbers?: Map<string, number> };

export function sameBytes(a: Uint8Array, b: Uint8Array) {
  return a.length === b.length && a.every((v, i) => v === b[i]);
}
function bad(name: string, reason: string | UiMessage): never {
  throw new UiError(message('无效的消息定义 {0} · {1}', name, reason));
}
function readFiles(bytes: Uint8Array, cyber: boolean): Uint8Array[] {
  if (cyber) {
    const out: Uint8Array[] = [];
    const pending: Proto[] = [treeType.decode(bytes)];
    while (pending.length) {
      const node = pending.pop()!;
      out.push(node.desc);
      pending.push(...node.dependencies);
    }
    return out;
  }
  const input = protobuf.Reader.create(bytes), out: Uint8Array[] = [];
  while (input.pos < input.len) {
    const tag = input.uint32();
    if (tag === 10) out.push(input.bytes()); else input.skipType(tag & 7);
  }
  return out;
}
function kindOptions(type: string, value?: Proto) {
  return value ? Array.from(descriptorTypes[type].encode(value).finish()).join(',') : '';
}
function fieldsIn(proto: Proto, file: FileDefinition, prefix: string, defs: Map<string, Definition>) {
  for (const field of [...(proto.field ?? []), ...(proto.extension ?? [])]) {
    if (field.number < 1 || field.number > 536870911)
      bad(file.proto.name, message('无效的 Protobuf 字段号 {0}', field.number));
  }
  for (const [entries, enumeration] of [[proto.enumType, true], [proto.messageType ?? proto.nestedType, false]] as const) {
    for (const child of entries ?? []) {
      const name = prefix ? prefix + '.' + child.name : child.name;
      if (defs.has(name)) bad(name, 'duplicate type');
      defs.set(name, { file, proto: child, enumeration });
      if (!enumeration) fieldsIn(child, file, name, defs);
    }
  }
}
function decoderFor(name: string, set: Proto) {
  const rootType = protobuf.Root as typeof protobuf.Root & {fromDescriptor(set: Proto, options: {keepCase: boolean}): protobuf.Root};
  return rootType.fromDescriptor(set, {keepCase: true}).lookupType(name);
}

function defaultValue(field: Proto, enumType?: Definition) {
  if ([10,11].includes(field.type) || field.label === 3) return null;
  const value = Object.hasOwn(field,'defaultValue') ? String(field.defaultValue) : undefined;
  if (field.type === 14) return value === undefined ? enumType?.proto.value[0]?.number : enumType?.proto.value.find((v: Proto) => v.name === value)?.number;
  if (field.type === 8) return value === 'true';
  if ([9,12].includes(field.type)) return value ?? '';
  if (field.type === 1 || field.type === 2) {
    const number = Number((value ?? '0').replace(/^(-?)inf$/i, '$1Infinity'));
    return Object.is(number, -0) ? '-0' : String(number);
  }
  return BigInt(value || '0').toString();
}
function resolveType(field: Proto, owner: string, defs: Map<string, Definition>) {
  if (!field.typeName) return '';
  if (field.typeName.startsWith('.')) return field.typeName.slice(1);
  const parts = owner.split('.');
  while (parts.length) {
    const candidate = parts.join('.') + '.' + field.typeName;
    if (defs.has(candidate)) return candidate;
    parts.pop();
  }
  return String(field.typeName);
}
function contracts(root: string, definitions: Map<string, Definition>) {
  const result = new Map<string, Contract>();
  let opaque = false;
  function visit(name: string) {
    if (result.has(name)) return;
    const def = definitions.get(name);
    if (!def) return bad(name, 'unresolved type');
    const { proto, file, enumeration } = def;
    const members = new Map<string, string>(), required = new Set<string>();
    const ranges = (proto.reservedRange ?? []).map((r: Proto) => [r.start, r.end]).sort((a: number[], b: number[]) => a[0] - b[0]);
    const names: string[] = [...(proto.reservedName ?? [])].sort();
    const properties: unknown[] = [enumeration, file.proto.syntax || 'proto2', file.proto.edition,
      kindOptions('FileOptions', file.proto.options), kindOptions(enumeration ? 'EnumOptions' : 'MessageOptions', proto.options), ranges, names];
    const item: Contract = { properties: '', members, required };
    result.set(name, item);
    if (enumeration) {
      item.enumNumbers = new Map();
      for (const v of proto.value) {
        if (names.includes(v.name) || ranges.some(([a,b]: number[]) => v.number >= a && v.number <= b)) bad(name, 'reserved enum');
        members.set(v.name, JSON.stringify([v.number, kindOptions('EnumValueOptions', v.options)]));
        item.enumNumbers.set(v.name, v.number);
      }
    } else {
      const synthetic = new Set(proto.field.filter((f: Proto) => f.proto3Optional).map((f: Proto) => f.oneofIndex));
      properties.push(proto.oneofDecl.flatMap((o: Proto, index: number) => synthetic.has(index) ? [] : [[o.name,
        kindOptions('OneofOptions', o.options), proto.field.filter((f: Proto) => Object.hasOwn(f,'oneofIndex') && f.oneofIndex === index)
          .map((f: Proto) => f.number).sort((a: number,b: number) => a-b)]]).sort());
      opaque ||= !!(proto.extensionRange.length || proto.extension.length || proto.options?.messageSetWireFormat || name === 'google.protobuf.Any');
      for (const f of proto.field) {
        if (names.includes(f.name) || ranges.some(([a,b]: number[]) => f.number >= a && f.number < b)) bad(name, 'reserved field');
        const id = String(f.number);
        const typeName = resolveType(f, name, definitions);
        const oneof = Object.hasOwn(f, 'oneofIndex') && !synthetic.has(f.oneofIndex) ? proto.oneofDecl[f.oneofIndex]?.name : null;
        const options = f.options && Object.assign(Object.create(f.options), f.options);
        if (options) delete options.packed;
        const packable = f.label === 3 && ![9,10,11,12].includes(f.type);
        const packed = packable && (Object.hasOwn(f.options ?? {}, 'packed') ? f.options.packed : file.proto.syntax === 'proto3');
        members.set(id, JSON.stringify([f.name, f.type, f.label, typeName, defaultValue(f, definitions.get(typeName)), !!f.proto3Optional, oneof, packed,
          f.jsonName || f.name.replace(/_([a-z])/g, (_: string, c: string) => c.toUpperCase()), kindOptions('FieldOptions', options)]));
        if (f.label === 2) required.add(id);
        if (f.type === 10) opaque = true;
        if (typeName) visit(typeName);
      }
    }
    item.properties = JSON.stringify(properties);
  }
  visit(root);
  return { result, opaque };
}
export class ConversionSchema {
  readonly payload: {validate(bytes:Uint8Array, evidence?:boolean):void};
  private constructor(readonly name: string, readonly files: Map<string, FileDefinition>,
    readonly definitions: Map<string, Definition>, readonly bytes: Uint8Array, readonly fingerprint: string,
    codec: Awaited<ReturnType<typeof recordCodec>>) {
    this.payload = {validate:(data, evidence = false) => codec.validate(name,bytes,fingerprint,data,evidence)};
  }
  private contract?: ReturnType<typeof contracts>;

  static async parse(name: string, data: Uint8Array, cyber: boolean): Promise<ConversionSchema> {
    function collect(raws: Uint8Array[]) {
      const files = new Map<string, FileDefinition>();
      for (const raw of raws) {
        const reader = protobuf.Reader.create(raw); reader.discardUnknown = false;
        const proto: Proto = fileType.decode(reader);
        if (!proto.name) bad(name, 'missing descriptor filename');
        const bytes = fileType.encode(proto).finish(), previous = files.get(proto.name);
        if (previous && !sameBytes(previous.bytes, bytes)) bad(name, proto.name);
        files.set(proto.name, { proto, bytes });
      }
      const ordered = new Map<string, FileDefinition>(), visiting = new Set<string>();
      function visit(file: string) {
        if (ordered.has(file)) return;
        const item = files.get(file);
        if (!item || visiting.has(file)) return bad(name, file);
        visiting.add(file);
        for (const dep of item.proto.dependency) visit(dep);
        visiting.delete(file);
        ordered.set(file, item);
      }
      for (const file of [...files.keys()].sort()) visit(file);
      const writer = protobuf.Writer.create(), defs = new Map<string, Definition>();
      for (const file of ordered.values()) {
        writer.uint32(10).bytes(file.bytes);
        fieldsIn(file.proto, file, file.proto.package, defs);
      }
      if (!defs.has(name) || defs.get(name)!.enumeration) bad(name, 'target type missing');
      return { ordered, defs, bytes: writer.finish() };
    }
    let schema: ReturnType<typeof collect>;
    try { schema = collect(readFiles(data, cyber)); }
    catch (error) {
      if (cyber || readFiles(data, false).length !== 1) throw error;
      const legacy = readFiles(data, true);
      if (legacy.length <= 1) throw error;
      schema = collect(legacy);
    }
    const prefix = new TextEncoder().encode(name + '\0'), input = new Uint8Array(prefix.length + schema.bytes.length);
    input.set(prefix); input.set(schema.bytes, prefix.length);
    const fingerprint = await digestHex('SHA-256', input);
    decoderFor(name, {file: [...schema.ordered.values()].map(file => file.proto)});
    const result = new ConversionSchema(name, schema.ordered, schema.defs, schema.bytes, fingerprint, await recordCodec());
    result.contract = contracts(name, schema.defs);
    return result;
  }
  cyberTree(name = this.name): Uint8Array {
    const root = this.definitions.get(name);
    if (!root) return bad(name, 'target type missing');
    return this.fileTree(root.file.proto.name);
  }
  fileTree(filename: string): Uint8Array {
    const encode = (file: FileDefinition): Proto => ({ desc: file.bytes, dependencies: file.proto.dependency.map((d: string) => encode(this.files.get(d)!)) });
    return treeType.encode(encode(this.files.get(filename)!)).finish();
  }
  covers(old: ConversionSchema) {
    if (this.fingerprint === old.fingerprint) return true;
    if (this.name !== old.name) return false;
    const a = this.contract ??= contracts(this.name, this.definitions), b = old.contract ??= contracts(old.name, old.definitions);
    if (a.opaque || b.opaque) return false;
    for (const [name, source] of b.result) {
      const dst = a.result.get(name);
      if (!dst || dst.properties !== source.properties) return false;
      for (const [key, value] of source.members) if (dst.members.get(key) !== value) return false;
      if (source.enumNumbers) {
        const occupied = new Set(source.enumNumbers.values());
        for (const [key,num] of dst.enumNumbers!) if (!source.members.has(key) && occupied.has(num)) return false;
      }
    }
    for (const [name, dst] of a.result) for (const key of dst.required) if (!b.result.get(name)?.required.has(key)) return false;
    return true;
  }
}

interface RecoveredSchema { schema: ConversionSchema; bundledRoot?: string; evidence?: DescriptorResolution }
const rootFiles = new Map([
  ['century.planning.V2xInfo', 'modules/planning/proto/v2x_info.proto'],
  ['century.planning.BorrowResponse', 'modules/planning/proto/lane_borrow_response.proto'],
  ['century.planning.BlockingAreaResponse', 'modules/planning/proto/blocking_area_response.proto'],
  ['century.planning.PassStackerResponse', 'modules/planning/proto/pass_stacker_response.proto'],
]);

function uniqueTree(name: string, trees: Uint8Array[]) {
  const first = trees[0];
  if (!first) return bad(name, message('当前分片缺少定义 {0}', name));
  if (trees.some(tree => !sameBytes(first, tree))) bad(name, message('当前分片存在多份不同的定义 {0}', name));
  return first;
}

async function recordedCandidates(name: string, donors: Map<Channel, ConversionSchema>): Promise<Candidate[]> {
  const all = [...donors], direct = all.filter(([, schema]) => schema.name === name);
  const carriers = direct.length ? direct : all.filter(([, schema]) => schema.definitions.get(name)?.enumeration === false);
  const trees: {bytes: Uint8Array; sources: string[]}[] = [];
  for (const [channel, schema] of carriers) {
    const bytes = schema.cyberTree(name);
    const previous = trees.find(tree => sameBytes(tree.bytes, bytes));
    if (previous) previous.sources.push(channel.topic);
    else trees.push({bytes, sources: [channel.topic]});
  }
  return Promise.all(trees.map(async tree => ({
    schema: await ConversionSchema.parse(name, tree.bytes, true), sources: tree.sources.sort(),
  })));
}

async function bundledSchema(name: string, donors: ConversionSchema[]): Promise<RecoveredSchema> {
  const filename = rootFiles.get(name);
  if (!filename) return bad(name, message('当前分片缺少定义 {0}', name));
  if (donors.some(d => d.files.has(filename))) return bad(name, message('已录文件 {0} 未声明该类型', filename));
  const root = readFiles(planningRoots, false).map(bytes => ({ bytes, proto: fileType.decode(bytes) as Proto }))
    .find(file => file.proto.name === filename)!;
  const dependencies = root.proto.dependency.map((dep: string) => {
    const tree = uniqueTree(dep, donors.filter(d => d.files.has(dep)).map(d => d.fileTree(dep)));
    return treeType.decode(tree);
  });
  const tree = treeType.encode({ desc: root.bytes, dependencies }).finish();
  return { schema: await ConversionSchema.parse(name, tree, true), bundledRoot: filename };
}

export async function recordedSchemas(file: RecordedFile, selected: Set<string>, refs: readonly MessageRef[],
    cancelled: () => boolean, reject: (topic: string, reason: UiMessage) => void) {
  const resolved = new Map<Channel, RecoveredSchema>();
  const selects = (c: Channel) => !selected.size || selected.has(c.topic);
  const channels = [...file.channels.values()], cyber = file.format === 'record';
  const missing = channels.filter(c => cyber && selects(c) && !file.originalSchema(c)?.bytes?.length);
  const donors = new Map<Channel, ConversionSchema>(), parsed = new Map<string, Promise<ConversionSchema>>();
  function invalid(c: Channel, error: unknown) {
    if (selects(c)) reject(c.topic, error instanceof UiError ? error.notice : message('无效的消息定义 {0} · {1}', c.type || c.topic, String(error)));
  }
  for (const [key,c] of file.channels) {
    if (!selects(c) && !missing.length) continue;
    const raw = file.originalSchema(c);
    try {
      if (!c.topic) throw new UiError(message('通道缺少话题名称'));
      const conflict = file.conversionChannelErrors.get(key);
      if (conflict) throw new UiError(conflict);
      if (raw?.problem) throw raw.problem;
      if (cyber && !raw?.bytes?.length) continue;
      // A non-Protobuf MCAP channel without a descriptor can still carry opaque bytes in a record.
      if (!cyber && raw?.encoding !== 'protobuf' && !raw?.bytes?.length && (raw?.name || (!raw && c.encoding && c.encoding !== 'protobuf'))) continue;
      if (!raw?.bytes?.length || !raw.name) bad(c.topic, message('缺少消息类型或 Protobuf 定义'));
      let pending = parsed.get(c.schemaId);
      if (!pending) {
        pending = ConversionSchema.parse(raw.name, raw.bytes, cyber || raw.encoding !== 'protobuf');
        parsed.set(c.schemaId, pending);
      }
      const schema = await pending;
      if (missing.length) donors.set(c, schema);
      if (selects(c)) resolved.set(c, { schema });
    } catch (error) { invalid(c, error); }
  }
  const byType = new Map<string, Channel[]>();
  for (const c of missing) {
    if (!c.topic || file.originalSchema(c)?.problem) continue;
    const same = byType.get(c.type);
    if (same) same.push(c); else byType.set(c.type, [c]);
  }
  const conflicts = new Map<string, DescriptorConflict>();
  for (const [name, group] of byType) {
    try {
      const candidates = await recordedCandidates(name, donors);
      if (candidates.length > 1) conflicts.set(name, {missing: group, candidates});
      else {
        const found = candidates.length ? {schema: candidates[0].schema} : await bundledSchema(name, [...donors.values()]);
        for (const c of group) resolved.set(c, found);
      }
    } catch (error) { for (const c of group) invalid(c, error); }
  }
  for (const [channel, found] of await resolveConflicts(file, refs, conflicts, cancelled, reject)) resolved.set(channel, found);
  return resolved;
}
