/** What a photo says about its light: the bare paint's usual colour on it, and how bright white print would be there. */
export interface Light {
  /** The paint as it looks on the car's sides, linear rgb. */
  paint: [number, number, number];
  /** How bright (linear) the bodywork usually is in the picture, what it mirrors included. */
  usual: number;
  /** How bright (linear, 0..1) white film would look in the same place. */
  white: number;
  /** The light's own colour (around 1, 1, 1), as the grey and white things around the car show it. */
  tint: [number, number, number];
  /** 1 = black paint (its shading hardly shows, its reflections do), 0 = light paint. */
  dark: number;
  /** 1 = white, silver, grey, black paint (its tint is the light's), 0 = a coloured paint. */
  neutral: number;
}

export const toLinear = (v: number) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);

export const toSrgb = (v: number) => (v <= 0.0031308 ? v * 12.92 : 1.055 * Math.max(0, Math.min(1, v)) ** (1 / 2.4) - 0.055);
const LIN = Float32Array.from({ length: 256 }, (_, i) => toLinear(i / 255));
const step = (a: number, b: number, x: number) => {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};
const lum = (c: readonly number[]) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
const WHITE_PAINT = 0.95; // a white car's paint against print white

/** `body`: 1 where the picture shows wrappable bodywork. Null when too little of it does. */
export function readLight(px: Uint8ClampedArray, body: Uint8Array, w: number, h: number): Light | null {
  const on: [number, number][] = [];
  const all: number[] = [];
  const every = Math.max(1, Math.floor((w * h) / 40000));
  for (let i = 0; i < w * h; i += every) {
    const o = i * 4;
    const l = 0.2126 * LIN[px[o]] + 0.7152 * LIN[px[o + 1]] + 0.0722 * LIN[px[o + 2]];
    all.push(l);
    if (body[i])
      on.push([l, o]);
  }
  if (on.length < 40)
    return null;
  on.sort((a, b) => a[0] - b[0]);
  all.sort((a, b) => a - b);
  const part = (a: number, b: number) => {
    const m = on.slice(Math.floor(on.length * a), Math.ceil(on.length * b));
    return [0, 1, 2].map((k) => m.reduce((s, [, o]) => s + LIN[px[o + k]], 0) / m.length) as Light['paint'];
  };
  const bright = all[Math.floor(all.length * 0.92)];
  const mid = part(0.35, 0.8);
  const low = part(0.1, 0.35);
  // dark glossy paint shows the sky on its hood as bright as light paint would be: its darker parts tell (a light car's stay light, even in its own shade)
  const mirror = 1 - step(0.1, 0.2, Math.max(...part(0.1, 0.2)) / Math.max(1e-3, bright));
  // the light's colour: what the nearly colourless things around the car have in common, most of it kept
  const sum = [0, 0, 0];
  let n = 0;
  for (let i = 0; i < w * h; i += every) {
    if (body[i])
      continue;
    const o = i * 4;
    const c = [LIN[px[o]], LIN[px[o + 1]], LIN[px[o + 2]]];
    const top = Math.max(...c);
    if (top < bright * 0.12 || top > 0.97 || (top - Math.min(...c)) / top > 0.35)
      continue;
    n++;
    for (let k = 0; k < 3; k++)
      sum[k] += c[k] / top;
  }
  const of = lum(sum);
  const tint = (n * every < w * h * 0.03 ? [1, 1, 1] : sum.map((v) => Math.max(0.8, Math.min(1.25, 1 + (v / of - 1) * 0.8)))) as Light['tint'];
  return { ...lightOf(mid.map((v, k) => v + (low[k] - v) * mirror) as Light['paint'], bright, mirror, lum(mid)), tint };
}

/** The rest, from the paint's colour and how bright the picture's bright parts are. `mirror`: 1 = the paint is known to show mostly reflections. */
export function lightOf(paint: Light['paint'], bright: number, mirror = 0, usual = lum(paint)): Light {
  const top = Math.max(...paint);
  const sat = top > 0 ? (top - Math.min(...paint)) / top : 0;
  const dark = Math.max(mirror, 1 - step(0.035, 0.2, top));
  const neutral = 1 - step(0.18, 0.5, sat);
  // light neutral paint is close to white itself; for the rest, white is judged from the picture's bright parts
  const asWhite = top / WHITE_PAINT;
  const guess = Math.max(top * 1.25, bright * 0.75);
  const k = step(0.22, 0.5, top) * neutral;
  // a whole dim picture with a white car: the paint is still the brightest large thing in it
  const whitish = neutral * step(0.55, 0.85, top / Math.max(1e-3, bright));
  const white = guess + (asWhite - guess) * Math.max(k, whitish);
  return { paint, tint: [1, 1, 1], usual: Math.max(0.004, usual), white: Math.max(0.04, Math.min(1, white)), dark, neutral };
}
