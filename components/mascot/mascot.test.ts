import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { deflateRawSync } from 'node:zlib';
import {
  createIdleStrategy,
  MotionFirstIdleStrategy,
  NativeBreathBlinkStrategy,
  type ModelParameterDescriptor,
} from './idle-strategy';
import { createMascotLifecycleMachine } from './lifecycle';
import { parseModelEntries, parseModelZip } from './model-package';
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

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const SAMPLES_ROOT = path.join(ROOT, 'third_party/live2d-cubism-web-samples/src/Samples/Resources');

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
  entries: { name: string; data: Uint8Array; compress?: boolean; externalAttr?: number; utf8?: boolean }[],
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
    cdh.writeUInt32LE(entry.data.length, 24);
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

async function readDirectoryFiles(dir: string, prefix = ''): Promise<{ path: string; bytes: Uint8Array<ArrayBuffer> }[]> {
  const out: { path: string; bytes: Uint8Array<ArrayBuffer> }[] = [];
  for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      out.push(...(await readDirectoryFiles(full, rel)));
    } else if (entry.isFile()) {
      const buf = await fs.readFile(full);
      out.push({ path: rel, bytes: new Uint8Array(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength)) });
    }
  }
  return out;
}

function makeParam(id: string, min = -30, max = 30, defaultValue = 0): ModelParameterDescriptor {
  return { id, min, max, defaultValue };
}

test('an interrupted in-memory model batch leaves the existing library intact', async () => {
  const files = await readDirectoryFiles(path.join(SAMPLES_ROOT, 'Mark'));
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
  const manifest = files.find(f => f.path.endsWith('.model3.json'))!;
  const batch = zipped([...files, {path: 'Second.model3.json', bytes: manifest.bytes}]);
  cancelAtCommit = true;
  await assert.rejects(store.importZip(batch), {name: 'AbortError'});
  assert.deepEqual((await store.listImported()).map(m => m.id), [original!.id]);
  cancelAtCommit = false;
  assert.equal((await store.importZip(batch)).length, 2);
  assert.equal((await store.listImported()).length, 3);
});

test('normalizeMascotConfig clamps fields, defaults to hidden bottom-right Hiyori, and preserves overrides', () => {
  const defaults = normalizeMascotConfig(undefined);
  assert.deepEqual(defaults, DEFAULT_MASCOT_CONFIG);
  assert.equal(defaults.enabled, false);
  assert.equal(defaults.activeModelId, DEFAULT_BUILTIN_MODEL_ID);
  assert.equal(defaults.position.anchor, 'bottom-right');
  assert.equal(defaults.position.right, 16);
  assert.equal(defaults.position.bottom, 16);

  const clamped = normalizeMascotConfig({
    enabled: true,
    activeModelId: 'builtin:wanko',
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
  assert.equal(clamped.activeModelId, 'builtin:wanko');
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
  await assert.rejects(() => readZipEntries(overCountZip, { maxEntries: 1 }), /too many entries/);

  const overSizeZip = buildZip([{ name: 'big.bin', data: Buffer.alloc(1024), compress: true }]);
  await assert.rejects(() => readZipEntries(overSizeZip, { maxFileBytes: 512 }), /单项解压上限/);
});

test('parseModelEntries & parseModelZip validate Cubism 3-6 models, support model_list.json, and reject Cubism 2', async () => {
  // 1. Official Mark model with Idle motions
  const markFiles = await readDirectoryFiles(path.join(SAMPLES_ROOT, 'Mark'), 'Mark');
  const markZip = buildZip(markFiles.map(f => ({ name: f.path, data: f.bytes, compress: true })));
  const markPkgs = await parseModelZip(markZip);
  assert.equal(markPkgs.length, 1);
  assert.equal(markPkgs[0]!.record.name, 'Mark');
  assert.equal(markPkgs[0]!.record.origin, 'imported');
  assert.equal(markPkgs[0]!.record.idleMotionGroups[0], 'Idle');
  assert(markPkgs[0]!.record.textureCount >= 1);
  assert(markPkgs[0]!.record.eyeBlinkParams.length >= 2);

  // 2. Modified Mark model with Idle motions stripped -> empty idleMotionGroups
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
  const riceFiles = await readDirectoryFiles(path.join(SAMPLES_ROOT, 'Rice'), 'model/Rice');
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
