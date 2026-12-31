/**
 * A 3D file as plain triangles, each with a *swatch*: what it is made of. Usually that is the file's material; when one
 * material carries many colours (a car exported as a single piece, coloured corner by corner) each colour is its own.
 */
import type { BufferGeometry, Color, Material, Mesh, Object3D } from 'three';

export interface Swatch {
  name: string;
  /** sRGB, 0..1. */
  color: [number, number, number];
  opacity: number;
  textured: boolean;
}

/** `pos`: 9 numbers a triangle in the file's own axes; `sw`: its swatch; `mesh`, `tri`: where it came from. */
export interface Soup {
  pos: Float32Array;
  sw: Uint16Array;
  mesh: Uint16Array;
  tri: Uint32Array;
  swatches: Swatch[];
}
const srgb = (v: number) => (v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055);
type Looks = Material & {
  color?: Color;
  opacity: number;
  transparent: boolean;
  map?: unknown;
  transmission?: number;
};
const NEAR = 0.07; // colours closer than this are one swatch

export function soupOf(root: Object3D): {
  soup: Soup;
  meshes: Mesh[];
} {
  root.updateMatrixWorld(true);
  const meshes: Mesh[] = [];
  let n = 0;
  const count = (g: BufferGeometry) => Math.floor((g.index ? g.index.count : g.getAttribute('position')?.count ?? 0) / 3);
  root.traverse((o) => {
    const m = o as Mesh;
    if (m.isMesh && m.visible && m.geometry.getAttribute('position')) {
      meshes.push(m);
      n += count(m.geometry);
    }
  });
  const soup: Soup = { pos: new Float32Array(n * 9), sw: new Uint16Array(n), mesh: new Uint16Array(n), tri: new Uint32Array(n), swatches: [] };
  const ids = new Map<string, number>();
  const byColour = new Map<Material, number[]>();
  let t = 0;
  const swatch = (m: Looks, tint?: [number, number, number]): number => {
    const c = m.color ? ([srgb(m.color.r), srgb(m.color.g), srgb(m.color.b)] as [number, number, number]) : ([1, 1, 1] as [number, number, number]);
    const color = tint ? (c.map((v, i) => v * tint[i]) as [number, number, number]) : c;
    if (tint) {
      const have = byColour.get(m) ?? [];
      for (const i of have)
        if (soup.swatches[i].color.every((v, k) => Math.abs(v - color[k]) < NEAR))
          return i;
      if (have.length >= 40)
        return have[0];
      soup.swatches.push({ name: `${m.name || 'part'} ${have.length + 1}`, color, opacity: see(m), textured: false });
      have.push(soup.swatches.length - 1);
      byColour.set(m, have);
      return soup.swatches.length - 1;
    }
    const key = m.uuid;
    const at = ids.get(key);
    if (at !== undefined)
      return at;
    soup.swatches.push({ name: m.name || `part ${soup.swatches.length + 1}`, color, opacity: see(m), textured: !!m.map });
    ids.set(key, soup.swatches.length - 1);
    return soup.swatches.length - 1;
  };
  const see = (m: Looks) => Math.min(m.transparent ? m.opacity : 1, 1 - 0.8 * (m.transmission ?? 0));
  meshes.forEach((m, k) => {
    const g = m.geometry as BufferGeometry;
    const p = g.getAttribute('position');
    const ix = g.index;
    const e = m.matrixWorld.elements;
    const mats = (Array.isArray(m.material) ? m.material : [m.material]) as Looks[];
    const col = g.getAttribute('color');
    const N = count(g);
    const groups = Array.isArray(m.material) && g.groups.length ? g.groups : [{ start: 0, count: N * 3, materialIndex: 0 }];
    for (const q of groups) {
      const mat = mats[q.materialIndex ?? 0] ?? mats[0];
      const tinted = !!col && varied(col);
      const end = Math.min(N, Math.floor((q.start + q.count) / 3));
      const plain = tinted ? 0 : swatch(mat);
      for (let i = Math.floor(q.start / 3); i < end; i++) {
        const r = [0, 0, 0];
        for (let c = 0; c < 3; c++) {
          const v = ix ? ix.getX(i * 3 + c) : i * 3 + c;
          const x = p.getX(v);
          const y = p.getY(v);
          const z = p.getZ(v);
          const o = t * 9 + c * 3;
          soup.pos[o] = e[0] * x + e[4] * y + e[8] * z + e[12];
          soup.pos[o + 1] = e[1] * x + e[5] * y + e[9] * z + e[13];
          soup.pos[o + 2] = e[2] * x + e[6] * y + e[10] * z + e[14];
          if (tinted) {
            r[0] += col.getX(v) / 3;
            r[1] += col.getY(v) / 3;
            r[2] += col.getZ(v) / 3;
          }
        }
        soup.sw[t] = tinted ? swatch(mat, r.map(srgb) as [number, number, number]) : plain;
        soup.mesh[t] = k;
        soup.tri[t] = i;
        t++;
      }
    }
  });
  if (t < n) {
    soup.pos = soup.pos.slice(0, t * 9);
    soup.sw = soup.sw.slice(0, t);
    soup.mesh = soup.mesh.slice(0, t);
    soup.tri = soup.tri.slice(0, t);
  }
  return { soup, meshes };
}

/** Whether the corners' colours say anything (some files carry plain white ones). */
function varied(c: {
  count: number;
  getX(i: number): number;
  getY(i: number): number;
  getZ(i: number): number;
}): boolean {
  const s = Math.max(1, Math.floor(c.count / 400));
  for (let i = s; i < c.count; i += s)
    if (Math.abs(c.getX(i) - c.getX(0)) + Math.abs(c.getY(i) - c.getY(0)) + Math.abs(c.getZ(i) - c.getZ(0)) > 0.1)
      return true;
  return false;
}
