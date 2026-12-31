import * as THREE from 'three';
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import wasmUrl from 'onnxruntime-web/ort-wasm-simd-threaded.wasm?url';
import modelUrl from '../models/u2netp.onnx?url';
import { canSaveVideo, closeCamera, createPhotoWrap, FinderMemoryError, focal35, focalPx, LIVE_LENS, liveSupported, openCamera, readCar, stopCarFinder, type Car, type Corner, type FitOptions, type LiveRun, type PhotoFit, type PhotoWrap, type WrappedVideo } from '../src/index';
import { drawArt, type Sheet } from './art';
import { $, breathe, say } from './dom';
import { MUSTANG } from './mustang';
import { openOwnCar, type OwnCar } from './owncar';
import { drawCar } from './showcase';

const view = $<HTMLCanvasElement>('view');
const pen = view.getContext('2d')!;
const CORNER: Record<Corner, string> = { frontL: "the front, the car's left side", frontR: "the front, the car's right side", rearL: "the rear, the car's left side", rearR: "the rear, the car's right side", sideL: "the car's left side", sideR: "the car's right side" };
const SAMPLE_CREDIT = 'Sample car: "Ford Mustang GT 2019" by broawz.n.nove on Sketchfab, CC BY 4.0, modified. Sample photo: a rendering of it in a Poly Haven scene (CC0).';

let renderer: THREE.WebGLRenderer;
let wrap: PhotoWrap;
let mustang: Car;
let photo: HTMLCanvasElement | null = null;
/** The photo is the page's own, not the person's. */
let isSample = true;
let lens: number | undefined;
let fit: PhotoFit | null = null;
let camera: HTMLVideoElement | null = null;
/** A video file with the wrap on, and the file it came from. */
let film: WrappedVideo | null = null;
let filmFile: Blob | null = null;
let playing: { stop(): void } | null = null;
let hiding = false;
/** What was made last, kept for the share button. */
let made: File | null = null;
let live: LiveRun | null = null;
let job: AbortController | null = null;

const stage = view.parentElement!;
const show = (c: HTMLCanvasElement) => {
  stage.classList.remove('light');
  if (view.width !== c.width || view.height !== c.height) {
    view.width = c.width;
    view.height = c.height;
  }
  pen.drawImage(c, 0, 0);
};
const look = () => ({ gain: $<HTMLInputElement>('gain').valueAsNumber, keep: $<HTMLInputElement>('keep').valueAsNumber });
const redraw = () => {
  if (photo && fit && !live) show(wrap.draw(photo, fit, look()));
};
const ready = (on: boolean) => {
  $<HTMLFieldSetElement>('after').disabled = !on;
};

/** Goes up with everything the person starts: what finishes later than that is dropped. */
let turn = 0;
/** Drops whatever is still being opened or looked for. */
function cancel(): void {
  turn++;
  const was = job;
  job = null;
  was?.abort();
}

/** Puts the video away. */
function endFilm(): void {
  playing?.stop();
  playing = null;
  film?.close();
  film = filmFile = null;
  setSaved(null);
  $('save').textContent = 'Save the picture';
}

function setSaved(file: File | null): void {
  made = file;
  $('share').hidden = !file || !navigator.canShare?.({ files: [file] });
}

function endLive(): void {
  live?.stop();
  live = null;
  closeCamera(camera);
  camera = null;
}

/** Puts another 3D car behind the photo. */
function setCar(car: Car, sheets: Sheet[], name: string, credit: string): Map<string, HTMLCanvasElement> {
  cancel();
  endLive();
  const again = filmFile;
  endFilm();
  filmFile = again; // it is followed anew with the other car
  wrap?.dispose();
  wrap = createPhotoWrap(renderer, car, { modelUrl, wasmUrl });
  const art = drawArt(sheets);
  wrap.setArt(art);
  fit = null;
  ready(false);
  $('carName').textContent = name;
  $('credit').textContent = credit;
  $('which').hidden = true;
  return art;
}

// ------------------------------------------------------------------ the photo

/** Finds the car in `photo` and draws the wrap. When it could be either way round, asks. */
async function find(more: FitOptions = {}): Promise<boolean> {
  if (!photo) return false;
  cancel();
  const mine = (job = new AbortController());
  $('which').hidden = true;
  ready(false);
  show(photo);
  say('Looking for the car');
  try {
    const got = await wrap.fit(photo, { focalPx: lens, stretch: $<HTMLInputElement>('other').checked, signal: mine.signal, onProgress: (p) => mine === job && say(`Fetching the car finder: ${p}%`), ...more });
    if (mine !== job) return false;
    fit = got;
    if (!got) {
      say($<HTMLInputElement>('other').checked ? "Couldn't line up the car. Try a photo with the whole car in it." : "Couldn't line up the car. If it's a different model than the 3D car, tick the box under the photo.");
      return false;
    }
    view.setAttribute('aria-label', 'The car in the photo with the wrap on it');
    say('');
    redraw();
    ready(true);
    if (!got.sure && got.rival) {
      say('Which way does the car face?');
      $('which').hidden = false;
      $('which').replaceChildren(
        ...[got.corner, got.rival].map((c) => {
          const b = document.createElement('button');
          b.textContent = `Taken from ${CORNER[c]}`;
          b.onclick = () => void find({ corner: c });
          return b;
        }),
      );
    }
    return true;
  } catch (e) {
    if (mine === job) {
      console.warn(e);
      say(e instanceof FinderMemoryError ? 'There is too little memory free for the car finder. Close some tabs and other apps, then try the photo again.' : `That didn't work: ${(e as Error).message}`);
    }
    return false;
  }
}

async function usePhoto(file: Blob, sample = false): Promise<void> {
  cancel();
  endLive();
  endFilm();
  const mine = turn;
  say('Opening the photo');
  try {
    const img = await createImageBitmap(file);
    const k = Math.min(1, 2400 / Math.max(img.width, img.height));
    const c = document.createElement('canvas');
    c.width = Math.round(img.width * k);
    c.height = Math.round(img.height * k);
    c.getContext('2d')!.drawImage(img, 0, 0, c.width, c.height);
    img.close();
    const mm = focal35(new Uint8Array(await file.slice(0, 1 << 17).arrayBuffer()));
    if (mine !== turn) return;
    photo = c;
    isSample = sample;
    lens = mm ? focalPx(mm, c.width, c.height) : undefined;
  } catch {
    if (mine === turn) say("This file can't be opened as a picture.");
    return;
  }
  await find();
}
async function useSample(): Promise<void> {
  const mine = turn;
  const file = await (await fetch('./sample.jpg')).blob();
  if (mine === turn) await usePhoto(file, true);
}

async function useCamera(): Promise<void> {
  cancel();
  endLive();
  endFilm();
  const mine = turn;
  say('Starting the camera');
  try {
    const v = await openCamera();
    if (mine !== turn) {
      closeCamera(v);
      return;
    }
    camera = v;
  } catch (e) {
    if (mine !== turn) return;
    say((e as Error).name === 'NotAllowedError' ? 'The camera was not allowed.' : "The camera couldn't be started.");
    return;
  }
  const v = camera!;
  ready(false);
  say('Point the camera at the whole car, then tap the picture');
  const preview = () => {
    if (camera !== v || live || v.paused) return;
    if (view.width !== v.videoWidth || view.height !== v.videoHeight) {
      view.width = v.videoWidth;
      view.height = v.videoHeight;
    }
    pen.drawImage(v, 0, 0);
    requestAnimationFrame(preview);
  };
  preview();
  view.onclick = async () => {
    if (camera !== v || live || v.paused) return;
    photo = document.createElement('canvas');
    photo.width = v.videoWidth;
    photo.height = v.videoHeight;
    photo.getContext('2d')!.drawImage(v, 0, 0);
    isSample = false;
    lens = undefined;
    v.pause();
    const found = await find({ lens: [LIVE_LENS, 0.1] });
    if (camera !== v) return;
    if (!found || !fit) {
      // try again from another spot
      await v.play().catch(() => undefined);
      preview();
      return;
    }
    view.onclick = null;
    live = wrap.follow(v, photo, fit, {
      ...look(),
      onFrame: (c, seen) => {
        show(c);
        say(seen ? '' : 'Point the camera back at the car');
      },
      onNews: (n) => say(n === 'turned' ? 'Turn the phone back' : 'The camera stopped. Start it again.'),
    });
    await v.play();
  };
}

// ------------------------------------------------------------------ a video

const left = (share: number, since: number) => {
  const s = Math.round(((performance.now() - since) / 1000 / share) * (1 - share));
  return share < 0.15 ? '' : s > 90 ? `, about ${Math.round(s / 60)} minutes left` : `, about ${Math.max(1, s)} seconds left`;
};
/** Runs something long, with a Stop button. Undefined when it was stopped. */
async function long<T>(work: (signal: AbortSignal) => Promise<T>): Promise<T | undefined> {
  cancel();
  const mine = (job = new AbortController());
  $('working').hidden = false;
  ready(false);
  try {
    return await work(mine.signal);
  } catch (e) {
    if (mine === job) {
      console.warn(e);
      say(e instanceof FinderMemoryError ? 'There is too little memory free for the car finder. Close some tabs and other apps, then try again.' : (e as Error).message);
    }
    return undefined;
  } finally {
    if (mine === job || !job) $('working').hidden = true;
  }
}

function playFilm(): void {
  if (!film) return;
  playing = film.play(() => ({ ...look(), show: hiding ? 0 : 1 }), show);
  ready(true);
}

async function useVideo(file: Blob): Promise<void> {
  cancel();
  endLive();
  endFilm();
  photo = null;
  fit = null;
  isSample = false;
  filmFile = file;
  $('which').hidden = true;
  say('Opening the video');
  const since = performance.now();
  const got = await long((signal) => wrap.video(file, { stretch: $<HTMLInputElement>('other').checked, signal, onSeen: (picture) => !signal.aborted && show(picture), onProgress: (s) => !signal.aborted && say(`Following the car: ${Math.round(s * 100)}%${left(s, since)}`) }));
  if (got === undefined) return;
  if (!got) {
    say("No car could be followed in this video. Try one where the whole car can be seen, or tick the box if it's a different model.");
    return;
  }
  film = got;
  view.setAttribute('aria-label', 'Your video with the wrap on the car');
  $('save').textContent = 'Save the video';
  say('');
  playFilm();
}

async function saveFilm(): Promise<void> {
  if (!film) return;
  if (!(await canSaveVideo())) {
    say("This browser can't make videos. A newer one can.");
    return;
  }
  const from = film;
  const since = performance.now();
  setSaved(null);
  const done = await long((signal) => from.save({ ...look(), show: 1 }, { signal, onProgress: (s) => !signal.aborted && say(`Making the video: ${Math.round(s * 100)}%${left(s, since)}`) }));
  if (film !== from) return;
  if (done) {
    const file = new File([done], 'my-car-wrap.mp4', { type: 'video/mp4' });
    setSaved(file);
    say('Your video is ready.');
    keep(file);
  }
  playFilm();
}

// ------------------------------------------------------------------ the 3D car

function useOwnCar(own: OwnCar): void {
  const sheets = own.panels.map((p): Sheet => ({ id: p.id, widthM: p.widthM, heightM: p.heightM, front: p.edges.left === 'front' ? 'left' : p.edges.right === 'front' ? 'right' : null }));
  const c = own.credit;
  const art = setCar(own.car, sheets, own.name, c ? `3D car: "${c.title}" by ${c.author}, ${c.license}.` : '');
  $('sampleCar').hidden = false;
  $('sample').hidden = true; // it is a photo of the Mustang
  $('fitNote').hidden = true;
  if (filmFile) {
    void useVideo(filmFile);
    return;
  }
  if (photo && !isSample) {
    void find();
    return;
  }
  // the sample photo is of a Mustang: show the car itself until there is a photo of it
  photo = null;
  const k = stage.clientWidth / stage.clientHeight;
  show(drawCar(renderer, own, art, Math.round(1200 * Math.max(1, k)), Math.round(1200 / Math.min(1, k))));
  stage.classList.add('light');
  view.setAttribute('aria-label', 'Your 3D car with the design on it');
  say('Your car is ready. Now choose a photo or video of it.');
}

async function useMustang(): Promise<void> {
  setCar(mustang, MUSTANG.sheets, `${MUSTANG.name}, the sample`, SAMPLE_CREDIT);
  $('sampleCar').hidden = true;
  $('sample').hidden = false;
  $('fitNote').hidden = false;
  if (filmFile) await useVideo(filmFile);
  else if (photo && !isSample) await find();
  else await useSample();
}

async function start(): Promise<void> {
  renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
  const gltf = await new GLTFLoader().setDRACOLoader(new DRACOLoader()).loadAsync(MUSTANG.file);
  mustang = readCar(gltf.scene, { panels: MUSTANG.panels, glass: MUSTANG.glass });
  for (const id of ['ownCar', 'pick', 'sample']) $<HTMLButtonElement>(id).disabled = false;
  $<HTMLButtonElement>('live').disabled = !liveSupported();
  await useMustang();
}

const openCarFiles = (files: File[]) => {
  cancel();
  endLive();
  void openOwnCar(files, useOwnCar);
};
const picker = (button: string, input: string, use: (files: File[]) => void) => {
  $(button).onclick = () => $(input).click();
  $<HTMLInputElement>(input).onchange = (e) => {
    const box = e.target as HTMLInputElement;
    const files = [...(box.files ?? [])];
    box.value = '';
    if (files.length) use(files);
  };
};
picker('ownCar', 'carFile', openCarFiles);
const isVideo = (f: File) => f.type.startsWith('video/') || /\.(mp4|mov|m4v|webm)$/i.test(f.name);
const openFile = (f: File) => void (isVideo(f) ? useVideo(f) : usePhoto(f));
picker('pick', 'file', (f) => openFile(f[0]));
$('sampleCar').onclick = () => void useMustang();
$('sample').onclick = () => void useSample();
$('live').onclick = () => void useCamera();
$('other').onchange = () => {
  if (filmFile) void useVideo(filmFile);
  else if (photo && !live) void find();
};
$('stop').onclick = () => {
  cancel();
  $('working').hidden = true;
  say('Stopped.');
  if (film) playFilm();
};
$('gain').oninput = $('keep').oninput = redraw;

const bare = (on: boolean) => () => {
  hiding = on;
  if (photo && fit && !live) show(on ? photo : wrap.draw(photo, fit, look()));
};
$('compare').onpointerdown = bare(true);
$('compare').onkeydown = (e) => {
  if (e.key === ' ' || e.key === 'Enter') bare(true)();
};
for (const n of ['pointerup', 'pointerleave', 'pointercancel', 'keyup', 'blur'] as const) $('compare').addEventListener(n, bare(false));
$('compare').addEventListener('contextmenu', (e) => e.preventDefault());

/** Hands a file to the browser's downloads. */
function keep(file: File): void {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(file);
  a.download = file.name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 60_000);
}
$('save').onclick = () => {
  if (film) {
    void saveFilm();
    return;
  }
  view.toBlob(
    (b) => {
      if (!b) return;
      const file = new File([b], 'my-car-wrap.jpg', { type: 'image/jpeg' });
      setSaved(file);
      keep(file);
    },
    'image/jpeg',
    0.92,
  );
};
$('share').onclick = () => {
  if (made) void navigator.share({ files: [made] }).catch(() => undefined);
};

// a photo, a video or a 3D car dropped anywhere on the page
window.addEventListener('dragover', (e) => {
  e.preventDefault();
  document.body.classList.add('drop');
});
window.addEventListener('dragleave', (e) => {
  if (!e.relatedTarget) document.body.classList.remove('drop');
});
window.addEventListener('drop', (e) => {
  e.preventDefault();
  document.body.classList.remove('drop');
  const files = [...(e.dataTransfer?.files ?? [])];
  if (!files.length || $<HTMLButtonElement>('ownCar').disabled || !$('check').hidden) return;
  if (files.length === 1 && (files[0].type.startsWith('image/') || isVideo(files[0]))) openFile(files[0]);
  else openCarFiles(files);
});
window.addEventListener('pagehide', () => {
  endLive();
  stopCarFinder();
});

Object.assign(window, { demo: { fit: () => fit, live: () => live, film: () => film } }); // for tests
void breathe()
  .then(start)
  .catch((e) => {
    console.error(e);
    say(`The page couldn't start: ${(e as Error).message}`);
  });
