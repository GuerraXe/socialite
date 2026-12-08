// @ts-expect-error plain .mjs script without types
import { scan, scanText } from '../../scripts/check-secrets.mjs';

const b64url = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url');
const jwt = (payload: object) => `${b64url({ alg: 'HS256', typ: 'JWT' })}.${b64url(payload)}.sig`;

describe('secret scanner', () => {
  it('catches a new-style secret key', () => {
    // Built at runtime so this test file itself never contains a key-shaped string.
    const fake = ['sb', 'secret', 'AbCdEf123456'].join('_');
    expect(scanText(`const k = "${fake}";`)).toEqual(['Supabase secret key']);
  });

  it('catches service_role JWTs regardless of where the role claim sits', () => {
    const payloads = [
      { role: 'service_role' },
      { iss: 'supabase', role: 'service_role' },
      { iss: 'supabase', ref: 'abcd', role: 'service_role' },
      { iss: 'x', ref: 'abcdefghijklmnop', role: 'service_role', iat: 1 },
    ];
    for (const p of payloads) expect(scanText(jwt(p)), JSON.stringify(p)).toContain('Supabase service_role JWT');
  });

  it('does not flag publishable or anon keys', () => {
    expect(scanText('sb_publishable_abc123')).toEqual([]);
    expect(scanText(jwt({ iss: 'supabase', role: 'anon' }))).toEqual([]);
  });

  it('finds nothing in the source tree', () => {
    expect(scan(['src', 'index.html', 'public', '.env.example'])).toEqual([]);
  });
});
