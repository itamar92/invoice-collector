import { gmailDate, ingestMessage } from '../sources/gmail.js';
import type { GmailSource } from '../sources/gmail.js';
import { recordIngestFailure } from './ingestFailures.js';
import { getEmail, listItems } from './items.js';
import { processItem } from './pipeline.js';
import type { Deps } from './types.js';

/**
 * Insurance papers by mail. The ongoing collection leaves policy mail out on purpose (פוליסה, מסמכי ביטוח… are no
 * expense), so the insurance page stays empty until the owner asks for it: this search looks for mail whose subject
 * or attachment names an insurance paper, with a file attached, and reads what it finds like any other document.
 * A policy paper ends up as an insurance document (and so a policy); anything else found (a receipt from an insurer)
 * goes the ordinary way.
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
  /** Documents found in the read messages. */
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
    for (const it of listItems({ messageId: id, limit: 100 })) {
      r.documents++;
      if (it.state !== 'queued') continue;
      try { await processItem(it.id, deps); } catch { /* recorded on the item; the worker tries again */ }
    }
    onProgress?.(r);
  }
  return r;
}
