// @vitest-environment node
import 'fake-indexeddb/auto';
import { DeviceVault, indexedDbStore, memoryStore, type VaultStore } from '../lib/identity/deviceVault';
import { generateRecoveryPhrase } from '../lib/identity/recovery';

const USER = 'user-1';

/** Every byte the vault wrote, as text, to look for the phrase in plain form. */
function spyStore(inner: VaultStore) {
  const written: unknown[] = [];
  return {
    written,
    store: { ...inner, set: async (k: string, v: unknown) => (written.push(v), inner.set(k, v)) } satisfies VaultStore,
  };
}
function asText(v: unknown): string {
  if (v instanceof ArrayBuffer) return new TextDecoder().decode(v);
  if (ArrayBuffer.isView(v)) return new TextDecoder().decode(v as Uint8Array);
  if (v && typeof v === 'object') return Object.values(v).map(asText).join('|');
  return String(v);
}

describe.each([
  ['memory', () => memoryStore()],
  ['IndexedDB', () => indexedDbStore(`test-${Math.random()}`)],
])('device copy of the recovery key (%s)', (_name, makeStore) => {
  it('round-trips the phrase for the same account', async () => {
    const vault = new DeviceVault(makeStore());
    const phrase = generateRecoveryPhrase();
    expect(await vault.has(USER)).toBe(false);
    await vault.save(USER, phrase);
    expect(await vault.has(USER)).toBe(true);
    expect(await vault.load(USER)).toBe(phrase);
  });

  it('never writes the phrase as plain text', async () => {
    const { store, written } = spyStore(makeStore());
    const phrase = generateRecoveryPhrase();
    await new DeviceVault(store).save(USER, phrase);
    const everything = written.map(asText).join('\n');
    // Checked as pairs of words: a single short word ("use", "add") can turn up by chance in
    // random encrypted bytes or in the stored user id, but two words in order can't.
    const words = phrase.split(' ');
    expect(everything).not.toContain(phrase);
    for (let i = 1; i < words.length; i++) expect(everything).not.toContain(`${words[i - 1]} ${words[i]}`);
  });

  it('uses a key that page code cannot export', async () => {
    const inner = makeStore();
    await new DeviceVault(inner).save(USER, generateRecoveryPhrase());
    const key = (await inner.get('device-key')) as CryptoKey;
    expect(key.extractable).toBe(false);
    await expect(crypto.subtle.exportKey('raw', key)).rejects.toThrow();
  });

  it('is tied to one account: another account cannot open it', async () => {
    const vault = new DeviceVault(makeStore());
    await vault.save(USER, generateRecoveryPhrase());
    expect(await vault.load('someone-else')).toBeNull();
    expect(await vault.has('someone-else')).toBe(false);
  });

  it('is erased by clear()', async () => {
    const vault = new DeviceVault(makeStore());
    await vault.save(USER, generateRecoveryPhrase());
    await vault.clear();
    expect(await vault.load(USER)).toBeNull();
  });
});
