/**
 * The whole thing in a few calls: `fit` finds the car in a photo and lines the 3D model up with it, `draw` puts the wrap
 * on with the photo's own light, `video` does both for a whole video file, `follow` keeps it on in the live camera.
 */
import type * as THREE from 'three';
import { around, autoFit, cornerOf, inPlace, tyresSeen, type Mask } from './autofit';
import { bendPoint, noBend, type Bend } from './bend';
import type { Car } from './car';
import { edgeMap, snapLens, snapToEdges } from './edges';
import { carFinders, findCar, readyFinders, type FinderFiles, type Found, type Part } from './findcar';
import { lightOf, readLight, type Light } from './light';
import { runLive, type LiveNews, type LiveRun } from './live';
import { dolly, type Corner, type Pose } from './pose';
import { createPhotoScene, type PhotoScene } from './scene';
import { wrapVideo, type WrappedVideo } from './video/video';

export interface FitOptions {
  /** The lens in px, when the photo file tells it (see `focal35` and `focalPx`). */
  focalPx?: number;
  /** The usual lens here (focal length / long side) and how far it may be off, when it isn't known. For video: [0.84, 0.1]. */
  lens?: [number, number];
  /** Look only from about this corner of the car. */
  corner?: Corner;
  /** The real car is another model than the 3D one: it may be stretched to fit. */
  stretch?: boolean;
  /** What the finder says about this picture, when it has been asked already. */
  found?: Promise<Found>;
  /** Percent of the finder's model fetched, the first time only. */
  onProgress?: (percent: number) => void;
  signal?: AbortSignal;
}

export interface PhotoFit {
  /** Where the photo was taken from, for a picture of `width` x `height`. */
  pose: Pose;
  /** How the 3D car was stretched. */
  bend: Bend;
  stretched: boolean;
  /** Which part of the car the photo was taken from. */
  corner: Corner;
  /** How much of the two outlines is the same, 0..1. */
  match: number;
  /** False when it could be the opposite direction just as well: ask the person, then fit again with `corner`. */
  sure: boolean;
  /** The other direction it could be. */
  rival?: Corner;
  light: Light;
  width: number;
  height: number;
}

export interface DrawOptions {
  /** Brightness of the print, 1 = as read from the photo. */
  gain?: number;
  /** How much of the photo's light stays on the print, 0..1. */
  keep?: number;
  /** How strongly the wrap shows, 0..1. */
  show?: number;
}

export interface FollowOptions extends DrawOptions {
  /** Every new picture; `found` is false while the car is out of sight. */
  onFrame?: (canvas: HTMLCanvasElement, found: boolean) => void;
  /** The camera went quiet, stopped, or was turned. */
  onNews?: (news: LiveNews) => void;
}

export interface VideoOptions {
  /** The real car is another model than the 3D one: it may be stretched to fit. */
  stretch?: boolean;
  /** 0..1, for the following; saving has its own. */
  onProgress?: (share: number) => void;
  /** Called a few times a second while it works, with the wrap on what it has got to. Show it: it makes the wait short. */
  onSeen?: (picture: HTMLCanvasElement) => void;
  signal?: AbortSignal;
}

export interface PhotoWrap {
  /** The low-level drawing, for erasing parts and reading what is where. */
  scene: PhotoScene;
  /** The print for each panel (the names given to `readCar`). */
  setArt(art: Map<string, HTMLCanvasElement>): void;
  /** Finds the car and lines the model up. Null when no car could be matched. */
  fit(photo: HTMLCanvasElement, o?: FitOptions): Promise<PhotoFit | null>;
  /** The photo with the wrap on. The same canvas is used every time. */
  draw(photo: HTMLCanvasElement, fit: PhotoFit, o?: DrawOptions): HTMLCanvasElement;
  /** Follows the car through a video file. Null when no car is found in it. Call `close()` on what comes back. */
  video(file: Blob, o?: VideoOptions): Promise<WrappedVideo | null>;
  /** Keeps the wrap on the car in a live video, from a frame of it that was fitted. Call `stop()` on what comes back. */
  follow(video: HTMLVideoElement, frame: HTMLCanvasElement, fit: PhotoFit, o?: FollowOptions): LiveRun;
  dispose(): void;
}

const PLAIN: Light = lightOf([0.62, 0.62, 0.62], 0.8);
/** Two directions with scores nearer than this could be either. */
const CLOSE = 0.085;
const scaled = (p: Pose, k: number): Pose => ({ ...p, f: p.f * k });

/** The picture at a small size. */
function pixels(src: HTMLCanvasElement, w: number, h: number): Uint8ClampedArray {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const x = c.getContext('2d', { willReadFrequently: true })!;
  x.imageSmoothingQuality = 'high';
  x.drawImage(src, 0, 0, w, h);
  return x.getImageData(0, 0, w, h).data;
}

function grey(src: HTMLCanvasElement, w: number, h: number): Uint8Array {
  const d = pixels(src, w, h);
  return Uint8Array.from({ length: w * h }, (_, i) => (d[i * 4] * 77 + d[i * 4 + 1] * 151 + d[i * 4 + 2] * 28) >> 8);
}

export function createPhotoWrap(renderer: THREE.WebGLRenderer, car: Car, finder: FinderFiles): PhotoWrap {
  const scene = createPhotoScene(renderer, car);

  /** Pulls a line-up onto the photo's own edges, at the photo's size. */
  const snap = (photo: HTMLCanvasElement, pose: Pose, focalPx?: number): Pose => {
    const w = Math.min(640, photo.width);
    const h = Math.round((photo.height * w) / photo.width);
    const k = w / photo.width;
    const map = edgeMap(grey(photo, w, h), w, h);
    const look = (p: Pose) => scene.surface(p, w, h);
    const now = scaled(pose, k);
    // a lens that isn't known is found along with the place
    const got = focalPx ? snapToEdges(map, now, look, { focalPx: focalPx * k }) : snapLens(map, now, look, (f) => dolly(now, f / now.f, [0, 0.6, 0]));
    return got.better ? scaled(got.pose, 1 / k) : pose;
  };

  const lightOn = (photo: HTMLCanvasElement, pose: Pose, bend: Bend): Light => {
    const w = Math.min(640, photo.width);
    const h = Math.round((photo.height * w) / photo.width);
    const s = scene.surface(scaled(pose, w / photo.width), w, h, bend);
    return readLight(pixels(photo, w, h), Uint8Array.from(s.kind, (q) => (q === 1 ? 1 : 0)), w, h) ?? PLAIN;
  };

  const draw: PhotoWrap['draw'] = (photo, fit, o = {}) => {
    if (scene.canvas.width !== photo.width || scene.canvas.height !== photo.height) scene.resize(photo.width, photo.height);
    scene.setPhoto(photo);
    scene.draw(fit.pose, { light: fit.light, gain: o.gain ?? 1, keep: o.keep ?? 1, show: o.show ?? 1 }, fit.bend);
    return scene.canvas;
  };

  const self: PhotoWrap = {
    scene,
    setArt: (art) => scene.setArt(art),
    draw,
    video: (file, o = {}) => {
      // computers look for the car in several pictures at once; a phone has the memory for one
      const cores = navigator.hardwareConcurrency || 2;
      const finders = /iPhone|iPad|Android/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1) ? 1 : crossOriginIsolated ? Math.max(1, Math.min(2, cores >> 2)) : Math.max(1, Math.min(4, Math.floor(cores / 3)));
      carFinders(finders);
      readyFinders(finder);
      return wrapVideo(file, {
        ...o,
        finders,
        onSeen: o.onSeen && ((picture, pose, light, bend) => o.onSeen!(draw(picture, { pose, light, bend, stretched: !!o.stretch, corner: cornerOf(pose), match: 1, sure: true, width: picture.width, height: picture.height }))),
        scene,
        bounds: car.bounds,
        body: car.body,
        wheels: car.wheels,
        find: (picture) => findCar(picture, finder),
        fit: (picture, { lens, found }) => self.fit(picture, { lens, found, stretch: o.stretch, signal: o.signal }),
      }).finally(() => carFinders(1));
    },
    async fit(photo, o = {}) {
      const W = photo.width;
      const H = photo.height;
      const k = 320 / Math.max(W, H);
      const w = Math.round(W * k);
      const h = Math.round(H * k);
      let last = performance.now();
      // lets the page breathe between steps
      const pause = async () => {
        if (performance.now() - last > 40) {
          await new Promise((r) => setTimeout(r, 0));
          last = performance.now();
        }
        return !o.signal?.aborted;
      };
      const whole: Part = { x: 0, y: 0, w: 1, h: 1 };
      const seen = await (o.found ?? findCar(photo, finder, o.onProgress, whole));
      o.signal?.throwIfAborted();

      const edges = edgeMap(grey(photo, w, h), w, h);
      const gw = Math.min(960, W);
      const gh = Math.round((H * gw) / W);
      const dim = grey(photo, gw, gh);
      const tyres = (p: Pose, bend?: Bend) => {
        const near = car.wheels.filter((q) => q[2] > 0 === p.c[2] > 0);
        return tyresSeen(dim, gw, gh, scaled(p, gw / w), near, bend && ((q) => bendPoint(q, car.body, bend)));
      };
      const fitTo = (mask: Mask) =>
        autoFit({
          mask,
          edges,
          wheels: tyres,
          look: (p, a, b, bend) => scene.surface(p, a, b, bend ?? noBend),
          bounds: car.bounds,
          focalPx: o.focalPx && o.focalPx * k,
          lens: o.lens,
          corner: o.corner,
          body: o.stretch ? car.body : undefined,
          pause,
        });
      const mask = inPlace(whole, seen.mask, seen.size, w, h);
      let got = await fitTo(mask);
      o.signal?.throwIfAborted();
      // part of the car missed, or a small car far away: once more, closer
      const near = got ? null : around(mask);
      if (near) {
        const closer = await findCar(photo, finder, undefined, near);
        o.signal?.throwIfAborted();
        got = await fitTo(inPlace(near, closer.mask, closer.size, w, h));
        o.signal?.throwIfAborted();
      }
      if (!got) return null;

      const bend = got.bend ?? noBend;
      const rough = scaled(got.pose, 1 / k);
      const pose = o.stretch ? rough : snap(photo, rough, o.focalPx);
      return {
        pose,
        bend,
        stretched: !!o.stretch,
        corner: cornerOf(pose),
        match: got.match,
        sure: !!o.corner || (got.lead ?? 1) >= CLOSE,
        rival: got.rival,
        light: lightOn(photo, pose, bend),
        width: W,
        height: H,
      };
    },
    follow(video, frame, fit, o = {}) {
      const reach = { x: Math.max(-car.bounds.min[0], car.bounds.max[0]) + 2.5, z: car.bounds.max[2] + 2.5 };
      const run: LiveRun = runLive({
        scene,
        video,
        frozen: frame,
        pose: fit.pose,
        bend: fit.bend,
        stretched: fit.stretched,
        reach,
        frame: (pose) => {
          const shown = pose ? draw(run.picture, { ...fit, pose }, o) : draw(run.picture, fit, { ...o, show: 0 });
          o.onFrame?.(shown, !!pose);
        },
        news: (n) => o.onNews?.(n),
      });
      return run;
    },
    dispose: () => scene.dispose(),
  };
  return self;
}
