/**
 * Lines the car up by itself. From the car's outline on the picture (a mask: what the finder in findcar.ts returns) it
 * works out where the picture was taken from: the 3D car is looked at from all round at a small size, moved until it is
 * as big and in the same place as the outline; the directions whose outline matches best are pulled onto it exactly;
 * and of those the one whose windows, lamps and wheels also sit on the picture's edges wins (the outlines of a car seen
 * from the front left and from the rear right are nearly each other's mirror image). Pure: numbers in, a camera out.
 */
import { BEND_KEYS, noBend, unbendPoint, type Bend, type Body } from './bend';
import { snapToEdges, type EdgeMap } from './edges';
import { projectPoint, dolly, solvePose, type Corner, type Pose, type Tap, type V3 } from './pose';
import type { Surface } from './scene';

/** How surely each pixel belongs to the car, 0..1, for a w x h copy of the picture. */
export interface Mask {
  w: number;
  h: number;
  v: Float32Array;
}

export interface AutoFitInput {
  mask: Mask;
  /** The picture's own edges at the mask's size. */
  edges: EdgeMap;
  /** What is where when the 3D car is looked at (its stretch, when one is given). */
  look(p: Pose, w: number, h: number, bend?: Bend): Surface;
  bounds: {
    min: V3;
    max: V3;
  };
  /** The lens in px at the mask's size, when known; else the usual one (share of the long side) and how far off it may be. */
  focalPx?: number;
  lens?: [number, number];
  /** Only from about here. */
  corner?: Corner;
  /** The real car is another model than the 3D one: it may be stretched. */
  body?: Body;
  /** Called between steps: lets the page breathe; false = stop. */
  /** How well the wheels sit on wheels in the picture, 0..1 (see `tyresSeen`). */ wheels?: (pose: Pose, bend?: Bend) => number;
  pause?: () => Promise<boolean>;
}

export interface AutoFit {
  pose: Pose;
  bend?: Bend;
  /** How much of the two outlines is the same, 0..1. */
  match: number;
  /** How far it is ahead of the best one seen from somewhere else (small: it could be either). */
  lead?: number;
  /** Where that other one stands. */
  rival?: Corner;
}

interface Tried extends AutoFit {
  score: number;
  /** How well windows, lamps and wheels sit on the picture's edges, 0..1. */
  inside: number;
}
const SURE = 0.88; // less than this in common with the outline is a guess (right ones are at 0.94 and more) ...
const EXCELLENT = 0.968;
const LESS = 0.78; // ... unless everything inside it sits on edges too: the finder may miss a black top on a white car. Wrong directions never got past 0.72 inside; only when the 3D car is the same model, another one's windows are elsewhere
const INSIDE = 0.8;

/** How much one car usually differs from another (see bend.ts). */
const STRETCH: Bend = { front: 0.2, rear: 0.15, belt: 0.06, roof: 0.07, width: 0.05, cabF: 0.25, cabR: 0.25 };
const ROUND = 24;
const SMALL = 128;
const KEEP = 5;
const LENS: [number, number] = [0.8, 0.2];
const TURN: Record<Corner, number> = { frontL: -0.85, frontR: Math.PI + 0.85, rearL: 0.85, rearR: Math.PI - 0.85, sideL: 0, sideR: Math.PI };
const apart = (a: number, b: number) => Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b)));

/** The finder's result (any size, the picture squeezed into it) as a mask in the picture's shape: the largest thing only, its holes filled. */
export function tidyMask(v: ArrayLike<number>, w: number, h: number, W: number, H: number): Mask {
  const label = new Int32Array(w * h);
  const stack: number[] = [];
  let best = 0;
  let size = 0;
  let n = 0;
  for (let i = 0; i < w * h; i++) {
    if (label[i] || v[i] <= 0.5)
      continue;
    n++;
    let c = 0;
    stack.push(i);
    label[i] = n;
    while (stack.length) {
      const o = stack.pop()!;
      const x = o % w;
      c++;
      for (const q of [x > 0 ? o - 1 : -1, x < w - 1 ? o + 1 : -1, o - w, o + w])
        if (q >= 0 && q < w * h && !label[q] && v[q] > 0.5) {
          label[q] = n;
          stack.push(q);
        }
    }
    if (c > size) {
      size = c;
      best = n;
    }
  }
  // background reached from the picture's edge; anything else that isn't the car is a hole in it
  const out = new Uint8Array(w * h);
  const put = (i: number) => {
    if (!out[i] && label[i] !== best) {
      out[i] = 1;
      stack.push(i);
    }
  };
  if (n) {
    for (let x = 0; x < w; x++) {
      put(x);
      put((h - 1) * w + x);
    }
    for (let y = 0; y < h; y++) {
      put(y * w);
      put(y * w + w - 1);
    }
    while (stack.length) {
      const o = stack.pop()!;
      const x = o % w;
      if (x > 0)
        put(o - 1);
      if (x < w - 1)
        put(o + 1);
      if (o >= w)
        put(o - w);
      if (o < w * (h - 1))
        put(o + w);
    }
  }
  const at = (x: number, y: number) => {
    const o = y * w + x;
    return !n || (out[o] && label[o] !== best && (label[o] > 0 || v[o] <= 0.02)) ? 0 : out[o] ? Math.min(v[o], 0.5) : label[o] === best ? Math.max(0.5, v[o]) : 1;
  };
  const m = new Float32Array(W * H);
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      const a = Math.max(0, Math.min(w - 1.001, ((x + 0.5) * w) / W - 0.5));
      const b = Math.max(0, Math.min(h - 1.001, ((y + 0.5) * h) / H - 0.5));
      const i = a | 0;
      const j = b | 0;
      const s = a - i;
      const t = b - j;
      const i1 = Math.min(w - 1, i + 1);
      const j1 = Math.min(h - 1, j + 1);
      m[y * W + x] = (at(i, j) * (1 - s) + at(i1, j) * s) * (1 - t) + (at(i, j1) * (1 - s) + at(i1, j1) * s) * t;
    }
  return { w: W, h: H, v: m };
}

/** What is found, with a quarter of its size added all round, as shares of the picture; null when nothing is. */
export function around(m: Mask): {
  x: number;
  y: number;
  w: number;
  h: number;
} | null {
  const b = boxOf(m.w, m.h, (i) => m.v[i] > 0.5);
  if (!b)
    return null;
  const gx = (b.x1 - b.x0 + 1) * 0.25;
  const gy = (b.y1 - b.y0 + 1) * 0.35;
  const x = Math.max(0, b.x0 - gx) / m.w;
  const y = Math.max(0, b.y0 - gy) / m.h;
  return { x, y, w: Math.min(m.w, b.x1 + 1 + gx) / m.w - x, h: Math.min(m.h, b.y1 + 1 + gy) / m.h - y };
}

/** A mask of a part of the picture (see `around`) put back in its place in the whole one. */
export function inPlace(part: {
  x: number;
  y: number;
  w: number;
  h: number;
}, v: ArrayLike<number>, size: number, W: number, H: number): Mask {
  const x0 = Math.round(part.x * W);
  const y0 = Math.round(part.y * H);
  const w = Math.min(W - x0, Math.round(part.w * W));
  const h = Math.min(H - y0, Math.round(part.h * H));
  const m = tidyMask(v, size, size, w, h);
  const out = new Float32Array(W * H);
  for (let y = 0; y < h; y++)
    out.set(m.v.subarray(y * w, (y + 1) * w), (y + y0) * W + x0);
  return { w: W, h: H, v: out };
}

function shrink(m: Mask, w: number): Mask {
  const h = Math.round((m.h * w) / m.w);
  const v = new Float32Array(w * h);
  const kx = m.w / w;
  const ky = m.h / h;
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      let s = 0;
      let n = 0;
      for (let j = Math.floor(y * ky); j < (y + 1) * ky && j < m.h; j++)
        for (let i = Math.floor(x * kx); i < (x + 1) * kx && i < m.w; i++) {
          s += m.v[j * m.w + i];
          n++;
        }
      v[y * w + x] = s / n;
    }
  return { w, h, v };
}

interface Box {
  x0: number;
  x1: number;
  y0: number;
  y1: number;
  area: number;
  mx: number;
  my: number;
}

function boxOf(w: number, h: number, on: (i: number) => boolean): Box | null {
  const b: Box = { x0: w, x1: -1, y0: h, y1: -1, area: 0, mx: 0, my: 0 };
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++)
      if (on(y * w + x)) {
        b.area++;
        b.mx += x;
        b.my += y;
        if (x < b.x0)
          b.x0 = x;
        if (x > b.x1)
          b.x1 = x;
        if (y < b.y0)
          b.y0 = y;
        if (y > b.y1)
          b.y1 = y;
      }
  if (!b.area)
    return null;
  b.mx /= b.area;
  b.my /= b.area;
  return b;
}

/** The share of either outline that is in both. */
const same = (s: Surface, m: Mask) => {
  let a = 0;
  let o = 0;
  for (let i = 0; i < m.v.length; i++) {
    const p = s.kind[i] > 0;
    const q = m.v[i] > 0.5;
    if (p && q)
      a++;
    if (p || q)
      o++;
  }
  return o ? a / o : 0;
};

/** A camera at `yaw` round the car, `d` metres from its middle and `up` high, turned so that the middle shows at (px, py). */
function aim(yaw: number, d: number, up: number, mid: V3, f: number, w: number, h: number, px: number, py: number): Pose {
  const c: V3 = [mid[0] + Math.sin(yaw) * d, up, mid[2] + Math.cos(yaw) * d];
  const flat = Math.hypot(c[0] - mid[0], c[2] - mid[2]);
  const turn = yaw + Math.atan((px - w / 2) / f);
  const pitch = Math.atan2(up - mid[1], flat) - Math.atan((py - h / 2) / f);
  const cy = Math.cos(turn);
  const sy = Math.sin(turn);
  const cp = Math.cos(pitch);
  const sp = Math.sin(pitch);
  return { r: [cy, 0, -sy, -sy * sp, cp, -cy * sp, sy * cp, sp, cy * cp], c, f };
}

/** The spots of the 3D car's outline on the small picture, the way out of it, and where they are on the car. */
function rim(s: Surface, pose: Pose, n: number): {
  x: number;
  y: number;
  nx: number;
  ny: number;
  at: V3;
}[] {
  const { w, h, kind, dist } = s;
  const found: number[] = [];
  const r = pose.r;
  for (let y = 3; y < h - 3; y++)
    for (let x = 3; x < w - 3; x++) {
      const o = y * w + x;
      if (kind[o] && (!kind[o - 1] || !kind[o + 1] || !kind[o - w] || !kind[o + w]))
        found.push(o);
    }
  const out = [];
  const step = Math.max(1, found.length / n);
  for (let q = 0; q < found.length; q += step) {
    const o = found[Math.floor(q)];
    const x = o % w;
    const y = (o / w) | 0;
    let nx = 0;
    let ny = 0;
    for (let j = -3; j <= 3; j++)
      for (let i = -3; i <= 3; i++)
        if (!kind[o + j * w + i]) {
          nx += i;
          ny += j;
        }
    const l = Math.hypot(nx, ny);
    if (l < 4)
      continue;
    const a = (x + 0.5 - w / 2) / pose.f;
    const b = (h / 2 - y - 0.5) / pose.f;
    const d = dist[o];
    out.push({ x: x + 0.5 + (0.5 * nx) / l, y: y + 0.5 + (0.5 * ny) / l, nx: nx / l, ny: ny / l, at: [0, 1, 2].map((c) => pose.c[c] + d * (r[c] * a + r[3 + c] * b - r[6 + c])) as V3 });
  }
  return out;
}

/** The corner or side nearest to where a camera stands. */
export const cornerOf = (p: Pose): Corner => (Object.keys(TURN) as Corner[]).sort((a, b) => apart(Math.atan2(p.r[6], p.r[8]), TURN[a]) - apart(Math.atan2(p.r[6], p.r[8]), TURN[b]))[0];

export async function autoFit(o: AutoFitInput): Promise<AutoFit | null> {
  const { mask, look } = o;
  const { w, h } = mask;
  const long = Math.max(w, h);
  const lens = o.lens ?? LENS;
  const f0 = o.focalPx ?? lens[0] * long;
  const mid = [0, 1, 2].map((k) => (o.bounds.min[k] + o.bounds.max[k]) / 2) as V3;
  const sw = w >= h ? SMALL : Math.round((SMALL * w) / h);
  const small = shrink(mask, sw);
  const k = sw / w;
  const box = boxOf(small.w, small.h, (i) => small.v[i] > 0.5);
  if (!box || box.area < 0.01 * small.w * small.h || Math.max((box.x1 - box.x0) / (box.y1 - box.y0 + 1), 0) < 0.6)
    return null;
  const cut = { l: box.x0 <= 1, r: box.x1 >= small.w - 2, t: box.y0 <= 1, b: box.y1 >= small.h - 2 };
  // from all round: as big as the outline and in its place, judged by how much of the two is the same
  const tries: {
    pose: Pose;
    m: number;
    yaw: number;
  }[] = [];
  for (let i = 0; i < ROUND; i++) {
    const yaw = (i * 2 * Math.PI) / ROUND;
    if (o.corner && apart(yaw, TURN[o.corner]) > 0.62)
      continue;
    if (o.pause && !(await o.pause()))
      return null;
    // a car that runs off the picture on both sides could be anywhere along it
    for (const [up, at] of (cut.l && cut.r ? [-0.45, -0.15, 0.15, 0.45].map((q) => [1.4, q]) : cut.l || cut.r ? [[1.4, 0], [1.4, cut.l ? -0.3 : 0.3]] : [[1.0, 0], [1.6, 0]])) {
      let d = 5.5;
      let px = box.mx + at * small.w;
      let py = box.my;
      let best: {
        pose: Pose;
        m: number;
      } | null = null;
      for (let it = 0; it < 5; it++) {
        const p = aim(yaw, d, up, mid, f0 * k, small.w, small.h, px, py);
        const s = look(p, small.w, small.h);
        const b = boxOf(small.w, small.h, (q) => s.kind[q] > 0);
        if (!b)
          break;
        const m = same(s, small);
        if (!best || m > best.m)
          best = { pose: p, m };
        // sides that run off the picture say nothing about size or place
        const dx = cut.l && cut.r ? 0 : !cut.l && !cut.r ? box.mx - b.mx : cut.l ? box.x1 - b.x1 : box.x0 - b.x0;
        const dy = cut.t === cut.b ? box.my - b.my : cut.t ? box.y1 - b.y1 : box.y0 - b.y0;
        const tall = (box.y1 - box.y0) / Math.max(1, b.y1 - b.y0);
        const g = cut.l || cut.r ? (cut.t || cut.b ? 1 : tall) : cut.t || cut.b ? (box.x1 - box.x0) / Math.max(1, b.x1 - b.x0) : Math.sqrt(box.area / b.area);
        px += dx;
        py += dy;
        d = Math.max(2.4, Math.min(25, d / Math.max(0.6, Math.min(1.7, g))));
      }
      if (best)
        tries.push({ ...best, yaw: yaw + at * 4 });
    }
  }
  tries.sort((a, b) => b.m - a.m);
  const off = cut.l || cut.r || cut.t || cut.b;
  const picked: typeof tries = [];
  for (const t of tries)
    if (picked.length < (off ? KEEP * 2 : KEEP) && picked.every((q) => apart(q.yaw, t.yaw) > 0.2))
      picked.push(t);
  const all: Tried[] = [];
  const facing = (p: Pose) => Math.atan2(p.r[6], p.r[8]);
  const weigh = (best: AutoFit | null) => {
    if (!best || best.match < 0.6)
      return;
    const { pose, bend } = best;
    const seen = snapToEdges(o.edges, pose, (p) => look(p, w, h, bend), { focalPx: pose.f, rounds: 1 });
    // an outline that is cut off tells less: look harder at what is inside it. The wrong direction needs more stretching to fit
    all.push({ ...best, inside: seen.fit, score: best.match + (off ? 1.2 : 0.5) * seen.fit - (bend ? 0.006 * BEND_KEYS.reduce((t, q) => t + ((bend[q] - noBend[q]) / STRETCH[q]) ** 2, 0) : 0) + (o.wheels ? 0.35 * o.wheels(pose, bend) : 0) - (o.corner ? 0.5 * Math.max(0, apart(facing(pose), TURN[o.corner]) - 0.4) : 0) }); // (asked for a corner, it doesn't drift to the next one)
  };
  for (const t of picked) {
    if (o.pause && !(await o.pause()))
      return null;
    weigh(pull(o, { ...t.pose, f: f0 }, f0));
  }
  const best = () => all.reduce<Tried | null>((a, q) => (!a || q.score > a.score ? q : a), null);
  // a lens that isn't known: the best direction, and the best one facing elsewhere, again with a shorter and a longer one
  if (!o.focalPx) {
    const one = best();
    const two = one && all.filter((q) => apart(facing(q.pose), facing(one.pose)) > 0.5).reduce<Tried | null>((a, q) => (!a || q.score > a.score ? q : a), null);
    for (const t of [one, two])
      if (t && one && t.score > one.score - 0.15)
        for (const q of [1 - lens[1] * 0.7, 1 + lens[1] * 0.8]) {
          if (o.pause && !(await o.pause()))
            return null;
          const f = q * f0;
          weigh(pull(o, dolly(t.pose, f / t.pose.f, mid), f, t.bend));
        }
  }
  const win = best();
  if (!win || (win.match < SURE && !(win.match >= LESS && win.inside >= INSIDE && !o.body)))
    return null;
  const other = all.filter((q) => apart(facing(q.pose), facing(win.pose)) > 0.5).reduce<Tried | null>((a, q) => (!a || q.score > a.score ? q : a), null);
  return { pose: win.pose, bend: win.bend, match: win.match, lead: other ? win.score - other.score : 1, rival: other ? cornerOf(other.pose) : undefined };
}

/** Pulls the 3D car's outline onto the mask's from a rough start: a shorter reach every round. `first`: the round to begin with, when it is close already. */
function pull(o: AutoFitInput, from: Pose, focal: number, stretch?: Bend, first = 0): AutoFit | null {
  const { mask, look, body } = o;
  const { w, h, v } = mask;
  const val = (x: number, y: number) => {
    const a = x - 0.5;
    const b = y - 0.5;
    const i = Math.floor(a);
    const j = Math.floor(b);
    if (i < 0 || j < 0 || i >= w - 1 || j >= h - 1)
      return -1;
    const s = a - i;
    const t = b - j;
    const q = j * w + i;
    return (v[q] * (1 - s) + v[q + 1] * s) * (1 - t) + (v[q + w] * (1 - s) + v[q + w + 1] * s) * t;
  };
  let pose = from;
  let bend = stretch;
  let best: AutoFit | null = null;
  for (let it = first; it < 12; it++) {
    const s = look(pose, w, h, bend);
    const m = same(s, mask);
    if (!best || m > best.match)
      best = { pose, bend, match: m };
    const R = Math.max(3, w * 0.12 * 0.72 ** it);
    const taps: Tap[] = [];
    const miss: number[] = [];
    for (const q of rim(s, pose, 220)) {
      let hit = NaN;
      for (let t = 0; t <= R && Number.isNaN(hit); t += 0.5)
        for (const e of t ? [t, -t] : [0]) {
          const a = val(q.x + q.nx * (e - 0.5), q.y + q.ny * (e - 0.5));
          const b = val(q.x + q.nx * (e + 0.5), q.y + q.ny * (e + 0.5));
          if (a < 0 || b < 0)
            continue;
          if (a >= 0.5 && b < 0.5) {
            hit = e - 0.5 + (a - 0.5) / Math.max(1e-6, a - b);
            break;
          }
        }
      if (Number.isNaN(hit))
        continue;
      taps.push({ at: body && bend ? unbendPoint(q.at, body, bend) : q.at, px: [q.x + q.nx * hit, q.y + q.ny * hit], along: [q.nx, q.ny], weight: 1 });
      miss.push(Math.abs(hit));
    }
    if (taps.length < 24)
      break;
    const mid = Math.max(0.5, [...miss].sort((a, b) => a - b)[miss.length >> 1]);
    taps.forEach((t, i) => {
      t.weight = (80 / taps.length) / (1 + (miss[i] / (2.5 * mid)) ** 2);
    });
    const soft = it > 3;
    const got = solvePose(taps, w, h, { start: pose, hold: 0.5, ...(o.focalPx ? { focalPx: focal } : { lens: [focal / Math.max(w, h), soft ? 0.08 : 1e-4] as [number, number] }), ...(body && soft ? { body, bendFrom: bend, guess: { pose, bend } } : {}) });
    if (!got)
      break;
    pose = got.pose;
    if (got.bend)
      bend = got.bend;
  }
  return best;
}

/**
 * How much of where the near side's two tyres would be is dark in the picture (tyres are, whatever the car wears): 0..1,
 * the worse of the two counting most. `gray`: the picture, w x h; `pose` is for that size. `wheels`: each near wheel's
 * middle on its outer face, at the height of its radius.
 */
export function tyresSeen(gray: Uint8Array, w: number, h: number, pose: Pose, wheels: V3[], place: (p: V3) => V3 = (p) => p): number {
  const shares = wheels.map(([x, r, z]) => {
    // the spots on the tyre, once; then a little round where they fall too, for less: another car's wheels sit a bit elsewhere
    const at: [number, number][] = [];
    const mid = projectPoint(pose, place([x, r, z]), w, h);
    const top = projectPoint(pose, place([x, 2 * r, z]), w, h);
    const far = projectPoint(pose, place([x + r, r, z]), w, h);
    if (!mid || !top || !far)
      return 0.5;
    for (let k = -2; k <= 14; k++)
      for (const q of [0.88, 0.96]) {
        const a = (Math.PI * k) / 12;
        const p = projectPoint(pose, place([x + q * r * Math.cos(a), r - q * r * Math.sin(a), z]), w, h);
        if (p)
          at.push(p);
      }
    const rx = Math.max(2, Math.hypot(far[0] - mid[0], far[1] - mid[1]));
    const ry = Math.max(2, Math.hypot(top[0] - mid[0], top[1] - mid[1]));
    let best = -1;
    for (const i of [0, -1, 1, -2, 2])
      for (const j of [0, -1, 1]) {
        const dx = 0.3 * i * rx;
        const dy = 0.22 * j * ry;
        let dark = 0;
        let n = 0;
        for (const p of at) {
          const a = Math.round(p[0] + dx);
          const b = Math.round(p[1] + dy);
          if (a < 0 || b < 0 || a >= w || b >= h)
            continue;
          n++;
          if (gray[b * w + a] < 78)
            dark++;
        }
        if (n >= 10)
          best = Math.max(best, dark / n - 0.1 * Math.hypot(i, j));
      }
    return best < 0 ? 0.5 : best;
  });
  return shares.length ? 0.65 * Math.min(...shares) + (0.35 * shares.reduce((a, b) => a + b, 0)) / shares.length : 0.5;
}

/** Pulls a line-up that is already close onto another picture's mask, keeping its lens and stretch. Null when they don't meet. */
export function refit(o: Pick<AutoFitInput, 'mask' | 'edges' | 'look' | 'bounds'>, from: Pose, bend?: Bend): AutoFit | null {
  const input = { ...o, focalPx: from.f };
  // a short reach is enough nearly always; when the result isn't excellent, the long way round
  const quick = pull(input, from, from.f, bend, 5);
  if (quick && quick.match > EXCELLENT) return quick;
  const full = pull(input, from, from.f, bend);
  return !full || (quick && quick.match > full.match) ? quick : full;
}
