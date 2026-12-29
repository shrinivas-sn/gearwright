# Credits and Third-Party Notices

## three.js

Gearwright renders with [three.js](https://threejs.org/) (`0.186.0`), distributed under the MIT License:

```text
The MIT License

Copyright © 2010-2026 three.js authors

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in
all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
THE SOFTWARE.
```

## Player Body & Animations (`assets/characters/operator.glb`, `assets/characters/animations/*.glb`)

| Field | Value |
|---|---|
| Base body | Rigged, 2048² PBR armored tactical operator (`operator.glb`, skinned via `scripts/skin-character.mjs`): 66 bones, 1 mesh, 1 draw call, 1 material (`Operator_Armor_PBR`, `baseColor` + `ORM` + `normal` 2048×2048 JPEG), 19 462 triangles, 1 995 632 B |
| Base mesh source | [Mint Free 3D Models — `sci-fi-soldier-character.glb`](https://mint.gg/free-3d-models/download/sci-fi-soldier-character.glb) (CC0 1.0, sha256 `e41ab77a8fe14609a5720833edac0ad1db754b229bbe0c7fb2854bb14de64fde`) |
| Skeleton & animations | [Mesh2Motion](https://github.com/Mesh2Motion/mesh2motion-app) (`static/assets/human/skeleton.glb` + 28 in-place Meshopt-compressed CC0 1.0 clips in `assets/characters/animations/`, 1 738 440 B total, 66/66 bone match) |
| SHA-256 | `9a277dbcf5928efdbde3c58d3909e1e92407818861927747fb0df560d1f4e4fb` (`operator.glb`) |
| Licence | **CC0 1.0 Universal** (public domain dedication; full text in `assets/characters/MESH2MOTION-LICENSE.txt`, per-clip checksums in `assets/characters/PROVENANCE.md`) |

## World, Weapon & Prop Models

3D hard-surface models (`assets/models/*.glb`) authored as parametric CSG scripts (`scripts/models/*.sculta`) and compiled with [`sculta-3d`](https://github.com/wrong-nebula/sculta) (`0.4.7`, pure-Rust WASM modeling engine, GPL-3.0-or-later tool).
