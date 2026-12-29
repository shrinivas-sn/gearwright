# Project Status — Gearwright

**Branch:** `main` | **Date:** 2026-12-29 | **Phase:** `v5.1.0` released, packaged, and pushed
**Worktree:** `E:\gearwright` · **Status:** `DOCS/STATUS.md` (index `DOCS/README.md`)
**Live:** https://shrinivas-sn.github.io/gearwright/ · **Repository:** https://github.com/shrinivas-sn/gearwright

## Shipped State (`v5.1.0`)

- **v3/v4 weapon HUD & carry alignment:** added `weaponSlotForKey`, `shouldRouteWeaponKeyToLegacy`, `syncLegacyWeaponToV4Slot`, and `suppressHandWeapon` (`v4-assets.ts`, `v4-runtime.ts`, `main.ts`) so `Digit1`–`Digit5` always keep HUD name, fired weapon, and `hand_r` GLB aligned (legacy slot-3 `Longline DMR` fallback preserved), and carrying a part empties `hand_r` (pistol stays holstered) and hides the weapon HUD.
- **Jump takeoff fix:** set `this.grounded = false` on grounded takeoff and buffered landing hop in `player-controller.ts` so the grounded-stick clamp no longer crushes `vy = 4.6` to `-1` (verified parabolic arc, apex `0.589 m`).
- **Rifle alignment fix:** added zero-alloc `orientWeaponSocket(grip, blend)` in `gltf-character.ts` so `socket_hand` points level along the aim line across stand, crouch, and flat-prone (`arms` IK `0`-error).
- **Retained from `v5.0.0`:** CC0 2048² PBR `operator.glb` (66 bones, 19,462 tris, 28 Meshopt clips), smooth stances, `AltLeft` free-look, spatial grid + DDA ray walk, `compileAsync()` pre-warm.
- **Pre-existing untouched files (left uncommitted):** `DOCS/USER-INBOX.md`, `scripts/auto-loop.ps1`.

## Last Recorded Verification (`v5.1.0`)

- `npx tsc --noEmit`: exit 0 · `npx vitest run --reporter=dot`: `141/142` (`1,423/1,424`) then fixed stale `tests/logic/phase-world.test.ts:151` (`32/32` passed; `tsc` 0).
- `npm run build` / `npm run package`: exit 0 (`release/gearwright-5.1.0.zip`).
- `scripts/browser-check.mjs --production` (`boot`, `title`, `arms`, `hold`, `guns`, `perf`): **6/6 `problems: []`** (`operator.glb` 66 bones / 19,462 tris; max steady draws `237 <= 240`; `hall`/`crucible` had cold/auto-scale `p95Ms` spikes to `45.4`/`45.3` fps in `v2`, other 6 views `60.0–61.6` fps).
- `1280×720` Chrome screenshots (`0` console errors): front, crouch, flat-prone+`AltLeft`, mid-air `grounded === false` jump (`y=0.255 m`, `vy=+3.53`), and `gear-a` carry (`hand_r` empty, HUD hidden) — all clean.

## Deferred Follow-Ups (saved for later)

- Per-weapon `muzzleOffset` / `socket_muzzle` (fixed `0.30 m` `WEAPON_MUZZLE_LEAD` vs per-weapon GLB barrel lengths; legacy 4-box 5 cm ADS lift).
- Door alignment/unification: `setExternalOpenDoors` is one-way/culling-only; `door/branch-b`/`c` offset `+0.25 m` Z (`19.8` vs `19.55`); v4-only `door/s1-vault`, `s3-vault`, `extraction` lack walls/colliders and `s3-vault`/`extraction` clip CM3 plinths.
- Optional legacy v3 pruning pass (`buildWeaponGeometry` / `?guns=0` fallback, duplicated `hub.ts` door boxes) — ask before pruning.
- `crucible` shadow-refresh frame spikes (`260` draws / `718k` tris on refresh vs `183` steady) and `hall`/`crucible` cold-frame `p95Ms`.

## Next up (start here)

1. Decide which deferred `v5.2.0` polish item to tackle first: per-weapon `muzzleOffset` / `socket_muzzle`, door alignment/colliders (syncing `door/branch-a/b/c` + walls/colliders for vault doors), `hall`/`crucible` frame-spike smoothing, or legacy v3 pruning (ask first).
2. Keep `DOCS/USER-INBOX.md` and `scripts/auto-loop.ps1` uncommitted and untouched.
