/**
 * Fails (exit 1) if a Supabase SECRET key appears in the given files or
 * folders. Run on the source before committing and on dist/ after every
 * build, so a secret can never reach GitHub Pages.
 *
 *   node scripts/check-secrets.mjs src dist
 */
import { readdirSync, readFileSync, statSync, existsSync } from 'node:fs';
import { basename, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const SECRET_KEY = /sb_secret_[A-Za-z0-9_-]{8,}/;
const JWT = /eyJ[A-Za-z0-9_-]+\.(eyJ[A-Za-z0-9_-]+)\.[A-Za-z0-9_-]*/g;

function isServiceRoleJwt(payloadB64) {
  try {
    const payload = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'));
    return payload?.role === 'service_role';
  } catch {
    return false;
  }
}

/** Returns the names of the secret kinds found in a piece of text. */
export function scanText(text) {
  const found = [];
  if (SECRET_KEY.test(text)) found.push('Supabase secret key');
  for (const m of text.matchAll(JWT)) {
    if (isServiceRoleJwt(m[1])) {
      found.push('Supabase service_role JWT');
      break;
    }
  }
  return found;
}

const SKIP_DIRS = new Set(['node_modules', '.git']);
const TEXT_FILE = /\.(m?[jt]sx?|json|html|css|md|txt|example|ya?ml|svg|map)$|^\.env/;

function* walk(path) {
  if (statSync(path).isDirectory()) {
    for (const entry of readdirSync(path)) {
      if (!SKIP_DIRS.has(entry)) yield* walk(join(path, entry));
    }
  } else if (TEXT_FILE.test(basename(path))) {
    yield path;
  }
}

export function scan(paths) {
  const findings = [];
  for (const root of paths) {
    if (!existsSync(root)) continue;
    for (const file of walk(root)) {
      for (const name of scanText(readFileSync(file, 'utf8'))) {
        findings.push({ file: relative(process.cwd(), file), name });
      }
    }
  }
  return findings;
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const targets = process.argv.slice(2);
  const findings = scan(targets.length ? targets : ['src']);
  if (findings.length) {
    console.error('SECRET CHECK FAILED. Remove these before committing or deploying:');
    for (const f of findings) console.error(`  ${f.file}: ${f.name}`);
    process.exit(1);
  }
  console.log(`Secret check passed (${targets.join(', ') || 'src'}).`);
}
