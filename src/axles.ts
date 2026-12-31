/** The box round a shape in a mask (1 = something there), or null when it is empty. */
export function bbox(m: Uint8Array, w: number, h: number): { x0: number; y0: number; x1: number; y1: number } | null {
  let x0 = w;
  let y0 = h;
  let x1 = -1;
  let y1 = -1;
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      if (!m[y * w + x]) continue;
      x0 = Math.min(x0, x);
      x1 = Math.max(x1, x);
      y0 = Math.min(y0, y);
      y1 = Math.max(y1, y);
    }
  return x1 < 0 ? null : { x0, y0, x1, y1 };
}

/**
 * The columns of a car's two axles in its outline seen from the side: the middles of the two stretches that reach the
 * ground. A column's bottom is where at least 2 % of the height is solid, so stray specks don't count.
 */
export function axles(m: Uint8Array, w: number, h: number): [number, number] | null {
  const b = bbox(m, w, h);
  if (!b) return null;
  const bottom = new Int32Array(w).fill(-1);
  const solid = Math.max(2, Math.round(0.02 * (b.y1 - b.y0)));
  for (let x = b.x0; x <= b.x1; x++) {
    let run = 0;
    for (let y = b.y1; y >= b.y0; y--) {
      run = m[y * w + x] ? run + 1 : 0;
      if (run >= solid) {
        bottom[x] = y + solid - 1;
        break;
      }
    }
  }
  const length = b.x1 - b.x0 + 1;
  const slack = Math.max(2, 0.03 * (b.y1 - b.y0));
  const wheel = (from: number, to: number): number | null => {
    let low = -1;
    for (let x = from; x <= to; x++) low = Math.max(low, bottom[x]);
    if (low < 0) return null;
    let best: [number, number] | null = null;
    let start = -1;
    for (let x = from; x <= to + 1; x++) {
      const on = x <= to && bottom[x] >= low - slack;
      if (on && start < 0) start = x;
      if (!on && start >= 0) {
        if (!best || x - 1 - start > best[1] - best[0]) best = [start, x - 1];
        start = -1;
      }
    }
    return best && (best[0] + best[1] + 1) / 2;
  };
  const front = wheel(b.x0, b.x0 + Math.floor(0.45 * length) - 1);
  const rear = wheel(b.x1 - Math.floor(0.45 * length) + 1, b.x1);
  return front !== null && rear !== null && rear - front >= 0.3 * length ? [front, rear] : null;
}
