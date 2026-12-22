import {aeskw, gcm} from '@noble/ciphers/aes.js';
import {equalBytes} from '@noble/ciphers/utils.js';
import {hkdf} from '@noble/hashes/hkdf.js';
import {hmac} from '@noble/hashes/hmac.js';
import {pbkdf2Async} from '@noble/hashes/pbkdf2.js';
import {sha512} from '@noble/hashes/sha2.js';
import {preferredSubtle, unhex, type Bytes} from './crypto-platform';

export type ContentKey = CryptoKey | Bytes;
export interface SectionCipher extends AesGcmParams {
  iv: Bytes;
  additionalData: Bytes;
}

export function clearContentKey(key?: ContentKey) {
  if (key instanceof Uint8Array) key.fill(0);
}

const hmacAlgorithm = {name: 'HMAC', hash: 'SHA-512'};
const contentAlgorithm = {name: 'AES-GCM', length: 256};

export async function wrappingKey(subtle: SubtleCrypto, material: Bytes, salt: Bytes, info: Bytes,
    usage: 'wrapKey' | 'unwrapKey') {
  const key = await subtle.importKey('raw', material, 'HKDF', false, ['deriveKey']);
  return subtle.deriveKey({name: 'HKDF', hash: 'SHA-512', salt, info}, key,
    {name: 'AES-KW', length: 256}, false, [usage]);
}

/** One provider owns the authentication chain and its content-key representation. */
export class AuthCrypto {
  constructor(readonly subtle?: SubtleCrypto) {}

  async password(input: Bytes, salt: Bytes, iterations: number): Promise<Bytes> {
    if (!this.subtle) return pbkdf2Async(sha512, input, salt, {c: iterations, dkLen: 64});
    const key = await this.subtle.importKey('raw', input, 'PBKDF2', false, ['deriveBits']);
    const bits = await this.subtle.deriveBits({name: 'PBKDF2', hash: 'SHA-512', salt, iterations}, key, 512);
    return new Uint8Array(bits);
  }

  async sign(material: Bytes, context: Bytes): Promise<Bytes> {
    if (!this.subtle) return hmac(sha512, material, context);
    const key = await this.subtle.importKey('raw', material, hmacAlgorithm, false, ['sign']);
    return new Uint8Array(await this.subtle.sign('HMAC', key, context));
  }

  async verify(material: Bytes, context: Bytes, expected: Bytes): Promise<boolean> {
    if (!this.subtle) {
      const actual = hmac(sha512, material, context);
      try { return equalBytes(actual, expected); } finally { actual.fill(0); }
    }
    const key = await this.subtle.importKey('raw', material, hmacAlgorithm, false, ['verify']);
    return this.subtle.verify('HMAC', key, expected, context);
  }

  async unwrap(material: Bytes, salt: Bytes, info: Bytes, wrapped: Bytes): Promise<ContentKey> {
    if (!this.subtle) {
      const kek = hkdf(sha512, material, salt, info, 32);
      try {
        const key = aeskw(kek).decrypt(wrapped);
        if (key.length === 32) return key;
        key.fill(0);
        throw Error('Expected an AES-256 content key');
      } finally { kek.fill(0); }
    }
    const key = await wrappingKey(this.subtle, material, salt, info, 'unwrapKey');
    return this.subtle.unwrapKey('raw', wrapped, key, 'AES-KW', contentAlgorithm, false, ['decrypt']);
  }
}

export async function openSection(cipher: SectionCipher, key: ContentKey, ciphertext: Bytes): Promise<Bytes> {
  if (key instanceof Uint8Array) return gcm(key, cipher.iv, cipher.additionalData).decrypt(ciphertext);
  const subtle = preferredSubtle();
  if (!subtle) throw Error('Native content key requires its Web Crypto provider');
  return new Uint8Array(await subtle.decrypt(cipher, key, ciphertext));
}

/** Known answers for the reader's operations, independent of release-building capabilities.
 * Password, HMAC context, HKDF info, GCM AAD and plaintext are each the single byte 01.
 * The 32-byte salt and content key and the 12-byte IV are zero. PBKDF2 runs one iteration.
 * Verification or decryption of real user data never retries on another backend.
 */
export async function selectAuthCrypto(subtle?: SubtleCrypto): Promise<AuthCrypto> {
  if (subtle) {
    try {
      const native = new AuthCrypto(subtle);
      const salt = new Uint8Array(32);
      const info = new Uint8Array([1]);
      const material = await native.password(info, salt, 1);
      const signature = unhex('8f1fb0253bb509fc98f8f260759ad0e1ce25ade43c99958deae2ebfe925d846c' +
        '80f3fc535ead44a833c4ac34355431631f0b6915ab9ee0ca8d9876b5fe6dc643', 64);
      if (await native.verify(material, info, signature)) {
        const wrapped = unhex('6ed3e1ff8e541991b38f60ea66dcf4b11f17fd7ad497d3b7796409fe4acf6a03f1d8d4f38274f914', 40);
        const opened = await native.unwrap(material, salt, info, wrapped);
        const cipher = {name: 'AES-GCM', iv: new Uint8Array(12), tagLength: 128, additionalData: info};
        const ciphertext = unhex('cfed503c0ef372edd0ca3751e167b2ad06', 17);
        if (!(opened instanceof Uint8Array) &&
            equalBytes(new Uint8Array(await subtle.decrypt(cipher, opened, ciphertext)), info)) return native;
      }
    } catch { /* A missing primitive selects the bundled implementation before opening the release. */ }
  }
  return new AuthCrypto();
}

let selected: Promise<AuthCrypto> | undefined;
export function authCrypto(): Promise<AuthCrypto> {
  return selected ??= selectAuthCrypto(preferredSubtle());
}
