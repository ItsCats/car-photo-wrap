/**
 * Pulls the car's outline onto the picture: where the model says the body ends, or meets glass, tyres and trim, the
 * picture should have an edge too. Looks a little way to each side of every outline spot for the strongest one, moves the
 * camera to meet them, and repeats with a shorter reach. Spots that find nothing, or disagree with the rest, count less.
 */
import { solvePose, type Pose, type Tap, type V3 } from './pose';
import type { Surface } from './scene';

export interface EdgeMap {
  w: number;
  h: number;
  gx: Float32Array;
  gy: Float32Array;
  /** A clear edge in this picture. */
  strong: number;
}

interface Spot {
  x: number;
  y: number;
  nx: number;
  ny: number;
  at: V3;
}

/** The picture's slopes (a light blur, then Sobel). `gray`: one byte a pixel. */
export function edgeMap(gray: ArrayLike<number>, w: number, h: number): EdgeMap {
  const b = new Float32Array(w * h);
  const gx = new Float32Array(w * h);
  const gy = new Float32Array(w * h);
  const sample: number[] = [];
  for (let y = 1; y < h - 1; y++)
    for (let x = 1; x < w - 1; x++) {
      const o = y * w + x;
      b[o] = (4 * gray[o] + 2 * (gray[o - 1] + gray[o + 1] + gray[o - w] + gray[o + w]) + gray[o - w - 1] + gray[o - w + 1] + gray[o + w - 1] + gray[o + w + 1]) / 16;
    }
  for (let y = 2; y < h - 2; y++)
    for (let x = 2; x < w - 2; x++) {
      const o = y * w + x;
      gx[o] = (b[o - w + 1] + 2 * b[o + 1] + b[o + w + 1] - b[o - w - 1] - 2 * b[o - 1] - b[o + w - 1]) / 8;
      gy[o] = (b[o + w - 1] + 2 * b[o + w] + b[o + w + 1] - b[o - w - 1] - 2 * b[o - w] - b[o - w + 1]) / 8;
      if ((x + y * 7) % 11 === 0)
        sample.push(Math.hypot(gx[o], gy[o]));
    }
  sample.sort((p, q) => p - q);
  return { w, h, gx, gy, strong: Math.max(6, sample[Math.floor(sample.length * 0.9)] ?? 6) };
}

/** Up to `n` spots of the model's outline, with the direction across it and their place on the car. */
function outline(s: Surface, pose: Pose, n: number): Spot[] {
  const { w, h, kind, dist } = s;
  const r = pose.r;
  const found: number[] = [];
  const edge = (a: number, b: number) => a !== b && (a < 2 || b < 2); // glass against trim isn't a clear line on a real car
  for (let y = 4; y < h - 4; y++)
    for (let x = 4; x < w - 4; x++) {
      const o = y * w + x;
      const k = kind[o];
      if (!k)
        continue;
      if ([o - 1, o + 1, o - w, o + w].some((q) => edge(k, kind[q]) && dist[q] >= dist[o] - 0.02))
        found.push(o);
    }
  const out: Spot[] = [];
  const step = Math.max(1, found.length / n);
  for (let q = 0; q < found.length; q += step) {
    const o = found[Math.floor(q)];
    const x = o % w;
    const y = (o / w) | 0;
    const k = kind[o];
    let nx = 0;
    let ny = 0;
    for (let j = -3; j <= 3; j++)
      for (let i = -3; i <= 3; i++)
        if (kind[o + j * w + i] === k) {
          nx += i;
          ny += j;
        }
    const l = Math.hypot(nx, ny);
    if (l < 4)
      continue;
    const a = (x + 0.5 - w / 2) / pose.f;
    const b = (h / 2 - y - 0.5) / pose.f;
    const d = dist[o];
    // the edge runs half a pixel outside this pixel's middle
    out.push({ x: x + 0.5 - (0.5 * nx) / l, y: y + 0.5 - (0.5 * ny) / l, nx: nx / l, ny: ny / l, at: [0, 1, 2].map((c) => pose.c[c] + d * (r[c] * a + r[3 + c] * b - r[6 + c])) as V3 });
  }
  return out;
}
const slope = (m: EdgeMap, x: number, y: number, nx: number, ny: number) => {
  const i = Math.round(x - 0.5);
  const j = Math.round(y - 0.5);
  if (i < 2 || j < 2 || i >= m.w - 2 || j >= m.h - 2)
    return -1;
  const o = j * m.w + i;
  return Math.abs(m.gx[o] * nx + m.gy[o] * ny);
};

/** How well the outline sits on edges, 0..1. */
const fitOf = (m: EdgeMap, spots: Spot[]) => {
  let s = 0;
  let n = 0;
  for (const q of spots) {
    const g = Math.max(slope(m, q.x, q.y, q.nx, q.ny), slope(m, q.x + q.nx, q.y + q.ny, q.nx, q.ny), slope(m, q.x - q.nx, q.y - q.ny, q.nx, q.ny));
    if (g < 0)
      continue;
    n++;
    s += Math.min(1, g / m.strong);
  }
  return n ? s / n : 0;
};

export interface SnapOptions {
  /** How far to look first and last, as shares of the picture's width. */
  reach?: [number, number];
  rounds?: number;
  spots?: number;
  /** Keep this lens. */
  focalPx?: number;
  /** How much better the fit (0..1) must get to count. */
  gain?: number;
  /** Dots that were placed by hand: the outline may move between them, not off them. */
  hold?: Tap[];
}

/**
 * `pose` is for a picture of the map's size; `render` draws what is where for a camera at that size. `better`: whether
 * the result sits on the picture's edges better than before (if not, `pose` comes back as it was).
 */
export function snapToEdges(m: EdgeMap, pose: Pose, render: (p: Pose) => Surface, o: SnapOptions = {}): {
  pose: Pose;
  better: boolean;
  fit: number;
} {
  const [far, near] = o.reach ?? [0.035, 0.006];
  const rounds = o.rounds ?? 8;
  const n = o.spots ?? 320;
  let cur = pose;
  let spots = outline(render(pose), pose, n);
  const first = fitOf(m, spots);
  let best = { pose, fit: first };
  for (let k = 0; k < rounds; k++) {
    const R = Math.max(2, m.w * far * (near / far) ** (k / Math.max(1, rounds - 1)));
    const taps: Tap[] = [];
    const miss: number[] = [];
    for (const q of spots) {
      let bt = 0;
      let bs = 0;
      let sum = 0;
      let c = 0;
      for (let t = -R; t <= R; t += 0.5) {
        const g = slope(m, q.x + q.nx * t, q.y + q.ny * t, q.nx, q.ny);
        if (g < 0)
          continue;
        const s = g * (1 - 0.45 * (t / R) ** 2);
        sum += g;
        c++;
        if (s > bs) {
          bs = s;
          bt = t;
        }
      }
      if (c < R || bs < m.strong * 0.35 || bs < (1.3 * sum) / c)
        continue;
      taps.push({ at: q.at, px: [q.x + q.nx * bt, q.y + q.ny * bt], along: [q.nx, q.ny], weight: Math.min(1, bs / m.strong) });
      miss.push(Math.abs(bt));
    }
    if (taps.length < 24)
      break;
    const mid = Math.max(0.7, [...miss].sort((a, b) => a - b)[miss.length >> 1]);
    taps.forEach((t, i) => {
      t.weight = (t.weight! / (1 + (miss[i] / (1.5 * mid)) ** 2)) * (60 / taps.length);
    });
    for (const t of o.hold ?? [])
      taps.push({ ...t, weight: 3 });
    const got = solvePose(taps, m.w, m.h, { start: cur, focalPx: o.focalPx, hold: 0.12 });
    if (!got)
      break;
    cur = got.pose;
    spots = outline(render(cur), cur, n);
    const fit = fitOf(m, spots);
    if (fit > best.fit)
      best = { pose: cur, fit };
  }
  return best.fit > first + (o.gain ?? 0.01) ? { pose: best.pose, better: true, fit: best.fit } : { pose, better: false, fit: first };
}

/**
 * The same for a picture whose lens isn't known: the line-up is made again for a few lenses round the one it has
 * (`lineUp`: the camera for a focal length in px, or null), and the one whose outline sits on the picture best wins.
 * With the wrong lens the dots can fit while the far end of the car sticks out.
 */
export function snapLens(m: EdgeMap, pose: Pose, render: (p: Pose) => Surface, lineUp: (focal: number) => Pose | null, o: SnapOptions = {}): {
  pose: Pose;
  better: boolean;
  fit: number;
} {
  const first = fitOf(m, outline(render(pose), pose, o.spots ?? 320));
  const done = new Map<number, {
    pose: Pose;
    fit: number;
  }>();
  let best = { pose, fit: first };
  const at = (k: number) => {
    const was = done.get(k);
    if (was)
      return was;
    const p = k === 1 ? pose : lineUp(pose.f * k);
    const got = p ? snapToEdges(m, p, render, { ...o, focalPx: p.f }) : { pose, fit: -1 };
    done.set(k, got);
    if (got.fit > best.fit)
      best = got;
    return got;
  };
  let top = 1;
  for (const k of [1, 0.86, 0.93, 1.08, 1.17, 1.27])
    if (at(k).fit > at(top).fit)
      top = k;
  for (const k of [top * 0.965, top * 1.035])
    at(k);
  return best.fit > first + (o.gain ?? 0.01) ? { ...best, better: true } : { pose, better: false, fit: first };
}
