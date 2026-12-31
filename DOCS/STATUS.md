# Project Status — Gearwright

**Branch:** `main` | **Date:** 2026-12-31 | **Phase:** `v5.4.0` WIP (swarm sprint verified & checkpointed; untagged)
**Worktree:** `E:\gearwright` · **Status:** `DOCS/STATUS.md` (index `DOCS/README.md`, overflow `DOCS/WORK/archive.md`)
**Live:** https://shrinivas-sn.github.io/gearwright/ · **Repository:** https://github.com/shrinivas-sn/gearwright

## Shipped / Checkpointed State

- **Committed baseline (`e8bc5a0` on top of `cdabfdd`):** grounded `lamps.ts` stanchions, `door-slab` core z-fighting fix, operator PBR/skinning/30-bone fingers, v4 LOS/door gating, physics/camera fixes (archived in `DOCS/WORK/archive.md`).
- **Uncommitted `v5.4.0` sprint work verified today (2026-12-31):**
  - **Operator & weapons (`operator.glb` 3.47→1.66 MB, 6 `weapon_*.glb` upgraded via `scripts/rebuild-weapons.py`):** decoupled `hand_l` from `hand_r` `socket_hand` offset & added soft horizontal `clavicle_l` protraction (`CLAVICLE_SOFT_REACH=0.88`, `MAX_CLAVICLE_PROTRACT=0.48 rad`) in `src/adapters/gltf-character.ts` so `arms` hits `0/0/0` still and `handStep=0.0001 / gripError=0 / leftSpread=0` walking (also fixes `shotgun`/`dmr`/`sniper` reach).
  - **Level geometry & visual polish:** routed `power-trunk` to `y=3.9..3.99` in `src/levels/hub.ts` (zero overlap/occlusion on `A: PRESSURE GALLERY` / `C: GREAT CRUCIBLE` signs, beacons, pipes, trusses); enclosed `door/s1-vault` (`branch-a.ts`), `door/s3-vault`, and `door/extraction` (`branch-c.ts`).
  - **v4 mechanics, HUD & `KeyE` priority:** fixed `handleV4Key` in `src/main.ts` so focused legacy world targets (`forge/regulator`, parts, sockets, levers, clues) and held parts yield `KeyE` instead of being swallowed by v4 proximity pickup/objective; fixed inactive pulsed laser stalling regen, NaN/negative-radius guards, revived threat HP restore, `DEFAULT_LASER_HALF_WIDTH` single source of truth, `s4-core` prompt parity (`v4-mission-controller.ts`, `v4-runtime.ts`); moved `pk/s1-bp2` clear of vault pier, separated `room/s4-core`/`pk/s4-core` from `cm3-shutoff`, mounted `wall_breaker_panel` flush (`z=8.6`), synced `hub-breaker` copy (`v4-sectors.ts`); added `[hidden] { display: none; }` in `src/v4.css` and `objChip` dedupe in `src/presentation/v4-hud.ts`.
  - **Renderer perf (`src/adapters/three-renderer.ts`):** stripped unused `uv` attributes on untextured merged static meshes (~348 KiB VRAM saved) and fixed dropped `shaderPrewarmDirty` re-prewarm race.
  - **Unrelated dirty files kept untouched:** `DOCS/USER-INBOX.md`, `scripts/auto-loop.ps1`. Temp junk `scripts/__pycache__/` removed.

## Last Recorded Verification (`2026-12-31`, `v5.4.0` WIP)

- `npm run typecheck`: exit `0` · `npx vitest run`: **`145/145` files (`1,530/1,530` tests)** · `npm run build`: exit `0`, **0 warnings**.
- **11/11 browser gates `problems: []`:** `--production` **`perf`** (`maxDraws=147`, `minFps=60`), **`title`**, **`boot`**, **`arms`** (`still: 0/0/0`, `walk: step=0.0001, gripErr=0, spread=0/0, insideBody=0, turnRate=4.126`), **`hold`**, **`dock`**, **`guns`** (`shotsFired=81`, all 5 slots), **`crucible`** (`?v4=0`), **`decoy`** (`?v4=0`); dev **`forge`** (both upgrades forged/refused/reloaded), **`branch`** (`A/B/C Complete`, `hubStage: 3`, `3/3 clues`, `scrap 12 / brass 20 / sealant 6 / alloy 9`).
- **Visuals confirmed:** `power-trunk` clear of signs, `pk/s1-bp2` clear of pier, `s4-core` clear of valves, `wall_breaker_panel` flush, zero duplicate v4 objective banner/pill, clean prone & crouch poses.

## Open / Remaining Before Tagging `v5.4.0`

- `package.json` & `title.png` still read `5.3.0` (bump to `5.4.0` and re-check `title.png` only on owner sign-off to tag).
- Optional follow-ups: defer off-sector v4 GLB fetches in `v4-runtime.ts` `seedWorldVisuals()` (currently ~95 parallel GLB requests on boot); confirm whether to keep `pk/hub-pistol` alongside default equipped `Fitter P9`; confirm whether `door/branch-a` should stay open from v3 boot or seal behind the breaker; close-up front-side holster/finger angle review (camera orbit override in dev probe if desired); legacy v3 pruning requires owner approval.

## Next up (start here)

1. On owner sign-off, bump `package.json` from `5.3.0` to `5.4.0`, rebuild, re-check `title.png`, and tag `v5.4.0` (push only when approved).
2. Next polish pass: optionally defer off-sector v4 GLB fetches in `v4-runtime.ts` `seedWorldVisuals()`, resolve `pk/hub-pistol` and `door/branch-a` design sign-offs, and keep `DOCS/USER-INBOX.md` / `scripts/auto-loop.ps1` untouched.
