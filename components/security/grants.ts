import { APP_ID, MAX_AGE, base64, fromBase64, hex, matchesCredential, randomBytes, utf8, type Bytes, type Credential, type Scope } from './format';

/** Plaintext representation is held in memory. Only SealedGrant is written to IndexedDB. */
export interface Grant {
  id: string; scope: Scope; credential: string; issuedAt: number; expiresAt: number; seenAt: number; material: string;
}
interface SealedGrant { id: string; seenAt: number; iv: Bytes; ciphertext: ArrayBuffer; }

export function newGrant(scope: Scope, credential: Credential, material: Bytes, now: number): Grant {
  return { id: hex(randomBytes(16)), scope, credential: credential.verifier, issuedAt: now,
    seenAt: now, expiresAt: now + MAX_AGE, material: base64(material) };
}

export function validGrant(grant: Grant, scope: Scope, record: Credential, now: number) {
  return grant.scope === scope && grant.credential === record.verifier && /^[\da-f]{32}$/.test(grant.id) &&
    Number.isSafeInteger(grant.issuedAt) && Number.isSafeInteger(grant.seenAt) &&
    grant.expiresAt === grant.issuedAt + MAX_AGE && grant.issuedAt <= grant.seenAt && grant.seenAt <= now && now < grant.expiresAt;
}

const storeName = 'access';
const rowKey = (scope: Scope, credential: string) => `grant/${scope}/${credential}`;
function cipher(key: string, sealed: Pick<SealedGrant, 'id' | 'seenAt' | 'iv'>): AesGcmParams {
  return { name: 'AES-GCM', iv: sealed.iv, tagLength: 128, additionalData: utf8(`${APP_ID}/v1/${key}/${sealed.id}/${sealed.seenAt}`) };
}

function database(): Promise<IDBDatabase | undefined> {
  return new Promise((resolve) => {
    const request = indexedDB.open('century-control-access-v1', 1);
    request.onupgradeneeded = () => request.result.createObjectStore(storeName);
    request.onsuccess = () => { request.result.onversionchange = () => request.result.close(); resolve(request.result); };
    request.onerror = request.onblocked = () => resolve(undefined);
  });
}

/** Run each conditional update in a single transaction, including simultaneous first use in two tabs. */
function entry<T>(db: IDBDatabase, key: string, update?: (previous: T | undefined, store: IDBObjectStore) => T | undefined): Promise<T | undefined> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, update ? 'readwrite' : 'readonly');
    const store = tx.objectStore(storeName), req = store.get(key);
    let value: T | undefined;
    req.onsuccess = () => { value = update ? update(req.result, store) : req.result; };
    tx.oncomplete = () => resolve(value);
    tx.onabort = tx.onerror = () => reject(tx.error ?? Error('Access storage unavailable'));
  });
}

export class GrantStore {
  private readonly ready = database().catch(() => undefined);
  constructor(private readonly subtle: SubtleCrypto) {}

  private async deviceKey(db: IDBDatabase, scope: Scope, create: boolean) {
    const name = 'device/' + scope;
    const found = await entry<CryptoKey>(db, name);
    if (found || !create) return found;
    const generated = await this.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
    return entry<CryptoKey>(db, name, (existing, store) => {
      if (existing) return existing;
      store.put(generated, name);
      return generated;
    });
  }

  async restore(scope: Scope, credential: Credential): Promise<Grant | undefined> {
    const db = await this.ready;
    if (!db) return;
    const key = rowKey(scope, credential.verifier);
    let sealed: SealedGrant | undefined;
    try {
      sealed = await entry<SealedGrant>(db, key);
      if (!sealed) return;
      const device = await this.deviceKey(db, scope, false);
      if (!device) throw Error('Missing device key');
      const plaintext = new Uint8Array(await this.subtle.decrypt(cipher(key, sealed), device, sealed.ciphertext));
      try {
        const grant: Grant = JSON.parse(new TextDecoder().decode(plaintext));
        if (grant.id !== sealed.id || grant.seenAt !== sealed.seenAt || !validGrant(grant, scope, credential, Date.now())) throw Error('Invalid grant');
        const material = fromBase64(grant.material);
        try { if (!await matchesCredential(scope, credential, material)) throw Error('Credential changed'); }
        finally { material.fill(0); }
        return grant;
      } finally { plaintext.fill(0); }
    } catch {
      if (sealed) await this.forget(scope, credential.verifier, sealed.id);
    }
  }

  async save(grant: Grant, fresh: boolean) {
    try {
      const db = await this.ready;
      if (!db) return;
      const device = await this.deviceKey(db, grant.scope, fresh);
      if (!device) return;
      const key = rowKey(grant.scope, grant.credential);
      const metadata = { id: grant.id, seenAt: grant.seenAt, iv: randomBytes(12) };
      const bytes = utf8(JSON.stringify(grant));
      let ciphertext: ArrayBuffer;
      try { ciphertext = await this.subtle.encrypt(cipher(key, metadata), device, bytes); }
      finally { bytes.fill(0); }
      await entry<SealedGrant>(db, key, (previous, store) => {
        if (Date.now() >= grant.expiresAt || Date.now() < grant.seenAt) return previous;
        if (!fresh && (previous?.id !== grant.id || previous.seenAt >= metadata.seenAt)) return previous;
        const sealed = { ...metadata, ciphertext };
        store.put(sealed, key);
        return sealed;
      });
    } catch { /* The current tab still enforces the same absolute deadline in memory. */ }
  }

  async forget(scope: Scope, credential: string, id: string) {
    try {
      const db = await this.ready;
      if (!db) return;
      const key = rowKey(scope, credential);
      await entry<SealedGrant>(db, key, (previous, store) => {
        if (previous?.id === id) store.delete(key);
        return undefined;
      });
    } catch { /* An expired or unreadable record is rejected again at restore. */ }
  }
}
