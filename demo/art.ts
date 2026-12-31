/**
 * A made-up design for the demo, drawn in metres on each panel's own canvas. How a panel's canvas lies on the car is set
 * by the 3D model's texture coordinates; `front` says which edge of it points to the front of the car.
 */
export interface Panel {
  id: string;
  material: string;
  widthM: number;
  heightM: number;
  front: 'left' | 'right' | null;
}

export const PANELS: Panel[] = [
  { id: 'sideL', material: 'Wrap_SideL', widthM: 4.784, heightM: 1.4, front: 'left' },
  { id: 'sideR', material: 'Wrap_SideR', widthM: 4.784, heightM: 1.4, front: 'right' },
  { id: 'hood', material: 'Wrap_Hood', widthM: 1.75, heightM: 2, front: 'left' },
  { id: 'roof', material: 'Wrap_Roof', widthM: 1.4, heightM: 2, front: 'left' },
  { id: 'trunk', material: 'Wrap_Trunk', widthM: 0.95, heightM: 2, front: 'left' },
  { id: 'front', material: 'Wrap_Front', widthM: 2, heightM: 1.05, front: null },
  { id: 'rear', material: 'Wrap_Rear', widthM: 2, heightM: 1.05, front: null },
];

const NAVY = '#101b3d';
const TEAL = '#17b3a6';
const CORAL = '#ff5a4f';
const PAPER = '#f6f1e7';

/** A slanted band from the panel's lower to its upper edge. */
function band(x: CanvasRenderingContext2D, at: number, width: number, height: number, colour: string): void {
  const lean = height * 0.75;
  x.fillStyle = colour;
  x.beginPath();
  x.moveTo(at, height);
  x.lineTo(at + lean, 0);
  x.lineTo(at + lean + width, 0);
  x.lineTo(at + width, height);
  x.fill();
}

/** Print dots that shrink toward the rear. */
function dots(x: CanvasRenderingContext2D, from: number, to: number, height: number, colour: string): void {
  const pitch = 0.055;
  x.fillStyle = colour;
  for (let row = 0; row * pitch < height; row++)
    for (let u = from + (row % 2) * (pitch / 2); u < to; u += pitch) {
      const y = row * pitch;
      const lean = (height - y) * 0.75;
      const r = 0.027 * (1 - (u - from) / (to - from));
      x.beginPath();
      x.arc(u + lean, y, r, 0, 7);
      x.fill();
    }
}

export function drawArt(pxPerM = 420): Map<string, HTMLCanvasElement> {
  const art = new Map<string, HTMLCanvasElement>();
  for (const p of PANELS) {
    const c = document.createElement('canvas');
    c.width = Math.round(p.widthM * pxPerM);
    c.height = Math.round(p.heightM * pxPerM);
    const x = c.getContext('2d')!;
    x.scale(pxPerM, pxPerM);
    if (p.front === 'right') {
      x.translate(p.widthM, 0);
      x.scale(-1, 1);
    }
    x.fillStyle = NAVY;
    x.fillRect(0, 0, p.widthM, p.heightM);
    if (p.id.startsWith('side')) {
      band(x, 1.35, 2.2, p.heightM, TEAL);
      dots(x, 3.0, 4.6, p.heightM, NAVY);
      band(x, 1.05, 0.34, p.heightM, CORAL);
      band(x, 0.82, 0.12, p.heightM, PAPER);
      band(x, 3.55, 0.1, p.heightM, PAPER);
    } else if (p.front) {
      // the panels on top: across the car runs up the canvas, so the bands become stripes along it
      const mid = p.heightM / 2;
      const stripe = (at: number, h: number, colour: string) => {
        x.fillStyle = colour;
        x.fillRect(0, at, p.widthM, h);
      };
      stripe(mid + 0.08, 0.3, TEAL);
      stripe(mid + 0.02, 0.04, PAPER);
      stripe(mid - 0.12, 0.12, CORAL);
    }
    art.set(p.id, c);
  }
  return art;
}
