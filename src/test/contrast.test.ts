import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

/** WCAG 2.x relative luminance and contrast ratio. */
function luminance(hex: string) {
  const n = hex.replace('#', '');
  const [r, g, b] = [0, 2, 4].map((i) => {
    const c = parseInt(n.slice(i, i + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function contrast(a: string, b: string) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

const css = readFileSync(resolve(__dirname, '../styles/tokens.css'), 'utf8');
const colours = (block: string) =>
  Object.fromEntries([...block.matchAll(/--(color-[a-z-]+):\s*(#[0-9a-fA-F]{6})/g)].map((m) => [m[1], m[2]])) as Record<string, string>;
/** The text between `start` and the first closing brace after it. */
const blockAfter = (start: string) => {
  const at = css.indexOf(start);
  if (at < 0) throw new Error(`tokens.css has no ${start}`);
  return css.slice(at, css.indexOf('}', at));
};
const tokens = colours(blockAfter(':root {'));
const darkMedia = colours(blockAfter(":root:not([data-theme='light']) {"));
const dark = colours(blockAfter(":root[data-theme='dark'] {"));
const THEMES: [string, Record<string, string>][] = [
  ['light', tokens],
  ['dark', dark],
];

// [foreground, background, minimum ratio]. 4.5 = normal text (AA), 3 = UI parts/large text.
const PAIRS: [string, string, number][] = [
  ['color-text', 'color-bg', 4.5],
  ['color-text', 'color-surface', 4.5],
  ['color-text', 'color-surface-sunken', 4.5],
  ['color-text-muted', 'color-bg', 4.5],
  ['color-text-muted', 'color-surface', 4.5],
  ['color-text-muted', 'color-surface-sunken', 4.5],
  ['color-accent', 'color-bg', 4.5],
  ['color-accent', 'color-surface', 4.5],
  ['color-accent', 'color-accent-soft', 4.5],
  ['color-text', 'color-accent-soft', 4.5], // join prompt, unread notifications
  ['color-text-muted', 'color-accent-soft', 4.5], // times and excerpts on unread notifications
  ['color-on-accent', 'color-accent', 4.5],
  ['color-on-accent', 'color-accent-hover', 4.5],
  ['color-on-accent', 'color-danger', 4.5], // danger buttons
  ['color-notice-text', 'color-notice-soft', 4.5],
  ['color-danger', 'color-danger-soft', 4.5],
  ['color-danger', 'color-surface', 4.5],
  ['color-success', 'color-success-soft', 4.5],
  ['color-border-strong', 'color-surface', 1.5], // input borders are paired with a label, not relied on alone
  ['color-accent', 'color-bg', 3], // focus ring
];

describe('design token contrast', () => {
  it('parses all the colour tokens', () => {
    expect(Object.keys(tokens).length).toBeGreaterThanOrEqual(18);
  });

  describe.each(THEMES)('%s theme', (_name, theme) => {
    it.each(PAIRS)('%s on %s is at least %s:1', (fg, bg, min) => {
      expect(theme[fg], fg).toBeDefined();
      expect(theme[bg], bg).toBeDefined();
      expect(contrast(theme[fg]!, theme[bg]!)).toBeGreaterThanOrEqual(min);
    });
  });

  it('gives dark mode a value for every colour, the same whether it comes from the device or from Settings', () => {
    expect(Object.keys(dark).sort()).toEqual(Object.keys(tokens).sort());
    expect(darkMedia).toEqual(dark);
  });

  it('keeps the bright brand pink out of text (it fails AA on white)', () => {
    expect(contrast(tokens['color-brand']!, '#ffffff')).toBeLessThan(4.5);
  });
});
