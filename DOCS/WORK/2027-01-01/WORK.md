# 2027-01-01 — v5.5.0 Browser Load Efficiency

## Done

- Deferred off-sector v4 GLB fetches in `src/v4-runtime.ts`: sector asset registry + requested set; boot requests only visible sectors (hub + open gallery); boundary-door proximity (`3.5 m`) prefetches the neighbour sector; `4 s` post-boot idle loop streams remaining sectors one slice at a time; visiting a sector requests its assets immediately.
- Eliminated the `gltf-character.ts` static + dynamic import warning: `src/adapters/three-renderer.ts` now reads `WEAPON_MUZZLE_LEAD` / `weaponGripSpecOf` from the adapter re-export in `src/adapters/v4-assets.ts` (keeps the boundary test's 2-layer span).
- Added the `cold` gate to `scripts/browser-check.mjs`: fresh cache-disabled navigation, CDP Network request/byte counting, first-frame hook, Resource Timing fallback, budgets (`120` requests / `8 MB` / `4000 ms`) and off-sector GLB deferral assertion (`wall_turret`, `laser_emitter`, `terminal_console`).
- Updated `tests/dom/v4-runtime.test.ts`: disposal test visits all four sectors; new test proves off-sector assets stay unfetched until the sector is visited.
- Evaluated KTX2/Basis and lazy loading for `operator.glb`: not adopted now (see `DOCS/CONTEXT/CHARACTER-3D.md` §8 and roadmap item 1).
- Bumped version to `5.5.0`, updated `CHANGELOG.md`, `DOCS/STATUS.md` and `DOCS/CONTEXT/PIPELINE-AND-ROADMAP.md`.

## Proof

- `npm run typecheck`: exit 0.
- `npx vitest run`: `146/146` files, `1561/1561` tests.
- `npm run build`: exit 0, no chunk warning; `index` `720.94 kB` (gzip `202.78 kB`), `gltf-character` `86.11 kB` (gzip `24.68 kB`).
- Production browser gates `problems: []`: `cold` (`94` requests, `6.23 MB`, `1.81 s` TTFF, `87` GLBs, off-sector none), `title` (`VERSION 5.5.0`), `boot`, `perf` (`59.9–61.6 FPS`, `57–148` draws), `arms`, `hold`, `dock`, `guns`, `crucible`, `decoy`.
- Screenshots reviewed: title, cold spawn, hall, crucible, works (N/S), finale (N/S).

## Files

- `src/v4-runtime.ts`
- `src/adapters/three-renderer.ts`
- `src/adapters/v4-assets.ts`
- `scripts/browser-check.mjs`
- `tests/dom/v4-runtime.test.ts`
- `package.json`, `package-lock.json`, `CHANGELOG.md`
- `DOCS/STATUS.md`, `DOCS/CONTEXT/PIPELINE-AND-ROADMAP.md`, `DOCS/CONTEXT/CHARACTER-3D.md`, `DOCS/WORK/2027-01-01/WORK.md`
