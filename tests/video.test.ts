import { describe, expect, it, vi } from 'vitest';

vi.stubGlobal('navigator', { userAgent: 'test' });
const { between, driftOf } = await import('../src/video/follow');
import { moved } from '../src/map';
import type { Pose, V3 } from '../src/pose';
import { videoInfo, writeMp4, type Picture } from '../src/video/mp4';

const pose = (yaw: number, c: V3): Pose => ({ r: [Math.cos(yaw), 0, -Math.sin(yaw), 0, 1, 0, Math.sin(yaw), 0, Math.cos(yaw)], c, f: 1000 });

describe('the drift taken back out', () => {
  it('finds the small move from one camera to another', () => {
    const a = pose(0.4, [-3, 1.5, 5]);
    const b = moved(a, [0.02, -0.05, 0.01], [0.1, -0.02, 0.3]);
    const n = between(a, b);
    [0.02, -0.05, 0.01].forEach((v, i) => expect(n.turn[i]).toBeCloseTo(v, 6));
    [0.1, -0.02, 0.3].forEach((v, i) => expect(n.step[i]).toBeCloseTo(v, 6));
    expect(between(a, a).turn.every((v) => Math.abs(v) < 1e-6)).toBe(true);
  });
  it('goes smoothly from check to check, and hardly listens to a bad one', () => {
    const knots = [0, 30, 60, 90, 120].map((at) => ({ at, match: at === 60 ? 0.88 : 0.97, off: { turn: [0, 0, 0] as V3, step: [at === 60 ? 1 : at / 1000, 0, 0] as V3 } }));
    const drift = driftOf(knots, 30);
    expect(drift(60).step[0]).toBeLessThan(0.45);
    expect(drift(45).step[0]).toBeCloseTo((drift(30).step[0] + drift(60).step[0]) / 2, 6);
    expect(drift(500).step[0]).toBeCloseTo(drift(120).step[0], 6);
  });
});

describe('the finished file', () => {
  const pictures: Picture[] = Array.from({ length: 60 }, (_, i) => ({ data: new Uint8Array(100 + i).fill(i), time: Math.round((i * 1e6) / 29.97), key: i % 30 === 0 }));
  const sounds = Array.from({ length: 120 }, (_, i) => new Uint8Array(20 + (i % 5)).fill(200));
  const from = new Blob([new Uint8Array(1000), ...sounds]);
  let at = 1000;
  const pieces = sounds.map((s) => {
    const p = { at, size: s.length, ticks: 1024 };
    at += s.length;
    return p;
  });
  const sound = { from, seconds: 60, info: { scale: 44100, channels: 2, rate: 44100, setup: new Uint8Array([0, 0, 0, 0, 3, 1, 2]), pieces, skip: 2112, late: 0 } };

  it('says what is in it, and its sound can be found again', async () => {
    const file = writeMp4({ width: 1280, height: 720, fps: 29.97, pictures, setup: new Uint8Array([1, 100, 0, 40, 255, 225, 0, 0]), sound });
    const info = await videoInfo(file);
    expect(info.fps).toBeCloseTo(29.97, 1);
    expect(info.sound).toMatchObject({ scale: 44100, channels: 2, skip: 2112, late: 0 });
    expect(info.film).toMatchObject({ codec: 'avc1.640028', turns: 0, width: 1280, height: 720 });
    expect(info.film!.seconds).toBeCloseTo(60 / 29.97, 2);
    expect(info.film!.pieces).toHaveLength(60);
    expect(info.film!.pieces.filter((p) => p.key)).toHaveLength(2);
    expect(info.film!.pieces[30].time / 1e6).toBeCloseTo(30 / 29.97, 3);
    expect(new Set(new Uint8Array(await file.slice(info.film!.pieces[7].at, info.film!.pieces[7].at + info.film!.pieces[7].size).arrayBuffer()))).toEqual(new Set([7]));
    // two seconds of pictures: no more sound than that
    const heard = info.sound!.pieces.reduce((n, p) => n + p.ticks, 0) / 44100;
    expect(heard).toBeGreaterThan(2);
    expect(heard).toBeLessThan(2.1);
    for (const p of [info.sound!.pieces[0], info.sound!.pieces[50]]) expect(new Set(new Uint8Array(await file.slice(p.at, p.at + p.size).arrayBuffer()))).toEqual(new Set([200]));
  });
  it('has its table of contents before the pictures', async () => {
    const b = new Uint8Array(await writeMp4({ width: 64, height: 64, fps: 30, pictures, setup: new Uint8Array(4) }).arrayBuffer());
    const s = String.fromCharCode(...b.slice(0, 4000));
    expect(s.indexOf('moov')).toBeGreaterThan(0);
    expect(s.indexOf('moov')).toBeLessThan(s.indexOf('mdat') === -1 ? 1e9 : s.indexOf('mdat'));
  });
  it('other files are simply unknown', async () => {
    expect(await videoInfo(new Blob([new Uint8Array(500).fill(7)]))).toEqual({ fps: null, sound: null, film: null });
    expect(await videoInfo(new Blob([]))).toEqual({ fps: null, sound: null, film: null });
  });
});
