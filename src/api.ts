import type { DocKind, ExtractedFields, ItemState, Reason, Space } from '../server/core/types.js';
import type { Category, Settings, StorageProvider } from '../server/settings.js';
import type { SecretKey } from '../server/secrets.js';
import type { Stats } from '../server/stats.js';
import { tDyn } from './i18n/he.js';

export type { Category, DocKind, StorageProvider, ExtractedFields, ItemState, Reason, SecretKey, Settings, Space, Stats };

export interface Summary {
  attention: number; awaitingVendor: number; awaitingBackfillApproval: number; waitingAi: number; worthALook: number; missedOpen: number;
  /** Not filed yet: needs a fix / first-import approval (any time) / still being read or filed. */
  needsAttention: number; backfillWaiting: number; inProgress: number;
  ingestFailures: number; lastTickAt: string | null; lastTickError: string | null; lastAiSuccessAt: string | null;
  notificationsUnread: number;
}

/** The email a document came from; null for an uploaded one. */
export interface ItemEmail { sender: string | null; subject: string | null; receivedAt: string | null; gmailUrl: string | null }

/** "A document finished processing" (the UI writes the text). */
export interface AppNotification {
  id: number; at: string; kind: 'processed' | 'reminder'; itemId: string | null; read: boolean;
  /** On a `reminder`: a policy or a warranty about to end, and the page that shows it. */
  reminder?: { what: 'policy' | 'warranty'; name: string; date: string; url: string };
  data: {
    vendor: string | null; docType: string | null; docNumber: string | null; total: number | null;
    currency: string | null; sent: boolean; storagePath: string | null;
  };
}

/** POST /items/:id/remove: what happened in each destination. */
export interface RemoveResult {
  item: Item; storage: 'removed' | 'not_found' | 'none' | 'failed'; storageError?: string;
  morning: 'removed' | 'manual' | 'none'; morningReason?: string;
}

export interface Item {
  id: string; messageId: string; attachmentName: string | null; hasPdf: boolean; state: ItemState;
  reason: Reason | null; fields: ExtractedFields | null; provenance: 'recipe' | 'ai' | 'manual' | null;
  vendorKey: string | null; recipeFailed: boolean; storagePath: string | null; accountingRef: string | null;
  accountingMode: string | null; attempts: number; createdAt: string; updatedAt: string;
  /** Business or private; `spaceOverride` is the owner's own choice for this document (null: it follows the vendor). */
  space: Space; spaceOverride: Space | null; kind: DocKind;
  /** Lists only: the document's text was extracted (a recipe can be written from it). */
  hasText?: boolean;
  email?: ItemEmail | null;
}
/** PUT /items/:id/space: what moving the document did. */
export interface SpaceResult {
  item: Item; moved: boolean; oldCopy: 'removed' | 'not_found' | 'left' | 'none'; sentBefore: boolean; resend: boolean;
}
/** Something the owner bought ("my things"); `space`/`hasPdf`/`category` come from its document, when it has one. */
export interface Thing {
  id: number; itemId: string | null; name: string; maker: string | null; model: string | null; store: string | null;
  purchasedAt: string | null; price: number | null; currency: string | null; warrantyUntil: string | null;
  notes: string | null; tags: string[]; source: 'auto' | 'manual'; createdAt: string; updatedAt: string;
  space: Space | null; hasPdf: boolean; category: string | null;
  /** Made from a document the AI has not split into its items yet. */
  aiPending: boolean;
  /** The AI could not split its document: it stays one card until read again. */
  aiFailed: boolean;
}
/** POST /items/:id/reread: what the AI read again ('pending': later, when the AI is reachable). */
export interface Reread {
  ai: boolean;
  policy: 'none' | 'kept' | 'read' | 'pending' | 'failed';
  things: 'none' | 'read' | 'pending' | 'failed';
}
/** The insurance mail search: how far it got (`result` fills in as it goes), and the policies it added. */
export interface InsuranceMail {
  running: boolean; error: string | null; policiesAdded: number;
  result: { matched: number; added: number; documents: number; failed: number } | null;
}
const uploadQuery = (name: string, pages?: number[], space?: Space) => {
  const p = new URLSearchParams({ name: name.slice(0, 200) });
  if (pages && pages.length > 1) p.set('pages', pages.join(','));
  if (space) p.set('space', space);
  return p.toString();
};

/** What a rescan of the private side found; `running`: the AI is still reading in the background. */
/** An insurance paper an earlier mail search left on the business side. */
export interface InsuranceLeftover { id: string; name: string; subject: string | null; date: string | null; state: string; filed: boolean; sent: boolean }
export interface PrivateRescan { policiesAdded: number; thingsAdded: number; pending: number; ai: boolean; running: boolean }
export type ThingFields = Pick<Thing, 'name' | 'maker' | 'model' | 'store' | 'purchasedAt' | 'price' | 'currency' | 'warrantyUntil' | 'notes' | 'tags'>;
export type PolicySubject = 'car' | 'home' | 'health' | 'life' | 'travel' | 'business' | 'other';
/** One insurance policy period; a renewal is another policy of the same subject. */
export interface Policy {
  id: number; itemId: string | null; subject: PolicySubject; name: string; insurer: string | null;
  policyNumber: string | null; startsAt: string | null; endsAt: string | null; premium: number | null;
  premiumPeriod: 'year' | 'month' | null; currency: string | null; notes: string | null;
  source: 'auto' | 'manual'; createdAt: string; updatedAt: string; hasPdf: boolean;
  /** The paper behind it: its file name and when it arrived. */
  docName: string | null; docDate: string | null;
  /** Made from a paper the AI has not read yet. */
  aiPending: boolean;
}
export type PolicyFields = Pick<Policy, 'subject' | 'name' | 'insurer' | 'policyNumber' | 'startsAt' | 'endsAt' | 'premium' | 'premiumPeriod' | 'currency' | 'notes'>;
/** A period of documents for the accountant (dates as YYYY-MM-DD, both included). */
export interface Period { from: string; to: string }
export interface AccountantPreset extends Period { key: 'prev_vat' | 'cur_vat' | 'this_year' | 'last_year'; label: string }
export interface AccountantRow {
  id: string; date: string; vendor: string | null; docNumber: string | null; category: string | null;
  total: number | null; currency: string; fileName: string; late: boolean;
}
export interface CurrencyTotal { currency: string; count: number; net: number; vat: number; total: number }
/** GET /accountant/preview: what a package for the period would hold. `pending`: documents of the period not filed yet. */
export interface AccountantPreview { period: Period; label: string; rows: AccountantRow[]; totals: CurrencyTotal[]; late: number; pending: number }
/** One package: a folder in the cloud with the PDFs and an Excel summary. `uploaded` of `count` while it is being filled. */
export interface AccountantPackage {
  id: number; createdAt: string; period: Period; label: string; folder: string; status: 'building' | 'ready' | 'failed';
  error: string | null; summaryPath: string | null; finishedAt: string | null;
  count: number; uploaded: number; late: number; totals: CurrencyTotal[]; running: boolean;
}
/** Calls and tokens over some AI calls; `unknownCalls` reported no token counts (SSH agent). */
export interface AiUsageTotals { calls: number; inputTokens: number; outputTokens: number; unknownCalls: number }
export interface AiUsageSummary { today: AiUsageTotals; month: AiUsageTotals; total: AiUsageTotals; backfill: AiUsageTotals }
export type ReparseOutcome = 'updated' | 'same' | 'invalid' | 'no_recipe' | 'ai_always' | 'no_match' | 'not_editable' | 'busy';
/** After a recipe change: the vendor's unfiled documents read again with it. */
export interface Reapplied { checked: number; updated: number }
/** A recipe run on one document, field by field, next to the document's correct values. */
export interface RecipeCheck {
  ok: boolean;
  fields: { field: 'issueDate' | 'total' | 'docNumber' | 'vat' | 'net'; expected: string | number | null; got: string | number | null; required: boolean; ok: boolean }[];
}
export interface ItemEvent { at: string; from: string | null; to: string; note: string | null }
/** emailMode 'backfill': the item can be filed but is never sent to Morning, so the UI offers no "send". */
export type ItemDetail = Item & {
  events: ItemEvent[]; emailMode: 'ongoing' | 'backfill' | 'manual' | null; hasText: boolean; aiUsage: AiUsageTotals;
  email: ItemEmail | null;
  /** The entry this document has in "my things" (hidden: the owner removed it). */
  thing: { id: number; hidden: boolean; count: number } | null;
  /** The same for the insurance page. */
  policy: { id: number; hidden: boolean } | null;
};

export type VendorStatus = 'business' | 'personal' | 'ignored' | 'unreviewed';
/** A filed document that never went to Morning (first import, or Morning not connected yet). */
export interface CatchupRow {
  id: string; vendor: string | null; docNumber: string | null; issueDate: string | null; total: number | null;
  currency: string | null; category: string | null; filename: string | null; why: 'backfill' | 'not_configured';
}
export interface MorningMatch {
  status: 'found' | 'maybe' | 'not_found' | 'unknown'; where?: 'expense' | 'draft'; morningId?: string;
  seen?: { number: string | null; amount: number | null; supplier: string | null; date: string | null };
}
export type CatchupCheck = MorningMatch & { id: string; error?: string };
export interface CatchupSent { id: string; outcome: 'sent' | 'in_morning' | 'failed'; error?: string; match?: MorningMatch }
/** A Morning expense draft waiting for the owner's approval, as Morning's OCR read it. */
export interface PendingDraft {
  id: string; createdAt: string | null; number: string | null; date: string | null; reportingDate: string | null;
  amount: number | null; vat: number | null; currency: string | null; supplierName: string | null; supplierTaxId: string | null;
  documentType: number | null; paymentType: number | null; classification: string | null; fileUrl: string | null; fileKey: string | null;
}
export interface DraftRow {
  draft: PendingDraft;
  item: null | { id: string; fields: ExtractedFields; filename: string | null; classificationId: string | null };
  match: 'ref' | 'found' | 'maybe' | null;
}
export interface ApproveResult { expenseId: string; existed: boolean; fileAttached: boolean; draftRemoved: boolean; draftReason?: string }
export type ItemSort = 'vendor' | 'category' | 'state' | 'date' | 'total';
export interface Vendor { key: string; displayName: string; status: VendorStatus; defaultCategory: string | null; createdAt: string }
export interface RecipeVersion { version: number; source: 'starter' | 'ai' | 'user' | 'shared'; createdAt: string; recipe: Record<string, unknown> & { aiAlways?: boolean } }

export interface BackfillRow {
  id: string; filename: string | null; folder: string | null; vendor: string | null; total: number | null;
  currency: string | null; issueDate: string | null; likelyDuplicate: boolean; state: ItemState;
}
/** GET /api/backfill: the rows plus the background run's status (polled while `running`). */
export interface BackfillStatus {
  rows: BackfillRow[]; running: boolean; startedAt: string | null; finishedAt: string | null;
  result: { emails: number; items: number; failed: number } | null; error: string | null;
  aiUsage: AiUsageTotals; receiptsSetAside: number;
}
export interface MissedRow {
  messageId: string; sender: string | null; subject: string | null; receivedAt: string | null;
  foundAt: string; status: 'open' | 'queued' | 'hidden';
}
export interface MissedPreview {
  messageId: string; sender: string; subject: string; receivedAt: string; hasHtml: boolean;
  attachments: { index: number; name: string; kind: 'pdf' | 'image'; size: number }[];
}
export interface IngestFailure { messageId: string; mode: string; error: string; attempts: number; firstAt: string; lastAt: string }

export type MorningModes = { api_fields: boolean; api_file: boolean };
/** A Morning expense category; `id` goes into Category.accountingClassification. */
export interface MorningClassification {
  id: string; title: string; key: string | null; code: string | null;
  irsCode: number | null; type: number | null; income: number | null; vat: number | null;
}
export interface RelayStatus {
  configured: boolean; connected: boolean; botUsername: string | null;
  chats: { id: string; name: string | null; linkedAt: string }[]; error?: string;
}
/** The logged-in user (GET /api/me). */
export interface Me {
  id: string; email: string; name: string | null; isAdmin: boolean; hasPassword: boolean; hasGoogle: boolean;
  hasApiToken: boolean; googleLogin: boolean;
}
export interface AdminUser { id: string; email: string; name: string | null; isAdmin: boolean; disabled: boolean; createdAt: string; hasPassword: boolean; hasGoogle: boolean }
export interface InviteRow { id: string; email: string | null; createdAt: string; expiresAt: number; usedAt: string | null; usedBy: string | null }
export interface GmailSuggestions {
  filter: {
    query: string; subjects: { term: string; emails: number }[]; senders: { sender: string; emails: number }[];
    invoices: number; noise: number;
  };
  ownTaxIds: { taxId: string; vendors: number }[];
}
export interface SettingsResponse { settings: Settings; secrets: Record<SecretKey, boolean>; morningModes: MorningModes | null }

export interface EmailLink { url: string; text: string; tried: boolean }

/** A failed API call; `message` is already Hebrew. */
export class ApiError extends Error {
  constructor(readonly status: number, readonly code: string, readonly body: Record<string, unknown> = {}) {
    super(tDyn(`error.${code}`, 'error.generic'));
  }
}

// ---------- requests in flight (drives the top loading bar) ----------
let inFlight = 0;
const busyListeners = new Set<(n: number) => void>();
const setInFlight = (d: number) => { inFlight += d; for (const l of busyListeners) l(inFlight); };
/** Calls `fn` with the number of requests in flight whenever it changes; returns the unsubscribe. */
export function onRequestsInFlight(fn: (n: number) => void): () => void {
  busyListeners.add(fn); fn(inFlight);
  return () => { busyListeners.delete(fn); };
}

let onUnauthorized: () => void = () => {};

/** The public demo (src/demo/mock.ts): answers every call in the browser instead of the server. */
export interface DemoMode {
  request: (method: string, path: string, body?: unknown) => Promise<unknown>;
  pdfUrl: (id: string) => string;
  missedUrl: (id: string) => string;
}
let demo: DemoMode | null = null;
export function setDemoMode(d: DemoMode): void { demo = d; }
export const isDemo = () => demo !== null;
export function setUnauthorizedHandler(fn: () => void): void { onUnauthorized = fn; }

/** `quiet`: a background poll, which does not show the loading bar. */
async function request<T>(method: string, path: string, body?: unknown, quiet = false): Promise<T> {
  if (quiet) return send0<T>(method, path, body);
  setInFlight(1);
  try { return await send0<T>(method, path, body); } finally { setInFlight(-1); }
}

async function send0<T>(method: string, path: string, body?: unknown): Promise<T> {
  if (demo) return demo.request(method, path, body) as Promise<T>;
  let res: Response;
  try {
    res = await fetch(path, {
      method,
      credentials: 'same-origin',
      // A Blob goes as the raw body under its own type (file upload); anything else as JSON.
      headers: body === undefined ? {} : { 'content-type': body instanceof Blob ? body.type || 'application/octet-stream' : 'application/json' },
      body: body === undefined ? undefined : body instanceof Blob ? body : JSON.stringify(body),
    });
  } catch {
    throw new ApiError(0, 'network');
  }
  if (res.status === 204) return undefined as T;
  const data = await res.json().catch(() => ({})) as Record<string, unknown>;
  if (!res.ok) {
    if (res.status === 401 && path !== '/api/login') onUnauthorized();
    throw new ApiError(res.status, typeof data.error === 'string' ? data.error : 'generic', data);
  }
  return data as T;
}

const get = <T>(p: string, quiet = false) => request<T>('GET', p, undefined, quiet);
const send = <T>(m: 'POST' | 'PUT', p: string, b: unknown = {}) => request<T>(m, p, b);
const del = <T>(p: string) => request<T>('DELETE', p);
const enc = encodeURIComponent;

export const api = {
  login: (email: string, password: string) => send<void>('POST', '/api/login', { email, password }),
  logout: () => send<void>('POST', '/api/logout'),
  me: () => get<Me>('/api/me'),
  authOptions: () => get<{ google: boolean }>('/api/auth/options'),
  legal: () => get<{ operator: string | null; contact: string | null }>('/api/legal'),
  invite: (token: string) => get<{ email: string | null; google: boolean }>(`/api/invites/${enc(token)}`),
  acceptInvite: (token: string, body: { email: string; name?: string; password: string }) =>
    send<Me>('POST', `/api/invites/${enc(token)}/accept`, body),
  updateAccount: (patch: { email?: string; name?: string | null }) => send<Me>('PUT', '/api/account', patch),
  changePassword: (current: string | undefined, next: string) => send<void>('POST', '/api/account/password', { current, next }),
  createApiToken: () => send<{ token: string }>('POST', '/api/account/api-token'),
  deleteApiToken: () => del<void>('/api/account/api-token'),
  adminUsers: () => get<{ users: AdminUser[]; invites: InviteRow[] }>('/api/admin/users'),
  createInvite: (email?: string) => send<{ url: string; expiresAt: number }>('POST', '/api/admin/invites', email ? { email } : {}),
  revokeInvite: (id: string) => del<void>(`/api/admin/invites/${enc(id)}`),
  setUserDisabled: (id: string, disabled: boolean) => send<void>('POST', `/api/admin/users/${enc(id)}/disabled`, { disabled }),
  /** `quiet`: the periodic refresh, without the loading bar. */
  summary: (quiet = false) => get<Summary>('/api/summary', quiet),
  stats: (year?: number, space?: Space) => {
    const p = new URLSearchParams();
    if (year) p.set('year', String(year));
    if (space) p.set('space', space);
    return get<Stats>(`/api/stats${p.size ? `?${p}` : ''}`);
  },
  runWorker: () => send<Summary>('POST', '/api/worker/run'),

  items: (q: {
    state?: ItemState; q?: string; worth?: boolean; vendor?: string; limit?: number; offset?: number;
    category?: string; year?: number; filed?: boolean; hideClosed?: boolean; sort?: ItemSort; dir?: 'asc' | 'desc'; space?: Space;
  } = {}) => {
    const p = new URLSearchParams();
    if (q.state) p.set('state', q.state);
    if (q.category) p.set('category', q.category);
    if (q.year) p.set('year', String(q.year));
    if (q.filed) p.set('filed', '1');
    if (q.space) p.set('space', q.space);
    if (q.hideClosed) p.set('hideClosed', '1');
    if (q.sort) p.set('sort', q.sort);
    if (q.dir) p.set('dir', q.dir);
    if (q.vendor) p.set('vendor', q.vendor);
    if (q.q) p.set('q', q.q);
    if (q.worth) p.set('worth', '1');
    p.set('limit', String(q.limit ?? 50));
    p.set('offset', String(q.offset ?? 0));
    return get<{ items: Item[]; limit: number; offset: number }>(`/api/items?${p}`);
  },
  item: (id: string) => get<ItemDetail>(`/api/items/${enc(id)}`),
  pdfUrl: (id: string) => (demo ? demo.pdfUrl(id) : `/api/items/${enc(id)}/pdf`),
  saveFields: (id: string, patch: Partial<ExtractedFields>) =>
    send<{ item: Item; valid: boolean; problems: Reason[] }>('PUT', `/api/items/${enc(id)}/fields`, patch),
  /** Moves the document to the business or the private side (a filed one moves folder too). */
  setSpace: (id: string, space: Space) => send<SpaceResult>('PUT', `/api/items/${enc(id)}/space`, { space }),
  retry: (id: string) => send<Item & { refetched?: number }>('POST', `/api/items/${enc(id)}/retry`),
  /** The web links in an item's email, for one whose document the collector could not get. */
  emailLinks: (id: string) => get<{ links: EmailLink[]; canRender: boolean }>(`/api/items/${enc(id)}/links`),
  /** A document handed in for an email is not the right one: dismiss it, the email's item waits again. */
  detach: (id: string) => send<{ id: string }>('POST', `/api/items/${enc(id)}/detach`),
  /** Downloads the document from a link the owner picked; the new item is read right away. */
  fromLink: (id: string, url: string) =>
    send<{ id: string; duplicate: boolean }>('POST', `/api/items/${enc(id)}/from-link`, { url }),
  /** A file the owner downloaded by hand, as the document of this item's email. */
  attach: (id: string, file: Blob, name: string) =>
    send<{ id: string; duplicate: boolean }>('POST', `/api/items/${enc(id)}/attach?name=${enc(name.slice(0, 200))}`, file),
  dismiss: (id: string) => send<Item>('POST', `/api/items/${enc(id)}/dismiss`),
  /** Deletes the filed copy from the cloud, takes back the Morning draft when possible, and dismisses. */
  remove: (id: string, ignoreVendor = false) => send<RemoveResult>('POST', `/api/items/${enc(id)}/remove`, { ignoreVendor }),
  notifications: (quiet = false) => get<{ notifications: AppNotification[]; unread: number }>('/api/notifications', quiet),
  pushKey: () => get<{ publicKey: string }>('/api/push/key'),
  pushSubscribe: (sub: PushSubscriptionJSON) => send<{ ok: true }>('POST', '/api/push/subscribe', sub),
  pushUnsubscribe: (endpoint: string) => send<{ ok: true }>('POST', '/api/push/unsubscribe', { endpoint }),
  pushStatus: () => get<{ devices: number; last: Settings['lastPush'] }>('/api/push/status'),
  pushTest: () => send<{ sent: number; failed: number; devices: number; errors: string[] }>('POST', '/api/push/test'),
  clearNotifications: (ids?: number[]) => send<{ changed: number; unread: number }>('POST', '/api/notifications/clear', ids ? { ids } : {}),
  /** "Worth a look" documents the owner checked: off that list (until the vendor's recipe fails on them again). */
  worthReviewed: (ids?: string[]) => send<{ changed: number }>('POST', '/api/items/worth-reviewed', ids ? { ids } : {}),
  readNotifications: (ids?: number[]) => send<{ changed: number; unread: number }>('POST', '/api/notifications/read', ids ? { ids } : {}),
  catchup: () => get<{ rows: CatchupRow[]; mode: string | null; canCheck: boolean }>('/api/morning/catchup'),
  catchupCheck: (ids: string[]) => send<{ results: CatchupCheck[] }>('POST', '/api/morning/catchup/check', { ids }),
  catchupSend: (ids: string[]) => send<{ results: CatchupSent[] }>('POST', '/api/morning/catchup/send', { ids }),
  catchupMark: (ids: string[], as: 'in_morning' | 'skipped', refs?: Record<string, { where: 'expense' | 'draft'; morningId: string }>) =>
    send<{ changed: number }>('POST', '/api/morning/catchup/mark', { ids, as, refs }),
  morningDrafts: () => get<{ configured: boolean; rows: DraftRow[] }>('/api/morning/drafts'),
  approveDraft: (draftId: string, itemId: string) =>
    send<{ result: ApproveResult }>('POST', `/api/morning/drafts/${enc(draftId)}/approve`, { itemId }),
  restore: (id: string) => send<Item>('POST', `/api/items/${enc(id)}/restore`),
  /** A receipt set aside because its tax invoice is on file: file it anyway. */
  keepReceipt: (id: string) => send<Item>('POST', `/api/items/${enc(id)}/keep-receipt`),
  /** Reads the document again with its vendor's current recipe (no AI). */
  reparse: (id: string) => send<{ outcome: ReparseOutcome; problems: Reason[]; item: Item }>('POST', `/api/items/${enc(id)}/reparse`),
  ingestFailures: () => get<IngestFailure[]>('/api/ingest-failures'),
  /** A photographed receipt (JPEG) or a PDF. Answers once it was read; `duplicate` points at the existing item. */
  /** `pages`: the byte length of each photo in `file`, when it is several photos of one paper's pages. */
  upload: (file: Blob, name: string, opts: { space?: Space; pages?: number[] } = {}) =>
    send<{ id: string; duplicate: boolean; item: Item }>('POST', `/api/uploads?${uploadQuery(name, opts.pages, opts.space)}`, file),
  /** A new scan or file of a document on file: it takes the old one's place. */
  replace: (id: string, file: Blob, name: string, pages?: number[]) =>
    send<{ id: string; item: Item; storage: 'removed' | 'not_found' | 'none' | 'failed' }>('POST', `/api/items/${enc(id)}/replace?${uploadQuery(name, pages)}`, file),
  reread: (id: string) => send<Reread>('POST', `/api/items/${enc(id)}/reread`),

  vendors: () => get<Vendor[]>('/api/vendors'),
  setVendor: (key: string, patch: { status?: VendorStatus; defaultCategory?: string | null }) =>
    send<{ vendor: Vendor; touched: string[]; processed: boolean }>('PUT', `/api/vendors/${enc(key)}`, patch),
  recipes: (key: string) => get<RecipeVersion[]>(`/api/vendors/${enc(key)}/recipes`),
  saveRecipe: (key: string, recipe: unknown) => send<{ ok: true; id: number; reapplied: Reapplied }>('PUT', `/api/vendors/${enc(key)}/recipe`, recipe),
  /** An AI-written draft of the vendor's recipe from one of its documents; not saved. */
  regenerateRecipe: (key: string, itemId: string, comment: string) =>
    send<{ recipe: Record<string, unknown>; reproduces: boolean; check: RecipeCheck; text: string; usage: AiUsageTotals }>('POST', `/api/vendors/${enc(key)}/recipe/regenerate`, { itemId, comment }),
  testRecipe: (key: string, itemId: string, recipe: unknown) =>
    send<{ check: RecipeCheck; text: string }>('POST', `/api/vendors/${enc(key)}/recipe/test`, { itemId, recipe }),
  setAiAlways: (key: string, value: boolean) => send<{ ok: true; reapplied: Reapplied }>('PUT', `/api/vendors/${enc(key)}/ai-always`, { value }),

  things: (quiet = false) => get<{ things: Thing[]; tags: string[] }>('/api/things', quiet),
  addThingFromItem: (itemId: string) => send<Thing>('POST', '/api/things', { itemId }),
  addThing: (f: Partial<ThingFields> & { name: string }) => send<Thing>('POST', '/api/things', f),
  saveThing: (id: number, f: Partial<ThingFields>) => send<Thing>('PUT', `/api/things/${id}`, f),
  removeThing: (id: number) => del<{ ok: true }>(`/api/things/${id}`),
  policies: (quiet = false) => get<{ policies: Policy[] }>('/api/policies', quiet),
  addPolicyFromItem: (itemId: string) => send<Policy>('POST', '/api/policies', { itemId }),
  addPolicy: (f: PolicyFields) => send<Policy>('POST', '/api/policies', f),
  savePolicy: (id: number, f: Partial<PolicyFields>) => send<Policy>('PUT', `/api/policies/${id}`, f),
  removePolicy: (id: number) => del<{ ok: true }>(`/api/policies/${id}`),
  removePolicies: (ids: number[]) => send<{ removed: number }>('POST', '/api/policies/remove', { ids }),
  rescanPrivate: () => send<PrivateRescan>('POST', '/api/private/rescan'),
  rescanStatus: (quiet = true) => get<{ running: boolean; pending: number }>('/api/private/rescan', quiet),
  insuranceLeftovers: () => get<{ items: InsuranceLeftover[] }>('/api/private/insurance-leftovers', true),
  moveInsuranceLeftovers: (ids: string[]) => send<{ moved: number; filesMoved: number; sentBefore: number; failed: number }>('POST', '/api/private/insurance-leftovers/move', { ids }),
  insuranceMail: () => send<InsuranceMail>('POST', '/api/private/insurance-mail'),
  insuranceMailStatus: (quiet = true) => get<InsuranceMail>('/api/private/insurance-mail', quiet),
  accountant: (quiet = false) => get<{ presets: AccountantPreset[]; packages: AccountantPackage[] }>('/api/accountant', quiet),
  accountantPreview: (p: Period) => get<AccountantPreview>(`/api/accountant/preview?from=${p.from}&to=${p.to}`),
  /** 202: the folder is filled in the background; poll `accountant()` while a package is `running`. */
  createPackage: (p: Period) => send<AccountantPackage>('POST', '/api/accountant/packages', { from: p.from, to: p.to }),
  retryPackage: (id: number) => send<AccountantPackage>('POST', `/api/accountant/packages/${id}/retry`),
  deletePackage: (id: number) => del<{ ok: true }>(`/api/accountant/packages/${id}`),
  backfill: (quiet = false) => get<BackfillStatus>('/api/backfill', quiet),
  /** 202: the run continues in the background; 409 backfill_running if one is already going. */
  startBackfill: () => send<{ started: true }>('POST', '/api/backfill/start'),
  approveBackfill: (ids: string[]) => send<{ ok: true }>('POST', '/api/backfill/approve', { ids }),
  skipBackfill: (ids: string[]) => send<{ skipped: number }>('POST', '/api/backfill/skip', { ids }),
  finishBackfill: () => send<{ dismissed: number }>('POST', '/api/backfill/finish'),
  /** Forgets every document and email, then runs the first import again from scratch (202, background). */
  rerunBackfill: () => send<{ started: true; cleared: { items: number; emails: number } }>('POST', '/api/backfill/rerun', { confirm: 'rerun' }),
  /** Deletes every document and email so the first import can run again (settings, vendors, recipes stay). */
  resetData: () => send<{ items: number; emails: number; unlabelled: number }>('POST', '/api/reset-data', { confirm: 'reset' }),

  missed: () => get<MissedRow[]>('/api/missed'),
  queueMissed: (id: string) => send<{ ok: true }>('POST', `/api/missed/${enc(id)}/queue`),
  hideAllMissed: () => send<{ hidden: number }>('POST', '/api/missed/hide-all'),
  missedPreview: (id: string) => get<MissedPreview>(`/api/missed/${enc(id)}/preview`),
  missedBodyUrl: (id: string, images = false) => (demo ? demo.missedUrl(id) : `/api/missed/${enc(id)}/body${images ? '?images=1' : ''}`),
  missedAttachmentUrl: (id: string, n: number) => (demo ? demo.missedUrl(id) : `/api/missed/${enc(id)}/attachments/${n}`),
  hideMissed: (id: string) => send<{ ok: true }>('POST', `/api/missed/${enc(id)}/hide`),

  settings: () => get<SettingsResponse>('/api/settings'),
  saveSettings: (patch: Partial<Settings>) => send<SettingsResponse>('PUT', '/api/settings', patch),
  /** Write-only: the value is never returned by any endpoint. */
  setSecret: (key: SecretKey, value: string) => send<{ key: string; configured: true }>('PUT', `/api/secrets/${key}`, { value }),
  /** The shared Telegram bot this instance is connected to (through the hub in settings.telegramRelayUrl). */
  relayStatus: () => get<RelayStatus>('/api/telegram/relay'),
  /** A pairing link to open in Telegram; valid for a few minutes, one use. */
  relayConnect: (invite?: string) => send<{ url: string; expiresAt: string }>('POST', '/api/telegram/relay/connect', invite ? { invite } : {}),
  relayUnlink: (chatId: string) => del<{ ok: true }>(`/api/telegram/relay/chats/${enc(chatId)}`),
  testTelegram: () => send<{ ok: boolean; username?: string; error?: string }>('POST', '/api/telegram/test'),
  aiUsage: () => get<AiUsageSummary>('/api/ai/usage'),
  testAi: () => send<{ ok: boolean; provider: string; error?: string }>('POST', '/api/ai/test'),
  detectMorning: () => send<{ modes: MorningModes; verified: false }>('POST', '/api/morning/detect'),
  morningClassifications: () => get<{ classifications: MorningClassification[] }>('/api/morning/classifications'),
  /** Subfolders of a path in the chosen cloud ('' = the top). 404 folder_not_found when it does not exist. */
  storageFolders: (path: string) => get<{ path: string; folders: { name: string; path: string }[] }>(`/api/storage/folders?path=${enc(path)}`),
  /** Creates a folder in the chosen cloud now; 409 folder_conflict when a file has that name. */
  createStorageFolder: (parent: string, name: string) =>
    send<{ folder: { name: string; path: string } }>('POST', '/api/storage/folders', { parent, name }),
  gmailLabels: () => get<{ labels: string[] }>('/api/gmail/labels'),
  gmailSuggestions: () => get<GmailSuggestions>('/api/gmail/suggestions'),
};

/**
 * Starts an OAuth flow. The start route redirects to the provider; probing it first with `redirect: 'manual'`
 * lets us show a Hebrew error (e.g. missing env) instead of navigating to a raw JSON page.
 */
export async function startOAuth(url: string): Promise<void> {
  if (demo) throw new ApiError(400, 'demo_readonly');
  let res: Response;
  try { res = await fetch(url, { credentials: 'same-origin', redirect: 'manual' }); } catch { throw new ApiError(0, 'network'); }
  if (res.type === 'opaqueredirect' || (res.status >= 300 && res.status < 400)) { window.location.href = url; return; }
  const data = await res.json().catch(() => ({})) as { error?: string };
  throw new ApiError(res.status, data.error ?? 'generic');
}

export const GMAIL_SEND_SCOPE = 'https://www.googleapis.com/auth/gmail.send';

/** Each cloud's refresh-token secret; only the chosen one is ever connected. */
export const STORAGE_SECRET = { dropbox: 'dropbox_refresh', gdrive: 'gdrive_refresh' } as const satisfies Record<StorageProvider, SecretKey>;
/** Whether the chosen cloud is connected. */
export function storageConnected(s: SettingsResponse): boolean {
  return s.secrets[STORAGE_SECRET[s.settings.storageProvider]];
}
