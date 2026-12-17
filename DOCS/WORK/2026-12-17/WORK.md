# WORK — 17/12/2026

**Goal (owner request):** improve the game with proper physics and mechanics — the
containers, boxes and the added Crucible puzzle were reported as "too sloppy". Research
first, one structured plan, follow it, keep logging.

**Plan:** `DOCS/WORK/2026-12-17/PLAN.md` (moved here when this pass closed; written at
the start of the pass with the research findings table and phases 0–5).
**Research note:** `DOCS/CONTEXT/PHYSICS-MECHANICS.md` (findings, measurements,
sources).
**Constraint honoured:** every change is inside this project folder (`E:\gearwright`);
no push; no rigid-body engine (ADR-004 stands).

## Summary

| Phase | Result |
|---|---|
| 0 — close the 27/10 forge pass | Verified the committed forge check; found and repaired three harness defects; wrote the missing 27/10 work log and README row. `forge` → `problems: []`. |
| 1 — physics core | Yaw-aware SAT + circle geometry; `KinematicPhysics` now has a round capsule footprint, correct de-penetration, true oriented carryables and an oriented static query. |
| 2 — carry/rest mechanics | `ManipulationSystem` and `SnapSystem` use true yawed footprints for blocking, rotation, carry sweep, support and the player collider; carried parts now stop against other loose parts. |
| 3 — Crucible arithmetic | Shared bridge counted once in `MachineGraph`; C3 route C reads 1/1, ceiling 1.5, ports spread 1.2 m apart; tests, harness, comments updated. |
| 4 — Crucible visuals | New `cylinder-y` world-mesh kind; tanks/vessels/outlets draw as vertical cylinders, crank shafts as bars, header stays a box. |
| 5 — verification & docs | Full checks, work log, research note, status/README updates, plan moved, temp files removed. |

## Phase 0 — the 27/10 forge check

- Baseline re-run (`node scripts/browser-check.mjs forge`) was **red**:
  `problems: ["forge: the materials were not spent (panel [])"]`, `autosaved: false`,
  `reload.loaded: false`, even though the save itself worked. Three defects:
  1. `__probe.hud()` exposed `upgradeRows` but not the material panel rows, so the
     scenario compared `[]` with `[]`. Added `materials` (one `{ text, hidden }` per
     `.gw-hud-material`, kind and count joined with a space).
  2. `forgeOnce` called `save.save('autosave', …)` with no `[save] autosave written`
     log line, so the check's autosave assertion could not see it. Added the line.
  3. The reload assertion regex was double-escaped (`/\\[save\\] loaded autosave/`).
     Fixed to `/\[save\] loaded autosave/`.
- Re-run after repair: `problems: []`, materials spent (`materialsAfter` empty),
  `autosaved: true`, `loaded: true` (upgrade level and interaction range restored).
- Wrote `DOCS/WORK/2026-10-27/WORK.md` (reconstructed from commits `d9f5d18` and
  `92ff958` plus the 17/12 re-runs) and added the 27/10 row to `DOCS/README.md`.

## Phase 1 — physics core

- `src/core/geometry.ts`: added `obbOverlapsXZ`, `obbOverlapsAabb`, `obbOverlapsObb`
  (2D SAT on the four edge normals + Y interval; yaw convention matches Three.js
  `rotation.y`: local +X → (cos, −sin), local +Z → (sin, cos)), `circleOverlapsBox`,
  `circleOverlapsOrientedBox`, `writeObbFootprintPoints` (4 inset corners + centre).
  `rotatedHalfExtents` kept for conservative volumes (interaction volumes, snap padding).
- `src/ports/physics-port.ts`: new `OrientedBox`; optional `isOrientedBoxBlocked` and
  `setCarryableBoxes` (optional so existing test fakes compile and fall back to AABB).
- `src/adapters/kinematic-physics.ts`:
  - capsule overlap/support/head clamp/step-up/first-overlap use the circle footprint;
  - `depenetrate` rewritten: per-axis candidates are "distance to clear the face" with
    the sign that moves away from it; yawed solids resolve in their local frame and the
    push is rotated back to world. (The old code swapped the signs on all six axes and
    ran four iterations, driving an embedded capsule deeper.)
  - internal solids include oriented carryables (`setCarryableBoxes`); static AABBs are
    yaw-0 solids; `tryStepUp` requires the stepped collider to be under the ahead
    footprint.
- Tests: `tests/logic/geometry.test.ts` (new, 9 cases) and 6 new cases in
  `tests/logic/kinematic-physics.test.ts` (circle clears a corner; depenetration exits
  to the nearest face / up out of the floor; yawed carryable pass where its inflated
  AABB blocks; `isOrientedBoxBlocked` true/false around a 45° valve).

## Phase 2 — carry and rest mechanics

- `src/gameplay/manipulation-system.ts`:
  - `staticBlocked` uses `physics.isOrientedBoxBlocked` (AABB fallback);
  - `advanceAlong` checks static geometry **and** other parts (OBB vs OBB), so a carried
    part stops against a resting part instead of sweeping through it;
  - `poseBlocked`, `tryYaw`, `overlapsOtherCarryable` use true OBBs (rotation is refused
    if it would turn into another part);
  - `supportTopBelow` probes the true rotated footprint (4 inset corners + centre via
    `writeObbFootprintPoints`) and uses `obbOverlapsXZ` for part-on-part support;
  - `publishColliders` prefers `setCarryableBoxes` with live center/half/yaw; AABB
    fallback kept.
- `src/gameplay/snap-system.ts`: `assignedPoseBlocked` uses `isOrientedBoxBlocked`
  (fallback AABB).
- Tests: 3 new cases in `tests/logic/manipulation-system.test.ts` (carried crate stops
  against a resting tall crate; a valve rotates past a corner that its inflated AABB
  would clip; a falling gear does not rest on the empty corner of a diagonal plank) and
  1 new case in `tests/logic/snap-system.test.ts` (oriented query used when the port
  provides it).

## Phase 3 — Crucible arithmetic and layout

- `src/game-state/machine-graph.ts` `deriveEdges`: dedupe the `from → bridge` flow edge
  per `(carrier, from node, bridge node)`; keep one `bridge → to` edge per declared
  link. One part in one socket transmits the source once. (P3's and B3's cross-runs also
  read 1   per consumer now; their ceilings 3 and 2.5 still accept every valid build. B1's
  two separate sockets still sum to 2.) New graph test in `tests/logic/machine-graph.test.ts`
  asserts C3 route C outputs `[1, 1]` and one inflow edge.
- `src/data/machines.ts` C3: `maxOutput` 2.5 → **1.5**; comment rewritten.
  `src/data/puzzles/c3.ts`: comment rewritten (cross-run reads 1 per consumer; A+C/B+C
  take one consumer to 2 and trip the 1.5 ceiling).
- `src/levels/branch-c.ts`: C3 route ports spread from x 15.9/16.8/17.7 to
  **15.6/16.8/18.0** (1.2 m apart on the 3.2 m header, so a valve's padded box cannot
  touch a neighbouring socket).
- `tests/logic/branch-c-crucible.test.ts`: explicit expectation change — the old test
  asserted route C alone reads 2 per consumer and called the 2.5 ceiling its basis; it
  now asserts 1 per consumer, and A+C asserts outputs `[1, 2]` plus `overpressure`.
  (This was the only assertion that encoded the double-count.)
- `scripts/browser-check.mjs` `scenarioCrucible`: C3 now asserts both consumers read 1
  on the cross-run alone (no warning), and stacking route A gives a 2 and
  `overpressure`.
- `DOCS/STATUS.md` / `DOCS/README.md`: old 2.5/2/3 claims corrected.

## Phase 4 — Crucible visuals

- `src/ports/render-port.ts`: `LabWorldMesh.kind` gains `'cylinder-y'`.
- `src/adapters/three-renderer.ts`: `cylinder-y` builds a `CylinderGeometry` with
  radius `min(sizeX, sizeZ)/2` and height `sizeY`, centred in the authored box.
- `src/levels/branch-c.ts`: `componentMesh` takes an optional kind. C1/C2/C3/CM-3 fixed
  meshes: boilers, vessels, outlets and tuyeres → `cylinder-y`; crank shafts →
  `cylinder-z`; headers stay `box`. Half-extents and colliders unchanged (presentation
  only).
- Visual check: the user should look at the room (`?log=1`, Branch C open) — the
  harness proves state, not composition; I did not take a new screenshot after the mesh
  change.

## Verification (real output)

- `npm run typecheck` — exit 0.
- `npx vitest run` — **67 files / 885 tests** passed (baseline 66 / 865: +9 geometry,
  +6 kinematic, +3 manipulation, +1 snap, +1 machine-graph, and the rest from updated
  expectations).
- `npm run build` — exit 0; `app` 326.85 kB (gzip 93.98), `three` 624.62 kB
  (gzip 158.35).
- `node scripts/browser-check.mjs forge` — exit 0, `problems: []` (was red at baseline).
- `node scripts/browser-check.mjs decoy` — exit 0, `problems: []`.
- `node scripts/browser-check.mjs crucible` — exit 0, `problems: []`; live C3 data:
  cross-run alone `state: running`, outputs cast 1 / quench 1, `warnings: []`; stacking
  route A: cast 2 / quench 1, `warnings: ["overpressure"]`.
- `node scripts/browser-check.mjs boot --production` — exit 0, `problems: []`.
- `node scripts/browser-check.mjs branch` — exit 0, **`problems: []`**; A/B 10/10 pairs,
  C 6/6 pairs, reload restored autosave (2/3 clues at that point), and the run ends with
  **A/B/C Complete, hub stage 3, 3/3 clues** (C1–CM-3 all played through, including the
  corrected C3 cross-run).

## Decisions and notes

- The old C3 test assertion was changed on purpose (it encoded the graph double-count,
  documented in `DOCS/WORK/2026-10-22/WORK.md` as "an arithmetic fact"). No other test
  assertion was weakened.
- Optional port methods were used for the new oriented queries so existing test fakes
  keep working; `KinematicPhysics` and the shipped composition use the oriented path.
- A carried part is not in the player's own collider set (unchanged); the part stays
  kinematic-solid in the world.
- Unrelated to this pass: the harness's `dockPair` report text `"socket": "No socket in
  range"` appears even when the pair attaches (existing report formatting); the C3
  machine state proved attachment. Left untouched.

## Temp files

Temporary logs/screenshots created during research and checks were removed; no changes
outside `E:\gearwright`.
