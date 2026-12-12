import { gmailDate, ingestMessage } from '../sources/gmail.js';
import type { GmailSource } from '../sources/gmail.js';
import { recordIngestFailure } from './ingestFailures.js';
import { getDb } from '../db.js';
import { getEmail, getItemPdf, listItems, setItemKind, setItemSpace, setItemText, SPACE_SQL, transitionIf, UPLOAD_PREFIX } from './items.js';
import { changeItemSpace } from './pipeline.js';
import { mentionsInsurance } from './notInvoice.js';
import { extractPdfText } from './pdfText.js';
import { readPolicyText } from './policies.js';
import type { Deps } from './types.js';

/**
 * Insurance papers by mail. The ongoing collection leaves policy mail out on purpose (פוליסה, מסמכי ביטוח… are no
 * expense), so the insurance page stays empty until the owner asks for it: this search looks for mail whose subject
 * or attachment names an insurance paper, with a file attached. What it finds belongs to the private side only: a
 * paper about insurance (a policy, a renewal, an insurer's receipt) is kept as a private insurance document (and so a
 * policy, grouped on the page with the others of its policy number); anything else is set aside, never sent through
 * the ordinary (business) way. Mail the ongoing collection already read is left as it is.
 */
const SUBJECT_TERMS = [
  'פוליסה', 'פוליסת', 'פוליסות', 'ביטוח', 'מסמכי ביטוח', 'רשימת ביטוח', 'דף פרטי ביטוח', 'חידוש ביטוח', 'הצעת ביטוח',
  'insurance', 'policy schedule', 'insurance policy',
];
const FILE_TERMS = ['פוליסה', 'פוליסת', 'ביטוח', 'policy', 'insurance'];
const term = (s: string) => (/\s/.test(s) ? `"${s}"` : s);

/** How far back the search goes; a policy is usually renewed every year. */
export const INSURANCE_MAIL_YEARS = 3;
/** Most messages read in one search, so a mailbox full of insurer newsletters does not run for hours. */
export const INSURANCE_MAIL_MAX = 150;

export function insuranceMailQuery(after: Date): string {
  return `(subject:(${SUBJECT_TERMS.map(term).join(' OR ')}) OR filename:(${FILE_TERMS.join(' OR ')})) has:attachment`
    + ` -in:sent -in:chats -in:spam -in:trash after:${gmailDate(after)}`;
}

export interface InsuranceMailResult {
  /** Messages the search matched. */
  matched: number;
  /** Of those, read in now (the others were collected before). */
  added: number;
  /** Insurance documents kept from the read messages (on the private side). */
  documents: number;
  /** Messages that could not be read (left for the ordinary retry of failed mail). */
  failed: number;
}

/** Searches the mailbox for insurance papers, reads each new message and runs its documents right away. */
export async function searchInsuranceMail(
  gmail: GmailSource, deps: Deps, onProgress?: (r: InsuranceMailResult) => void,
): Promise<InsuranceMailResult> {
  const after = new Date(deps.now()); // a copy: the clock's own date is not changed
  after.setUTCFullYear(after.getUTCFullYear() - INSURANCE_MAIL_YEARS);
  const ids = await gmail.searchMessages(insuranceMailQuery(after));
  const fresh = ids.filter((id) => !getEmail(id)).slice(0, INSURANCE_MAIL_MAX);
  const r: InsuranceMailResult = { matched: ids.length, added: 0, documents: 0, failed: 0 };
  onProgress?.(r);
  for (const id of fresh) {
    try {
      const got = await ingestMessage(gmail, id, 'manual');
      if (got.skipped) continue;
    } catch (e) {
      recordIngestFailure(id, 'manual', e);
      r.failed++;
      onProgress?.(r);
      continue;
    }
    r.added++;
    const items = listItems({ messageId: id, limit: 100 });
    // Private before anything else reads them, so no step ever treats them as business documents.
    for (const it of items) setItemSpace(it.id, 'private');
    for (const it of items) if (await keepIfInsurance(it.id, deps)) r.documents++;
    onProgress?.(r);
  }
  return r;
}

/**
 * One document of an insurance mail: kept as a private insurance paper when it is about insurance (a scan, which
 * has no words to tell, is kept too: the AI reads it as a policy), else set aside. False: set aside.
 */
async function keepIfInsurance(id: string, deps: Deps): Promise<boolean> {
  const pdf = getItemPdf(id);
  if (!pdf) {
    transitionIf(id, 'needs_attention', 'dismissed', undefined, 'insurance_mail:no_document');
    return false;
  }
  let doc: { text: string; isScan: boolean };
  try {
    doc = await (deps.extractText ?? extractPdfText)(pdf);
  } catch {
    transitionIf(id, 'queued', 'dismissed', undefined, 'insurance_mail:unreadable');
    return false;
  }
  const read = readPolicyText(doc.text);
  const insurance = doc.isScan || !doc.text.trim() || mentionsInsurance(doc.text) || !!read.policyNumber || !!(read.startsAt && read.endsAt);
  if (!insurance) {
    transitionIf(id, 'queued', 'dismissed', undefined, 'insurance_mail:not_insurance');
    return false;
  }
  setItemText(id, doc.text);
  setItemKind(id, 'insurance');
  return transitionIf(id, 'queued', 'ignored', undefined, 'not_invoice:insurance; insurance_mail');
}

// ---------- insurance papers an earlier search left on the business side ----------
/**
 * Before the search kept to the private side, what it read went the ordinary way, so insurance papers and insurers'
 * receipts could end up as business documents. A leftover: a business document that is an insurance paper, or that
 * came from mail read by hand (not the ongoing collection, not an upload) whose subject or file name is insurance's.
 */
export interface InsuranceLeftover {
  id: string; name: string; subject: string | null; date: string | null; state: string;
  /** Filed in the business folder (the file moves with it). */
  filed: boolean;
  /** Already sent to accounting: moving does not take it back there. */
  sent: boolean;
}
const LOWER_TERMS = [...SUBJECT_TERMS, ...FILE_TERMS].map((x) => x.toLowerCase());
const namesInsurance = (s: string | null) => !!s && LOWER_TERMS.some((x) => s.toLowerCase().includes(x));

export function insuranceLeftovers(): InsuranceLeftover[] {
  const rows = getDb().prepare(
    `SELECT items.id, items.attachment_name, items.state, items.kind, items.storage_path, items.accounting_ref,
       json_extract(items.fields_json, '$.vendorName') AS vendor, e.subject, e.mode, e.received_at, items.created_at
     FROM items LEFT JOIN emails e ON e.message_id = items.message_id
     WHERE ${SPACE_SQL} = 'business' AND items.state != 'dismissed'
       AND (items.kind = 'insurance' OR (e.mode = 'manual' AND items.message_id NOT LIKE ?))
     ORDER BY COALESCE(e.received_at, items.created_at) DESC`).all(`${UPLOAD_PREFIX}%`) as Record<string, string | null>[];
  return rows
    .filter((r) => r.kind === 'insurance' || namesInsurance(r.subject) || namesInsurance(r.attachment_name))
    .map((r) => ({
      id: r.id!, name: r.vendor || r.attachment_name || r.subject || r.id!, subject: r.subject, date: r.received_at ?? r.created_at,
      state: r.state!, filed: !!r.storage_path, sent: !!r.accounting_ref,
    }));
}

export interface LeftoverMove { moved: number; filesMoved: number; sentBefore: number; failed: number }
/** Moves the given leftovers (only those still leftovers) to the private side, their filed copies with them. */
export async function moveInsuranceLeftovers(ids: string[], deps: Deps | null): Promise<LeftoverMove> {
  const open = new Set(insuranceLeftovers().map((l) => l.id));
  const r: LeftoverMove = { moved: 0, filesMoved: 0, sentBefore: 0, failed: 0 };
  for (const id of ids) {
    if (!open.has(id)) continue;
    try {
      const got = await changeItemSpace(id, 'private', deps);
      r.moved++;
      if (got.moved) r.filesMoved++;
      if (got.sentBefore) r.sentBefore++;
    } catch {
      r.failed++;
    }
  }
  return r;
}
