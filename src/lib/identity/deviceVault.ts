/**
 * Optional, OFF by default: an encrypted copy of the recovery key on this
 * device, so Settings can show or export it again.
 *
 * The key is never stored as plain text. It is encrypted with AES-GCM using a
 * browser-generated key that is marked non-extractable: page code can ask the
 * browser to decrypt with it, but can never read the key itself, so copying the
 * browser's storage files elsewhere does not reveal the recovery key. The copy
 * is tied to one account id and is erased on sign-out and account deletion.
 *
 * Honest limit: anyone who can use this browser profile while signed in (or
 * malware on the computer) could still view it, which is why it is opt-in.
 */

export interface VaultStore {
  get(key: string): Promise<unknown>;
  set(key: string, value: unknown): Promise<void>;
  delete(key: string): Promise<void>;
}

interface SealedRecord {
  userId: string;
  iv: Uint8Array<ArrayBuffer>;
  data: ArrayBuffer;
}

const KEY_ID = 'device-key';
const RECORD_ID = 'recovery-copy';

export class DeviceVault {
  constructor(
    private readonly store: VaultStore,
    private readonly subtle: SubtleCrypto = globalThis.crypto.subtle,
  ) {}

  private async deviceKey(): Promise<CryptoKey> {
    const existing = await this.store.get(KEY_ID);
    if (existing) return existing as CryptoKey;
    const key = await this.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
    await this.store.set(KEY_ID, key);
    return key;
  }

  async save(userId: string, phrase: string): Promise<void> {
    const key = await this.deviceKey();
    const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
    const data = await this.subtle.encrypt(
      { name: 'AES-GCM', iv, additionalData: new TextEncoder().encode(userId) },
      key,
      new TextEncoder().encode(phrase),
    );
    const record: SealedRecord = { userId, iv, data };
    await this.store.set(RECORD_ID, record);
  }

  /** The stored phrase for this account, or null if there is none (or it can't be decrypted). */
  async load(userId: string): Promise<string | null> {
    const record = (await this.store.get(RECORD_ID)) as SealedRecord | undefined;
    if (!record || record.userId !== userId) return null;
    try {
      const key = await this.deviceKey();
      const plain = await this.subtle.decrypt(
        { name: 'AES-GCM', iv: record.iv, additionalData: new TextEncoder().encode(userId) },
        key,
        record.data,
      );
      return new TextDecoder().decode(plain);
    } catch {
      return null;
    }
  }

  async has(userId: string): Promise<boolean> {
    const record = (await this.store.get(RECORD_ID)) as SealedRecord | undefined;
    return Boolean(record && record.userId === userId);
  }

  /** Erases the copy and the device key. */
  async clear(): Promise<void> {
    await this.store.delete(RECORD_ID);
    await this.store.delete(KEY_ID);
  }
}

/** Browser storage for the vault: IndexedDB, which can hold non-extractable CryptoKeys. */
export function indexedDbStore(dbName = 'socialite-device', idb: IDBFactory = globalThis.indexedDB): VaultStore {
  const STORE = 'vault';
  let dbPromise: Promise<IDBDatabase> | null = null;
  const open = () =>
    (dbPromise ??= new Promise((resolve, reject) => {
      const req = idb.open(dbName, 1);
      req.onupgradeneeded = () => req.result.createObjectStore(STORE);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    }));
  const run = <T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest): Promise<T> =>
    open().then(
      (db) =>
        new Promise<T>((resolve, reject) => {
          const tx = db.transaction(STORE, mode);
          const req = fn(tx.objectStore(STORE));
          tx.oncomplete = () => resolve(req.result as T);
          tx.onerror = () => reject(tx.error);
          tx.onabort = () => reject(tx.error);
        }),
    );
  return {
    get: (key) => run('readonly', (s) => s.get(key)),
    set: (key, value) => run('readwrite', (s) => s.put(value, key)).then(() => undefined),
    delete: (key) => run('readwrite', (s) => s.delete(key)).then(() => undefined),
  };
}

/** An in-memory store, for tests and for browsers where IndexedDB is unavailable. */
export function memoryStore(): VaultStore {
  const map = new Map<string, unknown>();
  return {
    get: async (k) => map.get(k),
    set: async (k, v) => {
      map.set(k, v);
    },
    delete: async (k) => {
      map.delete(k);
    },
  };
}
