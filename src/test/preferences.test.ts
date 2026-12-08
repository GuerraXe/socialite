import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { applyPreferences, loadPreferences, STORAGE_KEY } from '../lib/preferences';

describe('loadPreferences', () => {
  it('defaults to normal text and the device theme', () => {
    expect(loadPreferences(localStorage)).toEqual({ textSize: 'normal', theme: 'system' });
  });
  it('reads a saved choice', () => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ textSize: 'large', theme: 'dark' }));
    expect(loadPreferences(localStorage)).toEqual({ textSize: 'large', theme: 'dark' });
  });
  it('reads choices saved before dark mode existed', () => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ textSize: 'large' }));
    expect(loadPreferences(localStorage)).toEqual({ textSize: 'large', theme: 'system' });
  });
  it('ignores corrupt or unknown values', () => {
    localStorage.setItem(STORAGE_KEY, '{not json');
    expect(loadPreferences(localStorage)).toEqual({ textSize: 'normal', theme: 'system' });
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ textSize: 'huge', theme: 'neon' }));
    expect(loadPreferences(localStorage)).toEqual({ textSize: 'normal', theme: 'system' });
  });
});

describe('applyPreferences', () => {
  it('sets data-theme only for an explicit Light or Dark, so "system" follows the device', () => {
    const root = document.createElement('html');
    applyPreferences({ textSize: 'normal', theme: 'dark' }, root);
    expect(root.dataset.theme).toBe('dark');
    applyPreferences({ textSize: 'large', theme: 'system' }, root);
    expect(root.dataset.theme).toBeUndefined();
    expect(root.dataset.textSize).toBe('large');
  });
});

describe('theme-boot.js (runs before the page draws)', () => {
  const script = readFileSync(resolve(__dirname, '../../public/theme-boot.js'), 'utf8');
  const run = () => new Function(script)();
  afterEach(() => {
    delete document.documentElement.dataset.theme;
    delete document.documentElement.dataset.textSize;
  });

  it('applies a saved theme and text size from the same storage key as the app', () => {
    expect(script).toContain(`'${STORAGE_KEY}'`);
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ textSize: 'large', theme: 'dark' }));
    run();
    expect(document.documentElement.dataset.theme).toBe('dark');
    expect(document.documentElement.dataset.textSize).toBe('large');
  });

  it('leaves the device setting alone when nothing (or junk) is saved', () => {
    localStorage.setItem(STORAGE_KEY, '{oops');
    run();
    expect(document.documentElement.dataset.theme).toBeUndefined();
  });

  it('is loaded by index.html as a file (the Content-Security-Policy forbids inline scripts)', () => {
    const html = readFileSync(resolve(__dirname, '../../index.html'), 'utf8');
    expect(html).toContain('<script src="./theme-boot.js"></script>');
  });
});
