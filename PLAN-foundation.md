# PLAN — Foundation (release 0.2.0, part 1)

**Written 23/12/2026.** Temporary file — deleted when this closes.

**Goal:** A base that later work can trust: stable tests, measured performance, and saves that are never silently lost.
**Why:** Part of `PLAN.md`; runs first.
**What this changes:** `vitest.config.ts`, `scripts/browser-check.mjs`, the save adapter and port, `src/main.ts`, `tests`.
**Done means:** The full test suite passes twice in a row, `node scripts/browser-check.mjs perf` prints draw calls and triangles for four rooms, and a damaged save is copied aside and reported to the player.
**Out of scope:** Speeding the game up, new content, refactoring large files.

---

## Read this first

For the executor.

1. Part of the plan set in `PLAN.md`. Read its **The game** and **Rules for every task** first.
2. Read only: `DOCS/STATUS.md`, this file's rules, your current task, and the last Progress Log entry here.
3. Detect the environment with the table in `PLAN.md`, section **Read this first**.
4. A task's **Where:** uses search text, not line numbers. If the text is missing, find the equivalent, apply the same intent, and log it under Plan issues.

## Facts verified while planning

| Fact | Source | Checked on |
|---|---|---|
| Test projects are `logic`, `boundary`, `dom` | `vitest.config.ts` (search text: `name: 'logic'`) | 23/12/2026 |
| The renderer test about drainage grates exceeds the 5 s default when the whole suite runs | `npx vitest run` output | 23/12/2026 |
| The browser harness starts its own server and Chrome; scenarios are dispatched by name | `scripts/browser-check.mjs` | 23/12/2026 |
| A dev probe `window.__gearwrightDev` offers `renderStats()`, `player.teleport` and `camera.yaw` when the game runs in dev or with `?log=1` | `src/main.ts` (search text: `renderStats: () => renderPort.stats()`) | 23/12/2026 |
| Saves live in `localStorage` keys `gearwright:autosave` and `gearwright:checkpoint`; unreadable JSON reads as no save, so the next autosave overwrites it | `src/adapters/storage-local.ts` | 23/12/2026 |
| Settings are stored separately under `gearwright:settings` | `src/adapters/settings-store.ts` | 23/12/2026 |

## Rules for every task

- All rules in `PLAN.md`, section **Rules for every task**, apply.
- Save data is the player's property: no task may delete or overwrite a stored save except through the existing write path.

## Failure handling

| Situation | Do this |
|---|---|
| A type error in a test double after adding a port method | Make the new port method optional (`name?(...)`) as the port already does elsewhere |
| Browser check cannot start | Run `npm run build`, check `CHROME_PATH`; if there is no Chrome, mark the check unrun with the reason |
| Anything else fails | Fix and retry at most three times, then stash, record the output in the Progress Log, continue with the next independent task |
| The plan itself looks wrong | Log it under Plan issues; follow **Issues from sub-plans** in `PLAN.md` |

---

## Phase 1 — Trustworthy base

**Purpose:** Green tests, numbers to compare, no lost saves.
**Starts when:** `PLAN.md` Phase 1 is ticked.
**Re-check first:** `npx vitest run --reporter=dot` → note which tests fail before you change anything.

### Task 1.1 — Stop the slow renderer test from timing out

**Goal:** The full suite passes on a slow machine.
**Why:** A test that fails only under load hides real failures.
**Where:** `vitest.config.ts` (search text: `name: 'logic'`)
**Do:**
- [x] In the `logic` project's `test` object, add `testTimeout: 20000`.
**Test first:** n/a — test configuration only; the suite itself is the check.
**Verify:** `npx vitest run --reporter=dot` run twice → both runs report all files passed and no timeout.
**Don't touch:** any test file; the other two projects.
**If it fails:** If the same test still times out at 20 s, record the duration it needed and set 60000.
**Commit:** `test: allow slow renderer tests 20s in the logic project`

### Task 1.2 — Add a performance check scenario

**Goal:** `node scripts/browser-check.mjs perf` reports draw calls and triangles for four views.
**Why:** Later releases add content; without numbers, slowdowns arrive unnoticed.
**Where:** `scripts/browser-check.mjs` (search text: `async function scenarioBoot(cdp)`, search text: `if (SCENARIO === 'boot') await scenarioBoot(cdp);`, search text: `Usage: node scripts/browser-check.mjs`)
**Do:**
- [x] Add `async function scenarioPerf(cdp)` next to `scenarioBoot`, using the same `evaluate` helper.
- [x] Views, as name and x, y, z: `hall` -4.5, 0.01, 12; `gallery` 0, 0.01, 4; `thermal` 0, 0.01, 23; `crucible` 22, 0.01, 30.
- [x] For each view: call `window.__gearwrightDev.player.teleport({ x, y, z })`, set `window.__gearwrightDev.camera.yaw = 0`, wait 1500 ms, read `window.__gearwrightDev.renderStats()`.
- [x] Store `report.data.perf` as a list of `{ view, drawCalls, triangles }` and print it.
- [x] Add a problem only when a view reports 0 draw calls or 0 triangles. Set no budget yet.
- [x] Dispatch it with `if (SCENARIO === 'perf') await scenarioPerf(cdp);` and add `perf` to the usage line.
**Test first:** n/a — a harness scenario; running it is the test.
**Verify:** `node scripts/browser-check.mjs perf` → four rows with non-zero numbers and no problems. Copy the rows into the Progress Log.
**Don't touch:** other scenarios.
**If it fails:** If `renderStats` is missing on the probe, open the game URL with `?log=1` as the harness already does and check `src/main.ts` for the probe object; log the finding.
**Commit:** `test(harness): add perf scenario reporting draw calls and triangles per room`

### Task 1.3 — Keep a damaged save and tell the player

**Goal:** An unreadable save is copied to a second key before anything overwrites it, and the player is told.
**Why:** Today a damaged save silently becomes a new game and is then overwritten.
**Where:** `src/adapters/storage-local.ts` (search text: `export class LocalStorageAdapter implements StoragePort`), `src/ports/storage-port.ts` (search text: `export interface StoragePort`), `src/gameplay/save-system.ts` (search text: `load(): SaveLoadResult {`), `src/main.ts` (search text: `const loaded = save.load();`, search text: `// --- HUD (M10, ARCH §33)`), new `tests/dom/save-damaged.test.ts`
**Do:**
- [x] Add to `StoragePort` the optional method `preserve?(slot: SaveSlotId): void`.
- [x] Implement it in `LocalStorageAdapter`: copy the raw stored string of the slot to the key `gearwright:damaged:SLOT` (SLOT is `autosave` or `checkpoint`). Swallow storage errors.
- [x] In `LocalStorageAdapter`, when a stored string exists but cannot be parsed into an envelope, call the same copy before returning `null`.
- [x] In `SaveSystem.load()`, when `codec.decode` fails for a candidate, call `this.storage.preserve?.(candidate.slot)`.
- [x] In `src/main.ts`, remember whether any damaged copy exists after loading (check the two `gearwright:damaged:` keys through a new adapter method `hasDamaged(): boolean`), and after the HUD is built show one toast, kind `warn`: `Your saved game could not be read. A copy was kept.`
- [x] When `isAvailable()` is false, show one `warn` toast: `Saving is off in this browser window. Progress is lost when you close it.`
**Test first:** `tests/dom/save-damaged.test.ts` — put `{broken` in `localStorage['gearwright:autosave']`; `new LocalStorageAdapter().read('autosave')` returns `null` and `localStorage['gearwright:damaged:autosave']` equals `{broken`. Second case: a valid envelope leaves no damaged key.
**Verify:** `npx vitest run tests/dom/save-damaged.test.ts tests/logic/save-load.test.ts` → all pass.
**Don't touch:** the save format and `SAVE_SCHEMA_VERSION`.
**If it fails:** If `decode` errors are raised for an empty, never-saved game, make sure the toast depends only on the damaged keys, not on the load result.
**Commit:** `fix(save): keep a copy of an unreadable save and warn the player`

### Task 1.4 — Freeze a 0.1.x save as a test fixture

**Goal:** Every later release proves it can still load a save made by 0.1.x.
**Why:** New rules add fields to the save; old players must not lose progress.
**Where:** `tests/logic/save-load.test.ts` (search text: `BRANCH_DEFINITIONS`), new `tests/fixtures/save-v2-0.1.json`, new `tests/logic/save-fixtures.test.ts`
**Do:**
- [x] Read how `tests/logic/save-load.test.ts` builds a save and encodes it.
- [x] With a temporary test that uses the same setup, complete puzzles `P1` and `P2`, encode the save, and write the string to `tests/fixtures/save-v2-0.1.json`. Delete the temporary test.
- [x] Write `tests/logic/save-fixtures.test.ts`: read the file with `node:fs`, decode it with the same codec, apply it.
**Test first:** `tests/logic/save-fixtures.test.ts` — decode returns `ok: true`; the restored progression lists `P1` and `P2` as completed.
**Verify:** `npx vitest run tests/logic/save-fixtures.test.ts` → passes.
**Don't touch:** the codec. The fixture file is never edited by hand after it is written.
**If it fails:** If the existing tests build saves through a helper that cannot complete puzzles headlessly, set the completed list directly through the progression system's restore method and record that in the Progress Log.
**Commit:** `test(save): pin a 0.1.x save document as a fixture`

### Checkpoint — Phase 1

- [x] Full verification: `npx tsc --noEmit`, `npx vitest run --reporter=dot` (twice), `npm run build`, `node scripts/browser-check.mjs boot --production`, `node scripts/browser-check.mjs perf` → all pass.
- [x] Commit made for every task in this phase.
- [x] Status file updated: foundation closed, next is `PLAN-readability.md`.
- [x] Progress Log entry added with the four performance rows.

A new session may start here.

---

## Plan issues

| # | When | Task | Plan said | Reality (evidence) | Impact | Action taken | Owner decision |
|---|---|---|---|---|---|---|---|
| 1 | 2026-12-23 | 1.2 | Set `window.__gearwrightDev.camera.yaw = 0` | `CameraRig` exposes read-only `get currentYaw()`, no `yaw` setter (`src/gameplay/camera-rig.ts`) | Direct assignment throws in strict mode | Used existing `window.__probe.aimYaw(0)` helper in `scenarioPerf` | fixed already |

---

## Owner inputs

None. Everything here runs without the owner.

---

## Decisions

- *(assumed)* A damaged save is kept as a copy and not repaired: repair would guess at player data.
- *(assumed)* Performance is only reported in this release; the pass or fail gate comes in `PLAN-release.md`.

---

## Progress Log

- **2026-12-23 — Phase 1 closed (`PLAN-foundation.md`):**
  - Task 1.1 (`9abd508`): `testTimeout: 20000` in `logic` project. Full suite run twice: 91/91 files, 1220/1220 passed (33.44s / 30.20s).
  - Task 1.2 (`0dad0c6`): `scenarioPerf` added (using `window.__probe.aimYaw(0)` — see Plan issue #1). Perf results: `hall` 323 drawCalls / 536614 triangles; `gallery` 296 / 523582; `thermal` 394 / 627366; `crucible` 382 / 621564 (`problems: []`).
  - Task 1.3 (`8c81012`): `preserve?` on `StoragePort`, `preserve` + `hasDamaged` on `LocalStorageAdapter`, `SaveSystem.load()` calls `preserve?`, `main.ts` shows warn toasts for unavailable storage and damaged saves. 49/49 save tests pass.
  - Task 1.4: pinned `tests/fixtures/save-v2-0.1.json` (P1 + P2 Complete) and `tests/logic/save-fixtures.test.ts` (1/1 passed).
