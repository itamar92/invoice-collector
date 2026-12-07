import { test, beforeEach, after } from 'node:test';
import { freshAccounts, TEST_EMAIL } from './helpers.js';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import type express from 'express';
import { openDb } from '../server/db.js';
import { createApp } from '../server/app.js';
import { apiRouter, backfillJobDone, type ApiContext } from '../server/routes.js';
import { resetLoginLimiter } from '../server/auth.js';
import { createEmail, createPlaceholderItem, updateItem, createItem, getItem, setItemFields, setItemText, setItemVendor, transition } from '../server/core/items.js';
import { recordIngestFailure } from '../server/core/ingestFailures.js';
import { compileRecipe } from '../server/core/recipe.js';
import { saveRecipe, getVendor, upsertVendor, setVendorStatus } from '../server/core/recipeStore.js';
import { vendorKeyFor } from '../server/core/pipeline.js';
import { getSecret, setSecret } from '../server/secrets.js';
import { getDb } from '../server/db.js';
import { getSettings, updateSettings } from '../server/settings.js';
import type { Deps, ExtractedFields } from '../server/core/types.js';
import type { GmailSource } from '../server/sources/gmail.js';

process.env.SECRET_KEY = 'test-key-for-unit-tests-only-0123456789';
process.env.APP_PASSWORD = 'correct horse';

const servers: Server[] = [];
after(() => { for (const s of servers) s.close(); });
beforeEach(() => { openDb(':memory:'); freshAccounts(); resetLoginLimiter(); });

const deps = (): Deps => ({
  storage: { exists: async () => ({ exists: false, sameContent: false }), put: async (f, n) => ({ path: `${f}/${n}`, existed: false }) },
  accounting: null, ai: null, settings: getSettings(), now: () => new Date('2026-06-15T09:00:00Z'),
});
const gmail = {} as GmailSource;

async function boot(over: Partial<ApiContext> = {}) {
  const ctx: ApiContext = { getDeps: () => ({ deps: deps(), gmail }), now: () => new Date('2026-06-15T09:00:00Z'), ...over };
  const app = createApp(ctx);
  const s = await new Promise<Server>((r) => { const x = app.listen(0, '127.0.0.1', () => r(x)); });
  servers.push(s);
  const base = `http://127.0.0.1:${(s.address() as AddressInfo).port}`;
  const login = await fetch(`${base}/api/login`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: TEST_EMAIL, password: 'correct horse' }),
  });
  const cookie = (login.headers.get('set-cookie') ?? '').split(';')[0];
  const call = (method: string, path: string, body?: unknown) =>
    fetch(`${base}${path}`, {
      method, headers: { cookie, 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  return { base, call };
}

const FIELDS: ExtractedFields = {
  vendorName: 'ספק דמו', vendorTaxId: null, docType: 'tax_invoice', docNumber: '1001', issueDate: '2026-06-01',
  total: 118, vat: 18, net: 100, currency: 'ILS', allocationNumber: null, description: 'שירות', category: null,
};

function item(state: 'needs_attention' | 'awaiting_vendor' = 'needs_attention', fields: Partial<ExtractedFields> | null = null, tag = 'a') {
  createEmail({ messageId: `m-${tag}`, threadId: 't', sender: 's@x.com', subject: 's', receivedAt: '2026-06-01T00:00:00Z', mode: 'ongoing' });
  const { id } = createItem(`m-${tag}`, 'a.pdf', Buffer.from(`%PDF-1.4 fake ${tag}`));
  if (fields) setItemFields(id, { ...FIELDS, ...fields }, 'ai');
  transition(id, state, state === 'needs_attention' ? 'missing_total' : undefined);
  return id;
}

/** The FIELDS vendor, already decided as business (so a fixed item goes on to filing). */
function businessVendor() {
  const key = vendorKeyFor(FIELDS)!;
  upsertVendor(key, FIELDS.vendorName!);
  setVendorStatus(key, 'business');
  return key;
}

function recipeJson(over: Record<string, unknown> = {}) {
  return {
    schemaVersion: 1, vendorKey: 'demo-cell', displayName: 'סלולר דמו',
    match: { senders: ['billing@demo-cell.co.il'] },
    fields: { total: { kind: 'regex', pattern: 'סה"כ:\\s*([\\d.]+)', parse: 'amount' } },
    ...over,
  };
}

test('every /api route in the router answers 401 without a session', async () => {
  const router = apiRouter({ getDeps: () => { throw new Error('unused'); } });
  const routes = (router.stack as { route?: { path: string; methods: Record<string, boolean> } }[])
    .filter((l) => l.route).map((l) => l.route!);
  assert.ok(routes.length >= 25, `expected the full route list, got ${routes.length}`);
  const app: express.Express = createApp({ getDeps: () => { throw new Error('unused'); } });
  const s = await new Promise<Server>((r) => { const x = app.listen(0, '127.0.0.1', () => r(x)); });
  servers.push(s);
  const base = `http://127.0.0.1:${(s.address() as AddressInfo).port}`;
  for (const route of routes) {
    for (const method of Object.keys(route.methods)) {
      const path = `/api${route.path.replace(/:\w+/g, 'x')}`;
      const res = await fetch(`${base}${path}`, { method: method.toUpperCase(), headers: { 'content-type': 'application/json' }, body: method === 'get' ? undefined : '{}' });
      assert.equal(res.status, 401, `${method.toUpperCase()} ${path}`);
    }
  }
});

test('GET /api/settings never contains a stored secret value', async () => {
  const secrets = { gmail_refresh: 'gm-refresh-SECRET-1111', morning_secret: 'mo-secret-SECRET-2222', ai_key_openai: 'sk-SECRET-3333' } as const;
  for (const [k, v] of Object.entries(secrets)) setSecret(k as keyof typeof secrets, v);
  const { call } = await boot();
  const res = await call('GET', '/api/settings');
  assert.equal(res.status, 200);
  const text = await res.text();
  for (const v of Object.values(secrets)) assert.ok(!text.includes(v));
  const body = JSON.parse(text);
  assert.equal(body.secrets.gmail_refresh, true);
  assert.equal(body.secrets.ai_key_anthropic, false);
});

test('PUT /api/secrets/:key stores write-only, rejects unknown keys', async () => {
  const { call } = await boot();
  const res = await call('PUT', '/api/secrets/ai_key_openai', { value: 'sk-SECRET-9999' });
  assert.equal(res.status, 200);
  assert.ok(!(await res.text()).includes('sk-SECRET-9999'));
  assert.equal(((await (await call('GET', '/api/settings')).json()) as any).secrets.ai_key_openai, true);
  assert.equal((await call('PUT', '/api/secrets/not_a_key', { value: 'x' })).status, 404);
  assert.equal((await call('PUT', '/api/secrets/ai_key_openai', {})).status, 400);
});

test('invalid recipe PUT -> 400 with the RecipeError message; valid one is saved as user', async () => {
  const { call } = await boot();
  const bad = await call('PUT', '/api/vendors/demo-cell/recipe', recipeJson({ fields: { total: { kind: 'regex', pattern: '(', parse: 'amount' } } }));
  assert.equal(bad.status, 400);
  assert.match(((await bad.json()) as any).message, /invalid|recipe|pattern/i);
  const mismatch = await call('PUT', '/api/vendors/other/recipe', recipeJson());
  assert.equal(mismatch.status, 400);
  const ok = await call('PUT', '/api/vendors/demo-cell/recipe', recipeJson());
  assert.equal(ok.status, 200);
  const hist = (await (await call('GET', '/api/vendors/demo-cell/recipes')).json()) as any[];
  assert.deepEqual(hist.map((h) => h.source), ['user']);
});

test('ai-always toggles the active recipe flag', async () => {
  saveRecipe(compileRecipe(recipeJson()), 'starter');
  const { call } = await boot();
  assert.equal((await call('PUT', '/api/vendors/demo-cell/ai-always', { value: true })).status, 200);
  const hist = (await (await call('GET', '/api/vendors/demo-cell/recipes')).json()) as any[];
  assert.equal(hist[0].recipe.aiAlways, true);
  assert.equal((await call('PUT', '/api/vendors/nope/ai-always', { value: true })).status, 404);
});

test('recipe regenerate: drafts from a vendor document with the owner\'s notes, saves nothing', async () => {
  saveRecipe(compileRecipe(recipeJson()), 'user');
  const id = item('needs_attention', { total: 118, issueDate: '2026-06-01' }, 'regen');
  setItemVendor(id, 'demo-cell');
  setItemText(id, 'סלולר דמו\nתאריך: 01/06/2026\nסה"כ: 118.00');
  const prompts: string[] = [];
  const reply = {
    schemaVersion: 1, vendorKey: 'something-else', displayName: 'x', aiAlways: true,
    match: { senders: ['billing@demo-cell.co.il'] },
    fields: {
      total: { kind: 'regex', pattern: 'סה"כ:\\s*([\\d.,]+)', parse: 'amount' },
      issueDate: { kind: 'regex', pattern: 'תאריך:\\s*(\\d{2}/\\d{2}/\\d{4})', parse: 'date', dateFormat: 'DD/MM/YYYY' },
    },
  };
  const { call } = await boot({
    getAi: () => ({
      name: 'fake', supportsPdf: false, ping: async () => {},
      completeJson: async (r) => { prompts.push(r.user); r.onUsage?.({ inputTokens: 1500, outputTokens: 300 }); return reply; },
    }),
  });
  const before = (await (await call('GET', '/api/vendors/demo-cell/recipes')).json()).length;
  const res = await call('POST', '/api/vendors/demo-cell/recipe/regenerate', { itemId: id, comment: 'the total is wrong' });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.reproduces, true);
  assert.equal(body.check.ok, true);
  assert.match(body.text, /סלולר דמו/);
  assert.equal(body.recipe.vendorKey, 'demo-cell'); // ours, not the AI's
  assert.equal(body.recipe.displayName, 'סלולר דמו');
  assert.equal(body.recipe.aiAlways, undefined); // the vendor's choice, not the AI's
  assert.match(prompts[0]!, /<owner_feedback>\nthe total is wrong\n<\/owner_feedback>/);
  assert.match(prompts[0]!, /<previous_recipe>/);
  assert.deepEqual(body.usage, { calls: 1, inputTokens: 1500, outputTokens: 300, unknownCalls: 0 });
  assert.equal((await (await call('GET', `/api/items/${id}`)).json()).aiUsage.inputTokens, 1500);
  assert.equal((await (await call('GET', '/api/ai/usage')).json()).total.calls, 1);
  assert.equal((await (await call('GET', '/api/vendors/demo-cell/recipes')).json()).length, before); // nothing saved

  // Another vendor's document, unknown vendor, no AI.
  upsertVendor('other', 'אחר');
  assert.equal((await call('POST', '/api/vendors/other/recipe/regenerate', { itemId: id })).status, 404);
  assert.equal((await call('POST', '/api/vendors/nope/recipe/regenerate', { itemId: id })).status, 404);
  const off = await boot({ getAi: () => null });
  assert.equal((await off.call('POST', '/api/vendors/demo-cell/recipe/regenerate', { itemId: id })).status, 400);
});

test('recipe test: runs an unsaved recipe on a vendor document, field by field', async () => {
  saveRecipe(compileRecipe(recipeJson()), 'user');
  const id = item('needs_attention', { total: 88.99, issueDate: '2026-06-01' }, 'try');
  setItemVendor(id, 'demo-cell');
  setItemText(id, 'סלולר דמו\nתאריך: 01/06/2026\nסה"כ: 99 . 88 {');
  const { call } = await boot();
  const draft = (total: Record<string, unknown>) => ({
    schemaVersion: 1, vendorKey: 'demo-cell', displayName: 'סלולר דמו', match: { senders: ['billing@demo-cell.co.il'] },
    fields: {
      issueDate: { kind: 'regex', pattern: 'תאריך:\\s*(\\d{2}/\\d{2}/\\d{4})', parse: 'date', dateFormat: 'DD/MM/YYYY' },
      total: { kind: 'regex', pattern: 'סה"כ:\\s*(\\d+ \\. \\d+)', parse: 'amount', ...total },
    },
  });
  const before = (await (await call('GET', '/api/vendors/demo-cell/recipes')).json()).length;
  const miss = await (await call('POST', '/api/vendors/demo-cell/recipe/test', { itemId: id, recipe: draft({}) })).json();
  assert.equal(miss.check.ok, false);
  assert.deepEqual(miss.check.fields.find((f: any) => f.field === 'total'), { field: 'total', expected: 88.99, got: 99.88, required: true, ok: false });
  assert.match(miss.text, /99 \. 88/);
  const hit = await (await call('POST', '/api/vendors/demo-cell/recipe/test', { itemId: id, recipe: draft({ mirrored: true }) })).json();
  assert.equal(hit.check.ok, true);
  assert.equal((await (await call('GET', '/api/vendors/demo-cell/recipes')).json()).length, before); // nothing saved

  assert.equal((await call('POST', '/api/vendors/demo-cell/recipe/test', { itemId: id, recipe: { nope: 1 } })).status, 400);
  upsertVendor('other', 'אחר');
  assert.equal((await call('POST', '/api/vendors/other/recipe/test', { itemId: id, recipe: draft({}) })).status, 404);
});

test('items list filters by vendor', async () => {
  const a = item('needs_attention', {}, 'va');
  item('needs_attention', {}, 'vb');
  setItemVendor(a, 'demo-cell');
  const { call } = await boot();
  const body = await (await call('GET', '/api/items?vendor=demo-cell')).json();
  assert.deepEqual(body.items.map((i: { id: string }) => i.id), [a]);
});

test('manual field edit on a needs_attention item re-validates and moves it to ready', async () => {
  businessVendor();
  const id = item('needs_attention', { total: null, vat: null, net: null });
  const { call } = await boot();
  const res = await call('PUT', `/api/items/${id}/fields`, { total: 118, vat: 18, net: 100 });
  assert.equal(res.status, 200);
  const body = (await res.json()) as any;
  assert.equal(body.valid, true);
  assert.equal(body.item.state, 'ready');
  assert.equal(getItem(id)!.provenance, 'manual');
});

test('approving a VAT that does not add up lets the item through; the detail no longer sends the text', async () => {
  businessVendor();
  const id = item('needs_attention', { total: 236, vat: 50, net: 186 });
  const { call } = await boot();
  const first = (await (await call('PUT', `/api/items/${id}/fields`, { docNumber: '7' })).json()) as any;
  assert.deepEqual(first.problems, ['vat_mismatch']);
  const ok = (await (await call('PUT', `/api/items/${id}/fields`, { vatConfirmed: true })).json()) as any;
  assert.equal(ok.valid, true);
  assert.equal(ok.item.state, 'ready');
  assert.equal(getItem(id)!.fields!.vatConfirmed, true);
  const detail = (await (await call('GET', `/api/items/${id}`)).json()) as any;
  assert.equal(detail.text, undefined);
  assert.equal(typeof detail.hasText, 'boolean');
});

test('fixing an item that has no vendor yet routes it through the vendor decision, not straight to filing', async () => {
  const id = item('needs_attention', { vendorName: null, total: null, vat: null, net: null }, 'nv');
  assert.equal(getItem(id)!.vendorKey, null);
  const { call } = await boot();
  const body = (await (await call('PUT', `/api/items/${id}/fields`, { vendorName: 'ספק חדש לגמרי', total: 118, vat: 18, net: 100 })).json()) as any;
  assert.equal(body.valid, true);
  assert.equal(body.item.state, 'awaiting_vendor');
  const key = vendorKeyFor({ ...FIELDS, vendorName: 'ספק חדש לגמרי' })!;
  assert.equal(body.item.vendorKey, key);
  assert.equal(getVendor(key)!.status, 'unreviewed');
  // A ready item that never got a vendor: the edit that sets one also sends it to the vendor step.
  const r = item('needs_attention', { vendorName: null }, 'nv2');
  transition(r, 'ready');
  const b2 = (await (await call('PUT', `/api/items/${r}/fields`, { vendorName: 'ספק נוסף' })).json()) as any;
  assert.equal(b2.item.state, 'awaiting_vendor');
});

test('manual edit that is still invalid keeps the item in needs_attention and lists problems', async () => {
  const id = item('needs_attention', { total: null, vat: null, net: null });
  const { call } = await boot();
  const body = (await (await call('PUT', `/api/items/${id}/fields`, { description: 'x' })).json()) as any;
  assert.equal(body.valid, false);
  assert.deepEqual(body.problems, ['missing_total']);
  assert.equal(getItem(id)!.state, 'needs_attention');
});

test('bad bodies -> 400 with field messages; unknown ids -> 404; no stack traces', async () => {
  const id = item();
  const { call } = await boot();
  const bad = await call('PUT', `/api/items/${id}/fields`, { total: 'abc', bogus: 1 });
  assert.equal(bad.status, 400);
  const text = await bad.text();
  assert.match(text, /fields/);
  assert.doesNotMatch(text, /node_modules|\.ts:\d+|at \w+/);
  assert.equal((await call('GET', '/api/items/nope')).status, 404);
  assert.equal((await call('GET', '/api/items/nope/pdf')).status, 404);
  assert.equal((await call('PUT', '/api/items/nope/fields', {})).status, 404);
  assert.equal((await call('POST', '/api/items/nope/retry')).status, 404);
  assert.equal((await call('POST', '/api/items/nope/dismiss')).status, 404);
  assert.equal((await call('PUT', '/api/vendors/nope', { status: 'business' })).status, 404);
  assert.equal((await call('POST', '/api/missed/nope/hide')).status, 404);
  assert.equal((await call('GET', '/api/items?limit=0')).status, 400);
});

test('PDF route is served inert: nosniff, sandbox CSP framable only by us, inline generic filename', async () => {
  const id = item();
  const { base, call } = await boot();
  const pdf = await call('GET', `/api/items/${id}/pdf`);
  assert.equal(pdf.status, 200);
  assert.equal(pdf.headers.get('x-content-type-options'), 'nosniff');
  const csp = pdf.headers.get('content-security-policy') ?? '';
  assert.match(csp, /(^|;\s*)sandbox(;|$)/);
  assert.match(csp, /frame-ancestors 'self'/);
  assert.equal(pdf.headers.get('content-disposition'), 'inline; filename="document.pdf"');
  // Every response refuses third-party framing; our own UI may still frame the PDF route.
  const h = await fetch(`${base}/healthz`);
  assert.equal(h.headers.get('x-frame-options'), 'SAMEORIGIN');
  assert.match(h.headers.get('content-security-policy') ?? '', /frame-ancestors 'self'/);
});

test('items list omits text; detail has events; pdf served as application/pdf; retry and dismiss', async () => {
  const id = item();
  const { call } = await boot();
  const list = (await (await call('GET', '/api/items?state=needs_attention')).json()) as any;
  assert.equal(list.items.length, 1);
  assert.ok(!('text' in list.items[0]));
  const detail = (await (await call('GET', `/api/items/${id}`)).json()) as any;
  assert.ok(detail.events.length >= 2);
  assert.equal(detail.emailMode, 'ongoing'); // the UI hides "send" for backfill items
  const pdf = await call('GET', `/api/items/${id}/pdf`);
  assert.equal(pdf.headers.get('content-type'), 'application/pdf');
  assert.match(Buffer.from(await pdf.arrayBuffer()).toString(), /^%PDF/);
  assert.equal(((await (await call('POST', `/api/items/${id}/retry`)).json()) as any).state, 'queued');
  assert.equal((await call('POST', `/api/items/${id}/retry`)).status, 409);
  assert.equal(((await (await call('POST', `/api/items/${id}/dismiss`)).json()) as any).state, 'dismissed');
  assert.equal((await call('POST', `/api/items/${id}/dismiss`)).status, 409);
});

test('stats: filed documents per category and month for a year; other states, years and currencies stay out of amounts', async () => {
  const filed = (tag: string, fields: Partial<ExtractedFields>, state: 'stored' | 'done' = 'done') => {
    const id = item('awaiting_vendor', { docNumber: tag, ...fields }, tag);
    getDb().prepare('UPDATE items SET state = ? WHERE id = ?').run(state, id);
  };
  filed('a', { category: 'הוצאות טלפון נייד', total: 100, issueDate: '2026-01-10' });
  filed('b', { category: 'הוצאות טלפון נייד', total: 50.5, issueDate: '2026-03-02' }, 'stored');
  filed('c', { category: 'תוכנה', total: 30, issueDate: '2026-03-20' });
  filed('d', { category: null, total: 7, issueDate: '2026-12-31' });
  filed('e', { category: 'תוכנה', total: 999, currency: 'USD', issueDate: '2026-05-05' });
  filed('f', { category: 'הוצאות טלפון נייד', total: 80, issueDate: '2025-11-11' });
  item('needs_attention', { docNumber: 'g', category: 'הוצאות טלפון נייד', total: 500, issueDate: '2026-02-02' }, 'g');
  const { call } = await boot();

  const s = (await (await call('GET', '/api/stats')).json()) as any; // the clock says 2026
  assert.equal(s.year, 2026);
  assert.deepEqual(s.years, [2026, 2025]);
  assert.equal(s.count, 5);
  assert.equal(s.total, 187.5);
  assert.equal(s.otherCurrency, 1);
  assert.deepEqual(s.categories, [
    { category: 'הוצאות טלפון נייד', count: 2, total: 150.5 },
    { category: 'תוכנה', count: 2, total: 30 },
    { category: null, count: 1, total: 7 },
  ]);
  assert.equal(s.months.length, 12);
  assert.deepEqual(s.months[2].parts.sort((a: any, b: any) => a.category.localeCompare(b.category)),
    [{ category: 'הוצאות טלפון נייד', count: 1 }, { category: 'תוכנה', count: 1 }]);
  assert.deepEqual({ ...s.months[2], parts: null }, { month: 3, count: 2, total: 80.5, parts: null });
  assert.deepEqual(s.months[4], { month: 5, count: 1, total: 0, parts: [{ category: 'תוכנה', count: 1 }] });
  assert.deepEqual(s.months[5].parts, []);

  const prev = (await (await call('GET', '/api/stats?year=2025')).json()) as any;
  assert.deepEqual(prev.categories, [{ category: 'הוצאות טלפון נייד', count: 1, total: 80 }]);
  assert.equal((await call('GET', '/api/stats?year=nope')).status, 400);
});

test('summary: attention includes open ingest failures; lastTickError is sanitized', async () => {
  item('needs_attention', null, 'a');
  item('awaiting_vendor', null, 'b');
  recordIngestFailure('m-fail', 'ongoing', new Error('boom'));
  updateSettings({ lastTickError: `fetch failed https://api.example.com/x?token=abc ${'y'.repeat(800)}` });
  const { call } = await boot();
  const s = (await (await call('GET', '/api/summary')).json()) as any;
  assert.equal(s.attention, 3);
  assert.equal(s.awaitingVendor, 1);
  assert.equal(s.ingestFailures, 1);
  assert.ok(s.lastTickError.length <= 500);
  assert.doesNotMatch(s.lastTickError, /https?:|token=abc/);
  assert.match(s.lastTickError, /\[url\]/);
  const f = (await (await call('GET', '/api/ingest-failures')).json()) as any[];
  assert.equal(f[0].messageId, 'm-fail');
});

test('settings PUT updates editable fields only; invalid -> 400', async () => {
  const { call } = await boot();
  const ok = await call('PUT', '/api/settings', { gmailLabels: ['חשבוניות', ' קבלות ', 'חשבוניות'], pollMinutes: 30 });
  assert.equal(ok.status, 200);
  assert.deepEqual(getSettings().gmailLabels, ['חשבוניות', 'קבלות']); // trimmed, duplicates dropped
  assert.equal((await call('PUT', '/api/settings', { backfillDone: true })).status, 400);
  assert.equal((await call('PUT', '/api/settings', { pollMinutes: 0 })).status, 400);
  assert.equal((await call('PUT', '/api/settings', { timezone: 'Mars/Base' })).status, 400);
});

test('vendor decision runs through setVendorDecision when connected; persists (200, processed:false) when not', async () => {
  saveRecipe(compileRecipe(recipeJson({ vendorKey: 'acme', displayName: 'Acme' })), 'starter');
  const id = item('awaiting_vendor', {}, 'v');
  setItemVendor(id, 'acme');
  const { call } = await boot();
  const res = await call('PUT', '/api/vendors/acme', { status: 'ignored' });
  assert.equal(res.status, 200);
  assert.equal(getVendor('acme')!.status, 'ignored');
  assert.equal(getItem(id)!.state, 'ignored');
  const down = await boot({ getDeps: () => { throw new Error('gmail not connected') } });
  const r2 = await down.call('PUT', '/api/vendors/acme', { status: 'business', defaultCategory: 'מים - פרטי ועסקי' });
  assert.equal(r2.status, 200);
  assert.equal(((await r2.json()) as any).processed, false);
  assert.equal(getVendor('acme')!.status, 'business');
  assert.equal(getVendor('acme')!.defaultCategory, 'מים - פרטי ועסקי');
});

test('worker/run awaits the tick and returns the summary; 503 without a worker', async () => {
  let ran = 0;
  const a = await boot({ runTick: async () => { ran++; } });
  const res = await a.call('POST', '/api/worker/run');
  assert.equal(res.status, 200);
  assert.equal(ran, 1);
  assert.ok('attention' in ((await res.json()) as object));
  const b = await boot();
  assert.equal((await b.call('POST', '/api/worker/run')).status, 503);
});

test('ai/test pings; morning/detect reports docs-detected modes, not verified', async () => {
  const a = await boot({ getAi: () => ({ name: 'fake', supportsPdf: false, completeJson: async () => ({}), ping: async () => { throw new Error('down https://x.example/y'); } }) });
  const t = (await (await a.call('POST', '/api/ai/test')).json()) as any;
  assert.equal(t.ok, false);
  assert.doesNotMatch(t.error, /https?:/);
  const none = await boot({ getAi: () => null });
  assert.equal((await none.call('POST', '/api/ai/test')).status, 400);
  const m = await boot({ detectMorning: async () => ({ api_fields: false, api_file: true }) });
  const d = (await (await m.call('POST', '/api/morning/detect')).json()) as any;
  assert.deepEqual(d.modes, { api_fields: false, api_file: true });
  assert.equal(d.verified, false);
  assert.deepEqual(((await (await m.call('GET', '/api/settings')).json()) as any).morningModes, d.modes);
});

test('morning/classifications lists categories; a Morning failure is a clean 502', async () => {
  const ok = await boot({ morningClassifications: async () => [{ id: 'c1', title: 'רכב', key: null, code: null, irsCode: 1310, type: null, income: null, vat: null }] });
  const r = await ok.call('GET', '/api/morning/classifications');
  assert.equal(r.status, 200);
  assert.equal(((await r.json()) as any).classifications[0].id, 'c1');
  const bad = await boot({ morningClassifications: async () => { throw new Error('Morning credentials are not configured'); } });
  const b = await bad.call('GET', '/api/morning/classifications');
  assert.equal(b.status, 502);
  assert.equal(((await b.json()) as any).error, 'morning_unavailable');
});

const post = (c: Awaited<ReturnType<typeof boot>>, path: string, body?: unknown) => c.call('POST', path, body ?? {});

test('malformed JSON -> 400 JSON without a stack; authenticated unknown /api path -> 404 JSON', async () => {
  const { base, call } = await boot();
  const login = await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{nope' });
  assert.equal(login.status, 400);
  assert.match(login.headers.get('content-type') ?? '', /json/);
  const text = await login.text();
  assert.equal(JSON.parse(text).error, 'invalid_json');
  assert.doesNotMatch(text, /SyntaxError|node_modules|\.ts:\d+/);
  const nf = await call('GET', '/api/nope/at/all');
  assert.equal(nf.status, 404);
  assert.equal(((await nf.json()) as any).error, 'not_found');
});

test('GET /api/storage/folders lists one level; 404 for a missing folder, 502 on failure, 503 when not connected', async () => {
  const { FolderNotFoundError } = await import('../server/core/types.js');
  const asked: string[] = [];
  const withFolders = (fn: (p: string) => Promise<{ name: string; path: string }[]>) => () => {
    const d = deps();
    return { deps: { ...d, storage: { ...d.storage, listFolders: fn } }, gmail };
  };
  const { call } = await boot({ getDeps: withFolders(async (p) => { asked.push(p); return [{ name: 'קבלות', path: '/קבלות' }]; }) });
  const ok = await call('GET', `/api/storage/folders?path=${encodeURIComponent('/מסמכים')}`);
  assert.equal(ok.status, 200);
  assert.deepEqual(await ok.json(), { path: '/מסמכים', folders: [{ name: 'קבלות', path: '/קבלות' }] });
  assert.deepEqual(asked, ['/מסמכים']);
  const nf = await boot({ getDeps: withFolders(async (p) => { throw new FolderNotFoundError(p); }) });
  assert.equal((await nf.call('GET', '/api/storage/folders?path=/x')).status, 404);
  const bad = await boot({ getDeps: withFolders(async () => { throw new Error('Dropbox 500 https://x.test/secret'); }) });
  const r = await bad.call('GET', '/api/storage/folders');
  assert.equal(r.status, 502);
  assert.deepEqual(await r.json(), { error: 'storage_unavailable' });
  const off = await boot({ getDeps: () => { throw new Error('not connected'); } });
  assert.equal((await off.call('GET', '/api/storage/folders')).status, 503);
});

test('POST /api/storage/folders creates one folder; bad names 400, a file of that name 409', async () => {
  const { FolderConflictError } = await import('../server/core/types.js');
  const made: [string, string][] = [];
  const withCreate = (fn: (p: string, n: string) => Promise<{ name: string; path: string }>) => () => {
    const d = deps();
    return { deps: { ...d, storage: { ...d.storage, createFolder: fn } }, gmail };
  };
  const { call } = await boot({ getDeps: withCreate(async (p, n) => { made.push([p, n]); return { name: n, path: `${p}/${n}` }; }) });
  const ok = await call('POST', '/api/storage/folders', { parent: '/מסמכים', name: ' קבלות ' });
  assert.equal(ok.status, 201);
  assert.deepEqual(await ok.json(), { folder: { name: 'קבלות', path: '/מסמכים/קבלות' } });
  assert.deepEqual(made, [['/מסמכים', 'קבלות']]);
  for (const name of ['a/b', '..', 'x.', '', 'a:b']) {
    assert.equal((await call('POST', '/api/storage/folders', { parent: '', name })).status, 400, name);
  }
  assert.equal(made.length, 1);
  const clash = await boot({ getDeps: withCreate(async (p) => { throw new FolderConflictError(p); }) });
  assert.equal((await clash.call('POST', '/api/storage/folders', { name: 'a.pdf' })).status, 409);
  const off = await boot({ getDeps: () => { throw new Error('not connected'); } });
  assert.equal((await off.call('POST', '/api/storage/folders', { name: 'x' })).status, 503);
});

test('GET /api/gmail/labels lists labels from the live Gmail source; 503 when not connected or unsupported', async () => {
  const withLabels = { listLabels: async () => ['Invoices', 'קבלות'] } as unknown as GmailSource;
  const { call } = await boot({ getDeps: () => ({ deps: deps(), gmail: withLabels }) });
  const ok = await call('GET', '/api/gmail/labels');
  assert.equal(ok.status, 200);
  assert.deepEqual(await ok.json(), { labels: ['Invoices', 'קבלות'] });
  const off = await boot({ getDeps: () => { throw new Error('gmail not connected'); } });
  assert.equal((await off.call('GET', '/api/gmail/labels')).status, 503);
  const bare = await boot(); // a source without listLabels
  assert.equal((await bare.call('GET', '/api/gmail/labels')).status, 503);
  const failing = { listLabels: async () => { throw new Error('Gmail 401: token https://x.test/secret'); } } as unknown as GmailSource;
  const bad = await boot({ getDeps: () => ({ deps: deps(), gmail: failing }) });
  const r = await bad.call('GET', '/api/gmail/labels');
  assert.equal(r.status, 502);
  assert.deepEqual(await r.json(), { error: 'gmail_unavailable' });
});

test('retry of an item with no PDF reads its email again (also one an old retry left as unreadable_pdf)', async () => {
  createEmail({ messageId: 'm-np', threadId: 't', sender: 's@x.com', subject: 's', receivedAt: '2026-06-01T00:00:00Z', mode: 'ongoing' });
  const id = createPlaceholderItem('m-np', 'link_not_pdf');
  transition(id, 'queued');
  transition(id, 'needs_attention', 'unreadable_pdf', 'no pdf'); // what the old retry ended in
  const fetched: string[] = [];
  const mail = {
    fetchMessage: async (mid: string) => {
      fetched.push(mid);
      return { id: mid, threadId: 't', sender: 's@x.com', subject: 's', receivedAt: '2026-06-01T00:00:00Z',
        pdfs: [{ name: 'inv.pdf', data: Buffer.from('%PDF-1.4 refetched') }], html: '', text: '' };
    },
  } as unknown as GmailSource;
  const { call } = await boot({ getDeps: () => ({ deps: deps(), gmail: mail }) });
  const r = (await (await call('POST', `/api/items/${id}/retry`)).json()) as any;
  assert.deepEqual(fetched, ['m-np']);
  assert.equal(r.refetched, 1);
  assert.equal(getItem(id)!.state, 'dismissed');
  const off = await boot({ getDeps: () => { throw new Error('not connected'); } });
  createEmail({ messageId: 'm-np2', threadId: 't', sender: 's@x.com', subject: 's', receivedAt: '2026-06-01T00:00:00Z', mode: 'ongoing' });
  assert.equal((await off.call('POST', `/api/items/${createPlaceholderItem('m-np2', 'no_document')}/retry`)).status, 503);
});

test('an item whose link gave no PDF: list the email links, attach a file, or download from a picked link', async () => {
  createEmail({ messageId: 'm-gd', threadId: 't', sender: 's@x.com', subject: 's', receivedAt: '2026-06-01T00:00:00Z', mode: 'ongoing' });
  const id = createPlaceholderItem('m-gd', 'link_not_pdf', null, 'x.co.il - not a PDF');
  const mail = {
    fetchMessage: async (mid: string) => ({ id: mid, threadId: 't', sender: 's@x.com', subject: 's', receivedAt: '2026-06-01T00:00:00Z',
      pdfs: [], html: '<a href="https://x.co.il/bill-viewer/1">לצפייה בחשבונית</a> <a href="https://x.co.il/pay/2">לתשלום</a>', text: '' }),
  } as unknown as GmailSource;
  const { base, call } = await boot({ getDeps: () => ({ deps: deps(), gmail: mail }) });

  const links = (await (await call('GET', `/api/items/${id}/links`)).json()) as any;
  assert.deepEqual(links.links.map((l: any) => [l.url, l.tried]), [['https://x.co.il/bill-viewer/1', true], ['https://x.co.il/pay/2', false]]);

  // A link to an internal address is refused like an emailed one, and the item stays as it was.
  const blocked = await call('POST', `/api/items/${id}/from-link`, { url: 'http://127.0.0.1/doc.pdf' });
  assert.equal(blocked.status, 422);
  assert.equal(((await blocked.json()) as any).error, 'link_blocked');
  assert.equal((await call('POST', `/api/items/${id}/from-link`, { url: 'not a url' })).status, 400);
  assert.equal(getItem(id)!.state, 'needs_attention');

  const cookie = (await fetch(`${base}/api/login`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: TEST_EMAIL, password: 'correct horse' }),
  })).headers.get('set-cookie')!.split(';')[0];
  const attach = (itemId: string, body: Buffer) => fetch(`${base}/api/items/${itemId}/attach?name=bill.pdf`, {
    method: 'POST', headers: { cookie, 'content-type': 'application/pdf' }, body,
  });
  assert.equal((await attach(id, Buffer.from('hello'))).status, 400); // not a PDF or image
  const r = await attach(id, Buffer.from('%PDF-1.4 downloaded by hand'));
  assert.equal(r.status, 201);
  const made = (await r.json()) as any;
  assert.equal(made.duplicate, false);
  const doc = getItem(made.id)!;
  assert.equal(doc.messageId, 'm-gd');
  assert.equal(doc.attachmentName, 'bill.pdf');
  assert.equal(getItem(id)!.state, 'dismissed');
  // The placeholder is done; the new document itself has a PDF, so neither takes another one.
  assert.equal((await attach(id, Buffer.from('%PDF-1.4 again'))).status, 409);
  assert.equal((await attach(made.id, Buffer.from('%PDF-1.4 again'))).status, 409);
  assert.equal((await call('GET', `/api/items/${made.id}/links`)).status, 409);

  // "Not the document": the attached one is dismissed and the email's item waits for its document again.
  const back = await call('POST', `/api/items/${made.id}/detach`);
  assert.equal(back.status, 200);
  assert.equal(((await back.json()) as any).id, id);
  assert.equal(getItem(made.id)!.state, 'dismissed');
  assert.equal(getItem(id)!.state, 'needs_attention');
  assert.equal(getItem(id)!.reason, 'link_not_pdf');
  assert.equal((await call('POST', `/api/items/${made.id}/detach`)).status, 409);
  assert.equal((await call('POST', `/api/items/${id}/detach`)).status, 409); // never attached
  assert.equal((await attach(id, Buffer.from('%PDF-1.4 the right one'))).status, 201);
});

test('retry resets attempts and nextAttemptAt; storage_error -> ready, accounting_error -> stored', async () => {
  const a = item('needs_attention', FIELDS, 'r1');
  transition(a, 'needs_attention', 'storage_error');
  updateItem(a, { attempts: 4, nextAttemptAt: '2030-01-01T00:00:00Z' });
  const b = item('needs_attention', FIELDS, 'r2');
  transition(b, 'needs_attention', 'accounting_error');
  const { call } = await boot();
  const ra = (await (await call('POST', `/api/items/${a}/retry`)).json()) as any;
  assert.equal(ra.state, 'ready');
  assert.equal(ra.attempts, 0);
  assert.equal(ra.nextAttemptAt, null);
  assert.equal(((await (await call('POST', `/api/items/${b}/retry`)).json()) as any).state, 'stored');
});

test('invalid edit of a ready item returns it to needs_attention; empty patch and unknown category -> 400', async () => {
  businessVendor();
  const id = item('needs_attention', FIELDS, 'e1');
  transition(id, 'ready');
  const { call } = await boot();
  assert.equal((await call('PUT', `/api/items/${id}/fields`, {})).status, 400);
  assert.equal(getItem(id)!.provenance, 'ai');
  assert.equal((await call('PUT', `/api/items/${id}/fields`, { category: 'no such category' })).status, 400);
  const body = (await (await call('PUT', `/api/items/${id}/fields`, { total: null })).json()) as any;
  assert.equal(body.valid, false);
  assert.equal(body.item.state, 'needs_attention');
  assert.equal(body.item.reason, 'missing_total');
  const ok = await call('PUT', `/api/items/${id}/fields`, { total: 118, category: getSettings().categories[0].name });
  assert.equal(((await ok.json()) as any).item.state, 'ready');
});

test('editing an ignored / dismissed item -> 409', async () => {
  const { call } = await boot();
  for (const [i, st] of (['ignored', 'dismissed'] as const).entries()) {
    const id = item('needs_attention', FIELDS, `x${i}`);
    transition(id, st);
    assert.equal((await call('PUT', `/api/items/${id}/fields`, { description: 'x' })).status, 409, st);
  }
});

test('a filed / sent item can be fixed: fields saved, state and filing untouched, noted in history', async () => {
  const { call } = await boot();
  for (const [i, st] of (['done', 'stored'] as const).entries()) {
    const id = item('needs_attention', FIELDS, `f${i}`);
    transition(id, st);
    updateItem(id, { storagePath: `/x/f${i}.pdf`, accountingRef: st === 'done' ? `draft:d${i}` : null });
    const res = await call('PUT', `/api/items/${id}/fields`, { docNumber: `77${i}`, total: null });
    assert.equal(res.status, 200, st);
    const body = (await res.json()) as any;
    assert.equal(body.item.state, st); // an invalid fix does not send it back to needs_attention
    assert.equal(body.valid, false);
    assert.deepEqual(body.problems, ['missing_total']);
    const after = getItem(id)!;
    assert.equal(after.fields!.docNumber, `77${i}`);
    assert.equal(after.provenance, 'manual');
    assert.equal(after.storagePath, `/x/f${i}.pdf`);
    const notes = getDb().prepare('SELECT note FROM item_events WHERE item_id = ?').pluck().all(id) as string[];
    assert.ok(notes.some((n) => n?.startsWith('manual_fix_after_processing:docNumber,total')), st);
  }
});

test('fixing a filed item into a copy of another document -> 409, nothing dismissed', async () => {
  const key = businessVendor();
  const a = item('needs_attention', FIELDS, 'd1');
  const b = item('needs_attention', { ...FIELDS, docNumber: '2002' }, 'd2');
  for (const id of [a, b]) { setItemVendor(id, key); transition(id, 'done'); }
  const { call } = await boot();
  const res = await call('PUT', `/api/items/${b}/fields`, { docNumber: '1001' });
  assert.equal(res.status, 409);
  assert.equal(((await res.json()) as any).error, 'item_fix_duplicate');
  assert.equal(getItem(b)!.state, 'done');
  assert.equal(getItem(b)!.fields!.docNumber, '2002');
});

test('worthALook counts recent recipe_failed items only; ?worth=1 lists them', async () => {
  const recent = item('needs_attention', FIELDS, 'w1');
  const old = item('needs_attention', FIELDS, 'w2');
  updateItem(recent, { recipeFailed: true });
  updateItem(old, { recipeFailed: true });
  getDb().prepare('UPDATE items SET updated_at = ? WHERE id = ?').run('2026-05-01T00:00:00Z', old);
  const { call } = await boot();
  assert.equal(((await (await call('GET', '/api/summary')).json()) as any).worthALook, 1);
  const list = (await (await call('GET', '/api/items?worth=1')).json()) as any;
  assert.deepEqual(list.items.map((i: any) => i.id), [recent]);
});

test('limit > 200 -> 400; q treats % and _ literally', async () => {
  item('needs_attention', { description: '100% off_sale' }, 'q1');
  item('needs_attention', { description: 'plain' }, 'q2');
  const { call } = await boot();
  assert.equal((await call('GET', '/api/items?limit=201')).status, 400);
  const hit = (await (await call('GET', `/api/items?q=${encodeURIComponent('100% off_')}`)).json()) as any;
  assert.equal(hit.items.length, 1);
  const none = (await (await call('GET', `/api/items?q=${encodeURIComponent('%')}`)).json()) as any;
  assert.equal(none.items.length, 1); // only the item whose text contains a literal %
});

test('lastTickError redacts a stored secret value (summary and settings)', async () => {
  setSecret('ai_key_openai', 'sk-REDACTME-12345678');
  updateSettings({ lastTickError: 'auth failed for key sk-REDACTME-12345678' });
  const { call } = await boot();
  for (const path of ['/api/summary', '/api/settings']) {
    const text = await (await call('GET', path)).text();
    assert.ok(!text.includes('sk-REDACTME-12345678'), path);
    assert.match(text, /\[redacted\]/);
  }
});

test('worker/run: 200 with summary and 503 without a worker', async () => {
  let ran = 0;
  const a = await boot({ runTick: async () => { ran++; } });
  assert.equal((await post(a, '/api/worker/run')).status, 200);
  assert.equal(ran, 1);
  assert.equal((await post(await boot(), '/api/worker/run')).status, 503);
});

test('backfill start/list/approve/skip/finish with fakes', async () => {
  const started: string[] = [];
  const g = { listCandidateMessages: async (o: { after: string }) => { started.push(o.after); return []; } } as unknown as GmailSource;
  const c = await boot({ getDeps: () => ({ deps: deps(), gmail: g }) });
  const s = await post(c, '/api/backfill/start');
  assert.equal(s.status, 202);
  assert.deepEqual(await s.json(), { started: true });
  await backfillJobDone();
  assert.equal(started.length, 1);
  assert.deepEqual(getSettings().backfillResult, { emails: 0, items: 0, failed: 0 });
  createEmail({ messageId: 'bf', threadId: 't', sender: 's', subject: 's', receivedAt: '2026-06-01T00:00:00Z', mode: 'backfill' });
  const mk = (n: string) => { const { id } = createItem('bf', 'a.pdf', Buffer.from(`%PDF bf ${n}`)); transition(id, 'awaiting_backfill_approval'); return id; };
  const [x, y, z] = [mk('1'), mk('2'), mk('3')];
  const list = (await (await c.call('GET', '/api/backfill')).json()) as any;
  assert.equal(list.rows.length, 3);
  assert.equal(list.running, false);
  assert.ok(list.startedAt);
  assert.equal(list.error, null);
  assert.equal(((await (await post(c, '/api/backfill/skip', { ids: [x] })).json()) as any).skipped, 1);
  assert.equal(getItem(x)!.state, 'dismissed');
  assert.equal((await post(c, '/api/backfill/approve', { ids: [y] })).status, 200);
  assert.notEqual(getItem(y)!.state, 'awaiting_backfill_approval');
  assert.equal((await post(c, '/api/backfill/approve', { ids: 'bad' })).status, 400);
  const fin = (await (await post(c, '/api/backfill/finish')).json()) as any;
  assert.equal(fin.dismissed, 1);
  assert.equal(getItem(z)!.state, 'dismissed');
  assert.equal(getSettings().backfillDone, true);
});

test('backfill start runs in the background: 202 at once, 409 while running (start and finish), result recorded', async () => {
  let release!: () => void;
  const gate = new Promise<void>((r) => { release = r; });
  const g = { listCandidateMessages: async () => { await gate; return []; } } as unknown as GmailSource;
  const c = await boot({ getDeps: () => ({ deps: deps(), gmail: g }) });
  const first = await post(c, '/api/backfill/start');
  assert.equal(first.status, 202);
  const status = (await (await c.call('GET', '/api/backfill')).json()) as any;
  assert.equal(status.running, true);
  assert.ok(getSettings().backfillStartedAt);
  const second = await post(c, '/api/backfill/start');
  assert.equal(second.status, 409);
  assert.deepEqual(await second.json(), { error: 'backfill_running' });
  assert.equal((await post(c, '/api/backfill/finish')).status, 409);
  release();
  await backfillJobDone();
  const after = (await (await c.call('GET', '/api/backfill')).json()) as any;
  assert.equal(after.running, false);
  assert.ok(after.finishedAt);
  assert.deepEqual(after.result, { emails: 0, items: 0, failed: 0 });
});

test('backfill start failure is recorded sanitized; a new start clears it', async () => {
  setSecret('ai_key_openai', 'sk-supersecretvalue123');
  const g = { listCandidateMessages: async () => { throw new Error('Gmail 500 at https://x.test/q key sk-supersecretvalue123'); } } as unknown as GmailSource;
  const c = await boot({ getDeps: () => ({ deps: deps(), gmail: g }) });
  assert.equal((await post(c, '/api/backfill/start')).status, 202);
  await backfillJobDone();
  const st = (await (await c.call('GET', '/api/backfill')).json()) as any;
  assert.equal(st.running, false);
  assert.match(st.error, /Gmail 500/);
  assert.doesNotMatch(st.error, /https?:|supersecret/);
  assert.equal(getSettings().backfillResult, null);
  const ok = { listCandidateMessages: async () => [] } as unknown as GmailSource;
  const c2 = await boot({ getDeps: () => ({ deps: deps(), gmail: ok }) });
  assert.equal((await post(c2, '/api/backfill/start')).status, 202);
  await backfillJobDone();
  assert.equal(((await (await c2.call('GET', '/api/backfill')).json()) as any).error, null);
});

test('reset-data: unlabels marked emails, deletes items and emails, reopens the first import; keeps vendors', async () => {
  const vendor = businessVendor();
  const a = item('needs_attention', FIELDS, 'ra');
  item('needs_attention', null, 'rb');
  transition(a, 'done');
  getDb().prepare(`UPDATE emails SET gmail_marked = 1 WHERE message_id = 'm-ra'`).run();
  recordIngestFailure('m-x', 'backfill', new Error('boom'));
  updateSettings({ backfillDone: true, backfillStartedAt: '2026-06-01T00:00:00Z', backfillResult: { emails: 2, items: 2, failed: 0 } });
  const unlabelled: string[][] = [];
  const g = { unmarkHandled: async (ids: string[]) => { unlabelled.push(ids); } } as unknown as GmailSource;
  const c = await boot({ getDeps: () => ({ deps: deps(), gmail: g }) });

  assert.equal((await post(c, '/api/reset-data', {})).status, 400); // must say so explicitly
  assert.equal(getDb().prepare('SELECT COUNT(*) FROM items').pluck().get(), 2);

  const r = await post(c, '/api/reset-data', { confirm: 'reset' });
  assert.equal(r.status, 200);
  assert.deepEqual(await r.json(), { items: 2, emails: 2, unlabelled: 1 });
  assert.deepEqual(unlabelled, [['m-ra']]);
  for (const tbl of ['items', 'emails', 'item_events', 'ingest_failures', 'missed']) {
    assert.equal(getDb().prepare(`SELECT COUNT(*) FROM ${tbl}`).pluck().get(), 0, tbl);
  }
  const s = getSettings();
  assert.equal(s.backfillDone, false);
  assert.equal(s.backfillStartedAt, null);
  assert.equal(s.backfillResult, null);
  assert.ok(getVendor(vendor));
});

test('backfill rerun: needs confirm, wipes documents and emails, starts the import again even after it finished', async () => {
  const a = item('needs_attention', FIELDS, 'rr');
  transition(a, 'done');
  getDb().prepare(`UPDATE emails SET gmail_marked = 1 WHERE message_id = 'm-rr'`).run();
  updateSettings({ backfillDone: true, backfillStartedAt: '2026-06-01T00:00:00Z' });
  const unlabelled: string[][] = [];
  let runs = 0;
  let release!: () => void;
  const gate = new Promise<void>((res) => { release = res; });
  const g = {
    unmarkHandled: async (ids: string[]) => { unlabelled.push(ids); },
    listCandidateMessages: async () => { runs++; await gate; return []; },
  } as unknown as GmailSource;
  const c = await boot({ getDeps: () => ({ deps: deps(), gmail: g }) });
  assert.equal((await post(c, '/api/backfill/rerun', {})).status, 400);
  assert.equal(getDb().prepare('SELECT COUNT(*) FROM items').pluck().get(), 1);
  const r = await post(c, '/api/backfill/rerun', { confirm: 'rerun' });
  assert.equal(r.status, 202);
  assert.deepEqual(await r.json(), { started: true, cleared: { items: 1, emails: 1, unlabelled: 1 } });
  assert.equal((await post(c, '/api/backfill/rerun', { confirm: 'rerun' })).status, 409);
  release();
  await backfillJobDone();
  assert.equal(runs, 1);
  assert.deepEqual(unlabelled, [['m-rr']]);
  assert.equal(getDb().prepare('SELECT COUNT(*) FROM items').pluck().get(), 0);
  const s = getSettings();
  assert.equal(s.backfillDone, false);
  assert.ok(s.backfillStartedAt && s.backfillStartedAt !== '2026-06-01T00:00:00Z');
  assert.deepEqual(s.backfillResult, { emails: 0, items: 0, failed: 0 });
});

test('gmail suggestions: filter and own tax id candidates from what was read', async () => {
  const c = await boot();
  const body = (await (await c.call('GET', '/api/gmail/suggestions')).json()) as any;
  assert.deepEqual(body.ownTaxIds, []);
  assert.equal(body.filter.query, '');
  assert.equal((await c.call('PUT', '/api/settings', { ownTaxIds: ['abc'] })).status, 400);
  assert.equal((await c.call('PUT', '/api/settings', { ownTaxIds: ['512345678'] })).status, 200);
  assert.deepEqual(getSettings().ownTaxIds, ['512345678']);
});

test('reset-data: a Gmail failure deletes nothing', async () => {
  const a = item('needs_attention', FIELDS, 'rf');
  transition(a, 'done');
  getDb().prepare(`UPDATE emails SET gmail_marked = 1 WHERE message_id = 'm-rf'`).run();
  const g = { unmarkHandled: async () => { throw new Error('Gmail 500'); } } as unknown as GmailSource;
  const c = await boot({ getDeps: () => ({ deps: deps(), gmail: g }) });
  const r = await post(c, '/api/reset-data', { confirm: 'reset' });
  assert.equal(r.status, 502);
  assert.deepEqual(await r.json(), { error: 'gmail_unavailable' });
  assert.equal(getDb().prepare('SELECT COUNT(*) FROM items').pluck().get(), 1);
});

test('valid manual edit of a backfill item waits for approval; invalid edit of an awaiting item -> needs_attention', async () => {
  businessVendor();
  const id = item('needs_attention', { total: null, vat: null, net: null }, 'bfe');
  getDb().prepare(`UPDATE emails SET mode = 'backfill' WHERE message_id = 'm-bfe'`).run();
  const { call } = await boot();
  const body = (await (await call('PUT', `/api/items/${id}/fields`, { total: 118, vat: 18, net: 100 })).json()) as any;
  assert.equal(body.valid, true);
  assert.equal(body.item.state, 'awaiting_backfill_approval');
  const bad = (await (await call('PUT', `/api/items/${id}/fields`, { total: null })).json()) as any;
  assert.equal(bad.valid, false);
  assert.equal(bad.item.state, 'needs_attention');
});

test('missed: list, queue (ingests, marks queued), hide', async () => {
  const ins = getDb().prepare(`INSERT INTO missed (message_id, sender, subject, received_at, found_at, status) VALUES (?, 's@x.com', 'קבלה 1', '2026-06-01T00:00:00Z', '2026-06-02T00:00:00Z', 'open')`);
  ins.run('mq'); ins.run('mh');
  const g = {
    fetchMessage: async (id: string) => ({ id, threadId: 't', sender: 's@x.com', subject: 's', receivedAt: '2026-06-01T00:00:00Z', pdfs: [{ name: 'a.pdf', data: Buffer.from('%PDF-1 missed') }], html: '', text: '' }),
    markHandled: async () => {},
  } as unknown as GmailSource;
  const c = await boot({ getDeps: () => ({ deps: deps(), gmail: g }) });
  assert.equal(((await (await c.call('GET', '/api/missed')).json()) as any[]).length, 2);
  // read it first: attachments listed, the body and the PDF served sandboxed
  const p = (await (await c.call('GET', '/api/missed/mq/preview')).json()) as any;
  assert.deepEqual(p.attachments.map((a: any) => [a.index, a.kind, a.name]), [[0, 'pdf', 'a.pdf']]);
  const body = await c.call('GET', '/api/missed/mq/body');
  assert.equal(body.status, 200);
  assert.match(body.headers.get('content-type') ?? '', /^text\/html/);
  assert.match(body.headers.get('content-security-policy') ?? '', /^sandbox /);
  const pdf = await c.call('GET', '/api/missed/mq/attachments/0');
  assert.equal(pdf.headers.get('content-type'), 'application/pdf');
  assert.match(pdf.headers.get('content-security-policy') ?? '', /^sandbox;/);
  assert.equal((await c.call('GET', '/api/missed/mq/attachments/5')).status, 404);
  assert.equal((await c.call('GET', '/api/missed/nope/preview')).status, 404);
  assert.equal((await post(c, '/api/missed/mq/queue')).status, 200);
  assert.equal(getDb().prepare("SELECT status FROM missed WHERE message_id = 'mq'").pluck().get(), 'queued');
  assert.equal((await post(c, '/api/missed/mh/hide')).status, 200);
  assert.equal(getDb().prepare("SELECT status FROM missed WHERE message_id = 'mh'").pluck().get(), 'hidden');
});

test('after backfill finished: start -> 409 backfill_done; late backfill items count in attention and stay approvable', async () => {
  const g = { listCandidateMessages: async () => [] } as unknown as GmailSource;
  const c = await boot({ getDeps: () => ({ deps: deps(), gmail: g }) });
  updateSettings({ backfillDone: true });
  const r = await post(c, '/api/backfill/start');
  assert.equal(r.status, 409);
  assert.deepEqual(await r.json(), { error: 'backfill_done' });
  // A backfill email whose fetch failed is retried after Finish and lands in the approval gate.
  createEmail({ messageId: 'late', threadId: 't', sender: 's', subject: 's', receivedAt: '2026-03-01T00:00:00Z', mode: 'backfill' });
  const { id } = createItem('late', 'a.pdf', Buffer.from('%PDF-1 late'));
  transition(id, 'awaiting_backfill_approval');
  const sum = (await (await c.call('GET', '/api/summary')).json()) as any;
  assert.equal(sum.awaitingBackfillApproval, 1);
  assert.equal(sum.attention, 1);
  const list = (await (await c.call('GET', '/api/backfill')).json()) as any;
  assert.deepEqual(list.rows.map((x: any) => x.id), [id]);
  assert.equal(((await (await post(c, '/api/backfill/skip', { ids: [id] })).json()) as any).skipped, 1);
});

test('before Finish, awaiting approval items are the backfill list, not attention', async () => {
  const c = await boot();
  createEmail({ messageId: 'bf1', threadId: 't', sender: 's', subject: 's', receivedAt: '2026-03-01T00:00:00Z', mode: 'backfill' });
  transition(createItem('bf1', 'a.pdf', Buffer.from('%PDF-1 bf1')).id, 'awaiting_backfill_approval');
  const sum = (await (await c.call('GET', '/api/summary')).json()) as any;
  assert.equal(sum.attention, 0);
  assert.equal(sum.awaitingBackfillApproval, 0);
});

test('an interrupted backfill cannot be finished until it is restarted (409 backfill_interrupted)', async () => {
  const g = { listCandidateMessages: async () => [] } as unknown as GmailSource;
  const c = await boot({ getDeps: () => ({ deps: deps(), gmail: g }) });
  updateSettings({ backfillStartedAt: '2026-06-15T08:00:00Z', backfillError: 'interrupted' });
  const r = await post(c, '/api/backfill/finish');
  assert.equal(r.status, 409);
  assert.deepEqual(await r.json(), { error: 'backfill_interrupted' });
  assert.equal(getSettings().backfillDone, false);
  assert.equal((await post(c, '/api/backfill/start')).status, 202);
  await backfillJobDone();
  assert.equal((await post(c, '/api/backfill/finish')).status, 200);
});

test('a throw while recording the backfill outcome never becomes an unhandled rejection', async () => {
  const seen: unknown[] = [];
  const onRej = (e: unknown) => { seen.push(e); };
  process.on('unhandledRejection', onRej);
  try {
    const nasty = { toString() { throw new Error('cannot stringify'); } };
    const g = { listCandidateMessages: async () => { throw nasty; } } as unknown as GmailSource;
    const c = await boot({ getDeps: () => ({ deps: deps(), gmail: g }) });
    assert.equal((await post(c, '/api/backfill/start')).status, 202);
    await backfillJobDone();
    await new Promise((r) => setTimeout(r, 20));
    assert.deepEqual(seen, []);
    assert.equal(((await (await c.call('GET', '/api/backfill')).json()) as any).running, false);
  } finally {
    process.off('unhandledRejection', onRej);
  }
});

test('PUT /api/settings storageProvider: one cloud at a time, switching deletes the other cloud\'s token', async () => {
  const { call } = await boot();
  setSecret('dropbox_refresh', 'DRT');
  assert.equal(getSettings().storageProvider, 'dropbox');
  assert.equal((await call('PUT', '/api/settings', { storageProvider: 'onedrive' })).status, 400);
  const r = await call('PUT', '/api/settings', { storageProvider: 'gdrive' });
  assert.equal(r.status, 200);
  const body = await r.json();
  assert.equal(body.settings.storageProvider, 'gdrive');
  assert.equal(body.secrets.dropbox_refresh, false);
  assert.equal(getSecret('dropbox_refresh'), null);
  // Choosing the same cloud again keeps its token.
  setSecret('gdrive_refresh', 'GRT');
  assert.equal((await call('PUT', '/api/settings', { storageProvider: 'gdrive' })).status, 200);
  assert.equal(getSecret('gdrive_refresh'), 'GRT');
  // And back: Drive is disconnected.
  await call('PUT', '/api/settings', { storageProvider: 'dropbox' });
  assert.equal(getSecret('gdrive_refresh'), null);
  assert.equal(getSettings().storageProvider, 'dropbox');
});

test('saving a recipe re-reads the vendor\'s waiting documents with it', async () => {
  upsertVendor('demo-cell', 'סלולר דמו');
  setVendorStatus('demo-cell', 'business');
  updateSettings({ categories: [{ name: 'תקשורת', sendToAccounting: true }] });
  const id = item('needs_attention', { total: null, category: 'תקשורת' }, 'reapply');
  setItemVendor(id, 'demo-cell');
  setItemText(id, 'סלולר דמו\nתאריך: 01/06/2026\nסה"כ: 118.00');
  const { call } = await boot();
  const res = await call('PUT', '/api/vendors/demo-cell/recipe', recipeJson({
    fields: {
      vendorName: { kind: 'const', value: 'סלולר דמו' },
      docType: { kind: 'const', value: 'tax_invoice' },
      docNumber: { kind: 'const', value: '77' },
      currency: { kind: 'const', value: 'ILS' },
      total: { kind: 'regex', pattern: 'סה"כ:\\s*([\\d.]+)', parse: 'amount' },
      issueDate: { kind: 'regex', pattern: 'תאריך:\\s*(\\d{2}/\\d{2}/\\d{4})', parse: 'date', dateFormat: 'DD/MM/YYYY' },
    },
    match: { textMarkers: ['סלולר דמו'] },
  }));
  assert.equal(res.status, 200);
  assert.deepEqual((await res.json()).reapplied, { checked: 1, updated: 1 });
  const after = getItem(id)!;
  assert.equal(after.fields?.total, 118);
  assert.equal(after.fields?.category, 'תקשורת');
  assert.equal(after.state, 'ready');
});

test('keep-receipt files a receipt that was set aside for its invoice; other items -> 409', async () => {
  const key = businessVendor();
  const id = item('needs_attention', { docType: 'receipt' }, 'keep');
  setItemVendor(id, key);
  transition(id, 'ignored', undefined, 'receipt_of_invoice:inv-1');
  const other = item('needs_attention', null, 'other');
  const { call } = await boot();
  const res = await call('POST', `/api/items/${id}/keep-receipt`);
  assert.equal(res.status, 200);
  assert.equal((await res.json()).state, 'ready');
  assert.equal((await call('POST', `/api/items/${other}/keep-receipt`)).status, 409);
});

test('restore brings a dismissed or ignored document back; a filed one can be dismissed and restored', async () => {
  const key = businessVendor();
  const fresh = item('needs_attention', {}, 'r1');
  setItemVendor(fresh, key);
  transition(fresh, 'dismissed', undefined, 'manual_dismiss');
  const filed = item('needs_attention', { docNumber: '2002' }, 'r2');
  setItemVendor(filed, key);
  updateItem(filed, { storagePath: '/x/a.pdf', accountingRef: 'ref-1' });
  transition(filed, 'done');
  const live = item('needs_attention', null, 'r3');
  const { call } = await boot();

  const back = await call('POST', `/api/items/${fresh}/restore`);
  assert.equal(back.status, 200);
  assert.equal((await back.json()).state, 'ready');
  assert.equal((await call('POST', `/api/items/${live}/restore`)).status, 409); // not dismissed or ignored

  assert.equal((await (await call('POST', `/api/items/${filed}/dismiss`)).json()).state, 'dismissed'); // approved, then changed mind
  assert.equal((await (await call('POST', `/api/items/${filed}/restore`)).json()).state, 'done'); // already sent: stays sent

  setVendorStatus(key, 'ignored');
  transition(fresh, 'ignored', undefined, 'vendor_ignored');
  const blocked = await call('POST', `/api/items/${fresh}/restore`);
  assert.equal(blocked.status, 409);
  assert.equal((await blocked.json()).error, 'item_vendor_ignored');
});

test('restore refuses a dismissed duplicate while the original is live', async () => {
  const key = businessVendor();
  const a = item('needs_attention', {}, 'd1');
  const b = item('needs_attention', {}, 'd2'); // same vendor and number: dismissed as a duplicate
  setItemVendor(a, key); setItemVendor(b, key);
  const dup = [a, b].find((id) => getItem(id)!.state === 'dismissed')!;
  assert.ok(dup);
  const { call } = await boot();
  const res = await call('POST', `/api/items/${dup}/restore`);
  assert.equal(res.status, 409);
  assert.equal((await res.json()).error, 'item_duplicate');
});

test('items list: sorts by a column (empty values last) and filters by category, year and filed', async () => {
  const mk = (tag: string, f: Partial<ExtractedFields>, state: 'done' | 'needs_attention' = 'done') => {
    const id = item('needs_attention', { docNumber: tag, ...f }, tag);
    if (state === 'done') getDb().prepare("UPDATE items SET state = 'done' WHERE id = ?").run(id);
    return id;
  };
  const a = mk('s1', { total: 50, category: 'משרד', issueDate: '2026-02-01' });
  const b = mk('s2', { total: 300, category: 'רכב', issueDate: '2026-03-01' });
  const c = mk('s3', { total: null, category: null, issueDate: '2025-05-01' });
  const d = mk('s4', { total: 10, category: 'משרד', issueDate: '2026-04-01' }, 'needs_attention');
  const { call } = await boot();
  const ids = async (qs: string) => ((await (await call('GET', `/api/items?${qs}`)).json()) as any).items.map((i: any) => i.id);
  assert.deepEqual(await ids('sort=total&dir=desc'), [b, a, d, c]);
  assert.deepEqual(await ids('sort=total&dir=asc'), [d, a, b, c]);
  assert.deepEqual(await ids('sort=date&dir=asc'), [c, a, b, d]);
  assert.deepEqual((await ids('category=%D7%9E%D7%A9%D7%A8%D7%93&sort=date&dir=asc')), [a, d]);
  assert.deepEqual(await ids('category=%D7%9E%D7%A9%D7%A8%D7%93&filed=1'), [a]);
  assert.deepEqual(await ids('category=-'), [c]);
  assert.deepEqual((await ids('year=2026&sort=date&dir=asc')), [a, b, d]);
  assert.equal((await call('GET', '/api/items?sort=bogus')).status, 400);
});

// ---------- removing a document that should not have been collected ----------

test('remove: the file is deleted from the cloud, the Morning draft taken back, the document dismissed', async () => {
  const removed: string[] = [];
  const taken: string[] = [];
  const d = deps();
  d.storage = { ...d.storage, remove: async (p: string) => { removed.push(p); return 'removed' as const; } };
  d.accounting = {
    send: async () => ({ ref: 'x', mode: 'api_file' as const }),
    remove: async (s) => { taken.push(s.ref); return { outcome: 'removed' as const }; },
  };
  const { call } = await boot({ getDeps: () => ({ deps: d, gmail }) });
  const key = businessVendor();
  const id = item('needs_attention', { category: 'תוכנה' });
  setItemVendor(id, key);
  updateItem(id, { storagePath: '/Inv/2026/a.pdf', accountingRef: 'expenses/k/a.pdf', accountingMode: 'api_file' });
  transition(id, 'done');
  const r = await call('POST', `/api/items/${id}/remove`, { ignoreVendor: true });
  assert.equal(r.status, 200);
  const body = await r.json() as any;
  assert.equal(body.storage, 'removed');
  assert.equal(body.morning, 'removed');
  assert.deepEqual(removed, ['/Inv/2026/a.pdf']);
  assert.deepEqual(taken, ['expenses/k/a.pdf']);
  const it = getItem(id)!;
  assert.equal(it.state, 'dismissed');
  assert.equal(it.storagePath, null);
  assert.equal(it.accountingRef, null);
  assert.equal(getVendor(key)?.status, 'ignored');
});

test('remove: what Morning cannot take back is reported and kept on the document', async () => {
  const d = deps();
  d.storage = { ...d.storage, remove: async () => 'not_found' as const };
  d.accounting = {
    send: async () => ({ ref: 'x', mode: 'api_file' as const }),
    remove: async () => ({ outcome: 'manual' as const, reason: 'delete_not_supported' }),
  };
  const { call } = await boot({ getDeps: () => ({ deps: d, gmail }) });
  const id = item('needs_attention', { category: 'תוכנה' });
  updateItem(id, { storagePath: '/Inv/a.pdf', accountingRef: 'expenses/k/a.pdf', accountingMode: 'api_file' });
  transition(id, 'done');
  const body = await (await call('POST', `/api/items/${id}/remove`, {})).json() as any;
  assert.equal(body.storage, 'not_found');
  assert.equal(body.morning, 'manual');
  assert.equal(body.morningReason, 'delete_not_supported');
  assert.equal(getItem(id)!.accountingRef, 'expenses/k/a.pdf');
  assert.equal(getItem(id)!.state, 'dismissed');
});

test('items carry the email they came from, with a Gmail link; notifications list and mark read', async () => {
  const { call } = await boot();
  createEmail({ messageId: '19c854555917d073', threadId: 't', sender: 'sender@invoice-one.com', subject: 'אקו"ם - חשבונית', receivedAt: '2026-02-22T00:00:00Z', mode: 'ongoing' });
  const { id } = createItem('19c854555917d073', null, Buffer.from('%PDF-1.4 e'));
  const list = await (await call('GET', '/api/items')).json() as any;
  const row = list.items.find((i: any) => i.id === id);
  assert.equal(row.email.sender, 'sender@invoice-one.com');
  assert.equal(row.email.gmailUrl, 'https://mail.google.com/mail/u/0/#all/19c854555917d073');
  assert.equal(((await (await call('GET', `/api/items/${id}`)).json()) as any).email.subject, 'אקו"ם - חשבונית');

  getDb().prepare(`INSERT INTO notifications (at, kind, item_id, data_json) VALUES (?, 'processed', ?, ?)`)
    .run('2026-06-15T09:00:00Z', id, JSON.stringify({ vendor: 'אקו"ם', sent: true }));
  const n = await (await call('GET', '/api/notifications')).json() as any;
  assert.equal(n.unread, 1);
  assert.equal(n.notifications[0].data.vendor, 'אקו"ם');
  assert.equal(((await (await call('GET', '/api/summary')).json()) as any).notificationsUnread, 1);
  assert.equal(((await (await call('POST', '/api/notifications/read', {})).json()) as any).unread, 0);
});

test('push: key, subscribe (push services only), unsubscribe; the VAPID key cannot be written from outside', async () => {
  const { call } = await boot();
  const { publicKey } = await (await call('GET', '/api/push/key')).json() as { publicKey: string };
  assert.equal(Buffer.from(publicKey, 'base64url').length, 65);
  const keys = { p256dh: 'B'.repeat(87), auth: 'a'.repeat(22) };
  assert.equal((await call('POST', '/api/push/subscribe', { endpoint: 'https://evil.example/x', keys })).status, 400);
  assert.equal((await call('POST', '/api/push/subscribe', { endpoint: 'https://fcm.googleapis.com/fcm/send/x', keys, expirationTime: null })).status, 200);
  assert.equal(getDb().prepare('SELECT COUNT(*) FROM push_subscriptions').pluck().get(), 1);
  assert.equal((await call('POST', '/api/push/unsubscribe', { endpoint: 'https://fcm.googleapis.com/fcm/send/x' })).status, 200);
  assert.equal(getDb().prepare('SELECT COUNT(*) FROM push_subscriptions').pluck().get(), 0);
  assert.equal((await call('PUT', '/api/secrets/push_vapid', { value: 'x' })).status, 404);
});
