/**
 * Gives a video's pictures one after the other straight from the browser's decoder. Many times faster than asking the
 * player to jump to each one, because the decoder works ahead while the last picture is still being looked at.
 */
import type { Film } from './mp4';

const AHEAD = 8; // pictures decoded in advance: each holds a whole picture in memory
const BLOCK = 3e6; // bytes of the file read at a time

export class Stream {
  private decoder: VideoDecoder | null = null;
  private ready: VideoFrame[] = [];
  private now: VideoFrame | null = null;
  private next = 0;
  private flushed = false;
  private done = false;
  private failed: Error | null = null;
  private wake: (() => void) | null = null;
  private block: { at: number; data: Uint8Array } = { at: 0, data: new Uint8Array(0) };

  constructor(private file: Blob, private film: Film) {}

  /** Whether this browser decodes it at all. */
  static async works(film: Film): Promise<boolean> {
    if (typeof VideoDecoder === 'undefined') return false;
    return !!(await VideoDecoder.isConfigSupported({ codec: film.codec, description: film.setup }).catch(() => null))?.supported;
  }

  private stir(): void {
    const w = this.wake;
    this.wake = null;
    w?.();
  }

  private restart(time: number): void {
    this.drop();
    const { pieces } = this.film;
    let from = 0;
    pieces.forEach((p, i) => {
      if (p.key && p.time <= time) from = i;
    });
    this.next = from;
    this.flushed = this.done = false;
    this.failed = null;
    const decoder = new VideoDecoder({
      output: (f) => {
        if (this.decoder !== decoder) f.close();
        else {
          // nearly always in order already
          let i = this.ready.length;
          while (i > 0 && this.ready[i - 1].timestamp > f.timestamp) i--;
          this.ready.splice(i, 0, f);
        }
        this.stir();
      },
      error: (e) => {
        if (this.decoder === decoder) this.failed = e;
        this.stir();
      },
    });
    decoder.configure({ codec: this.film.codec, description: this.film.setup });
    this.decoder = decoder;
  }

  private async bytes(at: number, size: number): Promise<Uint8Array> {
    const b = this.block;
    if (at < b.at || at + size > b.at + b.data.length) this.block = { at, data: new Uint8Array(await this.file.slice(at, at + Math.max(size, BLOCK)).arrayBuffer()) };
    const o = at - this.block.at;
    return this.block.data.subarray(o, o + size);
  }

  /** Keeps the decoder busy. */
  private async feed(): Promise<void> {
    const { pieces } = this.film;
    const decoder = this.decoder!;
    while (this.next < pieces.length && this.ready.length + decoder.decodeQueueSize < AHEAD && !this.failed) {
      const p = pieces[this.next++];
      const data = await this.bytes(p.at, p.size);
      if (this.decoder !== decoder) return;
      decoder.decode(new EncodedVideoChunk({ type: p.key ? 'key' : 'delta', timestamp: p.time, data }));
    }
    if (this.next >= pieces.length && !this.flushed) {
      this.flushed = true;
      void decoder.flush().then(
        () => {
          if (this.decoder === decoder) this.done = true;
          this.stir();
        },
        () => this.stir(),
      );
    }
  }

  /** The picture shown at a time, in seconds. It stays good until the next call. */
  async at(seconds: number): Promise<VideoFrame> {
    const time = seconds * 1e6 + 50;
    if (!this.decoder || (this.now && time < this.now.timestamp) || (this.now && time > this.now.timestamp + 3e6)) this.restart(time);
    for (;;) {
      while (this.ready.length && (this.ready[0].timestamp <= time || !this.now)) {
        this.now?.close();
        this.now = this.ready.shift()!;
      }
      if (this.failed) throw this.failed;
      await this.feed();
      // sure of it only once a later one is there, or there are no more
      if (this.now && ((this.ready.length && this.ready[0].timestamp > time) || (this.done && !this.ready.length))) return this.now;
      if (this.ready.length && this.ready[0].timestamp <= time) continue;
      const waited = await new Promise<boolean>((ok) => {
        const stop = setTimeout(() => ok(false), 4000);
        this.wake = () => {
          clearTimeout(stop);
          ok(true);
        };
        if (this.ready.length || this.failed || this.done) this.stir();
      });
      if (!waited) throw new Error('The decoder stopped answering.');
      if (this.done && !this.ready.length && !this.now) throw new Error('The decoder gave no pictures.');
    }
  }

  private drop(): void {
    const d = this.decoder;
    this.decoder = null;
    if (d && d.state !== 'closed') d.close();
    this.now?.close();
    this.now = null;
    this.ready.forEach((f) => f.close());
    this.ready = [];
  }
  close(): void {
    this.drop();
    this.block = { at: 0, data: new Uint8Array(0) };
  }
}
