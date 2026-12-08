import assert from 'node:assert/strict';
import test from 'node:test';
import { randomBytes } from 'node:crypto';
import {
  decode91,
  encode91,
  packBusiness,
  readBusiness
} from '../components/security/release-payload';
import { expand } from '../components/security/xz';
// @ts-expect-error Native build helper is Node ESM.
import { compressXz, releaseCompression } from './release-compression.mjs';

test('release default encodes two interoperable XZ/LZMA2 preset 6 CRC32 sections', async () => {
  assert.deepEqual(releaseCompression, { format: 'xz', algorithm: 'lzma2', preset: 6, check: 'crc32' });
  const body = {
    body: '设置 <main>中英 🌏</main>',
    css: 'main{}',
    js: 'void 0',
    analysis: '分析',
    conversion: '',
    recordWasm: Uint8Array.of(0, 255, 1),
    solverWasm: Uint8Array.of(0, 97, 115, 109)
  };
  const bytes = packBusiness(body);
  for (const raw of [new TextEncoder().encode('认证'), bytes]) {
    const compressed: Uint8Array<ArrayBuffer> = await compressXz(raw);
    assert.deepEqual(compressed, await compressXz(raw, 6));
    assert.equal(Buffer.from(compressed.subarray(0, 8)).toString('hex'), 'fd377a585a000001');
    assert.deepEqual(await expand(compressed, raw.length), raw);
    await assert.rejects(expand(compressed.slice(0, -1), raw.length));
    const corrupt = Uint8Array.from(compressed);
    corrupt[8] ^= 1;
    await assert.rejects(expand(corrupt, raw.length));
    await assert.rejects(expand(compressed, raw.length + 1));
  }
  assert.deepEqual(readBusiness(bytes), body);
  assert.throws(() => readBusiness(bytes.subarray(0, -1)));
  assert.throws(() => readBusiness(new Uint8Array([...bytes, 0])));
});

test('additional Worker binaries round-trip once per identity and reject malformed directories', () => {
  const bytes = Uint8Array.of(0,97,115,109);
  const binary = {id:'a'.repeat(64),tools:['analysis','conversion'] as ('analysis'|'conversion')[],bytes};
  const payload = {body:'',css:'',js:'',analysis:'a',conversion:'c',recordWasm:bytes,
    solverWasm:bytes,logging:'log',glogWasm:bytes,binaries:[binary]};
  const packed = packBusiness(payload);
  assert.deepEqual(readBusiness(packed),payload);
  assert.throws(()=>readBusiness(packed.subarray(0,-1)),/Truncated/);
  assert.throws(()=>readBusiness(packBusiness({...payload,binaries:[binary,binary]})),/Invalid worker binary/);
  assert.throws(()=>packBusiness({...payload,logging:undefined,glogWasm:undefined}),/Missing logging/);
});

test('HTML text encoding round trips all byte values and tail lengths', () => {
  for (let n = 0; n <= 512; n++) {
    const bytes = n === 256 ? Uint8Array.from({ length: 256 }, (_, i) => i) : new Uint8Array(randomBytes(n));
    const encoded = encode91(bytes);
    assert.doesNotMatch(encoded, /[<"\\\s]/);
    assert.deepEqual(decode91(encoded, n), bytes);
  }
  assert.throws(() => decode91('<', 1));
  assert.throws(() => decode91('!', 2));
  assert.throws(() => decode91('!', 1));
});

// @ts-expect-error Build-time ESM transforms.
import { releaseCss, releaseJs, releaseMarkup } from './release-dom.mjs';
// @ts-expect-error The same name derivation is used by the release compiler and test selectors.
import { mapDom } from './dom-names.mjs';

test('private DOM names agree across markup, CSS, JS and derived SVG ids while protocol ids stay readable', () => {
  const id = mapDom('settings'),
    cls = mapDom('primary'),
    clip = mapDom('settings-clip');
  assert.equal(mapDom(id + '-clip'), clip);
  assert.equal(mapDom(id), id);
  const html = releaseMarkup(
    '<label for="settings">设置</label><button id="settings" class="primary" aria-controls="settings" data-role="settings"></button>'
  );
  for (const ref of [
    'id="' + id + '"',
    'for="' + id + '"',
    'class="' + cls + '"',
    'aria-controls="' + id + '"',
    'data-role="settings"'
  ])
    assert(html.includes(ref));
  const css = releaseCss('#settings.primary {clip-path:url(#settings-clip);color:#abc}');
  assert(css.includes('#' + id + '.' + cls));
  assert(css.includes('url(#' + clip + ')'));
  assert(css.includes('#abc'));
  const calls: string[] = [];
  const run = Function(
    'record',
    'document',
    releaseJs(
      "record.id='settings';document.getElementById('settings');document.querySelector('[data-role=\"settings\"] .primary');"
    )
  );
  const record = { id: '' };
  run(record, { getElementById: (s: string) => calls.push(s), querySelector: (s: string) => calls.push(s) });
  assert.equal(record.id, 'settings');
  assert.deepEqual(calls, [id, '[data-role="settings"] .' + cls]);
});

test('split release loads its workspace alone and reconstructs byte-identical worker and chart assets', async () => {
  const {decryptWorkspace,decryptPayload,decryptSealedSection,resourceCipher,validRelease,emptyPasswordMaterial,unwrapContentKey} =
    await import('../components/security/format');
  // @ts-expect-error Node-only release compiler.
  const {protectBusiness} = await import('./protect-build.mjs');
  const binary=Uint8Array.of(0,97,115,109);
  const {createHash} = await import('node:crypto');
  const id=createHash('sha256').update(binary).digest('hex');
  const payload={body:'<main/>',css:'body{}',js:'void 0',analysis:'void 1',conversion:'void 2',
    recordWasm:binary,solverWasm:binary,logging:'void 3',glogWasm:binary,features:{plot:'void 4',diagram:'void 5'},
    binaries:[{id,tools:['analysis','conversion'] as ('analysis'|'conversion')[],bytes:binary}]};
  const {html}=await protectBusiness({payload,gate:'void 6',loader:'void 7',passwords:{page:'',settings:''}});
  const release=JSON.parse(/type="application\/json">([^<]+)</.exec(html)![1]!).release;
  assert(validRelease(release));
  assert.equal(release.format,3);
  const key=await unwrapContentKey(release,await emptyPasswordMaterial('page',release.credentials.page));
  let expansions=0;
  const core=await decryptWorkspace(release,key,async (bytes,size)=>{expansions++;return expand(bytes,size);});
  assert.equal(expansions,1);
  assert.equal(core.analysis,''); assert.equal(core.recordWasm.length,0);
  assert.deepEqual(core.glogWasm,binary); assert.deepEqual(await decryptPayload(release,key,expand),payload);
  await assert.rejects(decryptSealedSection(release.id,'plot',release.resources.diagram,key,expand,resourceCipher));
  assert.equal(validRelease({...release,resources:{...release.resources,analysis:undefined}}),false);
});
