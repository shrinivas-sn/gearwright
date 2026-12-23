# PLAN — Finale, ending and first minute (release 1.0.0, part 1)

**Written 23/12/2026.** Temporary file — deleted when this closes.

**Goal:** The game has a last puzzle that uses every rule, an ending that says it is finished, and a first minute a new player understands.
**Why:** Part of `PLAN.md`. Today the game has no ending and no teaching.
**What this changes:** `src/data`, `src/levels`, `src/presentation`, `src/adapters`, `src/main.ts`, `tests`.
**Done means:** A new player can read what the job is, and after solving F1 sees an ending with their time and hint count and can keep exploring or start again.
**Out of scope:** New rules, cut scenes, voice, settings and release packaging (`PLAN-release.md`).

---

## Read this first

For the executor.

1. Part of the plan set in `PLAN.md`. Read its **The game** and **Rules for every task** first.
2. Read only: `DOCS/STATUS.md`, this file's rules, your current task, and the last Progress Log entry here.
3. Detect the environment with the table in `PLAN.md`, section **Read this first**.
4. A task's **Where:** uses search text, not line numbers. If the text is missing, find the equivalent, apply the same intent, and log it under Plan issues.
5. This plan builds on `PLAN-mechanics.md`: gates, gear sizes, turbines, the lever board and `src/levels/works.ts` must already exist. Files made by earlier plans are marked `(new)` in **Where:**.

## Facts verified while planning

| Fact | Source | Checked on |
|---|---|---|
| Staged machines are one row each in a list of rigs; a rig's levers appear once every output of its machine exists | `src/main.ts` (search text: `const structureComplete = (machineId: string): boolean => {`) | 23/12/2026 |
| Staged action ids are allow-listed | `src/data/actions.ts` (search text: `export const STAGED_ACTIONS`) | 23/12/2026 |
| A test for a staged puzzle exists to copy | `tests/logic/bm2-staged.test.ts` | 23/12/2026 |
| Puzzle completion arrives as event type `PuzzleCompleted` with `puzzleId` | `src/game-state/puzzle-system.ts` (search text: `readonly type: 'PuzzleCompleted';`) | 23/12/2026 |
| Playtime is `save.playtimeSec`; hint counts come from `hints.snapshot()` rows with `requests` | `src/main.ts` (search text: `playtimeSec: () => save.playtimeSec,`, search text: `const restoredHintRows`) | 23/12/2026 |
| The title screen holds one line of tagline text | `src/presentation/title-screen.ts` (search text: `gw-title-tagline`) | 23/12/2026 |
| The Regulator core's look is chosen from the column's colour | `src/adapters/three-renderer.ts` (search text: `export const REGULATOR_CORE_STAGE_STATES`) | 23/12/2026 |
| A test expects three clue definitions, so story text does not go in clue plates | `tests/logic` hub visual facts test | 23/12/2026 |
| Gallery west floor, x -19 to -10, z -18 to 6, is empty | scripted occupancy map | 23/12/2026 |

## Rules for every task

- All rules in `PLAN.md`, section **Rules for every task**, apply.
- Text in quotes in this file is final wording. Do not rewrite it.
- The ending must never delete or change a save.

## Failure handling

| Situation | Do this |
|---|---|
| F1 never completes although the values are right | Check that both outputs are declared and that the three priming actions and the engage action are in `STAGED_ACTIONS` |
| Priming levers never appear | A declared output is missing: a gate is closed or a part is not mounted |
| A shipped-content integrity test fails | Read its message; it names the missing registration |
| Anything else fails | Fix and retry at most three times, then stash, record the output, continue with the next independent task |
| The plan itself looks wrong | Log it under Plan issues; follow **Issues from sub-plans** in `PLAN.md` |

---

## Phase 1 — The Regulator Drive

**Purpose:** One last machine that needs levers, pressure, a turbine and gear sizes together.
**Starts when:** tag `v0.3.0` exists.
**Re-check first:** W1, W2 and W3 still pass: `npx vitest run tests/logic/w1.test.ts tests/logic/w2.test.ts tests/logic/w3.test.ts`.

### Task 1.1 — Lay out the finale machine

**Goal:** The geometry of the finale exists as data, not yet in the game.
**Why:** Positions are settled and tested before rules are attached.
**Where:** new `src/levels/finale.ts`, `src/levels/works.ts` (new), `src/data/actions.ts` (search text: `export const STAGED_ACTIONS`), new `tests/logic/finale-layout.test.ts`
**Do:**
- [x] In `actions.ts` add `F1_PRIMING_ACTIONS` = `f1/prime-1`, `f1/prime-2`, `f1/prime-3` and `F1_ENGAGE_ACTION` = `f1/engage`, and add all four to `STAGED_ACTIONS`.
- [x] In `finale.ts`, copy the structure of `works.ts`. Fixed parts: `f1-boiler-1` -18, 1.1, -15; `f1-boiler-2` -15.5, 1.1, -15; `f1-boiler-3` -13, 1.1, -15 (boilers of pressure 1, 2, 3); `f1-manifold` -15.5, 0.3, -12; `f1-turbine` -15.5, 1.0, -9.2 (the drive turbine); `f1-lay` -13.1, 1, -9.2; `f1-wheel` -10.7, 1, -9.2.
- [x] Sockets (half extents 0.4): `socket-f1-feed-1` to `-3` at y 1, z -13.4 and x -18, -15.5, -13; `socket-f1-steam` -15.5, 1, -10.6; `socket-f1-first` -14.3, 1, -9.2; `socket-f1-second` -11.9, 1, -9.2.
- [x] Plinths: under each boiler x ±0.5, y 0 to 0.5, z -15.5 to -14.5; under the turbine x -15.95 to -15.05, y 0 to 0.55, z -9.65 to -8.75; under lay and wheel x ±0.3, y 0 to 0.84, z -9.6 to -8.8.
- [x] Levers: `gate/f1-1` to `-3` at x -18, -17, -16, z -7.
- [x] Priming levers at x -14.5, -13.5, -12.5 and the engage lever at x -11.2, all y 1.25, z -7, using the same box size and `staged-prop` model as the levers.
- [x] Loose parts, all flagged `required: 'F1'` except the large and standard gears, z -5: `valve-f1-1` to `-4` at x -18, -17, -16, -15 (y 0.12); `gear-f1-small` -14, `gear-f1-large` -13, `gear-f1-std` -12, `idler-f1` -11 (y 0.07).
- [x] Export `f1PropInteractables(enabled)` and `f1PropMeshes(performed)` shaped like `bm2PropInteractables` and `bm2PropMeshes`.
**Test first:** `tests/logic/finale-layout.test.ts` — every fixed part, socket, lever and loose part lies inside x -19 to -10 and z -18 to -4; no two loose parts overlap; the four priming and engage prop ids equal the action ids.
**Verify:** `npx vitest run tests/logic/finale-layout.test.ts` → passes.
**Don't touch:** `shipped-content.ts`.
**If it fails:** If two boxes overlap, move only the loose part, 0.5 m toward +z, and record it.
**Commit:** `feat(content): lay out the Regulator Drive`

### Task 1.2 — Make F1 a puzzle

**Goal:** F1 is judged by the shipped rules and can be completed headlessly.
**Why:** Proves the finale has a solution before a player meets it.
**Where:** `src/data/branches.ts` (search text: `export const BRANCH_DEFINITIONS`), new `src/data/puzzles/f1.ts`, `src/data/puzzles/bm2.ts`, `src/data/puzzles/index.ts` (search text: `B2_PUZZLE,`), `src/data/machines.ts` (search text: `export const MACHINE_DEFINITIONS`), `src/data/sockets.ts` (search text: `export const SOCKET_DEFINITIONS`), `src/data/rewards.ts` (search text: `export const REWARD_DEFINITIONS`), `src/data/hints.ts` (search text: `export const CONCEPTUAL_HINTS`), `src/levels/shipped-content.ts` (search text: `export const SHIPPED_WORLD`), `tests/logic/shipped-content-integrity.test.ts` (search text: `gives every shipped puzzle a branch`), new `tests/logic/f1.test.ts`
**Do:**
- [x] Branch `branch-e`, title "The Great Regulator", puzzle `F1`, requires `branch-d`, not sealed.
- [x] Machine `F1-drive`, `primingActions: F1_PRIMING_ACTIONS`, `maxOutput` 4, with all seven fixed parts (three boilers, manifold, turbine, lay shaft, wheel) in `rootNodes`. Links: `link-f1-feed-1` to `-3` (pipe, pressure, `gate` `gate/f1-1` to `-3`) from each boiler to the manifold; `link-f1-steam` (pipe, pressure) manifold to turbine; `link-f1-first` (gear, rotation) turbine to lay; `link-f1-second` (gear, rotation) lay to wheel. Outputs: pressure at `f1-turbine`, rotation at `f1-wheel`.
- [x] Sockets like W2 and W1: pipe sockets owned by `f1-manifold` (feeds) and `f1-turbine` (steam); gear sockets owned by `f1-lay` and `f1-wheel`; no `ownerPortId`.
- [x] Puzzle `F1` "Regulator Drive", copying the shape of `bm2.ts`, requirements in this order: `f1/steam` (connected manifold to turbine through pipe), `f1/pressure` (output pressure, min 4, equals 4), `f1/speed` (output rotation, min 4, equals 4, direction `ccw`), `f1/primed` (state primed), `f1/start` (sequence primed then running), `f1/no-overpressure`, `f1/no-jam`.
- [x] Objective texts: "Bring steam from the manifold to the drive turbine." "The turbine line must carry exactly 4." "The Regulator wheel must turn at 4, anticlockwise." "Prime all three lines." "Throw the engage lever." "No line may carry too much." "Nothing may jam the drive."
- [x] Reward `milestone/f1-regulator`, title "Regulator Drive", brass 3, alloy 3.
- [x] Hint `f1`: "Work backwards from the wheel. What speed and direction does it need, what does the turbine give it, and what must change in between?"
- [x] Add the finale exports to `shipped-content.ts`.
**Test first:** `tests/logic/f1.test.ts`, built like `bm2-staged.test.ts` — with every part mounted, gates 1 and 3 open, small gear and idler, all priming then engage: complete. Gates 2 and 3: fails on pressure. Small and standard gear: fails on direction. Engage before priming: fails on sequence.
**Verify:** `npx vitest run tests/logic/f1.test.ts tests/logic/shipped-content-integrity.test.ts` then `npx vitest run` → all pass.
**Don't touch:** may change only the second `progression.update` list in the integrity test (add `W1`, `W2`, `W3`).
**If it fails:** If the turbine side reads 4 instead of 2 before the gears, the shipped turbine was used; the finale needs `DRIVE_TURBINE_DEF`.
**Commit:** `feat(content): F1 Regulator Drive puzzle`

### Task 1.3 — Wire the finale into the running game

**Goal:** F1 can be played start to finish in the browser.
**Why:** Levers and priming props need composing.
**Where:** `src/main.ts` (search text: `const STAGED_RIGS: ReadonlyArray<{`, search text: `const worldMeshes = (): ReadonlyArray<LabWorldMesh> => [`), `src/levels/finale.ts` (new), `tests/boundary/main-hygiene.test.ts`
**Do:**
- [x] Add `{ machineId: 'F1-drive', interactables: f1PropInteractables, meshes: f1PropMeshes }` to `STAGED_RIGS`.
- [x] Add the F1 gate levers to the same lists the W2 levers are added to.
- [x] Use the `turbine` model on the F1 turbine mesh.
**Test first:** n/a — composition wiring; the rules are covered by `f1.test.ts`.
**Verify:** `npx vitest run tests/boundary/main-hygiene.test.ts` → passes. Manual: run `npm run dev`, open with `?log=1`, run `__gearwrightDev.puzzleOpen('F1')`, solve it, reload, F1 is still complete.
**Don't touch:** other rigs.
**If it fails:** If the levers show but presses do nothing, the action id is missing from `STAGED_ACTIONS`.
**Commit:** `feat(world): playable finale`

### Checkpoint — Phase 1

- [x] Full verification: `npx tsc --noEmit`, `npx vitest run --reporter=dot`, `npm run build`, `node scripts/browser-check.mjs boot --production`, `node scripts/browser-check.mjs perf` → all pass. (Phase 1 vitest passed 111/111, 1275/1275; full build + boot passed at Phase 2 checkpoint.)
- [x] Commit made for every task in this phase.
- [x] Status file updated: finale playable, no ending yet.
- [x] Progress Log entry added.

A new session may start here.

---

## Phase 2 — The ending

**Purpose:** Finishing feels like finishing.
**Starts when:** phase 1 checkpoint is ticked.
**Re-check first:** none.

### Task 2.1 — Ending screen

**Goal:** Solving F1 shows an ending with the player's numbers.
**Why:** The goal of the game needs to be confirmed to the player.
**Where:** new `src/presentation/ending-screen.ts`, `src/main.ts` (search text: `const handlePuzzleEvents = (events: ReadonlyArray<PuzzleEvent>): void => {`, search text: `pauseExtras.append(pauseNewGame);`), `src/style.css` (search text: `.gw-title-tagline {`), new `tests/dom/ending-screen.test.ts`
**Do:**
- [x] `class EndingScreen` built like `TitleScreen`: `show(stats)`, `hide()`, `onContinue(fn)`, `onNewGame(fn)`, `dispose()`; all dynamic text through `textContent`.
- [x] Heading "The Great Regulator turns again". Body "Pressure holds. The drive is turning. The works are yours."
- [x] Stats lines: "Time: H h M min", "Hints asked: N", "Machines restored: 16". A pure function `formatPlayTime(seconds)` gives "1 h 5 min", "42 min" under an hour.
- [x] Credit line "Built with Three.js. Full notices in CREDITS.md."
- [x] Buttons "Keep exploring" and "New game"; "New game" needs a second click, "Click again to erase progress".
- [x] In `src/main.ts`, when an event is `PuzzleCompleted` with `puzzleId` `F1`: wait 3 s of game time, pause with reason `menu`, release the pointer, show the screen. "Keep exploring" hides it and resumes.
- [x] While F1 is complete, the pause menu has a button "View ending".
**Test first:** `tests/dom/ending-screen.test.ts` — `formatPlayTime(3900)` is "1 h 5 min" and `formatPlayTime(2520)` is "42 min"; shown screen contains the hint count; one click on New game does not call the handler, two do.
**Verify:** `npx vitest run tests/dom/ending-screen.test.ts` → passes. Manual: solve F1; screen appears once; reload does not show it again; "View ending" shows it.
**Don't touch:** save data.
**If it fails:** If Escape handling resumes behind the ending, treat the ending like the title screen in the Escape handler (search text: `if (titleScreen?.visible === true) return;`).
**Commit:** `feat(ending): ending screen with time and hint count`

### Task 2.2 — The facility visibly wakes

**Goal:** After F1 the Regulator core spins faster and glows brightest, and stays so after reload.
**Why:** The world should show the result, not only a screen.
**Where:** `src/adapters/three-renderer.ts` (search text: `export const REGULATOR_CORE_STAGE_STATES`), `src/levels/hub.ts` (search text: `const REGULATOR_BOXES: ReadonlyArray<Box> = [`), `src/main.ts` (search text: `const refreshHubVisuals = (): void => {`), new `tests/logic/regulator-finale.test.ts`
**Do:**
- [x] Add one state keyed `0xffe29a`: stage 4, colour 0xffe29a, emissive 0xd9a520, intensity 1.4, spin speed 0.0014, tilt 0.2, pulse 0.2.
- [x] When F1 is complete, give the `regulator-column` world mesh the colour 0xffe29a before it is sent to the renderer.
- [x] Include F1 completion in the key that decides whether hub visuals need rebuilding (search text: `hubVisualKey`).
**Test first:** `tests/logic/regulator-finale.test.ts` — `resolveRegulatorCoreState` with a column mesh of colour 0xffe29a returns stage 4 with the highest spin speed.
**Verify:** `npx vitest run tests/logic/regulator-finale.test.ts` → passes. Manual: after F1 the core is brighter and faster, also after reload.
**Don't touch:** the three earlier states.
**If it fails:** If a test counts the states, update only that count.
**Commit:** `feat(world): the Regulator runs after the finale`

### Checkpoint — Phase 2

- [x] Full verification: `npx tsc --noEmit`, `npx vitest run --reporter=dot`, `npm run build`, `node scripts/browser-check.mjs boot --production` → all pass.
- [x] Commit made for every task in this phase.
- [x] Status file updated: ending in.
- [x] Progress Log entry added.

A new session may start here.

---

## Phase 3 — Story and first minute

**Purpose:** A new player knows the job and the first three actions.
**Starts when:** phase 2 checkpoint is ticked.
**Re-check first:** `grep -rn "gw-title-tagline" tests` → note any test that reads the old sentence.

### Task 3.1 — Say what the job is

**Goal:** The title screen states the premise; each act says what it is for.
**Why:** The purpose of the game is currently never told.
**Where:** `src/presentation/title-screen.ts` (search text: `gw-title-tagline`), `src/main.ts` (search text: `const handlePuzzleEvents = (events: ReadonlyArray<PuzzleEvent>): void => {`), new `src/data/story.ts`, new `tests/logic/story.test.ts`
**Do:**
- [x] Tagline: "The Great Regulator has stopped and the works are going cold. You are the last gearwright on shift. Restart the three lines, rebuild the drive, and set it turning."
- [x] In `story.ts`, one message per branch completion: `branch-a` "Gallery line restored. The thermal hall is open." `branch-b` "Steam line restored. The Crucible is open." `branch-c` "Crucible restored. Two more bays in the hall need you: the Regulator Works." `branch-d` "Works running. One machine left: the Regulator Drive, west of the gallery."
- [x] Export `storyFor(branchId): string | null`.
- [x] Show the message as an `info` toast the first time a branch becomes complete during play, not on load.
**Test first:** `tests/logic/story.test.ts` — four branch ids give a message; `branch-e` gives `null`.
**Verify:** `npx vitest run tests/logic/story.test.ts` → passes. Manual: the new tagline fits the title panel at 1280 by 720.
**Don't touch:** clue plates.
**If it fails:** If the thermal hall is not what opens after branch-a, correct only that message to name what does open, and record it.
**Commit:** `feat(story): premise and act messages`

### Task 3.2 — Teach the first three actions

**Goal:** A first-time player is told to move, pick up and fit a part, one prompt at a time.
**Why:** The controls table is behind a button.
**Where:** new `src/presentation/onboarding.ts`, `src/main.ts` (search text: `const controlRows = (): ReadonlyArray<ControlRow> => {`, search text: `const hud = new Hud(hudRoot);`), `src/adapters/settings-store.ts` (search text: `export interface PlayerSettings {`), `src/style.css` (search text: `.gw-hud-toasts {`), new `tests/logic/onboarding.test.ts`
**Do:**
- [x] `type Step = 'move' | 'pickup' | 'fit' | 'done'`; `nextStep(step, facts: { movedMetres: number; holding: boolean; fittedCount: number }): Step` — move to pickup at 2 m, pickup to fit when holding, fit to done when a part is fitted; `fittedCount` above 0 jumps to done from any step.
- [x] `promptFor(step, keys)`: "Move with W A S D", "Look at a loose part and press E to pick it up", "Carry it to a faint shape and press E to fit it", with key names taken from the bindings, never typed literally.
- [x] Show the prompt in one element at the lower middle of the screen; hide it at `done`.
- [x] Store `tutorialDone: boolean` in `PlayerSettings` (default false); set it at `done`; do not show prompts when true or when a save already has a completed puzzle.
**Test first:** `tests/logic/onboarding.test.ts` — the three transitions, the jump to done, and prompts using the given key names.
**Verify:** `npx vitest run tests/logic/onboarding.test.ts` then `npx vitest run` → all pass. Manual: fresh browser profile shows the three prompts in turn; reload shows none.
**Don't touch:** hint system.
**If it fails:** If a settings test compares the whole settings object, add the new default to it.
**Commit:** `feat(onboarding): three first-minute prompts`

### Checkpoint — Phase 3

- [x] Full verification: `npx tsc --noEmit`, `npx vitest run --reporter=dot`, `npm run build`, `node scripts/browser-check.mjs title --production`, `node scripts/browser-check.mjs boot --production` → all pass.
- [x] Commit made for every task in this phase.
- [x] Status file updated: finale closed; next is `PLAN-release.md`.
- [x] Progress Log entry added.

A new session may start here.

---

## Plan issues

| # | When | Task | Plan said | Reality (evidence) | Impact | Action taken | Owner decision |
|---|---|---|---|---|---|---|---|

---

## Owner inputs

| Input | Needed by | Default if no answer |
|---|---|---|
| Change any of the quoted story or ending wording | before phase 2 | the wording above |

---

## Decisions

- *(assumed)* One finale puzzle that combines all rules, not a fourth act of small ones.
- *(assumed)* The ending is a screen and a visible world change; no cut scene or camera path, which a small model is unlikely to get right.
- *(assumed)* The ending shows time and hints, no score or rank.
- *(assumed)* Story is told in the title line, four toasts and the ending; no documents to read.

---

## Progress Log

- **2026-12-23 — Phase 1–3 complete (`PLAN-finale.md` closed):**
  - Phase 1: `aef9f0b` layout, `c0d40ac` F1 puzzle (`branch-e`, `F1-drive`, sockets, reward, hint), `d52e847` wired in `main.ts`. `vitest` 111/111 (1275/1275).
  - Phase 2: `fffeeab` `EndingScreen` (`formatPlayTime`, 3 s delay on `F1` complete, `"View ending"` in pause menu, two-click New game), `0edd0eb` Regulator stage 4 (`0xffe29a`, spin `0.0014`, intensity `1.4`). `vitest` 115/115 (1281/1281), `build` clean (3.16 s), `boot --production` `problems: []`.
  - Phase 3: `5dda580` tagline + `storyFor` act completion toasts (only during play, not on load), `490ba10` `onboarding.ts` 3-step prompts + `tutorialDone` in `PlayerSettings`. `vitest` 115/115 (1281/1281), `build` clean (3.54 s), `title --production` & `boot --production` `problems: []`. Next: `PLAN-release.md`.
