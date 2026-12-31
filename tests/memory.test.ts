import { describe, expect, it } from 'vitest';
import { roomyMemory } from '../src/memory';

/** A browser that gives out memories up to a ceiling of `most` pages. */
function browser(most: number) {
  const asked: number[] = [];
  class Memory {
    constructor(readonly d: WebAssembly.MemoryDescriptor) {
      asked.push(d.maximum!);
      if (d.maximum! > most) throw new RangeError('Out of memory');
    }
  }
  return { asked, make: roomyMemory(Memory as unknown as typeof WebAssembly.Memory) };
}
const want = { initial: 256, maximum: 65536, shared: true };

describe('memory for the car finder', () => {
  it('asks for what the engine wants, and nothing else, where that is allowed', () => {
    const b = browser(65536);
    b.make(want);
    expect(b.asked).toEqual([65536]);
  });
  it('asks for less and less where a phone refuses', () => {
    const b = browser(5000);
    const m = b.make(want) as unknown as { d: WebAssembly.MemoryDescriptor };
    expect(m.d).toEqual({ initial: 256, maximum: 4096, shared: true });
    expect(b.asked).toEqual([65536, 32768, 16384, 8192, 4096]);
  });
  it('gives the refusal on when nothing is allowed', () => {
    expect(() => browser(100).make(want)).toThrow(RangeError);
  });
  it('leaves other mistakes alone', () => {
    const make = roomyMemory(class { constructor() { throw new TypeError('no'); } } as unknown as typeof WebAssembly.Memory);
    expect(() => make(want)).toThrow(TypeError);
  });
});
