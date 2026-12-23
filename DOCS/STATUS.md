# Project Status — Gearwright

**Branch:** `main` | **Date:** 2026-12-23 | **Phase:** 1.0.0 planned, execution not started (game at `v0.1.109`)
**Worktree:** `E:\gearwright` · **Status:** `DOCS/STATUS.md` (index `DOCS/README.md`; full history `DOCS/WORK/archive.md`; logs `DOCS/WORK/2026-12-17/WORK.md`, `DOCS/WORK/2026-10-27/WORK.md`; research `DOCS/CONTEXT/PHYSICS-MECHANICS.md`)
**Live:** https://shrinivas-sn.github.io/gearwright/ · **Repository:** https://github.com/shrinivas-sn/gearwright

## Shipped state

- **`v0.1.109` (21/12/2026), local only:** overhead cable-bridge spans in all 4 rooms. Full entries: `DOCS/WORK/archive.md`, "Moved 23/12/2026".
- **Live site is behind:** `origin/main` is at `v0.1.105` (`06e9dd9`; loop log 22/12: CI and Deploy green). `v0.1.106`–`v0.1.109` (floor grates and hatches, gauge clusters, valve stations, cable bridges) are not pushed.
- **Unattended loop is OFF (23/12/2026, owner asked for a full shutdown):** Windows tasks `GearwrightAutoLoop` and `GearwrightDashboard` disabled (not deleted), dashboard server stopped. Do not turn on unless the owner asks: `Get-ScheduledTask Gearwright* | Enable-ScheduledTask`.
- **Loop quota:** its last logged cycles failed on the `agy` quota (429); the 22/12 20:56 log line puts the reset near 26/12 18:16.
- **Uncommitted, from before the 23/12 session:** `scripts/auto-loop.ps1` (continuous-runner rewrite, never committed), `DOCS/USER-INBOX.md` (one answered entry removed), `scripts/models/wall_breaker_panel.sculta` + `assets/models/wall_breaker_panel.glb` (built 21/12, no reference in `src/`).

## Verification

- **23/12/2026 at `2a20afd` (run this session; no game code changed since):** `tsc --noEmit` exit 0 · vitest 91 files, 1219 passed, 1 timed out at 5 s in `tests/logic/three-renderer-dispose.test.ts` (that file alone: 59 passed; `PLAN-foundation.md` task 1.1 fixes it) · `npm run build` built · browser checks not re-run.
- **Plan set:** all six files pass `plan-check.js --paths --anchors` (structure, paths and search texts only). No task has been run; the new puzzle positions have not been walked in the game.
- **21/12/2026 at `v0.1.109` (recorded by the loop, not re-run on 23/12):** `tsc --noEmit` clean · **91 test files / 1220 tests** passing · build clean · live Chrome `boot --production`, `title --production`, `bm1`, `b2audit`, `crucible` → `problems: []`.
- **Gates:** `npx tsc --noEmit`, `npx vitest run --reporter=dot`, `npm run build`, `node scripts/browser-check.mjs <scenario>`.
- **Limits:** the harness route planner treats every door as open (a room tool, never a gate check); carry scenarios (`dock`, `branch`, `crucible`) need the dev server; `crucible` does not prove C1 completes on a fresh save.

## Next up (start here)

1. **Execute `PLAN.md`, current sub-plan `PLAN-readability.md` (Phase 2)** (`PLAN-foundation.md` closed; `PLAN-readability.md` Phase 1 closed 23/12/2026: plain part names, camera hide 1.1m, nearest objective, non-overlapping HUD, holstered weapon start; order: `PLAN-readability.md` → `v0.2.0` → `PLAN-mechanics.md` → `v0.3.0` → `PLAN-finale.md` → `PLAN-release.md` → `v1.0.0`). Research: `E:/research/reports/Gearwright version one design research.md`.
2. **Outside that plan, still open:** wire in `wall_breaker_panel`; decide what the next upgrade (§28) does; sign off `DOCS/CONTEXT/SNAP-ASSIST.md`; eye check on the Great Crucible.
3. **Publish `v0.1.106`–`v0.1.109`** to the live site (push to `main` needs the owner's OK).
