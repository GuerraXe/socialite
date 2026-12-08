import { buildCsp } from '../../vite.config';

describe('Content-Security-Policy', () => {
  it('allows scripts only from this site and the Turnstile bot check', () => {
    const csp = buildCsp('https://abc.supabase.co');
    expect(csp).toContain("script-src 'self' https://challenges.cloudflare.com;");
    expect(csp).toContain('frame-src https://challenges.cloudflare.com;');
    expect(csp).not.toMatch(/unsafe-(inline|eval)/);
    expect(csp).toContain("object-src 'none'");
  });

  it('lets the app talk to the configured Supabase project over HTTPS and websockets', () => {
    expect(buildCsp('https://abc.supabase.co/')).toContain("connect-src 'self' https://abc.supabase.co wss://abc.supabase.co");
  });

  it('allows only this site when Supabase is not configured or the URL is bad', () => {
    expect(buildCsp(undefined)).toContain("connect-src 'self';");
    expect(buildCsp('nonsense')).toContain("connect-src 'self';");
  });
});
