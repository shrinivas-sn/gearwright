# Project Status — Gearwright

**Branch:** `main` | **Date:** 2026-12-29 | **Phase:** `v5.0.0` released locally (not pushed/tagged)
**Worktree:** `E:\gearwright` · **Status:** `DOCS/STATUS.md` (index `DOCS/README.md`)
**Live:** https://shrinivas-sn.github.io/gearwright/ (`v4.0.0` pushed/tagged) · **Repository:** https://github.com/shrinivas-sn/gearwright

## Shipped State (`v5.0.0`)

- **`v5.0.0`** built, verified, and packaged (`release/gearwright-5.0.0.zip`). Supersedes `v4.0.0`.
- **New CC0 2048² PBR tactical operator + 28 clips:**
  - `assets/characters/operator.glb` (1.90 MB, 19,462 tris, 1 draw call, 3× 2048² PBR maps, 66 bones, built reproducibly via `scripts/skin-character.mjs`), replacing retired `hazmat.glb`.
  - 28 Meshopt CC0 clips (`assets/characters/animations/`, 1.66 MB, 66/66 bone match, in-place `rootD=0.000`).
  - Measured `operator.glb` sockets (`BACKPACK_MOUNT_Z = -0.185`, `socket_hand`/`socket_sidearm` aligned) + flush stationary prone (`pistol-prone.glb`, `PRONE_IDLE_LIFT_Y = 0.022`, `PRONE_CRAWL_LIFT_Y = 0.025`).
- **Complete movement / camera / IK redesign:**
  - Fixed idle walk-leak (`horizontalSpeed` excludes `-1 m/s` grounded stick & vertical fall velocity; `GaitDriver.advanceHorizontal()`).
  - 2D directional + state-machine blendspace (`sampleLocomotionBlend`) + `spine_01+` upper-body masking.
  - Smooth `eyeHeight` / `weaponHeight` / speed transitions, `aimLine` separated from `AltLeft` `freeLook`, `previewPoseInto` parity, stance-aware torso clearance, foot-grounding (`cache: true` + `skip`), head/neck look-at, forward-cone sprint lock (carry-run backpedal preserved), air control (`0.32×`), stance-scaled turn rates, vault exit momentum, zero-alloc hot paths.
- **Zero-lag & physics hardening:**
  - `staticSolidGrid` / `dynamicGrid` split, 2D DDA ray walk, inside-origin ray outward-normal fix, `isProneBoxBlocked` 4 mm floor clearance.
  - `compileAsync()` shader pre-warm, cached v4 node refs + diff-guarded emissives, 60+ Hz `v4Runtime.present(alpha, cameraEye)`, `setExternalOpenDoors()`, merged lamps/signs/beacons, indexed GLB preservation, `addUpdateRange`, 30 Hz/step-gated HUD render.
- **Pre-existing untouched files (left uncommitted):** `DOCS/USER-INBOX.md`, `scripts/auto-loop.ps1`.

## Verification

- `npx tsc --noEmit`: exit 0
- `npx vitest run --reporter=dot`: **142/142 files, 1,417/1,417 passed**
- `npm run build`: exit 0
- `scripts/browser-check.mjs --production` (`boot`, `title`, `arms`, `hold`, `guns`, `perf`): **6/6 `problems: []`**
  - **59.6–61.2 fps** across all 8 views; draw calls: `finale-south=237`, `crucible=183`, `hall=182`, `thermal=178`, `works-south=135`, `gallery=117`, `works-north=98`, `finale-north=73`
  - Prone **`AltLeft` free-look weapon drift:** `0.000000 m`; console errors: `0`
- `1280×720` visual QA (`qa-r2-*`): **5/5 re-shot angles PASS** (forward pistol grip, flush Lv1 pack, downward thigh holster, flat prone elbows/chest/AR + `AltLeft` head tracking).

## Known Minor Limits

- Non-blocking pre-existing split: `Digit1`/`Digit3` updates the legacy v3 HUD weapon name while v4 keeps its own equipped `loadout.activeSlot` model visible.

## Next up (start here)

1. Push `main` and tag `v5.0.0` to `origin` when ready (`git tag v5.0.0 HEAD && git push origin main v5.0.0`), then smoke-test the live build / `release/gearwright-5.0.0.zip`.
