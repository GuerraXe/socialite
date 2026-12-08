/**
 * Formatting for posts: short timestamps, and splitting plain text into
 * text / link / @mention pieces. Posts are never rendered as HTML; React
 * escapes every piece, and only http(s) addresses become links.
 */

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** "just now", "5m", "3h", "2d", then "3 Dec" (and the year if it isn't this year). */
export function shortTime(iso: string, now = Date.now()): string {
  const t = Date.parse(iso);
  const diff = now - t;
  if (diff < MINUTE) return 'just now';
  if (diff < HOUR) return `${Math.floor(diff / MINUTE)}m`;
  if (diff < DAY) return `${Math.floor(diff / HOUR)}h`;
  if (diff < 7 * DAY) return `${Math.floor(diff / DAY)}d`;
  const d = new Date(t);
  const sameYear = d.getFullYear() === new Date(now).getFullYear();
  return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', ...(sameYear ? {} : { year: 'numeric' }) });
}

/** The full date and time, for a tooltip and screen readers. */
export function fullTime(iso: string): string {
  return new Date(iso).toLocaleString('en-GB', { dateStyle: 'long', timeStyle: 'short' });
}

export type TextPiece =
  | { kind: 'text'; text: string }
  | { kind: 'link'; text: string; href: string }
  | { kind: 'mention'; text: string; username: string }
  | { kind: 'tag'; text: string; tag: string };

// A web address; an @username preceded by start/space/punctuation (not part of an email address);
// or a #hashtag (starting with a letter) preceded by start/space/punctuation (not part of an address like a#b).
const PATTERN =
  /(https?:\/\/[^\s<>"]+)|(^|[^a-zA-Z0-9_@.])@([a-zA-Z0-9_]{3,20})(?![a-zA-Z0-9_])|(^|[^\p{L}\p{N}_&#/])#(\p{L}[\p{L}\p{N}_]{0,49})(?![\p{L}\p{N}_])/gu;
// Punctuation that usually ends a sentence rather than an address.
const TRAILING = /[.,:;!?'")\]}]+$/;

export function splitText(text: string): TextPiece[] {
  const pieces: TextPiece[] = [];
  let last = 0;
  const push = (piece: TextPiece) => {
    const prev = pieces[pieces.length - 1];
    if (piece.kind === 'text' && prev?.kind === 'text') prev.text += piece.text;
    else if (piece.text) pieces.push(piece);
  };
  for (const m of text.matchAll(PATTERN)) {
    const start = m.index ?? 0;
    if (m[1]) {
      let url = m[1];
      // Keep a closing bracket that belongs to the address, e.g. a Wikipedia link with (...)
      let tail = url.match(TRAILING)?.[0] ?? '';
      if (tail.startsWith(')') && url.includes('(')) tail = tail.slice(1);
      url = url.slice(0, url.length - tail.length);
      push({ kind: 'text', text: text.slice(last, start) });
      const href = safeHref(url);
      push(href ? { kind: 'link', text: url, href } : { kind: 'text', text: url });
      push({ kind: 'text', text: tail });
      last = start + m[0].length;
    } else if (m[5]) {
      push({ kind: 'text', text: text.slice(last, start) + (m[4] ?? '') });
      push({ kind: 'tag', text: `#${m[5]}`, tag: m[5].toLowerCase() });
      last = start + m[0].length;
    } else {
      const lead = m[2] ?? '';
      const name = m[3]!;
      push({ kind: 'text', text: text.slice(last, start) + lead });
      push({ kind: 'mention', text: `@${name}`, username: name.toLowerCase() });
      last = start + m[0].length;
    }
  }
  push({ kind: 'text', text: text.slice(last) });
  return pieces;
}

/** Only absolute http/https addresses are linked. Anything else stays plain text. */
export function safeHref(raw: string): string | null {
  try {
    const url = new URL(raw);
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.href : null;
  } catch {
    return null;
  }
}

/** "1 follower", "2 followers", "1,204 posts". */
export function countLabel(n: number, one: string, many = `${one}s`): string {
  return `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;
}

/**
 * The public address of one post, e.g. https://name.github.io/socialite/#/p/<id>.
 * Anyone can open it, with or without an account.
 */
export function postShareUrl(postId: string, loc: { origin: string; pathname: string } = window.location): string {
  return `${loc.origin}${loc.pathname}#/p/${encodeURIComponent(postId)}`;
}
