/**
 * First ideas about a car from any file: which way it faces, what is painted, what is glass, how long it is. The
 * person sees them on the car and corrects what is wrong.
 */
import type { Soup } from './soup';
import { frameOf, lookFrom, sight, type Frame, type Side, type V3 } from './views';
const AXES: V3[] = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
const SIDES: Side[] = ['left', 'right', 'top', 'front', 'rear'];
const neg = (v: V3): V3 => [-v[0], -v[1], -v[2]];
const dot = (a: V3, b: ArrayLike<number>, o = 0) => a[0] * b[o] + a[1] * b[o + 1] + a[2] * b[o + 2];

/** Leaves out floors, backdrops and shadow cards: a few big flat triangles as large as the car. */
export function withoutFloor(s: Soup): Soup {
  const per = new Map<number, {
    n: number;
    lo: number[];
    hi: number[];
  }>();
  for (let i = 0; i < s.mesh.length; i++) {
    const k = s.mesh[i];
    let b = per.get(k);
    if (!b)
      per.set(k, (b = { n: 0, lo: [1e9, 1e9, 1e9], hi: [-1e9, -1e9, -1e9] }));
    b.n++;
    for (let c = 0; c < 9; c++) {
      const v = s.pos[i * 9 + c];
      const a = c % 3;
      if (v < b.lo[a])
        b.lo[a] = v;
      if (v > b.hi[a])
        b.hi[a] = v;
    }
  }
  const size = (b: {
    lo: number[];
    hi: number[];
  }) => b.hi.map((v, i) => v - b.lo[i]);
  const flat = new Set<number>();
  const boxes = [...per.entries()];
  for (const [k, b] of boxes) {
    const d = size(b).sort((x, y) => y - x);
    if (b.n > 400 || d[2] > 0.01 * d[0])
      continue;
    const rest = { lo: [1e9, 1e9, 1e9], hi: [-1e9, -1e9, -1e9] };
    for (const [j, q] of boxes)
      if (j !== k && !(q.n <= 400 && size(q).sort((x, y) => y - x)[2] <= 0.01 * d[0]))
        for (let a = 0; a < 3; a++) {
          rest.lo[a] = Math.min(rest.lo[a], q.lo[a]);
          rest.hi[a] = Math.max(rest.hi[a], q.hi[a]);
        }
    const r = size(rest).sort((x, y) => y - x);
    if (r[0] > 0 && d[0] * d[1] > 0.6 * r[0] * r[1])
      flat.add(k);
  }
  if (!flat.size)
    return s;
  const keep: number[] = [];
  for (let i = 0; i < s.mesh.length; i++)
    if (!flat.has(s.mesh[i]))
      keep.push(i);
  const pos = new Float32Array(keep.length * 9);
  keep.forEach((i, j) => pos.set(s.pos.subarray(i * 9, i * 9 + 9), j * 9));
  return { pos, sw: Uint16Array.from(keep, (i) => s.sw[i]), mesh: Uint16Array.from(keep, (i) => s.mesh[i]), tri: Uint32Array.from(keep, (i) => s.tri[i]), swatches: s.swatches };
}

/** Shares of the surface along an axis (its lowest to highest), and how long a stretch of another axis each share covers. */
function slices(s: Soup, a: V3, b: V3, n = 24): {
  area: Float64Array;
  span: Float64Array;
} {
  let lo = Infinity;
  let hi = -Infinity;
  for (let i = 0; i < s.pos.length; i += 3) {
    const v = dot(a, s.pos, i);
    if (v < lo)
      lo = v;
    if (v > hi)
      hi = v;
  }
  const area = new Float64Array(n);
  const from = new Float64Array(n).fill(Infinity);
  const to = new Float64Array(n).fill(-Infinity);
  const k = n / (hi - lo || 1);
  for (let i = 0; i < s.pos.length; i += 9) {
    const p = s.pos;
    const u = [p[i + 3] - p[i], p[i + 4] - p[i + 1], p[i + 5] - p[i + 2]];
    const v = [p[i + 6] - p[i], p[i + 7] - p[i + 1], p[i + 8] - p[i + 2]];
    const A = Math.hypot(u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]) / 2;
    const m = (dot(a, p, i) + dot(a, p, i + 3) + dot(a, p, i + 6)) / 3;
    const q = Math.min(n - 1, Math.max(0, Math.floor((m - lo) * k)));
    area[q] += A;
    for (let c = 0; c < 9; c += 3) {
      const w = dot(b, p, i + c);
      if (w < from[q])
        from[q] = w;
      if (w > to[q])
        to[q] = w;
    }
  }
  return { area, span: to.map((v, i) => (v > from[i] ? v - from[i] : 0)) };
}

/** Which way the car stands and faces. */
export function guessFrame(s: Soup): Frame {
  const ext = AXES.map((a) => {
    let lo = Infinity;
    let hi = -Infinity;
    for (let i = 0; i < s.pos.length; i += 3) {
      const v = dot(a, s.pos, i);
      if (v < lo)
        lo = v;
      if (v > hi)
        hi = v;
    }
    return hi - lo;
  });
  const order = [0, 1, 2].sort((a, b) => ext[b] - ext[a]);
  const long = AXES[order[0]];
  // across, a car is the same both ways; up and down it isn't. Files mostly have y up
  const lop = (a: V3) => {
    const { area } = slices(s, a, long);
    const t = area.reduce((x, y) => x + y, 0);
    let d = 0;
    for (let i = 0; i < 12; i++)
      d += Math.abs(area[i] - area[23 - i]);
    return d / t;
  };
  const [p, q] = [order[1], order[2]];
  const score = (i: number) => lop(AXES[i]) + (i === 1 ? 0.08 : 0) + (ext[i] < 0.9 * ext[p] + 1e-9 ? 0.15 : 0);
  const tall = score(p) > score(q) ? p : q;
  let up = AXES[tall];
  // the roof is much shorter than what is near the ground
  const { span } = slices(s, up, long);
  const mean = (from: number, to: number) => span.slice(from, to).reduce((x, y) => x + y, 0) / (to - from);
  if (mean(0, 3) < mean(21, 24))
    up = neg(up);
  // the cabin sits nearer the tail (a bonnet is longer than a boot), and what is red at one end are tail lamps
  let lo = Infinity;
  let hi = -Infinity;
  let ul = Infinity;
  let uh = -Infinity;
  for (let i = 0; i < s.pos.length; i += 3) {
    const v = dot(long, s.pos, i);
    const u = dot(up, s.pos, i);
    if (v < lo)
      lo = v;
    if (v > hi)
      hi = v;
    if (u < ul)
      ul = u;
    if (u > uh)
      uh = u;
  }
  let m = 0;
  let n = 0;
  for (let i = 0; i < s.pos.length; i += 9) {
    const u = (dot(up, s.pos, i) - ul) / (uh - ul);
    if (u > 0.82) {
      m += dot(long, s.pos, i);
      n++;
    }
  }
  let tail = n ? (m / n - (lo + hi) / 2) / (hi - lo) : 0;
  const red = (k: number) => {
    const [r, g, b] = s.swatches[k].color;
    return r > 0.3 && g < 0.45 * r && b < 0.45 * r;
  };
  const f = frameOf(long, up);
  const ends = (['front', 'rear'] as Side[]).map((side) => {
    const v = lookFrom(s.pos, sight(f, side), 160);
    let a = 0;
    let all = 0;
    for (const i of v.id)
      if (i >= 0) {
        all++;
        if (red(s.sw[i]))
          a++;
      }
    return a / Math.max(1, all);
  });
  if (Math.max(...ends) < 0.25)
    tail += 3 * (ends[1] - ends[0]); // more than that is red paint
  return frameOf(tail >= 0 ? long : neg(long), up);
}
const NOT_PAINT = /glass|window|windshield|wind\d|tire|tyre|wheel|rim|chrome|rubber|interior|seat|light|lamp|lens|plastic|black|trim|mirror|brake|caliper|disc|grill|badge|logo|plate|carbon/i;
const PAINT = /paint|body|carros|karos|cuerpo|shell|exterior|lack|ボディ|塗装/i;
const GLASS = /glass|window|windshield|windscreen|wind\d|scheibe|vidrio|cristal|ガラス/i;
const LAMP = /light|lamp|lens|red|orange|signal/i;

export interface Seen {
  /** Spots showing each swatch, over the five sides. */
  spots: Float64Array;
  /** The same for the part where the windows are, and for the sides at door height. */
  up: Float64Array;
  door: Float64Array;
  total: number;
}

/** What shows from outside, and how much of it. */
export function seen(s: Soup, f: Frame, size = 320): Seen {
  const n = s.swatches.length;
  const spots = new Float64Array(n);
  const up = new Float64Array(n);
  const door = new Float64Array(n);
  let total = 0;
  for (const side of SIDES) {
    const v = lookFrom(s.pos, sight(f, side), size, (i) => s.swatches[s.sw[i]].opacity < 0.05);
    for (let y = 0; y < v.h; y++)
      for (let x = 0; x < v.w; x++) {
        const i = v.id[y * v.w + x];
        if (i < 0)
          continue;
        spots[s.sw[i]]++;
        total++;
        if (side !== 'top' && y < 0.4 * v.h && y > 0.06 * v.h)
          up[s.sw[i]]++;
        if ((side === 'left' || side === 'right') && y > 0.46 * v.h && y < 0.72 * v.h && x > 0.12 * v.w && x < 0.88 * v.w)
          door[s.sw[i]]++;
      }
  }
  return { spots, up, door, total };
}

/** Swatches that look like the car's paint, the surest first; and its windows. */
export function guessParts(s: Soup, see: Seen): {
  paint: number[];
  glass: number[];
} {
  const solid = (i: number) => s.swatches[i].opacity >= 0.9;
  const score = s.swatches.map((w, i) => (solid(i) ? (see.door[i] * 3 + see.spots[i] * 0.3) * (PAINT.test(w.name) ? 2.2 : 1) * (NOT_PAINT.test(w.name) ? 0.3 : 1) : 0));
  const top = score.indexOf(Math.max(...score));
  const c = s.swatches[top]?.color;
  const paint = top < 0 || !score[top] ? [] : [top, ...s.swatches.map((_, i) => i).filter((i) => i !== top && solid(i) && see.spots[i] > 0.004 * see.total && !NOT_PAINT.test(s.swatches[i].name) && !s.swatches[i].textured && s.swatches[i].color.every((v, k) => Math.abs(v - c[k]) < 0.06) && (PAINT.test(s.swatches[i].name) || see.spots[i] > 0.02 * see.total))];
  let glass = s.swatches.map((_, i) => i).filter((i) => !paint.includes(i) && see.up[i] > 0.002 * see.total && !LAMP.test(s.swatches[i].name) && (GLASS.test(s.swatches[i].name) || (s.swatches[i].opacity < 0.9 && s.swatches[i].opacity >= 0.05)));
  // no see-through part: whatever fills the windows
  if (glass.reduce((a, i) => a + see.up[i], 0) < 0.02 * see.total) {
    const i = see.up.reduce((b, v, k) => (!paint.includes(k) && v > (see.up[b] ?? 0) ? k : b), -1);
    if (i >= 0 && !paint.includes(i))
      glass = [...new Set([...glass, i])];
  }
  return { paint, glass };
}

/** The car's length in metres if the file seems to be in some sensible unit, else null. */
export function guessLength(extent: number): number | null {
  for (const k of [1, 0.01, 0.001, 0.0254, 0.1]) {
    const m = extent * k;
    if (m > 2.6 && m < 6.2)
      return Math.round(m * 1000) / 1000;
  }
  return null;
}
