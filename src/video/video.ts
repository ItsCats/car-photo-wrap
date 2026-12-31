/** A video with the wrap on the car: followed once, then shown and saved as often as wanted with other settings. */
import type { Look } from '../scene';
import { followCar, type FollowInput, type VideoPath } from './follow';
import { videoInfo } from './mp4';
import { openVideo } from './reader';
import { saveVideo } from './save';

export type Settings = Omit<Look, 'light'>;

export interface WrappedVideo {
  path: VideoPath;
  seconds: number;
  /** Whether the file has sound that can be copied into the new one. */
  sound: boolean;
  width: number;
  height: number;
  /** One picture with the wrap on. The same canvas every time. */
  picture(i: number, look: Settings): Promise<HTMLCanvasElement>;
  /** Plays it from the start, over and over; `each` gets every picture. The settings are asked for each time. */
  play(look: () => Settings, each: (picture: HTMLCanvasElement) => void): { stop(): void };
  /** The finished MP4. `strip`: a strip to add under the picture (its canvas is as wide as the video). */
  save(look: Settings, o?: { strip?: HTMLCanvasElement; onProgress?: (share: number) => void; signal?: AbortSignal }): Promise<Blob>;
  close(): void;
}

/** Longer videos are cut off here, in seconds. */
export const MOST_SECONDS = 60;
/** The longest side of the finished video, px. */
const SIDE = 1920;

/** Keeps the screen on while something runs: a phone that falls asleep stops halfway. */
async function awake<T>(work: () => Promise<T>): Promise<T> {
  const lock = await (navigator as Navigator & { wakeLock?: { request(kind: 'screen'): Promise<{ release(): Promise<void> }> } }).wakeLock?.request('screen').catch(() => null);
  try {
    return await work();
  } finally {
    void lock?.release().catch(() => undefined);
  }
}

/** Null when no car could be found in it. */
export async function wrapVideo(file: Blob, o: Omit<FollowInput, 'frames'>, most = MOST_SECONDS): Promise<WrappedVideo | null> {
  const info = await videoInfo(file);
  // fast videos at half their speed: 60 pictures a second would take twice as long and look the same
  let fps = info.fps && info.fps > 9 && info.fps < 130 ? info.fps : 30;
  while (fps > 31) fps /= 2;
  const frames = await openVideo(file, { fps, most, film: info.film });
  const path = await awake(() => followCar({ ...o, frames })).catch((e) => {
    frames.close();
    throw e;
  });
  if (!path) {
    frames.close();
    return null;
  }
  const { scene } = o;
  const k = Math.min(1, SIDE / Math.max(frames.width, frames.height));
  const width = Math.round((frames.width * k) / 2) * 2;
  const height = Math.round((frames.height * k) / 2) * 2;
  const photo = document.createElement('canvas');
  photo.width = width;
  photo.height = height;
  const pen = photo.getContext('2d')!;
  const paint = (from: CanvasImageSource, i: number, look: Settings): HTMLCanvasElement => {
    const pose = path.poses[Math.max(0, Math.min(path.poses.length - 1, i))];
    const light = path.lights[Math.max(0, Math.min(path.lights.length - 1, i))];
    pen.drawImage(from, 0, 0, width, height);
    if (!pose || !light) return photo;
    if (scene.canvas.width !== width || scene.canvas.height !== height) scene.resize(width, height);
    scene.setPhoto(photo);
    scene.draw({ ...pose, f: pose.f * k }, { ...look, light }, path.bend);
    return scene.canvas;
  };
  let playing: { stop(): void } | null = null;
  return {
    path,
    seconds: frames.seconds,
    sound: !!info.sound,
    width,
    height,
    async picture(i, look) {
      playing?.stop();
      return paint(await frames.grab(i), i, look);
    },
    play(look, each) {
      playing?.stop();
      let on = true;
      let id = 0;
      const v = frames.player;
      const smooth = !!v && 'requestVideoFrameCallback' in v;
      /** Without the player (none, or a phone that saves power won't let it run): picture by picture from the decoder. */
      const stepping = async () => {
        for (let i = 0, start = performance.now(); on; i++) {
          if (i >= frames.count) {
            i = 0;
            start = performance.now();
          }
          const c = await frames.grab(i).then((src) => (on ? paint(src, i, look()) : null), () => null);
          if (!c) return;
          each(c);
          const early = start + (i * 1000) / frames.fps - performance.now();
          if (early < -500) start = performance.now() - (i * 1000) / frames.fps; // slower than the video: no hurry
          await new Promise((r) => setTimeout(r, Math.max(0, early)));
        }
      };
      if (!v) void stepping();
      else {
        const next = () => {
          id = smooth ? v.requestVideoFrameCallback(show) : requestAnimationFrame(() => show(0, null));
        };
        const show = (_: number, about: { mediaTime: number } | null) => {
          if (!on) return;
          const i = Math.floor((about?.mediaTime ?? v.currentTime) * frames.fps + 0.25);
          if (i >= frames.count) v.currentTime = 0;
          else each(paint(v, i, look()));
          if (v.ended || v.paused) void v.play().catch(() => undefined);
          next();
        };
        v.loop = true;
        v.currentTime = 0;
        next();
        v.play().catch(() => {
          if (!on) return;
          if (smooth) v.cancelVideoFrameCallback(id);
          else cancelAnimationFrame(id);
          void stepping();
        });
      }
      return (playing = {
        stop() {
          if (!on) return;
          on = false;
          if (!v) return;
          if (smooth) v.cancelVideoFrameCallback(id);
          else cancelAnimationFrame(id);
          v.pause();
          v.loop = false;
        },
      });
    },
    async save(look, more = {}) {
      playing?.stop();
      const { strip } = more;
      const out = document.createElement('canvas');
      out.width = width;
      out.height = height + (strip ? Math.round(strip.height / 2) * 2 : 0);
      const x = out.getContext('2d')!;
      return awake(() => saveVideo({
        width: out.width,
        height: out.height,
        fps: frames.fps,
        count: frames.count,
        onProgress: more.onProgress,
        signal: more.signal,
        sound: info.sound && { from: file, info: info.sound, seconds: frames.seconds },
        async draw(i) {
          const picture = paint(await frames.grab(i), i, look);
          if (!strip) return picture;
          x.drawImage(picture, 0, 0);
          if (!i) x.drawImage(strip, 0, height, width, out.height - height);
          return out;
        },
      }));
    },
    close() {
      playing?.stop();
      frames.close();
      photo.width = photo.height = 0;
    },
  };
}
