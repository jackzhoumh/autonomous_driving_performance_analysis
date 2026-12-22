import {sha256, sha512} from '@noble/hashes/sha2.js';

declare const __USE_WEB_CRYPTO__: boolean;
export type Bytes = Uint8Array<ArrayBuffer>;

/** Node build tools have no browser compile-time override. */
export function preferredSubtle(): SubtleCrypto | undefined {
  if (typeof __USE_WEB_CRYPTO__ !== 'undefined' && !__USE_WEB_CRYPTO__) return undefined;
  try { return globalThis.crypto?.subtle; }
  catch { return undefined; }
}

export function hex(bytes: Uint8Array): string {
  return Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
}

export function unhex(value: string, bytes: number): Bytes {
  if (typeof value !== 'string' || value.length !== bytes * 2 || !/^[0-9a-f]+$/.test(value)) throw Error('Invalid hex field');
  return Uint8Array.from(value.match(/../g)!, pair => Number.parseInt(pair, 16));
}

type Digest = 'SHA-256' | 'SHA-512';
const digestProviders = new Map<Digest, Promise<SubtleCrypto | undefined>>();

/** Probe public input once per algorithm in each Window or Worker. */
export async function digestHex(algorithm: Digest, bytes: Bytes): Promise<string> {
  let provider = digestProviders.get(algorithm);
  if (!provider) {
    const subtle = preferredSubtle();
    provider = (async () => {
      if (!subtle) return undefined;
      try { await subtle.digest(algorithm, new Uint8Array()); return subtle; }
      catch { return undefined; }
    })();
    digestProviders.set(algorithm, provider);
  }
  const subtle = await provider;
  if (subtle) return hex(new Uint8Array(await subtle.digest(algorithm, bytes)));
  return hex(algorithm === 'SHA-512' ? sha512(bytes) : sha256(bytes));
}

export function randomBytes(length: number): Bytes {
  return globalThis.crypto.getRandomValues(new Uint8Array(length));
}

/** Ordinary HTTP exposes getRandomValues even when randomUUID is unavailable. */
export function randomUuid(): string {
  const bytes = randomBytes(16);
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const id = hex(bytes);
  return [id.slice(0, 8), id.slice(8, 12), id.slice(12, 16), id.slice(16, 20), id.slice(20)].join('-');
}
