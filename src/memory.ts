/**
 * The engine that runs the car finder (onnxruntime-web) asks for memory with a ceiling of 4 GB, though it uses a tiny
 * part of it. iPhones refuse a ceiling that large ("RangeError: Out of memory"), and the engine never starts. A lower
 * ceiling is just as good for it: ask again for 2 GB, 1 GB, 512 MB and 256 MB.
 */
const CEILINGS = [32768, 16384, 8192, 4096]; // in pages of 64 KiB

export function roomyMemory(Original: typeof WebAssembly.Memory): (d: WebAssembly.MemoryDescriptor) => WebAssembly.Memory {
  return (d) => {
    if (d.maximum === undefined) return new Original(d);
    let last: unknown;
    for (const maximum of [d.maximum, ...CEILINGS.filter((c) => c < d.maximum! && c >= d.initial)]) {
      try {
        return new Original({ ...d, maximum });
      } catch (e) {
        if (!(e instanceof RangeError)) throw e;
        last = e;
      }
    }
    throw last;
  };
}

/** Puts it in place of WebAssembly.Memory. Call it in the worker before the engine is loaded. */
export function installRoomyMemory(): void {
  const Original = WebAssembly.Memory;
  const make = roomyMemory(Original);
  const Roomy = function (d: WebAssembly.MemoryDescriptor) {
    return make(d);
  } as unknown as typeof WebAssembly.Memory;
  Roomy.prototype = Original.prototype;
  WebAssembly.Memory = Roomy;
}
