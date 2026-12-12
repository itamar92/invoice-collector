import express from 'express';
import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { z, ZodError } from 'zod';
import { AiOutputError, AiUnavailableError, aiWriteRecipe, getAiProvider } from './ai/provider.js';
import type { AiProvider } from './ai/provider.js';
import { emptyTotals, itemUsage, usageSummary } from './ai/usage.js';
import { setInstanceSetting } from './accounts.js';
import { currentUser, requireUser } from './auth.js';
import {
  approveBackfill, BACKFILL_INTERRUPTED, backfillList, finishBackfill, skipBackfill, startBackfill,
} from './core/backfill.js';
import { listIngestFailures } from './core/ingestFailures.js';
import {
  getEmail, getItem, getItemPdf, isUploadId, listItems, ITEM_SORTS, setItemFields, setItemFieldsStrict, DuplicateFieldsError, noteItem, setItemVendor, transition, isTerminal, updateItem,
} from './core/items.js';
import {
  attachmentOf, bodyCsp, bodyPage, hideAllMissed, hideMissed, listMissed, missedMessage, previewOf, queueMissed,
} from './core/missed.js';
import { clearNotifications, listNotifications, markNotificationsRead, unreadNotifications } from './core/notifications.js';
import { countPushSubscriptions, deletePushSubscription, isAllowedEndpoint, savePushSubscription, sendPush, vapidPublicKey } from './push.js';
import { withdrawShared } from './core/sharedRecipes.js';
import { markedEmailIds, resetData } from './core/reset.js';
import { suggestFilter } from './core/labelSuggest.js';
import { suggestOwnTaxIds } from './core/notInvoice.js';
import { changeItemSpace, processItem, reapplyVendorRecipe, reparseItem, setVendorDecision, SpaceChangeError, vendorKeyFor, waitsForVendor } from './core/pipeline.js';
import { checkRecipe, compileRecipe, RecipeError } from './core/recipe.js';
import {
  getActiveRecipe, getVendor, listVendors, publishOwnRecipes, recipeHistory, saveRecipe, setVendorCategory, setVendorStatus, upsertVendor,
} from './core/recipeStore.js';
import type { Item } from './core/items.js';
import { FolderConflictError, FolderNotFoundError, TransientError } from './core/types.js';
import type { Deps, ExtractedFields, ItemState } from './core/types.js';
import { validateFields } from './core/validate.js';
import { currentTenantId, getDb } from './db.js';
import { detectMorningModes, fetchMorningClassifications, MorningDrafts, MorningLookup, type MorningClassification } from './destinations/morning.js';
import { approveDraft, ApproveError, matchDrafts, type DraftsSource } from './core/drafts.js';
import {
  buildPackage, createPackage, deletePackage, EmptyPackageError, getPackage, isPeriod, listPackages, periodPresets, previewPackage,
} from './core/accountant.js';
import {
  addThing, addThingFromItem, getThing, listThingTags, listThings, readThingsWithAi, removeThing, rereadThingsOfItem, rescanThings, splitThingsOfItemNow, syncThings, thingOfItem,
  thingsAiPending, updateThing,
} from './core/things.js';
import {
  addPolicy, addPolicyFromItem, listPolicies, POLICY_SUBJECTS, policyOfItem, readPoliciesWithAi, removePolicies, removePolicy, rereadPolicyOfItem,
  rescanPolicies, syncPolicies, updatePolicy,
} from './core/policies.js';
import { checkCatchup, listCatchup, markCatchup, sendCatchup, type Lookup } from './core/catchup.js';
import { chooseStorage } from './destinations/storage.js';
import { getSecret, secretStatus, SECRET_KEYS, setSecret } from './secrets.js';
import { stats } from './stats.js';
import { sanitizeError, summary, WORTH_WHERE, worthSince } from './summary.js';
import type { SecretKey } from './secrets.js';
import { categoriesFor, getSettings, updateSettings, withPrivateCategories } from './settings.js';
import { IL_PRIVATE_CATEGORIES } from './defaults/il.js';
import type { Settings } from './settings.js';
import type { GmailSource } from './sources/gmail.js';
import { emailLinksOf, refetchItem } from './sources/gmail.js';
import { downloadPdf, LinkError } from './sources/links.js';
import { browserAvailable, BrowserUnavailableError, renderPage } from './sources/browser.js';
import { relayClient, relayConfig, RelayError, type RelayClient } from './sources/relayClient.js';
import { telegramBotInfo } from './sources/telegram.js';
import {
  attachToItem, createUpload, MAX_SCAN_PAGES, MAX_UPLOAD_BYTES, NotAttachableError, NotReplaceableError, replaceItem, runUpload, UploadError,
} from './sources/upload.js';
import { insuranceLeftovers, moveInsuranceLeftovers, searchInsuranceMail, type InsuranceMailResult } from './core/insuranceMail.js';

export { sanitizeError };

export interface ApiContext {
  /** Real deps + Gmail source; throws when Gmail or the chosen cloud storage is not connected yet. */
  getDeps: () => { deps: Deps; gmail: GmailSource };
  /** The worker's tick (it has its own mutex). Absent: POST /api/worker/run answers 503. */
  runTick?: () => Promise<void>;
  /** Injectable for tests; default reads settings and secrets. */
  getAi?: () => AiProvider | null;
  /** Injectable for tests; default makes the (read-only) Morning detection calls. */
  detectMorning?: () => Promise<{ api_fields: boolean; api_file: boolean }>;
  /** Injectable for tests; default reads the categories from Morning (read-only GET). */
  morningClassifications?: () => Promise<MorningClassification[]>;
  /** Injectable for tests; default asks Telegram who the bot is (read-only getMe). */
  telegramInfo?: () => Promise<{ username: string }>;
  /** Injectable for tests; default searches Morning's expenses and drafts (read-only). Null: no API keys. */
  morningLookup?: () => Lookup | null;
  /** Injectable for tests; default talks to Morning's drafts (list is read-only; approve writes, on the owner's click). Null: no API keys. */
  morningDrafts?: () => DraftsSource | null;
  /** Injectable for tests; default talks to the shared-bot hub over HTTP. */
  relayClient?: (url: string, auth: string | null) => RelayClient;
  now?: () => Date;
}

/**
 * The background backfill run of each tenant (single process; key '' outside any tenant). "Running" is this
 * in-memory promise, never a persisted flag, so a restart mid-run cannot leave the UI stuck on "running".
 */
const backfillJobs = new Map<string, Promise<void>>();
const jobKey = () => currentTenantId() ?? '';
/** Resolves when every current background backfill has finished. For tests and shutdown. */
export const backfillJobDone = async (): Promise<void> => { await Promise.all([...backfillJobs.values()]); };

class HttpError extends Error {
  constructor(readonly status: number, readonly code: string) { super(code); }
}
const notFound = (what: string) => new HttpError(404, `${what}_not_found`);

const ITEM_STATES = [
  'queued', 'waiting_ai', 'needs_attention', 'awaiting_vendor', 'awaiting_backfill_approval',
  'ready', 'stored', 'done', 'ignored', 'dismissed',
] as const satisfies readonly ItemState[];

const FieldsPatch = z.object({
  vendorName: z.string().nullable(),
  vendorTaxId: z.string().nullable(),
  docType: z.enum(['tax_invoice', 'receipt', 'tax_invoice_receipt', 'credit_note', 'other']).nullable(),
  docNumber: z.string().nullable(),
  issueDate: z.string().nullable(),
  total: z.number().finite().nullable(),
  vat: z.number().finite().nullable(),
  net: z.number().finite().nullable(),
  currency: z.string().nullable(),
  allocationNumber: z.string().nullable(),
  description: z.string().nullable(),
  category: z.string().nullable(),
  vatConfirmed: z.boolean(),
}).partial().strict();

const ListQuery = z.object({
  state: z.enum(ITEM_STATES).optional(),
  q: z.string().max(200).optional(),
  worth: z.enum(['1']).optional(),
  vendor: z.string().min(1).max(100).optional(),
  /** Exact category; "-" = documents without one. */
  category: z.string().min(1).max(200).optional(),
  year: z.coerce.number().int().min(2000).max(2100).optional(),
  /** Filed only (stored or done), as the summary counts them. Ignored when `state` is given. */
  filed: z.enum(['1']).optional(),
  /** Leave out ignored and dismissed (rejected) documents. Ignored when `state` is given. */
  hideClosed: z.enum(['1']).optional(),
  space: z.enum(['business', 'private']).optional(),
  sort: z.enum(ITEM_SORTS).optional(),
  dir: z.enum(['asc', 'desc']).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});

const StatsQuery = z.object({
  year: z.coerce.number().int().min(2000).max(2100).optional(),
  space: z.enum(['business', 'private']).optional(),
});

const Ids = z.object({ ids: z.array(z.string().min(1)).max(1000) }).strict();
/** Catch-up check and send run in small batches so each request stays short; the page sends batch after batch. */
const CatchupBatch = z.object({ ids: z.array(z.string().min(1)).min(1).max(25) }).strict();
const DraftApprove = z.object({ itemId: z.string().min(1).max(200) }).strict();
const CatchupMark = z.object({
  ids: z.array(z.string().min(1)).min(1).max(1000),
  as: z.enum(['in_morning', 'skipped']),
  refs: z.record(z.string(), z.object({ where: z.enum(['expense', 'draft']), morningId: z.string().min(1).max(100) })).optional(),
}).strict();

/** One lookup per tenant, so its short draft cache serves a whole run of batches. */
const lookups = new Map<string, MorningLookup>();
function defaultLookup(): Lookup | null {
  if (!getSecret('morning_id') || !getSecret('morning_secret')) return null;
  const key = currentTenantId() ?? '';
  let l = lookups.get(key);
  if (!l) { l = new MorningLookup(); lookups.set(key, l); }
  return l;
}

const SettingsPatch = z.object({
  currency: z.string().min(1),
  currencyLabel: z.string().min(1),
  vatRate: z.number().min(0).max(100),
  gmailLabels: z.array(z.string().trim().min(1)).max(20).transform((a) => [...new Set(a)]),
  storageProvider: z.enum(['dropbox', 'gdrive']),
  storageRoot: z.string(),
  folderTemplate: z.string().min(1),
  filenameTemplate: z.string().min(1),
  categories: z.array(z.object({
    name: z.string().min(1), sendToAccounting: z.boolean(), accountingClassification: z.string().optional(),
    private: z.boolean().optional(), things: z.boolean().optional(),
  }).strict()),
  ai: z.object({
    mode: z.enum(['anthropic', 'openai', 'gemini', 'ssh', 'none']),
    model: z.string().trim().optional(),
    ssh: z.object({
      host: z.string().min(1), port: z.number().int().min(1).max(65535),
      user: z.string().min(1), hostKeySha256: z.string().min(1),
    }).strict().optional(),
  }).strict(),
  morning: z.object({
    mode: z.enum(['api_fields', 'api_file', 'email']).nullable(), inboxEmail: z.string().optional(),
  }).strict(),
  setupComplete: z.boolean(),
  pollMinutes: z.number().int().min(1).max(1440),
  timezone: z.string().refine((tz) => {
    try { new Intl.DateTimeFormat('en', { timeZone: tz }); return true; } catch { return false; }
  }, 'unknown timezone'),
  telegramChatIds: z.array(z.string().regex(/^-?\d{1,20}$/)).max(10),
  telegramRelayUrl: z.string().trim().max(300).regex(/^(https?:\/\/[^\s]+)?$/),
  shareRecipes: z.boolean(),
  ownTaxIds: z.array(z.string().trim().regex(/^\d{8,9}$/)).max(5),
  autoApproveVendors: z.boolean(),
  storageInbox: z.boolean(),
  privateSpace: z.boolean(),
  privateRoot: z.string().max(500),
  accountant: z.object({
    enabled: z.boolean(),
    name: z.string().trim().max(100),
    email: z.string().trim().max(200).regex(/^([^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+)?$/),
    folder: z.string().trim().min(1).max(100).regex(/^[^/\\]+$/),
    link: z.string().trim().max(500).regex(/^(https:\/\/[^\s]+)?$/),
  }).strict(),
}).partial().strict();

const PeriodQuery = z.object({
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
}).strict().refine(isPeriod, 'bad period');
/** Accountant packages being filled right now, by tenant and package id. */
const packageJobs = new Map<string, Promise<void>>();
export const packageJobsDone = async (): Promise<void> => { await Promise.all([...packageJobs.values()]); };
/** Private-side rescans whose AI reading is still going, by tenant. */
const rescanJobs = new Map<string, Promise<void>>();
export const rescanJobsDone = async (): Promise<void> => { await Promise.all([...rescanJobs.values()]); };
/** Insurance mail searches, by tenant: the running one, and the last one's outcome until the next starts. */
const insuranceMailJobs = new Map<string, Promise<void>>();
const insuranceMailLast = new Map<string, { result: InsuranceMailResult | null; error: string | null; policiesAdded: number }>();
export const insuranceMailJobsDone = async (): Promise<void> => { await Promise.all([...insuranceMailJobs.values()]); };

/** `?pages=1200,3400`: the byte length of each photo of a scanned paper, in order. */
const PagesQuery = z.string().regex(/^\d{1,9}(,\d{1,9})*$/).transform((s) => s.split(',').map(Number))
  .refine((a) => a.length <= MAX_SCAN_PAGES, 'too many pages').optional();

const wrap = (fn: (req: Request, res: Response) => Promise<unknown> | unknown): RequestHandler =>
  (req, res, next) => { Promise.resolve().then(() => fn(req, res)).catch(next); };

const parse = <T extends z.ZodTypeAny>(schema: T, data: unknown): z.infer<T> => schema.parse(data);
const param = (req: Request, name: string) => String(req.params[name]);

function eventsOf(itemId: string) {
  const rows = getDb().prepare(
    'SELECT at, from_state, to_state, note FROM item_events WHERE item_id = ? ORDER BY id').all(itemId) as
    { at: string; from_state: string | null; to_state: string; note: string | null }[];
  return rows.map((e) => ({ at: e.at, from: e.from_state, to: e.to_state, note: sanitizeError(e.note) }));
}

/** The email a document came from (null for an uploaded one), with a link that opens it in Gmail. */
function emailOf(messageId: string) {
  if (isUploadId(messageId)) return null;
  const e = getEmail(messageId);
  if (!e) return null;
  return {
    sender: e.sender, subject: e.subject, receivedAt: e.receivedAt,
    gmailUrl: /^[0-9a-f]{6,32}$/i.test(messageId) ? `https://mail.google.com/mail/u/0/#all/${messageId}` : null,
  };
}

/** 'Name <A@B.co>' → 'a@b.co'. */
function bareAddress(s: string): string {
  const m = /<([^<>]+)>/.exec(s);
  return (m?.[1] ?? s).trim().toLowerCase();
}

function publicSettings(s: Settings) {
  return { ...s, lastTickError: sanitizeError(s.lastTickError), backfillError: sanitizeError(s.backfillError) };
}

export function apiRouter(ctx: ApiContext): express.Router {
  const r = express.Router();
  const clock = ctx.now ?? (() => new Date());
  /** Detected Morning modes, per tenant (in memory, like before: a restart forgets them). */
  const morningModesByTenant = new Map<string, { api_fields: boolean; api_file: boolean }>();
  const morningModes = () => morningModesByTenant.get(jobKey()) ?? null;

  /** Deps for routes that act on Gmail/cloud storage; 503 while those are not connected. */
  const live = () => {
    try { return ctx.getDeps(); } catch { throw new HttpError(503, 'not_connected'); }
  };

  r.use(requireUser);

  r.get('/summary', wrap((_req, res) => { res.json(summary(clock())); }));

  r.get('/stats', wrap((req, res) => {
    const q = parse(StatsQuery, req.query);
    res.json(stats(q.year ?? clock().getFullYear(), q.space));
  }));

  r.post('/worker/run', wrap(async (_req, res) => {
    if (!ctx.runTick) throw new HttpError(503, 'worker_unavailable');
    await ctx.runTick();
    res.json(summary(clock()));
  }));

  r.get('/ingest-failures', wrap((_req, res) => {
    res.json(listIngestFailures().map((f) => ({ ...f, error: sanitizeError(f.error) })));
  }));

  // ---------- items ----------
  r.get('/items', wrap((req, res) => {
    const q = parse(ListQuery, req.query);
    const worthIds = q.worth
      ? new Set(getDb().prepare(`SELECT id FROM items WHERE ${WORTH_WHERE}`).pluck()
        .all(worthSince(clock())) as string[])
      : null;
    const filter = {
      state: q.state ?? (q.filed ? ['stored', 'done'] as ItemState[] : undefined), q: q.q || undefined, vendorKey: q.vendor,
      category: q.category === '-' ? null : q.category, year: q.year, sort: q.sort, dir: q.dir, space: q.space,
      excludeState: q.hideClosed && !q.state ? ['ignored', 'dismissed'] as ItemState[] : undefined,
    };
    const items = (worthIds
      ? listItems({ ...filter, limit: 100_000 }).filter((i) => worthIds.has(i.id)).slice(q.offset, q.offset + q.limit)
      : listItems({ ...filter, limit: q.limit, offset: q.offset }))
      .map(({ text, ...rest }) => ({ ...rest, hasText: !!text?.trim(), email: emailOf(rest.messageId) }));
    res.json({ items, limit: q.limit, offset: q.offset });
  }));

  // "Worth a look" checked by the owner: clears the flag without touching updated_at (a later failure sets it again).
  r.post('/items/worth-reviewed', wrap((req, res) => {
    const { ids } = parse(z.object({ ids: z.array(z.string().max(200)).max(500).optional() }).strict(), req.body ?? {});
    const db = getDb();
    const changed = !ids
      ? db.prepare(`UPDATE items SET recipe_failed = 0 WHERE ${WORTH_WHERE}`).run(worthSince(clock())).changes
      : ids.length === 0 ? 0
        : db.prepare(`UPDATE items SET recipe_failed = 0 WHERE recipe_failed = 1 AND id IN (${ids.map(() => '?').join(',')})`).run(...ids).changes;
    res.json({ changed });
  }));

  r.get('/items/:id', wrap((req, res) => {
    const item = getItem(param(req, 'id'));
    if (!item) throw notFound('item');
    const { text, ...rest } = item;
    res.json({
      ...rest, hasText: !!text?.trim(), events: eventsOf(item.id), emailMode: getEmail(item.messageId)?.mode ?? null,
      aiUsage: itemUsage(item.id), email: emailOf(item.messageId), thing: thingOfItem(item.id),
      policy: policyOfItem(item.id),
    });
  }));

  r.get('/items/:id/pdf', wrap((req, res) => {
    const pdf = getItem(param(req, 'id')) ? getItemPdf(param(req, 'id')) : null;
    if (!pdf) throw notFound('pdf');
    // The bytes came from an email: never sniffed as HTML, no script/same-origin powers, generic name.
    res.set({
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "sandbox; frame-ancestors 'self'",
      'Content-Disposition': 'inline; filename="document.pdf"',
    });
    res.type('application/pdf').send(pdf);
  }));

  // A photographed paper receipt (JPEG) or a PDF, as the raw request body. Read and filed like an emailed one.
  r.post('/uploads', express.raw({ type: () => true, limit: MAX_UPLOAD_BYTES }), wrap(async (req, res) => {
    if (!Buffer.isBuffer(req.body)) throw new HttpError(400, 'unsupported_file');
    const { name, space, pages } = parse(z.object({
      name: z.string().max(300).optional(), space: z.enum(['business', 'private']).optional(), pages: PagesQuery,
    }), req.query);
    let created: { id: string; duplicateOf?: string };
    try { created = createUpload('upload', name, req.body, clock(), { space, pages }); } catch (e) {
      if (e instanceof UploadError) throw new HttpError(e.code === 'too_large' ? 413 : 400, e.code);
      throw e;
    }
    const lean = ({ text: _text, ...rest }: Item) => rest;
    if (created.duplicateOf) {
      res.json({ id: created.duplicateOf, duplicate: true, item: lean(getItem(created.duplicateOf)!) });
      return;
    }
    let deps: Deps | null = null;
    try { deps = ctx.getDeps().deps; } catch { /* not connected yet: stays queued for the worker */ }
    const item = await runUpload(created.id, deps);
    // A purchase filed on the private side: split it into the things it bought now, so its cards are there when the
    // owner looks (the worker would otherwise do it on its next pass). A failure leaves it to the worker.
    const settings = getSettings();
    const ai = settings.privateSpace ? (ctx.getAi ? ctx.getAi() : getAiProvider(settings)) : null;
    if (ai) await splitThingsOfItemNow(created.id, ai, settings, clock()).catch(() => 'pending');
    res.status(201).json({ id: created.id, duplicate: false, item: lean(item) });
  }));

  const EDITABLE: ItemState[] = ['needs_attention', 'awaiting_vendor', 'awaiting_backfill_approval', 'ready'];
  /** Filed (and maybe sent): their details can still be corrected, as a record-only fix. */
  const PROCESSED: ItemState[] = ['stored', 'done'];
  r.put('/items/:id/fields', wrap((req, res) => {
    const patch = parse(FieldsPatch, req.body);
    const item = getItem(param(req, 'id'));
    if (!item) throw notFound('item');
    const processed = PROCESSED.includes(item.state);
    if (!EDITABLE.includes(item.state) && !processed) throw new HttpError(409, 'item_not_editable');
    if (Object.keys(patch).length === 0) throw new HttpError(400, 'empty_patch');
    if (patch.category && !categoriesFor(getSettings(), null).some((c) => c.name === patch.category)) {
      throw new HttpError(400, 'unknown_category');
    }
    const empty: ExtractedFields = {
      vendorName: null, vendorTaxId: null, docType: null, docNumber: null, issueDate: null, total: null,
      vat: null, net: null, currency: null, allocationNumber: null, description: null, category: null,
    };
    const fields: ExtractedFields = { ...empty, ...(item.fields ?? {}), ...patch };
    const today = clock().toISOString().slice(0, 10);
    if (processed) {
      // Already filed (and maybe sent): a correction of our record only. The state stays, the filed copy and
      // Morning are not touched, and an edit that would make it a copy of another document is refused rather than
      // dismissing a filed document.
      try { setItemFieldsStrict(item.id, fields, 'manual'); } catch (e) {
        if (e instanceof DuplicateFieldsError) throw new HttpError(409, 'item_fix_duplicate');
        throw e;
      }
      const changed = Object.keys(patch).filter((k) => k !== 'vatConfirmed');
      noteItem(item.id, `manual_fix_after_processing:${changed.join(',') || 'vatConfirmed'}`);
      const check = validateFields(fields, getSettings(), today, item.space);
      res.json({ item: getItem(item.id)!, valid: check.ok, problems: check.ok ? [] : check.problems });
      return;
    }
    setItemFields(item.id, fields, 'manual');
    // An item that never had a vendor (AI could not name one) gets it from the edit, and then needs the
    // vendor decision like any new vendor: it must never be filed without one.
    let vendorAssigned = false;
    if (!item.vendorKey) {
      const key = vendorKeyFor(fields);
      if (key) {
        if (!getVendor(key)) upsertVendor(key, (fields.vendorName ?? '').trim().slice(0, 100) || key);
        setItemVendor(item.id, key);
        vendorAssigned = true;
      }
    }
    const check = validateFields(fields, getSettings(), today, item.space);
    let after = getItem(item.id)!;
    const vendor = after.vendorKey ? getVendor(after.vendorKey) : null;
    // §4.5: a backfill item is filed only after approval, so a fixed one goes back to the approval list.
    const fixedTo: ItemState = waitsForVendor(after, vendor?.status) ? 'awaiting_vendor'
      : vendor?.status === 'ignored' ? 'ignored'
        : getEmail(item.messageId)?.mode === 'backfill' ? 'awaiting_backfill_approval' : 'ready';
    const reroute = after.state === 'needs_attention'
      || (vendorAssigned && (after.state === 'ready' || after.state === 'awaiting_backfill_approval'));
    if (check.ok && reroute && fixedTo !== after.state) {
      transition(item.id, fixedTo, fixedTo === 'awaiting_vendor' ? 'new_vendor' : undefined,
        fixedTo === 'ignored' ? 'vendor_ignored' : 'manual_edit');
      after = getItem(item.id)!;
    } else if (!check.ok && (after.state === 'ready' || after.state === 'awaiting_backfill_approval')) {
      transition(item.id, 'needs_attention', check.problems[0], `manual_edit_invalid:${check.problems.join(',')}`);
      after = getItem(item.id)!;
    }
    res.json({ item: after, valid: check.ok, problems: check.ok ? [] : check.problems });
  }));

  r.post('/items/:id/retry', wrap(async (req, res) => {
    const item = getItem(param(req, 'id'));
    if (!item) throw notFound('item');
    if (item.state !== 'needs_attention') throw new HttpError(409, 'item_not_retryable');
    // No document (its link failed, none was found, or an earlier retry queued it without one and it ended in
    // "no pdf"): queueing it again would only fail the same way, so the email is read again with the current code.
    if (!getItemPdf(item.id)) {
      const { gmail } = live();
      let r: Awaited<ReturnType<typeof refetchItem>>;
      try { r = await refetchItem(gmail, item.id); } catch {
        throw new HttpError(502, 'gmail_unavailable');
      }
      res.json({ ...getItem(item.id), refetched: r.found });
      return;
    }
    const to: ItemState = item.reason === 'storage_error' ? 'ready'
      : item.reason === 'accounting_error' ? 'stored' : 'queued';
    getDb().transaction(() => { // fresh retry budget, as the pipeline does on every state change
      updateItem(item.id, { attempts: 0, nextAttemptAt: null });
      transition(item.id, to, undefined, 'manual_retry');
    })(); // the worker picks it up on its next tick
    res.json(getItem(item.id));
  }));

  // The owner moves one document to the business or the private side (whatever its vendor is). A filed document
  // moves to the other side's folder; see changeItemSpace for what happens with accounting.
  r.put('/items/:id/space', wrap(async (req, res) => {
    const { space } = parse(z.object({ space: z.enum(['business', 'private']) }).strict(), req.body);
    const item = getItem(param(req, 'id'));
    if (!item) throw notFound('item');
    if (item.state === 'dismissed' || item.state === 'ignored') throw new HttpError(409, 'item_already_final');
    let deps: Deps | null = null;
    try { deps = ctx.getDeps().deps; } catch { /* not connected: fine unless a file has to move */ }
    let r: Awaited<ReturnType<typeof changeItemSpace>>;
    try { r = await changeItemSpace(item.id, space, deps, getSettings()); } catch (e) {
      if (e instanceof SpaceChangeError) throw new HttpError(e.code === 'not_connected' ? 503 : 409, `space_${e.code}`);
      if (e instanceof TransientError) throw new HttpError(502, 'storage_unavailable');
      if ((e as Error).name === 'SqliteError') throw e;
      throw new HttpError(502, 'storage_unavailable');
    }
    // Now business and never sent: the accounting step runs right away when connected (else on the next tick).
    if (r.resend && deps) await processItem(item.id, deps);
    res.json({ item: getItem(item.id)!, ...r });
  }));

  // ---- An email whose document the collector could not get (its link opened a web page, or none was found) ----
  /** The placeholder item the owner is fixing; 409 unless it is still waiting for its document. */
  const waitingForDocument = (req: express.Request) => {
    const item = getItem(param(req, 'id'));
    if (!item) throw notFound('item');
    if (item.state !== 'needs_attention' || getItemPdf(item.id) || isUploadId(item.messageId)) {
      throw new HttpError(409, 'item_not_attachable');
    }
    return item;
  };
  /** Files the handed-in document under the item's email and reads it right away, like an upload. */
  const attachAndRun = async (itemId: string, name: string | null | undefined, data: Buffer, source: string) => {
    let created: { id: string; duplicateOf?: string };
    try { created = attachToItem(itemId, name, data, source); } catch (e) {
      if (e instanceof UploadError) throw new HttpError(e.code === 'too_large' ? 413 : 400, e.code);
      if (e instanceof NotAttachableError) throw new HttpError(409, 'item_not_attachable');
      throw e;
    }
    if (created.duplicateOf) return { id: created.duplicateOf, duplicate: true };
    let deps: Deps | null = null;
    try { deps = ctx.getDeps().deps; } catch { /* not connected yet: stays queued for the worker */ }
    await runUpload(created.id, deps);
    return { id: created.id, duplicate: false };
  };

  // The web links in the item's email, so the owner can open the vendor's page or try another link.
  r.get('/items/:id/links', wrap(async (req, res) => {
    const item = waitingForDocument(req);
    const { gmail } = live();
    try { res.json({ links: await emailLinksOf(gmail, item.id), canRender: browserAvailable() }); } catch {
      throw new HttpError(502, 'gmail_unavailable');
    }
  }));

  // A link the owner picked (from the email, or the PDF's own address copied from the vendor's site). Downloaded
  // as a file first; a link that opens a web page is then opened in the headless browser, which takes the PDF the
  // page loads or, with none, saves the page itself as a PDF (marked on the item, so the owner checks it).
  r.post('/items/:id/from-link', wrap(async (req, res) => {
    const item = waitingForDocument(req);
    const { url } = parse(z.object({ url: z.string().trim().url().max(2000) }), req.body);
    let host = 'link';
    try { host = new URL(url).hostname; } catch { /* checked by zod */ }
    const failed = (e: unknown) => res.status(422).json({
      error: e instanceof LinkError ? e.code : 'link_failed', detail: sanitizeError(e instanceof Error ? e.message : String(e)),
    });
    let pdf: Buffer;
    let source = `link:${host}`;
    try { pdf = await downloadPdf(url); } catch (e) {
      const pageLink = e instanceof LinkError && (e.code === 'link_not_pdf' || e.code === 'link_failed');
      if (!pageLink || !browserAvailable()) { failed(e); return; }
      try {
        const r = await renderPage(url);
        pdf = r.pdf;
        source = r.kind === 'page' ? `page:${host}` : `browser:${host}`;
      } catch (e2) {
        if (e2 instanceof BrowserUnavailableError) { failed(e); return; }
        failed(e2); return;
      }
    }
    res.status(201).json(await attachAndRun(item.id, `${host}.pdf`, pdf, source));
  }));

  // The owner looked at a document they handed in for an email (a saved web page, say) and it is not the
  // document: it is dismissed and the email's item goes back to waiting for its document.
  r.post('/items/:id/detach', wrap((req, res) => {
    const item = getItem(param(req, 'id'));
    if (!item) throw notFound('item');
    const from = eventsOf(item.id).map((e) => /^attached_by_owner:[^;]*;from:(.+)$/.exec(e.note ?? '')?.[1]).find(Boolean);
    const placeholder = from ? getItem(from) : null;
    if (!placeholder || item.storagePath || item.accountingRef || isTerminal(item.state) || placeholder.state !== 'dismissed') {
      throw new HttpError(409, 'item_not_detachable');
    }
    getDb().transaction(() => {
      transition(item.id, 'dismissed', undefined, 'not_the_document');
      transition(placeholder.id, 'needs_attention', placeholder.reason ?? 'no_document', 'document_detached');
    })();
    res.json({ id: placeholder.id });
  }));

  // A file the owner downloaded from the vendor's site by hand (PDF, or a JPEG/PNG screenshot), as the raw body.
  r.post('/items/:id/attach', express.raw({ type: () => true, limit: MAX_UPLOAD_BYTES }), wrap(async (req, res) => {
    const item = waitingForDocument(req);
    if (!Buffer.isBuffer(req.body)) throw new HttpError(400, 'unsupported_file');
    const { name } = parse(z.object({ name: z.string().max(300).optional() }), req.query);
    res.status(201).json(await attachAndRun(item.id, name, req.body, 'file'));
  }));

  // A new scan (or file) of a document already on file: the new one takes its place and is read right away; the old
  // one is dismissed and its filed copy removed from the cloud (recoverable there). Not for one sent to accounting.
  r.post('/items/:id/replace', express.raw({ type: () => true, limit: MAX_UPLOAD_BYTES }), wrap(async (req, res) => {
    if (!Buffer.isBuffer(req.body)) throw new HttpError(400, 'unsupported_file');
    const { name, pages } = parse(z.object({ name: z.string().max(300).optional(), pages: PagesQuery }), req.query);
    const item = getItem(param(req, 'id'));
    if (!item) throw notFound('item');
    let created: { id: string; old: Item };
    try { created = replaceItem(item.id, name, req.body, pages); } catch (e) {
      if (e instanceof UploadError) throw new HttpError(e.code === 'too_large' ? 413 : 400, e.code);
      if (e instanceof NotReplaceableError) throw new HttpError(409, e.code);
      throw e;
    }
    let deps: Deps | null = null;
    try { deps = ctx.getDeps().deps; } catch { /* not connected yet: stays queued for the worker */ }
    let storage: 'removed' | 'not_found' | 'none' | 'failed' = 'none';
    if (created.old.storagePath) {
      if (!deps?.storage.remove) storage = 'failed';
      else {
        try { storage = await deps.storage.remove(created.old.storagePath); } catch { storage = 'failed'; }
      }
      if (storage === 'removed' || storage === 'not_found') updateItem(item.id, { storagePath: null });
      noteItem(item.id, `replaced_storage:${storage}`);
    }
    const after = await runUpload(created.id, deps);
    // Its things and policy came along; with the new text in, the AI reads them again (else the worker does).
    const ai = ctx.getAi ? ctx.getAi() : getAiProvider(getSettings());
    if (ai) {
      await rereadPolicyOfItem(created.id, ai, getSettings(), clock()).catch(() => 'failed');
      await rereadThingsOfItem(created.id, ai, getSettings(), clock()).catch(() => 'failed');
    }
    const { text: _text, ...lean } = after;
    res.status(201).json({ id: created.id, item: lean, storage });
  }));

  // The AI reads one document again for the private side: whether it is an insurance paper (and the policy's
  // details), and the things it bought. What the owner saved or removed by hand stays as it is.
  r.post('/items/:id/reread', wrap(async (req, res) => {
    const item = getItem(param(req, 'id'));
    if (!item) throw notFound('item');
    if (item.state === 'dismissed' || !getItemPdf(item.id)) throw new HttpError(409, 'item_not_rereadable');
    const settings = getSettings();
    const ai = ctx.getAi ? ctx.getAi() : getAiProvider(settings);
    const policy = await rereadPolicyOfItem(item.id, ai, settings, clock());
    const things = await rereadThingsOfItem(item.id, ai, settings, clock());
    res.json({ ai: !!ai, policy, things });
  }));

  // The owner asks to read one unfiled document again with its vendor's current recipe (no AI).
  r.post('/items/:id/reparse', wrap((req, res) => {
    const item = getItem(param(req, 'id'));
    if (!item) throw notFound('item');
    if (!EDITABLE.includes(item.state) || item.storagePath) throw new HttpError(409, 'item_not_editable');
    if (!item.text?.trim()) throw new HttpError(409, 'item_no_text');
    const r = reparseItem(item.id, getSettings(), clock());
    res.json({ outcome: r.outcome, problems: r.problems, item: getItem(item.id) });
  }));

  // A receipt set aside because its tax invoice is on file (pipeline settleReceiptPair): the owner files it anyway.
  r.post('/items/:id/keep-receipt', wrap((req, res) => {
    const item = getItem(param(req, 'id'));
    if (!item) throw notFound('item');
    const paired = item.state === 'ignored' && eventsOf(item.id).some((e) => e.note?.startsWith('receipt_of_invoice:'));
    if (!paired) throw new HttpError(409, 'item_not_set_aside_receipt');
    const vendor = item.vendorKey ? getVendor(item.vendorKey) : null;
    const to: ItemState = !vendor || waitsForVendor(item, vendor.status) ? 'awaiting_vendor'
      : vendor.status === 'ignored' ? 'ignored'
        : item.storagePath ? 'stored'
          : getEmail(item.messageId)?.mode === 'backfill' ? 'awaiting_backfill_approval' : 'ready';
    getDb().transaction(() => {
      updateItem(item.id, { attempts: 0, nextAttemptAt: null });
      transition(item.id, to, to === 'awaiting_vendor' ? 'new_vendor' : undefined, 'receipt_kept');
    })();
    res.json(getItem(item.id));
  }));

  // The owner changes their mind about a document: dismissed even after it was filed or sent. The file stays in
  // storage and any Morning draft stays there; the document just leaves the summary and stops moving.
  r.post('/items/:id/dismiss', wrap((req, res) => {
    const item = getItem(param(req, 'id'));
    if (!item) throw notFound('item');
    if (item.state === 'dismissed' || item.state === 'ignored') throw new HttpError(409, 'item_already_final');
    transition(item.id, 'dismissed', undefined, 'manual_dismiss');
    res.json(getItem(item.id));
  }));

  // A document that should not have been collected: its file is deleted from the cloud (recoverable there), its
  // Morning draft is taken back when Morning allows it, and the document is dismissed. `ignoreVendor` also stops
  // collecting this supplier's documents. Whatever could not be taken back is reported, never hidden.
  r.post('/items/:id/remove', wrap(async (req, res) => {
    const body = parse(z.object({ ignoreVendor: z.boolean().optional() }).strict(), req.body ?? {});
    const item = getItem(param(req, 'id'));
    if (!item) throw notFound('item');
    let deps: Deps | null = null;
    try { deps = ctx.getDeps().deps; } catch { /* not connected: nothing in the cloud can be removed now */ }
    let storage: 'removed' | 'not_found' | 'none' | 'failed' = 'none';
    let storageError: string | undefined;
    if (item.storagePath) {
      if (!deps?.storage.remove) { storage = 'failed'; storageError = 'storage_not_connected'; } else {
        try { storage = await deps.storage.remove(item.storagePath); } catch (e) {
          storage = 'failed'; storageError = sanitizeError((e as Error).message) ?? undefined;
        }
      }
    }
    let morning: 'removed' | 'manual' | 'none' = 'none';
    let morningReason: string | undefined;
    if (item.accountingRef) {
      if (!deps?.accounting?.remove) { morning = 'manual'; morningReason = 'accounting_not_connected'; } else {
        const r = await deps.accounting.remove({ ref: item.accountingRef, mode: item.accountingMode, fields: item.fields });
        morning = r.outcome; morningReason = r.reason ? sanitizeError(r.reason) ?? undefined : undefined;
      }
    }
    getDb().transaction(() => {
      // What is gone from a destination is forgotten, so a later restore files / sends it again.
      updateItem(item.id, {
        attempts: 0, nextAttemptAt: null,
        ...(storage === 'removed' || storage === 'not_found' ? { storagePath: null } : {}),
        ...(morning === 'removed' ? { accountingRef: null, accountingMode: null } : {}),
      });
      const note = `manual_remove: storage=${storage}${storageError ? ` (${storageError})` : ''}; morning=${morning}${morningReason ? ` (${morningReason})` : ''}`;
      if (item.state === 'dismissed') {
        getDb().prepare('INSERT INTO item_events (item_id, at, from_state, to_state, note) VALUES (?, ?, ?, ?, ?)')
          .run(item.id, clock().toISOString(), 'dismissed', 'dismissed', note);
      } else transition(item.id, 'dismissed', undefined, note);
      if (body.ignoreVendor && item.vendorKey && getVendor(item.vendorKey)) setVendorStatus(item.vendorKey, 'ignored');
    })();
    res.json({ item: getItem(item.id), storage, storageError, morning, morningReason });
  }));

  // The way back: a dismissed or ignored document re-enters the flow where it belongs. A filed one returns to
  // filed (accounting decides again), an unread one is read again, an approved-vendor one is filed.
  r.post('/items/:id/restore', wrap((req, res) => {
    const item = getItem(param(req, 'id'));
    if (!item) throw notFound('item');
    if (item.state !== 'dismissed' && item.state !== 'ignored') throw new HttpError(409, 'item_not_restorable');
    const vendor = item.vendorKey ? getVendor(item.vendorKey) : null;
    if (vendor?.status === 'ignored') throw new HttpError(409, 'item_vendor_ignored');
    const check = item.fields ? validateFields(item.fields, getSettings(), clock().toISOString().slice(0, 10), item.space) : null;
    const pendingBackfill = getEmail(item.messageId)?.mode === 'backfill' && !getSettings().backfillDone;
    const to: ItemState = !item.fields ? 'queued'
      : !vendor || waitsForVendor(item, vendor.status) ? 'awaiting_vendor'
        : item.storagePath ? (item.accountingRef ? 'done' : 'stored')
          : !check!.ok ? 'needs_attention'
            : pendingBackfill ? 'awaiting_backfill_approval' : 'ready';
    const reason = to === 'awaiting_vendor' ? 'new_vendor' as const : to === 'needs_attention' && check && !check.ok ? check.problems[0] : undefined;
    try {
      getDb().transaction(() => {
        updateItem(item.id, { attempts: 0, nextAttemptAt: null });
        transition(item.id, to, reason, 'manual_restore');
      })();
    } catch (e) {
      // Dismissed copies sit outside the doc-number index: a second live copy of the same document is refused.
      if ((e as { code?: string }).code === 'SQLITE_CONSTRAINT_UNIQUE') throw new HttpError(409, 'item_duplicate');
      throw e;
    }
    res.json(getItem(item.id));
  }));

  // ---------- notifications ----------
  r.get('/notifications', wrap((_req, res) => {
    res.json({ notifications: listNotifications(50), unread: unreadNotifications() });
  }));
  r.post('/notifications/read', wrap((req, res) => {
    const { ids } = parse(z.object({ ids: z.array(z.number().int()).max(500).optional() }).strict(), req.body ?? {});
    res.json({ changed: markNotificationsRead(ids), unread: unreadNotifications() });
  }));
  r.post('/notifications/clear', wrap((req, res) => {
    const { ids } = parse(z.object({ ids: z.array(z.number().int()).max(500).optional() }).strict(), req.body ?? {});
    res.json({ changed: clearNotifications(ids), unread: unreadNotifications() });
  }));

  // Web Push: the device (browser or home-screen app) subscribes with this instance's public key.
  r.get('/push/key', wrap((_req, res) => { res.json({ publicKey: vapidPublicKey() }); }));
  const PushSub = z.object({
    endpoint: z.string().url().max(1000),
    keys: z.object({ p256dh: z.string().min(20).max(200), auth: z.string().min(8).max(100) }).passthrough(),
  }).passthrough();
  r.post('/push/subscribe', wrap((req, res) => {
    const sub = parse(PushSub, req.body);
    if (!isAllowedEndpoint(sub.endpoint)) throw new HttpError(400, 'push_endpoint_not_allowed');
    savePushSubscription({ endpoint: sub.endpoint, keys: { p256dh: sub.keys.p256dh, auth: sub.keys.auth } },
      req.get('user-agent') ?? null, clock());
    res.json({ ok: true });
  }));
  r.post('/push/unsubscribe', wrap((req, res) => {
    const { endpoint } = parse(z.object({ endpoint: z.string().max(1000) }).strict(), req.body);
    deletePushSubscription(endpoint);
    res.json({ ok: true });
  }));
  r.get('/push/status', wrap((_req, res) => {
    res.json({ devices: countPushSubscriptions(), last: getSettings().lastPush });
  }));
  r.post('/push/test', wrap(async (_req, res) => {
    res.json(await sendPush({ title: 'אוסף החשבוניות', body: 'התראות פועלות במכשיר הזה ✓', url: '/attention', tag: 'test' }));
  }));

  // ---------- vendors ----------
  r.get('/vendors', wrap((_req, res) => { res.json(listVendors()); }));

  const VendorPatch = z.object({
    status: z.enum(['business', 'personal', 'ignored', 'unreviewed']).optional(),
    defaultCategory: z.string().nullable().optional(),
  }).strict();
  r.put('/vendors/:key', wrap(async (req, res) => {
    const key = param(req, 'key');
    const body = parse(VendorPatch, req.body);
    const vendor = getVendor(key);
    if (!vendor) throw notFound('vendor');
    if (body.defaultCategory) {
      if (!categoriesFor(getSettings(), null).some((c) => c.name === body.defaultCategory)) {
        throw new HttpError(400, 'unknown_category');
      }
    }
    if (body.defaultCategory !== undefined) setVendorCategory(key, body.defaultCategory);
    let touched: string[] = [];
    let processed = true;
    if (body.status && body.status !== vendor.status) {
      let live_: { deps: Deps; gmail: GmailSource } | null = null;
      try { live_ = ctx.getDeps(); } catch { /* not connected yet */ }
      if (live_) touched = await setVendorDecision(key, body.status, live_.deps);
      else { // keep the decision; the worker moves the vendor's awaiting items on once connected
        setVendorStatus(key, body.status);
        processed = false;
      }
    }
    res.json({ vendor: getVendor(key), touched, processed });
  }));

  r.get('/vendors/:key/recipes', wrap((req, res) => {
    const key = param(req, 'key');
    if (!getVendor(key)) throw notFound('vendor');
    res.json(recipeHistory(key));
  }));

  r.put('/vendors/:key/recipe', wrap((req, res) => {
    const key = param(req, 'key');
    const recipe = compileRecipe(req.body); // throws RecipeError -> 400 with its message
    if (recipe.vendorKey !== key) throw new HttpError(400, 'recipe_vendor_mismatch');
    const id = saveRecipe(recipe, 'user');
    // The vendor's documents imported before this fix are read again with it.
    res.json({ ok: true, id, reapplied: reapplyVendorRecipe(key, getSettings(), clock()) });
  }));

  // The owner tries a recipe (saved or not) on one of the vendor's documents: what it reads, field by field,
  // next to the document's values. No AI, nothing saved.
  const TryRecipe = z.object({ itemId: z.string().min(1), recipe: z.unknown() }).strict();
  r.post('/vendors/:key/recipe/test', wrap((req, res) => {
    const key = param(req, 'key');
    const { itemId, recipe: raw } = parse(TryRecipe, req.body);
    if (!getVendor(key)) throw notFound('vendor');
    const item = getItem(itemId);
    if (!item || item.vendorKey !== key) throw notFound('item');
    if (!item.text?.trim() || !item.fields) throw new HttpError(409, 'item_not_readable');
    const recipe = compileRecipe(raw); // throws RecipeError -> 400 with its message
    res.json({ check: checkRecipe(recipe, item.text, item.fields), text: item.text });
  }));

  // The AI rewrites the vendor's recipe from one of its documents, guided by the owner's notes. Nothing is
  // saved: the draft goes back to the editor, and the owner saves it (or not) like a hand-edited recipe.
  const Regenerate = z.object({ itemId: z.string().min(1), comment: z.string().trim().max(2000).default('') }).strict();
  r.post('/vendors/:key/recipe/regenerate', wrap(async (req, res) => {
    const key = param(req, 'key');
    const { itemId, comment } = parse(Regenerate, req.body);
    const vendor = getVendor(key);
    if (!vendor) throw notFound('vendor');
    const item = getItem(itemId);
    if (!item || item.vendorKey !== key) throw notFound('item');
    if (!item.text?.trim() || !item.fields) throw new HttpError(409, 'item_not_readable');
    const ai = ctx.getAi ? ctx.getAi() : getAiProvider(getSettings());
    if (!ai) throw new HttpError(400, 'ai_not_configured');
    const previous = getActiveRecipe(key) ?? undefined;
    const sender = isUploadId(item.messageId) ? '' : bareAddress(getEmail(item.messageId)?.sender ?? '');
    let draft;
    const usage = emptyTotals();
    try {
      draft = await aiWriteRecipe(
        ai, { text: item.text, sender, fields: item.fields, previous, feedback: comment || undefined },
        { purpose: 'regenerate', itemId: item.id, sink: usage },
      );
    } catch (e) {
      if (e instanceof AiUnavailableError) throw new HttpError(503, 'ai_unavailable');
      if (e instanceof AiOutputError) throw new HttpError(502, 'ai_bad_recipe');
      throw e;
    }
    // Ours, not the AI's: the key and name, and the vendor's AI-always choice (a miss is reported, not applied).
    const { aiAlways: _drop, ...rest } = draft;
    const recipe = compileRecipe({
      ...rest, vendorKey: key, displayName: previous?.displayName ?? vendor.displayName,
      ...(previous?.aiAlways ? { aiAlways: true } : {}),
    });
    const check = checkRecipe(recipe, item.text, item.fields);
    res.json({ recipe, reproduces: check.ok, check, text: item.text, usage });
  }));

  r.put('/vendors/:key/ai-always', wrap((req, res) => {
    const key = param(req, 'key');
    const { value } = parse(z.object({ value: z.boolean() }).strict(), req.body);
    if (!getVendor(key)) throw notFound('vendor');
    const recipe = getActiveRecipe(key);
    if (!recipe) throw notFound('recipe');
    const { aiAlways: _drop, ...rest } = recipe;
    saveRecipe(value ? { ...rest, aiAlways: true } : rest, 'user');
    const reapplied = value ? { checked: 0, updated: 0 } : reapplyVendorRecipe(key, getSettings(), clock());
    res.json({ ok: true, aiAlways: value, reapplied });
  }));

  r.get('/ai/usage', wrap((_req, res) => { res.json(usageSummary(clock())); }));

  // ---------- backfill ----------
  r.get('/backfill', wrap(async (_req, res) => {
    const rows = await backfillList(live().deps);
    const s = getSettings();
    res.json({
      rows, running: backfillJobs.has(jobKey()), startedAt: s.backfillStartedAt, finishedAt: s.backfillFinishedAt,
      result: s.backfillResult, error: sanitizeError(s.backfillError), aiUsage: usageSummary(clock()).backfill,
      receiptsSetAside: getDb().prepare(
        `SELECT COUNT(*) FROM items i JOIN emails e ON e.message_id = i.message_id
         WHERE e.mode = 'backfill' AND i.state = 'ignored' AND EXISTS (
           SELECT 1 FROM item_events v WHERE v.item_id = i.id AND v.note LIKE 'receipt_of_invoice:%')`).pluck().get() as number,
    });
  }));
  /** Starts the background run; the caller checked nothing else is running. */
  const launchBackfill = (key: string, { deps, gmail }: ReturnType<typeof live>) => {
    updateSettings({ backfillFinishedAt: null, backfillResult: null, backfillError: null });
    const done = (patch: Partial<Settings>) => updateSettings({ backfillFinishedAt: clock().toISOString(), ...patch });
    const job = startBackfill(gmail, deps)
      .then((result) => { done({ backfillResult: result }); })
      .catch((e: unknown) => { done({ backfillError: sanitizeError(e instanceof Error ? e.message : String(e)) }); })
      .finally(() => { backfillJobs.delete(key); })
      // Terminal: a throw while recording the outcome must never become an unhandled rejection.
      .catch((e: unknown) => { console.error('backfill outcome not recorded:', e instanceof Error ? e.message : 'error'); });
    backfillJobs.set(key, job);
  };
  // Long (every email since 1 January): answers 202 at once and runs in the background; GET /backfill polls it.
  r.post('/backfill/start', wrap((_req, res) => {
    const key = jobKey();
    if (backfillJobs.has(key)) throw new HttpError(409, 'backfill_running');
    if (getSettings().backfillDone) throw new HttpError(409, 'backfill_done');
    launchBackfill(key, live());
    res.status(202).json({ started: true });
  }));
  // Starts the first import over, whatever happened before: forgets every document and email (as reset-data),
  // then runs the import again with today's rules. The body must say so explicitly, against stray calls.
  r.post('/backfill/rerun', wrap(async (req, res) => {
    parse(z.object({ confirm: z.literal('rerun') }).strict(), req.body);
    const key = jobKey();
    if (backfillJobs.has(key)) throw new HttpError(409, 'backfill_running');
    const ctx = live();
    backfillJobs.set(key, Promise.resolve()); // holds the slot while the reset runs: a second click gets 409
    let cleared;
    try {
      cleared = await resetData(ctx.gmail);
    } catch (e) {
      backfillJobs.delete(key);
      if (e instanceof HttpError) throw e;
      throw new HttpError(502, 'gmail_unavailable');
    }
    launchBackfill(key, ctx);
    res.status(202).json({ started: true, cleared });
  }));
  r.post('/backfill/approve', wrap(async (req, res) => {
    const { ids } = parse(Ids, req.body);
    await approveBackfill(ids, live().deps);
    res.json({ ok: true });
  }));
  r.post('/backfill/skip', wrap((req, res) => {
    const { ids } = parse(Ids, req.body);
    res.json({ skipped: skipBackfill(ids) });
  }));
  r.post('/backfill/finish', wrap((_req, res) => {
    if (backfillJobs.has(jobKey())) throw new HttpError(409, 'backfill_running'); // items are still arriving
    // A run cut short by a restart left emails unread: restart it before ending the first run.
    if (getSettings().backfillError === BACKFILL_INTERRUPTED) throw new HttpError(409, 'backfill_interrupted');
    res.json({ dismissed: finishBackfill() });
  }));

  // ---------- my things ----------
  const optText = (max: number) => z.string().trim().max(max).nullable().transform((v) => v || null);
  const optDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable();
  const ThingFields = z.object({
    name: z.string().trim().min(1).max(200), maker: optText(200), model: optText(200), store: optText(200), purchasedAt: optDate,
    price: z.number().min(0).max(1e9).nullable(), currency: z.string().trim().min(1).max(10).nullable(),
    warrantyUntil: optDate, notes: optText(2000), tags: z.array(z.string().trim().min(1).max(40)).max(8),
  }).strict();
  const thingId = (req: Request) => {
    const id = Number(param(req, 'id'));
    if (!Number.isInteger(id)) throw notFound('thing');
    return id;
  };
  // Listing also picks up newly filed documents of the "things" categories.
  r.get('/things', wrap((_req, res) => {
    syncThings(getSettings(), clock());
    res.json({ things: listThings(), tags: listThingTags() });
  }));
  // From a document ({ itemId }), or typed in with no document ({ name, ... }).
  r.post('/things', wrap(async (req, res) => {
    if (req.body && typeof req.body === 'object' && 'itemId' in req.body) {
      const { itemId } = parse(z.object({ itemId: z.string().min(1).max(200) }).strict(), req.body);
      const settings = getSettings();
      const thing = addThingFromItem(itemId, settings, clock());
      if (!thing) throw notFound('item');
      // Split into the things the document bought right away, rather than on the worker's next pass.
      const ai = ctx.getAi ? ctx.getAi() : getAiProvider(settings);
      if (ai) await splitThingsOfItemNow(itemId, ai, settings, clock()).catch(() => 'pending');
      const first = thingOfItem(itemId);
      res.json((first && getThing(first.id)) ?? thing);
      return;
    }
    const body = parse(ThingFields.partial().required({ name: true }), req.body);
    res.json(addThing(body, clock()));
  }));
  r.put('/things/:id', wrap((req, res) => {
    const thing = updateThing(thingId(req), parse(ThingFields.partial(), req.body), clock());
    if (!thing) throw notFound('thing');
    res.json(thing);
  }));
  r.delete('/things/:id', wrap((req, res) => {
    if (!removeThing(thingId(req), clock())) throw notFound('thing');
    res.json({ ok: true });
  }));

  // ---------- insurance policies ----------
  const PolicyFields = z.object({
    subject: z.enum(POLICY_SUBJECTS), name: z.string().trim().min(1).max(200), insurer: optText(200), policyNumber: optText(60),
    startsAt: optDate, endsAt: optDate, premium: z.number().min(0).max(1e9).nullable(),
    premiumPeriod: z.enum(['year', 'month']).nullable(), currency: z.string().trim().min(1).max(10).nullable(), notes: optText(2000),
  }).strict();
  const policyId = (req: Request) => {
    const id = Number(param(req, 'id'));
    if (!Number.isInteger(id)) throw notFound('policy');
    return id;
  };
  // Listing also picks up insurance papers that arrived since.
  r.get('/policies', wrap((_req, res) => {
    syncPolicies(getSettings(), clock());
    res.json({ policies: listPolicies() });
  }));
  r.post('/policies', wrap((req, res) => {
    if (req.body && typeof req.body === 'object' && 'itemId' in req.body) {
      const { itemId } = parse(z.object({ itemId: z.string().min(1).max(200) }).strict(), req.body);
      const policy = addPolicyFromItem(itemId, getSettings(), clock());
      if (!policy) throw notFound('item');
      res.json(policy);
      return;
    }
    res.json(addPolicy(parse(PolicyFields.partial().required({ subject: true, name: true }), req.body), clock()));
  }));
  r.put('/policies/:id', wrap((req, res) => {
    const policy = updatePolicy(policyId(req), parse(PolicyFields.partial(), req.body), clock());
    if (!policy) throw notFound('policy');
    res.json(policy);
  }));
  // Several at once (the page's selection); the papers themselves stay where they are.
  r.post('/policies/remove', wrap((req, res) => {
    const { ids } = parse(z.object({ ids: z.array(z.number().int()).min(1).max(500) }).strict(), req.body);
    res.json({ removed: removePolicies(ids, clock()) });
  }));
  r.delete('/policies/:id', wrap((req, res) => {
    if (!removePolicy(policyId(req), clock())) throw notFound('policy');
    res.json({ ok: true });
  }));

  // ---------- private side: looking through the documents again ----------
  // Finds insurance papers and purchases among all documents, then has the AI read them in the background (policy
  // details, and each purchase split into the things it bought) instead of a few per worker pass.
  r.get('/private/rescan', wrap((_req, res) => {
    res.json({ running: rescanJobs.has(jobKey()), pending: thingsAiPending() });
  }));
  r.post('/private/rescan', wrap((_req, res) => {
    const settings = getSettings();
    if (!settings.privateSpace) throw new HttpError(409, 'private_space_off');
    const now = clock();
    const policies = rescanPolicies(settings, now);
    const things = rescanThings(settings, now);
    const ai = ctx.getAi ? ctx.getAi() : getAiProvider(settings);
    const key = jobKey();
    if (ai && !rescanJobs.has(key)) {
      const job = (async () => {
        await readPoliciesWithAi(ai, settings, now, 1000);
        // In rounds, so a slow AI does not hold one long query open; stops when nothing is left or the AI is away.
        for (let left = thingsAiPending(); left > 0;) {
          await readThingsWithAi(ai, settings, clock(), 10);
          const now2 = thingsAiPending();
          if (now2 >= left) break; // the AI is away (or another reader holds them): the worker carries on later
          left = now2;
        }
      })()
        .catch((e: unknown) => { console.error('private rescan failed:', e instanceof Error ? e.message : 'error'); })
        .finally(() => { rescanJobs.delete(key); });
      rescanJobs.set(key, job);
    }
    res.json({ policiesAdded: policies, thingsAdded: things.added, pending: things.pending, ai: !!ai, running: rescanJobs.has(key) });
  }));

  // ---------- private side: insurance papers in the mailbox ----------
  // The ongoing collection leaves policy mail out (it is no expense); this searches for it on the owner's request,
  // in the background, then has the AI read the policies found. GET tells how far it got.
  r.get('/private/insurance-mail', wrap((_req, res) => {
    const key = jobKey();
    res.json({ running: insuranceMailJobs.has(key), ...(insuranceMailLast.get(key) ?? { result: null, error: null, policiesAdded: 0 }) });
  }));
  r.post('/private/insurance-mail', wrap((_req, res) => {
    const settings = getSettings();
    if (!settings.privateSpace) throw new HttpError(409, 'private_space_off');
    const { deps, gmail } = live();
    const key = jobKey();
    if (!insuranceMailJobs.has(key)) {
      const state = { result: null as InsuranceMailResult | null, error: null as string | null, policiesAdded: 0 };
      insuranceMailLast.set(key, state);
      const job = (async () => {
        state.result = await searchInsuranceMail(gmail, deps, (r) => { state.result = { ...r }; });
        state.policiesAdded = rescanPolicies(getSettings(), clock());
        const ai = ctx.getAi ? ctx.getAi() : getAiProvider(getSettings());
        if (ai) await readPoliciesWithAi(ai, getSettings(), clock(), 1000);
      })()
        .catch((e: unknown) => { state.error = sanitizeError(e instanceof Error ? e.message : 'error') ?? 'error'; })
        .finally(() => { insuranceMailJobs.delete(key); });
      insuranceMailJobs.set(key, job);
    }
    res.status(202).json({ running: insuranceMailJobs.has(key), ...insuranceMailLast.get(key)! });
  }));

  // Insurance papers an earlier search left on the business side, and moving them to the private side.
  r.get('/private/insurance-leftovers', wrap((_req, res) => { res.json({ items: insuranceLeftovers() }); }));
  r.post('/private/insurance-leftovers/move', wrap(async (req, res) => {
    if (!getSettings().privateSpace) throw new HttpError(409, 'private_space_off');
    const { ids } = parse(z.object({ ids: z.array(z.string().min(1).max(200)).min(1).max(1000) }).strict(), req.body);
    let deps: Deps | null = null;
    try { deps = ctx.getDeps().deps; } catch { /* not connected: filed ones fail and stay */ }
    const r = await moveInsuranceLeftovers(ids, deps);
    syncPolicies(getSettings(), clock());
    res.json(r);
  }));

  // ---------- accountant packages ----------
  const packageKey = (id: number) => `${jobKey()}:${id}`;
  const packageOut = (id: number) => {
    const p = getPackage(id, getSettings());
    return p && { ...p, error: sanitizeError(p.error), running: packageJobs.has(packageKey(id)) };
  };
  /** Fills the package's cloud folder in the background; GET /accountant shows how far it got. */
  const launchPackage = (id: number, deps: Deps) => {
    const key = packageKey(id);
    const job = buildPackage(id, deps)
      .catch((e: unknown) => { console.error('accountant package failed:', e instanceof Error ? e.message : 'error'); })
      .finally(() => { packageJobs.delete(key); });
    packageJobs.set(key, job);
  };
  r.get('/accountant', wrap((_req, res) => {
    const s = getSettings();
    res.json({ presets: periodPresets(clock(), s.timezone), packages: listPackages(s).map((p) => packageOut(p.id)) });
  }));
  r.get('/accountant/preview', wrap((req, res) => {
    res.json(previewPackage(parse(PeriodQuery, req.query), getSettings()));
  }));
  // Copies every PDF and writes the Excel: answers 202 at once and runs in the background.
  r.post('/accountant/packages', wrap((req, res) => {
    const period = parse(PeriodQuery, req.body);
    const { deps } = live();
    let id: number;
    try {
      id = createPackage(period, deps.settings, clock());
    } catch (e) {
      if (e instanceof EmptyPackageError) throw new HttpError(409, 'accountant_nothing_to_send');
      throw e;
    }
    launchPackage(id, deps);
    res.status(202).json(packageOut(id));
  }));
  r.post('/accountant/packages/:id/retry', wrap((req, res) => {
    const id = Number(param(req, 'id'));
    const p = Number.isInteger(id) ? getPackage(id, getSettings()) : null;
    if (!p) throw new HttpError(404, 'not_found');
    if (packageJobs.has(packageKey(id))) throw new HttpError(409, 'accountant_running');
    if (p.status === 'ready') throw new HttpError(409, 'accountant_ready');
    launchPackage(id, live().deps);
    res.status(202).json(packageOut(id));
  }));
  // Forgets the package so its documents can be sent again; the folder in the cloud stays.
  r.delete('/accountant/packages/:id', wrap((req, res) => {
    const id = Number(param(req, 'id'));
    if (packageJobs.has(packageKey(id))) throw new HttpError(409, 'accountant_running');
    if (!Number.isInteger(id) || !deletePackage(id)) throw new HttpError(404, 'not_found');
    res.json({ ok: true });
  }));

  // Wipes every document and email (a test run's leftovers) so the first import can run again. Gmail's done label
  // comes off first; if Gmail fails, nothing is deleted. The body must say so explicitly, against stray calls.
  r.post('/reset-data', wrap(async (req, res) => {
    parse(z.object({ confirm: z.literal('reset') }).strict(), req.body);
    if (backfillJobs.has(jobKey())) throw new HttpError(409, 'backfill_running');
    const gmail = markedEmailIds().length > 0 ? live().gmail : null;
    try {
      res.json(await resetData(gmail));
    } catch (e) {
      if (e instanceof HttpError) throw e;
      throw new HttpError(502, 'gmail_unavailable');
    }
  }));

  // ---------- missed ----------
  r.get('/missed', wrap((_req, res) => { res.json(listMissed()); }));
  r.post('/missed/hide-all', wrap((_req, res) => { res.json({ hidden: hideAllMissed() }); }));
  r.post('/missed/:id/queue', wrap(async (req, res) => {
    const id = param(req, 'id');
    if (!listMissed().some((m) => m.messageId === id)) throw notFound('missed');
    const { deps, gmail } = live();
    await queueMissed(gmail, id, deps);
    res.json({ ok: true });
  }));
  // Read the email before deciding. The body and attachments came from a stranger: sandboxed, never sniffed.
  const missedMsg = async (req: Request) => {
    const id = param(req, 'id');
    if (!listMissed().some((m) => m.messageId === id)) throw notFound('missed');
    const { gmail } = live();
    try { return await missedMessage(gmail, id); } catch (e) {
      if (e instanceof HttpError) throw e;
      throw new HttpError(502, 'gmail_unavailable');
    }
  };
  r.get('/missed/:id/preview', wrap(async (req, res) => { res.json(previewOf(await missedMsg(req))); }));
  r.get('/missed/:id/body', wrap(async (req, res) => {
    const msg = await missedMsg(req);
    res.set({
      'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'Cache-Control': 'private, no-store',
      'Content-Security-Policy': bodyCsp(req.query.images === '1'),
    });
    res.type('text/html; charset=utf-8').send(bodyPage(msg));
  }));
  r.get('/missed/:id/attachments/:n', wrap(async (req, res) => {
    const a = attachmentOf(await missedMsg(req), Number(param(req, 'n')));
    if (!a) throw notFound('attachment');
    const pdf = a.kind === 'pdf';
    const type = pdf ? 'application/pdf' : /\.png$/i.test(a.name) ? 'image/png' : 'image/jpeg';
    res.set({
      'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'private, no-store',
      'Content-Security-Policy': "sandbox; frame-ancestors 'self'",
      'Content-Disposition': `inline; filename="${pdf ? 'document.pdf' : 'image'}"`,
    });
    res.type(type).send(a.data);
  }));
  r.post('/missed/:id/hide', wrap((req, res) => {
    const id = param(req, 'id');
    if (!listMissed().some((m) => m.messageId === id)) throw notFound('missed');
    hideMissed(id);
    res.json({ ok: true });
  }));

  // ---------- gmail ----------
  // What the app read so far, turned into one Gmail filter and the owner's likely business tax id.
  r.get('/gmail/suggestions', wrap((_req, res) => {
    res.json({ filter: suggestFilter(), ownTaxIds: suggestOwnTaxIds() });
  }));
  r.get('/gmail/labels', wrap(async (_req, res) => {
    const { gmail } = live();
    if (!gmail.listLabels) throw new HttpError(503, 'not_connected');
    let labels: string[];
    try { labels = await gmail.listLabels(); } catch {
      throw new HttpError(502, 'gmail_unavailable'); // the UI falls back to typing the label name
    }
    res.json({ labels });
  }));

  // ---------- cloud storage (Dropbox or Google Drive, whichever is chosen) ----------
  // Folder browser for the storage root: read-only, one level at a time.
  r.get('/storage/folders', wrap(async (req, res) => {
    const { path } = parse(z.object({ path: z.string().max(1000).default('') }), req.query);
    const { storage } = live().deps;
    if (!storage.listFolders) throw new HttpError(503, 'not_connected');
    try {
      res.json({ path, folders: await storage.listFolders(path) });
    } catch (e) {
      if (e instanceof FolderNotFoundError) throw new HttpError(404, 'folder_not_found');
      throw new HttpError(502, 'storage_unavailable');
    }
  }));

  // A new folder from the folder browser: one name inside the folder being browsed.
  const NewFolder = z.object({
    parent: z.string().max(1000).default(''),
    name: z.string().trim().min(1).max(255).refine((n) => !/[\\/:*?"<>|]/.test(n) && n !== '.' && n !== '..' && !/[. ]$/.test(n)),
  }).strict();
  r.post('/storage/folders', wrap(async (req, res) => {
    const { parent, name } = parse(NewFolder, req.body);
    const { storage } = live().deps;
    if (!storage.createFolder) throw new HttpError(503, 'not_connected');
    try {
      res.status(201).json({ folder: await storage.createFolder(parent, name) });
    } catch (e) {
      if (e instanceof FolderNotFoundError) throw new HttpError(404, 'folder_not_found');
      if (e instanceof FolderConflictError) throw new HttpError(409, 'folder_conflict');
      throw new HttpError(502, 'storage_unavailable');
    }
  }));

  // ---------- settings & secrets ----------
  r.get('/settings', wrap((_req, res) => {
    res.json({ settings: publicSettings(getSettings()), secrets: secretStatus(), morningModes: morningModes() });
  }));

  r.put('/settings', wrap((req, res) => {
    const { storageProvider, ...patch } = parse(SettingsPatch, req.body);
    // The SSH agent runs on the server's host and reads a shared folder: the owner's only.
    if (patch.ai?.mode === 'ssh' && !currentUser(res)?.isAdmin) throw new HttpError(403, 'ssh_owner_only');
    // One cloud at a time: switching disconnects the other (its token is deleted).
    if (storageProvider !== undefined) chooseStorage(storageProvider);
    // The shared bot's address is the owner's to set, and it applies to every user of the server.
    if (patch.telegramRelayUrl !== undefined && !currentUser(res)?.isAdmin) throw new HttpError(403, 'owner_only');
    // The stored credential belongs to the hub it was issued by: never carry it over to another address.
    if (patch.telegramRelayUrl !== undefined && patch.telegramRelayUrl !== getSettings().telegramRelayUrl) {
      setSecret('telegram_relay_auth', null);
    }
    if (patch.telegramRelayUrl !== undefined) setInstanceSetting('telegramRelayUrl', patch.telegramRelayUrl);
    const sharing = patch.shareRecipes !== undefined && patch.shareRecipes !== getSettings().shareRecipes ? patch.shareRecipes : null;
    // Private side turned on: it gets its starter categories, unless the owner already has private ones.
    if (patch.privateSpace === true && !getSettings().privateSpace) {
      patch.categories = withPrivateCategories(patch.categories ?? getSettings().categories, IL_PRIVATE_CATEGORIES);
    }
    const updated = updateSettings(patch as Partial<Settings>);
    // Turning sharing off withdraws what this user shared; turning it on offers their recipes again.
    if (sharing === false) withdrawShared();
    if (sharing === true) publishOwnRecipes();
    res.json({ settings: publicSettings(updated), secrets: secretStatus(), morningModes: morningModes() });
  }));

  r.put('/secrets/:key', wrap((req, res) => {
    const key = param(req, 'key');
    if (!(SECRET_KEYS as string[]).includes(key) || key === 'push_vapid') throw notFound('secret'); // push key: made by the server
    if (key === 'ssh_private_key' && !currentUser(res)?.isAdmin) throw new HttpError(403, 'ssh_owner_only');
    const { value } = parse(z.object({ value: z.string().min(1).max(20_000) }).strict(), req.body);
    setSecret(key as SecretKey, value);
    res.json({ key, configured: true }); // never echo the value
  }));

  r.post('/ai/test', wrap(async (_req, res) => {
    const ai = ctx.getAi ? ctx.getAi() : getAiProvider(getSettings());
    if (!ai) throw new HttpError(400, 'ai_not_configured');
    try {
      await ai.ping();
      res.json({ ok: true, provider: ai.name });
    } catch (e) {
      res.json({ ok: false, provider: ai.name, error: sanitizeError(e instanceof Error ? e.message : String(e)) });
    }
  }));

  r.post('/morning/detect', wrap(async (_req, res) => {
    const key = jobKey();
    const modes = await (ctx.detectMorning ?? detectMorningModes)();
    morningModesByTenant.set(key, modes);
    // Detected from the public docs and a read-only probe; not a verified document upload (R6).
    res.json({ modes, verified: false });
  }));

  r.post('/telegram/test', wrap(async (_req, res) => {
    try {
      res.json({ ok: true, ...(await (ctx.telegramInfo ?? telegramBotInfo)()) });
    } catch (e) {
      res.json({ ok: false, error: sanitizeError(e instanceof Error ? e.message : String(e)) });
    }
  }));

  // ---------- shared Telegram bot (hub) ----------
  const relay = (needAuth: boolean) => {
    const { url, auth } = relayConfig();
    if (!url) throw new HttpError(400, 'relay_not_configured');
    if (needAuth && !auth) throw new HttpError(409, 'relay_not_connected');
    return (ctx.relayClient ?? relayClient)(url, auth);
  };
  /** Hub failures reach the UI as a clean 502 with the hub's code. */
  const viaRelay = async <T>(fn: () => Promise<T>): Promise<T> => {
    try { return await fn(); } catch (e) {
      // 404 from the address itself: nothing there speaks the hub's protocol.
      if (e instanceof RelayError) throw new HttpError(502, e.code === 'not_found' ? 'relay_not_found' : e.code);
      throw e;
    }
  };

  r.get('/telegram/relay', wrap(async (_req, res) => {
    const { url, auth } = relayConfig();
    if (!url || !auth) { res.json({ configured: !!url, connected: false, botUsername: null, chats: [] }); return; }
    try {
      res.json({ configured: true, connected: true, ...(await relay(true).status()) });
    } catch (e) {
      if (!(e instanceof RelayError)) throw e;
      res.json({ configured: true, connected: true, botUsername: null, chats: [], error: e.code });
    }
  }));

  // A pairing link for the owner to open in Telegram. Registers this instance with the hub on first use.
  r.post('/telegram/relay/connect', wrap(async (req, res) => {
    const { invite } = parse(z.object({ invite: z.string().trim().max(200).optional() }).strict(), req.body);
    const pair = async () => {
      if (!relayConfig().auth) setSecret('telegram_relay_auth', await relay(false).register(invite || undefined));
      return relay(true).pair();
    };
    res.json(await viaRelay(async () => {
      try { return await pair(); } catch (e) {
        // The hub no longer knows this instance (its data was reset): register again, once.
        if (!(e instanceof RelayError) || e.status !== 401) throw e;
        setSecret('telegram_relay_auth', null);
        return pair();
      }
    }));
  }));

  r.delete('/telegram/relay/chats/:id', wrap(async (req, res) => {
    await viaRelay(() => relay(true).unlink(param(req, 'id')));
    res.json({ ok: true });
  }));

  // ---------- catch-up send to Morning (first-import documents, or filed before Morning was connected) ----------
  const lookupNow = () => (ctx.morningLookup ?? defaultLookup)();
  r.get('/morning/catchup', wrap((_req, res) => {
    const s = getSettings();
    res.json({ rows: listCatchup(s), mode: s.morning.mode, canCheck: lookupNow() !== null });
  }));
  r.post('/morning/catchup/check', wrap(async (req, res) => {
    const { ids } = parse(CatchupBatch, req.body);
    const lookup = lookupNow();
    if (!lookup) throw new HttpError(409, 'morning_no_api_keys');
    const results = await checkCatchup(ids, getSettings(), lookup);
    res.json({ results: results.map((r) => ({ ...r, error: r.error ? sanitizeError(r.error) : undefined })) });
  }));
  r.post('/morning/catchup/send', wrap(async (req, res) => {
    const { ids } = parse(CatchupBatch, req.body);
    const { deps } = live();
    if (!deps.accounting || !getSettings().morning.mode) throw new HttpError(409, 'morning_not_configured');
    const results = await sendCatchup(ids, deps, lookupNow());
    res.json({ results: results.map((r) => ({ ...r, error: r.error ? sanitizeError(r.error) : undefined })) });
  }));
  r.post('/morning/catchup/mark', wrap((req, res) => {
    const { ids, as, refs } = parse(CatchupMark, req.body);
    res.json({ changed: markCatchup(ids, as, getSettings(), refs) });
  }));

  // ---------- drafts waiting for the owner's approval in Morning ----------
  const draftsNow = (): DraftsSource | null => (ctx.morningDrafts
    ? ctx.morningDrafts()
    : getSecret('morning_id') && getSecret('morning_secret') ? new MorningDrafts() : null);
  r.get('/morning/drafts', wrap(async (_req, res) => {
    const src = draftsNow();
    if (!src) { res.json({ configured: false, rows: [] }); return; }
    try {
      res.json({ configured: true, rows: matchDrafts(await src.listPending(), getSettings()) });
    } catch (e) {
      res.status(502).json({ error: 'morning_unavailable', message: sanitizeError(e instanceof Error ? e.message : String(e)) });
    }
  }));
  r.post('/morning/drafts/:id/approve', wrap(async (req, res) => {
    const { itemId } = parse(DraftApprove, req.body);
    const src = draftsNow();
    if (!src) throw new HttpError(409, 'morning_no_api_keys');
    try {
      res.json({ result: await approveDraft(param(req, 'id'), itemId, getSettings(), src) });
    } catch (e) {
      if (e instanceof ApproveError) { res.status(e.status).json({ error: e.code }); return; }
      res.status(502).json({ error: 'morning_unavailable', message: sanitizeError(e instanceof Error ? e.message : String(e)) });
    }
  }));

  r.get('/morning/classifications', wrap(async (_req, res) => {
    try {
      res.json({ classifications: await (ctx.morningClassifications ?? fetchMorningClassifications)() });
    } catch (e) {
      // Not configured / rejected credentials / Morning down: a clean 502, never a stack or a secret.
      res.status(502).json({ error: 'morning_unavailable', message: sanitizeError(e instanceof Error ? e.message : String(e)) });
    }
  }));

  r.use((_req, res) => { res.status(404).json({ error: 'not_found' }); });

  // Errors: zod -> 400 with field messages, RecipeError -> 400, HttpError as given; never a stack trace.
  r.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof ZodError) {
      res.status(400).json({
        error: 'invalid_request',
        fields: err.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
      });
    } else if (err instanceof RecipeError) {
      res.status(400).json({ error: 'invalid_recipe', message: err.message });
    } else if (err instanceof HttpError) {
      res.status(err.status).json({ error: err.code });
    } else if ((err as { type?: string } | null)?.type === 'entity.too.large') {
      res.status(413).json({ error: 'too_large' });
    } else {
      console.error('api error:', err instanceof Error ? err.message : err);
      res.status(500).json({ error: 'internal_error' });
    }
  });

  return r;
}
