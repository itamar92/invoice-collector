import { getInstanceSetting } from './accounts.js';
import { currentTenantId, getDb } from './db.js';
import { IL_DEFAULTS } from './defaults/il.js';

/** `private`: a category for the owner's private papers; offered only for private documents, never sent to accounting. */
/** `things`: its documents are purchases to remember ("my things"); unset = the default for that name (isThingsCategory). */
export type Category = { name: string; sendToAccounting: boolean; accountingClassification?: string; private?: boolean; things?: boolean };
export type AiSettings = {
  mode: 'anthropic' | 'openai' | 'gemini' | 'ssh' | 'none';
  model?: string;
  ssh?: { host: string; port: number; user: string; hostKeySha256: string };
};
/** The one cloud the PDFs are filed to. Only one is connected at a time. */
export type StorageProvider = 'dropbox' | 'gdrive';
/**
 * An accountant without an API: expenses are handed over as a package (an Excel summary and the PDFs) in a folder
 * of the owner's cloud. `folder` is that folder's name under storageRoot; `link` is the link the owner made by
 * sharing it with the accountant once (the app only quotes it in the message, it never shares anything itself).
 */
export type AccountantSettings = { enabled: boolean; name: string; email: string; folder: string; link: string };
export type MorningSettings = { mode: 'api_fields' | 'api_file' | 'email' | null; inboxEmail?: string };

export type Settings = {
  locale: 'he';
  currency: string;
  currencyLabel: string;
  vatRate: number;
  /** Gmail labels to read (any of them); empty = scan every email that looks like an invoice. */
  gmailLabels: string[];
  /** OAuth scopes granted for Gmail (not a secret); the UI checks it for gmail.send. */
  gmailScopes: string[];
  storageProvider: StorageProvider;
  storageRoot: string;
  folderTemplate: string;
  filenameTemplate: string;
  categories: Category[];
  ai: AiSettings;
  morning: MorningSettings;
  setupComplete: boolean;
  backfillDone: boolean;
  backfillStartedAt: string | null;
  /** Background backfill run (POST /api/backfill/start): when it ended, its counts, or its sanitized error. */
  backfillFinishedAt: string | null;
  backfillResult: { emails: number; items: number; failed: number } | null;
  backfillError: string | null;
  pollMinutes: number;
  /** IANA zone for the daily missed-scan time and the tax year. */
  timezone: string;
  /** Worker status for the UI (ISO timestamps / message). */
  lastTickAt: string | null;
  lastTickError: string | null;
  lastAiSuccessAt: string | null;
  lastMissedScanAt: string | null;
  /** Telegram chats allowed to hand in receipts through the bot (numeric chat ids, as strings). */
  telegramChatIds: string[];
  /**
   * Address of a shared Telegram bot service (hub) this instance connects to; empty = none. On a multi-user
   * server the owner sets it once for everyone (accounts.ts instance_settings) and that value is what every
   * user's getSettings() returns.
   */
  telegramRelayUrl: string;
  /** Offer recipes written or fixed here to the server's other users (server/core/sharedRecipes.ts). */
  shareRecipes: boolean;
  /** Tax ids (ע.מ / ח.פ) of the owner's own business: documents it issued are copies, not expenses. */
  ownTaxIds: string[];
  /**
   * A new supplier on an ongoing (not first-import) document is approved as business at once, so the document is
   * filed and sent to accounting without waiting for the owner. Off: it waits on the attention page.
   */
  autoApproveVendors: boolean;
  /**
   * Watch the storage root (only its top level, not the year folders) for PDFs and photos the owner drops there by
   * hand, e.g. invoices downloaded from a supplier's website. Each one is taken in like an upload and the original
   * is deleted once filed under the folder template. Dropbox only; needs the files.content.read permission.
   */
  storageInbox: boolean;
  /**
   * The private side: private documents (a personal vendor's, or ones the owner marked) are filed under
   * `privateRoot` instead of the business root, and the app shows business and private apart. Off: as before,
   * everything is filed under the one root. Private documents are never sent to accounting either way.
   */
  privateSpace: boolean;
  /** Base folder of the private documents; empty = they stay under storageRoot. */
  privateRoot: string;
  accountant: AccountantSettings;
  /** What happened to the last document notification sent to the phones (shown under the bell). */
  lastPush: { at: string; devices: number; sent: number; error: string | null } | null;
};

/**
 * The categories a document may get. Private categories exist only while the private side is on, and only for a
 * document that is not known to be business (`space` null = not known yet, e.g. a new vendor).
 */
export function categoriesFor(s: Pick<Settings, 'categories' | 'privateSpace'>, space: 'business' | 'private' | null): Category[] {
  if (s.privateSpace && space !== 'business') return s.categories;
  return s.categories.filter((c) => !c.private);
}

/** Each setting is one row (JSON-encoded); rows absent from the table fall back to IL_DEFAULTS. */
export function getSettings(): Settings {
  const rows = getDb().prepare('SELECT key, value FROM settings').all() as { key: string; value: string }[];
  const out: Record<string, unknown> = structuredClone(IL_DEFAULTS);
  for (const r of rows) if (r.key in IL_DEFAULTS) out[r.key] = JSON.parse(r.value);
  // Before several labels were allowed, one was stored as gmailLabel (string or null).
  const legacy = rows.find((r) => r.key === 'gmailLabel');
  if (legacy && !rows.some((r) => r.key === 'gmailLabels')) {
    const one = JSON.parse(legacy.value) as unknown;
    out.gmailLabels = typeof one === 'string' && one.trim() !== '' ? [one.trim()] : [];
  }
  // The shared bot is the owner's to set up: once they did, every user gets that address.
  if (currentTenantId() !== null) {
    const shared = getInstanceSetting('telegramRelayUrl');
    if (shared !== null) out.telegramRelayUrl = shared;
  }
  return out as Settings;
}

export function updateSettings(patch: Partial<Settings>): Settings {
  const db = getDb();
  const upsert = db.prepare(
    'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
  );
  db.transaction(() => {
    for (const [k, v] of Object.entries(patch)) {
      if (!(k in IL_DEFAULTS) || v === undefined) continue;
      upsert.run(k, JSON.stringify(v));
    }
    if (patch.gmailLabels !== undefined) db.prepare("DELETE FROM settings WHERE key = 'gmailLabel'").run();
  })();
  return getSettings();
}

/**
 * Turning the private side on for the first time adds the starter private categories (none exist yet), so a
 * private document has somewhere to go. Names already in the list are left alone.
 */
export function withPrivateCategories(categories: Category[], names: readonly string[]): Category[] {
  if (categories.some((c) => c.private)) return categories;
  const have = new Set(categories.map((c) => c.name));
  return [...categories, ...names.filter((n) => !have.has(n)).map((name) => ({ name, sendToAccounting: false, private: true }))];
}
