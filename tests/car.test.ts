import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { readCar } from '../src/car';

const box = (name: string, lo: number[], hi: number[], transparent = false) => {
  const g = new THREE.BoxGeometry(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]);
  g.translate((lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, (lo[2] + hi[2]) / 2);
  return new THREE.Mesh(g, new THREE.MeshBasicMaterial({ name, transparent }));
};
const tyre = (x: number, z: number, r: number) => {
  const g = new THREE.CylinderGeometry(r, r, 0.2, 48);
  g.rotateX(Math.PI / 2);
  g.translate(x, r, z);
  return new THREE.Mesh(g, new THREE.MeshBasicMaterial({ name: 'Tyre' }));
};
/** A made-up car: 4.4 m long, wheels at -1.3 and 1.4, side windows from -0.5 to 1.2 above 0.9 m. */
function toyCar(): THREE.Group {
  const car = new THREE.Group();
  car.add(box('Body', [-2.2, 0.25, -0.9], [2.2, 0.9, 0.9]), box('Side_Window', [-0.5, 0.9, -0.7], [1.2, 1.4, 0.7], true));
  for (const z of [-0.8, 0.8]) car.add(tyre(-1.3, z, 0.33), tyre(1.4, z, 0.35));
  return car;
}

describe('readCar', () => {
  it('finds the size, the wheels and the side windows', () => {
    const car = readCar(toyCar(), { panels: { Body: 'body' } });
    expect(car.bounds.min[0]).toBeCloseTo(-2.2);
    expect(car.bounds.max[1]).toBeCloseTo(1.4);
    expect(car.body.axleF).toBeCloseTo(-1.3, 1);
    expect(car.body.axleR).toBeCloseTo(1.4, 1);
    expect(car.wheels[0][1]).toBeCloseTo(0.33, 1);
    expect(car.wheels[1][1]).toBeCloseTo(0.35, 1);
    expect(car.wheels[0][2]).toBeGreaterThan(0.8);
    expect(car.wheels[2][2]).toBeLessThan(-0.8);
    expect(car.body.winF).toBeCloseTo(-0.5);
    expect(car.body.winR).toBeCloseTo(1.2);
    expect(car.body.belt).toBeCloseTo(0.9);
  });

  it('tells wrapped body, glass and the rest apart', () => {
    const car = readCar(toyCar(), { panels: { Body: 'body' } });
    expect(car.pieces.map((p) => [p.kind, p.panel])).toEqual([[1, 'body'], [2, null], [3, null], [3, null], [3, null], [3, null]]);
  });

  it('works on a model that was turned and scaled to fit', () => {
    const turned = toyCar();
    turned.scale.setScalar(100);
    turned.rotation.y = Math.PI;
    const holder = new THREE.Group();
    holder.add(turned);
    holder.scale.setScalar(0.01);
    holder.rotation.y = Math.PI;
    const car = readCar(holder, { panels: { Body: 'body' } });
    expect(car.body.axleF).toBeCloseTo(-1.3, 1);
    expect(car.body.nose).toBeCloseTo(-2.2);
  });

  it('says so when the panel names are not in the model', () => {
    expect(() => readCar(toyCar(), { panels: { Paint: 'body' } })).toThrow(/Paint/);
  });

  it('takes measured values instead of its own', () => {
    expect(readCar(toyCar(), { panels: { Body: 'body' }, body: { belt: 0.95 } }).body.belt).toBe(0.95);
  });
});
