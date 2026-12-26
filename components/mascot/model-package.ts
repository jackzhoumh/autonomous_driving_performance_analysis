/**
 * Parses and validates offline Live2D Cubism 3 / 4 / 5 / 6 model packages
 * from directory uploads, ZIP archives, and stevenjoezhang/live2d-widget-style multi-model collections.
 */

import {errorNotice, message, UiError, type UiMessage} from '../../base/i18n/i18n';
import {formatImportSize, MAX_MODEL_IMPORT_BYTES} from './import-limits';
import { type MascotModelRecord, resolveIdleMotionGroup } from './types';
import {inspectZip, readZipEntries, sanitizeArchivePath, type InspectedZip, type ZipInput} from './zip-reader';

export interface ParsedModelPackage {
  readonly manifestPath: string;
  readonly archive?: string;
  readonly record: MascotModelRecord;
  readonly files: ReadonlyMap<string, Uint8Array<ArrayBuffer>>;
}

export interface ModelInputFile {
  readonly path: string;
  readonly file: File;
}

export interface ModelImportIssue {
  readonly path: string;
  readonly reason: UiMessage;
}

export interface ModelBatch {
  packages: ParsedModelPackage[];
  skipped: number;
  issues: ModelImportIssue[];
}

interface RawFileEntry {
  readonly path: string;
  readonly bytes: Uint8Array<ArrayBuffer>;
}

interface Model3Manifest {
  Version?: number;
  FileReferences?: {
    Moc?: string;
    Textures?: string[];
    Physics?: string;
    Pose?: string;
    DisplayInfo?: string;
    UserData?: string;
    Expressions?: { Name?: string; File?: string }[];
    Motions?: Record<string, { File?: string; FadeInTime?: number; FadeOutTime?: number }[]>;
  };
  Groups?: { Target?: string; Name?: string; Ids?: string[] }[];
  HitAreas?: { Id?: string; Name?: string }[];
}

function normalizeRelative(baseDir: string, refPath: string): string {
  const cleaned = refPath.replaceAll('\\', '/').replace(/^\.\//, '');
  const joined = baseDir ? `${baseDir}/${cleaned}` : cleaned;
  const segments: string[] = [];
  for (const part of joined.split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') {
      if (!segments.length) throw new UiError(message('模型引用路径越界：{0}', refPath));
      segments.pop();
    } else {
      segments.push(part);
    }
  }
  return segments.join('/');
}

function dirname(filePath: string): string {
  const idx = filePath.lastIndexOf('/');
  return idx >= 0 ? filePath.slice(0, idx) : '';
}

function stripBaseDir(fullPath: string, baseDir: string): string {
  if (!baseDir) return fullPath;
  const prefix = baseDir + '/';
  return fullPath.startsWith(prefix) ? fullPath.slice(prefix.length) : fullPath;
}

function defaultModelName(entryPath: string): string {
  const filename = entryPath.split('/').at(-1) ?? entryPath;
  const stripped = filename.replace(/\.model3\.json$/i, '');
  if (stripped && stripped.toLowerCase() !== 'model') return stripped;
  const dir = dirname(entryPath).split('/').at(-1);
  return dir || 'Live2D Model';
}

function moc3VersionLabel(bytes: Uint8Array): { valid: boolean; label: string } {
  if (bytes.byteLength < 8) return { valid: false, label: 'invalid' };
  const magic = String.fromCharCode(bytes[0]!, bytes[1]!, bytes[2]!, bytes[3]!);
  if (magic !== 'MOC3') return { valid: false, label: 'invalid' };
  const ver = bytes[4]!;
  const labels: Record<number, string> = {
    1: 'Cubism 3.0 / moc3 v1',
    2: 'Cubism 3.3 / moc3 v2',
    3: 'Cubism 4.0 / moc3 v3',
    4: 'Cubism 4.2 / moc3 v4',
    5: 'Cubism 5.0 / moc3 v5',
    6: 'Cubism 6.0 / moc3 v6',
  };
  return { valid: ver >= 1 && ver <= 6, label: labels[ver] ?? `Cubism / moc3 v${ver}` };
}

function detectLegacyCubism2(files: readonly RawFileEntry[]): boolean {
  for (const file of files) {
    const lower = file.path.toLowerCase();
    if (lower.endsWith('.moc') || lower.endsWith('.model.json')) return true;
    if (lower.endsWith('/index.json') || lower === 'index.json') {
      try {
        const parsed = JSON.parse(new TextDecoder().decode(file.bytes)) as Record<string, unknown>;
        if (typeof parsed.model === 'string' && parsed.model.toLowerCase().endsWith('.moc')) return true;
      } catch {
        // Ignore non-model index.json.
      }
    }
  }
  return false;
}

function orderedEntriesFromModelList(
  files: ReadonlyMap<string, Uint8Array<ArrayBuffer>>,
  model3Paths: string[],
): string[] {
  const listPath = [...files.keys()].find(p => p.toLowerCase() === 'model_list.json' || p.toLowerCase().endsWith('/model_list.json'));
  if (!listPath) return model3Paths.sort((a, b) => a.localeCompare(b));
  try {
    const listDoc = JSON.parse(new TextDecoder().decode(files.get(listPath)!)) as { models?: unknown };
    if (!Array.isArray(listDoc.models)) return model3Paths.sort((a, b) => a.localeCompare(b));
    const preferredOrder: string[] = [];
    const base = dirname(listPath);
    const pushItem = (item: unknown) => {
      if (typeof item === 'string') {
        const cleaned = item.replaceAll('\\', '/').replace(/^\/+/, '');
        preferredOrder.push(base ? `${base}/model/${cleaned}` : `model/${cleaned}`);
        preferredOrder.push(base ? `${base}/${cleaned}` : cleaned);
      } else if (Array.isArray(item)) {
        item.forEach(pushItem);
      }
    };
    listDoc.models.forEach(pushItem);
    const rank = (p: string) => {
      const idx = preferredOrder.findIndex(prefix => p === prefix || p.startsWith(prefix + '/') || p.endsWith('/' + prefix));
      return idx >= 0 ? idx : Number.MAX_SAFE_INTEGER;
    };
    return [...model3Paths].sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
  } catch {
    return model3Paths.sort((a, b) => a.localeCompare(b));
  }
}

function extractCdiBreathParams(bytes: Uint8Array | undefined): string[] {
  if (!bytes) return [];
  try {
    const parsed = JSON.parse(new TextDecoder().decode(bytes)) as { Parameters?: { Id?: string }[] };
    const ids = (parsed.Parameters ?? [])
      .map(param => param?.Id)
      .filter((id): id is string => typeof id === 'string');
    return ids.filter(id => /^(?:ParamBreath|PARAM_BREATH|ParamAngle[XYZ]|PARAM_ANGLE_[XYZ]|ParamBodyAngleX|PARAM_BODY_ANGLE_X)$/.test(id));
  } catch {
    return [];
  }
}

function readManifest(manifestBytes: Uint8Array<ArrayBuffer>): Model3Manifest {
  try {
    return JSON.parse(new TextDecoder().decode(manifestBytes)) as Model3Manifest;
  } catch (error) {
    throw new UiError(message('模型清单 JSON 解析失败：{0}', error instanceof Error ? error.message : String(error)));
  }
}

/** Resolve the one model file needed for measurement using only stored resource names. */
export function findMocPath(manifest: Uint8Array<ArrayBuffer>, paths: readonly string[]): string {
  const ref = readManifest(manifest)?.FileReferences?.Moc;
  if (typeof ref !== 'string' || !ref.trim()) throw new UiError(message('模型清单缺少有效的 Moc 字段：{0}', 'Moc'));
  const path = normalizeRelative('', ref);
  return paths.includes(path) ? path : paths.find(item => item.toLowerCase() === path.toLowerCase()) ?? path;
}

function parseSingleModel3(
  entryPath: string,
  allFiles: ReadonlyMap<string, Uint8Array<ArrayBuffer>>,
  lowerLookup: ReadonlyMap<string, string>,
  customName?: string,
  now = Date.now(),
): ParsedModelPackage {
  const manifestBytes = allFiles.get(entryPath);
  if (!manifestBytes) throw new UiError(message('模型清单文件缺失：{0}', entryPath));
  const manifest = readManifest(manifestBytes);
  const refs = manifest.FileReferences;
  if (!refs || typeof refs.Moc !== 'string' || !refs.Moc.trim()) {
    throw new UiError(message('模型清单缺少有效的 Moc 字段：{0}', entryPath));
  }

  const baseDir = dirname(entryPath);
  const warnings: string[] = [];
  const bundleFiles = new Map<string, Uint8Array<ArrayBuffer>>();

  const resolveFile = (ref: string): { key: string; bytes: Uint8Array<ArrayBuffer> } | undefined => {
    const candidate = normalizeRelative(baseDir, ref);
    const exact = allFiles.get(candidate);
    if (exact) return { key: stripBaseDir(candidate, baseDir), bytes: exact };
    const ciPath = lowerLookup.get(candidate.toLowerCase());
    if (ciPath) return { key: stripBaseDir(candidate, baseDir), bytes: allFiles.get(ciPath)! };
    return undefined;
  };

  const entryLocal = stripBaseDir(entryPath, baseDir);
  bundleFiles.set(entryLocal, manifestBytes);

  const mocResolved = resolveFile(refs.Moc);
  if (!mocResolved) {
    throw new UiError(message('缺少核心模型文件（.moc3）：{0}', refs.Moc));
  }
  const mocInfo = moc3VersionLabel(mocResolved.bytes);
  if (!mocInfo.valid) {
    throw new UiError(message('无效或不受支持的 .moc3 文件头：{0}', refs.Moc));
  }
  bundleFiles.set(mocResolved.key, mocResolved.bytes);

  const textureRefs = Array.isArray(refs.Textures) ? refs.Textures.filter(t => typeof t === 'string' && t.trim()) : [];
  if (!textureRefs.length) {
    throw new UiError(message('模型清单未声明任何贴图文件：{0}', entryPath));
  }
  let loadedTextures = 0;
  for (const texRef of textureRefs) {
    const resolved = resolveFile(texRef);
    if (!resolved) {
      throw new UiError(message('缺少模型贴图文件：{0}', texRef));
    }
    bundleFiles.set(resolved.key, resolved.bytes);
    loadedTextures++;
  }

  let hasPhysics = false;
  if (typeof refs.Physics === 'string' && refs.Physics.trim()) {
    const resolved = resolveFile(refs.Physics);
    if (resolved) {
      bundleFiles.set(resolved.key, resolved.bytes);
      hasPhysics = true;
    } else {
      warnings.push(`Missing physics file: ${refs.Physics}`);
    }
  }

  let hasPose = false;
  if (typeof refs.Pose === 'string' && refs.Pose.trim()) {
    const resolved = resolveFile(refs.Pose);
    if (resolved) {
      bundleFiles.set(resolved.key, resolved.bytes);
      hasPose = true;
    } else {
      warnings.push(`Missing pose file: ${refs.Pose}`);
    }
  }

  let cdiBytes: Uint8Array | undefined;
  if (typeof refs.DisplayInfo === 'string' && refs.DisplayInfo.trim()) {
    const resolved = resolveFile(refs.DisplayInfo);
    if (resolved) {
      bundleFiles.set(resolved.key, resolved.bytes);
      cdiBytes = resolved.bytes;
    }
  }

  if (typeof refs.UserData === 'string' && refs.UserData.trim()) {
    const resolved = resolveFile(refs.UserData);
    if (resolved) bundleFiles.set(resolved.key, resolved.bytes);
  }

  const expressions: string[] = [];
  for (const expr of refs.Expressions ?? []) {
    if (!expr || typeof expr.File !== 'string' || !expr.File.trim()) continue;
    const resolved = resolveFile(expr.File);
    if (resolved) {
      bundleFiles.set(resolved.key, resolved.bytes);
      expressions.push(typeof expr.Name === 'string' && expr.Name.trim() ? expr.Name.trim() : expr.File);
    } else {
      warnings.push(`Missing expression file: ${expr.File}`);
    }
  }

  const allMotionGroups: string[] = [];
  const motionCounts: Record<string, number> = {};
  if (refs.Motions && typeof refs.Motions === 'object') {
    for (const [group, items] of Object.entries(refs.Motions)) {
      if (!Array.isArray(items)) continue;
      let count = 0;
      for (const item of items) {
        if (!item || typeof item.File !== 'string' || !item.File.trim()) continue;
        const resolved = resolveFile(item.File);
        if (resolved) {
          bundleFiles.set(resolved.key, resolved.bytes);
          count++;
        } else {
          warnings.push(`Missing motion file: ${item.File}`);
        }
      }
      if (count > 0) {
        allMotionGroups.push(group);
        motionCounts[group] = count;
      }
    }
  }

  const preferredIdle = resolveIdleMotionGroup(allMotionGroups);
  const idleMotionGroups = preferredIdle
    ? [preferredIdle, ...allMotionGroups.filter(g => g !== preferredIdle && /^idle|standby|wait|taiki/i.test(g))]
    : [];

  const eyeBlinkParams = (manifest.Groups ?? [])
    .filter(group => group?.Name === 'EyeBlink' && Array.isArray(group.Ids))
    .flatMap(group => group.Ids!.filter((id): id is string => typeof id === 'string'));
  const breathParams = extractCdiBreathParams(cdiBytes);
  const hitAreas = (manifest.HitAreas ?? [])
    .map(area => area?.Name)
    .filter((name): name is string => typeof name === 'string' && name.length > 0);

  let totalBytes = 0;
  for (const fileBytes of bundleFiles.values()) totalBytes += fileBytes.byteLength;

  const id = `imported:${now.toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  const record: MascotModelRecord = {
    id,
    name: customName?.trim() || defaultModelName(entryPath),
    origin: 'imported',
    cubismVersion: mocInfo.label,
    entryFile: entryLocal,
    totalBytes,
    textureCount: loadedTextures,
    hasPhysics,
    hasPose,
    idleMotionGroups,
    allMotionGroups,
    motionCounts,
    expressions,
    eyeBlinkParams: [...new Set(eyeBlinkParams)],
    breathParams: breathParams.length ? [...new Set(breathParams)] : ['ParamBreath'],
    hitAreas: [...new Set(hitAreas)],
    warnings,
    importedAt: now,
  };
  return {manifestPath: entryPath, record, files: bundleFiles};
}

/** Parses one or more Cubism 3/4/5/6 models from an array of normalized path/byte entries. */
export function parseModelEntries(
  entries: readonly RawFileEntry[],
  customName?: string,
  now = Date.now(),
  issues?: ModelImportIssue[],
): ParsedModelPackage[] {
  const fileMap = new Map<string, Uint8Array<ArrayBuffer>>();
  const lowerLookup = new Map<string, string>();
  for (const entry of entries) {
    const clean = sanitizeArchivePath(entry.path);
    if (!clean) continue;
    fileMap.set(clean, entry.bytes);
    lowerLookup.set(clean.toLowerCase(), clean);
  }
  const model3Paths = [...fileMap.keys()].filter(path => /\.model3\.json$/i.test(path));
  if (!model3Paths.length) {
    if (detectLegacyCubism2(entries)) {
      throw new UiError(message('仅支持 Live2D Cubism 3 / 4 / 5 / 6（.model3.json / .moc3）模型，不支持旧版 Cubism 2（.moc）模型。'));
    }
    throw new UiError(message('未在所选内容中找到有效的 .model3.json 模型清单文件。'));
  }
  const ordered = orderedEntriesFromModelList(fileMap, model3Paths);
  const packages: ParsedModelPackage[] = [];
  const errors: string[] = [];
  for (const entryPath of ordered) {
    try {
      const nameOverride = ordered.length === 1 ? customName : undefined;
      packages.push(parseSingleModel3(entryPath, fileMap, lowerLookup, nameOverride, now + packages.length));
    } catch (error) {
      issues?.push({path: entryPath, reason: errorNotice(error)});
      errors.push(`${entryPath}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  if (!packages.length && !issues) {
    throw new UiError({
      ...message('未能成功导入任何 Cubism 3 / 4 / 5 / 6 模型。'),
      detail: errors.join('\n'),
    });
  }
  return packages;
}

/** Imports one or more models from a browser ZIP File / ArrayBuffer. */
export async function parseModelZip(
  data: ZipInput,
  customName?: string,
  signal?: AbortSignal,
): Promise<ParsedModelPackage[]> {
  const entries = await readZipEntries(data, {}, signal);
  signal?.throwIfAborted();
  return parseModelEntries(entries, customName);
}

/** Strip only the picker-supplied root. A ZIP in a subdirectory must stay nested. */
export function selectedFiles(files: readonly File[]): ModelInputFile[] {
  return files.map(file => ({
    file, path: file.webkitRelativePath?.replace(/^[^/]+\//, '') || file.name,
  }));
}

function checkTotal(path: string, total: number) {
  if (total > MAX_MODEL_IMPORT_BYTES) {
    throw new UiError(message('模型文件总大小超过上限\n{0}\n计入此文件后累计大小 {1}，上限 {2}。',
      path, formatImportSize(total), formatImportSize(MAX_MODEL_IMPORT_BYTES)));
  }
}

/** Each root archive has its own namespace. All sources share a single expansion budget. */
export async function parseModelBatch(inputs: readonly ModelInputFile[], signal?: AbortSignal): Promise<ModelBatch> {
  const batch: ModelBatch = {packages: [], skipped: 0, issues: []};
  const loose: ModelInputFile[] = [];
  const archives: {path: string; zip: InspectedZip}[] = [];
  let total = 0;
  for (const input of inputs) {
    signal?.throwIfAborted();
    const {path, file} = input;
    if (!/\.zip$/i.test(path)) {
      loose.push(input);
      total += file.size;
    } else if (path.includes('/')) {
      batch.skipped++;
      continue;
    } else {
      let zip: InspectedZip;
      try {
        // Enforce the total below, outside the per-archive failure handler.
        zip = await inspectZip(file, {maxTotalBytes: Number.MAX_SAFE_INTEGER}, signal);
      } catch (error) {
        signal?.throwIfAborted();
        batch.issues.push({path, reason: errorNotice(error)});
        continue;
      }
      total += zip.declaredTotal;
      archives.push({path, zip});
    }
    checkTotal(path, total);
  }

  function collect(entries: RawFileEntry[], archive?: string) {
    const issues: ModelImportIssue[] = [];
    const packages = parseModelEntries(entries, archive?.replace(/\.zip$/i, ''), Date.now(), issues);
    for (const item of packages) batch.packages.push({...item, archive});
    for (const issue of issues) {
      batch.issues.push({...issue, path: archive ? `${archive}/${issue.path}` : issue.path});
    }
  }

  if (loose.some(({path}) => /\.model3\.json$/i.test(path))) {
    const entries: RawFileEntry[] = [];
    for (const {path, file} of loose) {
      signal?.throwIfAborted();
      try {
        const bytes = new Uint8Array(await file.arrayBuffer());
        if (bytes.length !== file.size) throw new UiError(message('模型文件大小已变化，请重新加载。'));
        entries.push({path, bytes});
      } catch (error) {
        signal?.throwIfAborted();
        batch.issues.push({path, reason: errorNotice(error)});
      }
    }
    signal?.throwIfAborted();
    if (entries.length) {
      try { collect(entries); }
      catch (error) { batch.issues.push({path: '.', reason: errorNotice(error)}); }
    }
  }
  for (const {path, zip} of archives) {
    signal?.throwIfAborted();
    try { collect(await zip.extract(), path); }
    catch (error) {
      signal?.throwIfAborted();
      batch.issues.push({path, reason: errorNotice(error)});
    }
  }
  signal?.throwIfAborted();
  if (!batch.packages.length && !batch.issues.length) {
    batch.issues.push({path: '.', reason: message('未在所选内容中找到有效的 .model3.json 模型清单文件。')});
  }
  return batch;
}

/** A direct file selection or drop never grants directory access. */
export async function parseModelSelection(
  files: readonly File[],
  customName?: string,
  signal?: AbortSignal,
): Promise<ModelBatch> {
  signal?.throwIfAborted();
  if (!files.length) throw new UiError(message('未选择任何模型文件。'));
  const batch: ModelBatch = {packages: [], skipped: 0, issues: []};
  const supported = files.filter(file => {
    if (!/\.(?:rar|7z|tar|gz|tgz|bz2|tbz2?|xz|txz|zst|zipx|cab|lz4|lzma)$/i.test(file.name)) return true;
    batch.issues.push({path: file.name, reason: message('不支持此压缩格式，请使用 ZIP 压缩包。')});
    return false;
  });
  if (!supported.length) return batch;
  if (supported.some(file => /\.zip$/i.test(file.name))) {
    if (files.length === 1 && !files[0]!.webkitRelativePath) {
      const fallbackName = customName?.trim() || files[0]!.name.replace(/\.zip$/i, '');
      batch.packages = await parseModelZip(files[0]!, fallbackName, signal);
      return batch;
    }
    const mixed = await parseModelBatch(selectedFiles(supported), signal);
    mixed.issues.unshift(...batch.issues);
    return mixed;
  }
  let totalBytes = 0;
  for (const file of supported) {
    signal?.throwIfAborted();
    totalBytes += file.size;
    checkTotal(file.webkitRelativePath || file.name, totalBytes);
  }
  const rawEntries: RawFileEntry[] = [];
  for (const file of supported) {
    signal?.throwIfAborted();
    rawEntries.push({ path: file.webkitRelativePath || file.name, bytes: new Uint8Array(await file.arrayBuffer()) });
  }
  signal?.throwIfAborted();
  batch.packages = parseModelEntries(rawEntries, customName);
  return batch;
}

/** Preserve the package-only interface for callers that do not display per-file reports. */
export async function parseModelFileList(
  files: readonly File[],
  customName?: string,
  signal?: AbortSignal,
): Promise<ParsedModelPackage[]> {
  const batch = await parseModelSelection(files, customName, signal);
  if (!batch.packages.length) throw new UiError(batch.issues[0]!.reason);
  return batch.packages;
}
