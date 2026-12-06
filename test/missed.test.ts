import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../server/db.js';
import { getEmail, listItems, createEmail } from '../server/core/items.js';
import {
  attachmentOf, bodyCsp, bodyPage, hideMissed, listMissed, missedMessage, previewOf, queueMissed, scanMissed,
} from '../server/core/missed.js';
import { getDb } from '../server/db.js';
import { saveRecipe } from '../server/core/recipeStore.js';
import type { Deps } from '../server/core/types.js';
import { IL_DEFAULTS } from '../server/defaults/il.js';
import { updateSettings } from '../server/settings.js';
import { DONE_LABEL, SUBJECT_INVOICE_QUERY } from '../server/sources/gmail.js';
import type { GmailSource } from '../server/sources/gmail.js';

beforeEach(() => { openDb(':memory:'); });

function fake(ids: string[], subject = (id: string) => `קבלה ${id}`) {
  const g = {
    queries: [] as string[], fetched: [] as string[], headerCalls: 0,
    listCandidateMessages: async () => [],
    searchMessages: async (q: string) => { g.queries.push(q); return ids; },
    fetchHeaders: async (id: string) => {
      g.headerCalls++;
      return { id, sender: `${id}@x.test`, subject: subject(id), receivedAt: '2026-02-01T00:00:00.000Z' };
    },
    fetchMessage: async (id: string) => {
      g.fetched.push(id);
      return { id, threadId: 't', sender: `${id}@x.test`, subject: 's', receivedAt: '2026-02-01T00:00:00.000Z',
        pdfs: [{ name: 'a.pdf', data: Buffer.from('%PDF-1 ' + id) }], html: '', text: '' };
    },
    markHandled: async () => {},
  };
  return g satisfies GmailSource & Record<string, unknown>;
}
const deps = (): Deps => ({
  storage: { exists: async () => ({ exists: false, sameContent: false }), put: async (f, n) => ({ path: `${f}/${n}`, existed: false }) },
  accounting: null, ai: null, settings: IL_DEFAULTS, now: () => new Date('2026-06-15T00:00:00Z'),
  extractText: async () => ({ text: '', pages: 1, isScan: false }),
});

test('scanMissed with no label returns 0 and runs no query', async () => {
  const g = fake(['a']);
  assert.equal(await scanMissed(g, '2026-01-01'), 0);
  assert.equal(g.queries.length, 0);
  assert.equal(listMissed().length, 0);
});

test('scanMissed builds the query, records open rows, skips known and ingested ids, processes nothing', async () => {
  updateSettings({ gmailLabels: ['invoices'] });
  createEmail({ messageId: 'old', threadId: 't', sender: 's', subject: 's', receivedAt: '2026-01-02T00:00:00Z', mode: 'ongoing' });
  const g = fake(['a', 'b', 'old']);
  assert.equal(await scanMissed(g, '2026-01-01'), 2);
  assert.equal(g.queries[0], `${SUBJECT_INVOICE_QUERY} -label:"invoices" -label:"${DONE_LABEL}" after:2026/01/01`);
  assert.deepEqual(listMissed('open').map((m) => [m.messageId, m.sender, m.subject]).sort(),
    [['a', 'a@x.test', 'קבלה a'], ['b', 'b@x.test', 'קבלה b']]);
  assert.equal(g.fetched.length, 0);
  assert.equal(getEmail('a'), undefined);
  assert.equal(await scanMissed(g, '2026-01-01'), 0); // second scan adds nothing
  assert.equal(g.headerCalls, 2);
});

test('queueMissed ingests as manual and marks queued; hideMissed hides', async () => {
  updateSettings({ gmailLabels: ['invoices'] });
  const g = fake(['a', 'b']);
  await scanMissed(g, '2026-01-01');
  await queueMissed(g, 'a', deps());
  assert.equal(getEmail('a')?.mode, 'manual');
  assert.equal(listItems({ messageId: 'a' }).length, 1);
  assert.equal(listMissed('queued').length, 1);
  hideMissed('b');
  assert.equal(listMissed('hidden')[0].messageId, 'b');
  assert.equal(getEmail('b'), undefined);
  await assert.rejects(queueMissed(g, 'zzz', deps()), /Unknown missed/);
});

test('scanMissed keeps only subjects that name a tax document; older loose rows are pruned', async () => {
  updateSettings({ gmailLabels: ['invoices'] });
  const subjects: Record<string, string> = {
    a: 'חשבונית עסקה מס\' 55', b: 'חשבונית מס קבלה 12', c: 'הצעת מחיר לשיפוץ', d: 'Your receipt from Acme',
    e: 'פוליסת ביטוח 2026', f: 'דוח שנתי 2025', g: 'החשבונית החודשית שלך', h: 'Proforma invoice #9', i: 'עדכון חשבון',
    j: 'החשבון שלך לחודש נובמבר',
  };
  const g = fake(Object.keys(subjects), (id) => subjects[id]);
  getDb().prepare(`INSERT INTO missed (message_id, sender, subject, received_at, found_at, status)
                   VALUES ('old', 's', 'חשבוניות עסקה שמשוייכות אליך', '2026-01-01', '2026-01-01', 'open')`).run();
  assert.equal(await scanMissed(g, '2026-01-01'), 4);
  assert.deepEqual(listMissed().map((m) => m.messageId).sort(), ['b', 'd', 'g', 'j']);
  // the scan only ever looks at mail without the user's labels: labelled mail is collected whatever it says
  assert.match(g.queries[0], / -label:"invoices" /);
});

test('scanMissed: mail from a known vendor is listed whatever its subject, unless excluded', async () => {
  updateSettings({ gmailLabels: ['invoices'] });
  saveRecipe({
    schemaVersion: 1, vendorKey: 'bezeq', displayName: 'B', match: { senders: ['*@bezeq.co.il'] },
    fields: { total: { kind: 'regex', pattern: 'Total: ([\\d.]+)', parse: 'amount' } },
  }, 'starter');
  const subjects: Record<string, string> = { a: 'עדכון מבזק', b: 'חשבונית עסקה 9' };
  const g = { ...fake(['a', 'b']), fetchHeaders: async (id: string) =>
    ({ id, sender: 'noreply@bezeq.co.il', subject: subjects[id], receivedAt: '2026-02-01T00:00:00.000Z' }) };
  assert.equal(await scanMissed(g, '2026-01-01'), 1);
  assert.deepEqual(listMissed().map((m) => m.messageId), ['a']);
});

test('preview: attachments listed, body page sandboxed, text fallback escaped', async () => {
  const msg = {
    id: 'm', threadId: 't', sender: 's@x.test', subject: 'קבלה', receivedAt: '2026-02-01T00:00:00.000Z',
    pdfs: [{ name: 'a.pdf', data: Buffer.from('%PDF-1') }], images: [{ name: 'b.png', data: Buffer.alloc(20) }],
    html: '<html><head><title>x</title></head><body><a href="https://v.test">x</a></body></html>', text: '',
  };
  let calls = 0;
  const g = { ...fake([]), fetchMessage: async () => { calls++; return msg; } };
  assert.equal(await missedMessage(g, 'm', 0), msg);
  await missedMessage(g, 'm', 1000);
  assert.equal(calls, 1); // cached
  const p = previewOf(msg);
  assert.deepEqual(p.attachments.map((a) => [a.index, a.kind, a.name]), [[0, 'pdf', 'a.pdf'], [1, 'image', 'b.png']]);
  assert.equal(p.hasHtml, true);
  assert.equal(attachmentOf(msg, 1)?.name, 'b.png');
  assert.equal(attachmentOf(msg, 2), null);
  assert.match(bodyPage(msg), /<head><meta charset="utf-8"><base target="_blank">/);
  assert.match(bodyPage({ ...msg, html: '', text: 'שלום <script>' }), /dir="rtl".*<pre>שלום &#60;script&#62;<\/pre>/s);
  assert.match(bodyCsp(false), /^sandbox .*img-src data: cid:;/);
  assert.match(bodyCsp(true), /img-src data: cid: https: http:/);
  assert.doesNotMatch(bodyCsp(true), /script-src|allow-scripts|allow-same-origin/);
});
