import { describe, expect, it } from 'vitest';
import { edgeMap, snapLens, snapToEdges } from '../src/edges';
import { projectPoint, solvePose, startPose, type Pose, type V3 } from '../src/pose';
import type { Surface } from '../src/scene';
const LO: V3 = [-2.1, 0.15, -0.9];
const HI: V3 = [2.1, 1.35, 0.9];
const W = 320;
const H = 240;

/** A box "car" with a dark window band on its sides and dark "wheels", looked at along each pixel's ray. */
function look(p: Pose, w = W, h = H): Surface {
  const kind = new Uint8Array(w * h);
  const dist = new Float32Array(w * h).fill(Infinity);
  const r = p.r;
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const a = (x + 0.5 - w / 2) / p.f;
      const b = (h / 2 - y - 0.5) / p.f;
      const d = [0, 1, 2].map((k) => r[k] * a + r[3 + k] * b - r[6 + k]);
      let t0 = 0;
      let t1 = 1e9;
      for (let k = 0; k < 3; k++) {
        const q = [(LO[k] - p.c[k]) / d[k], (HI[k] - p.c[k]) / d[k]].sort((m, n) => m - n);
        t0 = Math.max(t0, q[0]);
        t1 = Math.min(t1, q[1]);
      }
      if (t0 >= t1 || t0 <= 0)
        continue;
      const at = [0, 1, 2].map((k) => p.c[k] + d[k] * t0);
      const side = Math.abs(Math.abs(at[2]) - 0.9) < 1e-3;
      const glass = side && at[1] > 0.95 && at[1] < 1.25 && Math.abs(at[0] - 0.2) < 1.1;
      const wheel = side && [-1.3, 1.3].some((c) => Math.hypot(at[0] - c, at[1] - 0.33) < 0.33);
      kind[y * w + x] = glass ? 2 : wheel ? 3 : 1;
      dist[y * w + x] = t0;
    }
  return { w, h, kind, dist };
}

/** The picture that view gives: light paint, dark glass and wheels, a busy street behind. */
function shot(p: Pose, paint = 210): Uint8Array {
  const s = look(p);
  const g = new Uint8Array(W * H);
  let seed = 3;
  const rnd = () => {
    seed = (seed * 16807) % 2147483647;
    return seed / 2147483647;
  };
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      const k = s.kind[y * W + x];
      g[y * W + x] = Math.max(0, Math.min(255, (k === 1 ? paint - y * 0.15 : k ? 35 : 95 + 35 * Math.sin(x / 9) * Math.cos(y / 13)) + (rnd() - 0.5) * 14));
    }
  return g;
}
const nudge = (p: Pose, yaw: number, dx: number, dy: number): Pose => {
  const c = Math.cos(yaw);
  const s = Math.sin(yaw);
  const r = [...p.r];
  for (const k of [0, 3, 6]) {
    const x = p.r[k];
    const z = p.r[k + 2];
    r[k] = x * c + z * s;
    r[k + 2] = -x * s + z * c;
  }
  return { r, f: p.f * 1.03, c: [p.c[0] + dx, p.c[1] + dy, p.c[2]] };
};
const off = (a: Pose, b: Pose) => {
  let m = 0;
  for (const x of [LO, HI])
    for (const y of [LO, HI])
      for (const z of [LO, HI]) {
        const q: V3 = [x[0], y[1], z[2]];
        const i = projectPoint(a, q, W, H)!;
        const j = projectPoint(b, q, W, H)!;
        m = Math.max(m, Math.hypot(i[0] - j[0], i[1] - j[1]));
      }
  return m;
};

describe('snapToEdges: the outline pulled onto the picture', () => {
  for (const corner of ['frontL', 'rearR'] as const)
    it(`improves a rough line-up (${corner})`, () => {
      const truth = startPose(corner, { min: LO, max: HI }, W, H);
      const rough = nudge(truth, 0.012, 0.06, 0.03);
      const got = snapToEdges(edgeMap(shot(truth), W, H), rough, (p) => look(p));
      expect(off(rough, truth)).toBeGreaterThan(4);
      expect(off(got.pose, truth)).toBeLessThan(off(rough, truth) * 0.5);
      expect(off(got.pose, truth)).toBeLessThan(3);
      expect(got.better).toBe(true);
    });
  it('finds the lens as well: a line-up made with the wrong one fits the wheels but not the ends', () => {
    const truth: Pose = { ...startPose('frontL', { min: LO, max: HI }, W, H, 275) };
    const dots: V3[] = [[-1.3, 0.33, 0.9], [1.3, 0.33, 0.9], [-0.9, 0.95, 0.9], [1.3, 0.95, 0.9], [-2.1, 1.35, 0.9]].map((q) => q as V3);
    const taps = dots.map((at) => ({ at, px: projectPoint(truth, at, W, H)! }));
    const wrong = solvePose(taps, W, H, { start: truth, focalPx: 235 })!.pose;
    const m = edgeMap(shot(truth), W, H);
    const plain = snapToEdges(m, wrong, (p) => look(p), { focalPx: 235 });
    const got = snapLens(m, wrong, (p) => look(p), (f) => solvePose(taps, W, H, { start: truth, focalPx: f })?.pose ?? null);
    expect(off(plain.pose, truth)).toBeGreaterThan(4);
    expect(got.better).toBe(true);
    expect(Math.abs(got.pose.f / 275 - 1)).toBeLessThan(0.07);
    expect(off(got.pose, truth)).toBeLessThan(3);
  }, 30000);
  it('a dark car too', () => {
    const truth = startPose('frontL', { min: LO, max: HI }, W, H);
    const rough = nudge(truth, -0.01, -0.05, 0.02);
    const got = snapToEdges(edgeMap(shot(truth, 60), W, H), rough, (p) => look(p));
    expect(off(got.pose, truth)).toBeLessThan(off(rough, truth));
  });
  it('leaves a line-up alone when the picture has nothing to hold on to', () => {
    const p = startPose('frontL', { min: LO, max: HI }, W, H);
    const got = snapToEdges(edgeMap(new Uint8Array(W * H).fill(120), W, H), p, (q) => look(q));
    expect(got.better).toBe(false);
    expect(got.pose).toBe(p);
  });
});
