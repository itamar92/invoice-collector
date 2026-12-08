import { gmailDate, ingestMessage } from '../sources/gmail.js';
import type { GmailSource } from '../sources/gmail.js';
import { recordIngestFailure } from './ingestFailures.js';
import { getEmail, getItemPdf, listItems, setItemKind, setItemSpace, setItemText, transitionIf } from './items.js';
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
  const after = deps.now();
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
