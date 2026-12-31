import * as THREE from 'three';
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import dracoUrl from 'three/examples/jsm/libs/draco/gltf/draco_decoder.js?url';
import wasmUrl from 'onnxruntime-web/ort-wasm-simd-threaded.wasm?url';
import modelUrl from '../models/u2netp.onnx?url';
import { closeCamera, createPhotoWrap, focal35, focalPx, LIVE_LENS, liveSupported, openCamera, readCar, stopCarFinder, type Corner, type FitOptions, type LiveRun, type PhotoFit, type PhotoWrap } from '../src/index';
import { drawArt, PANELS } from './art';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const view = $<HTMLCanvasElement>('view');
const pen = view.getContext('2d')!;
const say = (text: string) => {
  $('status').textContent = text;
};
const CORNER: Record<Corner, string> = { frontL: "the front, the car's left side", frontR: "the front, the car's right side", rearL: "the rear, the car's left side", rearR: "the rear, the car's right side", sideL: "the car's left side", sideR: "the car's right side" };

let wrap: PhotoWrap;
let photo: HTMLCanvasElement | null = null;
let lens: number | undefined;
let fit: PhotoFit | null = null;
let video: HTMLVideoElement | null = null;
let live: LiveRun | null = null;
let job: AbortController | null = null;

const show = (c: HTMLCanvasElement) => {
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

function endLive(): void {
  live?.stop();
  live = null;
  closeCamera(video);
  video = null;
}

/** Finds the car in `photo` and draws the wrap. When it could be either way round, asks. */
async function find(more: FitOptions = {}): Promise<boolean> {
  if (!photo) return false;
  job?.abort();
  const mine = (job = new AbortController());
  $('which').hidden = true;
  $<HTMLFieldSetElement>('after').disabled = true;
  show(photo);
  say('Looking for the car');
  try {
    const got = await wrap.fit(photo, { focalPx: lens, stretch: $<HTMLInputElement>('other').checked, signal: mine.signal, onProgress: (p) => say(`Fetching the car finder: ${p}%`), ...more });
    if (mine !== job) return false;
    fit = got;
    if (!got) {
      say("Couldn't line up a car. Try a photo with the whole car in it, or tick the box if it's another model.");
      return false;
    }
    view.setAttribute('aria-label', 'The car in the photo with the wrap on it');
    say('');
    redraw();
    $<HTMLFieldSetElement>('after').disabled = false;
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
    if (mine === job) say(`That didn't work: ${(e as Error).message}`);
    return false;
  }
}

async function usePhoto(file: Blob): Promise<void> {
  endLive();
  say('Opening the photo');
  try {
    const img = await createImageBitmap(file);
    const k = Math.min(1, 2400 / Math.max(img.width, img.height));
    photo = document.createElement('canvas');
    photo.width = Math.round(img.width * k);
    photo.height = Math.round(img.height * k);
    photo.getContext('2d')!.drawImage(img, 0, 0, photo.width, photo.height);
    img.close();
    const mm = focal35(new Uint8Array(await file.slice(0, 1 << 17).arrayBuffer()));
    lens = mm ? focalPx(mm, photo.width, photo.height) : undefined;
  } catch {
    say("This file can't be opened as a picture.");
    return;
  }
  await find();
}

async function useCamera(): Promise<void> {
  endLive();
  say('Starting the camera');
  try {
    video = await openCamera();
  } catch (e) {
    say((e as Error).name === 'NotAllowedError' ? 'The camera was not allowed.' : "The camera couldn't be started.");
    return;
  }
  const v = video;
  say('Point the camera at the whole car, then tap the picture');
  const preview = () => {
    if (video !== v || live) return;
    if (view.width !== v.videoWidth || view.height !== v.videoHeight) {
      view.width = v.videoWidth;
      view.height = v.videoHeight;
    }
    pen.drawImage(v, 0, 0);
    requestAnimationFrame(preview);
  };
  preview();
  view.onclick = async () => {
    if (video !== v || live) return;
    view.onclick = null;
    photo = document.createElement('canvas');
    photo.width = v.videoWidth;
    photo.height = v.videoHeight;
    photo.getContext('2d')!.drawImage(v, 0, 0);
    lens = undefined;
    v.pause();
    if (!(await find({ lens: [LIVE_LENS, 0.1] })) || !fit || video !== v) return;
    live = wrap.follow(v, photo, fit, {
      ...look(),
      onFrame: (c, found) => {
        show(c);
        say(found ? '' : 'Point the camera back at the car');
      },
      onNews: (n) => say(n === 'turned' ? 'Turn the phone back' : 'The camera stopped. Start it again.'),
    });
    await v.play();
  };
}

async function start(): Promise<void> {
  const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
  const draco = new DRACOLoader().setDecoderConfig({ type: 'js' }).setDecoderPath(dracoUrl.slice(0, dracoUrl.lastIndexOf('/') + 1));
  const gltf = await new GLTFLoader().setDRACOLoader(draco).loadAsync('./mustang.glb');
  const car = readCar(gltf.scene, { panels: Object.fromEntries(PANELS.map((p) => [p.material, p.id])), glass: (name) => /glass|window|rearwin|windshield/i.test(name) && !/mirror/i.test(name) });
  wrap = createPhotoWrap(renderer, car, { modelUrl, wasmUrl });
  wrap.setArt(drawArt());
  Object.assign(window, { demo: { car, fit: () => fit, live: () => live } });
  for (const id of ['sample', 'pick']) $<HTMLButtonElement>(id).disabled = false;
  $<HTMLButtonElement>('live').disabled = !liveSupported();
  await sample();
}
const sample = async () => usePhoto(await (await fetch('./sample.jpg')).blob());

$('sample').onclick = () => void sample();
$('pick').onclick = () => $('file').click();
$('live').onclick = () => void useCamera();
$<HTMLInputElement>('file').onchange = (e) => {
  const input = e.target as HTMLInputElement;
  const f = input.files?.[0];
  input.value = '';
  if (f) void usePhoto(f);
};
$('other').onchange = () => {
  if (photo && !live) void find();
};
$('gain').oninput = $('keep').oninput = redraw;
const bare = (on: boolean) => () => {
  if (photo && fit && !live) show(on ? photo : wrap.draw(photo, fit, look()));
};
$('compare').onpointerdown = bare(true);
$('compare').onkeydown = (e) => {
  if (e.key === ' ' || e.key === 'Enter') bare(true)();
};
for (const n of ['pointerup', 'pointerleave', 'pointercancel', 'keyup', 'blur'] as const) $('compare').addEventListener(n, bare(false));
$('save').onclick = () =>
  view.toBlob(
    (b) => {
      if (!b) return;
      const a = document.createElement('a');
      a.href = URL.createObjectURL(b);
      a.download = 'wrap.jpg';
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    },
    'image/jpeg',
    0.92,
  );
window.addEventListener('pagehide', () => {
  endLive();
  stopCarFinder();
});
start().catch((e) => say(`The demo couldn't start: ${(e as Error).message}`));
