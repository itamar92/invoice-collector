/**
 * Finding a paper in a photo and flattening it, in the browser and without libraries: the paper is the large bright
 * shape on a darker background (a receipt on a car seat, a dashboard, a table). Pure functions over RGBA pixels, so
 * they run the same in a test.
 */

export interface Pt { x: number; y: number }
/** Corners in order: top-left, top-right, bottom-right, bottom-left of the paper as it should come out. */
export type Quad = [Pt, Pt, Pt, Pt];
export interface Pixels { data: Uint8ClampedArray; width: number; height: number }

/** The whole picture, in 0..1 coordinates. */
export const FULL: Quad = [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }, { x: 0, y: 1 }];

/** Long side the photo is shrunk to before looking for the paper. */
export const DETECT_SIDE = 360;

function otsu(lum: Uint8Array): number {
  const hist = new Array<number>(256).fill(0);
  for (const v of lum) hist[v]++;
  const total = lum.length;
  let sum = 0;
  for (let i = 0; i < 256; i++) sum += i * hist[i];
  let sumB = 0, wB = 0, best = 0, at = 127;
  for (let t = 0; t < 256; t++) {
    wB += hist[t];
    if (!wB) continue;
    const wF = total - wB;
    if (!wF) break;
    sumB += t * hist[t];
    const mB = sumB / wB, mF = (sum - sumB) / wF;
    const between = wB * wF * (mB - mF) ** 2;
    if (between > best) { best = between; at = t; }
  }
  return at;
}

/** Signed area (shoelace); positive for clockwise points in screen coordinates. */
function area(p: Pt[]): number {
  let a = 0;
  for (let i = 0; i < p.length; i++) { const q = p[i], r = p[(i + 1) % p.length]; a += q.x * r.y - r.x * q.y; }
  return a / 2;
}

function hull(points: Pt[]): Pt[] {
  const p = [...points].sort((a, b) => a.x - b.x || a.y - b.y);
  if (p.length < 3) return p;
  const cross = (o: Pt, a: Pt, b: Pt) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
  const lower: Pt[] = [], upper: Pt[] = [];
  for (const q of p) { while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], q) <= 0) lower.pop(); lower.push(q); }
  for (const q of p.reverse()) { while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], q) <= 0) upper.pop(); upper.push(q); }
  return [...lower.slice(0, -1), ...upper.slice(0, -1)];
}

/** The hull cut down to four corners, each step dropping the corner whose loss shrinks the shape least. */
function toFour(h: Pt[]): Pt[] {
  const p = [...h];
  while (p.length > 4) {
    let drop = 0, least = Infinity;
    for (let i = 0; i < p.length; i++) {
      const a = p[(i - 1 + p.length) % p.length], b = p[i], c = p[(i + 1) % p.length];
      const lost = Math.abs((b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x));
      if (lost < least) { least = lost; drop = i; }
    }
    p.splice(drop, 1);
  }
  return p;
}

/** Four points as top-left, top-right, bottom-right, bottom-left (clockwise on screen, starting nearest the top-left). */
export function order(p: Pt[]): Quad {
  const cx = p.reduce((s, q) => s + q.x, 0) / p.length, cy = p.reduce((s, q) => s + q.y, 0) / p.length;
  const s = [...p].sort((a, b) => Math.atan2(a.y - cy, a.x - cx) - Math.atan2(b.y - cy, b.x - cx));
  let first = 0;
  s.forEach((q, i) => { if (q.x + q.y < s[first].x + s[first].y) first = i; });
  return [0, 1, 2, 3].map((k) => s[(first + k) % 4]) as Quad;
}

/**
 * The paper's corners in 0..1 coordinates, or null when no paper stands out (a white sheet on a white table, or the
 * paper fills the photo): then the owner sets the corners by hand. `px` is the photo already shrunk to about DETECT_SIDE.
 */
export function detectPaper(px: Pixels): Quad | null {
  const { data, width: w, height: h } = px;
  const n = w * h;
  if (n < 64) return null;
  // Luminance, smoothed with a 3x3 box so print and paper grain do not split the sheet.
  const raw = new Uint8Array(n);
  for (let i = 0; i < n; i++) raw[i] = (data[i * 4] * 299 + data[i * 4 + 1] * 587 + data[i * 4 + 2] * 114) / 1000;
  const lum = new Uint8Array(n);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let s = 0, c = 0;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const xx = x + dx, yy = y + dy;
      if (xx >= 0 && yy >= 0 && xx < w && yy < h) { s += raw[yy * w + xx]; c++; }
    }
    lum[y * w + x] = s / c;
  }
  const t = otsu(lum);
  // Bright, then eroded once so a thin bright strip does not join the paper to a bright background.
  const bright = new Uint8Array(n);
  for (let i = 0; i < n; i++) bright[i] = lum[i] > t ? 1 : 0;
  const mask = new Uint8Array(n);
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
    const i = y * w + x;
    mask[i] = bright[i] & bright[i - 1] & bright[i + 1] & bright[i - w] & bright[i + w];
  }
  // The largest bright region (4-connected).
  const label = new Int32Array(n).fill(-1);
  const stack: number[] = [];
  let bestSize = 0, bestId = -1, id = 0;
  for (let s = 0; s < n; s++) {
    if (!mask[s] || label[s] >= 0) continue;
    let size = 0;
    label[s] = id; stack.push(s);
    while (stack.length) {
      const i = stack.pop()!; size++;
      const x = i % w;
      for (const j of [i - w, i + w, x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1]) {
        if (j >= 0 && j < n && mask[j] && label[j] < 0) { label[j] = id; stack.push(j); }
      }
    }
    if (size > bestSize) { bestSize = size; bestId = id; }
    id++;
  }
  if (bestId < 0 || bestSize < n * 0.06 || bestSize > n * 0.95) return null;
  // Its outline: the first and last pixel of each row is enough for the hull.
  // Pixel x covers x..x+1; the erosion took one pixel off every side, so the paper reaches one further out.
  const edge: Pt[] = [];
  let top = -1, bottom = -1;
  for (let y = 0; y < h; y++) {
    let lo = -1, hi = -1;
    for (let x = 0; x < w; x++) if (label[y * w + x] === bestId) { if (lo < 0) lo = x; hi = x; }
    if (lo < 0) continue;
    if (top < 0) top = y;
    bottom = y;
    edge.push({ x: lo - 1, y }, { x: hi + 2, y }, { x: lo - 1, y: y + 1 }, { x: hi + 2, y: y + 1 });
  }
  for (const p of edge) { if (p.y === top) p.y = top - 1; else if (p.y === bottom + 1) p.y = bottom + 2; }
  const h4 = toFour(hull(edge));
  if (h4.length < 4) return null;
  const quad = order(h4.map((p) => ({ x: Math.min(1, Math.max(0, p.x / w)), y: Math.min(1, Math.max(0, p.y / h)) })));
  // Nearly the whole photo: nothing worth cropping, and probably not a paper at all.
  if (Math.abs(area(quad)) > 0.97) return null;
  return quad;
}

/** Corners turned a quarter clockwise: the flattened paper comes out rotated 90° to the right. */
export const turn = (q: Quad): Quad => [q[3], q[0], q[1], q[2]];

const dist = (a: Pt, b: Pt) => Math.hypot(a.x - b.x, a.y - b.y);

/** Output size for the quad (in the photo's pixels), its long side at most `maxSide`. */
export function outputSize(q: Quad, w: number, h: number, maxSide: number): { width: number; height: number } {
  const px = q.map((p) => ({ x: p.x * w, y: p.y * h }));
  let ow = Math.max(dist(px[0], px[1]), dist(px[3], px[2]));
  let oh = Math.max(dist(px[0], px[3]), dist(px[1], px[2]));
  const k = Math.min(1, maxSide / Math.max(ow, oh));
  ow = Math.max(1, Math.round(ow * k)); oh = Math.max(1, Math.round(oh * k));
  return { width: ow, height: oh };
}

/** The projective map taking the unit square's corners (0,0),(1,0),(1,1),(0,1) to the quad's. */
function homography(q: Pt[]): number[] {
  const [p0, p1, p2, p3] = q;
  const dx1 = p1.x - p2.x, dx2 = p3.x - p2.x, dx3 = p0.x - p1.x + p2.x - p3.x;
  const dy1 = p1.y - p2.y, dy2 = p3.y - p2.y, dy3 = p0.y - p1.y + p2.y - p3.y;
  const den = dx1 * dy2 - dx2 * dy1 || 1e-12;
  const g = (dx3 * dy2 - dx2 * dy3) / den, hh = (dx1 * dy3 - dx3 * dy1) / den;
  return [p1.x - p0.x + g * p1.x, p3.x - p0.x + hh * p3.x, p0.x, p1.y - p0.y + g * p1.y, p3.y - p0.y + hh * p3.y, p0.y, g, hh];
}

/** The paper inside `q` (0..1 coordinates of `src`) flattened into a `width` x `height` picture, bilinear. */
export function warp(src: Pixels, q: Quad, width: number, height: number): Uint8ClampedArray {
  const { data, width: sw, height: sh } = src;
  const [a, b, c, d, e, f, g, h] = homography(q.map((p) => ({ x: p.x * sw - 0.5, y: p.y * sh - 0.5 })));
  const out = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    const v = (y + 0.5) / height;
    for (let x = 0; x < width; x++) {
      const u = (x + 0.5) / width;
      const z = g * u + h * v + 1;
      let sx = (a * u + b * v + c) / z, sy = (d * u + e * v + f) / z;
      sx = Math.min(sw - 1, Math.max(0, sx)); sy = Math.min(sh - 1, Math.max(0, sy));
      const x0 = Math.floor(sx), y0 = Math.floor(sy), x1 = Math.min(sw - 1, x0 + 1), y1 = Math.min(sh - 1, y0 + 1);
      const fx = sx - x0, fy = sy - y0;
      const i00 = (y0 * sw + x0) * 4, i10 = (y0 * sw + x1) * 4, i01 = (y1 * sw + x0) * 4, i11 = (y1 * sw + x1) * 4;
      const o = (y * width + x) * 4;
      for (let k = 0; k < 3; k++) {
        const top = data[i00 + k] + (data[i10 + k] - data[i00 + k]) * fx;
        const bot = data[i01 + k] + (data[i11 + k] - data[i01 + k]) * fx;
        out[o + k] = top + (bot - top) * fy;
      }
      out[o + 3] = 255;
    }
  }
  return out;
}
