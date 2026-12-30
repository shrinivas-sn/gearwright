# Project Status — Gearwright

**Branch:** `main` | **Date:** 2026-12-30 | **Phase:** `v5.4.0` WIP optimized & verified (unreleased, on top of `v5.3.0`)
**Worktree:** `E:\gearwright` · **Status:** `DOCS/STATUS.md` (index `DOCS/README.md`, overflow `DOCS/WORK/archive.md`)
**Live:** https://shrinivas-sn.github.io/gearwright/ · **Repository:** https://github.com/shrinivas-sn/gearwright

## Shipped / Checkpointed State

- **`v5.4.0` WIP (5-wave swarm optimization & polish on top of `387e6a7`):** full file-level breakdown archived in `DOCS/WORK/archive.md` (`2026-12-30`).
  - **Render/culling/visuals:** fixed cold-boot DPR `1.0` lock; per-sector `InstancedMesh` culling (`G`/`H`/`W`/`C`) + `instanceColor`; instanced idle carryables & low-poly available socket markers; `flashLight` always visible (`intensity=0`); `addUpdateRange()` on FX/shots/scanner; 10→3 merged dark trim meshes (**−7 draws/view**); radial `DataTexture` for ambient dust; `hall-ew-south` cable tray cleared; Vite zero warnings.
  - **Assets (`scripts/optimize-glbs.mjs`):** 27 `assets/models/*.glb` decimated (`0.0000 m` AABB Δ, Batch 1 `−60.3%` tris, Batch 2 `−54.6k` scene tris); `operator.glb` JPEGs `2048²→1024²` (`−504 KB`, VRAM `48→12 MB`).
  - **Audio/anim/IK/gameplay/V4/UI:** fixed Web Audio leaks/clicks/clipping (+limiter), prone torso clearance, scoped early-exit, `prone` stability, `Grab` cancel solidity, holster melee clear, 30 Hz RPM overshoot, stealth damage gating, `rotation->pressure` converter, `isValidLoadout` coercion, unified static spatial grid, `poseOf(id)`, single-pass `save-codec.ts`, leaked V4 cloned mats (16), door/terminal/`w3CageBoxes` alignments, dynamic reticle, `aria-live` fix, `graphicsQuality` setting, live reduced-motion, `TitleScreen` `APP_VERSION`, true 30 Hz HUD throttle, lazy UI splits, and upgraded `scripts/browser-check.mjs` (`--screenshots`, full perf stats).
- **Retained from `v5.3.0` (`f957f21`):** destructibles, `KeyT` scopes, `KeyM` mags, `KeyK` knife, upgraded Web Audio, CC0 `operator.glb`, smooth cross-fades, `KeyX` holster.
- **Unrelated dirty files (kept uncommitted & untouched):** `DOCS/USER-INBOX.md`, `scripts/auto-loop.ps1`.

## Last Recorded Verification (`v5.4.0` WIP, post-Wave 5)

- `npm run typecheck`: exit `0` · `npx vitest run --reporter=dot`: **`145/145` (`1,493/1,493` tests)** (`34.32s`) · `npm run build`: exit `0`, **0 warnings** (`6.58s`).
- `scripts/browser-check.mjs perf --production --screenshots=.tmp-verify-shots-v5`: exit `0`, **`problems: []`**, no false DPR downgrade log.
- **`perf` (W1 → W5):** `hall` `185→132` draws / `354.5k→178.0k` tris (`444.9→16.5 ms`, `60.7 fps`), `gallery` `118→73` / `330.1k→171.3k` (`61.6`), `thermal` `177→81` / `283.7k→102.1k` (`61.0`), `crucible` `219→121` / `276.6k→117.1k` (`59.4`), `works-north` `98→65` / `319.1k→159.6k` (`60.7`), `works-south` `132→61` / `368.2k→108.9k` (`60.6`), `finale-north` `73→53` / `269.7k→149.5k` (`61.5`), `finale-south` `236→143` / `431.1k→186.1k` (`61.3`).
- **Verification limits:** `title`/`boot`/`arms`/`hold`/`guns` passed in Wave 4 (`problems: []`) — re-run after Wave 5 edits (plus `crucible`) before tagging `v5.4.0`.

## Open / Blockers

- `thermal.png` shows an unexplained solid red cylinder between `(0, 0.01, 23)` and `door/branch-b` camera line — needs a live scene-graph dump.
- `crucible.png` shows `INTEGRITY 21` at `(22, 0.01, 30)` (near hazard/turret).
- Legacy v3 pruning requires owner approval first.

## Next up (start here)

1. Dump the live scene graph at `thermal` `(0, 0.01, 23)` to identify and remove/fix the solid red cylinder in `thermal.png`, then re-run `title`/`boot`/`arms`/`hold`/`guns`/`crucible` `--production` checks and review in a real browser before tagging `v5.4.0`.
2. Keep `DOCS/USER-INBOX.md` and `scripts/auto-loop.ps1` uncommitted and untouched.
