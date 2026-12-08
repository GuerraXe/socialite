/// <reference types="vitest/config" />
import { defineConfig, loadEnv, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

/**
 * Builds the Content-Security-Policy for the production bundle.
 * Scripts may only come from this site and Cloudflare Turnstile (the sign-up
 * bot check, which also runs in a frame). Network calls may only go to this
 * site and the configured Supabase project. Applied to builds only, because
 * Vite's dev server needs inline scripts and a websocket for hot reload.
 */
const TURNSTILE_ORIGIN = 'https://challenges.cloudflare.com';

export function buildCsp(supabaseUrl: string | undefined): string {
  let supabaseOrigin = '';
  let supabaseWs = '';
  if (supabaseUrl) {
    try {
      const u = new URL(supabaseUrl);
      supabaseOrigin = u.origin;
      supabaseWs = `wss://${u.host}`;
    } catch {
      // Invalid URL: leave it out. The app itself reports the bad config.
    }
  }
  const connect = ["'self'", supabaseOrigin, supabaseWs].filter(Boolean).join(' ');
  const img = ["'self'", 'data:', 'blob:', supabaseOrigin].filter(Boolean).join(' ');
  return [
    "default-src 'self'",
    `script-src 'self' ${TURNSTILE_ORIGIN}`,
    `frame-src ${TURNSTILE_ORIGIN}`,
    "style-src 'self'",
    `img-src ${img}`,
    `media-src 'self' blob: ${supabaseOrigin}`.trim(),
    `connect-src ${connect}`,
    "font-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
  ].join('; ');
}

function cspPlugin(supabaseUrl: string | undefined): Plugin {
  return {
    name: 'socialite-csp',
    apply: 'build',
    transformIndexHtml(html) {
      const tag = `<meta http-equiv="Content-Security-Policy" content="${buildCsp(supabaseUrl)}" />`;
      return html.replace('<!-- CSP -->', tag);
    },
  };
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), 'VITE_');
  return {
    // Relative base: the built site works at any path, including
    // https://<name>.github.io/socialite/ on GitHub Pages.
    base: './',
    plugins: [react(), cspPlugin(env.VITE_SUPABASE_URL)],
    build: {
      rolldownOptions: {
        output: {
          // Libraries change rarely; separate files let browsers keep them cached between deploys.
          codeSplitting: {
            groups: [
              { name: 'supabase', test: /node_modules[\\/]@supabase/ },
              { name: 'react', test: /node_modules[\\/](react|react-dom|react-router|scheduler)[\\/]/ },
              // Recovery-key and signature code (viem and its audited @noble / @scure crypto).
              { name: 'crypto', test: /node_modules[\\/](viem|ox|abitype|@noble|@scure)[\\/]/ },
            ],
          },
        },
      },
    },
    test: {
      environment: 'jsdom',
      globals: true,
      setupFiles: ['./src/test/setup.ts'],
      css: false,
      // Tests never use this computer's .env.local (a real Supabase project,
      // the Turnstile check): every test supplies its own fakes.
      env: { VITE_SUPABASE_URL: '', VITE_SUPABASE_PUBLISHABLE_KEY: '', VITE_TURNSTILE_SITE_KEY: '', VITE_CONTACT: '' },
    },
  };
});
