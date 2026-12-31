# See a wrap on a photo or video of your car

**[Open it in your browser](https://itscats.github.io/car-photo-wrap/)**. There is nothing to install and no account to make.

Pick a photo of a car and it puts a vinyl wrap on it, bent over the body and lit the way your photo is. It works out by
itself where the car is and which way it faces.

It works on **videos** too: walk around your car, or film it driving, and get the same video back with the wrap on and its
sound kept. Or point your phone's camera at a car and watch the wrap stay on it live.

![A grey Toyota GR86 in a car park, before and after: a black, teal and coral wrap follows its body](docs/real-photo.jpg)

*Left: an ordinary photo. Right: what comes out, with nothing placed by hand.*

**Want your own design on it?** That's what [itashawraps.com](https://itashawraps.com) is for. It's a free tool for
designing full-car anime wraps: pick your car, put your art on it, look at it in 3D, and get real-size files for a wrap
shop. This is the code behind "See it on your car" there.

## Use a 3D model of your own car

> **Without one, the wrap can look off.** The page has to know the exact shape of your car. If you use another car's model,
> it is stretched to fit, but mirrors, lights, bumpers and window edges won't all line up.

![The same photo twice: with a 3D model of the right car the wrap follows every line, with a stretched Mustang it runs over the lights, the mirror and the bumper](docs/right-and-wrong-model.jpg)

*Left: with a 3D model of this car. Right: with the Mustang, stretched to fit.*

1. Find a 3D model of your car, for example on [Sketchfab](https://sketchfab.com/search?features=downloadable&q=car&type=models),
   and download the GLB version. FBX, OBJ, glTF and the ZIP they come in work too.
2. Press "Use your own 3D car" and choose the file. The page works out the front, the paint and the windows. If it got a
   part wrong, tap that part on the car.
3. Choose a photo or a video of your car.

No 3D model? You can still try it with the Mustang that is already there: tick the box that says your car is a different
model. Expect it to look off in places, as in the picture on the right.

## Your files stay yours

Everything runs in your browser. Your photos, your videos, your camera and your 3D models are never uploaded: there is no server to
send them to. You don't have to take our word for it, because all the code is here. Or test it: turn off
your internet after the first photo and try another one. It still works.

## Where it struggles

- A car with no 3D model of its own, as shown above.
- 3D models made as one solid piece, because the paint can't be told apart from the windows.
- A car that is cut off on both sides of the photo, or hidden behind something.
- Very dark or mirror-like paint. It gives little light to read, so the wrap looks flatter.
- Cropped photos. The middle of the picture is taken as the middle of the lens.
- Number plates and stickers on the car get covered like the rest of the panel.
- Videos: people or things that pass in front of the car get the wrap drawn over them. Only the first minute is used, and
  making it takes a little longer than the video on a computer, and more on a phone.
- Firefox often can't open videos made with an iPhone. Chrome, Edge and Safari can.
- Motorbikes don't work.

---

## For developers

```sh
git clone https://github.com/ItsCats/car-photo-wrap.git
cd car-photo-wrap
npm install
npm run demo
```

There is no npm package yet: copy `src/` and `models/` into a project that uses [three.js](https://threejs.org),
`onnxruntime-web` and `fflate`. The code is TypeScript; the example is for [Vite](https://vite.dev).

```ts
import * as THREE from 'three';
import wasmUrl from 'onnxruntime-web/ort-wasm-simd-threaded.wasm?url';
import modelUrl from './models/u2netp.onnx?url';
import { createPhotoWrap, draftOf, makeCar, openModel } from './src';

// 1. any 3D car file: it is split into panels for you
const { root } = await openModel(files);
const draft = draftOf(root);
const { car, panels } = await makeCar(draft, draft.lengthM ?? 4.5);

// 2. your design: a canvas for each panel, in real size (panels say how wide and high, in metres)
const wrap = createPhotoWrap(new THREE.WebGLRenderer({ preserveDrawingBuffer: true }), car, { modelUrl, wasmUrl });
wrap.setArt(new Map(panels.map((p) => [p.id, drawPanel(p)])));

// 3. a photo, as a canvas
const fit = await wrap.fit(photoCanvas);
if (fit) document.body.append(wrap.draw(photoCanvas, fit));
```

- **Let people check the split.** `draftOf` only guesses. `createPreview` shows the car with its paint and windows coloured
  in, and `draft.paint`, `draft.glass` and `draft.frame` can be changed before `makeCar`. `demo/owncar.ts` does all of it.
- **A model you prepared yourself.** Skip step 1 and use `readCar(model, { panels: { Paint_Left: 'left' } })`, with the names
  of your materials. It should be in metres, with the wheels on the ground, the nose toward -x and the car's left side
  toward +z.
- **A video file.** `const film = await wrap.video(file)` follows the car. Then `film.play(...)` shows it, and
  `await film.save({ gain: 1, keep: 1, show: 1 })` gives an MP4 with the original sound. Call `film.close()` at the end.
- **Live video.** Fit one frame, then call `wrap.follow(video, frame, fit)`. `openCamera()` starts the back camera (the page
  needs https).

Useful options for `fit`:

| Option | What it does |
| --- | --- |
| `stretch: true` | The real car is another model than the 3D one. Its overhangs, roof, window line and width may change. |
| `focalPx` | The lens, if you know it. `focal35()` reads it from a JPEG and `focalPx()` turns it into pixels. |
| `corner` | Look only from one side, for example `'frontL'`. Use it when `fit.sure` is false and you have asked the person. |

### How it works

1. **Split the 3D car** (`src/model/`). It is looked at from all sides to work out which way it faces, what is paint and
   what is glass. Then every painted triangle goes to a panel: sides, hood, roof, trunk and bumpers.
2. **Find the car in the photo.** A small neural network, [U²-Net](https://github.com/xuebinqin/U-2-Net), marks which pixels
   are the car. We didn't make or train that one. Everything else here is ordinary geometry written for this project.
3. **Line it up.** The 3D car is looked at from 24 directions until its outline matches. The best few are pulled onto the
   outline exactly, and the one whose windows, lamps and wheels also sit on the photo's edges wins (`autofit.ts`,
   `edges.ts`, `pose.ts`).
4. **Read the light.** The photo tells the paint's colour, how bright white film would be there, and the tint of the light
   (`light.ts`).
5. **Draw.** Each spot of the print is lit the way the paint under it is, and the reflections go back on top (`scene.ts`).
6. **Follow.** About 150 small patches are tracked from frame to frame and tied to places on the car and the ground.
   A map that corrects itself keeps the wrap from drifting (`track.ts`, `map.ts`). In a video file the car is also found
   anew about once a second, and any drift by then is taken back out over the frames in between (`src/video/follow.ts`).
   The browser's own decoder and encoder read and make the pictures (`stream.ts`, `save.ts`); the sound is copied over untouched (`src/video/mp4.ts`).

### Tests

```sh
npm test
npm run typecheck
```

## License

The code is under the [GNU AGPL v3 or later](LICENSE). You can use it, change it and sell things made with it. If you run a
changed version as a website or give it to people, you have to share your source code under the same license.

Some files come from other people and keep their own licenses. See [CREDITS.md](CREDITS.md). A 3D model you download
yourself has a license too, so check that it allows what you want to do.
