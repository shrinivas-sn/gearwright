# Project Status — Gearwright

**Branch:** `main` | **Date:** 2027-01-01 | **Phase:** `v5.4.0` (verified & ready to tag; `package.json` bumped to `5.4.0`)
**Worktree:** `E:\gearwright` · **Status:** `DOCS/STATUS.md` (index `DOCS/README.md`, overflow `DOCS/WORK/archive.md`)
**Live:** https://shrinivas-sn.github.io/gearwright/ · **Repository:** https://github.com/shrinivas-sn/gearwright

## Shipped / Checkpointed State

- **Committed baseline (`acae811` on top of `e8bc5a0` / `cdabfdd`):** `v5.4.0` clavicle IK, `KeyE` priority, hub trunk routing, v4 door/LOS/HUD fixes, operator PBR/skinning/30-bone fingers, and renderer perf (archived in `DOCS/WORK/archive.md`).
- **2027-01-01 `v5.4.0` smooth-running, rotation-safe IK & articulated fingers pass (swarm-verified):**
  - **Locomotion animation assets (`scripts/repair-animations.py`, `assets/characters/animations/{sprint,jog,walk}.glb`):** closed `sprint.glb` loop seam (`+3.52 cm / 5.10 cm / 6.71 cm / 10.9° / 17.5° -> 0.00 / 0.0°`), symmetrized duty cycle (`0.58/0.42 -> 0.50/0.50`) and heel kicks (`0.397/0.265 -> 0.400/0.400`), lifted `ball.y` above ground (`-0.019 -> +0.004 m`), compressed `jog.glb` pelvis vertical bounce (`0.243 -> 0.114 m`), closed `walk.glb` seam, and phase-aligned `walk/jog/sprint` to left strike (`0.00–0.01`).
  - **Hand/finger mesh alignment (`scripts/rebuild-operator.py`, `assets/characters/operator.glb`):** conformed sculpted hands/fingers onto exact Mesh2Motion bone rays (keeping all 66 rest bones/IBMs intact because all 28 animation GLBs contain constant finger translation tracks), slashing max 3D bone-to-mesh error `9.35 cm -> 2.56 cm` (`middle_02/03`: `0.32/0.35 cm`), watertight (`boundary=0`, `non-manifold=0`), `1,665,440 B`.
  - **Core motion, IK & prehension (`src/core/{arm-ik,hand-pose,character-clips,character-pose,weapon-mount}.ts`):** added Holden critically damped springs, Chou swing-twist forearm clamping (`[-1.40, +1.57] rad`), yaw-carried `ElbowPole`, `splitGripForPart` outer-rim bracketing, new pure 30-bone `HandPoseDriver` (FFC cascade, Jeannerod MGA/thumb-lag/load-settle/release-splay, power-wrap/rim-pinch/pistol/rifle/c-clamp/trigger), running `landWeight` envelope (`0.42`), fixed quadratic diagonal sprint dip, shared `strideLengthForSpeed` (`STRIDE_WALK=1.65`, `STRIDE_RUN=3.55`).
  - **Gameplay, camera & render sync (`src/gameplay/{player-controller,camera-rig,manipulation-system,phase-world}.ts`, `src/ports/render-port.ts`, `src/presentation/feedback-composer.ts`, `src/main.ts`):** smoothed accel/decel (`0.095/0.085 s`, `STOP_EPSILON_SPEED=0.10`), smoothstep sprint cone, vault-exit bank fix, damped eye follow + `freeLook` sens parity + `previewAimPoseInto`, decoupled carry orbit follow, hysteretic sprint state, stride-locked audio footsteps, `ManipulationEvent` → `handAction`/`triggerPull` wiring, `lockFaceYaw` while weapon drawn (non-freeLook), and visual aim yaw clamped to `markerYaw ± MAX_AIM_TWIST`.
  - **Rig & adapter fixes (`src/adapters/{gltf-character,character-rig,three-renderer}.ts`):** persistent yaw-carried `orientWrist` + continuous shortest-arc palm roll, chest-local `ElbowPole`, world-space `orientWeaponSocket`, forward-only smooth spine-local left clavicle protraction, swing-twist forearm clamp, hard forward-hemisphere weapon/carry safety invariant (eliminates 180° behind-back arm break), phase-locked `rifleWalkUpper`/`rifleRunUpper`, `LoopOnce` `turn-90`, smooth `lowReadyBlend` exit, pelvis-Y bob spring, reduced extra sprint lean (`0.16 -> 0.05`), 30-bone rest-relative `HandPoseDriver` + `pickUpUpper` trigger, `CharacterRig` fallback parity, and `fingerCurlL/R` facts.
  - **Version bump:** `package.json` `5.3.0 -> 5.4.0`. Unrelated dirty files kept untouched: `DOCS/USER-INBOX.md`, `scripts/auto-loop.ps1`.

## Last Recorded Verification (`2027-01-01`, `v5.4.0`)

- `npm run typecheck`: exit `0` · `npx vitest run`: **`146/146` files (`1,560/1,560` tests)** · `npm run build`: exit `0`.
- **9/9 `--production` browser gates `problems: []`:** `title` (`VERSION 5.4.0`), `boot`, `perf` (`60.0–61.6 FPS`, `57–147` draw calls), `arms` (`still 0/0/0`; `walk handTurnRate 1.956` vs `3.391` baseline, `-42%`; `sprint handMidYRange 0.0006 m`, `camRelJitter 0.0001 m`, `fingerCurlR [0.24, 1.20, 1.26, 1.32]`; `turnSweep handsBehindChest 0`, `insideBody 0`, `maxHandTurnRate 23.129`), `hold` (rim grip `0.300/0.289 m`, curl delta `+0.451`, `carryRotate droppedDuringRotate: false`, `maxHandTurnRate 10.503`, `insideBody 0`), `dock`, `guns` (`poolPeak 8/8`, `poolDrops 0`), `crucible`, `decoy`.
- **Visuals confirmed:** `title-5.4.0.png` (`5.4.0`), `hands-rotate-after.png` (arms cleanly forward, zero behind-back twist), `sprint-after.png`, `hands-carry-closeup.png` (gloved hands bracketing `gear-a` rim).

## Open / Remaining

- Optional follow-ups: defer off-sector v4 GLB fetches in `v4-runtime.ts` `seedWorldVisuals()`; resolve `pk/hub-pistol` and `door/branch-a` design sign-offs; commit & tag `v5.4.0` when approved (push only on owner approval).

## Next up (start here)

1. Review & commit/tag `v5.4.0` (keep `DOCS/USER-INBOX.md` and `scripts/auto-loop.ps1` untouched unless requested).
2. Next polish pass: optionally defer off-sector v4 GLB fetches in `v4-runtime.ts` `seedWorldVisuals()`, resolve `pk/hub-pistol` / `door/branch-a` design sign-offs, and evaluate cleaning up `gltf-character.ts` static+dynamic import chunking warning.
