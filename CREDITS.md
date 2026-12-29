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

## Player Body & Animations (`assets/characters/hazmat.glb`, `assets/characters/animations/*.glb`)

| Field | Value |
|---|---|
| Base body | Rigged, textured industrial hazmat worker (`psx-28-hm.glb`): 66 bones, 1 mesh, 1 material (`Character_28_HM`), 1 embedded PNG (`304 344` B), 976 triangles, 382 380 B |
| Animations | 7 in-place Meshopt-compressed CC0 1.0 clips (`idle-subtle`, `walk`, `sprint`, `crouch-idle`, `crouch-walk`, `crawl`, `walk-carry`; 437 656 B total, 66/66 bone match) |
| Source | [Mesh2Motion](https://github.com/Mesh2Motion/mesh2motion-app) (`static/assets/human/variations/psx-28-hm.glb` & `static/assets/human/animations/`) |
| Author | `elbolilloduro` (character model, CC0 1.0); rigged and animated by Mesh2Motion contributors |
| SHA-256 | `7f7723e21681462542b3b90d59b1a769b197534cf0ff91765d213f93244121dc` (`hazmat.glb`) |
| Licence | **CC0 1.0 Universal** (full text in `assets/characters/MESH2MOTION-LICENSE.txt`, per-clip checksums in `assets/characters/PROVENANCE.md`) |

## World, Weapon & Prop Models

3D hard-surface models (`assets/models/*.glb`) authored as parametric CSG scripts (`scripts/models/*.sculta`) and compiled with [`sculta-3d`](https://github.com/wrong-nebula/sculta) (`0.4.7`, pure-Rust WASM modeling engine, GPL-3.0-or-later tool).
