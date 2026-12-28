# Project Status — Gearwright

**Branch:** `main` | **Date:** 2026-12-28 | **Phase:** `v1.0.0` tagged locally (plan set closed, not pushed)
**Worktree:** `E:\gearwright` · **Status:** `DOCS/STATUS.md` (index `DOCS/README.md`; full history & closed 1.0.0 plan set `DOCS/WORK/archive.md`; playtest guide `DOCS/PLAYTEST.md`)
**Live:** https://shrinivas-sn.github.io/gearwright/ · **Repository:** https://github.com/shrinivas-sn/gearwright

## Shipped state

- **`v1.0.0` (28/12/2026), tagged locally (not pushed):** Full 16-puzzle game complete — Act 1 Pressure Gallery (`P1`–`BM-1`), Act 2 Thermal Line & Great Crucible (`B1`–`BM-2`, `C1`–`CM-3`), Act 3 Regulator Works (`W1`–`W3`), Finale (`F1 Regulator Drive`), ending screen, story/onboarding, full settings/accessibility/rebindable keys, `GW1.` save-code export/import, WebGL context-loss recovery + reload button, one-shot `vite:preloadError` reload, instanced/shadow-optimized renderer, `CREDITS.md`, `LICENSE`, visible pause-menu version, `README.md`, `DOCS/PLAYTEST.md`, and `scripts/package-release.mjs` (`release/gearwright-1.0.0.zip`, 48 files, 5.48 MB unpacked, 2.24 MB zip).
- **Live site is behind:** `origin/main` is at `v0.1.105` (`06e9dd9`). Pushing `main` and tags requires the owner's OK.
- **Unattended loop is OFF (23/12/2026):** Windows tasks `GearwrightAutoLoop` and `GearwrightDashboard` disabled (not deleted), dashboard stopped. Do not enable unless the owner asks.
- **Pre-existing uncommitted files (left untouched):** `scripts/auto-loop.ps1`, `DOCS/USER-INBOX.md`, `scripts/models/wall_breaker_panel.sculta`, `assets/models/wall_breaker_panel.glb`.

## Verification

- **28/12/2026 at `v1.0.0` (`389a0de`):**
  - `npx tsc --noEmit` exit 0 · `npx vitest run --reporter=dot`: **121/121 files, 1,300/1,300 passed** · `npm run package`: `release/gearwright-1.0.0.zip` built cleanly (`index.html` at root).
  - Browser checks — **14/14 `problems: []`**: `boot --production`, `title --production`, `perf` (8 views: 86–244 draw calls, 377,800–612,872 tris vs 300 / 1M gate), `focus`, `guns --production`, `bm1`, `b2audit`, `crucible`, `dock`, `decoy`, `forge`, `arms` (updated to draw slot 1 since `0.2.0` starts holstered), `hold`, `branch` (16/16 pairs on attempt 1, A/B/C Complete, `hubStage: 3`, 3/3 clues, Act 3 handoff).
  - **Not yet run by humans:** full manual playthrough to ending credits, eye/ear checks, 5-player playtest (`DOCS/PLAYTEST.md`).

## Next up (start here)

1. **Owner release steps:** play `release/gearwright-1.0.0.zip` from a new game through the ending credits, confirm visual/audio mix, and approve pushing `main` + `v1.0.0` to `origin` (publishes the live site).
2. **Owner decisions still open:** confirm Mixamo licence terms (`assets/characters/PROVENANCE.md`) if ever sold; run 5-player playtest (`DOCS/PLAYTEST.md`); sign off `DOCS/CONTEXT/SNAP-ASSIST.md`.
3. **Optional post-1.0.0 work:** wire in `wall_breaker_panel`; decide what the next forge upgrade (§28) does.
