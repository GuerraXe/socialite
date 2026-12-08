/**
 * Checks that the configured Supabase project is reachable by calling the
 * Auth service's public health endpoint with the publishable key.
 */
export type ConnectionResult =
  | { ok: true; checkedAt: Date }
  | { ok: false; reason: string; checkedAt: Date };

export async function checkSupabaseConnection(
  url: string,
  key: string,
  fetchImpl: typeof fetch = fetch,
  timeoutMs = 8000,
): Promise<ConnectionResult> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchImpl(`${url}/auth/v1/health`, {
      headers: { apikey: key },
      signal: controller.signal,
    });
    if (res.ok) return { ok: true, checkedAt: new Date() };
    if (res.status === 401 || res.status === 403) {
      return { ok: false, reason: 'Supabase rejected the key. Check VITE_SUPABASE_PUBLISHABLE_KEY.', checkedAt: new Date() };
    }
    return { ok: false, reason: `Supabase answered with status ${res.status}. The project may be paused.`, checkedAt: new Date() };
  } catch (err) {
    const aborted = err instanceof DOMException && err.name === 'AbortError';
    return {
      ok: false,
      reason: aborted
        ? 'No answer from Supabase within 8 seconds.'
        : 'Could not reach Supabase. Check the URL and your internet connection.',
      checkedAt: new Date(),
    };
  } finally {
    clearTimeout(timer);
  }
}
