import ExcelJS from 'exceljs';
import { getDb } from '../db.js';
import type { Settings } from '../settings.js';
import { DOC_DATE, SPACE_SQL, getItem, getItemPdf } from './items.js';
import { buildFilename, rootFor, sanitizePart } from './naming.js';
import { fileInto } from './pipeline.js';
import { DOC_TYPE_HE } from './types.js';
import type { Deps, ItemState } from './types.js';

/**
 * Expenses for an accountant who has no API: a "package" is a folder in the owner's cloud holding an Excel summary
 * and a copy of every PDF of a period. The owner shares the parent folder with the accountant once, by hand; the
 * app only fills it. A document belongs to at most one package, which is how "already sent" is known: the next
 * package holds only what is new, and a document of an already-packaged period that turned up later is marked late.
 */

export interface Period { from: string; to: string }
export type PresetKey = 'prev_vat' | 'cur_vat' | 'this_year' | 'last_year';
export interface Preset extends Period { key: PresetKey; label: string }

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const pad = (n: number) => String(n).padStart(2, '0');
const lastDay = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate();
const round = (n: number) => Math.round(n * 100) / 100;

export function isPeriod(p: Period): boolean {
  return DATE_RE.test(p.from) && DATE_RE.test(p.to) && p.from <= p.to;
}

/** `2026-09_2026-10` for whole months, `2026` for a whole year, else the two dates. Used as the folder name. */
export function periodLabel(p: Period): string {
  const [fy, fm, fd] = p.from.split('-').map(Number) as [number, number, number];
  const [ty, tm, td] = p.to.split('-').map(Number) as [number, number, number];
  const wholeMonths = fd === 1 && td === lastDay(ty, tm);
  if (!wholeMonths) return `${p.from}_${p.to}`;
  if (fy === ty && fm === 1 && tm === 12) return String(fy);
  if (fy === ty && fm === tm) return `${fy}-${pad(fm)}`;
  return `${fy}-${pad(fm)}_${ty}-${pad(tm)}`;
}

/** The periods offered: the two-month VAT period before this one, the current one, this year and last year. */
export function periodPresets(now: Date, timezone: string): Preset[] {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit' })
    .formatToParts(now).map((x) => [x.type, x.value]));
  const y = Number(parts.year);
  const m = Number(parts.month);
  const start = m % 2 === 1 ? m : m - 1; // VAT periods: Jan-Feb, Mar-Apr, ...
  const two = (yy: number, s: number): Period => ({ from: `${yy}-${pad(s)}-01`, to: `${yy}-${pad(s + 1)}-${pad(lastDay(yy, s + 1))}` });
  const year = (yy: number): Period => ({ from: `${yy}-01-01`, to: `${yy}-12-31` });
  const mk = (key: PresetKey, p: Period): Preset => ({ key, ...p, label: periodLabel(p) });
  return [
    mk('prev_vat', start === 1 ? two(y - 1, 11) : two(y, start - 2)),
    mk('cur_vat', two(y, start)),
    mk('this_year', year(y)),
    mk('last_year', year(y - 1)),
  ];
}

export interface PackageRow {
  id: string; date: string; vendor: string | null; taxId: string | null; docType: string | null; docNumber: string | null;
  category: string | null; net: number | null; vat: number | null; total: number | null; currency: string;
  allocationNumber: string | null; description: string | null; fileName: string; late: boolean;
}
export interface CurrencyTotal { currency: string; count: number; net: number; vat: number; total: number }
export interface Preview {
  period: Period; label: string; rows: PackageRow[]; totals: CurrencyTotal[];
  /** Rows that belong to a period already packaged, and arrived (or were filed) only later. */
  late: number;
  /** Business documents dated in the period that are not filed yet, so they are not in this package. */
  pending: number;
}

/** Filed business expenses that are in no package yet. */
const UNSENT = `state IN ('stored', 'done') AND kind = 'expense' AND storage_path IS NOT NULL AND fields_json IS NOT NULL
  AND ${SPACE_SQL} = 'business' AND id NOT IN (SELECT item_id FROM accountant_package_items)`;
const DAY = `substr(${DOC_DATE}, 1, 10)`;
const NOT_FILED: ItemState[] = ['queued', 'waiting_ai', 'needs_attention', 'awaiting_vendor', 'awaiting_backfill_approval', 'ready'];

function rowOf(id: string, late: boolean, settings: Settings, fileName?: string | null): PackageRow | null {
  const item = getItem(id);
  const f = item?.fields;
  if (!item || !f) return null;
  const base = (p: string) => p.slice(p.lastIndexOf('/') + 1);
  return {
    id, date: (f.issueDate ?? item.createdAt).slice(0, 10), vendor: f.vendorName, taxId: f.vendorTaxId,
    docType: f.docType, docNumber: f.docNumber, category: f.category, net: f.net, vat: f.vat, total: f.total,
    currency: f.currency ?? settings.currency, allocationNumber: f.allocationNumber, description: f.description,
    fileName: fileName ?? (item.storagePath ? base(item.storagePath) : buildFilename(f, settings, item.space)), late,
  };
}

export function totalsOf(rows: PackageRow[]): CurrencyTotal[] {
  const by = new Map<string, CurrencyTotal>();
  for (const r of rows) {
    const t = by.get(r.currency) ?? { currency: r.currency, count: 0, net: 0, vat: 0, total: 0 };
    t.count++; t.net += r.net ?? 0; t.vat += r.vat ?? 0; t.total += r.total ?? 0;
    by.set(r.currency, t);
  }
  return [...by.values()].map((t) => ({ ...t, net: round(t.net), vat: round(t.vat), total: round(t.total) }))
    .sort((a, b) => b.count - a.count || a.currency.localeCompare(b.currency));
}

/** What a package for `period` would hold right now. Nothing is written. */
export function previewPackage(period: Period, settings: Settings): Preview {
  const db = getDb();
  const inPeriod = db.prepare(`SELECT id FROM items WHERE ${UNSENT} AND ${DAY} BETWEEN ? AND ? ORDER BY ${DAY}, rowid`)
    .pluck().all(period.from, period.to) as string[];
  // Late: dated before this period, inside a period some package already covered.
  const lateIds = db.prepare(
    `SELECT id FROM items WHERE ${UNSENT} AND ${DAY} < ? AND EXISTS (
       SELECT 1 FROM accountant_packages p WHERE p.period_from <= ${DAY} AND p.period_to >= ${DAY})
     ORDER BY ${DAY}, rowid`).pluck().all(period.from) as string[];
  const rows = [
    ...lateIds.map((id) => rowOf(id, true, settings)),
    ...inPeriod.map((id) => rowOf(id, false, settings)),
  ].filter((r): r is PackageRow => r !== null);
  const pending = db.prepare(
    `SELECT COUNT(*) FROM items WHERE state IN (${NOT_FILED.map(() => '?').join(',')}) AND kind = 'expense'
       AND ${SPACE_SQL} = 'business' AND ${DAY} BETWEEN ? AND ?`).pluck().get(...NOT_FILED, period.from, period.to) as number;
  return { period, label: periodLabel(period), rows, totals: totalsOf(rows), late: lateIds.length, pending };
}

export interface PackageInfo {
  id: number; createdAt: string; period: Period; label: string; folder: string; status: 'building' | 'ready' | 'failed';
  error: string | null; summaryPath: string | null; finishedAt: string | null;
  count: number; uploaded: number; late: number; totals: CurrencyTotal[];
}

function packageRows(id: number, settings: Settings): PackageRow[] {
  const items = getDb().prepare('SELECT item_id, late, file_name FROM accountant_package_items WHERE package_id = ? ORDER BY rowid')
    .all(id) as { item_id: string; late: number; file_name: string | null }[];
  return items.map((i) => rowOf(i.item_id, i.late === 1, settings, i.file_name)).filter((r): r is PackageRow => r !== null)
    .sort((a, b) => Number(b.late) - Number(a.late) || a.date.localeCompare(b.date));
}

export function getPackage(id: number, settings: Settings): PackageInfo | null {
  const p = getDb().prepare('SELECT * FROM accountant_packages WHERE id = ?').get(id) as Record<string, unknown> | undefined;
  if (!p) return null;
  const rows = packageRows(id, settings);
  const uploaded = getDb().prepare('SELECT COUNT(*) FROM accountant_package_items WHERE package_id = ? AND file_name IS NOT NULL')
    .pluck().get(id) as number;
  return {
    id, createdAt: p.created_at as string, period: { from: p.period_from as string, to: p.period_to as string },
    label: p.label as string, folder: p.folder as string, status: p.status as PackageInfo['status'],
    error: p.error as string | null, summaryPath: p.summary_path as string | null, finishedAt: p.finished_at as string | null,
    count: rows.length, uploaded, late: rows.filter((r) => r.late).length, totals: totalsOf(rows),
  };
}

export function listPackages(settings: Settings): PackageInfo[] {
  const ids = getDb().prepare('SELECT id FROM accountant_packages ORDER BY id DESC').pluck().all() as number[];
  return ids.map((id) => getPackage(id, settings)).filter((p): p is PackageInfo => p !== null);
}

export class EmptyPackageError extends Error {
  constructor() { super('accountant_nothing_to_send'); this.name = 'EmptyPackageError'; }
}

/** The package folder: `<root>/<accountant folder>/<label>`; a later package of the same period gets a numbered name. */
function folderFor(label: string, settings: Settings): string {
  const same = getDb().prepare('SELECT COUNT(*) FROM accountant_packages WHERE label = ?').pluck().get(label) as number;
  const name = same === 0 ? label : `${label} - השלמה ${same + 1}`;
  const parent = sanitizePart(settings.accountant.folder) || 'לרואה חשבון';
  return `${rootFor(settings)}/${parent}/${name}`.replace(/\/{2,}/g, '/');
}

/**
 * Records a new package for `period` with everything previewPackage lists, in state `building`. From this moment
 * its documents count as sent (a second package cannot take them); deletePackage gives them back.
 */
export function createPackage(period: Period, settings: Settings, now: Date): number {
  const db = getDb();
  return db.transaction(() => {
    const preview = previewPackage(period, settings);
    if (preview.rows.length === 0) throw new EmptyPackageError();
    const id = Number(db.prepare(
      `INSERT INTO accountant_packages (created_at, period_from, period_to, label, folder, status) VALUES (?, ?, ?, ?, ?, 'building')`)
      .run(now.toISOString(), period.from, period.to, preview.label, folderFor(preview.label, settings)).lastInsertRowid);
    const add = db.prepare('INSERT INTO accountant_package_items (package_id, item_id, late) VALUES (?, ?, ?)');
    for (const r of preview.rows) add.run(id, r.id, r.late ? 1 : 0);
    return id;
  })();
}

/**
 * Fills the package's folder: each PDF not uploaded yet, then the Excel summary. Safe to run again after a
 * failure or a restart: what is already there is not uploaded twice. Ends in `ready` or `failed` (with the reason).
 */
export async function buildPackage(id: number, deps: Deps): Promise<void> {
  const db = getDb();
  const pkg = getPackage(id, deps.settings);
  if (!pkg) throw new Error(`Unknown package: ${id}`);
  db.prepare(`UPDATE accountant_packages SET status = 'building', error = NULL, finished_at = NULL WHERE id = ?`).run(id);
  try {
    const todo = db.prepare('SELECT item_id FROM accountant_package_items WHERE package_id = ? AND file_name IS NULL ORDER BY rowid')
      .pluck().all(id) as string[];
    for (const itemId of todo) {
      const pdf = getItemPdf(itemId);
      const row = rowOf(itemId, false, deps.settings);
      if (!pdf || !row) throw new Error(`document ${itemId} has no PDF`);
      const filed = await fileInto(deps.storage, pkg.folder, row.fileName, pdf);
      if (!filed) throw new Error(`no free file name for ${row.fileName}`);
      db.prepare('UPDATE accountant_package_items SET file_name = ? WHERE package_id = ? AND item_id = ?')
        .run(filed.path.slice(filed.path.lastIndexOf('/') + 1), id, itemId);
    }
    if (!pkg.summaryPath) {
      const xlsx = await buildWorkbook(packageRows(id, deps.settings), pkg, deps.settings);
      const filed = await fileInto(deps.storage, pkg.folder, `סיכום הוצאות ${pkg.label}.xlsx`, xlsx);
      if (!filed) throw new Error('no free file name for the summary');
      db.prepare('UPDATE accountant_packages SET summary_path = ? WHERE id = ?').run(filed.path, id);
    }
    db.prepare(`UPDATE accountant_packages SET status = 'ready', finished_at = ? WHERE id = ?`).run(deps.now().toISOString(), id);
  } catch (e) {
    if (e instanceof Error && e.name === 'SqliteError') throw e;
    db.prepare(`UPDATE accountant_packages SET status = 'failed', error = ?, finished_at = ? WHERE id = ?`)
      .run((e instanceof Error ? e.message : String(e)).slice(0, 500), deps.now().toISOString(), id);
  }
}

/** Forgets a package, so its documents can go into a new one. The folder in the cloud is not touched. */
export function deletePackage(id: number): boolean {
  return getDb().prepare('DELETE FROM accountant_packages WHERE id = ?').run(id).changes > 0;
}

const HEADERS = [
  ['תאריך', 12], ['ספק', 28], ['ע.מ / ח.פ', 14], ['סוג מסמך', 16], ['מספר מסמך', 14], ['קטגוריה', 26],
  ['לפני מע״מ', 12], ['מע״מ', 11], ['סה״כ', 12], ['מטבע', 8], ['מספר הקצאה', 14], ['תיאור', 30], ['שם הקובץ', 50], ['הערה', 22],
] as const;

/** The Excel summary: one right-to-left sheet, a row per document, then a totals row per currency. */
export async function buildWorkbook(rows: PackageRow[], pkg: Pick<PackageInfo, 'label' | 'period' | 'createdAt'>, settings: Settings): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  // Fixed dates: the file's content depends only on the package.
  wb.created = new Date(pkg.createdAt);
  wb.modified = new Date(pkg.createdAt);
  const ws = wb.addWorksheet(`הוצאות ${pkg.label}`.slice(0, 31), { views: [{ rightToLeft: true, state: 'frozen', ySplit: 1 }] });
  ws.columns = HEADERS.map(([header, width]) => ({ header, width }));
  ws.getRow(1).font = { bold: true };
  const date = (s: string) => (DATE_RE.test(s) ? new Date(`${s}T00:00:00Z`) : s);
  for (const r of rows) {
    ws.addRow([
      date(r.date), r.vendor, r.taxId, r.docType ? DOC_TYPE_HE[r.docType as keyof typeof DOC_TYPE_HE] ?? r.docType : null, r.docNumber,
      r.category, r.net, r.vat, r.total, r.currency === settings.currency ? settings.currencyLabel : r.currency,
      r.allocationNumber, r.description, r.fileName, r.late ? 'שייך לתקופה שכבר נשלחה' : null,
    ]);
  }
  ws.getColumn(1).numFmt = 'dd/mm/yyyy';
  for (const c of [7, 8, 9]) ws.getColumn(c).numFmt = '#,##0.00';
  ws.addRow([]);
  for (const t of totalsOf(rows)) {
    const row = ws.addRow([
      null, `סה״כ (${t.count} מסמכים)`, null, null, null, null, t.net, t.vat, t.total,
      t.currency === settings.currency ? settings.currencyLabel : t.currency,
    ]);
    row.font = { bold: true };
  }
  return Buffer.from(await wb.xlsx.writeBuffer());
}
