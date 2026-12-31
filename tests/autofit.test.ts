import { describe, expect, it } from 'vitest';
import { around, autoFit, inPlace, tidyMask, type Mask } from '../src/autofit';
import { noBend, unbendPoint, bendPoint, type Body } from '../src/bend';
import { edgeMap } from '../src/edges';
import { projectPoint, type Pose, type V3 } from '../src/pose';
import type { Surface } from '../src/scene';
// a made-up car, nose and tail different: a long low hood, a cabin set back, a short high tail; wheels and windows
const BOXES: [V3, V3][] = [[[-2.2, 0.2, -0.88], [-0.6, 0.78, 0.88]], [[-0.6, 0.2, -0.9], [2.1, 0.95, 0.9]], [[-0.35, 0.95, -0.7], [1.5, 1.42, 0.7]], [[-1.62, 0, -0.9], [-1.0, 0.3, 0.9]], [[1.05, 0, -0.9], [1.67, 0.3, 0.9]]];
const BOUNDS = { min: [-2.2, 0, -0.9] as V3, max: [2.1, 1.42, 0.9] as V3 };

function look(p: Pose, w: number, h: number): Surface {
  const kind = new Uint8Array(w * h);
  const dist = new Float32Array(w * h).fill(Infinity);
  const r = p.r;
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const a = (x + 0.5 - w / 2) / p.f;
      const b = (h / 2 - y - 0.5) / p.f;
      const d = [0, 1, 2].map((k) => r[k] * a + r[3 + k] * b - r[6 + k]);
      BOXES.forEach(([lo, hi], n) => {
        let t0 = 0;
        let t1 = 1e9;
        for (let k = 0; k < 3; k++) {
          const q0 = (lo[k] - p.c[k]) / d[k];
          const q1 = (hi[k] - p.c[k]) / d[k];
          t0 = Math.max(t0, Math.min(q0, q1));
          t1 = Math.min(t1, Math.max(q0, q1));
        }
        if (t0 < t1 && t0 > 0 && t0 < dist[y * w + x]) {
          const at = p.c[1] + d[1] * t0;
          dist[y * w + x] = t0;
          kind[y * w + x] = n >= 3 ? 3 : n === 2 && at < 1.36 ? 2 : 1;
        }
      });
    }
  return { w, h, kind, dist };
}
const stand = (yaw: number, d: number, o: {
  up?: number;
  dx?: number;
  dy?: number;
  f: number;
}): Pose => {
  const c: V3 = [Math.sin(yaw) * d, o.up ?? 1.5, Math.cos(yaw) * d];
  const t: V3 = [(o.dx ?? 0) * Math.cos(yaw), 0.6 + (o.dy ?? 0), -(o.dx ?? 0) * Math.sin(yaw)];
  const z = [c[0] - t[0], c[1] - t[1], c[2] - t[2]];
  const l = Math.hypot(...z);
  const Z = z.map((q) => q / l);
  const m = Math.hypot(Z[0], Z[2]);
  const X = [Z[2] / m, 0, -Z[0] / m];
  const Y = [Z[1] * X[2], Z[2] * X[0] - Z[0] * X[2], -Z[1] * X[0]];
  return { r: [...X, ...Y, ...Z], c, f: o.f };
};
const W = 320;
const H = 240;
const maskOf = (p: Pose, w = W, h = H): Mask => {
  const s = look(p, w, h);
  return { w, h, v: Float32Array.from(s.kind, (k) => (k ? 1 : 0)) };
};
const photo = (p: Pose) => {
  const s = look(p, W, H);
  const g = new Uint8Array(W * H);
  for (let i = 0; i < g.length; i++)
    g[i] = s.kind[i] === 1 ? 200 : s.kind[i] ? 40 : 100 + 30 * Math.sin(i % W / 7);
  return edgeMap(g, W, H);
};
const off = (a: Pose, b: Pose) => {
  let s = 0;
  let n = 0;
  for (const [lo, hi] of BOXES)
    for (const x of [lo[0], hi[0]])
      for (const y of [lo[1], hi[1]])
        for (const z of [lo[2], hi[2]]) {
          const i = projectPoint(a, [x, y, z], W, H);
          const j = projectPoint(b, [x, y, z], W, H);
          if (i && j) {
            s += Math.hypot(i[0] - j[0], i[1] - j[1]);
            n++;
          }
        }
  return s / n;
};

describe('autoFit: the camera from the car\'s outline alone', () => {
  for (const [name, yaw, d, o] of [['front left', -0.8, 5.2, { f: 260 }], ['front right, off centre', Math.PI + 0.7, 5.6, { f: 260, dx: 0.5, dy: 0.2 }], ['rear left, from above', 0.9, 5.0, { f: 250, up: 2.0 }], ['side on', 0.05, 6.0, { f: 265 }], ['rear right, crouching', Math.PI - 0.9, 5.4, { f: 260, up: 0.8 }]] as const)
    it(`finds it: ${name}`, async () => {
      const truth = stand(yaw, d, o);
      const got = (await autoFit({ mask: maskOf(truth), edges: photo(truth), look, bounds: BOUNDS, focalPx: truth.f }))!;
      expect(got).not.toBeNull();
      expect(off(got.pose, truth)).toBeLessThan(4);
      expect(got.match).toBeGreaterThan(0.93);
    }, 60000);
  it('finds the lens too when the file does not say', async () => {
    const truth = stand(-0.75, 5, { f: 290 });
    const got = (await autoFit({ mask: maskOf(truth), edges: photo(truth), look, bounds: BOUNDS, lens: [0.84, 0.1] }))!;
    expect(off(got.pose, truth)).toBeLessThan(5);
  }, 60000);
  it('a car partly outside the picture', async () => {
    const truth = stand(-0.7, 4.0, { f: 290, dx: 1.1 });
    const got = (await autoFit({ mask: maskOf(truth), edges: photo(truth), look, bounds: BOUNDS, focalPx: truth.f }))!;
    expect(got).not.toBeNull();
    expect(off(got.pose, truth)).toBeLessThan(9);
  }, 60000);
  it('the finder missed the roof: still found, because the windows and wheels sit on the picture\'s edges', async () => {
    const truth = stand(-0.8, 5.2, { f: 260 });
    const m = maskOf(truth);
    const b = [...m.v.keys()].filter((i) => m.v[i]).map((i) => (i / W) | 0);
    const top = Math.min(...b);
    const tall = Math.max(...b) - top;
    for (let y = 0; y < top + tall * 0.2; y++)
      for (let x = 0; x < W; x++)
        m.v[y * W + x] = 0;
    const got = (await autoFit({ mask: m, edges: photo(truth), look, bounds: BOUNDS, focalPx: truth.f }))!;
    expect(got).not.toBeNull();
    expect(got.match).toBeLessThan(0.93);
    expect(off(got.pose, truth)).toBeLessThan(14);
  }, 60000);
  it('only looks from the side the person says', async () => {
    const truth = stand(-0.8, 5.2, { f: 260 });
    const got = await autoFit({ mask: maskOf(truth), edges: photo(truth), look, bounds: BOUNDS, focalPx: truth.f, corner: 'rearR' });
    if (got) {
      const y = Math.atan2(got.pose.r[6], got.pose.r[8]);
      expect(Math.abs(Math.atan2(Math.sin(y - (Math.PI - 0.85)), Math.cos(y - (Math.PI - 0.85))))).toBeLessThan(0.75);
    }
  }, 60000);
  it('says no when there is nothing like a car', async () => {
    const v = new Float32Array(W * H);
    for (let y = 20; y < 220; y++)
      for (let x = 150; x < 175; x++)
        v[y * W + x] = 1;
    expect(await autoFit({ mask: { w: W, h: H, v }, edges: edgeMap(new Uint8Array(W * H).fill(90), W, H), look, bounds: BOUNDS, focalPx: 260 })).toBeNull();
    expect(await autoFit({ mask: { w: W, h: H, v: new Float32Array(W * H) }, edges: edgeMap(new Uint8Array(W * H), W, H), look, bounds: BOUNDS, focalPx: 260 })).toBeNull();
  }, 60000);
});

describe('tidyMask', () => {
  it('keeps the largest thing, fills its holes and takes a square result back to the picture\'s shape', () => {
    const v = new Float32Array(100 * 100);
    for (let y = 30; y < 80; y++)
      for (let x = 10; x < 70; x++)
        v[y * 100 + x] = 1;
    for (let y = 50; y < 55; y++)
      for (let x = 30; x < 36; x++)
        v[y * 100 + x] = 0;
    for (let y = 5; y < 12; y++)
      for (let x = 85; x < 95; x++)
        v[y * 100 + x] = 1;
    const m = tidyMask(v, 100, 100, 400, 200);
    expect([m.w, m.h]).toEqual([400, 200]);
    const at = (x: number, y: number) => m.v[y * 400 + x];
    expect(at(132, 104)).toBeGreaterThan(0.9);
    expect(at(360, 16)).toBe(0);
    expect(at(160, 120)).toBeGreaterThan(0.9);
    expect(at(340, 120)).toBe(0);
  });
});

describe('a closer look', () => {
  it('takes what was found with some room round it, and puts the closer mask back in its place', () => {
    const m: Mask = { w: 100, h: 80, v: new Float32Array(8000) };
    for (let y = 30; y < 50; y++)
      for (let x = 40; x < 80; x++)
        m.v[y * 100 + x] = 1;
    const p = around(m)!;
    expect(p.x).toBeCloseTo(0.3);
    expect(p.x + p.w).toBeCloseTo(0.9);
    expect(p.y).toBeCloseTo(23 / 80);
    expect(p.y + p.h).toBeCloseTo(57 / 80);
    const v = new Float32Array(64 * 64);
    for (let y = 16; y < 48; y++)
      for (let x = 16; x < 48; x++)
        v[y * 64 + x] = 1;
    const b = inPlace(p, v, 64, 100, 80);
    const at = (x: number, y: number) => b.v[y * 100 + x];
    expect(at(60, 40)).toBeGreaterThan(0.9);
    expect(at(34, 40)).toBe(0);
    expect(at(60, 25)).toBe(0);
    expect(at(5, 5)).toBe(0);
    expect(around({ w: 10, h: 10, v: new Float32Array(100) })).toBeNull();
  });
});

describe('unbendPoint', () => {
  it('undoes bendPoint', () => {
    const body: Body = { nose: -2.3, axleF: -1.35, winF: -0.6, winR: 1.2, axleR: 1.32, tail: 2.35, belt: 0.95, roof: 1.45 };
    const k = { front: 0.82, rear: 1.1, belt: 0.94, roof: 0.92, width: 0.95, cabF: 0.12, cabR: -0.15 };
    for (const p of [[-2.2, 0.5, 0.3], [-0.6, 1.0, 0.7], [0.3, 1.4, 0], [1.25, 1.1, -0.6], [2.2, 0.8, 0.5], [0, 0.2, 0.9]] as V3[]) {
      const q = unbendPoint(bendPoint(p, body, k), body, k);
      q.forEach((v, i) => expect(v).toBeCloseTo(p[i], 3));
    }
    expect(unbendPoint([0.1, 0.2, 0.3], body, noBend)).toEqual([0.1, 0.2, 0.3]);
  });
});
