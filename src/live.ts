/**
 * The live view: the phone's camera, followed by the tracker (track.ts) from a line-up made on a frozen picture, the wrap
 * drawn on every frame. Nothing is recorded or sent.
 */
import type { Bend } from './bend';
import { edgeMap, snapToEdges } from './edges';
import { projectPoint, type Pose } from './pose';
import { spotAt, type PhotoScene } from './scene';
import { Tracker, type Gray, type Look } from './track';

/** Phone cameras filming at 1x: focal length as a share of the picture's long side (about 62 degrees across), for the line-up. */
export const LIVE_LENS = 0.84;

export const liveSupported = (): boolean => typeof navigator.mediaDevices?.getUserMedia === 'function';

/** The back camera, about 1280 px wide. */
export async function openCamera(): Promise<HTMLVideoElement> {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 } } });
  const v = document.createElement('video');
  v.playsInline = true;
  v.muted = true;
  v.autoplay = true;
  v.srcObject = stream;
  try {
    await v.play();
    if (!v.videoWidth)
      await new Promise((r) => v.addEventListener('loadedmetadata', r, { once: true }));
  }
  catch (e) {
    closeCamera(v);
    throw e;
  }
  return v;
}

export function closeCamera(v: HTMLVideoElement | null): void {
  (v?.srcObject as MediaStream | null)?.getTracks().forEach((t) => t.stop());
  if (v)
    v.srcObject = null;
}

/** Whether the phone has taken the camera away (a call, another app). */
export const cameraGone = (v: HTMLVideoElement): boolean => (v.srcObject as MediaStream | null)?.getVideoTracks()[0]?.readyState !== 'live';
const SIZE = 448; // the long side of the pictures the tracker looks at
const scaled = (p: Pose, k: number): Pose => ({ ...p, f: p.f * k });

/** A small grey copy of a picture (a canvas or the video). */
export class Eye {
  readonly w: number;
  readonly h: number;
  private c = document.createElement('canvas');
  private x: CanvasRenderingContext2D;
  constructor(W: number, H: number) {
    const k = Math.min(1, SIZE / Math.max(W, H));
    this.w = this.c.width = Math.round(W * k);
    this.h = this.c.height = Math.round(H * k);
    this.x = this.c.getContext('2d', { willReadFrequently: true })!;
  }
  see(src: CanvasImageSource): Gray {
    this.x.drawImage(src, 0, 0, this.w, this.h);
    const d = this.x.getImageData(0, 0, this.w, this.h).data;
    const data = new Uint8Array(this.w * this.h);
    for (let i = 0, o = 0; i < data.length; i++, o += 4)
      data[i] = (d[o] * 77 + d[o + 1] * 151 + d[o + 2] * 28) >> 8;
    return { data, w: this.w, h: this.h };
  }
}

/**
 * What the tracker may hold on to, from the 3D car: the ground near the car and its wheels and trim most, its shiny paint
 * less, glass never. With `correct` the camera is first pulled onto the picture's edges, so slow drift can't build up
 * (not for a stretched car: its outline isn't quite the real one).
 */
export function carLook(scene: PhotoScene, bend: Bend, stretched: boolean, reach: {
  x: number;
  z: number;
}): Look {
  return (pose, pic, correct) => {
    if (correct && !stretched) {
      const got = snapToEdges(edgeMap(pic.data, pic.w, pic.h), pose, (p) => scene.surface(p, pic.w, pic.h, bend), { reach: [0.03, 0.005], rounds: 5, spots: 220, focalPx: pose.f, gain: 0.03 });
      if (got.better) {
        const a = projectPoint(pose, [0, 0.6, 0], pic.w, pic.h);
        const b = projectPoint(got.pose, [0, 0.6, 0], pic.w, pic.h);
        if (a && b && Math.hypot(a[0] - b[0], a[1] - b[1]) < 0.06 * pic.w)
          pose = { ...got.pose, f: pose.f };
      }
    }
    const w = pic.w >> 1;
    const h = pic.h >> 1;
    const s = scene.surface(scaled(pose, w / pic.w), w, h, bend);
    const small = scaled(pose, w / pic.w);
    return { pose, loose: stretched, spot: (x, y) => {
        const i = Math.min(w - 3, Math.max(2, Math.floor(x / 2)));
        const j = Math.min(h - 3, Math.max(2, Math.floor(y / 2)));
        const o = j * w + i;
        const k = s.kind[o];
        const d = s.dist[o];
        for (const q of [o - 2, o + 2, o - 2 * w, o + 2 * w])
          if ((k > 0) !== (s.kind[q] > 0) || (k && Math.abs(s.dist[q] - d) > 0.35))
            return null; // an outline moves over what is behind it
        if (k === 2)
          return null;
        const at = spotAt(s, small, x / pic.w, y / pic.h, w, h);
        if (k)
          return at && { at: at.at, w: k === 1 ? 0.4 : 0.9 };
        return at && Math.abs(at.at[0]) < reach.x && Math.abs(at.at[2]) < reach.z ? { at: at.at, w: 1 } : 'far';
      } };
  };
}

export interface LiveRun {
  tracker: Tracker;
  /** The camera's picture being shown: everything (tracking, drawing, "take the picture") uses this one copy, so the wrap never belongs to another moment. */
  readonly picture: HTMLCanvasElement;
  /** Stop following for now; `resume` looks for the car again from the views kept so far. */
  pause(): void;
  resume(): void;
  stop(): void;
}

export type LiveNews = 'stalled' | 'ended' | 'turned';
const QUIET = 2500; // ms without a new picture before saying so

/**
 * Follow `video` from `frozen` (a picture from it whose camera `pose` is known, px of the full picture). `frame`: every
 * new picture with its camera, or null while the car is not found. `news`: the camera went quiet, stopped for good, or
 * its picture has another shape (the phone was turned; following goes on when it is turned back).
 */
export function runLive(o: {
  scene: PhotoScene;
  video: HTMLVideoElement;
  frozen: HTMLCanvasElement;
  pose: Pose;
  bend: Bend;
  stretched: boolean;
  reach: {
    x: number;
    z: number;
  };
  frame: (pose: Pose | null) => void;
  news: (n: LiveNews) => void;
}): LiveRun {
  const W = o.frozen.width;
  const H = o.frozen.height;
  const eye = new Eye(W, H);
  const k = eye.w / W;
  const tracker = new Tracker(eye.w, eye.h, carLook(o.scene, o.bend, o.stretched, o.reach));
  const picture = document.createElement('canvas');
  picture.width = W;
  picture.height = H;
  const x = picture.getContext('2d')!;
  const v = o.video;
  const byFrame: boolean = 'requestVideoFrameCallback' in (v as object);
  const track = (v.srcObject as MediaStream | null)?.getVideoTracks()[0];
  let on = true; // frame callbacks: not in older browsers
  let seen = -1;
  let id = 0;
  let last = performance.now();
  let quiet = false;
  tracker.lock(eye.see(o.frozen), scaled(o.pose, k), true);
  const next = () => {
    if (!on)
      return;
    id = byFrame ? v.requestVideoFrameCallback(tick) : requestAnimationFrame(tick);
  };
  const halt = () => {
    if (byFrame)
      v.cancelVideoFrameCallback(id);
    else
      cancelAnimationFrame(id);
  };
  const tick = () => {
    if (!on)
      return;
    if (v.readyState >= 2 && (byFrame || v.currentTime !== seen)) {
      seen = v.currentTime;
      last = performance.now();
      quiet = false;
      if (v.videoWidth !== W || v.videoHeight !== H)
        o.news('turned');
      else {
        x.drawImage(v, 0, 0, W, H);
        const p = tracker.step(eye.see(picture));
        o.frame(p && scaled(p, 1 / k));
      }
    }
    next();
  };
  // a locked phone, a call or another app stops the camera: start it again when the page is back, and never just sit there
  const back = () => {
    if (on && document.visibilityState === 'visible') {
      last = performance.now();
      if (track?.readyState === 'ended')
        o.news('ended');
      else
        void v.play().catch(() => undefined);
    }
  };
  const ended = () => {
    if (on)
      o.news('ended');
  };
  const watch = window.setInterval(() => {
    if (on && !quiet && document.visibilityState === 'visible' && performance.now() - last > QUIET) {
      quiet = true;
      o.news(track?.readyState === 'ended' ? 'ended' : 'stalled');
    }
  }, 500);
  document.addEventListener('visibilitychange', back);
  track?.addEventListener('ended', ended);
  next();
  return {
    tracker, picture,
    pause() {
      if (on) {
        on = false;
        halt();
      }
    },
    resume() {
      if (on)
        return;
      on = true;
      tracker.lost = true;
      last = performance.now();
      quiet = false;
      next();
    },
    stop() {
      on = false;
      halt();
      clearInterval(watch);
      document.removeEventListener('visibilitychange', back);
      track?.removeEventListener('ended', ended);
      picture.width = picture.height = 0;
    },
  };
}
