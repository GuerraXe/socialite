/**
 * A fake of the Supabase admin client whose database calls go to the real
 * migration running in PGlite. Auth tokens and Storage files are simulated.
 */
import type { AdminClient } from '../../../supabase/functions/_shared/server.ts';
import type { TestDb } from '../db/harness';

export interface FakeAuth {
  /** Issues a login token for a user id (what Supabase Auth does after sign-in). */
  tokenFor(userId: string, opts?: { anonymous?: boolean }): string;
  files: Map<string, Set<string>>;
  admin: AdminClient;
}

export function pgliteAdmin(t: TestDb): FakeAuth {
  const tokens = new Map<string, { id: string; anonymous: boolean }>();
  const files = new Map<string, Set<string>>();
  const bucket = (name: string) => {
    if (!files.has(name)) files.set(name, new Set());
    return files.get(name)!;
  };

  const admin: AdminClient = {
    auth: {
      async getUser(jwt) {
        const hit = tokens.get(jwt);
        if (!hit) return { data: { user: null }, error: new Error('invalid JWT') };
        const exists = await t.value<number>('postgres', 'select count(*)::int from auth.users where id = $1', [hit.id]);
        if (!exists) return { data: { user: null }, error: new Error('user not found') };
        return { data: { user: { id: hit.id, is_anonymous: hit.anonymous, created_at: new Date().toISOString() } }, error: null };
      },
      admin: {
        async deleteUser(id) {
          await t.as('postgres', 'delete from auth.users where id = $1', [id]);
          return { error: null };
        },
      },
    },
    rpc(fn, args) {
      const names = Object.keys(args);
      const sql = `select public.${fn}(${names.map((n, i) => `${n} => $${i + 1}`).join(', ')}) as result`;
      return t.as<{ result: unknown }>('service', sql, Object.values(args)).then(
        (res) => ({ data: res.rows[0]?.result ?? null, error: null }),
        (err: Error & { detail?: string }) => ({ data: null, error: { message: err.message, details: err.detail ?? null } }),
      );
    },
    from(table) {
      return {
        select(columns) {
          return {
            eq(column, value) {
              return {
                maybeSingle() {
                  return t
                    .as<Record<string, unknown>>('service', `select ${columns} from public.${table} where ${column} = $1`, [value])
                    .then((res) => ({ data: res.rows[0] ?? null, error: null }));
                },
              };
            },
          };
        },
      };
    },
    storage: {
      from(name) {
        const set = bucket(name);
        return {
          async list(prefix, options) {
            const names = [...set].filter((p) => p.startsWith(`${prefix}/`)).map((p) => ({ name: p.slice(prefix.length + 1) }));
            return { data: names.slice(0, options?.limit ?? 100), error: null };
          },
          async remove(paths) {
            for (const p of paths) set.delete(p);
            return { error: null };
          },
        };
      },
    },
  };

  return {
    admin,
    files,
    tokenFor(userId, opts = {}) {
      const token = `token-${userId}-${tokens.size}`;
      tokens.set(token, { id: userId, anonymous: Boolean(opts.anonymous) });
      return token;
    },
  };
}
