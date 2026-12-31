import { describe, expect, it } from 'vitest';
import { corners, follow, pyramid, solveMoved, Tracker, type Gray, type Look } from '../src/track';
import { projectPoint, type Pose, type V3 } from '../src/pose';
const W = 320;
const H = 180;
const F = 270;
const hash = (x: number, y: number, s: number) => {
  let n = Math.imul(x, 374761393) + Math.imul(y, 668265263) + Math.imul(s, 1442695041);
  n = Math.imul(n ^ (n >>> 13), 1274126177);
  return ((n ^ (n >>> 16)) >>> 0) / 4294967295;
};
const noise = (x: number, y: number, s: number) => {
  const i = Math.floor(x);
  const j = Math.floor(y);
  const u = x - i;
  const v = y - j;
  const a = u * u * (3 - 2 * u);
  const b = v * v * (3 - 2 * v);
  return (hash(i, j, s) * (1 - a) + hash(i + 1, j, s) * a) * (1 - b) + (hash(i, j + 1, s) * (1 - a) + hash(i + 1, j + 1, s) * a) * b;
};
const tex = (x: number, y: number, s: number) => noise(x, y, s) * 0.5 + noise(x * 3, y * 3, s + 1) * 0.3 + noise(x * 9, y * 9, s + 2) * 0.2;
const LO: V3 = [-2.2, 0.2, -0.9];
const HI: V3 = [2.2, 1.4, 0.9];

/** What a ray meets: the car (a box), the ground, or a wall of houses 22 m away. */
function hit(c: V3, d: V3): {
  at: V3;
  kind: 'car' | 'ground' | 'far';
  t: number;
} {
  let t0 = 0;
  let t1 = 1e9;
  for (let k = 0; k < 3; k++) {
    const a = (LO[k] - c[k]) / d[k];
    const b = (HI[k] - c[k]) / d[k];
    t0 = Math.max(t0, Math.min(a, b));
    t1 = Math.min(t1, Math.max(a, b));
  }
  const g = d[1] < -1e-6 ? -c[1] / d[1] : 1e9;
  const on = (t: number): V3 => [c[0] + d[0] * t, c[1] + d[1] * t, c[2] + d[2] * t];
  if (t0 > 0 && t0 < t1 && t0 < g)
    return { at: on(t0), kind: 'car', t: t0 };
  const A = d[0] ** 2 + d[2] ** 2;
  const B = c[0] * d[0] + c[2] * d[2];
  const w = (-B + Math.sqrt(B * B - A * (c[0] ** 2 + c[2] ** 2 - 484))) / A;
  return g < w ? { at: on(g), kind: 'ground', t: g } : { at: on(w), kind: 'far', t: w };
}
const ray = (p: Pose, x: number, y: number): V3 => {
  const a = (x + 0.5 - W / 2) / p.f;
  const b = (H / 2 - y - 0.5) / p.f;
  const r = p.r;
  return [r[0] * a + r[3] * b - r[6], r[1] * a + r[4] * b - r[7], r[2] * a + r[5] * b - r[8]];
};

function film(p: Pose, o: {
  shine?: number;
  grain?: number;
  seed?: number;
} = {}): Gray {
  const data = new Uint8Array(W * H);
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      const d = ray(p, x, y);
      const h = hit(p.c, d);
      let v: number;
      if (h.kind === 'ground')
        v = 60 + 110 * tex(h.at[0] * 3, h.at[2] * 3, 1);
      else if (h.kind === 'far') {
        const a = Math.atan2(h.at[2], h.at[0]) * 22;
        v = 40 + 170 * tex(a * 0.8, h.at[1] * 0.8, 20);
      }
      else {
        const side = Math.abs(Math.abs(h.at[2]) - 0.9) < 1e-3;
        const glass = side && h.at[1] > 0.95 && Math.abs(h.at[0]) < 1.1;
        const seam = side && [-0.7, 0.35, 1.3].some((q) => Math.abs(h.at[0] - q) < 0.012);
        const wheel = side && [-1.35, 1.35].some((q) => Math.hypot(h.at[0] - q, h.at[1] - 0.33) < 0.32);
        v = seam ? 60 : glass ? 45 : wheel ? 30 + 60 * tex(h.at[0] * 8, h.at[1] * 8, 5) : 185;
        if (!wheel) {
          const l = Math.hypot(...d);
          const n: V3 = side ? [0, 0, Math.sign(h.at[2])] : Math.abs(h.at[1] - 1.4) < 1e-3 ? [0, 1, 0] : [Math.sign(h.at[0]), 0, 0];
          const dn = (d[0] * n[0] + d[1] * n[1] + d[2] * n[2]) / l;
          const m = [0, 1, 2].map((k) => d[k] / l - 2 * dn * n[k]);
          v += (o.shine ?? 60) * (tex(Math.atan2(m[2], m[0]) * 5, m[1] * 8, 40) - 0.5);
        }
      }
      data[y * W + x] = Math.max(0, Math.min(255, v + (hash(x, y, (o.seed ?? 0) + 900) - 0.5) * (o.grain ?? 8)));
    }
  return { data, w: W, h: H };
}

/** Standing at angle `a` round the car, looking at its middle, the hand shaking. */
function stand(a: number, dist: number, shake: number, i = 0): Pose {
  const s = (k: number) => Math.sin(i * 0.37 + k * 2.1) * 0.6 + Math.sin(i * 0.91 + k) * 0.4;
  const c: V3 = [Math.sin(a) * dist + s(1) * 0.015 * shake, 1.45 + s(2) * 0.012 * shake, Math.cos(a) * dist + s(3) * 0.015 * shake];
  const t: V3 = [s(4) * 0.03 * shake, 0.6 + s(5) * 0.03 * shake, 0];
  const n = (v: V3): V3 => {
    const l = Math.hypot(...v);
    return [v[0] / l, v[1] / l, v[2] / l];
  };
  const x = (u: V3, v: V3): V3 => [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
  const z = n([c[0] - t[0], c[1] - t[1], c[2] - t[2]]);
  const X = n(x([0, 1, 0], z));
  const Y = x(z, X);
  return { r: [...X, ...Y, ...z], c, f: F };
}
const look: Look = (pose) => ({ pose, spot: (x, y) => {
    const h = hit(pose.c, ray(pose, x - 0.5, y - 0.5));
    return h.kind === 'far' ? 'far' : { at: h.at, w: h.kind === 'car' ? 0.5 : 1 };
  } });

/** How far the car's corners are drawn from where they are, px (the worst). */
const off = (a: Pose, b: Pose) => {
  let m = 0;
  for (const x of [LO, HI])
    for (const y of [LO, HI])
      for (const z of [LO, HI]) {
        const q: V3 = [x[0], y[1], z[2]];
        const i = projectPoint(a, q, W, H);
        const j = projectPoint(b, q, W, H);
        if (i && j)
          m = Math.max(m, Math.hypot(i[0] - j[0], i[1] - j[1]));
      }
  return m;
};

describe('following patches', () => {
  it('finds a patch that slid by a few pixels, to a tenth of one', () => {
    const at = (dx: number, dy: number): Gray => ({ w: 120, h: 90, data: Uint8Array.from({ length: 120 * 90 }, (_, i) => 40 + 180 * tex(((i % 120) - dx) / 7, (((i / 120) | 0) - dy) / 7, 3)) });
    const a = pyramid(at(0, 0));
    const b = pyramid(at(5.3, -3.6));
    let n = 0;
    for (const c of corners(a, 30, [])) {
      const q = follow(a, b, c.x, c.y, c.x, c.y);
      if (!q || c.x < 20 || c.x > 100 || c.y < 20 || c.y > 70)
        continue;
      n++;
      expect(Math.abs(q.x - c.x - 5.3)).toBeLessThan(0.15);
      expect(Math.abs(q.y - c.y + 3.6)).toBeLessThan(0.15);
    }
    expect(n).toBeGreaterThan(8);
  });
  it('brighter or darker does not matter, plain areas are refused', () => {
    const mk = (g: number, dx: number): Gray => ({ w: 100, h: 80, data: Uint8Array.from({ length: 8000 }, (_, i) => g + 120 * tex(((i % 100) - dx) / 6, ((i / 100) | 0) / 6, 3)) });
    const q = follow(pyramid(mk(20, 0)), pyramid(mk(70, 2)), 50, 40, 50, 40)!;
    expect(q.x).toBeCloseTo(52, 0);
    const flat = pyramid({ w: 100, h: 80, data: new Uint8Array(8000).fill(90) });
    expect(follow(flat, flat, 50, 40, 50, 40)).toBeNull();
    expect(corners(flat, 20, [])).toHaveLength(0);
  });
});

describe('solveMoved', () => {
  it('finds the camera although a third of the spots are wrong', () => {
    const truth = stand(-0.7, 5.5, 1, 7);
    const start = stand(-0.66, 5.6, 0);
    const seen = Array.from({ length: 90 }, (_, i) => {
      const at: V3 = [hash(i, 1, 1) * 6 - 3, i % 3 ? 0 : hash(i, 2, 1) * 1.3, hash(i, 3, 1) * 3 - 0.5];
      const q = projectPoint(truth, at, W, H)!;
      const bad = i % 3 === 1;
      return { at, w: 1, x: q[0] + (bad ? 14 + hash(i, 4, 1) * 20 : (hash(i, 5, 1) - 0.5) * 0.4), y: q[1] + (bad ? -9 : (hash(i, 6, 1) - 0.5) * 0.4) };
    });
    const got = solveMoved(seen, start, W, H);
    expect(off(got.pose, truth)).toBeLessThan(0.6);
    expect(got.inliers).toBeGreaterThan(55);
  });
});

describe('Tracker: walking round a shiny car with a shaky hand', () => {
  const walk = (from: number, to: number, frames: number, o: {
    dist?: (i: number) => number;
    shake?: number;
    shine?: number;
  } = {}) => {
    const at = (i: number) => stand(from + ((to - from) * i) / frames, o.dist?.(i) ?? 5.6, o.shake ?? 1, i);
    const t = new Tracker(W, H, look);
    t.lock(film(at(0), o), at(0));
    let worst = 0;
    let sum = 0;
    let gone = 0;
    const each: number[] = [];
    for (let i = 1; i <= frames; i++) {
      const p = t.step(film(at(i), { ...o, seed: i }));
      if (!p) {
        gone++;
        continue;
      }
      const e = off(p, at(i));
      each.push(e);
      worst = Math.max(worst, e);
      sum += e;
    }
    return { worst, mean: sum / Math.max(1, frames - gone), gone, t, at, each, last: each[each.length - 1] };
  };
  it('a quarter of the way round in five seconds', () => {
    const r = walk(-0.9, 0.65, 150);
    console.log(`walk: mean ${r.mean.toFixed(2)} worst ${r.worst.toFixed(2)} last ${r.last.toFixed(2)} px of ${W}, lost ${r.gone}, views ${r.t.views}`);
    expect(r.gone).toBe(0);
    expect(r.mean).toBeLessThan(2.5);
    expect(r.worst).toBeLessThan(6);
  }, 60000);
  it('a car of another shape, filmed with a lens guessed wrong: what it sees corrects what our 3D car says', () => {
    // our car is 9% taller and wider than the real one, and the lens is off by 7% (the line-up then stands that much further away)
    const K: V3 = [1, 1.09, 1.09];
    const wrong: Look = (pose) => ({ pose, spot: (x, y) => {
        const d = ray(pose, x - 0.5, y - 0.5);
        const h = hit([pose.c[0] / K[0], pose.c[1] / K[1], pose.c[2] / K[2]], [d[0] / K[0], d[1] / K[1], d[2] / K[2]]);
        return h.kind === 'far' ? 'far' : { at: [h.at[0] * K[0], h.at[1] * K[1], h.at[2] * K[2]], w: h.kind === 'car' ? 0.5 : 1 };
      }, loose: true });
    const at = (i: number) => stand(-0.9 + (1.4 * i) / 150, 5.6, 1, i);
    const p0 = at(0);
    const z = [p0.r[6], p0.r[7], p0.r[8]];
    const mid: V3 = [0, 0.7, 0];
    const far = Math.hypot(p0.c[0] - mid[0], p0.c[1] - mid[1], p0.c[2] - mid[2]) * 0.07;
    const guess: Pose = { r: p0.r, f: p0.f * 1.07, c: [0, 1, 2].map((k) => p0.c[k] + z[k] * far) as V3 };
    const t = new Tracker(W, H, wrong);
    t.lock(film(p0), guess);
    const each: number[] = [];
    let gone = 0;
    for (let i = 1; i <= 150; i++) {
      const p = t.step(film(at(i), { seed: i }));
      if (p)
        each.push(off(p, at(i)));
      else
        gone++;
    }
    const worst = Math.max(...each);
    const last = each[each.length - 1];
    console.log(`other shape: start off ${off(guess, p0).toFixed(1)}, mean ${(each.reduce((a, b) => a + b, 0) / each.length).toFixed(1)}, worst ${worst.toFixed(1)}, last ${last.toFixed(1)} px of ${W}, lost ${gone}, lens ${(t.pose!.f / F).toFixed(3)} of the true one`);
    expect(gone).toBe(0);
    expect(Math.abs(t.pose!.f / F - 1)).toBeLessThan(0.03);
    expect(worst).toBeLessThan(13);
  }, 60000);
  it('there and back again: the kept views take the drift out', () => {
    const a = (i: number) => -0.8 + 0.5 * Math.sin((i / 120) * Math.PI);
    const t = new Tracker(W, H, look);
    t.lock(film(stand(a(0), 5.6, 1, 0)), stand(a(0), 5.6, 1, 0));
    let p: Pose | null = null;
    for (let i = 1; i <= 120; i++)
      p = t.step(film(stand(a(i), 5.6, 1, i), { seed: i }));
    const e = off(p!, stand(a(120), 5.6, 1, 120));
    console.log(`back: ${e.toFixed(2)} px`);
    expect(e).toBeLessThan(1.6);
  }, 60000);
  it('standing still: hardly any wobble', () => {
    const r = walk(-0.8, -0.8, 40, { shake: 0 });
    console.log(`still: worst ${r.worst.toFixed(2)} px`);
    expect(r.worst).toBeLessThan(0.8);
  }, 60000);
  it('walking closer', () => {
    const r = walk(-0.8, -0.7, 80, { dist: (i) => 6.2 - 0.028 * i });
    console.log(`closer: mean ${r.mean.toFixed(2)} worst ${r.worst.toFixed(2)}`);
    expect(r.gone).toBe(0);
    expect(r.worst).toBeLessThan(6);
  }, 60000); // without the outline's correction (src/photo/edges.ts)
  it('covered for a moment, it says so and then finds the car again', () => {
    const at = (i: number) => stand(-0.8 + i * 0.004, 5.6, 1, i);
    const t = new Tracker(W, H, look);
    t.lock(film(at(0)), at(0));
    for (let i = 1; i < 20; i++)
      t.step(film(at(i), { seed: i }));
    const black: Gray = { w: W, h: H, data: new Uint8Array(W * H).fill(12) };
    let p: Pose | null = null;
    for (let i = 0; i < 8; i++)
      p = t.step(black);
    expect(p).toBeNull();
    expect(t.lost).toBe(true);
    const back = stand(-0.76, 5.65, 1, 60);
    for (let i = 0; i < 3; i++)
      p = t.step(film(back, { seed: 200 + i }));
    expect(t.lost).toBe(false);
    console.log(`found again: ${off(p!, back).toFixed(2)} px`);
    expect(off(p!, back)).toBeLessThan(2.5);
  }, 60000);
  it('finds the car again from a step nearer, further or to the side', () => {
    const from = stand(-0.8, 5.6, 0);
    const ok: string[] = [];
    for (const [name, a, d] of [['0.5 m nearer', -0.8, 5.1], ['0.9 m nearer', -0.8, 4.7], ['0.5 m back', -0.8, 6.1], ['0.9 m back', -0.8, 6.5], ['0.6 m left', -0.91, 5.6], ['0.6 m right', -0.69, 5.6]] as const) {
      const t = new Tracker(W, H, look);
      t.lock(film(from), from, true);
      const there = stand(a, d, 0);
      let p: Pose | null = null;
      for (let i = 0; i < 4; i++)
        p = t.step(film(there, { seed: i }));
      if (p && off(p, there) < 5)
        ok.push(name);
    }
    console.log(`found again from: ${ok.join(', ')}`);
    expect(ok).toHaveLength(6);
  }, 60000);
  it('dull surroundings: asks the 3D model now and then, not for every picture', () => {
    const dull = (g: Gray): Gray => ({ ...g, data: Uint8Array.from(g.data as Uint8Array, (v) => 110 + (v - 110) * 0.22) });
    let asked = 0;
    const t = new Tracker(W, H, (p, g, c) => {
      asked++;
      return look(p, g, c);
    });
    const at = (i: number) => stand(-0.8 + i * 0.003, 5.6, 1, i);
    t.lock(dull(film(at(0), { grain: 4 })), at(0));
    let worst = 0;
    for (let i = 1; i <= 90; i++) {
      const p = t.step(dull(film(at(i), { grain: 4, seed: i })));
      if (p)
        worst = Math.max(worst, off(p, at(i)));
    }
    console.log(`dull: asked ${asked} times, ${t.views} views, worst ${worst.toFixed(1)} px`);
    expect(asked).toBeLessThan(14);
    expect(t.views).toBeLessThan(10);
    expect(worst).toBeLessThan(12);
  }, 60000);
  it('a different place altogether is not taken for the car', () => {
    const t = new Tracker(W, H, look);
    t.lock(film(stand(-0.8, 5.6, 0)), stand(-0.8, 5.6, 0));
    const other: Gray = { w: W, h: H, data: Uint8Array.from({ length: W * H }, (_, i) => 30 + 190 * tex((i % W) / 9, ((i / W) | 0) / 9, 333)) };
    let p: Pose | null = null;
    for (let i = 0; i < 10; i++)
      p = t.step(other);
    expect(p).toBeNull();
  }, 60000);
});
