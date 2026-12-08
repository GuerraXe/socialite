import { centreCrop } from '../lib/identity/avatar';
import { countLabel, safeHref, shortTime, splitText } from '../lib/social/format';

describe('shortTime', () => {
  const now = Date.parse('2026-12-06T12:00:00Z');
  it.each([
    ['2026-12-06T11:59:30Z', 'just now'],
    ['2026-12-06T11:55:00Z', '5m'],
    ['2026-12-06T09:00:00Z', '3h'],
    ['2026-12-04T12:00:00Z', '2d'],
    ['2026-11-20T12:00:00Z', '20 Nov'],
    ['2025-03-01T12:00:00Z', '1 Mar 2025'],
  ])('%s → %s', (iso, expected) => {
    expect(shortTime(iso, now)).toBe(expected);
  });
});

describe('splitText', () => {
  it('finds links and mentions and keeps everything else as text', () => {
    expect(splitText('Hi @Alice_1, see https://example.com/x?y=1. Bye')).toEqual([
      { kind: 'text', text: 'Hi ' },
      { kind: 'mention', text: '@Alice_1', username: 'alice_1' },
      { kind: 'text', text: ', see ' },
      { kind: 'link', text: 'https://example.com/x?y=1', href: 'https://example.com/x?y=1' },
      { kind: 'text', text: '. Bye' },
    ]);
  });

  it('keeps brackets that belong to an address', () => {
    const pieces = splitText('(see https://en.wikipedia.org/wiki/Tea_(drink))');
    expect(pieces.find((p) => p.kind === 'link')?.text).toBe('https://en.wikipedia.org/wiki/Tea_(drink)');
    expect(pieces.at(-1)).toEqual({ kind: 'text', text: ')' });
  });

  it('never links anything but http and https', () => {
    for (const text of ['javascript:alert(1)', 'data:text/html,<b>x</b>', 'ftp://x.org', 'www.example.com', 'mailto:a@b.c']) {
      expect(splitText(text).every((p) => p.kind !== 'link'), text).toBe(true);
    }
    expect(safeHref('javascript:alert(1)')).toBeNull();
    expect(safeHref('https://ok.example')).toBe('https://ok.example/');
  });

  it('does not treat email addresses or too-short names as mentions', () => {
    expect(splitText('mail me@example.com').some((p) => p.kind === 'mention')).toBe(false);
    expect(splitText('hey @ab').some((p) => p.kind === 'mention')).toBe(false);
    expect(splitText('@start of line')[0]).toMatchObject({ kind: 'mention', username: 'start' });
  });

  it('keeps text unchanged when joined back together', () => {
    const text = 'Line one\n\n@bob said https://a.example/b, then (https://c.example).';
    expect(splitText(text).map((p) => p.text).join('')).toBe(text);
  });
});

describe('countLabel', () => {
  it('uses singular and plural correctly', () => {
    expect(countLabel(0, 'follower')).toBe('0 followers');
    expect(countLabel(1, 'follower')).toBe('1 follower');
    expect(countLabel(1204, 'post')).toBe('1,204 posts');
  });
});

describe('centreCrop', () => {
  it('takes the largest centred area with the target shape', () => {
    expect(centreCrop(1000, 1000, 400, 400)).toEqual({ x: 0, y: 0, w: 1000, h: 1000 });
    expect(centreCrop(1200, 800, 400, 400)).toEqual({ x: 200, y: 0, w: 800, h: 800 });
    // A square photo as a 3:1 header keeps the full width and the middle third.
    const header = centreCrop(900, 900, 1500, 500);
    expect(header.w).toBeCloseTo(900);
    expect(header.h).toBeCloseTo(300);
    expect(header.y).toBeCloseTo(300);
  });
});
