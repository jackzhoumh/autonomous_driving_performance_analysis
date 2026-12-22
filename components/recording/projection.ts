import protobuf from 'protobufjs';
import type { Message } from '../contracts/types';

export type Projector = (bytes: Uint8Array) => Message;
type RecordedDecoder = (bytes: Uint8Array, nested?: protobuf.Type) => Message;
type FieldReader = (reader: protobuf.Reader, end: number) => unknown;
interface SelectedField { name: string; wire: number; repeated: boolean; message: boolean; read: FieldReader; }
const conversion = { longs: String, enums: String, bytes: String, defaults: false };

// Embedded and project descriptors can belong to different protobuf.js runtimes.
function compile(type: protobuf.Type, paths: readonly string[], verifyWire: boolean,
  repeatedMessages: boolean, decodeRecorded?: RecordedDecoder): FieldReader | undefined {
  const grouped = new Map<string, string[]>();
  for (const path of paths) {
    if (!path) continue;
    const dot = path.indexOf('.');
    const name = dot < 0 ? path : path.slice(0, dot);
    const children = grouped.get(name) ?? [];
    children.push(dot < 0 ? '' : path.slice(dot + 1));
    grouped.set(name, children);
  }
  const fields = new Map<number, SelectedField>();
  for (const [name, children] of grouped) {
    if (!Object.hasOwn(type.fields, name)) continue;
    const field = type.fields[name]!.resolve();
    if (field.map || field.partOf) return undefined;
    if (field.repeated && (!repeatedMessages || !(field.resolvedType as protobuf.Type)?.fieldsArray)) return undefined;
    const nested = field.resolvedType as protobuf.Type | null;
    const enumeration = field.resolvedType as protobuf.Enum | null;
    let read: FieldReader;
    let wire: number;
    if (nested?.fieldsArray) {
      wire = 2;
      if (children.includes('')) {
        read = decodeRecorded ? reader => decodeRecorded(reader.bytes(), nested) :
          reader => nested.toObject(nested.decode(reader.bytes()), conversion);
      } else {
        const child = compile(nested, children, verifyWire, repeatedMessages, decodeRecorded);
        if (!child) return undefined;
        read = (reader, end) => {
          const length = reader.uint32(), stop = reader.pos + length;
          if (stop > end) throw Error('嵌套消息长度越界');
          return child(reader, stop);
        };
      }
    } else if (enumeration?.valuesById) {
      wire = 0;
      read = reader => { const value = reader.int32(); return enumeration.valuesById[value] ?? value; };
    } else {
      wire = protobuf.types.basic[field.type as keyof typeof protobuf.types.basic];
      const method = (protobuf.Reader.prototype as any)[field.type];
      if (typeof method !== 'function') return undefined;
      read = reader => {
        const value = method.call(reader);
        return value?.low != null ? value.toString() : value;
      };
    }
    fields.set(field.id, { name, wire, repeated:field.repeated, message: !!nested?.fieldsArray, read });
  }
  return (reader, end) => {
    const result: Message = {};
    while (reader.pos < end) {
      const tag = reader.uint32(), wire = tag & 7, field = fields.get(tag >>> 3);
      if (repeatedMessages && field && field.wire!==wire) throw Error('字段编码与消息定义不符');
      if (field && (!verifyWire || field.wire === wire)) {
        // A singular wire message can have several fragments. Full decoding merges them.
        if (decodeRecorded && field.message && !field.repeated && Object.hasOwn(result, field.name))
          throw Error('需要合并消息字段');
        const value=field.read(reader,end);
        if (field.repeated) (result[field.name] ??= []).push(value);
        else result[field.name]=value;
      }
      else reader.skipType(wire);
      if (reader.pos > end) throw Error('消息字段超出记录边界');
    }
    return result;
  };
}

export function compileProjection(type: protobuf.Type, paths: readonly string[], verifyWire: boolean,
  repeatedMessages = false, decodeRecorded?: RecordedDecoder): Projector {
  type.resolveAll();
  const read = paths.some(path => /[\[\]]/.test(path)) ? undefined : compile(type, paths, verifyWire, repeatedMessages, decodeRecorded);
  if (!read) return decodeRecorded ?? (bytes => type.toObject(type.decode(bytes), conversion));
  function projected(bytes: Uint8Array) { return read!(protobuf.Reader.create(bytes), bytes.byteLength) as Message; }
  if (!decodeRecorded) return projected;
  return bytes => {
    try { return projected(bytes); }
    catch { return decodeRecorded(bytes); }
  };
}
