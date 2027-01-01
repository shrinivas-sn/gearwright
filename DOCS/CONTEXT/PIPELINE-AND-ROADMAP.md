# Asset Pipeline, Research Sources & Future Roadmap

Handoff reference for continuing Gearwright one version at a time (starting after `v5.6.0`).

## 1. 3D Models, Rigging & Animation Pipeline (in-repo, reproducible)

| Layer | Source / Tool | Exact Scripts & Outputs | Key Invariants |
|---|---|---|---|
| **Player body (`operator.glb`)** | CC0 1.0 base (`mint.gg/free-3d-models/download/sci-fi-soldier-character.glb`) + CC0 1.0 Mesh2Motion 66-bone skeleton (`Mesh2Motion/mesh2motion-app`, see [PROVENANCE.md](file:///E:/gearwright/assets/characters/PROVENANCE.md)) | [skin-character.mjs](file:///E:/gearwright/scripts/skin-character.mjs) → [rebuild-operator.py](file:///E:/gearwright/scripts/rebuild-operator.py) → `node scripts/optimize-glbs.mjs --apply --only=operator` → `assets/characters/operator.glb` (`1,665,440 B`, 19,470 tris, 1024² PBR, 1 mesh / 1 draw) | Height `1.800 m`; watertight (`boundary=0`, `non-manifold=0`); **keep all 66 rest bones/IBMs identical** because all 28 animation GLBs contain constant finger translation tracks |
| **Animations (28 GLBs)** | CC0 1.0 Mesh2Motion human animation pack (`assets/characters/animations/*.glb`, `EXT_meshopt_compression`) | [repair-animations.py](file:///E:/gearwright/scripts/repair-animations.py) (Python 3.13 + `numpy` + `scipy` + `meshoptimizer`) → repairs `sprint.glb`, `jog.glb`, `walk.glb` | Zero loop seams (`0.00 cm / 0.0°`), symmetric `0.50/0.50` sprint, calm `jog.glb` bounce (`0.114 m`), `ball.y >= 0`, left-strike aligned (`t=0.00–0.01`); back up originals before editing |
| **Weapons (6 GLBs)** | Procedural hard-surface Python builder (`numpy`) | [rebuild-weapons.py](file:///E:/gearwright/scripts/rebuild-weapons.py) → `assets/models/weapon_*.glb` (uncompressed, vertex `COLOR_0` AO) | Origin `(0,0,0)` = rear grip palm center, `+Z` muzzle, `-Z` stock; muzzle/stock lengths must match `src/core/weapon-mount.ts` |
| **Props & machines (60 GLBs)** | Procedural `.sculta` definitions ([scripts/models/](file:///E:/gearwright/scripts/models)) | `*.sculta` → `assets/models/*.glb` → [optimize-glbs.mjs](file:///E:/gearwright/scripts/optimize-glbs.mjs) (offline `meshoptimizer` simplification) | **Uncompressed GLBs** on purpose so `gltf-props.ts` skips `MeshoptDecoder` WASM init on cold boot; max AABB Δ `≤ 0.02 m` |
| **Procedural fallback body** | Zero-asset TypeScript rig | [character-rig.ts](file:///E:/gearwright/src/adapters/character-rig.ts) (`?body=proc`) | Mirrors `CharacterUpdate` / `CharacterFacts` seam; used if GLB fetch fails |
| **Local toolchain** | Python 3.13 (`numpy`, `scipy`, `Pillow`), Node 22 (`meshoptimizer`, `three` 0.186.0, `vitest`, `vite`), Chrome CDP | [browser-check.mjs](file:///E:/gearwright/scripts/browser-check.mjs) (no Blender required) | Always run `npm run typecheck`, `npx vitest run`, `npm run build`, and `--production` browser gates after changes |

### Common external CC0 / free 3D & animation references
- **Mesh2Motion** (`github.com/Mesh2Motion/mesh2motion-app`) — open-source humanoid skeleton & 28+ CC0 clips (already used here).
- **Quaternius Universal Animation Library** — 120+ CC0/free humanoid clips compatible with standard rigs (see [CHARACTER-3D.md](file:///E:/gearwright/DOCS/CONTEXT/CHARACTER-3D.md)).
- **glTF Transform CLI** (`gltf-transform.dev/cli`) — offline optimize / `meshopt` / `ktx2` (Basis) compression reference.
- **Three.js r186 bundled tools** (`node_modules/three/examples/jsm/`) — `MeshoptDecoder`, `BufferGeometryUtils.mergeGeometries`, `SkeletonUtils`, `compileAsync`.

## 2. Gaming Research Sources (by domain)

- **Locomotion, springs & transitions:**
  - Daniel Holden, *"Spring-It-On: The Game Developer's Spring-Roll-Call"* (`theorangeduck.com`) — closed-form critically damped springs (`src/core/arm-ik.ts`).
  - David Bollo, *"Inertialization: High-Performance Animation Transitions in Gears of War"*, GDC 2018 — offset-decay transitions without dual-clip pop.
- **IK, wrist rotation & forearm twist:**
  - Ming-Lun Chou, *"Swing-Twist Quaternion Decomposition"* (`allenchou.net`) — pronation/supination twist clamping (`[-1.40, +1.57] rad`) without candy-wrapper collapse.
  - Frame-local / yaw-carried `ElbowPole` + hard chest forward-hemisphere clamp (`src/adapters/gltf-character.ts`).
- **Articulated fingers & prehension:**
  - Feix, T. et al. (2016), *"The GRASP Taxonomy of Human Grasp Types"*, IEEE THMS — power wrap vs rim pinch vs pistol/rifle/c-clamp presets (`src/core/hand-pose.ts`).
  - Lee, K. S. & Jung, M. C. (2014), *"Flexion and extension angles of resting fingers and wrist"*, Int. J. Ind. Ergon. — Finger Flexion Cascade (`[0.75, 0.90, 1.00, 1.15]`).
  - Jeannerod, M. (1981, 1984) — reach preshape MGA (60–75%), ~40 ms thumb lag, load-settle dip, release splay.
- **Physics & collision:**
  - See [PHYSICS-MECHANICS.md](file:///E:/gearwright/DOCS/CONTEXT/PHYSICS-MECHANICS.md) — PhysX / Unity Character Controllers, Forge3D collide-and-slide, 2D SAT for oriented boxes (`src/core/geometry.ts`, `src/adapters/kinematic-physics.ts`).
- **Browser perf & glTF loading:**
  - See [CHARACTER-3D.md](file:///E:/gearwright/DOCS/CONTEXT/CHARACTER-3D.md) — `meshopt` vs Draco, KTX2/Basis, draw-call/triangle budgets (`src/core/perf.ts`: 150 draws, 250k tris, 8 lights, 16.67 ms), `renderer.compileAsync`.

## 3. One-Version-At-A-Time Roadmap (Physics, Mechanics & Browser Load)

Keep ADR-003/ADR-004 boundaries intact (simulation owns pose & deterministic rules; presentation only reads; no heavy WASM physics engine unless explicitly decided via ADR):

1. ✅ **`v5.5.0` — Browser Load Efficiency & Cold-Boot Trim** *(shipped 2027-01-01)*
   - Deferred off-sector v4 GLB fetches in `src/v4-runtime.ts`: sector asset registry, visible-sector requests at boot, `3.5 m` boundary-door proximity prefetch, `4 s` post-boot idle prefetch one sector per slice; entering a sector requests its assets immediately.
   - Eliminated the `gltf-character.ts` static + dynamic import warning: `three-renderer.ts` imports `WEAPON_MUZZLE_LEAD` / `weaponGripSpecOf` from `v4-assets.ts`; `gltf-character` stays lazy (`86.11 kB` / gzip `24.68 kB`), `index` `720.94 kB` / gzip `202.78 kB`.
   - Added the `cold` gate to `scripts/browser-check.mjs` (request count, transferred MB, TTFF, GLB count, off-sector deferral); measured `94` requests, `6.23 MB`, `~0.9–1.8 s` TTFF, off-sector none; budgets `120` requests / `8 MB` / `4000 ms`.
   - KTX2/lazy evaluation: **not adopted now**. `operator.glb` is `1.67 MB` on the wire (1024² PBR as lossless-WebP ORM/normal + 4:4:4 JPEG diffuse + lossless meshopt); KTX2 would cut VRAM (`~12 MB` RGBA8 → `~2–3 MB` compressed) but adds a Basis transcoder WASM/JS path and lossy normal/ORM risk for at most ~1 MB wire saving. Body + 28 clips already preload asynchronously without blocking first frame; keep that behaviour.
2. ⚙️ **`v5.6.0` — Physics Feel Pass** *(partially shipped 2027-01-01)*
   - ✅ Surface friction: `StaticCollider.surface` (`metal`/`concrete`/`grate`/`slick`) → `MoveResult.groundSurface` → `PlayerController` grounding response scale; Steam Works floor `grate`, Crucible floor `concrete`.
   - ✅ Mass/inertia feel: held rotation and hold-follow scale by `massClass` (standard unchanged, light snappier, heavy slower).
   - ✅ Bounded deterministic drop bounce (one settle bounce on hard landings, rest height unchanged).
   - ⏳ Still to do: authored slopes/ramps + stair geometry beyond the `0.35 m` step-up, loose-prop push/slide impulses, and dynamic ankle foot IK on `gltf-character.ts` (pelvis foot-drop remains).
3. **`v5.7.0` — Deeper Mechanical Systems & Tactile Interactions**
   - Gear ratio & torque simulation (`torque = load`, stalling, visible RPM coupling across meshed gear chains, pressure relief vents & steam leaks reacting physically to overpressure).
   - Manual wrench/bolt/valve cranking with synchronized two-hand `HandPoseDriver` grips, diegetic torque resistance, and `SNAP-ASSIST.md` feedback sign-off.
   - Clean up `strafe-left/right.glb` & `walk-backwards.glb` minor seams + `strafe-right` `-1.9 cm` ball dip via `scripts/repair-animations.py`; add procedural inertialization offset decay for clip transitions.
4. **`v5.8.0` — Polish, Audio & World Cohesion**
   - Resolve `pk/hub-pistol` vs default `Fitter P9` and `door/branch-a` initial state design sign-offs.
   - Close-up front-side finger/holster camera probe in `browser-check.mjs` (verify grip contacts on crates, pipes, valves, gears, pistols, shotguns, sniper, DMR).
   - Surface-aware footstep/drop/scrape audio (metal, concrete, water/steam) locked to gait phase & impact speed.
