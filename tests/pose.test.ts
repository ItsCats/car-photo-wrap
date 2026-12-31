import { describe, expect, it } from 'vitest';
import { projectPoint, solvePose, type Pose, type Tap, type V3 } from '../src/pose';

/** Look from `c` at `t`, rolled by `roll` radians, focal `f` px. */
function lookAt(c: V3, t: V3, roll: number, f: number): Pose {
  const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
  const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const norm = (a: V3): V3 => {
    const l = Math.hypot(...a);
    return [a[0] / l, a[1] / l, a[2] / l];
  };
  const z = norm(sub(c, t));
  const x0 = norm(cross([0, 1, 0], z));
  const y0 = cross(z, x0);
  const k = Math.cos(roll);
  const s = Math.sin(roll);
  const x: V3 = [x0[0] * k + y0[0] * s, x0[1] * k + y0[1] * s, x0[2] * k + y0[2] * s];
  const y: V3 = [y0[0] * k - x0[0] * s, y0[1] * k - x0[1] * s, y0[2] * k - x0[2] * s];
  return { r: [...x, ...y, ...z], c, f };
}
// a car about 4.3 m long: wheels, window line ends, windshield corners, door corner (metres: x rearward, y up, z the car's left)
const CAR: Record<string, V3> = { wheelFL: [-1.3, 0.33, 0.86], wheelRL: [1.28, 0.33, 0.86], winF: [-0.5, 0.92, 0.8], winR: [0.95, 0.98, 0.72], glassTL: [-0.15, 1.24, 0.5], glassTR: [-0.15, 1.24, -0.5], doorF: [-0.6, 0.28, 0.86], noseL: [-1.95, 0.62, 0.62] };
const BOX: V3[] = [-2.1, 0, 2.1].flatMap((x) => [0.2, 0.7, 1.2].flatMap((y) => [-0.8, 0.8].map((z): V3 => [x, y, z])));
const W = 1600;
const H = 1200;
const meanOff = (a: Pose, b: Pose) => BOX.reduce((s, p) => {
  const q = projectPoint(a, p, W, H)!;
  const r = projectPoint(b, p, W, H)!;
  return s + Math.hypot(q[0] - r[0], q[1] - r[1]);
}, 0) / BOX.length;
const taps = (p: Pose, names: string[], noise = 0, seed = 1): Tap[] => {
  let s = seed;
  const rnd = () => {
    s = (s * 16807) % 2147483647;
    return (s / 2147483647 - 0.5) * 2;
  };
  return names.map((n) => {
    const q = projectPoint(p, CAR[n], W, H)!;
    return { at: CAR[n], px: [q[0] + rnd() * noise, q[1] + rnd() * noise] };
  });
};
const VIEWS: [string, Pose][] = [
  ['front three-quarter', lookAt([-5.2, 1.5, 4.6], [0, 0.6, 0], 0, 1300)], ['side on', lookAt([0.3, 1.4, 6.5], [0, 0.6, 0], 0.02, 1500)],
  ['rear three-quarter, tilted phone', lookAt([5.0, 1.7, 4.2], [0.2, 0.6, 0], -0.05, 1250)], ['close, wide lens', lookAt([-3.4, 1.2, 3.1], [-0.3, 0.6, 0], 0.03, 900)],
];

describe('solvePose: where the camera stood, from a few taps', () => {
  for (const [name, truth] of VIEWS) {
    it(`finds the camera to within a pixel from six true points (${name})`, () => {
      const got = solvePose(taps(truth, ['wheelFL', 'wheelRL', 'winF', 'winR', 'doorF', 'glassTL']), W, H)!;
      expect(got.rmsPx).toBeLessThan(1);
      expect(meanOff(got.pose, truth)).toBeLessThan(0.003 * W);
    });
    it(`stays close when every tap is a few pixels off (${name})`, () => {
      const got = solvePose(taps(truth, ['wheelFL', 'wheelRL', 'winF', 'winR', 'doorF', 'glassTL', 'glassTR', 'noseL'].filter((n) => projectPoint(truth, CAR[n], W, H)), 5), W, H)!;
      expect(meanOff(got.pose, truth)).toBeLessThan(0.02 * W);
    });
  }
  it('one dot on the wrong spot does not spoil the rest', () => {
    const truth = VIEWS[2][1];
    const t = taps(truth, ['wheelFL', 'wheelRL', 'winF', 'winR', 'doorF', 'glassTL'], 3);
    t[5].px = [t[5].px[0] + 150, t[5].px[1] + 40];
    const got = solvePose(t, W, H, { focalPx: truth.f })!;
    expect(meanOff(got.pose, truth)).toBeLessThan(0.015 * W);
  });
  it('uses the lens from the photo file when it is known', () => {
    const truth = VIEWS[0][1];
    const got = solvePose(taps(truth, ['wheelFL', 'wheelRL', 'winF', 'winR'], 3), W, H, { focalPx: 1300 })!;
    expect(got.pose.f).toBeCloseTo(1300, 0);
    expect(meanOff(got.pose, truth)).toBeLessThan(0.02 * W);
  });
  it('tells which side of the car is seen from the points alone', () => {
    const truth = VIEWS[0][1];
    const got = solvePose(taps(truth, ['wheelFL', 'wheelRL', 'winF', 'winR', 'doorF']), W, H)!;
    expect(got.pose.c[2]).toBeGreaterThan(0);
    expect(got.pose.c[1]).toBeGreaterThan(0);
  });
  it('asks for more points when there are fewer than four', () => {
    expect(solvePose(taps(VIEWS[0][1], ['wheelFL', 'wheelRL', 'winF']), W, H)).toBeNull();
  });
  it('gives no picture position for something behind the camera', () => {
    expect(projectPoint(VIEWS[0][1], [-9, 1, 8], W, H)).toBeNull();
  });
});
