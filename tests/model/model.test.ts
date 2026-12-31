// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { buildModel } from '../../src/model/build';
import { guessLength } from '../../src/model/guess';
import { draftOf, makeCar, SplitError, swing, tipOver, turnRound, type Draft } from '../../src/model/load';
import { creditOf, pickModel, titleOf } from '../../src/model/open';
import { soupOf } from '../../src/model/soup';
import { LABELS, splitCar, type Split } from '../../src/model/split';
import { BOX_CAR, boxCarGroup } from './boxcar';

const names = (d: Draft, s: Set<number>) => [...s].map((i) => d.soup.swatches[i].name).sort();
const split = (d: Draft, lengthM = BOX_CAR.length): Split => splitCar({ soup: d.soup, frame: d.frame, lengthM, paint: d.paint, glass: d.glass });
const panel = (s: Split, id: string) => s.panels.find((p) => p.id === id)!;

describe('any car file: first look', () => {
  it('finds the front, the paint, the windows and the length', () => {
    const d = draftOf(boxCarGroup());
    expect(d.frame.back).toEqual([1, 0, 0]);
    expect(d.frame.up).toEqual([0, 1, 0]);
    expect(d.frame.left.map((v) => v || 0)).toEqual([0, 0, 1]);
    expect(names(d, d.paint)).toEqual([BOX_CAR.paint]);
    expect(names(d, d.glass)).toEqual([BOX_CAR.glass]);
    expect(d.lengthM).toBeCloseTo(4.505, 2);
    expect(d.onePiece).toBe(false);
    expect(d.soup.swatches[d.order[0]].name).toBe(BOX_CAR.paint); // what shows the most comes first
  });
  it('the same car from a program with z up, facing sideways, in centimetres', () => {
    const d = draftOf(boxCarGroup(([x, y, z]) => [z * 100, -x * 100, y * 100]));
    expect(d.frame.back.map((v) => v || 0)).toEqual([0, -1, 0]);
    expect(d.frame.up.map((v) => v || 0)).toEqual([0, 0, 1]);
    expect(d.lengthM).toBeCloseTo(4.505, 2);
    expect(names(d, d.paint)).toEqual([BOX_CAR.paint]);
    const a = split(d);
    const b = split(draftOf(boxCarGroup()));
    LABELS.forEach((_, i) => expect(a.area[i]).toBeCloseTo(b.area[i], 1));
  });
  it('leaves out the floor a car stands on', () => {
    const g = boxCarGroup();
    const floor = new THREE.Mesh(new THREE.PlaneGeometry(9, 9), new THREE.MeshStandardMaterial({ name: 'floor' }));
    floor.rotation.x = -Math.PI / 2;
    floor.position.set(2.25, 0, 0);
    g.add(floor);
    const d = draftOf(g);
    expect(d.lengthM).toBeCloseTo(4.505, 2);
    expect(names(d, d.paint)).toEqual([BOX_CAR.paint]);
  });
  it('a car in one piece, coloured corner by corner, still has paint and glass apart', () => {
    const parts = boxCarGroup().children as THREE.Mesh[];
    const pos: number[] = [];
    const col: number[] = [];
    for (const m of parts) {
      const p = m.geometry.getAttribute('position');
      const c = (m.material as THREE.MeshStandardMaterial).color;
      pos.push(...p.array);
      for (let i = 0; i < p.count; i++)
        col.push(c.r, c.g, c.b);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    g.computeVertexNormals();
    const d = draftOf(new THREE.Mesh(g, new THREE.MeshStandardMaterial({ vertexColors: true })));
    const blue = [...d.paint].map((i) => d.soup.swatches[i].color);
    expect(blue).toHaveLength(1);
    expect(blue[0][2]).toBeGreaterThan(0.7);
    expect(d.glass.size).toBeGreaterThan(0);
    expect(split(d).area[0]).toBeGreaterThan(1.5);
  });
  it('turning it round, tipping it and a quarter turn keep left on the left', () => {
    const f = draftOf(boxCarGroup()).frame;
    const left = (g: typeof f) => {
      const { back: b, up: u, left: l } = g;
      return [b[1] * u[2] - b[2] * u[1], b[2] * u[0] - b[0] * u[2], b[0] * u[1] - b[1] * u[0]].every((v, i) => Math.abs(v - l[i]) < 1e-9);
    };
    expect(turnRound(f).back).toEqual([-1, 0, 0]);
    for (const g of [turnRound(f), tipOver(f), swing(f), swing(swing(tipOver(f)))])
      expect(left(g)).toBe(true);
    expect(swing(swing(f)).back.map((v) => v || 0)).toEqual([-1, 0, 0]);
  });
  it('lengths only when the number makes sense as one', () => {
    expect(guessLength(4.69)).toBe(4.69);
    expect(guessLength(469)).toBe(4.69);
    expect(guessLength(4690)).toBe(4.69);
    expect(guessLength(1.7)).toBeNull();
  });
});

describe('any car file: wrap panels', () => {
  const d = draftOf(boxCarGroup());
  const s = split(d);
  it('has every panel, in real sizes', () => {
    expect(s.panels.map((p) => p.id)).toEqual(['sideL', 'sideR', 'hood', 'roof', 'trunk', 'front', 'rear', 'rearWin', 'windshield']);
    expect(panel(s, 'sideL').widthM).toBe(4.5);
    expect(s.heightM).toBeCloseTo(1.4, 1);
    expect(panel(s, 'hood').widthM).toBeGreaterThan(1.1);
    expect(panel(s, 'hood').widthM).toBeLessThan(1.4);
    expect(panel(s, 'windshield').heightM).toBe(0.25);
  });
  it('gives both sides the same paint, and the surfaces about their real area', () => {
    expect(s.area[0]).toBeCloseTo(s.area[1], 1);
    expect(s.area[0]).toBeGreaterThan(2);
    expect(s.area[2]).toBeCloseTo(1.25 * 1.8, 0);
    expect(s.area[3]).toBeCloseTo(1.1 * 1.2, 0);
    expect(s.area[4]).toBeCloseTo(0.7 * 1.8, 0);
    const paint = s.area.slice(0, 7).reduce((a, b) => a + b, 0);
    let all = 0;
    const t = new THREE.Triangle();
    d.soup.sw.forEach((w, i) => {
      if (!d.paint.has(w))
        return;
      const p = d.soup.pos.subarray(i * 9, i * 9 + 9);
      t.set(new THREE.Vector3(...p.subarray(0, 3)), new THREE.Vector3(...p.subarray(3, 6)), new THREE.Vector3(...p.subarray(6, 9)));
      all += t.getArea();
    });
    expect(paint).toBeCloseTo(all * (4.5 / 4.505) ** 2, 1); // cutting loses nothing
  });
  it('a place on a panel is that place on the car', () => {
    const at = (label: number, k: number) => {
      const out: [number, number, number, number, number][] = [];
      s.label.forEach((l, i) => {
        if (l === label)
          for (let c = 0; c < 3; c++)
            out.push([s.pos[i * 9 + c * 3], s.pos[i * 9 + c * 3 + 1], s.pos[i * 9 + c * 3 + 2], s.uv[i * 6 + c * 2], s.uv[i * 6 + c * 2 + 1]]);
      });
      return out.slice(0, k);
    };
    const L = panel(s, 'sideL');
    const R = panel(s, 'sideR');
    for (const [x, y, , u, v] of at(0, 300)) {
      expect(u * L.widthM).toBeCloseTo(x, 3);
      expect((1 - v) * L.heightM).toBeCloseTo(y, 3);
    }
    for (const [x, , , u] of at(1, 300))
      expect((1 - u) * R.widthM).toBeCloseTo(x, 3); // the right side reads from the tail
    for (const [, , z, , v] of at(2, 300))
      expect((v - 0.5) * 2).toBeCloseTo(z, 3);
    for (let i = 0; i < s.label.length; i++)
      if (s.label[i] >= 0)
        for (let c = 0; c < 6; c++) {
          expect(s.uv[i * 6 + c]).toBeGreaterThan(-0.03);
          expect(s.uv[i * 6 + c]).toBeLessThan(1.03);
        }
  });
  it('the line between bonnet and side is straight, not a row of teeth', () => {
    const far = (label: number) => {
      let m = 0;
      s.label.forEach((l, i) => {
        if (l === label)
          for (let c = 0; c < 3; c++)
            m = Math.max(m, s.pos[i * 9 + c * 3]);
      });
      return m;
    };
    expect(far(5)).toBeLessThanOrEqual(s.cuts.frontEnd + 1e-4);
    expect(s.cuts.frontEnd).toBeLessThan(s.cuts.wsStart);
  });
  it('a glass roof is the roof when nothing up there is painted', () => {
    const g = boxCarGroup();
    const paint = g.children.find((m) => ((m as THREE.Mesh).material as THREE.Material).name === 'carpaint') as THREE.Mesh;
    const p = paint.geometry.getAttribute('position');
    const keep: number[] = [];
    const up: number[] = [];
    for (let i = 0; i < p.count; i += 3) {
      const t = Array.from(p.array.slice(i * 3, i * 3 + 9));
      const high = [1, 4, 7].every((k) => t[k] > 1.39);
      (high ? up : keep).push(...t);
    }
    const make = (a: number[], m: THREE.Material) => {
      const b = new THREE.BufferGeometry();
      b.setAttribute('position', new THREE.Float32BufferAttribute(a, 3));
      b.computeVertexNormals();
      return new THREE.Mesh(b, m);
    };
    const glass = (g.children.find((m) => ((m as THREE.Mesh).material as THREE.Material).name === 'windows') as THREE.Mesh).material as THREE.Material;
    g.remove(paint);
    g.add(make(keep, paint.material as THREE.Material), make(up, glass));
    const q = split(draftOf(g));
    expect(q.area[3]).toBeGreaterThan(0.9);
    expect(q.panels.some((x) => x.id === 'roof')).toBe(true);
  });
});

describe('any car file: the new model', () => {
  it('has our material names, our frame and the rest as it came', async () => {
    const d = draftOf(boxCarGroup());
    const s = split(d);
    const g = await buildModel(d.soup, d.meshes, s, d.frame);
    const by = new Map(g.children.map((m) => [((m as THREE.Mesh).material as THREE.Material).name, m as THREE.Mesh]));
    const box = new THREE.Box3().setFromObject(g);
    for (const n of ['Wrap_SideL', 'Wrap_SideR', 'Wrap_Hood', 'Wrap_Roof', 'Wrap_Trunk', 'Wrap_Front', 'Wrap_Rear', 'Glass_SideL', 'Glass_SideR', 'Wrap_RearWin', 'Wrap_Windshield'])
      expect(by.has(n), n).toBe(true);
    expect(g.children.length).toBeGreaterThan(12);
    expect(box.min.x).toBeCloseTo(-2.25, 1);
    expect(box.max.x).toBeCloseTo(2.25, 1);
    expect(box.min.y).toBeCloseTo(0, 2);
    expect(new THREE.Box3().setFromObject(by.get('Wrap_SideL')!).min.z).toBeGreaterThan(0);
  });
  it('is ready for the photo: wheels, windows and panels in their places', async () => {
    const d = draftOf(boxCarGroup());
    const { car, panels } = await makeCar(d, BOX_CAR.length);
    expect(panels.map((p) => p.id)).toEqual(['sideL', 'sideR', 'hood', 'roof', 'trunk', 'front', 'rear']);
    expect(new Set(car.pieces.filter((p) => p.kind === 1).map((p) => p.panel))).toEqual(new Set(panels.map((p) => p.id)));
    expect(car.pieces.some((p) => p.kind === 2)).toBe(true);
    expect(car.body.nose).toBeCloseTo(-2.25, 1);
    expect(car.body.axleF).toBeLessThan(-0.9);
    expect(car.body.axleR).toBeGreaterThan(0.9);
    expect(car.body.winF).toBeLessThan(car.body.winR);
    expect(car.wheels).toHaveLength(4);
  });
  it('faces outwards even when the file had it mirrored', async () => {
    const g = boxCarGroup();
    g.scale.z = -1;
    const d = draftOf(g);
    const s = split(d);
    const m = (await buildModel(d.soup, d.meshes, s, d.frame)).children.find((c) => ((c as THREE.Mesh).material as THREE.Material).name === 'Wrap_Hood') as THREE.Mesh;
    const p = m.geometry.getAttribute('position');
    const ix = m.geometry.index!;
    const a = new THREE.Vector3();
    const b = new THREE.Vector3();
    const c = new THREE.Vector3();
    let up = 0;
    let n = 0;
    for (let i = 0; i < ix.count; i += 3) {
      a.fromBufferAttribute(p, ix.getX(i));
      b.fromBufferAttribute(p, ix.getX(i + 1)).sub(a);
      c.fromBufferAttribute(p, ix.getX(i + 2)).sub(a);
      n++;
      if (b.cross(c).y > 0)
        up++;
    }
    expect(up / n).toBeGreaterThan(0.98);
  });
  it('says so when no paint is on the sides', async () => {
    const d = draftOf(boxCarGroup());
    d.paint = new Set([d.soup.swatches.findIndex((w) => w.name === 'taillight')]);
    await expect(makeCar(d, 4.5)).rejects.toMatchObject({ problem: 'nopaint' });
  });
  it('an empty file is refused', () => {
    expect(() => draftOf(new THREE.Group())).toThrow(SplitError);
  });
  it('reads colours per corner the way the file means them', () => {
    const { soup } = soupOf(boxCarGroup());
    expect(soup.swatches.map((w) => w.name).sort()).toEqual(['carpaint', 'taillight', 'tire', 'windows']);
    expect(soup.swatches.find((w) => w.name === 'windows')!.opacity).toBeCloseTo(0.4);
  });
});

describe('opening a model', () => {
  it('picks the model out of a download', () => {
    expect(pickModel([{ name: 'a.obj', size: 900 }, { name: 'b.FBX', size: 50 }, { name: 'b.mtl', size: 1 }])).toEqual({ name: 'b.FBX', kind: 'fbx' });
    expect(pickModel([{ name: 'small.glb', size: 5 }, { name: 'big.glb', size: 50 }, { name: 'x.fbx', size: 900 }])?.name).toBe('big.glb');
    expect(pickModel([{ name: 'car.blend', size: 9 }, { name: 'empty.glb', size: 0 }])).toBeNull();
    expect(titleOf('source/2022_subaru-wrx.glb')).toBe('2022 subaru wrx');
    expect(titleOf('textures/scene.gltf')).toBe('');
  });
  it('keeps the maker\'s name and license', () => {
    expect(creditOf({ author: 'Someone (https://sketchfab.com/someone)', license: 'CC-BY-4.0 (http://creativecommons.org/licenses/by/4.0/)', source: 'https://sketchfab.com/3d-models/x', title: 'A car' }, 'f')).toEqual({ title: 'A car', author: 'Someone', license: 'CC-BY-4.0', url: 'https://sketchfab.com/3d-models/x' });
    expect(creditOf(undefined, 'f')).toBeNull();
    expect(creditOf({ author: 'A', source: 'javascript:alert(1)' }, 'f')?.url).toBe('');
  });
});
