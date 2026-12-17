# WORK — 27/10/2026

**Goal:** prove the Great Crucible's wrong-build refusals in the real browser, and give
the reward materials the §28 consumer the architecture has always specified — an
upgrade pipeline fed by the materials every branch already pays.

This log was written on 17/12/2026 from the two commits (`d9f5d18`, `92ff958`) and the
re-run browser checks, because the session left `STATUS.md` referring to this file
without creating it.

## 1. The refusals, live and readable (`d9f5d18`)

- New `decoy` scenario in `scripts/browser-check.mjs`. A fresh save keeps every branch
  puzzle `Locked`, and a gated puzzle publishes no reason codes, so the scenario walks
  each puzzle through `PuzzleSystem.unlock()`/`begin()` (the same two calls
  `syncBranchAccess` makes) through a dev-only `puzzleOpen` probe.
- Shut-off valve in C1's blast port → `jammed`, reason codes `c1/blast-line`,
  `c1/pressure-up`, `c1/no-jam` (and not `c1/no-overpressure`); the objective pane
  reads the first failed requirement in authored order.
- Blanking plate on C2's drive → `c2/drive-coupled`; idler on the same mount turns the
  vessel `ccw` and names exactly `c2/drive-sense`.
- The detach path is exercised live: focus the attached part, `primary` twice; the
  plate leaves the mount and the machine falls back to `powered`.
- The room entry was factored into a shared `enterCrucibleRoom`; `crucible` stays green.
- **Verified on 17/12/2026:** `node scripts/browser-check.mjs decoy` → `problems: []`.

## 2. The reward-material consumer — the forge (`92ff958`)

- `src/game-state/upgrade-system.ts` — additive projection: `purchase` spends through
  `InventorySystem.spendMaterial`, `valueOf(category, base)` applies
  `clamp((base + Σ additive) * Π multiplicative, min, max)`.
- `src/data/upgrades.ts` — two upgrades, two levels each: `upgrade/reach`
  (+0.5 m `interactRange` per level, 3 → 3.5 → 4 m) and `upgrade/load`
  (×1.12 `carrySpeedScale` per level). Costs are paid in the four existing materials.
- `src/main.ts` / `src/presentation/hud.ts` / `src/levels/hub.ts` — a forge fitting on
  the Great Regulator whose verb is written from the live pipeline (`Forge Longer Reach
  (0/2) — 2 scrap + 2 brass`), an autosave after a successful forge, and an `Upgrades`
  row block in the resources panel.
- Save: the `upgrades` field round-trips through `save-codec.ts` / `save-system.ts`.
- Wiring: `InteractionSystem.setRange` reads `valueOf('interactRange', 3)`;
  `PhaseWorld`'s carry speed reads `valueOf('carrySpeedScale', 1)`.
- Tests: `tests/logic/upgrade-system.test.ts` (14 cases),
  `tests/logic/save-load.test.ts` (round-trip), `tests/dom/hud.test.ts` (upgrade rows).

## 3. What was left open — and three harness defects found on 17/12/2026

`STATUS.md` claimed the live `forge` scenario passed with `problems: []` and that the
full CI was the next thing to run. Re-running it on 17/12/2026 found:

1. **The probe had no materials list.** `__probe.hud()` exposed `upgradeRows` but not
   `materials`, so `scenarioForge` read `[]` before and after and reported
   `forge: the materials were not spent (panel [])`.
2. **The forge autosave logged nothing.** `forgeOnce` called `save.save('autosave', …)`
   without `gameLog('[save] autosave written …')`, so the check's `autosaved` assertion
   was false even though the save succeeded.
3. **The reload regex was double-escaped** (`/\\[save\\] loaded autosave/`), so
   `reload.loaded` was false even though the autosave loaded and restored the level
   (`upgrade/reach: 1`, `interactionRange: 3.5`).

All three were repaired on 17/12/2026 (see `DOCS/WORK/2026-12-17/WORK.md`), and the
forge check now passes: `problems: []`, `autosaved: true`, `loaded: true`, materials
spent to `scrap 0, brass 0`.

## 4. Verification on the committed code (17/12/2026)

- `npm run typecheck` — exit 0.
- `npx vitest run` — 66 files / 865 tests green.
- `npm run build` — exit 0; `app` 324.13 kB (gzip 92.99), `three` 624.62 kB (gzip 158.35).
- `node scripts/browser-check.mjs decoy` — `problems: []`.
- `node scripts/browser-check.mjs forge` — red before the three repairs; green after.

## Tests touched

- None in this log's own pass; the 17/12 repairs are covered in the 17/12 work log.
