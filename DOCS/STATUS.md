# Project Status — Gearwright

**Branch:** `main` | **Date:** 2027-01-01 | **Phase:** `v5.4.0` shipped & pushed (`package.json` `5.4.0`, tag `v5.4.0`)
**Worktree:** `E:\gearwright` · **Status:** `DOCS/STATUS.md` (index `DOCS/README.md`, overflow `DOCS/WORK/archive.md`)
**Live:** https://shrinivas-sn.github.io/gearwright/ · **Repository:** https://github.com/shrinivas-sn/gearwright

## Shipped / Checkpointed State

- **`v5.4.0` released (`acae811` → smooth-run, rotation-safe IK & 30-bone fingers pass):**
  - Repaired `sprint.glb`/`jog.glb`/`walk.glb` (`scripts/repair-animations.py`: `0.00` seams, `0.50/0.50` sprint, `0.114 m` jog bounce, phase-aligned left strike) and conformed `operator.glb` sculpted hands to Mesh2Motion bone rays (`scripts/rebuild-operator.py`: `9.35 → 2.56 cm` max 3D error, watertight, `1,665,440 B`).
  - Added Holden critically damped springs, Chou swing-twist forearm clamping, yaw-carried `ElbowPole`, `splitGripForPart`, pure 30-bone `HandPoseDriver` (`src/core/hand-pose.ts`), shared `strideLengthForSpeed`, running `landWeight` envelope, and fixed diagonal sprint dip.
  - Smoothed accel/decel (`0.095/0.085 s`, `STOP_EPSILON_SPEED=0.10`), smoothstep sprint cone, vault-exit bank fix, damped eye follow + `previewAimPoseInto`, decoupled carry orbit follow, hysteretic sprint, stride-locked footsteps, `ManipulationEvent` → `handAction`/`triggerPull`, `lockFaceYaw` while armed & non-freeLook, `MAX_AIM_TWIST` visual clamp, and hard forward-hemisphere invariant in both rigs.
  - Fixed persistent yaw-carried `orientWrist` + continuous palm-roll, world-space `orientWeaponSocket`, smooth spine-local left clavicle, phase-locked upper-body run/walk clips, `LoopOnce` `turn-90`, pelvis-Y bob spring, reduced extra sprint lean (`0.05`), and `pickUpUpper` trigger.
- **Asset pipeline, research & future roadmap:** documented in `DOCS/CONTEXT/PIPELINE-AND-ROADMAP.md` (with `assets/characters/PROVENANCE.md`, `DOCS/CONTEXT/CHARACTER-3D.md`, `DOCS/CONTEXT/PHYSICS-MECHANICS.md`).
- **Unrelated dirty files kept untouched:** `DOCS/USER-INBOX.md`, `scripts/auto-loop.ps1`.

## Last Recorded Verification (`2027-01-01`, `v5.4.0`)

- `npm run typecheck`: exit `0` · `npx vitest run`: **`146/146` files (`1,560/1,560` tests)** · `npm run build`: exit `0`.
- **9/9 `--production` Chrome gates `problems: []`:** `title` (`VERSION 5.4.0`), `boot`, `perf` (`60.0–61.6 FPS`, `57–147` draws), `arms` (`walk handTurnRate 1.956`, `sprint handMidYRange 0.0006 m`, `turnSweep handsBehindChest 0`, `insideBody 0`, `maxHandTurnRate 23.129`), `hold` (rim grip `0.300/0.289 m`, curl `+0.451`, `carryRotate dropped: false`), `dock`, `guns` (`poolPeak 8/8`), `crucible`, `decoy`.
- **Verification limits:** `strafe-left/right.glb` & `walk-backwards.glb` minor seams untouched; `gltf-character.ts` has a pre-existing static+dynamic import chunking warning; ~95 parallel v4 GLB fetches still run on cold boot.

## Blockers / Constraints

- Leave `DOCS/USER-INBOX.md` and `scripts/auto-loop.ps1` untouched unless requested.
- Keep ADR-003/ADR-004 deterministic boundaries (simulation owns pose/rules; static props stay uncompressed to skip Meshopt WASM on boot; keep all 66 `operator.glb` rest bones/IBMs matching the 28 animation GLBs).

## Next up (start here)

1. **`v5.5.0` Browser Load Efficiency:** defer off-sector v4 GLB fetches in `src/v4-runtime.ts` `seedWorldVisuals()`, eliminate the `gltf-character.ts` static+dynamic import warning in `src/adapters/three-renderer.ts`, add cold-load request/MB/TTFF checks to `scripts/browser-check.mjs`, and evaluate KTX2/lazy loading for `operator.glb` (follow `DOCS/CONTEXT/PIPELINE-AND-ROADMAP.md`).
2. **`v5.6.0` Physics Pass:** add deterministic slopes/stairs, surface friction, part mass/inertia feel, lightweight loose-prop push/bounce settling, and dynamic ankle foot-planting IK on `gltf-character.ts`.
3. **`v5.7.0` Mechanics & Polish:** deepen gear ratio/torque/overpressure vents, add two-hand wrench/valve cranking grips, repair minor `strafe`/`walk-backwards` GLB seams, and resolve `pk/hub-pistol` / `door/branch-a` sign-offs.
