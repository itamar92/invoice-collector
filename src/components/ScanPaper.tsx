import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { ApiError } from '../api.js';
import { t } from '../i18n/he.js';
import { prepare } from './UploadReceipt.js';
import { useCrop } from './CropDocument.js';
import type { Cropped } from './CropDocument.js';
import { Button, ErrorText, Icon } from './ui.js';

/** The server takes at most this much in one request (all pages together). */
const MAX_BYTES = 15 * 1024 * 1024;
const MAX_PAGES = 30;

/** A page: the cropped picture that is sent, and the photo it was cut from, so it can be cropped again. */
interface Page { blob: Blob; url: string; photo: Blob; crop: Cropped }

/** The pages as one request body: the photos one after another, and the length of each so the server can split them. */
export interface ScannedPaper { body: Blob; pages: number[]; name: string }

/**
 * Scanning a paper with the phone's camera, a page at a time: each photo is cropped to the paper and added as a
 * page (tap a page to crop it again), and the pages are sent together to become one PDF. On a computer the camera button opens the file picker instead.
 * `start`: open the camera as soon as the scanner opens (it was opened by a "scan" button).
 */
export function ScanPaper({ title, saveLabel, onSave, onClose, start = true, children }: {
  title: ReactNode; saveLabel: string; onSave: (paper: ScannedPaper) => Promise<void>; onClose: () => void; start?: boolean;
  children?: ReactNode;
}) {
  const ref = useRef<HTMLInputElement>(null);
  const [pages, setPages] = useState<Page[]>([]);
  const [busy, setBusy] = useState<'add' | 'save' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const opened = useRef(false);
  const cropper = useCrop();
  useEffect(() => {
    if (start && !opened.current) { opened.current = true; ref.current?.click(); }
  }, [start]);
  // The thumbnails' object URLs go with the scanner.
  const urls = useRef<string[]>([]);
  useEffect(() => () => { for (const u of urls.current) URL.revokeObjectURL(u); }, []);

  const size = pages.reduce((n, p) => n + p.blob.size, 0);
  const add = async (files: File[]) => {
    if (!files.length) return;
    setBusy('add'); setError(null);
    try {
      const added: Page[] = [];
      const take = files.slice(0, MAX_PAGES - pages.length);
      for (const [i, f] of take.entries()) {
        const photo = await prepare(f);
        if (photo.type === 'application/pdf' || /\.pdf$/i.test(f.name)) throw new ApiError(400, 'scan_photos_only');
        const crop = await cropper.crop(photo, take.length > 1 ? { progress: t('crop.of', { i: i + 1, n: take.length }) } : {});
        if (!crop) continue;
        const url = URL.createObjectURL(crop.blob);
        urls.current.push(url);
        added.push({ blob: crop.blob, url, photo, crop });
      }
      setPages((p) => [...p, ...added]);
    } catch (e) {
      setError((e as Error).message);
    } finally { setBusy(null); }
  };
  const recrop = async (i: number) => {
    const p = pages[i];
    const crop = await cropper.crop(p.photo, { start: p.crop });
    if (!crop) return;
    const url = URL.createObjectURL(crop.blob);
    urls.current.push(url);
    setPages((all) => all.map((q) => (q === p ? { ...q, blob: crop.blob, url, crop } : q)));
  };
  const remove = (i: number) => setPages((p) => p.filter((_, k) => k !== i));
  const move = (i: number, by: -1 | 1) => setPages((p) => {
    const next = [...p];
    const j = i + by;
    if (j < 0 || j >= next.length) return p;
    [next[i], next[j]] = [next[j], next[i]];
    return next;
  });
  const save = async () => {
    if (size > MAX_BYTES) { setError(t('error.too_large')); return; }
    setBusy('save'); setError(null);
    try {
      const stamp = new Date().toISOString().slice(0, 10);
      await onSave({ body: new Blob(pages.map((p) => p.blob), { type: 'application/octet-stream' }), pages: pages.map((p) => p.blob.size), name: `scan-${stamp}` });
    } catch (e) {
      setError((e as Error).message);
    } finally { setBusy(null); }
  };

  return (
    <div className="panel space-y-3">
      <div className="flex items-center gap-2">
        <span aria-hidden="true" className="grid size-10 place-items-center rounded-2xl bg-accent-tint text-accent-deep"><Icon name="camera" /></span>
        <h2 className="display flex-1 text-lg">{title}</h2>
        <Button variant="ghost" className="min-h-9" disabled={busy === 'save'} onClick={onClose}>{t('common.cancel')}</Button>
      </div>
      {children}
      <p className="text-sm text-muted">{pages.length === 0 ? t('scan.empty') : t('scan.pages', { n: pages.length })}</p>
      {pages.length > 0 && (
        <ol className="grid grid-cols-3 gap-2 sm:grid-cols-5">
          {pages.map((p, i) => (
            <li key={p.url} className="relative overflow-hidden rounded-xl border border-line bg-ground">
              <button type="button" className="block w-full" disabled={!!busy} aria-label={t('scan.recrop', { n: i + 1 })} title={t('scan.recrop', { n: i + 1 })}
                onClick={() => void recrop(i)}>
                <img src={p.url} alt={t('scan.page', { n: i + 1 })} className="aspect-[3/4] w-full bg-white object-contain" />
              </button>
              <span className="absolute start-1 top-1 rounded-md bg-white/90 px-1.5 text-xs font-semibold">{i + 1}</span>
              {/* RTL: the earlier page is on the right, so its arrow points right. */}
              <div className="absolute inset-x-0 bottom-0 flex justify-between bg-white/90 p-0.5">
                <button type="button" className="grid size-8 place-items-center rounded-lg hover:bg-ground disabled:opacity-30" disabled={i === 0 || !!busy}
                  aria-label={t('scan.earlier')} onClick={() => move(i, -1)}>›</button>
                <button type="button" className="grid size-8 place-items-center rounded-lg text-alert-deep hover:bg-alert-tint disabled:opacity-30" disabled={!!busy}
                  aria-label={t('scan.removePage', { n: i + 1 })} onClick={() => remove(i)}><Icon name="trash" className="size-4" /></button>
                <button type="button" className="grid size-8 place-items-center rounded-lg hover:bg-ground disabled:opacity-30" disabled={i === pages.length - 1 || !!busy}
                  aria-label={t('scan.later')} onClick={() => move(i, 1)}>‹</button>
              </div>
            </li>
          ))}
        </ol>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Button variant={pages.length ? 'secondary' : 'primary'} loading={busy === 'add'} disabled={!!busy || pages.length >= MAX_PAGES} onClick={() => ref.current?.click()}>
          <Icon name="camera" className="size-4" />{pages.length ? t('scan.addPage') : t('scan.takePhoto')}
        </Button>
        {pages.length > 0 && <Button loading={busy === 'save'} disabled={!!busy} onClick={() => void save()}>{saveLabel}</Button>}
      </div>
      <ErrorText>{error}</ErrorText>
      {cropper.node}
      <input ref={ref} type="file" accept="image/*" capture="environment" multiple hidden
        onChange={(e) => { const files = [...(e.target.files ?? [])]; e.target.value = ''; void add(files); }} />
    </div>
  );
}
