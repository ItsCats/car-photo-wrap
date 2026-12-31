/**
 * Sorts a car's triangles into flat wrap panels: every painted triangle goes to a panel by where it is and which way it
 * faces; each panel is projected flat, so a place on its canvas is a real place on the car; windows become panels too. The
 * cut lines are found from the car's shape along its middle. Profile coordinates: x from the front bumper back, y up from
 * the ground, z to the car's left, metres.
 */
import type { Panel, PanelEdges, PanelId } from './panels';
import type { Soup } from './soup';
import { lookFrom, type Frame, type V3 } from './views';

export const LABELS = ['Wrap_SideL', 'Wrap_SideR', 'Wrap_Hood', 'Wrap_Roof', 'Wrap_Trunk', 'Wrap_Front', 'Wrap_Rear', 'Glass_SideL', 'Glass_SideR', 'Wrap_RearWin', 'Wrap_Windshield'] as const;

export type Label = (typeof LABELS)[number];
const [SL, SR, HOOD, ROOF, TRUNK, FRONT, REAR, GL, GR, RWIN, WIND] = LABELS.map((_, i) => i);
const W = 2.0; // the top views' and ends' width
const BANNER = 0.25;

export interface SplitInput {
  soup: Soup;
  frame: Frame;
  lengthM: number;
  paint: ReadonlySet<number>;
  glass: ReadonlySet<number>;
}

/** One triangle of the result: which source triangle, where its corners are (profile metres), its panel (-1: stays as it was) and panel coordinates. `bary`: a piece of a cut triangle (its corners as shares of the source's). */
export interface Split {
  src: Uint32Array;
  label: Int8Array;
  pos: Float32Array;
  uv: Float32Array;
  bary: Map<number, Float32Array>;
  panels: Panel[];
  lengthM: number;
  heightM: number;
  cuts: Cuts;
  /** m² of paint on each label. */
  area: Float64Array;
}

/** Where the car's parts begin and end along it. */
export interface Cuts {
  frontEnd: number;
  hoodEnd: number;
  wsStart: number;
  wsEnd: number;
  rwStart: number;
  rwEnd: number;
  trunkStart: number;
  rearStart: number;
  cowl: number;
  deck: number;
  belt: number;
}

/** All triangles in profile metres. */
export function profile(s: Soup, f: Frame, lengthM: number, paint: ReadonlySet<number>): {
  pos: Float32Array;
  h: number;
} {
  const n = s.pos.length / 3;
  const pos = new Float32Array(n * 3);
  let x0 = Infinity;
  let x1 = -Infinity;
  let y0 = Infinity;
  let z0 = Infinity;
  let z1 = -Infinity;
  for (let i = 0; i < n; i++) {
    const a = s.pos[i * 3];
    const b = s.pos[i * 3 + 1];
    const c = s.pos[i * 3 + 2];
    const x = f.back[0] * a + f.back[1] * b + f.back[2] * c;
    const y = f.up[0] * a + f.up[1] * b + f.up[2] * c;
    const z = f.left[0] * a + f.left[1] * b + f.left[2] * c;
    pos[i * 3] = x;
    pos[i * 3 + 1] = y;
    pos[i * 3 + 2] = z;
    if (x < x0)
      x0 = x;
    if (x > x1)
      x1 = x;
    if (y < y0)
      y0 = y;
    if (paint.has(s.sw[(i / 3) | 0])) {
      if (z < z0)
        z0 = z;
      if (z > z1)
        z1 = z;
    }
  }
  const k = lengthM / (x1 - x0 || 1);
  const zc = Number.isFinite(z0) ? (z0 + z1) / 2 : 0;
  const ys: number[] = [];
  for (let i = 0; i < n; i++) {
    pos[i * 3] = (pos[i * 3] - x0) * k;
    pos[i * 3 + 1] = (pos[i * 3 + 1] - y0) * k;
    pos[i * 3 + 2] = (pos[i * 3 + 2] - zc) * k;
  }
  // how tall it is at the middle of the roof (an antenna doesn't count)
  for (let i = 0; i < n; i += 3)
    if (Math.abs(pos[i * 3 + 2]) < 0.6 && pos[i * 3] > 0.3 * lengthM && pos[i * 3] < 0.75 * lengthM)
      ys.push(pos[i * 3 + 1]);
  ys.sort((a, b) => a - b);
  let h = 0;
  for (let i = 0; i < n; i++)
    if (Math.abs(pos[i * 3 + 2]) < 0.5 && Math.abs(pos[i * 3] - 0.5 * lengthM) < 0.12 * lengthM && pos[i * 3 + 1] > h)
      h = pos[i * 3 + 1];
  return { pos, h: h || ys[ys.length - 1] || 1.4 };
}

/** Follows the car's middle line from above and finds where glass and metal change. */
export function findCuts(pos: Float32Array, kind: (tri: number) => 0 | 1 | 2, L: number, H: number): Cuts {
  const v = lookFrom(pos, [[1, 0, 0], [0, 0, -1], [0, 1, 0]], Math.round(L * 100), (i) => kind(i) === 0 && false);
  const mid = Math.round(v.t1 / v.step);
  const top = new Float64Array(v.w);
  const what = new Uint8Array(v.w);
  for (let x = 0; x < v.w; x++) {
    const c = [0, 0, 0];
    const zs: number[] = [];
    for (let y = Math.max(0, mid - 14); y <= Math.min(v.h - 1, mid + 14); y++) {
      const i = v.id[y * v.w + x];
      if (i < 0)
        continue;
      c[kind(i)]++;
      zs.push(v.z[y * v.w + x]);
    }
    zs.sort((a, b) => a - b);
    top[x] = zs.length ? zs[zs.length >> 1] : 0;
    what[x] = c[2] >= c[1] && c[2] > 0 && c[2] > 0.4 * zs.length ? 2 : c[1] > 0 ? 1 : 0;
  }
  const at = (m: number) => Math.max(0, Math.min(v.w - 1, Math.round((m - v.s0) / v.step)));
  const metre = (i: number) => v.s0 + i * v.step;
  const high = (m: number) => top[at(m)];
  // the windshield begins at the first long stretch of glass above the belt; the rear window ends at the last one
  const glassy = (i: number) => {
    let n = 0;
    for (let k = 0; k < 14; k++)
      if (what[Math.min(v.w - 1, i + k)] === 2)
        n++;
    return n >= 11;
  };
  let a = -1;
  let b = -1;
  for (let i = at(0.12 * L); i < at(0.62 * L); i++)
    if (what[i] === 2 && top[i] > 0.5 * H && glassy(i)) {
      a = i;
      break;
    }
  for (let i = at(0.97 * L); i > at(0.45 * L); i--)
    if (what[i] === 2 && top[i] > 0.5 * H && glassy(i - 13)) {
      b = i;
      break;
    }
  // without glass to go by: where the middle line climbs to the roof, and comes down from it
  if (a < 0) {
    for (let i = at(0.15 * L); i < at(0.6 * L); i++)
      if (top[i] > 0.76 * H) {
        a = i;
        break;
      }
    if (a < 0)
      a = at(0.3 * L);
  }
  if (b < 0) {
    for (let i = at(0.96 * L); i > at(0.5 * L); i--)
      if (top[i] > 0.8 * H) {
        b = i;
        break;
      }
    if (b < 0)
      b = at(0.85 * L);
  }
  // both slope; the roof doesn't (a glass roof runs on from one to the other)
  const steep = (i: number) => Math.abs(top[Math.min(v.w - 1, i + 8)] - top[Math.max(0, i - 8)]) / (16 * v.step);
  let c = a;
  let d = b;
  while (c < at(0.75 * L) && (top[c] < 0.88 * H || steep(c) > 0.16) && what[c] !== 1)
    c++;
  while (d > c && (top[d] < 0.86 * H || steep(d) > 0.2) && what[d] !== 1)
    d--;
  const wsStart = metre(a);
  const wsEnd = metre(c);
  const rwStart = metre(d);
  const rwEnd = metre(b);
  const cowl = high(wsStart);
  const deck = high(rwEnd);
  return { frontEnd: 0.13 * L, hoodEnd: Math.min(wsStart + 0.42, wsEnd), wsStart, wsEnd, rwStart, rwEnd, trunkStart: Math.max(rwStart, rwEnd - 0.4), rearStart: 0.9 * L, cowl, deck, belt: Math.min(cowl, deck) - 0.06 };
}
const EDGES: Record<'sideL' | 'sideR' | 'top' | 'front' | 'rear', PanelEdges> = { sideL: { left: 'front', right: 'rear', top: 'up', bottom: 'down' }, sideR: { left: 'rear', right: 'front', top: 'up', bottom: 'down' }, top: { left: 'front', right: 'rear', top: 'right', bottom: 'left' }, front: { left: 'right', right: 'left', top: 'up', bottom: 'down' }, rear: { left: 'left', right: 'right', top: 'up', bottom: 'down' } };

export function splitCar(o: SplitInput): Split {
  const { soup: s, lengthM: L } = o;
  const n = s.sw.length;
  const { pos, h: H } = profile(s, o.frame, L, o.paint);
  const clear = s.swatches.map((w) => w.opacity < 0.05);
  const kind = (i: number): 0 | 1 | 2 => (o.paint.has(s.sw[i]) ? 1 : o.glass.has(s.sw[i]) ? 2 : 0);
  const cuts = findCuts(pos, (i) => (clear[s.sw[i]] ? 0 : kind(i)), L, H);
  const c = cuts;
  // ------------------------------------------------ which way each triangle faces, and where it is
  const nx = new Float32Array(n);
  const ny = new Float32Array(n);
  const nz = new Float32Array(n);
  const ar = new Float32Array(n);
  const mx = new Float32Array(n);
  const my = new Float32Array(n);
  const mz = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const p = i * 9;
    const a = [pos[p + 3] - pos[p], pos[p + 4] - pos[p + 1], pos[p + 5] - pos[p + 2]];
    const b = [pos[p + 6] - pos[p], pos[p + 7] - pos[p + 1], pos[p + 8] - pos[p + 2]];
    const u = a[1] * b[2] - a[2] * b[1];
    const v = a[2] * b[0] - a[0] * b[2];
    const w = a[0] * b[1] - a[1] * b[0];
    const l = Math.hypot(u, v, w) || 1e-12;
    ar[i] = l / 2;
    nx[i] = Math.abs(u / l);
    ny[i] = Math.abs(v / l);
    nz[i] = Math.abs(w / l);
    mx[i] = (pos[p] + pos[p + 3] + pos[p + 6]) / 3;
    my[i] = (pos[p + 1] + pos[p + 4] + pos[p + 7]) / 3;
    mz[i] = (pos[p + 2] + pos[p + 5] + pos[p + 8]) / 3;
  }
  const label = new Int8Array(n).fill(-1);
  for (let i = 0; i < n; i++) {
    if (kind(i) !== 1)
      continue;
    const x = mx[i];
    const y = my[i];
    const flat = ny[i];
    label[i] = x < c.frontEnd && nx[i] > 0.5 ? FRONT : x > c.rearStart && nx[i] > 0.5 ? REAR : flat > 0.55 && y > 0.84 * H && x > c.wsStart && x < Math.max(c.rwEnd, c.rwStart + 0.2) ? ROOF : flat > 0.5 && x < c.hoodEnd && y > 0.42 * H && y < c.cowl + 0.12 ? HOOD : flat > 0.5 && x > c.trunkStart && y > 0.5 * H ? TRUNK : mz[i] > 0 ? SL : SR;
  }
  // a glass roof counts as the roof when there is no painted one to speak of
  let painted = 0;
  let glassy = 0;
  const lowX = (i: number) => Math.min(pos[i * 9], pos[i * 9 + 3], pos[i * 9 + 6]);
  const highX = (i: number) => Math.max(pos[i * 9], pos[i * 9 + 3], pos[i * 9 + 6]);
  const roofGlass = (i: number) => kind(i) === 2 && !clear[s.sw[i]] && ny[i] > 0.85 && my[i] > 0.86 * H && highX(i) > c.wsEnd && lowX(i) < c.rwStart && Math.abs(mz[i]) < 0.75;
  for (let i = 0; i < n; i++) {
    if (label[i] === ROOF)
      painted += ar[i];
    else if (roofGlass(i))
      glassy += ar[i];
  }
  const over = painted < 0.6 && glassy > 0.35;
  if (over)
    for (let i = 0; i < n; i++)
      if (roofGlass(i))
        label[i] = ROOF;
  const { whole, at: corner, count } = partsOf(pos, label, ar);
  const facing = smooth(corner, count, nx, ny, nz, ar, label);
  // ------------------------------------------------ windows: the outermost pane only, above the belt
  const isGlass = (i: number) => kind(i) === 2 && label[i] < 0 && !clear[s.sw[i]] && my[i] > c.belt - (s.swatches[s.sw[i]].opacity < 0.9 ? 0.16 : 0.02) && mx[i] > c.wsStart - 0.15 && mx[i] < c.rwEnd + 0.15; // smaller than a spot: judged by its depth
  const outer = (dir: [V3, V3, V3]) => {
    const v = lookFrom(pos, dir, 1000, (i) => !isGlass(i));
    const shown = new Uint8Array(n);
    for (const i of v.id)
      if (i >= 0)
        shown[i] = 1;
    const on = (d: V3, i: number) => d[0] * mx[i] + d[1] * my[i] + d[2] * mz[i];
    return (i: number) => {
      if (shown[i])
        return true;
      if (ar[i] > (3 * v.step) ** 2)
        return false;
      const a = Math.floor((on(dir[0], i) - v.s0) / v.step);
      const b = Math.floor((v.t1 - on(dir[1], i)) / v.step);
      return a >= 0 && b >= 0 && a < v.w && b < v.h && v.z[b * v.w + a] - on(dir[2], i) < 0.003;
    };
  };
  const left = outer([[1, 0, 0], [0, 1, 0], [0, 0, 1]]);
  const right = outer([[-1, 0, 0], [0, 1, 0], [0, 0, -1]]);
  const above = outer([[1, 0, 0], [0, 0, -1], [0, 1, 0]]);
  for (let i = 0; i < n; i++) {
    if (!isGlass(i))
      continue;
    const side = nz[i] > 0.6 && Math.abs(mz[i]) > 0.35;
    if (side) {
      if (mz[i] > 0 ? left(i) : right(i))
        label[i] = mz[i] > 0 ? GL : GR;
    }
    else if (nx[i] > 0.12 && ny[i] > 0.3 && above(i)) {
      if (mx[i] < c.wsEnd + 0.12 && my[i] > c.cowl - 0.12)
        label[i] = WIND;
      else if (mx[i] > c.rwStart - 0.12 && my[i] > c.deck - 0.14)
        label[i] = RWIN;
    }
  }
  // ------------------------------------------------ panels: size, and where each corner is on its canvas
  const tops = (l: number[], lo: number, hi: number): [number, number] => {
    let a = Infinity;
    let b = -Infinity;
    for (let i = 0; i < n; i++)
      if (l.includes(label[i]))
        for (let k = 0; k < 9; k += 3) {
          const x = pos[i * 9 + k];
          if (x < a)
            a = x;
          if (x > b)
            b = x;
        }
    return Number.isFinite(a) ? [Math.max(0, Math.floor((a - 0.02) * 20) / 20), Math.min(L, Math.ceil((b + 0.02) * 20) / 20)] : [lo, hi];
  };
  let tall = 0;
  let ends = 0;
  for (let i = 0; i < n; i++)
    if (label[i] === SL || label[i] === SR || label[i] === GL || label[i] === GR || label[i] === FRONT || label[i] === REAR)
      for (let k = 1; k < 9; k += 3) {
        const y = pos[i * 9 + k];
        if (label[i] === FRONT || label[i] === REAR)
          ends = Math.max(ends, y);
        else
          tall = Math.max(tall, y);
      }
  const up5 = (v: number) => Math.ceil((v + 0.03) * 20) / 20;
  const sideH = up5(tall || H);
  const endH = up5(Math.max(ends, 0.8));
  const hood = tops([HOOD], 0, c.hoodEnd);
  const roof = tops([ROOF], c.wsEnd, c.rwStart);
  const trunk = tops([TRUNK], c.trunkStart, L);
  hood[0] = 0;
  // the two sloped windows lie flat on their own planes
  const plane = (l: number) => {
    let a = 0;
    let b = 0;
    let w = 0;
    for (let i = 0; i < n; i++)
      if (label[i] === l) {
        const p = i * 9;
        const e = [pos[p + 3] - pos[p], pos[p + 4] - pos[p + 1], pos[p + 5] - pos[p + 2]];
        const f = [pos[p + 6] - pos[p], pos[p + 7] - pos[p + 1], pos[p + 8] - pos[p + 2]];
        let X = e[1] * f[2] - e[2] * f[1];
        let Y = e[2] * f[0] - e[0] * f[2];
        if (Y < 0) {
          X = -X;
          Y = -Y;
        }
        a += X;
        b += Y;
        w++;
      }
    if (!w)
      return null;
    const q = Math.hypot(a, b) || 1;
    const ux = -b / q;
    const uy = a / q;
    const s2 = uy < 0 ? -1 : 1;
    return { x: ux * s2, y: uy * s2 };
  };
  const rw = plane(RWIN);
  const ws = plane(WIND);
  let r0 = Infinity;
  let rwH = 0;
  // the windshield's upper edge across the car, as far as the glass shows from the front (it often runs on under the roof): a smooth curve, the same left and right
  let e0 = 0;
  let e2 = 0;
  if (ws) {
    const q = Math.SQRT1_2;
    const v = lookFrom(pos, [[0, 0, 1], [q, q, 0], [-q, q, 0]], 700, (i) => clear[s.sw[i]]);
    const top = new Map<number, number>();
    for (let y = 0; y < v.h; y++)
      for (let x = 0; x < v.w; x++) {
        const i = v.id[y * v.w + x];
        if (i < 0 || (label[i] !== WIND && !(over && label[i] === ROOF && kind(i) === 2)))
          continue;
        const z = v.s0 + (x + 0.5) * v.step;
        const up = v.t1 - (y + 0.5) * v.step;
        const near = v.z[y * v.w + x];
        const X = (up - near) * q;
        if (X > c.wsEnd && label[i] !== WIND)
          continue;
        const Y = (up + near) * q;
        const t = X * ws.x + Y * ws.y;
        const b = Math.round(Math.abs(z) / 0.04);
        if (t > (top.get(b) ?? -Infinity))
          top.set(b, t);
      }
    let pts = [...top].map(([b, t]) => [(b * 0.04) ** 2, t]).sort((a, b) => a[0] - b[0]);
    pts = pts.slice(0, Math.max(3, Math.ceil(pts.length * 0.8)));
    for (let r = 0; r < 3 && pts.length > 2; r++) {
      const m = pts.length;
      const sx = pts.reduce((a, p) => a + p[0], 0) / m;
      const st = pts.reduce((a, p) => a + p[1], 0) / m;
      const d = pts.reduce((a, p) => a + (p[0] - sx) ** 2, 0);
      e2 = d > 1e-9 ? pts.reduce((a, p) => a + (p[0] - sx) * (p[1] - st), 0) / d : 0;
      e0 = st - e2 * sx;
      const miss = pts.map((p) => Math.abs(p[1] - e0 - e2 * p[0]));
      const lim = Math.max(0.01, 2.5 * [...miss].sort((a, b) => a - b)[m >> 1]);
      pts = pts.filter((_, i) => miss[i] <= lim);
    }
  }
  const deep = (x: number, y: number, z: number) => e0 + e2 * z * z - (x * ws!.x + y * ws!.y);
  // glTF: v runs down
  const spot = (l: number, x: number, y: number, z: number): [number, number] => {
    switch (l) {
      case SL:
      case GL: return [x / L, 1 - y / sideH];
      case SR:
      case GR: return [1 - x / L, 1 - y / sideH];
      case HOOD: return [(x - hood[0]) / (hood[1] - hood[0]), 0.5 + z / W];
      case ROOF: return [(x - roof[0]) / (roof[1] - roof[0]), 0.5 + z / W];
      case TRUNK: return [(x - trunk[0]) / (trunk[1] - trunk[0]), 0.5 + z / W];
      case FRONT: return [0.5 + z / W, 1 - y / endH];
      case REAR: return [0.5 - z / W, 1 - y / endH];
      case RWIN: return [0.5 - z / W, 1 - (x * rw!.x + y * rw!.y - r0 + 0.01) / rwH];
      default: return [0.5 + z / W, deep(x, y, z) / BANNER];
    }
  };
  // ------------------------------------------------ the result: triangles on a line between two panels are cut along it, so the line is clean
  const src: number[] = [];
  const lab: number[] = [];
  const P: number[] = [];
  const bary = new Map<number, Float32Array>();
  type Corner = {
    p: V3;
    b: V3;
    f: V3;
  };
  const halves = (poly: Corner[], g: (c: Corner) => number): [Corner[], Corner[]] => {
    if (!poly.length)
      return [[], []];
    const d = poly.map(g);
    if (d.every((v) => v >= 0))
      return [poly, []];
    if (d.every((v) => v < 0))
      return [[], poly];
    const a: Corner[] = [];
    const b: Corner[] = [];
    const mix = (u: V3, v: V3, t: number): V3 => [u[0] + (v[0] - u[0]) * t, u[1] + (v[1] - u[1]) * t, u[2] + (v[2] - u[2]) * t];
    poly.forEach((q, k) => {
      const r = poly[(k + 1) % poly.length];
      const e = d[k];
      const h = d[(k + 1) % poly.length];
      (e >= 0 ? a : b).push(q);
      if (e >= 0 !== h >= 0) {
        const t = e / (e - h);
        const m = { p: mix(q.p, r.p, t), b: mix(q.b, r.b, t), f: mix(q.f, r.f, t) };
        a.push(m);
        b.push(m);
      }
    });
    return [a.length > 2 ? a : [], b.length > 2 ? b : []];
  };
  const emit = (i: number, l: number, poly: Corner[], cut: boolean) => {
    for (let k = 1; k + 1 < poly.length; k++) {
      const t = [poly[0], poly[k], poly[k + 1]];
      if (cut)
        bary.set(src.length, Float32Array.from(t.flatMap((q) => q.b)));
      src.push(i);
      lab.push(l);
      for (const q of t)
        P.push(...q.p);
    }
  };
  // a panel = all of these at least zero; the first that holds takes the piece
  const RULES: [
    number,
    ((c: Corner) => number)[]
  ][] = [
    [FRONT, [(q) => c.frontEnd - q.p[0], (q) => q.f[0] - 0.5]], [REAR, [(q) => q.p[0] - c.rearStart, (q) => q.f[0] - 0.5]],
    [ROOF, [(q) => q.p[1] - 0.84 * H, (q) => q.f[1] - 0.55, (q) => q.p[0] - c.wsStart, (q) => Math.max(c.rwEnd, c.rwStart + 0.2) - q.p[0]]],
    [HOOD, [(q) => c.hoodEnd - q.p[0], (q) => q.p[1] - 0.42 * H, (q) => c.cowl + 0.12 - q.p[1], (q) => q.f[1] - 0.5]], [TRUNK, [(q) => q.p[0] - c.trunkStart, (q) => q.p[1] - 0.5 * H, (q) => q.f[1] - 0.5]],
    [FRONT, [(q) => c.frontEnd - q.p[0], (q) => 0.5 - q.f[2]]], [REAR, [(q) => q.p[0] - c.rearStart, (q) => 0.5 - q.f[2]]], // lips and ledges of the bumpers that face up or down
  ];
  const UNIT: V3[] = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
  for (let i = 0; i < n; i++) {
    const l = label[i];
    const poly: Corner[] = UNIT.map((b, k) => {
      const v = l >= 0 && l < GL ? corner[i * 3 + k] * 3 : -1;
      return { p: [pos[i * 9 + k * 3], pos[i * 9 + k * 3 + 1], pos[i * 9 + k * 3 + 2]], b, f: v >= 0 ? [facing[v], facing[v + 1], facing[v + 2]] : [0, 0, 0] };
    });
    if (l === WIND) {
      const [a, b] = halves(poly, (q) => BANNER - deep(...q.p));
      const cut = a.length > 0 && b.length > 0;
      emit(i, WIND, a, cut);
      emit(i, -1, b, cut);
      continue;
    }
    if (over && l === ROOF && kind(i) === 2) {
      const [on, front] = halves(poly, (q) => q.p[0] - c.wsEnd);
      const [roofed, behind] = halves(on, (q) => c.rwStart - q.p[0]);
      emit(i, ROOF, roofed, roofed !== poly);
      emit(i, rw ? RWIN : -1, behind, behind !== poly);
      if (ws) {
        const [a, b] = halves(front, (q) => BANNER - deep(...q.p));
        emit(i, WIND, a, true);
        emit(i, -1, b, true);
      }
      else
        emit(i, -1, front, true);
      continue;
    }
    if (l < 0 || l >= GL || whole[i]) {
      emit(i, l, poly, false);
      continue;
    }
    let rest: Corner[][] = [poly];
    for (const [panel, tests] of RULES) {
      const next: Corner[][] = [];
      for (const q of rest) {
        let inside = q;
        for (const g of tests) {
          const [a, b] = halves(inside, g);
          if (b.length)
            next.push(b);
          inside = a;
          if (!a.length)
            break;
        }
        if (inside.length)
          emit(i, panel, inside, inside !== poly);
      }
      rest = next;
      if (!rest.length)
        break;
    }
    for (const q of rest)
      emit(i, mz[i] > 0 ? SL : SR, q, q !== poly);
  }
  const N = src.length;
  const out = Float32Array.from(P);
  if (rw) {
    let r1 = -Infinity;
    for (let i = 0; i < N; i++)
      if (lab[i] === RWIN)
        for (let k = 0; k < 9; k += 3) {
          const t = out[i * 9 + k] * rw.x + out[i * 9 + k + 1] * rw.y;
          if (t < r0)
            r0 = t;
          if (t > r1)
            r1 = t;
        }
    rwH = Math.round((r1 - r0 + 0.02) * 1000) / 1000;
  }
  const uv = new Float32Array(N * 6);
  const area = new Float64Array(LABELS.length);
  for (let i = 0; i < N; i++) {
    const l = lab[i];
    if (l < 0)
      continue;
    for (let k = 0; k < 3; k++) {
      const [u, v] = spot(l, out[i * 9 + k * 3], out[i * 9 + k * 3 + 1], out[i * 9 + k * 3 + 2]);
      uv[i * 6 + k * 2] = u;
      uv[i * 6 + k * 2 + 1] = v;
    }
    const a = [out[i * 9 + 3] - out[i * 9], out[i * 9 + 4] - out[i * 9 + 1], out[i * 9 + 5] - out[i * 9 + 2]];
    const b = [out[i * 9 + 6] - out[i * 9], out[i * 9 + 7] - out[i * 9 + 1], out[i * 9 + 8] - out[i * 9 + 2]];
    area[l] += Math.hypot(a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]) / 2;
  }
  const def = (id: PanelId, l: number, widthM: number, heightM: number, edges: PanelEdges, more: Partial<Panel> = {}) => (area[l] > 0.02 ? [{ id, material: LABELS[l], widthM: Math.round(widthM * 1000) / 1000, heightM, edges, ...more }] : []);
  const line = (l: number, flip: boolean): [number, number][] => {
    const low = new Map<number, number>();
    for (let i = 0; i < n; i++)
      if (label[i] === l)
        for (let k = 0; k < 9; k += 3) {
          const x = pos[i * 9 + k];
          const b = Math.round(x / 0.1);
          const y = pos[i * 9 + k + 1];
          if (y < (low.get(b) ?? 9))
            low.set(b, y);
        }
    const pts = [...low].sort((a, b) => a[0] - b[0]).map(([b, y]): [number, number] => [Math.round((flip ? L - b * 0.1 : b * 0.1) * 1000) / 1000, Math.round(y * 1000) / 1000]);
    for (let again = true; again && pts.length > 2;) {
      again = false;
      for (let k = 1; k < pts.length - 1; k++)
        if (pts[k][1] > (pts[k - 1][1] + pts[k + 1][1]) / 2 + 0.03) {
          pts.splice(k, 1);
          again = true;
          break;
        }
    }
    return flip ? pts.reverse() : pts;
  };
  const side = (id: 'sideL' | 'sideR') => {
    const l = id === 'sideL';
    const g = l ? GL : GR;
    const wl = line(g, !l);
    return def(id, l ? SL : SR, L, sideH, EDGES[id], { mirrorOf: l ? 'sideR' : 'sideL', ...(area[g] > 0.05 ? { glassMaterial: LABELS[g] } : {}), ...(wl.length > 1 ? { windowLineM: wl } : {}) });
  };
  const panels = [...side('sideL'), ...side('sideR'), ...def('hood', HOOD, hood[1] - hood[0], W, EDGES.top), ...def('roof', ROOF, roof[1] - roof[0], W, EDGES.top), ...def('trunk', TRUNK, trunk[1] - trunk[0], W, EDGES.top), ...def('front', FRONT, W, endH, EDGES.front), ...def('rear', REAR, W, endH, EDGES.rear), ...def('rearWin', RWIN, W, rwH, EDGES.rear, { glass: true }), ...def('windshield', WIND, W, BANNER, EDGES.front, { glass: true })];
  return { src: Uint32Array.from(src), label: Int8Array.from(lab), pos: out, uv, bary, panels, lengthM: L, heightM: H, cuts, area };
}

/** Finds the painted parts that hang together. One that is nearly all one panel's (a bonnet, a door) goes there as a whole. */
function partsOf(pos: Float32Array, label: Int8Array, ar: Float32Array): {
  whole: Uint8Array;
  at: Int32Array;
  count: number;
} {
  const n = label.length;
  const key = new Map<string, number>();
  const at = new Int32Array(n * 3).fill(-1);
  const up: number[] = [];
  const whole = new Uint8Array(n);
  let m = 0;
  for (let i = 0; i < n; i++) {
    if (label[i] < 0)
      continue;
    for (let k = 0; k < 3; k++) {
      const o = i * 9 + k * 3;
      const s = `${Math.round(pos[o] * 2000)},${Math.round(pos[o + 1] * 2000)},${Math.round(pos[o + 2] * 2000)}`;
      let v = key.get(s);
      if (v === undefined) {
        key.set(s, (v = m++));
        up.push(v);
      }
      at[i * 3 + k] = v;
    }
  }
  const root = (a: number) => {
    while (up[a] !== a)
      a = up[a] = up[up[a]];
    return a;
  };
  for (let i = 0; i < n; i++)
    if (label[i] >= 0) {
      const a = root(at[i * 3]);
      up[root(at[i * 3 + 1])] = a;
      up[root(at[i * 3 + 2])] = a;
    }
  const parts = new Map<number, Float64Array>();
  for (let i = 0; i < n; i++)
    if (label[i] >= 0) {
      const r = root(at[i * 3]);
      let a = parts.get(r);
      if (!a)
        parts.set(r, (a = new Float64Array(7)));
      a[label[i]] += ar[i];
    }
  const one = new Map<number, number>();
  parts.forEach((a, r) => {
    const t = a.reduce((x, y) => x + y, 0);
    const b = a.indexOf(Math.max(...a));
    if (t > 4.5)
      return;
    const share = a[b] / t;
    if (b === HOOD || b === ROOF || b === TRUNK ? share > 0.68 : (b === SL || b === SR) && share > 0.84)
      one.set(r, b);
  });
  for (let i = 0; i < n; i++)
    if (label[i] >= 0) {
      const b = one.get(root(at[i * 3]));
      if (b !== undefined) {
        label[i] = b;
        whole[i] = 1;
      }
    }
  return { whole, at, count: m };
}

/** Which way the paint faces at every corner (how much along x, y and z, 0..1), evened out with its neighbours so a line drawn by it runs smoothly. */
function smooth(at: Int32Array, m: number, nx: Float32Array, ny: Float32Array, nz: Float32Array, ar: Float32Array, label: Int8Array): Float32Array {
  let v = new Float32Array(m * 3);
  let w = new Float32Array(m);
  const n = label.length;
  for (let i = 0; i < n; i++)
    if (label[i] >= 0)
      for (let k = 0; k < 3; k++) {
        const c = at[i * 3 + k];
        v[c * 3] += nx[i] * ar[i];
        v[c * 3 + 1] += ny[i] * ar[i];
        v[c * 3 + 2] += nz[i] * ar[i];
        w[c] += ar[i];
      }
  for (let c = 0; c < m; c++)
    for (let q = 0; q < 3; q++)
      v[c * 3 + q] /= w[c] || 1;
  for (let round = 0; round < 4; round++) {
    const u = new Float32Array(m * 3);
    w = new Float32Array(m);
    for (let i = 0; i < n; i++)
      if (label[i] >= 0) {
        const a = at[i * 3] * 3;
        const b = at[i * 3 + 1] * 3;
        const c = at[i * 3 + 2] * 3;
        for (let q = 0; q < 3; q++) {
          const t = (v[a + q] + v[b + q] + v[c + q]) / 3;
          u[a + q] += t;
          u[b + q] += t;
          u[c + q] += t;
        }
        w[a / 3]++;
        w[b / 3]++;
        w[c / 3]++;
      }
    for (let c = 0; c < m; c++)
      for (let q = 0; q < 3; q++)
        u[c * 3 + q] = (u[c * 3 + q] / (w[c] || 1) + v[c * 3 + q]) / 2;
    v = u;
  }
  for (let c = 0; c < m; c++) {
    const l = Math.hypot(v[c * 3], v[c * 3 + 1], v[c * 3 + 2]) || 1;
    for (let q = 0; q < 3; q++)
      v[c * 3 + q] /= l;
  }
  return v; // averaging shortens them: back to full length, or edges would face nowhere
}
