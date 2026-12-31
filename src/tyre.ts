/**
 * Where a wheel is, from the car's outline seen from the side: the circle whose lower arc the outline follows on the
 * ground. (Spokes, calipers and arch linings used to pull a fit on the model's points off by up to 10 cm.)
 * `guess`: about where, in pixels. The answer is in pixels too: the middle's column, and the radius.
 */
export function tyreAt(mask: Uint8Array, w: number, h: number, ppm: number, guess: number): {
  x: number;
  r: number;
} | null {
  const reach = Math.round(0.42 * ppm);
  const from = Math.max(0, Math.round(guess) - reach);
  const to = Math.min(w - 1, Math.round(guess) + reach);
  const low = new Float64Array(w).fill(-1);
  let ground = -1;
  for (let x = from; x <= to; x++)
    for (let y = h - 1; y >= 0; y--)
      if (mask[y * w + x]) {
        low[x] = y + 1;
        if (Math.abs(x - guess) < 0.2 * ppm)
          ground = Math.max(ground, y + 1);
        break;
      }
  if (ground < 0)
    return null;
  const fit = (cx: number, r: number) => {
    // how far the outline's lower edge is from this wheel's, on average, px
    let s = 0;
    let n = 0;
    const half = r * 0.66;
    for (let x = Math.ceil(cx - half - 0.5); x <= cx + half - 0.5; x++) {
      const d = x + 0.5 - cx;
      n++;
      s += low[x] === undefined || low[x] < 0 ? 0.05 * ppm : Math.min(0.05 * ppm, Math.abs(ground - low[x] - (r - Math.sqrt(r * r - d * d))));
    }
    return s / n;
  };
  let best = { x: guess, r: 0.32 * ppm, e: Infinity };
  const search = (x0: number, x1: number, dx: number, r0: number, r1: number, dr: number) => {
    for (let x = x0; x <= x1 + 1e-9; x += dx)
      for (let r = r0; r <= r1 + 1e-9; r += dr) {
        const e = fit(x, r);
        if (e < best.e)
          best = { x, r, e };
      }
  };
  search(guess - 0.13 * ppm, guess + 0.13 * ppm, 0.01 * ppm, 0.26 * ppm, 0.4 * ppm, 0.01 * ppm);
  const b = best;
  search(b.x - 0.01 * ppm, b.x + 0.01 * ppm, 0.002 * ppm, b.r - 0.01 * ppm, b.r + 0.01 * ppm, 0.0025 * ppm);
  return { x: best.x, r: best.r };
}
