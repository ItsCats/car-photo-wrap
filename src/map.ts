/**
 * The live view's own map: small marks (a scuff on the ground, a badge, a bush) and the views they were seen from, made
 * to agree with each other. The 3D car only gives a first idea of where a mark is; once it has been seen from a few
 * places, what the camera saw decides. Also settles the camera's lens. Pure sums (bundle adjustment, points eliminated).
 */
import { projectPoint, type Pose, type V3 } from './pose';

/** `home`: where the 3D car (or the flat ground) puts it, and how far it may be from there along x, y, z, metres. */
export interface Mark {
  at: V3 | null;
  w: number;
  home: {
    at: V3;
    sd: V3;
  } | null;
  seen: Sight[];
  /** The first view's line to it, while its distance isn't known. */
  ray?: {
    c: V3;
    d: V3;
  };
}

export interface Sight {
  view: View;
  x: number;
  y: number;
}

/** `pins`: spots of the car and where they must stay on this view's picture (the line-up). */
export interface View {
  pose: Pose;
  pins?: {
    at: V3;
    x: number;
    y: number;
    w: number;
  }[];
}

/** The pose turned by the small turn `o` and moved by `t` (both along the camera's own axes). */
export function moved(p: Pose, o: V3, t: V3): Pose {
  const th = Math.hypot(...o);
  const k: V3 = th > 1e-12 ? [o[0] / th, o[1] / th, o[2] / th] : [0, 0, 1];
  const c = Math.cos(th);
  const s = Math.sin(th);
  const r: number[] = [];
  // rows are the camera's axes in the world: new axes = turn applied to them
  const ax: V3[] = [[p.r[0], p.r[1], p.r[2]], [p.r[3], p.r[4], p.r[5]], [p.r[6], p.r[7], p.r[8]]];
  const w: V3 = [0, 1, 2].map((i) => k[0] * ax[0][i] + k[1] * ax[1][i] + k[2] * ax[2][i]) as V3;
  for (const a of ax) {
    const x: V3 = [w[1] * a[2] - w[2] * a[1], w[2] * a[0] - w[0] * a[2], w[0] * a[1] - w[1] * a[0]];
    const d = w[0] * a[0] + w[1] * a[1] + w[2] * a[2];
    for (let i = 0; i < 3; i++)
      r.push(a[i] * c + x[i] * s + w[i] * d * (1 - c));
  }
  return { r, f: p.f, c: [0, 1, 2].map((i) => p.c[i] + ax[0][i] * t[0] + ax[1][i] * t[1] + ax[2][i] * t[2]) as V3 };
}
const C = 1.2; // px: a miss of this size counts half
const LENS_SD = 0.06;

/**
 * Moves the `free` views, every mark they see and (with `lens`) the focal length all views share, until the marks are
 * where the views see them. Other views that saw those marks hold still. Changes the views and marks in place; gives
 * the typical miss before and after, px.
 */
export function settle(free: View[], w: number, h: number, marks: Iterable<Mark>, o: {
  lens?: number;
  rounds?: number;
  /** How much the views' `pins` count (1). */
  pins?: number;
} = {}): {
  before: number;
  after: number;
} {
  const hold = o.pins ?? 1;
  const idx = new Map(free.map((v, i) => [v, i * 6]));
  const nf = free.length * 6;
  const n = nf + (o.lens ? 1 : 0);
  const list: {
    m: Mark;
    s: Sight[];
  }[] = [];
  for (const m of marks) {
    if (!m.at)
      continue;
    if (m.seen.some((s) => idx.has(s.view)) && (m.seen.length > 1 || m.home))
      list.push({ m, s: m.seen });
  }
  if (!list.length || !n)
    return { before: 0, after: 0 };
  let poses = new Map<View, Pose>();
  let places = list.map((q) => q.m.at!);
  let f = free[0].pose.f;
  const views = new Set<View>(free);
  for (const q of list)
    for (const s of q.s)
      views.add(s.view);
  views.forEach((v) => poses.set(v, v.pose));
  const one = (p: Pose, q: V3) => {
    const X = q[0] - p.c[0];
    const Y = q[1] - p.c[1];
    const Z = q[2] - p.c[2];
    const r = p.r;
    return [r[0] * X + r[1] * Y + r[2] * Z, r[3] * X + r[4] * Y + r[5] * Z, r[6] * X + r[7] * Y + r[8] * Z];
  };
  const soft = (e2: number) => C * C * Math.log(1 + e2 / (C * C));
  const misses: number[] = [];
  const cost = (ps: Map<View, Pose>, pl: V3[], lens: number, keep = false) => {
    let e = 0;
    if (keep)
      misses.length = 0;
    list.forEach((q, i) => {
      for (const s of q.s) {
        const a = projectPoint(ps.get(s.view)!, pl[i], w, h);
        const d2 = a ? (a[0] - s.x) ** 2 + (a[1] - s.y) ** 2 : 1e4;
        e += q.m.w * soft(d2);
        if (keep)
          misses.push(Math.sqrt(d2));
      }
      if (q.m.home)
        for (let k = 0; k < 3; k++)
          e += Math.min(9, ((pl[i][k] - q.m.home.at[k]) / q.m.home.sd[k]) ** 2);
    });
    ps.forEach((p, v) => {
      for (const b of v.pins ?? []) {
        const a = projectPoint(p, b.at, w, h);
        e += hold * b.w * (a ? (a[0] - b.x) ** 2 + (a[1] - b.y) ** 2 : 1e4);
      }
    });
    if (o.lens)
      e += (Math.log(lens / o.lens) / LENS_SD) ** 2;
    return e;
  };
  const typical = () => {
    const s = [...misses].sort((a, b) => a - b);
    return s[s.length >> 1] ?? 0;
  };
  let e = cost(poses, places, f, true);
  let damp = 1e-3;
  const before = typical();
  for (let it = 0; it < (o.rounds ?? 6); it++) {
    const S0 = new Float64Array(n * n);
    const g0 = new Float64Array(n);
    const parts: {
      id: number[];
      B: Float64Array;
      H: number[];
      b: number[];
    }[] = [];
    const row = (p: Pose, q: V3, x: number, y: number) => {
      const [a, b, c] = one(p, q);
      if (c > -0.05)
        return null;
      const d = -c;
      const k = p.f / d;
      const px = (k * a) / d;
      const py = (k * b) / d;
      const r = p.r;
      return { r: [w / 2 + k * a - x, h / 2 - k * b - y], J: [[-px * b, px * a - k * c, k * b, -k, 0, -px], [py * b - k * c, -py * a, k * a, 0, k, py]], F: [k * a, -k * b], P: [[k * r[0] + px * r[6], k * r[1] + px * r[7], k * r[2] + px * r[8]], [-k * r[3] - py * r[6], -k * r[4] - py * r[7], -k * r[5] - py * r[8]]] };
    };
    list.forEach((q, i) => {
      const id: number[] = [];
      const H = [1e-9, 0, 0, 1e-9, 0, 1e-9];
      const b = [0, 0, 0];
      const rows: {
        c: number[];
        P: number[];
        W: number;
      }[] = [];
      for (const s of q.s) {
        const p = poses.get(s.view)!;
        const u = row(p, places[i], s.x, s.y);
        if (!u)
          continue;
        const W = q.m.w / (1 + (u.r[0] ** 2 + u.r[1] ** 2) / (C * C));
        const o0 = idx.get(s.view);
        const base = o0 === undefined ? -1 : id.length;
        if (o0 !== undefined)
          for (let k = 0; k < 6; k++)
            id.push(o0 + k);
        for (let a = 0; a < 2; a++) {
          const P = u.P[a];
          const R = u.r[a];
          H[0] += W * P[0] * P[0];
          H[1] += W * P[0] * P[1];
          H[2] += W * P[0] * P[2];
          H[3] += W * P[1] * P[1];
          H[4] += W * P[1] * P[2];
          H[5] += W * P[2] * P[2];
          for (let k = 0; k < 3; k++)
            b[k] += W * P[k] * R;
          const c = [base, u.F[a]];
          if (base >= 0)
            c.push(...u.J[a]);
          rows.push({ c, P, W });
          if (o0 !== undefined)
            for (let j = 0; j < 6; j++) {
              g0[o0 + j] += W * u.J[a][j] * R;
              for (let k = j; k < 6; k++)
                S0[(o0 + j) * n + o0 + k] += W * u.J[a][j] * u.J[a][k];
              if (o.lens)
                S0[(o0 + j) * n + nf] += W * u.J[a][j] * u.F[a];
            }
          if (o.lens) {
            g0[nf] += W * u.F[a] * R;
            S0[nf * n + nf] += W * u.F[a] ** 2;
          }
        }
      }
      const lensAt = id.length;
      if (o.lens)
        id.push(nf);
      const B = new Float64Array(id.length * 3);
      for (const r of rows)
        for (let k = 0; k < 3; k++) {
          if (r.c[0] >= 0)
            for (let j = 0; j < 6; j++)
              B[(r.c[0] + j) * 3 + k] += r.W * r.c[2 + j] * r.P[k];
          if (o.lens)
            B[lensAt * 3 + k] += r.W * r.c[1] * r.P[k];
        }
      const hm = q.m.home;
      if (hm)
        [0, 3, 5].forEach((d, k) => {
          const t = (places[i][k] - hm.at[k]) / hm.sd[k];
          if (Math.abs(t) < 3) {
            H[d] += 1 / hm.sd[k] ** 2;
            b[k] += t / hm.sd[k];
          }
        });
      parts.push({ id, B, H, b });
    });
    poses.forEach((p, v) => {
      const o0 = idx.get(v);
      for (const b of v.pins ?? []) {
        const u = row(p, b.at, b.x, b.y);
        const W = hold * b.w;
        if (!u)
          continue;
        for (let a = 0; a < 2; a++) {
          if (o0 !== undefined)
            for (let j = 0; j < 6; j++) {
              g0[o0 + j] += W * u.J[a][j] * u.r[a];
              for (let k = j; k < 6; k++)
                S0[(o0 + j) * n + o0 + k] += W * u.J[a][j] * u.J[a][k];
              if (o.lens)
                S0[(o0 + j) * n + nf] += W * u.J[a][j] * u.F[a];
            }
          if (o.lens) {
            g0[nf] += W * u.F[a] * u.r[a];
            S0[nf * n + nf] += W * u.F[a] ** 2;
          }
        }
      }
    });
    if (o.lens) {
      g0[nf] += Math.log(f / o.lens) / LENS_SD ** 2;
      S0[nf * n + nf] += 1 / LENS_SD ** 2;
    }
    let ok = false;
    for (let t = 0; t < 5 && !ok; t++) {
      const S = Float64Array.from(S0);
      const g = Float64Array.from(g0);
      for (let j = 0; j < n; j++)
        S[j * n + j] = S[j * n + j] * (1 + damp) + 1e-6;
      const inv = parts.map(({ id, B, H, b }) => {
        const a = H[0] * (1 + damp);
        const d = H[3] * (1 + damp);
        const q = H[5] * (1 + damp);
        const [, u, v, , z] = H;
        const A = d * q - z * z;
        const D = v * z - u * q;
        const G = u * z - v * d;
        const det = a * A + u * D + v * G;
        if (!(Math.abs(det) > 1e-18))
          return null;
        const I = [A / det, D / det, G / det, (a * q - v * v) / det, (u * v - a * z) / det, (a * d - u * u) / det];
        const m = id.length;
        const T = new Float64Array(m * 3);
        for (let j = 0; j < m; j++) {
          const x = B[j * 3];
          const y = B[j * 3 + 1];
          const c = B[j * 3 + 2];
          T[j * 3] = x * I[0] + y * I[1] + c * I[2];
          T[j * 3 + 1] = x * I[1] + y * I[3] + c * I[4];
          T[j * 3 + 2] = x * I[2] + y * I[4] + c * I[5];
        }
        for (let j = 0; j < m; j++) {
          g[id[j]] -= T[j * 3] * b[0] + T[j * 3 + 1] * b[1] + T[j * 3 + 2] * b[2];
          for (let k = 0; k < m; k++)
            if (id[k] >= id[j])
              S[id[j] * n + id[k]] -= T[j * 3] * B[k * 3] + T[j * 3 + 1] * B[k * 3 + 1] + T[j * 3 + 2] * B[k * 3 + 2];
        }
        return I;
      });
      const s = cholesky(S, g, n);
      if (!s) {
        damp *= 10;
        continue;
      }
      const f2 = o.lens ? f * Math.exp(Math.max(-0.1, Math.min(0.1, -s[nf]))) : f;
      const next = new Map<View, Pose>();
      poses.forEach((p, v) => {
        const k = idx.get(v);
        const q = k === undefined ? p : moved(p, [-s[k], -s[k + 1], -s[k + 2]], [-s[k + 3], -s[k + 4], -s[k + 5]]);
        next.set(v, o.lens ? { ...q, f: f2 } : q);
      });
      const pl = places.map((q, i): V3 => {
        const I = inv[i];
        const { id, B, b } = parts[i];
        if (!I)
          return q;
        const y = [b[0], b[1], b[2]];
        id.forEach((c, j) => {
          for (let k = 0; k < 3; k++)
            y[k] -= B[j * 3 + k] * s[c];
        });
        return [q[0] - (I[0] * y[0] + I[1] * y[1] + I[2] * y[2]), q[1] - (I[1] * y[0] + I[3] * y[1] + I[4] * y[2]), q[2] - (I[2] * y[0] + I[4] * y[1] + I[5] * y[2])];
      });
      const e2 = cost(next, pl, f2);
      if (e2 < e) {
        ok = true;
        const gain = (e - e2) / e;
        poses = next;
        places = pl;
        f = f2;
        e = e2;
        damp = Math.max(1e-7, damp / 8);
        if (gain < 1e-4)
          it = 99;
      }
      else
        damp *= 8;
    }
    if (!ok)
      break;
  }
  cost(poses, places, f, true);
  poses.forEach((p, v) => {
    v.pose = p;
  });
  list.forEach((q, i) => {
    q.m.at = places[i];
  });
  return { before, after: typical() };
}

/** Solve S x = g (S: the upper half of a symmetric, positive matrix), or null. */
function cholesky(S: Float64Array, g: Float64Array, n: number): Float64Array | null {
  const L = new Float64Array(n * n);
  const x = new Float64Array(n);
  for (let i = 0; i < n; i++)
    for (let j = 0; j <= i; j++) {
      let s = S[j * n + i];
      for (let k = 0; k < j; k++)
        s -= L[i * n + k] * L[j * n + k];
      if (i === j) {
        if (!(s > 0))
          return null;
        L[i * n + i] = Math.sqrt(s);
      }
      else
        L[i * n + j] = s / L[j * n + j];
    }
  for (let i = 0; i < n; i++) {
    let s = g[i];
    for (let k = 0; k < i; k++)
      s -= L[i * n + k] * x[k];
    x[i] = s / L[i * n + i];
  }
  for (let i = n - 1; i >= 0; i--) {
    let s = x[i];
    for (let k = i + 1; k < n; k++)
      s -= L[k * n + i] * x[k];
    x[i] = s / L[i * n + i];
  }
  return x;
}
