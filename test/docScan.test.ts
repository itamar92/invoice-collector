import { test } from 'node:test';
import assert from 'node:assert/strict';
import { detectPaper, order, outputSize, turn, warp } from '../src/docScan.js';
import type { Pixels, Pt, Quad } from '../src/docScan.js';

/** A w x h photo: a dark, slightly noisy background with a white paper inside `paper` (pixel corners), dark print on it. */
function photo(w: number, h: number, paper: Pt[], bg = 70): Pixels {
  const data = new Uint8ClampedArray(w * h * 4);
  const inside = (x: number, y: number) => {
    let s = 0;
    for (let i = 0; i < 4; i++) {
      const a = paper[i], b = paper[(i + 1) % 4];
      const c = (b.x - a.x) * (y - a.y) - (b.y - a.y) * (x - a.x);
      if (c !== 0) { if (s === 0) s = Math.sign(c); else if (Math.sign(c) !== s) return false; }
    }
    return true;
  };
  let seed = 7;
  const noise = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return (seed % 30) - 15; };
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let v = bg + noise();
    if (inside(x + 0.5, y + 0.5)) v = (y % 9 === 4 && x % 5 < 3) ? 40 : 235 + noise() / 3; // lines of print
    const o = (y * w + x) * 4;
    data[o] = data[o + 1] = data[o + 2] = v; data[o + 3] = 255;
  }
  return { data, width: w, height: h };
}

const near = (q: Quad, want: Pt[], w: number, h: number, tol = 0.02) => q.forEach((p, i) => {
  assert.ok(Math.abs(p.x - want[i].x / w) < tol && Math.abs(p.y - want[i].y / h) < tol,
    `corner ${i}: got ${p.x.toFixed(3)},${p.y.toFixed(3)} want ${(want[i].x / w).toFixed(3)},${(want[i].y / h).toFixed(3)}`);
});

test('detectPaper finds an upright receipt on a dark seat', () => {
  const corners = [{ x: 100, y: 30 }, { x: 200, y: 30 }, { x: 200, y: 330 }, { x: 100, y: 330 }];
  const q = detectPaper(photo(300, 360, corners));
  assert.ok(q);
  near(q, corners, 300, 360);
});

test('detectPaper finds a tilted paper photographed at an angle', () => {
  const corners = [{ x: 80, y: 60 }, { x: 250, y: 40 }, { x: 280, y: 300 }, { x: 60, y: 320 }];
  const q = detectPaper(photo(340, 360, corners));
  assert.ok(q);
  near(q, corners, 340, 360);
});

test('detectPaper gives up when nothing stands out', () => {
  assert.equal(detectPaper(photo(200, 200, [{ x: 0, y: 0 }, { x: 0, y: 0 }, { x: 0, y: 0 }, { x: 0, y: 0 }])), null);
  assert.equal(detectPaper(photo(200, 200, [{ x: 0, y: 0 }, { x: 200, y: 0 }, { x: 200, y: 200 }, { x: 0, y: 200 }])), null);
});

test('order puts corners as top-left, top-right, bottom-right, bottom-left', () => {
  const q = order([{ x: 0.9, y: 0.9 }, { x: 0.1, y: 0.1 }, { x: 0.1, y: 0.9 }, { x: 0.9, y: 0.1 }]);
  assert.deepEqual(q, [{ x: 0.1, y: 0.1 }, { x: 0.9, y: 0.1 }, { x: 0.9, y: 0.9 }, { x: 0.1, y: 0.9 }]);
});

test('warp flattens the paper: only paper pixels come out', () => {
  const corners = [{ x: 80, y: 60 }, { x: 250, y: 40 }, { x: 280, y: 300 }, { x: 60, y: 320 }];
  const src = photo(340, 360, corners, 20);
  const q: Quad = order(corners.map((p) => ({ x: p.x / 340, y: p.y / 360 })));
  const { width, height } = outputSize(q, 340, 360, 3000);
  assert.ok(height > width, 'a portrait paper stays portrait');
  const out = warp(src, q, width, height);
  // Away from the very edge, nothing of the dark background remains.
  let dark = 0, total = 0;
  for (let y = 3; y < height - 3; y++) for (let x = 3; x < width - 3; x++) { total++; if (out[(y * width + x) * 4] < 30) dark++; }
  assert.ok(dark / total < 0.01, `background leaked: ${dark}/${total}`);
});

test('turn rotates the output a quarter: width and height swap', () => {
  const q: Quad = [{ x: 0.1, y: 0.1 }, { x: 0.4, y: 0.1 }, { x: 0.4, y: 0.9 }, { x: 0.1, y: 0.9 }];
  const a = outputSize(q, 1000, 1000, 3000), b = outputSize(turn(q), 1000, 1000, 3000);
  assert.equal(a.width, b.height); assert.equal(a.height, b.width);
  assert.deepEqual(turn(turn(turn(turn(q)))), q);
});

test('outputSize keeps the long side within the cap', () => {
  const s = outputSize([{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }, { x: 0, y: 1 }], 4000, 6000, 3000);
  assert.equal(s.height, 3000); assert.equal(s.width, 2000);
});
