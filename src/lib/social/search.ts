/**
 * Search helpers shared by the website and the test server. They follow the
 * database's rules (migration 20261211120000_search.sql) exactly, so what the
 * page says about a search matches what the database does.
 */

/** Longest search people can type (the database also cuts at 200 characters for posts and 60 for names). */
export const SEARCH_MAX = 60;

/**
 * The words a post search looks for: lower-case runs of letters, digits and
 * underscores, at most 8. "#Art, painting!" → ["art", "painting"].
 */
export function searchWords(text: string): string[] {
  return text
    .slice(0, 200)
    .toLowerCase()
    .split(/[^\p{L}\p{N}_]+/u)
    .filter(Boolean)
    .slice(0, 8);
}

/** The text a people search looks for: trimmed, lower-case, without a leading @. */
export function memberSearchText(text: string): string {
  return text.slice(0, SEARCH_MAX).trim().replace(/^@+/, '').trim().toLowerCase();
}

/** True when a post's text contains every search word (each may be the start of a longer word). */
export function postMatches(body: string, words: string[]): boolean {
  if (!words.length) return false;
  const have = body.toLowerCase().split(/[^\p{L}\p{N}_]+/u);
  return words.every((w) => have.some((h) => h.startsWith(w)));
}
