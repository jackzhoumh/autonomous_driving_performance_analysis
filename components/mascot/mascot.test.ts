import assert from 'node:assert/strict';
import test from 'node:test';
import { deflateRawSync } from 'node:zlib';
import {errorNotice, translate} from '../../base/i18n/i18n';
import {
  createIdleStrategy,
  MotionFirstIdleStrategy,
  NativeBreathBlinkStrategy,
  type ModelParameterDescriptor,
} from './idle-strategy';
import { createMascotLifecycleMachine } from './lifecycle';
import {parseModelBatch, parseModelEntries, parseModelFileList, parseModelZip} from './model-package';
import type {ModelDirectoryHandle} from './model-directory';
import {IndexedDbModelStore} from './model-store';
import {
  BUILTIN_CHARACTER_SPECS,
  clampMascotPosition,
  DEFAULT_BUILTIN_MODEL_ID,
  DEFAULT_MASCOT_CONFIG,
  isBuiltinModelId,
  normalizeMascotConfig,
  resolveIdleMotionGroup,
} from './types';
import { readZipEntries, sanitizeArchivePath } from './zip-reader';


test('model ZIP reads Blob slices within a shared output budget', async () => {
  const archive = buildZip([
    {name: 'empty', data: new Uint8Array(), compress: true},
    {name: 'stored', data: Uint8Array.of(1, 2)},
    {name: 'deflated', data: Uint8Array.of(3, 4), compress: true},
  ]);
  class SlicedZip extends Blob {
    override arrayBuffer(): Promise<ArrayBuffer> { throw Error('unexpected whole-file read'); }
  }
  const blob = new SlicedZip([archive]);
  const rows = await readZipEntries(blob, {maxFileBytes: 2, maxTotalBytes: 4});
  assert.deepEqual(rows.map(row => [...row.bytes]), [[], [1, 2], [3, 4]]);
  await assert.rejects(readZipEntries(blob, {maxTotalBytes: 3}), /total|总/);
});

/** Minimal ZIP builder (Store or Deflate) for deterministic unit tests. */
function buildZip(
  entries: { name: string; data: Uint8Array; compress?: boolean; externalAttr?: number; utf8?: boolean; declaredSize?: number }[],
): Uint8Array<ArrayBuffer> {
  const localParts: Uint8Array[] = [];
  const centralParts: Uint8Array[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBytes = Buffer.from(entry.name, 'utf8');
    const method = entry.compress ? 8 : 0;
    const payload = entry.compress ? deflateRawSync(entry.data) : entry.data;
    const flags = entry.utf8 === false ? 0 : 0x0800;

    const lfh = Buffer.alloc(30 + nameBytes.length);
    lfh.writeUInt32LE(0x04034b50, 0);
    lfh.writeUInt16LE(20, 4);
    lfh.writeUInt16LE(flags, 6);
    lfh.writeUInt16LE(method, 8);
    lfh.writeUInt32LE(payload.length, 18);
    lfh.writeUInt32LE(entry.data.length, 22);
    lfh.writeUInt16LE(nameBytes.length, 26);
    nameBytes.copy(lfh, 30);

    const cdh = Buffer.alloc(46 + nameBytes.length);
    cdh.writeUInt32LE(0x02014b50, 0);
    cdh.writeUInt16LE(20, 4);
    cdh.writeUInt16LE(20, 6);
    cdh.writeUInt16LE(flags, 8);
    cdh.writeUInt16LE(method, 10);
    cdh.writeUInt32LE(payload.length, 20);
    cdh.writeUInt32LE(entry.declaredSize ?? entry.data.length, 24);
    cdh.writeUInt16LE(nameBytes.length, 28);
    cdh.writeUInt32LE((entry.externalAttr ?? 0) >>> 0, 38);
    cdh.writeUInt32LE(offset, 42);
    nameBytes.copy(cdh, 46);

    localParts.push(lfh, payload);
    centralParts.push(cdh);
    offset += lfh.length + payload.length;
  }

  const cdBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);

  const out = Buffer.concat([...localParts, cdBuf, eocd]);
  return new Uint8Array(out.buffer.slice(out.byteOffset, out.byteOffset + out.byteLength));
}

const mib = 1024 * 1024;

test('ZIP preflights every declaration before extracting any entry, including at the default limits', async () => {
  // Stop at the first local header so 512 MiB of test data never has to be allocated.
  class DirectoryOnlyZip extends Blob {
    override slice(start?: number, end?: number) {
      if (start === 0 && end === 30) throw Error('reached extraction');
      return super.slice(start, end);
    }
  }
  const zip = (...sizes: number[]) => new DirectoryOnlyZip([buildZip(sizes.map((declaredSize, i) => ({
    name: `model/texture_${i}.png`, data: new Uint8Array(), compress: true, declaredSize,
  })))]);
  const entry = 128 * mib;
  await assert.rejects(readZipEntries(zip(entry, entry, entry, entry)), /reached extraction/);
  await assert.rejects(readZipEntries(zip(1, entry + 1)), error => {
    const notice = errorNotice(error);
    assert.match(translate(notice, 'zh-CN'), /单项解压上限.*model\/texture_1.png.*134217729.*128 MiB/s);
    assert.match(translate(notice, 'en'), /per-file.*model\/texture_1.png.*134217729.*128 MiB/s);
    return true;
  });
  await assert.rejects(readZipEntries(zip(entry, entry, entry, entry, 1)), error => {
    const notice = errorNotice(error);
    assert.match(translate(notice, 'zh-CN'), /总解压上限.*texture_4.png.*536870913.*512 MiB/s);
    assert.match(translate(notice, 'en'), /total.*texture_4.png.*536870913.*512 MiB/s);
    return true;
  });
  await assert.rejects(readZipEntries(zip(1, 2), {maxFileBytes: 1}), /texture_1.png.*2 B.*1 B/s);
});

test('Store and Deflate still reject mismatched output, including declared empty entries', async () => {
  for (const compress of [false, true]) {
    for (const declaredSize of [0, 2]) {
      const data = buildZip([{name: 'invalid', data: Uint8Array.of(1), compress, declaredSize}]);
      await assert.rejects(readZipEntries(data), /实际长度与声明不一致/);
    }
  }
});

test('folder and loose file imports preflight only the batch size before reading any file', async () => {
  let reads = 0;
  function input(name: string, size: number, relativePath = '') {
    return Object.defineProperties(new File([], name), {
      webkitRelativePath: {value: relativePath},
      size: {value: size},
      arrayBuffer: {value: async () => { reads++; throw Error('reached file read'); }},
    });
  }
  const first = input('big.png', 200 * mib);
  const last = input('last.png', 312 * mib, 'model/last.png');
  await assert.rejects(parseModelFileList([first, last]), /reached file read/);
  assert.equal(reads, 1);
  await assert.rejects(parseModelFileList([first, input('extra', 1), last]), error => {
    const notice = errorNotice(error);
    assert.match(translate(notice, 'zh-CN'), /模型文件.*model\/last.png.*536870913.*512 MiB/s);
    assert.match(translate(notice, 'en'), /model files.*model\/last.png.*536870913.*512 MiB/is);
    return true;
  });
  assert.equal(reads, 1);
});

function parserFixture(name: string, prefix = '') {
  const entry = (file: string, bytes: Uint8Array<ArrayBuffer>) =>
    ({path: prefix ? prefix + '/' + file : file, bytes});
  const encode = (data: unknown) => new TextEncoder().encode(JSON.stringify(data));
  const refs = {Moc: 'sample.moc3', Textures: ['texture.png'], Motions: {Idle: [{File: 'idle.motion3.json'}]}};
  return [
    entry(name + '.model3.json', encode({Version: 3, FileReferences: refs,
      Groups: [{Name: 'EyeBlink', Ids: ['ParamEyeLOpen', 'ParamEyeROpen']}]})),
    entry('sample.moc3', new Uint8Array([77, 79, 67, 51, 3, 0, 0, 0])),
    entry('texture.png', new Uint8Array([0])),
    entry('idle.motion3.json', encode({})),
  ];
}

function makeParam(id: string, min = -30, max = 30, defaultValue = 0): ModelParameterDescriptor {
  return { id, min, max, defaultValue };
}

test('an interrupted in-memory model batch leaves the existing library intact', async () => {
  const files = parserFixture('Mark');
  const zipped = (entries: typeof files) => buildZip(entries.map(f => ({name: f.path, data: f.bytes, compress: true})));
  let cancelAtCommit = false;
  const store = new IndexedDbModelStore(() => {
    const operation = new AbortController();
    let checks = 0;
    return {signal: operation.signal, check() {
      if (++checks === 2 && cancelAtCommit) operation.abort();
      operation.signal.throwIfAborted();
    }};
  });
  const [original] = await store.importZip(zipped(files));
  const batch = zipped([1, 2].flatMap(index => parserFixture('Mark', String(index)).map(item =>
    item.path.endsWith('texture.png') ? {...item, bytes: Uint8Array.of(index)} : item)));
  cancelAtCommit = true;
  await assert.rejects(store.importZip(batch), {name: 'AbortError'});
  assert.deepEqual((await store.listImported()).map(m => m.id), [original!.id]);
  cancelAtCommit = false;
  assert.equal((await store.importZip(batch)).length, 2);
  assert.equal((await store.listImported()).length, 3);
});

function modelArchive(texture: number, name = 'model.ZIP') {
  return new File([buildZip(parserFixture('Mark', 'package').map(({path, bytes}) => ({
    name: path, data: path.endsWith('texture.png') ? Uint8Array.of(texture) : bytes, compress: true,
  })))], name);
}

function directoryFixture(files: File[], name = 'models') {
  return {
    kind: 'directory', name,
    async queryPermission() { return 'granted'; },
    async isSameEntry(other: ModelDirectoryHandle) { return this === other; },
    async *entries() {
      for (const file of files) yield [file.name, {kind: 'file', getFile: async () => file}];
    },
  } as unknown as ModelDirectoryHandle;
}

function memoryLibrary() {
  return new IndexedDbModelStore(() => ({signal: new AbortController().signal, check() {}}));
}

test('root ZIPs have isolated paths, nested ZIPs are skipped and invalid archives are reported', async () => {
  const tooLarge = buildZip([{name: 'editor.psd', data: new Uint8Array(), compress: true, declaredSize: 129 * mib}]);
  const archives = [modelArchive(1), modelArchive(2, 'next.zip'), new File(['broken'], 'bad.zip'),
    new File([tooLarge], 'editor.zip'), modelArchive(3, 'nested.zip')];
  const inputs = archives.map(file => ({file, path: file.name === 'nested.zip' ? 'sub/nested.zip' : file.name}));
  const batch = await parseModelBatch(inputs);
  assert.equal(batch.skipped, 1);
  assert.deepEqual(batch.issues.map(item => item.path), ['bad.zip', 'editor.zip']);
  assert.match(translate(batch.issues[1]!.reason, 'en'), /editor.psd.*128 MiB/s);
  assert.deepEqual(batch.packages.map(pkg => pkg.files.get('texture.png')?.[0]), [1, 2]);
  const picked = inputs.map(({file, path}) => Object.defineProperty(file, 'webkitRelativePath', {value: 'models/' + path}));
  assert.equal((await parseModelFileList(picked)).length, 2);
  await assert.rejects(parseModelFileList([picked.at(-1)!]), /model3.json/);
});

test('flat ZIP selections expand multiple archives and combine them with loose models', async () => {
  const archives = [modelArchive(1), modelArchive(2, 'second.zip')];
  const loose = parserFixture('Loose').map(({path, bytes}) => new File([bytes], path));
  const textures = async (files: File[]) => (await parseModelFileList(files))
    .map(pkg => pkg.files.get('texture.png')?.[0]);
  assert.deepEqual(await textures(archives), [1, 2]);
  assert.deepEqual(await textures([...loose, ...archives]), [0, 1, 2]);
  await assert.rejects(parseModelFileList([new File(['unsupported'], 'model.7Z')]), /ZIP/);
});

test('direct imports report duplicates and bad archives without replacing the remembered folder', async () => {
  const store = memoryLibrary();
  const original = await store.syncDirectory(directoryFixture([modelArchive(1)]), '');
  const before = store.folderSnapshot();
  const id = original!.records[0]!.id;
  const oversized = buildZip([{name: 'big.bin', data: new Uint8Array(), compress: true, declaredSize: 128 * mib + 1}]);
  const result = await store.importFileBatch([
    modelArchive(1, 'copy.zip'), modelArchive(2), modelArchive(2, 'same.zip'),
    new File([oversized], 'big.zip'), new File(['invalid'], 'bad.zip'), new File([], 'wrong.rar'),
  ], id);
  assert.deepEqual([result.added, result.duplicates, result.failed], [1, 2, 3]);
  assert.deepEqual(result.issues.map(issue => issue.path).sort(), ['bad.zip', 'big.zip', 'wrong.rar']);
  assert.match(translate(result.issues.find(issue => issue.path === 'big.zip')!.reason, 'en'), /big.bin.*128 MiB/s);
  assert.equal((await store.listImported()).length, 2);
  const full = buildZip(Array.from({length: 4}, (_, index) => ({
    name: String(index), data: new Uint8Array(), compress: true, declaredSize: 128 * mib,
  })));
  await assert.rejects(store.importFileBatch([modelArchive(3), new File([full], 'overflow.ZIP')], id),
    /总大小超过上限.*overflow.ZIP.*512 MiB/s);
  const failed = await store.importFileBatch([new File([], 'one.zip'), new File([], 'two.zip')], id);
  assert.equal(failed.failed, 2);
  assert.equal(failed.records.length, 0);
  assert.equal((await store.listImported()).length, 2);
  assert.equal(store.folderSnapshot(), before);
  assert.deepEqual((await store.syncDirectory(undefined, id, true))?.changedIds, []);
});

test('mixed imports count loose bytes and expanded ZIP sizes once before reading any content', async () => {
  const zip = modelArchive(0);
  const raw = await readZipEntries(zip);
  const expanded = raw.reduce((sum, entry) => sum + entry.bytes.byteLength, 0);
  let reads = 0;
  const loose = (extra: number) => Object.defineProperties(new File([], 'padding'), {
    size: {value: 512 * mib - 2 * expanded + extra},
    arrayBuffer: {value: async () => { reads++; throw Error('unexpected source read'); }},
  });
  const inputs = (extra: number) => [{file: loose(extra), path: 'padding'}, {file: zip, path: 'first.zip'},
    {file: modelArchive(1), path: 'second.zip'}];
  assert.equal((await parseModelBatch(inputs(0))).packages.length, 2);
  await assert.rejects(parseModelBatch(inputs(1)), /second.zip.*536870913 B/s);
  assert.equal(reads, 0);
});

test('remembered directory refresh updates a stable model, splits aliases and restores deletions', async () => {
  const store = memoryLibrary();
  const files = [modelArchive(1), modelArchive(1, 'copy.zip')];
  const handle = directoryFixture(files);
  const first = await store.syncDirectory(handle, '');
  assert.equal(first?.added, 1);
  assert.equal(first?.duplicates, 1);
  const id = first!.records[0]!.id;
  await store.renameImported(id, 'Custom name');
  const bytes = await store.storageUsageBytes();
  const again = await store.syncDirectory(undefined, id, true);
  assert.deepEqual(again?.changedIds, []);
  assert.equal(await store.storageUsageBytes(), bytes);
  files[0] = modelArchive(2);
  files[1] = modelArchive(2, 'copy.zip');
  const updated = await store.syncDirectory(undefined, id, true);
  assert.deepEqual(updated?.changedIds, [id]);
  assert.equal((await store.getImported(id))!.name, 'Custom name');
  assert.equal((await store.loadImportedBundle(id))!.files.get('texture.png')![0], 2);
  files[1] = modelArchive(3, 'copy.zip');
  const split = await store.syncDirectory(undefined, id, true);
  assert.equal(split?.added, 1);
  assert.equal((await store.listImported()).length, 2);
  files.pop();
  await store.syncDirectory(undefined, id, true);
  assert.equal((await store.listImported()).length, 2);
  await store.deleteImported(id);
  assert.equal((await store.syncDirectory(undefined, '', true))?.added, 1);
  await store.clearImported();
  assert.equal((await store.syncDirectory(undefined, '', true))?.added, 1);
  await store.forgetDirectory();
  assert.equal(await store.syncDirectory(undefined, '', true), undefined);
  assert.equal((await store.listImported()).length, 1);
});

test('failed, unauthorized or superseded scans cannot overwrite the last successful directory', async () => {
  const store = memoryLibrary();
  const first = directoryFixture([modelArchive(1)], 'original');
  await store.syncDirectory(first, '');
  await store.syncDirectory(directoryFixture([new File(['oops'], 'bad.zip')], 'broken'), '');
  assert.equal(store.folderSnapshot().directory?.name, 'original');
  first.queryPermission = async () => 'prompt';
  first.entries = async function*() { throw Error('read without permission'); };
  assert.equal(await store.syncDirectory(undefined, '', true), undefined);
  assert.equal(store.folderSnapshot().permission, 'prompt');
  const late = directoryFixture([], 'late');
  let release!: () => void;
  let started!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  const reading = new Promise<void>(resolve => { started = resolve; });
  late.entries = async function*() { started(); await pending; return undefined; };
  const stale = store.syncDirectory(late, '');
  await reading;
  await store.syncDirectory(directoryFixture([modelArchive(2)], 'latest'), '');
  release();
  await stale;
  assert.equal(store.folderSnapshot().directory?.name, 'latest');
  assert.equal((await store.listImported()).length, 2);
});

test('a concurrent rename prevents an older folder snapshot from committing', async () => {
  const store = memoryLibrary();
  const initial = await store.syncDirectory(directoryFixture([modelArchive(1)]), '');
  const id = initial!.records[0]!.id;
  const candidate = directoryFixture([modelArchive(2)], 'replacement');
  candidate.queryPermission = async () => {
    await store.renameImported(id, 'New name');
    return 'granted';
  };
  await store.syncDirectory(candidate, id);
  assert.match(translate(store.folderSnapshot().error!, 'en'), /Another operation/);
  assert.equal(store.folderSnapshot().directory?.name, 'models');
  assert.deepEqual((await store.listImported()).map(record => record.name), ['New name']);
  assert.equal((await store.loadImportedBundle(id))!.files.get('texture.png')![0], 1);
});

test('exchanging two ZIP payloads preserves each source ID and the selected label', async () => {
  const store = memoryLibrary();
  const files = [modelArchive(1, 'a.zip'), modelArchive(2, 'b.zip')];
  const initial = await store.syncDirectory(directoryFixture(files), '');
  const [a, b] = initial!.records;
  await store.renameImported(a!.id, 'Pinned A');
  files[0] = modelArchive(2, 'a.zip');
  files[1] = modelArchive(1, 'b.zip');
  const swapped = await store.syncDirectory(undefined, a!.id, true);
  assert.equal(swapped?.updated, 2);
  assert.equal((await store.getImported(a!.id))!.name, 'Pinned A');
  assert.equal((await store.loadImportedBundle(a!.id))!.files.get('texture.png')![0], 2);
  assert.equal((await store.loadImportedBundle(b!.id))!.files.get('texture.png')![0], 1);
});

test('normalizeMascotConfig clamps fields, defaults to an empty local library, and preserves overrides', () => {
  const defaults = normalizeMascotConfig(undefined);
  assert.deepEqual(defaults, DEFAULT_MASCOT_CONFIG);
  assert.equal(defaults.enabled, false);
  assert.equal(defaults.activeModelId, DEFAULT_BUILTIN_MODEL_ID);
  assert.equal(defaults.position.anchor, 'bottom-right');
  assert.equal(defaults.position.right, 16);
  assert.equal(defaults.position.bottom, 16);

  const clamped = normalizeMascotConfig({
    enabled: true,
    activeModelId: 'imported:abc',
    width: 9999,
    height: 10,
    scale: 5,
    opacity: 0.01,
    maxFps: 144,
    maxDpr: 8,
    position: { anchor: 'bottom-right', right: -50, bottom: 200 },
    modelOverrides: {
      'imported:abc': { idleMotionGroup: 'Idle', expression: 'Smile', scale: 1.2 },
    },
  });
  assert.equal(clamped.enabled, true);
  assert.equal(clamped.activeModelId, 'imported:abc');
  assert.equal(normalizeMascotConfig({enabled: true, activeModelId: 'builtin:wanko'}).enabled, false);
  assert.equal(normalizeMascotConfig({enabled: true, activeModelId: ''}).enabled, false);
  assert.equal(clamped.width, 640);
  assert.equal(clamped.height, 140);
  assert.equal(clamped.scale, 3);
  assert.equal(clamped.opacity, 0.2);
  assert.equal(clamped.maxFps, 120);
  assert.equal(clamped.maxDpr, 3);
  assert.equal(clamped.position.right, 0);
  assert.equal(clamped.position.bottom, 200);
  assert.deepEqual(clamped.modelOverrides['imported:abc'], { idleMotionGroup: 'Idle', expression: 'Smile', scale: 1.2 });

  const pos = clampMascotPosition({ anchor: 'bottom-right', right: 2000, bottom: -10 }, 240, 300, 1000, 800);
  assert.equal(pos.right, 760);
  assert.equal(pos.bottom, 0);

  assert.equal(isBuiltinModelId('builtin:hiyori'), true);
  assert.equal(isBuiltinModelId('imported:custom'), false);
  assert.equal(resolveIdleMotionGroup(['TapBody', 'idle_01', 'Idle']), 'Idle');
  assert.equal(resolveIdleMotionGroup(['TapBody', 'Standby']), 'Standby');
  assert.equal(resolveIdleMotionGroup(['TapBody']), null);
});

test('readZipEntries handles Store, Deflate, CJK filenames, and blocks traversal/zip-bomb/symlinks', async () => {
  const hello = Buffer.from('hello-store-data', 'utf8');
  const repeated = Buffer.from('live2d-deflate-payload-'.repeat(120), 'utf8');
  const zip = buildZip([
    { name: '模型/hiyori.model3.json', data: hello, compress: false },
    { name: '模型/motion.json', data: repeated, compress: true },
    { name: '__MACOSX/._junk', data: Buffer.from('x'), compress: false },
    { name: '模型/.DS_Store', data: Buffer.from('x'), compress: false },
    { name: '模型/symlink.txt', data: Buffer.from('/etc/passwd'), compress: false, externalAttr: (0o120777 << 16) >>> 0 },
  ]);
  const entries = await readZipEntries(zip);
  assert.equal(entries.length, 2);
  assert.equal(entries[0]!.path, '模型/hiyori.model3.json');
  assert.equal(Buffer.from(entries[0]!.bytes).toString('utf8'), 'hello-store-data');
  assert.equal(entries[1]!.path, '模型/motion.json');
  assert.equal(Buffer.from(entries[1]!.bytes).toString('utf8'), repeated.toString('utf8'));

  assert.throws(() => sanitizeArchivePath('../evil.moc3'), /Unsafe archive path/);
  assert.throws(() => sanitizeArchivePath('/etc/passwd'), /Unsafe archive path/);
  assert.throws(() => sanitizeArchivePath('C:/windows/system.ini'), /Unsafe archive path/);

  const badZip = buildZip([{ name: 'a/../../escape.txt', data: Buffer.from('bad') }]);
  await assert.rejects(() => readZipEntries(badZip), /Unsafe archive path/);

  const overCountZip = buildZip([
    { name: 'a.txt', data: Buffer.from('1') },
    { name: 'b.txt', data: Buffer.from('2') },
  ]);
  await assert.rejects(() => readZipEntries(overCountZip, { maxEntries: 1 }), /条目数量超过上限.*2.*1/);

  const overSizeZip = buildZip([{ name: 'big.bin', data: Buffer.alloc(1024), compress: true }]);
  await assert.rejects(() => readZipEntries(overSizeZip, { maxFileBytes: 512 }), /单项解压上限/);
});

test('parseModelEntries & parseModelZip validate Cubism 3-6 models, support model_list.json, and reject Cubism 2', async () => {
  // 1. Synthetic manifest with an idle motion
  const markFiles = parserFixture('Mark', 'Mark');
  const markZip = buildZip(markFiles.map(f => ({ name: f.path, data: f.bytes, compress: true })));
  const markPkgs = await parseModelZip(markZip);
  assert.equal(markPkgs.length, 1);
  assert.equal(markPkgs[0]!.record.name, 'Mark');
  assert.equal(markPkgs[0]!.record.origin, 'imported');
  assert.equal(markPkgs[0]!.record.idleMotionGroups[0], 'Idle');
  assert(markPkgs[0]!.record.textureCount >= 1);
  assert(markPkgs[0]!.record.eyeBlinkParams.length >= 2);

  // 2. Modified test manifest with Idle motions stripped -> empty idleMotionGroups
  const noIdleFiles = markFiles.map(f => {
    if (!f.path.endsWith('.model3.json')) return f;
    const json = JSON.parse(Buffer.from(f.bytes).toString('utf8'));
    delete json.FileReferences.Motions.Idle;
    const raw = Buffer.from(JSON.stringify(json), 'utf8');
    return { path: f.path, bytes: new Uint8Array(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength)) };
  });
  const noIdlePkgs = parseModelEntries(noIdleFiles, 'Mark-NoIdle');
  assert.equal(noIdlePkgs.length, 1);
  assert.equal(noIdlePkgs[0]!.record.name, 'Mark-NoIdle');
  assert.deepEqual(noIdlePkgs[0]!.record.idleMotionGroups, []);

  // 3. Multi-model collection ordered by live2d-widget-style model_list.json
  const riceFiles = parserFixture('Rice', 'model/Rice');
  const markInCollection = markFiles.map(f => ({ path: `model/${f.path}`, bytes: f.bytes }));
  const listRaw = Buffer.from(JSON.stringify({ models: ['Rice', 'Mark'] }), 'utf8');
  const multiPkgs = parseModelEntries([
    ...markInCollection,
    ...riceFiles,
    { path: 'model_list.json', bytes: new Uint8Array(listRaw.buffer.slice(listRaw.byteOffset, listRaw.byteOffset + listRaw.byteLength)) },
  ]);
  assert.equal(multiPkgs.length, 2);
  assert.equal(multiPkgs[0]!.record.name, 'Rice');
  assert.equal(multiPkgs[1]!.record.name, 'Mark');

  // 4. Reject legacy Cubism 2 (.moc / .model.json / index.json)
  const cubism2Moc = Buffer.from('moc\x02legacy', 'utf8');
  const cubism2Manifest = Buffer.from(JSON.stringify({ model: 'pio.moc', textures: ['texture_00.png'] }), 'utf8');
  assert.throws(
    () =>
      parseModelEntries([
        { path: 'pio/index.json', bytes: new Uint8Array(cubism2Manifest) },
        { path: 'pio/pio.moc', bytes: new Uint8Array(cubism2Moc) },
      ]),
    /Cubism 2/,
  );
  assert.throws(
    () =>
      parseModelEntries([
        { path: 'shizuku/shizuku.model.json', bytes: new Uint8Array(cubism2Manifest) },
        { path: 'shizuku/shizuku.moc', bytes: new Uint8Array(cubism2Moc) },
      ]),
    /Cubism 2/,
  );
});

test('NativeBreathBlinkStrategy resolves Hiyori, Wanko (UPPER_SNAKE), and Rice (posture-only without ParamBreath)', () => {
  const baseOpts = {
    origin: 'builtin' as const,
    breathEnabled: true,
    breathScale: 1,
    blinkEnabled: true,
    blinkIntervalSec: 3.5,
    preferNativeIdleMotion: true,
    fallbackBreathBlink: true,
  };
  const strategy = createIdleStrategy('builtin');
  assert(strategy instanceof NativeBreathBlinkStrategy);

  // Hiyori: standard camelCase, ignores Idle motions for built-ins
  const hiyoriParams = [
    makeParam('ParamBreath', 0, 1, 0),
    makeParam('ParamAngleX'),
    makeParam('ParamAngleY'),
    makeParam('ParamAngleZ'),
    makeParam('ParamBodyAngleX', -10, 10, 0),
    makeParam('ParamEyeLOpen', 0, 1, 1),
    makeParam('ParamEyeROpen', 0, 1, 1),
  ];
  const hiyoriPlan = strategy.plan(hiyoriParams, ['ParamEyeLOpen', 'ParamEyeROpen'], ['Idle', 'TapBody'], baseOpts);
  assert.equal(hiyoriPlan.kind, 'breath-blink');
  assert.equal(hiyoriPlan.idleMotionGroup, null);
  assert.deepEqual(
    hiyoriPlan.breathChannels.map(c => c.parameterId),
    ['ParamBreath', 'ParamAngleX', 'ParamAngleY', 'ParamAngleZ', 'ParamBodyAngleX'],
  );
  assert.deepEqual(hiyoriPlan.eyeBlinkParamIds, ['ParamEyeLOpen', 'ParamEyeROpen']);
  assert.equal(hiyoriPlan.applyBreath, true);
  assert.equal(hiyoriPlan.applyBlink, true);

  // Wanko: UPPER_SNAKE_CASE parameters
  const wankoParams = [
    makeParam('PARAM_BREATH', 0, 1, 0),
    makeParam('PARAM_ANGLE_X'),
    makeParam('PARAM_ANGLE_Y'),
    makeParam('PARAM_ANGLE_Z'),
    makeParam('PARAM_BODY_ANGLE_X', -10, 10, 0),
    makeParam('PARAM_EYE_L_OPEN', 0, 1, 1),
    makeParam('PARAM_EYE_R_OPEN', 0, 1, 1),
  ];
  const wankoPlan = strategy.plan(wankoParams, [], ['Idle'], baseOpts);
  assert.equal(wankoPlan.breathChannels[0]!.parameterId, 'PARAM_BREATH');
  assert.deepEqual(wankoPlan.eyeBlinkParamIds, ['PARAM_EYE_L_OPEN', 'PARAM_EYE_R_OPEN']);

  // Rice: no ParamBreath, only posture + eye blink
  const riceParams = [
    makeParam('ParamAngleX'),
    makeParam('ParamAngleZ'),
    makeParam('ParamBodyAngleX', -10, 10, 0),
    makeParam('ParamEyeLOpen', 0, 1, 1),
    makeParam('ParamEyeROpen', 0, 1, 1),
  ];
  const ricePlan = strategy.plan(riceParams, ['ParamEyeLOpen', 'ParamEyeROpen'], ['Idle'], baseOpts);
  assert.deepEqual(
    ricePlan.breathChannels.map(c => c.parameterId),
    ['ParamAngleX', 'ParamAngleZ', 'ParamBodyAngleX'],
  );
  assert.equal(ricePlan.applyBreath, true);
  assert.equal(ricePlan.applyBlink, true);

  // Verify all 8 built-in specs are declared and unique
  assert.equal(BUILTIN_CHARACTER_SPECS.length, 8);
  assert.equal(new Set(BUILTIN_CHARACTER_SPECS.map(s => s.id)).size, 8);
});

test('MotionFirstIdleStrategy prefers native Idle motion and falls back cleanly when absent', () => {
  const strategy = createIdleStrategy('imported');
  assert(strategy instanceof MotionFirstIdleStrategy);

  const params = [
    makeParam('ParamBreath', 0, 1, 0),
    makeParam('ParamEyeLOpen', 0, 1, 1),
    makeParam('ParamEyeROpen', 0, 1, 1),
  ];
  const baseOpts = {
    origin: 'imported' as const,
    breathEnabled: true,
    breathScale: 1,
    blinkEnabled: true,
    blinkIntervalSec: 3.5,
    preferNativeIdleMotion: true,
    fallbackBreathBlink: true,
  };

  // Imported model with Idle motion -> motion-first
  const withIdle = strategy.plan(params, ['ParamEyeLOpen', 'ParamEyeROpen'], ['TapBody', 'Idle'], baseOpts);
  assert.equal(withIdle.kind, 'motion-first');
  assert.equal(withIdle.idleMotionGroup, 'Idle');

  // Imported model with user-selected idle motion group override
  const customGroup = strategy.plan(params, ['ParamEyeLOpen', 'ParamEyeROpen'], ['TapBody', 'Dance'], {
    ...baseOpts,
    preferredIdleGroup: 'Dance',
  });
  assert.equal(customGroup.kind, 'motion-first');
  assert.equal(customGroup.idleMotionGroup, 'Dance');

  // Imported model without Idle motion -> motion-fallback with breath & blink
  const fallback = strategy.plan(params, ['ParamEyeLOpen', 'ParamEyeROpen'], ['TapBody'], baseOpts);
  assert.equal(fallback.kind, 'motion-fallback');
  assert.equal(fallback.idleMotionGroup, null);
  assert.equal(fallback.applyBreath, true);
  assert.equal(fallback.applyBlink, true);

  // Fallback disabled -> motion-fallback without breath/blink
  const noFallback = strategy.plan(params, ['ParamEyeLOpen', 'ParamEyeROpen'], ['TapBody'], {
    ...baseOpts,
    fallbackBreathBlink: false,
  });
  assert.equal(noFallback.kind, 'motion-fallback');
  assert.equal(noFallback.applyBreath, false);
  assert.equal(noFallback.applyBlink, false);
});

test('mascot lifecycle machine manages lazy boot, multi-reason pause/resume, and full disposal', () => {
  const actor = createMascotLifecycleMachine();
  assert.equal(actor.getSnapshot().value, 'unloaded');

  // Stage 1: opening settings does not load WebGL runtime
  actor.send({ type: 'OPEN_SETTINGS' });
  assert.equal(actor.getSnapshot().value, 'settingsOnly');

  // Stage 2: enable -> loadingRuntime -> running
  actor.send({ type: 'ENABLE', modelId: 'builtin:hiyori' });
  assert.equal(actor.getSnapshot().value, 'loadingRuntime');
  actor.send({ type: 'RUNTIME_READY' });
  assert.equal(actor.getSnapshot().value, 'running');

  // Concurrent pause reasons: background + locked
  actor.send({ type: 'PAUSE', reason: 'background' });
  assert.equal(actor.getSnapshot().value, 'paused');
  actor.send({ type: 'PAUSE', reason: 'locked' });
  assert.equal(actor.getSnapshot().value, 'paused');
  // Resuming background while still locked MUST stay paused
  actor.send({ type: 'RESUME', reason: 'background' });
  assert.equal(actor.getSnapshot().value, 'paused');
  // Resuming locked returns to running
  actor.send({ type: 'RESUME', reason: 'locked' });
  assert.equal(actor.getSnapshot().value, 'running');

  // Disable disposes and returns to settingsOnly
  actor.send({ type: 'DISABLE' });
  assert.equal(actor.getSnapshot().value, 'disposing');
  actor.send({ type: 'DISPOSED' });
  assert.equal(actor.getSnapshot().value, 'settingsOnly');

  // Disable while loadingRuntime -> disposing -> settingsOnly
  actor.send({ type: 'ENABLE', modelId: 'builtin:ren' });
  assert.equal(actor.getSnapshot().value, 'loadingRuntime');
  actor.send({ type: 'DISABLE' });
  assert.equal(actor.getSnapshot().value, 'disposing');
  actor.send({ type: 'DISPOSED' });
  assert.equal(actor.getSnapshot().value, 'settingsOnly');
  actor.stop();
});
