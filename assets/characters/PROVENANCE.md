# `assets/characters/` — imported bodies and where they came from

Per `DOCS/CONTEXT/CHARACTER-3D.md` §4 ("a licence/provenance record that must be committed with
the asset"). One entry per committed file; nothing here is loaded by a build step, so a new body
is a new file plus a row.

## `operator.glb` + `animations/*.glb` — CC0 1.0 tactical operator & 28-clip pack (v5.0.0, 29/12/2026)

Active player body for Gearwright v5.0.0 (`hazmat.glb` was retired in v5.0.0 — 976-tri PSX-era
flat-albedo mesh with only 7 clips). `operator.glb` pairs a **19 462-triangle, 2048×2048 full-PBR
armored tactical operator** (gunmetal plates, cyan visor, orange/brass trim, chest plate carrier,
utility belt, boots & gloves — 1 mesh, 1 draw call!) with the exact **66-bone Mesh2Motion UE-style
humanoid skeleton** and **28 in-place Meshopt-compressed CC0 1.0 clips**.

| | |
|---|---|
| What | A rigged, 1024² PBR tactical operator (1 mesh, 1 material `Operator_Armor_PBR`, 3 embedded 1024×1024 JPEGs downscaled from 2048² via `scripts/optimize-glbs.mjs` (`diffuse` q85 4:2:0, `orm`/`normal` q90 4:4:4; 48 MB → 12 MB VRAM); 19 462 triangles, 16 965 verts, 66 bones, 1 479 372 B) |
| Skeleton | Exact Mesh2Motion UE-style human rig (`root`, `pelvis`, `spine_01..03`, `neck_01`, `head`, `head_leaf`, `clavicle_l/r`, `upperarm_l/r`, `lowerarm_l/r`, `hand_l/r`, full fingers, `thigh_l/r`, `calf_l/r`, `foot_l/r`, `ball_l/r`) |
| Height | Normalized at build time to exact **1.800 m** (`bounds x [-0.914, 0.913] y [0.000, 1.800] z [-0.206, 0.205]`, facing `+Z`, rotated `π` on load) |
| Socket measurements | `spine_03` flat back armor plate at `-0.192 m` local `-Z` (`BACKPACK_MOUNT_Z = -0.185 m`); `pelvis` outer right hip pouch at `-0.231 m` local `-X` (`sidearm.offset.x = -0.235 m`) |
| Extensions | `operator.glb`: standard glTF 2.0 GLB (no required extensions). `animations/*.glb`: `EXT_meshopt_compression` (decoded via Three.js bundled `MeshoptDecoder`) |
| Base mesh source | `https://mint.gg/free-3d-models/download/sci-fi-soldier-character.glb` (CC0 1.0, sha256 `e41ab77a8fe14609a5720833edac0ad1db754b229bbe0c7fb2854bb14de64fde`) |
| Skeleton source | `https://raw.githubusercontent.com/Mesh2Motion/mesh2motion-app/main/static/assets/human/skeleton.glb` (CC0 1.0, sha256 `1784d9aa20e2...`, 18 688 B) |
| Build script | `node scripts/skin-character.mjs --input <sci-fi-soldier-character.glb> --skeleton <skeleton.glb> --out assets/characters/operator.glb` (region-masked welded Laplacian diffusion, 0 NaNs, 0 bad weight sums), then `node scripts/optimize-glbs.mjs --apply --only=operator` (LANCZOS 2048² → 1024² embedded JPEG downscale; geometry/skin untouched) |
| Licence | **CC0 1.0 Universal** (public domain dedication; `MESH2MOTION-LICENSE.txt`, sha256 `a2010f343487d3f7618affe54f789f5487602331c0a8d03f49e9a7c547cf0499`) |
| sha256 (`operator.glb`) | `401e2bb6b7311dcd830223e9594d5a36df34a91bb132c3bde61a3af50655de3d` |

### `animations/*.glb` — 28 in-place CC0 1.0 clips (exact 66/66 bone match, `rootD = 0.000`, 1 738 440 B total)

Source base URL: `https://raw.githubusercontent.com/Mesh2Motion/mesh2motion-app/main/static/assets/human/animations/`

| File | Clip name | Duration | Bytes | sha256 |
|---|---|---:|---:|---|
| `animations/crawl.glb` | `Crawl` | 1.667 s | 63844 | `e8aa32a3796ff709930084a1b4683b200e7f6ae1dbd74840f01c73ec9de164be` |
| `animations/crouch-idle.glb` | `Crouch_Idle` | 3.625 s | 66396 | `3a34c46805ac98ceefdda1181d42b466172c6ae55d9c667c8f672cf9c79ba26f` |
| `animations/crouch-walk.glb` | `Crouch_Walk` | 2.458 s | 63560 | `2586c27cc4bc67b574ba35b5d95653493e6747a8f1275f65ad56a5ca8ba0ce4a` |
| `animations/idle-a.glb` | `Idle_A` | 3.083 s | 61684 | `87b14d162867d6448bdf4f3e854e7fbd2901bcabafcc45aa06b64590c88eec15` |
| `animations/idle-subtle.glb` | `Idle_Subtle` | 2.542 s | 60440 | `847e7940489504963800a04c5c25fdf29532b5f92064154c8a8cc87c74bdea30` |
| `animations/jog.glb` | `Jog` | 1.167 s | 59744 | `8262507f43549549daedc4c660ee68d0aec56748140d4e81fd82b2315d37c70b` |
| `animations/jump-air.glb` | `Jump_air` | 3.083 s | 62592 | `666e9f7afec6e853bda3745296ea9e92626d2fb5ffefb6d5134a66a3a178f6eb` |
| `animations/jump-land.glb` | `Jump_Land` | 1.583 s | 65496 | `38a417280d96aa01cf34c56680863aa6435f238e581b0961d79ba06e29a03609` |
| `animations/jump-start.glb` | `Jump_Start` | 1.667 s | 65416 | `3a560b390cd4732f4a4e3f4fdcdf7000f046593ba386a0a3b907834026f62e3a` |
| `animations/pick-up.glb` | `Pick Up` | 2.333 s | 64636 | `e7cce9330a8402d733e06c60291667316182bf3f66b0e247478dfc66ebd75ff4` |
| `animations/pistol-idle-aim.glb` | `Pistol_Idle_Aim` | 1.917 s | 58360 | `b189d8024e435318e45ef684fa0bc0a7f2dee544e10cd85b54107c29010c9126` |
| `animations/pistol-idle.glb` | `Pistol_Idle` | 2.042 s | 58964 | `5da93e84972b00916abf7513ad6dad3c857e500bc6f4d2ee26f63c47bb022fa4` |
| `animations/pistol-prone.glb` | `Pistol_Prone` | 2.458 s | 58564 | `50b59e908624e3d22369fa5f8b0a9030079fe4d228ceb32d102f379daa14bf8c` |
| `animations/pistol-reload.glb` | `Pistol_Reload` | 2.500 s | 63188 | `9d466daab32637b4e1be8f6f843b452c719c91f4390cc7542bedfb9613f18c17` |
| `animations/pistol-shoot.glb` | `Pistol_Shoot` | 0.750 s | 58668 | `03b0ec7a2ae3021fd66c2339b9f4b5039283a33888a51f692793fec289ebdf7b` |
| `animations/rifle-fire.glb` | `Rifle_Fire` | 1.208 s | 60656 | `eb94aed2543bf06f74482b697e69cb0badbf57d98fdb13ef82af859dfd7d2d30` |
| `animations/rifle-idle.glb` | `Rifle_Idle` | 1.917 s | 60136 | `d7b23200c8ecdfb9b9da030d84addefdb7e24c688b842f028477197320da39b6` |
| `animations/rifle-reload.glb` | `Rifle_Reload` | 2.708 s | 64572 | `71a788327e6afdfd5d392ccc91f7330cb6f21cfe670cc491e436a9035be7ff08` |
| `animations/rifle-run.glb` | `Rifle_Run` | 0.792 s | 59128 | `1171c71e302ac3e7b9eab55f401ebff19a3af4fcf7a7376b46dcb305dfd71540` |
| `animations/rifle-walk.glb` | `Rifle_Walk` | 1.292 s | 60844 | `16d936a4b47f611dffc5b046742e0dcd9a5c0021cdd3a33b325f6a4f1978546b` |
| `animations/sprint.glb` | `Sprint` | 0.792 s | 59252 | `58b43e607111b018b105df5b4f523108564208c7a4ca3401cc87a2b464464ce5` |
| `animations/strafe-left.glb` | `Strafe_left` | 0.958 s | 60008 | `e71951fcfe62e967f1e514df1f33b9b5691c92868aa3857667fbccd8d83f9148` |
| `animations/strafe-right.glb` | `Strafe_right` | 0.958 s | 59876 | `a08aeaf5f88916b7c668a68e114ac3065ebd36098af4c0dc40cd12073d573713` |
| `animations/turn-left-90.glb` | `Turn_Left_90` | 1.983 s | 69932 | `8c1baf789c7905a9d066df5e2f5306125d8fa04d115df62d214c2793b301bdec` |
| `animations/turn-right-90.glb` | `Turn_Right_90` | 1.983 s | 68004 | `3629a2f4257216e16d0d6d9ea720e46e6a5d60dbdd7ac94c2a6178d8ee5c77df` |
| `animations/walk-backwards.glb` | `Walk_Backwards` | 0.958 s | 60316 | `8bda5df89c58b1cd7d8b1b25e577db53f71f6f2ae1b49049a097f9b515caf985` |
| `animations/walk-carry.glb` | `Walk_Carry` | 1.958 s | 61472 | `6e1c3261d8655016d26abf746c7b8a4e5a052e8dafe65dee0be9b0ec12251678` |
| `animations/walk.glb` | `Walk` | 1.625 s | 62692 | `c961d6dd99856f597ef6f4d986260b5636fb55e8132ff6d0a3765cd8a34aeef1` |

### Retired assets

- `hazmat.glb` (Mesh2Motion `psx-28-hm.glb`, 382 380 B, 976 tris, 512² baseColor-only) — **removed in v5.0.0** (replaced by `operator.glb`).
- `vanguard.glb` (Mixamo "Vanguard", 2 160 468 B, 11 376 tris) — **removed in v4.0.0** (licensing ambiguity).

### Swapping the body

`src/adapters/gltf-character.ts` loads Mesh2Motion UE-style rigs with separate `animationUrls`
(`operator.glb` + `animations/*.glb`, decoded lazily with Three.js's built-in `MeshoptDecoder`).
`?body=proc` falls back to the procedural workshop-worker rig (`src/adapters/character-rig.ts`),
and a failed fetch does too.
