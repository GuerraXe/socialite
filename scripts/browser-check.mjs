#!/usr/bin/env node
/**
 * Browser check: drives the REAL SociaLite pages in headless Chrome or Edge,
 * at desktop (1280×800) and phone (390×844) sizes, against the in-memory fake
 * server (e2e/harness.tsx). No Supabase needed.
 *
 * It visits every page as a guest, a member, a moderator, an admin and a
 * suspended member, and runs the main journeys (sign up, restore on another
 * "device", edit profile, follow, post with a real photo processed by the
 * browser, like, comment, repost, message, group chat, notifications, block,
 * report, moderate, delete account). On every page it records:
 *   - console errors and uncaught exceptions;
 *   - failed requests;
 *   - links that lead to "Page not found" or an error page;
 *   - sideways scrolling on a phone (content wider than the screen);
 *   - accessibility problems found by axe-core, if AXE_PATH points at axe.min.js.
 *
 * Usage:
 *   npx vite --port 5199 --strictPort      (in another terminal)
 *   AXE_PATH=/path/to/axe.min.js node scripts/browser-check.mjs [outDir]
 *
 * It says nothing about the real database, Storage or Realtime: those are
 * covered by `npm test` (src/test/db) and docs/TESTING-ACCOUNTS.md.
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';

const BASE = process.env.CHECK_URL ?? 'http://localhost:5199/e2e/';
const OUT = process.argv[2] ?? join(tmpdir(), 'socialite-browser-check');
const AXE = process.env.AXE_PATH && existsSync(process.env.AXE_PATH) ? readFileSync(process.env.AXE_PATH, 'utf8') : null;
const PORT = 9333;
const BROWSERS = [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  '/usr/bin/google-chrome',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
];
const VIEWPORTS = {
  desktop: { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false },
  phone: { width: 390, height: 844, deviceScaleFactor: 2, mobile: true },
};

mkdirSync(OUT, { recursive: true });
const problems = [];
const passed = [];
const problem = (where, what) => problems.push(`${where}: ${what}`);

// ---------------------------------------------------------------------------
// A tiny DevTools-protocol client
// ---------------------------------------------------------------------------
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function launch() {
  const exe = BROWSERS.find((b) => existsSync(b));
  if (!exe) throw new Error('No Chrome or Edge found.');
  const profile = join(tmpdir(), `socialite-check-profile-${Date.now()}`);
  const proc = spawn(exe, [
    '--headless=new', `--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`,
    '--no-first-run', '--no-default-browser-check', '--disable-extensions', 'about:blank',
  ], { stdio: 'ignore' });
  for (let i = 0; i < 100; i++) {
    try {
      await fetch(`http://127.0.0.1:${PORT}/json/version`);
      return { proc, profile, exe };
    } catch {
      await sleep(100);
    }
  }
  throw new Error('The browser did not start.');
}

async function openPage(viewport) {
  const target = await (await fetch(`http://127.0.0.1:${PORT}/json/new?about:blank`, { method: 'PUT' })).json();
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  let id = 0;
  const pending = new Map();
  const listeners = [];
  ws.onmessage = (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      msg.error ? reject(new Error(msg.error.message)) : resolve(msg.result);
    } else if (msg.method) for (const l of listeners) l(msg);
  };
  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      pending.set(++id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params }));
    });
  const page = {
    target, send, errors: [], failed: [],
    on: (fn) => listeners.push(fn),
    async close() {
      ws.close();
      await fetch(`http://127.0.0.1:${PORT}/json/close/${target.id}`).catch(() => {});
    },
  };
  page.on((m) => {
    if (m.method === 'Runtime.exceptionThrown') page.errors.push(m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text);
    if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') page.errors.push(m.params.args.map((a) => a.value ?? a.description ?? '').join(' '));
    if (m.method === 'Log.entryAdded' && m.params.entry.level === 'error') page.errors.push(`${m.params.entry.text} ${m.params.entry.url ?? ''}`);
    if (m.method === 'Network.loadingFailed' && !m.params.canceled) page.failed.push(m.params.errorText);
    // Accept "are you sure?" dialogs (sign out, leaving the recovery screen).
    if (m.method === 'Page.javascriptDialogOpening') send('Page.handleJavaScriptDialog', { accept: true });
  });
  await Promise.all(['Runtime.enable', 'Log.enable', 'Network.enable', 'Page.enable', 'DOM.enable'].map((m) => send(m)));
  await send('Emulation.setDeviceMetricsOverride', viewport);
  if (viewport.mobile) await send('Emulation.setTouchEmulationEnabled', { enabled: true });
  // Pretend the device is in light mode, whatever this computer uses; the dark-mode journey switches it.
  await deviceScheme(page, 'light');
  return page;
}

const deviceScheme = (page, value) => page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value }] });
const isDark = async (page) => {
  const [r, g, b] = (await evaluate(page, `getComputedStyle(document.body).backgroundColor`)).match(/\d+/g).map(Number);
  return r + g + b < 150;
};

async function evaluate(page, expr) {
  const r = await page.send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
  return r.result.value;
}

/** Helpers available in the page as window.$t (a small "testing library"). */
const HELPERS = `
window.$t = {
  name(el) { return (el.getAttribute('aria-label') || el.textContent || '').replace(/\\s+/g, ' ').trim(); },
  all(sel) { return [...document.querySelectorAll(sel)].filter((e) => e.offsetParent !== null || e.getClientRects().length); },
  control(name, scope = document) {
    const els = [...scope.querySelectorAll('button, a[href], [role=tab], [role=button]')].filter((e) => !e.disabled);
    return els.find((e) => $t.name(e) === name) || els.find((e) => name instanceof RegExp ? name.test($t.name(e)) : false);
  },
  click(name, scope) {
    const el = typeof name === 'string' || name instanceof RegExp ? $t.control(name, scope) : name;
    if (!el) throw new Error('No button or link called ' + name);
    el.click();
    return true;
  },
  field(label, scope = document) {
    const l = [...scope.querySelectorAll('label')].find((x) => label instanceof RegExp ? label.test(x.textContent) : x.textContent.trim().startsWith(label));
    if (!l) throw new Error('No field labelled ' + label);
    return l.htmlFor ? document.getElementById(l.htmlFor) : l.querySelector('input, textarea');
  },
  type(label, value, scope) {
    const el = $t.field(label, scope);
    const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  },
  check(label, scope) { const el = $t.field(label, scope); el.click(); return el.checked; },
  has(text) { return text instanceof RegExp ? text.test(document.body.innerText) : document.body.innerText.includes(text); },
  busy() { return !!document.querySelector('.spinner, [aria-busy=true]'); },
};
true`;

async function waitFor(page, expr, what, timeout = 6000) {
  const end = Date.now() + timeout;
  let last;
  while (Date.now() < end) {
    try {
      if (await evaluate(page, expr)) return true;
    } catch (e) {
      last = e.message;
    }
    await sleep(60);
  }
  throw new Error(`Timed out waiting for ${what}${last ? ` (${last})` : ''}`);
}

async function load(page, as, hash) {
  await page.send('Page.navigate', { url: 'about:blank' });
  await sleep(50);
  await page.send('Page.navigate', { url: `${BASE}?as=${as}#${hash}` });
  await waitFor(page, `document.readyState === 'complete' && !!document.querySelector('main h1')`, `${hash} to load`, 15000);
  await evaluate(page, HELPERS);
  await settle(page);
}

async function settle(page) {
  await evaluate(page, HELPERS);
  for (let i = 0; i < 40 && (await evaluate(page, '$t.busy()')); i++) await sleep(50);
  await sleep(120);
}

async function audit(page, where, viewportName, { axe = true } = {}) {
  const text = await evaluate(page, 'document.body.innerText');
  if (text.includes('Nothing lives at this address')) problem(where, 'shows "Page not found"');
  if (text.includes('This page hit an error')) problem(where, 'shows the error page');
  if (viewportName === 'phone') {
    const over = await evaluate(page, `(() => {
      const w = document.documentElement.clientWidth;
      const wide = [...document.querySelectorAll('main *')].filter((e) => e.getBoundingClientRect().right > w + 1 && getComputedStyle(e).position !== 'fixed');
      return document.documentElement.scrollWidth > w + 1 ? wide.slice(0, 3).map((e) => e.tagName + '.' + e.className).join(', ') || 'page' : '';
    })()`);
    if (over) problem(where, `scrolls sideways on a phone (${over})`);
  }
  const broken = await evaluate(page, `[...document.querySelectorAll('img')].filter((i) => i.complete && i.naturalWidth === 0 && i.src).map((i) => i.src.slice(0, 60))`);
  for (const b of broken) problem(where, `broken image ${b}`);
  if (AXE && axe) {
    await evaluate(page, `if (!window.axe) { ${AXE} }; true`);
    const violations = await evaluate(page, `axe.run(document, { resultTypes: ['violations'] }).then((r) => r.violations.map((v) => v.impact + ' ' + v.id + ': ' + v.help + ' [' + v.nodes.slice(0, 2).map((n) => n.target.join(' ')).join(' | ') + ']'))`);
    for (const v of violations) problem(where, `accessibility: ${v}`);
  }
  for (const e of page.errors.splice(0)) problem(where, `console error: ${e.slice(0, 300)}`);
  for (const f of page.failed.splice(0)) problem(where, `request failed: ${f}`);
}

async function screenshot(page, name) {
  const { data } = await page.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
  writeFileSync(join(OUT, `${name}.png`), Buffer.from(data, 'base64'));
}

/** A real PNG file (2400×1600 stripes), so the browser's resize-and-strip-metadata step really runs. */
function makePng(path) {
  const w = 2400, h = 1600;
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (w * 3 + 1)] = 0;
    for (let x = 0; x < w; x++) {
      const o = y * (w * 3 + 1) + 1 + x * 3;
      raw[o] = (x >> 4) & 1 ? 209 : 30; raw[o + 1] = (y >> 5) & 1 ? 120 : 200; raw[o + 2] = 95;
    }
  }
  const crc = (buf) => { let c = ~0; for (const b of buf) { c ^= b; for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1; } return ~c >>> 0; };
  const chunk = (type, data) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type), data]);
    const c = Buffer.alloc(4); c.writeUInt32BE(crc(td));
    return Buffer.concat([len, td, c]);
  };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  writeFileSync(path, Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]));
}

async function setFile(page, selector, path) {
  const { result } = await page.send('Runtime.evaluate', { expression: `document.querySelector(${JSON.stringify(selector)})` });
  if (!result.objectId) throw new Error('No file input ' + selector);
  await page.send('DOM.setFileInputFiles', { files: [path], objectId: result.objectId });
}

// ---------------------------------------------------------------------------
// 1. Every page, as every kind of visitor, at both sizes
// ---------------------------------------------------------------------------
const TOUR = {
  none: ['/', '/explore', '/explore?tab=people', '/explore?tab=popular', '/explore?tab=search&q=paint', '/u/alice', '/u/alice/followers', '/u/alice/following', '/account', '/settings', '/messages', '/notifications', '/new', '/profile', '/standing', '/moderation', '/rules', '/privacy', '/nowhere'],
  alice: ['/', '/explore', '/new', '/messages', '/messages/new', '/notifications', '/profile', '/u/bob', '/u/pia', '/settings', '/standing', '/account'],
  pia: ['/notifications', '/profile'],
  mia: ['/moderation', '/moderation/appeals', '/moderation/members', '/moderation/history', '/moderation/team', '/moderation/u/carol'],
  ada: ['/moderation/team', '/moderation/u/carol'],
  dave: ['/', '/standing'],
};

async function tour(viewportName) {
  const page = await openPage(VIEWPORTS[viewportName]);
  const links = new Set();
  for (const [as, paths] of Object.entries(TOUR)) {
    for (const path of paths) {
      const where = `${viewportName} ${as} #${path}`;
      try {
        await load(page, as, path);
        if (path === '/nowhere') {
          if (!(await evaluate(page, `$t.has('Nothing lives at this address')`))) problem(where, 'unknown address does not show Page not found');
          page.errors.splice(0);
          continue;
        }
        await audit(page, where, viewportName);
        for (const h of await evaluate(page, `[...document.querySelectorAll('a[href^="#/"]')].map((a) => a.getAttribute('href'))`)) links.add(`${as} ${h.slice(1)}`);
        await screenshot(page, `${viewportName}-${as}-${path.replace(/[^a-z0-9]+/gi, '_') || 'home'}`);
        passed.push(where);
      } catch (e) {
        problem(where, e.message);
      }
    }
  }
  // Every in-app link seen on those pages must lead somewhere real.
  if (viewportName === 'desktop') {
    for (const l of links) {
      const [as, path] = [l.slice(0, l.indexOf(' ')), l.slice(l.indexOf(' ') + 1)];
      try {
        await load(page, as, path);
        const t = await evaluate(page, 'document.body.innerText');
        if (t.includes('Nothing lives at this address') || t.includes('This page hit an error')) problem(`link ${path} (as ${as})`, 'is broken');
        page.errors.splice(0);
        page.failed.splice(0);
      } catch (e) {
        problem(`link ${path} (as ${as})`, e.message);
      }
    }
    passed.push(`${links.size} distinct in-app links followed`);
  }
  await page.close();
}

// ---------------------------------------------------------------------------
// 2. The journeys, clicked through in the browser
// ---------------------------------------------------------------------------
async function journey(name, viewportName, fn) {
  const page = await openPage(VIEWPORTS[viewportName]);
  const where = `${viewportName} journey "${name}"`;
  try {
    await fn(page, where);
    await audit(page, where, viewportName, { axe: false });
    passed.push(where);
  } catch (e) {
    const onScreen = await evaluate(page, `[...document.querySelectorAll('main button, main a')].map((e) => (e.getAttribute('aria-label') || e.textContent).trim()).filter(Boolean).slice(0, 25).join(' | ')`).catch(() => '?');
    problem(where, `${e.message.split('\n')[0]} — on screen: ${onScreen}`);
    await screenshot(page, `FAILED-${viewportName}-${name.replace(/[^a-z0-9]+/gi, '_')}`).catch(() => {});
  }
  await page.close();
}

const go = async (page, hash) => {
  await evaluate(page, `location.hash = ${JSON.stringify(hash)}; true`);
  await waitFor(page, `location.hash === ${JSON.stringify('#' + hash)} && !!document.querySelector('main h1')`, hash);
  await settle(page);
};
const see = (page, text, what = text) => waitFor(page, `$t.has(${text instanceof RegExp ? text.toString() : JSON.stringify(text)})`, `"${what}"`);
const click = (page, name, scope = 'document') =>
  evaluate(page, `$t.click(${name instanceof RegExp ? name.toString() : JSON.stringify(name)}, ${scope})`);
const type = (page, label, value, scope = 'document') =>
  evaluate(page, `$t.type(${label instanceof RegExp ? label.toString() : JSON.stringify(label)}, ${JSON.stringify(value)}, ${scope})`);

async function journeys(v) {
  await journey('guest browsing', v, async (page) => {
    await load(page, 'none', '/');
    await see(page, 'First painting of the season');
    await go(page, '/u/alice');
    await see(page, 'Painter. Likes long walks');
    await click(page, /^Like, /);
    await see(page, 'Create an account to like posts.');
    await go(page, '/new');
    await see(page, /Create an account/);
  });

  await journey('search people, posts and a #tag', v, async (page) => {
    await load(page, 'none', '/explore');
    await evaluate(page, `(() => { const el = document.querySelector('input[type=search]'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, 'ali'); el.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
    await click(page, 'Search');
    await waitFor(page, `!!document.querySelector('[aria-label="People found"] a[href="#/u/alice"]')`, 'alice in the people results');
    await go(page, '/explore?tab=search&q=painting%20season');
    await see(page, 'First painting of the season');
    await load(page, 'alice', '/new');
    await type(page, "What's on your mind?", 'Weekend sketches #Ink');
    await evaluate(page, `$t.click([...document.querySelectorAll('button')].find((b) => b.type === 'submit'))`);
    await see(page, 'Weekend sketches');
    await go(page, '/explore');
    await click(page, '#Ink');
    await waitFor(page, `location.hash.includes('tab=search') && !!document.querySelector('[aria-label="Posts found"]') && $t.has('Weekend sketches')`, 'the #Ink tag results');
  });

  await journey('sign up, duplicate name, recovery key', v, async (page) => {
    await load(page, 'none', '/account');
    await type(page, 'Username', 'Alice');
    await see(page, 'That username is taken.');
    await type(page, 'Username', 'newbie_1');
    await see(page, '@newbie_1 is available.');
    await type(page, 'Display name (optional)', 'New Bie');
    await click(page, 'Create Account');
    await waitFor(page, `document.querySelectorAll('.recovery__word').length === 24`, 'the 24-word key');
    await evaluate(page, `$t.check(/I have saved my recovery key/)`);
    await click(page, 'Continue to SociaLite');
    await waitFor(page, `location.hash === '#/profile'`, 'the new profile');
    await see(page, '@newbie_1');
    await see(page, 'New Bie');
  });

  await journey('restore on another device, sign out', v, async (page) => {
    await load(page, 'alice', '/settings');
    await click(page, 'Sign out of this device');
    await see(page, 'You are signed out of this device.');
    await click(page, 'Restore account');
    const phrase = await evaluate(page, '__socialite.alicePhrase');
    await type(page, 'Recovery key', phrase);
    await evaluate(page, `$t.click([...document.querySelectorAll('button')].find((b) => b.type === 'submit' && $t.name(b) === 'Restore account'))`);
    await see(page, 'Alice Archer');
    await waitFor(page, `location.hash === '#/profile'`, 'the profile page');
  });

  await journey('edit profile', v, async (page) => {
    await load(page, 'alice', '/settings');
    await type(page, /^Display name/, 'Alice A. Archer');
    await click(page, 'Save profile');
    await see(page, /Saved|saved/);
    await go(page, '/profile');
    await see(page, 'Alice A. Archer');
  });

  await journey('follow and unfollow', v, async (page) => {
    await load(page, 'bob', '/u/carol');
    await click(page, 'Follow @carol');
    await see(page, '1 follower');
    await click(page, 'Unfollow @carol');
    await see(page, '0 followers');
  });

  await journey('post with a photo, like, comment, repost', v, async (page) => {
    await load(page, 'bob', '/new');
    await type(page, "What's on your mind?", 'Sunset from the bridge');
    await setFile(page, 'input[type=file]', PHOTO);
    await waitFor(page, `!!document.querySelector('.media-draft img, .composer img, img[src^="blob:"]')`, 'the photo preview', 10000);
    await evaluate(page, `$t.click([...document.querySelectorAll('button')].find((b) => b.type === 'submit'))`);
    await see(page, 'Sunset from the bridge');
    await waitFor(page, `[...document.querySelectorAll('article img')].some((i) => i.src.startsWith('blob:') && i.naturalWidth > 0 && i.naturalWidth <= 1600)`, 'the uploaded photo, shrunk to at most 1600 px', 10000);
    await load(page, 'bob', '/');
    await see(page, 'First painting of the season');
    const scope = `[...document.querySelectorAll('article')].find((a) => a.innerText.includes('First painting'))`;
    await click(page, /^Unlike, /, scope);
    await waitFor(page, `!!$t.control(/^Like, 0 likes/, ${scope})`, 'the unlike');
    await click(page, /^Like, /, scope);
    await waitFor(page, `!!$t.control(/^Unlike, 1 like/, ${scope})`, 'the like');
    await click(page, /^Repost, /, scope);
    await click(page, 'Repost', scope);
    await waitFor(page, `!!$t.control(/^Repost, 1 repost/, ${scope})`, 'the repost count');
    await click(page, /^Comments, /, scope);
    await waitFor(page, `location.hash.startsWith('#/p/')`, 'the post page');
    await settle(page);
    await type(page, /Write a comment|Add a comment|Comment/, 'Great light!');
    await evaluate(page, `$t.click([...document.querySelectorAll('.comment-form button')].find((b) => b.type === 'submit'))`);
    await see(page, 'Great light!');
    // Heart both of bob's comments (the older one and the one just written).
    await waitFor(page, `!!$t.control(/^Like comment by @bob, 0 likes/)`, 'the heart on a comment');
    await click(page, /^Like comment by @bob, 0 likes/);
    await waitFor(page, `!!$t.control(/^Unlike comment by @bob, 1 like$/)`, 'the comment heart');
    await click(page, /^Like comment by @bob, 0 likes/);
    await waitFor(page, `document.querySelectorAll('.comment__heart[aria-pressed=true]').length === 2`, 'both comment hearts');
    await screenshot(page, `${v}-comment-hearts`);
  });

  await journey('post a browser-recorded video', v, async (page) => {
    await load(page, 'bob', '/new');
    await type(page, "What's on your mind?", 'A short clip');
    await setFile(page, 'input[type=file]', VIDEO);
    await waitFor(page, `!!document.querySelector('.composer__media video') || $t.has(/couldn't be read|can't play|took too long/)`, 'the video preview or an error', 25000);
    const err = await evaluate(page, `[...document.querySelectorAll('[role=alert], .field__error')].map((e) => e.textContent).join(' ')`);
    if (err.trim()) throw new Error('the video was refused: ' + err.trim());
    await evaluate(page, `$t.click([...document.querySelectorAll('button')].find((b) => b.type === 'submit'))`);
    await see(page, 'A short clip');
    await waitFor(page, `[...document.querySelectorAll('article video')].some((x) => x.src.startsWith('blob:'))`, 'the posted video', 10000);
    const ms = await evaluate(page, `__socialite.backend.posts.find((p) => p.body === 'A short clip')?.media[0]?.duration_ms ?? 0`);
    if (!(ms > 500 && ms < 5000)) throw new Error('wrong video length saved: ' + ms + ' ms');
  });

  await journey('messages and group chat', v, async (page) => {
    await load(page, 'alice', '/messages');
    await see(page, 'Book club');
    await click(page, /Bob Baker/);
    await see(page, 'Coffee tomorrow?');
    await type(page, 'Write a message', 'See you there');
    await click(page, 'Send');
    await see(page, 'See you there');
    await go(page, '/messages/new');
    await type(page, 'Add people by username', 'carol');
    await click(page, 'Add');
    await type(page, 'Add people by username', 'bob');
    await click(page, 'Add');
    await type(page, /Group name/, 'Painters');
    await click(page, /Create group of 3/);
    await see(page, /added/);
    await type(page, 'Write a message', 'Welcome all');
    await click(page, 'Send');
    await see(page, 'Welcome all');
  });

  await journey('private account: request, then accept', v, async (page) => {
    await load(page, 'alice', '/u/pia');
    await see(page, 'This account is private');
    if (await evaluate(page, `$t.has('Holiday photos')`)) throw new Error('a private post was shown to a non-follower');
    await click(page, 'Follow @pia');
    await see(page, 'Waiting for @pia to accept');
    await load(page, 'pia', '/notifications');
    await see(page, /follow requests \(1\)/i);
    await click(page, 'Accept @carol');
    await waitFor(page, `!document.querySelector('.follow-requests')`, 'the request to go');
    const ok = await evaluate(page, `(() => { const b = __socialite.backend; const id = (n) => [...b.accounts.values()].find((a) => a.username === n).id; return b.follows.some((f) => f.follower === id('carol') && f.followee === id('pia')); })()`);
    if (!ok) throw new Error('accepting did not create the follow');
  });

  await journey('message banner, Sent and Seen', v, async (page) => {
    await load(page, 'alice', '/explore');
    await evaluate(page, `__socialite.bobSays('On my way!'); true`);
    await waitFor(page, `!!document.querySelector('.message-banner') && document.querySelector('.message-banners').innerText.includes('On my way!')`, 'the message banner');
    await screenshot(page, `${v}-message-banner`);
    if (await evaluate(page, `__socialite.inbox.notifications.some((n) => n.type === 'message')`)) throw new Error('a message showed up as a notification');
    await evaluate(page, `document.querySelector('.message-banner__link').click(); true`);
    await waitFor(page, `location.hash.startsWith('#/messages/')`, 'the chat to open');
    await see(page, 'On my way!');
    await type(page, 'Write a message', 'Great, see you soon');
    await click(page, 'Send');
    await see(page, 'Great, see you soon');
    await waitFor(page, `!!document.querySelector('.bubble-status')`, 'the Sent / Seen line');
    // The time and status sit under the bubble, never over the words.
    const overlaps = await evaluate(page, `[...document.querySelectorAll('.bubble-col')].some((col) => {
      const b = col.querySelector('.bubble')?.getBoundingClientRect();
      return b && [...col.querySelectorAll('.bubble-meta, .bubble-status')].some((m) => { const r = m.getBoundingClientRect(); return r.height && r.top < b.bottom - 1; });
    })`);
    if (overlaps) throw new Error('the time or Sent/Seen overlaps a message bubble');
    await screenshot(page, `${v}-chat-status`);
  });

  await journey('dark mode', v, async (page, where) => {
    // Out of the box it follows the device.
    await deviceScheme(page, 'dark');
    await load(page, 'alice', '/');
    if (!(await isDark(page))) throw new Error('the page is not dark on a device in dark mode');
    await deviceScheme(page, 'light');
    await load(page, 'alice', '/');
    if (await isDark(page)) throw new Error('the page is dark on a device in light mode');
    // Settings can override the device.
    await load(page, 'alice', '/settings');
    await evaluate(page, `$t.check('Dark'); true`);
    await waitFor(page, `document.documentElement.dataset.theme === 'dark'`, 'dark mode');
    if (!(await isDark(page))) throw new Error('picking Dark did not make the page dark');
    // Dark mode is saved on this device and applied before the page draws.
    for (const path of ['/', '/u/alice', '/messages', '/notifications', '/explore?tab=search&q=paint', '/u/pia']) {
      await load(page, 'alice', path);
      if ((await evaluate(page, `document.documentElement.dataset.theme`)) !== 'dark') throw new Error('dark mode was not kept on ' + path);
      await audit(page, `${where} ${path}`, v);
      await screenshot(page, `${v}-dark-${path.replace(/[^a-z0-9]+/gi, '_') || 'home'}`);
    }
    await load(page, 'alice', '/messages');
    await click(page, /Bob Baker/);
    await see(page, 'Coffee tomorrow?');
    await audit(page, `${where} chat`, v);
    await screenshot(page, `${v}-dark-chat`);
    // Back to following the device, so later checks run in the default look.
    await evaluate(page, `localStorage.removeItem('socialite.preferences'); true`);
  });

  await journey('notifications', v, async (page) => {
    await load(page, 'alice', '/notifications');
    await see(page, /liked your post/);
    await click(page, 'Mark all as read');
    await waitFor(page, `![...document.querySelectorAll('a.nav-link')].find((a) => a.textContent.includes('Notifications'))?.querySelector('.nav-badge')`, 'the Notifications badge to clear');
  });

  await journey('block and report', v, async (page) => {
    await load(page, 'alice', '/u/carol');
    const scope = `[...document.querySelectorAll('article')].find((a) => a.innerText.includes('BUY CHEAP'))`;
    await click(page, 'Report', scope);
    await evaluate(page, `$t.check(/Harassment/, ${scope})`);
    await click(page, 'Send report', scope);
    await see(page, 'You already reported this.');
    await click(page, 'Block');
    await click(page, 'Yes, block');
    await see(page, 'You blocked @carol');
    await go(page, '/settings');
    await waitFor(page, `!!$t.control('Unblock @carol')`, 'Carol in Blocked accounts');
    await click(page, 'Unblock @carol');
    await see(page, "You haven't blocked anyone.");
  });

  await journey('moderator removes reported post, suspends', v, async (page) => {
    await load(page, 'mia', '/moderation');
    await click(page, /Post by @carol/);
    await see(page, 'Still visible.');
    await click(page, 'Remove post');
    await type(page, /Remove post: reason/, 'Spam is not allowed.');
    await evaluate(page, `$t.click([...document.querySelectorAll('.reason-form button')].find((b) => b.type === 'submit'))`);
    await see(page, /Removed by a moderator/);
    await go(page, '/moderation/u/carol');
    await click(page, 'Suspend @carol');
    await type(page, /reason/, 'Repeated spam.');
    await evaluate(page, `$t.click([...document.querySelectorAll('.reason-form button')].find((b) => b.type === 'submit'))`);
    await see(page, 'Lift suspension');
    await go(page, '/moderation/history');
    await see(page, 'Post removed');
  });

  await journey('member is refused moderation', v, async (page) => {
    await load(page, 'alice', '/moderation');
    await see(page, 'This page is for moderators');
    // Skip the page and call the moderator functions directly, as an attacker would.
    const codes = await evaluate(page, `Promise.all([
      __socialite.safety.modReports('open', null), __socialite.safety.suspend('x', 3, 'x'), __socialite.safety.ban('x', 'x'),
      __socialite.safety.setStaffRole('alice', 'admin'),
    ].map((p) => p.then(() => 'ALLOWED', (e) => e.code)))`);
    if (codes.some((c) => c !== 'not_allowed')) throw new Error('a moderator call was not refused: ' + codes.join(', '));
  });

  await journey('suspended member sees banner and appeals', v, async (page) => {
    await load(page, 'dave', '/');
    await see(page, /Your account is suspended until/);
    await click(page, 'See why, or appeal');
    await see(page, 'Reason: Spam links.');
    await click(page, 'Appeal this decision');
    await type(page, /be changed/, 'It was a mistake, sorry.');
    await click(page, 'Send appeal');
    await see(page, 'Appeal waiting for review');
  });

  await journey('delete account', v, async (page) => {
    await load(page, 'bob', '/settings');
    await type(page, /Type your username/, 'bob');
    await click(page, 'Delete my account forever');
    await see(page, 'Your account has been deleted.');
  });
}

// ---------------------------------------------------------------------------
const PHOTO = join(OUT, 'test-photo.png');
makePng(PHOTO);
const VIDEO = join(OUT, 'test-video.webm');
const { proc, profile, exe } = await launch();
console.log(`Browser: ${exe}\nScreenshots: ${OUT}\nAccessibility checks: ${AXE ? 'on (axe-core)' : 'off (set AXE_PATH)'}\n`);
try {
  // A 2-second WebM made by Chrome's own recorder (MediaRecorder), like a video recorded in a browser or by many apps.
  {
    const page = await openPage(VIEWPORTS.desktop);
    await page.send('Page.navigate', { url: BASE + '?as=none#/' });
    await sleep(1500);
    const b64 = await evaluate(page, `(async () => {
      const c = document.createElement('canvas'); c.width = 320; c.height = 240; document.body.append(c);
      const g = c.getContext('2d'); const rec = new MediaRecorder(c.captureStream(25), { mimeType: 'video/webm' });
      const parts = []; rec.ondataavailable = (e) => parts.push(e.data);
      let f = 0; const tick = setInterval(() => { g.fillStyle = 'hsl(' + (f++ * 12) + ',70%,50%)'; g.fillRect(0, 0, 320, 240); }, 40);
      rec.start(250); await new Promise((r) => setTimeout(r, 2000)); rec.stop(); clearInterval(tick);
      await new Promise((r) => (rec.onstop = r));
      const bytes = new Uint8Array(await new Blob(parts).arrayBuffer());
      let bin = ''; for (let i = 0; i < bytes.length; i += 8192) bin += String.fromCharCode(...bytes.subarray(i, i + 8192));
      return btoa(bin);
    })()`);
    writeFileSync(VIDEO, Buffer.from(b64, 'base64'));
    await page.close();
  }
  for (const v of ['desktop', 'phone']) {
    await tour(v);
    await journeys(v);
  }
} finally {
  proc.kill();
  await sleep(300);
  try { rmSync(profile, { recursive: true, force: true }); } catch { /* the browser may still hold it */ }
}

console.log(`PASSED (${passed.length}):\n  ${passed.join('\n  ')}\n`);
const unique = [...new Set(problems)];
console.log(unique.length ? `PROBLEMS (${unique.length}):\n  ${unique.join('\n  ')}` : 'No problems found.');
process.exit(unique.length ? 1 : 0);
