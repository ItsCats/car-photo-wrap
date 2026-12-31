import { describe, expect, it } from 'vitest';
import { tyreAt } from '../src/tyre';

/** A car's shadow from the side: a body with a sill, two wheels, and a low front lip. */
function car(ppm: number, wheels: [number, number][], o: {
  lip?: boolean;
} = {}) {
  const w = Math.round(4.6 * ppm);
  const h = Math.round(1.5 * ppm);
  const mask = new Uint8Array(w * h);
  const ground = h - 10;
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const X = (x + 0.5) / ppm;
      const Y = (ground - y - 0.5) / ppm;
      let on = X > 0.1 && X < 4.4 && Y > 0.17 && Y < 1.2;
      if (o.lip && X > 0.05 && X < 0.5 && Y > 0.1 && Y < 0.3)
        on = true;
      for (const [cx, r] of wheels)
        if (Math.hypot(X - cx, Y - r) < r)
          on = true;
      mask[y * w + x] = on ? 1 : 0;
    }
  return { mask, w, h };
}

describe('tyreAt: a wheel from the car\'s outline', () => {
  for (const [cx, r] of [[0.95, 0.334], [0.86, 0.32], [3.55, 0.29]] as [number, number][])
    for (const off of [-0.07, 0, 0.06])
      it(`finds a ${r} m wheel at ${cx} from a guess ${off} m off`, () => {
        const ppm = 250;
        const s = car(ppm, [[0.95, 0.334], [3.5, 0.334], [cx, r]].slice(cx === 3.55 ? 0 : 2) as [number, number][], { lip: true });
        const only = car(ppm, [[cx, r]], { lip: true });
        const t = tyreAt(only.mask, s.w, s.h, ppm, (cx + off) * ppm)!;
        expect(t.x / ppm).toBeCloseTo(cx, 1.9);
        expect(Math.abs(t.x / ppm - cx)).toBeLessThan(0.008);
        expect(Math.abs(t.r / ppm - r)).toBeLessThan(0.02);
      });
  it('null where nothing touches the ground', () => {
    expect(tyreAt(new Uint8Array(100 * 100), 100, 100, 100, 50)).toBeNull();
  });
});
