import { describe, expect, it } from 'vitest';
import { readLight, toLinear, toSrgb } from '../src/light';
import { focal35 } from '../src/exif';

/** A picture: the left half "car" (paint under soft light with some reflections), the right half street (grey, with a bright sky strip). */
function picture(paint: [number, number, number], o: {
  light?: number;
  gloss?: number;
} = {}) {
  const w = 120;
  const h = 80;
  const px = new Uint8ClampedArray(w * h * 4);
  const body = new Uint8Array(w * h);
  const light = o.light ?? 1;
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      const on = x < 60;
      body[i] = on ? 1 : 0;
      const shade = 0.75 + 0.4 * (y / h);
      const refl = on && (x + y) % 17 === 0 ? (o.gloss ?? 0.25) : 0;
      for (let k = 0; k < 3; k++)
        px[i * 4 + k] = toSrgb(on ? paint[k] * shade * light + refl : (y < 14 ? 0.85 : 0.2) * light) * 255;
      px[i * 4 + 3] = 255;
    }
  return { px, body, w, h };
}

describe('readLight: what the bare paint looks like in this photo', () => {
  it('white car: print white comes out about as bright as the paint, shading kept', () => {
    const p = picture([0.7, 0.71, 0.72]);
    const l = readLight(p.px, p.body, p.w, p.h)!;
    expect(l.paint[0]).toBeGreaterThan(0.55);
    expect(l.paint[0]).toBeLessThan(0.8);
    expect(l.dark).toBeLessThan(0.1);
    expect(l.neutral).toBeGreaterThan(0.9);
    expect(l.white).toBeGreaterThan(0.6);
    expect(l.white).toBeLessThan(1);
  });
  it('black car: says the paint is dark, and takes the white from the street', () => {
    const p = picture([0.012, 0.012, 0.014]);
    const l = readLight(p.px, p.body, p.w, p.h)!;
    expect(l.dark).toBeGreaterThan(0.85);
    expect(l.white).toBeGreaterThan(0.35);
  });
  it('red car: not a neutral paint, so its colour must not tint the print', () => {
    const p = picture([0.45, 0.02, 0.03]);
    const l = readLight(p.px, p.body, p.w, p.h)!;
    expect(l.neutral).toBeLessThan(0.1);
    expect(l.paint[0]).toBeGreaterThan(l.paint[1] * 5);
    expect(l.white).toBeGreaterThan(0.45);
  });
  it('a dim evening photo gives a dimmer print', () => {
    const day = picture([0.7, 0.7, 0.7]);
    const dusk = picture([0.7, 0.7, 0.7], { light: 0.25 });
    expect(readLight(dusk.px, dusk.body, 120, 80)!.white).toBeLessThan(readLight(day.px, day.body, 120, 80)!.white * 0.5);
  });
  /** Bodywork in bands from top to bottom, each with its own colour; the street as in `picture`. */
  const bands = (car: [number, number, number][], sky: number) => {
    const w = 120;
    const h = 80;
    const px = new Uint8ClampedArray(w * h * 4);
    const body = new Uint8Array(w * h);
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        const i = y * w + x;
        const on = x < 60;
        body[i] = on ? 1 : 0;
        const c = car[Math.floor((y / h) * car.length)];
        for (let k = 0; k < 3; k++)
          px[i * 4 + k] = toSrgb(on ? c[k] : y < 14 ? sky : 0.2) * 255;
        px[i * 4 + 3] = 255;
      }
    return readLight(px, body, w, h)!;
  };
  it('dark metallic car under a bright sky: the sky on its hood is not taken for its paint', () => {
    // measured on a real photo of a grey GR86: the hood shows the sky, the doors show the street
    const l = bands([[0.4, 0.46, 0.55], [0.22, 0.29, 0.4], [0.18, 0.25, 0.36], [0.045, 0.06, 0.09], [0.03, 0.04, 0.065], [0.02, 0.025, 0.035]], 0.7);
    expect(l.dark).toBeGreaterThan(0.85);
    expect(Math.max(...l.paint)).toBeLessThan(0.12);
    expect(l.white).toBeGreaterThan(0.5);
  });
  it('white car half in its own shade is still a light car', () => {
    const l = bands([[0.9, 0.9, 0.88], [0.85, 0.85, 0.83], [0.8, 0.8, 0.79], [0.24, 0.26, 0.3], [0.21, 0.23, 0.27], [0.19, 0.21, 0.25]], 0.8);
    expect(l.dark).toBeLessThan(0.2);
    expect(l.white).toBeGreaterThan(0.5);
  });
  it('cool daylight: the print takes a little of the tint white things around the car have', () => {
    const street = (c: [number, number, number]) => {
      const p = picture([0.03, 0.03, 0.04]);
      for (let y = 14; y < 80; y++)
        for (let x = 60; x < 120; x++)
          for (let k = 0; k < 3; k++)
            p.px[(y * 120 + x) * 4 + k] = toSrgb(c[k]) * 255;
      return readLight(p.px, p.body, 120, 80)!.tint;
    };
    const cool = street([0.43, 0.5, 0.57]);
    const plain = street([0.5, 0.5, 0.5]);
    const grass = street([0.1, 0.4, 0.03]);
    expect(cool[2]).toBeGreaterThan(cool[0] * 1.08);
    expect(cool[2]).toBeLessThan(cool[0] * 1.35);
    for (const t of [plain, grass])
      for (const v of t)
        expect(v).toBeCloseTo(1, 1);
  });
  it('null when no bodywork shows', () => {
    expect(readLight(new Uint8ClampedArray(400), new Uint8Array(100), 10, 10)).toBeNull();
  });
  it('sRGB there and back', () => {
    for (const v of [0, 0.02, 0.2, 0.7, 1])
      expect(toSrgb(toLinear(v))).toBeCloseTo(v, 5);
  });
});

/** A tiny JPEG header with an Exif block holding FocalLengthIn35mmFilm. */
function jpeg(f35: number, little: boolean): Uint8Array {
  const t = new DataView(new ArrayBuffer(60));
  const u16 = (o: number, v: number) => t.setUint16(o, v, little);
  const u32 = (o: number, v: number) => t.setUint32(o, v, little);
  u16(0, little ? 0x4949 : 0x4d4d);
  if (!little)
    u16(0, 0x4d4d);
  u16(2, 42);
  u32(4, 8);
  u16(8, 1);
  u16(10, 0x8769);
  u16(12, 4);
  u32(14, 1);
  u32(18, 26);
  u32(22, 0);
  u16(26, 1);
  u16(28, 0xa405);
  u16(30, 3);
  u32(32, 1);
  u16(36, f35);
  u32(40, 0);
  const body = [0x45, 0x78, 0x69, 0x66, 0, 0, ...new Uint8Array(t.buffer)];
  const n = body.length + 2;
  return new Uint8Array([0xff, 0xd8, 0xff, 0xe1, n >> 8, n & 255, ...body, 0xff, 0xda, 0, 2]);
}

describe('focal35: the lens, from the photo file', () => {
  it('reads it in either byte order', () => {
    expect(focal35(jpeg(26, true))).toBe(26);
    expect(focal35(jpeg(77, false))).toBe(77);
  });
  it('null for files without it', () => {
    expect(focal35(new Uint8Array([1, 2, 3]))).toBeNull();
    expect(focal35(jpeg(0, true))).toBeNull();
    expect(focal35(jpeg(26, true).slice(0, 30))).toBeNull();
  });
});
