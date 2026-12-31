/**
 * Keeps the car lined up while the phone moves, from the camera's pictures alone. Follows a couple of hundred small
 * patches from frame to frame, each tied to a real spot (on the car, on the ground, or placed once it has been seen from
 * two directions), and works out the camera that explains where they went; patches that disagree (moving reflections,
 * people walking by) are ignored. Views kept along the way ("keys") and the marks seen from them are made to agree with
 * each other (map.ts), which stops slow drift; they also find the car again when it is lost.
 * Pure: grey pictures in, camera out.
 */
import { moved, settle, type Mark, type View } from './map';
import { projectPoint, type Pose, type V3 } from './pose';

export interface Gray {
  data: ArrayLike<number>;
  w: number;
  h: number;
}

interface Level {
  d: Float32Array;
  w: number;
  h: number;
}

export type Pyr = Level[];
const LEVELS = 4;
const R = 5;
const WANT = 170;
const MIN_IN = 12;
const KEYS = 48;

/** The picture and ever smaller copies of it. */
export function pyramid(g: Gray, levels = LEVELS): Pyr {
  const out: Pyr = [{ d: Float32Array.from(g.data), w: g.w, h: g.h }];
  for (let l = 1; l < levels; l++) {
    const a = out[l - 1];
    const w = a.w >> 1;
    const h = a.h >> 1;
    const d = new Float32Array(w * h);
    if (w < 16 || h < 16)
      break;
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        const X = x * 2;
        const Y = y * 2;
        const x0 = X ? X - 1 : 0;
        const x2 = Math.min(a.w - 1, X + 2);
        const y0 = Y ? Y - 1 : 0;
        const y2 = Math.min(a.h - 1, Y + 2);
        const r0 = y0 * a.w;
        const r1 = Y * a.w;
        const r2 = Math.min(a.h - 1, Y + 1) * a.w;
        const r3 = y2 * a.w;
        const x1 = Math.min(a.w - 1, X + 1);
        const q = a.d;
        const row = (r: number) => q[r + x0] + 3 * (q[r + X] + q[r + x1]) + q[r + x2];
        d[y * w + x] = (row(r0) + 3 * (row(r1) + row(r2)) + row(r3)) / 64;
      }
    out.push({ d, w, h });
  }
  return out;
}

/** Up to `n` new patches worth following: corners and texture, spread over the picture, away from `taken`. */
export function corners(p: Pyr, n: number, taken: {
  x: number;
  y: number;
}[], allow?: (x: number, y: number) => number): {
  x: number;
  y: number;
}[] {
  const { d, w, h } = p[0];
  const cell = Math.max(8, Math.round(Math.sqrt((w * h) / (n * 1.6))));
  const cw = Math.ceil(w / cell);
  const ch = Math.ceil(h / cell);
  const best = new Float32Array(cw * ch);
  const at = new Int32Array(cw * ch).fill(-1);
  const full = new Uint8Array(cw * ch);
  const m = R + 3;
  for (const t of taken) {
    const i = Math.floor(t.x / cell);
    const j = Math.floor(t.y / cell);
    if (i >= 0 && j >= 0 && i < cw && j < ch)
      full[j * cw + i] = 1;
  }
  for (let y = m; y < h - m; y += 2)
    for (let x = m; x < w - m; x += 2) {
      const c = ((y / cell) | 0) * cw + ((x / cell) | 0);
      if (full[c])
        continue;
      let a = 0;
      let b = 0;
      let e = 0;
      for (let j = -2; j <= 2; j++)
        for (let i = -2; i <= 2; i++) {
          const o = (y + j) * w + x + i;
          const gx = d[o + 1] - d[o - 1];
          const gy = d[o + w] - d[o - w];
          a += gx * gx;
          b += gx * gy;
          e += gy * gy;
        }
      let s = (a + e) / 2 - Math.sqrt(((a - e) / 2) ** 2 + b * b);
      if (s <= best[c] || s < 250)
        continue;
      if (allow) {
        const k = allow(x, y);
        if (!k)
          continue;
        s *= k;
        if (s <= best[c])
          continue;
      }
      best[c] = s;
      at[c] = y * w + x;
    }
  return Array.from(best.keys()).filter((c) => at[c] >= 0).sort((a, b) => best[b] - best[a]).slice(0, n).map((c) => ({ x: at[c] % w, y: (at[c] / w) | 0 }));
}
const N = (2 * R + 1) ** 2;
const T = new Float32Array(N);
const GX = new Float32Array(N);
const GY = new Float32Array(N);
const peek = (l: Level, x: number, y: number) => {
  const i = x | 0;
  const j = y | 0;
  const u = x - i;
  const v = y - j;
  const o = j * l.w + i;
  const d = l.d;
  return (d[o] * (1 - u) + d[o + 1] * u) * (1 - v) + (d[o + l.w] * (1 - u) + d[o + l.w + 1] * u) * v;
};

/** Where the patch at (x, y) of `a` is in `b`, starting the search at (gx, gy) (pyramidal Lucas-Kanade, its brightness free to change); null when it can't tell. */
export function follow(a: Pyr, b: Pyr, x: number, y: number, gx: number, gy: number, from = LEVELS - 1): {
  x: number;
  y: number;
  miss: number;
} | null {
  let dx = 0;
  let dy = 0;
  let miss = 0;
  const top = Math.min(from, a.length - 1, b.length - 1);
  dx = (gx - x) / 2 ** top;
  dy = (gy - y) / 2 ** top;
  for (let l = top; l >= 0; l--) {
    const A = a[l];
    const B = b[l];
    const k = 2 ** l;
    const px = (x + 0.5) / k - 0.5;
    const py = (y + 0.5) / k - 0.5;
    if (l < top) {
      dx *= 2;
      dy *= 2;
    }
    if (px < R + 2 || py < R + 2 || px >= A.w - R - 3 || py >= A.h - R - 3) {
      if (l)
        continue;
      return null;
    }
    let mt = 0;
    let mx = 0;
    let my = 0;
    let n = 0;
    for (let j = -R; j <= R; j++)
      for (let i = -R; i <= R; i++, n++) {
        const u = px + i;
        const v = py + j;
        T[n] = peek(A, u, v);
        GX[n] = (peek(A, u + 1, v) - peek(A, u - 1, v)) / 2;
        GY[n] = (peek(A, u, v + 1) - peek(A, u, v - 1)) / 2;
        mt += T[n];
        mx += GX[n];
        my += GY[n];
      }
    mt /= N;
    mx /= N;
    my /= N;
    let h11 = 0;
    let h12 = 0;
    let h22 = 0;
    for (n = 0; n < N; n++) {
      const g = (GX[n] -= mx);
      const e = (GY[n] -= my);
      h11 += g * g;
      h12 += g * e;
      h22 += e * e;
      T[n] -= mt;
    }
    const det = h11 * h22 - h12 * h12;
    if (det < 1e2 || det < 1e-4 * (h11 + h22) ** 2) {
      if (l)
        continue;
      return null;
    }
    for (let it = 0; it < 8; it++) {
      const qx = px + dx;
      const qy = py + dy;
      if (qx < R + 1 || qy < R + 1 || qx >= B.w - R - 2 || qy >= B.h - R - 2) {
        if (l)
          break;
        return null;
      }
      let mi = 0;
      let b1 = 0;
      let b2 = 0;
      let s = 0;
      n = 0;
      for (let j = -R; j <= R; j++)
        for (let i = -R; i <= R; i++, n++) {
          const r = T[n] - peek(B, qx + i, qy + j);
          mi += r;
          b1 += r * GX[n];
          b2 += r * GY[n];
          s += r * r;
        }
      miss = Math.sqrt(Math.max(0, s / N - (mi / N) ** 2));
      const ux = (h22 * b1 - h12 * b2) / det;
      const uy = (h11 * b2 - h12 * b1) / det;
      dx += ux;
      dy += uy;
      if (ux * ux + uy * uy < 4e-4)
        break;
    }
  }
  const X = x + dx;
  const Y = y + dy;
  return Number.isFinite(X + Y) && X > R && Y > R && X < b[0].w - R - 1 && Y < b[0].h - R - 1 ? { x: X, y: Y, miss } : null;
}

export interface Seen {
  x: number;
  y: number;
  at: V3;
  w: number;
}
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

/** The camera (lens kept) that best explains where known spots are seen; ones that disagree fade out. `miss` per spot, px; `typical`: the middle one. */
export function solveMoved(seen: Seen[], start: Pose, w: number, h: number, rounds = 12): {
  pose: Pose;
  inliers: number;
  typical: number;
  miss: Float32Array;
} {
  let p = start;
  let damp = 1e-3;
  const n = seen.length;
  const miss = new Float32Array(n);
  const measure = (q: Pose) => {
    for (let i = 0; i < n; i++) {
      const a = projectPoint(q, seen[i].at, w, h);
      miss[i] = a ? Math.hypot(a[0] - seen[i].x, a[1] - seen[i].y) : 1e3;
    }
    const s = Float32Array.from(miss).sort();
    return s[n >> 1] ?? 1e3;
  };
  const cost = (c: number) => {
    let e = 0;
    for (let i = 0; i < n; i++) {
      const u = miss[i] / c;
      e += seen[i].w * (u < 1 ? 1 - (1 - u * u) ** 3 : 1);
    }
    return e;
  };
  let typical = measure(p);
  let c = Math.max(4, typical * 4);
  let e = cost(c);
  for (let k = 0; k < rounds; k++) {
    const A = new Float64Array(36);
    const g = new Float64Array(6);
    for (let i = 0; i < n; i++) {
      const u = miss[i] / c;
      if (u >= 1)
        continue;
      const s = seen[i];
      const W = s.w * (1 - u * u) ** 2;
      const r = p.r;
      const X = s.at[0] - p.c[0];
      const Y = s.at[1] - p.c[1];
      const Z = s.at[2] - p.c[2];
      const x = r[0] * X + r[1] * Y + r[2] * Z;
      const y = r[3] * X + r[4] * Y + r[5] * Z;
      const z = r[6] * X + r[7] * Y + r[8] * Z;
      if (z > -0.05)
        continue;
      const d = -z;
      const a = p.f / d;
      const rx = w / 2 + a * x - s.x;
      const ry = h / 2 - a * y - s.y;
      const px = (a * x) / d;
      const py = (a * y) / d;
      // the point in the camera after a small turn o and step t of it: q + q x o - t; then through the lens
      const J = [[-px * y, px * x - a * z, a * y, -a, 0, -px], [py * y - a * z, -py * x, a * x, 0, a, py]];
      for (let q = 0; q < 6; q++) {
        g[q] += W * (J[0][q] * rx + J[1][q] * ry);
        for (let m = q; m < 6; m++)
          A[q * 6 + m] += W * (J[0][q] * J[0][m] + J[1][q] * J[1][m]);
      }
    }
    for (let q = 0; q < 6; q++)
      for (let m = 0; m < q; m++)
        A[q * 6 + m] = A[m * 6 + q];
    let ok = false;
    for (let t = 0; t < 6 && !ok; t++) {
      const s = chol(A, g, damp);
      if (!s) {
        damp *= 10;
        continue;
      }
      const q = moved(p, [-s[0], -s[1], -s[2]], [-s[3], -s[4], -s[5]]);
      typical = measure(q);
      const e2 = cost(c);
      if (e2 < e) {
        ok = true;
        const gain = (e - e2) / Math.max(1e-9, e);
        p = q;
        damp = Math.max(1e-6, damp / 6);
        c = Math.max(2.5, Math.min(c, typical * 4 + 1));
        e = cost(c);
        if (gain < 1e-5)
          k = rounds;
      }
      else
        damp *= 6;
    }
    if (!ok)
      break;
  }
  typical = measure(p);
  let inliers = 0;
  for (let i = 0; i < n; i++)
    if (miss[i] < 3)
      inliers++;
  return { pose: p, inliers, typical, miss };
}

function chol(A: Float64Array, g: Float64Array, damp: number): number[] | null {
  const n = 6;
  const M = Array.from({ length: n }, (_, i) => [...A.subarray(i * n, i * n + n), g[i]]);
  for (let i = 0; i < n; i++)
    M[i][i] = M[i][i] * (1 + damp) + 1e-9;
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++)
      if (Math.abs(M[r][c]) > Math.abs(M[p][c]))
        p = r;
    if (!(Math.abs(M[p][c]) > 1e-12))
      return null;
    [M[c], M[p]] = [M[p], M[c]];
    for (let r = 0; r < n; r++)
      if (r !== c) {
        const f = M[r][c] / M[c][c];
        for (let k = c; k <= n; k++)
          M[r][k] -= f * M[c][k];
      }
  }
  return M.map((r, i) => r[n] / r[i]);
}

/** The angle between two cameras' directions, radians, and how their distances to the car's middle compare. */
const apart = (a: Pose, b: Pose) => {
  const q = (p: Pose): V3 => {
    const d = Math.hypot(p.c[0], p.c[1] - 0.6, p.c[2]);
    return [p.c[0] / d, (p.c[1] - 0.6) / d, p.c[2] / d];
  };
  const u = q(a);
  const v = q(b);
  return { round: Math.acos(Math.max(-1, Math.min(1, u[0] * v[0] + u[1] * v[1] + u[2] * v[2]))), zoom: Math.abs(Math.log(Math.hypot(a.c[0], a.c[1] - 0.6, a.c[2]) / Math.hypot(b.c[0], b.c[1] - 0.6, b.c[2]))), turn: Math.acos(Math.max(-1, Math.min(1, a.r[6] * b.r[6] + a.r[7] * b.r[7] + a.r[8] * b.r[8]))) };
};

interface Point {
  x: number;
  y: number;
  mark: Mark;
  bad: number;
}

interface Key extends View {
  pyr: Pyr;
  pts: {
    x: number;
    y: number;
    mark: Mark;
  }[];
}

/** What the 3D model says for a camera: the real spot at a place on the picture and how much to trust a patch there (0 = not at all); null = too far to say. `pose` may come back corrected. `loose`: the real car isn't quite this shape. */
export type Look = (pose: Pose, pic: Gray, correct: boolean) => {
  pose: Pose;
  spot(x: number, y: number): {
    at: V3;
    w: number;
  } | 'far' | null;
  loose?: boolean;
};

/** How far a mark may be from where the model puts it (metres): flat ground is only flat, a listed car is right, another car's shape is a guess. */
const GROUND: V3 = [9, 0.04, 9];
const RIGHT: V3 = [0.03, 0.03, 0.03];
const GUESS: V3 = [0.2, 0.2, 0.2];
const WINDOW = 20; // views moved together; views from which the lens is still being worked out
const LENS_KEYS = 24;
const LENS_FROM = 0.25; // radians walked before the lens can be told from what is seen

export class Tracker {
  pose: Pose | null = null;
  lost = true;
  inliers = 0;
  points: Point[] = [];
  private keys: Key[] = [];
  private prev: Pyr | null = null;
  private last: Pose | null = null;
  private fails = 0;
  private sinceKey = 0;
  private lens = 0;
  private loose = false;
  constructor(private w: number, private h: number, private look: Look) { }
  get views() {
    return this.keys.length;
  }
  /** Start from a picture whose camera is known. `wait`: the next pictures may be from anywhere (the phone moved meanwhile), so find the car first. */
  lock(pic: Gray, pose: Pose, wait = false): void {
    this.keys = [];
    this.points = [];
    this.prev = pyramid(pic);
    this.pose = this.last = pose;
    this.lens = pose.f;
    this.lost = false;
    this.fails = 0;
    this.keep(pic, this.prev, pose, false);
    this.lost = wait;
  }
  /** The next picture. Returns the camera, or null while it is lost. */
  step(pic: Gray): Pose | null {
    const pyr = pyramid(pic);
    if (this.lost || !this.pose || !this.prev) {
      if (this.keys.length && this.find(pyr)) {
        this.prev = pyr;
        return this.pose;
      }
      this.prev = pyr;
      return null;
    }
    const guess = this.ahead();
    const was = this.pose;
    const shift = this.drift(was, guess);
    const next: Point[] = [];
    const seen: Seen[] = [];
    const who: Point[] = [];
    for (const p of this.points) {
      const at = p.mark.at;
      const g = at && projectPoint(guess, at, this.w, this.h);
      const q = follow(this.prev, pyr, p.x, p.y, g ? g[0] : p.x + shift[0], g ? g[1] : p.y + shift[1]);
      if (!q || q.miss > 22)
        continue;
      const back = follow(pyr, this.prev, q.x, q.y, p.x, p.y, 1);
      if (!back || Math.hypot(back.x - p.x, back.y - p.y) > 0.8)
        continue;
      const n: Point = { ...p, x: q.x, y: q.y };
      next.push(n);
      if (at) {
        seen.push({ x: n.x, y: n.y, at, w: trust(n.mark) });
        who.push(n);
      }
    }
    let got = seen.length >= MIN_IN ? solveMoved(seen, guess, this.w, this.h) : null;
    if (!got || got.inliers < Math.max(MIN_IN, seen.length * 0.35)) {
      this.points = next;
      this.prev = pyr;
      if (++this.fails > 4) {
        this.lost = true;
        this.points = [];
        return this.find(pyr) ? this.pose : null;
      }
      this.last = this.pose;
      return this.pose;
    }
    this.fails = 0;
    // hold it against the nearest kept view, which hasn't drifted
    const key = this.nearest(got.pose);
    const a = key && apart(key.pose, got.pose);
    if (key && a!.round < 0.2 && a!.zoom < 0.2) {
      const more: Seen[] = [];
      const from: Mark[] = [];
      for (const s of key.pts) {
        if (!s.mark.at || !s.mark.w)
          continue;
        const g = projectPoint(got.pose, s.mark.at, this.w, this.h);
        if (!g || g[0] < 8 || g[1] < 8 || g[0] > this.w - 9 || g[1] > this.h - 9)
          continue;
        const q = follow(key.pyr, pyr, s.x, s.y, g[0], g[1], 1);
        if (q && q.miss < 16 && Math.hypot(q.x - g[0], q.y - g[1]) < 6) {
          more.push({ at: s.mark.at, x: q.x, y: q.y, w: trust(s.mark) * 1.5 * (1 - a!.round / 0.25) });
          from.push(s.mark);
        }
      }
      if (more.length >= 8) {
        const both = solveMoved([...seen, ...more], got.pose, this.w, this.h, 6);
        if (both.inliers >= MIN_IN) {
          got = { ...both, miss: both.miss.slice(0, seen.length) };
          // marks known from before are followed again: the views they tie together keep a whole round trip straight
          const mine = new Set(next.map((p) => p.mark));
          from.forEach((mark, i) => {
            if (mine.has(mark) || next.length > WANT || both.miss[seen.length + i] > 1.5 || next.some((p) => Math.abs(p.x - more[i].x) < 5 && Math.abs(p.y - more[i].y) < 5))
              return;
            next.push({ x: more[i].x, y: more[i].y, mark, bad: 0 });
          });
        }
      }
    }
    who.forEach((p, i) => {
      if (got!.miss[i] > 3.5)
        p.bad++;
      else
        p.bad = Math.max(0, p.bad - 1);
    });
    this.last = was;
    this.pose = got.pose;
    this.inliers = got.inliers;
    this.points = next.filter((p) => p.bad < 4 && p.mark.w > 0);
    this.place();
    this.prev = pyr;
    this.sinceKey++;
    const known = this.points.filter((p) => p.mark.at).length;
    if ((a && (a.round > 0.1 || a.zoom > 0.1 || a.turn > 0.2) && this.sinceKey > 4) || (known < WANT * 0.45 && this.sinceKey > 8))
      this.keep(pic, pyr, got.pose, true);
    return this.pose;
  }
  /** Where the camera is heading: the last move again, a little less of it. */
  private ahead(): Pose {
    const a = this.last!;
    const b = this.pose!;
    const k = 0.85;
    if (a === b)
      return b;
    const c = b.c.map((v, i) => v + (v - a.c[i]) * k) as V3;
    const r = b.r.map((v, i) => v + (v - a.r[i]) * k);
    return { f: b.f, c, r: square(r) };
  }
  private drift(a: Pose, b: Pose): [number, number] {
    const at: V3 = [a.c[0] - a.r[6] * 12, a.c[1] - a.r[7] * 12, a.c[2] - a.r[8] * 12];
    const q = projectPoint(b, at, this.w, this.h);
    return q ? [q[0] - this.w / 2, q[1] - this.h / 2] : [0, 0];
  }
  private nearest(p: Pose): Key | null {
    let best: Key | null = null;
    let bs = Infinity;
    for (const k of this.keys) {
      const a = apart(k.pose, p);
      const s = a.round + a.zoom + a.turn * 0.3;
      if (s < bs) {
        bs = s;
        best = k;
      }
    }
    return best;
  }
  /** Patches of unknown distance get a place once they have been seen from two directions. */
  private place(): void {
    const p = this.pose!;
    const r = p.r;
    for (const q of this.points) {
      const m = q.mark;
      if (m.at || !m.ray)
        continue;
      const a = (q.x - this.w / 2) / p.f;
      const b = (this.h / 2 - q.y) / p.f;
      const l = Math.hypot(a, b, 1);
      const d: V3 = [0, 1, 2].map((i) => (r[i] * a + r[3 + i] * b - r[6 + i]) / l) as V3;
      const e = m.ray.d;
      const o: V3 = [0, 1, 2].map((i) => p.c[i] - m.ray!.c[i]) as V3;
      const de = d[0] * e[0] + d[1] * e[1] + d[2] * e[2];
      const s2 = 1 - de * de;
      if (s2 < 0.0012)
        continue;
      const od = o[0] * d[0] + o[1] * d[1] + o[2] * d[2];
      const oe = o[0] * e[0] + o[1] * e[1] + o[2] * e[2];
      const t = (de * oe - od) / s2;
      const u = (oe - de * od) / s2;
      if (t < 0.5 || u < 0.5 || t > 80) {
        q.bad++;
        continue;
      }
      const at = [0, 1, 2].map((i) => (p.c[i] + d[i] * t + m.ray!.c[i] + e[i] * u) / 2) as V3;
      const gap = Math.hypot(...[0, 1, 2].map((i) => p.c[i] + d[i] * t - m.ray!.c[i] - e[i] * u));
      if (gap / t < 0.004)
        m.at = at;
      else
        q.bad++;
    }
  }
  /** Keep this view: check it against the model, find new marks where there are few, and make the marks and the last views agree. */
  private keep(pic: Gray, pyr: Pyr, pose: Pose, correct: boolean): void {
    const near = this.nearest(pose); // a plain wall or smooth ground asks for new patches often: that alone is no new view
    const d = near && apart(near.pose, pose);
    const fresh = !d || d.round > 0.06 || d.zoom > 0.06 || d.turn > 0.12;
    const seen = this.look(pose, pic, correct && fresh);
    const fixed = seen.pose !== pose || !this.keys.length;
    pose = seen.pose;
    this.sinceKey = 0;
    const r = pose.r;
    const key: Key = { pose, pyr, pts: [] };
    this.loose = !!seen.loose;
    const good = (x: number, y: number) => {
      const s = seen.spot(x, y);
      return s === null ? 0 : s === 'far' ? 0.25 : s.w;
    };
    for (const c of corners(pyr, WANT - this.points.length + 20, this.points, good)) {
      const s = seen.spot(c.x, c.y);
      if (!s)
        continue;
      if (s !== 'far') {
        this.points.push({ ...c, bad: 0, mark: { at: s.at, w: s.w, seen: [], home: { at: s.at, sd: s.at[1] < 0.02 ? GROUND : seen.loose ? GUESS : RIGHT } } });
        continue;
      }
      const a = (c.x - this.w / 2) / pose.f;
      const b = (this.h / 2 - c.y) / pose.f;
      const l = Math.hypot(a, b, 1);
      this.points.push({ ...c, bad: 0, mark: { at: null, w: 0.6, seen: [], home: null, ray: { c: pose.c, d: [0, 1, 2].map((i) => (r[i] * a + r[3 + i] * b - r[6 + i]) / l) as V3 } } });
    }
    if (!fresh) {
      this.pose = pose;
      return;
    }
    // the line-up (and later the outline found on the picture): spots of the car that must stay where they are on this view
    if (fixed) {
      key.pins = [];
      const n = 7;
      const w = this.keys.length || seen.loose ? 0.4 : 0.8;
      for (let j = 1; j < n; j++)
        for (let i = 1; i < n; i++) {
          const x = (this.w * i) / n;
          const y = (this.h * j) / n;
          const s = seen.spot(x, y);
          if (s && s !== 'far' && s.at[1] >= 0.02) {
            const q = projectPoint(pose, s.at, this.w, this.h);
            if (q)
              key.pins.push({ at: s.at, x: q[0], y: q[1], w });
          }
        }
    }
    for (const p of this.points) {
      p.mark.seen.push({ view: key, x: p.x, y: p.y });
      key.pts.push({ x: p.x, y: p.y, mark: p.mark });
    }
    this.keys.push(key);
    if (this.keys.length > KEYS) {
      const [old] = this.keys.splice(this.spare(), 1);
      old.pyr = [];
      old.pts = [];
    }
    this.agree(key);
    const now = key.pose;
    const b = this.last ?? now;
    this.last = { f: now.f, c: b.c.map((v, i) => v + now.c[i] - pose.c[i]) as V3, r: square(b.r.map((v, i) => v + now.r[i] - pose.r[i])) };
    this.pose = now;
  }
  private agree(key: Key): void {
    if (this.keys.length < 3)
      return;
    const early = this.keys.length <= LENS_KEYS;
    const free = early ? this.keys : this.keys.slice(-WINDOW);
    const marks = new Set<Mark>();
    for (const k of free)
      for (const p of k.pts)
        if (p.mark.w > 0)
          marks.add(p.mark);
    // another car's shape can't tell the lens: the surroundings do, then the line-up is fitted again with that lens
    if (early && apart(this.keys[0].pose, key.pose).round > LENS_FROM)
      settle(free, this.w, this.h, marks, { rounds: 5, lens: this.lens, pins: this.loose ? 0.01 : 1 });
    settle(free, this.w, this.h, marks, { rounds: this.loose && early ? 6 : 3 });
    // marks that never sit still (reflections sliding over the paint) are dropped
    for (const m of marks) {
      if (!m.at || m.seen.length < 3)
        continue;
      const e = m.seen.slice(-5).map((s) => {
        const q = projectPoint(s.view.pose, m.at!, this.w, this.h);
        return q ? Math.hypot(q[0] - s.x, q[1] - s.y) : 99;
      }).sort((a, b) => a - b);
      if (e[e.length >> 1] > 2.2)
        m.w = 0;
    }
    this.points = this.points.filter((p) => p.mark.w > 0);
  }
  /** The kept view most like another one (never the first). */
  private spare(): number {
    let best = 1;
    let bs = Infinity;
    this.keys.forEach((k, i) => {
      if (!i || i === this.keys.length - 1)
        return;
      for (const q of this.keys) {
        if (q === k)
          continue;
        const a = apart(k.pose, q.pose);
        const s = a.round + a.zoom + a.turn * 0.3;
        if (s < bs) {
          bs = s;
          best = i;
        }
      }
    });
    return best;
  }
  /** Lost: look for the car as one of the kept views showed it, also a little nearer or further. */
  private find(pyr: Pyr): boolean {
    const near = [...this.keys].sort((a, b) => (this.pose ? apart(a.pose, this.pose).round - apart(b.pose, this.pose).round : 0));
    const tries = [...new Set([near[0], near[1], near[2], this.keys[0]])].filter(Boolean);
    const small = pyr[pyr.length - 1];
    for (const k of tries) {
      const s = overlap(k.pyr[k.pyr.length - 1], small);
      const f = this.w / small.w;
      const seen: Seen[] = [];
      const mx = this.w / 2;
      const my = this.h / 2;
      const who: Mark[] = [];
      for (const p of k.pts) {
        if (!p.mark.at || !p.mark.w)
          continue;
        const q = follow(k.pyr, pyr, p.x, p.y, mx + (p.x - mx) * s[2] + s[0] * f, my + (p.y - my) * s[2] + s[1] * f);
        if (q && q.miss < 18) {
          seen.push({ at: p.mark.at, w: trust(p.mark), x: q.x, y: q.y });
          who.push(p.mark);
        }
      }
      if (seen.length < 20)
        continue;
      const got = solveMoved(seen, k.pose, this.w, this.h, 20);
      if (got.inliers < Math.max(18, seen.length * 0.45))
        continue;
      this.pose = this.last = got.pose;
      this.inliers = got.inliers;
      this.lost = false;
      this.fails = 0;
      this.sinceKey = 0;
      this.points = seen.flatMap((q, i) => (got.miss[i] < 3 ? [{ x: q.x, y: q.y, mark: who[i], bad: 0 }] : []));
      return true;
    }
    return false;
  }
}

/** A mark seen from several views counts fully; a new one not yet. */
const trust = (m: Mark) => m.w * (0.5 + 0.5 * Math.max(0, Math.min(1, (m.seen.length - 1) / 2)));

/** The turn made a true one again (its rows square to each other). */
function square(r: number[]): number[] {
  const n = (a: V3): V3 => {
    const l = Math.hypot(...a);
    return [a[0] / l, a[1] / l, a[2] / l];
  };
  const z = n([r[6], r[7], r[8]]);
  const x0: V3 = [r[0], r[1], r[2]];
  const d = x0[0] * z[0] + x0[1] * z[1] + x0[2] * z[2];
  const x = n([x0[0] - d * z[0], x0[1] - d * z[1], x0[2] - d * z[2]]);
  return [...x, ...cross(z, x), ...z];
}

/** How far `b` has slid against `a` and how much bigger it got (two small pictures), by trying every shift up to a third of them at a few sizes. */
function overlap(a0: Level, b: Level): [number, number, number] {
  let best: [number, number, number] = [0, 0, 1];
  let bs = -2;
  for (const z of [1, 0.86, 1.16, 0.74, 1.35]) {
    const a = z === 1 ? a0 : resized(a0, z);
    const X = Math.floor(a.w / 3);
    const Y = Math.floor(a.h / 3);
    for (let dy = -Y; dy <= Y; dy++)
      for (let dx = -X; dx <= X; dx++) {
        let n = 0;
        let sa = 0;
        let sb = 0;
        let aa = 0;
        let bb = 0;
        let ab = 0;
        for (let y = Math.max(0, -dy); y < Math.min(a.h, a.h - dy); y += 2)
          for (let x = Math.max(0, -dx); x < Math.min(a.w, a.w - dx); x += 2) {
            const p = a.d[y * a.w + x];
            const q = b.d[(y + dy) * b.w + x + dx];
            n++;
            sa += p;
            sb += q;
            aa += p * p;
            bb += q * q;
            ab += p * q;
          }
        const s = (ab - (sa * sb) / n) / Math.sqrt(Math.max(1, (aa - (sa * sa) / n) * (bb - (sb * sb) / n)));
        if (s > bs + (z === 1 ? 0 : 0.01)) {
          bs = s;
          best = [dx, dy, z];
        }
      }
  }
  return best;
}

/** The picture drawn `z` times as big about its middle, in the same frame. */
function resized(a: Level, z: number): Level {
  const d = new Float32Array(a.w * a.h);
  const mx = (a.w - 1) / 2;
  const my = (a.h - 1) / 2;
  for (let y = 0; y < a.h; y++)
    for (let x = 0; x < a.w; x++)
      d[y * a.w + x] = peek(a, Math.max(0, Math.min(a.w - 1.01, mx + (x - mx) / z)), Math.max(0, Math.min(a.h - 1.01, my + (y - my) / z)));
  return { d, w: a.w, h: a.h };
}
