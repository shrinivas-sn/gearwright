# Project Status — Gearwright

**Branch:** `main` | **Date:** 2026-12-28 | **Phase:** `v3.0.0` shipped & pushed (`origin/main` + tag `v3.0.0`)
**Worktree:** `E:\gearwright` · **Status:** `DOCS/STATUS.md` (index `DOCS/README.md`; archive `DOCS/WORK/archive.md`; playtest guide `DOCS/PLAYTEST.md`)
**Live:** https://shrinivas-sn.github.io/gearwright/ · **Repository:** https://github.com/shrinivas-sn/gearwright

## Shipped / Release state

- **`v3.0.0` — Workshop Ready (28/12/2026), committed, tagged & pushed to `origin/main` + `v3.0.0`:**
  - **Performance & lag fixes:** `shadowMap.autoUpdate = false`, `1024×1024` snapped shadow map, instanced wall gauges/valves (-22 draws), zero-upload dust drift, static `matrixAutoUpdate = false`, pooled `seen*` sets, cached `buildPowerSegments`, diff-throttled HUD overlays.
  - **CC0 1.0 industrial character & hands:** replaced `sophia.glb` (CC-SA 4.0) with **Mesh2Motion CC0 1.0** `assets/characters/hazmat.glb` (382 KB, 66 bones, 976 tris, sha256 in `PROVENANCE.md`) + 7 in-place CC0 animation GLBs via lazy `MeshoptDecoder`; watertight fallback rig shoulder pivots (`character-rig.ts`); carry-pose `faceYaw` torso alignment (`player-controller.ts` + `phase-world.ts`).
  - **Preload gate, orbits & UI polish:** early lazy `preloadGltfCharacter` + 20 s `#boot-status` safety gate (`'loading character…'`, 0-frame fast-path dismiss); elevated front 3/4 Title/Ending orbits (`startAngle`, `eye.y = 5.3–5.4 m`, zero wall/truss clipping); unclipped `.gw-hud-entry` & compact toast at `1280×720`; Arrow-key parity + `280 ms` double-tap sprint; deduplicated 3-step `HintCard`; W3 open cage + machined latch hardware.
- **Pre-existing uncommitted files (left untouched):** `scripts/auto-loop.ps1`, `DOCS/USER-INBOX.md`, `scripts/models/wall_breaker_panel.sculta`, `assets/models/wall_breaker_panel.glb`.

## Verification

- **28/12/2026 release verification:**
  - `npx tsc --noEmit`: 0 errors · `npx vitest run --reporter=dot`: **129/129 files, 1,342/1,342 passed** · `npm run package`: `release/gearwright-3.0.0.zip` built cleanly.
  - `scripts/browser-check.mjs`: **12/12 PASS (`problems: []`)** — `boot --production`, `title --production`, `perf` (**59–200 draws**, **342k–533k tris**, **60.0–61.5 FPS** across all 7 warmed views), `arms`, `hold`, `focus`, `guns --production`, `bm1`, `crucible`, `dock`, `decoy`, `forge`.
  - Visual sign-off complete on fresh `01-title.png`..`12-fallback-rig.png` (Regulator core crowns title, live `hazmat.glb`, unclipped entry bar/toast, flanking carry grip, watertight fallback shoulders).

## Next up (start here)

1. External playtesting (`DOCS/PLAYTEST.md`) and verification of the live GitHub Pages deployment for `v3.0.0`.
2. Triage the 4 pre-existing uncommitted files above (`wall_breaker_panel.*`, `auto-loop.ps1`, `DOCS/USER-INBOX.md`).
