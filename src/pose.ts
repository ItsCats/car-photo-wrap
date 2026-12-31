/**
 * Where a photo of a car was taken from: the camera's place, direction and lens, found from a few points tapped on the
 * photo whose real positions on the 3D car are known (wheel centres, window corners ...).
 * Car frame: metres, X rearward, Y up, Z the car's left. Camera frame as in three.js: x right,
 * y up, looking down -z. The picture's centre is the lens's centre (an uncropped photo).
 */
import { BEND_KEYS, bendPoint, noBend, type Bend, type Body } from './bend';

export type V3 = [number, number, number];

/** `r`: the camera's right, up and back directions in the car frame (three rows of three); `c`: its place; `f`: focal length in px. */
export interface Pose {
  r: number[];
  c: V3;
  f: number;
}

/** `along`: only the miss in this direction counts (a spot on a line: it may slide along it). `rim`: not one spot but whichever of these reaches furthest that way in the picture (the end of the outline). */
export interface Tap {
  at: V3;
  px: [number, number];
  weight?: number;
  along?: [number, number];
  rim?: V3[];
}

/** Where on the picture a tap's spot shows; `bend`: the car's stretch. */
export function tapAt(t: Pick<Tap, 'at' | 'along' | 'rim'>, p: Pose, w: number, h: number, bend: (q: V3) => V3): [number, number] | null {
  if (!t.rim || !t.along)
    return projectPoint(p, bend(t.at), w, h);
  let best: [number, number] | null = null;
  let far = -Infinity;
  for (const q of t.rim) {
    const a = projectPoint(p, bend(q), w, h);
    const d = a ? a[0] * t.along[0] + a[1] * t.along[1] : -Infinity;
    if (a && d > far) {
      far = d;
      best = a;
    }
  }
  return best;
}

export interface PoseFit {
  pose: Pose;
  /** How far the points miss their taps, px. */
  rmsPx: number;
  /** The stretch found (with `body`). */
  bend?: Bend;
}

/** Photo position (px, y down) of a point on the car, or null when it is behind the camera. */
export function projectPoint(p: Pose, q: V3, w: number, h: number): [number, number] | null {
  const x = q[0] - p.c[0];
  const y = q[1] - p.c[1];
  const z = q[2] - p.c[2];
  const r = p.r;
  const d = -(r[6] * x + r[7] * y + r[8] * z);
  if (d < 0.05)
    return null;
  return [w / 2 + (p.f * (r[0] * x + r[1] * y + r[2] * z)) / d, h / 2 - (p.f * (r[3] * x + r[4] * y + r[5] * z)) / d];
}
// what photos of cars are like, as gentle pulls: hardly tilted, taken from standing or crouching height, with an everyday lens
const ROLL_SD = 0.12;
const HEIGHT = 1.4;
const HEIGHT_SD = 0.9;
const LENS = 0.95;
const LENS_SD = 0.55;
const MIN_TAPS = 4;
// moving on from an outline already on screen: how freely each of yaw, pitch, roll, x, y, z, ln(focal) may change
const START_SD = [0.45, 0.2, 0.12, 2.5, 0.8, 2.5, 0.4]; // cars of one kind: height and width against the wheelbase differ by up to a tenth
const BEND_SD = [0.2, 0.15, 0.06, 0.07, 0.05, 0.25, 0.25];
// a stretched car is never quite the real one: dots count more loosely. With enough dots, one that disagrees with the rest (put on the wrong spot) can't pull everything along
const LOOSE = 1.6;
const PULL = 2.5;

/** The same view through a lens `k` times as long, from that much further away: what is at `mid` keeps its size and place. */
export function dolly(p: Pose, k: number, mid: V3): Pose {
  const r = p.r;
  const d = -(r[6] * (mid[0] - p.c[0]) + r[7] * (mid[1] - p.c[1]) + r[8] * (mid[2] - p.c[2])) * (k - 1);
  return { r, f: p.f * k, c: [0, 1, 2].map((i) => p.c[i] + r[6 + i] * d) as V3 };
}

/** yaw (0 = facing the car's nose-to-tail from its left side), pitch (down positive), roll -> camera axes. */
function axes(yaw: number, pitch: number, roll: number): number[] {
  const cy = Math.cos(yaw);
  const sy = Math.sin(yaw);
  const cp = Math.cos(pitch);
  const sp = Math.sin(pitch);
  const k = Math.cos(roll);
  const s = Math.sin(roll);
  const z = [sy * cp, sp, cy * cp];
  const x = [cy, 0, -sy];
  const y = [-sy * sp, cp, -cy * sp];
  return [x[0] * k + y[0] * s, x[1] * k + y[1] * s, x[2] * k + y[2] * s, y[0] * k - x[0] * s, y[1] * k - x[1] * s, y[2] * k - x[2] * s, ...z];
}
// parameters: yaw, pitch, roll, camera x y z, ln(focal)
const toPose = (v: number[]): Pose => ({ r: axes(v[0], v[1], v[2]), c: [v[3], v[4], v[5]], f: Math.exp(v[6]) });

/** The parameters of a camera made by `axes` (its tilt and turn read back from its directions). */
const fromPose = (p: Pose): number[] => {
  const [x0, , x2, y0, y1, y2, z0, z1, z2] = p.r;
  const pitch = Math.asin(Math.max(-1, Math.min(1, z1)));
  const yaw = Math.atan2(z0, z2);
  const cy = Math.cos(yaw);
  const sy = Math.sin(yaw);
  const roll = Math.atan2(-(y0 * cy - y2 * sy), x0 * cy - x2 * sy);
  void y1;
  return [yaw, pitch, roll, ...p.c, Math.log(p.f)];
};

/** Which part of the car the person stands at: a front or rear corner, or side on; L / R: the car's own left or right. */
export type Corner = 'frontL' | 'frontR' | 'rearL' | 'rearR' | 'sideL' | 'sideR';
const YAW: Record<Corner, number> = { frontL: -0.85, frontR: Math.PI + 0.85, rearL: 0.85, rearR: Math.PI - 0.85, sideL: 0, sideR: Math.PI };

/** A first guess: standing at that corner, the whole car in the middle of the picture, filling about three quarters of it. */
export function startPose(corner: Corner, bounds: {
  min: V3;
  max: V3;
}, w: number, h: number, focalPx?: number, lens = LENS): Pose {
  const f = focalPx ?? lens * Math.max(w, h);
  const r = axes(YAW[corner], 0.13, 0);
  const mid: V3 = [0, 1, 2].map((k) => (bounds.min[k] + bounds.max[k]) / 2) as V3;
  const corners: V3[] = [0, 1].flatMap((i) => [0, 1].flatMap((j) => [0, 1].map((k): V3 => [i ? bounds.max[0] : bounds.min[0], j ? bounds.max[1] : bounds.min[1], k ? bounds.max[2] : bounds.min[2]])));
  // the nearest distance that keeps the car's box inside the middle of the picture
  let lo = 2;
  let hi = 60;
  for (let i = 0; i < 40; i++) {
    const d = (lo + hi) / 2;
    const p: Pose = { r, f, c: [mid[0] + r[6] * d, mid[1] + r[7] * d, mid[2] + r[8] * d] };
    const fits = corners.every((q) => {
      const a = projectPoint(p, q, w, h);
      return !!a && Math.abs(a[0] - w / 2) < 0.4 * w && Math.abs(a[1] - h / 2) < 0.4 * h;
    });
    if (fits)
      hi = d;
    else
      lo = d;
  }
  return { r, f, c: [mid[0] + r[6] * hi, mid[1] + r[7] * hi, mid[2] + r[8] * hi] };
}

/**
 * The camera that puts each tapped point where it was tapped, as nearly as possible. Starts from 16 directions round
 * the car (so it can't settle on the wrong side) and keeps the best. `focalPx`: the lens, when the photo file tells it.
 * Null with fewer than four points.
 * With `start` (the outline on screen) it moves from there, so one pin is enough; with `body` the pins may also stretch the car.
 */
export function solvePose(taps: Tap[], w: number, h: number, opts: {
  /** With `body`: the stretch to move on from (default none). */
  bendFrom?: Bend;
  focalPx?: number;
  /** The usual lens here (focal length / long side) and how far it may be off, when not known. */
  lens?: [number, number];
  start?: Pose;
  body?: Body;
  /** Another place to begin looking from (the outline as it is now), beside `start`. */
  guess?: {
    pose: Pose;
    bend?: Bend;
  };
  /** With `start`: how freely it may move, 1 = as when dragging pins. */
  hold?: number;
  /** With `start`: how freely it may walk round the car (radians); side on, the dots alone can't tell. */
  yawSd?: number;
} = {}): PoseFit | null {
  if (!taps.length || (!opts.start && taps.length < MIN_TAPS))
    return null;
  const size = Math.max(w, h);
  const lens = opts.focalPx ?? (opts.lens?.[0] ?? LENS) * size;
  const tapSd = size * 0.004;
  const v0 = opts.start ? fromPose(opts.start) : null;
  const body = opts.body;
  const from = opts.bendFrom ?? noBend;
  const bendOf = (v: number[]): Bend | undefined => (body ? (Object.fromEntries(BEND_KEYS.map((k, i) => [k, v[7 + i]])) as unknown as Bend) : undefined);
  const soft = (dx: number, dy: number): [number, number] => {
    const d = Math.hypot(dx, dy);
    if ((!body && taps.length < 5) || d <= PULL)
      return [dx, dy];
    const k = Math.sqrt(2 * PULL * d - PULL * PULL) / d;
    return [dx * k, dy * k];
  };
  const residuals = (v: number[]): number[] => {
    const p = toPose(v);
    const out: number[] = [];
    const bend = bendOf(v);
    const shape = (q: V3) => (body && bend ? bendPoint(q, body, bend) : q);
    for (const t of taps) {
      const q = tapAt(t, p, w, h, shape);
      const k = Math.sqrt(t.weight ?? 1) / (body ? tapSd * LOOSE : tapSd);
      if (t.along)
        out.push(q ? soft(((q[0] - t.px[0]) * t.along[0] + (q[1] - t.px[1]) * t.along[1]) * k, 0)[0] : 1e3);
      else if (q)
        out.push(...soft((q[0] - t.px[0]) * k, (q[1] - t.px[1]) * k));
      else
        out.push(1e3, 1e3);
    }
    out.push(v[2] / ROLL_SD, (v[4] - HEIGHT) / HEIGHT_SD, (v[6] - Math.log(lens)) / (opts.focalPx ? 1e-4 : opts.lens?.[1] ?? LENS_SD));
    if (v0)
      v0.forEach((q, i) => out.push((v[i] - q) / ((i === 0 && opts.yawSd ? opts.yawSd : START_SD[i]) * (opts.hold ?? 1))));
    if (bend)
      BEND_KEYS.forEach((q, i) => out.push((bend[q] - from[q]) / (BEND_SD[i] * (opts.bendFrom ? opts.hold ?? 1 : 1))));
    return out;
  };
  const cost = (r: number[]) => r.reduce((a, q) => a + q * q, 0);
  const refine = (v0: number[]): {
    v: number[];
    e: number;
  } => {
    let v = v0;
    let r = residuals(v);
    let e = cost(r);
    let damp = 1e-2;
    for (let it = 0; it < 80; it++) {
      const J: number[][] = v.map((_, k) => {
        const s = 1e-5;
        const u = [...v];
        u[k] += s;
        const q = residuals(u);
        return q.map((a, i) => (a - r[i]) / s);
      });
      const A = J.map((a) => J.map((b) => a.reduce((t, q, i) => t + q * b[i], 0)));
      const g = J.map((a) => a.reduce((t, q, i) => t + q * r[i], 0));
      let better = false;
      for (let tries = 0; tries < 8 && !better; tries++) {
        const step = solve(A.map((row, i) => row.map((q, j) => (i === j ? q * (1 + damp) + 1e-9 : q))), g);
        if (!step) {
          damp *= 10;
          continue;
        }
        const u = v.map((q, i) => q - step[i]);
        const ru = residuals(u);
        const eu = cost(ru);
        if (Number.isFinite(eu) && eu < e) {
          const gain = (e - eu) / e;
          v = u;
          r = ru;
          e = eu;
          damp = Math.max(1e-9, damp / 5);
          better = true;
          if (gain < 1e-9)
            return { v, e };
        }
        else
          damp *= 5;
      }
      if (!better)
        break;
    }
    return { v, e };
  };
  const n = taps.length;
  const mid: V3 = [0, 1, 2].map((k) => taps.reduce((a, t) => a + t.at[k], 0) / n) as V3;
  const spreadCar = Math.sqrt(taps.reduce((a, t) => a + (t.at[0] - mid[0]) ** 2 + (t.at[1] - mid[1]) ** 2 + (t.at[2] - mid[2]) ** 2, 0) / n);
  const mx = taps.reduce((a, t) => a + t.px[0], 0) / n;
  const my = taps.reduce((a, t) => a + t.px[1], 0) / n;
  const spreadPx = Math.sqrt(taps.reduce((a, t) => a + (t.px[0] - mx) ** 2 + (t.px[1] - my) ** 2, 0) / n);
  let best: {
    v: number[];
    e: number;
  } | null = null;
  const starts: number[][] = [];
  const g = opts.guess;
  const tail = body ? BEND_KEYS.map((k) => from[k]) : [];
  if (g)
    starts.push([...fromPose(g.pose), ...(body ? BEND_KEYS.map((k) => (g.bend ?? from)[k]) : [])]);
  if (v0)
    starts.push([...v0, ...tail]);
  else
    for (let i = 0; i < 16; i++) {
      const yaw = (i * Math.PI) / 8;
      const pitch = 0.1;
      const r = axes(yaw, pitch, 0);
      const d = Math.min(30, (0.85 * lens * spreadCar) / Math.max(1, spreadPx));
      starts.push([yaw, pitch, 0, mid[0] + r[6] * d, mid[1] + r[7] * d, mid[2] + r[8] * d, Math.log(lens), ...tail]);
    }
  for (const s of starts) {
    const q = refine(s);
    if (!best || q.e < best.e)
      best = q;
  }
  if (!best)
    return null;
  const pose = toPose(best.v);
  const bend = bendOf(best.v);
  const rmsPx = Math.sqrt(taps.reduce((a, t) => {
    const q = tapAt(t, pose, w, h, (c) => (body && bend ? bendPoint(c, body, bend) : c));
    return a + (!q ? 1e8 : t.rim && t.along ? ((q[0] - t.px[0]) * t.along[0] + (q[1] - t.px[1]) * t.along[1]) ** 2 : (q[0] - t.px[0]) ** 2 + (q[1] - t.px[1]) ** 2);
  }, 0) / n);
  return { pose, rmsPx, bend };
}

/** Solve A x = b (small, dense), or null when it can't be solved. */
function solve(A: number[][], b: number[]): number[] | null {
  const n = b.length;
  const M = A.map((r, i) => [...r, b[i]]);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++)
      if (Math.abs(M[r][c]) > Math.abs(M[p][c]))
        p = r;
    if (!(Math.abs(M[p][c]) > 1e-14))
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
