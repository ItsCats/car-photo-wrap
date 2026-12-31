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
/** Usually one; a video keeps several busy. */
interface Helper {
  worker: Worker;
  jobs: number;
}
let crew: Helper[] = [];
let most = 1;
/** The model is on this device: more helpers don't each fetch it. */
let warm = false;
let seq = 0;
const waiting = new Map<number, (e: Error) => void>();

/** How many pictures may be looked at at the same time. Each takes about 60 MB while it lasts. */
export function carFinders(n: number): void {
  most = Math.max(1, n);
  for (const h of crew.slice(most)) if (!h.jobs) h.worker.terminate();
  crew = crew.filter((h, i) => i < most || h.jobs);
}

function giveUp(why: string): void {
  crew.forEach((h) => h.worker.terminate());
  crew = [];
  const all = [...waiting.values()];
  waiting.clear();
  all.forEach((no) => no(new Error(why)));
}

function get(): Helper {
  const free = [...crew].sort((a, b) => a.jobs - b.jobs)[0];
  return free && (!free.jobs || crew.length >= most || !warm) ? free : add();
}

function add(): Helper {
  const worker = new Worker(new URL('./findcar.worker.ts', import.meta.url), { type: 'module' });
  const fail = () => giveUp('The car finder could not start.');
  worker.addEventListener('error', fail);
  worker.addEventListener('messageerror', fail);
  const h = { worker, jobs: 0 };
  crew.push(h);
  return h;
}

const abs = (f: FinderFiles): FinderFiles => ({ modelUrl: new URL(f.modelUrl, document.baseURI).href, wasmUrl: new URL(f.wasmUrl, document.baseURI).href });
/** Gets every helper ready, so none has to load when it is needed. The very first time only one: the others would each fetch the model. */
export function readyFinders(files: FinderFiles): void {
  while (crew.length < (warm ? most : 1)) add();
  crew.forEach((h) => h.worker.postMessage({ files: abs(files) }));
}

/** `part`: look only at this part of the picture, so closer. `progress`: percent of the model fetched, the first time. */
export async function findCar(src: HTMLCanvasElement, files: FinderFiles, progress?: (percent: number) => void, part: Part = { x: 0, y: 0, w: 1, h: 1 }): Promise<Found> {
  const c = document.createElement('canvas');
  c.width = c.height = SIZE;
  const x = c.getContext('2d')!;
  x.imageSmoothingQuality = 'high';
  x.drawImage(src, part.x * src.width, part.y * src.height, part.w * src.width, part.h * src.height, 0, 0, SIZE, SIZE);
  const bitmap = await createImageBitmap(c);
  const helper = get();
  const w = helper.worker;
  helper.jobs++;
  const id = ++seq;
  return new Promise((ok, no) => {
    const end = () => {
      w.removeEventListener('message', on);
      waiting.delete(id);
      helper.jobs--;
    };
    const on = (e: MessageEvent) => {
      const m = e.data;
      if (m.id !== id) return;
      if (m.type === 'progress') {
        progress?.(m.percent);
        return;
      }
      end();
      if (m.type === 'done') {
        warm = true;
        ok({ mask: m.mask, size: m.size });
      }
      else {
        no(m.memory ? new FinderMemoryError() : new Error(m.message));
        // the engine can't be started twice in one worker: the next try gets a new one
        if (crew.includes(helper)) giveUp('The car finder was stopped.');
      }
    };
    waiting.set(id, no);
    w.addEventListener('message', on);
    w.postMessage({ id, bitmap, files: abs(files) }, [bitmap]);
  });
}

/** Gives the finder's memory back (about 60 MB on a phone). The next picture starts it again from the copy kept on the device. */
export function stopCarFinder(): void {
  giveUp('The car finder was stopped.');
}
