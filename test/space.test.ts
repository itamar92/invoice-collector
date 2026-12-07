import { test, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { freshAccounts, TEST_EMAIL } from './helpers.js';
import { openDb, getDb } from '../server/db.js';
import { createApp } from '../server/app.js';
import type { ApiContext } from '../server/routes.js';
import { resetLoginLimiter } from '../server/auth.js';
import { createEmail, createItem, getItem, listItems, setItemSpace } from '../server/core/items.js';
import { buildFolder } from '../server/core/naming.js';
import { changeItemSpace, processItem } from '../server/core/pipeline.js';
import type { Recipe } from '../server/core/recipe.js';
import { getVendor, saveRecipe, setVendorCategory, setVendorStatus, type VendorStatus } from '../server/core/recipeStore.js';
import { listCatchup } from '../server/core/catchup.js';
import type { AccountingDestination, Deps, ExtractedFields, StorageDestination } from '../server/core/types.js';
import type { AiProvider, AiRequest } from '../server/ai/provider.js';
import { EXTRACT_SYSTEM } from '../server/ai/prompts.js';
import { IL_DEFAULTS, IL_PRIVATE_CATEGORIES } from '../server/defaults/il.js';
import { categoriesFor, getSettings, updateSettings, withPrivateCategories, type Settings } from '../server/settings.js';
import { stats } from '../server/stats.js';
import type { GmailSource } from '../server/sources/gmail.js';

process.env.SECRET_KEY = 'test-key-for-unit-tests-only-0123456789';
process.env.APP_PASSWORD = 'correct horse';

const NOW = new Date('2026-06-15T09:00:00Z');
const PRIVATE_CAT = IL_PRIVATE_CATEGORIES[0];
/** The private side on, with its own folder and the starter private categories. */
const SPLIT: Settings = {
  ...structuredClone(IL_DEFAULTS), storageRoot: '/Biz', autoApproveVendors: true, privateSpace: true, privateRoot: '/Home',
  categories: withPrivateCategories(structuredClone(IL_DEFAULTS.categories), IL_PRIVATE_CATEGORIES),
};
const OFF: Settings = { ...structuredClone(IL_DEFAULTS), storageRoot: '/Biz' };

const FILE = '2026-06-05_חשבונית מס_Demo Widgets Ltd_117_שח.pdf';
const invoiceText = (num = '1001') => ['Demo Widgets Ltd', `Invoice ${num}`, 'Date: 05/06/2026', 'Total: 117.00'].join('\n');
const pdfOf = (text: string) => Buffer.from(`%PDF-synthetic\n${text}`);
const fakeExtract = async (pdf: Buffer) => {
  const text = pdf.toString('utf8').replace(/^%PDF-synthetic\n/, '');
  return { text, pages: 1, isScan: false };
};

function recipe(vendorKey: string, sender: string): Recipe {
  return {
    schemaVersion: 1, vendorKey, displayName: `Vendor ${vendorKey}`, match: { senders: [sender] },
    fields: {
      vendorName: { kind: 'regex', pattern: '^(.+)$', flags: 'm', parse: 'text' },
      docType: { kind: 'const', value: 'tax_invoice' },
      docNumber: { kind: 'regex', pattern: 'Invoice (\\d+)', parse: 'text' },
      issueDate: { kind: 'regex', pattern: 'Date: (\\d{2}/\\d{2}/\\d{4})', parse: 'date', dateFormat: 'DD/MM/YYYY' },
      total: { kind: 'regex', pattern: 'Total: ([\\d.,]+)', parse: 'amount' },
      currency: { kind: 'const', value: 'ILS' },
    },
  };
}
function knownVendor(status: VendorStatus, category = 'תוכנה', key = 'acme') {
  saveRecipe(recipe(key, `billing@${key}.example`), 'starter');
  setVendorStatus(key, status);
  setVendorCategory(key, category);
}

function fakeStorage() {
  const files = new Map<string, Buffer>();
  const s = {
    files, removed: [] as string[], removeFails: false,
    async exists(folder: string, filename: string, pdf: Buffer) {
      const f = files.get(`${folder}/${filename}`);
      return { exists: !!f, sameContent: !!f && f.equals(pdf) };
    },
    async put(folder: string, filename: string, pdf: Buffer) {
      const path = `${folder}/${filename}`;
      const existed = files.has(path);
      if (!existed) files.set(path, pdf);
      return { path, existed };
    },
    async remove(path: string): Promise<'removed' | 'not_found'> {
      if (s.removeFails) throw new Error('remove refused');
      s.removed.push(path);
      return files.delete(path) ? 'removed' : 'not_found';
    },
  };
  return s satisfies StorageDestination;
}
function fakeAccounting() {
  const a = {
    calls: [] as Parameters<AccountingDestination['send']>[0][],
    async send(item: Parameters<AccountingDestination['send']>[0]) {
      a.calls.push(item);
      return { ref: `acc-${a.calls.length}`, mode: 'api_fields' as const };
    },
  };
  return a;
}
/** AI fake that reads the synthetic layout and answers with `category`; it records the categories it was offered. */
function fakeAi(category: string) {
  const ai = {
    name: 'fake', supportsPdf: true, offered: [] as string[][],
    async completeJson(req: AiRequest): Promise<unknown> {
      if (req.system !== EXTRACT_SYSTEM) throw new Error('no recipe writing in this test');
      ai.offered.push(JSON.parse(/<allowed_categories>(.*)<\/allowed_categories>/.exec(req.user)![1]!) as string[]);
      return {
        vendorName: 'Demo Widgets Ltd', vendorTaxId: null, docType: 'tax_invoice', docNumber: '1001', issueDate: '2026-06-05',
        total: 117, vat: null, net: null, currency: 'ILS', allocationNumber: null, description: null, category,
      };
    },
    async ping() {},
  };
  return ai satisfies AiProvider;
}
function deps(settings: Settings, o: { storage?: StorageDestination; accounting?: AccountingDestination | null; ai?: AiProvider | null } = {}): Deps {
  return {
    storage: o.storage ?? fakeStorage(), accounting: o.accounting === undefined ? fakeAccounting() : o.accounting,
    ai: o.ai ?? null, settings, now: () => NOW, extractText: fakeExtract,
  };
}

let seq = 0;
function newItem(text = invoiceText(), o: { sender?: string; mode?: 'ongoing' | 'backfill' } = {}) {
  const messageId = `m${++seq}`;
  createEmail({
    messageId, threadId: `t${seq}`, sender: o.sender ?? 'billing@acme.example', subject: 's',
    receivedAt: '2026-06-05T10:00:00Z', mode: o.mode ?? 'ongoing',
  });
  return createItem(messageId, 'a.pdf', pdfOf(text)).id;
}
const notes = (id: string) =>
  (getDb().prepare('SELECT note FROM item_events WHERE item_id = ? ORDER BY id').pluck().all(id) as (string | null)[])
    .filter((n): n is string => n !== null);

const servers: Server[] = [];
after(() => { for (const s of servers) s.close(); });
beforeEach(() => {
  openDb(join(mkdtempSync(join(tmpdir(), 'ic-space-')), 't.db'));
  freshAccounts(); resetLoginLimiter();
});

// ---------- settings and folders ----------

test('folder: private documents get the private root only while the private side is on and has a folder', () => {
  const f: ExtractedFields = {
    vendorName: 'v', vendorTaxId: null, docType: 'receipt', docNumber: null, issueDate: '2026-02-01', total: 10, vat: null,
    net: null, currency: null, allocationNumber: null, description: null, category: 'תוכנה',
  };
  assert.equal(buildFolder(f, SPLIT, 'private'), '/Home/2026/תוכנה');
  assert.equal(buildFolder(f, SPLIT, 'business'), '/Biz/2026/תוכנה');
  assert.equal(buildFolder(f, SPLIT), '/Biz/2026/תוכנה');
  assert.equal(buildFolder(f, { ...SPLIT, privateRoot: ' ' }, 'private'), '/Biz/2026/תוכנה');
  assert.equal(buildFolder(f, { ...SPLIT, privateSpace: false }, 'private'), '/Biz/2026/תוכנה');
});

test('private categories: added once when the side is turned on, offered only to documents that may be private', () => {
  const once = withPrivateCategories(IL_DEFAULTS.categories, IL_PRIVATE_CATEGORIES);
  assert.equal(once.length, IL_DEFAULTS.categories.length + IL_PRIVATE_CATEGORIES.length);
  assert.ok(once.filter((c) => c.private).every((c) => !c.sendToAccounting));
  assert.equal(withPrivateCategories(once, ['עוד אחת']).length, once.length, 'the owner already has private categories');
  const names = (space: 'business' | 'private' | null, s = SPLIT) => categoriesFor(s, space).map((c) => c.name);
  assert.ok(!names('business').includes(PRIVATE_CAT));
  assert.ok(names('private').includes(PRIVATE_CAT) && names('private').includes('תוכנה'));
  assert.ok(names(null).includes(PRIVATE_CAT));
  assert.ok(!names('private', { ...SPLIT, privateSpace: false }).includes(PRIVATE_CAT), 'side off: private categories are not used');
});

// ---------- pipeline ----------

test('personal vendor: filed under the private root when the side is on, under the one root when it is off', async () => {
  knownVendor('personal');
  const on = newItem(invoiceText('1'));
  const acc = fakeAccounting();
  assert.equal(await processItem(on, deps(SPLIT, { accounting: acc })), 'done');
  assert.equal(getItem(on)!.storagePath, `/Home/2026/תוכנה/${FILE}`);
  assert.equal(getItem(on)!.space, 'private');
  assert.equal(getItem(on)!.spaceOverride, null);
  assert.equal(acc.calls.length, 0);

  const off = newItem(invoiceText('2'));
  assert.equal(await processItem(off, deps(OFF)), 'done');
  assert.ok(getItem(off)!.storagePath!.startsWith('/Biz/2026/'));
  assert.equal(getItem(off)!.space, 'private', 'still private (never booked), just not filed apart');
});

test('a business vendor\'s document the owner marked private: filed privately, never sent', async () => {
  knownVendor('business');
  const id = newItem();
  setItemSpace(id, 'private');
  const acc = fakeAccounting();
  assert.equal(await processItem(id, deps(SPLIT, { accounting: acc })), 'done');
  assert.ok(getItem(id)!.storagePath!.startsWith('/Home/'));
  assert.equal(acc.calls.length, 0);
  assert.ok(notes(id).includes('space_private'));
});

test('a personal vendor\'s document the owner marked business: filed with the business ones and sent', async () => {
  knownVendor('personal');
  const id = newItem();
  setItemSpace(id, 'business');
  const acc = fakeAccounting();
  assert.equal(await processItem(id, deps(SPLIT, { accounting: acc })), 'done');
  assert.ok(getItem(id)!.storagePath!.startsWith('/Biz/'));
  assert.equal(acc.calls.length, 1);
});

test('AI is offered private categories only when the document may be private', async () => {
  knownVendor('business');
  saveRecipe({ ...recipe('acme', 'billing@acme.example'), aiAlways: true }, 'user');
  const ai = fakeAi('תוכנה');
  await processItem(newItem(invoiceText('1')), deps(SPLIT, { ai }));
  assert.ok(!ai.offered[0]!.includes(PRIVATE_CAT), 'business vendor');
  setVendorStatus('acme', 'personal');
  await processItem(newItem(invoiceText('2')), deps(SPLIT, { ai }));
  assert.ok(ai.offered[1]!.includes(PRIVATE_CAT), 'personal vendor');
});

test('a new supplier whose document got a private category waits for the owner instead of being approved as business', async () => {
  const id = newItem(invoiceText(), { sender: 'shop@appliances.example' });
  const ai = fakeAi(PRIVATE_CAT);
  // Recipe writing fails in this fake; that is noted on the document and it still goes on.
  const state = await processItem(id, deps(SPLIT, { ai }));
  assert.equal(state, 'awaiting_vendor');
  assert.equal(getVendor(getItem(id)!.vendorKey!)!.status, 'unreviewed');
  assert.equal(getItem(id)!.fields?.category, PRIVATE_CAT);
});

test('an insurance paper is still set aside, with its kind recorded', async () => {
  const id = newItem('פוליסה לביטוח דירה\nמספר פוליסה 123');
  assert.equal(await processItem(id, deps(SPLIT)), 'ignored');
  assert.equal(getItem(id)!.kind, 'insurance');
  const expense = newItem(invoiceText('9'));
  knownVendor('business');
  await processItem(expense, deps(SPLIT));
  assert.equal(getItem(expense)!.kind, 'expense');
});

// ---------- moving a document ----------

test('moving a filed private document to business: new copy first, old one removed, then sent', async () => {
  knownVendor('personal');
  const id = newItem();
  const st = fakeStorage(); const acc = fakeAccounting();
  const d = deps(SPLIT, { storage: st, accounting: acc });
  await processItem(id, d);
  const old = getItem(id)!.storagePath!;

  const r = await changeItemSpace(id, 'business', d, SPLIT);
  assert.deepEqual(r, { moved: true, oldCopy: 'removed', sentBefore: false, resend: true });
  const it = getItem(id)!;
  assert.equal(it.storagePath, `/Biz/2026/תוכנה/${FILE}`);
  assert.deepEqual(st.removed, [old]);
  assert.deepEqual([...st.files.keys()], [it.storagePath]);
  assert.equal(it.space, 'business');
  assert.equal(it.spaceOverride, 'business');
  assert.equal(it.state, 'stored');
  assert.equal(await processItem(id, d), 'done');
  assert.equal(acc.calls.length, 1);
});

test('moving a sent business document to private: file moves, accounting is left alone and reported', async () => {
  knownVendor('business');
  const id = newItem();
  const st = fakeStorage(); const acc = fakeAccounting();
  const d = deps(SPLIT, { storage: st, accounting: acc });
  await processItem(id, d);
  const r = await changeItemSpace(id, 'private', d, SPLIT);
  assert.deepEqual(r, { moved: true, oldCopy: 'removed', sentBefore: true, resend: false });
  const it = getItem(id)!;
  assert.ok(it.storagePath!.startsWith('/Home/'));
  assert.equal(it.accountingRef, 'acc-1');
  assert.equal(it.state, 'done');
  // Back again: the choice equals the vendor's, so the override is cleared; already sent, so not sent twice.
  await changeItemSpace(id, 'business', d, SPLIT);
  assert.equal(getItem(id)!.spaceOverride, null);
  assert.equal(getItem(id)!.state, 'done');
  assert.equal(acc.calls.length, 1);
});

test('moving: a failed removal keeps both copies and says so; no folder of its own means nothing moves', async () => {
  knownVendor('personal');
  const id = newItem();
  const st = fakeStorage();
  const d = deps(SPLIT, { storage: st });
  await processItem(id, d);
  st.removeFails = true;
  const r = await changeItemSpace(id, 'business', d, SPLIT);
  assert.equal(r.oldCopy, 'left');
  assert.equal(st.files.size, 2);
  assert.ok(getItem(id)!.storagePath!.startsWith('/Biz/'));

  const same = { ...SPLIT, privateRoot: '' };
  const r2 = await changeItemSpace(id, 'private', null, same);
  assert.equal(r2.moved, false);
  assert.equal(getItem(id)!.space, 'private');
});

test('moving a filed document needs the cloud; an unfiled one does not', async () => {
  knownVendor('personal');
  const filed = newItem(invoiceText('1'));
  await processItem(filed, deps(SPLIT));
  await assert.rejects(changeItemSpace(filed, 'business', null, SPLIT), /not_connected/);
  assert.equal(getItem(filed)!.space, 'private', 'nothing recorded when the file could not move');

  const unfiled = newItem(invoiceText('2'));
  const r = await changeItemSpace(unfiled, 'private', null, SPLIT);
  assert.equal(r.moved, false);
  assert.equal(getItem(unfiled)!.spaceOverride, 'private');
});

test('a first-import document moved to business is offered on the Morning catch-up page, not sent by itself', async () => {
  knownVendor('personal');
  const id = newItem(invoiceText(), { mode: 'backfill' });
  const acc = fakeAccounting();
  const d = deps(SPLIT, { accounting: acc });
  await processItem(id, d);
  assert.equal(getItem(id)!.state, 'awaiting_backfill_approval');
  getDb().prepare(`UPDATE items SET state = 'ready' WHERE id = ?`).run(id);
  assert.equal(await processItem(id, d), 'done');
  assert.deepEqual(listCatchup(SPLIT), [], 'private: not a catch-up candidate');
  await changeItemSpace(id, 'business', d, SPLIT);
  assert.equal(await processItem(id, d), 'done');
  assert.equal(acc.calls.length, 0);
  assert.deepEqual(listCatchup(SPLIT).map((r) => r.id), [id]);
});

// ---------- lists and totals ----------

test('lists and yearly totals can be narrowed to one side', async () => {
  knownVendor('business', 'תוכנה', 'acme');
  knownVendor('personal', 'תוכנה', 'home');
  const biz = newItem(invoiceText('1'));
  const priv = newItem(invoiceText('2'), { sender: 'billing@home.example' });
  const moved = newItem(invoiceText('3'));
  setItemSpace(moved, 'private');
  for (const id of [biz, priv, moved]) await processItem(id, deps(SPLIT));
  assert.deepEqual(listItems({ space: 'business' }).map((i) => i.id), [biz]);
  assert.deepEqual(listItems({ space: 'private' }).map((i) => i.id).sort(), [priv, moved].sort());
  assert.equal(stats(2026).count, 3);
  assert.equal(stats(2026, 'business').count, 1);
  assert.equal(stats(2026, 'private').total, 234);
});

// ---------- routes ----------

async function boot(d: () => Deps) {
  const ctx: ApiContext = { getDeps: () => ({ deps: d(), gmail: {} as GmailSource }), now: () => NOW };
  const app = createApp(ctx);
  const s = await new Promise<Server>((r) => { const x = app.listen(0, '127.0.0.1', () => r(x)); });
  servers.push(s);
  const base = `http://127.0.0.1:${(s.address() as AddressInfo).port}`;
  const login = await fetch(`${base}/api/login`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: TEST_EMAIL, password: 'correct horse' }),
  });
  const cookie = (login.headers.get('set-cookie') ?? '').split(';')[0]!;
  return (method: string, path: string, body?: unknown) => fetch(`${base}${path}`, {
    method, headers: { cookie, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body),
  });
}

test('PUT /settings: turning the private side on adds the starter categories once; off by default', async () => {
  const call = await boot(() => deps(getSettings()));
  assert.equal(getSettings().privateSpace, false);
  const r = await call('PUT', '/api/settings', { privateSpace: true, privateRoot: '/Home' });
  assert.equal(r.status, 200);
  const s = (await r.json() as { settings: Settings }).settings;
  assert.equal(s.categories.filter((c) => c.private).length, IL_PRIVATE_CATEGORIES.length);
  await call('PUT', '/api/settings', { privateSpace: false });
  await call('PUT', '/api/settings', { privateSpace: true });
  assert.equal(getSettings().categories.filter((c) => c.private).length, IL_PRIVATE_CATEGORIES.length);
});

test('PUT /items/:id/space moves the document and sends it when it became business; GET /items filters by side', async () => {
  updateSettings({ storageRoot: '/Biz', privateSpace: true, privateRoot: '/Home', setupComplete: true, backfillDone: true });
  knownVendor('personal');
  const st = fakeStorage(); const acc = fakeAccounting();
  const d = () => deps(getSettings(), { storage: st, accounting: acc });
  const id = newItem();
  await processItem(id, d());
  const call = await boot(d);

  let list = await (await call('GET', '/api/items?space=private')).json() as { items: { id: string; space: string }[] };
  assert.deepEqual(list.items.map((i) => [i.id, i.space]), [[id, 'private']]);

  const r = await call('PUT', `/api/items/${id}/space`, { space: 'business' });
  assert.equal(r.status, 200);
  const body = await r.json() as { item: { state: string; space: string; storagePath: string; accountingRef: string | null }; moved: boolean; resend: boolean };
  assert.equal(body.moved, true);
  assert.equal(body.item.space, 'business');
  assert.equal(body.item.state, 'done');
  assert.equal(body.item.accountingRef, 'acc-1');
  assert.ok(body.item.storagePath.startsWith('/Biz/'));
  list = await (await call('GET', '/api/items?space=private')).json() as typeof list;
  assert.deepEqual(list.items, []);

  assert.equal((await call('PUT', `/api/items/${id}/space`, { space: 'nowhere' })).status, 400);
  assert.equal((await call('PUT', '/api/items/none/space', { space: 'private' })).status, 404);
});
