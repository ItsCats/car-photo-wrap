import { describe, expect, it } from 'vitest';
import { settle, type Mark, type View } from '../src/map';
import { projectPoint, type Pose, type V3 } from '../src/pose';
const W = 448;
const H = 252;
const F = 370;
let seed = 7;
const rnd = () => {
  seed = (seed * 16807) % 2147483647;
  return (seed / 2147483647 - 0.5) * 2;
};

function stand(a: number, f = F, d = 5.4): Pose {
  const c: V3 = [Math.sin(a) * d, 1.5, Math.cos(a) * d];
  const l = Math.hypot(c[0], c[1] - 0.6, c[2]);
  const z = [c[0] / l, (c[1] - 0.6) / l, c[2] / l];
  const m = Math.hypot(z[0], z[2]);
  const x = [z[2] / m, 0, -z[0] / m];
  const y = [z[1] * x[2], z[2] * x[0] - z[0] * x[2], -z[1] * x[0]];
  return { r: [...x, ...y, ...z], c, f };
}
const truth = Array.from({ length: 90 }, (_, i): V3 => (i % 3 ? [rnd() * 3, 0, rnd() * 2.5] : [rnd() * 2.2, 0.2 + Math.abs(rnd()), rnd() * 0.9]));
const PINS: V3[] = [[-2.2, 0.5, 0.8], [2.2, 0.6, 0.8], [-1.3, 0.3, 0.9], [1.3, 0.3, 0.9], [0, 1.4, 0.5], [-2.2, 0.5, -0.8]];

describe('settle: marks and views made to agree', () => {
  it('finds the true places and cameras again from rough ones', () => {
    const poses = [-0.8, -0.7, -0.6, -0.5, -0.4].map((a) => stand(a));
    const views: View[] = poses.map((p, i) => ({ pose: i ? { ...stand([-0.8, -0.7, -0.6, -0.5, -0.4][i] + 0.015 * i), c: p.c.map((q, k) => q + 0.03 * i * (k ? 1 : -1)) as V3 } : p }));
    const marks: Mark[] = truth.map((t) => ({ at: t.map((q) => q + rnd() * 0.12) as V3, w: 1, home: null, seen: views.map((view, i) => {
        const q = projectPoint(poses[i], t, W, H)!;
        return { view, x: q[0] + rnd() * 0.1, y: q[1] + rnd() * 0.1 };
      }) }));
    marks.slice(0, 12).forEach((m, i) => {
      m.home = { at: truth[i], sd: [0.01, 0.01, 0.01] };
    });
    const r = settle(views.slice(1), W, H, marks, { rounds: 15 });
    expect(r.before).toBeGreaterThan(2);
    expect(r.after).toBeLessThan(0.25);
    views.forEach((v, i) => expect(Math.hypot(...v.pose.c.map((q, k) => q - poses[i].c[k]))).toBeLessThan(0.02));
    expect(marks.every((m, i) => Math.hypot(...m.at!.map((q, k) => q - truth[i][k])) < 0.06)).toBe(true);
  });
  it('finds the lens, the line-up staying on the car', () => {
    const angles = [-0.8, -0.65, -0.5, -0.35, -0.2, 0];
    const poses = angles.map((a) => stand(a));
    const wrong = 1.07;
    const views: View[] = angles.map((a) => ({ pose: stand(a, F * wrong, 5.4 * wrong) }));
    views[0].pins = PINS.map((at) => {
      const q = projectPoint(poses[0], at, W, H)!;
      return { at, x: q[0], y: q[1], w: 4 };
    });
    const marks: Mark[] = truth.map((t) => ({ at: t.map((q) => q + rnd() * 0.05) as V3, w: 1, home: t[1] ? null : { at: t, sd: [9, 0.03, 9] }, seen: views.map((view, i) => {
        const q = projectPoint(poses[i], t, W, H)!;
        return { view, x: q[0] + rnd() * 0.1, y: q[1] + rnd() * 0.1 };
      }) }));
    settle(views, W, H, marks, { rounds: 25, lens: F * wrong });
    expect(views[0].pose.f / F).toBeGreaterThan(0.985);
    expect(views[0].pose.f / F).toBeLessThan(1.015);
    for (const p of PINS) {
      const a = projectPoint(views[5].pose, p, W, H)!;
      const b = projectPoint(poses[5], p, W, H)!;
      expect(Math.hypot(a[0] - b[0], a[1] - b[1])).toBeLessThan(2.5);
    }
  });
  it('marks that slide over the paint (reflections) do not bend the rest', () => {
    const angles = [-0.8, -0.7, -0.6, -0.5];
    const poses = angles.map((a) => stand(a));
    const views: View[] = poses.map((p, i) => ({ pose: i ? { ...p, c: [p.c[0] + 0.05, p.c[1], p.c[2] - 0.04] } : p }));
    const marks: Mark[] = truth.map((t, j) => ({ at: [...t] as V3, w: 1, home: j < 20 ? { at: t, sd: [0.02, 0.02, 0.02] } : null, seen: views.map((view, i) => {
        const q = projectPoint(poses[i], t, W, H)!;
        const bad = j % 4 === 3;
        return { view, x: q[0] + (bad ? i * (7 + j % 5) : 0), y: q[1] - (bad ? i * i * 3 : 0) };
      }) }));
    settle(views.slice(1), W, H, marks, { rounds: 15 });
    views.forEach((v, i) => expect(Math.hypot(...v.pose.c.map((q, k) => q - poses[i].c[k]))).toBeLessThan(0.02));
  });
});
