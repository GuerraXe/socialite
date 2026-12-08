import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';

/**
 * Supabase (PostgREST) refuses to join a table to `profiles` without saying
 * which link to use when there is more than one, and almost every table has
 * two (the author and a moderator, a blocker, a target...). The in-memory
 * fakes can't notice that, so this test reads the code: every `profiles(...)`
 * join must name its link (`profiles!comments_author_id_fkey(...)`), and that
 * link must exist in the migrations. (Commenting failed on the live site
 * before this.)
 */
const root = resolve(__dirname, '..');

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === 'test' ? [] : files(path);
    return /\.(ts|tsx)$/.test(name) ? [path] : [];
  });
}

const sources = files(root).map((path) => ({ path, text: readFileSync(path, 'utf8') }));
const migrations = readdirSync(resolve(root, '../supabase/migrations'))
  .map((f) => readFileSync(resolve(root, '../supabase/migrations', f), 'utf8'))
  .join('\n');

describe('joins to profiles', () => {
  it('always name which link to use', () => {
    const unnamed = sources.flatMap(({ path, text }) =>
      [...text.matchAll(/[:'"\s,(]profiles\(/g)].map(() => path.slice(root.length + 1)),
    );
    expect(unnamed).toEqual([]);
  });

  it('only name links (foreign keys) that exist, from the right table', () => {
    const named = sources.flatMap(({ text }) => [...text.matchAll(/profiles!([a-z_]+)\(/g)].map((m) => m[1]!));
    expect(named.length).toBeGreaterThan(0);
    for (const fk of named) {
      // Postgres names an inline foreign key <table>_<column>_fkey.
      const [, table, column] = fk.match(/^([a-z]+(?:_[a-z]+)*?)_([a-z]+_id)_fkey$/) ?? [];
      expect(table, fk).toBeTruthy();
      const createTable = migrations.match(new RegExp(`create table (?:if not exists )?public\\.${table} \\(([\\s\\S]*?)\\n\\);`));
      expect(createTable, `table ${table}`).toBeTruthy();
      expect(createTable![1], fk).toMatch(new RegExp(`\\n\\s*${column}\\s+uuid[^\\n]*references public\\.profiles`));
    }
  });
});
