import { getDb } from '../db.js';
import { sendPush } from '../push.js';
import { getSettings, updateSettings } from '../settings.js';
import { getEmail, getItem } from './items.js';

/**
 * In-app notifications. `processed`: an ongoing document finished its run (filed, and sent to accounting when it
 * belongs there). The bell builds its text from `data`; devices that turned on push get a Hebrew message as well.
 */
export type NotificationKind = 'processed' | 'reminder';

export interface NotificationData {
  vendor: string | null; docType: string | null; docNumber: string | null;
  total: number | null; currency: string | null;
  /** Sent to accounting in this run (false: filed only, e.g. a personal supplier or a category not sent). */
  sent: boolean;
  storagePath: string | null;
}

/** A `reminder`: an insurance policy or a warranty is about to end. `url` is the page that shows it. */
export interface ReminderData { what: 'policy' | 'warranty'; name: string; date: string; url: string }

export interface Notification {
  id: number; at: string; kind: NotificationKind; itemId: string | null; data: NotificationData; read: boolean;
  /** Set on a `reminder` (its `data` is then empty). */
  reminder?: ReminderData;
}
const NO_DATA: NotificationData = { vendor: null, docType: null, docNumber: null, total: null, currency: null, sent: false, storagePath: null };

const MAX_KEPT = 500;

/**
 * Records that `itemId` finished processing. Documents of the first import are not announced one by one (there
 * can be hundreds; the import page reports them), and a document is announced only once.
 */
export function notifyProcessed(itemId: string, sent: boolean, now = new Date()): void {
  const item = getItem(itemId);
  if (!item) return;
  if (getEmail(item.messageId)?.mode === 'backfill') return;
  const db = getDb();
  if (db.prepare(`SELECT 1 FROM notifications WHERE item_id = ? AND kind = 'processed'`).get(itemId)) return;
  const f = item.fields;
  const data: NotificationData = {
    vendor: f?.vendorName ?? item.attachmentName ?? null, docType: f?.docType ?? null, docNumber: f?.docNumber ?? null,
    total: f?.total ?? null, currency: f?.currency ?? null, sent, storagePath: item.storagePath,
  };
  db.prepare('INSERT INTO notifications (at, kind, item_id, data_json) VALUES (?, ?, ?, ?)')
    .run(now.toISOString(), 'processed', itemId, JSON.stringify(data));
  db.prepare(`DELETE FROM notifications WHERE id <= (SELECT MAX(id) FROM notifications) - ?`).run(MAX_KEPT);
  const at = now.toISOString();
  if (!db.prepare('SELECT 1 FROM push_subscriptions LIMIT 1').get()) {
    updateSettings({ lastPush: { at, devices: 0, sent: 0, error: null } });
    return;
  }
  void sendPush(pushText(itemId, data))
    .then((r) => { updateSettings({ lastPush: { at, devices: r.devices, sent: r.sent, error: r.errors.join(' · ').slice(0, 300) || null } }); })
    .catch(() => {});
}

/** The device notification (Hebrew; the push service shows it as is). */
function pushText(itemId: string, d: NotificationData) {
  const cloud = getSettings().storageProvider === 'gdrive' ? 'Google Drive' : 'Dropbox';
  const amount = d.total === null ? '' : ` · ${d.currency && d.currency !== 'ILS' ? `${d.total.toFixed(2)} ${d.currency}` : `₪${d.total.toFixed(2)}`}`;
  return {
    title: `חשבונית חדשה: ${d.vendor?.trim() || 'מסמך'}`,
    body: `${d.sent ? `תויקה ב-${cloud} ונשלחה ל-Morning` : `תויקה ב-${cloud}`}${amount}`,
    url: `/items/${itemId}`, tag: `item-${itemId.slice(0, 20)}`,
  };
}

/** How long before the end date the owner is told. */
export const REMIND_DAYS = 30;

/**
 * Once per policy and per warranty: a notification when its end date is within REMIND_DAYS (and not yet passed).
 * Only while the private side is on. `today` is the owner's local date. Returns how many were sent.
 */
export function sendReminders(today: string, now = new Date()): number {
  if (!getSettings().privateSpace) return 0;
  const db = getDb();
  const until = new Date(Date.parse(today) + REMIND_DAYS * 86_400_000).toISOString().slice(0, 10);
  const due: (ReminderData & { table: 'policies' | 'things'; id: number })[] = [
    ...(db.prepare(`SELECT id, name, ends_at AS date FROM policies WHERE hidden = 0 AND reminded_at IS NULL AND ends_at BETWEEN ? AND ?`)
      .all(today, until) as { id: number; name: string; date: string }[])
      .map((r) => ({ ...r, table: 'policies' as const, what: 'policy' as const, url: `/private/insurance#policy-${r.id}` })),
    ...(db.prepare(`SELECT id, name, warranty_until AS date FROM things WHERE hidden = 0 AND reminded_at IS NULL AND warranty_until BETWEEN ? AND ?`)
      .all(today, until) as { id: number; name: string; date: string }[])
      .map((r) => ({ ...r, table: 'things' as const, what: 'warranty' as const, url: `/private/things#thing-${r.id}` })),
  ];
  const push = !!db.prepare('SELECT 1 FROM push_subscriptions LIMIT 1').get();
  for (const { table, id, ...data } of due) {
    db.transaction(() => {
      db.prepare('INSERT INTO notifications (at, kind, item_id, data_json) VALUES (?, ?, NULL, ?)').run(now.toISOString(), 'reminder', JSON.stringify(data));
      db.prepare(`UPDATE ${table} SET reminded_at = ? WHERE id = ?`).run(now.toISOString(), id);
    })();
    if (push) {
      const [y, m, d] = data.date.split('-');
      void sendPush({
        title: data.what === 'policy' ? `ביטוח לחידוש: ${data.name}` : `האחריות מסתיימת: ${data.name}`,
        body: `עד ${d}.${m}.${y}`, url: data.url, tag: `${table}-${id}`,
      }).catch(() => {});
    }
  }
  return due.length;
}

export function listNotifications(limit = 50): Notification[] {
  const rows = getDb().prepare('SELECT * FROM notifications ORDER BY id DESC LIMIT ?').all(limit) as Record<string, unknown>[];
  return rows.map((r) => {
    const base = { id: r.id as number, at: r.at as string, kind: r.kind as NotificationKind, itemId: r.item_id as string | null, read: r.read === 1 };
    const json = JSON.parse(r.data_json as string) as unknown;
    return base.kind === 'reminder' ? { ...base, data: NO_DATA, reminder: json as ReminderData } : { ...base, data: json as NotificationData };
  });
}

export function unreadNotifications(): number {
  return getDb().prepare('SELECT COUNT(*) FROM notifications WHERE read = 0').pluck().get() as number;
}

/** Marks these (or, with no ids, all) notifications read. Returns how many changed. */
export function markNotificationsRead(ids?: number[]): number {
  const db = getDb();
  if (!ids) return db.prepare('UPDATE notifications SET read = 1 WHERE read = 0').run().changes;
  if (ids.length === 0) return 0;
  return db.prepare(`UPDATE notifications SET read = 1 WHERE read = 0 AND id IN (${ids.map(() => '?').join(',')})`)
    .run(...ids).changes;
}

/** Removes these (or, with no ids, all) notifications from the bell. Returns how many were removed. */
export function clearNotifications(ids?: number[]): number {
  const db = getDb();
  if (!ids) return db.prepare('DELETE FROM notifications').run().changes;
  if (ids.length === 0) return 0;
  return db.prepare(`DELETE FROM notifications WHERE id IN (${ids.map(() => '?').join(',')})`).run(...ids).changes;
}
