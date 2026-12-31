/**
 * Reads what is needed from an MP4 or MOV file (how many pictures a second it has, its sound as it is stored) and writes
 * a new MP4: the pictures from the browser's own encoder, and the sound copied over untouched.
 */

type Bytes = Uint8Array<ArrayBuffer>;

// ------------------------------------------------------------------ reading

interface Box {
  type: string;
  /** Its contents. */
  data: Bytes;
}
const text = (b: Uint8Array, at: number) => String.fromCharCode(b[at], b[at + 1], b[at + 2], b[at + 3]);
const view = (b: Uint8Array) => new DataView(b.buffer, b.byteOffset, b.byteLength);

function boxes(b: Bytes, from = 0): Box[] {
  const v = view(b);
  const out: Box[] = [];
  for (let o = from; o + 8 <= b.length; ) {
    let size = v.getUint32(o);
    let head = 8;
    if (size === 1 && o + 16 <= b.length) {
      size = Number(v.getBigUint64(o + 8));
      head = 16;
    } else if (size === 0) size = b.length - o;
    if (size < head || o + size > b.length) break;
    out.push({ type: text(b, o + 4), data: b.subarray(o + head, o + size) });
    o += size;
  }
  return out;
}
const inside = (list: Box[], ...path: string[]): Bytes | null => {
  let now = list;
  for (const [i, p] of path.entries()) {
    const hit = now.find((q) => q.type === p);
    if (!hit) return null;
    if (i === path.length - 1) return hit.data;
    now = boxes(hit.data);
  }
  return null;
};

/** Sound as it is stored in a file: ready to be written into another one. */
export interface Sound {
  /** Ticks a second for `ticks`. */
  scale: number;
  channels: number;
  rate: number;
  /** The `esds` box's contents: how to decode it. */
  setup: Bytes;
  /** Where each piece is in the file, and how long it sounds. */
  pieces: { at: number; size: number; ticks: number }[];
  /** How much of the start isn't meant to be heard, in ticks, and how late the sound begins, in seconds. */
  skip: number;
  late: number;
}

/** The pictures as they are stored: what the browser's decoder needs to give them one after the other. */
export interface Film {
  codec: string;
  /** The decoder's own description (`avcC` or `hvcC`). */
  setup: Bytes;
  /** In the order they are decoded. `time`: when it is shown, in microseconds. */
  pieces: { at: number; size: number; time: number; key: boolean }[];
  /** How far a phone was turned: quarter turns clockwise. */
  turns: 0 | 1 | 2 | 3;
  /** As it is shown, turned. */
  width: number;
  height: number;
  seconds: number;
}

export interface VideoInfo {
  /** Pictures a second, or null when the file doesn't say. */
  fps: number | null;
  sound: Sound | null;
  /** Null for kinds of video this doesn't read; the browser's player may still show them. */
  film: Film | null;
}

/** The file's table of contents, wherever it is, without reading the rest. */
async function contents(file: Blob): Promise<Box[] | null> {
  for (let o = 0, n = 0; o + 8 <= file.size && n < 200; n++) {
    const h = new Uint8Array(await file.slice(o, o + 16).arrayBuffer());
    const v = view(h);
    let size = v.getUint32(0);
    let head = 8;
    if (size === 1 && h.length >= 16) {
      size = Number(v.getBigUint64(8));
      head = 16;
    } else if (size === 0) size = file.size - o;
    if (size < head || !/^[\w ©]{4}$/.test(text(h, 4))) return null;
    if (text(h, 4) === 'moov') return size < 64e6 ? boxes(new Uint8Array(await file.slice(o + head, o + size).arrayBuffer())) : null;
    o += size;
  }
  return null;
}

/** The kind of a track's samples and its description box. */
function sampleKind(table: Box[]): { kind: string; data: Bytes } | null {
  const d = table.find((q) => q.type === 'stsd')?.data;
  const first = d && boxes(d, 8)[0];
  return first ? { kind: first.type, data: first.data } : null;
}
const list32 = (b: Bytes | undefined, from: number, step: number, n: number) => {
  if (!b) return [];
  const v = view(b);
  return Array.from({ length: Math.max(0, Math.min(n, Math.floor((b.length - from - 4) / step) + 1)) }, (_, i) => v.getUint32(from + i * step));
};

/** Where every sample of a track is in the file, and how long each lasts. */
function samples(table: Box[]): { at: number; size: number; ticks: number }[] {
  const get = (type: string) => table.find((q) => q.type === type)?.data;
  const count = (b: Bytes | undefined, at = 4) => (b ? view(b).getUint32(at) : 0);
  const stsz = get('stsz');
  const n = count(stsz, 8);
  if (!stsz || !n) return [];
  const same = count(stsz, 4);
  const sizes = same ? new Array<number>(n).fill(same) : list32(stsz, 12, 4, n);
  const stts = get('stts');
  const runs = list32(stts, 8, 8, count(stts));
  const lengths = list32(stts, 12, 8, count(stts));
  const ticks = runs.flatMap((r, i) => new Array<number>(Math.min(r, n)).fill(lengths[i]));
  const co64 = get('co64');
  const chunks = co64 ? Array.from({ length: count(co64) }, (_, i) => Number(view(co64).getBigUint64(8 + i * 8))) : list32(get('stco'), 8, 4, count(get('stco')));
  const stsc = get('stsc');
  const firsts = list32(stsc, 8, 12, count(stsc));
  const each = list32(stsc, 12, 12, count(stsc));
  const out: { at: number; size: number; ticks: number }[] = [];
  for (let c = 0, q = 0, i = 0; c < chunks.length && i < n; c++) {
    while (q + 1 < firsts.length && firsts[q + 1] <= c + 1) q++;
    for (let k = 0, at = chunks[c]; k < each[q] && i < n; k++, i++) {
      out.push({ at, size: sizes[i], ticks: ticks[i] ?? ticks[ticks.length - 1] ?? 0 });
      at += sizes[i];
    }
  }
  return out;
}

/** The edit list: how much of the start isn't shown or heard, in the track's ticks, and how late it begins, in seconds. */
function edit(track: Box[], movieScale: number): { skip: number; late: number } {
  let late = 0;
  const elst = inside(track, 'edts', 'elst');
  if (elst) {
    const e = view(elst);
    const wide = elst[0] === 1;
    for (let i = 0, o = 8; i < e.getUint32(4); i++, o += wide ? 20 : 12) {
      const time = wide ? Number(e.getBigInt64(o + 8)) : e.getInt32(o + 4);
      if (time >= 0) return { skip: time, late };
      late += (wide ? Number(e.getBigUint64(o)) : e.getUint32(o)) / movieScale;
    }
  }
  return { skip: 0, late };
}

function readSound(track: Box[], movieScale: number): Sound | null {
  const mdhd = inside(track, 'mdia', 'mdhd');
  const stbl = inside(track, 'mdia', 'minf', 'stbl');
  if (!mdhd || !stbl) return null;
  const table = boxes(stbl);
  const kind = sampleKind(table);
  if (kind?.kind !== 'mp4a') return null;
  // QuickTime files have a longer sound description, with the decoder's box one level further in
  const v = view(kind.data);
  const version = v.getUint16(8);
  const rest = boxes(kind.data, 28 + (version === 1 ? 16 : version === 2 ? 36 : 0));
  const setup = inside(rest, 'esds') ?? inside(rest, 'wave', 'esds');
  if (!setup) return null;
  const pieces = samples(table);
  const scale = view(mdhd).getUint32(mdhd[0] === 1 ? 20 : 12);
  const { skip, late } = edit(track, movieScale);
  return pieces.length && scale ? { scale, channels: v.getUint16(16), rate: scale, setup: setup.slice(), pieces, skip, late } : null;
}

const hex = (n: number, digits = 2) => n.toString(16).toUpperCase().padStart(digits, '0');
/** The codec's full name, which says how demanding the video is. */
function codecOf(kind: string, setup: Bytes): string {
  if (kind.startsWith('avc')) return `${kind}.${hex(setup[1])}${hex(setup[2])}${hex(setup[3])}`;
  // HEVC, as iPhones record: profile, what it is compatible with (bits reversed), tier and level, constraints
  const space = ['', 'A', 'B', 'C'][setup[1] >> 6];
  let fits = 0;
  for (let i = 0, v = view(setup).getUint32(2); i < 32; i++) if (v & (1 << i)) fits |= 1 << (31 - i);
  const limits = [...setup.subarray(6, 12)];
  while (limits.length && !limits[limits.length - 1]) limits.pop();
  return [kind, `${space}${setup[1] & 31}`, (fits >>> 0).toString(16).toUpperCase(), `${setup[1] & 32 ? 'H' : 'L'}${setup[12]}`, ...limits.map((n) => n.toString(16).toUpperCase())].join('.');
}

function readFilm(track: Box[], movieScale: number): Film | null {
  const mdhd = inside(track, 'mdia', 'mdhd');
  const stbl = inside(track, 'mdia', 'minf', 'stbl');
  const tkhd = inside(track, 'tkhd');
  if (!mdhd || !stbl || !tkhd) return null;
  const table = boxes(stbl);
  const kind = sampleKind(table);
  if (!kind || !/^(avc1|avc3|hvc1|hev1)$/.test(kind.kind)) return null;
  const setup = inside(boxes(kind.data, 78), kind.kind.startsWith('avc') ? 'avcC' : 'hvcC');
  if (!setup || setup.length < 7) return null;
  const list = samples(table);
  const scale = view(mdhd).getUint32(mdhd[0] === 1 ? 20 : 12);
  if (!list.length || !scale) return null;
  const { skip, late } = edit(track, movieScale);
  const get = (type: string) => table.find((q) => q.type === type)?.data;
  const stss = get('stss');
  const keys = stss && new Set(list32(stss, 8, 4, view(stss).getUint32(4)));
  const ctts = get('ctts');
  const later: number[] = [];
  if (ctts) {
    const v = view(ctts);
    for (let i = 0; i < v.getUint32(4) && later.length < list.length; i++) for (let k = v.getUint32(8 + i * 8), by = v.getInt32(12 + i * 8); k > 0 && later.length < list.length; k--) later.push(by);
  }
  let now = 0;
  const pieces = list.map((p, i) => {
    const time = Math.round(((now + (later[i] ?? 0) - skip) / scale + late) * 1e6);
    now += p.ticks;
    return { at: p.at, size: p.size, time, key: !keys || keys.has(i + 1) };
  });
  const m = view(tkhd);
  const o = tkhd[0] === 1 ? 52 : 40;
  const [a, b, c, d] = [m.getInt32(o), m.getInt32(o + 4), m.getInt32(o + 12), m.getInt32(o + 16)].map((v) => Math.round(v / 65536));
  const turns = a === 1 && d === 1 ? 0 : b === 1 && c === -1 ? 1 : a === -1 && d === -1 ? 2 : b === -1 && c === 1 ? 3 : null;
  if (turns === null) return null;
  const size = [m.getUint32(o + 36) / 65536, m.getUint32(o + 40) / 65536].map(Math.round);
  if (!size[0] || !size[1]) return null;
  const [width, height] = turns % 2 ? [size[1], size[0]] : size;
  const last = pieces.reduce((t, p) => Math.max(t, p.time), 0) / 1e6 + (list[list.length - 1].ticks || scale / 30) / scale;
  return { codec: codecOf(kind.kind, setup), setup: setup.slice(), pieces, turns, width, height, seconds: last };
}

/** What an MP4 or MOV file says about itself. Other kinds of video give nulls. */
export async function videoInfo(file: Blob): Promise<VideoInfo> {
  const none: VideoInfo = { fps: null, sound: null, film: null };
  try {
    const moov = await contents(file);
    const mvhd = moov && inside(moov, 'mvhd');
    if (!moov || !mvhd) return none;
    const movieScale = view(mvhd).getUint32(mvhd[0] === 1 ? 20 : 12) || 1000;
    const out = { ...none };
    for (const t of moov.filter((q) => q.type === 'trak')) {
      const track = boxes(t.data);
      const hdlr = inside(track, 'mdia', 'hdlr');
      const kind = hdlr && text(hdlr, 8);
      if (kind === 'soun') out.sound ??= readSound(track, movieScale);
      if (kind === 'vide' && !out.fps) {
        const mdhd = inside(track, 'mdia', 'mdhd');
        const stts = inside(track, 'mdia', 'minf', 'stbl', 'stts');
        if (!mdhd || !stts) continue;
        const scale = view(mdhd).getUint32(mdhd[0] === 1 ? 20 : 12);
        const n = view(stts).getUint32(4);
        const runs = list32(stts, 8, 8, n);
        const lengths = list32(stts, 12, 8, n);
        const pictures = runs.reduce((a, b) => a + b, 0);
        const ticks = runs.reduce((a, b, i) => a + b * lengths[i], 0);
        if (pictures > 1 && ticks) out.fps = (pictures * scale) / ticks;
        out.film = readFilm(track, movieScale);
      }
    }
    return out;
  } catch {
    return none;
  }
}

// ------------------------------------------------------------------ writing

const u8 = (...v: number[]): Bytes => Uint8Array.from(v);
const u16 = (...v: number[]): Bytes => Uint8Array.from(v.flatMap((n) => [(n >> 8) & 255, n & 255]));
const u32 = (...v: number[]): Bytes => {
  const b = new Uint8Array(v.length * 4);
  const d = view(b);
  v.forEach((n, i) => d.setUint32(i * 4, n >>> 0));
  return b;
};
const join = (parts: Uint8Array[]): Bytes => {
  const b = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    b.set(p, o);
    o += p.length;
  }
  return b;
};
const name = (s: string): Bytes => Uint8Array.from(s, (c) => c.charCodeAt(0));
const box = (type: string, ...parts: Uint8Array[]): Bytes => {
  const body = join(parts);
  return join([u32(body.length + 8), name(type), body]);
};
/** Neighbours that are the same, counted. */
const grouped = (v: number[]): [number, number][] => {
  const out: [number, number][] = [];
  for (const n of v) {
    const last = out[out.length - 1];
    if (last && last[1] === n) last[0]++;
    else out.push([1, n]);
  }
  return out;
};
const FLAT = u32(0x10000, 0, 0, 0, 0x10000, 0, 0, 0, 0x40000000);

/** One encoded picture. `time`: when it is shown, in microseconds; they come in the order they are to be decoded. */
export interface Picture {
  data: Bytes;
  time: number;
  key: boolean;
}

export interface Mp4Input {
  width: number;
  height: number;
  fps: number;
  pictures: Picture[];
  /** The encoder's own description of its output (`avcC`). */
  setup: Bytes;
  /** The sound and the file it is still in. */
  sound?: { from: Blob; info: Sound; seconds: number } | null;
}

const SCALE = 90_000;

/** The finished file. Its table of contents comes first, so it starts playing before it is all there. */
export function writeMp4(o: Mp4Input): Blob {
  const step = Math.round(SCALE / o.fps);
  // pictures may be stored in another order than they are shown in
  const shown = o.pictures.map((p) => Math.round((p.time / 1e6) * o.fps));
  const ahead = Math.max(0, ...shown.map((s, i) => i - s));
  const wait = shown.map((s, i) => (s - i + ahead) * step);
  const seconds = o.pictures.length / o.fps;

  const s = o.sound;
  const pieces: Sound['pieces'] = [];
  if (s) {
    let heard = s.info.late - s.info.skip / s.info.scale;
    for (const p of s.info.pieces) {
      if (heard >= Math.min(s.seconds, seconds)) break;
      pieces.push(p);
      heard += p.ticks / s.info.scale;
    }
  }

  // stored together, half a second at a time, so a player never has to jump far
  const order: { video: boolean; i: number }[] = [];
  for (let v = 0, a = 0, t = 0; v < o.pictures.length || a < pieces.length; ) {
    const until = (order.length ? 1 : 0) + v / o.fps + 0.5;
    while (v < o.pictures.length && v / o.fps < until) order.push({ video: true, i: v++ });
    while (a < pieces.length && (t < v / o.fps || v >= o.pictures.length)) {
      t += pieces[a].ticks / s!.info.scale;
      order.push({ video: false, i: a++ });
    }
  }

  const build = (start: number): Bytes => {
    const videoAt: number[] = [];
    const soundAt: number[] = [];
    let at = start;
    for (const q of order) {
      (q.video ? videoAt : soundAt)[q.i] = at;
      at += q.video ? o.pictures[q.i].data.length : pieces[q.i].size;
    }
    const ms = Math.round(seconds * 1000);
    const track = (id: number, sound: boolean, media: { scale: number; ticks: number; info: Uint8Array; entry: Uint8Array; times: [number, number][]; sizes: number[]; at: number[]; more: Uint8Array[] }, edit: Uint8Array) =>
      box(
        'trak',
        box('tkhd', u32(3, 0, 0, id, 0, ms, 0, 0), u16(0, 0, sound ? 0x100 : 0, 0), FLAT, u32(sound ? 0 : o.width * 65536, sound ? 0 : o.height * 65536)),
        box('edts', edit),
        box(
          'mdia',
          box('mdhd', u32(0, 0, 0, media.scale, media.ticks), u16(0x55c4, 0)),
          box('hdlr', u32(0, 0), name(sound ? 'soun' : 'vide'), u32(0, 0, 0), name(sound ? 'Sound\0' : 'Video\0')),
          box(
            'minf',
            media.info,
            box('dinf', box('dref', u32(0, 1), box('url ', u32(1)))),
            box(
              'stbl',
              box('stsd', u32(0, 1), media.entry),
              box('stts', u32(0, media.times.length), u32(...media.times.flat())),
              ...media.more,
              box('stsc', u32(0, 1, 1, 1, 1)),
              box('stsz', u32(0, 0, media.sizes.length), u32(...media.sizes)),
              box('stco', u32(0, media.at.length), u32(...media.at)),
            ),
          ),
        ),
      );
    const keys = o.pictures.flatMap((p, i) => (p.key ? [i + 1] : []));
    const later = grouped(wait);
    const video = track(
      1,
      false,
      {
        scale: SCALE,
        ticks: o.pictures.length * step,
        info: box('vmhd', u32(1), u16(0, 0, 0, 0)),
        entry: box('avc1', u32(0), u16(0, 1), u32(0, 0, 0, 0), u16(o.width, o.height), u32(0x480000, 0x480000, 0), u16(1), new Uint8Array(32), u16(24, 0xffff), box('avcC', o.setup), box('colr', name('nclx'), u16(1, 1, 1), u8(0))),
        times: [[o.pictures.length, step]],
        sizes: o.pictures.map((p) => p.data.length),
        at: videoAt,
        more: [box('stss', u32(0, keys.length), u32(...keys)), ...(later.some(([, w]) => w) ? [box('ctts', u32(0, later.length), u32(...later.flat()))] : [])],
      },
      box('elst', u32(0, 1, ms, ahead * step, 0x10000)),
    );
    const heard = s ? pieces.reduce((n, p) => n + p.ticks, 0) : 0;
    const audio =
      s && pieces.length
        ? track(
            2,
            true,
            {
              scale: s.info.scale,
              ticks: heard,
              info: box('smhd', u32(0, 0)),
              entry: box('mp4a', u32(0), u16(0, 1), u32(0, 0), u16(s.info.channels || 2, 16, 0, 0), u32(Math.min(65535, s.info.rate) * 65536), box('esds', s.info.setup)),
              times: grouped(pieces.map((p) => p.ticks)),
              sizes: pieces.map((p) => p.size),
              at: soundAt,
              more: [],
            },
            s.info.late > 0.001
              ? box('elst', u32(0, 2, Math.round(s.info.late * 1000), 0xffffffff, 0x10000, Math.max(1, ms - Math.round(s.info.late * 1000)), s.info.skip, 0x10000))
              : box('elst', u32(0, 1, Math.min(ms, Math.round(((heard - s.info.skip) / s.info.scale) * 1000)), s.info.skip, 0x10000)),
          )
        : null;
    return box('moov', box('mvhd', u32(0, 0, 0, 1000, ms, 0x10000), u16(0x100, 0), u32(0, 0), FLAT, u32(0, 0, 0, 0, 0, 0, audio ? 3 : 2)), video, ...(audio ? [audio] : []));
  };

  const top = box('ftyp', name('isom'), u32(512), name('isomiso2avc1mp41'));
  const size = o.pictures.reduce((n, p) => n + p.data.length, 0) + pieces.reduce((n, p) => n + p.size, 0);
  if (size > 0xf0000000) throw new Error('This video would be over 4 GB.');
  const start = top.length + build(0).length + 8;
  return new Blob([top, build(start), u32(size + 8), name('mdat'), ...order.map((q): BlobPart => (q.video ? o.pictures[q.i].data : s!.from.slice(pieces[q.i].at, pieces[q.i].at + pieces[q.i].size)))], { type: 'video/mp4' });
}
