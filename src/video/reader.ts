/**
 * Steps through a video file picture by picture: with the browser's decoder where it can (stream.ts), else with its
 * player, which reads whatever the browser plays but takes its time.
 */
import type { Film } from './mp4';
import { Stream } from './stream';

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
  /** Whether the decoder is used. */
  readonly fast: boolean;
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

/** How different two pictures are at a tiny size, 0..255. */
function difference(a: CanvasImageSource, b: CanvasImageSource): number {
  const tiny = (q: CanvasImageSource) => {
    const c = document.createElement('canvas');
    c.width = 48;
    c.height = 48;
    const x = c.getContext('2d', { willReadFrequently: true })!;
    x.drawImage(q, 0, 0, 48, 48);
    return x.getImageData(0, 0, 48, 48).data;
  };
  const p = tiny(a);
  const q = tiny(b);
  return p.reduce((s, v, i) => s + Math.abs(v - q[i]), 0) / p.length;
}
/** The decoder's pictures must look like the player's: else (an unusual file, other colours) the player it is. */
const ALIKE = 7;

/** `fps`: pictures a second to step at, and `film` (see `videoInfo` in mp4.ts); `most`: seconds of it that are used. */
export async function openVideo(file: Blob, o: { fps?: number; most?: number; film?: Film | null } = {}): Promise<VideoFile> {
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
  const width = v.videoWidth;
  const height = v.videoHeight;
  const middle = (i: number) => Math.min((i + 0.5) / fps, v.duration - 0.001);
  const jump = async (i: number): Promise<HTMLVideoElement> => {
    const time = middle(i);
    if (Math.abs(v.currentTime - time) < 1e-4) return v;
    const shown = LATE && 'requestVideoFrameCallback' in v ? new Promise<void>((r) => v.requestVideoFrameCallback(() => r())) : null;
    // the middle of a picture's time, so rounding can't land on its neighbour
    v.currentTime = time;
    if (!(await once(v, 'seeked', 8_000))) throw new VideoError('The video stopped being readable.');
    if (shown) await Promise.race([shown, new Promise((r) => setTimeout(r, 90))]);
    return v;
  };

  // the decoder doesn't know that a phone was held upright: turned here
  const turned = document.createElement('canvas');
  const turn = o.film?.turns ? turned.getContext('2d') : null;
  if (turn) {
    turned.width = width;
    turned.height = height;
  }
  const upright = (f: VideoFrame): CanvasImageSource => {
    if (!turn || !o.film) return f;
    const side = o.film.turns % 2 === 1;
    turn.setTransform(1, 0, 0, 1, width / 2, height / 2);
    turn.rotate((o.film.turns * Math.PI) / 2);
    turn.drawImage(f, side ? -height / 2 : -width / 2, side ? -width / 2 : -height / 2, side ? height : width, side ? width : height);
    return turned;
  };
  let stream: Stream | null = o.film && (await Stream.works(o.film)) ? new Stream(file, o.film) : null;
  if (stream)
    try {
      for (const i of [Math.min(count - 1, 3), Math.min(count - 1, Math.round(fps * 1.5))]) if (difference(upright(await stream.at(middle(i))), await jump(i)) > ALIKE) throw new Error('The decoder shows it differently.');
    } catch (e) {
      console.info('video: with the player,', (e as Error).message);
      stream.close();
      stream = null;
    }
  let at = -2;
  return {
    count,
    fps,
    seconds,
    fast: !!stream,
    player: v,
    width,
    height,
    async grab(i) {
      // the decoder only goes forward: for one step back the player is quicker
      const back = i === at - 1;
      at = i;
      if (stream && !back)
        try {
          return upright(await stream.at(middle(i)));
        } catch (e) {
          console.info('video: on with the player,', (e as Error).message);
          stream.close();
          stream = null;
        }
      return jump(i);
    },
    close() {
      stream?.close();
      close();
    },
  };
}
