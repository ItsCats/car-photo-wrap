# car-photo-wrap

Take a photo of a car, get the same photo with a vinyl wrap on it. It finds the car, works out where the camera stood,
lines a 3D model up with it and prints your design onto the bodywork with the photo's own light and reflections. It can
also keep the wrap on the car live, through a phone's camera.

Everything runs in the browser. No photo or video leaves the device.

**Try it at [itashawraps.com](https://itashawraps.com).** This is the code behind "See it on your car" there. Itasha
Wraps is a free tool for designing full-car anime wraps: pick a car, put your art on it, look at it in 3D, and get
real-size files for a wrap shop.

![A grey Toyota GR86 in a car park, before and after: a black, teal and coral wrap follows its body](docs/real-photo.jpg)

*Left: an ordinary photo. Right: what comes out, with nothing placed by hand.*

## Run the demo

```sh
git clone https://github.com/ItsCats/car-photo-wrap.git
cd car-photo-wrap
npm install
npm run demo
```

It opens with a sample picture of a Mustang. You can use your own photo or your camera too.

## Use it

There is no npm package yet: copy `src/` and `models/` into a project that uses [three.js](https://threejs.org) and
`onnxruntime-web`. The code is TypeScript; the example is for [Vite](https://vite.dev).

```ts
import * as THREE from 'three';
import wasmUrl from 'onnxruntime-web/ort-wasm-simd-threaded.wasm?url';
import modelUrl from './models/u2netp.onnx?url';
import { createPhotoWrap, readCar } from './src';

// 1. your car model: which materials get wrapped, and what you call them
const car = readCar(gltf.scene, { panels: { Paint_Left: 'left', Paint_Right: 'right', Paint_Hood: 'hood' } });

// 2. your design: a canvas for each panel, laid out like the model's texture coordinates
const wrap = createPhotoWrap(new THREE.WebGLRenderer({ preserveDrawingBuffer: true }), car, { modelUrl, wasmUrl });
wrap.setArt(new Map([['left', leftCanvas], ['right', rightCanvas], ['hood', hoodCanvas]]));

// 3. a photo, as a canvas
const fit = await wrap.fit(photoCanvas);
if (fit) document.body.append(wrap.draw(photoCanvas, fit));
```

Useful options for `fit`:

| Option | What it does |
| --- | --- |
| `stretch: true` | The real car is another model than your 3D one. Its overhangs, roof, window line and width may change. |
| `focalPx` | The lens, if you know it. `focal35()` reads it from a JPEG and `focalPx()` turns it into pixels. |
| `corner` | Look only from one side, for example `'frontL'`. Use it when `fit.sure` is false and you have asked the person. |

For a live video, fit one frame and call `wrap.follow(video, frame, fit)`. `openCamera()` starts the back camera (the page
needs https). `demo/main.ts` shows all of it.

### What the 3D model needs

- Real size in metres, wheels on the ground at y = 0, nose toward -x, up +y, the car's left side toward +z. Wrap it in a
  `THREE.Group` and turn that if yours faces another way.
- A material of its own for each panel that is wrapped, with texture coordinates.
- See-through materials for the glass, or a `glass` function that says which materials are.

## How it works

1. **Find the car.** A small neural network, [U²-Net](https://github.com/xuebinqin/U-2-Net), marks which pixels are the car.
   We didn't make or train that one. Everything after it is ordinary geometry written for this project.
2. **Line it up.** The 3D car is looked at from 24 directions until its outline matches. The best few are pulled onto the
   outline exactly, and the one whose windows, lamps and wheels also sit on the photo's edges wins (`autofit.ts`, `edges.ts`,
   `pose.ts`).
3. **Read the light.** The photo tells the paint's colour, how bright white film would be there, and the tint of the light
   (`light.ts`).
4. **Draw.** Each spot of the print is lit the way the paint under it is, and the reflections go back on top (`scene.ts`).
5. **Follow.** Live, about 150 small patches are tracked from frame to frame and tied to places on the car and the ground.
   A map that corrects itself keeps the wrap from drifting (`track.ts`, `map.ts`).

## Where it struggles

- A car you have no 3D model of. `stretch` bends the nearest one to fit, and the big shapes land about right, but the edges
  are off at the nose, the lamps and the wheel arches. This is the same photo done with the Mustang from the demo:

  ![The same GR86 wrapped with a stretched 3D Mustang: the doors look right, the front does not](docs/another-car.jpg)

- A car that is cut off on both sides, or hidden behind something.
- Seen from the front left and the rear right, some cars have nearly the same outline. Then `fit.sure` is false.
- Very dark or mirror-like paint gives little light to read, so the wrap looks flatter.
- Cropped photos: the middle of the picture is taken as the middle of the lens.
- Number plates and stickers on the car are covered like the rest of the panel. You can rub parts out with `wrap.scene.setErase()`.
- Motorbikes don't work.

## Tests

```sh
npm test
npm run typecheck
```

## License

The code is under the [GNU AGPL v3 or later](LICENSE). You can use it, change it and sell things made with it. If you run a
changed version as a website or give it to people, you have to share your source code under the same license.

Some files come from other people and keep their own licenses. See [CREDITS.md](CREDITS.md).
