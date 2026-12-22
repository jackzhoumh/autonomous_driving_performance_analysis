import {ScalarType} from '@bufbuild/protobuf';
import type {DescriptorProto} from '@bufbuild/protobuf/wkt';
import {projectCompiler} from './project-compiler';
import protobuf from 'protobufjs';
import 'protobufjs/ext/descriptor/index.js';
import { message, UiError, type UiMessage } from '../../base/i18n/i18n';
import type { ProjectProtoFile, ProjectProtoInput, ProjectProtoReport, SchemaInfo } from '../contracts/types';

type Definition = protobuf.Type | protobuf.Enum;
type Progress = (copy: UiMessage, fraction: number) => void;
type DirectoryEntries = FileSystemDirectoryHandle & {
  entries(): AsyncIterableIterator<[string, FileSystemDirectoryHandle | FileSystemFileHandle]>;
};
interface ProjectType { type?: protobuf.Type; descriptor?: Uint8Array; issue?: UiMessage; }
export interface EffectiveSchema { type?: protobuf.Type; descriptor?: Uint8Array; info: SchemaInfo; }

export function protobufRootFromDescriptor(bytes: Uint8Array): protobuf.Root {
  const root = protobuf.Root as typeof protobuf.Root & {
    fromDescriptor(bytes: Uint8Array, options: {keepCase: boolean}): protobuf.Root;
  };
  // Profiles and recorded field paths use the field names from the descriptor.
  return root.fromDescriptor(bytes, {keepCase: true});
}

function detail(copy: UiMessage, reason: unknown): UiMessage {
  return { ...copy, detail: reason instanceof Error ? reason.message : String(reason) };
}

function checkCancelled(cancelled: () => boolean) {
  if (cancelled()) throw new UiError(message('操作已取消'));
}

/** Resolve only paths inside the chosen directory. */
function relativePath(path: string): string | undefined {
  if (!path || path.startsWith('/') || path.includes('\\') || /[\x00:]/.test(path)) return;
  const parts: string[] = [];
  for (const part of path.split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') {
      if (!parts.length) return;
      parts.pop();
    } else parts.push(part);
  }
  return parts.join('/') || undefined;
}

async function listProtos(input: ProjectProtoInput, report: ProjectProtoReport, cancelled: () => boolean) {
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

/** Index declarations independently, then resolve only one message's import graph at a time. */
export class ProjectProtoCatalog {
  private readonly files = new Map<string, string>();
  private compiler?: Awaited<ReturnType<typeof projectCompiler>>;
  private readonly owners = new Map<string, string[]>();
  private readonly types = new Map<string, ProjectType>();
  private readonly roots = new Map<string, {root: protobuf.Root; bytes: Uint8Array}>();
  readonly report: ProjectProtoReport;

  private constructor(name: string) { this.report = { name, files: 0, issues: [] }; }
  get hasMessages() { return this.owners.size > 0; }

  static async load(input: ProjectProtoInput, progress: Progress, cancelled = () => false) {
    const catalog = new ProjectProtoCatalog(input.name);
    progress(message('正在扫描项目 Proto 目录…'), 0);
    const files = await listProtos(input, catalog.report, cancelled);
    if (files.length) catalog.compiler = await projectCompiler();
    for (const { path: rawPath, file } of files) {
      checkCancelled(cancelled);
      const path = relativePath(rawPath);
      if (!path?.endsWith('.proto') || catalog.files.has(path)) continue;
      catalog.report.files++;
      try {
        const source = await file.text();
        const descriptor = catalog.compiler!.parse(path, source);
        catalog.files.set(path, source);
        catalog.index(descriptor.messageType, descriptor.package ? '.' + descriptor.package : '', path);
      } catch (reason) {
        catalog.report.issues.push(detail(message('项目协议 {0} 无法解析', path), reason));
      }
    }
    checkCancelled(cancelled);
    if (!catalog.report.files && !catalog.report.issues.length) catalog.report.issues.push(message('项目目录没有 .proto 文件。'));
    return catalog;
  }

  private index(messages: readonly DescriptorProto[], prefix: string, path: string) {
    for (const item of messages) {
      const name = prefix + '.' + item.name;
      const paths = this.owners.get(name) ?? [];
      paths.push(path);
      this.owners.set(name, paths);
      this.index(item.nestedType, name, path);
    }
  }

  lookup(typeName: string): ProjectType {
    const name = typeName.startsWith('.') ? typeName : '.' + typeName;
    const existing = this.types.get(name);
    if (existing) return existing;
    const owners = this.owners.get(name) ?? [];
    let result: ProjectType = {};
    if (owners.length > 1) {
      result = { issue: { ...message('项目消息类型 {0} 存在重复定义', typeName), detail: owners.join('\n') } };
    } else if (owners.length === 1) {
      try {
        const {root, bytes} = this.root(owners[0]);
        result = {type: root.lookupType(name), descriptor: bytes};
      }
      catch (reason) { result = { issue: detail(message('项目消息类型 {0} 的定义或依赖不完整', typeName), reason) }; }
    }
    this.types.set(name, result);
    return result;
  }

  private root(entry: string) {
    const cached = this.roots.get(entry);
    if (cached) return cached;
    const {bytes, registry} = this.compiler!.descriptors(this.files, entry);
    const decoded = protobufRootFromDescriptor(bytes);
    const root = protobuf.Root.fromJSON(decoded.toJSON());
    // The compatibility reflection API represents protoc map-entry messages as
    // repeated pairs. Restore the logical map before checking its field slots.
    for (const descriptor of registry) {
      if (descriptor.kind !== 'message') continue;
      const owner = root.lookupType(descriptor.typeName);
      for (const field of descriptor.fields) {
        if (field.fieldKind !== 'map') continue;
        const previous = owner.fields[field.name];
        if (!previous || previous.map) continue;
        const value = field.mapKind === 'scalar' ? ScalarType[field.scalar].toLowerCase()
          : '.' + (field.message ?? field.enum)!.typeName;
        owner.remove(previous);
        owner.add(new protobuf.MapField(field.name, field.number, ScalarType[field.mapKey].toLowerCase(), value));
      }
    }
    root.resolveAll();
    const compiled = {root, bytes};
    this.roots.set(entry, compiled);
    return compiled;
  }
}

function fieldType(field: protobuf.FieldBase) { return field.resolvedType?.fullName ?? field.type; }
function required(field: protobuf.FieldBase) { return field instanceof protobuf.Field && field.required; }
function delimited(field: protobuf.FieldBase) { return field instanceof protobuf.Field && field.delimited; }

function sameField(recorded: protobuf.FieldBase, project: protobuf.FieldBase) {
  return recorded.id === project.id && recorded.name === project.name && fieldType(recorded) === fieldType(project)
    && required(recorded) === required(project) && delimited(recorded) === delimited(project) && recorded.repeated === project.repeated
    && recorded.map === project.map && recorded.partOf?.name === project.partOf?.name
    && (!(recorded instanceof protobuf.MapField) || project instanceof protobuf.MapField && recorded.keyType === project.keyType);
}

function slotAvailable(type: protobuf.Type, field: protobuf.FieldBase, addedGroup?: protobuf.OneOf) {
  const group = field.partOf && type.get(field.partOf.name);
  return !type.fieldsById[field.id] && !type.get(field.name)
    && !type.isReservedId(field.id) && !type.isReservedName(field.name)
    && !required(field) && !field.extend && (!group || group === addedGroup)
    && (!field.partOf || field.partOf.name !== field.name);
}

/** Keep recorded fields intact and add only independently compatible definitions. */
function extendSchema(recorded: protobuf.Type, project: protobuf.Type): EffectiveSchema {
  const original = recorded.root.toJSON() as protobuf.INamespace;
  const base = protobuf.Root.fromJSON(structuredClone(original));
  base.resolveAll();
  const merged = protobuf.Root.fromJSON(structuredClone(original));
  const conflicts = new Set<string>();
  const visitedTypes = new Set<string>();
  const imported = new Set<string>();
  let added = 0;

  function compatibleReference(ref: Definition, seen = new Set<Definition>()): boolean {
    if (seen.has(ref)) return true;
    seen.add(ref);
    const defined = base.lookup(ref.fullName);
    if (ref instanceof protobuf.Enum) {
      return !defined || defined instanceof protobuf.Enum
        && Object.entries(defined.values).every(([name, value]) => ref.values[name] === value)
        && Object.entries(ref.values).every(([name, value]) => !(value in defined.valuesById) || defined.values[name] === value);
    }
    if (defined && !(defined instanceof protobuf.Type)) return false;
    if (defined instanceof protobuf.Type) {
      if (defined.fieldsArray.some(f => required(f) && !ref.fieldsById[f.id])) return false;
      if (ref.fieldsArray.some(f => {
        const old = defined.fieldsById[f.id];
        return old ? !sameField(old, f) : !slotAvailable(defined, f);
      })) return false;
    }
    return ref.fieldsArray.every(f => !f.resolvedType || compatibleReference(f.resolvedType, seen));
  }

  function include(ref: Definition): void {
    if (imported.has(ref.fullName)) return;
    imported.add(ref.fullName);
    let target = merged.lookup(ref.fullName);
    if (!target) {
      const parent = ref.parent!;
      if (parent instanceof protobuf.Type) include(parent);
      const scope = parent.fullName ? merged.lookup(parent.fullName) ?? merged.define(parent.fullName.slice(1)) : merged;
      if (!(scope instanceof protobuf.Namespace || scope instanceof protobuf.Type)) throw Error(parent.fullName);
      target = merged.lookup(ref.fullName);
      if (!target) {
        target = ref instanceof protobuf.Type ? protobuf.Type.fromJSON(ref.name, ref.toJSON()) : protobuf.Enum.fromJSON(ref.name, ref.toJSON());
        scope.add(target);
      }
    }
    if (ref instanceof protobuf.Type && target instanceof protobuf.Type) {
      if (base.lookup(ref.fullName)) merge(target, ref);
      else {
        for (const f of ref.fieldsArray) if (f.resolvedType) include(f.resolvedType);
        for (const child of ref.nestedArray) if (child instanceof protobuf.Type || child instanceof protobuf.Enum) include(child);
      }
    }
  }

  function merge(target: protobuf.Type, incoming: protobuf.Type) {
    if (visitedTypes.has(target.fullName)) return;
    visitedTypes.add(target.fullName);
    const groups = new Map<string, protobuf.OneOf>();
    for (const field of incoming.fieldsArray) {
      const old = target.fieldsById[field.id];
      if (old && sameField(old, field)) {
        if (old.resolvedType instanceof protobuf.Type && field.resolvedType instanceof protobuf.Type) merge(old.resolvedType, field.resolvedType);
        continue;
      }
      const ref = field.resolvedType;
      const group = field.partOf, currentGroup = group ? groups.get(group.name) : undefined;
      if (!slotAvailable(target, field, currentGroup) || ref && !compatibleReference(ref)) {
        conflicts.add(incoming.fullName.slice(1) + '.' + field.name + ' #' + field.id);
        continue;
      }
      if (ref) include(ref);
      const copy = { ...field.toJSON(), type: fieldType(field) };
      target.add(field instanceof protobuf.MapField ? protobuf.MapField.fromJSON(field.name, copy as protobuf.IMapField)
        : protobuf.Field.fromJSON(field.name, copy));
      if (group) {
        if (currentGroup) currentGroup.add(target.fields[field.name]);
        else {
          const addedGroup = new protobuf.OneOf(group.name, [field.name], group.options);
          target.add(addedGroup);
          groups.set(group.name, addedGroup);
        }
      }
      added++;
    }
  }

  const type = merged.lookupType(recorded.fullName);
  merged.resolveAll();
  merge(type, project);
  // Round-trip into the embedded reader's runtime to keep its field-presence and enum behavior.
  const runtime = recorded.root.constructor as typeof protobuf.Root;
  const effective = added ? runtime.fromJSON(merged.toJSON() as protobuf.INamespace).resolveAll().lookupType(recorded.fullName) : recorded;
  const notes = conflicts.size ? [{ ...message('保留录包定义，跳过 {0} 个冲突或不兼容字段', conflicts.size),
    detail: [...conflicts].join('\n') }] : [];
  return { type: effective, info: { source: added ? 'combined' : 'recorded', added, notes } };
}

export function resolveProjectSchema(recorded: protobuf.Type | undefined, name: string, catalog: ProjectProtoCatalog): EffectiveSchema {
  const { type, descriptor, issue } = catalog.lookup(name);
  if (!type) return { type: recorded, info: { source: recorded ? 'recorded' : undefined, notes: issue ? [issue] : [] } };
  if (!recorded) return { type, descriptor, info: { source: 'project', notes: [] } };
  try { return extendSchema(recorded, type); }
  catch (reason) {
    return { type: recorded, info: { source: 'recorded', notes: [detail(message('项目字段合并失败，使用录包定义'), reason)] } };
  }
}
