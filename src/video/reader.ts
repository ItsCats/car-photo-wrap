/**
 * Steps through a video file picture by picture: with the browser's decoder where it can (stream.ts), else with its
 * player, which reads whatever the browser plays but takes its time. Either will do alone: a phone that saves power may
 * not let the player start, and some browsers decode less than they play.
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
  /** The player itself, for showing it at its own speed; null when it won't start. `grab` finds its place again afterwards. */
  readonly player: HTMLVideoElement | null;
  close(): void;
}

/** `hevc`: the way iPhones record, which this browser doesn't know. */
export class VideoError extends Error {
  constructor(readonly problem: 'hevc' | 'unknown', readonly detail = '') {
    super(
      problem === 'hevc'
        ? "This browser can't play iPhone videos (HEVC). Open this page in Chrome, Edge or Safari instead."
        : `This browser can't play this video${detail && ` (${detail})`}. Try another browser, or an MP4 video.`,
    );
  }
}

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

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** `fps`: pictures a second to step at, and `film` (see `videoInfo` in mp4.ts); `most`: seconds of it that are used. */
export async function openVideo(file: Blob, o: { fps?: number; most?: number; film?: Film | null } = {}): Promise<VideoFile> {
  const film = o.film && (await Stream.works(o.film)) ? o.film : null;
  const v = document.createElement('video');
  const url = URL.createObjectURL(file);
  v.muted = true;
  v.playsInline = true;
  v.preload = 'auto';
  // in the page, though not to be seen: some phones stop a player that isn't
  v.style.cssText = 'position:fixed;left:0;top:0;width:2px;height:2px;opacity:0;pointer-events:none';
  v.setAttribute('aria-hidden', 'true');
  document.body.append(v);
  v.src = url;
  const putAway = () => {
    v.pause();
    v.remove();
    v.removeAttribute('src');
    v.load();
    URL.revokeObjectURL(url);
  };
  // started at once, while the tap that chose the file still counts: phones only get a video's pictures ready then
  const started = v.play().catch(() => undefined);
  let player: HTMLVideoElement | null = v;
  if (v.readyState < 1 && !(await once(v, 'loadedmetadata', film ? 5_000 : 20_000))) player = null;
  if (player) {
    await Promise.race([started, wait(2_500)]);
    v.pause();
    if (v.readyState < 2) await once(v, 'loadeddata', film ? 3_000 : 10_000);
    if (v.readyState < 2 || !v.videoWidth || v.error) player = null;
  }
  if (!player && !film) {
    const why = v.error ? `${v.error.code}` : 'no answer';
    putAway();
    throw new VideoError(o.film && /^h[ev]/.test(o.film.codec) ? 'hevc' : 'unknown', why);
  }
  if (player && !Number.isFinite(v.duration)) {
    // recordings made in a browser don't say how long they are: go to the end to find out
    v.currentTime = 1e7;
    await once(v, 'durationchange', 5_000);
  }
  const fps = o.fps ?? 30;
  const length = player ? v.duration : film!.seconds;
  const seconds = Math.min(length, o.most ?? Infinity);
  const count = Math.max(1, Math.floor(seconds * fps + 0.01));
  const width = player ? v.videoWidth : film!.width;
  const height = player ? v.videoHeight : film!.height;
  const middle = (i: number) => Math.min((i + 0.5) / fps, length - 0.001);

  const jump = async (i: number): Promise<HTMLVideoElement> => {
    const time = middle(i);
    if (Math.abs(v.currentTime - time) < 1e-4) return v;
    const shown = LATE && 'requestVideoFrameCallback' in v ? new Promise<void>((r) => v.requestVideoFrameCallback(() => r())) : null;
    // the middle of a picture's time, so rounding can't land on its neighbour
    v.currentTime = time;
    if (!(await once(v, 'seeked', 8_000))) throw new VideoError('unknown', 'stopped');
    if (shown) await Promise.race([shown, wait(90)]);
    return v;
  };

  // the decoder doesn't know that a phone was held upright: turned here
  const turned = document.createElement('canvas');
  const turn = film?.turns ? turned.getContext('2d') : null;
  if (turn) {
    turned.width = width;
    turned.height = height;
  }
  const upright = (f: VideoFrame): CanvasImageSource => {
    if (!turn || !film) return f;
    const side = film.turns % 2 === 1;
    turn.setTransform(1, 0, 0, 1, width / 2, height / 2);
    turn.rotate((film.turns * Math.PI) / 2);
    turn.drawImage(f, side ? -height / 2 : -width / 2, side ? -width / 2 : -height / 2, side ? height : width, side ? width : height);
    return turned;
  };
  let stream: Stream | null = film ? new Stream(file, film) : null;
  if (stream && player)
    try {
      for (const i of [Math.min(count - 1, 3), Math.min(count - 1, Math.round(fps * 1.5))]) {
        const mine = upright(await stream.at(middle(i)));
        const its = await jump(i).catch(() => null);
        if (!its) {
          // the player can't find its way about: do without it
          player = null;
          break;
        }
        if (difference(mine, its) > ALIKE) throw new Error('The decoder shows it differently.');
      }
    } catch (e) {
      console.info('video: with the player,', (e as Error).message);
      stream.close();
      stream = null;
    }
  if (stream && !player) console.info('video: without the player');
  let at = -2;
  return {
    count,
    fps,
    seconds,
    fast: !!stream,
    player,
    width,
    height,
    async grab(i) {
      // the decoder only goes forward: for one step back the player is quicker
      const back = i === at - 1 && player;
      at = i;
      if (stream && !back)
        try {
          return upright(await stream.at(middle(i)));
        } catch (e) {
          stream.close();
          stream = null;
          if (!player) throw new VideoError('unknown', (e as Error).message);
          console.info('video: on with the player,', (e as Error).message);
        }
      return jump(i);
    },
    close() {
      stream?.close();
      putAway();
    },
  };
}
