/**
 * The public demo (/demo): the real app's screens on an in-browser stand-in for the server. Reads come from
 * snapshot.json (captured from the seeded demo server by scripts/snapshot-demo.ts, synthetic data only); the
 * owner's decisions change that copy in memory, so the demo reacts like the real thing and a reload starts over.
 * Nothing here talks to a server: no login, no account, nothing saved.
 */
import { ApiError, setDemoMode } from '../api.js';
import type {
  AccountantPackage, AccountantRow, AppNotification, CurrencyTotal, ExtractedFields, Item, ItemDetail, ItemSort,
  ItemState, MissedRow, Policy, SettingsResponse, Space, Stats, Summary, Thing, Vendor,
} from '../api.js';
import raw from './snapshot.json';

type Json = Record<string, unknown>;
const DAY = 86_400_000;

// ---------- the snapshot, its dates moved to today ----------

/** Whole days since capture: every date in the snapshot moves by this much, so "3 days ago" stays 3 days ago. */
const shiftDays = Math.max(0, Math.round((Date.now() - Date.parse((raw as Json).capturedAt as string)) / DAY));
const ISO = /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}:\d{2}(\.\d+)?Z)?$/;
function shift<T>(v: T): T {
  if (typeof v === 'string' && ISO.test(v) && shiftDays) {
    const d = new Date(Date.parse(v.length === 10 ? `${v}T12:00:00Z` : v) + shiftDays * DAY).toISOString();
    return (v.length === 10 ? d.slice(0, 10) : d) as T;
  }
  if (Array.isArray(v)) return v.map(shift) as T;
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, shift(x)])) as T;
  return v;
}
const snap = shift(structuredClone(raw)) as unknown as Json & {
  items: Item[]; worth: string[]; details: Record<string, ItemDetail>; recipes: Record<string, unknown>;
  missedPreviews: Record<string, unknown>;
};
const g = <T>(k: string): T => structuredClone(snap[k]) as T;

const db = {
  me: g<Json>('/api/me'),
  settings: g<SettingsResponse>('/api/settings'),
  items: snap.items,
  details: snap.details,
  worth: new Set(snap.worth),
  vendors: g<Vendor[]>('/api/vendors'),
  things: g<{ things: Thing[]; tags: string[] }>('/api/things'),
  policies: g<{ policies: Policy[] }>('/api/policies').policies,
  missed: g<MissedRow[]>('/api/missed'),
  ingestFailures: g<{ error: string }[]>('/api/ingest-failures').map((f) => ({ ...f, error: 'Gmail 503: השירות לא זמין זמנית, ננסה שוב בריצה הבאה' })),
  accountant: g<{ presets: unknown[]; packages: AccountantPackage[] }>('/api/accountant'),
  backfill: g<Json>('/api/backfill'),
  notifications: [] as AppNotification[],
  lastTickAt: new Date(Date.now() - 4 * 60_000).toISOString(),
};

const nowIso = () => new Date().toISOString();
const daysAgo = (n: number) => new Date(Date.now() - n * DAY).toISOString();
let nextNotif = 1;
function notify(n: Omit<AppNotification, 'id' | 'read'> & { read?: boolean }) {
  db.notifications.unshift({ read: false, ...n, id: nextNotif++ });
}

// A few things that "just happened", so the bell has something to show.
{
  const filed = db.items.filter((i) => i.state === 'done' && i.fields).slice(0, 3);
  filed.forEach((i, k) => notify({
    at: daysAgo(0.02 + k * 0.4), kind: 'processed', itemId: i.id, read: k > 0,
    data: { vendor: i.fields!.vendorName, docType: i.fields!.docType, docNumber: i.fields!.docNumber, total: i.fields!.total, currency: i.fields!.currency, sent: true, storagePath: i.storagePath },
  }));
  const car = db.policies.find((p) => p.subject === 'car' && p.endsAt && Date.parse(p.endsAt) > Date.now());
  if (car) notify({ at: daysAgo(0.1), kind: 'reminder', itemId: null, reminder: { what: 'policy', name: car.name, date: car.endsAt!, url: '/private/insurance' }, data: { vendor: null, docType: null, docNumber: null, total: null, currency: null, sent: false, storagePath: null } });
}

// ---------- helpers over the items ----------

const docDate = (i: Item) => i.fields?.issueDate ?? i.createdAt.slice(0, 10);
const listShape = (d: ItemDetail): Item => {
  const { events: _e, emailMode: _m, aiUsage: _a, thing: _t, policy: _p, ...rest } = d;
  return rest;
};
function itemOr404(id: string): ItemDetail {
  const d = db.details[id];
  if (!d) throw new ApiError(404, 'item_not_found');
  return d;
}
/** Applies a change to one item (list and detail alike), recording the state change on its timeline. */
function patchItem(id: string, patch: Partial<ItemDetail>, note: string | null = null): ItemDetail {
  const d = itemOr404(id);
  if (patch.state && patch.state !== d.state) d.events = [...d.events, { at: nowIso(), from: d.state, to: patch.state, note }];
  Object.assign(d, patch, { updatedAt: nowIso() });
  const i = db.items.findIndex((x) => x.id === id);
  if (i >= 0) db.items[i] = { ...db.items[i], ...listShape(d) };
  return d;
}
const categoryOf = (key: string | null) => db.vendors.find((v) => v.key === key)?.defaultCategory ?? null;
function folderFor(d: ItemDetail): string {
  const s = db.settings.settings;
  const root = d.space === 'private' && s.privateRoot ? s.privateRoot : s.storageRoot;
  const cat = (d.fields?.category ?? 'כללי').replace(/^פרטי - /, '');
  return `${root}/${docDate(d).slice(0, 4)}/${cat}/${d.fields?.vendorName ?? 'מסמך'} ${d.fields?.docNumber ?? ''}.pdf`.replace(/ \.pdf$/, '.pdf');
}
/** What the pipeline does once nothing holds a document back: file it, and send a business one to accounting. */
function file(id: string, note: string | null = null): ItemDetail {
  const d = itemOr404(id);
  const business = d.space !== 'private';
  const fields = d.fields ? { ...d.fields, category: d.fields.category ?? categoryOf(d.vendorKey) } : d.fields;
  patchItem(id, { fields, reason: null }, null);
  const out = patchItem(id, {
    state: business ? 'done' : 'stored', storagePath: d.storagePath ?? folderFor({ ...d, fields }),
    accountingRef: business ? `demo-${id.slice(0, 6)}` : null, accountingMode: business ? 'api_file' : null,
  }, note);
  notify({
    at: nowIso(), kind: 'processed', itemId: id,
    data: { vendor: out.fields?.vendorName ?? null, docType: out.fields?.docType ?? null, docNumber: out.fields?.docNumber ?? null, total: out.fields?.total ?? null, currency: out.fields?.currency ?? null, sent: business, storagePath: out.storagePath },
  });
  return out;
}

function summary(): Summary {
  const count = (s: ItemState) => db.items.filter((i) => i.state === s).length;
  const needsAttention = count('needs_attention');
  const awaitingVendor = count('awaiting_vendor');
  const backfillDone = db.settings.settings.backfillDone;
  const awaitingBackfillApproval = backfillDone ? count('awaiting_backfill_approval') : 0;
  return {
    attention: needsAttention + awaitingVendor + db.ingestFailures.length + awaitingBackfillApproval,
    awaitingVendor, awaitingBackfillApproval, waitingAi: count('waiting_ai'), needsAttention,
    backfillWaiting: count('awaiting_backfill_approval'), inProgress: count('queued') + count('ready'),
    worthALook: db.items.filter((i) => db.worth.has(i.id) && i.recipeFailed && !['ignored', 'dismissed'].includes(i.state)).length,
    missedOpen: db.missed.filter((m) => m.status === 'open').length, ingestFailures: db.ingestFailures.length,
    lastTickAt: db.lastTickAt, lastTickError: null, lastAiSuccessAt: daysAgo(0.2),
    notificationsUnread: db.notifications.filter((n) => !n.read).length,
  };
}

function stats(year: number, space?: Space): Stats {
  const currency = db.settings.settings.currency;
  const filed = db.items.filter((i) => (i.state === 'stored' || i.state === 'done') && (!space || i.space === space));
  const months = Array.from({ length: 12 }, (_, k) => ({ month: k + 1, count: 0, total: 0, parts: [] as { category: string | null; count: number }[] }));
  const cats = new Map<string | null, { category: string | null; count: number; total: number }>();
  let count = 0, total = 0;
  for (const i of filed) {
    const d = docDate(i);
    if (+d.slice(0, 4) !== year) continue;
    const category = i.fields?.category?.trim() || null;
    const amount = (i.fields?.currency ?? currency) === currency ? i.fields?.total ?? 0 : 0;
    const c = cats.get(category) ?? { category, count: 0, total: 0 };
    c.count++; c.total += amount; cats.set(category, c);
    const m = months[+d.slice(5, 7) - 1];
    if (m) {
      m.count++; m.total += amount;
      const p = m.parts.find((x) => x.category === category);
      if (p) p.count++; else m.parts.push({ category, count: 1 });
    }
    count++; total += amount;
  }
  const r = (n: number) => Math.round(n * 100) / 100;
  const years = [...new Set([...filed.map((i) => +docDate(i).slice(0, 4)), year])].sort((a, b) => b - a);
  return {
    year, years, currency, count, total: r(total), otherCurrency: 0,
    categories: [...cats.values()].map((c) => ({ ...c, total: r(c.total) })).sort((a, b) => b.count - a.count || b.total - a.total),
    months: months.map((m) => ({ ...m, total: r(m.total) })),
  };
}

const SORT: Record<ItemSort, (i: Item) => string | number | null> = {
  vendor: (i) => i.fields?.vendorName || i.attachmentName,
  category: (i) => i.fields?.category?.trim() || null,
  state: (i) => i.state,
  date: (i) => docDate(i),
  total: (i) => i.fields?.total ?? null,
};
function listItems(q: URLSearchParams): { items: Item[]; limit: number; offset: number } {
  let rows = [...db.items];
  const state = q.get('state') as ItemState | null;
  if (state) rows = rows.filter((i) => i.state === state);
  else if (q.get('filed')) rows = rows.filter((i) => i.state === 'stored' || i.state === 'done');
  if (q.get('hideClosed') && !state) rows = rows.filter((i) => i.state !== 'ignored' && i.state !== 'dismissed');
  if (q.get('vendor')) rows = rows.filter((i) => i.vendorKey === q.get('vendor'));
  if (q.get('space')) rows = rows.filter((i) => i.space === q.get('space'));
  const cat = q.get('category');
  if (cat === '-') rows = rows.filter((i) => !i.fields?.category?.trim());
  else if (cat) rows = rows.filter((i) => i.fields?.category?.trim() === cat);
  if (q.get('year')) rows = rows.filter((i) => docDate(i).startsWith(q.get('year')!));
  const text = q.get('q')?.toLowerCase();
  if (text) rows = rows.filter((i) => [i.attachmentName, i.vendorKey, JSON.stringify(i.fields)].some((s) => s?.toLowerCase().includes(text)));
  if (q.get('worth')) rows = rows.filter((i) => db.worth.has(i.id) && i.recipeFailed && !['ignored', 'dismissed'].includes(i.state));
  const sort = q.get('sort') as ItemSort | null;
  const dir = q.get('dir') === 'asc' ? 1 : -1;
  rows.sort((a, b) => {
    if (sort) {
      const x = SORT[sort](a), y = SORT[sort](b);
      if (x === null || y === null) { if (x !== y) return x === null ? 1 : -1; }
      else if (x !== y) return (x < y ? -1 : 1) * dir;
    }
    return b.createdAt.localeCompare(a.createdAt);
  });
  const limit = +(q.get('limit') ?? 50), offset = +(q.get('offset') ?? 0);
  return { items: rows.slice(offset, offset + limit), limit, offset };
}

function accountantPreview(from: string, to: string) {
  const rows: AccountantRow[] = db.items
    .filter((i) => (i.state === 'done' || i.state === 'stored') && i.space === 'business' && docDate(i) >= from && docDate(i) <= to)
    .map((i) => ({
      id: i.id, date: docDate(i), vendor: i.fields?.vendorName ?? null, docNumber: i.fields?.docNumber ?? null,
      category: i.fields?.category ?? null, total: i.fields?.total ?? null, currency: i.fields?.currency ?? 'ILS',
      fileName: i.storagePath?.split('/').pop() ?? `${i.id}.pdf`, late: false,
    }));
  const totals = new Map<string, CurrencyTotal>();
  for (const r of rows) {
    const it = db.details[r.id]!.fields!;
    const t = totals.get(r.currency) ?? { currency: r.currency, count: 0, net: 0, vat: 0, total: 0 };
    t.count++; t.net += it.net ?? 0; t.vat += it.vat ?? 0; t.total += it.total ?? 0;
    totals.set(r.currency, t);
  }
  return { period: { from, to }, label: `${from} – ${to}`, rows, totals: [...totals.values()], late: 0, pending: 0 };
}

// ---------- requests ----------

const demoOnly = () => new ApiError(400, 'demo_readonly');
let nextId = 1000;

function route(method: string, url: string, body: Json): unknown {
  const u = new URL(url, location.origin);
  const p = u.pathname.replace(/^\/api/, '');
  const q = u.searchParams;
  const m = (re: RegExp) => re.exec(p);
  let x: RegExpExecArray | null;

  if (method === 'GET') {
    switch (p) {
      case '/me': return db.me;
      case '/settings': return db.settings;
      case '/summary': return summary();
      case '/stats': return stats(+(q.get('year') ?? new Date().getFullYear()), (q.get('space') as Space | null) ?? undefined);
      case '/items': return listItems(q);
      case '/vendors': return db.vendors;
      case '/notifications': return { notifications: db.notifications, unread: summary().notificationsUnread };
      case '/things': return db.things;
      case '/policies': return { policies: db.policies };
      case '/private/rescan': return { running: false, pending: 0 };
      case '/private/insurance-leftovers': return { items: [] };
      case '/private/insurance-mail': return { running: false, error: null, policiesAdded: 0, result: null };
      case '/accountant': return db.accountant;
      case '/accountant/preview': return accountantPreview(q.get('from')!, q.get('to')!);
      case '/backfill': return { ...db.backfill, rows: db.items.filter((i) => i.state === 'awaiting_backfill_approval').map((i) => ({ id: i.id, filename: i.attachmentName, folder: null, vendor: i.fields?.vendorName ?? null, total: i.fields?.total ?? null, currency: i.fields?.currency ?? null, issueDate: i.fields?.issueDate ?? null, likelyDuplicate: false, state: i.state })) };
      case '/missed': return db.missed;
      case '/ingest-failures': return db.ingestFailures;
      case '/morning/catchup': return g('/api/morning/catchup');
      case '/morning/drafts': return g('/api/morning/drafts');
      case '/morning/classifications': return { classifications: [] };
      case '/ai/usage': return g('/api/ai/usage');
      case '/telegram/relay': return g('/api/telegram/relay');
      case '/push/status': return g('/api/push/status');
      case '/gmail/labels': return { labels: ['חשבוניות', 'קבלות', 'ספקים'] };
      case '/auth/options': return { google: false };
      case '/legal': return { operator: null, contact: null };
      case '/storage/folders': {
        const at = q.get('path') ?? '';
        const names = at ? ['2025', '2026'] : ['חשבוניות', 'בית', 'לרואה החשבון'];
        return { path: at, folders: names.map((n) => ({ name: n, path: `${at}/${n}` })) };
      }
    }
    if ((x = m(/^\/items\/([^/]+)$/))) return itemOr404(x[1]!);
    if ((x = m(/^\/items\/([^/]+)\/links$/))) return { links: [], canRender: false };
    if ((x = m(/^\/vendors\/([^/]+)\/recipes$/))) return snap.recipes[decodeURIComponent(x[1]!)] ?? [];
    if ((x = m(/^\/missed\/([^/]+)\/preview$/))) {
      const id = decodeURIComponent(x[1]!);
      const row = db.missed.find((r) => r.messageId === id);
      return snap.missedPreviews[id] ?? { messageId: id, sender: row?.sender ?? '', subject: row?.subject ?? '', receivedAt: row?.receivedAt ?? nowIso(), hasHtml: true, attachments: [] };
    }
    throw demoOnly();
  }

  // ----- changes, kept in memory -----
  if (p === '/logout') { location.href = '/'; return undefined; }
  if (p === '/worker/run') {
    db.lastTickAt = nowIso();
    for (const i of db.items.filter((r) => r.state === 'ready' || (r.state === 'waiting_ai' && r.fields))) file(i.id);
    return summary();
  }
  if (p === '/settings' && method === 'PUT') { Object.assign(db.settings.settings, body); return db.settings; }
  if (p === '/notifications/read' || p === '/notifications/clear') {
    const ids = body.ids as number[] | undefined;
    const hit = db.notifications.filter((n) => !ids || ids.includes(n.id));
    if (p.endsWith('clear')) db.notifications = db.notifications.filter((n) => !hit.includes(n));
    else hit.forEach((n) => { n.read = true; });
    return { changed: hit.length, unread: summary().notificationsUnread };
  }
  if (p === '/items/worth-reviewed') {
    const ids = (body.ids as string[] | undefined) ?? [...db.worth];
    ids.forEach((id) => { if (db.details[id]) patchItem(id, { recipeFailed: false }); });
    return { changed: ids.length };
  }
  if ((x = m(/^\/vendors\/([^/]+)$/))) {
    const key = decodeURIComponent(x[1]!);
    const v = db.vendors.find((r) => r.key === key);
    if (!v) throw new ApiError(404, 'vendor_not_found');
    Object.assign(v, body);
    const touched = db.items.filter((i) => i.vendorKey === key && i.state === 'awaiting_vendor').map((i) => i.id);
    for (const id of touched) {
      if (v.status === 'ignored') patchItem(id, { state: 'ignored', reason: null });
      else if (v.status === 'business' || v.status === 'personal') {
        const space: Space = v.status === 'personal' && db.settings.settings.privateSpace ? 'private' : 'business';
        patchItem(id, { space, fields: { ...itemOr404(id).fields!, category: v.defaultCategory ?? itemOr404(id).fields?.category ?? null } });
        file(id);
      }
    }
    return { vendor: v, touched, processed: true };
  }
  if ((x = m(/^\/items\/([^/]+)\/(\w[\w-]*)$/))) {
    const id = decodeURIComponent(x[1]!);
    const d = itemOr404(id);
    switch (x[2]) {
      case 'fields': {
        const fields = { ...(d.fields ?? {}), ...body } as ExtractedFields;
        patchItem(id, { fields, provenance: 'manual' });
        const problems = fields.total == null ? ['missing_total'] : fields.issueDate == null ? ['missing_date'] : [];
        if (!problems.length && d.state === 'needs_attention') file(id, 'manual_fix');
        return { item: listShape(itemOr404(id)), valid: !problems.length, problems };
      }
      case 'retry': {
        if (d.state === 'needs_attention' && d.fields?.total != null && d.reason !== 'no_document') return listShape(file(id, 'retry'));
        return listShape(d);
      }
      case 'dismiss': return listShape(patchItem(id, { state: 'dismissed' }));
      case 'restore': return listShape(patchItem(id, { state: d.storagePath ? 'stored' : 'needs_attention' }));
      case 'remove': {
        const sent = !!d.accountingRef;
        const item = listShape(patchItem(id, { state: 'dismissed', storagePath: null, accountingRef: null }));
        return { item, storage: d.storagePath ? 'removed' : 'none', morning: sent ? 'removed' : 'none' };
      }
      case 'space': {
        const space = body.space as Space;
        const sentBefore = !!d.accountingRef;
        const item = listShape(patchItem(id, { space, spaceOverride: space, storagePath: d.storagePath ? folderFor({ ...d, space }) : null }));
        return { item, moved: !!d.storagePath, oldCopy: d.storagePath ? 'removed' : 'none', sentBefore, resend: false };
      }
      case 'keep-receipt': return listShape(file(id));
      case 'reparse': return { outcome: 'same', problems: [], item: listShape(d) };
      case 'reread': return { ai: true, policy: 'none', things: 'none' };
      case 'detach': return { id };
    }
    throw demoOnly();
  }
  if (p === '/backfill/approve') { (body.ids as string[]).forEach((id) => file(id)); return { ok: true }; }
  if (p === '/backfill/skip') { (body.ids as string[]).forEach((id) => patchItem(id, { state: 'dismissed' })); return { skipped: (body.ids as string[]).length }; }
  if (p === '/backfill/finish') {
    const left = db.items.filter((i) => i.state === 'awaiting_backfill_approval');
    left.forEach((i) => patchItem(i.id, { state: 'dismissed' }));
    db.settings.settings.backfillDone = true;
    return { dismissed: left.length };
  }
  if ((x = m(/^\/missed\/([^/]+)\/(queue|hide)$/))) {
    const row = db.missed.find((r) => r.messageId === decodeURIComponent(x![1]!));
    if (row) row.status = x[2] === 'queue' ? 'queued' : 'hidden';
    return { ok: true };
  }
  if (p === '/missed/hide-all') { const open = db.missed.filter((r) => r.status === 'open'); open.forEach((r) => { r.status = 'hidden'; }); return { hidden: open.length }; }
  if ((x = m(/^\/things\/(\d+)$/))) {
    const i = db.things.things.findIndex((t) => t.id === +x![1]!);
    if (i < 0) throw new ApiError(404, 'thing_not_found');
    if (method === 'DELETE') { db.things.things.splice(i, 1); return { ok: true }; }
    return Object.assign(db.things.things[i]!, body, { updatedAt: nowIso() });
  }
  if (p === '/things' && !body.itemId) {
    const t: Thing = { id: nextId++, itemId: null, maker: null, model: null, store: null, purchasedAt: null, price: null, currency: 'ILS', warrantyUntil: null, notes: null, tags: [], source: 'manual', createdAt: nowIso(), updatedAt: nowIso(), space: 'private', hasPdf: false, category: null, aiPending: false, aiFailed: false, name: '', ...body };
    db.things.things.unshift(t);
    return t;
  }
  if ((x = m(/^\/policies\/(\d+)$/))) {
    const i = db.policies.findIndex((r) => r.id === +x![1]!);
    if (i < 0) throw new ApiError(404, 'policy_not_found');
    if (method === 'DELETE') { db.policies.splice(i, 1); return { ok: true }; }
    return Object.assign(db.policies[i]!, body, { updatedAt: nowIso() });
  }
  if (p === '/policies/remove') { const ids = body.ids as number[]; db.policies = db.policies.filter((r) => !ids.includes(r.id)); return { removed: ids.length }; }
  if (p === '/policies' && !body.itemId) {
    const pol = { id: nextId++, itemId: null, insurer: null, policyNumber: null, startsAt: null, endsAt: null, premium: null, premiumPeriod: null, currency: 'ILS', notes: null, source: 'manual', createdAt: nowIso(), updatedAt: nowIso(), hasPdf: false, docName: null, docDate: null, aiPending: false, ...body } as Policy;
    db.policies.unshift(pol);
    return pol;
  }
  if (p === '/accountant/packages') {
    const prev = accountantPreview(body.from as string, body.to as string);
    if (!prev.rows.length) throw new ApiError(409, 'accountant_nothing_to_send');
    const pkg: AccountantPackage = {
      id: nextId++, createdAt: nowIso(), period: prev.period, label: prev.label, folder: `${db.settings.settings.storageRoot}/לרואה החשבון/${prev.period.from}`,
      status: 'ready', error: null, summaryPath: 'סיכום.xlsx', finishedAt: nowIso(), count: prev.rows.length, uploaded: prev.rows.length,
      late: 0, totals: prev.totals, running: false,
    };
    db.accountant.packages.unshift(pkg);
    return pkg;
  }
  if ((x = m(/^\/accountant\/packages\/(\d+)$/)) && method === 'DELETE') {
    db.accountant.packages = db.accountant.packages.filter((r) => r.id !== +x![1]!);
    return { ok: true };
  }
  if (p.startsWith('/uploads') || p.includes('/attach') || p.includes('/replace')) throw new ApiError(400, 'demo_upload');
  throw demoOnly();
}

// ---------- what the iframes show: a generated invoice, the email of a missed message ----------

const esc = (s: unknown) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));
const money = (n: number | null | undefined) => (n == null ? '—' : `₪${n.toLocaleString('he-IL', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);
const PAGE = `<style>body{margin:0;background:#f0e5e0;font:14px/1.5 system-ui,sans-serif;color:#2a2130;direction:rtl}
.p{max-width:560px;margin:24px auto;background:#fff;border-radius:6px;padding:40px;box-shadow:0 6px 24px rgba(42,33,48,.12)}
h1{font-size:22px;margin:0}.m{color:#6c5f70;font-size:12px}table{width:100%;border-collapse:collapse;margin:24px 0}
td,th{padding:8px 0;border-bottom:1px solid #eee4df;text-align:start}td:last-child,th:last-child{text-align:end}
.t td{border:0;font-weight:700;font-size:16px}.tag{display:inline-block;background:#dcf0e6;color:#17604a;border-radius:6px;padding:2px 8px;font-size:12px}</style>`;

const blobs = new Map<string, string>();
function blobUrl(key: string, html: string): string {
  let url = blobs.get(key);
  if (!url) { url = URL.createObjectURL(new Blob([`<!doctype html><meta charset="utf-8">${PAGE}${html}`], { type: 'text/html' })); blobs.set(key, url); }
  return url;
}
function invoiceHtml(id: string): string {
  const d = db.details[id];
  const f = d?.fields;
  if (!f) return `<div class="p"><h1>מסמך</h1><p class="m">${esc(d?.attachmentName ?? '')}</p><p>הדגמה: מסמך שעוד לא נקרא.</p></div>`;
  // What the paper itself says: the true VAT, even where the reading got it wrong (so the demo has something to fix).
  const vat = f.total == null ? f.vat : f.vat === 0 ? 0 : Math.round((f.total * 18) / 118 * 100) / 100;
  const net = f.total == null || vat == null ? f.net : Math.round((f.total - vat) * 100) / 100;
  return `<div class="p"><div style="display:flex;justify-content:space-between;align-items:start">
    <div><h1>${esc(f.vendorName)}</h1><div class="m">ע.מ 51-000000-0 · רחוב הדוגמה 1, תל אביב</div></div><span class="tag">מסמך לדוגמה</span></div>
    <p style="margin-top:28px"><b>${esc(f.docType === 'receipt' ? 'קבלה' : 'חשבונית מס')} מס׳ ${esc(f.docNumber)}</b><br><span class="m">תאריך: ${esc(f.issueDate)}</span></p>
    <table><tr><th>פירוט</th><th>סכום</th></tr><tr><td>${esc(f.description ?? 'שירות')}</td><td>${money(net)}</td></tr>
    <tr><td>מע״מ ${vat === 0 ? '0%' : '18%'}</td><td>${money(vat)}</td></tr><tr class="t"><td>סה״כ לתשלום</td><td>${money(f.total)}</td></tr></table>
    <p class="m">מסמך בדוי לצורך הדגמה בלבד.</p></div>`;
}

/** Turns the demo on: every API call is answered here, with a short, realistic delay. */
export function installDemo(): void {
  setDemoMode({
    request: async (method, path, body) => {
      await new Promise((r) => setTimeout(r, 120 + Math.random() * 220));
      return structuredClone(route(method, path, (body ?? {}) as Json));
    },
    pdfUrl: (id) => blobUrl(`pdf:${id}`, invoiceHtml(id)),
    missedUrl: (id) => {
      const row = db.missed.find((r) => r.messageId === id);
      return blobUrl(`mail:${id}`, `<div class="p"><p class="m">${esc(row?.sender)}</p><h1>${esc(row?.subject)}</h1><p>שלום,<br>מצורפת הקבלה על התשלום. תודה שבחרתם בנו!</p><p class="m">הודעה בדויה לצורך הדגמה.</p></div>`);
    },
  });
}
