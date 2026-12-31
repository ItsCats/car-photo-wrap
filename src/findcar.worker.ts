/// <reference lib="webworker" />
/**
 * Where the car is in a picture: the small version of U²-Net (Apache-2.0, 4.6 MB, see models/), which picks out the main
 * object. Runs on the device's own processor; nothing is sent anywhere.
 */
import type * as OrtNs from 'onnxruntime-web';
import type { FinderFiles } from './findcar';
import { installRoomyMemory } from './memory';

installRoomyMemory();

const SIZE = 320;
const CACHE = 'car-photo-wrap-v1';
type Ort = typeof OrtNs;
let ready: Promise<{ ort: Ort; session: OrtNs.InferenceSession }> | null = null;
const post = (m: unknown, t: Transferable[] = []) => (self as unknown as DedicatedWorkerGlobalScope).postMessage(m, t);

/** The model, kept on the device after the first time. */
async function download(id: number, url: string): Promise<ArrayBuffer> {
  const cache = 'caches' in self ? await caches.open(CACHE).catch(() => null) : null;
  const hit = await cache?.match(url);
  if (hit) return hit.arrayBuffer();
  const res = await fetch(url);
  if (!res.ok || !res.body) throw new Error(`Model download failed (${res.status})`);
  const total = Number(res.headers.get('content-length')) || 4_600_000;
  const reader = res.body.getReader();
  const parts: Uint8Array[] = [];
  let got = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value);
    got += value.length;
    post({ type: 'progress', id, percent: Math.min(99, Math.round((got / total) * 100)) });
  }
  const buf = new Uint8Array(got);
  let o = 0;
  for (const p of parts) {
    buf.set(p, o);
    o += p.length;
  }
  await cache?.put(url, new Response(buf, { headers: { 'content-type': 'application/octet-stream' } })).catch(() => undefined);
  return buf.buffer;
}

function start(id: number, files: FinderFiles) {
  ready ??= (async () => {
    const [ort, model] = await Promise.all([import('onnxruntime-web/wasm') as unknown as Promise<Ort>, download(id, files.modelUrl)]);
    ort.env.wasm.wasmPaths = { wasm: files.wasmUrl };
    // several threads where the site allows it (it needs two special headers); one takes about a second a picture
    ort.env.wasm.numThreads = self.crossOriginIsolated && !/iPhone|iPad|Android/.test(navigator.userAgent) ? Math.max(1, Math.min(4, (navigator.hardwareConcurrency || 2) - 2)) : 1;
    return { ort, session: await ort.InferenceSession.create(model, { executionProviders: ['wasm'], enableCpuMemArena: false, enableMemPattern: false }) };
  })();
  ready.catch(() => {
    ready = null;
  });
  return ready;
}

self.onmessage = async (e: MessageEvent<{ id: number; bitmap?: ImageBitmap; files: FinderFiles }>) => {
  const { id, bitmap, files } = e.data;
  if (!bitmap) {
    // only to be ready
    await start(0, files).catch(() => undefined);
    return;
  }
  try {
    const { ort, session } = await start(id, files);
    const c = new OffscreenCanvas(SIZE, SIZE);
    const x = c.getContext('2d')!;
    x.drawImage(bitmap, 0, 0, SIZE, SIZE);
    const d = x.getImageData(0, 0, SIZE, SIZE).data;
    const n = SIZE * SIZE;
    const input = new Float32Array(3 * n);
    let top = 1;
    for (let i = 0; i < d.length; i += 4) top = Math.max(top, d[i], d[i + 1], d[i + 2]);
    // the scaling the model was trained with
    for (let i = 0; i < n; i++) {
      input[i] = (d[i * 4] / top - 0.485) / 0.229;
      input[n + i] = (d[i * 4 + 1] / top - 0.456) / 0.224;
      input[2 * n + i] = (d[i * 4 + 2] / top - 0.406) / 0.225;
    }
    const out = await session.run({ [session.inputNames[0]]: new ort.Tensor('float32', input, [1, 3, SIZE, SIZE]) });
    const mask = Float32Array.from(out[session.outputNames[0]].data as Float32Array);
    post({ type: 'done', id, mask, size: SIZE }, [mask.buffer]);
  } catch (err) {
    const text = (err as Error).message;
    post({ type: 'error', id, message: text, memory: err instanceof RangeError || /out of memory|memory access|allocation/i.test(text) });
  } finally {
    bitmap.close();
  }
};
