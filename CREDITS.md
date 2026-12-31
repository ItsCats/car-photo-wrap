# Credits

| File | What it is | By | License |
| --- | --- | --- | --- |
| `models/u2netp.onnx` | U²-Net, small version, which finds the car. [Original project](https://github.com/xuebinqin/U-2-Net), ONNX file from [rembg](https://github.com/danielgatis/rembg). Not changed. | Xuebin Qin and others | Apache-2.0, in `models/LICENSE-U2Net.txt` |
| `demo/public/mustang.glb` | ["Ford Mustang GT 2019"](https://sketchfab.com/3d-models/ford-mustang-gt-2019-5b737fd21a5f432080ee32b12cf26a37). Changed: front, sides, hood, tail, lamps, mirrors and wheels rebuilt to the 2015–2017 shape, badges removed, split into wrap panels. | broawz.n.nove | [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) |
| `demo/public/sample.jpg` | A rendering of that car in the scene ["Lot 02"](https://polyhaven.com/a/lot_02). | Scene: Poly Haven | Car CC BY 4.0, scene CC0 |
| `docs/real-photo.jpg`, `docs/right-and-wrong-model.jpg` | [Photo of a Toyota GR86](https://commons.wikimedia.org/wiki/File:23_Toyota_GR_86_Base.jpg), cropped, with a wrap added. | HJUdall | CC0 |

The wrap in `docs/real-photo.jpg` was lined up with ["Toyota GR86 (ZN8)"](https://sketchfab.com/3d-models/toyota-gr86-zn8-4919d14eba9640599e838230e8e5ed74)
by Mona x Supercars (CC BY 4.0). That model is not in this repository.

The code uses [three.js](https://threejs.org) (MIT) and [ONNX Runtime Web](https://onnxruntime.ai) (MIT), installed by npm.

Not affiliated with Ford, Toyota or any other carmaker.
