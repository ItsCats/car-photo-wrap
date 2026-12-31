/** "Use your own 3D car": opens the file, shows what was worked out, and lets the person correct it by tapping the car. */
import { createPreview, draftOf, makeCar, openModel, swing, tipOver, turnRound, type Draft, type MadeCar, type Mark, type ModelCredit, type Preview } from '../src/index';
import { $, breathe, say } from './dom';

export interface OwnCar extends MadeCar {
  name: string;
  credit: ModelCredit | null;
}

let preview: Preview | null = null;
let draft: Draft | null = null;
let name = '';
let credit: ModelCredit | null = null;
let busy = false;
let use: (car: OwnCar) => void = () => undefined;

const lengthBox = () => $<HTMLInputElement>('length');
/** Meters from what was typed: feet and inches are accepted too. */
export function meters(text: string): number | null {
  const feet = /^\s*(\d+(?:[.,]\d+)?)\s*(?:'|ft|feet)\s*(?:(\d+(?:[.,]\d+)?)\s*(?:"|in)?)?\s*$/i.exec(text);
  const num = (s: string) => parseFloat(s.replace(',', '.'));
  const m = feet ? num(feet[1]) * 0.3048 + (feet[2] ? num(feet[2]) * 0.0254 : 0) : num(text);
  return Number.isFinite(m) && m >= 2 && m <= 8 ? m : null;
}

const marking = () => (document.querySelector<HTMLInputElement>('input[name=mark]:checked')?.value ?? 'paint') as Mark;

function refresh(): void {
  if (!draft) return;
  preview?.refresh();
  $('checkNote').textContent = !draft.paint.size
    ? 'Nothing is marked as body paint yet. Pick "Body paint" and tap a door.'
    : draft.onePiece
      ? "This model is one solid piece, so the wrap would cover the windows and lights too. One with separate parts works much better."
      : '';
}

function tapped(part: number): void {
  if (!draft || busy) return;
  const mark = marking();
  draft.paint.delete(part);
  draft.glass.delete(part);
  if (mark === 'paint') draft.paint.add(part);
  if (mark === 'glass') draft.glass.add(part);
  refresh();
}

const showCheck = (on: boolean) => {
  $('check').hidden = $('carStage').hidden = !on;
  $('main').hidden = $('view').hidden = on;
};

/** Opens the files and shows the check. `done` gets the car once the person is happy with it. */
export async function openOwnCar(files: File[], done: (car: OwnCar) => void): Promise<void> {
  if (busy || !files.length) return;
  busy = true;
  say('Opening your 3D car. A big file takes a little while.');
  await breathe();
  try {
    const opened = await openModel(files);
    say('Working out the front, the paint and the windows');
    await breathe();
    draft = draftOf(opened.root);
    name = opened.title || 'Your car';
    credit = opened.credit;
    use = done;
    showCheck(true);
    preview ??= createPreview($('carStage'), tapped);
    preview.show(draft, 'FRONT');
    // many files are in odd units: a length few cars have is taken for a wrong one
    const said = draft.lengthM;
    lengthBox().value = (said && said > 3.3 && said < 5.8 ? said : 4.5).toFixed(2);
    refresh();
    say('');
    $('checkTitle').focus();
  } catch (e) {
    console.warn(e);
    say((e as Error).message);
  } finally {
    busy = false;
  }
}

async function make(): Promise<void> {
  if (!draft || busy) return;
  const length = meters(lengthBox().value);
  if (!length) {
    $('checkNote').textContent = 'Type a length between 2 and 8 meters (7 to 26 feet).';
    lengthBox().focus();
    return;
  }
  busy = true;
  $<HTMLButtonElement>('useCar').disabled = true;
  try {
    say('Splitting your car into panels');
    await breathe();
    const made = await makeCar(draft, length, (share) => say(`Splitting your car into panels: ${Math.round(share * 100)}%`));
    say('');
    close();
    use({ ...made, name, credit });
  } catch (e) {
    console.warn(e);
    say('');
    $('checkNote').textContent = `${(e as Error).message} Check that the doors are red and the arrow points at the front.`;
  } finally {
    busy = false;
    $<HTMLButtonElement>('useCar').disabled = false;
  }
}

function close(): void {
  showCheck(false);
  preview?.dispose();
  preview = null;
  draft = null;
}

for (const [id, turn] of [['otherEnd', turnRound], ['quarter', swing], ['tip', tipOver]] as const)
  $(id).onclick = () => {
    if (!draft || busy) return;
    draft.frame = turn(draft.frame);
    preview?.refresh();
  };
$('useCar').onclick = () => void make();
$('cancelCar').onclick = () => {
  if (busy) return;
  close();
  say('');
};
