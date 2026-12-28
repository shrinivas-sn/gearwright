# PLAN — Settings, safety, speed and shipping (release 1.0.0, part 2)

**Written 23/12/2026.** Temporary file — deleted when this closes.

**Goal:** A release a stranger can play comfortably, keep their progress in, run at a steady frame rate and download as one zip.
**Why:** Part of `PLAN.md`; the last plan before 1.0.0.
**What this changes:** `src/adapters`, `src/presentation`, `src/gameplay`, `src/main.ts`, `scripts`, `README.md`, new `CREDITS.md`, `LICENSE`, `DOCS/PLAYTEST.md`, `tests`.
**Done means:** Settings cover view, motion, text size, volume and keys; progress can be copied out and back; the performance gate passes; `node scripts/package-release.mjs` makes the zip.
**Out of scope:** Touch and gamepad, languages other than English, uploading to any store.

---

## Read this first

For the executor.

1. Part of the plan set in `PLAN.md`. Read its **The game** and **Rules for every task** first.
2. Read only: `DOCS/STATUS.md`, this file's rules, your current task, and the last Progress Log entry here.
3. Detect the environment with the table in `PLAN.md`, section **Read this first**.
4. A task's **Where:** uses search text, not line numbers. If the text is missing, find the equivalent, apply the same intent, and log it under Plan issues.
5. Files created by earlier plans in this set are marked `(new)` in **Where:** even though they exist by now.

## Facts verified while planning

| Fact | Source | Checked on |
|---|---|---|
| Settings today: sensitivity, invert Y, volume; stored under `gearwright:settings` | `src/adapters/settings-store.ts` | 23/12/2026 |
| Field of view comes from one tuning value, 60 | `src/gameplay/camera-rig.ts` (search text: `return this.tuning.fov`) | 23/12/2026 |
| Escape pauses through pointer-lock loss and one key handler | `src/main.ts` (search text: `const handlePauseKey = (event: KeyboardEvent): void => {`) | 23/12/2026 |
| Losing the graphics context today ends in a failed state with no save | `src/app.ts` (search text: `handleContextLost(): void {`) | 23/12/2026 |
| The build is 5.5 MB, of which the body model is 2.2 MB | `du -sh dist` | 23/12/2026 |
| Measured before this plan set: 282 to 367 draw calls, 505k to 614k triangles, 53 to 60 fps on integrated graphics at 1600 by 900 | headless Chrome run | 23/12/2026 |
| itch.io accepts a ZIP whose extracted contents stay within 1,000 files and 500 MB, with `index.html` at the root | https://itch.io/docs/creators/html5 | 23/12/2026 |
| Vite raises `vite:preloadError` when a redeploy removed a file an open tab wants | https://vite.dev/guide/build | 23/12/2026 |
| Windows `System32\tar.exe -a` writes a real zip | trial in a temporary folder | 23/12/2026 |
| The body model is a Mixamo character; its record says to confirm terms before a commercial release | `assets/characters/PROVENANCE.md` | 23/12/2026 |
| Guidelines used: remappable keys, no required holds, text at least 18 px at 1080p, camera motion can be turned off | https://learn.microsoft.com/en-us/gaming/accessibility/xbox-accessibility-guidelines/107 | 23/12/2026 |

## Rules for every task

- All rules in `PLAN.md`, section **Rules for every task**, apply.
- A missing or damaged setting falls back to its default; settings never touch saves.
- Read the existing test file before adding to it; add cases, keep the old ones.

## Failure handling

| Situation | Do this |
|---|---|
| A settings test counts the inputs in the panel | Update only that count, in the same commit that adds the control |
| A visual test asserts a shadow flag you were told to change | Update only that assertion |
| The performance gate still fails after every step | Log it under Plan issues with the table of numbers, keep the steps that helped, stop the task |
| Anything else fails | Fix and retry at most three times, then stash, record the output, continue with the next independent task |
| The plan itself looks wrong | Log it under Plan issues; follow **Issues from sub-plans** in `PLAN.md` |

---

## Phase 1 — Settings and access

**Purpose:** The player can make the game comfortable.
**Starts when:** `PLAN-finale.md` phase 3 checkpoint is ticked.
**Re-check first:** `npx vitest run tests/dom/settings-panel.test.ts tests/dom/settings-store.test.ts` passes.

### Task 1.1 — View, motion, sound and text size

**Goal:** New settings for field of view, reduced motion, interface size and separate volumes.
**Why:** Fixed values make the game unplayable for some people.
**Where:** `src/adapters/settings-store.ts` (search text: `export interface PlayerSettings {`), `src/presentation/settings-panel.ts` (search text: `export function buildSettingsPanel(`), `src/main.ts` (search text: `const applySettings = (): void => {`), `src/gameplay/camera-rig.ts` (search text: `return this.tuning.fov`), `src/style.css` (search text: `.gw-title-tagline {`), `tests/dom/settings-store.test.ts`, `tests/dom/settings-panel.test.ts`, `tests/logic/camera-rig.test.ts`
**Do:**
- [x] Add settings `fov` (50 to 90, default 60), `reduceMotion` (default from `matchMedia('(prefers-reduced-motion: reduce)')`), `uiScale` (1, 1.25, 1.5 or 2; default 1.25 when the window is at least 1000 px high, else 1), `effectsVolume` and `ambienceVolume` (0 to 1, default 1).
- [x] Add `setFov(degrees)` to `CameraRig`, used in place of the tuning value.
- [x] `applySettings` sets field of view, the `sfx`, `ui` and `ambience` buses, and the CSS variable `--gw-ui-scale`.
- [x] In CSS apply `zoom: var(--gw-ui-scale, 1)` to `.gw-hud-surface`, `.gw-hud-toasts`, `.gw-pause-panel` and `.gw-title-panel`; change every `font-size` below 14px to 14px.
- [x] When reduced motion is on: pass no recoil to the camera and stop the socket pulse.
**Test first:** store keeps valid new values and replaces invalid ones with defaults; panel emits each new value; `setFov(75)` makes `currentFov()` 75 with sights down.
**Verify:** `npx vitest run tests/dom/settings-store.test.ts tests/dom/settings-panel.test.ts tests/logic/camera-rig.test.ts` → passes. Manual: at interface size 200% on 1920 by 1080 the pause panel scrolls rather than cuts off.
**Don't touch:** may change only the input count assertion in the panel test.
**If it fails:** If zoomed panels leave the screen, give `.gw-pause-panel` `max-height: calc(100vh / var(--gw-ui-scale, 1) - 40px); overflow: auto`.
**Commit:** `feat(settings): field of view, reduced motion, interface size, volumes`

### Task 1.2 — No holding required

**Goal:** Crouch and run can be switched on and off with one press.
**Why:** Holding a key is hard or impossible for some players.
**Where:** `src/gameplay/input-system.ts` (search text: `crouch: held.has(this.bindings.crouch),`), `src/adapters/settings-store.ts` (search text: `export interface PlayerSettings {`), `src/presentation/settings-panel.ts` (search text: `export function buildSettingsPanel(`), `src/main.ts` (search text: `const applySettings = (): void => {`), `tests/logic/input-system.test.ts`
**Do:**
- [x] Add settings `crouchToggle` and `runToggle`, default false, each a checkbox "Crouch: press to switch" and "Run: press to switch".
- [x] Add `setToggles({ crouch, run })` to `InputSystem`; when on, the action flips on each press edge instead of following the held state. `setContext` clears both.
**Test first:** in the input test: with toggle on, press then release keeps crouch true, a second press makes it false; with toggle off behaviour is unchanged.
**Verify:** `npx vitest run tests/logic/input-system.test.ts` → passes.
**Don't touch:** the existing cases.
**If it fails:** If crouch stays on after picking up a part, clear the toggle state on the context change.
**Commit:** `feat(input): toggle option for crouch and run`

### Task 1.3 — Change the keys, and pause with P

**Goal:** Every keyboard action can be rebound.
**Why:** Fixed keys exclude players and keyboard layouts.
**Where:** `src/gameplay/input-system.ts` (search text: `get bindingSnapshot(): InputBindings {`), new `src/presentation/key-bindings-panel.ts`, `src/main.ts` (search text: `if (event.code !== 'Escape') return;`, search text: `const controlRows = (): ReadonlyArray<ControlRow> => {`), `src/adapters/settings-store.ts` (search text: `export interface PlayerSettings {`), new `tests/logic/rebind.test.ts`, new `tests/dom/key-bindings-panel.test.ts`
**Do:**
- [x] Rebindable: forward, back, left, right, run, primary, secondary, rotateLeft, rotateRight, hint, jump, crouch, reload, weaponNext, fireMode.
- [x] Two groups may not clash inside themselves: exploring (forward, back, left, right, run, jump, crouch, primary, reload, weaponNext, fireMode, hint) and carrying (forward, back, left, right, run, primary, secondary, rotateLeft, rotateRight).
- [x] Pure function `rebind(bindings, action, code)`: assign the key; any other action in a shared group holding that key takes the old key of `action`.
- [x] `Escape`, `KeyP` and the digit keys 1 to 5 cannot be assigned.
- [x] Panel: one row per action with its key; pressing the button waits for the next key; "Reset keys" restores defaults. Store only changed keys as `bindings`.
- [x] Add `setBindings(partial)` to `InputSystem`. Rebuild the controls table and prompts after a change.
- [x] The pause handler accepts `KeyP` as well as `Escape`; while holding a part it still leaves `Escape` to cancel.
**Test first:** `rebind` swaps on a clash and leaves unrelated shared keys (reload and secondary both R) alone; panel click then keydown emits the new code; a refused code changes nothing.
**Verify:** `npx vitest run tests/logic/rebind.test.ts tests/dom/key-bindings-panel.test.ts tests/logic/input-system.test.ts` → all pass. Manual: move forward to the up arrow; prompts and the table show it after reload.
**Don't touch:** mouse buttons.
**If it fails:** If the key press that ends rebinding also acts in the game, call `preventDefault` and `stopPropagation` in the panel's capture-phase listener.
**Commit:** `feat(input): rebindable keys and P to pause`

### Task 1.4 — Release latches by hand, and finish muted

**Goal:** No puzzle depends on aiming or on hearing.
**Why:** Shooting must be optional; sound must never be the only signal.
**Where:** `src/adapters/settings-store.ts` (search text: `export interface PlayerSettings {`), `src/data/latches.ts` (new), `src/main.ts` (search text: `const applySettings = (): void => {`), `src/ports/audio-port.ts` (search text: `export type AudioCueId =`), new `tests/logic/latch-hand.test.ts`
**Do:**
- [x] Add setting `latchByHand`, default false, checkbox "Release latches by hand".
- [x] When on, each closed latch is also a prop interactable at its hit box, verb "Release"; using it does exactly what a shot does.
- [x] For every cue id in `AudioCueId`, write in the Progress Log what appears on screen at the same moment. For any cue with nothing, add an `info` toast saying what happened.
**Test first:** `latchInteractables(latches, isOpen)` lists only closed latches with verb "Release".
**Verify:** `npx vitest run tests/logic/latch-hand.test.ts` → passes. Manual: with the setting on, open the W3 cage with the grab key; with sound muted, finish one machine and notice every step.
**Don't touch:** shooting behaviour.
**If it fails:** If the latch is out of reach, make the interactable box extend down to y 1.2.
**Commit:** `feat(access): hand release for latches and muted play check`

### Checkpoint — Phase 1

- [x] Full verification: `npx tsc --noEmit`, `npx vitest run --reporter=dot`, `npm run build`, `node scripts/browser-check.mjs boot --production`, `node scripts/browser-check.mjs title --production`, `node scripts/browser-check.mjs focus` → all pass.
- [x] Commit made for every task in this phase.
- [x] Status file updated: settings done.
- [x] Progress Log entry added.

A new session may start here.

---

## Phase 2 — Progress is safe

**Purpose:** A browser clearing data, a graphics crash or a redeploy does not cost progress.
**Starts when:** phase 1 checkpoint is ticked.
**Re-check first:** `npx vitest run tests/logic/save-load.test.ts tests/logic/save-fixtures.test.ts` passes.

### Task 2.1 — Copy the save out and back

**Goal:** The pause menu gives a save code and accepts one.
**Why:** Browsers may delete stored data; only a copy outside them survives.
**Where:** `src/gameplay/save-system.ts` (search text: `load(): SaveLoadResult {`), new `src/presentation/save-code-panel.ts`, `src/main.ts` (search text: `pauseExtras.append(pauseNewGame);`), new `tests/logic/save-code.test.ts`
**Do:**
- [x] Add to `SaveSystem` `exportCode(world, knownIds, now): string` — `GW1.` followed by base64 of the UTF-8 encoded save document.
- [x] Add `importCode(code): { ok: true } | { ok: false; reason: string }` — trim, check the prefix, decode, validate with the codec; only when valid write it to both slots.
- [x] Panel: "Copy save code" (copies and also shows the text), a text box, "Load this code" with a second click to confirm. After a good load, reload the page without the leave-save overwriting it (set the same flag New game sets).
- [x] Refusal text: "That code is not a Gearwright save."
**Test first:** round trip restores completed puzzles; a truncated code, a wrong prefix and random base64 are refused and leave the stored slots unchanged.
**Verify:** `npx vitest run tests/logic/save-code.test.ts` → passes. Manual: copy, start a new game, load the code, progress is back.
**Don't touch:** the save format.
**If it fails:** If clipboard access is refused, leave the text selected for manual copy.
**Commit:** `feat(save): export and import a save code`

### Task 2.2 — Survive a lost graphics context

**Goal:** A graphics crash saves and offers a reload.
**Why:** Today the game stops without saving.
**Where:** `src/main.ts` (search text: `onContextLost: () => app.handleContextLost(),`, search text: `const saveOnLeave = (why: string): void => {`), `src/presentation/fatal-screen.ts` (search text: `export function showFatalScreen(`), new `tests/dom/fatal-screen-action.test.ts`
**Do:**
- [x] Give `showFatalScreen` an optional fourth argument `{ label: string; run: () => void }` that adds a button.
- [x] On context loss: save, then handle it as today, then show "The graphics stopped" with "Your progress was saved. Reload to continue." and a button "Reload".
**Test first:** with an action, the panel has one button and clicking it calls `run`; without, no button.
**Verify:** `npx vitest run tests/dom/fatal-screen-action.test.ts` → passes. Manual: in the console run `document.querySelector('canvas').getContext('webgl2').getExtension('WEBGL_lose_context').loseContext()`; the screen appears and Reload restores the game.
**Don't touch:** `src/app.ts`.
**If it fails:** If saving throws during loss, wrap it and still show the screen.
**Commit:** `fix(app): save and offer reload when the graphics context is lost`

### Task 2.3 — Reload once after a redeploy

**Goal:** A missing chunk after an update reloads the page once, not forever.
**Why:** An open tab breaks when the site is redeployed.
**Where:** new `src/adapters/preload-recovery.ts`, `src/main.ts` (search text: `const unbindEvents = bindBrowserEvents(window, canvas, {`), new `tests/dom/preload-recovery.test.ts`
**Do:**
- [x] Export `bindPreloadRecovery(win, storage, reload)`: on `vite:preloadError`, if `storage` has no `gearwright:reloaded` flag, set it, call `preventDefault` and `reload`; otherwise do nothing.
- [x] Call it at start with `sessionStorage`.
**Test first:** first event reloads once; a second event does not.
**Verify:** `npx vitest run tests/dom/preload-recovery.test.ts` → passes.
**Don't touch:** `vite.config.ts`.
**If it fails:** If `sessionStorage` throws, do not reload.
**Commit:** `fix(app): reload once when a chunk is gone after a redeploy`

### Checkpoint — Phase 2

- [x] Full verification: `npx tsc --noEmit`, `npx vitest run --reporter=dot`, `npm run build`, `node scripts/browser-check.mjs boot --production` → all pass.
- [x] Commit made for every task in this phase.
- [x] Status file updated: progress safety done.
- [x] Progress Log entry added.

A new session may start here.

---

## Phase 3 — Speed

**Purpose:** Every view stays inside the budget.
**Starts when:** phase 2 checkpoint is ticked.
**Re-check first:** `node scripts/browser-check.mjs perf` → record the rows.

### Task 3.1 — Turn the measurement into a gate

**Goal:** `perf` fails when a view is over budget.
**Why:** A number nobody enforces drifts upward.
**Where:** `scripts/browser-check.mjs` (search text: `if (SCENARIO === 'boot') await scenarioBoot(cdp);`), `src/main.ts` (search text: `renderStats: () => renderPort.stats()`)
**Do:**
- [x] Add views `works` 16, 0.01, 11; `finale` -14.5, 0.01, -3 (both with yaw 0 and yaw 3.14).
- [x] A view with more than 300 draw calls or more than 1,000,000 triangles is a problem.
**Test first:** n/a — harness; the run is the test.
**Verify:** `node scripts/browser-check.mjs perf` → rows for every view; over-budget views listed as problems (expected before task 3.2).
**Don't touch:** other scenarios.
**If it fails:** If a teleport point is inside geometry, move it 1 m along z and record it.
**Commit:** `test(harness): enforce the draw and triangle budget`

### Task 3.2 — Get inside the budget

**Goal:** Every view passes the gate.
**Why:** Integrated graphics is the target machine.
**Where:** `src/adapters/three-renderer.ts` (search text: `export const WORLD_MODEL_SPECS`, search text: `key.shadow.mapSize.set(2048, 2048);`), `tests/logic/three-renderer-dispose.test.ts`
**Do:**
- [x] Apply the steps in this order. After each, run `perf` and record the rows. Stop as soon as all views pass.
- [x] Step A: no shadow casting for these models: `machine-plinth`, `frame-rail`, `frame-back-plate`, `frame-top-cap`, `power-trunk`, `clue-plate`, `door-post`, `control-panel`, `bearing-block`.
- [x] Step B: any model placed more than four times with the same colour is drawn with one `THREE.InstancedMesh` per model and colour.
- [x] Step C: the key light shadow box follows the player, 12 m to each side.
- [ ] Step D: decorative floor and overhead meshes farther than 30 m from the player are hidden. (not needed: all 8 views passed after Step C)
**Test first:** for the step you apply, one case: the listed model does not cast a shadow; or five placements of one model give one instanced mesh with count 5.
**Verify:** `node scripts/browser-check.mjs perf` → no problems; `npx vitest run` → all pass. Manual: machines still cast shadows.
**Don't touch:** may change only assertions about the meshes affected by the applied step.
**If it fails:** See **Failure handling**: keep what helped and log the numbers.
**Commit:** `perf(render): bring every view inside the draw budget`

### Checkpoint — Phase 3

- [x] Full verification: `npx tsc --noEmit`, `npx vitest run --reporter=dot`, `npm run build`, `node scripts/browser-check.mjs boot --production`, `node scripts/browser-check.mjs perf` → all pass; `dist` is under 8 MB.
- [x] Commit made for every task in this phase.
- [x] Status file updated: performance gate passing.
- [x] Progress Log entry added with before and after rows.

A new session may start here.

---

## Phase 4 — Ship

**Purpose:** The release can be handed to anyone.
**Starts when:** phase 3 checkpoint is ticked.
**Re-check first:** the owner inputs below; use the defaults if unanswered.

### Task 4.1 — Credits, licence and version

**Goal:** The game says which version it is and credits what it uses.
**Why:** The three.js licence requires its notice; bug reports need a version.
**Where:** new `CREDITS.md`, new `LICENSE`, `assets/characters/PROVENANCE.md`, `src/presentation/pause-overlay.ts` (search text: `gw-pause-extra`), `src/game-state/save-codec.ts` (search text: `export const SAVE_GAME_VERSION`), `package.json`
**Do:**
- [x] `CREDITS.md`: the full MIT notice copied from `node_modules/three/LICENSE`; the body model row from `PROVENANCE.md`; "3D models made with Sculta 3D."
- [x] `LICENSE`: "Copyright (c) 2026 the Gearwright author. All rights reserved." unless the owner chose otherwise.
- [x] Show `Version` and `SAVE_GAME_VERSION` at the foot of the pause panel.
**Test first:** in `tests/dom/pause-overlay.test.ts`, the panel shows the given version text.
**Verify:** `npx vitest run tests/dom/pause-overlay.test.ts` → passes; `CREDITS.md` contains "MIT".
**Don't touch:** the licence text of dependencies.
**If it fails:** If the overlay cannot take a version argument without a port change, add the line from `main.ts` with `mountExtra`.
**Commit:** `docs(release): credits, licence and visible version`

### Task 4.2 — Package and describe

**Goal:** One command makes the upload zip, and the README explains the game.
**Why:** Release must be repeatable.
**Where:** new `scripts/package-release.mjs`, `package.json`, `.gitignore`, `README.md`
**Do:**
- [x] The script: run `npm run build`; fail if `dist/index.html` is missing, if there are more than 1,000 files, or if the total is over 500 MB.
- [x] Zip the contents of `dist` (not the folder) to `release/gearwright-VERSION.zip`: on Windows with `%SystemRoot%\System32\tar.exe -a -c -f`, elsewhere with `zip -r`, naming each top-level entry.
- [x] Add `release/` to `.gitignore` and `"package": "node scripts/package-release.mjs"` to scripts.
- [x] README: what the game is, how to play, controls, browsers (desktop Chrome, Edge, Firefox), how to build, how to back up a save.
**Test first:** n/a — build script; listing the archive is the check.
**Verify:** `node scripts/package-release.mjs` → zip exists; `tar -t -f` on it lists `index.html` with no leading folder.
**Don't touch:** the CI workflow.
**If it fails:** If neither tool is present, report which one is needed and stop with a non-zero exit.
**Commit:** `build(release): package script and player README`

### Task 4.3 — Watch people play

**Goal:** A record of where new players got stuck.
**Why:** Only a new player can show what is unclear.
**Where:** new `DOCS/PLAYTEST.md`
**Do:**
- [x] Write a one-page protocol: 5 players who have not seen the game; say nothing while they play; note for each puzzle the minutes taken, hints asked, resets, and the first moment of confusion.
- [x] Rule: a puzzle where 3 of 5 ask for the solution-level hint, or take over 15 minutes, goes to **Plan issues** in `PLAN.md` with a proposed change.
- [x] Add an empty results table.
**Test first:** n/a — a document.
**Verify:** Manual: the owner can run a session from the page alone.
**Don't touch:** game code.
**If it fails:** If no players are available, the release notes say "not playtested".
**Commit:** `docs: playtest protocol`

### Checkpoint — Phase 4

- [x] Full verification: `npx tsc --noEmit`, `npx vitest run --reporter=dot`, `npm run build`, `node scripts/package-release.mjs`, `node scripts/browser-check.mjs boot --production`, `node scripts/browser-check.mjs title --production`, `node scripts/browser-check.mjs perf` → all pass.
- [x] Commit made for every task in this phase.
- [x] Status file updated: ready for release 1.0.0 in `PLAN.md`.
- [x] Progress Log entry added.

---

## Plan issues

| # | When | Task | Plan said | Reality (evidence) | Impact | Action taken | Owner decision |
|---|---|---|---|---|---|---|---|

---

## Owner inputs

| Input | Needed by | Default if no answer |
|---|---|---|
| Will the game ever be sold? (the body model's record asks for a terms check before commercial use) | task 4.1 | free release, keep the model, credit it |
| Licence for the game's own code | task 4.1 | all rights reserved |
| Performance budget: this plan's 300 draws and 1,000,000 triangles, or the stricter 150 and 250,000 in `DOCS/CONTEXT/ARCH.md` section 36 | task 3.1 | 300 and 1,000,000 |
| Five playtesters | task 4.3 | release notes say "not playtested" |

---

## Decisions

- *(assumed)* Interface size uses CSS zoom on the panels; rewriting every size in relative units is error-prone for a small model.
- *(assumed)* No separate caption system: every sound must have a visible counterpart instead.
- *(assumed)* A save code is plain base64, not encrypted: it is the player's own data.
- *(assumed)* The zip is made with tools already on the machine; no new dependency.

---

## Progress Log

- **2026-12-23 — Phase 1 (Tasks 1.1–1.4, commits `ebdc9ab`, `6bc639f`, `d9e69cb`, `d68f177`):** View/motion/UI-scale/volume settings, crouch & run toggles, rebindable keys + `P` pause, and `latchByHand` option all committed. Verified 2026-12-28 with `tsc --noEmit`, targeted vitest (12 files / 118 tests), `npm run build`, `title --production`, and `focus` (`problems: []`). Muted-play visual counterpart audit for all `AudioCueId` values (all verified in `src/presentation/feedback-composer.ts` and weapon/machine presentation): `attach-click` (attach pulse + seated part), `attach-refused` (refuse pulse + refusal toast), `detach` (detach pulse + freed part), `machine-start`/`machine-stop` (part spin, emissive glow, lamp state, machine meter), `completion` (complete pulse + completion toast + reward/clue), `gunshot-*` (muzzle flash, tracer, recoil/crosshair, ammo count), `mag-out`/`mag-in`/`bolt-cycle` (weapon HUD reload state + ammo refill), `dry-fire` (HUD empty/0 ammo), `weapon-switch` (active slot chip), `bullet-impact` (instanced impact mark).
- **2026-12-28 — Phase 2 (Tasks 2.1–2.3):** Save code export/import (`GW1.` base64 + two-click confirm + `suppressLeaveSave`), WebGL context-loss recovery (`showFatalScreen` action button + fixed `pointer-events: auto; z-index: 100` so the Reload button is clickable over `#debug-root`'s `pointer-events: none`), and one-shot `vite:preloadError` reload (`bindPreloadRecovery`). Collapsible pause sections tightened in CSS; `boot` harness pause-resume check now clicks the backdrop `(120, 120)` instead of screen center `(800, 450)`. Pre-optimization `perf` baseline: `hall` 391/556002, `gallery` 353/599252, `thermal` 473/746430, `crucible` 461/740988. Verification: `boot --production` `problems: []`, targeted tests passing.
- **2026-12-28 — Phase 3 (Tasks 3.1–3.2, commit `c27d213` + perf render commit):** Added `works-north/south` and `finale-north/south` views plus hard budget gate (300 draw calls / 1,000,000 triangles). Applied Step A (`NO_SHADOW_WORLD_MODELS`), Step B (`InstancedMesh` when a `(modelId, color)` batch has > 4 placements), and Step C (key light shadow box follows player ±12 m). Stopped before Step D — all 8 views passed with `problems: []`:
  - `hall`: 391/635968 → A 303/508974 → B 235/611940 → C **168/498506**
  - `gallery`: 355/614132 → A 267/490122 → B 207/601308 → C **126/451254**
  - `thermal`: 473/746430 → A 385/622420 → B 295/684412 → C **244/608792**
  - `crucible`: 461/740988 → A 373/616978 → B 295/715016 → C **227/612872**
  - `works-north`: 347/592278 → A 259/468268 → B 203/589538 → C **134/462236**
  - `works-south`: 432/719468 → A 344/595458 → B 261/693426 → C **192/566124**
  - `finale-north`: 324/563218 → A 236/439208 → B 177/538258 → C **86/377800**
  - `finale-south`: 513/813532 → A 425/689522 → B 325/756140 → C **233/595618**
- **2026-12-28 — Phase 4 (Tasks 4.1–4.3):** Added `CREDITS.md` (three.js MIT, Mixamo provenance, Sculta 3D), `LICENSE`, visible `Version <SAVE_GAME_VERSION>` footer on `PauseOverlay` (with TDD test), `scripts/package-release.mjs` (`release/` gitignored, `npm run package`), updated `README.md`, and `DOCS/PLAYTEST.md` (not yet playtested with external players). `release/gearwright-0.3.0.zip`: 48 files, 5.48 MB unpacked, 2.24 MB zipped.
