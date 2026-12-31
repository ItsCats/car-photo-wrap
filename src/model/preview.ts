/** The set-up view: the car as it came, what counts as paint and windows coloured in, its front marked. Tap a part to mark it. */
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import type { Draft } from './load';

export type Mark = 'paint' | 'glass' | 'rest';

export const TINT: Record<Exclude<Mark, 'rest'>, string> = { paint: '#e0343c', glass: '#1c7ed6' };

export interface Preview {
  show(d: Draft, front: string): void;
  /** Colours and direction again, after a change. */
  refresh(): void;
  /** Lights one part up (null: none). */
  glow(sw: number | null): void;
  dispose(): void;
}

export function createPreview(el: HTMLElement, onTap: (sw: number) => void): Preview {
  const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(32, 1, 0.05, 60);
  const pmrem = new THREE.PMREMGenerator(renderer);
  renderer.toneMapping = THREE.NeutralToneMapping;
  renderer.setPixelRatio(Math.min(2, devicePixelRatio || 1));
  el.append(renderer.domElement);
  const room = new RoomEnvironment();
  const env = pmrem.fromScene(room, 0.04).texture;
  scene.environment = env;
  scene.background = new THREE.Color('#dfe4e8');
  const sun = new THREE.DirectionalLight('#fff', 1.1);
  sun.position.set(-3, 6, 4);
  scene.add(sun);
  const floor = new THREE.GridHelper(12, 24, '#b3bcc4', '#cbd2d8');
  scene.add(floor);
  const holder = new THREE.Group();
  scene.add(holder);
  let arrow: THREE.Mesh | null = null;
  let draft: Draft | null = null;
  let parts = new Map<number, THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>>();
  let lit: number | null = null;
  let tall = 1;
  const controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true;
  controls.enablePan = false;
  controls.minDistance = 3;
  controls.maxDistance = 16;
  controls.maxPolarAngle = 1.62;
  const home = () => {
    const far = camera.aspect < 1 ? 12 : camera.aspect < 1.25 ? 10.4 : 9.2;
    camera.position.set(-0.5 - 0.6 * far, 0.36 * far, 0.68 * far);
    controls.target.set(-0.5, 0.5, 0);
    controls.update();
  };
  let dirty = true;
  let stop = false;
  let started = false;
  controls.addEventListener('change', () => {
    dirty = true;
  });
  const loop = () => {
    if (stop)
      return;
    controls.update();
    if (dirty) {
      dirty = false;
      renderer.render(scene, camera);
    }
    requestAnimationFrame(loop);
  };
  const fit = () => {
    const w = el.clientWidth;
    const h = el.clientHeight;
    if (!w || !h)
      return;
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    dirty = true;
    if (!started) {
      started = true;
      home();
    }
  };
  const watch = new ResizeObserver(fit);
  watch.observe(el);
  fit();
  loop();
  // a tap marks a part, a drag turns the car
  let down: [number, number] | null = null;
  const ray = new THREE.Raycaster();
  renderer.domElement.addEventListener('pointerdown', (e) => {
    down = e.isPrimary ? [e.clientX, e.clientY] : null;
  });
  renderer.domElement.addEventListener('pointerup', (e) => {
    if (!down || Math.hypot(e.clientX - down[0], e.clientY - down[1]) > 7)
      return;
    down = null;
    const b = renderer.domElement.getBoundingClientRect();
    ray.setFromCamera(new THREE.Vector2(((e.clientX - b.left) / b.width) * 2 - 1, 1 - ((e.clientY - b.top) / b.height) * 2), camera);
    const hit = ray.intersectObjects([...parts.values()], false).find((h) => draft!.soup.swatches[h.object.userData.sw as number].opacity >= 0.05);
    if (hit)
      onTap(hit.object.userData.sw as number);
  });
  const clear = () => {
    parts.forEach((m) => {
      m.geometry.dispose();
      m.material.dispose();
      m.removeFromParent();
    });
    parts = new Map();
    if (arrow) {
      arrow.geometry.dispose();
      const m = arrow.material as THREE.MeshBasicMaterial;
      m.map?.dispose();
      m.dispose();
      arrow.removeFromParent();
      arrow = null;
    }
  };
  const sign = (text: string) => {
    const c = document.createElement('canvas');
    c.width = 256;
    c.height = 512;
    const x = c.getContext('2d')!;
    x.translate(128, 256);
    x.rotate(Math.PI / 2);
    x.fillStyle = '#121212';
    x.beginPath();
    x.moveTo(-250, 0);
    x.lineTo(-150, -118);
    x.lineTo(-150, -62);
    x.lineTo(250, -62);
    x.lineTo(250, 62);
    x.lineTo(-150, 62);
    x.lineTo(-150, 118);
    x.fill();
    x.fillStyle = '#fff';
    x.textAlign = 'center';
    x.textBaseline = 'middle';
    let s = 84;
    do {
      x.font = `700 ${s}px system-ui, sans-serif`;
      s -= 4;
    } while (x.measureText(text).width > 360 && s > 20);
    x.rotate(Math.PI);
    x.fillText(text, -40, 4);
    const t = new THREE.CanvasTexture(c);
    t.colorSpace = THREE.SRGBColorSpace;
    return t;
  };
  const place = () => {
    if (!draft)
      return;
    const { frame: f, soup } = draft;
    const lo = [1e9, 1e9, 1e9];
    const hi = [-1e9, -1e9, -1e9];
    const ax = [f.back, f.up, f.left];
    for (let i = 0; i < soup.pos.length; i += 3)
      for (let a = 0; a < 3; a++) {
        const v = ax[a][0] * soup.pos[i] + ax[a][1] * soup.pos[i + 1] + ax[a][2] * soup.pos[i + 2];
        if (v < lo[a])
          lo[a] = v;
        if (v > hi[a])
          hi[a] = v;
      }
    const k = 4.5 / (Math.max(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]) || 1);
    const m = (a: number, at: number) => [ax[a][0] * k, ax[a][1] * k, ax[a][2] * k, -at * k];
    holder.matrixAutoUpdate = false;
    holder.matrix.set(...(m(0, (lo[0] + hi[0]) / 2) as [number, number, number, number]), ...(m(1, lo[1]) as [number, number, number, number]), ...(m(2, (lo[2] + hi[2]) / 2) as [number, number, number, number]), 0, 0, 0, 1);
    holder.updateMatrixWorld(true);
    tall = (hi[1] - lo[1]) * k;
    if (arrow)
      arrow.position.set((-(hi[0] - lo[0]) / 2) * k - 0.95, 0.01, 0);
  };
  // glass is only tinted where windows are: in some files the same black is also tyres and trim, which stay as they are
  const paint = () => {
    if (!draft)
      return;
    const at = new THREE.Vector3();
    const byte = (c: THREE.Color) => [c.r, c.g, c.b].map((v) => Math.round(Math.min(1, v) * 255));
    for (const [i, m] of parts) {
      const w = draft.soup.swatches[i];
      const kind = draft.paint.has(i) ? 'paint' : draft.glass.has(i) ? 'glass' : null;
      const c = m.material;
      const own = new THREE.Color().setRGB(...w.color, THREE.SRGBColorSpace);
      if (w.textured)
        own.lerp(new THREE.Color('#55534d'), 0.8);
      const plain = byte(own);
      const tint = kind ? byte(new THREE.Color(TINT[kind])) : plain;
      const p = m.geometry.getAttribute('position');
      const q = m.geometry.getAttribute('color') as THREE.BufferAttribute;
      for (let k = 0; k < p.count; k += 3) {
        const v = kind === 'glass' && at.fromBufferAttribute(p, k).applyMatrix4(holder.matrix).y < 0.54 * tall ? plain : tint;
        for (let n = 0; n < 3; n++)
          q.setXYZ(k + n, v[0] / 255, v[1] / 255, v[2] / 255);
      }
      q.needsUpdate = true;
      c.opacity = kind === 'paint' ? 1 : w.opacity >= 0.9 ? 1 : kind ? 0.72 : w.opacity;
      c.transparent = c.opacity < 1;
      c.depthWrite = c.opacity >= 0.7;
      c.roughness = kind === 'paint' ? 0.42 : 0.5;
      c.emissive.set(i === lit ? (kind ? '#555' : '#e6b800') : '#000');
      c.needsUpdate = true;
    }
    dirty = true;
  };
  return {
    show(d, front) {
      clear();
      draft = d;
      const { soup } = d;
      const count = new Uint32Array(soup.swatches.length);
      for (const s of soup.sw)
        count[s]++;
      const at = new Uint32Array(count.length);
      const pos = [...count].map((n) => new Float32Array(n * 9));
      for (let i = 0; i < soup.sw.length; i++) {
        const s = soup.sw[i];
        pos[s].set(soup.pos.subarray(i * 9, i * 9 + 9), at[s]);
        at[s] += 9;
      }
      pos.forEach((p, s) => {
        if (!p.length)
          return;
        const g = new THREE.BufferGeometry();
        g.setAttribute('position', new THREE.BufferAttribute(p, 3));
        g.setAttribute('color', new THREE.BufferAttribute(new Uint8Array(p.length), 3, true));
        const m = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ flatShading: true, vertexColors: true, side: THREE.DoubleSide, metalness: 0.05, envMapIntensity: 0.9 }));
        m.userData.sw = s;
        parts.set(s, m);
        holder.add(m);
      });
      arrow = new THREE.Mesh(new THREE.PlaneGeometry(0.75, 1.5), new THREE.MeshBasicMaterial({ map: sign(front), transparent: true, depthWrite: false }));
      arrow.rotation.set(-Math.PI / 2, 0, -Math.PI / 2);
      scene.add(arrow);
      place();
      paint();
      home();
      dirty = true;
    },
    refresh() {
      place();
      paint();
    }, glow(s) {
      if (s === lit)
        return;
      lit = s;
      for (const [i, m] of parts)
        m.material.emissive.set(i === lit ? '#6b5500' : '#000');
      dirty = true;
    },
    dispose() {
      stop = true;
      watch.disconnect();
      clear();
      controls.dispose();
      env.dispose();
      room.dispose();
      pmrem.dispose();
      floor.dispose();
      renderer.dispose();
      renderer.domElement.remove();
    },
  };
}
