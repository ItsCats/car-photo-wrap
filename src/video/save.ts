/** Turns drawn pictures into an MP4 file with the browser's own encoder. */
import { writeMp4, type Picture, type Sound } from './mp4';

const KINDS = ['avc1.640033', 'avc1.640028', 'avc1.4d0028', 'avc1.42e028', 'avc1.42e01f'];
const setup = (codec: string, width: number, height: number, fps: number, bitrate: number): VideoEncoderConfig => ({ codec, width, height, bitrate, framerate: fps, avc: { format: 'avc' }, latencyMode: 'quality' });

async function pick(width: number, height: number, fps: number, bitrate: number): Promise<VideoEncoderConfig | null> {
  if (typeof VideoEncoder === 'undefined') return null;
  for (const codec of KINDS) {
    const c = setup(codec, width, height, fps, bitrate);
    if ((await VideoEncoder.isConfigSupported(c).catch(() => null))?.supported) return c;
  }
  return null;
}
/** Whether this browser can make videos. */
export const canSaveVideo = async (): Promise<boolean> => !!(await pick(1280, 720, 30, 6e6));

export interface SaveInput {
  width: number;
  height: number;
  fps: number;
  count: number;
  /** Draws picture `i`; the canvas is read before the next one is asked for. */
  draw(i: number): Promise<HTMLCanvasElement>;
  sound?: { from: Blob; info: Sound; seconds: number } | null;
  onProgress?: (share: number) => void;
  signal?: AbortSignal;
}

export async function saveVideo(o: SaveInput): Promise<Blob> {
  // encoders want even sizes
  const width = o.width & ~1;
  const height = o.height & ~1;
  const config = await pick(width, height, o.fps, Math.round(Math.max(4e6, width * height * o.fps * 0.16)));
  if (!config) throw new Error("This browser can't make videos. A newer one can.");
  const pictures: Picture[] = [];
  let about: Uint8Array<ArrayBuffer> | null = null;
  let failed: Error | null = null;
  const encoder = new VideoEncoder({
    output: (chunk, meta) => {
      const data = new Uint8Array(chunk.byteLength);
      chunk.copyTo(data);
      pictures.push({ data, time: chunk.timestamp, key: chunk.type === 'key' });
      const d = meta?.decoderConfig?.description;
      if (d && !about) about = new Uint8Array(ArrayBuffer.isView(d) ? d.buffer.slice(d.byteOffset, d.byteOffset + d.byteLength) as ArrayBuffer : (d as ArrayBuffer).slice(0));
    },
    error: (e) => {
      failed = e;
    },
  });
  encoder.configure(config);
  try {
    for (let i = 0; i < o.count; i++) {
      o.signal?.throwIfAborted();
      if (failed) throw failed;
      const frame = new VideoFrame(await o.draw(i), { timestamp: Math.round((i * 1e6) / o.fps), duration: Math.round(1e6 / o.fps), visibleRect: { x: 0, y: 0, width, height } });
      encoder.encode(frame, { keyFrame: i % Math.round(o.fps * 2) === 0 });
      frame.close();
      // never more than a few waiting: each one is a whole picture in memory
      while (encoder.encodeQueueSize > 4 && !failed)
        await new Promise<void>((r) => {
          const on = () => {
            clearTimeout(stop);
            r();
          };
          const stop = setTimeout(on, 50);
          encoder.addEventListener('dequeue', on, { once: true });
        });
      o.onProgress?.((i + 1) / o.count);
    }
    await encoder.flush();
    if (failed) throw failed;
  } finally {
    if (encoder.state !== 'closed') encoder.close();
  }
  if (!pictures.length || !about) throw new Error('The browser made an empty video.');
  return writeMp4({ width, height, fps: o.fps, pictures, setup: about, sound: o.sound });
}
