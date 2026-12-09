/**
 * Captures the public demo's data: every read the UI makes, answered by a running demo server
 * (npm run demo, synthetic data only), saved to src/demo/snapshot.json. The browser demo (/demo) replays it
 * with no server and no login, and shifts its dates so they stay as recent as they were at capture time.
 *
 *   DEMO_URL=http://localhost:3180 DEMO_PASSWORD=demo tsx scripts/snapshot-demo.ts
 */
import fs from 'node:fs';
import path from 'node:path';

const base = (process.env.DEMO_URL || 'http://localhost:3180').replace(/\/+$/, '');
const password = process.env.DEMO_PASSWORD || 'demo';
if (!/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(base)) throw new Error('DEMO_URL must be a local demo server');

const login = await fetch(`${base}/api/login`, {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'admin', password }),
});
if (login.status !== 204) throw new Error(`login failed: ${login.status}`);
const cookie = (login.headers.get('set-cookie') ?? '').split(';')[0];

async function get(p: string): Promise<unknown> {
  const res = await fetch(`${base}${p}`, { headers: { cookie } });
  const body = await res.json().catch(() => null);
  if (!res.ok) throw new Error(`${p}: ${res.status} ${JSON.stringify(body)}`);
  return body;
}

const year = new Date().getFullYear();
const out: Record<string, unknown> = {};
const take = async (p: string) => { try { out[p] = await get(p); } catch (e) { console.warn('skipped', (e as Error).message); } };

for (const p of [
  '/api/me', '/api/settings', '/api/summary', '/api/vendors', '/api/notifications', '/api/things', '/api/policies',
  '/api/private/rescan', '/api/private/insurance-leftovers', '/api/private/insurance-mail', '/api/accountant',
  '/api/backfill', '/api/missed', '/api/ingest-failures', '/api/morning/catchup', '/api/morning/drafts', '/api/ai/usage',
  '/api/telegram/relay', '/api/push/status', '/api/gmail/labels',
  `/api/stats?year=${year}`, `/api/stats?year=${year}&space=business`, `/api/stats?year=${year}&space=private`,
]) await take(p);

// Every item once (the demo filters and sorts them itself), with its detail page.
const all = await get('/api/items?limit=200') as { items: { id: string; vendorKey: string | null }[] };
out['items'] = all.items;
const worth = await get('/api/items?worth=1&limit=200') as { items: { id: string }[] };
out['worth'] = worth.items.map((i) => i.id);
const details: Record<string, unknown> = {};
for (const i of all.items) details[i.id] = await get(`/api/items/${i.id}`);
out['details'] = details;
const recipes: Record<string, unknown> = {};
for (const v of out['/api/vendors'] as { key: string }[]) recipes[v.key] = await get(`/api/vendors/${encodeURIComponent(v.key)}/recipes`);
out['recipes'] = recipes;
const previews: Record<string, unknown> = {};
for (const m of out['/api/missed'] as { messageId: string }[]) {
  try { previews[m.messageId] = await get(`/api/missed/${encodeURIComponent(m.messageId)}/preview`); } catch { /* no Gmail in the demo */ }
}
out['missedPreviews'] = previews;

// A tidy showcase: no synthetic outage banner, a friendly demo account.
const settings = out['/api/settings'] as { settings: Record<string, unknown>; secrets: Record<string, boolean> };
settings.settings.lastTickError = null;
settings.settings.accountant = { enabled: true, name: 'רו״ח לדוגמה', email: 'cpa@example.com', folder: 'לרואה החשבון', link: '' };
for (const k of ['morning_id', 'morning_secret']) settings.secrets[k] = true;
(out['/api/summary'] as Record<string, unknown>).lastTickError = null;
out['/api/me'] = { ...(out['/api/me'] as object), email: 'demo@example.com', name: 'משתמש הדגמה', isAdmin: false, hasApiToken: false, googleLogin: false };
out['capturedAt'] = new Date().toISOString();

const file = path.resolve('src/demo/snapshot.json');
fs.mkdirSync(path.dirname(file), { recursive: true });
fs.writeFileSync(file, JSON.stringify(out));
console.log(`wrote ${file}: ${all.items.length} items, ${Object.keys(out).length} entries`);
