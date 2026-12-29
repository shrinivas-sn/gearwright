# Project Status — Gearwright

**Branch:** `main` | **Date:** 2026-12-29 | **Phase:** `v5.3.0` released, packaged, and pushed
**Worktree:** `E:\gearwright` · **Status:** `DOCS/STATUS.md` (index `DOCS/README.md`)
**Live:** https://shrinivas-sn.github.io/gearwright/ · **Repository:** https://github.com/shrinivas-sn/gearwright

## Shipped State (`v5.3.0`)

- **Destructibles, chain blasts & VFX (`destructibles.ts`, `destructible-system.ts`, `destructible-fx.ts`):** 14 zero-overlap wood crates, ribbed steel barrels, red hazard explosive drums, and reflective glass panels with procedural canvas textures, per-instance frustum culling, zero-alloc idle `DestructibleSystem`, shotgun 8-pellet single-blast & staggered `0.18 s` chain-reaction cycle guards, 128-shard bounce physics, fireball/smoke/96 sparks/shockwave/charred scorch decal VFX, smoke-free glass shatter, transient `PointLight`, `destroyedVersion`-gated collider removal, clamped blast knockback + camera shake, and indestructible puzzle carryables.
- **Scopes, magazines, knife & HUD (`weapons.ts`, `weapon-system.ts`, `input-system.ts`, `camera-rig.ts`, `gltf-character.ts`, `hud.ts`, `style.css`):** `KeyT` scopes (`1x / 2x:40° / 3x:26.7° / 4x:19°` + per-scope sensitivity + breathing sway + `ShiftLeft` hold-breath `● STEADY` + SVG optical reticles + scoped body/gun hiding); `KeyM` mags (`stock / extended +33% / quickdraw -30% / ext-quickdraw`, excess returned to reserve) + snappier reloads; `KeyK` melee knife (`0.38 s` sweep, `48`-tri procedural blade + 3-phase arc on `operator.glb`); X hitmarker flash; non-overlapping right-column HUD bands & scope readout.
- **Upgraded deterministic Web Audio (`audio-port.ts`, `web-audio-bus.ts`):** layered noise-buffer gunfire crack/body/tail + deterministic shell-casing tink, slide-scrape reload foley, and 7 new cues (`knife-slash`, `knife-hit`, `prop-crack`, `prop-shatter`, `glass-shatter`, `explosion`, `scope-toggle`).
- **Retained from `v5.2.0` / `v5.1.0` / `v5.0.0`:** CC0 2048² PBR `operator.glb`, PUBG-smooth clip cross-fades, per-weapon GLB barrel muzzle FX, `KeyX` holster, `CameraRig` `alpha` interpolation, open `door/branch-a`, jump takeoff fix.
- **Pre-existing untouched files (left uncommitted):** `DOCS/USER-INBOX.md`, `scripts/auto-loop.ps1`.

## Last Recorded Verification (`v5.3.0`)

- `npx tsc --noEmit`: exit 0 · `npx vitest run --reporter=dot`: **`144/144` (`1,456/1,456` tests)** · `npm run build`: exit 0 (`6.87s`).
- `scripts/browser-check.mjs --production` (`boot`, `title`, `arms`, `hold`, `guns`, `perf`): **6/6 `problems: []`** (`operator.glb` 66 bones / 19,462 tris; `arms` `gripError=0`, `insideBody=0`; `guns` ADS/reload/grabSplit/`?guns=0` passed).
- **`perf`:** `thermal` **`61.0 fps`** (p95 `16.9`), `hall` `60.0`, `gallery` `61.5`, `works-north` `60.6`, `works-south` `61.5`, `finale-north` `61.6` (`-4` draws), `finale-south` `61.4 fps` (`241` draws), `crucible` `47.4 fps` (teleport shadow spike); continuous sprint **`60.2 fps` / `p95 16.9 ms`**.
- `1280×720` Chrome screenshots (`0` console errors): textured cluster & non-overlapping HUD bands, charred scorch decal + cleared collider walk-through, `2x`/`4x` scopes (`● STEADY`, clear labels), smoke-free glass shatter + hitmarker, mid-slash `meleeActive=true` (`KNIFE SLASH`), and `gear-a` unbreakable/carried.

## Deferred Follow-Ups (`v5.4.0`)

- `finale-south` `241 → <= 240` draws (1 over when all 4 destructible archetypes sit across open doorway).
- `crucible` teleport shadow spike smoothing & subtle knife-blade contrast/scale polish.
- Door alignment/colliders (`branch-b`/`c` Z=`19.8` vs `19.55`, `branch-a` `8.2` vs `8.25`, `0.28 m` lintel gap; freestanding `s3-vault`/`extraction` plinth overlaps).
- Optional legacy v3 pruning pass — ask before pruning.

## Next up (start here)

1. Pick next `v5.4.0` target: `finale-south` draw trim, `crucible` teleport spike, knife blade contrast, door unification, or optional v3 pruning.
2. Keep `DOCS/USER-INBOX.md` and `scripts/auto-loop.ps1` uncommitted and untouched.
