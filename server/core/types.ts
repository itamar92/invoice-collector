import type { Problem } from './validate.js';
import type { AiProvider } from '../ai/provider.js';
import type { Category, Settings } from '../settings.js';

export type DocType = 'tax_invoice' | 'receipt' | 'tax_invoice_receipt' | 'credit_note' | 'other';

export const DOC_TYPE_HE: Record<DocType, string> = {
  tax_invoice: 'חשבונית מס',
  receipt: 'קבלה',
  tax_invoice_receipt: 'חשבונית מס קבלה',
  credit_note: 'חשבונית זיכוי',
  other: 'מסמך',
};

export interface ExtractedFields {
  vendorName: string | null;
  vendorTaxId: string | null;
  docType: DocType | null;
  docNumber: string | null;
  issueDate: string | null; // YYYY-MM-DD
  total: number | null;
  vat: number | null;
  net: number | null;
  currency: string | null;
  allocationNumber: string | null;
  description: string | null;
  category: string | null;
  /** The owner looked at a VAT that does not add up (e.g. a mixed-rate or partly exempt bill) and accepted it. */
  vatConfirmed?: boolean;
}

export type Provenance = 'recipe' | 'ai' | 'manual';

/** Which side of the owner's life a document belongs to. Private ones are filed apart and never sent to accounting. */
export type Space = 'business' | 'private';
export const SPACES: readonly Space[] = ['business', 'private'];
/**
 * What kind of paper a document is. Only an expense is filed today; a quote or an insurance paper is recognised
 * and set aside, with its kind recorded for the pages that will list them.
 */
export type DocKind = 'expense' | 'quote' | 'insurance';

export type ItemState =
  | 'queued' | 'waiting_ai' | 'needs_attention' | 'awaiting_vendor' | 'awaiting_backfill_approval'
  | 'ready' | 'stored' | 'done' | 'ignored' | 'dismissed';

export const TERMINAL_STATES: readonly ItemState[] = ['done', 'ignored', 'dismissed'];

export type Reason =
  | Problem
  | 'unreadable_pdf' | 'scan_needs_api_ai' | 'no_recipe_no_ai' | 'ai_failed' | 'unknown_category'
  | 'no_document' | 'link_not_pdf' | 'link_blocked' | 'link_too_large' | 'link_failed' | 'storage_error'
  | 'accounting_error' | 'recipe_rewritten' | 'duplicate' | 'new_vendor' | 'internal_error';

/** Where filed PDFs go (Dropbox in v1, Task 11). */
export interface StorageDestination {
  put(folder: string, filename: string, pdf: Buffer): Promise<{ path: string; existed: boolean }>;
  /** `pdf` is the content about to be filed, so the destination can compare hashes for `sameContent`. */
  exists(folder: string, filename: string, pdf: Buffer): Promise<{ exists: boolean; sameContent: boolean }>;
  /** The folders directly inside `path` ('' = the top), for picking where to file. Read-only. */
  listFolders?(path: string): Promise<FolderEntry[]>;
  /** Creates `name` inside `parent` ('' = the top); an existing folder of that name is returned as it is. */
  createFolder?(parent: string, name: string): Promise<FolderEntry>;
  /**
   * Deletes a filed document (the path `put` returned) the recoverable way: Dropbox keeps deleted files for a while,
   * Drive moves it to the trash. 'not_found' when nothing is there any more.
   */
  remove?(path: string): Promise<'removed' | 'not_found'>;
  /** Files (not folders) directly inside `folder` ('' = the top). For the drop-in inbox. */
  listFiles?(folder: string): Promise<FileEntry[]>;
  /** The bytes of the file at `path` (as listFiles gave it). */
  download?(path: string): Promise<Buffer>;
}
export interface FolderEntry { name: string; path: string }
export interface FileEntry { name: string; path: string; size: number }
/** createFolder: a file (not a folder) already has that name. */
export class FolderConflictError extends Error {
  constructor(path: string) { super(`a file already exists at: ${path}`); this.name = 'FolderConflictError'; }
}
/** listFolders: the folder asked for does not exist. */
export class FolderNotFoundError extends Error {
  constructor(path: string) { super(`folder not found: ${path}`); this.name = 'FolderNotFoundError'; }
}

/** Where business expenses are sent (Morning in v1, Task 12). */
export interface AccountingDestination {
  /** `retry`: this item already had a send attempt (it may have reached the destination), so check for it first. */
  send(item: { pdf: Buffer; filename: string; fields: ExtractedFields; category: Category; retry?: boolean }):
    Promise<{ ref: string; mode: 'api_fields' | 'api_file' | 'email' }>;
  /**
   * Takes back a document sent earlier (`ref`/`mode` as send returned them). 'removed': it is gone; 'manual': this
   * destination cannot take it back by itself, so the owner must (the reason says why).
   */
  remove?(sent: { ref: string; mode: string | null; fields: ExtractedFields | null }):
    Promise<{ outcome: 'removed' | 'manual'; reason?: string }>;
  /**
   * Looks the document up in the destination before it is sent. Null: no way to look (e.g. no API keys).
   * found = the same document is already there (its id is recorded instead of sending); maybe = close, still sent.
   * Throws TransientError when the destination cannot be reached (the pipeline retries later).
   */
  findExisting?(fields: ExtractedFields): Promise<{ status: 'found' | 'maybe' | 'not_found' | 'unknown'; where?: 'expense' | 'draft'; morningId?: string } | null>;
}

export interface Deps {
  storage: StorageDestination;
  accounting: AccountingDestination | null;
  ai: AiProvider | null;
  settings: Settings;
  now: () => Date;
  /** Defaults to extractPdfText; injectable for tests. */
  extractText?: (pdf: Buffer) => Promise<{ text: string; pages: number; isScan: boolean }>;
}

/** Network, 429, 5xx from a destination: the pipeline retries with backoff. */
export class TransientError extends Error {
  constructor(message: string) { super(message); this.name = 'TransientError'; }
}

/** The accounting destination refused the document (4xx); message is its reason. Not retried. */
export class AccountingRejected extends Error {
  constructor(message: string) { super(message); this.name = 'AccountingRejected'; }
}
