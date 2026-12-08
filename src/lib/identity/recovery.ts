/**
 * The 24-word recovery key (BIP-39, 256 bits of randomness).
 *
 * It is generated in the browser and is the ONLY thing that can sign in to the
 * account on a new device. It is never sent to the server, and the server keeps
 * no copy of it, hashed or otherwise (see ARCHITECTURE.md §3).
 */
import { generateMnemonic, validateMnemonic } from '@scure/bip39';
import { wordlist } from '@scure/bip39/wordlists/english';

export const WORD_COUNT = 24;

const BEGIN = '-----BEGIN SOCIALITE RECOVERY KEY-----';
const END = '-----END SOCIALITE RECOVERY KEY-----';
const WORDS = new Set(wordlist);

/** A new random recovery key, using the browser's secure random generator. */
export function generateRecoveryPhrase(): string {
  return generateMnemonic(wordlist, 256);
}

export type ParsedPhrase = { ok: true; phrase: string } | { ok: false; error: string };

/**
 * Reads a recovery key from whatever the user pasted or uploaded: the plain
 * 24 words, a numbered list ("1. apple 2. ..."), or a whole recovery file.
 */
export function parseRecoveryInput(input: string): ParsedPhrase {
  let text = input;
  const start = text.indexOf(BEGIN);
  const end = text.indexOf(END);
  if (start !== -1 && end > start) text = text.slice(start + BEGIN.length, end);

  const words = text
    .toLowerCase()
    .replace(/\b\d+\s*[.)]/g, ' ') // "1." or "12)" numbering
    .split(/[^a-z]+/)
    .filter(Boolean);

  if (words.length === 0) return { ok: false, error: 'Enter your 24-word recovery key, or open your recovery file.' };
  if (words.length !== WORD_COUNT) {
    return { ok: false, error: `A recovery key has ${WORD_COUNT} words. This has ${words.length}.` };
  }
  const unknown = words.findIndex((w) => !WORDS.has(w));
  if (unknown !== -1) {
    return { ok: false, error: `Word ${unknown + 1} ("${words[unknown]}") is not a recovery-key word. Check the spelling.` };
  }
  const phrase = words.join(' ');
  if (!validateMnemonic(phrase, wordlist)) {
    return {
      ok: false,
      error: "These words don't form a valid recovery key. A word may be wrong or two words may be swapped.",
    };
  }
  return { ok: true, phrase };
}

export function recoveryFileName(username: string): string {
  return `socialite-recovery-${username}.txt`;
}

/** The text of the downloadable recovery file. */
export function buildRecoveryFile(phrase: string, username: string, savedAt: Date = new Date()): string {
  const words = phrase.split(' ');
  const numbered = words.map((w, i) => `${String(i + 1).padStart(2, ' ')}. ${w}`);
  const columns: string[] = [];
  for (let i = 0; i < 12; i++) columns.push(`${numbered[i].padEnd(18, ' ')}${numbered[i + 12]}`);
  return [
    'SociaLite recovery key',
    '======================',
    '',
    `Account:  @${username} (usernames can change; the key stays the same)`,
    `Saved on: ${savedAt.toISOString().slice(0, 10)}`,
    '',
    'KEEP THIS FILE PRIVATE.',
    '- Anyone who has these 24 words can sign in as you.',
    '- SociaLite never asks for them, except on the "Restore account" page.',
    '- Nobody can reset them for you, not even the site owner. If you lose them and',
    '  are signed out everywhere, the account cannot be recovered.',
    '',
    'To sign in on a new device: open SociaLite, choose "Sign in or join",',
    'then "Restore account", and open this file or type the words.',
    '',
    ...columns,
    '',
    BEGIN,
    phrase,
    END,
    '',
  ].join('\n');
}
