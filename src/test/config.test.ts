import { readSupabaseConfig } from '../lib/config';

const b64url = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url');
const jwt = (payload: object) => `${b64url({ alg: 'HS256', typ: 'JWT' })}.${b64url(payload)}.signature`;

describe('readSupabaseConfig', () => {
  it('reports both variables when nothing is set', () => {
    expect(readSupabaseConfig({})).toEqual({
      status: 'missing',
      missing: ['VITE_SUPABASE_URL', 'VITE_SUPABASE_PUBLISHABLE_KEY'],
    });
  });

  it('treats whitespace-only values as missing', () => {
    expect(readSupabaseConfig({ VITE_SUPABASE_URL: '  ', VITE_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_x' })).toEqual({
      status: 'missing',
      missing: ['VITE_SUPABASE_URL'],
    });
  });

  it('accepts a publishable key and normalises the URL to its origin', () => {
    expect(
      readSupabaseConfig({ VITE_SUPABASE_URL: 'https://abc.supabase.co/', VITE_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_abc123' }),
    ).toEqual({ status: 'ok', url: 'https://abc.supabase.co', key: 'sb_publishable_abc123' });
  });

  it('accepts a legacy anon JWT', () => {
    const r = readSupabaseConfig({ VITE_SUPABASE_URL: 'https://abc.supabase.co', VITE_SUPABASE_PUBLISHABLE_KEY: jwt({ role: 'anon' }) });
    expect(r.status).toBe('ok');
  });

  it('allows http only for a local Supabase', () => {
    expect(readSupabaseConfig({ VITE_SUPABASE_URL: 'http://127.0.0.1:54321', VITE_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_x' }).status).toBe('ok');
    const r = readSupabaseConfig({ VITE_SUPABASE_URL: 'http://abc.supabase.co', VITE_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_x' });
    expect(r.status).toBe('invalid');
  });

  it('rejects a malformed URL', () => {
    const r = readSupabaseConfig({ VITE_SUPABASE_URL: 'not a url', VITE_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_x' });
    expect(r).toMatchObject({ status: 'invalid', problems: [expect.stringMatching(/not a valid web address/)] });
  });

  it('refuses a secret key', () => {
    const r = readSupabaseConfig({ VITE_SUPABASE_URL: 'https://abc.supabase.co', VITE_SUPABASE_PUBLISHABLE_KEY: 'sb_secret_abc' });
    expect(r).toMatchObject({ status: 'invalid', problems: [expect.stringMatching(/SECRET key/)] });
  });

  it('refuses a legacy service_role JWT', () => {
    const r = readSupabaseConfig({
      VITE_SUPABASE_URL: 'https://abc.supabase.co',
      VITE_SUPABASE_PUBLISHABLE_KEY: jwt({ role: 'service_role' }),
    });
    expect(r).toMatchObject({ status: 'invalid', problems: [expect.stringMatching(/SECRET key/)] });
  });

  it('flags values copied unchanged from .env.example', () => {
    const r = readSupabaseConfig({
      VITE_SUPABASE_URL: 'https://your-project-ref.supabase.co',
      VITE_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_your_key_here',
    });
    expect(r).toMatchObject({ status: 'invalid' });
    if (r.status === 'invalid') expect(r.problems).toHaveLength(2);
  });

  it('flags a key that is not publishable-shaped', () => {
    const r = readSupabaseConfig({ VITE_SUPABASE_URL: 'https://abc.supabase.co', VITE_SUPABASE_PUBLISHABLE_KEY: 'hello' });
    expect(r).toMatchObject({ status: 'invalid', problems: [expect.stringMatching(/does not look like/)] });
  });
});
