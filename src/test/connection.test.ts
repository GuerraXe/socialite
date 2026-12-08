import { checkSupabaseConnection } from '../lib/connection';

const respond = (status: number) => vi.fn(async () => new Response(null, { status })) as unknown as typeof fetch;

describe('checkSupabaseConnection', () => {
  it('calls the auth health endpoint with the publishable key', async () => {
    const f = respond(200);
    const r = await checkSupabaseConnection('https://abc.supabase.co', 'sb_publishable_x', f);
    expect(r.ok).toBe(true);
    const [url, init] = (f as unknown as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(url).toBe('https://abc.supabase.co/auth/v1/health');
    expect(init.headers).toEqual({ apikey: 'sb_publishable_x' });
  });

  it('explains a rejected key', async () => {
    const r = await checkSupabaseConnection('https://a.supabase.co', 'k', respond(401));
    expect(r).toMatchObject({ ok: false, reason: expect.stringMatching(/rejected the key/) });
  });

  it('explains other HTTP failures', async () => {
    const r = await checkSupabaseConnection('https://a.supabase.co', 'k', respond(503));
    expect(r).toMatchObject({ ok: false, reason: expect.stringMatching(/status 503/) });
  });

  it('explains a network failure', async () => {
    const f = vi.fn(async () => {
      throw new TypeError('Failed to fetch');
    }) as unknown as typeof fetch;
    const r = await checkSupabaseConnection('https://a.supabase.co', 'k', f);
    expect(r).toMatchObject({ ok: false, reason: expect.stringMatching(/Could not reach/) });
  });

  it('gives up after the timeout', async () => {
    const f = vi.fn(
      (_url: string, init: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init.signal!.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
        }),
    ) as unknown as typeof fetch;
    const r = await checkSupabaseConnection('https://a.supabase.co', 'k', f, 20);
    expect(r).toMatchObject({ ok: false, reason: expect.stringMatching(/No answer/) });
  });
});
