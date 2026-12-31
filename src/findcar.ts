/** Asks the car finder (findcar.worker.ts) which part of a picture is the car. Runs in a worker, so the page stays smooth. */

/** Where the finder's two files are served from. */
export interface FinderFiles {
  /** `models/u2netp.onnx` from this repository. */
  modelUrl: string;
  /** `ort-wasm-simd-threaded.wasm` from the onnxruntime-web package. */
  wasmUrl: string;
}

/** A part of the picture, as shares of its width and height. */
export interface Part {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface Found {
  /** How surely each of size x size spots is the car, 0..1. The picture (or the part) is squeezed into a square. */
  mask: Float32Array;
  size: number;
}

/** The device didn't have the memory for the finder. Closing other tabs or apps helps. */
export class FinderMemoryError extends Error {
  constructor() {
    super('This device has too little free memory for the car finder right now.');
  }
}

const SIZE = 320;
let worker: Worker | null = null;
let seq = 0;
const waiting = new Map<number, (e: Error) => void>();

function giveUp(why: string): void {
  worker?.terminate();
  worker = null;
  const all = [...waiting.values()];
  waiting.clear();
  all.forEach((no) => no(new Error(why)));
}

function get(): Worker {
  if (worker) return worker;
  worker = new Worker(new URL('./findcar.worker.ts', import.meta.url), { type: 'module' });
  const fail = () => giveUp('The car finder could not start.');
  worker.addEventListener('error', fail);
  worker.addEventListener('messageerror', fail);
  return worker;
}

/** `part`: look only at this part of the picture, so closer. `progress`: percent of the model fetched, the first time. */
export async function findCar(src: HTMLCanvasElement, files: FinderFiles, progress?: (percent: number) => void, part: Part = { x: 0, y: 0, w: 1, h: 1 }): Promise<Found> {
  const c = document.createElement('canvas');
  c.width = c.height = SIZE;
  const x = c.getContext('2d')!;
  x.imageSmoothingQuality = 'high';
  x.drawImage(src, part.x * src.width, part.y * src.height, part.w * src.width, part.h * src.height, 0, 0, SIZE, SIZE);
  const bitmap = await createImageBitmap(c);
  const w = get();
  const id = ++seq;
  return new Promise((ok, no) => {
    const end = () => {
      w.removeEventListener('message', on);
      waiting.delete(id);
    };
    const on = (e: MessageEvent) => {
      const m = e.data;
      if (m.id !== id) return;
      if (m.type === 'progress') {
        progress?.(m.percent);
        return;
      }
      end();
      if (m.type === 'done') ok({ mask: m.mask, size: m.size });
      else {
        no(m.memory ? new FinderMemoryError() : new Error(m.message));
        // the engine can't be started twice in one worker: the next try gets a new one
        if (worker === w) giveUp('The car finder was stopped.');
      }
    };
    waiting.set(id, no);
    w.addEventListener('message', on);
    const abs = (u: string) => new URL(u, document.baseURI).href;
    w.postMessage({ id, bitmap, files: { modelUrl: abs(files.modelUrl), wasmUrl: abs(files.wasmUrl) } }, [bitmap]);
  });
}

/** Gives the finder's memory back (about 60 MB on a phone). The next picture starts it again from the copy kept on the device. */
export function stopCarFinder(): void {
  giveUp('The car finder was stopped.');
}
