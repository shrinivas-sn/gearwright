# PLAN — solid boxes, honest flow, and the forge verified

**Written 17/12/2026.** Temporary file — moved into the work log when this closes.

**Goal:** make the physical side of the game actually physical — a round capsule that
slides cleanly, boxes that collide with their true footprint instead of a bloated
bounding box, carried parts that cannot pass through other parts, and parts that rest
on what is really under them. Then make the Great Crucible's puzzle arithmetic honest:
one part in one socket carries one unit of flow, so C3's "cross-run" is a real
one-part answer (1 to each consumer) instead of a doubled reading invented by a graph
quirk. Finally, close the 27/10 forge pass: its committed browser check currently
fails on three harness defects, so verify and repair it before building on it.

**Why:** the project owner reported the boxes/containers and the added puzzle as
"too sloppy" and asked for research, a structured plan, and a proper fix. A code read
found four concrete physics defects (below) and one graph double-count that the
previous pass had accepted as "an arithmetic fact" instead of fixing.

**What this changes:** `src/core/geometry.ts`, `src/ports/physics-port.ts`,
`src/adapters/kinematic-physics.ts`, `src/gameplay/manipulation-system.ts`,
`src/gameplay/snap-system.ts`, `src/game-state/machine-graph.ts`,
`src/data/machines.ts`, `src/data/puzzles/c3.ts`, `src/levels/branch-c.ts`,
`src/ports/render-port.ts`, `src/adapters/three-renderer.ts`, `src/main.ts`,
`scripts/browser-check.mjs`, `tests/`, `DOCS/`, `README.md`.

**Done means:** the physics defects have failing-first tests and pass; the C3
cross-run reads 1 per consumer; `typecheck`, the full suite, `build`, `forge`,
`decoy`, `crucible`, `boot --production` and `branch` are green (or any failure is
recorded with its real output); every pass is logged in `DOCS/WORK/2026-12-17/WORK.md`
and `DOCS/STATUS.md`.

**Out of scope:** a rigid-body engine (ADR-004 stays: kinematic, deterministic,
no solver); new branches or puzzles; the snap-assist sign-off (still an owner
decision); changing validation semantics beyond the one graph bug fix.

---

## Research findings (facts checked 17/12/2026)

| # | Finding | Source / measurement | Fix |
|---|---|---|---|
| 1 | **The player "capsule" is a square AABB.** `capsuleOverlapsAt` tests `x±r, z±r`, so the 0.32 m capsule reaches 0.453 m into a corner (41% more) and snags where a round body would clear. | `src/adapters/kinematic-physics.ts` `capsuleOverlapsAt`, `supportTopUnder`, `clampHead`, `firstOverlap`; standard character controllers use a capsule/rounded footprint (PhysX, Unity CharacterController, Godot) | Circle-vs-box footprint in XZ for overlap, support, head clamp and depenetration |
| 2 | **`depenetrate` pushes in the wrong direction.** For an overlap on +X it computes `maxX - min.x` (the distance to push −X) but applies it with `sign: +1`; the same swap exists on all six axes. It then runs 4 iterations, so an embedded capsule oscillates deeper. | `src/adapters/kinematic-physics.ts` `depenetrate` | Correct MTD per axis (push out, never in) and circle-aware local-frame push; test embeds a capsule and asserts it exits to the nearest face |
| 3 | **A yawed part collides as its inflated AABB.** A 0.6 × 0.24 m valve at 45° becomes a 0.594 × 0.594 m square: 0.353 m² vs its true 0.144 m² (2.45×). It cannot rotate near a machine, cannot be released in gaps it fits, and blocks where it isn't. | `src/core/geometry.ts` `rotatedHalfExtents`; used by `ManipulationSystem.poseBlocked/tryYaw/advanceAlong` and `SnapSystem.assignedPoseBlocked` | 2D SAT (oriented box vs AABB / vs oriented box), yaw-only rotation (Y axis), with Y interval check |
| 4 | **A carried part passes through other loose parts.** `followHold`/`advanceAlong` only ask `physics.isBoxBlocked` (static colliders); part-vs-part overlap is checked only when releasing, so a held box sweeps through a resting box and then gets refused placement. | `src/gameplay/manipulation-system.ts` `advanceAlong`, `overlapsOtherCarryable` | Check other parts at every carry chunk (OBB vs OBB, Y overlap), feeding the same lift/slide recovery |
| 5 | **Rest/support uses the inflated AABB footprint.** Support rays sample the rotated-AABB, so a yawed thin part rests on empty air beside a floor edge, or ignores a real support under a corner. | `supportTopBelow` uses `rotatedHalfExtents` | Sample the true rotated footprint (4 corners + centre) and use OBB XZ overlap for part-vs-part support |
| 6 | **Carryable colliders for the player are inflated AABBs.** `publishColliders` publishes the rotated AABB. | `manipulation-system.ts` `publishColliders`; `ports/physics-port.ts` | Optional oriented carryable colliders (`setCarryableBoxes`), KinematicPhysics supports circle-vs-OBB |
| 7 | **A shared bridge sums the carrier twice.** In `MachineGraph.deriveEdges`, two links that share `viaSocketId` and the same `from` node emit two identical `from → bridge` edges, and BFS sums equal-hop contributions — so C3 route C reads **2** at each consumer from one valve. P3 and B3 share the same quirk. Physical truth: one part in one socket transmits the source once; each declared link routes that value to its `to` node. | `src/game-state/machine-graph.ts` `deriveEdges` + `deriveMachine`; `DOCS/WORK/2026-10-22/WORK.md` records the "arithmetic fact" | Deduplicate the `from → bridge` edge per `(carrier, from, bridge)`; keep one `bridge → to` edge per link. Then C3 C alone = 1/1, A+B = 1/1, A+C = 2 at cast → ceiling **1.5** |
| 8 | **C3's three socket trigger volumes nearly touch.** Ports at x 15.9 / 16.8 / 17.7 with ±0.4 m volumes leave 0.1 m gaps, and a valve's padded detection box (±0.42 m) can touch two sockets at once. | `src/levels/branch-c.ts` `C3_ANCHORS`, `C3_SOCKETS` | Spread the ports 1.2 m apart on the same 3.2 m header (15.6 / 16.8 / 18.0) |
| 9 | **27/10 forge check fails as committed.** `problems: ["forge: the materials were not spent (panel [])"]`; `__probe.hud()` has no `materials` list; `forgeOnce` writes an autosave with no `[save] autosave written` log line; `reload.loaded` regex is double-escaped (`\\[save\\]`). | ran `node scripts/browser-check.mjs forge` on 17/12/2026 | Add `materials` to the probe, log the forge autosave, fix the regex |
| 10 | **Crucible fixed machines are plain coloured cubes.** In the room screenshot the boiler, vessel and outlets read as stacked crates. | `.tmp-shots/crucible-c1.png` (17/12/2026) | Add `cylinder-y` to the world mesh contract and draw tanks/vessels/outlets as vertical cylinders, shafts as round bars |

### Research references

- PhysX Character Controllers (step offset, auto-stepping, shape choice):
  https://nvidia-omniverse.github.io/PhysX/physx/latest/docs/CharacterControllers.html
- Unity Character Controller reference (skin width, step offset, capsule shape):
  https://docs.unity.com/en-us/engine/6000.3/manual/physics-section/physics-overview/character-control-section/class-character-controller
- Forge3D Character Controller (collide-and-slide, capsule vs rigid body):
  https://docs.forge3d.dev/physics/character-controller
- 2D SAT for oriented rectangles (four axes: two per rectangle):
  https://dev.to/pratyush_mohanty_6b8f2749/the-math-behind-bounding-box-collision-detection-aabb-vs-obbseparate-axis-theorem-1gdn
- Physics-simulation bounding volumes (SAT projection formula for OBBs):
  https://learn.physics-simulation.org/examples/bounding_volumes.html

---

## Rules for every task

- L1 (`src/game-state/`) never imports `three` or touches the DOM.
- Presentation reads derived state; it never computes a rule.
- Every new rule ships with a logic test that fails against the old code.
- L2 (`gameplay/`) talks to physics only through `PhysicsPort`. New port methods are
  **optional** so existing test fakes keep compiling and fall back to AABB.
- Determinism: no `Math.random`, no wall-clock in simulation maths.
- Never loosen an existing assertion to make a new change pass; if an expectation is
  wrong by the new rule, change it explicitly and say so in the work log.
- Commits are one intent each, lowercase prefix (`physics:`, `carry:`, `graph:`,
  `branch-c:`, `harness:`, `docs:`), body explains *why*.
- `DOCS/STATUS.md` is updated at each checkpoint; the work log is
  `DOCS/WORK/2026-12-17/WORK.md`.

## Failure handling

| Situation | Do this |
|---|---|
| A browser scenario fails for a harness reason | Record the real output, fix the harness cause if it is one (as in finding 9), never mark the check passed |
| A physics test breaks an existing expectation | Decide whether the old expectation encoded the bug; if so update it in the same commit with a note, otherwise fix the code |
| The graph dedupe breaks P3/B3/C3 completion tests | Check the accepted builds; fix the expectation only where the value assertion encoded the double-count |
| A check needs more than 3 attempts | Stop, record the real output in the Progress Log, continue with the next independent task |
| Owner-only decisions | None in this plan (snap-assist stays untouched) |

---

## Phase 0 — close the 27/10 forge pass

**Purpose:** the previous session's committed work has a red browser check; verify
what is true before adding to it.

### Task 0.1 — make the forge check measure what it claims

**Where:** `scripts/browser-check.mjs` (`PROBE_SOURCE` `hud()`, `scenarioForge`),
`src/main.ts` (`forgeOnce`)
**Do:**
- [x] Add `materials` to `__probe.hud()`: every `.gw-hud-material` row as `{ text, hidden }`.
- [x] In `forgeOnce`, log `[save] autosave written (forge trigger)` when the autosave succeeds
      (mirrors the puzzle-completed trigger and the clue-discovery trigger).
- [x] Fix `reload.loaded` from `/\\[save\\] loaded autosave/` to `/\[save\] loaded autosave/`.
- [x] Re-run `node scripts/browser-check.mjs forge` → `problems: []`.
**Verify:** `node scripts/browser-check.mjs forge` exits 0 with `problems: []` and
`reload.loaded: true`.
**Commit:** `harness: make the forge check read the materials it spends`

### Task 0.2 — record the 27/10 work log

**Where:** `DOCS/WORK/2026-10-27/WORK.md` (new), `DOCS/README.md`
**Do:**
- [x] Write the 27/10 work log from the committed forge/decoy work (what shipped,
      measured results, what was left open, and the three harness defects this pass found).
- [x] Add the 27/10 row to `DOCS/README.md`.
**Verify:** the work log numbers match the commits and the re-run check.
**Commit:** `docs: log the 27/10 forge pass and its three check defects`

### Checkpoint — Phase 0
- [x] `forge` green; `decoy` still green; docs recorded.

---

## Phase 1 — physics core

### Task 1.1 — yaw-aware geometry in `core/geometry.ts`

**Where:** `src/core/geometry.ts`, `tests/logic/geometry.test.ts` (new or extend)
**Do:**
- [x] Add pure 2D SAT helpers for a yaw-rotated box (rotation about Y, same convention as
      Three.js `rotation.y`): `obbOverlapsAabb`, `obbOverlapsObb`, `obbOverlapsXZ`
      (XZ only, for support), `obbFootprintPoints` (4 corners + centre), and
      `circleOverlapsBox` (circle vs AABB in XZ).
- [x] Keep `rotatedHalfExtents` (interaction volumes and snap padding still use the AABB).
**Test first:** `tests/logic/geometry.test.ts` — a 45° thin box does NOT overlap a point
its inflated AABB would cover; it DOES overlap a point its true rotated footprint covers;
a circle of radius r clears a corner at distance r but not r−ε.
**Verify:** `npx vitest run tests/logic/geometry.test.ts` green.
**Commit:** `physics: yaw-aware box and circle overlap maths`

### Task 1.2 — KinematicPhysics: round capsule, honest depenetration, oriented carryables

**Where:** `src/adapters/kinematic-physics.ts`, `src/ports/physics-port.ts`,
`tests/logic/kinematic-physics.test.ts`
**Do:**
- [x] Replace the square footprint in `capsuleOverlapsAt`, `supportTopUnder`, `clampHead`,
      `firstOverlap` with a circle-vs-solid XZ test (yaw-aware; AABB solids are yaw 0).
- [x] Rewrite `depenetrate` with the correct MTD per axis (push out, never in), in the
      solid's local frame for oriented boxes, transforming the push back to world.
- [x] `tryStepUp`: require the stepping collider to overlap the ahead footprint (not any
      low box in the room) and use the circle test.
- [x] Add optional port methods: `isOrientedBoxBlocked(center, halfExtents, yaw)` and
      `setCarryableBoxes(boxes)`. KinematicPhysics implements both; `solids` is now the
      union of static AABBs and carryable OBBs.
**Test first:** new cases in `kinematic-physics.test.ts`:
  - capsule clears a corner at radius distance (square footprint would block);
  - embedded capsule is pushed OUT to the nearest face (asserted against the old code
    failing: +X push exits to x = box.max.x + r, not deeper in);
  - a yaw-rotated carryable lets the capsule pass beside its long axis where its AABB
    would block;
  - `isOrientedBoxBlocked` is true for a true overlap and false in the corner empty of a
    45° rotated valve's AABB.
**Verify:** `npx vitest run tests/logic/kinematic-physics.test.ts` green; full suite green.
**Commit:** `physics: round capsule, correct depenetration, oriented carryables`

---

## Phase 2 — box carry and rest mechanics

### Task 2.1 — ManipulationSystem: true footprints everywhere

**Where:** `src/gameplay/manipulation-system.ts`, `tests/logic/manipulation-system.test.ts`
**Do:**
- [x] Replace the AABB `isBoxBlocked` calls in `poseBlocked`, `tryYaw`, `advanceAlong` with
      a helper that uses `physics.isOrientedBoxBlocked` when present (fallback AABB) and
      also checks other carryables (OBB vs OBB, Y overlap).
- [x] `overlapsOtherCarryable` uses `obbOverlapsObb` (true yawed footprints).
- [x] `supportTopBelow`: ray samples from the true rotated footprint (corners inset + centre);
      other-part support uses `obbOverlapsXZ`.
- [x] `publishColliders`: use `physics.setCarryableBoxes` with live center/half/yaw; fall
      back to `setCarryableColliders` (AABB) when the port lacks it.
- [x] Keep the existing lift-then-slide recovery in `followHold`; part-vs-part blocks now
      trigger it too instead of passing through.
**Test first:** new cases in `manipulation-system.test.ts`:
  - carrying a part into a resting part is refused (no overlap at the end);
  - a yawed thin part can rotate where its inflated AABB would report blocked;
  - a yawed part released over a ledge rests on the real footprint, not its AABB;
  - two parts can stack and the bottom part can be carried away without the top floating.
**Verify:** `npx vitest run tests/logic/manipulation-system.test.ts` green.
**Commit:** `carry: collide, rotate and rest parts by their true footprint`

### Task 2.2 — SnapSystem assigned-pose check

**Where:** `src/gameplay/snap-system.ts`, `tests/logic/snap-system.test.ts`
**Do:**
- [x] `assignedPoseBlocked` uses `physics.isOrientedBoxBlocked` with the socket's `snapYaw`
      (fallback AABB).
- [x] Add a test with a non-zero `snapYaw` part that fits the socket but whose AABB would
      be blocked.
**Verify:** snap suite green.
**Commit:** `snap: judge the assigned pose by its true footprint`

---

## Phase 3 — the Crucible puzzle mechanics

### Task 3.1 — a shared bridge transmits once

**Where:** `src/game-state/machine-graph.ts`, `tests/logic/machine-graph.test.ts`,
`tests/logic/branch-c-crucible.test.ts`
**Do:**
- [x] In `deriveEdges`, deduplicate the `from → bridge` flow edge per
      `(carrier, from node, bridge node)` within a machine; keep every `bridge → to` edge.
      First link in sorted order supplies the edge's `transfer`/`conducts` (documented).
- [x] Add a graph test: two links sharing one socket and one source produce one bridge
      value and one contribution per `to` node, not a doubled one.
- [x] Update C3's test expectation: cross-run alone reads **1** at each consumer; A+C reads
      2 at cast / 1 at quench (plus a graph test in `machine-graph.test.ts`).
**Verify:** `npx vitest run tests/logic/machine-graph.test.ts tests/logic/branch-c-crucible.test.ts`.
**Commit:** `graph: count a shared bridge once, not once per declared link`

### Task 3.2 — C3 becomes an honest open-ended beat

**Where:** `src/data/machines.ts` (C3 `maxOutput`), `src/data/puzzles/c3.ts`,
`src/levels/branch-c.ts` (port spacing), `scripts/browser-check.mjs` (`scenarioCrucible`),
`DOCS/CONTEXT/ARCHITECTURE.md` if its §6/C3 wording states 2.5
**Do:**
- [x] Set C3 `maxOutput: 1.5` (one feed per consumer is right; a second run on a consumer
      over-pressurises it). Update comments/objective text so they describe the real rule.
- [x] Spread C3's three route ports 1.2 m apart on the header (x 15.6 / 16.8 / 18.0).
- [x] Update `crucible` scenario: cross-run alone → both consumers **1**, no warning;
      stacking route A → cast **2** (quench 1) and `overpressure`.
- [x] Update any other doc/test that states C3's old 2.5 / 2 / 3 numbers.
**Verify:** `npx vitest run tests/logic/branch-c-crucible.test.ts`,
`node scripts/browser-check.mjs crucible` → `problems: []`.
**Commit:** `branch-c: make the slag cross-run an honest one-part answer`

---

## Phase 4 — the Crucible reads as machinery

### Task 4.1 — vertical cylinders for tanks and vessels

**Where:** `src/ports/render-port.ts`, `src/adapters/three-renderer.ts`,
`src/levels/branch-c.ts`
**Do:**
- [x] Add `'cylinder-y'` to `LabWorldMesh.kind`; renderer builds a `CylinderGeometry`
      (radius from min(x,z)/2, height sizeY) centred in the authored box.
- [x] Branch C's fixed components draw as: boiler/vessel/outlet → `cylinder-y`; crank
      shaft → `cylinder-z`; header → box. The primitives' authored half-extents and
      colliders do not change.
- [x] Add a tiny test for the mesh kind/geometry dimensions if a renderer test exists;
      otherwise a pure data test that branch C's fixed meshes carry the expected kinds.
**Verify:** suite + build green; check the `crucible` screenshot again.
**Commit:** `branch-c: draw the Crucible's tanks and vessels as machinery`

---

## Phase 5 — verification, docs, close

### Task 5.1 — full verification and work log

**Do:**
- [x] `npm run typecheck`, `npx vitest run` (record file/test counts), `npm run build`
      (record sizes).
- [x] Live: `forge`, `decoy`, `crucible` (dev), `boot --production`, `branch` (dev).
- [x] `DOCS/WORK/2026-12-17/WORK.md`, `DOCS/CONTEXT/PHYSICS-MECHANICS.md` (research note
      with the findings table and measurements), `DOCS/STATUS.md` (shipped state + next up),
      `DOCS/README.md` row for 17/12.
- [x] Move this plan into the work folder (`DOCS/WORK/2026-12-17/PLAN.md`) and remove
      root `PLAN.md` (or keep root pointing at it if work remains).
**Verify:** all listed commands recorded with real output.

### Checkpoint — final
- [x] All checks green or failures recorded.
- [x] Docs/logs point at what is true.
- [x] Commits made (local only; no push).

---

## Progress Log

*(Append only. Never rewrite an entry — if it turned out wrong, add a new one saying so.)*

### planning — 17/12/2026
Done:       Recap; read the physics, carry, snap, graph and level code; ran the
            committed `forge` check (red: materials probe missing, autosave log missing,
            reload regex double-escaped) and `decoy` (green); captured Crucible
            screenshots; wrote this plan and the research findings table.
Verified:   `npm run typecheck` exit 0; `npx vitest run` → 66 files / 865 tests;
            `npm run build` exit 0; `node scripts/browser-check.mjs forge` → 1 problem;
            `node scripts/browser-check.mjs decoy` → `problems: []`.
Next:       Task 0.1 — repair the forge check.

### Phase 0 — 17/12/2026
Done:       Added `materials` to `__probe.hud()`; logged the forge autosave; fixed the
            reload regex. Wrote `DOCS/WORK/2026-10-27/WORK.md` and its README row.
Verified:   `node scripts/browser-check.mjs forge` → exit 0, `problems: []`,
            `autosaved: true`, `loaded: true`; `decoy` → `problems: []`.
Next:       Phase 1 (geometry).

### Phase 1 — 17/12/2026
Done:       `core/geometry.ts` SAT + circle helpers; `KinematicPhysics` circle footprint,
            correct de-penetration, oriented carryables, `isOrientedBoxBlocked`;
            optional port methods.
Verified:   `npx vitest run tests/logic/geometry.test.ts tests/logic/kinematic-physics.test.ts`
            → 40 tests; `npm run typecheck` exit 0.
Next:       Phase 2 (carry/snap).

### Phase 2 — 17/12/2026
Done:       ManipulationSystem true-footprint blocking/rotation/carry sweep/support/
            carryable publication and part-vs-part carry blocking; SnapSystem oriented
            assigned-pose test; new tests.
Verified:   `npx vitest run tests/logic/manipulation-system.test.ts tests/logic/snap-system.test.ts`
            → 82 tests (62 + 20); full suite 884 tests later green.
Next:       Phase 3 (graph and C3).

### Phase 3 — 17/12/2026
Done:       `MachineGraph.deriveEdges` dedupes `from → bridge` inflow per
            `(carrier, from, bridge)`; C3 `maxOutput` 1.5; route ports 15.6/16.8/18.0;
            c3 comment/text, crucible test + harness assertions updated; docs
            corrections. Old C3 test expectation changed on purpose (it encoded the
            double-count). B3 ceiling 2.5 left as is (its A+C sum is genuinely 2).
Verified:   `npx vitest run tests/logic/branch-c-crucible.test.ts` → 14 tests;
            `node scripts/browser-check.mjs crucible` → `problems: []`, C3 live:
            cross-run 1/1 no warning; A+C cast 2 / quench 1 + `overpressure`.
Next:       Phase 4 (cylinder meshes).

### Phase 4 — 17/12/2026
Done:       `'cylinder-y'` added to `LabWorldMesh.kind` and the renderer; branch C fixed
            tanks/vessels/outlets draw as vertical cylinders, crank shafts as bars,
            header as box; colliders/half-extents unchanged.
Verified:   `npm run typecheck` exit 0; `npx vitest run` → 67 files / 885 tests;
            `npm run build` exit 0. No new screenshot taken after the mesh change.
Next:       Phase 5 (verification, docs, close).

### Phase 5 — 17/12/2026
Done:       Full checks run; work log, research note, STATUS, README row written; plan
            moved to `DOCS/WORK/2026-12-17/PLAN.md`; temp files deleted.
Verified:   typecheck exit 0; 885 tests; build exit 0; `forge`, `decoy`, `crucible`,
            `boot --production` and `branch` → `problems: []`; `branch` ends A/B/C
            Complete, hub stage 3, 3/3 clues.
Next:       Close; owner to look at the Crucible room and decide the next upgrade.
