/**
 * Follows the car through a whole video. The tracker of the live view (track.ts) goes from picture to picture, and about
 * once a second the car is looked for again on its own (the finder's outline, then the picture's edges). What the tracker
 * has drifted by then is taken back out, spread smoothly over the pictures in between, so the wrap neither slides nor jumps.
 * The finder takes its time, so it works in the background while the tracker goes on; only when it turns out that the
 * tracker had gone wrong is that part done again.
 */
import { autoFit, inPlace, refit, tyresSeen, type Mask } from '../autofit';
import { bendPoint, noBend, type Bend, type Body } from '../bend';
import { edgeMap, snapToEdges } from '../edges';
import { readLight, type Light } from '../light';
import { carLook } from '../live';
import { moved } from '../map';
import { dolly, projectPoint, type Pose, type V3 } from '../pose';
import type { PhotoScene } from '../scene';
import { Tracker, type Gray, type Look } from '../track';
import { glances } from './glance';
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
  fit(picture: HTMLCanvasElement, o: { lens: [number, number]; found: Promise<{ mask: Float32Array; size: number }> }): Promise<{ pose: Pose; bend: Bend; match: number; sure: boolean } | null>;
  /** The real car is another model: keep the stretch that `fit` finds. */
  stretch?: boolean;
  /** How many pictures `find` may be given at the same time. */
  finders?: number;
  /** 0..1 */
  onProgress?: (share: number) => void;
  /** Now and then, where it has got to: a picture and its camera (for the picture's size), to show something meanwhile. */
  onSeen?: (picture: HTMLCanvasElement, pose: Pose, light: Light, bend: Bend) => void;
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
const TRACK = 448; // of the ones the tracker looks at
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
  const gaps = sorted.slice(1).map((q, i) => q.at - sorted[i].at).sort((a, b) => a - b);
  const reach = Math.max(1.3 * fps, 1.2 * (gaps[gaps.length >> 1] ?? 0));
  const soft = sorted.map((k) => {
    let all = 0;
    const turn: V3 = [0, 0, 0];
    const step: V3 = [0, 0, 0];
    for (const q of sorted) {
      const w = Math.exp(-(((q.at - k.at) / reach) ** 2)) * (q.match < typical - 0.03 ? 0.15 : 1);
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

/** Copies of a picture at any size, for the checks. */
class Glance {
  private c = document.createElement('canvas');
  private x = this.c.getContext('2d', { willReadFrequently: false })!;
  rgba(src: CanvasImageSource, w: number, h: number): Uint8ClampedArray {
    if (this.c.width !== w || this.c.height !== h) {
      this.c.width = w;
      this.c.height = h;
    }
    this.x.imageSmoothingQuality = 'medium';
    this.x.drawImage(src, 0, 0, w, h);
    return this.x.getImageData(0, 0, w, h).data;
  }
  grey(src: CanvasImageSource, w: number, h: number): Uint8Array {
    const d = this.rgba(src, w, h);
    return Uint8Array.from({ length: w * h }, (_, i) => (d[i * 4] * 77 + d[i * 4 + 1] * 151 + d[i * 4 + 2] * 28) >> 8);
  }
}

/** A picture kept aside for the finder, and what it says once it has looked. */
interface Check {
  at: number;
  still: HTMLCanvasElement;
  /** The tracker's view of it: to start from there again if need be. */
  pic: Gray;
  tracked: Pose | null;
  guess: Pose;
  found: Promise<{ mask: Float32Array; size: number } | Error>;
  ready: boolean;
}

export async function followCar(o: FollowInput): Promise<VideoPath | null> {
  const { frames, scene, bounds, body } = o;
  const { width: W, height: H, count, fps } = frames;
  const k = Math.min(1, STILL / Math.max(W, H));
  const w = Math.round(W * k);
  const h = Math.round(H * k);
  // pictures put aside, used again and again
  const spare: HTMLCanvasElement[] = [];
  const keep = (src: CanvasImageSource): HTMLCanvasElement => {
    const c = spare.pop() ?? document.createElement('canvas');
    if (c.width !== w || c.height !== h) {
      c.width = w;
      c.height = h;
    }
    c.getContext('2d')!.drawImage(src, 0, 0, w, h);
    return c;
  };
  const glance = new Glance();
  const stop = () => o.signal?.throwIfAborted();
  const breathe = () => new Promise((r) => setTimeout(r, 0));
  const finders = Math.max(1, o.finders ?? 1);

  // ---------------------------------------------------------------- the lens and the car's shape, from a few pictures
  const seen: { at: number; pose: Pose; bend: Bend; match: number; sure: boolean }[] = [];
  const looks = [...new Set([0.02, 0.45, 0.8, 0.25, 0.97, 0.6, 0.35].map((q) => Math.min(count - 1, Math.round(q * count))))];
  /** Enough to go by: two that are sure of themselves and agree on the lens. */
  const enough = () => {
    const good = seen.filter((q) => q.sure && q.match > 0.93);
    return good.length >= 4 || good.some((a, i) => good.slice(i + 1).some((b) => Math.abs(Math.log(a.pose.f / b.pose.f)) < 0.05 && Math.abs(a.at - b.at) > count * 0.1));
  };
  // the finder is one picture ahead: it looks at the next while this one is lined up
  const asked = new Map<number, { still: HTMLCanvasElement; found: ReturnType<FollowInput['find']> }>();
  const ask = async (at: number | undefined) => {
    if (at === undefined || asked.has(at)) return;
    const still = keep(await frames.grab(at));
    const found = o.find(still);
    found.catch(() => undefined);
    asked.set(at, { still, found });
  };
  for (const [n, at] of looks.entries()) {
    await ask(at);
    if (n < 2) await ask(looks[n + 1]);
    const { still, found } = asked.get(at)!;
    const got = await o.fit(still, { lens: LENS, found });
    stop();
    if (got) {
      seen.push({ at, ...got });
      const light = readLight(glance.rgba(still, 320, Math.round((320 * h) / w)), Uint8Array.from(scene.surface(scaled(got.pose, 320 / w), 320, Math.round((320 * h) / w), got.bend).kind, (q) => (q === 1 ? 1 : 0)), 320, Math.round((320 * h) / w));
      if (light) o.onSeen?.(still, got.pose, light, got.bend);
    }
    o.onProgress?.((0.12 * (n + 1)) / looks.length);
    if (enough()) break;
  }
  if (!seen.length) return null;
  const rank = (q: (typeof seen)[number]) => q.match + (q.sure ? 0.05 : 0);
  const best = seen.reduce((a, q) => (rank(q) > rank(a) ? q : a));
  const trusted = seen.filter((q) => rank(q) > rank(best) - 0.06);
  const lenses = trusted.map((q) => q.pose.f).sort((a, b) => a - b);
  const f = lenses.length % 2 ? lenses[lenses.length >> 1] : Math.sqrt(lenses[lenses.length / 2 - 1] * lenses[lenses.length / 2]);
  const bend = o.stretch ? best.bend : noBend;
  // the earliest good one: going forward is much quicker than going back
  const start = trusted.reduce((a, q) => (q.at < a.at ? q : a));
  const first = dolly(start.pose, f / start.pose.f, [0, 0.6, 0]);

  // ---------------------------------------------------------------- lining up afresh
  const mk = Math.min(1, MASK / Math.max(w, h));
  const mw = Math.round(w * mk);
  const mh = Math.round(h * mk);
  const ek = Math.min(1, EDGES / Math.max(w, h));
  const ew = Math.round(w * ek);
  const eh = Math.round(h * ek);
  const look = (p: Pose, a: number, b: number) => scene.surface(p, a, b, bend);
  /** The camera for a picture, found on its own; `guess`: about where it should be. */
  const lineUp = async (still: HTMLCanvasElement, found: { mask: Float32Array; size: number }, guess: Pose | null): Promise<{ pose: Pose; match: number; light: Light | null } | null> => {
    const mask: Mask = inPlace({ x: 0, y: 0, w: 1, h: 1 }, found.mask, found.size, mw, mh);
    const input = { mask, edges: edgeMap(glance.grey(still, mw, mh), mw, mh), look, bounds };
    // the tracker learns the lens better the closer the camera gets: the check keeps what it knows by now (the first guess
    // put back in without moving the camera made the car a size too big)
    const lens = guess?.f ?? f;
    let got = guess && refit(input, scaled(guess, mk), bend);
    if (!got || got.match < GOOD) {
      const dw = Math.min(960, w);
      const dh = Math.round((h * dw) / w);
      const dim = glance.grey(still, dw, dh);
      const wheels = (p: Pose) => tyresSeen(dim, dw, dh, scaled(p, dw / mw), o.wheels.filter((q) => q[2] > 0 === p.c[2] > 0), (q) => bendPoint(q, body, bend));
      const fresh = await autoFit({ ...input, wheels, focalPx: lens * mk, pause: async () => (await breathe(), !o.signal?.aborted) });
      if (fresh && fresh.match > (got?.match ?? 0) + 0.02) got = fresh;
    }
    if (!got || got.match < GOOD) return null;
    let pose = scaled({ ...got.pose, f: lens * mk }, 1 / mk);
    const rgba = glance.rgba(still, ew, eh);
    if (!o.stretch) {
      const grey = Uint8Array.from({ length: ew * eh }, (_, i) => (rgba[i * 4] * 77 + rgba[i * 4 + 1] * 151 + rgba[i * 4 + 2] * 28) >> 8);
      const s = snapToEdges(edgeMap(grey, ew, eh), scaled(pose, ek), (p) => look(p, ew, eh), { focalPx: lens * ek, reach: [0.014, 0.004], rounds: 6 });
      if (s.better) pose = scaled(s.pose, 1 / ek);
    }
    pose = { ...pose, f: lens };
    const s = look(scaled(pose, ek), ew, eh);
    return { pose, match: got.match, light: readLight(rgba, Uint8Array.from(s.kind, (q) => (q === 1 ? 1 : 0)), ew, eh) };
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
  const yw = Math.round((w * Math.min(1, TRACK / Math.max(w, h))) / 4) * 4;
  const yh = Math.round((h * yw) / w);
  const ye = yw / w;
  const eyes = glances(yw, yh);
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
  const slow = finders === 1; // a phone: the finder is what everything else waits for
  const EVERY = Math.max(4, Math.round(fps * (slow ? 1.3 : 0.9)));
  /** The tracker does well: it is checked less often. */
  const RARELY = Math.round(fps * (slow ? 2.6 : 1.8));
  const SHOW = Math.max(1, Math.round(fps / 3));
  const zero = (): Nudge => ({ turn: [0, 0, 0], step: [0, 0, 0] });

  interface Walk {
    runs: Run[];
    anchors: { at: number; match: number; off: number }[];
    lights: Map<number, Light>;
  }
  /** Goes from `from` toward `to`, starting at a camera that is known. `judge` is asked after each check; false ends it there. */
  const walk = async (from: number, to: number, pose: Pose, way: Look, judge: (offs: number[]) => boolean | Promise<boolean> = () => true, progress?: (i: number) => void): Promise<Walk | null> => {
    const dir = Math.sign(to - from) || 1;
    const out: Walk = { runs: [], anchors: [], lights: new Map() };
    const offs: number[] = [];
    let run: Run = { poses: new Map([[from, pose]]), knots: [{ at: from, off: zero(), match: 1 }] };
    out.runs.push(run);
    let tracker = new Tracker(yw, yh, way);
    eyes.put(await frames.grab(from), 0);
    tracker.lock(eyes.take(0), scaled(pose, ye));
    let last = pose;
    let checked = from;
    let every = EVERY;
    let light: Light | null = null;
    let open: Check[] = [];
    /** The car was lost in the last picture: check the next one. */
    let missed = false;
    /** Gets a picture ready: small for the tracker, and whole when it will be checked or shown. */
    const ready = async (i: number) => {
      const src = await frames.grab(i);
      const slot = (i & 1) as 0 | 1;
      eyes.put(src, slot);
      const due = missed || (i === to ? Math.abs(i - checked) > EVERY * 0.6 : Math.abs(i - checked) >= every && Math.abs(to - i) > EVERY * 0.4);
      const show = !!light && i % SHOW === 0 && !!o.onSeen;
      return { i, slot, due, show, still: due || show ? keep(src) : null };
    };
    let next: Awaited<ReturnType<typeof ready>> | null = null;
    const forget = () => {
      if (next?.still) spare.push(next.still);
      next = null;
    };
    /** Works through one check. Gives the picture to go on from when the tracker had it wrong there. */
    const settle = async (c: Check): Promise<number | null | false> => {
      const found = await c.found;
      stop();
      if (found instanceof Error) throw found;
      const real = await lineUp(c.still, found, c.guess);
      stop();
      spare.push(c.still);
      if (!real) return null;
      const off = c.tracked ? apart(c.tracked, real.pose) : 1;
      offs.push(off);
      every = off < 0.012 && offs.length > 2 ? Math.min(RARELY, Math.round(every * 1.3)) : EVERY;
      out.anchors.push({ at: c.at, match: real.match, off });
      if (real.light) {
        out.lights.set(c.at, real.light);
        light = real.light;
      }
      if (c.tracked) run.knots.push({ at: c.at, off: between(c.tracked, real.pose), match: real.match });
      const good = await judge(offs);
      if (!good) return false;
      if (off <= JUMP) return null;
      // what came after this picture was built on a wrong place: again from here
      for (const i of [...run.poses.keys()]) if ((i - c.at) * dir > 0) run.poses.delete(i);
      run = { poses: new Map([[c.at, real.pose]]), knots: [{ at: c.at, off: zero(), match: real.match }] };
      out.runs.push(run);
      tracker = new Tracker(yw, yh, way);
      tracker.lock(c.pic, scaled(real.pose, ye));
      last = real.pose;
      checked = c.at;
      open.forEach((q) => {
        void q.found;
        spare.push(q.still);
      });
      open = [];
      return c.at;
    };
    for (let i = from + dir; ; i += dir) {
      const over = dir > 0 ? i > to : i < to;
      // checks that are done, or that have to be: at the end, when too many wait, and when the car is lost
      while (open.length && (over || open.length > finders || !tracker.pose || tracker.lost || open[0].ready)) {
        const back = await settle(open.shift()!);
        if (back === false) return null;
        if (back !== null) {
          i = back + dir;
          missed = false;
          forget();
          break;
        }
      }
      if (dir > 0 ? i > to : i < to) {
        if (open.length) {
          i -= dir;
          continue;
        }
        break;
      }
      stop();
      const now: Awaited<ReturnType<typeof ready>> = next?.i === i ? next : await ready(i);
      next = null;
      if (now.due) checked = i;
      if (dir > 0 ? i < to : i > to) next = await ready(i + dir);
      const pic = eyes.take(now.slot);
      const t = tracker.step(pic);
      const p = t && scaled(t, 1 / ye);
      if (p) {
        run.poses.set(i, p);
        last = p;
      }
      missed = !p && Math.abs(i - checked) >= EVERY / 3;
      if (now.due) {
        const still = now.still!;
        const check: Check = { at: i, still, pic, tracked: p, guess: p ?? last, ready: false, found: o.find(still).catch((e: Error) => e) };
        void check.found.then(() => (check.ready = true));
        open.push(check);
      }
      progress?.(i);
      if (now.show && p && light) o.onSeen!(now.still!, p, light, bend);
      if (now.still && !now.due) spare.push(now.still);
      // now and then the page gets a turn, and the finder's answers come in
      if (i % 4 === 0) await breathe();
    }
    return out;
  };

  // the first picture again, now that the lens is known
  const again = asked.get(start.at)!;
  const begin = await lineUp(again.still, await again.found, first);
  asked.forEach((q) => spare.push(q.still));
  const from = begin?.pose ?? first;
  let done = 0;
  const report = (i: number, whence: number, span: number, base: number) => {
    done = Math.max(done, base + Math.abs(i - whence) / Math.max(1, span));
    o.onProgress?.(0.12 + 0.88 * Math.min(1, done));
  };
  // a car standing still is followed best by the ground round it; one that drives only by itself. Most stand still: that is
  // tried first, and the other only when the first checks say that it doesn't fit
  const middle = (v: number[]) => (v.length ? [...v].sort((a, b) => a - b)[v.length >> 1] : 1);
  let way: 'scene' | 'car' = 'scene';
  let judged = false;
  const total = count;
  const go = async (to: number, base: number) => {
    const span = total;
    const each = (i: number) => report(i, start.at, span, base);
    const judge = async (offs: number[]) => {
      if (judged || offs.length < 3) return true;
      judged = true;
      const ground = middle(offs);
      if (ground <= 0.02) return true;
      const dir = Math.sign(to - start.at) || 1;
      const trial: number[] = [];
      await walk(start.at, start.at + dir * Math.min(Math.abs(to - start.at), EVERY * 3), from, carOnly, (o2) => (trial.splice(0, trial.length, ...o2), true));
      if (middle(trial) >= ground * 0.7) return true;
      way = 'car';
      return false;
    };
    return (await walk(start.at, to, from, way === 'car' ? carOnly : whole, judge, each)) ?? (await walk(start.at, to, from, carOnly, undefined, each));
  };
  let forward: Walk | null;
  let backward: Walk | null;
  try {
    forward = await go(count - 1, start.at / total);
    backward = start.at ? await go(0, 0) : null;
  } finally {
    eyes.dispose();
  }
  const parts = [forward, backward].filter((q): q is Walk => !!q);
  const runs = parts.flatMap((q) => q.runs);
  const anchors = parts.flatMap((q) => q.anchors).sort((a, b) => a.at - b.at);
  const lights = new Map(parts.flatMap((q) => [...q.lights]));
  if (begin?.light) lights.set(start.at, begin.light);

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
  return { fps, width: W, height: H, poses, lights: light, bend, notes: { way, anchors, lost } };
}
