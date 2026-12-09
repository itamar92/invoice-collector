import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { PointerEvent as ReactPointerEvent, ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { DETECT_SIDE, FULL, detectPaper, outputSize, warp } from '../docScan.js';
import type { Pt, Quad } from '../docScan.js';
import { t } from '../i18n/he.js';
import { Button, Icon, Spinner } from './ui.js';

/** Long side of the cropped picture: the same cap as an uncropped photo. */
const MAX_SIDE = 3000;
/** How far (CSS px) from a corner a touch still grabs it. */
const GRAB = 48;
const LOUPE = 120;

/** What the cropper returns: the flattened paper as a JPEG, and the corners on the original (to crop again from). */
export interface Cropped { blob: Blob; quad: Quad; turns: number }

function loadCanvas(blob: Blob): Promise<HTMLCanvasElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      const c = document.createElement('canvas');
      c.width = img.naturalWidth; c.height = img.naturalHeight;
      c.getContext('2d')!.drawImage(img, 0, 0);
      resolve(c);
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('decode')); };
    img.src = url;
  });
}

/** The picture turned a quarter clockwise. */
function turnCanvas(src: HTMLCanvasElement): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = src.height; c.height = src.width;
  const g = c.getContext('2d')!;
  g.translate(c.width, 0); g.rotate(Math.PI / 2);
  g.drawImage(src, 0, 0);
  return c;
}
/** Corners of the picture after turnCanvas: (x, y) -> (1 - y, x), and top-left is again first. */
const turnQuad = (q: Quad): Quad => {
  const p = q.map(({ x, y }) => ({ x: 1 - y, y: x }));
  return [p[3], p[0], p[1], p[2]];
};

function detect(src: HTMLCanvasElement): Quad | null {
  const k = Math.min(1, DETECT_SIDE / Math.max(src.width, src.height));
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(src.width * k)); c.height = Math.max(1, Math.round(src.height * k));
  const g = c.getContext('2d', { willReadFrequently: true })!;
  g.drawImage(src, 0, 0, c.width, c.height);
  const { data } = g.getImageData(0, 0, c.width, c.height);
  return detectPaper({ data, width: c.width, height: c.height });
}

/** The paper inside `q` flattened, as a JPEG. Only the part of the picture around the paper is read. */
async function render(src: HTMLCanvasElement, q: Quad): Promise<Blob> {
  const W = src.width, H = src.height;
  const bx = Math.max(0, Math.floor(Math.min(...q.map((p) => p.x)) * W));
  const by = Math.max(0, Math.floor(Math.min(...q.map((p) => p.y)) * H));
  const bw = Math.max(1, Math.min(W, Math.ceil(Math.max(...q.map((p) => p.x)) * W)) - bx);
  const bh = Math.max(1, Math.min(H, Math.ceil(Math.max(...q.map((p) => p.y)) * H)) - by);
  const part = src.getContext('2d')!.getImageData(bx, by, bw, bh);
  const local = q.map((p) => ({ x: (p.x * W - bx) / bw, y: (p.y * H - by) / bh })) as Quad;
  const { width, height } = outputSize(q, W, H, MAX_SIDE);
  const pixels = warp({ data: part.data, width: bw, height: bh }, local, width, height);
  const out = document.createElement('canvas');
  out.width = width; out.height = height;
  out.getContext('2d')!.putImageData(new ImageData(pixels, width, height), 0, 0);
  const blob = await new Promise<Blob | null>((r) => out.toBlob(r, 'image/jpeg', 0.88));
  if (!blob) throw new Error('encode');
  return blob;
}

/**
 * Full screen step between taking a photo and sending it: the paper is found in the photo and its four corners
 * shown; the owner drags them to the paper's edges (a magnifier shows the corner under the finger), may turn the
 * picture or keep the whole photo, and only the flattened paper goes on. `start` re-opens an earlier crop.
 */
export function CropDocument({ photo, start, progress, onDone, onCancel }: {
  photo: Blob; start?: { quad: Quad; turns: number }; progress?: string;
  onDone: (c: Cropped) => void; onCancel: () => void;
}) {
  const [src, setSrc] = useState<HTMLCanvasElement | null>(null);
  const [quad, setQuad] = useState<Quad>(FULL);
  const [found, setFound] = useState<Quad | null>(null);
  const [turns, setTurns] = useState(0);
  const [busy, setBusy] = useState(false);
  const [drag, setDrag] = useState<number | null>(null);
  const [failed, setFailed] = useState(false);
  const stage = useRef<HTMLDivElement>(null);
  const view = useRef<HTMLCanvasElement>(null);
  const loupe = useRef<HTMLCanvasElement>(null);
  const [box, setBox] = useState({ left: 0, top: 0, width: 0, height: 0 });

  useEffect(() => {
    let live = true;
    loadCanvas(photo).then((c) => {
      if (!live) return;
      let s = c;
      for (let i = 0; i < (start?.turns ?? 0); i++) s = turnCanvas(s);
      const auto = detect(s);
      setSrc(s); setTurns(start?.turns ?? 0); setFound(auto); setQuad(start?.quad ?? auto ?? FULL);
    }).catch(() => { if (live) setFailed(true); });
    return () => { live = false; };
  }, [photo, start]);

  // The picture fitted into the stage; the corner overlay sits exactly on it.
  const fit = useCallback(() => {
    const el = stage.current;
    if (!el || !src) return;
    const sw = el.clientWidth, sh = el.clientHeight;
    const k = Math.min(sw / src.width, sh / src.height);
    const width = src.width * k, height = src.height * k;
    setBox({ left: (sw - width) / 2, top: (sh - height) / 2, width, height });
  }, [src]);
  useLayoutEffect(() => {
    fit();
    const ro = new ResizeObserver(fit);
    if (stage.current) ro.observe(stage.current);
    return () => ro.disconnect();
  }, [fit]);

  // The shown picture: drawn at about screen resolution, not the photo's full size.
  useEffect(() => {
    const c = view.current;
    if (!c || !src || !box.width) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    c.width = Math.round(box.width * dpr); c.height = Math.round(box.height * dpr);
    c.getContext('2d')!.drawImage(src, 0, 0, c.width, c.height);
  }, [src, box.width, box.height]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onCancel(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onCancel]);

  const at = (e: ReactPointerEvent): Pt => ({
    x: Math.min(1, Math.max(0, (e.clientX - (stage.current!.getBoundingClientRect().left + box.left)) / box.width)),
    y: Math.min(1, Math.max(0, (e.clientY - (stage.current!.getBoundingClientRect().top + box.top)) / box.height)),
  });
  const drawLoupe = (p: Pt) => {
    const c = loupe.current;
    if (!c || !src) return;
    const g = c.getContext('2d')!;
    const r = (LOUPE / 2) * (src.width / box.width) / 2.5; // 2.5x the shown size
    g.fillStyle = '#2a2130'; g.fillRect(0, 0, LOUPE, LOUPE);
    g.drawImage(src, p.x * src.width - r, p.y * src.height - r, 2 * r, 2 * r, 0, 0, LOUPE, LOUPE);
    g.strokeStyle = '#1f7a55'; g.lineWidth = 2;
    g.beginPath(); g.moveTo(LOUPE / 2, 0); g.lineTo(LOUPE / 2, LOUPE); g.moveTo(0, LOUPE / 2); g.lineTo(LOUPE, LOUPE / 2); g.stroke();
  };
  const down = (e: ReactPointerEvent) => {
    if (busy || !box.width) return;
    const p = at(e);
    let best = -1, bestD = GRAB;
    quad.forEach((q, i) => {
      const d = Math.hypot((q.x - p.x) * box.width, (q.y - p.y) * box.height);
      if (d < bestD) { bestD = d; best = i; }
    });
    if (best < 0) return;
    (e.target as Element).setPointerCapture(e.pointerId);
    setDrag(best);
    drawLoupe(quad[best]);
  };
  const move = (e: ReactPointerEvent) => {
    if (drag === null) return;
    const p = at(e);
    setQuad((q) => { const n = [...q] as Quad; n[drag] = p; return n; });
    drawLoupe(p);
  };
  const up = () => setDrag(null);

  const rotate = () => {
    if (!src) return;
    setSrc(turnCanvas(src));
    setQuad(turnQuad(quad));
    setFound(found ? turnQuad(found) : null);
    setTurns((n) => (n + 1) % 4);
  };
  const isFull = quad.every((p, i) => Math.abs(p.x - FULL[i].x) < 1e-6 && Math.abs(p.y - FULL[i].y) < 1e-6);
  const use = async () => {
    if (!src) return;
    setBusy(true);
    try {
      await new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0))); // let the spinner show
      onDone({ blob: await render(src, quad), quad, turns });
    } catch {
      setFailed(true); setBusy(false);
    }
  };

  const pts = quad.map((p) => `${p.x * box.width},${p.y * box.height}`).join(' ');
  const loupeAtEnd = drag !== null && quad[drag].x < 0.5; // keep the magnifier away from the finger
  const node: ReactNode = (
    <div role="dialog" aria-modal="true" aria-label={t('crop.title')} className="fixed inset-0 z-[80] flex flex-col bg-ink text-white">
      <div className="flex items-start gap-3 px-4 pb-2 pt-[calc(0.75rem+env(safe-area-inset-top))]">
        <div className="flex-1">
          <h2 className="display text-lg">{t('crop.title')}{progress && <span className="ms-2 text-sm font-normal text-white/70">{progress}</span>}</h2>
          <p className="text-[13px] text-white/75">{src && !found && !start ? t('crop.notFound') : t('crop.hint')}</p>
        </div>
        <button type="button" aria-label={t('common.cancel')} onClick={onCancel} className="grid size-10 place-items-center rounded-xl hover:bg-white/10"><Icon name="close" /></button>
      </div>
      <div ref={stage} className="relative mx-4 min-h-0 flex-1 select-none">
        {!src && !failed && <div className="absolute inset-0 grid place-items-center"><Spinner className="size-8" /></div>}
        {failed && <div className="absolute inset-0 grid place-items-center text-sm">{t('error.unsupported_file')}</div>}
        {src && (
          <div className="absolute" style={box}>
            <canvas ref={view} className="block size-full" />
            <svg className="absolute inset-0 size-full touch-none" onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up}>
              <path fillRule="evenodd" fill="rgba(20,14,24,0.6)" d={`M0,0H${box.width}V${box.height}H0Z M${pts.replace(/ /g, ' L')}Z`} />
              <polygon points={pts} fill="none" stroke="#dcf0e6" strokeWidth="2" />
              {quad.map((p, i) => (
                <g key={i} aria-label={t('crop.corner', { n: i + 1 })}>
                  <circle cx={p.x * box.width} cy={p.y * box.height} r={GRAB / 2} fill="transparent" />
                  <circle cx={p.x * box.width} cy={p.y * box.height} r={drag === i ? 13 : 10} fill="#1f7a55" stroke="#fff" strokeWidth="2.5" />
                </g>
              ))}
            </svg>
          </div>
        )}
        <canvas ref={loupe} width={LOUPE} height={LOUPE} aria-hidden="true"
          className={`pointer-events-none absolute top-2 rounded-full border-2 border-white shadow-soft ${drag === null ? 'hidden' : ''} ${loupeAtEnd ? 'left-2' : 'right-2'}`}
          style={{ width: LOUPE, height: LOUPE }} />
      </div>
      <div className="flex flex-wrap items-center justify-center gap-2 px-4 pb-[calc(0.75rem+env(safe-area-inset-bottom))] pt-3">
        <Button variant="secondary" disabled={!src || busy} onClick={rotate}><Icon name="rotate" className="size-4" />{t('crop.rotate')}</Button>
        {found && isFull
          ? <Button variant="secondary" disabled={busy} onClick={() => setQuad(found)}><Icon name="magic" className="size-4" />{t('crop.auto')}</Button>
          : <Button variant="secondary" disabled={!src || busy} onClick={() => setQuad(FULL)}><Icon name="expand" className="size-4" />{t('crop.whole')}</Button>}
        <Button className="min-w-32" loading={busy} disabled={!src} onClick={() => void use()}><Icon name="check" className="size-4" />{t('crop.use')}</Button>
      </div>
    </div>
  );
  return createPortal(node, document.body);
}

/**
 * The cropper as a step in a flow: `crop(photo)` opens it and resolves with the cropped picture, or null when the
 * owner cancels. Render `node` somewhere in the component.
 */
export function useCrop(): { node: ReactNode; crop: (photo: Blob, opts?: { start?: Cropped; progress?: string }) => Promise<Cropped | null> } {
  const [job, setJob] = useState<{ photo: Blob; start?: Cropped; progress?: string; done: (c: Cropped | null) => void } | null>(null);
  const crop = useCallback((photo: Blob, opts: { start?: Cropped; progress?: string } = {}) =>
    new Promise<Cropped | null>((done) => setJob({ photo, ...opts, done })), []);
  const node = job && (
    <CropDocument photo={job.photo} start={job.start} progress={job.progress}
      onDone={(c) => { setJob(null); job.done(c); }} onCancel={() => { setJob(null); job.done(null); }} />
  );
  return { node, crop };
}
