/**
 * Opens a 3D model file somebody downloaded: .glb, .gltf, .fbx, .obj, or the .zip the model sites hand out (also a zip
 * in a zip). Everything is read on this device; a file that points to pictures on the internet doesn't get them.
 */
import * as THREE from 'three';
import type { ModelCredit } from './panels';

/** `format`: a file only 3D programs open. `archive`: a .rar or .7z. `nothing`: no model inside. `big`: over 1.5 GB. */
export type Problem = 'format' | 'archive' | 'nothing' | 'broken' | 'big';
const SAY: Record<Problem, (d: string) => string> = {
  format: (d) => `A .${d} file can only be opened in 3D programs. Get the GLB, glTF, FBX or OBJ version.`,
  archive: (d) => `Browsers can't open a .${d} archive. Unpack it first, then choose the files that were inside, all together.`,
  nothing: () => "There's no 3D model in that file. Look for one that ends in .glb, .gltf, .fbx or .obj, or the .zip it came in.",
  broken: () => "That model couldn't be read. If the site offers another format, try that one. GLB is the safest.",
  big: () => 'That file is too big for a browser (over 1.5 GB).',
};

export class OpenError extends Error {
  constructor(readonly problem: Problem, readonly detail = '') {
    super(SAY[problem](detail));
  }
}

export interface Opened {
  root: THREE.Object3D;
  /** The model's name by its file or its maker. */
  title: string;
  /** Who made it, when the file says so (Sketchfab's do). */
  credit: ModelCredit | null;
}
const KINDS = ['glb', 'gltf', 'fbx', 'obj'] as const;
const OTHER = /\.(blend|max|c4d|ma|mb|3ds|dae|stl|usdz?|usdc|skp|step|stp|iges|lwo|ztl|sldprt|3dm|uasset|unitypackage|ply|x3d|abc)$/i;
const ARCHIVE = /\.(rar|7z|tar|gz|tgz)$/i;
const LIMIT = 1.5e9;
const ext = (n: string) => n.slice(n.lastIndexOf('.') + 1).toLowerCase();
const base = (n: string) => n.split(/[\\/]/).pop()!;
const key = (n: string) => base(n).toLowerCase();
type Files = Map<string, Uint8Array>;

/** The files in hand by name, zips unpacked (one zip inside another too). */
async function gather(files: File[]): Promise<Files> {
  const out: Files = new Map();
  let total = 0;
  const unpack = async (bytes: Uint8Array, depth: number): Promise<void> => {
    const { unzip } = await import('fflate');
    const got = await new Promise<Record<string, Uint8Array>>((ok, no) => unzip(bytes, { filter: (f) => {
        if (/(^|\/)(__MACOSX|\.)/.test(f.name) || f.name.endsWith('/') || OTHER.test(f.name)) {
          if (OTHER.test(f.name))
            out.set(base(f.name), new Uint8Array());
          return false;
        }
        total += f.originalSize;
        return total < LIMIT;
      } }, (e, d) => (e ? no(new OpenError('broken', e.message)) : ok(d))));
    if (total >= LIMIT)
      throw new OpenError('big');
    for (const [n, b] of Object.entries(got))
      if (ext(n) === 'zip' && depth < 2)
        await unpack(b, depth + 1);
      else if (!out.has(base(n)) || out.get(base(n))!.length < b.length)
        out.set(base(n), b);
  };
  for (const f of files) {
    if (f.size > LIMIT)
      throw new OpenError('big');
    if (OTHER.test(f.name) || ARCHIVE.test(f.name)) {
      out.set(f.name, new Uint8Array());
      continue;
    }
    const b = new Uint8Array(await f.arrayBuffer());
    if (b[0] === 0x50 && b[1] === 0x4b && b[2] === 3)
      await unpack(b, 0);
    else
      out.set(f.name, b);
  }
  return out;
}

/** The model among the files: the format that keeps the most first, and of one format the biggest. */
export function pickModel(names: {
  name: string;
  size: number;
}[]): {
  name: string;
  kind: (typeof KINDS)[number];
} | null {
  for (const kind of KINDS) {
    const best = names.filter((n) => ext(n.name) === kind && n.size > 0).sort((a, b) => b.size - a.size)[0];
    if (best)
      return { name: best.name, kind };
  }
  return null;
}

/** Dark grey, as the parts with pictures mostly are (tyres, trim, lamps). */
const BLANK = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNwc/MAAAGqANWcJyGPAAAAAElFTkSuQmCC';
const MIME: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', bmp: 'image/bmp', gif: 'image/gif', avif: 'image/avif' };

/** Hands the loaders the files in hand; whatever isn't there becomes a plain grey picture instead of a trip to the internet. */
function shelf(files: Files): {
  manager: THREE.LoadingManager;
  settled: () => Promise<void>;
  done: () => void;
} {
  const manager = new THREE.LoadingManager();
  const urls = new Map<string, string>();
  const byName = new Map([...files].map(([n, b]) => [key(n), b]));
  let open = 0;
  let wake: (() => void) | null = null;
  manager.setURLModifier((url) => {
    if (/^(data|blob):/.test(url))
      return url;
    let name = url;
    try {
      name = decodeURIComponent(url);
    }
    catch {
      // as it is
    }
    const k = key(name.split(/[?#]/)[0]);
    const have = urls.get(k);
    if (have)
      return have;
    const bytes = byName.get(k) ?? [...byName].find(([n]) => MIME[ext(n)] && n.replace(/\.[^.]+$/, '') === k.replace(/\.[^.]+$/, ''))?.[1];
    if (!bytes?.length)
      return BLANK;
    const u = URL.createObjectURL(new Blob([bytes as BlobPart], { type: MIME[ext(k)] ?? 'application/octet-stream' }));
    urls.set(k, u);
    return u;
  });
  const start = manager.itemStart.bind(manager);
  const end = manager.itemEnd.bind(manager);
  manager.itemStart = (u) => {
    open++;
    start(u);
  };
  manager.itemEnd = (u) => {
    end(u);
    if (--open <= 0)
      wake?.();
  };
  return { manager, settled: () => new Promise((r) => {
      if (open <= 0)
        return r();
      const stop = setTimeout(r, 20000);
      wake = () => {
        clearTimeout(stop);
        r();
      };
    }), done: () => urls.forEach((u) => URL.revokeObjectURL(u)) };
}
const SPEC = 'KHR_materials_pbrSpecularGlossiness';

interface Parser {
  json: {
    materials?: {
      extensions?: Record<string, {
        diffuseFactor?: number[];
        diffuseTexture?: {
          index: number;
        };
        glossinessFactor?: number;
      }>;
    }[];
  };
  assignTexture(p: object, name: string, def: object, space?: string): Promise<unknown>;
}

/** Many older Sketchfab cars describe their paint this way; three.js no longer reads it and would leave them white. */
const specularGlossiness = (parser: unknown) => ({ name: SPEC, extendMaterialParams: async (i: number, p: Record<string, unknown>) => {
    const P = parser as Parser;
    const e = P.json.materials?.[i]?.extensions?.[SPEC];
    if (!e)
      return;
    const f = e.diffuseFactor ?? [1, 1, 1, 1];
    p.color = new THREE.Color(f[0], f[1], f[2]);
    p.opacity = f[3] ?? 1;
    p.metalness = 0;
    p.roughness = 1 - (e.glossinessFactor ?? 1) * 0.9;
    if (e.diffuseTexture)
      await P.assignTexture(p, 'map', e.diffuseTexture, THREE.SRGBColorSpace);
  } });
const str = (v: unknown) => (typeof v === 'string' ? v.trim().slice(0, 160) : '');

/** Sketchfab writes the maker, the license and the page into its files; they stay with the car as its credit. */
export function creditOf(extras: unknown, title: string): ModelCredit | null {
  const e = (extras ?? {}) as Record<string, unknown>;
  const author = str(e.author).replace(/\s*\(https?:[^)]*\)\s*$/, '');
  const license = str(e.license).replace(/\s*\(https?:[^)]*\)\s*$/, '');
  const url = str(e.source) || (/\((https?:[^)]*)\)/.exec(str(e.author))?.[1] ?? '');
  if (!author)
    return null;
  return { title: str(e.title) || title, author, license: license || '?', url: /^https?:\/\//.test(url) ? url : '' };
}

/** A file name as a title: no extension, no underscores, no "source"/"scene". */
export const titleOf = (file: string): string => {
  const s = base(file).replace(/\.[a-z0-9]+$/i, '').replace(/[_\-.]+/g, ' ').replace(/\s+/g, ' ').trim();
  return /^(scene|source|model|untitled|textures?|car|mesh|object|export)$/i.test(s) ? '' : s.slice(0, 60);
};

export async function openModel(files: File[]): Promise<Opened> {
  const have = await gather(files);
  const main = pickModel([...have].map(([name, b]) => ({ name, size: b.length })));
  if (!main) {
    const names = [...have.keys()];
    const other = names.find((n) => OTHER.test(n));
    if (names.some((n) => ARCHIVE.test(n)))
      throw new OpenError('archive', ext(names.find((n) => ARCHIVE.test(n))!));
    if (other)
      throw new OpenError('format', ext(other));
    throw new OpenError('nothing');
  }
  const bytes = have.get(main.name)!;
  const buffer = (bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength ? bytes.buffer : bytes.slice().buffer) as ArrayBuffer;
  const { manager, settled, done } = shelf(have);
  let root: THREE.Object3D;
  let extras: unknown = null;
  try {
    if (main.kind === 'glb' || main.kind === 'gltf') {
      const [{ GLTFLoader }, { DRACOLoader }, { MeshoptDecoder }] = await Promise.all([import('three/examples/jsm/loaders/GLTFLoader.js'), import('three/examples/jsm/loaders/DRACOLoader.js'), import('three/examples/jsm/libs/meshopt_decoder.module.js')]);
      const draco = new DRACOLoader();
      const loader = new GLTFLoader(manager).setDRACOLoader(draco).setMeshoptDecoder(MeshoptDecoder);
      loader.register((p) => specularGlossiness(p) as never);
      const g = await loader.parseAsync(buffer, '');
      draco.dispose();
      root = g.scene;
      extras = (g.asset as {
        extras?: unknown;
      }).extras;
    }
    else if (main.kind === 'fbx') {
      const [{ FBXLoader }, { TGALoader }] = await Promise.all([import('three/examples/jsm/loaders/FBXLoader.js'), import('three/examples/jsm/loaders/TGALoader.js')]);
      manager.addHandler(/\.tga$/i, new TGALoader(manager));
      root = new FBXLoader(manager).parse(buffer, '');
    }
    else {
      const [{ OBJLoader }, { MTLLoader }] = await Promise.all([import('three/examples/jsm/loaders/OBJLoader.js'), import('three/examples/jsm/loaders/MTLLoader.js')]);
      const text = new TextDecoder().decode(bytes);
      const loader = new OBJLoader(manager);
      const wanted = /^mtllib\s+(.+)$/m.exec(text)?.[1]?.trim();
      const mtl = [...have].find(([n]) => wanted && key(n) === key(wanted)) ?? [...have].find(([n]) => ext(n) === 'mtl');
      if (mtl) {
        const m = new MTLLoader(manager).parse(new TextDecoder().decode(mtl[1]), '');
        m.preload();
        loader.setMaterials(m);
      }
      root = loader.parse(text);
    }
    await settled();
  }
  catch (e) {
    if (e instanceof OpenError)
      throw e;
    throw new OpenError('broken', (e as Error)?.message ?? '');
  }
  finally {
    setTimeout(done, 1000);
  }
  let found = false;
  root.traverse((o) => {
    found ||= !!(o as THREE.Mesh).isMesh;
  });
  if (!found)
    throw new OpenError('nothing');
  const name = titleOf(main.name) || titleOf(files[0].name);
  return { root, title: name, credit: creditOf(extras, name) };
}
