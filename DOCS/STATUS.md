# Project Status — Gearwright

**Branch:** `main` | **Date:** 2026-12-29 | **Phase:** `v4.0.0` released locally (ready to push/tag)
**Worktree:** `E:\gearwright` · **Status:** `DOCS/STATUS.md` (index `DOCS/README.md`; design `v4-system-design.md` in conversation artifacts)
**Live:** https://shrinivas-sn.github.io/gearwright/ (`v3.0.0`) · **Repository:** https://github.com/shrinivas-sn/gearwright

## Shipped State (`v4.0.0`)

- **`v4.0.0`** built, verified, and packaged (`release/gearwright-4.0.0.zip`; local commit, not yet pushed/tagged). Supersedes `v3.0.0` (`ea8ec35`, tag `v3.0.0`).
- **22 multi-material PBR `sculta-3d` GLBs** (21 new + wired `wall_breaker_panel.glb`): 6 weapons, 3 backpacks, 3 pickups, 7 IGI room/objective props, 2 ADR-020 threats (`wall_turret`, `laser_emitter`). Retired `assets/characters/vanguard.glb` (-2.16 MB). Total GLB payload: **4,108,000 B / 74 GLBs (-27.0% vs v3's 5.63 MB)**.
- **Fixes landed since `d577ef7`:**
  - `src/gameplay/weapon-system.ts`: exact-distance tie-break preserves static `worldHit` / earlier `HitVolume` for AABB & OBB (`tieEpsilon` kept strictly for `castRayDynamic` vs named carryable volumes, never extending past `maxCheckDistance`).
  - `src/main.ts`: `#boot-status` dismissed on first rendered frame (6 s pre-frame watchdog & `canvas.dataset.body` intact); `Digit3` passes through to legacy slot 3 Longline DMR when v4 drawer is closed and the v4 sidearm isn't in `LOADOUT`.
  - `src/v4-runtime.ts`: sector occlusion culling (`gallery`/`hub`/`works`/`crucible`, `DOORWAY_PEEK_MARGIN = 2.0`) + single instanced pickup ring mesh (`v4_pickup_rings`).
  - `src/adapters/gltf-character.ts`: `BACKPACK_MOUNT_Z` nudged `-0.155 → -0.115` (snug backpack + diagonal slung ARs) + post-mixer `saveOverlayBase()` fix eliminating prone+weapon+free-look upright clipping.
- **Pre-existing untouched files (left uncommitted):** `DOCS/USER-INBOX.md`, `scripts/auto-loop.ps1`.

## Verification

- `npx tsc --noEmit`: exit 0
- `npx vitest run --reporter=dot`: **140/140 files, 1,396/1,396 passed**
- `npm run build`: exit 0 (`4.18s`)
- `scripts/browser-check.mjs` (`boot`, `title`, `arms`, `hold`, `guns`, `perf`): **all `problems: []`**
  - All 8 views `<=300` draw calls: `finale-south=242`, `crucible=233`, `thermal=202`, `works-south=153`, `hall=152`, `gallery=118`, `works-north=94`, `finale-north=76`
  - `#boot-status` dismissed after first frame; `Digit3` switches to slot 3 Longline DMR (`10/60 → 9/60 → 10/59`)
- `1280×720` visual checks passed: crisp v4 HUD with zero overlaps; horizontal prone pose with snug backpack + slung AR.

## Known Minor Limits / Next Up

- Non-blocking cosmetic note: while prone with drawn SMG and `AltLeft` free-look, torso hovers slightly (~0.15 m) above floor shadow due to arm IK.
- Optional future pass: prune legacy v3 code (`src/` is currently 47.6k LOC side-by-side with v3).
- Push `release: 4.0.0` (and optional `v4.0.0` tag) when ready to publish.
