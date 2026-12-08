import { getDb } from '../db.js';
import { getSettings } from '../settings.js';
import { DONE_LABEL, ingestMessage, isMissedCandidate, missedQuery } from '../sources/gmail.js';
import { knownVendorSenders } from './recipeStore.js';
import type { GmailMessage, GmailSource } from '../sources/gmail.js';
import { recordIngestFailure } from './ingestFailures.js';
import { getEmail, listItems } from './items.js';
import { processItem } from './pipeline.js';
import type { Deps } from './types.js';

export type MissedStatus = 'open' | 'queued' | 'hidden';
export interface MissedRow {
  messageId: string; sender: string | null; subject: string | null; receivedAt: string | null;
  foundAt: string; status: MissedStatus;
}

const clean = (s: string) => s.replace(/["\\]/g, '');

/**
 * Missed-by-label scan (spec §4.5a): messages without any of the user's labels (labelled mail is always collected,
 * whatever it says) whose subject names a tax document (קבלה, חשבונית מס, monthly invoice, "החשבון שלך לחודש…",
 * receipt…) or that come from a known vendor; never חשבונית עסקה, a quote, a policy or an annual report. Needs one. Nothing is processed; unseen ids are recorded as `open`. `after` is YYYY-MM-DD. Returns how
 * many were added.
 */
export async function scanMissed(gmail: GmailSource, after: string): Promise<number> {
  const labels = getSettings().gmailLabels;
  if (labels.length === 0) return 0;
  const without = labels.map((l) => `-label:"${clean(l)}"`).join(' ');
  const known = knownVendorSenders();
  const q = `${missedQuery(known)} ${without} -label:"${DONE_LABEL}" after:${after.replaceAll('-', '/')}`;
  const db = getDb();
  pruneMissed();
  const seen = db.prepare('SELECT 1 FROM missed WHERE message_id = ?').pluck();
  let added = 0;
  // The -label: terms above miss some label names (spaces, dashes…); mail found by label id never counts as missed.
  const labelled = new Set(await gmail.listCandidateMessages({ after: after.replaceAll('-', '/'), labelled: true }));
  for (const id of await gmail.searchMessages(q)) {
    if (labelled.has(id) || getEmail(id) || seen.get(id)) continue;
    const h = await gmail.fetchHeaders(id);
    if (!isMissedCandidate(h.subject, h.sender, known)) continue;
    db.prepare(`INSERT OR IGNORE INTO missed (message_id, sender, subject, received_at, found_at, status)
                VALUES (?, ?, ?, ?, ?, 'open')`)
      .run(id, h.sender, h.subject, h.receivedAt, new Date().toISOString());
    added++;
  }
  return added;
}

/** Open rows an earlier, looser scan let in (חשבונית עסקה, a body-only match…) leave the list. */
export function pruneMissed(): number {
  const db = getDb();
  const rows = db.prepare(`SELECT message_id, subject, sender FROM missed WHERE status = 'open'`).all() as
    { message_id: string; subject: string | null; sender: string | null }[];
  if (rows.length === 0) return 0;
  const known = knownVendorSenders();
  const del = db.prepare('DELETE FROM missed WHERE message_id = ?');
  let n = 0;
  for (const r of rows) if (!isMissedCandidate(r.subject, r.sender, known)) { del.run(r.message_id); n++; }
  return n;
}

/** Prunes first, so rows from an older scan never show (a few open rows: cheap). */
export function listMissed(status?: MissedStatus): MissedRow[] {
  if (status !== 'queued' && status !== 'hidden') pruneMissed();
  const rows = getDb().prepare(
    `SELECT * FROM missed ${status ? 'WHERE status = ?' : ''} ORDER BY received_at DESC, message_id`)
    .all(...(status ? [status] : [])) as Record<string, string | null>[];
  return rows.map((r) => ({
    messageId: r.message_id as string, sender: r.sender, subject: r.subject, receivedAt: r.received_at,
    foundAt: r.found_at as string, status: r.status as MissedStatus,
  }));
}

/** One-click "add to queue": ingests the message as a manual email and runs its new items. */
export async function queueMissed(gmail: GmailSource, id: string, deps: Deps): Promise<void> {
  const row = getDb().prepare('SELECT status FROM missed WHERE message_id = ?').pluck().get(id) as MissedStatus | undefined;
  if (!row) throw new Error(`Unknown missed message: ${id}`);
  if (row === 'queued') return;
  try {
    await ingestMessage(gmail, id, 'manual');
  } catch (e) {
    recordIngestFailure(id, 'manual', e); // stays open; retryIngestFailures marks it queued on success
    return;
  }
  getDb().prepare(`UPDATE missed SET status = 'queued' WHERE message_id = ?`).run(id);
  for (const it of listItems({ messageId: id, limit: 1000 })) {
    if (it.state !== 'queued') continue;
    try { await processItem(it.id, deps); } catch { /* recorded on the item */ }
  }
}

/** Hides every open row at once. Returns how many were hidden. */
export function hideAllMissed(): number {
  return getDb().prepare(`UPDATE missed SET status = 'hidden' WHERE status = 'open'`).run().changes;
}

export function hideMissed(id: string): void {
  getDb().prepare(`UPDATE missed SET status = 'hidden' WHERE message_id = ?`).run(id);
}

// ---------- preview: read the email in the app before queueing or hiding it ----------

const PREVIEW_TTL_MS = 5 * 60_000;
const PREVIEW_MAX = 5;
const previews = new Map<string, { at: number; msg: GmailMessage }>();

/** The whole message, kept a few minutes so its body and attachments don't each refetch it. */
export async function missedMessage(gmail: GmailSource, id: string, now = Date.now()): Promise<GmailMessage> {
  const hit = previews.get(id);
  if (hit && now - hit.at < PREVIEW_TTL_MS) return hit.msg;
  const msg = await gmail.fetchMessage(id);
  previews.delete(id);
  previews.set(id, { at: now, msg });
  while (previews.size > PREVIEW_MAX) previews.delete(previews.keys().next().value as string);
  return msg;
}

export interface MissedAttachment { index: number; name: string; kind: 'pdf' | 'image'; size: number }
export interface MissedPreview {
  messageId: string; sender: string; subject: string; receivedAt: string;
  hasHtml: boolean; attachments: MissedAttachment[];
}

const attachmentsOf = (m: GmailMessage) => [
  ...m.pdfs.map((a) => ({ ...a, kind: 'pdf' as const })),
  ...(m.images ?? []).map((a) => ({ ...a, kind: 'image' as const })),
];

export function previewOf(m: GmailMessage): MissedPreview {
  return {
    messageId: m.id, sender: m.sender, subject: m.subject, receivedAt: m.receivedAt, hasHtml: m.html.trim() !== '',
    attachments: attachmentsOf(m).map((a, index) => ({ index, name: a.name, kind: a.kind, size: a.data.length })),
  };
}

export function attachmentOf(m: GmailMessage, index: number): { name: string; kind: 'pdf' | 'image'; data: Buffer } | null {
  return attachmentsOf(m)[index] ?? null;
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/**
 * The body as a page of its own, for a sandboxed iframe: links open in a new tab, the plain-text part is shown when
 * there is no HTML. Served with a CSP that runs no script and (unless `images`) loads nothing from the web.
 */
export function bodyPage(m: GmailMessage): string {
  const head = '<meta charset="utf-8"><base target="_blank">'
    + '<style>body{margin:0;padding:16px;font-family:system-ui,sans-serif;font-size:14px;color:#1f2937;'
    + 'overflow-wrap:anywhere}img{max-width:100%;height:auto}pre{white-space:pre-wrap;font:inherit;margin:0}</style>';
  if (m.html.trim() !== '') {
    return /<head[^>]*>/i.test(m.html)
      ? m.html.replace(/<head[^>]*>/i, (h) => h + head)
      : `<!doctype html><html><head>${head}</head><body>${m.html}</body></html>`;
  }
  const dir = /[\u0590-\u05FF]/.test(m.text) ? 'rtl' : 'ltr';
  return `<!doctype html><html dir="${dir}"><head>${head}</head><body><pre>${esc(m.text || '')}</pre></body></html>`;
}

export function bodyCsp(images: boolean): string {
  const img = images ? 'data: cid: https: http:' : 'data: cid:';
  return `sandbox allow-popups allow-popups-to-escape-sandbox; default-src 'none'; style-src 'unsafe-inline'; `
    + `img-src ${img}; font-src data:; frame-ancestors 'self'`;
}
