/**
 * The real Supabase adapter (createSupabaseAccountApi), checked against a stub
 * client: it must call the documented Supabase methods with the right shapes.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { verifyMessage } from 'viem';
import { vi } from 'vitest';
import { AccountError, createSupabaseAccountApi } from '../lib/account/api';
import { generateRecoveryPhrase } from '../lib/identity/recovery';
import { addressFromPhrase } from '../lib/identity/signin';

function stubClient(over: Record<string, unknown> = {}) {
  const signInWithWeb3 = vi.fn(async () => ({ data: { user: { id: 'u1', created_at: '2026-12-06T00:00:00Z' }, session: {} }, error: null }));
  const signOut = vi.fn(async () => ({ error: null }));
  const invoke = vi.fn(async () => ({ data: { account: { id: 'u1', username: 'alice' } }, error: null }));
  const rpc = vi.fn(async () => ({ data: 'available', error: null }));
  const select = vi.fn(async () => ({ data: [{ id: 'u1' }], error: null }));
  const eq = vi.fn(() => ({ select }));
  const update = vi.fn(() => ({ eq }));
  const client = {
    auth: { signInWithWeb3, signOut, getSession: vi.fn(), onAuthStateChange: vi.fn() },
    functions: { invoke },
    rpc,
    from: vi.fn(() => ({ update })),
    storage: { from: vi.fn(() => ({ getPublicUrl: (p: string) => ({ data: { publicUrl: `https://x/${p}` } }) })) },
    ...over,
  };
  return { client: client as unknown as SupabaseClient, signInWithWeb3, signOut, invoke, rpc, update, eq, select };
}

describe('Supabase account adapter', () => {
  it('signs in with a Web3 message + signature that Supabase can verify, never sending the key', async () => {
    const { client, signInWithWeb3 } = stubClient();
    const phrase = generateRecoveryPhrase();
    const result = await createSupabaseAccountApi(client).signInWithPhrase(phrase);
    expect(result).toEqual({ userId: 'u1', createdAt: '2026-12-06T00:00:00Z' });
    const [args] = signInWithWeb3.mock.calls[0] as unknown as [{ chain: string; message: string; signature: `0x${string}` }];
    expect(args.chain).toBe('ethereum');
    const address = addressFromPhrase(phrase);
    expect(args.message).toContain(address);
    expect(await verifyMessage({ address, message: args.message, signature: args.signature })).toBe(true);
    expect(JSON.stringify(args)).not.toContain(phrase.split(' ').slice(0, 3).join(' '));
  });

  it('reports a refused sign-in in plain words', async () => {
    const { client } = stubClient({
      auth: { signInWithWeb3: async () => ({ data: { user: null }, error: { message: 'Web3 provider is disabled' } }) },
    });
    await expect(createSupabaseAccountApi(client).signInWithPhrase(generateRecoveryPhrase())).rejects.toThrow(
      /Supabase did not accept the sign-in: Web3 provider is disabled/,
    );
  });

  it('creates profiles through the create-profile Edge Function', async () => {
    const { client, invoke } = stubClient();
    await createSupabaseAccountApi(client).createProfile({ username: 'alice', displayName: null, bio: 'hi', turnstileToken: 'tok' });
    expect(invoke).toHaveBeenCalledWith('create-profile', {
      body: { username: 'alice', displayName: null, bio: 'hi', turnstileToken: 'tok' },
    });
  });

  it("turns an Edge Function's error body into a readable AccountError", async () => {
    const error = { context: new Response(JSON.stringify({ error: 'username_taken' }), { status: 409 }) };
    const { client } = stubClient({ functions: { invoke: async () => ({ data: null, error }) } });
    const err = await createSupabaseAccountApi(client)
      .createProfile({ username: 'alice', displayName: null, bio: null, turnstileToken: null })
      .catch((e) => e);
    expect(err).toBeInstanceOf(AccountError);
    expect(err.code).toBe('username_taken');
    expect(err.message).toBe('That username is taken.');
  });

  it('maps database errors from RPCs, and hides unknown ones', async () => {
    const rpc = vi
      .fn()
      .mockResolvedValueOnce({ data: null, error: { message: 'username_rate_limited', details: '2027-01-05T00:00:00Z' } })
      .mockResolvedValueOnce({ data: null, error: { message: 'relation "x" does not exist' } });
    const { client } = stubClient({ rpc });
    const api = createSupabaseAccountApi(client);
    expect(await api.changeUsername('bob').catch((e) => e)).toMatchObject({ code: 'username_rate_limited', details: '2027-01-05T00:00:00Z' });
    expect(await api.changeUsername('bob').catch((e) => e)).toMatchObject({ code: 'server_error' });
  });

  it('updates only the given profile fields, and notices when nothing was changed', async () => {
    const { client, update, eq, select } = stubClient();
    const api = createSupabaseAccountApi(client);
    await api.updateProfile('u1', { display_name: 'A', bio: null });
    expect(update).toHaveBeenCalledWith({ display_name: 'A', bio: null });
    expect(eq).toHaveBeenCalledWith('id', 'u1');
    select.mockResolvedValueOnce({ data: [], error: null });
    await expect(api.updateProfile('u1', { bio: 'x' })).rejects.toThrow(/could not be changed/);
  });

  it('deletes through the delete-account Edge Function, then signs this device out', async () => {
    const { client, invoke, signOut } = stubClient();
    await createSupabaseAccountApi(client).deleteAccount('alice');
    expect(invoke).toHaveBeenCalledWith('delete-account', { body: { confirmUsername: 'alice' } });
    expect(signOut).toHaveBeenCalledWith({ scope: 'local' });
  });

  it('signs out on this device only', async () => {
    const { client, signOut } = stubClient();
    await createSupabaseAccountApi(client).signOut();
    expect(signOut).toHaveBeenCalledWith({ scope: 'local' });
  });
});
