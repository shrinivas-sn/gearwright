# PHYSICS & MECHANICS — research note (17/12/2026)

**Question:** the project owner reported the containers, boxes and the new Crucible
puzzle as "too sloppy" and asked for research-backed physics and mechanics. This note
records what was measured in the shipped code, what the standard references say, and
what was changed. It is the evidence behind `DOCS/WORK/2026-12-17/WORK.md`.

Architecture stays as it is: **ADR-004** (custom kinematic physics, no solver, no
impulses, deterministic). The pass fixes shape tests and arithmetic — it does not
replace the physics engine.

## Findings and fixes

| # | Finding (measured 17/12/2026) | Why it is wrong | Fix |
|---|---|---|---|
| 1 | **The player "capsule" is a square AABB.** `KinematicPhysics.capsuleOverlapsAt` tested `x ± r, z ± r`. Radius 0.32 m reached 0.453 m into a corner (41% larger than a round body). | Character controllers use a capsule/rounded footprint. A square snags on corners where a person slides past. | Circle-vs-solid XZ test in overlap, support, head clamp, step-up and de-penetration (`core/geometry.ts` `circleOverlapsOrientedBox`). |
| 2 | **`depenetrate` pushed the wrong way.** For a +X overlap it computed the distance to clear −X (`maxX − minX`) but applied it with `sign: +1`; the swap existed on all six axes, and 4 iterations drove an embedded capsule deeper. | The minimum-translation vector must move *away* from the nearest face. | Rewritten per-axis candidates (distance to clear each face + its sign), computed in the solid's local frame for yawed boxes and rotated back; test embeds a capsule and asserts it exits to the nearest face. |
| 3 | **A yawed box collided as its inflated AABB.** A 0.6 × 0.24 m valve at 45° becomes a 0.594 × 0.594 m square: 0.353 m² vs its true 0.144 m² (2.45×). | A yaw-only box's true footprint is smaller; the inflated box blocks where nothing is, so parts could not rotate near machines or be released in gaps they fit. | 2D separating-axis test (4 axes: 2 per rectangle) in XZ plus a Y interval test (`obbOverlapsAabb`, `obbOverlapsObb`, `obbOverlapsXZ`). Rotation convention matches Three.js `rotation.y`. |
| 4 | **A carried part passed through other loose parts.** `followHold`/`advanceAlong` queried only `isBoxBlocked` (static colliders); part-vs-part was checked only on release. | Two boxes cannot share the same space mid-carry. | Every carry chunk checks static *and* other parts (`obbOverlapsObb`), feeding the existing lift/slide recovery. |
| 5 | **Rest/support sampled the inflated AABB.** `supportTopBelow` shot rays from rotated-AABB points and used AABB overlap for part-on-part support. | A diagonal thin part could rest on air its inflated corner touched, or miss the real support under a corner. | Probe points follow the true footprint (`writeObbFootprintPoints`: 4 inset corners + centre); part-on-part support uses `obbOverlapsXZ`. |
| 6 | **Carryable colliders for the player were inflated AABBs.** `publishColliders` sent rotated AABBs. | The player was stopped by empty corner space beside a rotated part. | Optional `PhysicsPort.setCarryableBoxes` (oriented boxes); `KinematicPhysics` tests circle vs OBB; AABB fallback kept for test fakes. |
| 7 | **A shared bridge summed the carrier twice.** `MachineGraph.deriveEdges` emitted one `from → bridge` flow edge per declared link; BFS sums equal-hop contributions, so C3's route C alone read **2** at each consumer from one valve (same quirk in P3/B3). | One part in one socket transmits the source once. Each declared link only routes that value to its `to` node. | Deduplicate the inflow edge per `(carrier, from, bridge)`; keep one outflow edge per link. C3 C alone = 1/1, A+B = 1/1, A+C = 2 at cast → ceiling **1.5**. |
| 8 | **C3's route ports nearly touched.** x 15.9 / 16.8 / 17.7 with ±0.4 m socket volumes left 0.1 m gaps. | A 0.6 m valve plus its 0.12 m detection padding could engage a neighbouring socket. | Ports spread 1.2 m apart on the 3.2 m header: 15.6 / 16.8 / 18.0. |
| 9 | **The 27/10 forge check failed as committed.** `problems: ["forge: the materials were not spent (panel [])"]`; `__probe.hud()` had no `materials`; `forgeOnce` autosaved with no `[save] autosave written` log line; `reload.loaded` regex was double-escaped. | The check could never pass. | Added `materials` to the probe, logged the forge autosave, fixed the regex; re-run green. |
| 10 | **Crucible fixed machines were plain cubes.** Boiler, vessel and outlets read as stacked crates in the room screenshot. | Presentation did not say "tank / vessel / outlet". | Added `cylinder-y` to `LabWorldMesh.kind`; tanks/vessels/outlets draw as vertical cylinders, crank shafts as `cylinder-z`, header stays a box. Colliders and half-extents unchanged. |

## References

- PhysX Character Controllers — step offset, auto-stepping, shape choice:
  https://nvidia-omniverse.github.io/PhysX/physx/latest/docs/CharacterControllers.html
- Unity Character Controller — skin width, step offset, capsule shape:
  https://docs.unity.com/en-us/engine/6000.3/manual/physics-section/physics-overview/character-control-section/class-character-controller
- Forge3D Character Controller — collide-and-slide, capsule vs rigid body:
  https://docs.forge3d.dev/physics/character-controller
- 2D SAT for oriented rectangles (four axes):
  https://dev.to/pratyush_mohanty_6b8f2749/the-math-behind-bounding-box-collision-detection-aabb-vs-obbseparate-axis-theorem-1gdn
- Physics-simulation bounding volumes (SAT projection formula for OBBs):
  https://learn.physics-simulation.org/examples/bounding_volumes.html

## Numbers checked

- Valve 0.6 × 0.24 m at 45°: true area 0.144 m², inflated AABB 0.353 m² (2.45×).
- Capsule radius 0.32 m: square corner reach 0.453 m (1.414× radius).
- C3 ceiling arithmetic: A+B → 1/1; C → 1/1; A+C → 2 at cast / 1 at quench (`overpressure` at 1.5); B+C → 1 at cast / 2 at quench.
- B1's two parallel sockets still sum to 2 (two separate bridges, not one) — no change.
- P3's and B3's cross-runs also read 1 per consumer now; their ceilings (3 and 2.5) still accept every valid build.
