import { test, beforeEach, after } from 'node:test';
import { freshAccounts, TEST_EMAIL } from './helpers.js';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { openDb, getDb } from '../server/db.js';
import { createApp } from '../server/app.js';
import type { ApiContext } from '../server/routes.js';
import { resetLoginLimiter } from '../server/auth.js';
import { ImageError, jpegInfo, jpegToPdf } from '../server/core/imagePdf.js';
import { createEmail, createItem, getEmail, getItem, getItemPdf, listItems, setItemFields, setItemKind, setItemSpace, setItemVendor, transition } from '../server/core/items.js';
import { extractPdfText } from '../server/core/pdfText.js';
import { getVendor, recipeHistory, setVendorStatus, upsertVendor } from '../server/core/recipeStore.js';
import type { Deps, ExtractedFields } from '../server/core/types.js';
import type { AiProvider, AiRequest } from '../server/ai/provider.js';
import { getSettings, updateSettings, withPrivateCategories } from '../server/settings.js';
import { IL_PRIVATE_CATEGORIES } from '../server/defaults/il.js';
import { releasePrivateWaiting } from '../server/core/pipeline.js';
import type { GmailSource } from '../server/sources/gmail.js';
import { markHandledIfComplete } from '../server/sources/gmail.js';
import { UploadError, bodyToPdf, createUpload, runUpload, toPdf } from '../server/sources/upload.js';
import { addThingFromItem, thingOfItem } from '../server/core/things.js';
import { policyOfItem } from '../server/core/policies.js';
import { INSURANCE_MAIL_MAX, insuranceLeftovers, insuranceMailQuery, moveInsuranceLeftovers, searchInsuranceMail } from '../server/core/insuranceMail.js';
import { ingestMessage } from '../server/sources/gmail.js';

process.env.SECRET_KEY = 'test-key-for-unit-tests-only-0123456789';
process.env.APP_PASSWORD = 'correct horse';

const JPEG = readFileSync(new URL('./fixtures/receipt-photo.jpg', import.meta.url));
const NOW = new Date('2026-06-15T09:00:00Z');
const FIELDS: ExtractedFields = {
  vendorName: 'תחנת דלק דמו', vendorTaxId: '510000001', docType: 'tax_invoice_receipt', docNumber: '7781',
  issueDate: '2026-06-14', total: 236, vat: 36, net: 200, currency: 'ILS', allocationNumber: null,
  description: 'תדלוק', category: 'רכב - דלק',
};

const servers: Server[] = [];
after(() => { for (const s of servers) s.close(); });
beforeEach(() => { openDb(':memory:'); freshAccounts(); resetLoginLimiter(); });

/** An AI that reads PDFs and answers with FIELDS; records what it was sent. */
function fakeAi(calls: AiRequest[] = []): AiProvider {
  return {
    name: 'fake', supportsPdf: true, ping: async () => {},
    completeJson: async (req) => { calls.push(req); return FIELDS; },
  };
}
const deps = (ai: AiProvider | null): Deps => ({
  storage: { exists: async () => ({ exists: false, sameContent: false }), put: async (f, n) => ({ path: `${f}/${n}`, existed: false }) },
  accounting: null, ai, settings: { ...getSettings(), autoApproveVendors: false }, now: () => NOW,
});

async function boot(over: Partial<ApiContext> = {}) {
  const ctx: ApiContext = { getDeps: () => ({ deps: deps(fakeAi()), gmail: {} as GmailSource }), now: () => NOW, ...over };
  const app = createApp(ctx);
  const s = await new Promise<Server>((r) => { const x = app.listen(0, '127.0.0.1', () => r(x)); });
  servers.push(s);
  const base = `http://127.0.0.1:${(s.address() as AddressInfo).port}`;
  const login = await fetch(`${base}/api/login`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: TEST_EMAIL, password: 'correct horse' }),
  });
  const cookie = (login.headers.get('set-cookie') ?? '').split(';')[0];
  const upload = (body: Buffer, type: string, name = 'receipt.jpg', auth = true) =>
    fetch(`${base}/api/uploads?name=${encodeURIComponent(name)}`, {
      method: 'POST', headers: { ...(auth ? { cookie } : {}), 'content-type': type }, body,
    });
  const post = (path: string, body?: Buffer, type = 'application/json') =>
    fetch(`${base}${path}`, { method: 'POST', headers: { cookie, 'content-type': type }, body });
  return { upload, post };
}

// ---------- image → PDF ----------

test('jpegInfo reads the size and colour components from the headers', () => {
  assert.deepEqual(jpegInfo(JPEG), { width: 40, height: 60, components: 3, orientation: 1 });
  assert.throws(() => jpegInfo(Buffer.from('not an image')), ImageError);
  assert.throws(() => jpegInfo(JPEG.subarray(0, 20)), ImageError);
});

test('jpegToPdf embeds the photo unchanged in a one-page PDF that the text extractor sees as a scan', async () => {
  const pdf = jpegToPdf(JPEG);
  assert.ok(pdf.subarray(0, 8).toString('latin1').startsWith('%PDF-1.4'));
  assert.ok(pdf.includes(JPEG), 'the JPEG bytes are embedded as they are');
  assert.deepEqual(jpegToPdf(JPEG), pdf, 'same photo, same file (so re-sending it is caught as a duplicate)');
  const doc = await extractPdfText(pdf);
  assert.equal(doc.pages, 1);
  assert.equal(doc.isScan, true);
});

test('jpegToPdf turns the page per the EXIF orientation', () => {
  // APP1 "Exif" segment, big-endian TIFF, one IFD entry: Orientation (0x0112) = 6 (turn 90° clockwise).
  const tiff = Buffer.from('4d4d002a00000008' + '0001' + '011200030000000100060000' + '00000000', 'hex');
  const body = Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), tiff]);
  const head = Buffer.alloc(4);
  head.writeUInt16BE(0xffe1, 0);
  head.writeUInt16BE(body.length + 2, 2);
  const rotated = Buffer.concat([JPEG.subarray(0, 2), head, body, JPEG.subarray(2)]);
  assert.equal(jpegInfo(rotated).orientation, 6);
  assert.ok(jpegToPdf(rotated).includes('/Rotate 90 '));
  assert.ok(jpegToPdf(JPEG).includes('/Rotate 0 '));
});

test('toPdf passes a PDF through and refuses anything that is neither a PDF nor a JPEG', () => {
  const pdf = Buffer.from('%PDF-1.4 fake');
  assert.equal(toPdf(pdf), pdf);
  assert.throws(() => toPdf(Buffer.from('\x89PNG\r\n\x1a\n....', 'latin1')), (e) => e instanceof UploadError && e.code === 'unsupported_file');
  assert.throws(() => toPdf(Buffer.alloc(0)), (e) => e instanceof UploadError && e.code === 'empty_file');
});

// ---------- intake ----------

test('createUpload stores a queued item under an upload: source row that Gmail is never asked about', async () => {
  const { id } = createUpload('telegram', '../../evil/קבלה.JPG', JPEG, NOW);
  const item = getItem(id)!;
  assert.equal(item.state, 'queued');
  assert.equal(item.attachmentName, 'קבלה.pdf');
  assert.ok(item.messageId.startsWith('upload:'));
  const email = getEmail(item.messageId)!;
  assert.equal(email.mode, 'manual');
  assert.equal(email.sender, 'telegram');
  assert.equal(email.gmailMarked, true);
  const gmail = { markHandled: async () => { throw new Error('must not be called'); } } as unknown as GmailSource;
  assert.equal(await markHandledIfComplete(gmail, item.messageId), false);
});

test('the same photo handed in twice is a duplicate of the first', () => {
  const first = createUpload('upload', 'a.jpg', JPEG, NOW);
  const second = createUpload('upload', 'b.jpg', JPEG, NOW);
  assert.equal(second.duplicateOf, first.id);
  assert.equal(getItem(second.id)!.state, 'dismissed');
});

// ---------- POST /api/uploads ----------

test('a photo upload is read by the AI as a PDF and waits for the vendor decision', async () => {
  const calls: AiRequest[] = [];
  const { upload } = await boot({ getDeps: () => ({ deps: deps(fakeAi(calls)), gmail: {} as GmailSource }) });
  const res = await upload(JPEG, 'image/jpeg', 'דלק.jpg');
  assert.equal(res.status, 201);
  const body = await res.json() as { id: string; duplicate: boolean; item: Record<string, unknown> };
  assert.equal(body.duplicate, false);
  assert.equal(body.item.state, 'awaiting_vendor');
  assert.ok(!('text' in body.item));
  const item = getItem(body.id)!;
  assert.equal(item.fields?.total, 236);
  assert.equal(item.provenance, 'ai');
  assert.ok(getItemPdf(body.id)!.subarray(0, 5).toString() === '%PDF-');
  // One extraction call, with the PDF attached and no sender; no recipe is written for a photo.
  assert.equal(calls.length, 1);
  assert.ok(calls[0].pdf && calls[0].user.includes('<sender></sender>'));
  assert.equal(recipeHistory(item.vendorKey!).length, 0);
  assert.equal(getSettings().lastAiSuccessAt, NOW.toISOString());
});

test('an upload from a known business vendor is filed in the same request', async () => {
  const { upload } = await boot();
  const first = await (await upload(JPEG, 'image/jpeg')).json() as { id: string };
  setVendorStatus(getItem(first.id)!.vendorKey!, 'business');
  getDb().prepare("UPDATE items SET state = 'dismissed' WHERE id = ?").run(first.id); // frees the doc number
  const pdf = Buffer.concat([jpegToPdf(JPEG), Buffer.from('\n% second copy\n')]);
  const res = await upload(pdf, 'application/pdf', 'scan.pdf');
  const body = await res.json() as { id: string; item: { state: string; storagePath: string } };
  assert.equal(res.status, 201);
  assert.equal(body.item.state, 'done');
  assert.match(body.item.storagePath, /דלק\/.*\.pdf$/);
});

test('uploading the same file again answers with the existing item', async () => {
  const { upload } = await boot();
  const first = await (await upload(JPEG, 'image/jpeg')).json() as { id: string };
  const res = await upload(JPEG, 'image/jpeg');
  assert.equal(res.status, 200);
  assert.deepEqual({ ...(await res.json() as object), item: undefined }, { id: first.id, duplicate: true, item: undefined });
});

test('without connected services the upload stays queued for the worker', async () => {
  const { upload } = await boot({ getDeps: () => { throw new Error('not connected'); } });
  const body = await (await upload(JPEG, 'image/jpeg')).json() as { item: { state: string } };
  assert.equal(body.item.state, 'queued');
});

test('upload refusals: no session, a file that is not a PDF or JPEG, a file over the limit', async () => {
  const { upload } = await boot();
  assert.equal((await upload(JPEG, 'image/jpeg', 'a.jpg', false)).status, 401);
  const bad = await upload(Buffer.from('GIF89a....'), 'image/gif');
  assert.equal(bad.status, 400);
  assert.deepEqual(await bad.json(), { error: 'unsupported_file' });
  const big = await upload(Buffer.alloc(15 * 1024 * 1024 + 1), 'application/pdf');
  assert.equal(big.status, 413);
  assert.deepEqual(await big.json(), { error: 'too_large' });
  assert.equal(listItems().length, 0);
});

// ---------- the private side: scanned papers, replacing and reading a document again ----------

test('a scan of several photos becomes one PDF with a page each, filed on the side it was handed in on', async () => {
  const { post } = await boot();
  const res = await post(`/api/uploads?name=scan&space=private&pages=${JPEG.length},${JPEG.length}`, Buffer.concat([JPEG, JPEG]), 'application/octet-stream');
  assert.equal(res.status, 201);
  const { id } = await res.json() as { id: string };
  const item = getItem(id)!;
  assert.equal(item.spaceOverride, 'private');
  assert.equal(item.space, 'private');
  const doc = await extractPdfText(getItemPdf(id)!);
  assert.equal(doc.pages, 2);
  // Lengths that do not add up to the body, or a page that is not a photo, are refused.
  assert.equal((await post(`/api/uploads?name=scan&pages=10,${JPEG.length}`, Buffer.concat([JPEG, JPEG]), 'application/octet-stream')).status, 400);
  assert.throws(() => bodyToPdf(Buffer.concat([JPEG, Buffer.from('%PDF-1.4 nope')]), [JPEG.length, 13]), UploadError);
  // One page is the same file as a plain photo upload.
  assert.deepEqual(bodyToPdf(JPEG, [JPEG.length]), jpegToPdf(JPEG));
});

test('replacing a filed document: the new scan takes its place, the old one is dismissed and its cloud copy removed', async () => {
  const removed: string[] = [];
  const d = deps(fakeAi());
  d.storage.remove = async (path) => { removed.push(path); return 'removed'; };
  const { upload, post } = await boot({ getDeps: () => ({ deps: d, gmail: {} as GmailSource }) });
  const first = await (await upload(JPEG, 'image/jpeg')).json() as { id: string };
  setVendorStatus(getItem(first.id)!.vendorKey!, 'business');
  getDb().prepare("UPDATE items SET state = 'dismissed' WHERE id = ?").run(first.id);
  const pdf = Buffer.concat([jpegToPdf(JPEG), Buffer.from('\n% filed copy\n')]);
  const filed = await (await upload(pdf, 'application/pdf', 'scan.pdf')).json() as { id: string; item: { state: string; storagePath: string } };
  assert.equal(filed.item.state, 'done');
  getDb().prepare("UPDATE items SET space = 'private' WHERE id = ?").run(filed.id);
  addThingFromItem(filed.id, getSettings(), NOW);

  // The very same file is no new scan.
  const same = await post(`/api/items/${filed.id}/replace?name=again.pdf`, pdf, 'application/pdf');
  assert.equal(same.status, 409);
  assert.deepEqual(await same.json(), { error: 'same_file' });
  assert.equal(getItem(filed.id)!.state, 'done');

  const res = await post(`/api/items/${filed.id}/replace?name=scan&pages=${JPEG.length},${JPEG.length}`, Buffer.concat([JPEG, JPEG]), 'application/octet-stream');
  assert.equal(res.status, 201);
  const body = await res.json() as { id: string; storage: string; item: { state: string } };
  assert.equal(body.storage, 'removed');
  assert.deepEqual(removed, [filed.item.storagePath]);
  const old = getItem(filed.id)!;
  assert.equal(old.state, 'dismissed');
  assert.equal(old.storagePath, null);
  // Same vendor and document number as the old one, yet filed: the old one no longer counts as a copy.
  assert.equal(body.item.state, 'done');
  assert.equal(getItem(body.id)!.spaceOverride, 'private');
  assert.equal(thingOfItem(filed.id), null);
  assert.ok(thingOfItem(body.id));
  // A dismissed document is not replaced again.
  assert.equal((await post(`/api/items/${filed.id}/replace?name=x.jpg`, JPEG, 'image/jpeg')).status, 409);
});

test('reading a document again finds an insurance paper in it, and says so when no AI is set up', async () => {
  const { upload, post } = await boot({ getDeps: () => { throw new Error('not connected'); }, getAi: () => null });
  const { id } = await (await upload(JPEG, 'image/jpeg')).json() as { id: string };
  getDb().prepare('UPDATE items SET text = ? WHERE id = ?')
    .run('הראל חברה לביטוח\nפוליסה מספר 123456789\nתקופת הביטוח מ-01/03/2026 עד 28/02/2027', id);
  const res = await post(`/api/items/${id}/reread`);
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { ai: false, policy: 'pending', things: 'none' });
  assert.ok(policyOfItem(id));
});

test('the insurance mail search reads matching mail not collected before, and runs its documents', async () => {
  const fetched: string[] = [];
  let query = '';
  const gmail = {
    searchMessages: async (q: string) => { query = q; return ['m-old', 'm-new']; },
    fetchMessage: async (mid: string) => {
      fetched.push(mid);
      return { id: mid, threadId: 't', sender: 'policy@insurer.test', subject: 'פוליסת ביטוח רכב', receivedAt: NOW.toISOString(), pdfs: mid === 'm-new' ? [{ name: 'policy.pdf', data: jpegToPdf(JPEG) }] : [], html: '', text: '' };
    },
  } as unknown as GmailSource;
  await ingestMessage(gmail, 'm-old', 'ongoing');
  fetched.length = 0;
  const r = await searchInsuranceMail(gmail, deps(fakeAi()));
  assert.deepEqual(r, { matched: 2, added: 1, documents: 1, failed: 0 });
  assert.deepEqual(fetched, ['m-new']);
  assert.equal(getEmail('m-new')?.mode, 'manual');
  const [found] = listItems({ messageId: 'm-new' });
  // A scan has no words to tell by: kept as a private insurance paper, never a business document.
  assert.deepEqual([found!.state, found!.kind, found!.spaceOverride], ['ignored', 'insurance', 'private']);
  assert.match(query, /subject:\(.*פוליסה.*\) OR filename:/);
  assert.match(query, /has:attachment .*after:2023\/06\/15/);
  assert.ok(INSURANCE_MAIL_MAX > 0);
  assert.match(insuranceMailQuery(new Date('2025-01-02T00:00:00Z')), /after:2025\/01\/02$/);
});

test('the insurance mail search keeps only insurance papers, on the private side; anything else is set aside', async () => {
  const files: Record<string, string> = {
    'policy.pdf': 'הראל חברה לביטוח\nפוליסה מספר 123456789\nתקופת הביטוח מ-01/03/2026 עד 28/02/2027',
    'receipt.pdf': 'הראל חברה לביטוח\nקבלה על תשלום פרמיה\nסה"כ 320.00',
    'flyer.pdf': 'Summer sale at the mall\nInvoice 77\nTotal 99.00',
  };
  const gmail = {
    searchMessages: async () => ['m1'],
    fetchMessage: async (mid: string) => ({
      id: mid, threadId: 't', sender: 'policy@insurer.test', subject: 'פוליסת ביטוח דירה', receivedAt: NOW.toISOString(),
      pdfs: Object.keys(files).map((name) => ({ name, data: Buffer.from(`%PDF-x ${name}`) })), html: '', text: '',
    }),
  } as unknown as GmailSource;
  const calls: AiRequest[] = [];
  const d: Deps = { ...deps(fakeAi(calls)), extractText: async (pdf) => ({ text: files[pdf.toString().slice(7)]!, pages: 1, isScan: false }) };
  const r = await searchInsuranceMail(gmail, d);
  assert.deepEqual(r, { matched: 1, added: 1, documents: 2, failed: 0 });
  const got = Object.fromEntries(listItems({ messageId: 'm1' }).map((i) => [i.attachmentName, [i.state, i.kind, i.spaceOverride]]));
  assert.deepEqual(got, {
    'policy.pdf': ['ignored', 'insurance', 'private'],
    'receipt.pdf': ['ignored', 'insurance', 'private'],
    'flyer.pdf': ['dismissed', 'expense', 'private'],
  });
  assert.equal(listItems({ space: 'business' }).length, 0);
  assert.equal(calls.length, 0, 'no invoice reading spent on them');
});

test('insurance papers an earlier search left on the business side are found and moved to the private side', async () => {
  const doc = (mid: string, subject: string, mode: 'manual' | 'ongoing', name = 'doc.pdf') => {
    if (!getEmail(mid)) createEmail({ messageId: mid, threadId: 't', sender: 'x@insurer.test', subject, receivedAt: NOW.toISOString(), mode });
    const { id } = createItem(mid, name, Buffer.from(`%PDF-x ${mid} ${name}`));
    transition(id, 'done');
    return id;
  };
  const policyMail = doc('m1', 'פוליסת ביטוח רכב', 'manual');
  const byFile = doc('m2', 'מסמכים', 'manual', 'insurance-policy.pdf');
  const paper = doc('m3', 'Your bill', 'ongoing');
  setItemKind(paper, 'insurance');
  const otherManual = doc('m4', 'Your order', 'manual'); // a missed invoice brought in by hand: business
  const ongoing = doc('m5', 'חידוש ביטוח', 'ongoing'); // the ongoing collection's: business
  const alreadyPrivate = doc('m6', 'פוליסת ביטוח דירה', 'manual');
  setItemSpace(alreadyPrivate, 'private');
  assert.deepEqual(insuranceLeftovers().map((l) => l.id).sort(), [policyMail, byFile, paper].sort());

  const r = await moveInsuranceLeftovers([policyMail, byFile, paper, otherManual], null);
  assert.deepEqual(r, { moved: 3, filesMoved: 0, sentBefore: 0, failed: 0 });
  assert.deepEqual(insuranceLeftovers(), []);
  assert.deepEqual([policyMail, byFile, paper, otherManual, ongoing].map((id) => getItem(id)!.space), ['private', 'private', 'private', 'business', 'business']);
});

// ---------- handed in on the private side: filed in the private folder, whatever the supplier ----------

/** Private side on with its own folder; an AI that reads the photo as `over`; every filing recorded. */
function privateSide(over: Partial<ExtractedFields>) {
  updateSettings({ privateSpace: true, privateRoot: '/Private', categories: withPrivateCategories(getSettings().categories, IL_PRIVATE_CATEGORIES) });
  const puts: string[] = [];
  const d: Deps = {
    storage: { exists: async () => ({ exists: false, sameContent: false }), put: async (f, n) => { puts.push(`${f}/${n}`); return { path: `${f}/${n}`, existed: false }; } },
    accounting: null, settings: getSettings(), now: () => NOW,
    ai: { name: 'fake', supportsPdf: true, ping: async () => {}, completeJson: async () => ({ ...FIELDS, vendorName: 'חנות חשמל', vendorTaxId: '510000002', ...over }) },
  };
  return { d, puts };
}

for (const [label, over] of [
  ['a new supplier in a private category', { category: 'פרטי - מוצרי חשמל ואלקטרוניקה' }],
  ['a new supplier in a business category', {}],
  ['a receipt from years ago (a warranty)', { category: 'פרטי - מוצרי חשמל ואלקטרוניקה', issueDate: '2022-03-01' }],
] as [string, Partial<ExtractedFields>][]) {
  test(`a photo handed in on the private side is filed in the private folder: ${label}`, async () => {
    const { d, puts } = privateSide(over);
    const { id } = createUpload('upload', 'r.jpg', JPEG, NOW, { space: 'private' });
    const item = await runUpload(id, d);
    assert.equal(item.state, 'done', String(item.reason));
    assert.equal(puts.length, 1);
    assert.ok(puts[0].startsWith('/Private/'), puts[0]);
    // The supplier is left for the owner to decide, never approved as a business one because of a private paper.
    assert.equal(getVendor(item.vendorKey!)!.status, 'unreviewed');
  });
}

test('the same new supplier handed in on the business side still waits for the owner', async () => {
  const { d, puts } = privateSide({ category: 'פרטי - מוצרי חשמל ואלקטרוניקה' });
  const { id } = createUpload('upload', 'r.jpg', JPEG, NOW);
  assert.equal((await runUpload(id, d)).state, 'awaiting_vendor');
  assert.deepEqual(puts, []);
});

test('private papers an earlier version left waiting (supplier decision, too old) are filed on the next pass', async () => {
  const { d, puts } = privateSide({ category: 'פרטי - בית וריהוט' });
  const waiting = createUpload('upload', 'a.jpg', JPEG, NOW, { space: 'private' }).id;
  const old = createUpload('upload', 'b.jpg', Buffer.concat([JPEG, Buffer.from([0])]), NOW, { space: 'private' }).id;
  const business = createUpload('upload', 'c.jpg', Buffer.concat([JPEG, Buffer.from([1])]), NOW).id;
  for (const [id, n] of [[waiting, '1'], [old, '2'], [business, '3']] as const) {
    const key = `tax-51000000${n}`;
    upsertVendor(key, `ספק ${n}`);
    setItemVendor(id, key);
    setItemFields(id, { ...FIELDS, vendorTaxId: `51000000${n}`, docNumber: n, category: 'פרטי - בית וריהוט', issueDate: id === old ? '2022-03-01' : FIELDS.issueDate }, 'ai');
  }
  transition(waiting, 'awaiting_vendor', 'new_vendor');
  setVendorStatus('tax-510000002', 'personal');
  transition(old, 'needs_attention', 'too_old');
  transition(business, 'awaiting_vendor', 'new_vendor');

  assert.deepEqual(await releasePrivateWaiting(d), [waiting, old]);
  assert.deepEqual([waiting, old, business].map((id) => getItem(id)!.state), ['done', 'done', 'awaiting_vendor']);
  assert.equal(puts.length, 2);
  assert.ok(puts.every((p) => p.startsWith('/Private/')));
});
