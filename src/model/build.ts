/** Builds the new model: the car turned and scaled to the car frame (see car.ts), every wrap panel a piece of its own, everything else as it came. */
import * as THREE from 'three';
import type { Soup } from './soup';
import { LABELS, type Split } from './split';
import { lookFrom, type Frame, type V3 } from './views';
const BUDGET = 420000; // triangles a phone still turns smoothly

/** Source meshes that show from no side (engines, seats under a solid roof): left out of heavy models. */
function hidden(soup: Soup, count: number): Set<number> {
  const shown = new Uint8Array(count);
  const dirs: V3[] = [];
  for (const a of [0, 45, 90, 135, 180, 225, 270, 315])
    for (const e of [4, 32]) {
      const A = (a * Math.PI) / 180;
      const E = (e * Math.PI) / 180;
      dirs.push([Math.cos(A) * Math.cos(E), Math.sin(E), Math.sin(A) * Math.cos(E)]);
    }
  dirs.push([0, 1, 0]);
  for (const z of dirs) {
    const t0: V3 = Math.abs(z[1]) > 0.9 ? [0, 0, -1] : [0, 1, 0];
    const d = t0[0] * z[0] + t0[1] * z[1] + t0[2] * z[2];
    const t1 = t0.map((v, i) => v - d * z[i]);
    const l = Math.hypot(...t1);
    const t = t1.map((v) => v / l) as V3;
    const s: V3 = [t[1] * z[2] - t[2] * z[1], t[2] * z[0] - t[0] * z[2], t[0] * z[1] - t[1] * z[0]];
    const v = lookFrom(soup.pos, [s, t, z], 420, (i) => soup.swatches[soup.sw[i]].opacity < 0.9);
    for (const i of v.id)
      if (i >= 0)
        shown[soup.mesh[i]] = 1;
  }
  for (let i = 0; i < soup.mesh.length; i++)
    if (soup.swatches[soup.sw[i]].opacity < 0.9)
      shown[soup.mesh[i]] = 1;
  const out = new Set<number>();
  for (let k = 0; k < count; k++)
    if (!shown[k])
      out.add(k);
  return out;
}

export async function buildModel(soup: Soup, meshes: THREE.Mesh[], split: Split, frame: Frame, progress: (p: number) => void = () => undefined): Promise<THREE.Group> {
  const group = new THREE.Group();
  const L = split.lengthM;
  const N = split.src.length;
  const axes = [frame.back, frame.up, frame.left];
  const heavy = N > BUDGET;
  const gone = heavy ? hidden(soup, meshes.length) : new Set<number>();
  group.name = 'car';
  // one piece for each panel, and for each source mesh and material of the rest
  const pieces = new Map<string, number[]>();
  for (let i = 0; i < N; i++) {
    const t = split.src[i];
    const l = split.label[i];
    if (l < 0 && (gone.has(soup.mesh[t]) || soup.swatches[soup.sw[t]].opacity < 0.05))
      continue;
    const k = l >= 0 ? `W${l}` : `${soup.mesh[t]}:${soup.sw[t]}`;
    const a = pieces.get(k);
    if (a)
      a.push(i);
    else
      pieces.set(k, [i]);
  }
  const rest = [...pieces.entries()].filter(([k]) => !k.startsWith('W')).reduce((a, [, l]) => a + l.length, 0);
  const wraps = [...pieces.entries()].filter(([k]) => k.startsWith('W')).reduce((a, [, l]) => a + l.length, 0);
  const ratio = heavy ? Math.max(0.05, Math.min(1, (BUDGET - Math.min(wraps, BUDGET * 0.6)) / Math.max(1, rest))) : 1;
  const wrapRatio = wraps > BUDGET * 0.6 ? (BUDGET * 0.6) / wraps : 1;
  const simplifier = ratio < 0.95 || wrapRatio < 0.95 ? (await import('three/examples/jsm/libs/meshopt_simplifier.module.js' as string)).MeshoptSimplifier : null;
  await simplifier?.ready;
  const normals = meshes.map((m) => new THREE.Matrix3().getNormalMatrix(m.matrixWorld));
  const v = new THREE.Vector3();
  const tints = new Map<number, THREE.Material>();
  let done = 0;
  for (const [key, list] of pieces) {
    const wrap = key.startsWith('W') ? Number(key.slice(1)) : -1;
    const n = list.length;
    const pos = new Float32Array(n * 9);
    const nor = new Float32Array(n * 9);
    const uv = new Float32Array(n * 6);
    let textured = false;
    list.forEach((i, j) => {
      const t = split.src[i];
      const m = meshes[soup.mesh[t]];
      const g = m.geometry as THREE.BufferGeometry;
      if (!g.getAttribute('normal'))
        g.computeVertexNormals();
      const ix = g.index;
      const gn = g.getAttribute('normal');
      const gu = g.getAttribute('uv');
      const b = split.bary.get(i);
      const src = [0, 1, 2].map((c) => (ix ? ix.getX(soup.tri[t] * 3 + c) : soup.tri[t] * 3 + c));
      const M = normals[soup.mesh[t]];
      textured ||= !!gu;
      for (let c = 0; c < 3; c++) {
        const o = j * 9 + c * 3;
        const p = i * 9 + c * 3;
        pos[o] = split.pos[p] - L / 2;
        pos[o + 1] = split.pos[p + 1];
        pos[o + 2] = split.pos[p + 2];
        const w = b ? [b[c * 3], b[c * 3 + 1], b[c * 3 + 2]] : c === 0 ? [1, 0, 0] : c === 1 ? [0, 1, 0] : [0, 0, 1];
        v.set(0, 0, 0);
        let U = 0;
        let V = 0;
        for (let q = 0; q < 3; q++) {
          v.x += gn.getX(src[q]) * w[q];
          v.y += gn.getY(src[q]) * w[q];
          v.z += gn.getZ(src[q]) * w[q];
          if (gu) {
            U += gu.getX(src[q]) * w[q];
            V += gu.getY(src[q]) * w[q];
          }
        }
        v.applyMatrix3(M).normalize();
        axes.forEach((a, q) => {
          nor[o + q] = a[0] * v.x + a[1] * v.y + a[2] * v.z;
        });
        if (wrap >= 0) {
          uv[j * 6 + c * 2] = split.uv[i * 6 + c * 2];
          uv[j * 6 + c * 2 + 1] = split.uv[i * 6 + c * 2 + 1];
        }
        else {
          uv[j * 6 + c * 2] = U;
          uv[j * 6 + c * 2 + 1] = V;
        }
      }
      const o = j * 9;
      const e = [pos[o + 3] - pos[o], pos[o + 4] - pos[o + 1], pos[o + 5] - pos[o + 2]];
      const f = [pos[o + 6] - pos[o], pos[o + 7] - pos[o + 1], pos[o + 8] - pos[o + 2]];
      const s = (q: number) => nor[o + q] + nor[o + 3 + q] + nor[o + 6 + q];
      if ((e[1] * f[2] - e[2] * f[1]) * s(0) + (e[2] * f[0] - e[0] * f[2]) * s(1) + (e[0] * f[1] - e[1] * f[0]) * s(2) < 0) {
        for (const a of [pos, nor])
          for (let q = 0; q < 3; q++) {
            const h = a[o + 3 + q];
            a[o + 3 + q] = a[o + 6 + q];
            a[o + 6 + q] = h;
          }
        for (let q = 0; q < 2; q++) {
          const h = uv[j * 6 + 2 + q];
          uv[j * 6 + 2 + q] = uv[j * 6 + 4 + q];
          uv[j * 6 + 4 + q] = h;
        }
      } // a mirrored part came in inside out
    });
    let g = welded(pos, nor, wrap >= 0 || textured ? uv : null);
    const want = wrap >= 0 ? wrapRatio : ratio;
    if (simplifier && want < 0.95 && n > 600) {
      const index = Uint32Array.from(g.index!.array);
      const [less] = simplifier.simplify(index, g.getAttribute('position').array as Float32Array, 3, Math.max(3, Math.floor((index.length * want) / 3) * 3), wrap >= 0 ? 0.002 : 0.02, []);
      g.setIndex(new THREE.BufferAttribute(less, 1));
      g = trimmed(g);
    }
    const t = split.src[list[0]];
    const from = meshes[soup.mesh[t]].material;
    const sw = soup.sw[t];
    let mat: THREE.Material;
    if (wrap >= 0) {
      const glass = wrap >= 7;
      mat = new THREE.MeshPhysicalMaterial(glass ? { color: '#14171a', roughness: 0.05, transparent: true, opacity: Math.max(0.35, Math.min(0.9, soup.swatches[sw].opacity)) } : { color: '#ecebe8', roughness: 0.25, clearcoat: 1 });
      mat.name = LABELS[wrap];
    }
    else {
      mat = tints.get(sw)!;
      if (!mat) {
        const list0 = Array.isArray(from) ? from : [from];
        const base = list0.find((q) => q.name === soup.swatches[sw].name) ?? list0[0];
        mat = plain(base);
        const c = soup.swatches[sw].color;
        const p = mat as THREE.MeshStandardMaterial;
        p.vertexColors = false;
        if (p.color)
          p.color.setRGB(c[0], c[1], c[2], THREE.SRGBColorSpace);
        mat.name = `Car_${sw}`;
        mat.side = THREE.DoubleSide;
        tints.set(sw, mat);
      }
    }
    const mesh = new THREE.Mesh(g, mat);
    mesh.name = mat.name;
    group.add(mesh);
    progress(++done / pieces.size);
    if (done % 12 === 0)
      await new Promise((r) => setTimeout(r, 0));
  }
  return group;
}

/** The material as glTF knows it (files from other programs carry older kinds). */
function plain(m: THREE.Material): THREE.Material {
  if ((m as THREE.MeshStandardMaterial).isMeshStandardMaterial) {
    const c = m.clone() as THREE.MeshPhysicalMaterial;
    if (c.transmission) {
      c.transmission = 0;
      c.transparent = true;
      c.opacity = Math.min(c.opacity, 0.35);
    }
    return c;
  }
  const o = m as THREE.MeshPhongMaterial;
  return new THREE.MeshStandardMaterial({ color: o.color?.clone() ?? new THREE.Color(1, 1, 1), map: o.map ?? null, normalMap: o.normalMap ?? null, opacity: o.opacity, transparent: o.transparent, alphaTest: o.alphaTest, roughness: 0.55, metalness: 0 });
}

/** Corners that are the same become one, so the file is small and shading is smooth. */
function welded(pos: Float32Array, nor: Float32Array, uv: Float32Array | null): THREE.BufferGeometry {
  const n = pos.length / 3;
  const ids = new Map<string, number>();
  const index = new Uint32Array(n);
  const P: number[] = [];
  const N: number[] = [];
  const U: number[] = [];
  for (let i = 0; i < n; i++) {
    const k = `${Math.round(pos[i * 3] * 1e5)},${Math.round(pos[i * 3 + 1] * 1e5)},${Math.round(pos[i * 3 + 2] * 1e5)},${Math.round(nor[i * 3] * 50)},${Math.round(nor[i * 3 + 1] * 50)},${Math.round(nor[i * 3 + 2] * 50)}${uv ? `,${Math.round(uv[i * 2] * 2e4)},${Math.round(uv[i * 2 + 1] * 2e4)}` : ''}`;
    let j = ids.get(k);
    if (j === undefined) {
      j = P.length / 3;
      ids.set(k, j);
      P.push(pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2]);
      N.push(nor[i * 3], nor[i * 3 + 1], nor[i * 3 + 2]);
      if (uv)
        U.push(uv[i * 2], uv[i * 2 + 1]);
    }
    index[i] = j;
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(P, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(N, 3));
  if (uv)
    g.setAttribute('uv', new THREE.Float32BufferAttribute(U, 2));
  let k = 0;
  for (let i = 0; i < n; i += 3)
    if (index[i] !== index[i + 1] && index[i + 1] !== index[i + 2] && index[i] !== index[i + 2]) {
      index[k++] = index[i];
      index[k++] = index[i + 1];
      index[k++] = index[i + 2];
    }
  g.setIndex(new THREE.BufferAttribute(index.slice(0, k), 1));
  return g; // slivers left by cutting go
}

/** Drops corners no triangle uses any more. */
function trimmed(g: THREE.BufferGeometry): THREE.BufferGeometry {
  const ix = g.index!.array;
  const map = new Map<number, number>();
  const index = new Uint32Array(ix.length);
  for (let i = 0; i < ix.length; i++) {
    let j = map.get(ix[i]);
    if (j === undefined) {
      j = map.size;
      map.set(ix[i], j);
    }
    index[i] = j;
  }
  const out = new THREE.BufferGeometry();
  for (const [k, a] of Object.entries(g.attributes)) {
    const s = a.itemSize;
    const d = new Float32Array(map.size * s);
    map.forEach((j, i) => {
      for (let q = 0; q < s; q++)
        d[j * s + q] = (a.array as Float32Array)[i * s + q];
    });
    out.setAttribute(k, new THREE.BufferAttribute(d, s));
  }
  out.setIndex(new THREE.BufferAttribute(index, 1));
  return out;
}
