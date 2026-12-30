# Project Status — Gearwright

**Branch:** `main` | **Date:** 2026-12-30 | **Phase:** `v5.4.0` WIP (fixes + operator overhaul committed; untagged)
**Worktree:** `E:\gearwright` · **Status:** `DOCS/STATUS.md` (index `DOCS/README.md`, overflow `DOCS/WORK/archive.md`)
**Live:** https://shrinivas-sn.github.io/gearwright/ · **Repository:** https://github.com/shrinivas-sn/gearwright

## Shipped / Checkpointed State

- **This session (`v5.4.0` WIP fix + operator overhaul on top of `cdabfdd`):**
  - **World/scene/v4 fixes:** grounded `lamps.ts` stanchions (`y=0..2.14`, clears `thermal.png` red cylinder & floating lamps); `three-renderer.ts` `door-slab` visual core `0.02 m` (zero red z-fighting inside v4 blast doors on `branch-b`/`branch-c`); `hub.ts` `power-trunk` raised to `3.25..3.47 m`; moved `destr-s3-barrel-1` clear of `moving-press-c` & `destr-hub-glass-1` flush to wall; `v4-mission-controller.ts` LOS/door/room gating for threats (fixes `INTEGRITY 21/5`), objectives (`[E] Extract Regulator Core`), pickups (allows southern core approach past `door/extraction` once `s3-vault` opens) & NaN fail-closed; `save-codec.ts` duplicate `checksum` fix; `v4OpenDoorsMask` + `carryableVisuals` refresh; `browser-check.mjs` `arms` formula updated to `WEAPON_GRIP_SPECS`.
  - **Character/hands/IK/PBR (`operator.glb`, `scripts/rebuild-operator.py`, `optimize-glbs.mjs`, `skin-character.mjs`):** capped 55 torn armpit bat-wings (`maxEdge 0.224→0.123 m`), tamed right pauldron bevel (removes peach/white rip), weighted **30/30 finger bones** (`0→30`), tightened arm diffusion (`14→4` iters), baked 3D crevice AO + bound `occlusionTexture`, panel seams/rivets/ripstop/hex-visor, lossless PNG `normal`/`orm` (`1.41→3.31 MB`, `AABB Δ=0.0000 m`). Unified default boot holster state (fixes bent left arm/downward `pistol-fitter` & dead `v4SidearmDrawn`); per-weapon 2-hand grip specs (`weapon-mount.ts`); `reloadBlend` IK relaxation; barrel-tip VFX (`weapon-fx.ts`); dark gunmetal knife + persistent holster cradle; removed unsafe `aoMap` fallback; `normalScale=(1,1)`; `seen` material guard; `environmentIntensity=0.65` / `envMapIntensity=0.95`.
  - **Physics/camera:** `proneObb` wall clamp + ledge-lip `target.y` revert & vault `standCapsule` headroom check (`player-controller.ts`); stance-aware carry height (`manipulation-system.ts` + `phase-world.ts`); prone OBB hazards (`hazard-system.ts`); widened ADS shoulder framing (`camera-rig.ts`); holster/slot bloom handling (`weapon-system.ts`).
- **Retained from `v5.4.0` W1–W5 (`cdabfdd`) & `v5.3.0` (`f957f21`):** archived in `DOCS/WORK/archive.md`.
- **Unrelated dirty files (kept uncommitted & untouched):** `DOCS/USER-INBOX.md`, `scripts/auto-loop.ps1`.

## Last Recorded Verification (`v5.4.0` WIP)

- `npm run typecheck`: exit `0` · `import-boundaries`: **`8/8`** · `vitest`: **`145/145` (`1,510/1,510` tests)** (`144/145` + `three-renderer-dispose` **`73/73`** after mock fix) · `npm run build`: exit `0`, **0 warnings**.
- `browser-check.mjs --production` (final build): `perf` `problems: []`, `arms` `problems: []` (`still=0`, `walk=0.0105`), `guns` `problems: []` (`shotsFired: 81`), `title` `problems: []`, `boot` `problems: []`, `hold` `problems: []`. Visuals confirmed: `thermal.png`, `works-south.png`, `crucible.png`, `arms.png`, `guns.png`.
- **Verification limits:** `crucible` hung after `page booted` in both `--production` and dev (3 min); close-up weapon/crouch/prone/reload/knife/ADS playtest NOT yet re-run on the Round-2 build.

## Open / Remaining Before or After `v5.4.0`

- **Blocker before tag:** `scripts/browser-check.mjs crucible` hangs right after `page booted`.
- **Polish backlog (not yet done):** re-run close-up playtest (verify fingers curling on grips, `orientWrist` palm polarity, reload/knife/prone/ADS visually); weapon GLB detail upgrade (less blocky receivers/optics); sprint low-ready pose; freestanding v4 doors (`door/extraction`, `door/s3-vault`, `door/s1-vault`) need walls/frames; `power-trunk` slightly overlaps `A: PRESSURE GALLERY` signboard text; `pk/hub-pistol` vs ammo label radius & steep-pitch `gear-a` pickup UX; integrity regen/checkpoint reset; `hall`/`gallery` cold-boot `operator.glb` load delay (`3.31 MB`); `package.json` + `title.png` still `5.3.0`.
- Legacy v3 pruning requires owner approval first.

## Next up (start here)

1. Debug & fix the `scripts/browser-check.mjs crucible` post-boot hang, then re-run `crucible --production` plus a fresh close-up weapon/hand/reload/crouch/prone/ADS/knife playtest on `dist/` and fix any remaining visual/IK glitches (palm polarity, sprint low-ready, `gear-a` pickup, `power-trunk` signboard).
2. After owner sign-off, bump `package.json` to `5.4.0`, rebuild, re-check `title.png`, tag `v5.4.0` (only prune legacy v3 if owner approves). Keep `DOCS/USER-INBOX.md` and `scripts/auto-loop.ps1` uncommitted and untouched.
