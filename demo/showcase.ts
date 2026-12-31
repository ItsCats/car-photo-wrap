/** A picture of the split 3D car with the design on it, shown until there is a photo. */
import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import type { MadeCar } from '../src/index';

export function drawCar(renderer: THREE.WebGLRenderer, made: MadeCar, art: Map<string, HTMLCanvasElement>, w: number, h: number): HTMLCanvasElement {
  const ids = new Map<string, string>(made.panels.map((p) => [p.material, p.id]));
  const pmrem = new THREE.PMREMGenerator(renderer);
  const room = new RoomEnvironment();
  const light = pmrem.fromScene(room, 0.04);
  const scene = new THREE.Scene();
  scene.environment = light.texture;
  scene.background = new THREE.Color('#dfe4e8');
  scene.add(made.model);
  const textures: THREE.Texture[] = [];
  const before = new Map<THREE.MeshStandardMaterial, THREE.Color>();
  made.model.traverse((o) => {
    const m = (o as THREE.Mesh).material as THREE.MeshStandardMaterial | undefined;
    const canvas = m && art.get(ids.get(m.name) ?? '');
    if (!m || !canvas) return;
    const t = new THREE.CanvasTexture(canvas);
    t.flipY = false;
    t.colorSpace = THREE.SRGBColorSpace;
    t.anisotropy = 8;
    textures.push(t);
    before.set(m, m.color.clone());
    m.map = t;
    m.color.set('#fff');
    m.side = THREE.DoubleSide; // some files have parts that face inwards
    m.needsUpdate = true;
  });
  // windows dark, however the file has them
  const glass = new THREE.MeshStandardMaterial({ color: '#11151a', roughness: 0.08, metalness: 0.3, side: THREE.DoubleSide });
  const panes = made.car.pieces.filter((p) => p.kind === 2).map((p) => ({ mesh: p.mesh, was: p.mesh.material }));
  panes.forEach((p) => (p.mesh.material = glass));
  const size = new THREE.Box3().setFromObject(made.model).getSize(new THREE.Vector3());
  const cam = new THREE.PerspectiveCamera(28, w / h, 0.1, 60);
  const far = size.x * (w / h < 1.3 ? 2.6 : 2);
  cam.position.set(-0.66 * far, 0.32 * far, 0.68 * far);
  cam.lookAt(0, size.y * 0.42, 0);
  renderer.setPixelRatio(1);
  renderer.setSize(w, h, false);
  renderer.toneMapping = THREE.NeutralToneMapping;
  renderer.render(scene, cam);
  const out = document.createElement('canvas');
  out.width = w;
  out.height = h;
  out.getContext('2d')!.drawImage(renderer.domElement, 0, 0);
  // leave the model as it was: the photo drawing uses its shapes
  renderer.toneMapping = THREE.NoToneMapping;
  scene.remove(made.model);
  before.forEach((colour, m) => {
    m.map = null;
    m.color.copy(colour);
    m.needsUpdate = true;
  });
  panes.forEach((p) => (p.mesh.material = p.was));
  glass.dispose();
  textures.forEach((t) => t.dispose());
  light.dispose();
  room.dispose();
  pmrem.dispose();
  return out;
}
