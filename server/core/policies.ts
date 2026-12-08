import { getDb } from '../db.js';
import { POLICY_SUBJECTS, type AiPolicyFields } from '../ai/prompts.js';
import { AiUnavailableError, aiReadPolicy, type AiProvider } from '../ai/provider.js';
import type { Settings } from '../settings.js';
import { getItem, getItemPdf } from './items.js';
import { notInvoiceKind } from './notInvoice.js';

/**
 * Insurance policies: what is insured, by whom, until when and for how much. One row per policy period (a renewal
 * is a new row), so each subject shows its policy in force with the older ones beneath. A policy usually comes from
 * an insurance paper (a document of kind 'insurance'): every such document gets one by itself, read from its text
 * as far as simple patterns go, and then by the AI when one is set up (readPoliciesWithAi). Any document can be
 * added by hand. The owner's edits are kept, and a removed policy stays hidden so it is not added again.
 */
export { POLICY_SUBJECTS };
export type PolicySubject = (typeof POLICY_SUBJECTS)[number];

export interface Policy {
  id: number; itemId: string | null; subject: PolicySubject; name: string; insurer: string | null;
  policyNumber: string | null; startsAt: string | null; endsAt: string | null; premium: number | null;
  premiumPeriod: 'year' | 'month' | null; currency: string | null; notes: string | null;
  source: 'auto' | 'manual'; createdAt: string; updatedAt: string; hasPdf: boolean;
  /** The paper behind it (its file name, and when it arrived), for listing a policy's papers together. */
  docName: string | null; docDate: string | null;
  /** Made from a paper the AI has not read yet (it will, on the worker's next pass). */
  aiPending: boolean;
}
export interface PolicyPatch {
  subject?: PolicySubject; name?: string; insurer?: string | null; policyNumber?: string | null;
  startsAt?: string | null; endsAt?: string | null; premium?: number | null; premiumPeriod?: 'year' | 'month' | null;
  currency?: string | null; notes?: string | null;
}

// ---------- reading a policy paper ----------
const SUBJECT_WORDS: [PolicySubject, RegExp][] = [
  ['travel', /נסיעות\s+לחו["״]?ל|travel/iu],
  ['car', /רכב|חובה|מקיף|צד\s+ג|רישוי|motor|vehicle/iu],
  ['home', /דירה|מבנה|תכולה|משכנתא|home|household/iu],
  ['health', /בריאות|רפואי|שיניים|סיעוד|health|medical/iu],
  ['life', /חיים|ריסק|אובדן\s+כושר|life/iu],
  ['business', /עסק|אחריות\s+מקצועית|חבות\s+מעבידים|business|liability/iu],
];
const SUBJECT_NAME: Record<PolicySubject, string> = {
  car: 'ביטוח רכב', home: 'ביטוח דירה', health: 'ביטוח בריאות', life: 'ביטוח חיים', travel: 'ביטוח נסיעות',
  business: 'ביטוח עסק', other: 'ביטוח',
};
const INSURERS = [
  'הראל', 'מגדל', 'כלל', 'הפניקס', 'מנורה מבטחים', 'מנורה', 'איילון', 'הכשרה', 'שלמה', 'שירביט', 'ביטוח ישיר', 'ליברה',
  'ווישור', 'AIG', 'WeSure', 'Libra', 'פספורטכארד', 'PassportCard', '9 מיליון',
];
const DATE = String.raw`(\d{1,2})[./-](\d{1,2})[./-](\d{2,4})`;
const iso = (d: string, m: string, y: string): string | null => {
  const year = y.length === 2 ? 2000 + Number(y) : Number(y);
  const date = new Date(Date.UTC(year, Number(m) - 1, Number(d)));
  const ok = date.getUTCFullYear() === year && date.getUTCMonth() === Number(m) - 1 && date.getUTCDate() === Number(d) && year >= 2000 && year <= 2100;
  return ok ? date.toISOString().slice(0, 10) : null;
};

/** What simple patterns find in a policy's text. Anything not found stays null for the owner to fill in. */
export function readPolicyText(text: string): Pick<Policy, 'subject' | 'insurer' | 'policyNumber' | 'startsAt' | 'endsAt'> {
  const head = text.slice(0, 3000);
  const subject = SUBJECT_WORDS.find(([, re]) => re.test(head))?.[0] ?? 'other';
  const insurer = INSURERS.find((name) => head.toLowerCase().includes(name.toLowerCase())) ?? null;
  const number = /(?:מס(?:פר|['׳])?\s*(?:ה)?פוליסה|פוליסה\s*מס(?:פר|['׳])?|policy\s*(?:no\.?|number|#))\s*[:\-]?\s*([0-9][0-9\-/]{4,20})/iu.exec(text);
  // "תקופת הביטוח מ-01/03/2026 עד 28/02/2027", or the first two dates after "תקופת הביטוח".
  const period = new RegExp(String.raw`(?:תקופת\s+(?:ה)?ביטוח|period\s+of\s+insurance)[^\d]{0,40}${DATE}[^\d]{1,25}${DATE}`, 'iu').exec(text);
  let startsAt: string | null = null;
  let endsAt: string | null = null;
  if (period) {
    startsAt = iso(period[1]!, period[2]!, period[3]!);
    endsAt = iso(period[4]!, period[5]!, period[6]!);
    if (startsAt && endsAt && startsAt > endsAt) [startsAt, endsAt] = [null, null];
  }
  return { subject, insurer, policyNumber: number?.[1] ?? null, startsAt, endsAt };
}

// ---------- storage ----------
const SELECT = `SELECT p.*, i.pdf IS NOT NULL AS has_pdf, i.attachment_name AS doc_name,
  COALESCE(e.received_at, i.created_at) AS doc_date
  FROM policies p LEFT JOIN items i ON i.id = p.item_id LEFT JOIN emails e ON e.message_id = i.message_id`;
function rowToPolicy(r: Record<string, unknown>): Policy {
  return {
    id: r.id as number, itemId: r.item_id as string | null, subject: r.subject as PolicySubject, name: r.name as string,
    insurer: r.insurer as string | null, policyNumber: r.policy_number as string | null, startsAt: r.starts_at as string | null,
    endsAt: r.ends_at as string | null, premium: r.premium as number | null, premiumPeriod: r.premium_period as Policy['premiumPeriod'],
    currency: r.currency as string | null, notes: r.notes as string | null, source: r.source as Policy['source'],
    createdAt: r.created_at as string, updatedAt: r.updated_at as string, hasPdf: r.has_pdf === 1,
    docName: (r.doc_name as string | null) ?? null, docDate: (r.doc_date as string | null) ?? null,
    aiPending: r.item_id != null && r.ai_read == null && r.edited_at == null,
  };
}

function fromItem(itemId: string, settings: Settings): (PolicyPatch & { subject: PolicySubject; name: string }) | null {
  const item = getItem(itemId);
  if (!item) return null;
  const f = item.fields;
  const read = readPolicyText([item.text ?? '', f?.description ?? '', f?.category ?? ''].join('\n'));
  return {
    ...read, insurer: read.insurer ?? f?.vendorName?.trim() ?? null, name: SUBJECT_NAME[read.subject],
    startsAt: read.startsAt ?? (item.kind === 'insurance' ? null : f?.issueDate ?? null),
    premium: f?.total ?? null, premiumPeriod: null, currency: f?.total != null ? f.currency ?? settings.currency : null,
  };
}

function insert(itemId: string | null, p: PolicyPatch & { subject: PolicySubject; name: string }, source: Policy['source'], now: Date): number {
  const at = now.toISOString();
  return Number(getDb().prepare(
    `INSERT INTO policies (item_id, subject, name, insurer, policy_number, starts_at, ends_at, premium, premium_period, currency, notes, source, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(itemId, p.subject, p.name, p.insurer ?? null, p.policyNumber ?? null, p.startsAt ?? null, p.endsAt ?? null,
      p.premium ?? null, p.premiumPeriod ?? null, p.currency ?? null, p.notes ?? null, source, at, at).lastInsertRowid);
}

/** Adds a policy for every insurance paper that has none yet (rejected documents aside). Returns how many were added. */
export function syncPolicies(settings: Settings, now: Date): number {
  const ids = getDb().prepare(
    `SELECT id FROM items WHERE kind = 'insurance' AND state != 'dismissed' AND pdf IS NOT NULL
       AND id NOT IN (SELECT item_id FROM policies WHERE item_id IS NOT NULL)`).pluck().all() as string[];
  for (const id of ids) {
    const start = fromItem(id, settings);
    if (start) insert(id, start, 'auto', now);
  }
  return ids.length;
}

/**
 * Looks through the documents again for insurance papers: besides those already marked as such, any document whose
 * text reads like a policy (an insurance paper that names no tax document, or one that prints an insurance period)
 * gets a policy, which the AI then reads. A policy the owner removed stays removed. Returns how many were added.
 */
export function rescanPolicies(settings: Settings, now: Date): number {
  let added = syncPolicies(settings, now);
  const rows = getDb().prepare(
    `SELECT id, text FROM items WHERE kind != 'insurance' AND state != 'dismissed' AND pdf IS NOT NULL AND text IS NOT NULL
       AND id NOT IN (SELECT item_id FROM policies WHERE item_id IS NOT NULL)`).all() as { id: string; text: string }[];
  for (const r of rows) {
    const read = readPolicyText(r.text);
    if (notInvoiceKind(r.text) !== 'insurance' && !(read.startsAt && read.endsAt)) continue;
    const start = fromItem(r.id, settings);
    if (start) { insert(r.id, start, 'auto', now); added++; }
  }
  return added;
}

export function listPolicies(): Policy[] {
  const rows = getDb().prepare(`${SELECT} WHERE p.hidden = 0 ORDER BY COALESCE(p.ends_at, '9999') DESC, p.id DESC`).all();
  return (rows as Record<string, unknown>[]).map(rowToPolicy);
}
export function getPolicy(id: number): Policy | null {
  const r = getDb().prepare(`${SELECT} WHERE p.id = ?`).get(id) as Record<string, unknown> | undefined;
  return r ? rowToPolicy(r) : null;
}
export function policyOfItem(itemId: string): { id: number; hidden: boolean } | null {
  const r = getDb().prepare('SELECT id, hidden FROM policies WHERE item_id = ?').get(itemId) as { id: number; hidden: number } | undefined;
  return r ? { id: r.id, hidden: r.hidden === 1 } : null;
}

/** Adds a document as a policy (or brings back one that was removed). Null: no such document. */
export function addPolicyFromItem(itemId: string, settings: Settings, now: Date): Policy | null {
  const have = policyOfItem(itemId);
  if (have) {
    getDb().prepare('UPDATE policies SET hidden = 0, updated_at = ? WHERE id = ?').run(now.toISOString(), have.id);
    return getPolicy(have.id);
  }
  const start = fromItem(itemId, settings);
  return start ? getPolicy(insert(itemId, start, 'manual', now)) : null;
}
export function addPolicy(p: PolicyPatch & { subject: PolicySubject; name: string }, now: Date): Policy {
  return getPolicy(insert(null, p, 'manual', now))!;
}

const COLUMNS: Record<keyof PolicyPatch, string> = {
  subject: 'subject', name: 'name', insurer: 'insurer', policyNumber: 'policy_number', startsAt: 'starts_at', endsAt: 'ends_at',
  premium: 'premium', premiumPeriod: 'premium_period', currency: 'currency', notes: 'notes',
};
export function updatePolicy(id: number, patch: PolicyPatch, now: Date): Policy | null {
  const before = getPolicy(id);
  if (!before) return null;
  const keys = (Object.keys(patch) as (keyof PolicyPatch)[]).filter((k) => patch[k] !== undefined);
  if (keys.length > 0) {
    // A new end date is a new deadline: the owner is reminded again.
    const again = patch.endsAt !== undefined && patch.endsAt !== before.endsAt ? ', reminded_at = NULL' : '';
    getDb().prepare(`UPDATE policies SET ${keys.map((k) => `${COLUMNS[k]} = ?`).join(', ')}, updated_at = ?, edited_at = ?${again} WHERE id = ?`)
      .run(...keys.map((k) => patch[k] ?? null), now.toISOString(), now.toISOString(), id);
  }
  return getPolicy(id);
}
export function removePolicy(id: number, now: Date): boolean {
  const p = getPolicy(id);
  if (!p) return false;
  if (p.itemId) getDb().prepare('UPDATE policies SET hidden = 1, updated_at = ? WHERE id = ?').run(now.toISOString(), id);
  else getDb().prepare('DELETE FROM policies WHERE id = ?').run(id);
  return true;
}

/** Removes several policies at once (see removePolicy). Returns how many were found. */
export function removePolicies(ids: number[], now: Date): number {
  return getDb().transaction(() => ids.filter((id) => removePolicy(id, now)).length)();
}

// ---------- reading a paper with the AI ----------
/** Papers read per worker pass, so a backlog of old policies does not hold up the documents behind it. */
const AI_READS_PER_PASS = 5;

/**
 * What the AI read, laid over what the patterns found: the AI's value wins where it gave one, the pattern's stays
 * where it said nothing. The name is the AI's when it gave one (the patterns only know the subject's general name).
 */
export function mergeAiPolicy(before: Policy, ai: AiPolicyFields, settings: Settings): PolicyPatch {
  let startsAt = ai.startsAt ?? before.startsAt;
  let endsAt = ai.endsAt ?? before.endsAt;
  if (startsAt && endsAt && startsAt > endsAt) [startsAt, endsAt] = [before.startsAt, before.endsAt];
  const premium = ai.premium ?? before.premium;
  return {
    subject: ai.subject ?? before.subject,
    name: ai.name?.trim() || before.name,
    insurer: ai.insurer?.trim() || before.insurer,
    policyNumber: ai.policyNumber?.trim() || before.policyNumber,
    startsAt, endsAt, premium,
    premiumPeriod: ai.premium != null ? ai.premiumPeriod : before.premiumPeriod,
    currency: premium == null ? null : ai.premium != null ? (ai.currency?.trim().toUpperCase() || settings.currency) : before.currency,
    notes: before.notes ?? (ai.notes?.trim() || null),
  };
}

/**
 * Lets the AI read the papers behind policies it has not read yet (the owner's own edits aside). Returns how many
 * were read. Stops at the first sign the AI is unreachable; those papers are tried again on a later pass. A paper
 * the AI answers nonsense for is marked 'failed' and keeps what the patterns found.
 */
export async function readPoliciesWithAi(ai: AiProvider, settings: Settings, now: Date, limit = AI_READS_PER_PASS): Promise<number> {
  syncPolicies(settings, now);
  const due = getDb().prepare(
    `SELECT id FROM policies WHERE item_id IS NOT NULL AND ai_read IS NULL AND edited_at IS NULL AND hidden = 0
      ORDER BY id LIMIT ?`).pluck().all(limit) as number[];
  let read = 0;
  for (const id of due) {
    const r = await readOnePolicy(ai, settings, now, id);
    if (r === 'unavailable') break;
    if (r === 'done') read++;
  }
  return read;
}

/**
 * The AI reads one policy's paper. 'unavailable': the AI could not be reached (the policy is tried again later);
 * 'failed': nothing to read or nonsense back (it keeps what the patterns found).
 */
async function readOnePolicy(ai: AiProvider, settings: Settings, now: Date, id: number): Promise<'done' | 'failed' | 'unavailable'> {
  const before = getPolicy(id);
  if (!before?.itemId) return 'failed';
  const item = getItem(before.itemId);
  const pdf = getItemPdf(before.itemId);
  const text = item?.text ?? '';
  if (!item || (!text.trim() && !(pdf && ai.supportsPdf))) {
    getDb().prepare(`UPDATE policies SET ai_read = 'failed' WHERE id = ?`).run(id);
    return 'failed';
  }
  let fields: AiPolicyFields;
  try {
    fields = await aiReadPolicy(ai, { text, pdf: pdf ?? undefined, isScan: !text.trim() }, { purpose: 'policy', itemId: before.itemId });
  } catch (e) {
    if (e instanceof AiUnavailableError) return 'unavailable';
    getDb().prepare(`UPDATE policies SET ai_read = 'failed' WHERE id = ?`).run(id);
    return 'failed';
  }
  const p = mergeAiPolicy(before, fields, settings);
  const again = p.endsAt !== before.endsAt ? ', reminded_at = NULL' : '';
  // The owner may have saved the policy while the AI was reading: then theirs stands.
  getDb().prepare(
    `UPDATE policies SET subject = ?, name = ?, insurer = ?, policy_number = ?, starts_at = ?, ends_at = ?, premium = ?,
       premium_period = ?, currency = ?, notes = ?, ai_read = 'done', updated_at = ?${again}
     WHERE id = ? AND edited_at IS NULL`)
    .run(p.subject, p.name, p.insurer ?? null, p.policyNumber ?? null, p.startsAt ?? null, p.endsAt ?? null, p.premium ?? null,
      p.premiumPeriod ?? null, p.currency ?? null, p.notes ?? null, now.toISOString(), id);
  return 'done';
}

/**
 * Reads one document again for insurance: a paper that reads like a policy (or is marked as one) gets its policy if
 * it has none, and the AI reads that policy again unless the owner edited or removed it. Returns the policy's state.
 */
export async function rereadPolicyOfItem(
  itemId: string, ai: AiProvider | null, settings: Settings, now: Date,
): Promise<'none' | 'kept' | 'read' | 'pending' | 'failed'> {
  const item = getItem(itemId);
  if (!item) return 'none';
  let have = policyOfItem(itemId);
  if (!have && item.state !== 'dismissed' && getItemPdf(itemId)) {
    const text = item.text ?? '';
    const read = readPolicyText(text);
    if (item.kind === 'insurance' || notInvoiceKind(text) === 'insurance' || (read.startsAt && read.endsAt)) {
      const start = fromItem(itemId, settings);
      if (start) { insert(itemId, start, 'auto', now); have = policyOfItem(itemId); }
    }
  }
  if (!have) return 'none';
  const p = getDb().prepare('SELECT hidden, edited_at FROM policies WHERE id = ?').get(have.id) as { hidden: number; edited_at: string | null };
  if (p.hidden === 1 || p.edited_at != null) return 'kept';
  getDb().prepare('UPDATE policies SET ai_read = NULL WHERE id = ?').run(have.id);
  if (!ai) return 'pending';
  const r = await readOnePolicy(ai, settings, now, have.id);
  return r === 'done' ? 'read' : r === 'unavailable' ? 'pending' : 'failed';
}
