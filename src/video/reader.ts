/** Steps through a video file picture by picture, with the browser's own player, so it reads whatever the browser plays. */

export interface Frames {
  /** Pictures at `fps` a second, numbered from 0. */
  readonly count: number;
  readonly fps: number;
  readonly width: number;
  readonly height: number;
  /** Goes to a picture and gives something to draw from. It is only good until the next call. */
  grab(i: number): Promise<CanvasImageSource>;
}

export interface VideoFile extends Frames {
  readonly seconds: number;
  /** The player itself, for showing it at its own speed. `grab` finds its place again afterwards. */
  readonly player: HTMLVideoElement;
  close(): void;
}

export class VideoError extends Error {}

/** Safari says it has arrived at a picture a moment before it can be drawn. */
const LATE = /AppleWebKit/.test(navigator.userAgent) && !/Chrome\//.test(navigator.userAgent);
const once = (v: HTMLVideoElement, name: string, ms: number) =>
  new Promise<boolean>((ok) => {
    const end = (came: boolean) => {
      clearTimeout(stop);
      v.removeEventListener(name, on);
      v.removeEventListener('error', off);
      ok(came);
    };
    const on = () => end(true);
    const off = () => end(false);
    const stop = setTimeout(off, ms);
    v.addEventListener(name, on);
    v.addEventListener('error', off);
  });

/** `fps`: pictures a second to step at (see `videoInfo` in mp4.ts); `most`: seconds of it that are used. */
export async function openVideo(file: Blob, o: { fps?: number; most?: number } = {}): Promise<VideoFile> {
  const v = document.createElement('video');
  const url = URL.createObjectURL(file);
  v.muted = true;
  v.playsInline = true;
  v.preload = 'auto';
  v.src = url;
  // in the page, though not to be seen: some phones stop a player that isn't
  v.style.cssText = 'position:fixed;left:0;top:0;width:2px;height:2px;opacity:0;pointer-events:none';
  v.setAttribute('aria-hidden', 'true');
  document.body.append(v);
  const close = () => {
    v.pause();
    v.remove();
    v.removeAttribute('src');
    v.load();
    URL.revokeObjectURL(url);
  };
  v.load();
  if (!(await once(v, 'loadedmetadata', 20_000)) || !v.videoWidth) {
    close();
    throw new VideoError("This browser can't play this video.");
  }
  // phones only get the pictures ready once the video has been started
  await v.play().catch(() => undefined);
  v.pause();
  if (v.readyState < 2) await once(v, 'loadeddata', 10_000);
  if (!Number.isFinite(v.duration)) {
    // recordings made in a browser don't say how long they are: go to the end to find out
    v.currentTime = 1e7;
    await once(v, 'durationchange', 5_000);
  }
  const fps = o.fps ?? 30;
  const seconds = Math.min(v.duration, o.most ?? Infinity);
  const count = Math.max(1, Math.floor(seconds * fps + 0.01));
  let at = -1;
  return {
    count,
    fps,
    seconds,
    player: v,
    width: v.videoWidth,
    height: v.videoHeight,
    async grab(i) {
      const middle = Math.min((i + 0.5) / fps, v.duration - 0.001);
      if (i === at && Math.abs(v.currentTime - middle) < 0.5 / fps) return v;
      const shown = LATE && 'requestVideoFrameCallback' in v ? new Promise<void>((r) => v.requestVideoFrameCallback(() => r())) : null;
      // the middle of a picture's time, so rounding can't land on its neighbour
      v.currentTime = middle;
      if (!(await once(v, 'seeked', 8_000))) throw new VideoError('The video stopped being readable.');
      if (shown) await Promise.race([shown, new Promise((r) => setTimeout(r, 90))]);
      at = i;
      return v;
    },
    close,
  };
}
