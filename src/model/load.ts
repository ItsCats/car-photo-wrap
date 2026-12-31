/**
 * From any 3D car file to one the wrap can be put on: `openModel` reads the file, `draftOf` works out which way it faces,
 * what is paint and what is glass, and `makeCar` splits it into panels. Show the draft to the person in between
 * (`createPreview`), so they can correct what was guessed wrong.
 */
import type { Group, Mesh, Object3D } from 'three';
import { readCar, type Car } from '../car';
import { buildModel } from './build';
import { guessFrame, guessLength, guessParts, seen, withoutFloor } from './guess';
import type { Panel } from './panels';
import { soupOf, type Soup } from './soup';
import { splitCar, type Split } from './split';
import type { Frame } from './views';

/** What is made of a file at first sight. The person may change `frame`, `paint`, `glass` and `lengthM`. */
export interface Draft {
  soup: Soup;
  meshes: Mesh[];
  frame: Frame;
  /** Numbers of the parts (`soup.swatches`) that are body paint, and that are windows. */
  paint: Set<number>;
  glass: Set<number>;
  /** Metres; null when the file doesn't say. */
  lengthM: number | null;
  /** Its parts, what shows the most first (those that show at all). */
  order: number[];
  /** One part with a picture on it: paint, lamps and windows can't be told apart. */
  onePiece: boolean;
}

export type SplitProblem = 'empty' | 'nopaint';
/** `empty`: no car in the file. `nopaint`: hardly any paint on the sides, so the parts or the direction are marked wrong. */
export class SplitError extends Error {
  constructor(readonly problem: SplitProblem) {
    super(problem === 'empty' ? 'There is no car in this model.' : 'Hardly any body paint was found on the sides of the car.');
  }
}

export function draftOf(root: Object3D): Draft {
  const { soup: all, meshes } = soupOf(root);
  const soup = withoutFloor(all);
  if (soup.sw.length < 500) throw new SplitError('empty');
  const frame = guessFrame(soup);
  const see = seen(soup, frame);
  const { paint, glass } = guessParts(soup, see);
  const order = soup.swatches
    .map((_, i) => i)
    .filter((i) => see.spots[i] > 0.0004 * see.total)
    .sort((a, b) => see.spots[b] - see.spots[a]);
  let lo = Infinity;
  let hi = -Infinity;
  for (let i = 0; i < soup.pos.length; i += 3) {
    const v = frame.back[0] * soup.pos[i] + frame.back[1] * soup.pos[i + 1] + frame.back[2] * soup.pos[i + 2];
    lo = Math.min(lo, v);
    hi = Math.max(hi, v);
  }
  return {
    soup,
    meshes,
    frame,
    paint: new Set(paint),
    glass: new Set(glass),
    lengthM: guessLength(hi - lo),
    order,
    onePiece: !!order.length && soup.swatches[order[0]].textured && see.spots[order[0]] > 0.85 * see.total,
  };
}

const minus = (v: Frame['back']) => v.map((q) => -q || 0) as Frame['back'];
/** The front is the other end. */
export const turnRound = (f: Frame): Frame => ({ back: minus(f.back), up: f.up, left: minus(f.left) });
/** The car lies on its side: tip it over. */
export const tipOver = (f: Frame): Frame => ({ back: f.back, up: f.left, left: minus(f.up) });
/** A quarter turn. */
export const swing = (f: Frame): Frame => ({ back: f.left, up: f.up, left: minus(f.back) });

export interface MadeCar {
  /** Ready for `createPhotoWrap`. */
  car: Car;
  /** The panels to draw on. Their ids are the names `setArt` wants. */
  panels: Panel[];
  /** The split model, for showing the car in 3D. */
  model: Group;
  split: Split;
}

/** `lengthM`: bumper to bumper. A rough figure is fine for photos. Throws a `SplitError` when hardly any paint is marked. */
export async function makeCar(d: Draft, lengthM: number, progress: (share: number) => void = () => undefined): Promise<MadeCar> {
  const split = splitCar({ soup: d.soup, frame: d.frame, lengthM, paint: d.paint, glass: d.glass });
  if (Math.min(split.area[0], split.area[1]) < 0.6) throw new SplitError('nopaint');
  progress(0.2);
  await new Promise((r) => setTimeout(r, 0));
  const model = await buildModel(d.soup, d.meshes, split, d.frame, (p) => progress(0.2 + p * 0.7));
  const panels = split.panels.filter((p) => !p.glass);
  const windows = new Set(split.panels.flatMap((p) => (p.glass ? [p.material] : p.glassMaterial ? [p.glassMaterial] : [])));
  const car = readCar(model, {
    panels: Object.fromEntries(panels.map((p) => [p.material, p.id])),
    glass: (name, mesh) => windows.has(name) || (mesh.material as { transparent?: boolean }).transparent === true,
  });
  progress(1);
  return { car, panels, model, split };
}
