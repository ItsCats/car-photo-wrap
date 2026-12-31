/** The triangles looked at straight from one side: which one is in front at every spot. Plain sums, no graphics card. */
export type V3 = [number, number, number];

/** The car's own directions in the file's axes: towards its tail, up, and to its left. */
export interface Frame {
  back: V3;
  up: V3;
  left: V3;
}

export const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

export const frameOf = (back: V3, up: V3): Frame => ({ back, up, left: cross(back, up) });

export type Side = 'left' | 'right' | 'top' | 'front' | 'rear';

export interface View {
  w: number;
  h: number;
  /** Triangle number at each spot, -1 for none. */
  id: Int32Array;
  /** How far towards the viewer it is. */
  z: Float32Array;
  s0: number;
  t1: number;
  step: number;
}

/** Where each side is seen from: across the picture, up the picture, towards the viewer. */
export const sight = (f: Frame, side: Side): [V3, V3, V3] => {
  const n = (v: V3): V3 => [-v[0], -v[1], -v[2]];
  return side === 'left' ? [f.back, f.up, f.left] : side === 'right' ? [n(f.back), f.up, n(f.left)] : side === 'top' ? [f.back, n(f.left), f.up] : side === 'front' ? [f.left, f.up, n(f.back)] : [n(f.left), f.up, f.back];
};

/** `skip`: triangles that don't hide anything (glass, when looking for what is painted). `size`: spots along the longer side. */
export function lookFrom(pos: Float32Array, [S, T, Z]: [V3, V3, V3], size: number, skip?: (tri: number) => boolean): View {
  const n = pos.length / 9;
  const p = new Float32Array(n * 9);
  let s0 = Infinity;
  let s1 = -Infinity;
  let t0 = Infinity;
  let t1 = -Infinity;
  for (let i = 0; i < n * 3; i++) {
    const x = pos[i * 3];
    const y = pos[i * 3 + 1];
    const z = pos[i * 3 + 2];
    const s = S[0] * x + S[1] * y + S[2] * z;
    const t = T[0] * x + T[1] * y + T[2] * z;
    p[i * 3] = s;
    p[i * 3 + 1] = t;
    p[i * 3 + 2] = Z[0] * x + Z[1] * y + Z[2] * z;
    if (s < s0)
      s0 = s;
    if (s > s1)
      s1 = s;
    if (t < t0)
      t0 = t;
    if (t > t1)
      t1 = t;
  }
  const step = Math.max(s1 - s0, t1 - t0) / size || 1;
  const w = Math.max(1, Math.ceil((s1 - s0) / step));
  const h = Math.max(1, Math.ceil((t1 - t0) / step));
  const id = new Int32Array(w * h).fill(-1);
  const z = new Float32Array(w * h).fill(-Infinity);
  for (let k = 0; k < n; k++) {
    if (skip?.(k))
      continue;
    const o = k * 9;
    const ax = (p[o] - s0) / step;
    const ay = (t1 - p[o + 1]) / step;
    const bx = (p[o + 3] - s0) / step;
    const by = (t1 - p[o + 4]) / step;
    const cx = (p[o + 6] - s0) / step;
    const cy = (t1 - p[o + 7]) / step;
    const d = (bx - ax) * (cy - ay) - (cx - ax) * (by - ay);
    if (Math.abs(d) < 1e-9)
      continue;
    const x0 = Math.max(0, Math.ceil(Math.min(ax, bx, cx) - 0.5));
    const x1 = Math.min(w - 1, Math.floor(Math.max(ax, bx, cx) - 0.5));
    const y0 = Math.max(0, Math.ceil(Math.min(ay, by, cy) - 0.5));
    const y1 = Math.min(h - 1, Math.floor(Math.max(ay, by, cy) - 0.5));
    for (let y = y0; y <= y1; y++)
      for (let x = x0; x <= x1; x++) {
        const X = x + 0.5;
        const Y = y + 0.5;
        const u = ((X - ax) * (cy - ay) - (cx - ax) * (Y - ay)) / d;
        const v = ((bx - ax) * (Y - ay) - (X - ax) * (by - ay)) / d;
        if (u < -1e-6 || v < -1e-6 || u + v > 1 + 1e-6)
          continue;
        const q = p[o + 2] + u * (p[o + 5] - p[o + 2]) + v * (p[o + 8] - p[o + 2]);
        const i = y * w + x;
        if (q > z[i]) {
          z[i] = q;
          id[i] = k;
        }
      }
  }
  return { w, h, id, z, s0, t1, step };
}
