import { describe, expect, it } from 'vitest';

import { BRANCH_A_ID, BRANCH_B_ID, BRANCH_C_ID, BRANCH_DEFINITIONS } from '../../src/data/branches.ts';
import { CLUE_DEFINITIONS, CLUE_REGULATOR_PLATE } from '../../src/data/clues.ts';
import { HUB_STAGE_DEFINITIONS } from '../../src/data/hub-stages.ts';
import { ProgressionSystem } from '../../src/game-state/progression-system.ts';
import { HUB_DOORS, POWER_TRUNK_Y_MAX, POWER_TRUNK_Y_MIN, hubMeshes, hubVisualKey } from '../../src/levels/hub.ts';
import type { LabWorldMesh } from '../../src/ports/render-port.ts';

/**
 * The M9 walkthrough's *colour facts*, pinned (PROJECT_STATE "Human Check Needed").
 *
 * CHK-11.1 verified every non-visual item of the M4/M6/M9 walkthroughs in a real
 * browser and deliberately left "the colours" to a human eye — but the colours the
 * walkthrough names (red slabs, gold trunk/bus, warming column, plate
 * dark → gold → teal) are **pure data**: `hubMeshes` is a documented pure function
 * of progression state, and `ThreeRenderer.setLabWorld` applies `mesh.color` to the
 * material verbatim (no tint, no light-dependent recomputation of the authored
 * value). So the facts an eye would confirm are facts about this data, and a suite
 * can pin them exactly the way `scanner-overlay` pins its timing.
 *
 * What still genuinely needs an eye is everything *downstream* of these values:
 * tone mapping (ACES filmic) and lighting change how #8a3b2f *looks* without
 * changing that it is authored — that judgement stays with the walkthrough. What
 * can no longer silently regress is the state→colour mapping itself.
 *
 * The hex literals here ARE the walkthrough's facts. If a deliberate aesthetic pass
 * re-authors a colour in `levels/hub.ts`, update the matching literal here in the
 * same commit — that is the review conversation, not a false alarm.
 */

const REGULATOR_DORMANT = 0x6f7b86;
const REGULATOR_WARMED = 0x6f9aa6; // stage 1: "Pressure Line Online"
const REGULATOR_RESTORED = 0xd2b04f; // stage 3: "Crucible Restored"
const SEALED_RED = 0x8a3b2f;
const OPEN_TEAL = 0x5fb8a6;
const STONE = 0x4a5057;
const TRUNK_OFF = 0x3a3f45;
const TRUNK_GOLD = 0xd2b04f;
const PLATE_DORMANT = 0x2f3439;
const PLATE_AWAKE_GOLD = 0xb08a4a;
const PLATE_READ_TEAL = 0x5fb8a6;

function progression(): ProgressionSystem {
  return new ProgressionSystem(BRANCH_DEFINITIONS, HUB_STAGE_DEFINITIONS);
}

function stateReader(system: ProgressionSystem) {
  return (branchId: string) => system.branchState(branchId);
}

/** Boxes spanning z 19.65–19.85, 2 m wide, full door height: only slabs match. */
function slabs(meshes: ReadonlyArray<LabWorldMesh>, doorX: number): LabWorldMesh[] {
  return meshes.filter(
    (mesh) =>
      Math.abs(mesh.max.x - mesh.min.x - 2) < 1e-9 &&
      mesh.min.y === 0 &&
      mesh.max.y === 3.2 &&
      mesh.min.z > 19.6 &&
      mesh.min.z < 19.7 &&
      mesh.max.z > 19.8 &&
      mesh.max.z < 19.9 &&
      mesh.min.x > doorX - 1.05 &&
      mesh.max.x < doorX + 1.05
  );
}

/** Door posts at a door's x (0.2 m wide, full height, in front of the north wall). */
function doorPosts(meshes: ReadonlyArray<LabWorldMesh>, doorX: number): LabWorldMesh[] {
  return meshes.filter(
    (mesh) =>
      Math.abs(mesh.max.x - mesh.min.x - 0.2) < 1e-9 &&
      mesh.min.y === 0 &&
      mesh.max.y === 3.2 &&
      Math.abs((mesh.min.x + mesh.max.x) / 2 - (doorX - 1.1)) < 1e-9 ||
      (Math.abs(mesh.max.x - mesh.min.x - 0.2) < 1e-9 &&
        mesh.min.y === 0 &&
        mesh.max.y === 3.2 &&
        Math.abs((mesh.min.x + mesh.max.x) / 2 - (doorX + 1.1)) < 1e-9)
  );
}

/** A branch's trunk line: the 0.3 m-wide overhead box reaching its door above the 3.2 m lintel. */
function trunk(meshes: ReadonlyArray<LabWorldMesh>, doorX: number): LabWorldMesh | undefined {
  return meshes.find(
    (mesh) =>
      Math.abs(mesh.max.x - mesh.min.x - 0.3) < 1e-9 &&
      mesh.min.y === POWER_TRUNK_Y_MIN &&
      mesh.max.y === POWER_TRUNK_Y_MAX &&
      Math.abs((mesh.min.x + mesh.max.x) / 2 - doorX) < 1e-9 &&
      mesh.min.z >= 8
  );
}

/** The shared bus: the only trunk-height box spanning the hall. */
function bus(meshes: ReadonlyArray<LabWorldMesh>): LabWorldMesh | undefined {
  return meshes.find(
    (mesh) =>
      mesh.min.y === POWER_TRUNK_Y_MIN &&
      mesh.max.y === POWER_TRUNK_Y_MAX &&
      mesh.max.x - mesh.min.x > 12
  );
}

/** The Regulator column: the only box from y = 1 to y = 5. */
function column(meshes: ReadonlyArray<LabWorldMesh>): LabWorldMesh | undefined {
  return meshes.find((mesh) => mesh.min.y === 1 && mesh.max.y === 5);
}

/**
 * A low plate: 1.0 m wide, y 0.45–0.9, flush on the plinth's front face (z = 14). The thermal
 * and Crucible plates are the two of these (at x = -2.1 and x = 1.1), so colour facts about
 * them have to be read by geometry — the hall's door posts are the same teal as a *read*
 * plate, and the warmed column is the same gold as an *awake* one.
 */
function lowPlate(meshes: ReadonlyArray<LabWorldMesh>, minX: number): LabWorldMesh | undefined {
  return meshes.find(
    (mesh) =>
      Math.abs(mesh.min.x - minX) < 1e-9 &&
      Math.abs(mesh.max.x - (minX + 1.0)) < 1e-9 &&
      Math.abs(mesh.min.y - 0.45) < 1e-9 &&
      Math.abs(mesh.max.y - 0.9) < 1e-9 &&
      Math.abs(mesh.max.z - 14) < 1e-9
  );
}

const THERMAL_PLATE_X = -2.1;
const CRUCIBLE_PLATE_X = 1.1;

/** The clue plate: 1.2 m wide, y 2.0–2.55, flush on the column's front plane (z = 15). */
function plate(meshes: ReadonlyArray<LabWorldMesh>): LabWorldMesh | undefined {
  return meshes.find(
    (mesh) =>
      Math.abs(mesh.max.x - mesh.min.x - 1.2) < 1e-9 &&
      mesh.min.y === 2 &&
      Math.abs(mesh.max.y - 2.55) < 1e-9 &&
      Math.abs(mesh.max.z - 15) < 1e-9
  );
}

describe('Crucible Hall — the walkthrough colour facts, as data (§6, §26)', () => {
  it('a fresh game: the sealed doors are red, the open doorway has no slab, everything else is cold', () => {
    const system = progression();
    const meshes = hubMeshes(stateReader(system), system.hubStageIndex, () => false);

    // Walkthrough step 2: A is the one open doorway (it is this branch's, by design);
    // B is gated behind A (§6 beat 5) and C is still a sealed visual, so both are red
    // slabs on a fresh game.
    expect(slabs(meshes, HUB_DOORS[1]!.x)).toHaveLength(1);
    expect(slabs(meshes, HUB_DOORS[2]!.x)).toHaveLength(1);
    expect(slabs(meshes, HUB_DOORS[0]!.x)).toHaveLength(0);
    expect(slabs(meshes, HUB_DOORS[1]!.x)[0]!.color).toBe(SEALED_RED);
    expect(slabs(meshes, HUB_DOORS[2]!.x)[0]!.color).toBe(SEALED_RED);

    // The open door's posts are lit teal; the sealed ones stay stone. (Each door
    // has exactly two posts — the count is asserted so this cannot pass vacuously.)
    expect(doorPosts(meshes, HUB_DOORS[0]!.x)).toHaveLength(2);
    expect(doorPosts(meshes, HUB_DOORS[1]!.x)).toHaveLength(2);
    expect(doorPosts(meshes, HUB_DOORS[2]!.x)).toHaveLength(2);
    for (const post of doorPosts(meshes, HUB_DOORS[0]!.x)) expect(post.color).toBe(OPEN_TEAL);
    for (const post of doorPosts(meshes, HUB_DOORS[1]!.x)) expect(post.color).toBe(STONE);
    for (const post of doorPosts(meshes, HUB_DOORS[2]!.x)) expect(post.color).toBe(STONE);

    // Dormant hall: every trunk and the bus cold, the column cold.
    for (const door of HUB_DOORS) expect(trunk(meshes, door.x)?.color).toBe(TRUNK_OFF);
    expect(bus(meshes)?.color).toBe(TRUNK_OFF);
    expect(column(meshes)?.color).toBe(REGULATOR_DORMANT);
  });

  it('the plate on the column is dark while Branch A is incomplete (walkthrough step 3)', () => {
    const system = progression();
    const meshes = hubMeshes(stateReader(system), system.hubStageIndex, () => false);

    expect(CLUE_DEFINITIONS).toHaveLength(3); // one plate per branch that ships a clue
    expect(plate(meshes)?.color).toBe(PLATE_DORMANT);
    expect(system.hasClue(CLUE_REGULATOR_PLATE)).toBe(false);
  });

  it('completing Branch A: the Thermal Line opens, the Crucible stays gated, the A trunk and bus light gold, the column warms, the plate goes gold', () => {
    const system = progression();
    // Branch A is P1–P3 **and its final machine** (§7/OQ-3): the branch, the hub stage
    // and the clue all land when the dynamo runs, which is §6 beats 6–8 in order.
    system.update(['P1', 'P2', 'P3', 'BM-1']);
    expect(system.hubStage.id).toBe('stage/pressure-online');

    const meshes = hubMeshes(stateReader(system), system.hubStageIndex, (id) => system.hasClue(id));

    // The only slab that remains is Branch C's — still gated behind B's completion, and
    // still red. Gating is the same red slab as a build-time seal, so the hall cannot draw
    // a door it would refuse (§26: the mesh is a function of `canEnter`).
    expect(slabs(meshes, HUB_DOORS[0]!.x)).toHaveLength(0);
    expect(slabs(meshes, HUB_DOORS[1]!.x)).toHaveLength(0);
    expect(slabs(meshes, HUB_DOORS[2]!.x)[0]!.color).toBe(SEALED_RED);

    // Walkthrough step 4: trunk lines/bus gold with the Regulator column warming.
    expect(trunk(meshes, HUB_DOORS[0]!.x)?.color).toBe(TRUNK_GOLD);
    expect(trunk(meshes, HUB_DOORS[1]!.x)?.color).toBe(TRUNK_OFF);
    expect(trunk(meshes, HUB_DOORS[2]!.x)?.color).toBe(TRUNK_OFF);
    expect(bus(meshes)?.color).toBe(TRUNK_GOLD);
    expect(column(meshes)?.color).toBe(REGULATOR_WARMED);
    expect(system.branchState(BRANCH_A_ID)).toBe('Complete');
    // Branch B ships and is gated behind A, so it is Available now; C is gated behind B too.
    expect(system.branchState(BRANCH_B_ID)).toBe('Available');
    expect(system.branchState(BRANCH_C_ID)).toBe('Locked');
  });

  it('completing Branch B: the Crucible opens, its slab goes, but its trunk waits for C to complete', () => {
    const system = progression();
    system.update(['P1', 'P2', 'P3', 'BM-1', 'B1', 'B2', 'B3', 'BM-2']);
    expect(system.branchState(BRANCH_B_ID)).toBe('Complete');
    expect(system.branchState(BRANCH_C_ID)).toBe('Available');

    const meshes = hubMeshes(stateReader(system), system.hubStageIndex, () => false);

    // No slabs anywhere: all three doors are open.
    for (const door of HUB_DOORS) expect(slabs(meshes, door.x)).toHaveLength(0);
    // A trunk lights the door it reaches when that branch *completes* — so B's is gold and
    // C's is still cold, even though C's door is now passable. Draw what progression says.
    expect(trunk(meshes, HUB_DOORS[1]!.x)?.color).toBe(TRUNK_GOLD);
    expect(trunk(meshes, HUB_DOORS[2]!.x)?.color).toBe(TRUNK_OFF);
    // The stage is still "Regulator Awake": two plates awake (A's and B's), the Crucible's
    // asleep until its own branch completes.
    expect(system.hubStage.id).toBe('stage/regulator-awake');
    expect(lowPlate(meshes, THERMAL_PLATE_X)?.color).toBe(PLATE_AWAKE_GOLD);
    expect(lowPlate(meshes, CRUCIBLE_PLATE_X)?.color).toBe(PLATE_DORMANT);
  });

  it('completing Branch C: all three trunk lines and plates are lit, and the Regulator reaches its last stage', () => {
    const system = progression();
    system.update(['P1', 'P2', 'P3', 'BM-1', 'B1', 'B2', 'B3', 'BM-2', 'C1', 'C2', 'C3', 'CM-3']);
    expect(system.branchState(BRANCH_C_ID)).toBe('Complete');
    expect(system.hubStage.id).toBe('stage/crucible-restored');

    const meshes = hubMeshes(stateReader(system), system.hubStageIndex, () => false);

    for (const door of HUB_DOORS) {
      expect(slabs(meshes, door.x), `${door.branchId} still has a slab`).toHaveLength(0);
      expect(trunk(meshes, door.x)?.color, `${door.branchId} trunk`).toBe(TRUNK_GOLD);
    }
    expect(column(meshes)?.color).toBe(REGULATOR_RESTORED);
    // All three story plates awake, none read: the column plate on the Regulator and the two
    // low plates either side of it. Read by geometry, not by colour count (a door post is the
    // same teal as a read plate).
    expect(plate(meshes)?.color).toBe(PLATE_AWAKE_GOLD);
    expect(lowPlate(meshes, THERMAL_PLATE_X)?.color).toBe(PLATE_AWAKE_GOLD);
    expect(lowPlate(meshes, CRUCIBLE_PLATE_X)?.color).toBe(PLATE_AWAKE_GOLD);
  });

  it('the plate lifecycle is dark → gold → teal, driven by discovery alone (walkthrough steps 4–5)', () => {
    const system = progression();
    system.update(['P1', 'P2', 'P3', 'BM-1']);
    const read = stateReader(system);

    // Awake and unread: gold.
    const awake = hubMeshes(read, system.hubStageIndex, (id) => system.hasClue(id));
    expect(plate(awake)?.color).toBe(PLATE_AWAKE_GOLD);

    // Walkthrough step 5: focusing the plate discovers the clue — and the plate
    // turns teal because `hasClue` says so, not because anything moved.
    expect(system.discoverClue(CLUE_REGULATOR_PLATE)).toBe(true);
    const readState = hubMeshes(read, system.hubStageIndex, (id) => system.hasClue(id));
    expect(plate(readState)?.color).toBe(PLATE_READ_TEAL);

    // The read state is the clue set, nothing else: the same geometry, one colour.
    expect(plate(readState)).toEqual({ ...plate(awake)!, color: PLATE_READ_TEAL });
  });

  it('connects every branch trunk line to the shared bus in X and Z', () => {
    const system = progression();
    const meshes = hubMeshes(stateReader(system), system.hubStageIndex, () => false);
    const sharedBus = bus(meshes);

    expect(sharedBus).toBeDefined();
    for (const door of HUB_DOORS) {
      const line = trunk(meshes, door.x);
      expect(line, `${door.branchId} trunk`).toBeDefined();
      expect(sharedBus!.min.x, `bus covers ${door.branchId} west edge`).toBeLessThanOrEqual(line!.min.x);
      expect(sharedBus!.max.x, `bus covers ${door.branchId} east edge`).toBeGreaterThanOrEqual(line!.max.x);
      expect(line!.min.z, `${door.branchId} trunk meets bus Z`).toBeLessThanOrEqual(sharedBus!.max.z);
      expect(line!.max.z, `${door.branchId} trunk meets bus Z`).toBeGreaterThanOrEqual(sharedBus!.min.z);
    }
  });

  it('sanitises negative, fractional, and non-finite stageIndex values for the Regulator column', () => {
    const read = stateReader(progression());
    const colColor = (stage: number) => column(hubMeshes(read, stage, () => false))?.color;

    expect(colColor(-2)).toBe(REGULATOR_DORMANT);
    expect(colColor(Number.NaN)).toBe(REGULATOR_DORMANT);
    expect(colColor(1.9)).toBe(REGULATOR_WARMED);
    expect(colColor(Number.POSITIVE_INFINITY)).toBe(REGULATOR_RESTORED);
    expect(colColor(Number.NEGATIVE_INFINITY)).toBe(REGULATOR_DORMANT);
  });

  it('hubVisualKey changes when a clue is discovered even if stage, actions, and doors do not move', () => {
    const system = progression();
    system.update(['P1', 'P2', 'P3', 'BM-1']);
    const read = stateReader(system);
    const keyOf = (actionsVersion = 0) =>
      hubVisualKey(read, system.hubStageIndex, actionsVersion, (id) => system.hasClue(id));

    const beforeClue = keyOf();
    expect(keyOf()).toBe(beforeClue);

    expect(system.discoverClue(CLUE_REGULATOR_PLATE)).toBe(true);
    const afterClue = keyOf();
    expect(afterClue).not.toBe(beforeClue);

    expect(keyOf(1)).not.toBe(afterClue);
    system.update(['B1', 'B2', 'B3', 'BM-2']);
    expect(keyOf(1)).not.toBe(afterClue);
  });

  it('tags all three hub clue plates with model clue-plate', () => {
    const system = progression();
    const meshes = hubMeshes(stateReader(system), system.hubStageIndex, () => false);
    const plates = meshes.filter((mesh) => mesh.model === 'clue-plate');
    expect(plates).toHaveLength(CLUE_DEFINITIONS.length);
    expect(lowPlate(meshes, -2.1)?.model).toBe('clue-plate');
    expect(lowPlate(meshes, 1.1)?.model).toBe('clue-plate');
  });

  it('tags the Great Regulator plinth, column, and cap with hero models across stages', () => {
    const system = progression();
    const dormant = hubMeshes(stateReader(system), system.hubStageIndex, () => false);
    expect(dormant.filter((mesh) => mesh.model === 'regulator-column')).toHaveLength(1);
    expect(column(dormant)?.model).toBe('regulator-column');
    expect(column(dormant)?.color).toBe(REGULATOR_DORMANT);
    const plinth = dormant.find((mesh) => mesh.min.y === 0 && mesh.max.y === 1);
    const cap = dormant.find((mesh) => mesh.min.y === 5 && mesh.max.y === 5.6);
    expect(dormant.filter((mesh) => mesh.model === 'regulator-plinth')).toHaveLength(1);
    expect(plinth?.model).toBe('regulator-plinth');
    expect(plinth?.color).toBe(STONE);
    expect(dormant.filter((mesh) => mesh.model === 'regulator-cap')).toHaveLength(1);
    expect(cap?.model).toBe('regulator-cap');
    expect(cap?.color).toBe(STONE);

    system.update(['P1', 'P2', 'P3', 'BM-1']);
    const warmed = hubMeshes(stateReader(system), system.hubStageIndex, () => false);
    expect(warmed.filter((mesh) => mesh.model === 'regulator-column')).toHaveLength(1);
    expect(column(warmed)?.model).toBe('regulator-column');
    expect(column(warmed)?.color).toBe(REGULATOR_WARMED);
    expect(warmed.filter((mesh) => mesh.model === 'regulator-plinth')).toHaveLength(1);
    expect(warmed.filter((mesh) => mesh.model === 'regulator-cap')).toHaveLength(1);
  });

  it('routes all power trunks and the shared bus cleanly above the doorway signboards, beacons, and overhead cable bridges, and below the wall coping', () => {
    const system = progression();
    const meshes = hubMeshes(stateReader(system), system.hubStageIndex, () => false);
    const trunks = meshes.filter((mesh) => mesh.model === 'power-trunk');
    expect(trunks.length).toBeGreaterThanOrEqual(4);
    for (const mesh of trunks) {
      // Signboards span y = 3.32..3.88, beacons 3.49..3.71, cable bridges 3.74..3.88; wall coping starts at 4.00.
      expect(mesh.min.y).toBeGreaterThan(3.88);
      expect(mesh.max.y).toBeLessThan(4.0);
    }
  });

  it('tags locked branch door slabs with model door-slab, all door posts with model door-post, and all trunks plus shared bus with power-trunk', () => {
    const system = progression();
    const fresh = hubMeshes(stateReader(system), system.hubStageIndex, () => false);
    expect(fresh.filter((mesh) => mesh.model === 'door-slab')).toHaveLength(2);
    expect(fresh.filter((mesh) => mesh.model === 'door-post')).toHaveLength(6);
    expect(fresh.filter((mesh) => mesh.model === 'power-trunk')).toHaveLength(4);
    expect(slabs(fresh, HUB_DOORS[1]!.x)[0]?.model).toBe('door-slab');
    expect(slabs(fresh, HUB_DOORS[2]!.x)[0]?.model).toBe('door-slab');
    expect(bus(fresh)?.model).toBe('power-trunk');
    expect(bus(fresh)?.color).toBe(TRUNK_OFF);
    for (const door of HUB_DOORS) {
      for (const post of doorPosts(fresh, door.x)) expect(post.model).toBe('door-post');
      expect(trunk(fresh, door.x)?.model).toBe('power-trunk');
      expect(trunk(fresh, door.x)?.color).toBe(TRUNK_OFF);
    }

    system.update(['P1', 'P2', 'P3', 'BM-1']);
    const afterA = hubMeshes(stateReader(system), system.hubStageIndex, () => false);
    expect(afterA.filter((mesh) => mesh.model === 'door-slab')).toHaveLength(1);
    expect(afterA.filter((mesh) => mesh.model === 'door-post')).toHaveLength(6);
    expect(afterA.filter((mesh) => mesh.model === 'power-trunk')).toHaveLength(4);
    expect(slabs(afterA, HUB_DOORS[2]!.x)[0]?.model).toBe('door-slab');
    expect(trunk(afterA, HUB_DOORS[0]!.x)?.color).toBe(TRUNK_GOLD);
    expect(bus(afterA)?.color).toBe(TRUNK_GOLD);

    system.update(['P1', 'P2', 'P3', 'BM-1', 'B1', 'B2', 'B3', 'BM-2']);
    const afterB = hubMeshes(stateReader(system), system.hubStageIndex, () => false);
    expect(afterB.filter((mesh) => mesh.model === 'door-slab')).toHaveLength(0);
    expect(afterB.filter((mesh) => mesh.model === 'door-post')).toHaveLength(6);
    expect(afterB.filter((mesh) => mesh.model === 'power-trunk')).toHaveLength(4);
    for (const post of doorPosts(afterB, HUB_DOORS[2]!.x)) {
      expect(post.model).toBe('door-post');
      expect(post.color).toBe(OPEN_TEAL);
    }
  });
});
