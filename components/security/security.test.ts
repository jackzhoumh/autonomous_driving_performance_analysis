import test from 'node:test';
import assert from 'node:assert/strict';
import {createCipheriv, createHash, createHmac, hkdfSync, pbkdf2Sync} from 'node:crypto';
import {clearContentKey, openSection, selectAuthCrypto} from './auth-crypto';
import {digestHex, randomUuid} from './crypto-platform';
import { APP_ID, ITERATIONS, MAX_AGE, base64, decryptPayload, decryptSealedSection, emptyPasswordMaterial, hex, makeVerifier, mascotSectionCipher, matchesCredential, pageWrappingKey,
  passwordMaterial, payloadCipher, randomBytes, unwrapContentKey, validRelease } from './format';
import type { Release, SealedSection } from './format';
import { packBusiness, packMascotPanel, packModelPack, readMascotPanel, readModelPack, encode91 } from './release-payload';
import { expand } from './xz';
// @ts-expect-error Build helpers are native Node ESM.
import { compressXz } from '../../build/release-compression.mjs';
import { newGrant, validGrant } from './grants';

test('native and JavaScript crypto open the same independently encoded format-2 fields', async () => {
  const input = new TextEncoder().encode('测试🔑');
  const salt = Uint8Array.from({length: 32}, (_, i) => i);
  const material = pbkdf2Sync(input, salt, ITERATIONS, 64, 'sha512');
  const info = new TextEncoder().encode(`${APP_ID}/v1/page/content-wrap`);
  const context = new TextEncoder().encode(`${APP_ID}/v1/page/verifier`);
  const kek = Buffer.from(hkdfSync('sha512', material, salt, info, 32));
  const key = Buffer.alloc(32, 0x42);
  const wrapper = createCipheriv('id-aes256-wrap', kek, Buffer.alloc(8, 0xa6));
  const wrapped = Buffer.concat([wrapper.update(key), wrapper.final()]);
  const cipher = payloadCipher('123456789abcdef0'.repeat(2), new Uint8Array(12));
  const encryptor = createCipheriv('aes-256-gcm', key, cipher.iv);
  encryptor.setAAD(cipher.additionalData);
  const sealed = Buffer.concat([encryptor.update(input), encryptor.final(), encryptor.getAuthTag()]);
  const expectedMac = createHmac('sha512', material).update(context).digest();
  for (const subtle of [crypto.subtle, undefined]) {
    const provider = await selectAuthCrypto(subtle);
    assert.equal(provider.subtle, subtle);
    assert.deepEqual(Buffer.from(await provider.password(input, salt, ITERATIONS)), material);
    assert.deepEqual(Buffer.from(await provider.sign(material, context)), expectedMac);
    assert(await provider.verify(material, context, expectedMac));
    assert(!await provider.verify(material, info, expectedMac));
    const opened = await provider.unwrap(material, salt, info, wrapped);
    assert.deepEqual(await openSection(cipher, opened, sealed), input);
    const tampered = Uint8Array.from(sealed);
    tampered[tampered.length - 1] ^= 1;
    await assert.rejects(openSection(cipher, opened, tampered));
    await assert.rejects(openSection({...cipher, additionalData: info}, opened, sealed));
    await assert.rejects(provider.unwrap(material, salt, context, wrapped));
    clearContentKey(opened);
    if (opened instanceof Uint8Array) assert(opened.every(byte => byte === 0));
  }
  for (const algorithm of ['SHA-256', 'SHA-512'] as const) {
    assert.equal(await digestHex(algorithm, input), createHash(algorithm.replace('-', '')).update(input).digest('hex'));
  }
  assert.match(randomUuid(), /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
});

test('native reader capability is independent of release signing and wrapping', async () => {
  const reader = new Proxy(crypto.subtle, {get(target, property) {
    if (property === 'sign' || property === 'wrapKey') return undefined;
    const value = Reflect.get(target, property, target);
    return typeof value === 'function' ? value.bind(target) : value;
  }});
  assert.equal((await selectAuthCrypto(reader)).subtle, reader);
});

test('salted role verifiers retain all 512 bits and match independent Node primitives', async () => {
  const password = 'synthetic-credential', salt = hex(randomBytes(32));
  const material = await passwordMaterial(password, salt);
  const expected = pbkdf2Sync(password, Buffer.from(salt, 'hex'), 220_000, 64, 'sha512');
  assert.deepEqual(Buffer.from(material), expected);
  const verifier = await makeVerifier('page', material);
  assert.equal(verifier, createHmac('sha512', expected).update(`${APP_ID}/v1/page/verifier`).digest('hex'));
  assert.equal(verifier.length, 128);
  assert(await matchesCredential('page', { salt, verifier }, material));
  assert(!await matchesCredential('settings', { salt, verifier }, material));
  assert(!await matchesCredential('page', { salt, verifier }, await passwordMaterial(password, hex(randomBytes(32)))));
});

test('a passwordless scope must match the empty string and its own role verifier', async () => {
  const salt = hex(randomBytes(32)), empty = await passwordMaterial('', salt);
  const record = { salt, verifier: await makeVerifier('page', empty), passwordless: true as const };
  assert.deepEqual(await emptyPasswordMaterial('page', record), empty);
  await assert.rejects(emptyPasswordMaterial('settings', record), /Invalid passwordless credential/);
  const nonempty = await passwordMaterial(' ', salt);
  await assert.rejects(emptyPasswordMaterial('page', { ...record, verifier: await makeVerifier('page', nonempty) }), /Invalid passwordless credential/);
});

test('encrypted business payload needs the private unlock material and authenticates every byte', async () => {
  const salt = hex(randomBytes(32)), material = randomBytes(64), verifier = await makeVerifier('page', material);
  const key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, ['encrypt','decrypt']);
  const id = hex(randomBytes(16)), iv = randomBytes(12), body = { body: '<main></main>', css: '', js: 'void 0', analysis: '', conversion: '', recordWasm: randomBytes(8), solverWasm: randomBytes(5) };
  const raw = packBusiness(body);
  const sealed = new Uint8Array(await crypto.subtle.encrypt(payloadCipher(id, iv), key, await compressXz(raw)));
  const wrappedKey = base64(new Uint8Array(await crypto.subtle.wrapKey('raw', key, await pageWrappingKey(material, salt, 'wrapKey'), 'AES-KW')));
  const release: Release = { format: 2, rawBytes: raw.length, sealedBytes: sealed.length, iterations: ITERATIONS, credentials: { page: { salt, verifier }, settings: { salt: hex(randomBytes(32)), verifier: await makeVerifier('settings', randomBytes(64)) } }, id, iv: hex(iv), wrappedKey, ciphertext: encode91(sealed) };
  assert(validRelease(release));
  const recovered = await unwrapContentKey(release, material);
  assert(!(recovered instanceof Uint8Array));
  assert.equal(recovered.extractable, false);
  assert.deepEqual(await decryptPayload(release, recovered, expand), body);
  await assert.rejects(unwrapContentKey(release, Uint8Array.from(Buffer.from(verifier, 'hex'))));
  sealed[0] ^= 1;
  await assert.rejects(decryptPayload({ ...release, ciphertext: encode91(sealed) }, recovered, expand));
  await assert.rejects(decryptPayload({ ...release, id: hex(randomBytes(16)) }, recovered, expand));
});

test('a remembered grant has an absolute seven-day deadline and a role-specific credential', () => {
  const record = { salt: hex(randomBytes(32)), verifier: hex(randomBytes(64)) };
  const start = 1000, grant = newGrant('page', record, randomBytes(64), start);
  assert(validGrant(grant, 'page', record, start + MAX_AGE - 1));
  assert(!validGrant(grant, 'page', record, start + MAX_AGE));
  assert(!validGrant(grant, 'settings', record, start));
  assert(!validGrant({ ...grant, seenAt: start + 4 }, 'page', record, start));
  assert(!validGrant({ ...grant, expiresAt: grant.expiresAt + 1 }, 'page', record, start));
  assert(!validGrant(grant, 'page', { ...record, verifier: hex(randomBytes(64)) }, start));
});

test('independent sealed mascot sections authenticate slot AAD and round-trip panel and model packs', async () => {
  const key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, ['encrypt', 'decrypt']);
  const releaseId = hex(randomBytes(16));
  const seal = async (slot: string, raw: Uint8Array<ArrayBuffer>): Promise<SealedSection> => {
    const iv = randomBytes(12);
    const packed = await compressXz(raw);
    const encrypted = new Uint8Array(await crypto.subtle.encrypt(mascotSectionCipher(releaseId, slot, iv), key, packed));
    return { rawBytes: raw.length, sealedBytes: encrypted.length, iv: hex(iv), ciphertext: encode91(encrypted) };
  };

  const panelInput = { js: 'console.log("panel")', catalogJson: '[{"id":"builtin:hiyori"}]' };
  const panelSection = await seal('panel', packMascotPanel(panelInput));
  const runtimeRaw = new TextEncoder().encode('console.log("runtime")');
  const runtimeSection = await seal('runtime', runtimeRaw);
  const modelInput = {
    entryFile: 'Hiyori.model3.json',
    files: [
      { path: 'Hiyori.model3.json', bytes: new TextEncoder().encode('{"Version":3}') },
      { path: 'Hiyori.moc3', bytes: new Uint8Array([0x4d, 0x4f, 0x43, 0x33, 4, 0, 0, 0]) },
    ],
  };
  const modelSection = await seal('model:builtin:hiyori', packModelPack(modelInput));

  const decodedPanel = readMascotPanel(await decryptSealedSection(releaseId, 'panel', panelSection, key, expand));
  assert.deepEqual(decodedPanel, panelInput);
  const decodedRuntime = new TextDecoder().decode(await decryptSealedSection(releaseId, 'runtime', runtimeSection, key, expand));
  assert.equal(decodedRuntime, 'console.log("runtime")');
  const decodedModel = readModelPack(await decryptSealedSection(releaseId, 'model:builtin:hiyori', modelSection, key, expand));
  assert.equal(decodedModel.entryFile, modelInput.entryFile);
  assert.equal(decodedModel.files.length, 2);
  assert.deepEqual(decodedModel.files[1]!.bytes, modelInput.files[1]!.bytes);

  // Wrong slot AAD must fail authentication
  await assert.rejects(() => decryptSealedSection(releaseId, 'model:builtin:ren', modelSection, key, expand));
  // Wrong release ID must fail authentication
  await assert.rejects(() => decryptSealedSection(hex(randomBytes(16)), 'panel', panelSection, key, expand));

  // An empty model map requires an explicit import-only format marker.
  const salt = hex(randomBytes(32)), material = randomBytes(64), verifier = await makeVerifier('page', material);
  const iv = randomBytes(12), bodyRaw = packBusiness({ body: '<main/>', css: '', js: '0', analysis: '', conversion: '', recordWasm: randomBytes(4), solverWasm: randomBytes(4) });
  const sealed = new Uint8Array(await crypto.subtle.encrypt(payloadCipher(releaseId, iv), key, await compressXz(bodyRaw)));
  const wrappedKey = base64(new Uint8Array(await crypto.subtle.wrapKey('raw', key, await pageWrappingKey(material, salt, 'wrapKey'), 'AES-KW')));
  const releaseWithMascot: Release = {
    format: 2, rawBytes: bodyRaw.length, sealedBytes: sealed.length, iterations: ITERATIONS,
    credentials: { page: { salt, verifier }, settings: { salt: hex(randomBytes(32)), verifier: await makeVerifier('settings', randomBytes(64)) } },
    id: releaseId, iv: hex(iv), wrappedKey, ciphertext: encode91(sealed),
    mascot: { panel: panelSection, runtime: runtimeSection, models: { 'builtin:hiyori': modelSection } },
  };
  assert(validRelease(releaseWithMascot));
  assert(!validRelease({ ...releaseWithMascot, mascot: { panel: panelSection, runtime: runtimeSection, models: {} } }));
  assert(validRelease({...releaseWithMascot, mascot: {...releaseWithMascot.mascot!, importOnly: true, models: {}}}));
  assert(!validRelease({...releaseWithMascot, mascot: {...releaseWithMascot.mascot!, importOnly: true}}));
});
