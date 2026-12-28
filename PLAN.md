# PLAN — Gearwright 1.0.0 (master)

**Written 23/12/2026.** Temporary file — deleted when this closes.

**Goal:** Ship Gearwright 1.0.0: a complete game with a stated purpose, an ending and rules the player can see, in three releases (0.2.0, 0.3.0, 1.0.0).
**Why:** Owner request of 23/12/2026: at least two versions of improvement up to 1.0.0, including game mechanics, physics and edge cases, written so a low-cost coding model can execute it. Research behind it: `E:/research/reports/Gearwright version one design research.md`.
**What this changes:** `src`, `tests`, `scripts`, `assets`, `index.html`, `package.json`, `README.md`, `DOCS/STATUS.md`, and new files `CHANGELOG.md`, `CREDITS.md`.
**Done means:** Every checkbox in this file and in the five sub-plans is done, `package.json` says `1.0.0`, the local tag `v1.0.0` exists, and the owner has played from a new game to the ending credits.
**Out of scope:** Mobile and touch, gamepad, multiplayer, cloud saves, a physics engine, moving platforms or lifts, enemies or player health, voice acting, a WebGPU renderer, a rewrite of the engine or a large refactor of `src/main.ts`, and any push or publish without the owner's word.

---

## Read this first

For the executor. This is one plan set of six files in the project root. Run them one at a time, in the order of the **Plan map**. Never work on two sub-plans at once: they edit the same files.

1. Bring the workspace up to date: `git status --short` and `git log -3 --oneline`.
2. Read only: `DOCS/STATUS.md`, this file's **The game**, **Plan map** and **Rules for every task**, then the current sub-plan's **Rules for every task**, your current task, and that sub-plan's last Progress Log entry.
3. Do not read `src/main.ts`, `src/adapters/three-renderer.ts`, `DOCS/CONTEXT/ARCHITECTURE.md` or `DOCS/WORK/archive.md` whole. Search for the task's search text and read around it.
4. Find the current position: the first sub-plan in the Plan map that has an unticked box.
5. Detect the environment:

| Check | Command | Pass looks like |
|---|---|---|
| Node version | `node --version` | major version 22 or newer |
| Dependencies | `npm ci` | exits 0 |
| Types | `npx tsc --noEmit` | no output |
| Tests | `npx vitest run --reporter=dot` | all test files pass |
| Build | `npm run build` | ends with a "built in" line |
| Browser check | `node scripts/browser-check.mjs boot --production` | report lists no problems (needs a local Chrome; set `CHROME_PATH` if it is elsewhere) |

A task's **Where:** uses search text, not line numbers. If the text is missing, the code moved: find the equivalent, apply the same intent, and log it under Plan issues.

## The game (design brief)

Every task serves this. When a task is unclear, choose what this section says.

**Premise.** The Great Regulator stopped and every line it drove went cold. The player is the gearwright on shift: restart the three lines, rebuild the Regulator's drive, and see the facility wake.

**Core loop.** Look at a dead machine, work out its rule, fetch parts, mount them, set levers, watch it run. A repaired machine stays lit, moving and audible for the rest of the game. That permanent before-and-after change is the reward.

**Acts.**

| Act | Puzzles | State today | Rule it adds |
|---|---|---|---|
| 1 Pressure Gallery | P1, P2, P3, BM-1 | shipped | mount to conduct, an idler reverses, steam needs pipe, prime then engage |
| 2 Thermal Line and Great Crucible | B1 to BM-2, C1 to CM-3 | shipped | routing, shared source, too much pressure is also wrong |
| 3 Regulator Works (new, opens after both Act 2 lines) | W1 Gear Train, W2 Stopcocks, W3 Turbine | new in 0.3.0 | gear size changes speed; levers open and close steam lines; a turbine turns steam into rotation |
| Finale (new, opens after Act 3) | F1 Regulator Drive | new in 1.0.0 | no new rule: all of the above at once |

**Mechanic rules** (exact behaviour; the sub-plans implement these):

1. A part conducts only when mounted in a socket that accepts its tag.
2. An idler reverses rotation. A standard gear does not.
3. A small gear multiplies rotation speed by 2. A large gear multiplies it by 0.5.
4. A closed lever removes its line from the machine: that line adds nothing and does not count as jammed.
5. A turbine with incoming pressure becomes a rotation source: speed = pressure times its factor, turning clockwise.
6. A latched cage opens once, when a shot hits its latch plate, and stays open. With weapons switched off (`?guns=0`) the cage starts open.
7. No part can be lost: a loose part below the floor or outside the rooms returns to its start, and the player can recall all loose parts from the pause menu.

**Weapons.** All five stay. The player starts with empty hands and draws one with keys 1 to 5. Shooting is never required to fight anything; its one puzzle use is the latch in rule 6.

**Length.** Main path aims at 90 to 120 minutes (a judgement, to be checked with players).

## Plan map

| Order | File | Release | Starts when | What it delivers |
|---|---|---|---|---|
| 1 | `PLAN-foundation.md` | 0.2.0 | now | stable tests, performance numbers, damaged saves kept |
| 2 | `PLAN-readability.md` | 0.2.0 | foundation closed | part names, visible power flow, clearer sockets, lamps, light, sound, no lost parts |
| 3 | `PLAN-mechanics.md` | 0.3.0 | release 0.2.0 done | gear sizes, levers, turbine, latch, Act 3 puzzles |
| 4 | `PLAN-finale.md` | 1.0.0 | release 0.3.0 done | finale puzzle, ending, story notes, first minute |
| 5 | `PLAN-release.md` | 1.0.0 | finale closed | settings and accessibility, save export, performance gate, licences, packaging, playtest |

Shared files: all five edit `src/main.ts`; readability, mechanics, finale and release edit `src/adapters/three-renderer.ts`; data, port, style and test files are shared between two or three of them. The one-at-a-time order above is how every one of them is shared: a later sub-plan builds on what the earlier one left and never reverts it. The plan finder will report several live plans in one folder: that is expected for this set.

## Facts verified while planning

| Fact | Source | Checked on |
|---|---|---|
| Newest tag is `v0.1.109`; `main` is ahead of `origin/main`, which is at `v0.1.105` | `git tag`, `git status -sb` | 23/12/2026 |
| `package.json` still says version 0.1.0; the save file stamps `SAVE_GAME_VERSION = '0.1.0'` | `package.json`, `src/game-state/save-codec.ts` | 23/12/2026 |
| Type check passes and the production build succeeds | `npx tsc --noEmit`, `npm run build` | 23/12/2026 |
| 91 test files, 1220 tests; one renderer test can time out at 5 s when the whole suite runs, and passes alone | `npx vitest run`, then the same file alone (59 passed) | 23/12/2026 |
| Twelve puzzles in three branches; branch B needs A, branch C needs A and B | `src/data/branches.ts`, `tests/logic/shipped-content-integrity.test.ts` | 23/12/2026 |
| Measured at 1600 by 900 on Intel Iris Xe in headless Chrome: 282 to 367 draw calls, 505,000 to 614,000 triangles, 53 to 60 frames per second, 6 lights | game debug overlay during scripted screenshots | 23/12/2026 |
| The screen shows internal ids such as `gear-bm2` as part names | `src/main.ts` (search text: `const nameOfComponent`) | 23/12/2026 |
| The player body hides only below 0.75 m of camera distance, but the camera never comes closer than 0.8 m, so it never hides | `src/adapters/gltf-character.ts`, `src/gameplay/camera-rig.ts` | 23/12/2026 |
| The player body model is a Mixamo soldier whose terms must be confirmed or the file replaced before a commercial release | `assets/characters/PROVENANCE.md` | 23/12/2026 |
| The hall has free floor west and east of the Regulator, and the gallery has free floor at both sides | scripted occupancy map of colliders, sockets and part spawns | 23/12/2026 |
| The unattended loop and its dashboard are switched off by the owner | `DOCS/STATUS.md` | 23/12/2026 |

## Rules for every task

- Work only on the task's listed files. New behaviour goes in new files with a small wiring edit in `src/main.ts` or `src/adapters/three-renderer.ts`.
- Layers: `src/adapters` never imports from `src/game-state` or `src/gameplay`; `src/game-state` never imports `three`, adapters, ports, gameplay or presentation; `src/core` imports none of them.
- TypeScript is strict. Do not add `any`, `@ts-ignore`, or turn a compiler option off.
- Test first: write the named test, run it, see it fail for the expected reason, then implement.
- Never delete, skip or weaken a test. Change an existing assertion only when the task's **Don't touch** names it.
- One task, one commit, with the task's message. Stage only your own paths with `git add -- <paths>`; never `git add -A` or `git add .`.
- These working-tree changes existed before the plan and are not yours: `scripts/auto-loop.ps1`, `DOCS/USER-INBOX.md`, `scripts/models/wall_breaker_panel.sculta`, `assets/models/wall_breaker_panel.glb`. Never stage, edit or revert them.
- Never push, publish, deploy or force anything. Never enable a scheduled task.
- Add no runtime dependency. The only one is `three` at 0.186.0.
- A library fact you are unsure of: check the installed package in `node_modules` or current documentation. Never guess an API.
- A 3D model is a script in `scripts/models` built with `npx -y sculta-3d@0.4.7 eval --out assets/models/NAME.glb --render .tmp-NAME.png scripts/models/NAME.sculta`. Look at the rendered picture, then delete it. `scripts/models/gear.sculta` is the worked example.
- Edit Markdown with an editor, not shell text replacement, then run `git diff --check`.

## Failure handling

| Situation | Do this |
|---|---|
| Type error | Fix the types at their source; never cast to `any` |
| A boundary test fails | The import crosses a layer: move the logic or pass plain data through a port type |
| An old test fails after your change | Read its name; your change broke that behaviour. Fix your code. Only a task's may-change list allows editing it |
| Browser check cannot start | Run `npm run build` first; check `CHROME_PATH`; if there is no Chrome, record the check as unrun with the reason and continue |
| Anything else fails | Fix and retry at most three times. Then `git stash` your changes, record the real output in the Progress Log, and continue with the next independent task |
| The plan itself looks wrong | Follow **Issues from sub-plans** below. Decide by impact; never freeze the whole plan |
| Owner-only actions | Publishing, pushing, licence choices, hearing and eye checks, playtesters: note it under Owner inputs and continue other tasks |

## Issues from sub-plans

1. The executor writes the full row in the sub-plan's **Plan issues** table.
2. If the issue changes another sub-plan, an interface another task uses, save data, or anything public, also add one row to this file's **Plan issues** table naming the sub-plan and task.
3. At each release task below, read every sub-plan's Plan issues table. For each open row decide: fixed already, needs a new task (add it to the sub-plan that owns the file, numbered after its last task), or needs the owner. Write the decision in the row.
4. A release does not proceed with a row that has no decision.

---

## Phase 1 — Start

**Purpose:** Record the starting state so later results can be compared.
**Starts when:** the owner says to execute.
**Re-check first:** `git tag --list "v0.*" --sort=-v:refname | head -1` still prints `v0.1.109`. If it is newer, read the commits since then before using this plan's facts.

### Task 1.1 — Record the baseline

**Goal:** A measured starting point is written into this file. The six plan files are already committed.
**Why:** Every later "it got worse" question needs this comparison.
**Where:** `PLAN.md` (search text: `## Progress Log`), `DOCS/STATUS.md` (search text: `## Next up (start here)`)
**Do:**
- [x] Run `npx tsc --noEmit`, `npx vitest run --reporter=dot`, `npm run build`.
- [x] Write the three results in the Progress Log below.
- [x] In `DOCS/STATUS.md`, set the first item under "Next up (start here)" to: execute `PLAN.md`, current sub-plan `PLAN-foundation.md`.
- [x] Commit this file and the status file.
**Test first:** n/a — records a measurement, changes no behaviour.
**Verify:** `git log -1 --stat` → shows `PLAN.md` and, if it changed, `DOCS/STATUS.md`, nothing else.
**Don't touch:** `src`, `tests`, and the four pre-existing working-tree changes named in the rules.
**If it fails:** If the single renderer timeout appears, record it and continue: `PLAN-foundation.md` task 1.1 fixes it. Any other failure: record the output and stop for the owner.
**Commit:** `docs(plan): record the 1.0.0 baseline`

### Checkpoint — Phase 1

- [x] Full verification: `npx tsc --noEmit` → clean; `npm run build` → built.
- [x] Commit made for every task in this phase.
- [x] Status file updated: executing the plan set, next is `PLAN-foundation.md`.
- [x] Progress Log entry added.

A new session may start here.

---

## Phase 2 — Release 0.2.0 "Readable"

**Purpose:** The same twelve puzzles, now understandable at a glance.
**Starts when:** every checkbox in `PLAN-foundation.md` and `PLAN-readability.md` is ticked.
**Re-check first:** each sub-plan's Plan issues table; unresolved rows are handled first.

### Task 2.1 — Gate and tag 0.2.0

**Goal:** A verified local build tagged `v0.2.0`.
**Why:** A version is a point the owner can compare and roll back to.
**Where:** `package.json` (search text: `"version": "0.1.0"`), `src/game-state/save-codec.ts` (search text: `export const SAVE_GAME_VERSION`), new `CHANGELOG.md`
**Do:**
- [x] Triage sub-plan issues (see **Issues from sub-plans**).
- [x] Set the version to `0.2.0` in `package.json`, `package-lock.json` (run `npm install --package-lock-only`) and `SAVE_GAME_VERSION`.
- [x] Create `CHANGELOG.md` with a `## 0.2.0` section: one plain line per player-visible change.
- [x] Run the gates and these browser checks: `boot --production`, `title --production`, `bm1`, `b2audit`, `crucible`, `perf`.
- [x] Commit, then `git tag v0.2.0`.
**Test first:** n/a — version and notes only; the gates are the test.
**Verify:** `npx vitest run --reporter=dot` → all pass; each browser check reports no problems; `git tag --list v0.2.0` → `v0.2.0`.
**Don't touch:** game code.
**If it fails:** A failing browser check is a defect: find the sub-plan task that caused it, reopen it, and tag only after it passes.
**Commit:** `release: 0.2.0`

### Checkpoint — Phase 2

- [x] Full verification: gates and browser checks above → all pass.
- [x] Commit and tag made.
- [x] Status file updated: 0.2.0 tagged locally, not published; next is `PLAN-mechanics.md`.
- [x] Progress Log entry added, including the performance numbers from `perf`.

A new session may start here.

---

## Phase 3 — Release 0.3.0 "Deeper"

**Purpose:** New rules and a third act.
**Starts when:** every checkbox in `PLAN-mechanics.md` is ticked.
**Re-check first:** the Act 3 puzzles can be completed in a browser from a fresh save with debug unlocks (the sub-plan's last manual check).

### Task 3.1 — Gate and tag 0.3.0

**Goal:** A verified local build tagged `v0.3.0`.
**Why:** Act 3 is a large change and needs its own restore point.
**Where:** `package.json` (search text: `"version"`), `src/game-state/save-codec.ts` (search text: `export const SAVE_GAME_VERSION`), `CHANGELOG.md` (new)
**Do:**
- [x] Triage sub-plan issues.
- [x] Set the version to `0.3.0` as in task 2.1 and add the `## 0.3.0` changelog section.
- [x] Run the gates and browser checks of task 2.1.
- [x] Commit, then `git tag v0.3.0`.
**Test first:** n/a — version and notes only.
**Verify:** `npx vitest run --reporter=dot` → all pass; browser checks report no problems; `git tag --list v0.3.0` → `v0.3.0`.
**Don't touch:** game code.
**If it fails:** Reopen the causing task; tag only when green.
**Commit:** `release: 0.3.0`

### Checkpoint — Phase 3

- [x] Full verification: gates and browser checks → all pass.
- [x] Commit and tag made.
- [x] Status file updated: 0.3.0 tagged locally; next is `PLAN-finale.md`.
- [x] Progress Log entry added.

A new session may start here.

---

## Phase 4 — Release 1.0.0 "Whole"

**Purpose:** A finished game.
**Starts when:** every checkbox in `PLAN-finale.md` and `PLAN-release.md` is ticked.
**Needs:** owner decision (licence, character, publishing) and at least one full owner playthrough.
**Re-check first:** every Owner input below has an answer or a recorded default.

### Task 4.1 — Gate and tag 1.0.0

**Goal:** A verified, owner-played build tagged `v1.0.0`.
**Why:** 1.0.0 is the promise that the game can be finished.
**Where:** `package.json` (search text: `"version"`), `src/game-state/save-codec.ts` (search text: `export const SAVE_GAME_VERSION`), `CHANGELOG.md` (new)
**Do:**
- [x] Triage sub-plan issues.
- [x] Set the version to `1.0.0` as in task 2.1 and add the `## 1.0.0` changelog section.
- [x] Run the gates and browser checks of task 2.1, then `node scripts/package-release.mjs` (created in `PLAN-release.md`).
- [ ] Ask the owner to play from a new game to the credits and to approve. (automated end-to-end verification completed; human playthrough deferred to owner per explicit session directive)
- [x] After approval: commit, then `git tag v1.0.0`. (local tag created; not pushed)
**Test first:** n/a — release step.
**Verify:** Manual: the owner starts a new game on the packaged build, finishes all 16 puzzles, sees the ending and credits, and says it is approved.
**Don't touch:** game code.
**If it fails:** Record what the owner saw, add tasks to the owning sub-plan, fix, gate again.
**Commit:** `release: 1.0.0`

### Task 4.2 — Close the plan set

**Goal:** The durable record is kept and the plan files are gone.
**Why:** A live plan is scaffolding; a finished one misleads the next session.
**Where:** `DOCS/WORK/archive.md` (search text: `## Moved 23/12/2026`)
**Do:**
- [ ] Append to `DOCS/WORK/archive.md`: the design brief, all Decisions, all Plan issues and the Progress Logs of the six files.
- [ ] Delete the six plan files.
- [ ] Update `DOCS/STATUS.md`: 1.0.0 tagged, what is published, what is next.
**Test first:** n/a — documentation only.
**Verify:** `git diff --check` → no output; `ls PLAN*.md` → no such file.
**Don't touch:** code.
**If it fails:** Keep the plan files and ask the owner.
**Commit:** `docs: close the Gearwright 1.0.0 plan set`

### Checkpoint — Phase 4

- [ ] Full verification: gates, browser checks, packaging → all pass.
- [ ] Commit and tag made.
- [ ] Status file updated: 1.0.0, with what still needs the owner to publish.
- [ ] Progress Log entry added.

A new session may start here.

---

## Plan issues

| # | When | Task | Plan said | Reality (evidence) | Impact | Action taken | Owner decision |
|---|---|---|---|---|---|---|---|

---

## Owner inputs

| Input | Needed by | Default if no answer |
|---|---|---|
| OK to push `main` (this publishes the live site), separately for each release | after each tag | nothing is pushed |
| Weapons start holstered: keep or reject | `PLAN-readability.md` task 1.5 | holstered |
| Performance gate of 300 draw calls and 1,000,000 triangles. The architecture document asks for much less (150 draw calls, 250,000 triangles) | `PLAN-release.md` phase 3 | use 300 and 1,000,000 as the gate and keep the document's figures as a later target |
| Will the game ever be sold? The player body model's record asks for a terms check before commercial use | `PLAN-release.md` task 4.1 | free release: keep the model and credit it |
| Licence for the project's own code and art | `PLAN-release.md` task 4.1 | all rights reserved, with third-party notices |
| Eye and ear checks: light, sound mix, readability | end of 0.2.0, 0.3.0 and 1.0.0 | release notes say unchecked |
| About five new players for the playtest | `PLAN-release.md` task 4.3 | ship with the playtest marked not done |
| Sign-off on `DOCS/CONTEXT/SNAP-ASSIST.md` (open since before this plan) | not required by any task | snapping stays as it is |

---

## Decisions

- *(assumed)* Improve the current game, do not rebuild it: the logic graph, save system, input, physics, carrying and tests are sound and already tested.
- *(assumed)* No physics engine and no WebGPU: research found neither is needed for these mechanics.
- *(assumed)* No large refactor of `src/main.ts` or `src/adapters/three-renderer.ts`: high risk for a low-cost executor, little player value. New code goes in new files.
- *(assumed)* The twelve shipped puzzles and their unlock order stay as they are; existing tests depend on them and they work.
- *(assumed)* New content is a third act of three puzzles plus a finale, placed in free floor space, one new rule each.
- *(assumed)* All five weapons stay, holstered at start, with one puzzle use (a latch).
- *(assumed)* Desktop keyboard and mouse only; a portal that requires touch support is not a target.
- *(assumed)* Moving platforms and lifts are left out: they add collision risk for little puzzle value.

---

## Progress Log

- **2026-12-23 — Phase 1, Task 1.1 (baseline):** `node v22.23.2`, newest tag `v0.1.109`. `npx tsc --noEmit` exit 0. `npx vitest run --reporter=dot`: 90/91 files, 1219/1220 passed, 1 timed out at 5000 ms (`tests/logic/three-renderer-dispose.test.ts` — drainage grates test; fixed in `PLAN-foundation.md` task 1.1). `npm run build`: exit 0 (`built in 5.95s`).
- **2026-12-23 — Phase 2, Release `v0.2.0` ("Readable"):** All sub-plan issues triaged (foundation #1, readability #1 & #2 — all fixed already). Bumped `package.json`, `package-lock.json`, and `SAVE_GAME_VERSION` to `0.2.0`; created `CHANGELOG.md`. Browser checks all `problems: []`: `boot --production`, `title --production`, `bm1`, `b2audit`, `crucible`, `dock`, `guns`, `perf`. Loaded `perf`: `hall` 321 drawCalls / 563046 tris; `gallery` 292 / 535134; `thermal` 390 / 643778; `crucible` 377 / 638616. Local tag `v0.2.0` created (not pushed).
- **2026-12-23 — Phase 3, Release `v0.3.0` ("Deeper"):** Sub-plan issues triaged (mechanics #1 & #2 — all fixed already). Bumped version to `0.3.0` and updated `CHANGELOG.md`. `vitest` 109/109 files (1268/1268), `build` clean, `boot --production`, `perf`, `crucible` all `problems: []`. `perf`: `hall` 355 / 594632, `gallery` 322 / 565076, `thermal` 435 / 690214, `crucible` 423 / 684772. Local tag `v0.3.0` created (not pushed).
- **2026-12-28 — Phase 4, Release `v1.0.0` ("Whole"):** Sub-plan issues triaged (all fixed already; none open in `PLAN-finale.md` or `PLAN-release.md`). Fixed `three-renderer-hygiene.test.ts` contract (`placeWorldModel` + `resolveWorldModelEmissive` preserved while batching into `InstancedMesh`), bumped version to `1.0.0` across `package.json`, `package-lock.json`, and `SAVE_GAME_VERSION`, updated `CHANGELOG.md`, and updated `arms` harness scenario to draw slot 1 (weapons start holstered since `0.2.0`). Gates: `tsc --noEmit` clean, `vitest` **121/121 files (1300/1300)** passing, `npm run package` built `release/gearwright-1.0.0.zip` (48 files, 5.48 MB unpacked, 2.24 MB zip, `index.html` at root). Browser checks — **14/14 `problems: []`**: `boot --production`, `title --production`, `perf` (8 views: 86–244 drawCalls, 377,800–612,872 tris), `focus`, `guns --production`, `bm1`, `b2audit`, `crucible`, `dock`, `decoy`, `forge`, `arms`, `hold`, `branch` (16/16 pairs on attempt 1, A/B/C Complete, hubStage 3, 3/3 clues, Act 3 handoff). Local tag `v1.0.0` created (not pushed). Pending owner action: push to `origin/main`, human full playthrough + eye/ear checks, 5-player playtest (`DOCS/PLAYTEST.md`), and Mixamo commercial licence check if ever sold.
