# PLAN — New mechanics and Act 3 (release 0.3.0)

**Written 23/12/2026.** Temporary file — deleted when this closes.

**Goal:** Four new rules (gear sizes, levers, turbine, shot latch) and three puzzles that teach them, in a third act called Regulator Works.
**Why:** Part of `PLAN.md`. Today every puzzle is "put the right part in the right hole"; the parts need properties that interact.
**What this changes:** `src/game-state`, `src/gameplay`, `src/data`, `src/levels`, `src/adapters`, `src/presentation`, `src/main.ts`, `scripts/models`, `assets/models`, `tests`.
**Done means:** From a save with branches B and C complete, a player can finish W1, W2 and W3 with keyboard and mouse, the state survives a reload, and every new rule has headless tests.
**Out of scope:** The finale and ending (`PLAN-finale.md`), changes to the twelve shipped puzzles, moving platforms, a physics engine.

---

## Read this first

For the executor.

1. Part of the plan set in `PLAN.md`. Read its **The game** (especially the seven mechanic rules) and **Rules for every task** first.
2. Read only: `DOCS/STATUS.md`, this file's rules, your current task, and the last Progress Log entry here.
3. Detect the environment with the table in `PLAN.md`, section **Read this first**.
4. A task's **Where:** uses search text, not line numbers. If the text is missing, find the equivalent, apply the same intent, and log it under Plan issues.
5. All coordinates in this file are final. Do not move things to "look better"; if two things collide, log it under Plan issues.

## Facts verified while planning

| Fact | Source | Checked on |
|---|---|---|
| Machine links are `from` a node, `through` a mounted part, `to` a node; values are summed where paths of equal length meet | `src/game-state/machine-graph.ts` (search text: `private deriveMachine(`) | 23/12/2026 |
| Carriers are processed in sorted order, so `pressure` is solved before `rotation` | `src/game-state/machine-graph.ts` (search text: `[...carriers].sort()`) | 23/12/2026 |
| A machine's node set is what is reachable from its `rootNodes`, so every fixed part is listed there | `src/game-state/machine-graph.ts` (search text: `private scopeOf(`) | 23/12/2026 |
| A node keeps one carrier, the first in sorted order, so a pressure output and a rotation output need different parts | `src/data/machines.ts` (comment above `BM1_PRESSURE_DYNAMO`) | 23/12/2026 |
| A link needs a matching port on the mounted part only; its `from` and `to` parts need none | `src/game-state/machine-graph.ts` (search text: `const bridgePort = portFor(`) | 23/12/2026 |
| The `output` requirement already supports `equals`, `min` and `direction` | `src/game-state/validator.ts` (search text: `case 'output':`) | 23/12/2026 |
| The action log is saved, holds strings, and answers `has(id)` | `src/game-state/action-history.ts` (search text: `export class ActionHistory {`) | 23/12/2026 |
| Optional save fields are added without a new schema number (`hints`, `upgrades`) | `src/game-state/save-codec.ts` (search text: `readonly upgrades?:`) | 23/12/2026 |
| Shots report `hitId` and `hitKind` for volumes of kind `target` | `src/gameplay/weapon-system.ts` (search text: `hitKind: bestVolume === null`) | 23/12/2026 |
| Levers can reuse interactables of kind `prop`, as the priming levers do | `src/levels/branch-b.ts` (search text: `export function bm2PropInteractables`) | 23/12/2026 |
| Test helpers `shippedContent()` and `shippedGraph()` exist | `tests/logic/support/branch-a-content.ts` | 23/12/2026 |
| Hall floor is free at x -19 to -10 and 13 to 19; gallery floor is free at x 10 to 19 | scripted occupancy map | 23/12/2026 |
| A test counts 21 world models | `tests/logic/world-model-registry.test.ts` | 23/12/2026 |

## Rules for every task

- All rules in `PLAN.md`, section **Rules for every task**, apply.
- The twelve shipped puzzles must behave exactly as before; their tests are read-only.
- New rules go in `src/game-state` with no engine import, and are tested without a renderer.
- Saves made by 0.2.0 and 0.1.x must still load (`tests/logic/save-fixtures.test.ts`).

## Failure handling

| Situation | Do this |
|---|---|
| A shipped-content integrity test fails after adding content | Read its message; it names the missing registration (branch, reward, hint, socket, machine) |
| A new puzzle never evaluates | Its branch is missing or locked; check `src/data/branches.ts` |
| A socket refuses its part in the browser | The part pose overlaps a collider: check the plinth coordinates against this file |
| A graph value is double what the test expects | A socket definition has `ownerPortId`; the new sockets must not have one |
| An output is unreached although its line is open | A fixed part is missing from the machine's `rootNodes` |
| Anything else fails | Fix and retry at most three times, then stash, record the output, continue with the next independent task |
| The plan itself looks wrong | Log it under Plan issues; follow **Issues from sub-plans** in `PLAN.md` |

---

## Phase 1 — Rules engine

**Purpose:** Each new rule exists and is proven before any level uses it.
**Starts when:** tag `v0.2.0` exists.
**Re-check first:** `npx vitest run tests/logic/machine-graph.test.ts` passes.

### Task 1.1 — Gear size changes speed

**Goal:** A part can multiply the rotation passing through it.
**Why:** Gives "which gear" a second meaning beside direction.
**Where:** `src/game-state/component-model.ts` (search text: `export interface PortDefinition {`), `src/game-state/machine-graph.ts` (search text: `const transfer = link.transfer ?? 1;`), `src/data/components.ts` (search text: `export const IDLER_GEAR_DEF`, search text: `export const COMPONENT_DEFINITIONS`), new `tests/logic/gear-ratio.test.ts`
**Do:**
- [x] Add `readonly ratio?: number;` to `PortDefinition`.
- [x] In `deriveEdges`, only the second flow edge of a link (part to destination, id ending `:b`) uses `transfer * (bridgePort.ratio ?? 1)`.
- [x] Add `SMALL_GEAR_DEF`: id `def/small-gear`, title "Small gear", tags `gear`, mass `standard`, half extents 0.2, 0.07, 0.2, ports `mesh-in` and `mesh-out` like `GEAR_DEF`, both with `ratio: 2`.
- [x] Add `LARGE_GEAR_DEF`: id `def/large-gear`, title "Large gear", half extents 0.42, 0.07, 0.42, the same two ports with `ratio: 0.5`.
- [x] List both in `COMPONENT_DEFINITIONS`.
**Test first:** `tests/logic/gear-ratio.test.ts` — build in the test a source shaft, socket, lay shaft, socket, wheel: two links, one output. Small gear then idler gives value 2, spin `ccw`. Large gear then standard gear gives 0.5, `cw`. Standard twice gives 1.
**Verify:** `npx vitest run tests/logic/gear-ratio.test.ts tests/logic/machine-graph.test.ts` → all pass.
**Don't touch:** existing part definitions.
**If it fails:** If the value is unchanged, the ratio was put on the first flow edge or `portFor` picked another port; assert the edge list in the test.
**Commit:** `feat(graph): gear ratios multiply rotation speed`

### Task 1.2 — Levers open and close lines

**Goal:** A link can depend on a named switch.
**Why:** Lets the player operate a machine, not only build it.
**Where:** `src/game-state/component-model.ts` (search text: `export interface MachineLinkDefinition {`), `src/game-state/machine-graph.ts` (search text: `private deriveEdges(): TopologyEdge[] {`, search text: `recomputeIfDirty(): MachineChanged | null {`), new `tests/logic/machine-gates.test.ts`
**Do:**
- [x] Add `readonly gate?: string;` to `MachineLinkDefinition`.
- [x] Add `setOpenGates(ids: ReadonlyArray<string>): void` to `MachineGraph`: store a set; when it differs from the stored one, replace it and call `this.invalidate()`. The default set is empty.
- [x] In the link loop of `deriveEdges`, skip a link whose `gate` is set and not in the set: emit no flow edge for it.
**Test first:** `tests/logic/machine-gates.test.ts` — two boilers into one manifold, one pipe socket each, one gated, with both boilers and the manifold in `rootNodes`: gate closed gives the ungated value only and state is not `jammed`; opened gives the sum; opening makes the next `recomputeIfDirty()` report the machine as changed; setting the same list again reports nothing.
**Verify:** `npx vitest run tests/logic/machine-gates.test.ts` → passes.
**Don't touch:** links without a gate must derive exactly as before.
**If it fails:** If the closed line still counts, check the mounted part is not connected by an attachment edge to the manifold through an `ownerPortId`.
**Commit:** `feat(graph): gated machine links`

### Task 1.3 — A turbine turns steam into rotation

**Goal:** A part with incoming pressure acts as a rotation source.
**Why:** Lets one line drive the other, which the finale needs.
**Where:** `src/game-state/component-model.ts` (search text: `export interface ComponentDefinition {`), `src/game-state/machine-graph.ts` (search text: `private deriveMachine(`), `src/data/components.ts` (search text: `export const COMPONENT_DEFINITIONS`), new `tests/logic/machine-converter.test.ts`
**Do:**
- [x] Add `readonly converter?: { readonly from: PortCarrier; readonly to: PortCarrier; readonly factor: number; readonly spin: SpinDirection } | undefined;` to `ComponentDefinition`.
- [x] In `deriveMachine`, add `converter.to` to the carriers when a part in scope has a converter.
- [x] When seeding a carrier, also seed every part in scope whose converter outputs that carrier and whose node state is already `powered` with the converter's input carrier: value = that node value times `factor`, spin = `spin`.
- [x] Add `TURBINE_DEF`: id `def/turbine`, title "Turbine", kind `fixed`, no tags, mass `heavy`, half extents 0.45 each, not grabbable, one port `steam-in` (pressure, in, sink), converter pressure to rotation, factor 1, spin `cw`.
- [x] Add `DRIVE_TURBINE_DEF`: the same with id `def/drive-turbine`, title "Drive turbine", factor 0.5.
**Test first:** `tests/logic/machine-converter.test.ts` — boiler, pipe, turbine, gear, wheel: with both parts mounted the wheel reads rotation 1 `cw` and the turbine reads pressure 1; without the pipe the wheel has no output; with the drive turbine fed by two sources defined inside the test (values 1 and 3, joined by a manifold) the wheel reads 2.
**Verify:** `npx vitest run tests/logic/machine-converter.test.ts` → passes.
**Don't touch:** carrier order.
**If it fails:** If the wheel is unpowered, check the drive link's `from` is the turbine and the carriers list contains `rotation`.
**Commit:** `feat(graph): turbines convert pressure to rotation`

### Task 1.4 — Remember lever positions

**Goal:** Levers have saved on and off state.
**Why:** A reload must not undo the player's work.
**Where:** new `src/game-state/switch-board.ts`, `src/game-state/save-codec.ts` (search text: `readonly upgrades?: { readonly levels: Readonly<Record<string, number>> } | undefined;`), `src/gameplay/save-system.ts` (search text: `newGame(): void {`), `src/main.ts` (search text: `upgrades: {`, search text: `stagedVersion: () => actions.version,`), new `tests/logic/switch-board.test.ts`
**Do:**
- [x] `class SwitchBoard`: `toggle(id): boolean` (returns the new state), `isOn(id): boolean`, `get onIds(): ReadonlyArray<string>` sorted, `get version(): number` (rises on every change), `restore(ids: unknown): void` (keeps only strings, at most 64), `resetAll(): void`.
- [x] Add the optional save field `switches?: { readonly on: ReadonlyArray<string> }`, encoded, decoded and applied the way `upgrades` is; absent means none on; a malformed value fails decoding as `upgrades` does.
- [x] Reset it on new game.
- [x] In `src/main.ts`: create one board, give the save system its snapshot and restore, call `graph.setOpenGates(board.onIds)` after loading, and change `stagedVersion` to the sum of `actions.version` and `board.version`.
**Test first:** `tests/logic/switch-board.test.ts` — toggle twice returns true then false; `restore('junk')` leaves it empty; a save with one lever on round-trips; `tests/logic/save-fixtures.test.ts` still passes with no lever on.
**Verify:** `npx vitest run tests/logic/switch-board.test.ts tests/logic/save-load.test.ts tests/logic/save-fixtures.test.ts` → all pass.
**Don't touch:** `SAVE_SCHEMA_VERSION`.
**If it fails:** If a save test compares the whole document, the field must be omitted when no lever is on.
**Commit:** `feat(save): persist lever states`

### Task 1.5 — Shots can release latches

**Goal:** A pure function says which latches this step's shots opened.
**Why:** Gives the weapons one puzzle use without combat.
**Where:** new `src/data/latches.ts`, new `src/gameplay/latch.ts`, `src/gameplay/weapon-system.ts` (search text: `export interface HitVolume {`), new `tests/logic/latch.test.ts`
**Do:**
- [x] In `latches.ts`: `interface LatchDefinition { id: string; hitVolume: HitVolume }`, `LATCH_W3 = 'latch/w3-cage'`, and `SHIPPED_LATCHES` with that one entry: kind `target`, min 16.25, 1.95, -4.75, max 16.75, 2.45, -4.45.
- [x] In `latch.ts`: `latchesHit(impacts, latches, isOpen: (id: string) => boolean): ReadonlyArray<string>` — ids of closed latches hit by an impact with that `hitId`, each once.
**Test first:** `tests/logic/latch.test.ts` — an impact on the latch returns its id once even with two pellets; an open latch returns nothing; a world impact returns nothing.
**Verify:** `npx vitest run tests/logic/latch.test.ts` → passes.
**Don't touch:** the weapon system.
**If it fails:** If impacts carry other field names, follow `WeaponImpact` in `weapon-system.ts`.
**Commit:** `feat(puzzle): latches released by shots`

### Checkpoint — Phase 1

- [x] Full verification: `npx tsc --noEmit`, `npx vitest run --reporter=dot`, `npm run build` → all pass.
- [x] Commit made for every task in this phase.
- [x] Status file updated: rules engine done, no new content yet.
- [x] Progress Log entry added.

A new session may start here.

---

## Phase 2 — Regulator Works

**Purpose:** Three puzzles, one new rule each.
**Starts when:** phase 1 checkpoint is ticked.
**Re-check first:** open `src/data/puzzles/b2.ts`, `src/levels/branch-b.ts` (the B2 section) and `tests/logic/shipped-content-integrity.test.ts`; every new puzzle copies their shape.

### Task 2.1 — W1 "Gear Train" and the new branch

**Goal:** W1 can be solved in the west of the hall once branches B and C are complete.
**Why:** Teaches speed and direction together.
**Where:** `src/data/branches.ts` (search text: `export const BRANCH_DEFINITIONS`), new `src/data/puzzles/w1.ts`, `src/data/puzzles/index.ts` (search text: `B2_PUZZLE,`), `src/data/machines.ts` (search text: `export const MACHINE_DEFINITIONS`), `src/data/sockets.ts` (search text: `export const SOCKET_DEFINITIONS`), `src/data/rewards.ts` (search text: `export const REWARD_DEFINITIONS`), `src/data/hints.ts` (search text: `export const CONCEPTUAL_HINTS`), new `src/levels/works.ts`, `src/levels/shipped-content.ts` (search text: `export const SHIPPED_WORLD`), `tests/logic/shipped-content-integrity.test.ts` (search text: `gives every shipped puzzle a branch`), new `tests/logic/w1.test.ts`
**Do:**
- [x] Branch: id `branch-d`, title "Regulator Works", puzzles `W1`, requires `branch-b` and `branch-c`, not sealed.
- [x] Machine `W1-train`: parts `w1-shaft` (drive shaft), `w1-lay` and `w1-wheel` (output shafts), all three listed in `rootNodes`; link `link-w1-first` through `socket-w1-first` (tag `gear`, rotation) from shaft to lay; `link-w1-second` through `socket-w1-second` from lay to wheel; output rotation at `w1-wheel`; `maxOutput` 4.
- [x] Socket definitions `def/w1-first` (owner `w1-lay`) and `def/w1-second` (owner `w1-wheel`): `gear-mount`, accepts `gear` and `plate`, direction `in`, carrier rotation, `snapYaw` 0, no `ownerPortId`.
- [x] Puzzle `W1` "Gear Train", activation `machineRunning`, requirements: `w1/first-coupled` (connected shaft to lay through gear), `w1/second-coupled` (lay to wheel), `w1/speed` (output rotation, min 2, equals 2, direction `ccw`), `w1/no-jam` (safety unjammed).
- [x] Objective texts in order: "Bridge the drive to the middle shaft with a gear." "Bridge the middle shaft to the wheel." "The wheel must turn twice as fast as the drive, anticlockwise." "Nothing may jam the train."
- [x] Reward `milestone/w1-gear-train`, title "Gear Train", brass 2, alloy 1, no blueprint.
- [x] Hint for `w1`: "Two things change along a train of wheels: how fast it turns and which way. Check each one separately."
- [x] Level in `works.ts`, following the B2 section of `branch-b.ts`. Fixed: `w1-shaft` -17, 1, 17; `w1-lay` -14.6, 1, 17; `w1-wheel` -12.2, 1, 17. Sockets (half extents 0.4): first -15.8, 1, 17; second -13.4, 1, 17. Plinth under each fixed part: x centre ±0.3, y 0 to 0.84, z 16.6 to 17.4. Loose parts at y 0.07, z 14: `gear-w1-small` x -16.5 (small gear), `gear-w1-large` x -15.4 (large), `gear-w1-std` x -14.2 (standard), `idler-w1` x -13 (idler). Small gear and idler carry the flag `required: 'W1'`.
- [x] Export the world, components, carryables, sockets, interactables and initial attachments and add them to `shipped-content.ts`.
**Test first:** `tests/logic/w1.test.ts` with `shippedContent()` — small then idler satisfies all four requirements; idler then small too; small then standard fails with `output/wrong-direction`; idler then standard fails with `output/not-equal`.
**Verify:** `npx vitest run tests/logic/w1.test.ts tests/logic/shipped-content-integrity.test.ts` then `npx vitest run` → all pass. Manual: run `npm run dev`, open with `?log=1`, call `__gearwrightDev.puzzleOpen('W1')` in the console, mount the gears, and see the lamp light.
**Don't touch:** may change only the second `progression.update` list in the integrity test (add `C1`, `C2`, `C3`, `CM-3`) so the new branch can open there.
**If it fails:** If the large gear is refused at a socket, record the reason shown and check the plinth heights; do not shrink the gear.
**Commit:** `feat(content): Regulator Works branch and W1 Gear Train`

### Task 2.2 — Levers in the world

**Goal:** A lever can be pulled, shows its state and drives the machine graph.
**Why:** W2 and the finale need it.
**Where:** new `src/levels/levers.ts`, `src/main.ts` (search text: `if (pressed && pressTarget?.kind === 'prop' && isStagedAction(pressTarget.id)) {`, search text: `const worldMeshes = (): ReadonlyArray<LabWorldMesh> => [`), new `tests/logic/levers.test.ts`
**Do:**
- [x] `interface LeverSpec { id: string; title: string; x: number; z: number }`.
- [x] `leverInteractables(levers)`: kind `prop`, verb "Pull", contexts `Exploration`, box 0.5 by 0.4 by 0.4 centred at x, 1.25, z.
- [x] `leverMeshes(levers, isOn)`: a `staged-prop` model box of the same size, colour 0xc06a4a when on and 0x2f3439 when off; `leverColliders(levers)`: a post 0.2 by 1.05 from the floor under each.
- [x] In `src/main.ts`, beside the staged-prop press: if the pressed target id starts with `gate/`, call `board.toggle(id)`, `graph.setOpenGates(board.onIds)`, `refreshHubVisuals()`, and log it.
- [x] Add the lever interactables to the interaction set and the meshes to `worldMeshes()`.
**Test first:** `tests/logic/levers.test.ts` — ids and verbs match the specs; the mesh colour follows `isOn`; each post sits under its lever.
**Verify:** `npx vitest run tests/logic/levers.test.ts` → passes.
**Don't touch:** staged priming behaviour.
**If it fails:** If the press is consumed by grabbing, confirm the target kind is `prop`, not `loose`.
**Commit:** `feat(world): pullable levers that gate machine lines`

### Task 2.3 — W2 "Stopcocks"

**Goal:** W2 is solved by opening the two lines that add up to the gauge's figure.
**Why:** Teaches levers and totals with a ceiling.
**Where:** `src/data/components.ts` (search text: `export const BOILER_DEF`), `src/data/branches.ts` (search text: `export const BRANCH_DEFINITIONS`), new `src/data/puzzles/w2.ts`, `src/data/puzzles/index.ts` (search text: `B2_PUZZLE,`), `src/data/machines.ts` (search text: `export const MACHINE_DEFINITIONS`), `src/data/sockets.ts` (search text: `export const SOCKET_DEFINITIONS`), `src/data/rewards.ts` (search text: `export const REWARD_DEFINITIONS`), `src/data/hints.ts` (search text: `export const CONCEPTUAL_HINTS`), `src/levels/works.ts` (new), new `tests/logic/w2.test.ts`
**Do:**
- [x] Add `BOILER_2_DEF` (`def/boiler-2`, "Boiler, pressure 2") and `BOILER_3_DEF` (`def/boiler-3`, "Boiler, pressure 3"): copies of `BOILER_DEF` with port value 2 and 3.
- [x] Add `W2` to branch `branch-d`.
- [x] Machine `W2-stopcocks`: `w2-boiler-1`, `w2-boiler-2`, `w2-boiler-3`, `w2-manifold`, `w2-gauge` (outlet), all five listed in `rootNodes` (a closed lever must not drop a part out of the machine). Links `link-w2-feed-1` to `-3` through `socket-w2-feed-1` to `-3` (tag `pipe`, pressure) from each boiler to the manifold, with `gate` `gate/w2-1` to `gate/w2-3`; `link-w2-out` through `socket-w2-out` from manifold to gauge, no gate. Output pressure at the gauge; `maxOutput` 4.
- [x] Sockets: `pipe-port`, accepts `pipe`, direction `in`, carrier pressure; owner `w2-manifold` for feeds and `w2-gauge` for the outlet.
- [x] Requirements: `w2/output-line` (connected manifold to gauge through pipe), `w2/pressure` (output pressure, min 4, equals 4), `w2/no-overpressure` (safety overpressure), `w2/no-jam` (safety unjammed).
- [x] Objective texts: "Pipe the manifold to the gauge." "The gauge must read exactly 4." "Too much pressure is as wrong as too little." "Nothing may jam the run."
- [x] Reward `milestone/w2-stopcocks`, "Stopcocks", sealant 2, alloy 1. Hint `w2`: "Each line carries a different amount and the gauge wants one exact total. Add the lines before you open them."
- [x] Level: boilers at y 1.1, z 18, x 14.4, 16.4, 18.4, each on a plinth x ±0.5, y 0 to 0.5, z 17.5 to 18.5. Feed sockets y 1, z 16.6, same x. Manifold 16.4, 0.3, 15.3. Outlet socket 16.4, 1, 14. Gauge 16.4, 0.9, 12.7 on a plinth x 16.1 to 16.7, y 0 to 0.6, z 12.4 to 13.
- [x] Levers `gate/w2-1` to `-3` at x 14.8, 16.4, 18, z 11.2. Four `VALVE_DEF` parts `valve-w2-1` to `-4` at y 0.12, z 9.8, x 14.6, 15.8, 17, 18.2, flagged required.
**Test first:** `tests/logic/w2.test.ts` — all four pipes mounted: gates 1 and 3 satisfy everything; gates 2 and 3 fail `output/not-equal` and `safety/overpressure`; no gate open gives `output/unreached`.
**Verify:** `npx vitest run tests/logic/w2.test.ts tests/logic/shipped-content-integrity.test.ts` → all pass. Manual: solve it in the browser, reload, levers and lamp are unchanged.
**Don't touch:** `BOILER_DEF`.
**If it fails:** If the manifold total is wrong, assert that all three feed paths are two links long.
**Commit:** `feat(content): W2 Stopcocks`

### Task 2.4 — W3 "Turbine" and the latched cage

**Goal:** W3 is solved by shooting open a cage to get the small gear, then driving the wheel with steam.
**Why:** Teaches the converter and the one use of shooting.
**Where:** `src/data/branches.ts` (search text: `export const BRANCH_DEFINITIONS`), new `src/data/puzzles/w3.ts`, `src/data/puzzles/index.ts` (search text: `B2_PUZZLE,`), `src/data/machines.ts` (search text: `export const MACHINE_DEFINITIONS`), `src/data/sockets.ts` (search text: `export const SOCKET_DEFINITIONS`), `src/data/rewards.ts` (search text: `export const REWARD_DEFINITIONS`), `src/data/hints.ts` (search text: `export const CONCEPTUAL_HINTS`), `src/levels/works.ts` (new), `src/main.ts` (search text: `rangeTargets: weapons === null ? undefined : SHIPPED_RANGE_HIT_VOLUMES,`, search text: `const rangeStep = range.step(dt, result.weapon?.impacts ?? []);`, search text: `const refreshHubVisuals = (): void => {`, search text: `...hubColliders(branchStateOf)`), new `tests/logic/w3.test.ts`
**Do:**
- [x] Add `W3` to branch `branch-d`.
- [x] Machine `W3-turbine`: `w3-boiler`, `w3-turbine` (`TURBINE_DEF`), `w3-wheel` (output shaft), all three listed in `rootNodes`. Link `link-w3-steam` through `socket-w3-steam` (pipe, pressure) boiler to turbine; `link-w3-drive` through `socket-w3-drive` (gear, rotation) turbine to wheel. Outputs: pressure at the turbine, rotation at the wheel; `maxOutput` 4.
- [x] Requirements: `w3/steam` (connected boiler to turbine through pipe), `w3/drive` (turbine to wheel through gear), `w3/speed` (output rotation, min 2, equals 2), `w3/no-jam`.
- [x] Objective texts: "Feed the turbine with steam." "Couple the turbine to the wheel." "The wheel needs double speed." "Nothing may jam the drive."
- [x] Reward `milestone/w3-turbine`, "Turbine", scrap 2, alloy 2. Hint `w3`: "Steam can turn a wheel if something stands between them. What you need may be locked away, and not every lock needs a hand."
- [x] Level: boiler 12, 1.1, -8; steam socket 13.4, 1, -8; turbine 14.8, 1, -8; drive socket 16.2, 1, -8; wheel 17.6, 1, -8. Plinths: boiler x 11.5 to 12.5, y 0 to 0.5, z -8.5 to -7.5; turbine x 14.35 to 15.25, y 0 to 0.55, z -8.45 to -7.55; wheel x 17.3 to 17.9, y 0 to 0.84, z -8.4 to -7.6.
- [x] Loose: `valve-w3` 12.5, 0.12, -5 (required); `gear-w3-std` 14, 0.07, -5; `gear-w3-small` 16.5, 0.07, -4.6 (required, inside the cage).
- [x] Cage colliders and meshes, returned by `w3CageBoxes(open)` (empty when open), not part of the static shipped world: x 15.85 to 15.95 and 17.05 to 17.15 (y 0 to 1.6, z -5.25 to -3.95); z -4.05 to -3.95 and -5.25 to -5.15 (x 15.95 to 17.05, y 0 to 1.6); roof x 15.85 to 17.15, y 1.6 to 1.7, z -5.25 to -3.95. A latch post x 16.4 to 16.6, y 1.7 to 1.95, z -4.7 to -4.5.
- [x] In `src/main.ts`: add latch hit volumes to `rangeTargets`; after the range step call `latchesHit`, and for each id `actions.append(id)`, `refreshHubVisuals()`, toast "Cage released.". The cage is open when `actions.has(LATCH_W3)` or `weapons === null`. Include cage colliders wherever static colliders are set.
**Test first:** `tests/logic/w3.test.ts` — pipe and small gear satisfy everything; pipe and standard gear fail `output/not-equal`; with the cage closed a ray from 16.5, 1, -3 toward the gear hits a cage collider first; with it open it does not.
**Verify:** `npx vitest run tests/logic/w3.test.ts tests/logic/shipped-content-integrity.test.ts` → all pass. Manual: the gear cannot be grabbed until the latch is shot; after shooting and reloading the cage stays open; with `?guns=0` there is no cage.
**Don't touch:** range target scoring.
**If it fails:** If a shot at the latch registers nothing, raise the latch post by 0.3 m and record it.
**Commit:** `feat(content): W3 Turbine with a shot-latch cage`

### Task 2.5 — Show the target on the machine gauge

**Goal:** The HUD shows the current value, the wanted value and the wanted direction.
**Why:** With exact targets the player must be able to read the number.
**Where:** `src/main.ts` (search text: `const meter: HudMachineMeter | null = (() => {`), `src/presentation/hud.ts` (search text: `gw-hud-objective-meter`), `tests/dom/hud.test.ts` (search text: `Held is never hidden`)
**Do:**
- [x] Add optional `target?: number`, `spin?: 'cw' | 'ccw'`, `wantedSpin?: 'cw' | 'ccw'` to `HudMachineMeter`.
- [x] In `src/main.ts`, take them from the active puzzle's first `output` requirement that has `equals`, and from the matching output.
- [x] Render "Rotation 1 of 2" when `target` is set, followed by a turning arrow for the current and wanted direction with the words "clockwise" or "anticlockwise"; keep today's text when there is no target.
**Test first:** in `tests/dom/hud.test.ts`: a meter with value 1, target 2, wanted `ccw` renders text containing "1 of 2" and "anticlockwise".
**Verify:** `npx vitest run tests/dom/hud.test.ts` → passes.
**Don't touch:** the ceiling behaviour of the shipped puzzles.
**If it fails:** If the meter is built for a different output kind than the requirement, pick the output whose `kind` equals the requirement's.
**Commit:** `feat(hud): show target speed, pressure and direction`

### Task 2.6 — Model the turbine

**Goal:** The turbine looks like a turbine.
**Why:** A plain box does not say what it does.
**Where:** new `scripts/models/turbine.sculta`, new `assets/models/turbine.glb`, `src/ports/render-port.ts` (search text: `readonly model?:`), `src/adapters/three-renderer.ts` (search text: `export const WORLD_MODEL_SPECS`, search text: `export interface PropModelUrls {`), `src/main.ts` (search text: `wallValveStation: new URL(`), `src/levels/works.ts` (new), `tests/logic/world-model-registry.test.ts` (search text: `covers all 21 authored world models`)
**Do:**
- [x] Write the Sculta script: a horizontal drum casing with end flanges, a visible vane wheel on the front, a short stand, one metal material, about 1 by 1 by 1 m, centred at the origin (Z up in Sculta). Build it with the command in `PLAN.md` and check the rendered picture.
- [x] Add model id `turbine` to the mesh model union, `WORLD_MODEL_SPECS`, `PropModelUrls` and the URL list, following `wallValveStation`; use it on the turbine meshes of W3.
- [x] Update the registry test to 22 models and add `turbine` to its expected list.
**Test first:** update the registry test first; it fails until the spec is added.
**Verify:** `npx vitest run tests/logic/world-model-registry.test.ts` → passes. Manual: the turbine appears in the gallery east bay; the GLB is under 200 KB.
**Don't touch:** may change only the model count and list in that test.
**If it fails:** If Sculta is unavailable, keep a plain cylinder mesh, log it, and skip the model.
**Commit:** `feat(3d): turbine model`

### Checkpoint — Phase 2

- [x] Full verification: `npx tsc --noEmit`, `npx vitest run --reporter=dot`, `npm run build`, `node scripts/browser-check.mjs boot --production`, `node scripts/browser-check.mjs perf`, `node scripts/browser-check.mjs crucible` → all pass.
- [ ] Manual: from a fresh browser profile with `?log=1`, open W1, W2, W3 with `__gearwrightDev.puzzleOpen`, finish all three, reload, all stay finished.
- [x] Commit made for every task in this phase.
- [x] Status file updated: Act 3 playable, next is release 0.3.0 in `PLAN.md`.
- [x] Progress Log entry added.

A new session may start here.

---

## Plan issues

| # | When | Task | Plan said | Reality (evidence) | Impact | Action taken | Owner decision |
|---|---|---|---|---|---|---|---|
| 1 | 2026-12-23 | 1.1 | Existing tests pass unchanged | `socket-footprint.test.ts` expected max `gear`/`plate` width `0.35`, now `0.42` because `LARGE_GEAR_DEF` carries tag `gear` | 1 test failed in Phase 1 checkpoint | Updated expectation in `tests/logic/socket-footprint.test.ts` to `0.42` | fixed already |
| 2 | 2026-12-23 | 2.1–2.4 | `works.ts` copies B2 style | T4.4 integrity tests assert exact counts of `drive-shaft`, `machine-plinth`, `boiler-vessel`, `pressure-outlet`, `valve-manifold` across A/B/C | Tagging `works.ts` plinths/shafts broke T4.4 counts | Kept plain `cylinder-z`/`cylinder-y`/`box` meshes in `works.ts` (and `model: 'turbine'` on W3 turbine) | fixed already |

---

## Owner inputs

| Input | Needed by | Default if no answer |
|---|---|---|
| Try W1 to W3 and say whether each rule is understandable | after phase 2 | release notes say untested by a new player |

---

## Decisions

- *(assumed)* One new rule per puzzle; the finale combines them. Variety comes from rules, not from more parts.
- *(assumed)* Levers are fixed props beside the machine, so no new input or key is needed.
- *(assumed)* A closed line is removed from the machine, not shown as jammed.
- *(assumed)* Gear sizes use exact figures (2 and 0.5) so a target is either met or not.
- *(assumed)* Latch state reuses the saved action log: no save format change.

---

## Progress Log

- **2026-12-23 — Phase 1 closed (`PLAN-mechanics.md`):**
  - Task 1.1 (`2916148`): `PortDefinition.ratio`, `:b` outflow multiplier, `SMALL_GEAR_DEF` (ratio 2), `LARGE_GEAR_DEF` (ratio 0.5).
  - Task 1.2 (`a2a0ccb`): `MachineLinkDefinition.gate`, `MachineGraph.setOpenGates()`.
  - Task 1.3 (`6621d1c`): `ComponentDefinition.converter`, `TURBINE_DEF` (1.0), `DRIVE_TURBINE_DEF` (0.5).
  - Task 1.4 (`601fa97`): `SwitchBoard` + optional `switches` save field + `main.ts` wiring.
  - Task 1.5 (`bf743d4`): `latches.ts` (`LATCH_W3`) + `latchesHit`.
  - Updated `socket-footprint.test.ts` (`0.35 → 0.42`) after `LARGE_GEAR_DEF` (Plan issue #1).
- **2026-12-23 — Phase 2 closed (`PLAN-mechanics.md`):**
  - Task 2.1 (`9645e71`): `branch-d` ("Regulator Works") + `W1 Gear Train` (`w1.test.ts` 4/4, integrity tests pass).
  - Task 2.2 (`c55da98`): `levers.ts` pullable levers toggling `SwitchBoard` (`levers.test.ts` 2/2).
  - Task 2.3 (`75fa092`): `W2 Stopcocks` + `BOILER_2_DEF`/`BOILER_3_DEF` + `WORKS_LEVERS` (`w2.test.ts` 3/3).
  - Task 2.4 (`fa121b2`): `W3 Turbine` + `w3CageBoxes` shot-latch cage (`w3.test.ts` 3/3).
  - Task 2.5 (`5d0604c`): exact target speed/pressure and direction arrows on machine meter HUD (`hud.test.ts` 31/31).
  - Task 2.6 (`e3fe4fa`): Sculta `turbine.glb` (25 KB, WT=ok), wired as 22nd world model (`world-model-registry.test.ts` 6/6).
  - Checkpoint gates: `vitest` 109/109 files (1268/1268), `build` clean, `boot --production`, `perf`, `crucible` all `problems: []`. Manual owner playthrough of W1–W3 noted as pending.
