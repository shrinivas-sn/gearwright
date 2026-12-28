# Project Status — Gearwright

**Branch:** `main` | **Date:** 2026-12-28 | **Phase:** `v2.0.0` tagged locally (not pushed yet)
**Worktree:** `E:\gearwright` · **Status:** `DOCS/STATUS.md` (index `DOCS/README.md`; archive `DOCS/WORK/archive.md`; playtest guide `DOCS/PLAYTEST.md`)
**Live:** https://shrinivas-sn.github.io/gearwright/ · **Repository:** https://github.com/shrinivas-sn/gearwright

## Shipped state

- **`v2.0.0` (28/12/2026), local tag (not pushed):**
  - **PUBG PC locomotion & camera:** weighted inertia + counter-strafe damping, directional speed ratios, prone (`Z`), contextual vault/mantle (`Space`), decoupled free-look (`Alt`), shoulder swap (`V`), tactical lean (`Q`/`E` ADS) with camera roll, holster (`X`), sprint FOV boost, breathing sway, smooth stance/eye height, landing compression dip, GLTF/procedural stance overlays, stride-driven footsteps/landing/vault/stance audio.
  - **Guidance & UX:** top-center `CompassBar` with live waypoint diamond & distance, pulsing 3D waypoint beacon, `MissionTracker` (`X / 16` across Acts 1–3 & Finale), progressive `HintCard` (`H`), `ActBanner` celebrations, bottom-left `StancePill`, cinematic orbit camera on Title & Ending screens, 4-Act Title Roadmap, Ending Restoration Rank badge.
  - **3D models & world:** 5 new watertight Sculta 3D models (`gear_small`, `gear_large`, `gear_idler`, `valve_shutoff`, `stopcock_lever` — **44 GLBs total**), distinct carryable silhouettes & idle tints, full Sculta world models on **Act 3 (`W1`–`W3`) and Finale (`F1`)**, ambient floating workshop dust motes (`THREE.Points`, 1 draw call).
- **Previously pushed:** `origin/main` is at `v1.0.0` (`af324db`; tags `v0.2.0`, `v0.3.0`, `v1.0.0` pushed).
- **Pre-existing uncommitted files (left untouched):** `scripts/auto-loop.ps1`, `DOCS/USER-INBOX.md`, `scripts/models/wall_breaker_panel.sculta`, `assets/models/wall_breaker_panel.glb`.

## Verification

- **28/12/2026 at `v2.0.0`:**
  - `npx tsc --noEmit` exit 0 · `npx vitest run --reporter=dot`: **126/126 files, 1,310/1,310 passed** · `npm run package`: `release/gearwright-2.0.0.zip` (**53 files, 5.68 MB unpacked, 2.30 MB zip**).
  - Browser checks (`problems: []`): `boot --production` (`44` GLBs loaded), `title --production`, `perf` (8 views: **84–245 draw calls**, 473k–716k tris vs 300 / 1M gate), `arms`, `hold`, `focus`, `guns --production`, `bm1`, `crucible`, `dock`, `decoy`, `forge`.

## Next up (start here)

1. **Owner check & publish:** test `v2.0.0` live, then approve pushing `main` + `v2.0.0` to `origin`.
2. **Owner decisions still open:** Mixamo commercial licence check (`assets/characters/PROVENANCE.md`), 5-player playtest (`DOCS/PLAYTEST.md`), `SNAP-ASSIST.md` sign-off.
3. **Optional next polish:** wire in `wall_breaker_panel`; add Regulator progress halo rings & next forge upgrade (§28).
