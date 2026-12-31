/** A small made-up car for the tests: painted body, glass, lamps, wheels; front at x = 0, left = +z, metres. */
import * as THREE from 'three';

export const BOX_CAR = { length: 4.5, height: 1.4, paint: 'carpaint', glass: 'windows' };
type P = [number, number, number];

export interface Tri {
  mat: string;
  p: [P, P, P];
}

export const COLORS: Record<string, {
  hex: string;
  opacity?: number;
}> = { carpaint: { hex: '#2255cc' }, windows: { hex: '#101418', opacity: 0.4 }, taillight: { hex: '#b00010' }, tire: { hex: '#151515' } };

export function boxCar(): Tri[] {
  const out: Tri[] = [];
  /** A four-cornered patch cut into n × m, going round so it faces away from the car. */
  const patch = (mat: string, a: P, b: P, c: P, d: P, n = 6, m = 4) => {
    const at = (u: number, v: number): P => [0, 1, 2].map((k) => (a[k] * (1 - u) + b[k] * u) * (1 - v) + (d[k] * (1 - u) + c[k] * u) * v) as P;
    for (let i = 0; i < n; i++)
      for (let j = 0; j < m; j++) {
        const q = [at(i / n, j / m), at((i + 1) / n, j / m), at((i + 1) / n, (j + 1) / m), at(i / n, (j + 1) / m)];
        out.push({ mat, p: [q[0], q[1], q[2]] }, { mat, p: [q[0], q[2], q[3]] });
      }
  };
  const W = 0.9;
  const T = 0.65;
  const y0 = 0.25;
  const hood = 0.82;
  const deck = 0.9;
  const roof = 1.4;
  const ws = 1.25;
  const r0 = 2;
  const r1 = 3.1;
  const rw = 3.8;
  const L = 4.5;
  const paint = 'carpaint';
  const glass = 'windows';
  for (const s of [1, -1] as const) {
    const q = (mat: string, pts: [number, number, number][], n = 8, m = 3) => {
      const [a, b, c, d] = pts.map(([x, y, z]): P => [x, y, z * s]);
      if (s > 0)
        patch(mat, a, b, c, d, n, m);
      else
        patch(mat, b, a, d, c, n, m);
    };
    q(paint, [[0, y0, W], [L, y0, W], [L, deck, W], [0, hood, W]], 24, 5); // the side
    q(glass, [[ws + 0.15, 0.9, W - 0.04], [rw - 0.15, 0.93, W - 0.04], [r1, roof - 0.06, T + 0.02], [r0, roof - 0.06, T + 0.02]]); // its windows
    q(paint, [[r0 - 0.05, roof - 0.06, T + 0.02], [r1 + 0.05, roof - 0.06, T + 0.02], [r1, roof, T - 0.05], [r0, roof, T - 0.05]], 8, 1); // the rail above them
    for (const x of [0.8, 3.65]) {
      const k: P[] = [];
      for (let i = 0; i < 16; i++) {
        const a = (i / 16) * Math.PI * 2;
        k.push([x + Math.cos(a) * 0.32, 0.32 + Math.sin(a) * 0.32, (W + 0.02) * s]);
      }
      for (let i = 0; i < 16; i++) {
        const a = k[i];
        const b = k[(i + 1) % 16];
        const c: P = [x, 0.32, (W + 0.02) * s];
        const m = (v: P): P => [v[0], v[1], (W - 0.2) * s];
        out.push({ mat: 'tire', p: s > 0 ? [c, a, b] : [c, b, a] }, { mat: 'tire', p: s > 0 ? [a, m(a), b] : [a, b, m(a)] });
      }
    }
    q('taillight', [[L + 0.005, 0.72, 0.85], [L + 0.005, 0.72, 0.45], [L + 0.005, 0.84, 0.45], [L + 0.005, 0.84, 0.85]], 2, 1);
  }
  patch(paint, [0, y0, -W], [0, y0, W], [0, hood, W], [0, hood, -W], 8, 4);
  patch(paint, [L, y0, W], [L, y0, -W], [L, deck, -W], [L, deck, W], 8, 4);
  patch(paint, [0, hood, W], [ws, hood + 0.03, W], [ws, hood + 0.03, -W], [0, hood, -W], 8, 8);
  patch(glass, [ws, hood + 0.03, W - 0.05], [r0, roof - 0.02, T], [r0, roof - 0.02, -T], [ws, hood + 0.03, -(W - 0.05)], 8, 8);
  patch(paint, [r0, roof, T - 0.05], [r1, roof, T - 0.05], [r1, roof, -(T - 0.05)], [r0, roof, -(T - 0.05)], 8, 8);
  patch(glass, [r1, roof - 0.02, T], [rw, deck, W - 0.05], [rw, deck, -(W - 0.05)], [r1, roof - 0.02, -T], 8, 8);
  patch(paint, [rw, deck, W], [L, deck, W], [L, deck, -W], [rw, deck, -W], 6, 8);
  return out;
}

/** As three.js has it after loading a file; `turn` moves the points (another program's axes and units). */
export function boxCarGroup(turn: (p: P) => P = (p) => p, skip: (mat: string) => boolean = () => false): THREE.Group {
  const g = new THREE.Group();
  const by = new Map<string, number[]>();
  for (const t of boxCar())
    if (!skip(t.mat)) {
      const a = by.get(t.mat) ?? [];
      for (const p of t.p)
        a.push(...turn(p));
      by.set(t.mat, a);
    }
  by.forEach((a, mat) => {
    const b = new THREE.BufferGeometry();
    b.setAttribute('position', new THREE.Float32BufferAttribute(a, 3));
    b.computeVertexNormals();
    const c = COLORS[mat];
    const m = new THREE.MeshStandardMaterial({ name: mat, color: c.hex, opacity: c.opacity ?? 1, transparent: !!c.opacity });
    g.add(new THREE.Mesh(b, m));
  });
  return g;
}

/** As files: .obj with its .mtl. */
export function boxCarObj(k = 1): {
  obj: string;
  mtl: string;
} {
  const lines = ['mtllib box.mtl'];
  const by = new Map<string, string[]>();
  let n = 0;
  for (const t of boxCar()) {
    for (const p of t.p)
      lines.push(`v ${p.map((v) => (v * k).toFixed(4)).join(' ')}`);
    const f = by.get(t.mat) ?? [];
    f.push(`f ${n + 1} ${n + 2} ${n + 3}`);
    by.set(t.mat, f);
    n += 3;
  }
  by.forEach((f, m) => lines.push(`usemtl ${m}`, ...f));
  const rgb = (h: string) => [1, 3, 5].map((i) => (parseInt(h.slice(i, i + 2), 16) / 255).toFixed(4)).join(' ');
  return { obj: lines.join('\n'), mtl: Object.entries(COLORS).map(([m, c]) => `newmtl ${m}\nKd ${rgb(c.hex)}\nd ${c.opacity ?? 1}`).join('\n\n') };
}
