// @vitest-environment node
/**
 * The website/Edge Function rules (rules.ts) must agree with the database.
 * If someone changes one side only, these fail.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  cleanBio,
  cleanDisplayName,
  cleanPostBody,
  normalizeUsername,
  usernameFormatError,
} from '../../../supabase/functions/_shared/rules.ts';
import { createTestDb, type TestDb } from './harness';

let t: TestDb;
beforeAll(async () => {
  t = await createTestDb();
}, 60_000);
afterAll(async () => {
  await t?.close();
});

const USERNAMES = [
  'abc', 'ab', 'a'.repeat(20), 'a'.repeat(21), 'under_score', '___', '_a_', '123', 'UPPER', '@lead', ' spaced ',
  'with space', 'dash-ed', 'dot.ted', 'émile', 'ｆｕｌｌ', 'ok_99', '',
];

const TEXTS = [
  'Plain', '  padded  ', 'Emoji 🎉 ok', 'Ali​ce', '‮evil', 'soft­hyphen', 'tab\there', 'line\nbreak',
  'bell\u0007', 'x'.repeat(50), 'x'.repeat(51), 'y'.repeat(300), 'y'.repeat(301), '🎉'.repeat(50), '🎉'.repeat(51), '',
];

describe('rules.ts agrees with the database', () => {
  it('on which usernames are well formed', async () => {
    for (const raw of USERNAMES) {
      const tsValid = !usernameFormatError(normalizeUsername(raw));
      const dbStatus = await t.value<string>('anon', 'select public.username_status($1)', [raw]);
      expect(dbStatus !== 'invalid', JSON.stringify(raw)).toBe(tsValid);
    }
  });

  it('on display names and bios', async () => {
    for (const text of TEXTS) {
      for (const [clean, column] of [
        [cleanDisplayName, 'display_name'],
        [cleanBio, 'bio'],
      ] as const) {
        const ts = clean(text);
        const id = await t.createUser();
        const name = `p${Math.floor(Math.random() * 1e9).toString(36)}`;
        const args = column === 'display_name' ? [id, name, text, null] : [id, name, null, text];
        let dbOk = true;
        try {
          await t.as('service', 'select public.admin_create_profile($1, $2, $3, $4)', args);
        } catch {
          dbOk = false;
        }
        expect(dbOk, `${column}: ${JSON.stringify(text)}`).toBe(ts.ok);
      }
    }
  });

  it('on post text', async () => {
    const author = await t.createMember(`poster${Math.floor(Math.random() * 1e6).toString(36)}`);
    const posts = [...TEXTS, 'z'.repeat(5000), 'z'.repeat(5001), '🎉'.repeat(5000), '   ', '\n\nhi\n\n'];
    for (const text of posts) {
      const ts = cleanPostBody(text);
      // The website sends the cleaned text; when it refuses, the raw text (trimmed) must be refused too.
      const sent = ts.ok ? ts.value : text.trim();
      let dbOk = true;
      try {
        await t.as({ user: author }, 'select public.create_post($1)', [sent]);
      } catch {
        dbOk = false;
      }
      expect(dbOk, JSON.stringify(text.slice(0, 40))).toBe(ts.ok);
      // Stay under the 30-posts-an-hour limit.
      await t.as('postgres', 'delete from public.posts where author_id = $1', [author]);
    }
  });
});
