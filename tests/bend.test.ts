import { describe, expect, it } from 'vitest';
import { bendPoint, noBend, type Body } from '../src/bend';
import { projectPoint, solvePose, startPose, tapAt, type Tap, type V3 } from '../src/pose';
const body: Body = { nose: -2.3, axleF: -1.35, winF: -0.6, winR: 1.2, axleR: 1.32, tail: 2.35, belt: 0.95, roof: 1.45 };

describe('bendPoint: a listed car stretched into another one', () => {
  it('leaves everything where it is with no bend', () => {
    expect(bendPoint([0.4, 0.7, 0.8], body, noBend)).toEqual([0.4, 0.7, 0.8]);
  });
  it('keeps the wheels and moves the ends, window line and roof', () => {
    const b = { front: 1.2, rear: 0.9, belt: 1.1, roof: 1.05, width: 1.02, cabF: 0, cabR: 0 };
    expect(bendPoint([body.axleF, 0.33, 0.8], body, b)[0]).toBeCloseTo(body.axleF, 6);
    expect(bendPoint([body.nose, 0.5, 0], body, b)[0]).toBeCloseTo(body.axleF + (body.nose - body.axleF) * 1.2, 6);
    expect(bendPoint([body.tail, 0.5, 0], body, b)[0]).toBeCloseTo(body.axleR + (body.tail - body.axleR) * 0.9, 6);
    expect(bendPoint([0, body.roof, 0], body, b)[1]).toBeCloseTo(1.45 * 1.05, 6);
    expect(bendPoint([0, 0, 1], body, b)).toEqual([0, 0, 1.02]);
  });
  it('slides the cabin without moving the sills or the wheels', () => {
    const b = { ...noBend, cabF: -0.2, cabR: 0.1 };
    expect(bendPoint([-0.6, 0.95, 0.8], body, b)[0]).toBeCloseTo(-0.8, 6);
    expect(bendPoint([1.2, 1.1, 0.8], body, b)[0]).toBeCloseTo(1.3, 6);
    expect(bendPoint([-0.6, 0.3, 0.8], body, b)[0]).toBeCloseTo(-0.6, 6);
    expect(bendPoint([body.axleF, 0.33, 0.8], body, b)[0]).toBeCloseTo(body.axleF, 6);
  });
  it('one dot in the wrong place does not drag a stretched car along', () => {
    const W = 1600;
    const H = 1200;
    const bounds = { min: [-2.3, 0, -0.9] as V3, max: [2.35, 1.45, 0.9] as V3 };
    const truth = startPose('sideL', bounds, W, H);
    const pts: V3[] = [[-1.35, 0.33, 0.85], [1.32, 0.33, 0.85], [-0.6, 0.95, 0.75], [1.2, 1.0, 0.7], [0.1, 1.45, 0], [-2.3, 0.6, 0], [2.35, 0.7, 0]];
    const taps: Tap[] = pts.map((at) => ({ at, px: projectPoint(truth, at, W, H)! }));
    taps[3].px = [taps[3].px[0] + 130, taps[3].px[1] - 60];
    const got = solvePose(taps, W, H, { start: truth, body })!;
    const roof = projectPoint(got.pose, bendPoint([0.1, 1.45, 0], body, got.bend!), W, H)!;
    expect(Math.hypot(roof[0] - taps[4].px[0], roof[1] - taps[4].px[1])).toBeLessThan(20);
    expect(got.bend!.roof).toBeGreaterThan(0.9);
    expect(got.bend!.roof).toBeLessThan(1.1);
  });
  it('never folds over itself: higher stays higher, further back stays further back', () => {
    const b = { front: 0.8, rear: 1.25, belt: 0.85, roof: 1.15, width: 1, cabF: -0.3, cabR: 0.25 };
    let y = -1;
    let x = -9;
    for (let i = 0; i <= 40; i++) {
      const q = bendPoint([-2.5 + (5 * i) / 40, (1.6 * i) / 40, 0], body, b);
      expect(q[0]).toBeGreaterThan(x);
      expect(q[1]).toBeGreaterThan(y);
      x = q[0];
      y = q[1];
    }
  });
});

describe('solvePose with a start: the outline follows the pins from the first one', () => {
  const W = 1600;
  const H = 1200;
  const bounds = { min: [-2.3, 0, -0.9] as V3, max: [2.35, 1.45, 0.9] as V3 };
  it('starts with the whole car inside the picture, from the asked corner', () => {
    for (const c of ['frontL', 'frontR', 'rearL', 'rearR', 'sideL', 'sideR'] as const) {
      const p = startPose(c, bounds, W, H);
      expect(Math.sign(p.c[2])).toBe(c.endsWith('L') ? 1 : -1);
      if (c.startsWith('front'))
        expect(p.c[0]).toBeLessThan(-1);
      if (c.startsWith('rear'))
        expect(p.c[0]).toBeGreaterThan(1);
      for (const x of [bounds.min, bounds.max]) {
        const q = projectPoint(p, x, W, H)!;
        expect(q[0]).toBeGreaterThan(0);
        expect(q[0]).toBeLessThan(W);
        expect(q[1]).toBeGreaterThan(0);
        expect(q[1]).toBeLessThan(H);
      }
    }
    const tall = startPose('frontL', bounds, 900, 1600);
    for (const x of [bounds.min, bounds.max]) {
      const q = projectPoint(tall, x, 900, 1600)!;
      expect(q[0]).toBeGreaterThan(0);
      expect(q[0]).toBeLessThan(900);
    }
  });
  it('one dragged pin lands under the finger and the rest comes along', () => {
    const start = startPose('frontL', bounds, W, H);
    const at: V3 = [-1.35, 0.33, 0.85];
    const from = projectPoint(start, at, W, H)!;
    const to: [number, number] = [from[0] + 130, from[1] + 60];
    const got = solvePose([{ at, px: to }], W, H, { start })!;
    expect(got.rmsPx).toBeLessThan(4);
    const roof = projectPoint(got.pose, [0, 1.4, 0], W, H)!;
    const was = projectPoint(start, [0, 1.4, 0], W, H)!;
    expect(roof[0] - was[0]).toBeGreaterThan(40);
  });
  it('from the side, the dots on the nose, tail and roof mean the ends of the outline, not the middle of the car', () => {
    // a car with rounded ends, seen from 4 m: what sticks out furthest in the picture is nearer than its middle line
    const bend = { front: 0.81, rear: 0.92, belt: 0.95, roof: 0.91, width: 0.94, cabF: 0.05, cabR: 0.1 };
    const f = 1109;
    const z = [-0.8, -0.6, -0.4, -0.2, 0, 0.2, 0.4, 0.6, 0.8];
    const rims: Record<string, V3[]> = { nose: z.map((q) => [-2.3 + 0.5 * q * q, 0.55, q]), tail: z.map((q) => [2.35 - 0.45 * q * q, 0.7, q]), roof: z.slice(1, 8).flatMap((q) => [-0.4, 0, 0.4, 0.8].map((x): V3 => [x, 1.45 - 0.1 * (x - 0.2) ** 2 - 0.12 * q * q, q])) };
    const truth: ReturnType<typeof startPose> = { ...startPose('sideL', bounds, W, H, f), c: [0.15, 1.5, 4.6] };
    const see = (q: V3) => projectPoint(truth, bendPoint(q, body, bend), W, H)!;
    const ends = { nose: [-1, 0], tail: [1, 0], roof: [0, -1] } as Record<string, [number, number]>;
    const taps: Tap[] = ([[-1.35, 0.33, 0.85], [1.32, 0.33, 0.85], [-0.6, 0.95, 0.75], [1.2, 1.0, 0.7]] as V3[]).map((at) => ({ at, px: see(at) }));
    for (const id of ['nose', 'tail', 'roof']) {
      const along = ends[id];
      const px = rims[id].map(see).sort((a, b) => b[0] * along[0] + b[1] * along[1] - a[0] * along[0] - a[1] * along[1])[0];
      taps.push({ at: rims[id][0], rim: rims[id], along, px: [px[0] + 20 * along[1], px[1] + 20 * along[0]] });
    }
    const got = solvePose(taps, W, H, { start: startPose('sideL', bounds, W, H, f), body, focalPx: f, yawSd: 0.12 })!;
    expect(Math.abs(got.bend!.front - bend.front)).toBeLessThan(0.07);
    expect(Math.abs(got.bend!.rear - bend.rear)).toBeLessThan(0.07);
    for (const t of taps.slice(4)) {
      const q = tapAt(t, got.pose, W, H, (c) => bendPoint(c, body, got.bend!))!;
      expect(Math.abs((q[0] - t.px[0]) * t.along![0] + (q[1] - t.px[1]) * t.along![1])).toBeLessThan(12);
    } // (a higher camera and a lower roof look alike: what counts is that the outline ends where the dots are)
    expect(Math.abs(got.pose.c[2] - 4.6)).toBeLessThan(0.3);
  });
  it('after a snap, nudging one dot keeps the stretch found so far', () => {
    const was = { front: 0.8, rear: 1.15, belt: 0.95, roof: 0.96, width: 1.01, cabF: -0.23, cabR: 0.2 };
    const at = startPose('frontL', bounds, W, H);
    const pin: V3 = [-0.6, 0.95, 0.75];
    const on = projectPoint(at, bendPoint(pin, body, was), W, H)!;
    const got = solvePose([{ at: pin, px: [on[0] + 6, on[1]] }], W, H, { start: at, body, bendFrom: was, hold: 0.3, guess: { pose: at, bend: was } })!;
    for (const q of [[-2.3, 0.6, 0.5], [2.35, 0.7, 0.5], [1.2, 1.0, 0.7], [0, 1.45, 0]] as V3[]) {
      const a = projectPoint(at, bendPoint(q, body, was), W, H)!;
      const b = projectPoint(got.pose, bendPoint(q, body, got.bend!), W, H)!;
      expect(Math.hypot(a[0] - b[0], a[1] - b[1])).toBeLessThan(14);
    }
    expect(got.bend!.front).toBeCloseTo(0.8, 1);
    expect(got.bend!.cabF).toBeCloseTo(-0.23, 1);
  });
  it('finds the stretch of another car from the pins', () => {
    const truthBend = { front: 0.88, rear: 1.06, belt: 0.97, roof: 0.985, width: 1.0, cabF: -0.12, cabR: 0.05 };
    const truth = startPose('frontL', bounds, W, H);
    const pts: V3[] = [[-1.35, 0.33, 0.85], [1.32, 0.33, 0.85], [-2.3, 0.6, 0], [2.35, 0.7, 0.3], [-0.6, 0.95, 0.75], [1.2, 1.0, 0.7], [0.1, 1.45, 0], [-0.3, 1.36, 0.5]];
    const taps: Tap[] = pts.map((at) => ({ at, px: projectPoint(truth, bendPoint(at, body, truthBend), W, H)! }));
    const got = solvePose(taps, W, H, { start: startPose('frontL', bounds, W, H), body })!;
    expect(got.rmsPx).toBeLessThan(6);
    expect(got.bend!.front).toBeCloseTo(0.88, 1);
    expect(got.bend!.cabF).toBeLessThan(-0.03);
    expect(got.bend!.roof).toBeCloseTo(0.985, 1);
  });
});
