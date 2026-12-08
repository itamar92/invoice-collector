import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { freshAccounts } from './helpers.js';
import { openDb, getDb } from '../server/db.js';
import { createEmail, createItem } from '../server/core/items.js';
import { listNotifications, sendReminders } from '../server/core/notifications.js';
import {
  addPolicy, addPolicyFromItem, getPolicy, listPolicies, policyOfItem, readPoliciesWithAi, readPolicyText, removePolicies, removePolicy, rescanPolicies, syncPolicies,
  updatePolicy,
} from '../server/core/policies.js';
import { AiOutputError, AiUnavailableError, type AiProvider, type AiRequest } from '../server/ai/provider.js';
import { POLICY_SYSTEM } from '../server/ai/prompts.js';
import { addThing, updateThing } from '../server/core/things.js';
import { IL_DEFAULTS } from '../server/defaults/il.js';
import { updateSettings, type Settings } from '../server/settings.js';

process.env.SECRET_KEY = 'test-key-for-unit-tests-only-0123456789';
const NOW = new Date('2026-11-10T09:00:00Z');
const SET: Settings = { ...structuredClone(IL_DEFAULTS), privateSpace: true };
const CAR = ['הראל חברה לביטוח בע"מ', 'פוליסה לביטוח רכב מקיף', 'מספר פוליסה: 12-345678-26', 'תקופת הביטוח: מ-01/12/2025 עד 30/11/2026', 'פרמיה שנתית 3,200'].join('\n');

let seq = 0;
beforeEach(() => { openDb(':memory:'); freshAccounts(); seq = 0; });

function paper(text: string, kind = 'insurance', state = 'ignored'): string {
  const n = ++seq;
  createEmail({ messageId: `m${n}`, threadId: `m${n}`, sender: 'docs@insurer.example', subject: 's', receivedAt: '2026-10-01T08:00:00Z', mode: 'ongoing' });
  const { id } = createItem(`m${n}`, 'policy.pdf', Buffer.from(`%PDF-synthetic ${n}`));
  getDb().prepare('UPDATE items SET state = ?, kind = ?, text = ? WHERE id = ?').run(state, kind, text, id);
  return id;
}

test('reading a policy paper: subject, insurer, number and period, as far as the text gives them', () => {
  assert.deepEqual(readPolicyText(CAR), { subject: 'car', insurer: 'הראל', policyNumber: '12-345678-26', startsAt: '2025-12-01', endsAt: '2026-11-30' });
  assert.deepEqual(readPolicyText('מגדל\nדף פרטי ביטוח דירה ותכולה\nפוליסה מס\' 998877\nתקופת ביטוח 1.3.26 - 28.2.27'),
    { subject: 'home', insurer: 'מגדל', policyNumber: '998877', startsAt: '2026-03-01', endsAt: '2027-02-28' });
  assert.deepEqual(readPolicyText('Insurance policy\nsomething else entirely'), { subject: 'other', insurer: null, policyNumber: null, startsAt: null, endsAt: null });
  // An impossible date, or an end before the start, is left for the owner.
  assert.equal(readPolicyText('פוליסה\nתקופת הביטוח: 31/02/2026 עד 30/11/2026').startsAt, null);
  assert.equal(readPolicyText('פוליסה\nתקופת הביטוח: 01/12/2026 עד 30/11/2026').endsAt, null);
});

test('insurance papers become policies by themselves, once; edits are kept and a removed one stays away', () => {
  const car = paper(CAR);
  paper('חשבונית מס', 'expense', 'done'); // not an insurance paper
  paper(CAR, 'insurance', 'dismissed'); // rejected by the owner
  assert.equal(syncPolicies(SET, NOW), 1);
  assert.equal(syncPolicies(SET, NOW), 0);
  const [p] = listPolicies();
  assert.deepEqual([p!.itemId, p!.subject, p!.name, p!.insurer, p!.policyNumber, p!.endsAt, p!.source, p!.hasPdf],
    [car, 'car', 'ביטוח רכב', 'הראל', '12-345678-26', '2026-11-30', 'auto', true]);

  const edited = updatePolicy(p!.id, { name: 'מקיף למאזדה', premium: 3200, premiumPeriod: 'year', currency: 'ILS' }, NOW)!;
  assert.deepEqual([edited.name, edited.premium, edited.premiumPeriod], ['מקיף למאזדה', 3200, 'year']);
  assert.equal(removePolicy(p!.id, NOW), true);
  syncPolicies(SET, NOW);
  assert.deepEqual(listPolicies(), []);
  assert.deepEqual(policyOfItem(car), { id: p!.id, hidden: true });
  assert.equal(addPolicyFromItem(car, SET, NOW)!.name, 'מקיף למאזדה');
  assert.equal(addPolicyFromItem('nope', SET, NOW), null);

  const typed = addPolicy({ subject: 'health', name: 'ביטוח בריאות משלים' }, NOW);
  assert.equal(removePolicy(typed.id, NOW), true);
  assert.equal(getDb().prepare('SELECT COUNT(*) FROM policies WHERE id = ?').pluck().get(typed.id), 0);
});

test('reminders: once, a month before a policy or a warranty ends; again after the date changes', () => {
  updateSettings({ privateSpace: true });
  const soon = addPolicy({ subject: 'car', name: 'מקיף למאזדה', endsAt: '2026-11-30' }, NOW);
  addPolicy({ subject: 'home', name: 'ביטוח דירה', endsAt: '2027-03-01' }, NOW); // far away
  addPolicy({ subject: 'life', name: 'ישן', endsAt: '2026-11-01' }, NOW); // already ended
  const washer = addThing({ name: 'מכונת כביסה', warrantyUntil: '2026-12-05' }, NOW);

  assert.equal(sendReminders('2026-11-10', NOW), 2);
  assert.equal(sendReminders('2026-11-11', NOW), 0, 'told once');
  const list = listNotifications();
  assert.deepEqual(list.map((n) => [n.kind, n.reminder?.what, n.reminder?.name, n.reminder?.date, n.reminder?.url]).sort(), [
    ['reminder', 'policy', 'מקיף למאזדה', '2026-11-30', `/private/insurance#policy-${soon.id}`],
    ['reminder', 'warranty', 'מכונת כביסה', '2026-12-05', `/private/things#thing-${washer.id}`],
  ].sort());

  // Renewed for another year: quiet until next November, then told again.
  updatePolicy(soon.id, { endsAt: '2027-11-30' }, NOW);
  assert.equal(sendReminders('2026-11-12', NOW), 0);
  assert.equal(sendReminders('2027-11-05', NOW), 1);
  updateThing(washer.id, { notes: 'x' }, NOW);
  assert.equal(sendReminders('2026-11-12', NOW), 0, 'an unrelated edit does not remind again');

  updateSettings({ privateSpace: false });
  addPolicy({ subject: 'car', name: 'אחר', endsAt: '2026-11-20' }, NOW);
  assert.equal(sendReminders('2026-11-12', NOW), 0, 'private side off: no reminders');
});

/** AI fake for policy papers: answers `reply` (or throws `fail`) and keeps the requests it got. */
function policyAi(reply: Record<string, unknown>, o: { supportsPdf?: boolean } = {}) {
  const ai = {
    name: 'fake', supportsPdf: o.supportsPdf ?? true, requests: [] as AiRequest[], fail: null as Error | null,
    async completeJson(req: AiRequest): Promise<unknown> {
      ai.requests.push(req);
      if (ai.fail) throw ai.fail;
      assert.equal(req.system, POLICY_SYSTEM);
      return reply;
    },
    async ping() {},
  };
  return ai satisfies AiProvider;
}
const AI_CAR = {
  subject: 'car', name: 'מקיף וחובה - מאזדה 3', insurer: 'הראל חברה לביטוח', policyNumber: '12-345678-26',
  startsAt: '2025-12-01', endsAt: '2026-11-30', premium: 3200, premiumPeriod: 'year', currency: 'ILS',
  notes: 'השתתפות עצמית: 1,450 ₪\nרכב 12-345-67',
};

test('the AI reads a paper once: its values over the patterns\', the owner\'s edits over both', async () => {
  const car = paper(CAR);
  const home = paper('מגדל\nדף פרטי ביטוח דירה\nתקופת ביטוח 1.3.26 - 28.2.27');
  syncPolicies(SET, NOW);
  const homeId = policyOfItem(home)!.id;
  assert.equal(listPolicies().every((p) => p.aiPending), true);
  // The owner already fixed the home policy: the AI leaves it alone.
  updatePolicy(homeId, { name: 'הדירה ברחוב הרצל' }, NOW);

  const ai = policyAi(AI_CAR);
  assert.equal(await readPoliciesWithAi(ai, SET, NOW), 1);
  assert.equal(ai.requests.length, 1);
  assert.match(ai.requests[0]!.user, /<policy_text>\n[\s\S]*פוליסה לביטוח רכב/);
  const p = getPolicy(policyOfItem(car)!.id)!;
  assert.deepEqual([p.name, p.insurer, p.premium, p.premiumPeriod, p.currency, p.notes, p.endsAt, p.aiPending],
    ['מקיף וחובה - מאזדה 3', 'הראל חברה לביטוח', 3200, 'year', 'ILS', AI_CAR.notes, '2026-11-30', false]);
  assert.equal(getPolicy(homeId)!.name, 'הדירה ברחוב הרצל');
  assert.equal(await readPoliciesWithAi(ai, SET, NOW), 0, 'read once');
  assert.equal(ai.requests.length, 1);
});

test('the AI says nothing: the patterns stand; an end before the start is not taken', async () => {
  const car = paper(CAR);
  const ai = policyAi({ subject: null, name: null, insurer: null, policyNumber: null, startsAt: '2027-01-01', endsAt: '2026-01-01', premium: null, premiumPeriod: null, currency: null, notes: null });
  assert.equal(await readPoliciesWithAi(ai, SET, NOW), 1);
  const p = getPolicy(policyOfItem(car)!.id)!;
  assert.deepEqual([p.subject, p.name, p.insurer, p.policyNumber, p.startsAt, p.endsAt, p.premium, p.currency],
    ['car', 'ביטוח רכב', 'הראל', '12-345678-26', '2025-12-01', '2026-11-30', null, null]);
});

test('AI unreachable: tried again later; a nonsense answer: given up, patterns kept', async () => {
  const car = paper(CAR);
  const ai = policyAi(AI_CAR);
  ai.fail = new AiUnavailableError('down');
  assert.equal(await readPoliciesWithAi(ai, SET, NOW), 0);
  assert.equal(getPolicy(policyOfItem(car)!.id)!.aiPending, true);
  ai.fail = new AiOutputError('garbage');
  assert.equal(await readPoliciesWithAi(ai, SET, NOW), 0);
  const p = getPolicy(policyOfItem(car)!.id)!;
  assert.deepEqual([p.aiPending, p.insurer], [false, 'הראל']);
  ai.fail = null;
  assert.equal(await readPoliciesWithAi(ai, SET, NOW), 0, 'not asked again');
});

test('a scanned paper (no text) goes to the AI as a PDF; without a PDF-reading AI it is left as is', async () => {
  const scan = paper('');
  const noPdf = policyAi(AI_CAR, { supportsPdf: false });
  assert.equal(await readPoliciesWithAi(noPdf, SET, NOW), 0);
  assert.equal(noPdf.requests.length, 0);
  getDb().prepare('UPDATE policies SET ai_read = NULL').run();
  const ai = policyAi(AI_CAR);
  assert.equal(await readPoliciesWithAi(ai, SET, NOW), 1);
  assert.ok(ai.requests[0]!.pdf, 'PDF sent');
  assert.equal(getPolicy(policyOfItem(scan)!.id)!.insurer, 'הראל חברה לביטוח');
});

test('a rescan finds policies among documents not marked as insurance, and leaves removed ones removed', () => {
  const old = paper(CAR, 'expense', 'stored');
  const bill = paper('חשבונית מס 123\nמקרר סמסונג\nסה"כ 3,990', 'expense', 'stored');
  const removed = paper('מגדל\nדף פרטי ביטוח דירה\nתקופת ביטוח 1.3.26 - 28.2.27', 'expense', 'stored');
  addPolicyFromItem(removed, SET, NOW);
  removePolicy(policyOfItem(removed)!.id, NOW);
  assert.equal(syncPolicies(SET, NOW), 0, 'the plain sync only knows insurance papers');
  assert.equal(rescanPolicies(SET, NOW), 1);
  assert.equal(policyOfItem(old)?.hidden, false);
  assert.equal(policyOfItem(bill), null);
  assert.equal(policyOfItem(removed)?.hidden, true);
  assert.equal(rescanPolicies(SET, NOW), 0, 'once');
});

test('several policies are removed at once: paper ones hidden, typed ones deleted', () => {
  const car = paper(CAR);
  syncPolicies(SET, NOW);
  const fromPaper = policyOfItem(car)!.id;
  const typed = addPolicy({ subject: 'health', name: 'ביטוח בריאות משלים' }, NOW);
  const kept = addPolicy({ subject: 'home', name: 'ביטוח דירה' }, NOW);
  assert.equal(removePolicies([fromPaper, typed.id, 9999], NOW), 2);
  assert.deepEqual(listPolicies().map((p) => p.id), [kept.id]);
  assert.deepEqual(policyOfItem(car), { id: fromPaper, hidden: true });
  syncPolicies(SET, NOW);
  assert.deepEqual(listPolicies().map((p) => p.id), [kept.id]);
});
