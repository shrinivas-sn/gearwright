# Project Status — Gearwright

**Branch:** `main` | **Date:** 2026-12-19 | **Phase:** Post-Overhaul · Sculta 3D models, Snap Assist bands, Forge 3rd upgrade, Hazards, Range targets, Interactable preservation
**Worktree:** `E:\gearwright` · **Status:** `DOCS/STATUS.md` (index `DOCS/README.md`; log + numbers `DOCS/WORK/2026-12-17/WORK.md`; previous pass `DOCS/WORK/2026-10-27/WORK.md`; research note `DOCS/CONTEXT/PHYSICS-MECHANICS.md`; text moved out `DOCS/WORK/archive.md`)
**Live:** https://shrinivas-sn.github.io/gearwright/ · **Repository:** https://github.com/shrinivas-sn/gearwright

## Shipped state

- **19/12/2026 `WeaponSystem` bullet `range` clipping fix (`v0.1.18`):**
  - **Root cause (`src/gameplay/weapon-system.ts`):** `WeaponSystem.stepBullets()` swept static raycasts and `HitVolume` tests against the full `segmentLength` even when `bullet.range - bullet.travelled < segmentLength`, letting bullets overshoot their authored `range` by up to one step (3.17 m for the shotgun, 5.5 m for the AR, 10 m for the sniper at 30 Hz). It also checked `bullet.travelled > bullet.range` only after advancing, keeping bullets alive an extra step when `travelled === range` or when `range <= 0`.
  - **Fix (`src/gameplay/weapon-system.ts`):** Computed `remainingRange = bullet.range - bullet.travelled` at the top of `stepBullets()` (deactivating when `!(remainingRange > 0)`), clamped `maxCheckDistance = Math.min(segmentLength, remainingRange)` for `castRay()`, `bestDistance`, and `HitVolume` checks, and deactivated bullets on miss when `segmentLength >= remainingRange` so exact-range hits still register inclusively without overshooting or lingering.
  - **Tests:** Added 5 regression tests in `tests/logic/weapon-system.test.ts` (`WeaponSystem — bullet range clipping`: world wall past range, AABB/OBB volumes past range, exact-range boundary hits for world and volume, `range: 0` immediate expiry with 0 `castRay` calls, and exact-multiple deactivation — confirmed red before implementation: 4 failed / 50 passed).
  - **Verification (19/12/2026):** `tsc --noEmit` clean · **Tests** **81 files / 963 tests** passing · **Build** clean (`index-CNdwy36P.js` 341.30 kB / gzip 98.58 kB, `three-DReziidc.js` 624.62 kB / gzip 158.35 kB, `gltf-character-C_8ViGwd.js` 11.99 kB / gzip 4.30 kB, `gltf-props-CFdQCSIO.js` 2.06 kB / gzip 0.91 kB) · live Chrome `guns --production`, `sandbox`, and `boot --production` all `problems: []` (`[range] target/range-mid hit #1 (total 1)`, `steamJetB` `deltaX: -1.35`, `movingPressC` `deltaX: -0.7`).
- **19/12/2026 `WeaponSystem` exact-distance tie ordering fix & `CharacterRig.dispose()` audit (`v0.1.17`):**
  - **Root cause (`src/gameplay/weapon-system.ts`):** `WeaponSystem.stepBullets()` called `segmentBoxEntry()` and `segmentOrientedBoxEntry()` (both inclusive: `enter <= maxDistance`) without checking `bestNormal !== null && hit.distance >= bestDistance`. When a loose part or range target sat at the exact same distance as a static `worldHit`, the volume overwrote the wall hit; when two `HitVolume`s tied in distance, the later entry overwrote the earlier one — diverging from `KinematicPhysics.castRay()`'s strict `<` ordering.
  - **Fix (`src/gameplay/weapon-system.ts`):** Guarded both the OBB and AABB branches in `stepBullets()` with `if (hit === null || (bestNormal !== null && hit.distance >= bestDistance)) continue;`, preserving end-of-segment hits when `bestNormal === null`, keeping static `worldHit` on exact-distance ties, keeping the earlier `HitVolume` on volume-vs-volume ties, and keeping strictly nearer volumes winning.
  - **Audit note (`src/adapters/character-rig.ts`):** `CharacterRig.dispose()` already disposes `this.geometry`, `this.material`, `this.skeleton` and clears `this.object` and `this.bones` (no textures, mixers, listeners, or timers), and intermediate merge parts are freed in `buildBodyGeometry()`; only an idempotence guard (`disposed` flag) is absent.
  - **Tests:** Added 5 regression tests in `tests/logic/weapon-system.test.ts` (`WeaponSystem — impact ordering and exact-distance ties`: AABB tie vs `worldHit`, OBB tie vs `worldHit`, earlier-volume tie vs AABB/OBB, end-of-segment hit with no `worldHit`, strictly nearer volume vs `worldHit` — confirmed red before implementation: 3 failed / 46 passed).
  - **Verification (19/12/2026):** `tsc --noEmit` clean · **Tests** **81 files / 958 tests** passing · **Build** clean (`index-uOtF0JXC.js` 341.23 kB / gzip 98.55 kB, `three-DReziidc.js` 624.62 kB / gzip 158.35 kB, `gltf-character-aseKc1jH.js` 11.99 kB / gzip 4.30 kB, `gltf-props-Dlo6MQHl.js` 2.06 kB / gzip 0.91 kB) · live Chrome `guns --production`, `sandbox`, and `boot --production` all `problems: []` (`[range] target/range-mid hit #1 (total 1)`, `steamJetB` `deltaX: -1`, `movingPressC` `deltaX: -0.7`).
- **19/12/2026 `GltfCharacterBody.dispose()` GPU/mixer leak fix (`v0.1.16`):**
  - **Root cause (`src/adapters/gltf-character.ts`):** `GltfCharacterBody.dispose()` only called `this.mixer?.stopAllAction()`, `this.object.clear()`, and `mesh.skeleton.dispose()` on `this.skinned`. It leaked every imported `BufferGeometry`, `Material` (single and array), `THREE.Texture` map, any non-skinned child mesh geometry/material, and the `AnimationMixer` root cache (`uncacheRoot()`), and it was not idempotent (calling `dispose()` twice re-invoked `stopAllAction()` and `skeleton.dispose()`).
  - **Fix (`src/adapters/gltf-character.ts`):** Added `private disposed = false` idempotence guard, called `this.mixer.uncacheRoot(this.mixer.getRoot())` strictly after `this.mixer.stopAllAction()`, collected unique `Skeleton`, `BufferGeometry`, `Texture` (via `Object.values(material)` + `instanceof THREE.Texture`), and `Material` instances across `this.skinned` and `this.object.traverse(...)` (covering `Mesh`, `Line`, `LineSegments`, `Points`, and array materials) before `this.object.clear()`, and disposed each resource exactly once.
  - **Tests:** Added `tests/logic/gltf-character-dispose.test.ts` (2 failing-first tests covering skinned + non-skinned attachment mesh, array materials, shared texture, `stopAllAction` → `uncacheRoot(scene)` ordering, idempotent double `dispose()`, and shared geometry deduplication — confirmed red before implementation: 2/2 failing).
  - **Verification (19/12/2026):** `tsc --noEmit` clean · **Tests** **81 files / 953 tests** passing · **Build** clean (`index-CwN_VYyW.js` 341.18 kB / gzip 98.54 kB, `three-DReziidc.js` 624.62 kB / gzip 158.35 kB, `gltf-character-sVgasfqv.js` 11.99 kB / gzip 4.30 kB, `gltf-props-CskXu8FY.js` 2.06 kB / gzip 0.91 kB) · live Chrome `boot --production` and `arms` both `problems: []` (`[props] 8 3D model(s) loaded (glb)`, `[character] imported body ready (gltf)`, `arms` `handStep: 0.0001`, `gripError: 0`, `handTurnRate: 5.33`, `insideBody: 0`).
- **19/12/2026 `ThreeRenderer` async GLB/body load vs `dispose()` race fix (`v0.1.15`):**
  - **Root cause (`src/adapters/three-renderer.ts`):** `upgradePropModels()` and `upgradePlayerBody()` had no `disposed` guard across their lazy `import(...)` and asset-loading `await` boundaries. Calling `dispose()` while a GLB load was in flight caused `upgradePropModels()` to push late-resolving geometries into the already-flushed `this.disposables` array and mutate `weaponMesh` / `gearGeometry` / `regulatorCoreMesh` on a torn-down renderer (`loaded: 3` leaked geometries), and caused `upgradePlayerBody()` to reject with `TypeError: Cannot read properties of null (reading 'remove')` while leaking the imported `PlayerBody`. `dispose()` also left `this.body` pointing at an imported body rather than resetting to `this.character`.
  - **Fix (`src/adapters/three-renderer.ts`):** Added `private disposed = false` (reset to `false` in `init()` after WebGL2 creation, set to `true` at the top of `dispose()`), guarded `upgradePropModels()` and `upgradePlayerBody()` before and after each `await` (immediately calling `geom.dispose()` / `body.dispose?.()` when `this.disposed || this.scene === null`), and reset `this.body = this.character` after disposing an upgraded body in `dispose()`.
  - **Tests:** Added 3 race/post-dispose tests in `tests/logic/three-renderer-dispose.test.ts` (mocked deferred `loadNormalizedPropGeometry` and `loadGltfCharacter`, waiting until loads are genuinely in flight before calling `dispose()` — confirmed red before implementation: `loaded: 3` leak and `TypeError` rejection) and added a `dispose()`-race hygiene guard in `tests/boundary/three-renderer-hygiene.test.ts`.
  - **Verification (19/12/2026):** `tsc --noEmit` clean · **Tests** **80 files / 951 tests** passing · **Build** clean (`index-CyEj0jyx.js` 341.18 kB / gzip 98.54 kB, `three-BViEONVZ.js` 624.62 kB / gzip 158.35 kB, `gltf-props-66NqiesR.js` 2.06 kB / gzip 0.91 kB, `gltf-character-mXNnhGE7.js` 11.27 kB / gzip 4.06 kB) · live Chrome `boot --production` and `sandbox` both `problems: []` (`[props] 8 3D model(s) loaded (glb)`, `[character] imported body ready (gltf)`, `[range] target/range-mid hit #1 (total 1)`, `steamJetB` `deltaX: -1`, `movingPressC` `deltaX: -1.26`).
- **19/12/2026 `gltf-props` empty-mesh hardening & `RangeSystem` edge-case coverage (`v0.1.14`):**
  - **Root cause (`src/adapters/gltf-props.ts`):** `extractMergedGeometry()` pushed every `THREE.Mesh` geometry into `parts` without checking `position` presence, `count > 0`, `itemSize === 3`, or non-empty `index`. Empty or degenerate helper meshes caused `computeVertexNormals()` to leave `normal` missing, making `mergeGeometries(parts, false)` fail and return `null` — discarding valid sibling meshes in the same GLB. `normalizePropGeometry()` also checked only `box === null` instead of `box === null || box.isEmpty()`, allowing `Infinity`/`NaN` translations/scales to run on empty geometries.
  - **Fix (`src/adapters/gltf-props.ts`):** Exported `extractMergedGeometry()` for direct unit testing; skipped (and disposed when cloned/`toNonIndexed()`) any mesh missing a 3-component non-empty `position`, carrying an empty `index`, or lacking a matching 3-component `normal` after `computeVertexNormals()`; added `box.isEmpty()` guard in `normalizePropGeometry()`.
  - **Tests:** Added 3 tests in `tests/logic/prop-models.test.ts` (empty/positionless/empty-index single and sibling-skipping cases, multi-mesh world-space merge with attribute stripping, and `normalizePropGeometry` skipping `translate`/`scale` on empty geometries — confirmed red before implementation: 2 failed / 14 passed across the two targeted files) and added 2 edge-case tests in `tests/logic/range-system.test.ts` (unknown/null `hitId` and `0`/`-0.5`/`NaN`/`±Infinity` `dt` preserving `hitFlash` and counts).
  - **Verification (19/12/2026):** `tsc --noEmit` clean · **Tests** **80 files / 947 tests** passing · **Build** clean (`index-DS0oQCcO.js` 340.83 kB / gzip 98.49 kB, `three-BViEONVZ.js` 624.62 kB / gzip 158.35 kB, `gltf-props-BMaS_n_3.js` 2.06 kB / gzip 0.91 kB) · live Chrome `sandbox` and `boot --production` both `problems: []` (`[props] 8 3D model(s) loaded (glb)`, `[range] target/range-mid hit #1 (total 1)`, `steamJetB` `deltaX: -1.35`, `movingPressC` `deltaX: -1.167`).
- **19/12/2026 `HazardSystem` nearest-hazard priority & global knockback immunity (`v0.1.13`):**
  - **Root cause (`src/gameplay/hazard-system.ts`):** When two active hazards simultaneously overlapped the player, `HazardSystem.step()` selected whichever hazard appeared first in `definitions` (ignoring proximity) and set only that hazard's per-hazard cooldown (`0.65s`). On the very next tick, the second overlapping hazard fired immediately, cutting off the in-flight `0.18s` knockback in `src/main.ts` and triggering back-to-back warning toasts and audio cues.
  - **Fix (`src/gameplay/hazard-system.ts`):** Added `distanceSqToCenterXZ()` so simultaneous active overlaps deterministically select the nearest hazard (breaking exact center-distance ties by definition order). Added `GLOBAL_HIT_COOLDOWN_SECONDS = 0.25` (strictly exceeding the `0.18s` knockback push window) tracked by `this.globalCooldown` and cleared on `reset()`, preventing overlapping hazards from interrupting an active knockback while keeping the `0.65s` per-hazard cooldown intact.
  - **Tests:** Added 2 failing-first regression tests in `tests/logic/hazard-system.test.ts` covering nearest-hazard selection, global knockback immunity blocking immediate second hits, post-immunity fallback to a second overlapping hazard still off per-hazard cooldown, `reset()` clearing both cooldowns, and exact tie-breaking by definition order (confirmed red before implementation: 1 failed / 4 passed).
  - **Verification (19/12/2026):** `tsc --noEmit` clean · **Tests** **80 files / 942 tests** passing · **Build** clean (`index-CaePBIcG.js` 340.83 kB / gzip 98.48 kB, `three-BViEONVZ.js` 624.62 kB / gzip 158.35 kB, `gltf-props-D67AATck.js` 1.68 kB / gzip 0.80 kB) · live Chrome `sandbox` and `boot --production` both `problems: []` (`[props] 8 3D model(s) loaded (glb)`, `[range] target/range-mid hit #1 (total 1)`, `steamJetB` `deltaX: -1.25`, `movingPressC` `deltaX: -1.167`).
- **19/12/2026 Oriented bullet hit volumes for rotated loose parts (`v0.1.12`):**
  - **Root cause (`src/gameplay/phase-world.ts`, `src/gameplay/weapon-system.ts`):** `PhaseWorld.loosePartVolumes()` built every loose part's `HitVolume` from unrotated `part.center ± part.halfExtents`, ignoring `part.yaw` even though the 17/12/2026 physics pass upgraded carryable collisions, snap blocking, and support probes to true yaw-oriented boxes (`src/core/geometry.ts`). Bullets passed through protruding ends of turned pipes/valves and struck empty air beside their narrow sides.
  - **Fix (`src/gameplay/weapon-system.ts`, `src/gameplay/phase-world.ts`):** Added optional `obb?: HitVolumeObb` (`{ center, halfExtents, yaw }`) to `HitVolume` and exported `segmentOrientedBoxEntry()` (transforms the segment into local frame matching `src/core/geometry.ts` / Three.js `rotation.y = yaw`, delegates to `segmentBoxEntry`, and rotates the hit normal back to world space). Wired `WeaponSystem.stepBullets()` to test `volume.obb` when present, and updated `PhaseWorld.loosePartVolumes()` to populate rotated `min`/`max` bounding extents via `rotatedHalfExtents()` plus in-place `obb` fields (zero per-step allocation).
  - **Tests:** Added 4 failing-first tests in `tests/logic/weapon-system.test.ts` (`segmentOrientedBoxEntry` covering 90°-rotated Z face/normal, side misses, 45°-rotated inflated-AABB corner miss + rotated normal, and `WeaponSystem` hitting `HitVolume.obb` instead of its AABB) plus 1 failing-first integration test in `tests/logic/phase-world.test.ts` (90°-rotated carryable misses side shot at `x = 0.6` and strikes near face `z = -2.0` at `x = 0`).
  - **Verification (19/12/2026):** `tsc --noEmit` clean · **Tests** **80 files / 940 tests** passing · **Build** clean (`index-D-_PfqNw.js` 340.52 kB / gzip 98.36 kB, `three-BViEONVZ.js` 624.62 kB / gzip 158.35 kB, `gltf-props-CTDMAvwN.js` 1.68 kB / gzip 0.80 kB) · live Chrome `guns --production`, `sandbox`, and `boot --production` all `problems: []` (`[props] 8 3D model(s) loaded (glb)`, `[range] target/range-mid hit #1 (total 1)`, `steamJetB` `deltaX: -1.35`, `movingPressC` `deltaX: -1.167`).
- **19/12/2026 `WeaponSystem` per-bullet ballistics fix (`v0.1.11`):**
  - **Root cause (`src/gameplay/weapon-system.ts`):** `WeaponSystem.stepBullets()` looked up `weaponDefinitionOf(bullet.weaponId)` from the global `WEAPON_DEFINITIONS` table on every bullet step instead of using the spawning slot's `WeaponDefinition`, silently falling back to `bulletDrop = 9.8` and `range = 90` for custom definitions missing from the global table and ignoring overridden definitions when IDs collided.
  - **Fix (`src/gameplay/weapon-system.ts`):** Added `drop: number` and `range: number` fields directly on `Bullet` (initialized to `0` in the pool constructor), populated them from `definition.bulletDrop` and `definition.range` inside `spawnBullet()`, and read `bullet.drop` / `bullet.range` inside `stepBullets()`. Removes the per-bullet per-step global table lookup and preserves authored ballistics for custom and colliding loadouts.
  - **Tests:** Added 2 regression tests in `tests/logic/weapon-system.test.ts` (`WeaponSystem — custom loadout ballistics`) covering a custom weapon missing from the global table (`bulletDrop = 0`, `range = 15`) and a custom override colliding with `weapon/ar-vanguard` (`bulletDrop = 30`, `range = 12`) (confirmed red before implementation: 2/2 failing).
  - **Verification (19/12/2026):** `tsc --noEmit` clean · **Tests** **80 files / 935 tests** passing · **Build** clean (`index-NpZK72f4.js` 339.40 kB / gzip 98.00 kB, `three-BViEONVZ.js` 624.62 kB / gzip 158.35 kB, `gltf-props-B9ao-_jS.js` 1.68 kB / gzip 0.80 kB) · live Chrome `guns --production`, `sandbox`, and `boot --production` all `problems: []` (`[props] 8 3D model(s) loaded (glb)`, `[range] target/range-mid hit #1 (total 1)`, `steamJetB` `deltaX: -0.75`, `movingPressC` `deltaX: -1.26`).
- **19/12/2026 `ThreeRenderer` `targetGeometry` disposal leak fix (`v0.1.10`):**
  - **Root cause (`src/adapters/three-renderer.ts`):** `ThreeRenderer`'s constructor allocated `this.targetGeometry = new THREE.BoxGeometry(0.65, 1.55, 0.14)` without adding it to `this.disposables`, leaking the procedural fallback target geometry whenever `dispose()` ran (even after `upgradePropModels()` replaced it with the GLB geometry).
  - **Fix (`src/adapters/three-renderer.ts`):** Added `this.targetGeometry` to `this.disposables.push(...)` inside the constructor.
  - **Tests:** Added executable disposal audit `tests/logic/three-renderer-dispose.test.ts` (instantiates `new ThreeRenderer()`, spies on `dispose()` for every unique owned constructor `BufferGeometry` and `Material`, and asserts zero leaked and zero double-disposed resources) and added a boundary guard in `tests/boundary/three-renderer-hygiene.test.ts` ensuring every non-aliased constructor `*Geometry` field is tracked in `this.disposables` (confirmed red before implementation: 2/2 failing on `targetGeometry`).
  - **Verification (19/12/2026):** `tsc --noEmit` clean · **Tests** **80 files / 933 tests** passing · **Build** clean (`index-DDidwyDY.js` 339.40 kB / gzip 98.01 kB, `three-BViEONVZ.js` 624.62 kB / gzip 158.35 kB, `gltf-props-CFjts-tj.js` 1.68 kB / gzip 0.80 kB) · live Chrome `sandbox` and `boot --production` both `problems: []` (`[props] 8 3D model(s) loaded (glb)`, `[range] target/range-mid hit #1 (total 1)`, `steamJetB` `deltaX: -1.25`, `movingPressC` `deltaX: -0.7`).
- **19/12/2026 `WeaponSystem` aim-basis poisoning fix (`v0.1.9`):**
  - **Root cause (`src/gameplay/weapon-system.ts`):** `WeaponSystem.fireShot()` mutated `this.scratchUp` in place (`vec3Cross(this.scratchUp, this.scratchForward, this.scratchRight)`) without re-seeding it from world up before the next shot. Firing at +45° pitch then −45° left `scratchUp` collinear with the new aim direction, collapsing both `scratchRight` and `scratchUp` permanently to `(0, 0, 0)` (zeroing spread/pellet cone for the rest of the session, even across `reset()`). Aiming straight up `(0, 1, 0)` or straight down `(0, -1, 0)` also collapsed the basis because world up had no horizontal fallback.
  - **Fix (`src/gameplay/weapon-system.ts`):** Re-seeded `this.scratchUp` at the top of `fireShot()` using `(0, 0, 1)` when `Math.abs(this.scratchForward.y) > 0.99` and `(0, 1, 0)` otherwise, making each shot's orthonormal spread basis independent of prior shots and valid at zenith/nadir.
  - **Tests:** Added 2 regression tests in `tests/logic/weapon-system.test.ts` covering +45°→−45°→level spread stability (matching a fresh `WeaponSystem`) and straight-up/straight-down spread cones (confirmed red before implementation: 2/2 failing).
  - **Verification (19/12/2026):** `tsc --noEmit` clean · **Tests** **79 files / 931 tests** passing · **Build** clean (`index-CBGb9ljk.js` 339.38 kB / gzip 98.01 kB, `three-BViEONVZ.js` 624.62 kB / gzip 158.35 kB, `gltf-props-Dig6L-Va.js` 1.68 kB / gzip 0.80 kB) · live Chrome `guns --production`, `sandbox`, and `boot --production` all `problems: []` (`[props] 8 3D model(s) loaded (glb)`, `[range] target/range-mid hit #1 (total 1)`, `steamJetB` `deltaX: -1.35`, `movingPressC` `deltaX: -0.7`).
- **19/12/2026 Canonical hazard capsule wiring & `normalizePropGeometry` coverage (`v0.1.8`):**
  - **Root cause (`src/gameplay/hazard-system.ts`, `src/main.ts`):** `HazardSystem` hardcoded `PLAYER_RADIUS = 0.32` and `PLAYER_HEIGHT = 1.7` instead of referencing `DEFAULT_PLAYER_TUNING.capsule`, and `HazardSystem.step()` had no way to receive the player's live crouched capsule (`crouchCapsule.height = 1.15`). Separately, `tests/logic/prop-models.test.ts` only covered `uniformFit`, leaving `alignMuzzleLength`, `baseFitHeight`, and `unitFit` modes untested.
  - **Fix (`src/gameplay/hazard-system.ts`, `src/main.ts`):** Replaced the hardcoded constants with `DEFAULT_PLAYER_TUNING.capsule` (default parameter on `HazardSystem.step(dt, playerPosition, capsule?)`, typed with `Pick<CapsuleSpec, 'radius' | 'height'>`) and wired `src/main.ts` to pass `result.player.crouched ? DEFAULT_PLAYER_TUNING.crouchCapsule : DEFAULT_PLAYER_TUNING.capsule`.
  - **Tests:** Added live crouched/standing overhead hazard and canonical radius-edge tests in `tests/logic/hazard-system.test.ts`, added boundary guard `tests/boundary/hazard-capsule-wiring.test.ts` (confirmed red before implementation: 3 failed tests across 2 suites), and added direct unit tests for `alignMuzzleLength` (Z/X/Y longest axes), `baseFitHeight`, `unitFit` default, and `unitFit: false` in `tests/logic/prop-models.test.ts`.
  - **Verification (19/12/2026):** `tsc --noEmit` clean · **Tests** **79 files / 929 tests** passing · **Build** clean (`index-ChNoDVjb.js` 339.29 kB / gzip 97.99 kB, `three-BViEONVZ.js` 624.62 kB / gzip 158.35 kB, `gltf-props-C6Zy4o4C.js` 1.68 kB / gzip 0.80 kB) · live Chrome `sandbox` and `boot --production` both `problems: []` (`[props] 8 3D model(s) loaded (glb)`, `[range] target/range-mid hit #1 (total 1)`, `steamJetB` `deltaX: -1.35`, `movingPressC` `deltaX: -0.933`).
- **19/12/2026 Sculta degree rotations & moving-press flush contact (`v0.1.7`):**
  - **Root causes (`scripts/models/rifle.sculta`, `scripts/models/regulator_core.sculta`, `src/adapters/three-renderer.ts`):**
    1. Sculta `0.4.7` `rot()` takes **degrees**, but `rifle.sculta` passed radian values for `mag` (`rot(0.18, 0, 0)`) and `grip` (`rot(-0.25, 0, 0)`), and `regulator_core.sculta` passed `rot(0.785, 0, 0)` for `ring_inner` — leaving the magazine/grip virtually vertical and the inner turbine ring flat (`size[1]/size[0] = 0.227`).
    2. `ThreeRenderer.setHazards()` set active `moving-press` head height to a hardcoded `0.35 m`, leaving the scaled ram bottom (`0.35 - 0.12375 = 0.22625 m`) floating `0.14625 m` above the base plate top (`0.08 m`) instead of slamming flush.
  - **Fix (`scripts/models/rifle.sculta`, `scripts/models/regulator_core.sculta`, `assets/models/*.glb`, `src/adapters/three-renderer.ts`):** Converted `mag` to `rot(10, 0, 0)`, `grip` to `rot(-14, 0, 0)`, and `ring_inner` to `rot(45, 0, 0)`, then regenerated both watertight manifold GLBs via `npx -y sculta-3d eval --strict` (`rifle`: `WT=ok NM=0 B=0 g=0`, `regulator`: `WT=ok NM=0 B=0 g=2`, `size = [1.85, 1.85, 0.93]`, clearing the Great Regulator cap `y = 5.6` even at peak wobble `±0.15 rad`). Exported `MOVING_PRESS_GEOMETRY` and pure `computeMovingPressHeadY(height, phase, intensity)` in `three-renderer.ts` and wired `setHazards()` to them so `active` seats flush on `y = 0.08 m`, `dormant` parks clear beneath the crown beam, and `warning` clamps strictly between them.
  - **Tests:** Added `tests/logic/moving-press-visual.test.ts` (4 tests covering active flush contact, dormant crown clearance, warning range, and short-press clamping), added rifle mag/grip degree-tilt and Regulator gimbal/wobble-clearance assertions in `tests/logic/prop-models.test.ts`, and extended `tests/boundary/three-renderer-hygiene.test.ts` to guard `computeMovingPressHeadY(` (confirmed red before implementation: 3 failed tests + 1 failed suite).
  - **Verification (19/12/2026):** `tsc --noEmit` clean · **Tests** **78 files / 923 tests** passing · **Build** clean (`index-KyVod_hk.js` 339.23 kB / gzip 97.96 kB, `three-BViEONVZ.js` 624.62 kB / gzip 158.35 kB, `gltf-props-BMbw0ep_.js` 1.68 kB / gzip 0.80 kB, `rifle-BHKPHGQt.glb` 13.97 kB, `regulator_core-zTRsOORh.glb` 37.26 kB) · live Chrome `boot --production`, `guns --production`, and `sandbox` all `problems: []` (`[props] 8 3D model(s) loaded (glb)`, `[range] target/range-mid hit #1 (total 1)`, `steamJetB` `deltaX: -1`, `movingPressC` `deltaX: -0.7`).
- **19/12/2026 Sculta GLB orientation, uniform Regulator scaling & full `branch` regression (`v0.1.6`):**
  - **Root causes (GLB binary audit + `src/adapters/gltf-props.ts` + `src/adapters/three-renderer.ts`):**
    1. `assets/models/rifle.glb` had its barrel/muzzle brake at `-Z` (`z = -0.382`) and buttstock at `+Z` (`z = +0.270`), while `ThreeRenderer.setWeaponView()` calls `weaponGroup.lookAt(muzzle + aimDirection)` (pointing local `+Z` forward). `alignMuzzleLength` translated `max.z` to `0`, mounting the rifle backwards in the player's hands.
    2. `assets/models/pipe.glb` was extruded vertically along Y (`size: [0.44, 0.60, 0.44]`) instead of horizontally along X like `buildPipeGeometry()` (`three-renderer.ts`) and valve/pipe socket footprints.
    3. `ThreeRenderer.upgradePropModels()` passed `{ unitFit: true }` for `urls.regulator`, non-uniformly stretching the flat `1.85 × 0.42 × 1.85` bronze turbine ring into a `1 × 1 × 1` cube (**4.4×** Y distortion).
  - **Fix (`scripts/models/rifle.sculta`, `scripts/models/pipe.sculta`, `assets/models/*.glb`, `src/adapters/gltf-props.ts`, `src/adapters/three-renderer.ts`):** Rotated `rifle` by `rot(0, 0, 180)` (Sculta `rot()` uses degrees) and `pipe_part` by `rot(0, 90, 0)`, then re-exported both watertight manifold GLBs via `npx -y sculta-3d eval --strict` (`WT=ok NM=0 B=0 g=0`). Extracted pure `normalizePropGeometry()` with a new `uniformFit?: boolean` option (uniformly scales `max(size)` to `1.0`, centered at origin) and updated `urls.regulator` to `{ uniformFit: true }` with `mesh.scale.setScalar(2.4)`.
  - **Tests:** Added `tests/logic/prop-models.test.ts` (binary GLB vertex-profile checks for `rifle.glb`, `pipe.glb`, and all 6 sibling GLBs + `normalizePropGeometry({ uniformFit: true })`) and added a `urls.regulator` uniform-scaling guard to `tests/boundary/three-renderer-hygiene.test.ts` (confirmed red before implementation: 4/4 failing across both files).
  - **Verification (19/12/2026):** `tsc --noEmit` clean · **Tests** **77 files / 918 tests** passing · **Build** clean (`index-lAzQIQHW.js` 338.83 kB / gzip 97.82 kB, `three-BViEONVZ.js` 624.62 kB / gzip 158.35 kB, `gltf-props-DuiMJVBi.js` 1.68 kB / gzip 0.80 kB, `rifle-BovgGJec.glb` 13.97 kB, `pipe-BgjedZ06.glb` 31.10 kB) · live Chrome `boot --production`, `guns --production`, `sandbox`, and full A→B→C `branch` (16/16 pairs docked on attempt 1, `hubStage: 3`, 3/3 clues) all `problems: []`.
- **19/12/2026 ThreeRenderer shadow frustum, dispose cleanup & press gantry (`v0.1.5`):**
  - **Root causes (`src/adapters/three-renderer.ts`):** `buildLights()` centered the directional shadow camera at `(0, 0, 0)` with `left/right/top/bottom = ±24` — clipping far Branch B and most of Branch C (`x: [-21, 25], z: [-21, 34]`) out of the shadow map. `dispose()` did not clear `hazardVisuals`, `targetVisuals`, or reset `regulatorCoreMesh = null`. And `moving-press` hazards rendered a floating head above a base plate without guide pillars or a crown beam.
  - **Fix (`src/adapters/three-renderer.ts`):** Exported `SHIPPED_SHADOW_BOUNDS`, `KEY_LIGHT_OFFSET`, `ShadowBounds`, `KeyLightShadowConfig`, and `computeKeyLightShadowConfig()` (using Three.js `OrthographicCamera` view-space projection so all 8 world-AABB corners + Regulator core height `y = 8` sit strictly inside `[left, right] × [bottom, top] × [near, far]`), and wired `buildLights()` to it. Added `pressFrame` (two steel guide pillars + overhead crown beam, tracked in `disposables`) for `moving-press` hazards inside `setHazards()`. Cleared `hazardVisuals`, `targetVisuals`, and reset `regulatorCoreMesh = null` in `dispose()`.
  - **Tests:** Added `tests/logic/three-renderer-shadow.test.ts` (projects every `SHIPPED_WORLD.colliders` corner + Regulator core height into light view space) and `tests/boundary/three-renderer-hygiene.test.ts` (confirmed red before implementation: 4/4 failing across both files).
  - **Verification (19/12/2026):** `tsc --noEmit` clean · **Tests** **76 files / 913 tests** passing · **Build** clean (`index-C-I9JLm8.js` 338.83 kB / gzip 97.82 kB, `three-BViEONVZ.js` 624.62 kB / gzip 158.35 kB) · live Chrome `sandbox`, `crucible`, and `boot --production` all `problems: []`.
- **19/12/2026 Forge prompt/probe consistency & live `sandbox` verification (`v0.1.4`):**
  - **Root cause (forge probe & live prompt bug):** `readUpgrades().next` in `src/main.ts` returned `options[0]` instead of matching `forgeVerb()` / `forgeOnce()` (which pick the first *affordable* upgrade), and the Regulator's `forge/regulator` interactable verb was never refreshed when materials changed outside `forgeOnce()` (so gaining materials could leave the prompt naming an unaffordable upgrade while pressing `E` forged a different affordable one).
  - **Fix (`src/main.ts`):** Extracted shared `nextForgeOption()` used by `forgeVerb()`, `forgeOnce()`, and `readUpgrades()`. Added `syncForgeVerb()` (tracking `lastForgeVerb`, initialized right after boot `setInteractables`, checked each step and updated on `forgeOnce`) so `forge/regulator`'s verb only upserts when the text changes. Exposed read-only `hazardStates()` and `rangeState()` on `__gearwrightDev` (`devEnabled` only).
  - **Live Chrome verification (`scripts/browser-check.mjs`):** Extended `scenarioForge` to grant `3 scrap + 3 brass` after reload and verify `readUpgrades().next`, the Regulator's live prompt verb, and pressing `E` all switch to affordable `Quick Indexing` (`upgrade/rotate` L1), lift `rotateSpeedScale` `1 → 1.25`, show `Quick Indexing 1/2` in the HUD, autosave, and survive reload. Added `scenarioSandbox` verifying a real shot hits `target/range-mid` (`totalHits: 1`, `hitCount: 1`, `[range]` log, HUD toast) and both `hazard/steam-jet-b` (`deltaX: -0.85 m`) and `hazard/moving-press-c` (`deltaX: -1.167 m`, `dormant → warning → active`) push the player westward with warning toasts.
  - **Tests:** Added boundary guard `tests/boundary/sandbox-coverage.test.ts` (confirmed red before implementation: 4/4 failing) guarding `nextForgeOption()`, `syncForgeVerb()`, dev probes, `scenarioForge` `upgrade/rotate` checks, and `scenarioSandbox`.
  - **Verification (19/12/2026):** `tsc --noEmit` clean · **Tests** **74 files / 909 tests** passing · **Build** clean (`index-DO3zOhTA.js` 337.47 kB / gzip 97.35 kB, `three-BwjwNJ94.js` 624.62 kB / gzip 158.35 kB) · live Chrome `forge`, `sandbox`, and `boot --production` all `problems: []`.
- **19/12/2026 Range target & Branch B hazard placement fix (`v0.1.3`):**
  - **Root cause (spatial audit):** `SHIPPED_RANGE_TARGETS` (`src/data/targets.ts`) sat at `z = 1.8` — inside Branch A (Pressure Gallery), hidden behind the `z = 8.0–8.5` partition wall instead of in Crucible Hall. Meanwhile `hazard/steam-jet-b` (`src/data/hazards.ts`) sat at `x: [5.5, 6.9], z: [21.6, 22.8]`, overlapping B2's governor plinth collider (`x: [5.1, 6.1], z: [22.5, 23.5]`) and crowding B2's loose parts `valve-b2` / `shutoff-b2`.
  - **Fix (`src/data/targets.ts`, `src/data/hazards.ts`):** Moved all three range targets into Crucible Hall's south-east bay (`z = 10.2`, 1.7 m north of the partition wall so it acts as a natural backstop and matches the target recoil tilt toward `-Z`). Moved `hazard/steam-jet-b` into Branch B's open east-center bay (`x: [5.5, 6.9], z: [26.4, 27.6]`), clear of B1, B2, B3, BM-2, and walls, with knockback ending in open aisle space.
  - **Tests:** Added boundary guard `tests/boundary/world-placement.test.ts` (confirmed red on both bugs before editing) verifying every shipped range target sits inside Crucible Hall clear of colliders/parts/sockets and every shipped hazard sits in clear branch floor space with an unobstructed knockback destination.
  - **Verification (19/12/2026):** `tsc --noEmit` clean · **Tests** **73 files / 904 tests** passing · **Build** clean (`index-CbHd8uyl.js` 337.34 kB / gzip 97.29 kB, `three-BwjwNJ94.js` 624.62 kB / gzip 158.35 kB) · live Chrome `boot --production`, `guns --production`, and `branch` (full A→B→C, `hubStage: 3`, 3/3 clues) all `problems: []`.
- **19/12/2026 Branch C decoy jam verification (`v0.1.2`):**
  - **Extended live Chrome `decoy` scenario (`scripts/browser-check.mjs`):** Added step 5 (`shutoff-c3` → `socket-c3-route-a`) and step 6 (`shutoff-cm3` → `socket-cm3-feed`) before the fresh-save gate check (now step 7). Verifies both machines report `jammed`, `outputs: []`, `warnings: ["blocked-path"]`, their authored refusal reason codes (`c3/no-jam`, `c3/cast-route` without blaming `c3/no-overpressure`; `cm3/no-jam`, `cm3/structure-feed`, `cm3/feed-up`), and focused HUD objective titles (`Slag Run`, `Great Crucible`).
  - **Tests:** Added boundary guard `tests/boundary/decoy-coverage.test.ts` (confirmed red before implementation) and expanded `tests/logic/branch-c-crucible.test.ts` with 3 missing decoy tests (`shutoff-c3` alone jamming C3 without blaming the ceiling, `shutoff-cm3` jamming CM-3 on feed, and `plate-cm3` leaving CM-3 drive uncoupled).
  - **Verification (19/12/2026):** `tsc --noEmit` clean · **Tests** **72 files / 902 tests** passing · **Build** clean (`index-tbRzFATv.js` 337.34 kB / gzip 97.29 kB, `three-BwjwNJ94.js` 624.62 kB / gzip 158.35 kB) · live Chrome `decoy` `problems: []` (1m11s; C1, C2 plate+detach+idler, C3 shut-off, CM-3 shut-off, fresh-save gate `branchC: Locked`).
- **19/12/2026 Stronger Carry (`upgrade/load`) fix (`v0.1.1`):**
  - **Root cause:** `src/main.ts` called `upgrades.valueOf('carrySpeedScale', 1)` and `PhaseWorld` multiplied `CARRY_WALK_SCALE` (`0.6`) / `CARRY_RUN_SCALE` (`0.85`) by that value, which `CATEGORY_BOUNDS.carrySpeedScale` (`max: 1`) clamped straight back to `1`. Forging `upgrade/load` level 1 (`×1.12`) or level 2 (`×1.2544`) spent materials for zero speed gain.
  - **Fix (`src/gameplay/phase-world.ts`, `src/main.ts`, `src/data/upgrades.ts`):** Exported `CARRY_WALK_SCALE` and `CARRY_RUN_SCALE` from `phase-world.ts`, changed `WorldSystems.carrySpeedScale` to accept `base: number` (`carrySpeedFor(base)` clamping valid positive finite returns to `<= 1`), and wired `main.ts` to pass `base` into `upgrades.valueOf('carrySpeedScale', base)`. Level 1 now lifts carried walk `0.60 → 0.672` and run `0.85 → 0.952`; level 2 lifts walk `0.75264` and caps run at `1.0`. Updated `readUpgrades` probe to report effective `carrySpeedScale`, `carryWalkScale`, `carryRunScale`, and `rotateSpeedScale`, and corrected stale comment text in `src/data/upgrades.ts` and `src/main.ts`.
  - **Tests:** Added regression tests in `tests/logic/upgrade-system.test.ts` (`upgrade/load` level 0/1/2 scales + clamp), `tests/logic/phase-world.test.ts` (live carried walk & run distance increases after forging `upgrade/load`), and `tests/boundary/carry-upgrade-wiring.test.ts` (guards `src/main.ts` against passing base `1`).
  - **Verification (19/12/2026):** `tsc --noEmit` clean · **Tests** **71 files / 898 tests** passing · **Build** clean (`index-tbRzFATv.js` 337.34 kB / gzip 97.29 kB, `three-BwjwNJ94.js` 624.62 kB / gzip 158.35 kB) · live Chrome `forge`, `hold`, and `boot --production` all `problems: []`.
- **19/12/2026 interaction preservation & harness pass (`v0.1.0`):**
  - **Preserve interactables on `forgeOnce` / `syncStagedProps` (`src/gameplay/interaction-system.ts`, `src/main.ts`):** Added `InteractionSystem.upsertInteractables()` to add/update targets by `id` without discarding unrelated entries, moved carryable volumes (`moveVolume`), `attached`/`Remove` kind flips (`setKind`), or occupied socket flags (`setEnabled`). Replaced full `setInteractables(...)` calls in `syncStagedProps` and `forgeOnce` with `upsertInteractables(...)`, leaving only the single boot replacement. Added unit test in `tests/logic/interaction-system.test.ts` and boundary guard in `tests/boundary/interaction-preserve.test.ts`.
  - **Browser harness `dockInto` snap-cue fix (`scripts/browser-check.mjs`):** Updated dockable-socket matching in `dockInto` and the press-setup helper to accept the 18/12 snap-assist cues (`Aligned — confirm to dock`, `Seat it square — rotate to align`) in addition to `compatible` (dropping `bm1` from a 13m12s retry loop that missed docking to a 1m0s full BM-1 completion).
  - **Verification (19/12/2026):** `tsc --noEmit` clean · **Tests** **70 files / 895 tests** passing · **Build** clean (`index-CtXkUzNU.js` 337.21 kB / gzip 97.26 kB, `three-BwjwNJ94.js` 624.62 kB / gzip 158.35 kB) · live Chrome `forge`, `boot --production`, and `bm1` all `problems: []` (`bm1` completed assembly → 3/3 priming lines → engage → `BM-1:milestone/bm1-pressure-dynamo applied` + autosave).
- **18/12/2026 polish & mechanics pass — Sculta 3D props, Snap Assist cues, Forge fix + 3rd upgrade, Hazards, Range targets:**
  - **Sculta 3D GLB models (`assets/models/`, `scripts/models/`, `src/adapters/gltf-props.ts`):** Generated 8 watertight `.glb` models (`gear`, `valve`, `pipe`, `plate`, `crate`, `rifle`, `target`, `regulator_core`) and wired lazy background swapping into `ThreeRenderer.upgradePropModels` with procedural fallbacks intact.
  - **Snap Assist Reward/Punish bands (`src/game-state/snap-rules.ts`, `src/gameplay/snap-system.ts`, `src/presentation/hud.ts`):** Implemented `snapFeedbackBand` (`reward`, `neutral`, `punish`), zeroed `assistWeight` in `punish` band, and added HUD cues (`Aligned — confirm to dock` / `Seat it square — rotate to align`).
  - **Forge fix + 3rd upgrade (`src/data/upgrades.ts`, `src/game-state/upgrade-system.ts`, `src/gameplay/manipulation-system.ts`, `src/main.ts`):** Fixed `forgeOnce` / `forgeVerb` to pick the first *affordable* upgrade rather than stalling on `[0]`, and added `upgrade/rotate` ("Quick Indexing", +25% carried rotation speed per level, 2 levels).
  - **Industrial hazards (`src/gameplay/hazard-system.ts`, `src/data/hazards.ts`, `src/adapters/three-renderer.ts`):** Built deterministic `steam-jet` (Branch B) and `moving-press` (Branch C) hazards with telegraph warning/active phases, capsule pushback via `PlayerController.nudge`, HUD warning toast, and pooled 3D visuals.
  - **Sandbox shooting range (`src/data/targets.ts`, `src/gameplay/range-system.ts`, `src/gameplay/phase-world.ts`, `src/adapters/three-renderer.ts`, `src/main.ts`):** Added 3 shootable range targets in Crucible Hall wired into `WeaponSystem`'s `HitVolume` (`kind: 'target'`), backed by deterministic `RangeSystem` (`tests/logic/range-system.test.ts`) for per-target/total hit tracking, flash decay, HUD toast, and `[range]` log output.
  - **Verification (18/12/2026):** `tsc --noEmit` clean, **69 test files / 892 tests** passing, `npm run build` clean (`index` 337.15 kB / gzip 97.24 kB + 8 GLBs), live Chrome `boot --production`, `guns --production`, `forge`, `arms` all `problems: []` (`[props] 8 3D model(s) loaded (glb)`). Added `scripts/auto-loop.ps1` for scheduled unattended `agy --print` cycles.
- **Physics & mechanics pass (17/12/2026) — the boxes, carry and puzzle flow fixed at the source.**
  - The player capsule is a **circle** in XZ (was a square that reached `r·√2` into corners);
    `depenetrate` now pushes out toward the nearest face on each axis (the old signs pushed an
    embedded capsule deeper); carryables collide, rotate and block the player by their **true yawed
    footprint** (2D SAT + Y interval) instead of an inflated AABB (a 45° valve was 2.45× its real
    area); a carried part now stops against other loose parts instead of passing through them; rest
    and support probe the true rotated footprint. New optional port methods
    `isOrientedBoxBlocked` / `setCarryableBoxes` keep existing test fakes compiling (AABB fallback).
  - **`MachineGraph` counts a shared bridge once.** `deriveEdges` emitted one `from → bridge` flow
    edge per declared link, so the BFS summed the same feed twice and C3's route C alone read **2**
    per consumer. It now reads **1** at each consumer; C3's ceiling is **1.5** (A+C stacks to 2 at
    the casting floor and trips it). C3's three route ports are spread 1.2 m apart
    (x 15.6 / 16.8 / 18.0) instead of 0.9 m. P3/B3 cross-runs also read 1 per consumer; their
    ceilings still accept every valid build.
  - **The Crucible's fixed machines read as machinery**: new `'cylinder-y'` world-mesh kind; boilers,
    vessels and outlets draw as vertical cylinders, crank shafts as `cylinder-z`, header as a box.
  - **The 27/10 forge check is verified green.** Its committed check was red through three harness
    defects (no `materials` list in `__probe.hud()`, no autosave log line in `forgeOnce`, a
    double-escaped reload regex); all three repaired and re-run: `problems: []`, materials spent,
    autosave written and reloaded.
  - Full evidence and sources: `DOCS/CONTEXT/PHYSICS-MECHANICS.md`; task-by-task log:
    `DOCS/WORK/2026-12-17/WORK.md`.
- **Branch C — "Great Crucible" — ships.** The third branch, built on the §6 expansion path with no
  core change: a room behind the hall's north wall (east of the Steam Works), four machines, four
  puzzles, four rewards, a third clue plate, hints and staged actions. It is **gated behind Branch
  B** (`requiresBranches: [A, B]`), and completing it reaches the stage data had always carried:
  `stage/crucible-restored`.
- **Its new teaching is a ceiling.** Every earlier machine wanted a connection; C's want *not too
  much of one*, and it is the first content to use `safety: 'overpressure'` as a **player-visible
  objective** rather than a latent warning.
  - **C1 "Tuyere"** — two parallel blast ports: one open valve reads 1 and lights the tuyere; two
    read 2 and trip the 1.5 ceiling; a shut-off valve fits, conducts nothing and jams. Three failure
    modes with three different reasons.
  - **C2 "Quench"** — the combining beat: the vessel must turn **clockwise** (plain gear vs idler)
    *and* be fed from exactly one of two quench ports.
  - **C3 "Slag Run"** — the open-ended beat: one furnace, two consumers, three routes. **A+B** and
    **C alone** both complete; **A+C** / **B+C** stack a run on the cross-run and over-pressure.
  - **CM-3 "Great Crucible"** — the third staged machine (ADR-018): assembly → three priming lines
    (any order) → an ordered pour, with the branch's direction lesson folded in.
- **C3's cross-run arithmetic (corrected 17/12/2026).** The 22/10 pass had accepted a graph quirk
  — one `from → bridge` edge per declared link — and set C3's ceiling to 2.5 around a doubled
  reading of 2 per consumer. One part in one socket transmits the source once, so route C alone
  reads **1** per consumer and the ceiling is **1.5** (A+C / B+C stack one consumer to 2 and trip
  it). A 1.5 ceiling had previously failed only because of the double-count.
- **The hub's Branch C door moved from x = 6 to x = 12.** At x = 6 it opened into the Steam Works'
  own floor — inside another branch's room. The Crucible sits east of the Steam Works, sharing its
  east wall, and `levels/game-room.ts` now cuts both doorways as real gaps.
- **The snap-assist / SlotJudge decision is stated, not guessed.** `DOCS/CONTEXT/SNAP-ASSIST.md`
  pins the shipped behaviour (assist starts at 0.975 m, caps at 0.85, **orientation is not a gate**
  — any realisable yaw attaches), defines reward/punish as feedback bands over distance and yaw, and
  lists the four sign-off points. **No weight was changed**; changing it on a guess is the thing the
  17/10 note refused.
- **Two harness defects fixed while proving the new room.** `hopTo` used to stop after 0.4 m when
  **empty-handed** (the step loop broke on `heldId === null`), so a "walk there" check could report
  success while still at the spawn pose; and route planning could not see Branch C at all (Branch
  B's colliders only, grid bounded at x = 9). Both fixed. A new **`crucible`** scenario lands the
  player in the room and proves C1's ceiling live: first valve → `pressure 1`, no warnings; second
  valve → `pressure 2`, `["overpressure"]`, nothing dropped.
- **All three branches complete in one live session.** `branch` no longer stops at its reload:
  with A and B restored Complete (C `Available`), it plays the Crucible's own curve — C1, C2,
  C3, CM-3 — and the reward burst follows: all four C milestones applied, `branch-c complete
  (Great Crucible)`, hub `stage/crucible-restored`, the third plate awake and discovered, and the
  final probe reads **A/B/C Complete, hub stage 3, 3/3 clues**. That is the first proof Branch C
  *completes* in the real composition, not only in the logic suite. It also proves the ordered
  stage **refuses and recovers** live: the pour lever pulled before priming leaves
  `reasonCodes ['cm3/primed','cm3/staged']`, priming clears `cm3/primed`, and a second pour (the
  earliest-match recovery ADR-018 depends on) completes it. The reloaded session also shows the
  new meter on an unlocked puzzle: `Tuyere / InProgress`, `Pressure 0 / 1.5`.
- **The Crucible now plays end to end in the harness.** `crucible` already proved C1's ceiling;
  it now also plays **C2** (the **idler** → `ccw`, the wrong-way near-miss; one quench feed →
  pressure 1, the second feed → 2 and `overpressure`), **C3** (the cross-run alone → both consumers 1, under the 1.5
  ceiling; adding route A → the casting floor 2 and `overpressure`) and **CM-3** (gear + pipe
  install the staged panel, the three priming lines open in any order, the pour lever engages).
  A fresh save keeps every one of them `Locked`, so the scenario proves the machines and the
  rig, not the rewards — and asserts `branch-c: Locked` on the way out, so the gate stays honest.
- **The `branch` curve still plays A→B end to end on this code** — 10/10 docks, both capstones,
  both clue plates, and a reload that restores 2/3 clues (C's plate correctly asleep), 8 staged
  actions and hub stage 2. Its assertion needed updating from `2/2` clues to `2/3`: the run plays
  two branches, and the third plate belongs to a branch that is only `Available`.
- **The ceiling now reads in the world and on the HUD.** An over-fed machine is still
  `running`, so it used to draw the same healthy glow and spin as a working one — the
  validator could see `overpressure`, the player could not. Mounted parts in that state now
  redline (`CarryableRenderState.overpressured`, set from the graph's own warning), and the
  objective surface carries the machine's highest live output against the ceiling its data
  declares: `Pressure 1 / 1.5`, then `Pressure 2 / 1.5 — over ceiling`. Both are derived
  state, presentation-only; no rule, datum or tuning number changed.
- **Baseline hygiene from 21/10 is settled.** `hold`, `dock`, `arms`, `boot`, `guns` re-ran on
  `72efa4a` (start of this pass) and again on this pass's final code; both sets are `problems: []`
  (`arms`: 0.0001 m hand step, 4.8 rad/s turn rate, 0 torso hits).
- **The reward materials now have a consumer (§28).** The forge at the Great Regulator (27/10)
  spends them on `upgrade/reach` and `upgrade/load`; its live check is green after the 17/12
  harness repairs (see the 27/10 log).

## Forge — 27/10 continuation point (verified 17/12/2026)

The forge reward-material consumer was built: `src/game-state/upgrade-system.ts` (additive
projection — `applyTo` returns a new save frame, never mutates the running one; pre-existing
overrides a zero start), `src/data/upgrades.ts` (tables + a closed `raw/craft`/`blueprint`
catalogue that the pipeline rejects from the save codec), `src/presentation/hud.ts` (forge view +
upgrade rows under the existing material/blueprint pool), `src/levels/hub.ts` (forge interactable +
plate-only target), `src/main.ts` (forge dispatch in the step loop, startup inject-and-close, save
round-trip), `src/gameplay/interaction-system.ts` (forge-specific track injection), `src/gameplay/
phase-world.ts` (reach and carry-scale sourced from the upgrade level), `src/game-state/save-codec.
ts` + `src/gameplay/save-system.ts` (`upgrades` field round-trips through the save with the same
schema/mirrors pattern as `hints`). Logic suite: `tests/logic/upgrade-system.test.ts` (14 cases,
post-clamp finding) and `tests/logic/save-load.test.ts` (upgrade round-trip, sanity on non-empty +
empty frames).

**Verified 17/12/2026.** The committed check was red on re-run through three harness defects,
all repaired (`DOCS/WORK/2026-12-17/WORK.md`): a `materials` list added to `__probe.hud()`, an
`[save] autosave written (forge trigger)` log line added to `forgeOnce`, and the `reload.loaded`
regex un-doubled (`/[save] loaded autosave/`). Re-run result: `problems: []`, materials spent
to `scrap 0, brass 0`, `autosaved: true`, `loaded: true`, upgrade level restored on reload.
The 27/10 pass itself is recorded in `DOCS/WORK/2026-10-27/WORK.md`.

What came after: the 17/12 physics/mechanics pass (see Shipped state), including the C3 graph
arithmetic correction. Open product question unchanged: what the next upgrade *does*.

## Verification

- **17/12/2026 physics pass:** typecheck clean · **Tests** 67 files / **885** (865 at HEAD: +20
  for geometry, kinematic physics, carry/snap oriented checks and the C3 arithmetic changes) ·
  **Build** clean: `three` 624.62 kB (gzip 158.35), `app` 326.85 kB (gzip 93.98).
- **Live checks re-run 17/12/2026:** `forge`, `decoy`, `crucible`, `boot --production` and
  `branch` → `problems: []`; `branch` docked A/B 10/10 and C 6/6 pairs, restored the reload
  autosave, and ended **A/B/C Complete, hub stage 3, 3/3 clues**.
- **Typecheck** clean · **Tests** 65 files / **847** (845 at HEAD: +2 for the meter and the
  overpressure read) · **Build** clean: `three` 624.62 kB (gzip 158.35), `app` 316.61 kB (gzip
  90.75) — **+1.48 kB raw / +0.51 kB gzip** for the ceiling-readability pass.
- **`crucible` (dev) — `problems: []`:** player stands on the new floor at (12.2, 24.4), `y =
  0.002`, `grounded: true`; 3 parts / 2 sockets composed; first valve → `pressure 1`, `warnings:
  []`, `running`, `dropped: false`; second valve → `pressure 2`, `warnings: ["overpressure"]`,
  `dropped: false`; **the HUD reads `Pressure 2 / 1.5 — over ceiling` on `Tuyere`**, visible and
  marked; **C2**'s idler turns the vessel **`ccw`** and one feed reads 1, two trip the ceiling;
  **C3**'s cross-run feeds both consumers 2 and stacking route A reads 3 and trips; **CM-3**
  installs its panel, primes 3/3 and the pour lever engages; `branch-c` is `Locked` at the end
  (fresh save) — the gate being honest.
- **`boot --production` — `problems: []`**, imported body `gltf` (49 bones / 11 376 triangles).
- **`branch` (dev, clean profile) — `problems: []`:** all 10 A/B pairs docked on the **first**
  attempt, BM-1 and BM-2 rewards applied (branches A and B Complete), both plates discovered, hub
  stage 2, branch C `Available`; reload restores the autosave, **2/3 clues**, 8 staged actions and
  hub stage 2. It then plays **C's six C1–CM-3 pairs, all on their first attempt**, applies all
  four C rewards, completes Branch C, reaches `stage/crucible-restored`, wakes **and discovers**
  `clue/crucible-plate`, and ends at **A/B/C Complete, hub stage 3, 3/3 clues**. Along the way it
  refuses an **early pour** (`cm3/staged`) and recovers on the second pour after priming.
- **On this pass's final code:** `hold`, `dock`, `arms` and `boot`/`guns` (`--production`) all
  `problems: []` — `arms` walking 0.0001 m hand step, `handTurnRate` 4.81 (gate 12), `insideBody`
  0. These were also the 21/10 hygiene item; they now stand on the shipped three-branch build.

## Next up (start here)

1. **A human eye on the Great Crucible** (`?log=1`): walk in from the hall with Branch C open, read
   the three machines' frames (does the tuyere line read as one machine? does the C3 header read as
   one source to two consumers?), and check the third plate's row on the Regulator's plinth — two
   low plates either side of the column, one on it. The 17/12 pass replaced the fixed cubes with
   cylinders (tanks/vessels/outlets) and spread the C3 ports, but a human has not yet looked at
   the result; the harness proves position and state, not composition.
2. **Sign off `DOCS/CONTEXT/SNAP-ASSIST.md`** — the four checklist items (band edges 0.45 m / 20° /
   60°, whether punish is feedback-only, whether the ramp threshold moves to 0.35, whether the
   reward pulse is presentation-only). Then it is a small, testable change.
3. **The next upgrade increment (§28)** — the forge now consumes materials; what the next upgrade
   *does* in gameplay terms is the next product question.
4. **Completed in `v0.1.2`** — C3 & CM-3 live decoy scenarios now run inside `scripts/browser-check.mjs` (`decoy`), guarded by `tests/boundary/decoy-coverage.test.ts` and logic tests in `tests/logic/branch-c-crucible.test.ts`.
5. **Completed in `v0.1.4`** — `upgrade/rotate` live check (`forge`), `nextForgeOption()` / `syncForgeVerb()` fix, and `sandbox` shooting range + Branch B/C hazard knockback scenario are live and guarded by `tests/boundary/sandbox-coverage.test.ts`.
6. **Completed in `v0.1.5`** — Confirmed `startNewGame()` in `src/main.ts` calls `window.location.reload()` (resetting `hazards`, `range`, and `hazardPushRemaining` cleanly), fixed `ThreeRenderer` directional shadow frustum for Branches B/C, added `dispose()` cleanup (`hazardVisuals`, `targetVisuals`, `regulatorCoreMesh`), and added `moving-press` gantry frame (`pressFrame`).
7. **Completed in `v0.1.6`** — Audited all 8 Sculta GLBs, fixed `rifle.glb` backwards orientation, `pipe.glb` axis alignment, and `regulator_core.glb` non-uniform scaling (`uniformFit: true`), and passed live Chrome full A→B→C `branch` regression (`problems: []`).
8. **Completed in `v0.1.7`** — Converted `rifle.sculta` (`mag`, `grip`) and `regulator_core.sculta` (`ring_inner`) rotations from radians to degrees (`10`, `-14`, `45`), regenerated watertight GLBs via `npx -y sculta-3d eval --strict`, and fixed `moving-press` active slam contact height via `MOVING_PRESS_GEOMETRY` / `computeMovingPressHeadY()`.
9. **Completed in `v0.1.8`** — Replaced `HazardSystem`'s hardcoded capsule constants with `DEFAULT_PLAYER_TUNING.capsule`, passed the live crouched/standing capsule from `src/main.ts` (guarded by `tests/boundary/hazard-capsule-wiring.test.ts` + `tests/logic/hazard-system.test.ts`), and added direct unit coverage for `normalizePropGeometry` `alignMuzzleLength`, `baseFitHeight`, `unitFit`, and `unitFit: false` modes.
10. **Completed in `v0.1.9`** — Audited `src/gameplay/range-system.ts`, `src/data/targets.ts`, `src/gameplay/weapon-system.ts`, and `src/adapters/three-renderer.ts`; fixed `WeaponSystem.fireShot()`'s permanent `scratchUp` aim-basis poisoning and zenith/nadir collapse (with 2 failing-first regression tests in `tests/logic/weapon-system.test.ts`).
11. **Completed in `v0.1.10`** — Tracked `this.targetGeometry` in `ThreeRenderer`'s `this.disposables`, added executable disposal test `tests/logic/three-renderer-dispose.test.ts` (zero leaked / zero double-disposed constructor geometries and materials), and added constructor `*Geometry` tracking guard in `tests/boundary/three-renderer-hygiene.test.ts`.
12. **Completed in `v0.1.11`** — Stored `drop` and `range` directly on `Bullet` in `src/gameplay/weapon-system.ts` (copied from `definition` in `spawnBullet()`), eliminating the per-step global `weaponDefinitionOf()` lookup and silent `9.8`/`90` fallbacks for custom or colliding loadouts; verified with 2 failing-first tests in `tests/logic/weapon-system.test.ts`.
13. **Completed in `v0.1.12`** — Added yaw-oriented `HitVolume.obb` + `segmentOrientedBoxEntry()` in `src/gameplay/weapon-system.ts` and wired `PhaseWorld.loosePartVolumes()` to publish rotated bounding boxes and live `obb` data for loose carryables (5 failing-first tests across `tests/logic/weapon-system.test.ts` and `tests/logic/phase-world.test.ts`).
14. **Completed in `v0.1.13`** — Fixed `HazardSystem` multi-hazard simultaneous overlap selection and knockback interruption by adding nearest-hazard XZ center priority (deterministic definition-order tie-break) and `GLOBAL_HIT_COOLDOWN_SECONDS = 0.25` (cleared in `reset()`), verified with 2 new tests in `tests/logic/hazard-system.test.ts` and live Chrome `sandbox` + `boot --production` (`problems: []`).
15. **Completed in `v0.1.14`** — Hardened `extractMergedGeometry()` (exported) and `normalizePropGeometry()` in `src/adapters/gltf-props.ts` against empty, positionless, empty-index, and normal-missing meshes/boxes (3 new tests in `tests/logic/prop-models.test.ts`), and added unknown/`null` `hitId` plus invalid `dt` (`0`, negative, `NaN`, `±Infinity`) edge-case tests in `tests/logic/range-system.test.ts`; verified with live Chrome `sandbox` and `boot --production` (`problems: []`).
16. **Completed in `v0.1.15`** — Added `this.disposed` lifecycle guard in `src/adapters/three-renderer.ts` across `upgradePropModels()` and `upgradePlayerBody()` async boundaries (immediately disposing late-resolving `BufferGeometry` / `PlayerBody` assets and resetting `this.body = this.character` in `dispose()`), verified with 3 tests in `tests/logic/three-renderer-dispose.test.ts`, a hygiene guard in `tests/boundary/three-renderer-hygiene.test.ts`, and live Chrome `boot --production` + `sandbox` (`problems: []`).
17. **Completed in `v0.1.16`** — Fixed `GltfCharacterBody.dispose()` (`src/adapters/gltf-character.ts`) to be idempotent, uncache the `AnimationMixer` root after stopping actions, and dispose deduplicated skeletons, geometries, textures, and materials across `this.skinned` and `this.object.traverse(...)`; verified with 2 failing-first tests in `tests/logic/gltf-character-dispose.test.ts` and live Chrome `boot --production` + `arms` (`problems: []`).
18. **Completed in `v0.1.17`** — Fixed `WeaponSystem.stepBullets()` exact-distance tie ordering (`src/gameplay/weapon-system.ts`) so static `worldHit` and earlier `HitVolume`s win ties (strict `<`, matching `KinematicPhysics.castRay()`) while end-of-segment hits still register when `bestNormal === null`; audited `CharacterRig.dispose()` (all owned resources freed; idempotence guard absent). Verified with 5 tests in `tests/logic/weapon-system.test.ts` (3 red before fix) and live Chrome `guns --production`, `sandbox`, and `boot --production` (`problems: []`).
19. **Completed in `v0.1.18`** — Fixed `WeaponSystem.stepBullets()` bullet `range` clipping (`src/gameplay/weapon-system.ts`) so final-step rays and `HitVolume` checks clamp to `remainingRange`, `range <= 0` / non-finite ranges expire before raycasting, and exact-multiple flights deactivate immediately without overshooting or lingering. Verified with 5 tests in `tests/logic/weapon-system.test.ts` (4 red before fix) and live Chrome `guns --production`, `sandbox`, and `boot --production` (`problems: []`).
20. **Next unblocked audit item:** Add `CharacterRig.dispose()` idempotence guard (`src/adapters/character-rig.ts`) with a unit test, and audit `src/adapters/three-renderer.ts` `targetVisuals` / `hazardVisuals` runtime disposal paths when definitions change or shrink.

**Limits:** the harness's route planner takes every door as open, so it is a *room* tool, never a
gate check — gating is proven by the boot log and the access-gate suite. `crucible` stands the
player by direct teleport (route planning is not used for entry) and reads derived machine state,
which exists while the branch is `Locked`; that is deliberate, and it means the scenario does not
prove C1 *completes* on a fresh save (the `branch` run and the logic suite cover the puzzle side).
Carry scenarios (`dock`, `branch`, `crucible`) need the **dev server** (a production build serves no
TypeScript for the harness's route planner). The Crucible's room is roughly 15 × 12 m of floor with
four machine framings; if a future machine needs more floor, the room's east wall is the only wall
with room to move.
