/**
 * Runs the real SQL migrations inside PGlite (Postgres compiled to WebAssembly)
 * so database rules can be tested with `npm test`, no Docker or Supabase needed.
 */
import { PGlite, type Results } from '@electric-sql/pglite';
import { citext } from '@electric-sql/pglite/contrib/citext';
import { pg_trgm } from '@electric-sql/pglite/contrib/pg_trgm';
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';

const ROOT = resolve(__dirname, '../../..');
export const MIGRATIONS_DIR = join(ROOT, 'supabase', 'migrations');
const STUB = join(ROOT, 'supabase', 'tests', 'supabase-stub.sql');

/** Who runs a query: signed-out visitor, a signed-in user (by id), or the server's secret key. */
export type Who = 'anon' | 'service' | 'postgres' | { user: string };

export interface TestDb {
  db: PGlite;
  as<T = Record<string, unknown>>(who: Who, sql: string, params?: unknown[]): Promise<Results<T>>;
  /** Runs a query and returns the single value in the first row. */
  value<T = unknown>(who: Who, sql: string, params?: unknown[]): Promise<T>;
  /** Creates a Supabase auth user (as the Auth service would after a Web3 sign-in). */
  createUser(): Promise<string>;
  /**
   * Creates an auth user plus profile, as the create-profile Edge Function does.
   * Members are "established" (joined 3 days ago) unless `newcomer` is set:
   * accounts in their first 24 hours get lower spam limits.
   */
  createMember(username: string, extra?: { displayName?: string; bio?: string; newcomer?: boolean }): Promise<string>;
  close(): Promise<void>;
}

export function migrationFiles(): string[] {
  return readdirSync(MIGRATIONS_DIR)
    .filter((f) => f.endsWith('.sql'))
    .sort()
    .map((f) => join(MIGRATIONS_DIR, f));
}

export async function createTestDb(): Promise<TestDb> {
  const db = new PGlite({ extensions: { citext, pg_trgm } });
  await db.exec(readFileSync(STUB, 'utf8'));
  for (const file of migrationFiles()) {
    try {
      await db.exec(readFileSync(file, 'utf8'));
    } catch (err) {
      throw new Error(`Migration ${file} failed: ${(err as Error).message}`);
    }
  }

  async function as<T>(who: Who, sql: string, params: unknown[] = []): Promise<Results<T>> {
    await db.exec('reset role');
    const claims = typeof who === 'object' ? JSON.stringify({ sub: who.user, role: 'authenticated' }) : '';
    await db.query(`select set_config('request.jwt.claims', $1, false)`, [claims]);
    const role = typeof who === 'object' ? 'authenticated' : who === 'anon' ? 'anon' : who === 'service' ? 'service_role' : null;
    if (role) await db.exec(`set role ${role}`);
    try {
      return await db.query<T>(sql, params);
    } finally {
      await db.exec('reset role');
    }
  }

  async function value<T>(who: Who, sql: string, params: unknown[] = []): Promise<T> {
    const res = await as<Record<string, T>>(who, sql, params);
    const row = res.rows[0];
    return row ? (Object.values(row)[0] as T) : (undefined as T);
  }

  async function createUser(): Promise<string> {
    const id = randomUUID();
    await as('postgres', 'insert into auth.users (id) values ($1)', [id]);
    return id;
  }

  async function createMember(username: string, extra: { displayName?: string; bio?: string; newcomer?: boolean } = {}) {
    const id = await createUser();
    await as('service', 'select public.admin_create_profile($1, $2, $3, $4)', [
      id,
      username,
      extra.displayName ?? null,
      extra.bio ?? null,
    ]);
    if (!extra.newcomer) {
      await as('postgres', `update public.profiles set created_at = created_at - interval '3 days' where id = $1`, [id]);
    }
    return id;
  }

  return { db, as, value, createUser, createMember, close: () => db.close() };
}

/** Awaits a promise that must fail, and returns the error message. */
export async function failure(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (err) {
    return (err as Error).message;
  }
  throw new Error('Expected the database to refuse this, but it succeeded.');
}
