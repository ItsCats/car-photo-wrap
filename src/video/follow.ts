/**
 * Follows the car through a whole video. The tracker of the live view (track.ts) goes from picture to picture, and about
 * once a second the car is looked for again on its own (the finder's outline, then the picture's edges). What the tracker
 * has drifted by then is taken back out, spread smoothly over the pictures in between, so the wrap neither slides nor jumps.
 */
import { autoFit, inPlace, refit, tyresSeen, type Mask } from '../autofit';
import { bendPoint, noBend, type Bend, type Body } from '../bend';
import { edgeMap, snapToEdges } from '../edges';
import { readLight, type Light } from '../light';
import { carLook, Eye } from '../live';
import { moved } from '../map';
import { dolly, projectPoint, type Pose, type V3 } from '../pose';
import type { PhotoScene } from '../scene';
import { Tracker, type Look } from '../track';
import type { Frames } from './reader';

export interface FollowInput {
  frames: Frames;
  scene: PhotoScene;
  bounds: { min: V3; max: V3 };
  body: Body;
  /** The middle of each wheel on its outer face. */
  wheels: V3[];
  /** Where the car is in a picture (`findCar`). */
  find(picture: HTMLCanvasElement): Promise<{ mask: Float32Array; size: number }>;
  /** Lines the car up in one picture from nothing. `pose` is for the picture's own size. */
  fit(picture: HTMLCanvasElement, o: { lens: [number, number] }): Promise<{ pose: Pose; bend: Bend; match: number; sure: boolean } | null>;
  /** The real car is another model: keep the stretch that `fit` finds. */
  stretch?: boolean;
  /** 0..1 */
  onProgress?: (share: number) => void;
  signal?: AbortSignal;
}

/** Where the camera is in every picture, for the video's own size; null where the car isn't seen. */
export interface VideoPath {
  fps: number;
  width: number;
  height: number;
  poses: (Pose | null)[];
  lights: (Light | null)[];
  bend: Bend;
  /** What was found out on the way, for tests and for the curious. */
  notes: { way: 'scene' | 'car'; anchors: { at: number; match: number; off: number }[]; lost: number };
}

const STILL = 1280; // the long side of the pictures the car is lined up on
const MASK = 320;
const EDGES = 640;
const LENS: [number, number] = [0.85, 0.2]; // phones filming at 1x, share of the long side
const GOOD = 0.87; // outlines that have less in common aren't trusted
const JUMP = 0.045; // of the picture's width: more than this between the tracker and a fresh line-up, and the tracker starts anew

const scaled = (p: Pose, k: number): Pose => ({ ...p, f: p.f * k });
const mix = (a: number, b: number, t: number) => a + (b - a) * t;

/** A small move of the camera: a turn and a step, both along its own axes. */
interface Nudge {
  turn: V3;
  step: V3;
}
/** The nudge that takes camera `a` to `b`: `moved(a, turn, step)` is `b`. */
export function between(a: Pose, b: Pose): Nudge {
  const row = (r: number[], i: number): V3 => [r[i * 3], r[i * 3 + 1], r[i * 3 + 2]];
  const dot = (p: V3, q: V3) => p[0] * q[0] + p[1] * q[1] + p[2] * q[2];
  const A = [0, 1, 2].map((i) => row(a.r, i));
  const B = [0, 1, 2].map((i) => row(b.r, i));
  // m[i][j]: how much of a's axis j is in b's axis i
  const m = B.map((p) => A.map((q) => dot(p, q)));
  const angle = Math.acos(Math.max(-1, Math.min(1, (m[0][0] + m[1][1] + m[2][2] - 1) / 2)));
  const k = angle < 1e-7 ? 0.5 : angle / (2 * Math.sin(angle));
  const d: V3 = [b.c[0] - a.c[0], b.c[1] - a.c[1], b.c[2] - a.c[2]];
  return { turn: [(m[1][2] - m[2][1]) * k, (m[2][0] - m[0][2]) * k, (m[0][1] - m[1][0]) * k], step: A.map((q) => dot(q, d)) as V3 };
}
const blend = (a: Nudge, b: Nudge, t: number): Nudge => ({ turn: a.turn.map((v, i) => mix(v, b.turn[i], t)) as V3, step: a.step.map((v, i) => mix(v, b.step[i], t)) as V3 });
const nudge = (p: Pose, n: Nudge): Pose => moved(p, n.turn, n.step);

export function mixLights(list: { light: Light; weight: number }[]): Light {
  const all = list.reduce((s, q) => s + q.weight, 0);
  const of = (pick: (l: Light) => number) => list.reduce((s, q) => s + pick(q.light) * q.weight, 0) / all;
  const rgb = (pick: (l: Light) => [number, number, number]) => [0, 1, 2].map((i) => of((l) => pick(l)[i])) as [number, number, number];
  return { paint: rgb((l) => l.paint), tint: rgb((l) => l.tint), usual: of((l) => l.usual), white: of((l) => l.white), dark: of((l) => l.dark), neutral: of((l) => l.neutral) };
}

/** One unbroken stretch of tracking: what the tracker said, and where the car really was now and then. */
interface Run {
  poses: Map<number, Pose>;
  knots: { at: number; off: Nudge; match: number }[];
}

/** The tracker's drift at any picture: the knots smoothed over their neighbours, straight in between. */
export function driftOf(knots: Run['knots'], fps: number): (i: number) => Nudge {
  const sorted = [...knots].sort((a, b) => a.at - b.at);
  const typical = [...sorted].map((k) => k.match).sort((a, b) => a - b)[sorted.length >> 1];
  const soft = sorted.map((k) => {
    let all = 0;
    const turn: V3 = [0, 0, 0];
    const step: V3 = [0, 0, 0];
    for (const q of sorted) {
      const w = Math.exp(-(((q.at - k.at) / (1.3 * fps)) ** 2)) * (q.match < typical - 0.03 ? 0.15 : 1);
      all += w;
      for (let i = 0; i < 3; i++) {
        turn[i] += q.off.turn[i] * w;
        step[i] += q.off.step[i] * w;
      }
    }
    return { at: k.at, off: { turn: turn.map((v) => v / all) as V3, step: step.map((v) => v / all) as V3 } };
  });
  return (i) => {
    if (i <= soft[0].at) return soft[0].off;
    for (let k = 1; k < soft.length; k++) if (i <= soft[k].at) return blend(soft[k - 1].off, soft[k].off, (i - soft[k - 1].at) / (soft[k].at - soft[k - 1].at));
    return soft[soft.length - 1].off;
  };
}

export async function followCar(o: FollowInput): Promise<VideoPath | null> {
  const { frames, scene, bounds, body } = o;
  const { width: W, height: H, count, fps } = frames;
  const k = Math.min(1, STILL / Math.max(W, H));
  const w = Math.round(W * k);
  const h = Math.round(H * k);
  const canvas = (cw: number, ch: number) => {
    const c = document.createElement('canvas');
    c.width = cw;
    c.height = ch;
    return [c, c.getContext('2d', { willReadFrequently: true })!] as const;
  };
  const [still, pen] = canvas(w, h);
  const [small, smallPen] = canvas(1, 1);
  const grey = (sw: number, sh: number) => {
    small.width = sw;
    small.height = sh;
    smallPen.imageSmoothingQuality = 'high';
    smallPen.drawImage(still, 0, 0, sw, sh);
    const d = smallPen.getImageData(0, 0, sw, sh).data;
    return Uint8Array.from({ length: sw * sh }, (_, i) => (d[i * 4] * 77 + d[i * 4 + 1] * 151 + d[i * 4 + 2] * 28) >> 8);
  };
  const stop = () => o.signal?.throwIfAborted();
  const breathe = () => new Promise((r) => setTimeout(r, 0));

  // ---------------------------------------------------------------- the lens and the car's shape, from a few pictures
  const seen: { at: number; pose: Pose; bend: Bend; match: number; sure: boolean }[] = [];
  const looks = [0.5, 0.2, 0.8, 0.04, 0.96, 0.35, 0.65].map((q) => Math.min(count - 1, Math.round(q * count)));
  for (const [n, at] of [...new Set(looks)].entries()) {
    pen.drawImage(await frames.grab(at), 0, 0, w, h);
    const got = await o.fit(still, { lens: LENS });
    stop();
    if (got) seen.push({ at, ...got });
    o.onProgress?.((0.12 * (n + 1)) / looks.length);
    if (seen.filter((q) => q.sure && q.match > 0.93).length >= 4) break;
  }
  if (!seen.length) return null;
  const rank = (q: (typeof seen)[number]) => q.match + (q.sure ? 0.05 : 0);
  seen.sort((a, b) => rank(b) - rank(a));
  const start = seen[0];
  const trusted = seen.filter((q) => rank(q) > rank(start) - 0.06).map((q) => q.pose.f).sort((a, b) => a - b);
  const f = trusted[trusted.length >> 1];
  const bend = o.stretch ? start.bend : noBend;
  const first = dolly(start.pose, f / start.pose.f, [0, 0.6, 0]);

  // ---------------------------------------------------------------- lining up afresh
  const mk = Math.min(1, MASK / Math.max(w, h));
  const mw = Math.round(w * mk);
  const mh = Math.round(h * mk);
  const ek = Math.min(1, EDGES / Math.max(w, h));
  const ew = Math.round(w * ek);
  const eh = Math.round(h * ek);
  const look = (p: Pose, a: number, b: number) => scene.surface(p, a, b, bend);
  /** The camera for the picture in `still`, found on its own; `guess`: about where it should be. */
  const lineUp = async (guess: Pose | null): Promise<{ pose: Pose; match: number; light: Light | null } | null> => {
    const found = await o.find(still);
    const mask: Mask = inPlace({ x: 0, y: 0, w: 1, h: 1 }, found.mask, found.size, mw, mh);
    const input = { mask, edges: edgeMap(grey(mw, mh), mw, mh), look, bounds };
    let got = guess && refit(input, scaled(guess, mk), bend);
    if (!got || got.match < GOOD) {
      const dim = grey(Math.min(960, w), Math.round((h * Math.min(960, w)) / w));
      const dk = Math.min(960, w) / mw;
      const wheels = (p: Pose) => tyresSeen(dim, Math.min(960, w), Math.round((h * Math.min(960, w)) / w), scaled(p, dk), o.wheels.filter((q) => q[2] > 0 === p.c[2] > 0), (q) => bendPoint(q, body, bend));
      const fresh = await autoFit({ ...input, wheels, focalPx: f * mk, pause: async () => (await breathe(), !o.signal?.aborted) });
      if (fresh && fresh.match > (got?.match ?? 0) + 0.02) got = fresh;
    }
    if (!got || got.match < GOOD) return null;
    let pose = scaled({ ...got.pose, f: f * mk }, 1 / mk);
    if (!o.stretch) {
      const e = edgeMap(grey(ew, eh), ew, eh);
      const s = snapToEdges(e, scaled(pose, ek), (p) => look(p, ew, eh), { focalPx: f * ek, reach: [0.014, 0.004], rounds: 6 });
      if (s.better) pose = scaled(s.pose, 1 / ek);
    }
    pose = { ...pose, f };
    const s = look(scaled(pose, ek), ew, eh);
    small.width = ew;
    small.height = eh;
    smallPen.drawImage(still, 0, 0, ew, eh);
    const light = readLight(smallPen.getImageData(0, 0, ew, eh).data, Uint8Array.from(s.kind, (q) => (q === 1 ? 1 : 0)), ew, eh);
    return { pose, match: got.match, light };
  };
  const box: V3[] = [0, 1, 2, 3, 4, 5, 6, 7].map((i) => bendPoint([i & 1 ? bounds.max[0] : bounds.min[0], i & 2 ? bounds.max[1] : bounds.min[1], i & 4 ? bounds.max[2] : bounds.min[2]], body, bend));
  /** How far apart two cameras put the car, as a share of the picture's width. */
  const apart = (a: Pose, b: Pose) => {
    let sum = 0;
    let n = 0;
    for (const q of box) {
      const p = projectPoint(a, q, w, h);
      const s = projectPoint(b, q, w, h);
      if (!p || !s) continue;
      sum += Math.hypot(p[0] - s[0], p[1] - s[1]);
      n++;
    }
    return n ? sum / n / w : 1;
  };

  // ---------------------------------------------------------------- from picture to picture
  const eye = new Eye(w, h);
  const ye = eye.w / w;
  const reach = { x: Math.max(-bounds.min[0], bounds.max[0]) + 2.5, z: bounds.max[2] + 2.5 };
  const whole = carLook(scene, bend, !!o.stretch, reach);
  /** For a car that drives: only what is on the car itself, and not its wheels. */
  const carOnly: Look = (pose, pic, correct) => {
    const s = whole(pose, pic, correct);
    return {
      ...s,
      spot: (x, y) => {
        const q = s.spot(x, y);
        if (!q || q === 'far' || q.at[1] < 0.03) return null;
        return o.wheels.some((c) => Math.hypot(q.at[0] - c[0], q.at[1] - c[1]) < c[1] * 1.15) ? null : { at: q.at, w: Math.max(0.7, q.w) };
      },
    };
  };
  const EVERY = Math.max(4, Math.round(fps * 0.9));
  const lights = new Map<number, Light>();
  const anchors: VideoPath['notes']['anchors'] = [];
  let done = 0;

  /** Goes from `from` toward `to`, starting at a camera that is known. */
  const walk = async (from: number, to: number, pose: Pose, way: Look, quiet = false): Promise<{ runs: Run[]; offs: number[] }> => {
    const dir = Math.sign(to - from) || 1;
    const runs: Run[] = [];
    const offs: number[] = [];
    let run: Run = { poses: new Map([[from, pose]]), knots: [{ at: from, off: { turn: [0, 0, 0], step: [0, 0, 0] }, match: 1 }] };
    runs.push(run);
    const tracker = new Tracker(eye.w, eye.h, way);
    tracker.lock(eye.see(await frames.grab(from)), scaled(pose, ye));
    let last = pose;
    let checked = from;
    for (let i = from + dir; dir > 0 ? i <= to : i >= to; i += dir) {
      stop();
      const src = await frames.grab(i);
      const pic = eye.see(src);
      const t = tracker.step(pic);
      const p = t && scaled(t, 1 / ye);
      if (p) {
        run.poses.set(i, p);
        last = p;
      }
      const due = Math.abs(i - checked) >= EVERY || i === to;
      if (due || (!p && Math.abs(i - checked) >= EVERY / 3)) {
        checked = i;
        pen.drawImage(src, 0, 0, w, h);
        const real = await lineUp(p ?? last);
        stop();
        if (real) {
          const off = p ? apart(p, real.pose) : 1;
          offs.push(off);
          if (!quiet) {
            anchors.push({ at: i, match: real.match, off });
            if (real.light) lights.set(i, real.light);
          }
          if (p) run.knots.push({ at: i, off: between(p, real.pose), match: real.match });
          if (off > JUMP) {
            run = { poses: new Map([[i, real.pose]]), knots: [{ at: i, off: { turn: [0, 0, 0], step: [0, 0, 0] }, match: real.match }] };
            runs.push(run);
            tracker.lock(pic, scaled(real.pose, ye));
            last = real.pose;
          }
        }
      }
      if (!quiet) o.onProgress?.(0.12 + (0.88 * ++done) / count);
    }
    return { runs, offs };
  };

  // the first picture again, now that the lens is known
  pen.drawImage(await frames.grab(start.at), 0, 0, w, h);
  const begin = await lineUp(first);
  const from = begin?.pose ?? first;
  if (begin?.light) lights.set(start.at, begin.light);
  // a car standing still is followed best by the ground round it; one that drives only by itself. Try a few seconds of each
  const ahead = Math.min(count - 1, start.at + EVERY * 3);
  const trial = ahead > start.at ? [start.at, ahead] : [start.at, Math.max(0, start.at - EVERY * 3)];
  let way: 'scene' | 'car' = 'scene';
  if (trial[1] !== trial[0]) {
    const mid = (v: number[]) => (v.length ? [...v].sort((a, b) => a - b)[v.length >> 1] : 1);
    const still1 = mid((await walk(trial[0], trial[1], from, whole, true)).offs);
    if (still1 > 0.02 && mid((await walk(trial[0], trial[1], from, carOnly, true)).offs) < still1 * 0.7) way = 'car';
  }
  const use = way === 'car' ? carOnly : whole;
  const runs = [...(await walk(start.at, count - 1, from, use)).runs, ...(start.at ? (await walk(start.at, 0, from, use)).runs : [])];

  // ---------------------------------------------------------------- one smooth path
  const poses: (Pose | null)[] = new Array(count).fill(null);
  for (const r of runs) {
    const drift = driftOf(r.knots, fps);
    r.poses.forEach((p, i) => {
      poses[i] = scaled(nudge(p, drift(i)), 1 / k);
    });
  }
  // short gaps: straight across
  let lost = 0;
  for (let i = 0; i < count; i++) {
    if (poses[i]) continue;
    let e = i;
    while (e < count && !poses[e]) e++;
    const a = i ? poses[i - 1] : null;
    const b = e < count ? poses[e] : null;
    if (a && b && e - i <= fps * 1.2) {
      const n = between(a, b);
      for (let q = i; q < e; q++) poses[q] = nudge(a, blend({ turn: [0, 0, 0], step: [0, 0, 0] }, n, (q - i + 1) / (e - i + 1)));
    } else lost += e - i;
    i = e;
  }
  // the light as it changes on the way round
  const known = [...lights].sort((a, b) => a[0] - b[0]);
  const light = poses.map((p, i) => (p && known.length ? mixLights(known.map(([at, l]) => ({ light: l, weight: Math.exp(-(((at - i) / (1.1 * fps)) ** 2)) + 1e-9 }))) : null));
  o.onProgress?.(1);
  return { fps, width: W, height: H, poses, lights: light, bend, notes: { way, anchors: anchors.sort((a, b) => a.at - b.at), lost } };
}
