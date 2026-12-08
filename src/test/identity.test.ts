import { verifyMessage } from 'viem';
import { mnemonicToAccount } from 'viem/accounts';
import { wordlist } from '@scure/bip39/wordlists/english';
import { validateMnemonic } from '@scure/bip39';
import {
  buildRecoveryFile,
  generateRecoveryPhrase,
  parseRecoveryInput,
  recoveryFileName,
  WORD_COUNT,
} from '../lib/identity/recovery';
import { addressFromPhrase, buildSignInMessage, createSignInProof, SIGN_IN_STATEMENT } from '../lib/identity/signin';
import { avatarFileProblem, avatarPath } from '../lib/identity/avatar';

const SITE = { host: 'someone.github.io', origin: 'https://someone.github.io', pathname: '/socialite/' };

describe('recovery key', () => {
  it('is 24 valid BIP-39 words, different every time', () => {
    const a = generateRecoveryPhrase();
    const b = generateRecoveryPhrase();
    expect(a.split(' ')).toHaveLength(WORD_COUNT);
    expect(validateMnemonic(a, wordlist)).toBe(true);
    expect(a).not.toBe(b);
  });

  it('accepts the words however they were pasted', () => {
    const phrase = generateRecoveryPhrase();
    const words = phrase.split(' ');
    const variants = [
      phrase,
      `  ${phrase.toUpperCase()}  `,
      words.join('\n'),
      words.map((w, i) => `${i + 1}. ${w}`).join('  '),
      words.map((w, i) => `${i + 1}) ${w}`).join(', '),
    ];
    for (const v of variants) expect(parseRecoveryInput(v)).toEqual({ ok: true, phrase });
  });

  it('reads back the downloadable recovery file', () => {
    const phrase = generateRecoveryPhrase();
    const file = buildRecoveryFile(phrase, 'alice', new Date('2026-12-06T10:00:00Z'));
    expect(parseRecoveryInput(file)).toEqual({ ok: true, phrase });
    expect(file).toContain('@alice');
    expect(file).toContain('2026-12-06');
    expect(file).toMatch(/KEEP THIS FILE PRIVATE/);
    expect(file).toMatch(/Nobody can reset them for you/);
    expect(recoveryFileName('alice')).toBe('socialite-recovery-alice.txt');
  });

  it('explains what is wrong with a bad key', () => {
    const words = generateRecoveryPhrase().split(' ');
    expect(parseRecoveryInput('')).toMatchObject({ ok: false, error: expect.stringMatching(/Enter your 24-word/) });
    expect(parseRecoveryInput(words.slice(0, 12).join(' '))).toMatchObject({ ok: false, error: expect.stringMatching(/This has 12/) });
    const typo = [...words];
    typo[4] = 'applz';
    expect(parseRecoveryInput(typo.join(' '))).toMatchObject({ ok: false, error: expect.stringMatching(/Word 5 \("applz"\)/) });
  });

  it('catches a wrong word through the built-in checksum', () => {
    const words = generateRecoveryPhrase().split(' ');
    // Find a replacement last word that breaks the checksum (most do).
    const wrong = wordlist.find((w) => !validateMnemonic([...words.slice(0, 23), w].join(' '), wordlist))!;
    const res = parseRecoveryInput([...words.slice(0, 23), wrong].join(' '));
    expect(res).toMatchObject({ ok: false, error: expect.stringMatching(/don't form a valid recovery key/) });
  });
});

describe('sign-in proof', () => {
  it('builds a standard sign-in message for this site, without the #/route part', () => {
    const address = addressFromPhrase(generateRecoveryPhrase());
    const msg = buildSignInMessage(address, SITE, new Date('2026-12-06T10:00:00Z'), 'abcdefgh12345678');
    expect(msg).toMatch(/^someone\.github\.io wants you to sign in with your Ethereum account:\n0x[0-9a-fA-F]{40}/);
    expect(msg).toContain(SIGN_IN_STATEMENT);
    expect(msg).toContain('URI: https://someone.github.io/socialite/\n');
    expect(msg).toContain('Chain ID: 1');
    expect(msg).toContain('Issued At: 2026-12-06T10:00:00.000Z');
    expect(msg).toContain('Expiration Time: 2026-12-06T10:10:00.000Z');
    expect(msg).toContain('Nonce: abcdefgh12345678');
  });

  it('produces a signature that proves the key, without containing it', async () => {
    const phrase = generateRecoveryPhrase();
    const proof = await createSignInProof(phrase, SITE);
    expect(await verifyMessage({ address: proof.address, message: proof.message, signature: proof.signature })).toBe(true);
    const privateKey = Buffer.from(mnemonicToAccount(phrase).getHdKey().privateKey!).toString('hex');
    const sent = JSON.stringify(proof);
    // The fixed wording ("This proves you hold your recovery key") contains ordinary English words that are also
    // recovery-key words. Those are the words a proof made with a *different* key contains too, so they're skipped.
    const otherProof = JSON.stringify(await createSignInProof(generateRecoveryPhrase(), SITE));
    const wording = (word: string) => new RegExp(`\\b${word}\\b`).test(otherProof);
    for (const word of new Set(phrase.split(' '))) {
      if (!wording(word)) expect(sent).not.toMatch(new RegExp(`\\b${word}\\b`));
    }
    expect(sent).not.toContain(phrase);
    expect(sent).not.toContain(privateKey);
  });

  it('gives the same account address on every device for the same key, and a different one for another key', async () => {
    const phrase = generateRecoveryPhrase();
    const deviceA = await createSignInProof(phrase, SITE);
    const deviceB = await createSignInProof(phrase, { host: 'localhost:5173', origin: 'http://localhost:5173', pathname: '/' });
    const stranger = await createSignInProof(generateRecoveryPhrase(), SITE);
    expect(deviceA.address).toBe(deviceB.address);
    expect(stranger.address).not.toBe(deviceA.address);
    expect(deviceA.message).not.toBe(deviceB.message); // fresh nonce and site each time: no replay
  });
});

describe('profile pictures', () => {
  it('accepts common image types up to 15 MB', () => {
    expect(avatarFileProblem({ type: 'image/png', size: 1000 })).toBeNull();
    expect(avatarFileProblem({ type: 'image/svg+xml', size: 1000 })).toMatch(/JPEG, PNG, WebP or GIF/);
    expect(avatarFileProblem({ type: 'image/jpeg', size: 16 * 1024 * 1024 })).toMatch(/over 15 MB/);
  });

  it("stores files under the owner's folder with an unguessable name", () => {
    const path = avatarPath('11111111-2222-3333-4444-555555555555', 'webp');
    expect(path).toMatch(/^11111111-2222-3333-4444-555555555555\/[0-9a-f]{24}\.webp$/);
  });
});
