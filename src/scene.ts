/**
 * Draws the wrap onto a picture of a real car, with WebGL on your own three.js renderer, copied to a canvas of its own
 * (so whatever else uses that renderer never shows). The car's model only says where the surfaces are and what hides
 * what; it is never shown.
 * For each spot of a wrapped panel: the print's colour x how the photo lights the bare paint there + its reflections.
 */
import * as THREE from 'three';
import { BEND_GLSL, noBend, type Bend } from './bend';
import type { Car } from './car';
import type { Light } from './light';
import type { Pose, V3 } from './pose';

/** `gain`: the brightness slider, 1 = as read from the photo. `keep`: how much of the photo's light stays on the print, 0..1. `show`: the wrap's strength. */
export interface Look {
  light: Light;
  gain: number;
  keep: number;
  show: number;
}

/** What is where, at a small size: `kind` 0 = not the car, 1 = wrappable body, 2 = glass, 3 = the rest; `dist` metres along the view. */
export interface Surface {
  w: number;
  h: number;
  kind: Uint8Array;
  dist: Float32Array;
}

export interface PhotoScene {
  readonly canvas: HTMLCanvasElement;
  /** The picture's size in px. */
  resize(w: number, h: number): void;
  /** The picture (call again when its canvas has changed). */
  setPhoto(src: HTMLCanvasElement): void;
  /** The print for each panel, drawn in the panel's texture coordinates. Clear spots show the car's own paint. */
  setArt(art: Map<string, HTMLCanvasElement>): void;
  /** Where the wrap is rubbed out: a canvas the picture's shape, opaque = no wrap. Call again after drawing on it. */
  setErase(c: HTMLCanvasElement | null): void;
  draw(pose: Pose | null, look: Look, bend?: Bend): void;
  surface(pose: Pose, w: number, h: number, bend?: Bend): Surface;
  dispose(): void;
}
const FAR = 60;
const VERT = `varying vec2 u;varying vec3 N;varying float D;${BEND_GLSL}
void main(){u=uv;N=normalize(mat3(modelMatrix)*normal);vec4 q=viewMatrix*vec4(bend((modelMatrix*vec4(position,1.)).xyz),1.);D=-q.z;gl_Position=projectionMatrix*q;}`;
const COLOUR = `vec3 lin(vec3 c){return mix(c/12.92,pow((c+.055)/1.055,vec3(2.4)),step(.04045,c));}
vec3 srgb(vec3 c){c=clamp(c,0.,1.);return mix(c*12.92,1.055*pow(c,vec3(1./2.4))-.055,step(.0031308,c));}`;
const WRAP = `uniform sampler2D map,photo,erase;uniform vec2 res;uniform vec3 paint,tint;uniform float usual,white,dark,neutral,gain,keep,show;varying vec2 u;varying vec3 N;varying float D;${COLOUR}
void main(){vec2 s=gl_FragCoord.xy/res;vec3 p0=texture2D(photo,s).rgb,P=lin(p0);vec4 a=texture2D(map,u);
 float k=a.a*(1.-texture2D(erase,s).a)*show;vec3 art=lin(a.rgb/max(a.a,.004));
 const vec3 L=vec3(.2126,.7152,.0722);vec3 base=max(paint,vec3(.004));float lp=dot(P,L)/dot(base,L);
 vec3 seen=mix(vec3(lp),P/base,neutral);
 float up=normalize(N).y;vec3 shape=vec3(up>0.?mix(.88,1.18,up):mix(.88,.4,-up));
 // what is brighter than the paint is the street mirrored in it: its brightness only, or the paint's own colour would be taken out of it and tint the print
 float lum=dot(P,L),lb=dot(base,L);vec3 glint=vec3(mix(max(lum-lb*1.06,0.),max(lum-lb*.6,0.)*.75,dark));
 // on dark print the mirrored sky is most of what is seen, and a grey one looks brown beside the rest of the photo: there it keeps its own colour. What is far brighter than a dark paint is nearly all mirrored; a light coloured paint would lend it its own colour, so not on those
 glint*=mix(vec3(1.),clamp(P/max(lum,.004),.5,1.7),max(neutral,dark*clamp(1.-lb/max(lum,.004),0.,1.))*(1.-smoothstep(0.,.6,dot(art,L))));
 // on dark paint the photo's light is mostly what it mirrors: a hint of it, and the gaps and creases darker than the paint itself
 float soft=clamp(pow(max(lum,.001)/usual,.12),.6,1.12)*pow(clamp(lp,.05,1.),.35);
 vec3 shade=mix(min(seen,vec3(1.12)),shape*soft,dark);
 vec3 c=art*tint*white*gain*mix(vec3(1.),shade,keep)+glint*mix(.35,.9,keep);
 gl_FragColor=vec4(mix(p0,srgb(c),k),1.);}`;

export function createPhotoScene(renderer: THREE.WebGLRenderer, car: Car): PhotoScene {
  const { body } = car;
  const scene = new THREE.Scene();
  const cam = new THREE.PerspectiveCamera();
  cam.matrixAutoUpdate = false;
  cam.matrixWorldAutoUpdate = false;
  const clear = new THREE.DataTexture(new Uint8Array(4), 1, 1);
  clear.needsUpdate = true;
  const shared = {
    photo: { value: null as THREE.Texture | null }, erase: { value: clear as THREE.Texture }, res: { value: new THREE.Vector2(1, 1) }, paint: { value: new THREE.Vector3(0.7, 0.7, 0.7) }, tint: { value: new THREE.Vector3(1, 1, 1) }, usual: { value: 0.7 }, white: { value: 1 }, dark: { value: 0 }, neutral: { value: 1 }, gain: { value: 1 }, keep: { value: 1 }, show: { value: 1 },
    bodyA: { value: new THREE.Vector4(body.nose, body.winF, body.winR, body.tail) }, bodyB: { value: new THREE.Vector4(body.axleF, body.axleR, body.belt, body.roof) }, bendA: { value: new THREE.Vector4(1, 1, 1, 1) }, bendB: { value: new THREE.Vector3(1, 0, 0) },
  };
  const bendU = { bodyA: shared.bodyA, bodyB: shared.bodyB, bendA: shared.bendA, bendB: shared.bendB };
  const hide = new THREE.ShaderMaterial({ side: THREE.DoubleSide, uniforms: bendU, vertexShader: VERT, fragmentShader: 'void main(){gl_FragColor=vec4(0.);}', colorWrite: false });
  const kindMat = (k: number) => new THREE.ShaderMaterial({ side: THREE.DoubleSide, uniforms: { ...bendU, k: { value: k / 255 } }, vertexShader: VERT, fragmentShader: `uniform float k;varying float D;void main(){float d=clamp(D/${FAR.toFixed(1)},0.,.9999);vec3 e=fract(d*vec3(1.,255.,65025.));e.xy-=e.yz/255.;gl_FragColor=vec4(k,e);}`, blending: THREE.NoBlending });
  const kinds = [kindMat(1), kindMat(2), kindMat(3)];
  const back = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.ShaderMaterial({ depthTest: false, depthWrite: false, uniforms: { photo: shared.photo }, vertexShader: 'varying vec2 u;void main(){u=uv;gl_Position=vec4(position.xy,1.,1.);}', fragmentShader: 'uniform sampler2D photo;varying vec2 u;void main(){gl_FragColor=vec4(texture2D(photo,u).rgb,1.);}' }));
  back.frustumCulled = false;
  back.renderOrder = -1;
  scene.add(back);
  // the car again, sharing its shapes, each piece in place
  type Piece = {
    m: THREE.Mesh;
    panel: string | null;
    kind: number;
  };
  const pieces: Piece[] = [];
  for (const { mesh, panel, kind } of car.pieces) {
    const m = new THREE.Mesh(mesh.geometry, hide);
    m.matrixAutoUpdate = false;
    m.matrix.copy(mesh.matrixWorld);
    m.matrixWorld.copy(mesh.matrixWorld);
    m.frustumCulled = false;
    scene.add(m);
    pieces.push({ m, panel, kind });
  }
  const wrapMats = new Map<string, {
    mat: THREE.ShaderMaterial;
    tex: THREE.CanvasTexture;
  }>();
  let photo: THREE.Texture | null = null;
  let erase: THREE.CanvasTexture | null = null;
  let rt: THREE.WebGLRenderTarget | null = null;
  let W = 1;
  let H = 1;
  const view = document.createElement('canvas');
  const size = new THREE.Vector2();
  const aim = (p: Pose, w: number, h: number) => {
    cam.fov = (2 * Math.atan(h / 2 / p.f) * 180) / Math.PI;
    cam.aspect = w / h;
    cam.near = 0.1;
    cam.far = 100;
    cam.updateProjectionMatrix();
    const r = p.r;
    cam.matrix.set(r[0], r[3], r[6], p.c[0], r[1], r[4], r[7], p.c[1], r[2], r[5], r[8], p.c[2], 0, 0, 0, 1);
    cam.matrixWorld.copy(cam.matrix);
    cam.matrixWorldInverse.copy(cam.matrix).invert();
  };
  const bent = (b: Bend) => {
    shared.bendA.value.set(b.front, b.rear, b.belt, b.roof);
    shared.bendB.value.set(b.width, b.cabF, b.cabR);
  };
  // this scene's colours are finished: no tone mapping, no shadows
  const quiet = <T>(fn: () => T): T => {
    const tone = renderer.toneMapping;
    const shadow = renderer.shadowMap.enabled;
    const out = renderer.outputColorSpace;
    const bg = renderer.getClearColor(new THREE.Color());
    const ba = renderer.getClearAlpha();
    renderer.toneMapping = THREE.NoToneMapping;
    renderer.shadowMap.enabled = false;
    renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
    renderer.setClearColor(0, 0);
    try {
      return fn();
    }
    finally {
      renderer.toneMapping = tone;
      renderer.shadowMap.enabled = shadow;
      renderer.outputColorSpace = out;
      renderer.setClearColor(bg, ba);
    }
  };
  return {
    canvas: view,
    resize(w, h) {
      W = view.width = w;
      H = view.height = h;
      shared.res.value.set(w, h);
    },
    setPhoto(src) {
      if (photo && photo.image === src) {
        photo.needsUpdate = true;
        return;
      }
      photo?.dispose();
      photo = new THREE.Texture(src);
      photo.colorSpace = THREE.NoColorSpace;
      photo.minFilter = photo.magFilter = THREE.LinearFilter;
      photo.generateMipmaps = false;
      photo.needsUpdate = true;
      shared.photo.value = photo;
    },
    setArt(art) {
      wrapMats.forEach((q) => {
        q.mat.dispose();
        q.tex.dispose();
      });
      wrapMats.clear();
      art.forEach((c, id) => {
        const tex = new THREE.CanvasTexture(c);
        tex.flipY = false;
        tex.colorSpace = THREE.NoColorSpace;
        tex.premultiplyAlpha = true;
        tex.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
        wrapMats.set(id, { tex, mat: new THREE.ShaderMaterial({ side: THREE.DoubleSide, uniforms: { ...shared, map: { value: tex } }, vertexShader: VERT, fragmentShader: WRAP }) });
      });
    },
    setErase(c) {
      if (!c) {
        erase?.dispose();
        erase = null;
        shared.erase.value = clear;
        return;
      }
      if (!erase || erase.image !== c) {
        erase?.dispose();
        erase = new THREE.CanvasTexture(c);
        erase.minFilter = THREE.LinearFilter;
        erase.generateMipmaps = false;
        erase.colorSpace = THREE.NoColorSpace;
        shared.erase.value = erase;
      }
      erase.needsUpdate = true;
    },
    draw(pose, look, bend = noBend) {
      const l = look.light;
      shared.paint.value.set(...l.paint);
      shared.tint.value.set(...l.tint);
      shared.usual.value = l.usual;
      shared.white.value = l.white;
      shared.dark.value = l.dark;
      shared.neutral.value = l.neutral;
      shared.gain.value = look.gain;
      shared.keep.value = look.keep;
      shared.show.value = look.show;
      bent(bend);
      if (pose)
        aim(pose, W, H);
      for (const q of pieces) {
        const w = q.panel && wrapMats.get(q.panel);
        q.m.visible = !!pose && look.show > 0;
        q.m.material = w ? w.mat : hide;
        q.m.renderOrder = w ? 2 : 1;
      }
      if (renderer.getPixelRatio() !== 1 || renderer.getSize(size).x !== W || size.y !== H) {
        renderer.setPixelRatio(1);
        renderer.setSize(W, H, false);
      }
      quiet(() => {
        renderer.setRenderTarget(null);
        renderer.render(scene, cam);
      });
      view.getContext('2d')!.drawImage(renderer.domElement, 0, 0, W, H);
    },
    surface(pose, w, h, bend = noBend) {
      if (!rt || rt.width !== w || rt.height !== h) {
        rt?.dispose();
        rt = new THREE.WebGLRenderTarget(w, h, { minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter });
      }
      aim(pose, w, h);
      bent(bend);
      for (const q of pieces) {
        q.m.visible = true;
        q.m.material = kinds[q.kind - 1];
      }
      back.visible = false;
      const buf = new Uint8Array(w * h * 4);
      quiet(() => {
        renderer.setRenderTarget(rt);
        renderer.clear();
        renderer.render(scene, cam);
        renderer.readRenderTargetPixels(rt!, 0, 0, w, h, buf);
        renderer.setRenderTarget(null);
      });
      back.visible = true;
      const kind = new Uint8Array(w * h);
      const dist = new Float32Array(w * h);
      for (let y = 0; y < h; y++)
        for (let x = 0; x < w; x++) {
          const i = ((h - 1 - y) * w + x) * 4;
          const o = y * w + x;
          kind[o] = buf[i];
          dist[o] = buf[i] ? (buf[i + 1] / 255 + buf[i + 2] / 65025 + buf[i + 3] / 16581375) * FAR : Infinity;
        }
      return { w, h, kind, dist };
    },
    dispose() {
      view.width = view.height = 0;
      wrapMats.forEach((q) => {
        q.mat.dispose();
        q.tex.dispose();
      });
      photo?.dispose();
      erase?.dispose();
      clear.dispose();
      rt?.dispose();
      hide.dispose();
      kinds.forEach((k) => k.dispose());
      back.geometry.dispose();
      (back.material as THREE.Material).dispose();
    },
  };
}

/** The car's spot at a place on the picture (fractions, y down), or on the ground where no car is; null for the sky. */
export function spotAt(s: Surface, pose: Pose, fx: number, fy: number, aspectW: number, aspectH: number): {
  at: V3;
  kind: number;
} | null {
  const x = Math.min(s.w - 1, Math.max(0, Math.floor(fx * s.w)));
  const y = Math.min(s.h - 1, Math.max(0, Math.floor(fy * s.h)));
  const o = y * s.w + x;
  const r = pose.r;
  const a = (fx * aspectW - aspectW / 2) / pose.f;
  const b = (aspectH / 2 - fy * aspectH) / pose.f;
  const dir: V3 = [r[0] * a + r[3] * b - r[6], r[1] * a + r[4] * b - r[7], r[2] * a + r[5] * b - r[8]];
  const at = (d: number): V3 => [pose.c[0] + dir[0] * d, pose.c[1] + dir[1] * d, pose.c[2] + dir[2] * d];
  if (s.kind[o])
    return { at: at(s.dist[o]), kind: s.kind[o] };
  const d = dir[1] < -1e-3 ? -pose.c[1] / dir[1] : 0;
  return d > 0.3 && d < 40 ? { at: at(d), kind: 0 } : null;
}
