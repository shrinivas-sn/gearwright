# `assets/characters/` — imported bodies and where they came from

Per `DOCS/CONTEXT/CHARACTER-3D.md` §4 ("a licence/provenance record that must be committed with
the asset"). One entry per committed file; nothing here is loaded by a build step, so a new body
is a new file plus a row.

## `hazmat.glb` + `animations/*.glb` — Mesh2Motion CC0 1.0 human body (updated 28/12/2026)

Replaces the earlier stylized `sophia.glb` (which upstream `RigConfig.ts` marks `CC-SA 4.0`, not CC0).
`hazmat.glb` is the Mesh2Motion `psx-28-hm.glb` ("Hazmat Suit Male") — an industrial respirator-suit
worker that fits Gearwright's steel-and-brass workshop aesthetic with high silhouette contrast, zero
stylized pigtails, and 4.6× faster download / 19.5× fewer triangles.

| | |
|---|---|
| What | A rigged, photo-textured industrial hazmat worker (1 mesh, 1 material, 1 embedded PNG texture `304 344` B, 976 triangles, 1 002 verts, 66 bones including full 5-finger hands, 382 380 B) |
| Skeleton | UE-style human rig: `root`, `pelvis`, `spine_01..03`, `neck_01`, `head`, `clavicle_l/r`, `upperarm_l/r`, `lowerarm_l/r`, `hand_l/r`, full fingers (`index/middle/ring/pinky/thumb_01..04_l/r`), `thigh_l/r`, `calf_l/r`, `foot_l/r`, `ball_l/r` |
| Height | 1.917 m raw (`bounds min [-1.000, -0.041, -0.202] max [0.998, 1.875, 0.172]`), scaled at load to `PLAYER_BODY_HEIGHT` (1.80 m) |
| Extensions | `hazmat.glb`: `KHR_materials_specular` (standard glTF 2.0 GLB). `animations/*.glb`: `EXT_meshopt_compression` (decoded via Three.js bundled `MeshoptDecoder`) |
| Source | `https://raw.githubusercontent.com/Mesh2Motion/mesh2motion-app/main/static/assets/human/variations/psx-28-hm.glb` |
| Licence | **CC0 1.0 Universal** (confirmed via Mesh2Motion `src/lib/RigConfig.ts` default `license: 'CC0'` and `MESH2MOTION-LICENSE.txt`, sha256 `a2010f343487d3f7618affe54f789f5487602331c0a8d03f49e9a7c547cf0499`) |
| Author | `elbolilloduro` (character model, CC0 1.0); rigged by Mesh2Motion contributors |
| sha256 | `7f7723e21681462542b3b90d59b1a769b197534cf0ff91765d213f93244121dc` |

### `animations/*.glb` — 100 % in-place CC0 1.0 clips (exact 66/66 bone match with `hazmat.glb`)

Every clip was decoded with `MeshoptDecoder` and verified against `hazmat.glb` (0 missing bones, 0 extra bones; in-place `root` delta `(0, 0, 0)` on all 7 clips):

| File | Clip name | Duration | Bytes | `pelvis` height range (Z-up rig) | sha256 |
|---|---|---:|---:|---|---|
| `animations/idle-subtle.glb` | `Idle_Subtle` | 2.542 s | 60 440 | `0.87..0.88 m` (`d=(0.002, 0.001, 0.009)`) | `847e7940489504963800a04c5c25fdf29532b5f92064154c8a8cc87c74bdea30` |
| `animations/walk.glb` | `Walk` | 1.625 s | 62 692 | `0.87..0.92 m` (`d=(0.068, 0.000, 0.052)`) | `c961d6dd99856f597ef6f4d986260b5636fb55e8132ff6d0a3765cd8a34aeef1` |
| `animations/sprint.glb` | `Sprint` | 0.792 s | 59 252 | `0.79..0.93 m` (`d=(0.036, 0.000, 0.138)`) | `58b43e607111b018b105df5b4f523108564208c7a4ca3401cc87a2b464464ce5` |
| `animations/crouch-idle.glb` | `Crouch_Idle` | 3.625 s | 66 396 | `0.47 m` (`d=(0.000, 0.000, 0.000)`) | `3a34c46805ac98ceefdda1181d42b466172c6ae55d9c667c8f672cf9c79ba26f` |
| `animations/crouch-walk.glb` | `Crouch_Walk` | 2.458 s | 63 560 | `0.47..0.52 m` (`d=(0.044, 0.006, 0.059)`) | `2586c27cc4bc67b574ba35b5d95653493e6747a8f1275f65ad56a5ca8ba0ce4a` |
| `animations/crawl.glb` | `Crawl` | 1.667 s | 63 844 | `0.15..0.21 m` (`d=(0.000, 0.009, 0.061)`) | `e8aa32a3796ff709930084a1b4683b200e7f6ae1dbd74840f01c73ec9de164be` |
| `animations/walk-carry.glb` | `Walk_Carry` | 1.958 s | 61 472 | `0.78..0.88 m` (`d=(0.066, 0.001, 0.104)`) | `6e1c3261d8655016d26abf746c7b8a4e5a052e8dafe65dee0be9b0ec12251678` |

Source base URL: `https://raw.githubusercontent.com/Mesh2Motion/mesh2motion-app/main/static/assets/human/animations/`

## `vanguard.glb` — legacy fallback body (added 15/10/2026)

Kept in place as legacy reference; superseded by CC0 `hazmat.glb` + `animations/*.glb`.

| | |
|---|---|
| What | A rigged, textured humanoid in gear (helmet, vest, backpack, gloves, boots): 49 bones, 2 meshes, 11 376 triangles, 2 160 468 B uncompressed |
| Clips | `Idle` (1.97 s), `Walk` (1.03 s), `Run` (0.70 s), `TPose` (unused) — all **in place** |
| Facing | −Z in the model's own bind pose |
| Height | 1.83 m at the file's own scale |
| Source | `https://raw.githubusercontent.com/mrdoob/three.js/dev/examples/models/gltf/Soldier.glb` |
| Author | Character by **Mixamo** ("Vanguard"); three.js ships it as an example model |
| sha256 | `dfb230fc1f942f259dd00281a1186953ad602fc5d69067ce63e24b2aa439736b` |
| Licence | Mixamo content is royalty-free for use under Adobe's terms; this copy is redistributed here as a three.js example asset. Superseded by CC0 `hazmat.glb` above. |

### Swapping the body

`src/adapters/gltf-character.ts` supports both single-file Mixamo rigs (`vanguard.glb`) and
Mesh2Motion UE-style rigs with separate `animationUrls` (`hazmat.glb` + `animations/*.glb`,
decoded lazily with Three.js's built-in `MeshoptDecoder`). `?body=proc` falls back to the
procedural workshop-worker rig (`src/adapters/character-rig.ts`), and a failed fetch does too.
