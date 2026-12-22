import type protobuf from 'protobufjs';
import {createFileRegistry, fromBinary, ScalarType, type DescEnum, type DescField, type DescMessage} from '@bufbuild/protobuf';
import {reflect, type ReflectMessage, type ReflectList, type ReflectMap} from '@bufbuild/protobuf/reflect';
import {BinaryReader, WireType, base64Encode} from '@bufbuild/protobuf/wire';
import {FileDescriptorSetSchema, type DescriptorProto, type FieldDescriptorProto} from '@bufbuild/protobuf/wkt';
import type {Message} from '../contracts/types';

type RawFields = Map<number, Uint8Array[]>;
const descriptorFields = new WeakMap<DescMessage, Map<number,DescField>>();
const emptyFragments: Uint8Array[] = [];
function occurrences(desc: DescMessage, fragments: readonly Uint8Array[]) {
  const fields: RawFields = new Map();
  let byNumber = descriptorFields.get(desc);
  if (!byNumber) {
    byNumber = new Map(desc.fields.map(field => [field.number,field]));
    descriptorFields.set(desc,byNumber);
  }
  for (const data of fragments) {
    const reader = new BinaryReader(data);
    while (reader.pos < reader.len) {
      const [no, wire] = reader.tag();
      const field = byNumber.get(no);
      if (wire === WireType.LengthDelimited && field && (field.message || field.fieldKind === 'map')) {
        let group = fields.get(no);
        if (!group || group === emptyFragments) fields.set(no,group=[]);
        group.push(reader.bytes());
      } else {
        if (field && !fields.has(no)) fields.set(no,emptyFragments);
        reader.skip(wire,no);
      }
    }
  }
  return fields;
}
function scalar(value: unknown, enumeration?: DescEnum) {
  if (typeof value === 'bigint') return String(value);
  if (value instanceof Uint8Array) return base64Encode(value);
  if (enumeration && typeof value === 'number') return enumeration.value[value]?.name ?? value;
  return value;
}

function mapChildren(field: Extract<DescField,{fieldKind:'map'}>, entries: Uint8Array[]) {
  const children = new Map<string,Uint8Array[]>();
  for (const bytes of entries) {
    const reader = new BinaryReader(bytes);
    let key = field.mapKey === ScalarType.STRING ? '' : field.mapKey === ScalarType.BOOL ? 'false' : '0';
    const values = [];
    while (reader.pos < reader.len) {
      const [no, wire] = reader.tag();
      if (no === 1) {
        const method = ScalarType[field.mapKey].toLowerCase() as 'string'|'bool'|'int32'|'uint32'|
            'int64'|'uint64'|'sint32'|'sint64'|'fixed32'|'fixed64'|'sfixed32'|'sfixed64';
        key = String(reader[method]());
      } else if (no === 2 && wire === WireType.LengthDelimited) values.push(reader.bytes());
      else reader.skip(wire,no);
    }
    children.set(key,values);
  }
  return children;
}

function rawObject(message: ReflectMessage, fragments: readonly Uint8Array[]): Message {
  const present = occurrences(message.desc,fragments);
  const result: Message = {};
  for (const field of message.fields) {
    if (field.oneof && message.oneofCase(field.oneof) !== field) continue;
    // Proto3 omits implicit zeroes in ProtoJSON. An explicit recorded zero is a sample.
    if (!message.isSet(field) && !(field.presence === 2 && present.has(field.number))) continue;
    const value = message.get(field), bytes = present.get(field.number) ?? [];
    let stored: unknown;
    if (field.fieldKind === 'message') stored = rawObject(value as ReflectMessage,bytes);
    else if (field.fieldKind === 'list') stored = Array.from(value as ReflectList,(item,i) => field.message ?
      rawObject(item as ReflectMessage,bytes[i] ? [bytes[i]!] : []) : scalar(item,field.enum));
    else if (field.fieldKind === 'map') {
      const child = field.message ? mapChildren(field,bytes) : undefined;
      stored = Object.fromEntries(Array.from(value as ReflectMap,([key,item]) => [String(key),
        field.message ? rawObject(item as ReflectMessage,child?.get(String(key)) ?? []) : scalar(item,field.enum)]));
    } else stored = scalar(value,field.enum);
    Object.defineProperty(result,field.name,{enumerable:true,configurable:true,writable:true,value:stored});
  }
  return result;
}

export function bufDecoder(bytes: Uint8Array, name: string, legacy:protobuf.Type, projected=false) {
  const set = fromBinary(FileDescriptorSetSchema,bytes);
  const names = new Map<string,string>();
  let currentFile = set.file[0];
  const visit = (message:DescriptorProto, parent:string) => {
    const type = parent + '.' + message.name;
    names.set(type,currentFile!.name);
    message.enumType.forEach(e => names.set(type+'.'+e.name,currentFile!.name));
    message.nestedType.forEach(m => visit(m,type));
  };
  for (const [index,file] of set.file.entries()) {
    currentFile = file;
    if (!file.name) file.name = 'recorded-schema-'+index+'.proto';
    const parent = file.package ? '.'+file.package : '';
    file.messageType.forEach(m => visit(m,parent));
    file.enumType.forEach(e => names.set(parent+'.'+e.name,currentFile!.name));
  }
  const qualify = (type:string, scope:string) => {
    if (!type) return type;
    const link = (candidate:string) => {
      const owner = names.get(candidate);
      if (owner && owner !== currentFile!.name && !currentFile!.dependency.includes(owner)) currentFile!.dependency.push(owner);
      return candidate;
    };
    if (type.startsWith('.')) return link(type);
    for (let owner = scope; owner; owner = owner.slice(0,owner.lastIndexOf('.'))) {
      if (names.has(owner + '.' + type)) return link(owner + '.' + type);
    }
    return link('.' + type);
  };
  const fixField = (field:FieldDescriptorProto, parent:string) => {
    if (field.typeName) field.typeName = qualify(field.typeName,parent);
    if (field.extendee) field.extendee = qualify(field.extendee,parent);
  };
  const fix = (message:DescriptorProto, parent:string) => {
    const type = parent + '.' + message.name;
    // protobuf.js' compatibility descriptor exporter can propagate map_entry
    // to the enclosing logical message. Only the generated key/value pair is a map entry.
    if (projected && message.options?.mapEntry &&
        !(message.field.length === 2 && message.field.some(f=>f.name==='key' && f.number===1) &&
          message.field.some(f=>f.name==='value' && f.number===2))) message.options.mapEntry=false;
    message.field.forEach(field => fixField(field,type));
    message.extension.forEach(field => fixField(field,type));
    // Existing profiles address embedded map entries by their wire order
    // (e.g. components.0.value). Preserve duplicate keys and empty key fields.
    // Project-defined logical maps continue to use their registered key shape.
    const previous = legacy.root.lookup(type) as protobuf.Type | null;
    for (const entry of message.nestedType) {
      if (!entry.options?.mapEntry) continue;
      const field = message.field.find(f=>f.typeName===type+'.'+entry.name);
      const prior = field && previous?.fields?.[field.name];
      if (prior?.repeated && !prior.map) entry.options.mapEntry=false;
    }
    message.nestedType.forEach(n => fix(n,type));
  };
  for (const [index,file] of set.file.entries()) {
    currentFile = file;
    if (!file.name) file.name = 'recorded-schema-'+index+'.proto';
    const parent = file.package ? '.'+file.package : '';
    file.messageType.forEach(m => fix(m,parent));
    file.extension.forEach(field => fixField(field,parent));
    for (const service of file.service) for (const method of service.method) {
      method.inputType = qualify(method.inputType,parent);
      method.outputType = qualify(method.outputType,parent);
    }
  }
  const files = new Map(set.file.map(file => [file.name,file]));
  const ordered: typeof set.file = [], complete = new Set<string>(), active = new Set<string>();
  function visitFile(name: string) {
    if (complete.has(name)) return;
    if (active.has(name)) throw Error('Cyclic descriptor dependency '+name);
    const file = files.get(name);
    if (!file) throw Error('Missing descriptor dependency '+name);
    active.add(name);
    file.dependency.forEach(visitFile);
    active.delete(name);
    complete.add(name);
    ordered.push(file);
  }
  files.forEach((_,name) => visitFile(name));
  set.file = ordered;
  const registry = createFileRegistry(set);
  const message = registry.getMessage(name.replace(/^\./,''));
  if (!message) throw Error('Unknown Protobuf message '+name);
  return (data: Uint8Array, nested?: protobuf.Type) => {
    const type = nested ? registry.getMessage(nested.fullName.replace(/^\./, '')) : message;
    if (!type) throw Error('Unknown Protobuf message ' + nested!.fullName);
    return rawObject(reflect(type, fromBinary(type, data)), [data]);
  };
}
