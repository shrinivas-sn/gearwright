# Project Status — Gearwright

**Branch:** `main` | **Date:** 2026-12-29 | **Phase:** `v5.0.0` pushed & tagged on `origin` (v5.1.0 paused at save-check)
**Worktree:** `E:\gearwright` · **Status:** `DOCS/STATUS.md` (index `DOCS/README.md`)
**Live:** https://shrinivas-sn.github.io/gearwright/ (`v5.0.0` pushed/tagged at `42faccb`) · **Repository:** https://github.com/shrinivas-sn/gearwright

## Shipped State (`v5.0.0`)

- **`v5.0.0`** built, verified, packaged (`release/gearwright-5.0.0.zip`), pushed & tagged on `origin/main` and `refs/tags/v5.0.0` (`42faccb`).
- **CC0 2048² PBR tactical operator + 28 clips:**
  - `assets/characters/operator.glb` (1.90 MB, 19,462 tris, 1 draw call, 3× 2048² PBR maps, 66 bones via `scripts/skin-character.mjs`).
  - 28 Meshopt CC0 clips (`assets/characters/animations/`, 1.66 MB, 66/66 bone match, in-place `rootD=0.000`).
  - Measured `operator.glb` sockets (`BACKPACK_MOUNT_Z = -0.185`, `socket_hand`/`socket_sidearm` aligned) + flush stationary prone (`pistol-prone.glb`, `PRONE_IDLE_LIFT_Y = 0.022`, `PRONE_CRAWL_LIFT_Y = 0.025`).
- **Movement / camera / IK & zero-lag hardening:**
  - Idle walk-leak fix, 2D directional blendspace + `spine_01+` upper-body masking, smooth eye/weapon heights, `AltLeft` `freeLook` decoupled from `aimLine`, stance-aware torso clearance, foot-grounding, forward-cone sprint lock, air control (`0.32×`), zero-alloc hot paths.
  - `staticSolidGrid`/`dynamicGrid` split, 2D DDA ray walk, `isProneBoxBlocked` 4 mm clearance, `compileAsync()` pre-warm, 60+ Hz `v4Runtime.present()`, `setExternalOpenDoors()`, merged lamps/signs/beacons, 30 Hz/step-gated HUD.
- **Pre-existing untouched files (left uncommitted):** `DOCS/USER-INBOX.md`, `scripts/auto-loop.ps1`.

## Last Recorded Verification (`v5.0.0` / `42faccb`)

- `npx tsc --noEmit`: exit 0 · `npx vitest run --reporter=dot`: **142/142 files, 1,417/1,417 passed** · `npm run build`: exit 0
- `scripts/browser-check.mjs --production` (`boot`, `title`, `arms`, `hold`, `guns`, `perf`): **6/6 `problems: []`** (59.6–61.2 fps; max 237 draws `finale-south`; prone `AltLeft` drift `0.000000 m`; 0 console errors).
- `1280×720` visual QA (`qa-r2-*`): 5/5 PASS (missing angles still owed: mid-air `grounded === false` jump and `gear-a` carry).
- **Not re-run this session:** paused before v5.1.0 edits/verification (no source files changed; swarm stopped cleanly on low usage).

## Known Limits / Open Items

- Pre-existing split: `Digit1`/`Digit3` updates the legacy v3 HUD weapon name while v4 keeps its own equipped `loadout.activeSlot` model visible.
- `v5.1.0` work not started yet in source (zero commits/edits from paused swarm). No push/bump/package performed.

## Next up (start here)

1. Fix the v3/v4 weapon HUD name split so `Digit1`/`Digit3` never disagrees with v4 `loadout.activeSlot` model (keep legacy `guns` slot-3 `Longline DMR` check green), with targeted unit tests.
2. Run post-`42faccb` `npm run check:browser -- --production` (`boot`, `title`, `arms`, `hold`, `guns`, `perf`) confirming `operator.glb` (66 bones / 19,462 tris, 59+ fps, `<=240` draws, `problems: []`), inspect animation/muzzle-flash/recoil alignment, and audit locked v4 door colliders (`door/s1-vault`, `s3-vault`, `extraction`) vs v3 `hub.ts` doors. Ask before any legacy v3 pruning pass.
3. Run `npx tsc --noEmit`, full `npx vitest run --reporter=dot`, `npm run build`, all 6 `--production` browser scenarios, and 5 `1280×720` Chrome screenshots (front, crouch, flat-prone+`AltLeft`, mid-air `grounded === false` jump, `gear-a` carry) with `0` console errors.
4. Keep `DOCS/USER-INBOX.md` and `scripts/auto-loop.ps1` untouched; once green, ask before bumping/committing/packaging/pushing `v5.1.0`.
