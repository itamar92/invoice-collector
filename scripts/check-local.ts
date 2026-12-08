/**
 * Preflight for the local real-account environment (docs/LOCAL.md): `npm run local:check`.
 * Reads .env and the owner's database read-only. Prints which variables and connections are in place, the exact
 * redirect URIs to register, and whether the external hosts answer. Never prints a secret's value.
 */
import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { envProblems } from '../server/boot.js';

const env = process.env;
const ok = (s: string) => console.log(`  ok    ${s}`);
const warn = (s: string) => console.log(`  WARN  ${s}`);
const bad = (s: string) => { console.log(`  FAIL  ${s}`); failed = true; };
let failed = false;

const SANDBOX = {
  MORNING_GATEWAY_URL: 'https://api.sandbox.morning.dev',
  MORNING_UPLOAD_URL: 'https://api.sandbox.d.greeninvoice.co.il',
  GREEN_INVOICE_BASE_URL: 'https://sandbox.d.greeninvoice.co.il/api/v1',
} as const;

console.log('\nEnvironment (.env)');
for (const p of envProblems({ ...env, NODE_ENV: 'production' })) bad(p);
if (!envProblems({ ...env, NODE_ENV: 'production' }).length) ok('SECRET_KEY, APP_PASSWORD, API_TOKEN');

const publicUrl = (env.PUBLIC_URL || '').replace(/\/+$/, '');
const port = env.PORT || '3100';
if (!publicUrl) bad('PUBLIC_URL is not set');
else if (publicUrl !== `http://localhost:${port}`) warn(`PUBLIC_URL is ${publicUrl}; for local testing use http://localhost:${port}`);
else ok(`PUBLIC_URL ${publicUrl}`);

const placeholder = (v?: string) => !v || /your-|example|change-me|replace-with/.test(v);
if (placeholder(env.GOOGLE_CLIENT_ID) || placeholder(env.GOOGLE_CLIENT_SECRET)) bad('GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET not set (Gmail)');
else ok('Google OAuth client');
if (placeholder(env.DROPBOX_APP_KEY)) warn('DROPBOX_APP_KEY not set (only needed when filing to Dropbox)');
else ok('Dropbox app key');

const morningHosts = Object.keys(SANDBOX) as (keyof typeof SANDBOX)[];
const onSandbox = morningHosts.every((k) => (env[k] || '').replace(/\/+$/, '') === SANDBOX[k]);
const anySet = morningHosts.some((k) => env[k]);
if (onSandbox) ok('Morning points at the sandbox');
else if (anySet) bad(`Morning hosts are only partly set to the sandbox; set all three: ${morningHosts.join(', ')}`);
else warn('Morning points at PRODUCTION (no sandbox hosts in .env): expense drafts go to your real books');

const dataDir = path.resolve(env.DATA_DIR || './data');
if (/\/Dropbox\//i.test(dataDir + '/')) warn(`DATA_DIR ${dataDir} is inside a Dropbox folder; syncing a live SQLite file can corrupt it`);

console.log('\nRegister these redirect URIs (exactly)');
console.log(`  Google Cloud Console, OAuth client:  ${publicUrl}/api/oauth/google/callback`);
console.log(`  Dropbox App Console, Settings tab:   ${publicUrl}/api/oauth/dropbox/callback`);

console.log(`\nOwner's connections (${dataDir})`);
let ownerFile = path.join(dataDir, 'app.db');
const accountsFile = path.join(dataDir, 'accounts.db');
if (fs.existsSync(accountsFile)) {
  const a = new Database(accountsFile, { readonly: true });
  const row = a.prepare('SELECT db_file FROM users WHERE is_admin = 1 ORDER BY created_at LIMIT 1').get() as { db_file: string | null } | undefined;
  if (row?.db_file) ownerFile = path.join(dataDir, row.db_file);
  a.close();
}
if (!fs.existsSync(ownerFile)) {
  warn('no database yet: start the app (npm run local), log in, and connect everything in Settings');
} else {
  const db = new Database(ownerFile, { readonly: true });
  const secrets = new Set((db.prepare('SELECT key FROM secrets').all() as { key: string }[]).map((r) => r.key));
  const stored = new Map((db.prepare('SELECT key, value FROM settings').all() as { key: string; value: string }[]).map((r) => [r.key, r.value]));
  db.close();
  const setting = (k: string): any => {
    const v = stored.get(k);
    try { return v === undefined ? undefined : JSON.parse(v); } catch { return v; }
  };

  secrets.has('gmail_refresh') ? ok('Gmail connected') : bad('Gmail not connected (Settings, Connections)');
  const storage = setting('storageProvider') ?? 'dropbox';
  const storageKey = storage === 'gdrive' ? 'gdrive_refresh' : 'dropbox_refresh';
  secrets.has(storageKey) ? ok(`${storage} connected`) : bad(`${storage} not connected (Settings, Connections)`);
  const labels = setting('gmailLabels') ?? (setting('gmailLabel') ? [setting('gmailLabel')] : []);
  labels.length ? ok(`Gmail limited to label(s): ${labels.join(', ')}`) : warn('no Gmail label set: the worker scans the whole inbox and applies its "handled" label');

  const ai = setting('ai')?.mode ?? 'none';
  if (ai === 'none') bad('no AI provider (Settings, AI): unknown vendors cannot be read');
  else if (ai === 'ssh') ok('AI: SSH agent');
  else secrets.has(`ai_key_${ai}`) ? ok(`AI: ${ai}, key stored`) : bad(`AI mode is ${ai} but no key is stored`);

  const morningMode = setting('morning')?.mode ?? null;
  const morningKeys = secrets.has('morning_id') && secrets.has('morning_secret');
  if (morningMode === null) warn('Morning not set up (Settings, Accounting)');
  else if (morningMode === 'email') ok('Morning: e-mail mode');
  else morningKeys ? ok(`Morning: ${morningMode}, keys stored`) : bad(`Morning mode ${morningMode} but no API keys stored`);
}

console.log('\nReachability');
const hosts: [string, string][] = [
  ['Google OAuth', 'https://oauth2.googleapis.com/'],
  ['Gmail API', 'https://gmail.googleapis.com/'],
  ['Dropbox API', 'https://api.dropboxapi.com/'],
  ['Morning login', (env.MORNING_GATEWAY_URL || 'https://api.morning.co')],
  ['Anthropic API', 'https://api.anthropic.com/'],
];
await Promise.all(hosts.map(async ([name, url]) => {
  try {
    const r = await fetch(url, { method: 'HEAD', signal: AbortSignal.timeout(8000) });
    ok(`${name} answers (${r.status})`);
  } catch (e) {
    bad(`${name} unreachable: ${(e as Error).message}`);
  }
}));

console.log(failed ? '\nSome checks failed; see docs/LOCAL.md.\n' : '\nAll required checks passed.\n');
process.exit(failed ? 1 : 0);
