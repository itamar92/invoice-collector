import { test, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import ExcelJS from 'exceljs';
import { freshAccounts, TEST_EMAIL } from './helpers.js';
import { openDb, getDb } from '../server/db.js';
import { createApp } from '../server/app.js';
import { packageJobsDone, type ApiContext } from '../server/routes.js';
import { resetLoginLimiter } from '../server/auth.js';
import {
  buildPackage, createPackage, deletePackage, EmptyPackageError, getPackage, listPackages, periodLabel, periodPresets, previewPackage,
} from '../server/core/accountant.js';
import { createEmail, createItem, setItemSpace } from '../server/core/items.js';
import type { Deps, ExtractedFields, StorageDestination } from '../server/core/types.js';
import { IL_DEFAULTS } from '../server/defaults/il.js';
import { getSettings, updateSettings, type Settings } from '../server/settings.js';
import type { GmailSource } from '../server/sources/gmail.js';

process.env.SECRET_KEY = 'test-key-for-unit-tests-only-0123456789';
process.env.APP_PASSWORD = 'correct horse';

const NOW = new Date('2026-11-10T09:00:00Z');
const SET: Settings = { ...structuredClone(IL_DEFAULTS), storageRoot: '/Biz' };
const SEP_OCT = { from: '2026-09-01', to: '2026-10-31' };
const NOV_DEC = { from: '2026-11-01', to: '2026-12-31' };

let seq = 0;
beforeEach(() => { openDb(':memory:'); freshAccounts(); resetLoginLimiter(); seq = 0; });

/** A filed business expense dated `date`, straight into the database. */
function filed(date: string, over: Partial<ExtractedFields> = {}, state = 'done'): string {
  const n = ++seq;
  const messageId = `m${n}`;
  createEmail({ messageId, threadId: messageId, sender: 'billing@acme.example', subject: 's', receivedAt: `${date}T08:00:00Z`, mode: 'ongoing' });
  const { id } = createItem(messageId, 'a.pdf', Buffer.from(`%PDF-synthetic ${n}`));
  const fields: ExtractedFields = {
    vendorName: 'Demo Widgets Ltd', vendorTaxId: '514000000', docType: 'tax_invoice', docNumber: String(1000 + n), issueDate: date,
    total: 117, vat: 17, net: 100, currency: 'ILS', allocationNumber: null, description: 'widgets', category: 'תוכנה', ...over,
  };
  const filedState = state === 'stored' || state === 'done';
  getDb().prepare('UPDATE items SET state = ?, fields_json = ?, storage_path = ? WHERE id = ?')
    .run(state, JSON.stringify(fields), filedState ? `/Biz/2026/תוכנה/doc-${n}.pdf` : null, id);
  return id;
}

function fakeStorage() {
  const files = new Map<string, Buffer>();
  const s = {
    files, failOn: null as string | null,
    async exists(folder: string, filename: string, pdf: Buffer) {
      const f = files.get(`${folder}/${filename}`);
      return { exists: !!f, sameContent: !!f && f.equals(pdf) };
    },
    async put(folder: string, filename: string, pdf: Buffer) {
      if (s.failOn && filename.includes(s.failOn)) throw new Error('cloud is down');
      const path = `${folder}/${filename}`;
      const existed = files.has(path);
      files.set(path, pdf);
      return { path, existed };
    },
  };
  return s satisfies StorageDestination & Record<string, unknown>;
}
const depsOf = (storage: StorageDestination, settings = SET): Deps =>
  ({ storage, accounting: null, ai: null, settings, now: () => NOW });

test('periods: two-month VAT periods and years, in the owner\'s timezone', () => {
  const p = periodPresets(NOW, 'Asia/Jerusalem');
  assert.deepEqual(p.map((x) => [x.key, x.from, x.to, x.label]), [
    ['prev_vat', '2026-09-01', '2026-10-31', '2026-09_2026-10'],
    ['cur_vat', '2026-11-01', '2026-12-31', '2026-11_2026-12'],
    ['this_year', '2026-01-01', '2026-12-31', '2026'],
    ['last_year', '2025-01-01', '2025-12-31', '2025'],
  ]);
  const jan = periodPresets(new Date('2027-02-03T09:00:00Z'), 'Asia/Jerusalem');
  assert.deepEqual([jan[0]!.from, jan[0]!.to, jan[1]!.to], ['2026-11-01', '2026-12-31', '2027-02-28']);
  // 31 December 23:30 UTC is already January in Israel.
  assert.equal(periodPresets(new Date('2026-12-31T23:30:00Z'), 'Asia/Jerusalem')[1]!.from, '2027-01-01');
  assert.equal(periodLabel({ from: '2026-03-01', to: '2026-03-31' }), '2026-03');
  assert.equal(periodLabel({ from: '2026-03-05', to: '2026-03-31' }), '2026-03-05_2026-03-31');
  assert.equal(periodLabel({ from: '2028-01-01', to: '2028-02-29' }), '2028-01_2028-02');
});

test('preview: only filed business expenses of the period, with totals per currency and what is still open', () => {
  const a = filed('2026-09-03');
  const b = filed('2026-10-31', { total: 50, vat: 0, net: 50, currency: 'USD' }, 'stored');
  filed('2026-11-01'); // next period
  filed('2026-09-10', {}, 'needs_attention'); // not filed yet
  setItemSpace(filed('2026-09-12'), 'private'); // private
  const quote = filed('2026-09-13');
  getDb().prepare(`UPDATE items SET kind = 'quote' WHERE id = ?`).run(quote);

  const pv = previewPackage(SEP_OCT, SET);
  assert.deepEqual(pv.rows.map((r) => r.id), [a, b]);
  assert.equal(pv.label, '2026-09_2026-10');
  assert.deepEqual(pv.totals, [
    { currency: 'ILS', count: 1, net: 100, vat: 17, total: 117 },
    { currency: 'USD', count: 1, net: 50, vat: 0, total: 50 },
  ]);
  assert.equal(pv.pending, 1);
  assert.equal(pv.late, 0);
  assert.equal(pv.rows[0]!.fileName, 'doc-1.pdf', 'the name the file already has in the cloud');
});

test('a document goes into one package only; one that turns up later is added to the next as late', async () => {
  const a = filed('2026-09-03');
  const storage = fakeStorage();
  const first = createPackage(SEP_OCT, SET, NOW);
  await buildPackage(first, depsOf(storage));
  assert.equal(previewPackage(SEP_OCT, SET).rows.length, 0);
  assert.throws(() => createPackage(SEP_OCT, SET, NOW), EmptyPackageError);

  const lateDoc = filed('2026-10-20'); // arrived after the September-October package was made
  const old = filed('2026-05-05'); // older, but its period was never packaged: not ours to add
  const nov = filed('2026-11-04');
  const pv = previewPackage(NOV_DEC, SET);
  assert.deepEqual(pv.rows.map((r) => [r.id, r.late]), [[lateDoc, true], [nov, false]]);
  assert.equal(pv.late, 1);
  assert.ok(!pv.rows.some((r) => r.id === old || r.id === a));

  // The same period again: only what is new, in a folder of its own.
  const again = createPackage(SEP_OCT, SET, NOW);
  assert.equal(getPackage(again, SET)!.folder, '/Biz/לרואה חשבון/2026-09_2026-10 - השלמה 2');
  assert.equal(getPackage(again, SET)!.count, 1);

  // Deleting a package's record gives its documents back.
  assert.equal(deletePackage(first), true);
  assert.deepEqual(previewPackage(SEP_OCT, SET).rows.map((r) => r.id), [a]);
});

test('building: every PDF and an Excel summary land in the package folder', async () => {
  filed('2026-09-03');
  filed('2026-10-05', { vendorName: 'Other Co', total: 234, vat: 34, net: 200, docType: 'receipt' });
  const storage = fakeStorage();
  const id = createPackage(SEP_OCT, SET, NOW);
  assert.equal(getPackage(id, SET)!.status, 'building');
  await buildPackage(id, depsOf(storage));

  const p = getPackage(id, SET)!;
  assert.equal(p.status, 'ready');
  assert.equal(p.uploaded, 2);
  const folder = '/Biz/לרואה חשבון/2026-09_2026-10';
  assert.equal(p.folder, folder);
  assert.deepEqual([...storage.files.keys()].sort(), [
    `${folder}/doc-1.pdf`, `${folder}/doc-2.pdf`, `${folder}/סיכום הוצאות 2026-09_2026-10.xlsx`,
  ].sort());
  assert.equal(p.summaryPath, `${folder}/סיכום הוצאות 2026-09_2026-10.xlsx`);

  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(storage.files.get(p.summaryPath!)! as unknown as ArrayBuffer);
  const ws = wb.worksheets[0]!;
  assert.equal(ws.views[0]!.rightToLeft, true);
  assert.equal(ws.getRow(1).getCell(2).value, 'ספק');
  const r2 = ws.getRow(2);
  assert.deepEqual([r2.getCell(2).value, r2.getCell(5).value, r2.getCell(7).value, r2.getCell(8).value, r2.getCell(9).value, r2.getCell(13).value],
    ['Demo Widgets Ltd', '1001', 100, 17, 117, 'doc-1.pdf']);
  assert.ok(r2.getCell(1).value instanceof Date);
  assert.equal(ws.getRow(3).getCell(4).value, 'קבלה');
  const totals = ws.getRow(5);
  assert.deepEqual([totals.getCell(7).value, totals.getCell(8).value, totals.getCell(9).value], [300, 51, 351]);
});

test('a failed build keeps what was uploaded, says why, and a retry finishes without uploading twice', async () => {
  filed('2026-09-03');
  filed('2026-09-04');
  const storage = fakeStorage();
  storage.failOn = 'doc-2';
  const id = createPackage(SEP_OCT, SET, NOW);
  await buildPackage(id, depsOf(storage));
  let p = getPackage(id, SET)!;
  assert.equal(p.status, 'failed');
  assert.match(p.error!, /cloud is down/);
  assert.equal(p.uploaded, 1);

  storage.failOn = null;
  await buildPackage(id, depsOf(storage));
  await buildPackage(id, depsOf(storage)); // a stray second run changes nothing
  p = getPackage(id, SET)!;
  assert.equal(p.status, 'ready');
  assert.equal(storage.files.size, 3, 'two PDFs and one summary, no numbered copies');
  assert.equal(listPackages(SET).length, 1);
});

// ---------- HTTP ----------
const servers: Server[] = [];
after(() => { for (const s of servers) s.close(); });

async function boot(storage: StorageDestination | null) {
  const ctx: ApiContext = {
    now: () => NOW,
    getDeps: () => {
      if (!storage) throw new Error('not connected');
      return { deps: depsOf(storage, getSettings()), gmail: {} as GmailSource };
    },
  };
  const s = await new Promise<Server>((r) => { const x = createApp(ctx).listen(0, '127.0.0.1', () => r(x)); });
  servers.push(s);
  const base = `http://127.0.0.1:${(s.address() as AddressInfo).port}`;
  const login = await fetch(`${base}/api/login`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: TEST_EMAIL, password: 'correct horse' }),
  });
  assert.equal(login.status, 204);
  const cookie = (login.headers.get('set-cookie') ?? '').split(';')[0]!;
  return (method: string, path: string, body?: unknown) => fetch(`${base}${path}`, {
    method, headers: { cookie, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body),
  });
}

test('routes: preview, create in the background, list, and delete', async () => {
  updateSettings({ storageRoot: '/Biz' });
  filed('2026-09-03');
  const storage = fakeStorage();
  const call = await boot(storage);

  const home = await (await call('GET', '/api/accountant')).json() as { presets: { key: string }[]; packages: unknown[] };
  assert.equal(home.presets[0]!.key, 'prev_vat');
  assert.deepEqual(home.packages, []);
  assert.equal((await call('GET', '/api/accountant/preview?from=2026-10-31&to=2026-09-01')).status, 400);
  const pv = await (await call('GET', '/api/accountant/preview?from=2026-09-01&to=2026-10-31')).json() as { rows: unknown[] };
  assert.equal(pv.rows.length, 1);

  const made = await call('POST', '/api/accountant/packages', SEP_OCT);
  assert.equal(made.status, 202);
  const { id } = await made.json() as { id: number };
  await packageJobsDone();
  const list = await (await call('GET', '/api/accountant')).json() as { packages: { id: number; status: string; running: boolean; count: number }[] };
  assert.deepEqual(list.packages.map((p) => [p.id, p.status, p.running, p.count]), [[id, 'ready', false, 1]]);
  assert.equal(storage.files.size, 2);

  const empty = await call('POST', '/api/accountant/packages', SEP_OCT);
  assert.equal(empty.status, 409);
  assert.deepEqual(await empty.json(), { error: 'accountant_nothing_to_send' });
  assert.equal((await call('POST', `/api/accountant/packages/${id}/retry`)).status, 409, 'already ready');
  assert.equal((await call('DELETE', `/api/accountant/packages/${id}`)).status, 200);
  assert.equal((await call('DELETE', `/api/accountant/packages/${id}`)).status, 404);
});

test('routes: no cloud connected means no package, and nothing is taken', async () => {
  filed('2026-09-03');
  const call = await boot(null);
  assert.equal((await call('POST', '/api/accountant/packages', SEP_OCT)).status, 503);
  assert.equal(listPackages(getSettings()).length, 0);
});

test('settings: the accountant\'s details are validated', async () => {
  const call = await boot(null);
  const base = { enabled: true, name: 'רונית', email: 'ronit@example.test', folder: 'לרואה חשבון', link: 'https://www.dropbox.com/scl/fo/abc' };
  assert.equal((await call('PUT', '/api/settings', { accountant: base })).status, 200);
  assert.deepEqual(getSettings().accountant, base);
  assert.equal((await call('PUT', '/api/settings', { accountant: { ...base, email: 'not an email' } })).status, 400);
  assert.equal((await call('PUT', '/api/settings', { accountant: { ...base, link: 'javascript:alert(1)' } })).status, 400);
  assert.equal((await call('PUT', '/api/settings', { accountant: { ...base, folder: 'a/b' } })).status, 400);
});
