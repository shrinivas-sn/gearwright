# Project Status — Gearwright

**Branch:** `main` | **Date:** 2026-12-29 | **Phase:** `v4.0.0` WIP checkpointed (fix wave complete; re-verification in flight)
**Worktree:** `E:\gearwright` · **Status:** `DOCS/STATUS.md` (index `DOCS/README.md`; design `v4-system-design.md` in conversation artifacts)
**Live:** https://shrinivas-sn.github.io/gearwright/ (`v3.0.0`) · **Repository:** https://github.com/shrinivas-sn/gearwright

## Shipped / In-Progress State

- **`v3.0.0`** shipped & pushed at `ea8ec35` (tag `v3.0.0`).
- **`v4.0.0` WIP built & wired (side-by-side with v3; ADR-020 Option B approved):**
  - **22 multi-material PBR `sculta-3d` GLBs** (21 new + wired pre-existing `wall_breaker_panel.glb`): 6 weapons, 3 backpacks, 3 pickups, 7 IGI room/objective props, 2 ADR-020 threats (`wall_turret`, `laser_emitter`). Retired `assets/characters/vanguard.glb` (-2.16 MB; updated `CREDITS.md`/`PROVENANCE.md`). Total GLB payload: **4,108,000 B / 74 GLBs (-27.0% vs v3's 5.63 MB)**.
  - **Physics, Renderer & Context Recovery:** `src/core/stance.ts`, 2D XZ spatial hash + prone horizontal OBB/scoot/yaw-pushback (`kinematic-physics.ts`, `player-controller.ts`), vault ceiling check, prone weapon mount (`0.38 m`), camera spring-arm & prone pullback (`camera-rig.ts`), `room-geometry.ts` extracted (`three-renderer.ts` 5,093 → 3,088 LOC), r186 `restoreContextResources()`, `weapon-system.ts` prone stability + `bulletId` + `castRayDynamic` + tie-break, `weapon-fx.ts` tracer pairing fix.
  - **Character, Gear, Loadout & IGI Rooms:** `gltf-character.ts` 5 static bone sockets (`backpack` + auto-seated diagonal `primary1`/`primary2` slings + `sidearm` + `hand`) + `overlaysDirty` + zero-traversal `crawl`; `gltf-props.ts` lazy multi-part PBR/AO/Meshopt loader; `v4-assets.ts` (structural `GearLoadoutView`, `castShadow: false` on props); `loadout.ts`, `room-objectives.ts` (6 archetypes + cameras/lasers/turrets/integrity), `save-codec.ts` v2→v3 + FNV-1a checksum, `v4-sectors.ts`, `v4-mission-controller.ts`, `inventory-drawer.ts` (single key owner, friendly labels, flat CSS in `style.css`), `v4-hud.ts` + `v4.css` (zero `1280×720` overlaps), `v4-runtime.ts` + thin `main.ts` integration (`?v4=0` hatch).
- **Pre-existing untouched files (left uncommitted):** `DOCS/USER-INBOX.md`, `scripts/auto-loop.ps1`.

## Verification & Limits

- **Post-fix-wave targeted suites GREEN:** `npm run build` (`tsc --noEmit && vite build`) exit 0 in **5.32s**; affected suites all passed (`import-boundaries`, `stylesheet-integrity`, `phase-world`, `phase-b2`, `loadout`, `v4-mission-controller`, `inventory-drawer` **58/58**; `three-renderer-dispose`, `gltf-character`, `v4-assets`, `import-boundaries` **83/83**; `v4-hud`, `stance`, `camera-rig*` **50/50**).
- **Re-verification NOT yet recorded complete:** `@verifier` pass (`#51`) was still running on `dist/` when save-check fired — must confirm **140/140 Vitest files**, `browser-check.mjs` (`boot`, `title`, `arms`, `hold`, `guns`, `perf` verifying `crucible` & `finale-south` `<=300` draws vs prior 309/363), live `Tab`/`Esc` drawer toggle, and fresh `v2-01..05` screenshots.
- **LOC truth:** `src/` is **47,610 LOC** (+4,443 vs v3's 43,167) because v4 sits side-by-side with legacy v3; hitting the ~20–24k target requires a separate legacy-pruning pass (retire `room-geometry.ts` procedural boxes, legacy pipe puzzles/`hud.ts`/`manipulation-system.ts`, fallback `character-rig.ts`, trim `web-audio-bus.ts`).

## Next up (start here)

1. Read latest swarm board after `#51` (or re-run full `npx vitest run --reporter=dot`, `scripts/browser-check.mjs` `boot`/`title`/`arms`/`hold`/`guns`/`perf`, and live v4 screenshots at `1280×720`) to verify all fix-wave items (`<=300` draws in `crucible`/`finale-south`, diagonal back-slung AR, no floating legacy box-gun in prone, `Tab`/`Esc` single owner, zero HUD overlap).
2. Fix any remaining finding from #1, bump `package.json` to `4.0.0` once green, and decide whether to run the optional legacy v3 pruning pass (~20–24k `src/` LOC target) before tagging `v4.0.0`.
