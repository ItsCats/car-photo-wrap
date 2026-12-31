/**
 * Reads a three.js car model once: which pieces can be wrapped, which are glass, how long and high the body is and where
 * its wheels stand. Car frame: metres, X rearward (the nose at the smallest x), Y up from the ground, Z the car's left.
 * Turn or scale the model's outer group first if yours faces another way.
 */
import * as THREE from 'three';
import { axles } from './axles';
import type { Body } from './bend';
import type { V3 } from './pose';
import { tyreAt } from './tyre';

/** `kind`: 1 = body that can be wrapped, 2 = glass, 3 = everything else (tyres, lamps, trim). */
export interface CarPiece {
  mesh: THREE.Mesh;
  kind: 1 | 2 | 3;
  /** The panel's name in the art, when this piece is wrapped. */
  panel: string | null;
}

export interface Car {
  pieces: CarPiece[];
  bounds: { min: V3; max: V3 };
  /** Places along and up the car, used when it is stretched to fit another model. */
  body: Body;
  /** The middle of each wheel on its outer face: front left, rear left, front right, rear right. */
  wheels: V3[];
}

export interface CarOptions {
  /** Which materials are wrapped: the material's name in the model, and the panel's name in your art. */
  panels: Record<string, string>;
  /** Which pieces are glass. Without it: see-through materials, and names that start with "glass". */
  glass?: (materialName: string, mesh: THREE.Mesh) => boolean;
  /** Measured values that should replace the ones found here. */
  body?: Partial<Body>;
}

const materialOf = (m: THREE.Mesh) => (Array.isArray(m.material) ? m.material[0] : m.material);

/** Calls `each` with the three corners of every triangle, in the car frame. */
function triangles(mesh: THREE.Mesh, each: (a: V3, b: V3, c: V3) => void): void {
  const pos = mesh.geometry.getAttribute('position');
  const index = mesh.geometry.getIndex();
  const v = new THREE.Vector3();
  const at = (i: number): V3 => {
    v.fromBufferAttribute(pos, index ? index.getX(i) : i).applyMatrix4(mesh.matrixWorld);
    return [v.x, v.y, v.z];
  };
  const n = index ? index.count : pos.count;
  for (let i = 0; i + 2 < n; i += 3) each(at(i), at(i + 1), at(i + 2));
}

/** The car's outline seen from its left side, `ppm` pixels a metre: 1 = car. Rows run down from the roof to the ground. */
export function sideOutline(meshes: THREE.Mesh[], bounds: Car['bounds'], ppm: number): { mask: Uint8Array; w: number; h: number; x0: number } {
  const pad = 4;
  const x0 = bounds.min[0] - pad / ppm;
  const top = bounds.max[1] + pad / ppm;
  const w = Math.ceil((bounds.max[0] - x0) * ppm) + pad;
  const h = Math.ceil((top - bounds.min[1]) * ppm) + pad;
  const mask = new Uint8Array(w * h);
  for (const mesh of meshes)
    triangles(mesh, (a, b, c) => {
      const p = [a, b, c].map((q) => [(q[0] - x0) * ppm, (top - q[1]) * ppm]);
      const y0 = Math.max(0, Math.ceil(Math.min(p[0][1], p[1][1], p[2][1]) - 0.5));
      const y1 = Math.min(h - 1, Math.floor(Math.max(p[0][1], p[1][1], p[2][1]) - 0.5));
      for (let y = y0; y <= y1; y++) {
        let lo = Infinity;
        let hi = -Infinity;
        for (let i = 0; i < 3; i++) {
          const [ax, ay] = p[i];
          const [bx, by] = p[(i + 1) % 3];
          if (ay === by || (y + 0.5 - ay) * (y + 0.5 - by) > 0) continue;
          const x = ax + ((bx - ax) * (y + 0.5 - ay)) / (by - ay);
          lo = Math.min(lo, x);
          hi = Math.max(hi, x);
        }
        for (let x = Math.max(0, Math.ceil(lo - 0.5)); x <= Math.min(w - 1, hi - 0.5); x++) mask[y * w + x] = 1;
      }
    });
  return { mask, w, h, x0 };
}

/** The side windows: their front and rear tip and the usual height of their lower edge. Null without any side glass. */
function sideWindows(glass: THREE.Mesh[], height: number): { front: number; rear: number; belt: number } | null {
  const low = new Map<number, number>();
  let front = Infinity;
  let rear = -Infinity;
  for (const mesh of glass)
    triangles(mesh, (a, b, c) => {
      const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
      const v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
      const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
      const size = Math.hypot(n[0], n[1], n[2]);
      const facesSide = size > 1e-9 && Math.abs(n[2]) / size > 0.6;
      if (!facesSide || (a[1] + b[1] + c[1]) / 3 < 0.5 * height || Math.min(Math.abs(a[2]), Math.abs(b[2]), Math.abs(c[2])) < 0.4) return;
      for (const q of [a, b, c]) {
        front = Math.min(front, q[0]);
        rear = Math.max(rear, q[0]);
        const k = Math.round(q[0] * 10);
        low.set(k, Math.min(low.get(k) ?? Infinity, q[1]));
      }
    });
  if (!low.size) return null;
  const heights = [...low.values()].sort((p, q) => p - q);
  return { front, rear, belt: heights[heights.length >> 1] };
}

/** Measures the model. The meshes are used where they are now: call it again if the model is moved or scaled. */
export function readCar(model: THREE.Object3D, o: CarOptions): Car {
  model.updateWorldMatrix(true, true);
  const isGlass = o.glass ?? ((name, mesh) => materialOf(mesh).transparent || /^glass/i.test(name));
  const pieces: CarPiece[] = [];
  const min: V3 = [Infinity, Infinity, Infinity];
  const max: V3 = [-Infinity, -Infinity, -Infinity];
  const low: V3[] = [];
  model.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (!mesh.isMesh) return;
    const name = materialOf(mesh).name;
    const panel = o.panels[name] ?? null;
    pieces.push({ mesh, panel, kind: panel ? 1 : isGlass(name, mesh) ? 2 : 3 });
    const pos = mesh.geometry.getAttribute('position');
    const v = new THREE.Vector3();
    for (let i = 0; i < pos.count; i++) {
      v.fromBufferAttribute(pos, i).applyMatrix4(mesh.matrixWorld);
      const q: V3 = [v.x, v.y, v.z];
      for (let k = 0; k < 3; k++) {
        min[k] = Math.min(min[k], q[k]);
        max[k] = Math.max(max[k], q[k]);
      }
      if (!panel && q[1] < 0.8) low.push(q);
    }
  });
  if (!pieces.some((p) => p.panel)) throw new Error(`None of the panel materials (${Object.keys(o.panels).join(', ')}) are in this model.`);
  const bounds = { min, max };
  const meshes = pieces.map((p) => p.mesh);

  // the wheels: roughly from the outline's lowest places, then each tyre's own curve on the ground
  const rough = sideOutline(meshes, bounds, 100);
  const fine = sideOutline(meshes, bounds, 250);
  const guess = axles(rough.mask, rough.w, rough.h) ?? [rough.w * 0.2, rough.w * 0.8];
  const wheel = (column: number) => {
    const x = rough.x0 + column / 100;
    const t = tyreAt(fine.mask, fine.w, fine.h, 250, (x - fine.x0) * 250);
    return t ? { x: fine.x0 + t.x / 250, r: t.r / 250 } : { x, r: 0.32 };
  };
  const front = wheel(guess[0]);
  const rear = wheel(guess[1]);
  const outer = (at: { x: number; r: number }, side: 1 | -1): V3 => {
    let z = 0.55;
    for (const q of low) if (q[2] * side > z && Math.hypot(q[0] - at.x, q[1] - at.r) < at.r) z = q[2] * side;
    return [at.x, at.r, side * (z - 0.02)];
  };

  const windows = sideWindows(pieces.filter((p) => p.kind === 2).map((p) => p.mesh), max[1]);
  const body: Body = {
    nose: min[0],
    axleF: front.x,
    winF: windows?.front ?? min[0] + 0.38 * (max[0] - min[0]),
    winR: windows?.rear ?? min[0] + 0.75 * (max[0] - min[0]),
    axleR: rear.x,
    tail: max[0],
    belt: windows?.belt ?? 0.65 * max[1],
    roof: max[1],
    ...o.body,
  };
  return { pieces, bounds, body, wheels: [outer(front, 1), outer(rear, 1), outer(front, -1), outer(rear, -1)] };
}
