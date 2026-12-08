import { getDb } from '../db.js';
import { isThingsCategory } from '../defaults/il.js';
import type { Settings } from '../settings.js';
import { SPACE_SQL, getItem } from './items.js';
import type { Space } from './types.js';

/**
 * "My things": what the owner bought and may need to look up years later (which model, when, where, how much, is it
 * still under warranty). A thing usually comes from a document: every filed document in a "things" category gets
 * one by itself, and any document can be added by hand. The owner's edits are kept; a removed thing stays hidden,
 * so it is not added again.
 */
export interface Thing {
  id: number; itemId: string | null; name: string; model: string | null; store: string | null;
  purchasedAt: string | null; price: number | null; currency: string | null; warrantyUntil: string | null;
  notes: string | null; source: 'auto' | 'manual'; createdAt: string; updatedAt: string;
  /** The document's side and whether its file can be opened; null for a thing with no document. */
  space: Space | null; hasPdf: boolean; category: string | null;
}
export interface ThingPatch {
  name?: string; model?: string | null; store?: string | null; purchasedAt?: string | null; price?: number | null;
  currency?: string | null; warrantyUntil?: string | null; notes?: string | null;
}

const SELECT = `SELECT t.*, i.pdf IS NOT NULL AS has_pdf, json_extract(i.fields_json, '$.category') AS category,
  (SELECT ${SPACE_SQL} FROM items WHERE items.id = t.item_id) AS space
  FROM things t LEFT JOIN items i ON i.id = t.item_id`;

function rowToThing(r: Record<string, unknown>): Thing {
  return {
    id: r.id as number, itemId: r.item_id as string | null, name: r.name as string, model: r.model as string | null,
    store: r.store as string | null, purchasedAt: r.purchased_at as string | null, price: r.price as number | null,
    currency: r.currency as string | null, warrantyUntil: r.warranty_until as string | null, notes: r.notes as string | null,
    source: r.source as Thing['source'], createdAt: r.created_at as string, updatedAt: r.updated_at as string,
    space: r.space as Space | null, hasPdf: r.has_pdf === 1, category: r.category as string | null,
  };
}

/** What a document says about the thing bought, as a starting point the owner can correct. */
function fromItem(itemId: string, settings: Settings): Required<Omit<ThingPatch, 'model' | 'warrantyUntil' | 'notes'>> | null {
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
    `INSERT INTO things (item_id, name, model, store, purchased_at, price, currency, warranty_until, notes, source, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(itemId, p.name, p.model ?? null, p.store ?? null, p.purchasedAt ?? null, p.price ?? null, p.currency ?? null,
      p.warrantyUntil ?? null, p.notes ?? null, source, at, at).lastInsertRowid);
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

/** The thing made from a document, if any: `hidden` when the owner removed it. */
export function thingOfItem(itemId: string): { id: number; hidden: boolean } | null {
  const r = getDb().prepare('SELECT id, hidden FROM things WHERE item_id = ?').get(itemId) as { id: number; hidden: number } | undefined;
  return r ? { id: r.id, hidden: r.hidden === 1 } : null;
}

/** Adds a document to "my things" (or brings back one that was removed). Null: no such document. */
export function addThingFromItem(itemId: string, settings: Settings, now: Date): Thing | null {
  const have = thingOfItem(itemId);
  if (have) {
    getDb().prepare('UPDATE things SET hidden = 0, updated_at = ? WHERE id = ?').run(now.toISOString(), have.id);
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
  name: 'name', model: 'model', store: 'store', purchasedAt: 'purchased_at', price: 'price', currency: 'currency',
  warrantyUntil: 'warranty_until', notes: 'notes',
};

export function updateThing(id: number, patch: ThingPatch, now: Date): Thing | null {
  const keys = (Object.keys(patch) as (keyof ThingPatch)[]).filter((k) => patch[k] !== undefined);
  if (keys.length > 0) {
    // A new warranty date is a new deadline: the owner is reminded again.
    const again = patch.warrantyUntil !== undefined && patch.warrantyUntil !== getThing(id)?.warrantyUntil ? ', reminded_at = NULL' : '';
    getDb().prepare(`UPDATE things SET ${keys.map((k) => `${COLUMNS[k]} = ?`).join(', ')}, updated_at = ?${again} WHERE id = ?`)
      .run(...keys.map((k) => patch[k] ?? null), now.toISOString(), id);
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
