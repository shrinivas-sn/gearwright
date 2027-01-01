# Project Status — Gearwright

**Branch:** `main` | **Date:** 2027-01-01 | **Phase:** `v5.6.0` released & pushed (`package.json` `5.6.0`, tag `v5.6.0`)
**Worktree:** `E:\gearwright` · **Status:** `DOCS/STATUS.md` (index `DOCS/README.md`, overflow `DOCS/WORK/archive.md`)
**Live:** https://shrinivas-sn.github.io/gearwright/ · **Repository:** https://github.com/shrinivas-sn/gearwright

## Shipped / Checkpointed State

- **`v5.6.0` released — Physics Feel Pass (2027-01-01):**
  - Surface friction: `StaticCollider.surface` (`metal`/`concrete`/`grate`/`slick`) propagates through `KinematicPhysics` support queries as optional `MoveResult.groundSurface`; `PlayerController` scales grounded accel/decel response per surface (`metal 1.0`, `concrete 0.86`, `grate 1.1`, `slick 1.65`). Steam Works floor tagged `grate`, Crucible floor tagged `concrete`; untagged floors keep the prior feel.
  - Carry mass & inertia: `ManipulationSystem` scales held rotation (`light 1.2 / standard 1.0 / heavy 0.72`) and hold-follow responsiveness (`light 1.08 / standard 1.0 / heavy 0.78`) by `massClass`.
  - Drop settle: hard landings give one bounded deterministic bounce (threshold `1.6 m/s`, restitution `0.18`) before settling exactly at rest height.
  - Still deferred from the physics roadmap: authored slopes/stairs beyond the existing `0.35 m` step-up, loose-prop pushing, and dynamic ankle foot IK on `gltf-character.ts` (pelvis foot-drop remains).
- **`v5.5.0` released — Browser Load Efficiency & Cold-Boot Trim (2027-01-01):**
  - `src/v4-runtime.ts`: deferred off-sector v4 GLB fetches. Boot requests only assets for visible sectors (hub + open gallery); `updateVisibleSectors` prefetches the adjacent sector within `3.5 m` of its boundary door, and a `4 s` post-boot idle loop streams remaining sectors one idle slice at a time. Visiting a sector requests its assets immediately; shared boundary-door assets are registered under both sectors.
  - `src/adapters/three-renderer.ts`: eliminated the `gltf-character.ts` static + dynamic import chunk warning by taking `WEAPON_MUZZLE_LEAD` / `weaponGripSpecOf` from the adapter re-export in `v4-assets.ts`; `gltf-character` stays in its own lazy chunk (`86.11 kB` / gzip `24.68 kB`), `index` is `720.94 kB` / gzip `202.78 kB`, `three` is `627.25 kB` / gzip `159.04 kB`; Vite build has no chunk warning.
  - `scripts/browser-check.mjs`: new `cold` scenario (fresh cache-disabled navigation) measures request count, transferred MB, time to first frame and GLB requests, with budgets `120 requests / 8 MB / 4000 ms`, and fails if off-sector works/crucible GLBs (`wall_turret`, `laser_emitter`, `terminal_console`) are fetched during boot. Measured: **94 requests, 6.23 MB, 1.81 s TTFF, 87 GLBs, off-sector none**.
  - KTX2/lazy evaluation for `operator.glb` (**not adopted**): the GLB is `1.67 MB` (1024² PBR as lossless-WebP ORM/normal + 4:4:4 JPEG diffuse + lossless meshopt); KTX2 would cut VRAM (`~12 MB` RGBA8 → `~2–3 MB` compressed) but adds a Basis transcoder WASM/JS path and lossy normal/ORM risk for at most ~1 MB wire saving. The body + 28 clips already preload asynchronously without blocking the first frame. Recorded in `DOCS/CONTEXT/CHARACTER-3D.md` and `DOCS/CONTEXT/PIPELINE-AND-ROADMAP.md`.
- **`v5.4.0` released (`acae811` → smooth-run, rotation-safe IK & 30-bone fingers pass):**
  - Repaired `sprint.glb`/`jog.glb`/`walk.glb` (`scripts/repair-animations.py`: `0.00` seams, `0.50/0.50` sprint, `0.114 m` jog bounce, phase-aligned left strike) and conformed `operator.glb` sculpted hands to Mesh2Motion bone rays (`scripts/rebuild-operator.py`: `9.35 → 2.56 cm` max 3D error, watertight, `1,665,440 B`).
  - Added Holden critically damped springs, Chou swing-twist forearm clamping, yaw-carried `ElbowPole`, `splitGripForPart`, pure 30-bone `HandPoseDriver` (`src/core/hand-pose.ts`), shared `strideLengthForSpeed`, running `landWeight` envelope, and fixed diagonal sprint dip.
  - Smoothed accel/decel (`0.095/0.085 s`, `STOP_EPSILON_SPEED=0.10`), smoothstep sprint cone, vault-exit bank fix, damped eye follow + `previewAimPoseInto`, decoupled carry orbit follow, hysteretic sprint, stride-locked footsteps, `ManipulationEvent` → `handAction`/`triggerPull`, `lockFaceYaw` while armed & non-freeLook, `MAX_AIM_TWIST` visual clamp, and hard forward-hemisphere invariant in both rigs.
  - Fixed persistent yaw-carried `orientWrist` + continuous palm-roll, world-space `orientWeaponSocket`, smooth spine-local left clavicle, phase-locked upper-body run/walk clips, `LoopOnce` `turn-90`, pelvis-Y bob spring, reduced extra sprint lean (`0.05`), and `pickUpUpper` trigger.
- **Asset pipeline, research & future roadmap:** documented in `DOCS/CONTEXT/PIPELINE-AND-ROADMAP.md` (with `assets/characters/PROVENANCE.md`, `DOCS/CONTEXT/CHARACTER-3D.md`, `DOCS/CONTEXT/PHYSICS-MECHANICS.md`).
- **Unrelated dirty files kept untouched:** `DOCS/USER-INBOX.md`, `scripts/auto-loop.ps1`.

## Last Recorded Verification (`2027-01-01`, `v5.6.0`)

- `npm run typecheck`: exit `0` · `npx vitest run`: **`146/146` files (`1,565/1,565` tests)** · `npm run build`: exit `0`, no chunk warning (`index` `722.21 kB` / gzip `203.18 kB`).
- **9/10 `--production` Chrome gates `problems: []` on v5.6.0:** `cold` (`94` requests, `6.23 MB`, `1.14 s` TTFF, `87` GLBs, off-sector none), `title` (`VERSION 5.6.0`), `boot`, `perf` (`60.0–61.3 FPS`, `57–147` draws), `arms`, `hold`, `dock`, `guns` (`poolPeak 8/8`), `crucible`. `decoy` timed out at the 600 s command limit and was not re-recorded for v5.6.0 (last green on v5.5.0).
- **Visual review:** v5.5.0 title/spawn/room screenshots reviewed; v5.6.0 renders were captured under `.tmp-v56-final/` (title/cold/perf views).
- **Verification limits:** `strafe-left/right.glb` & `walk-backwards.glb` minor seams untouched. Cold boot still fetches `87` GLBs (operator + 28 animation clips + 44 static props + visible-sector assets).

## Blockers / Constraints

- Leave `DOCS/USER-INBOX.md` and `scripts/auto-loop.ps1` untouched unless requested.
- Keep ADR-003/ADR-004 deterministic boundaries (simulation owns pose/rules; static props stay uncompressed to skip Meshopt WASM on boot; keep all 66 `operator.glb` rest bones/IBMs matching the 28 animation GLBs).

## Next up (start here)

1. **Re-run `decoy --production`** on v5.6.0 and review `.tmp-v56-final/` title/cold/perf screenshots.
2. **Physics follow-up:** loose-prop push/slide, authored ramps + stair geometry, and dynamic ankle foot IK on `gltf-character.ts`; also test heavy-part carry speed penalty in a live gate.
3. **`v5.7.0` Mechanics & Polish:** deepen gear ratio/torque/overpressure vents, add two-hand wrench/valve cranking grips, repair minor `strafe`/`walk-backwards` GLB seams, and resolve `pk/hub-pistol` / `door/branch-a` sign-offs.
4. **`v5.8.0` Polish, Audio & World Cohesion:** close-up grip camera probe, surface-aware footsteps/drop audio, and final world cohesion polish.
