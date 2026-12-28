# Project Status — Gearwright

**Branch:** `main` | **Date:** 2026-12-28 | **Phase:** `v3.0.0` checkpoint saved locally (not pushed, not tagged yet)
**Worktree:** `E:\gearwright` · **Status:** `DOCS/STATUS.md` (index `DOCS/README.md`; archive `DOCS/WORK/archive.md`; playtest guide `DOCS/PLAYTEST.md`)
**Live:** https://shrinivas-sn.github.io/gearwright/ · **Repository:** https://github.com/shrinivas-sn/gearwright

## Shipped / Checkpoint state

- **`v3.0.0` WIP checkpoint (28/12/2026), committed locally on `main` (not pushed, version bump pending visual sign-off):**
  - **Performance & lag fixes:** `renderer.shadowMap.autoUpdate = false`, default shadow map `1024×1024` (4× fewer texels), 2.0 m snapped `updateKeyLightShadow` (idle = 0 shadow passes, dynamic throttled 33 ms), zero-upload sinusoidal `dustPoints` drift, `InstancedMesh` for wall gauges/valves (-22 draw calls), static `matrixAutoUpdate = false`, `staged-prop` shadow skip, pooled `seen*` sets, `PowerFlowLayer` early-return, `buildPowerSegments` cached by `graph.derived` ref, diff-throttled `MissionTracker`/`CompassBar`/`HintCard`/`StancePill`, `scripts/browser-check.mjs` `perf` rAF `{avgMs, p95Ms, fps}` sampler.
  - **Human character & hands (robot removed):** Switched from Mixamo `vanguard.glb` to **Mesh2Motion CC0 1.0** `assets/characters/sophia.glb` (1.75 MB, 66 bones, 18,994 tris, 3 PBR textures) + 7 in-place CC0 animation GLBs (`idle-subtle`, `walk`, `sprint`, `crouch-idle`, `crouch-walk`, `crawl`, `walk-carry`) in `assets/characters/animations/` decoded via Three.js bundled `MeshoptDecoder` (`PROVENANCE.md` + `MESH2MOTION-LICENSE.txt` added). Added `preloadGltfCharacter` + `bootEl` preload gate (4 s escape), `updateMatrixWorld(true)` cached to ≤1/frame, cumulative bone-chain fix + `overlayRestQuats` anti-drift + lean sign fix, 0-frame carry-grip sync (`composer.present` moved above `syncPlayerMarker`), and upgraded `character-rig.ts` to a detailed human workshop worker fallback.
  - **2-type movement & walking feel:** Built-in `ArrowUp`/`ArrowDown`/`ArrowLeft`/`ArrowRight` parity in Exploration & Manipulation, deterministic `DOUBLE_TAP_WINDOW_MS = 280` same-key double-tap sprint latch (`Shift` still forces sprint), tightened walk accel/decel (`0.062`/`0.048`), smooth `facingYaw` turn, continuous directional curve, zero-drift stop snap.
  - **UI & world fixes:** Deduplicated `HintCard` with rich 3-step copy (`reasonCodes` / `HINT_LEVEL_DEFINITIONS` / `conceptualHintFor`) anchored above `.gw-hud-hint`; `.gw-banner` moved to `top: 102px`; compact mouse-capture toast; v3.0.0 controls/onboarding/title copy; HUD overlap & hidden-title/ending fixes; Crucible Hall title/ending orbit radii tightened to `4.8 m` (no wall clipping); W3 open steel cage + machined-metal latch hardware.
- **Previously pushed:** `origin/main` at `v2.0.0` (`34dd34a`).
- **Pre-existing uncommitted files (left untouched):** `scripts/auto-loop.ps1`, `DOCS/USER-INBOX.md`, `scripts/models/wall_breaker_panel.sculta`, `assets/models/wall_breaker_panel.glb`.

## Verification

- **28/12/2026 checkpoint:**
  - `npx tsc --noEmit` exit 0 · `npx vitest run --reporter=dot`: **129/129 files, 1,340/1,340 passed** (Wave 1 full) + **92/92** targeted Wave 2 tests · `npx vite build` clean (bundles `sophia.glb` + 7 animation GLBs + lazy `meshopt_decoder`).
  - Browser checks (`problems: []`): `perf` (8 views: **59–199 draw calls**, **360k–551k tris**, **16.2–16.7 ms avg / 60.0–61.6 fps**), `boot --production`, `title --production` (`sophia.glb` + all 7 clips loaded live).
- **Pending verification:** Visually inspect fresh `.tmp-shots/01-title.png`..`10-f1.png` (captured by `.tmp-audit-shots.mjs`), run remaining browser checks (`arms`, `hold`, `focus`, `guns --production`, `bm1`, `crucible`, `dock`, `decoy`, `forge`), bump version to `3.0.0` (`package.json`, `package-lock.json`, `save-codec.ts`, `CHANGELOG.md`, `README.md`), run `npm run package`, delete `.tmp-*`, and tag `v3.0.0`.

## Next up (start here)

1. **Visual sign-off & finish `v3.0.0` release:** Inspect `.tmp-shots/01-title.png` through `10-f1.png` (`sophia.glb` proportions, crouch, prone, HintCard, title orbit, W3 machined latch), fix any defect found, run the remaining browser scenarios (`arms`, `hold`, `focus`, `guns --production`, `bm1`, `crucible`, `dock`, `decoy`, `forge`), bump version to `3.0.0`, run `npm run package`, remove `.tmp-shots/` & `.tmp-audit-shots.mjs`, commit `release: 3.0.0`, and tag `v3.0.0` locally (do not push without owner approval).
