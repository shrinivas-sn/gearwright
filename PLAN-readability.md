# PLAN — Readability and feel (release 0.2.0, part 2)

**Written 23/12/2026.** Temporary file — deleted when this closes.

**Goal:** A player can see what every machine is doing, what to do next, and can never get stuck for lack of a part.
**Why:** Part of `PLAN.md`. Today rooms are dark, sockets look like debug boxes, part names are internal ids and nothing shows power moving.
**What this changes:** `src/presentation`, `src/adapters`, `src/gameplay`, `src/data`, `src/levels`, `src/main.ts`, `src/style.css`, `tests`.
**Done means:** In a browser, on a fresh save: parts have plain names, mounting a gear shows motion travelling to the output, the finished machine keeps a lamp lit, and a part thrown out of the world comes back.
**Out of scope:** New puzzles or rules, menus and settings, new 3D models.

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
| `nameOfComponent` returns the instance id | `src/main.ts` (search text: `const nameOfComponent`) | 23/12/2026 |
| The HUD objective is the focused puzzle, else the first one in progress, so it can name another room | `src/main.ts` (search text: `const activePuzzle = focusedPuzzle ?? inProgressPuzzle;`) | 23/12/2026 |
| Both body adapters hide the body below 0.75 m; the camera's minimum distance is 0.8 m | `src/adapters/gltf-character.ts`, `src/gameplay/camera-rig.ts` | 23/12/2026 |
| Gears already spin when their machine runs | `src/presentation/feedback-composer.ts` (search text: `spinAngles`) | 23/12/2026 |
| Socket markers are wireframe boxes | `src/adapters/three-renderer.ts` (search text: `private markerVisual`) | 23/12/2026 |
| Level meshes without a model are merged by surface and colour | `src/adapters/three-renderer.ts` (search text: `const key =`) | 23/12/2026 |
| Audio buses `music` and `ambience` exist and play nothing | `src/adapters/web-audio-bus.ts` (search text: `const AUDIO_BUS_LEVELS`) | 23/12/2026 |
| `restorePose` refuses while anything is held | `src/gameplay/manipulation-system.ts` (search text: `restorePose(instanceId: string, pose: Pose): boolean {`) | 23/12/2026 |
| Outer walls span x -21 to 25 and z -21 to 34 | `src/levels/game-room.ts`, `src/levels/branch-c.ts` | 23/12/2026 |

## Rules for every task

- All rules in `PLAN.md`, section **Rules for every task**, apply.
- Presentation only unless a task says otherwise: no change to what solves a puzzle.
- Every visual signal must also differ by shape, text or motion, never colour alone.

## Failure handling

| Situation | Do this |
|---|---|
| A boundary test fails on an import | Move the logic to `src/presentation` or `src/gameplay` and pass plain data through the port |
| A test double of the renderer fails to type check | Make the new port method optional |
| Anything else fails | Fix and retry at most three times, then stash, record the output, continue with the next independent task |
| The plan itself looks wrong | Log it under Plan issues; follow **Issues from sub-plans** in `PLAN.md` |

---

## Phase 1 — Fix what confuses the player

**Purpose:** Names, camera, objective, screen layout, empty hands.
**Starts when:** `PLAN-foundation.md` checkpoint is ticked.
**Re-check first:** none.

### Task 1.1 — Give every part a plain name

**Goal:** The HUD says "Gear", not `gear-bm2`.
**Why:** Internal ids are unreadable.
**Where:** `src/game-state/component-model.ts` (search text: `export interface ComponentDefinition {`), `src/data/components.ts` (search text: `export const COMPONENT_DEFINITIONS`), `src/main.ts` (search text: `const nameOfComponent = (instanceId: string): string | null =>`), new `tests/logic/component-titles.test.ts`
**Do:**
- [x] Add `readonly title?: string | undefined;` to `ComponentDefinition`.
- [x] Give every definition listed in `COMPONENT_DEFINITIONS` a title in plain English. These are fixed: `def/gear` "Gear", `def/idler-gear` "Idler gear", `def/valve` "Pipe valve", `def/shut-off-valve` "Shut-off valve", `def/blanking-plate` "Blanking plate", `def/shaft` "Drive shaft", `def/driven-shaft` "Output shaft", `def/boiler` "Boiler", `def/outlet` "Pressure outlet", `def/manifold` "Manifold".
- [x] Make `nameOfComponent` return the definition title first, then the id.
**Test first:** `tests/logic/component-titles.test.ts` — every entry of `COMPONENT_DEFINITIONS` has a non-empty title; `def/gear` and `def/idler-gear` titles differ.
**Verify:** `npx vitest run tests/logic/component-titles.test.ts` → passes.
**Don't touch:** ids, tags, ports.
**If it fails:** If a HUD test expected an id as the name, that test builds its own view model and should be unaffected; if it does read ids from the shipped data, log it and stop this task.
**Commit:** `feat(hud): show plain part names`

### Task 1.2 — Hide the body when the camera is on top of it

**Goal:** Against a wall the character no longer fills the screen.
**Why:** The hide threshold is below the camera's closest distance, so it never triggers.
**Where:** `src/adapters/gltf-character.ts` (search text: `const HIDE_BELOW_CAMERA_DISTANCE = 0.75;`), `src/adapters/character-rig.ts` (search text: `const HIDE_BELOW_CAMERA_DISTANCE = 0.75;`), `tests/dom/character-rig.test.ts` (search text: `cameraDistance: 0.5`)
**Do:**
- [x] Set both constants to `1.1`.
**Test first:** in `tests/dom/character-rig.test.ts`, next to the case that uses 0.5, add: camera distance 0.8 leaves the body not visible. The existing case at 1.2 stays visible.
**Verify:** `npx vitest run tests/dom/character-rig.test.ts` → passes. Manual: walk backwards into a wall; the character disappears instead of covering the view.
**Don't touch:** camera tuning.
**If it fails:** If a test asserts visibility at a distance between 0.75 and 1.1, log it and use 0.95 instead.
**Commit:** `fix(camera): hide the body when the camera arm is fully pulled in`

### Task 1.3 — The objective follows the player

**Goal:** With nothing under the reticle, the HUD names the nearest unfinished puzzle.
**Why:** Today it keeps naming the first puzzle even in another room.
**Where:** new `src/presentation/objective-picker.ts`, `src/main.ts` (search text: `const activePuzzle = focusedPuzzle ?? inProgressPuzzle;`, search text: `const machineOfSocket = new Map<string, string>();`), new `tests/logic/objective-picker.test.ts`
**Do:**
- [x] Export `pickObjective<T>(focused: T | null, player: { x: number; z: number }, candidates: ReadonlyArray<{ puzzle: T; state: string; x: number; z: number }>): T | null`.
- [x] Rules: a focused puzzle wins; else the candidate with state `InProgress` with the smallest squared horizontal distance; a tie keeps the earlier entry; none gives `null`.
- [x] In `src/main.ts`, once at boot, compute for each puzzle the mean x and z of the sockets belonging to its activation machine.
- [x] Replace the line above with a call to `pickObjective`, using `player.snapshot().position`.
**Test first:** `tests/logic/objective-picker.test.ts` — focused wins; nearest in-progress wins; `Complete` and `Locked` are skipped; empty list gives `null`.
**Verify:** `npx vitest run tests/logic/objective-picker.test.ts` → passes. Manual: walk from the gallery to the hall; the objective title changes to the nearer puzzle.
**Don't touch:** which puzzle the hint and scanner keys use.
**If it fails:** If hint tests read the same variable, keep the old variable for hints and use the new one for the HUD only.
**Commit:** `feat(hud): show the nearest open puzzle as the objective`

### Task 1.4 — Stop the screen panels overlapping

**Goal:** No two HUD panels cover each other at 1600 by 900.
**Why:** The empty-hand chip sits on the intro text and warnings cover the weapon panel.
**Where:** `src/presentation/hud.ts` (search text: `const carrying = view.heldName !== null;`, search text: `this.weaponSurface = requireChild(this.host, '.gw-hud-weapon');`), `src/style.css` (search text: `.gw-hud-toasts {`), `tests/dom/hud.test.ts` (search text: `Held is never hidden`)
**Do:**
- [x] Keep a reference to the `.gw-hud-manipulation` element like the weapon surface.
- [x] In `renderManipulation`, add the class `gw-hud-hidden` to it when `heldName` is `null` and `socketState` is `none`; remove it otherwise.
- [x] In `.gw-hud-toasts`, change `top: 16px` to `top: 170px`.
**Test first:** in `tests/dom/hud.test.ts`: rendering with empty hands and socket state `none` leaves `.gw-hud-manipulation` with class `gw-hud-hidden`; carrying removes it.
**Verify:** `npx vitest run tests/dom/hud.test.ts` → passes. Manual: at 1600 by 900 the intro text, part strip, warnings and weapon panel do not overlap.
**Don't touch:** may change only the comment and expectation about the held label being visible; the text `Empty-handed` stays in the element.
**If it fails:** If warnings still overlap the weapon panel on a short window, set the toast `top` from the weapon panel's measured height and record it.
**Commit:** `fix(hud): hide the empty-hand strip and move toasts below the weapon panel`

### Task 1.5 — Start with empty hands

**Goal:** No weapon is visible until the player draws one; pressing its key again puts it away.
**Why:** The game is about machines; a raised rifle from the first frame says otherwise.
**Where:** `src/gameplay/weapon-system.ts` (search text: `selectSlot(index: number): boolean {`, search text: `step(dt: number, input: WeaponStepInput): WeaponStepResult {`), `src/main.ts` (search text: `const weapons = GUNS_ENABLED ? new WeaponSystem(`, search text: `const weaponReadModel = (): HudWeaponView | null => {`, search text: `weaponEffects.present();`), new `tests/logic/weapon-holster.test.ts`
**Do:**
- [x] Add a fifth constructor argument `options: { canHolster?: boolean } = {}`. When `canHolster` is `true`, the system starts holstered; the default keeps today's behaviour.
- [x] Expose `get holstered(): boolean`.
- [x] With `canHolster`: `selectSlot` while holstered draws that slot and returns `true`; `selectSlot` of the active slot while drawn holsters, cancels a reload and returns `true`.
- [x] While holstered, `step` ignores trigger, sights, reload and fire-mode input; bullets already in flight keep flying; the next-weapon key draws the current slot.
- [x] In `src/main.ts`: construct with `canHolster` true; `weaponReadModel` returns `null` while holstered; while holstered do not call `weaponEffects.aim` or `present`, call `renderPort.setWeaponView?.(null)`.
**Test first:** `tests/logic/weapon-holster.test.ts` — built with `canHolster` true: `holstered` is true and a held trigger spends no ammunition; `selectSlot(0)` draws; `selectSlot(0)` again holsters. Built without it: `selectSlot` of the active slot returns `false` as before.
**Verify:** `npx vitest run tests/logic/weapon-holster.test.ts` then `npx vitest run` → all pass. `node scripts/browser-check.mjs guns` → no problems.
**Don't touch:** weapon numbers, the range, `?guns=0`. May change only harness steps in `scripts/browser-check.mjs` that need to draw a weapon first (press the slot key).
**If it fails:** If the body arms stay raised after holstering, find where the body reads the weapon grip and clear it in the same branch.
**Commit:** `feat(weapons): start holstered and toggle with the slot key`

### Checkpoint — Phase 1

- [x] Full verification: `npx tsc --noEmit`, `npx vitest run --reporter=dot`, `npm run build`, `node scripts/browser-check.mjs boot --production` → all pass.
- [x] Commit made for every task in this phase.
- [x] Status file updated: readability phase 1 done, next is phase 2.
- [x] Progress Log entry added.

A new session may start here.

---

## Phase 2 — Show what the machines are doing

**Purpose:** Power is visible, sockets read as places for parts, finished work stays lit.
**Starts when:** phase 1 checkpoint is ticked.
**Re-check first:** `npx vitest run tests/logic/three-renderer-dispose.test.ts` passes before any renderer change.

### Task 2.1 — Work out which lines carry power

**Goal:** A pure function turns the machine graph into line segments that are live.
**Why:** The picture must come from the same graph that judges the puzzle, so it cannot lie.
**Where:** new `src/presentation/power-view.ts`, `src/game-state/machine-graph.ts` (search text: `export class MachineGraph {`), new `tests/logic/power-view.test.ts`
**Do:**
- [x] Export `interface PowerSegment { from: Vec3; to: Vec3; carrier: 'rotation' | 'pressure' }`.
- [x] Export `buildPowerSegments(derived: DerivedTopology, positionOf: (nodeId: string) => Vec3 | null): ReadonlyArray<PowerSegment>`.
- [x] Include an edge when its `kind` is `flow`, `carrier` is not null, `conducts` is true, and its `from` node has phase `powered` in some machine's `nodeStates`.
- [x] Skip an edge when either position is `null`; drop duplicates with the same from, to and carrier.
**Test first:** `tests/logic/power-view.test.ts` — load the shipped branch A content as other graph tests do: with nothing mounted the result is empty; after `graph.attach('gear-a', 'socket-mesh')` there are two segments, from `shaft-a` to the gear and from the gear to `shaft-b`.
**Verify:** `npx vitest run tests/logic/power-view.test.ts` → passes.
**Don't touch:** `src/game-state`; this task only reads it.
**If it fails:** If `derived` lists the flow edges with other ids than expected, build the assertion on node ids, not edge ids.
**Commit:** `feat(presentation): derive live power segments from the machine graph`

### Task 2.2 — Draw power moving along the lines

**Goal:** Beads travel from source to output on every live segment.
**Why:** This is the main way the player learns cause and effect.
**Where:** new `src/adapters/fx/power-flow.ts`, `src/ports/render-port.ts` (search text: `export interface RenderPort {`), `src/adapters/three-renderer.ts` (search text: `setSnapMarkers(states: ReadonlyArray<SnapMarkerState>): void {`), `src/main.ts` (search text: `renderPort.setView(cameraPose);`), new `tests/logic/power-flow-layer.test.ts`
**Do:**
- [x] In the render port add `export interface PowerSegmentState` with `from`, `to` (x, y, z) and `carrier`, and the optional method `setPowerFlow?(segments: ReadonlyArray<PowerSegmentState>): void;`.
- [x] In `power-flow.ts` write `class PowerFlowLayer` with `constructor(scene)`, `set(segments)`, `update(dtSeconds)`, `dispose()`.
- [x] Use two `THREE.InstancedMesh`, 256 instances each, `frustumCulled = false`: rotation is a box of 0.09 m, colour 0xe8b23a; pressure is a sphere of radius 0.06 m, colour 0x9fd8ff; material `MeshBasicMaterial`.
- [x] Beads sit 0.45 m apart and move from `from` to `to` at 1.2 m/s.
- [x] `ThreeRenderer` creates the layer after its scene exists, forwards `setPowerFlow`, calls `update` inside `render` with the elapsed seconds since the last render (clamp to 0.05), and disposes it.
- [x] In `src/main.ts`, after `renderPort.setView(cameraPose);` call `renderPort.setPowerFlow?.(buildPowerSegments(graph.derived, positionOf))`, where `positionOf` returns a part's current pose centre for `component:` ids and the socket pose centre for `socket:` ids.
**Test first:** `tests/logic/power-flow-layer.test.ts` — one 0.9 m rotation segment gives a rotation instance count of 2; after `update(0.1)` the first bead has moved toward `to`; `set([])` gives count 0.
**Verify:** `npx vitest run tests/logic/power-flow-layer.test.ts` → passes. Manual: mount the gear in the first gallery machine; beads run from the left shaft through the gear to the right shaft.
**Don't touch:** existing renderer meshes and lights.
**If it fails:** If fixed parts have no pose in the manipulation system, take their position from the level's anchor table for that instance.
**Commit:** `feat(fx): animate power flow along live machine lines`

### Task 2.3 — Draw sockets as the part they want

**Goal:** An empty socket shows a faint shape of the part, not a wireframe box.
**Why:** Boxes with crosses read as debug drawing.
**Where:** `src/ports/render-port.ts` (search text: `export interface SnapMarkerState {`), `src/adapters/three-renderer.ts` (search text: `private markerVisual(socketId: string): MarkerVisual {`, search text: `setSnapMarkers(states: ReadonlyArray<SnapMarkerState>): void {`), `src/main.ts` (search text: `renderPort.setSnapMarkers(snapMarkerStates);`), `tests/logic/three-renderer-dispose.test.ts` (search text: `renderer.setSnapMarkers([`)
**Do:**
- [x] Add `readonly shape?: 'gear' | 'pipe' | 'plate' | 'crate' | undefined;` to `SnapMarkerState`.
- [x] In `src/main.ts`, set `shape` from the first tag in the socket definition's `accepts` (`gear`, `pipe`, `plate`, anything else `crate`).
- [x] In the renderer use the existing gear, pipe, plate and crate geometries for that shape, `wireframe: false`, `depthWrite: false`.
- [x] Opacity: `available` 0.18, `preview` 0.55, `occupied` not visible. While `preview`, scale by `1 + 0.05 * sin(time * 8)`.
**Test first:** in the renderer test file, add: a marker with `shape: 'gear'` uses the gear geometry and is not wireframe; an `occupied` marker is not visible.
**Verify:** `npx vitest run tests/logic/three-renderer-dispose.test.ts` → passes. Manual: empty sockets show faint gears and pipes; carrying a matching part makes one pulse.
**Don't touch:** may change only assertions in that test file that require the old wireframe box for snap markers.
**If it fails:** If the shared geometries are not built when markers are first set, create the marker mesh with the crate geometry and swap on the next call.
**Commit:** `feat(sockets): show ghost part shapes instead of wireframe boxes`

### Task 2.4 — Finished machines keep a lamp lit

**Goal:** Each puzzle has a lamp over its machine and one on the Regulator that turn on when it is solved.
**Why:** The permanent change is the player's reward and progress bar.
**Where:** new `src/levels/lamps.ts`, `src/ports/render-port.ts` (search text: `export interface LabWorldMesh {`), `src/adapters/three-renderer.ts` (search text: `const key =`), `src/main.ts` (search text: `const worldMeshes = (): ReadonlyArray<LabWorldMesh> => [`, search text: `const handlePuzzleEvents = (events: ReadonlyArray<PuzzleEvent>): void => {`), new `tests/logic/lamps.test.ts`
**Do:**
- [x] Add `readonly glow?: number | undefined;` to `LabWorldMesh`; include it in the renderer's merge key and, when set, give that material `emissive` equal to its colour and `emissiveIntensity` equal to `glow`.
- [x] Export `lampMeshes(spots: ReadonlyArray<{ puzzleId: string; x: number; z: number }>, isComplete: (puzzleId: string) => boolean): ReadonlyArray<LabWorldMesh>`.
- [x] Each spot gives a machine lamp: kind `cylinder-y`, 0.18 m cube centred at x, 2.6, z.
- [x] Each spot also gives a Regulator lamp standing on the front edge of the plinth: kind `cylinder-y`, 0.16 m, centred at x = -2.85 + index * 0.38, y 1.08, z 14.1.
- [x] Lit: colour 0x7dffa0, glow 1.6. Unlit: colour 0x4a1c16, glow 0.25.
- [x] Use the puzzle machine positions computed in task 1.3. Append `lampMeshes` to `worldMeshes()` and call `refreshHubVisuals()` at the end of `handlePuzzleEvents` when any event completed a puzzle.
**Test first:** `tests/logic/lamps.test.ts` — two spots, one complete: four meshes, the complete pair bright with glow 1.6, the other dim.
**Verify:** `npx vitest run tests/logic/lamps.test.ts` → passes. Manual: solve the first machine; its lamp and the first Regulator lamp turn green and stay green after reload.
**Don't touch:** colliders.
**If it fails:** If a machine lamp ends up inside a pipe or bridge, raise all machine lamps to y 3.0.
**Commit:** `feat(world): light a lamp on each solved machine and on the Regulator`

### Checkpoint — Phase 2

- [x] Full verification: `npx tsc --noEmit`, `npx vitest run --reporter=dot`, `npm run build`, `node scripts/browser-check.mjs boot --production`, `node scripts/browser-check.mjs bm1` → all pass.
- [x] Commit made for every task in this phase.
- [x] Status file updated: readability phase 2 done.
- [x] Progress Log entry added.

A new session may start here.

---

## Phase 3 — Light and sound

**Purpose:** The rooms are readable and running machines can be heard.
**Starts when:** phase 2 checkpoint is ticked.
**Re-check first:** none.

### Task 3.1 — Brighten the facility

**Goal:** Floor, walls and machines are distinguishable without straining.
**Why:** Grey on black hides the puzzle.
**Where:** `src/adapters/three-renderer.ts` (search text: `const hemisphere = new THREE.HemisphereLight(0xbfc6cf, 0x2a2e33, 0.7);`, search text: `renderer.toneMappingExposure = 1.0;`, search text: `scene.background = new THREE.Color(0x1b1d20);`, search text: `scene.fog = new THREE.Fog(0x1b1d20, 25, 70);`)
**Do:**
- [x] Hemisphere intensity 0.7 to 1.15; exposure 1.0 to 1.25; background colour to 0x24272c; fog to colour 0x24272c, near 32, far 90.
- [x] Add no light.
**Test first:** n/a — visual values only.
**Verify:** `npx vitest run tests/logic/three-renderer-dispose.test.ts` → passes. Manual: the owner compares the hall, gallery and both branch rooms before and after.
**Don't touch:** practical lights, shadows, materials.
**If it fails:** If surfaces look washed out, use exposure 1.15 and record it.
**Commit:** `feat(light): brighter fill, exposure and fog`

### Task 3.2 — Hear running machines

**Goal:** A running rotation machine hums and a running steam machine hisses, from where it stands.
**Why:** Sound confirms success from across the room.
**Where:** `src/ports/audio-port.ts` (search text: `export interface AudioPort {`), `src/adapters/web-audio-bus.ts` (search text: `export class WebAudioBus implements AudioPort {`), `src/main.ts` (search text: `const rangeStep = range.step(dt, result.weapon?.impacts ?? []);`), `tests/logic/web-audio-bus.test.ts` (search text: `WebAudioBus`)
**Do:**
- [x] Add the optional method `setLoops?(loops: ReadonlyArray<{ id: string; kind: 'hum' | 'hiss'; emitter: AudioPoint }>): void;`.
- [x] Hum: a 55 Hz sawtooth and a 110 Hz sine through a 220 Hz low-pass, gain 0.05. Hiss: a looping one-second white-noise buffer through a 4000 Hz band-pass, gain 0.025. Both through a panner into the `ambience` bus.
- [x] Fade in and out over 0.5 s; stop and disconnect removed loops; at most 8 loops, nearest the listener first; do nothing unless the context is running.
- [x] In `src/main.ts`, once per step, list machines whose state is `running` (kind `hiss` if any output is `pressure`, else `hum`; emitter at the machine's socket position) and call `setLoops` only when the list of ids changes.
**Test first:** in `tests/logic/web-audio-bus.test.ts`, with that file's fake context: `setLoops` with one hum creates and starts sources; `setLoops([])` stops them; `dispose` leaves none running.
**Verify:** `npx vitest run tests/logic/web-audio-bus.test.ts` → passes. Manual: solve a machine and walk away; the hum fades with distance.
**Don't touch:** existing cue recipes and bus levels.
**If it fails:** If the fake context lacks buffer sources or filters, extend the fake in the same test file.
**Commit:** `feat(audio): loop hum and hiss for running machines`

### Checkpoint — Phase 3

- [x] Full verification: `npx tsc --noEmit`, `npx vitest run --reporter=dot`, `npm run build`, `node scripts/browser-check.mjs boot --production`, `node scripts/browser-check.mjs perf` → all pass.
- [x] Commit made for every task in this phase.
- [x] Status file updated: light and sound in; owner eye and ear check pending.
- [x] Progress Log entry added.

A new session may start here.

---

## Phase 4 — Nobody gets stuck

**Purpose:** A part can always be had again.
**Starts when:** phase 1 checkpoint is ticked.
**Re-check first:** none.

### Task 4.1 — Lost parts come home

**Goal:** A loose part outside the playable space returns to its start within two seconds.
**Why:** A part behind a wall or under the floor makes a puzzle unwinnable.
**Where:** new `src/gameplay/recovery.ts`, `src/main.ts` (search text: `const rangeStep = range.step(dt, result.weapon?.impacts ?? []);`), new `tests/logic/recovery.test.ts`
**Do:**
- [x] Export `PLAY_BOUNDS = { minX: -20.5, maxX: 24.5, minY: -0.5, maxY: 8, minZ: -20.5, maxZ: 33.5 }`.
- [x] Export `isLost(center: Vec3): boolean` (true outside the bounds or not finite).
- [x] Export `lostPartIds(parts: ReadonlyArray<{ id: string; center: Vec3; held: boolean; attached: boolean }>): ReadonlyArray<string>` — lost, not held and not attached.
- [x] In `src/main.ts`, every 30 fixed steps, feed it from `manipulation.snapshots()` (attached means `graph.attachmentOf(id) !== null`) and call `manipulation.restorePose(id, spawn)` with the part's `spawn` pose from `SHIPPED_CARRYABLES`; log each return. A refusal while holding is retried next time.
**Test first:** `tests/logic/recovery.test.ts` — below the floor is lost; inside is not; a held or attached lost part is not listed.
**Verify:** `npx vitest run tests/logic/recovery.test.ts` → passes.
**Don't touch:** the manipulation system.
**If it fails:** If a returned part falls through again, its spawn is wrong: log it under Plan issues with the part id.
**Commit:** `feat(recovery): return parts that leave the playable space`

### Task 4.2 — Recall all loose parts from the pause menu

**Goal:** One button puts every loose part back at its start.
**Why:** A part can be somewhere legal but unreachable or simply forgotten.
**Where:** `src/main.ts` (search text: `pauseNewGame.className = 'gw-pause-resume gw-pause-noresume';`), `src/gameplay/recovery.ts` (new), `tests/logic/recovery.test.ts` (new)
**Do:**
- [x] Export `recallIds(parts)` with the same input as `lostPartIds`: every part that is not held and not attached.
- [x] Beside the New game button add a button "Recall loose parts" with the same classes.
- [x] On click, restore each listed part to its spawn pose and show the toast `N parts returned.` with the real number. Disable the button while something is held.
- [x] Remove its listener wherever the New game listener is removed.
**Test first:** `recallIds` lists a loose part, and skips held and attached parts.
**Verify:** `npx vitest run tests/logic/recovery.test.ts tests/boundary/main-hygiene.test.ts` → passes. Manual: move a gear to another room, recall, find it at its start.
**Don't touch:** mounted parts.
**If it fails:** If restored poses are refused during pause, run the restore on the first step after resume.
**Commit:** `feat(recovery): recall loose parts from the pause menu`

### Checkpoint — Phase 4

- [x] Full verification: `npx tsc --noEmit`, `npx vitest run --reporter=dot`, `npm run build`, `node scripts/browser-check.mjs boot --production`, `node scripts/browser-check.mjs dock` → all pass.
- [x] Commit made for every task in this phase.
- [x] Status file updated: readability closed; next is release 0.2.0 in `PLAN.md`.
- [x] Progress Log entry added.

A new session may start here.

---

## Plan issues

| # | When | Task | Plan said | Reality (evidence) | Impact | Action taken | Owner decision |
|---|---|---|---|---|---|---|---|
| 1 | 2026-12-23 | 1.1 / 1.5 | `scenarioGuns` unchanged except drawing a weapon | `scenarioGuns` `grabSplit` checked `held.text.includes('gear-a')`, which broke once Task 1.1 showed `'Gear'` | `guns` falsely flagged `grabSplit` | Updated `grabSplit` check in `scripts/browser-check.mjs` to test non-empty and not `/empty-handed/i` | fixed already |
| 2 | 2026-12-23 | 1.1 / Phase 4 | `dock` scenario unchanged | `grabPart()` read `hud.held?.text` (`'Pipe valve'`) and callers compared against instance id (`'valve-b2'`) | `dock`/`crucible`/`decoy`/`b2audit`/`press`/`branch` falsely flagged grabs | Updated `grabPart()` in `scripts/browser-check.mjs` to return `manipulation.heldId` as `held` (and `heldLabel` for HUD text) | fixed already |

---

## Owner inputs

| Input | Needed by | Default if no answer |
|---|---|---|
| Keep the holstered start | task 1.5 | holstered |
| Eye check of light, sockets, lamps; ear check of hum and hiss | end of phase 3 | release notes say unchecked |

---

## Decisions

- *(assumed)* Power is shown as moving beads, boxes for rotation and spheres for steam, so it reads without colour.
- *(assumed)* Lamps are plain glowing shapes with no new light source, to keep the light budget at six.
- *(assumed)* Recall returns every unmounted part; mounted parts are the player's work and stay.

---

## Progress Log

- **2026-12-23 — Phase 1 closed (`PLAN-readability.md`):**
  - Task 1.1 (`cdb8dca`): plain English `title` on all 17 `COMPONENT_DEFINITIONS`, used by `nameOfComponent`.
  - Task 1.2 (`f5b153d`): `HIDE_BELOW_CAMERA_DISTANCE` 0.75 → 1.1 in both body adapters (`character-rig.test.ts` 15/15).
  - Task 1.3 (`3852bd3`): `pickObjective` + `puzzleMachineCenters` wired via `buildHudRenderer({ playerPosition })`; hint key keeps old puzzle (`objective-picker.test.ts` 5/5).
  - Task 1.4 (`0dcf2cc`): hide `.gw-hud-manipulation` when empty-handed + socket `none`; toasts `top: 170px` (`hud.test.ts` 30/30).
  - Task 1.5: `WeaponSystem` `canHolster` option (holstered start, same-slot toggle, bullets keep flying), `main.ts` wires it; fixed `scenarioGuns` `grabSplit` for plain title `'Gear'` (Plan issue #1).
  - Checkpoint gates: `vitest` 96/96 files (1235/1235), `build` clean, `boot --production` & `guns` both `problems: []`.
- **2026-12-23 — Phase 2 closed (`PLAN-readability.md`):**
  - Task 2.1 (`71356c4`): `buildPowerSegments` derived from `MachineGraph.derived` (`power-view.test.ts` 2/2).
  - Task 2.2 (`5142f62`): `PowerFlowLayer` (two `InstancedMesh`, boxes/spheres) + `RenderPort.setPowerFlow?` + `main.ts` wiring (`power-flow-layer.test.ts`, boundaries all pass).
  - Task 2.3 (`a4e5e24`): non-wireframe ghost socket markers using shared gear/pipe/plate/crate geometries, hidden when occupied, pulsing on preview.
  - Task 2.4 (`d17e713`): `lampMeshes` + `LabWorldMesh.glow` + `refreshHubVisuals()` on `PuzzleCompleted` (`lamps.test.ts` 1/1).
  - Checkpoint gates: `vitest`, `build`, `boot --production`, and live `bm1` all exit 0 with `problems: []`.
- **2026-12-23 — Phases 3 & 4 closed (`PLAN-readability.md`):**
  - Task 3.1 (`3533bc9`): hemisphere 1.15, exposure 1.25, bg/fog 0x24272c (fog 32–90).
  - Task 3.2 (`c890845`): `WebAudioBus.setLoops` (hum + hiss, 0.5 s fades, max 8 nearest) + running-machine sync in `main.ts` (`web-audio-bus.test.ts` 18/18).
  - Task 4.1 (`11c4358`): `recovery.ts` + auto-return every 30 steps in `main.ts` (`recovery.test.ts` + `main-hygiene.test.ts` 14/14).
  - Task 4.2 (`0da58e0`): `Recall loose parts` button in pause menu with toast + disabled while holding + cleanup.
  - Checkpoint gates: `vitest`, `build`, `boot --production`, `dock`, `perf` all pass (`problems: []`). Perf (loaded): `hall` 321/563046, `gallery` 292/535134, `thermal` 390/643778, `crucible` 377/638616.
