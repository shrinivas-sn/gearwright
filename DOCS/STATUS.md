# Project Status — Gearwright

**Branch:** `main` | **Date:** 2026-12-29 | **Phase:** `v5.2.0` released, packaged, and pushed
**Worktree:** `E:\gearwright` · **Status:** `DOCS/STATUS.md` (index `DOCS/README.md`)
**Live:** https://shrinivas-sn.github.io/gearwright/ · **Repository:** https://github.com/shrinivas-sn/gearwright

## Shipped State (`v5.2.0`)

- **PUBG-smooth character & upper-body animation (`character-clips.ts`, `gltf-character.ts`):** smooth exponential lower/upper-body cross-fades and idle/airborne envelopes, rifle-vs-pistol upper-body clip selection, `overlayRestQuats` expanded to clavicles/fingers, `stepHeadLook` free-look side-roll fix, `socket_hand` aim slerp + physical recoil kick (zero per-frame allocs).
- **Per-weapon muzzle FX & explicit holster (`weapon-mount.ts`, `weapon-fx.ts`, `v4-assets.ts`, `main.ts`):** visual `flashPoint`/tracer origins aligned to measured GLB barrel tips (`+0.171` to `+0.916 m`; `WEAPON_MUZZLE_LEAD = 0.48 m` preserved for IK); `shouldSuppressHandWeapon` wired for `KeyX` / double-tap `Digit1` holster so `hand_r` empties cleanly; reload overlay and closed-drawer `Digit1`–`Digit3` gated on carry state.
- **Smooth camera, locomotion & perf (`camera-rig.ts`, `player-controller.ts`, `three-renderer.ts`, `room-geometry.ts`, `v4-runtime.ts`):** `CameraRig.previewPoseInto` `alpha` interpolation (no 30 Hz staircase stepping on FOV/arm/roll), tightened chase/turn damping, single-run `prewarmShaders()`, skipped redundant `shadow.dispose()` at `1024×1024`, tightened shadow frustum (`10 m` / `3 m` cell / `50 ms` refresh), heavy static machinery excluded from shadows, hoisted `BOUNDARY_DOOR_ENTRIES`, and `setExternalOpenDoors()` visually opening `door/branch-a`.
- **Retained from `v5.1.0` / `v5.0.0`:** CC0 2048² PBR `operator.glb` (66 bones, 19,462 tris, 28 Meshopt clips), v3/v4 weapon HUD alignment, jump takeoff fix, `AltLeft` free-look, spatial grid + DDA ray walk.
- **Pre-existing untouched files (left uncommitted):** `DOCS/USER-INBOX.md`, `scripts/auto-loop.ps1`.

## Last Recorded Verification (`v5.2.0`)

- `npx tsc --noEmit`: exit 0 · `npx vitest run --reporter=dot`: **`142/142` (`1,432/1,432` tests)** · `npm run build`: exit 0 (`7.08s`).
- `scripts/browser-check.mjs --production` (`boot`, `title`, `arms`, `hold`, `guns`, `perf`): **6/6 `problems: []`** (`operator.glb` 66 bones / 19,462 tris; max draws `237 <= 240`; `arms` `handTurnRate` halved **`6.589 → 3.28 rad/s`**, `gripError = 0`, `insideBody = 0`).
- **Continuous sprint (`ShiftLeft+KeyW`, 157 frames):** **`60.2 fps`**, `avg 16.6 ms`, **`p95 16.8 ms`**, **`max 17.5 ms`**, `8.0 m/s`, FOV `[60, 65]`, max draws `224`.
- **`perf` standalone:** 7/8 views **`60.0–61.6 fps`** (`hall` **`61.5 fps`**, `p95 16.9 ms`); `crucible` `p95 17.1 ms` / `avg 19.3 ms` / `51.9 fps` (single teleport outlier spike).
- `1280×720` Chrome screenshots (8/8, `0` console errors): front, crouch, flat-prone + `AltLeft` (zero head side-roll), mid-air jump (`grounded=false, y=0.255, vy=+3.533`), `gear-a` carry (`door/branch-a` **open**, `hand_r` empty, HUD hidden), sprint frames A/B (`60 fps`), and `KeyX` holster (`hand_r` empty, pistol on thigh).

## Deferred Follow-Ups (`v5.3.0`)

- Door unification & alignment: `door/branch-b`/`c` Z=`19.8` vs `19.55`, `branch-a` `8.2` vs `8.25`, `0.28 m` lintel gap; freestanding `door/s3-vault` clips C2 `c2-gauge-post` and `door/extraction` clips CM3 `outlet-post`/`furnace-plinth`.
- `crucible` single teleport outlier spike & Run 1 cold-start hitch.
- Optional legacy v3 pruning pass (`buildWeaponGeometry`, `?guns=0` fallback, duplicated `hub.ts` door boxes) — only after explicit owner confirmation.

## Next up (start here)

1. Confirm next `v5.3.0` priority: door alignment/colliders (`branch-a/b/c` + vault doors), `crucible` teleport spike smoothing, or optional legacy v3 pruning.
2. Keep `DOCS/USER-INBOX.md` and `scripts/auto-loop.ps1` uncommitted and untouched.
