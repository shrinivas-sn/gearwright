# Project Status — Gearwright

**Branch:** `main` | **Date:** 2026-12-23 | **Phase:** Post-Overhaul · Sculta 3D models, Snap Assist bands, Forge 3rd upgrade, Hazards, Range targets, Interactable preservation
**Worktree:** `E:\gearwright` · **Status:** `DOCS/STATUS.md` (index `DOCS/README.md`; full history `DOCS/WORK/archive.md`; logs `DOCS/WORK/2026-12-17/WORK.md`, `DOCS/WORK/2026-10-27/WORK.md`; research `DOCS/CONTEXT/PHYSICS-MECHANICS.md`)
**Live:** https://shrinivas-sn.github.io/gearwright/ · **Repository:** https://github.com/shrinivas-sn/gearwright

## Shipped state

- **`v0.1.109` (21/12/2026), local only:** overhead cable-bridge spans in all 4 rooms. Full entries: `DOCS/WORK/archive.md`, "Moved 23/12/2026".
- **Live site is behind:** `origin/main` is at `v0.1.105` (`06e9dd9`; loop log 22/12: CI and Deploy green). `v0.1.106`–`v0.1.109` (floor grates and hatches, gauge clusters, valve stations, cable bridges) are not pushed.
- **Unattended loop is OFF (23/12/2026, owner asked for a full shutdown):** Windows tasks `GearwrightAutoLoop` and `GearwrightDashboard` disabled (not deleted), dashboard server stopped. Do not turn on unless the owner asks: `Get-ScheduledTask Gearwright* | Enable-ScheduledTask`.
- **Loop quota:** its last logged cycles failed on the `agy` quota (429); the 22/12 20:56 log line puts the reset near 26/12 18:16.
- **Uncommitted, from before the 23/12 session:** `scripts/auto-loop.ps1` (continuous-runner rewrite, never committed), `DOCS/USER-INBOX.md` (one answered entry removed), `scripts/models/wall_breaker_panel.sculta` + `assets/models/wall_breaker_panel.glb` (built 21/12, no reference in `src/`).

## Verification

- **21/12/2026 at `v0.1.109` (recorded by the loop, not re-run on 23/12):** `tsc --noEmit` clean · **91 test files / 1220 tests** passing · build clean · live Chrome `boot --production`, `title --production`, `bm1`, `b2audit`, `crucible` → `problems: []`.
- **Gates:** `npx tsc --noEmit`, `npx vitest run --reporter=dot`, `npm run build`, `node scripts/browser-check.mjs <scenario>`.
- **Limits:** the harness route planner treats every door as open (a room tool, never a gate check); carry scenarios (`dock`, `branch`, `crucible`) need the dev server; `crucible` does not prove C1 completes on a fresh save.

## Next up (start here)

1. **Ask the owner for the new work** they said on 23/12 they would give; it comes before everything below.
2. **Finish `wall_breaker_panel`:** wire the model into the facility rooms, test first.
3. **Human eye check on the Great Crucible** (`?log=1`): do the three machines' frames read clearly, and the third plate's row on the Regulator plinth?
4. **Owner sign-off on `DOCS/CONTEXT/SNAP-ASSIST.md`:** band edges 0.45 m / 20° / 60°, punish feedback-only or not, ramp threshold to 0.35 or not, reward pulse presentation-only or not.
5. **Next upgrade (§28):** owner decides what it does in gameplay.
6. **Publish `v0.1.106`–`v0.1.109`** to the live site (push to `main` needs the owner's OK).
