import { test, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { freshAccounts, TEST_EMAIL } from './helpers.js';
import { openDb, getDb } from '../server/db.js';
import { createApp } from '../server/app.js';
import type { ApiContext } from '../server/routes.js';
import { resetLoginLimiter } from '../server/auth.js';
import { createEmail, createItem } from '../server/core/items.js';
import {
  addThing, addThingFromItem, cleanTags, DEFAULT_THING_TAGS, listThingTags, listThings, readThingsWithAi, removeThing, rescanThings, splitThingsOfItemNow, syncThings, thingOfItem, updateThing,
} from '../server/core/things.js';
import { THINGS_SYSTEM } from '../server/ai/prompts.js';
import type { AiProvider, AiRequest } from '../server/ai/provider.js';
import type { ExtractedFields } from '../server/core/types.js';
import { IL_DEFAULTS, IL_PRIVATE_CATEGORIES, isThingsCategory } from '../server/defaults/il.js';
import { getSettings, updateSettings, withPrivateCategories, type Settings } from '../server/settings.js';
import { setVendorStatus, upsertVendor } from '../server/core/recipeStore.js';
import type { GmailSource } from '../server/sources/gmail.js';

process.env.SECRET_KEY = 'test-key-for-unit-tests-only-0123456789';
process.env.APP_PASSWORD = 'correct horse';

const NOW = new Date('2026-11-10T09:00:00Z');
const APPLIANCES = 'פרטי - מוצרי חשמל ואלקטרוניקה';
const SET: Settings = {
  ...structuredClone(IL_DEFAULTS), privateSpace: true,
  categories: withPrivateCategories(structuredClone(IL_DEFAULTS.categories), IL_PRIVATE_CATEGORIES),
};

let seq = 0;
beforeEach(() => { openDb(':memory:'); freshAccounts(); resetLoginLimiter(); seq = 0; });

function doc(category: string, over: Partial<ExtractedFields> = {}, state = 'stored', vendorKey?: string): string {
  const n = ++seq;
  createEmail({ messageId: `m${n}`, threadId: `m${n}`, sender: 'shop@acme.example', subject: 's', receivedAt: '2026-10-01T08:00:00Z', mode: 'ongoing' });
  const { id } = createItem(`m${n}`, 'a.pdf', Buffer.from(`%PDF-synthetic ${n}`));
  const fields: ExtractedFields = {
    vendorName: 'חנות חשמל', vendorTaxId: null, docType: 'tax_invoice', docNumber: String(n), issueDate: `2026-10-0${n}`,
    total: 2490, vat: null, net: null, currency: 'ILS', allocationNumber: null, description: 'מכונת כביסה', category, ...over,
  };
  getDb().prepare('UPDATE items SET state = ?, fields_json = ?, storage_path = ?, vendor_key = ? WHERE id = ?')
    .run(state, JSON.stringify(fields), `/x/doc-${n}.pdf`, vendorKey ?? null, id);
  return id;
}

test('which categories feed "my things": the defaults by name, then the owner\'s own choice', () => {
  assert.equal(isThingsCategory({ name: APPLIANCES }), true);
  assert.equal(isThingsCategory({ name: 'ציוד לעסק' }), true);
  assert.equal(isThingsCategory({ name: 'תוכנה' }), false);
  assert.equal(isThingsCategory({ name: APPLIANCES, things: false }), false);
  assert.equal(isThingsCategory({ name: 'תוכנה', things: true }), true);
});

test('filed documents of those categories become things by themselves, once, business ones included', () => {
  upsertVendor('home', 'חנות חשמל');
  setVendorStatus('home', 'personal');
  const washer = doc(APPLIANCES, {}, 'stored', 'home');
  const laptop = doc('ציוד לעסק', { description: 'מחשב נייד', vendorName: 'חנות מחשבים', total: 5200 }, 'done');
  doc('תוכנה'); // not a purchase to remember
  doc(APPLIANCES, {}, 'needs_attention'); // not filed yet

  assert.equal(syncThings(SET, NOW), 2);
  assert.equal(syncThings(SET, NOW), 0, 'a second run adds nothing');
  const things = listThings();
  assert.deepEqual(things.map((x) => [x.itemId, x.name, x.store, x.purchasedAt, x.price, x.currency, x.space, x.source]), [
    [laptop, 'מחשב נייד', 'חנות מחשבים', '2026-10-02', 5200, 'ILS', 'business', 'auto'],
    [washer, 'מכונת כביסה', 'חנות חשמל', '2026-10-01', 2490, 'ILS', 'private', 'auto'],
  ]);

  // The owner's own flag wins over the default.
  const mine: Settings = { ...SET, categories: SET.categories.map((c) => (c.name === 'תוכנה' ? { ...c, things: true } : c.name === APPLIANCES ? { ...c, things: false } : c)) };
  doc(APPLIANCES);
  assert.equal(syncThings(mine, NOW), 1);
  assert.equal(listThings().filter((x) => x.category === 'תוכנה').length, 1);
});

test('the owner\'s edits are kept, and a removed thing does not come back', () => {
  const washer = doc(APPLIANCES);
  syncThings(SET, NOW);
  const { id } = thingOfItem(washer)!;
  const edited = updateThing(id, { model: 'WGA142X0', warrantyUntil: '2028-10-01', notes: 'מספר סידורי 123' }, NOW)!;
  assert.deepEqual([edited.name, edited.model, edited.warrantyUntil, edited.notes], ['מכונת כביסה', 'WGA142X0', '2028-10-01', 'מספר סידורי 123']);
  syncThings(SET, NOW);
  assert.equal(listThings()[0]!.model, 'WGA142X0');

  assert.equal(removeThing(id, NOW), true);
  syncThings(SET, NOW);
  assert.deepEqual(listThings(), []);
  assert.deepEqual(thingOfItem(washer), { id, hidden: true, count: 0 });
  // Added back by hand: the same entry, edits and all.
  assert.equal(addThingFromItem(washer, SET, NOW)!.model, 'WGA142X0');
  assert.equal(listThings().length, 1);
});

test('any document can be added by hand, and a thing needs no document at all', () => {
  const sw = doc('תוכנה', { description: null, vendorName: 'Acme' });
  const fromDoc = addThingFromItem(sw, SET, NOW)!;
  assert.deepEqual([fromDoc.name, fromDoc.source, fromDoc.itemId], ['Acme', 'manual', sw]);
  assert.equal(addThingFromItem('no-such-item', SET, NOW), null);

  const typed = addThing({ name: 'אופניים', purchasedAt: '2024-05-01', price: 1800, currency: 'ILS' }, NOW);
  assert.deepEqual([typed.itemId, typed.space, typed.hasPdf], [null, null, false]);
  assert.equal(removeThing(typed.id, NOW), true);
  assert.equal(getDb().prepare('SELECT COUNT(*) FROM things WHERE id = ?').pluck().get(typed.id), 0, 'no document behind it: really deleted');
  assert.equal(removeThing(9999, NOW), false);
});

// ---------- HTTP ----------
const servers: Server[] = [];
after(() => { for (const s of servers) s.close(); });
async function boot(ai: AiProvider | null = null) {
  const ctx: ApiContext = { now: () => NOW, getAi: () => ai, getDeps: () => { throw new Error('not connected'); return { deps: null as never, gmail: {} as GmailSource }; } };
  const s = await new Promise<Server>((r) => { const x = createApp(ctx).listen(0, '127.0.0.1', () => r(x)); });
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

test('routes: list (with sync), add, edit, remove, and the document page knows its thing', async () => {
  updateSettings({ privateSpace: true, categories: SET.categories });
  const washer = doc(APPLIANCES);
  const other = doc('תוכנה');
  const call = await boot();

  const list = await (await call('GET', '/api/things')).json() as { things: { id: number; itemId: string }[] };
  assert.deepEqual(list.things.map((x) => x.itemId), [washer]);
  const id = list.things[0]!.id;
  assert.deepEqual((await (await call('GET', `/api/items/${washer}`)).json() as { thing: unknown }).thing, { id, hidden: false, count: 1 });
  assert.equal((await (await call('GET', `/api/items/${other}`)).json() as { thing: unknown }).thing, null);

  const put = await call('PUT', `/api/things/${id}`, { model: ' WGA142X0 ', warrantyUntil: '2028-10-01', notes: '' });
  assert.equal(put.status, 200);
  assert.deepEqual(await put.json().then((x: { model: string; warrantyUntil: string; notes: null }) => [x.model, x.warrantyUntil, x.notes]), ['WGA142X0', '2028-10-01', null]);
  assert.equal((await call('PUT', `/api/things/${id}`, { warrantyUntil: 'soon' })).status, 400);
  assert.equal((await call('PUT', `/api/things/${id}`, { name: '' })).status, 400);
  assert.equal((await call('PUT', '/api/things/9999', { name: 'x' })).status, 404);

  assert.equal((await call('POST', '/api/things', { itemId: other })).status, 200);
  assert.equal((await call('POST', '/api/things', { itemId: 'nope' })).status, 404);
  assert.equal((await call('POST', '/api/things', { name: 'אופניים', price: 1800, currency: 'ILS' })).status, 200);
  assert.equal((await call('POST', '/api/things', { model: 'no name' })).status, 400);

  assert.equal((await call('DELETE', `/api/things/${id}`)).status, 200);
  const after = await (await call('GET', '/api/things')).json() as { things: { itemId: string | null }[] };
  assert.deepEqual(after.things.map((x) => x.itemId).sort(), [null, other].sort());
  assert.equal(getSettings().privateSpace, true);
});

test('settings: a category\'s "things" flag is saved', async () => {
  const call = await boot();
  const categories = [{ name: 'תוכנה', sendToAccounting: true, things: true }, { name: APPLIANCES, sendToAccounting: false, private: true, things: false }];
  assert.equal((await call('PUT', '/api/settings', { categories })).status, 200);
  assert.deepEqual(getSettings().categories, categories);
});

/** AI fake for purchase documents: answers `reply` (or throws `fail`) and counts the requests it got. */
function thingsAi(reply: unknown) {
  const ai = {
    name: 'fake', supportsPdf: true, requests: 0, fail: null as Error | null,
    async completeJson(req: AiRequest): Promise<unknown> {
      ai.requests++;
      if (ai.fail) throw ai.fail;
      assert.equal(req.system, THINGS_SYSTEM);
      return reply;
    },
    async ping() {},
  };
  return ai satisfies AiProvider;
}
const KSP = {
  items: [
    { name: 'מקלדת אלחוטית Logitech', maker: 'Logitech', tags: ['מחשבים'], model: 'MX Keys S', quantity: 1, price: 449, warrantyMonths: 12, notes: null },
    { name: 'עכבר Logitech', model: 'MX Master 3S', quantity: 2, price: 698, warrantyMonths: null, notes: null },
    { name: 'שואב אבק רובוטי', maker: 'Roborock', tags: ['מוצרי חשמל', 'ניקיון '], model: 'S8', quantity: 1, price: 1990, warrantyMonths: 24, notes: 'מס׳ סידורי 123' },
  ],
};
const withText = (id: string) => getDb().prepare("UPDATE items SET text = 'חשבונית מס KSP' WHERE id = ?").run(id);

test('the AI splits a purchase into one thing per item, named for the item, once', async () => {
  const ksp = doc(APPLIANCES, { vendorName: 'KSP', description: null, issueDate: '2026-10-01', total: 3137 });
  withText(ksp);
  syncThings(SET, NOW);
  assert.deepEqual(listThings().map((x) => [x.name, x.aiPending]), [['KSP', true]]);
  const firstId = listThings()[0]!.id;

  const ai = thingsAi(KSP);
  assert.equal(await readThingsWithAi(ai, SET, NOW), 1);
  const things = listThings().sort((a, b) => a.id - b.id);
  assert.deepEqual(things.map((x) => [x.name, x.model, x.store, x.price, x.warrantyUntil, x.aiPending]), [
    ['מקלדת אלחוטית Logitech', 'MX Keys S', 'KSP', 449, '2027-10-01', false],
    ['עכבר Logitech', 'MX Master 3S', 'KSP', 698, null, false],
    ['שואב אבק רובוטי', 'S8', 'KSP', 1990, '2028-10-01', false],
  ]);
  assert.equal(things[0]!.id, firstId, 'the document\'s thing becomes its first item');
  assert.equal(things[1]!.notes, 'כמות: 2');
  assert.deepEqual(things.map((x) => x.maker), ['Logitech', null, 'Roborock']);
  assert.equal(updateThing(things[1]!.id, { maker: 'Logitech' }, NOW)?.maker, 'Logitech');
  assert.deepEqual(things.map((x) => x.tags), [['מחשבים'], [], ['מוצרי חשמל', 'ניקיון']]);
  assert.deepEqual(listThingTags().slice(-1), ['ניקיון'], 'a tag the AI made up joins the list');
  assert.deepEqual(thingOfItem(ksp), { id: firstId, hidden: false, count: 3 });
  assert.equal(await readThingsWithAi(ai, SET, NOW), 0, 'read once');
  assert.equal(ai.requests, 1);
});

test('a rescan splits again, keeping what the owner saved or removed', async () => {
  const ksp = doc(APPLIANCES, { vendorName: 'KSP', description: null });
  withText(ksp);
  const ai = thingsAi(KSP);
  await readThingsWithAi(ai, SET, NOW);
  const [keyboard, mouse, vacuum] = listThings().sort((a, b) => a.id - b.id);
  updateThing(keyboard!.id, { notes: 'בחדר העבודה' }, NOW);
  removeThing(mouse!.id, NOW);

  const r = rescanThings(SET, NOW);
  assert.deepEqual(r, { added: 0, pending: 1 });
  assert.equal(await readThingsWithAi(ai, SET, NOW), 1);
  const after = listThings().sort((a, b) => a.id - b.id);
  assert.deepEqual(after.map((x) => [x.id, x.name, x.notes]), [
    [keyboard!.id, 'מקלדת אלחוטית Logitech', 'בחדר העבודה'],
    [vacuum!.id, 'שואב אבק רובוטי', 'מס׳ סידורי 123'],
  ]);
});

test('nothing durable listed, or the AI fails: the document keeps its one thing', async () => {
  const a = doc(APPLIANCES, { description: 'התקנה' });
  const b = doc(APPLIANCES, { description: 'מקרר' });
  withText(a); withText(b);
  const ai = thingsAi({ items: [] });
  assert.equal(await readThingsWithAi(ai, SET, NOW, 1), 1);
  ai.fail = new Error('nonsense');
  assert.equal(await readThingsWithAi(ai, SET, NOW), 0);
  assert.deepEqual(listThings().map((x) => [x.name, x.aiPending]).sort(), [['התקנה', false], ['מקרר', false]]);
});

test('tags: cleaned, the owner\'s own join the list, and the routes take them', async () => {
  assert.deepEqual(cleanTags([' גינה  ביתית ', 'גינה ביתית', 'Kitchen', 'kitchen', '']), ['גינה ביתית', 'Kitchen']);
  assert.deepEqual(listThingTags(), [...DEFAULT_THING_TAGS]);
  const call = await boot();
  const bike = await (await call('POST', '/api/things', { name: 'אופניים', tags: ['ספורט', 'רכיבה'] })).json() as { id: number; tags: string[] };
  assert.deepEqual(bike.tags, ['ספורט', 'רכיבה']);
  const list = await (await call('GET', '/api/things')).json() as { tags: string[] };
  assert.deepEqual(list.tags, [...DEFAULT_THING_TAGS, 'רכיבה']);
  const put = await (await call('PUT', `/api/things/${bike.id}`, { tags: [] })).json() as { tags: string[] };
  assert.deepEqual(put.tags, []);
  assert.equal((await call('PUT', `/api/things/${bike.id}`, { tags: ['x'.repeat(41)] })).status, 400);
});

test('a document just filed or added by hand is split right away, not on the worker\'s next pass', async () => {
  const ksp = doc(APPLIANCES, { vendorName: 'KSP', description: 'מקלדת, עכבר, שואב אבק' });
  withText(ksp);
  const ai = thingsAi(KSP);
  assert.equal(await splitThingsOfItemNow(ksp, ai, SET, NOW), 'read', 'filed in a things category: picked up and split');
  assert.deepEqual(listThings().map((x) => x.name).sort(), ['מקלדת אלחוטית Logitech', 'עכבר Logitech', 'שואב אבק רובוטי'].sort());
  assert.equal(await splitThingsOfItemNow(ksp, ai, SET, NOW), 'none', 'split once');
  assert.equal(await splitThingsOfItemNow(doc('תוכנה'), ai, SET, NOW), 'none', 'not a purchase: no AI call');
  assert.equal(ai.requests, 1);

  // Added by hand from its page: the route splits it before it answers.
  updateSettings({ privateSpace: true, categories: SET.categories });
  const other = doc('תוכנה', { vendorName: 'KSP', description: 'מקלדת, עכבר, שואב אבק' });
  withText(other);
  const call = await boot(ai);
  const added = await (await call('POST', '/api/things', { itemId: other })).json() as { name: string; itemId: string };
  assert.deepEqual([added.itemId, added.name], [other, 'מקלדת אלחוטית Logitech']);
  assert.equal(listThings().filter((x) => x.itemId === other).length, 3);
});

test('a split the AI could not do shows on the card, and reading it again clears it', async () => {
  const fridge = doc(APPLIANCES, { description: 'מקרר, תנור' });
  withText(fridge);
  const ai = thingsAi(KSP);
  ai.fail = new Error('nonsense');
  assert.equal(await splitThingsOfItemNow(fridge, ai, SET, NOW), 'failed');
  assert.deepEqual(listThings().map((x) => [x.name, x.aiPending, x.aiFailed]), [['מקרר, תנור', false, true]]);
  ai.fail = null;
  updateSettings({ privateSpace: true, categories: SET.categories });
  const call = await boot(ai);
  assert.equal((await call('POST', `/api/items/${fridge}/reread`)).status, 200);
  assert.deepEqual(listThings().map((x) => x.aiFailed), [false, false, false]);
});
