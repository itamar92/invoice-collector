import { getDb } from '../db.js';
import type { AiThings } from '../ai/prompts.js';
import { AiUnavailableError, aiReadThings, type AiProvider } from '../ai/provider.js';
import { isThingsCategory } from '../defaults/il.js';
import type { Settings } from '../settings.js';
import { SPACE_SQL, getItem, getItemPdf } from './items.js';
import type { Space } from './types.js';

/**
 * "My things": what the owner bought and may need to look up years later (which model, when, where, how much, is it
 * still under warranty). A thing usually comes from a document: every filed document in a "things" category gets
 * one by itself, and any document can be added by hand. When an AI is set up it then splits the document into the
 * things it bought (readThingsWithAi): an invoice for a keyboard, a mouse and a vacuum cleaner becomes three things,
 * each named for itself. The owner's edits are kept; a removed thing stays hidden, so it is not added again.
 */
export interface Thing {
  id: number; itemId: string | null; name: string; maker: string | null; model: string | null; store: string | null;
  purchasedAt: string | null; price: number | null; currency: string | null; warrantyUntil: string | null;
  notes: string | null; tags: string[]; source: 'auto' | 'manual'; createdAt: string; updatedAt: string;
  /** The document's side and whether its file can be opened; null for a thing with no document. */
  space: Space | null; hasPdf: boolean; category: string | null;
  /** Made from a document the AI has not split into its items yet (it will, on the worker's next pass). */
  aiPending: boolean;
  /** The AI could not split its document (nothing readable, or nonsense back): it keeps the document's one card. */
  aiFailed: boolean;
}
export interface ThingPatch {
  name?: string; maker?: string | null; model?: string | null; store?: string | null; purchasedAt?: string | null; price?: number | null;
  currency?: string | null; warrantyUntil?: string | null; notes?: string | null; tags?: string[];
}

// ---------- tags ----------
/** Tags offered from the start; the owner's own come on top, by being put on a thing. */
export const DEFAULT_THING_TAGS: readonly string[] = [
  'מחשבים', 'טלפונים', 'אלקטרוניקה', 'מוצרי חשמל', 'מטבח', 'ריהוט', 'כלי עבודה', 'כלי נגינה', 'ספורט', 'רכב', 'משרד', 'ילדים',
];
const MAX_TAGS = 8;
/** Trimmed, single-spaced, at most 40 characters each, no repeats (case aside), at most 8. */
export function cleanTags(tags: string[]): string[] {
  const out: string[] = [];
  for (const raw of tags) {
    const tag = raw.replace(/\s+/g, ' ').trim().slice(0, 40);
    if (tag && !out.some((x) => x.toLowerCase() === tag.toLowerCase())) out.push(tag);
  }
  return out.slice(0, MAX_TAGS);
}
function parseTags(v: unknown): string[] {
  try { const a = JSON.parse(String(v ?? '[]')) as unknown; return Array.isArray(a) ? a.filter((x): x is string => typeof x === 'string') : []; } catch { return []; }
}
/** Every tag there is: the defaults, then the ones the owner (or the AI) put on things, by name. */
export function listThingTags(): string[] {
  const used = (getDb().prepare(`SELECT DISTINCT j.value FROM things, json_each(things.tags) j WHERE things.hidden = 0`).pluck().all() as string[]);
  const extra = used.filter((x) => !DEFAULT_THING_TAGS.some((d) => d.toLowerCase() === x.toLowerCase())).sort((a, b) => a.localeCompare(b, 'he'));
  return [...DEFAULT_THING_TAGS, ...extra];
}

const SELECT = `SELECT t.*, i.pdf IS NOT NULL AS has_pdf, json_extract(i.fields_json, '$.category') AS category,
  (SELECT ${SPACE_SQL} FROM items WHERE items.id = t.item_id) AS space
  FROM things t LEFT JOIN items i ON i.id = t.item_id`;

function rowToThing(r: Record<string, unknown>): Thing {
  return {
    id: r.id as number, itemId: r.item_id as string | null, name: r.name as string, maker: r.maker as string | null, model: r.model as string | null,
    store: r.store as string | null, purchasedAt: r.purchased_at as string | null, price: r.price as number | null,
    currency: r.currency as string | null, warrantyUntil: r.warranty_until as string | null, notes: r.notes as string | null,
    tags: parseTags(r.tags),
    source: r.source as Thing['source'], createdAt: r.created_at as string, updatedAt: r.updated_at as string,
    space: r.space as Space | null, hasPdf: r.has_pdf === 1, category: r.category as string | null,
    aiPending: r.item_id != null && r.ai_read == null && r.edited_at == null && r.hidden === 0,
    aiFailed: r.item_id != null && r.ai_read === 'failed' && r.edited_at == null && r.hidden === 0,
  };
}

/** What a document says about the thing bought, as a starting point the owner can correct. */
function fromItem(itemId: string, settings: Settings): Required<Omit<ThingPatch, 'maker' | 'model' | 'warrantyUntil' | 'notes' | 'tags'>> | null {
  const item = getItem(itemId);
  if (!item) return null;
  const f = item.fields;
  return {
    name: f?.description?.trim() || f?.vendorName?.trim() || item.attachmentName || '—',
    store: f?.vendorName?.trim() || null, purchasedAt: f?.issueDate ?? null, price: f?.total ?? null,
    currency: f?.currency ?? (f?.total != null ? settings.currency : null),
  };
}

function insert(itemId: string | null, p: ThingPatch & { name: string }, source: Thing['source'], now: Date): number {
  const at = now.toISOString();
  return Number(getDb().prepare(
    `INSERT INTO things (item_id, name, maker, model, store, purchased_at, price, currency, warranty_until, notes, tags, source, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(itemId, p.name, p.maker ?? null, p.model ?? null, p.store ?? null, p.purchasedAt ?? null, p.price ?? null, p.currency ?? null,
      p.warrantyUntil ?? null, p.notes ?? null, JSON.stringify(cleanTags(p.tags ?? [])), source, at, at).lastInsertRowid);
}

/** Adds a thing for every filed expense in a "things" category that has none yet. Returns how many were added. */
export function syncThings(settings: Settings, now: Date): number {
  const names = settings.categories.filter(isThingsCategory).map((c) => c.name);
  if (names.length === 0) return 0;
  const ids = getDb().prepare(
    `SELECT id FROM items WHERE state IN ('stored', 'done') AND kind = 'expense'
       AND json_extract(fields_json, '$.category') IN (${names.map(() => '?').join(',')})
       AND id NOT IN (SELECT item_id FROM things WHERE item_id IS NOT NULL)`).pluck().all(...names) as string[];
  for (const id of ids) {
    const start = fromItem(id, settings);
    if (start) insert(id, start, 'auto', now);
  }
  return ids.length;
}

export function listThings(): Thing[] {
  const rows = getDb().prepare(`${SELECT} WHERE t.hidden = 0 ORDER BY COALESCE(t.purchased_at, t.created_at) DESC, t.id DESC`).all();
  return (rows as Record<string, unknown>[]).map(rowToThing);
}

export function getThing(id: number): Thing | null {
  const r = getDb().prepare(`${SELECT} WHERE t.id = ?`).get(id) as Record<string, unknown> | undefined;
  return r ? rowToThing(r) : null;
}

/**
 * The things made from a document, if any: `id` is the first one still listed (else the first), `hidden` when the
 * owner removed them all, `count` how many are listed.
 */
export function thingOfItem(itemId: string): { id: number; hidden: boolean; count: number } | null {
  const rows = getDb().prepare('SELECT id, hidden FROM things WHERE item_id = ? ORDER BY id').all(itemId) as { id: number; hidden: number }[];
  if (rows.length === 0) return null;
  const shown = rows.filter((r) => r.hidden === 0);
  return { id: (shown[0] ?? rows[0]!).id, hidden: shown.length === 0, count: shown.length };
}

/** Adds a document to "my things" (or brings back the things removed from it). Null: no such document. */
export function addThingFromItem(itemId: string, settings: Settings, now: Date): Thing | null {
  const have = thingOfItem(itemId);
  if (have) {
    getDb().prepare('UPDATE things SET hidden = 0, updated_at = ? WHERE item_id = ?').run(now.toISOString(), itemId);
    return getThing(have.id);
  }
  const start = fromItem(itemId, settings);
  return start ? getThing(insert(itemId, start, 'manual', now)) : null;
}

/** A thing with no document behind it, typed in by the owner. */
export function addThing(p: ThingPatch & { name: string }, now: Date): Thing {
  return getThing(insert(null, p, 'manual', now))!;
}

const COLUMNS: Record<keyof ThingPatch, string> = {
  name: 'name', maker: 'maker', model: 'model', store: 'store', purchasedAt: 'purchased_at', price: 'price', currency: 'currency',
  warrantyUntil: 'warranty_until', notes: 'notes', tags: 'tags',
};
const toColumn = (k: keyof ThingPatch, v: ThingPatch[keyof ThingPatch]) => (k === 'tags' ? JSON.stringify(cleanTags((v as string[] | undefined) ?? [])) : v ?? null);

export function updateThing(id: number, patch: ThingPatch, now: Date): Thing | null {
  const keys = (Object.keys(patch) as (keyof ThingPatch)[]).filter((k) => patch[k] !== undefined);
  if (keys.length > 0) {
    // A new warranty date is a new deadline: the owner is reminded again.
    const again = patch.warrantyUntil !== undefined && patch.warrantyUntil !== getThing(id)?.warrantyUntil ? ', reminded_at = NULL' : '';
    getDb().prepare(`UPDATE things SET ${keys.map((k) => `${COLUMNS[k]} = ?`).join(', ')}, updated_at = ?, edited_at = ?${again} WHERE id = ?`)
      .run(...keys.map((k) => toColumn(k, patch[k])), now.toISOString(), now.toISOString(), id);
  }
  return getThing(id);
}

/** Takes a thing off the list. One made from a document is kept hidden, so the next sync does not add it again. */
export function removeThing(id: number, now: Date): boolean {
  const t = getThing(id);
  if (!t) return false;
  if (t.itemId) getDb().prepare('UPDATE things SET hidden = 1, updated_at = ? WHERE id = ?').run(now.toISOString(), id);
  else getDb().prepare('DELETE FROM things WHERE id = ?').run(id);
  return true;
}

// ---------- splitting a document into its things with the AI ----------
/** Documents split per worker pass, so a backlog of old purchases does not hold up the documents behind it. */
const AI_READS_PER_PASS = 5;
/** Documents being split right now (worker and a rescan may run at once): each is split by one of them only. */
const reading = new Set<string>();

const addMonths = (date: string, months: number): string => {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() + months);
  return d.toISOString().slice(0, 10);
};
const sameName = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/**
 * Lays what the AI listed over a document's things. The things the owner saved or removed stay as they are, and a
 * listed thing with the same name as one of them is not added again; the others are replaced by the AI's list,
 * reusing their rows (and ids) in order. Nothing listed: the document's thing stays as it was.
 */
export function applyAiThings(itemId: string, ai: AiThings, settings: Settings, now: Date): number {
  const db = getDb();
  const rows = db.prepare('SELECT id, name, hidden, edited_at FROM things WHERE item_id = ? ORDER BY id')
    .all(itemId) as { id: number; name: string; hidden: number; edited_at: string | null }[];
  const kept = rows.filter((r) => r.hidden === 1 || r.edited_at != null);
  const free = rows.filter((r) => !kept.includes(r));
  const start = fromItem(itemId, settings);
  const at = now.toISOString();
  const done = (ids: number[]) => {
    if (ids.length) db.prepare(`UPDATE things SET ai_read = 'done' WHERE id IN (${ids.map(() => '?').join(',')})`).run(...ids);
  };
  const listed = ai.items.filter((x) => !kept.some((k) => sameName(k.name, x.name)));
  if (!start || listed.length === 0) { done(free.map((r) => r.id)); return 0; }
  const known = listThingTags();
  db.transaction(() => {
    listed.forEach((x, i) => {
      const qty = x.quantity && x.quantity > 1 ? x.quantity : null;
      const p = {
        tags: x.tags.map((tag) => known.find((k) => k.toLowerCase() === tag.trim().toLowerCase()) ?? tag),
        name: x.name.trim().slice(0, 200), maker: x.maker?.trim().slice(0, 200) || null, model: x.model?.trim() || null, store: start.store, purchasedAt: start.purchasedAt,
        price: x.price ?? (listed.length === 1 ? start.price : null),
        currency: x.price != null ? start.currency ?? settings.currency : listed.length === 1 ? start.currency : null,
        warrantyUntil: x.warrantyMonths && start.purchasedAt ? addMonths(start.purchasedAt, x.warrantyMonths) : null,
        notes: [qty ? `כמות: ${qty}` : null, x.notes?.trim() || null].filter(Boolean).join('\n') || null,
      };
      const row = free[i];
      if (row) {
        db.prepare(
          `UPDATE things SET name = ?, maker = ?, model = ?, store = ?, purchased_at = ?, price = ?, currency = ?, warranty_until = ?,
             notes = ?, tags = ?, ai_read = 'done', updated_at = ?, reminded_at = NULL WHERE id = ? AND edited_at IS NULL`)
          .run(p.name, p.maker, p.model, p.store, p.purchasedAt, p.price, p.currency, p.warrantyUntil, p.notes, JSON.stringify(cleanTags(p.tags)), at, row.id);
      } else {
        db.prepare(`UPDATE things SET ai_read = 'done' WHERE id = ?`).run(insert(itemId, p, 'auto', now));
      }
    });
    const extra = free.slice(listed.length).map((r) => r.id);
    if (extra.length) db.prepare(`DELETE FROM things WHERE id IN (${extra.map(() => '?').join(',')}) AND edited_at IS NULL`).run(...extra);
  })();
  return listed.length;
}

/**
 * Lets the AI split the documents behind things it has not read yet into the things each one bought. Returns how
 * many documents were read. Stops at the first sign the AI is unreachable; those documents are tried again on a
 * later pass. A document the AI answers nonsense for is marked 'failed' and keeps its one thing.
 */
export async function readThingsWithAi(ai: AiProvider, settings: Settings, now: Date, limit = AI_READS_PER_PASS): Promise<number> {
  syncThings(settings, now);
  const due = (getDb().prepare(
    `SELECT item_id FROM things WHERE item_id IS NOT NULL AND ai_read IS NULL AND edited_at IS NULL AND hidden = 0
      GROUP BY item_id ORDER BY MIN(id)`).pluck().all() as string[]).filter((id) => !reading.has(id)).slice(0, limit);
  let read = 0;
  for (const itemId of due) {
    const r = await readItemThings(ai, settings, now, itemId);
    if (r === 'unavailable') break;
    if (r === 'done') read++;
  }
  return read;
}

/**
 * The AI splits one document into the things it bought. 'busy': another reader has it right now; 'unavailable':
 * the AI could not be reached (tried again later); 'failed': nothing to read or nonsense back (it keeps its one thing).
 */
async function readItemThings(ai: AiProvider, settings: Settings, now: Date, itemId: string): Promise<'done' | 'failed' | 'unavailable' | 'busy'> {
  if (reading.has(itemId)) return 'busy';
  reading.add(itemId);
  try {
    const item = getItem(itemId);
    const pdf = getItemPdf(itemId);
    const text = item?.text ?? '';
    if (!item || (!text.trim() && !(pdf && ai.supportsPdf))) {
      getDb().prepare(`UPDATE things SET ai_read = 'failed' WHERE item_id = ? AND ai_read IS NULL`).run(itemId);
      return 'failed';
    }
    let listed: AiThings;
    try {
      listed = await aiReadThings(ai, { text, pdf: pdf ?? undefined, isScan: !text.trim(), tags: listThingTags() }, { purpose: 'things', itemId });
    } catch (e) {
      if (e instanceof AiUnavailableError) return 'unavailable';
      getDb().prepare(`UPDATE things SET ai_read = 'failed' WHERE item_id = ? AND ai_read IS NULL`).run(itemId);
      return 'failed';
    }
    applyAiThings(itemId, listed, settings, now);
    return 'done';
  } finally {
    reading.delete(itemId);
  }
}

/**
 * Reads one document's things again: the ones the owner has not saved or removed are split anew by the AI.
 * Returns what happened ('none': the document has no things to read again).
 */
export async function rereadThingsOfItem(
  itemId: string, ai: AiProvider | null, settings: Settings, now: Date,
): Promise<'none' | 'read' | 'pending' | 'failed'> {
  syncThings(settings, now);
  const n = getDb().prepare('UPDATE things SET ai_read = NULL WHERE item_id = ? AND hidden = 0 AND edited_at IS NULL').run(itemId).changes;
  if (n === 0) return 'none';
  if (!ai) return 'pending';
  const r = await readItemThings(ai, settings, now, itemId);
  return r === 'done' ? 'read' : r === 'failed' ? 'failed' : 'pending';
}

/**
 * Splits one document's things right away, when it has any the AI has not read yet (a document just uploaded or just
 * added by hand), instead of waiting for the worker's next pass. Also picks up the document itself when it was just
 * filed in a "things" category. 'none': nothing of it waits for the AI.
 */
export async function splitThingsOfItemNow(
  itemId: string, ai: AiProvider, settings: Settings, now: Date,
): Promise<'none' | 'read' | 'pending' | 'failed'> {
  syncThings(settings, now);
  const due = getDb().prepare(
    'SELECT 1 FROM things WHERE item_id = ? AND ai_read IS NULL AND edited_at IS NULL AND hidden = 0 LIMIT 1').get(itemId);
  if (!due) return 'none';
  const r = await readItemThings(ai, settings, now, itemId);
  return r === 'done' ? 'read' : r === 'failed' ? 'failed' : 'pending';
}

/** How many documents still wait for the AI to split them. */
export function thingsAiPending(): number {
  return getDb().prepare(
    `SELECT COUNT(DISTINCT item_id) FROM things WHERE item_id IS NOT NULL AND ai_read IS NULL AND edited_at IS NULL AND hidden = 0`)
    .pluck().get() as number;
}

/**
 * Looks through the documents again for things bought: adds the ones filed since, and has the AI split again every
 * document's things the owner has not saved or removed (so a document read before items were split gets one card per
 * item; what the owner saved or removed stays as it is).
 * Returns how many documents were added and how many now wait for the AI.
 */
export function rescanThings(settings: Settings, now: Date): { added: number; pending: number } {
  const added = syncThings(settings, now);
  getDb().prepare(
    'UPDATE things SET ai_read = NULL WHERE item_id IS NOT NULL AND hidden = 0 AND edited_at IS NULL').run();
  return { added, pending: thingsAiPending() };
}
