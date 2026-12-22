import { featureIds, decode91, readBusiness, type BusinessPayload, type Expand } from './release-payload';
import {authCrypto, openSection, wrappingKey, type ContentKey, type SectionCipher} from './auth-crypto';
import {hex, unhex, type Bytes} from './crypto-platform';
export {hex, unhex, randomBytes, type Bytes} from './crypto-platform';
export type { BusinessPayload } from './release-payload';
export type Scope = 'page' | 'settings';
export interface Credential { salt: string; verifier: string; passwordless?: true; }
export type Credentials = Record<Scope, Credential>;
export interface SealedSection {
  rawBytes: number;
  sealedBytes: number;
  iv: string;
  ciphertext: string;
}
export interface SealedMascotPayload {
  importOnly?: true;
  panel: SealedSection;
  runtime: SealedSection;
  models: Record<string, SealedSection>;
}
export interface Release {
  format: 2 | 3;
  resources?: Record<string, SealedSection & {tools?: ('analysis' | 'conversion')[]}>;
  rawBytes: number;
  sealedBytes: number;
  iterations: number;
  id: string;
  credentials: Credentials;
  wrappedKey: string;
  iv: string;
  ciphertext: string;
  mascot?: SealedMascotPayload;
}


export const APP_ID = 'century-control-performance-analysis';
export const ITERATIONS = 220_000;
export const MAX_AGE = 7 * 24 * 60 * 60 * 1000;
const encoder = new TextEncoder();
export const utf8 = (s: string): Bytes => encoder.encode(s);

function validSealedSection(section: SealedSection | undefined): boolean {
  return !!section && Number.isSafeInteger(section.rawBytes) && section.rawBytes > 0 &&
    Number.isSafeInteger(section.sealedBytes) && section.sealedBytes > 16 &&
    /^[\da-f]{24}$/.test(section.iv) && typeof section.ciphertext === 'string' && section.ciphertext.length > 0;
}

export function validRelease(release: Release): boolean {
  if ((release?.format !== 2 && release?.format !== 3) || !Number.isSafeInteger(release.rawBytes) || release.rawBytes < 28 ||
      !Number.isSafeInteger(release.sealedBytes) || release.sealedBytes <= 16 || release.iterations !== ITERATIONS || !/^[\da-f]{32}$/.test(release.id) ||
      typeof release.ciphertext !== 'string' || !release.ciphertext.length || typeof release.wrappedKey !== 'string' ||
      !/^[\da-f]{24}$/.test(release.iv)) return false;
  if (release.format === 2 && release.resources !== undefined) return false;
  if (release.format === 3) {
    const resources = release.resources;
    if (!resources || Array.isArray(resources) || typeof resources !== 'object' ||
        !['analysis','conversion','recordWasm','solverWasm'].every(id => Object.hasOwn(resources, id))) return false;
    for (const [id, section] of Object.entries(resources)) {
      if (!validSealedSection(section)) return false;
      if (/^[a-f0-9]{64}$/.test(id)) {
        if (!Array.isArray(section.tools) || !section.tools.length ||
            section.tools.some(tool => tool !== 'analysis' && tool !== 'conversion')) return false;
      } else if (!['analysis','conversion','recordWasm','solverWasm',...featureIds].includes(id)) return false;
    }
  }
  if (release.mascot !== undefined) {
    const m = release.mascot;
    if (!m || typeof m !== 'object' || !validSealedSection(m.panel) || !validSealedSection(m.runtime) ||
        !m.models || typeof m.models !== 'object' || Array.isArray(m.models)) return false;
    if (m.importOnly !== undefined && m.importOnly !== true) return false;
    if ((m.importOnly === true) !== (Object.keys(m.models).length === 0)) return false;
    for (const [key, section] of Object.entries(m.models)) {
      if (!key || !validSealedSection(section)) return false;
    }
  }
  return (['page', 'settings'] as const).every(scope => {
    const record = release.credentials?.[scope];
    return !!record && /^[\da-f]{64}$/.test(record.salt) && /^[\da-f]{128}$/.test(record.verifier) &&
      (record.passwordless === undefined || record.passwordless === true);
  });
}

export function base64(bytes: Bytes): string {
  const parts: string[] = [];
  for (let i = 0; i < bytes.length; i += 32768) parts.push(String.fromCharCode(...bytes.subarray(i, i + 32768)));
  return btoa(parts.join(''));
}

export function fromBase64(value: string): Bytes {
  const data = atob(value), bytes = new Uint8Array(data.length);
  for (let i = 0; i < data.length; i++) bytes[i] = data.charCodeAt(i);
  return bytes;
}

/** Keep the password-derived secret separate from the published full-length verifier. */
export async function passwordMaterial(password: string, salt: string): Promise<Bytes> {
  const input = utf8(password);
  try {
    const provider = await authCrypto();
    return await provider.password(input, unhex(salt, 32), ITERATIONS);
  } finally { input.fill(0); }
}

const verifierContext = (scope: Scope) => utf8(`${APP_ID}/v1/${scope}/verifier`);
export async function makeVerifier(scope: Scope, material: Bytes) {
  const provider = await authCrypto();
  return hex(await provider.sign(material, verifierContext(scope)));
}

export async function matchesCredential(scope: Scope, record: Credential, material: Bytes) {
  if (material.length !== 64) return false;
  return (await authCrypto()).verify(material, verifierContext(scope), unhex(record.verifier, 64));
}

/** Confirm that the declared public scope was actually built with an empty password. */
export async function emptyPasswordMaterial(scope: Scope, record: Credential): Promise<Bytes> {
  const material = await passwordMaterial('', record.salt);
  try {
    if (!await matchesCredential(scope, record, material)) throw Error('Invalid passwordless credential');
    return material;
  } catch (reason) { material.fill(0); throw reason; }
}

const wrapInfo = () => utf8(`${APP_ID}/v1/page/content-wrap`);

/** Native release-build key used to wrap the freshly generated content key. */
export function pageWrappingKey(material: Bytes, salt: string, use: 'wrapKey' | 'unwrapKey') {
  return wrappingKey(crypto.subtle, material, unhex(salt, 32), wrapInfo(), use);
}

export const payloadCipher = (id: string, iv: Bytes): SectionCipher => ({
  name: 'AES-GCM', iv, tagLength: 128, additionalData: utf8(`${APP_ID}/v1/business/${id}`),
});

export const mascotSectionCipher = (id: string, slot: string, iv: Bytes): SectionCipher => ({
  name: 'AES-GCM', iv, tagLength: 128, additionalData: utf8(`${APP_ID}/v1/mascot/${slot}/${id}`),
});

export const resourceCipher = (id: string, slot: string, iv: Bytes): SectionCipher => ({
  name: 'AES-GCM', iv, tagLength: 128, additionalData: utf8(`${APP_ID}/v1/resource/${slot}/${id}`),
});

export async function decryptSealedSection(
  releaseId: string,
  slot: string,
  section: SealedSection,
  contentKey: ContentKey,
  expand: Expand,
  cipher = mascotSectionCipher,
): Promise<Bytes> {
  const ciphertext = decode91(section.ciphertext, section.sealedBytes);
  const compressed = await openSection(cipher(releaseId, slot, unhex(section.iv, 12)), contentKey, ciphertext);
  try {
    return await expand(compressed, section.rawBytes);
  } finally {
    compressed.fill(0);
  }
}

export async function unwrapContentKey(release: Release, material: Bytes) {
  return (await authCrypto()).unwrap(material, unhex(release.credentials.page.salt, 32), wrapInfo(), fromBase64(release.wrappedKey));
}

export async function decryptWorkspace(release: Release, contentKey: ContentKey, expand: Expand): Promise<BusinessPayload> {
  const ciphertext = decode91(release.ciphertext, release.sealedBytes);
  const compressed = await openSection(payloadCipher(release.id, unhex(release.iv, 12)), contentKey, ciphertext);
  try {
    const raw = await expand(compressed, release.rawBytes);
    try { return readBusiness(raw); } finally { raw.fill(0); }
  } finally { compressed.fill(0); }
}

/** Build tooling can reconstruct either release format for independent verification and fixture builds. */
export async function decryptPayload(release: Release, key: ContentKey, expand: Expand): Promise<BusinessPayload> {
  const payload = await decryptWorkspace(release, key, expand);
  if (!release.resources) return payload;
  const decoder = new TextDecoder('utf-8', {fatal:true});
  for (const [id, section] of Object.entries(release.resources)) {
    const bytes = await decryptSealedSection(release.id, id, section, key, expand, resourceCipher);
    if (section.tools) (payload.binaries ??= []).push({id,tools:section.tools,bytes});
    else if (id === 'recordWasm' || id === 'solverWasm') payload[id] = bytes;
    else if (id === 'analysis' || id === 'conversion') payload[id] = decoder.decode(bytes);
    else if (id === 'plot' || id === 'diagram' || id === 'rails') (payload.features ??= {})[id] = decoder.decode(bytes);
  }
  return payload;
}
