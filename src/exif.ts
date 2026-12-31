/** The lens of a JPEG photo as its 35 mm equivalent in mm (Exif FocalLengthIn35mmFilm), or null. Reads only the file's first bytes. */
export function focal35(b: Uint8Array): number | null {
  try {
    const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
    if (v.getUint16(0) !== 0xffd8)
      return null;
    for (let o = 2; o + 4 < b.length;) {
      const mark = v.getUint16(o);
      const len = v.getUint16(o + 2);
      if ((mark & 0xff00) !== 0xff00 || mark === 0xffda)
        return null;
      if (mark === 0xffe1 && v.getUint32(o + 4) === 0x45786966) {
        const t = o + 10;
        const le = v.getUint16(t) === 0x4949;
        const u16 = (q: number) => v.getUint16(t + q, le);
        const u32 = (q: number) => v.getUint32(t + q, le);
        const find = (dir: number, tag: number) => {
          for (let i = 0, n = u16(dir); i < n; i++)
            if (u16(dir + 2 + i * 12) === tag)
              return dir + 2 + i * 12;
          return null;
        };
        const sub = find(u32(4), 0x8769);
        if (sub === null)
          return null;
        const at = find(u32(sub + 8), 0xa405);
        const f = at === null ? 0 : u16(at + 8);
        return f > 5 && f < 1000 ? f : null;
      }
      o += 2 + len;
    }
  }
  catch {
    // cut short or damaged
  }
  return null;
}

/** Focal length in px for a w x h picture: the 35 mm figure is against a film frame 43.27 mm corner to corner. */
export const focalPx = (f35: number, w: number, h: number) => (f35 / 43.27) * Math.hypot(w, h);
