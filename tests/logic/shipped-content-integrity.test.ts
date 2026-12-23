import { describe, expect, it } from 'vitest';

import { BRANCH_A_ID, BRANCH_B_ID, BRANCH_C_ID, BRANCH_DEFINITIONS } from '../../src/data/branches.ts';
import { COMPONENT_DEFINITIONS, componentDefinitionOf } from '../../src/data/components.ts';
import { HUB_STAGE_DEFINITIONS } from '../../src/data/hub-stages.ts';
import { MACHINE_DEFINITIONS } from '../../src/data/machines.ts';
import { PUZZLE_DEFINITIONS } from '../../src/data/puzzles/index.ts';
import { REWARD_DEFINITIONS } from '../../src/data/rewards.ts';
import { SOCKET_DEFINITIONS, socketDefinitionOf } from '../../src/data/sockets.ts';
import { assignedPose } from '../../src/game-state/snap-rules.ts';
import { DEFAULT_SNAP_TUNING } from '../../src/gameplay/snap-system.ts';
import { carryHoldDistance } from '../../src/core/arm-ik.ts';
import { rotatedHalfExtents } from '../../src/core/geometry.ts';
import { DEFAULT_MANIPULATION_TUNING } from '../../src/gameplay/manipulation-system.ts';
import { ComponentRegistry } from '../../src/game-state/component-registry.ts';
import { ProgressionSystem } from '../../src/game-state/progression-system.ts';
import {
  SHIPPED_CARRYABLES,
  SHIPPED_COMPONENTS,
  SHIPPED_INTERACTABLES,
  SHIPPED_SOCKETS,
  SHIPPED_WORLD
} from '../../src/levels/shipped-content.ts';
import {
  BM1_ANCHORS,
  BM1_FIXED,
  BM1_WORLD,
  bm1PropMeshes,
  BRANCH_A_INTERACTABLES,
  P3_ANCHORS,
  P3_FIXED,
  P3_WORLD
} from '../../src/levels/branch-a.ts';
import {
  B1_ANCHORS,
  B1_FIXED,
  B1_WORLD,
  B2_ANCHORS,
  B2_FIXED,
  B2_WORLD,
  B3_ANCHORS,
  B3_FIXED,
  B3_WORLD,
  BM2_ANCHORS,
  BM2_FIXED,
  BM2_WORLD,
  bm2PropMeshes,
  BRANCH_B_INTERACTABLES
} from '../../src/levels/branch-b.ts';
import {
  BRANCH_C_INTERACTABLES,
  C1_ANCHORS,
  C1_FIXED,
  C1_WORLD,
  C2_ANCHORS,
  C2_FIXED,
  C2_WORLD,
  C3_ANCHORS,
  C3_FIXED,
  C3_WORLD,
  CM3_ANCHORS,
  CM3_FIXED,
  CM3_WORLD,
  cm3PropMeshes
} from '../../src/levels/branch-c.ts';
import { KinematicPhysics } from '../../src/adapters/kinematic-physics.ts';
import { vec3 } from '../../src/core/vec3.ts';
import { DEFAULT_PLAYER_TUNING } from '../../src/gameplay/player-controller.ts';
import { hubColliders } from '../../src/levels/hub.ts';
import type { BranchState } from '../../src/game-state/progression-system.ts';

/**
 * SHIPPED CONTENT INTEGRITY — "assembled" is not the same as "reachable".
 *
 * Every system suite is green while a *link* between them is missing, because each
 * suite hands its system the content it needs. The composition root is where the links
 * actually happen, and the failure mode is silent: content that is placed, machined,
 * rewarded and rendered, but that belongs to no branch. `ProgressionSystem`
 * `initialPuzzleState` answers `Locked` for a puzzle no branch owns, and a gated SM
 * never evaluates (§25) — so the machine runs, the props light, and the puzzle can
 * never complete. BM-1 "Pressure Dynamo" shipped that way: the MVP's capstone was
 * uncompletable, with a green suite and a running machine.
 *
 * These assertions run against the **shipped data the composition root assembles** (the
 * same modules `main.ts` imports), never a fixture, so adding a puzzle without wiring it
 * into a branch — or a branch without its content, a puzzle without its reward, a
 * required part that is not placed — fails here instead of shipping.
 */

/** The same bundle `main.ts` builds: placed components from both level files. */
function shippedRegistry(): ComponentRegistry {
  return new ComponentRegistry(COMPONENT_DEFINITIONS, [...SHIPPED_COMPONENTS]);
}

function shippedProgression(): ProgressionSystem {
  return new ProgressionSystem(BRANCH_DEFINITIONS, HUB_STAGE_DEFINITIONS);
}

describe('shipped content — every puzzle is reachable (§6, §7, §25, §26)', () => {
  it('gives every shipped puzzle a branch, and never leaves one permanently Locked', () => {
    const progression = shippedProgression();
    expect(PUZZLE_DEFINITIONS.length).toBeGreaterThan(0);

    for (const definition of PUZZLE_DEFINITIONS) {
      // A puzzle with no branch is one the player can stand in and never finish: the
      // §25 gating states do not evaluate, so `Locked` is permanent.
      const branch = progression.branchOf(definition.id);
      expect(branch, `${definition.id} belongs to no branch`).not.toBeNull();
      // A puzzle in an ungated branch starts in play. A puzzle in a *gated* branch starts
      // `Locked` on purpose — the composition's `syncBranchAccess` walks it
      // `Locked → Available → InProgress` the moment its gating branch completes (§6
      // beat 5 / §25). The failure to guard against is a puzzle born Locked with no way
      // to open, so gated puzzles must name a requirement.
      if (progression.initialPuzzleState(definition.id) === 'Locked') {
        expect(
          branch?.requiresBranches.length ?? 0,
          `${definition.id} is gated with no requirement — it can never open`
        ).toBeGreaterThan(0);
      }
    }

    // And the gate is satisfiable: completing every gating branch opens every puzzle. Branch
    // C is gated behind B as well as A (§6 beat 5), so "after A" is not enough — and asserting
    // that here is what catches a third branch wired behind a gate nothing can close.
    progression.update(['P1', 'P2', 'P3', 'BM-1']);
    expect(progression.initialPuzzleState('C1'), 'C1 opened without Branch B').toBe('Locked');

    progression.update(['P1', 'P2', 'P3', 'BM-1', 'B1', 'B2', 'B3', 'BM-2', 'C1', 'C2', 'C3', 'CM-3', 'W1', 'W2', 'W3']);
    for (const definition of PUZZLE_DEFINITIONS) {
      expect(
        progression.initialPuzzleState(definition.id),
        `${definition.id} never becomes playable`
      ).not.toBe('Locked');
    }
  });

  it('completes Branch A only when its final machine has run (§6 beats 5–8)', () => {
    const progression = shippedProgression();

    // P1, P2 and P3 are the branch's teaching and open-ended machines; BM-1 is the
    // branch's *final* machine. Its activation is beat 6, so the reward/access beat and
    // the central-machine clue (beat 8) come after it — not before.
    progression.update(['P1', 'P2', 'P3']);
    expect(progression.branchState(BRANCH_A_ID)).toBe('InProgress');
    expect(progression.hubStage.id).toBe('stage/dormant');

    progression.update(['P1', 'P2', 'P3', 'BM-1']);
    expect(progression.branchState(BRANCH_A_ID)).toBe('Complete');
    expect(progression.hubStage.id).toBe('stage/pressure-online');
  });

  it('defines a reward for every shipped puzzle milestone, and every milestone only once', () => {
    const milestoneIds = REWARD_DEFINITIONS.map((definition) => definition.id);

    for (const definition of PUZZLE_DEFINITIONS) {
      expect(milestoneIds, `${definition.id} has no reward`).toContain(definition.milestoneId);
    }
    expect(new Set(milestoneIds).size).toBe(milestoneIds.length);
  });

  it('defines the machine every shipped puzzle activates on', () => {
    const machineIds = MACHINE_DEFINITIONS.map((machine) => machine.id);

    for (const definition of PUZZLE_DEFINITIONS) {
      // The activation table is closed (`machineRunning` is the only rule), so a puzzle
      // whose machine id is not defined can never leave `Validated`.
      expect(machineIds, `${definition.id} names an undefined machine`).toContain(
        definition.activation.machineId
      );
    }
  });

  it('places every part the puzzles require, and defines every placed socket', () => {
    const socketDefinitionIds = SOCKET_DEFINITIONS.map((definition) => definition.id);
    for (const socket of [...SHIPPED_SOCKETS]) {
      expect(
        socketDefinitionIds,
        `${socket.id} references unknown socket definition ${socket.defId}`
      ).toContain(socket.defId);
    }

    const registry = shippedRegistry();
    const requiredIds = registry.all
      .filter((instance) => instance.flags.required !== undefined)
      .map((instance) => instance.id);
    expect(requiredIds.length).toBeGreaterThan(0);

    // EC-GEN-01 as the composition root runs it: unknown definitions and unplaced
    // required parts are reported, never repaired — so they must be empty here.
    expect(registry.checkIntegrity(requiredIds)).toEqual([]);

    // The same `required` flag is what the HUD's "parts needed" counter reads, and it
    // must name a puzzle that exists (§27.3).
    const puzzleIds = PUZZLE_DEFINITIONS.map((definition) => definition.id);
    for (const instance of registry.all) {
      const requiredBy = instance.flags.required;
      if (requiredBy === undefined) continue;
      expect(puzzleIds, `${instance.id} is required by unknown puzzle ${requiredBy}`).toContain(
        requiredBy
      );
    }
  });

  it('gives every carryable an interaction target, so no part is scenery', () => {
    // Grab is a focus action (§19's Exploration → Grab), so a carryable the interaction
    // layer does not know is a part the player can see, walk into, and never pick up.
    // BM-1's four loose parts shipped exactly that way: registered, posed, drawn and
    // carried by the SM, but absent from `BRANCH_A_INTERACTABLES` — which made the
    // branch's capstone machine unassemblable no matter how it was gated.
    const targets = new Set(
      [...SHIPPED_INTERACTABLES].map((item) => item.id)
    );

    for (const binding of [...SHIPPED_CARRYABLES]) {
      expect(targets, `${binding.instanceId} is carryable but has no interaction target`).toContain(
        binding.instanceId
      );
    }
  });

  it('names real placed content behind every interaction target, in a real box', () => {
    const componentIds = shippedRegistry().all.map((instance) => instance.id);
    const socketIds = [...SHIPPED_SOCKETS].map((socket) => socket.id);

    // Branch targets are all part-derived, so each one must name a placed component.
    // (The lab's `crate-far` / `crate-locked` are the M2 *demonstration* targets for the
    // range filter and the disabled filter — deliberately not components, which is why
    // only the socket and box rules below apply to the lab set.)
    for (const item of [...BRANCH_A_INTERACTABLES, ...BRANCH_B_INTERACTABLES, ...BRANCH_C_INTERACTABLES]) {
      if (item.kind === 'prop' || item.kind === 'scanner') continue;
      expect(componentIds, `no component for branch target ${item.id}`).toContain(item.id);
    }

    for (const item of [...SHIPPED_INTERACTABLES]) {
      if (item.kind === 'socket') {
        expect(socketIds, `no placed socket for target ${item.id}`).toContain(item.socketId ?? item.id);
      }
      // The §18 volume must be a real box: an inverted or flat one can never be hit.
      expect(item.max.x, `${item.id} width`).toBeGreaterThan(item.min.x);
      expect(item.max.y, `${item.id} height`).toBeGreaterThan(item.min.y);
      expect(item.max.z, `${item.id} depth`).toBeGreaterThan(item.min.z);
    }
  });

  it('opens Branch B only when Branch A completes, and completes it only once BM-2 has run', () => {
    const progression = shippedProgression();

    // §6 beat 5: the Thermal Line is gated behind the Pressure Gallery, so at boot it is
    // gated (a red slab) and its puzzles are `Locked`.
    expect(progression.branchState(BRANCH_B_ID)).toBe('Locked');
    expect(progression.initialPuzzleState('B1')).toBe('Locked');
    for (const puzzleId of ['B1', 'B2', 'B3', 'BM-2']) {
      expect(progression.initialPuzzleState(puzzleId), `${puzzleId} at boot`).toBe('Locked');
    }

    progression.update(['P1', 'P2', 'P3', 'BM-1']);
    expect(progression.branchState(BRANCH_B_ID)).toBe('Available');
    expect(progression.initialPuzzleState('B1')).not.toBe('Locked');
    expect(progression.hubStage.id).toBe('stage/pressure-online');

    // Its entry machine alone is not completion: the combining machine (B2), the
    // open-ended problem (B3) and the staged capstone (BM-2) must all run first, exactly
    // as BM-1 closes Branch A.
    progression.update(['P1', 'P2', 'P3', 'BM-1', 'B1']);
    expect(progression.branchState(BRANCH_B_ID)).toBe('InProgress');

    progression.update(['P1', 'P2', 'P3', 'BM-1', 'B1', 'B2']);
    expect(progression.branchState(BRANCH_B_ID)).toBe('InProgress');

    progression.update(['P1', 'P2', 'P3', 'BM-1', 'B1', 'B2', 'B3']);
    expect(progression.branchState(BRANCH_B_ID)).toBe('InProgress');

    progression.update(['P1', 'P2', 'P3', 'BM-1', 'B1', 'B2', 'B3', 'BM-2']);
    expect(progression.branchState(BRANCH_B_ID)).toBe('Complete');
    expect(progression.hubStage.id).toBe('stage/regulator-awake');
  });

  it('opens Branch C only when Branch B completes, and completes it only once CM-3 has run', () => {
    const progression = shippedProgression();

    // §6 beat 5, third instance: the Great Crucible is gated behind the Thermal Line, so at
    // boot it is sealed and every one of its puzzles is `Locked`.
    expect(progression.branchState(BRANCH_C_ID)).toBe('Locked');
    for (const puzzleId of ['C1', 'C2', 'C3', 'CM-3']) {
      expect(progression.initialPuzzleState(puzzleId), `${puzzleId} at boot`).toBe('Locked');
    }

    // Completing Branch A is *not* enough: C requires A **and** B.
    progression.update(['P1', 'P2', 'P3', 'BM-1']);
    expect(progression.branchState(BRANCH_C_ID)).toBe('Locked');
    expect(progression.initialPuzzleState('C1')).toBe('Locked');

    progression.update(['P1', 'P2', 'P3', 'BM-1', 'B1', 'B2', 'B3', 'BM-2']);
    expect(progression.branchState(BRANCH_C_ID)).toBe('Available');
    expect(progression.initialPuzzleState('C1')).not.toBe('Locked');
    expect(progression.hubStage.id).toBe('stage/regulator-awake');

    // Its entry machine alone is not completion: the combining machine (C2), the open-ended
    // problem (C3) and the staged capstone (CM-3) must all run first, as in A and B.
    progression.update(['P1', 'P2', 'P3', 'BM-1', 'B1', 'B2', 'B3', 'BM-2', 'C1']);
    expect(progression.branchState(BRANCH_C_ID)).toBe('InProgress');

    progression.update(['P1', 'P2', 'P3', 'BM-1', 'B1', 'B2', 'B3', 'BM-2', 'C1', 'C2']);
    expect(progression.branchState(BRANCH_C_ID)).toBe('InProgress');

    progression.update(['P1', 'P2', 'P3', 'BM-1', 'B1', 'B2', 'B3', 'BM-2', 'C1', 'C2', 'C3']);
    expect(progression.branchState(BRANCH_C_ID)).toBe('InProgress');

    progression.update([
      'P1', 'P2', 'P3', 'BM-1', 'B1', 'B2', 'B3', 'BM-2', 'C1', 'C2', 'C3', 'CM-3'
    ]);
    expect(progression.branchState(BRANCH_C_ID)).toBe('Complete');
    expect(progression.hubStage.id).toBe('stage/crucible-restored');
  });

  it('names real content from every branch and every hub stage', () => {
    const puzzleIds = PUZZLE_DEFINITIONS.map((definition) => definition.id);
    for (const branch of BRANCH_DEFINITIONS) {
      for (const puzzleId of branch.puzzleIds) {
        expect(puzzleIds, `${branch.id} names unknown puzzle ${puzzleId}`).toContain(puzzleId);
      }
      for (const required of branch.requiresBranches) {
        expect(
          BRANCH_DEFINITIONS.map((entry) => entry.id),
          `${branch.id} requires unknown branch ${required}`
        ).toContain(required);
      }
    }

    for (const stage of HUB_STAGE_DEFINITIONS) {
      for (const required of stage.requiresBranches) {
        expect(
          BRANCH_DEFINITIONS.map((entry) => entry.id),
          `${stage.id} requires unknown branch ${required}`
        ).toContain(required);
      }
    }
  });
});

describe('shipped level — PLAN T4.4', () => {
  const branchState = (id: string): BranchState => (id === 'branch-a' ? 'Available' : 'Locked');

  it('spawns the player in free space and lets them walk through the gallery door', () => {
    const physics = new KinematicPhysics();
    physics.setStaticColliders([...SHIPPED_WORLD.colliders, ...hubColliders(branchState)]);
    const capsule = DEFAULT_PLAYER_TUNING.capsule;
    const spawn = SHIPPED_WORLD.spawn;
    expect(physics.isPoseValid(vec3(spawn.x, spawn.y, spawn.z), capsule)).toBe(true);
    let feet = vec3(spawn.x, spawn.y, spawn.z);
    const out = vec3();
    for (const waypoint of [{ x: -6, z: 10 }, { x: -6, z: 6 }, { x: -6, z: 2 }]) {
      for (let i = 0; i < 400; i += 1) {
        const dx = waypoint.x - feet.x;
        const dz = waypoint.z - feet.z;
        const distance = Math.hypot(dx, dz);
        if (distance < 0.05) break;
        const stepLength = Math.min(0.1, distance);
        const result = physics.moveAndSlide(feet, vec3((dx / distance) * stepLength, -0.01, (dz / distance) * stepLength), capsule, out);
        feet = vec3(result.position.x, result.position.y, result.position.z);
      }
      expect(Math.hypot(waypoint.x - feet.x, waypoint.z - feet.z)).toBeLessThan(0.1);
    }
  });

  it('blocks the partition away from the doorway', () => {
    const physics = new KinematicPhysics();
    physics.setStaticColliders([...SHIPPED_WORLD.colliders, ...hubColliders(branchState)]);
    expect(physics.isPoseValid(vec3(0, 0.01, 8.25), DEFAULT_PLAYER_TUNING.capsule)).toBe(false);
  });

  it('lets the player walk through the Branch B doorway into the Steam Works', () => {
    // Every branch open (so the door slabs are gone). This is the room behind the north
    // wall — the doorway is a real gap, and the floor beyond it is walkable.
    const openState = (): BranchState => 'Available';
    const physics = new KinematicPhysics();
    physics.setStaticColliders([...SHIPPED_WORLD.colliders, ...hubColliders(openState)]);
    const capsule = DEFAULT_PLAYER_TUNING.capsule;
    let feet = vec3(SHIPPED_WORLD.spawn.x, SHIPPED_WORLD.spawn.y, SHIPPED_WORLD.spawn.z);
    const out = vec3();
    // Around the Regulator's plinth (x -3..3, z 14..17) and through the north doorway.
    for (const waypoint of [{ x: -5, z: 14 }, { x: -5, z: 18.5 }, { x: 0, z: 19 }, { x: 0, z: 22.5 }]) {
      for (let i = 0; i < 600; i += 1) {
        const dx = waypoint.x - feet.x;
        const dz = waypoint.z - feet.z;
        const distance = Math.hypot(dx, dz);
        if (distance < 0.05) break;
        const stepLength = Math.min(0.1, distance);
        const result = physics.moveAndSlide(feet, vec3((dx / distance) * stepLength, -0.01, (dz / distance) * stepLength), capsule, out);
        feet = vec3(result.position.x, result.position.y, result.position.z);
      }
      expect(Math.hypot(waypoint.x - feet.x, waypoint.z - feet.z), `reached z=${waypoint.z}`).toBeLessThan(0.1);
    }
  });

  it('lets the player walk through the Branch C doorway into the Great Crucible', () => {
    // The Crucible is a second room behind the same north wall, east of the Steam Works, with
    // its own doorway cut at x = 12 (`levels/game-room.ts`). This walks the real route from
    // the spawn: past the Regulator, east along the hall, through the gap, onto the new floor.
    const openState = (): BranchState => 'Available';
    const physics = new KinematicPhysics();
    physics.setStaticColliders([...SHIPPED_WORLD.colliders, ...hubColliders(openState)]);
    const capsule = DEFAULT_PLAYER_TUNING.capsule;
    let feet = vec3(SHIPPED_WORLD.spawn.x, SHIPPED_WORLD.spawn.y, SHIPPED_WORLD.spawn.z);
    const out = vec3();
    for (const waypoint of [
      { x: -5, z: 18.5 },
      { x: 5, z: 18.5 },
      { x: 12, z: 18.5 },
      { x: 12, z: 22 },
      { x: 12, z: 26 }
    ]) {
      for (let i = 0; i < 800; i += 1) {
        const dx = waypoint.x - feet.x;
        const dz = waypoint.z - feet.z;
        const distance = Math.hypot(dx, dz);
        if (distance < 0.05) break;
        const stepLength = Math.min(0.1, distance);
        const result = physics.moveAndSlide(feet, vec3((dx / distance) * stepLength, -0.01, (dz / distance) * stepLength), capsule, out);
        feet = vec3(result.position.x, result.position.y, result.position.z);
      }
      expect(
        Math.hypot(waypoint.x - feet.x, waypoint.z - feet.z),
        `reached (${waypoint.x}, ${waypoint.z})`
      ).toBeLessThan(0.1);
    }
  });

  /**
   * CARRY GEOMETRY (19/10/2026) — a socket is only a socket if a carried part can reach it.
   *
   * The carry used to hold every part at one fixed 1.35 m, which nothing on the body can span: the
   * hands clamped at their reach and the part floated ~0.9 m beyond them for the whole carry. The
   * fix (a hold derived from the part's own size, `carryHoldDistance`) was rejected once already,
   * on a `dock` run that failed — and the failure was a harness artefact: `dockInto` only ever
   * stands 1.2–2.3 m from a socket, so the shorter part never got into the socket's volume.
   *
   * This is the check that settles it on geometry instead of on a run. For every shipped socket
   * and every part it accepts: stand where the player's **real capsule** can stand, hold the part
   * at the distance the carry actually uses, and require the *game's own* dock predicate — a
   * padded box overlapping the socket volume (`SnapSystem.select`) and a centre within
   * `detectRadius`. It fails on a socket placed somewhere the player cannot get near enough, which
   * is the real constraint a short carry introduces, and it names the pair when it does.
   */
  /**
   * The pairs the dock predicate rejects for a given hand reach — the body of the check below,
   * so the "teeth" case can run the identical predicate at an absurd reach.
   */
  const undockablePairs = (reach: number): string[] => {
    const physics = new KinematicPhysics();
    physics.setStaticColliders([...SHIPPED_WORLD.colliders, ...hubColliders(branchState)]);
    physics.setSocketVolumes(
      SHIPPED_SOCKETS.map((socket) => ({
        id: socket.id,
        min: vec3(
          socket.pose.center.x - socket.halfExtents.x,
          socket.pose.center.y - socket.halfExtents.y,
          socket.pose.center.z - socket.halfExtents.z
        ),
        max: vec3(
          socket.pose.center.x + socket.halfExtents.x,
          socket.pose.center.y + socket.halfExtents.y,
          socket.pose.center.z + socket.halfExtents.z
        )
      }))
    );

    const capsule = DEFAULT_PLAYER_TUNING.capsule;
    const tuning = DEFAULT_MANIPULATION_TUNING;
    const padding = DEFAULT_SNAP_TUNING.detectionPadding;
    const failures: string[] = [];

    for (const socket of SHIPPED_SOCKETS) {
      const definition = socketDefinitionOf(socket.defId);
      if (definition === null) continue;
      const assigned = assignedPose(socket, definition);
      const parts = SHIPPED_CARRYABLES.filter((binding) =>
        binding.definition.tags.some((tag) => definition.accepts.includes(tag))
      );
      if (parts.length === 0) continue;

      // Where can the player actually stand, on the floor, facing this socket?
      const stances: Array<{ x: number; z: number; ux: number; uz: number }> = [];
      for (let s = 0; s < 36; s += 1) {
        const angle = (s / 36) * Math.PI * 2;
        const ux = Math.sin(angle);
        const uz = Math.cos(angle);
        for (let d = 0.35; d <= 2.0001; d += 0.1) {
          const x = assigned.center.x - ux * d;
          const z = assigned.center.z - uz * d;
          if (physics.isPoseValid(vec3(x, 0.002, z), capsule)) {
            stances.push({ x, z, ux, uz });
            break;
          }
        }
      }
      // A socket the player cannot stand near at all is undockable for every part.
      if (stances.length === 0) failures.push(`${socket.id}: no standable stance within 2 m`);

      for (const binding of parts) {
        const half = binding.definition.halfExtents;
        const hold = carryHoldDistance(half, reach, tuning.holdDistanceMin, tuning.holdDistanceMax);
        const turned = rotatedHalfExtents(half, assigned.yaw, vec3());
        const dockable = stances.some((stance) => {
          const cx = stance.x + stance.ux * hold;
          const cz = stance.z + stance.uz * hold;
          const cy = 0.002 + tuning.holdHeight;
          const distance = Math.hypot(
            cx - assigned.center.x,
            cy - assigned.center.y,
            cz - assigned.center.z
          );
          if (distance > DEFAULT_SNAP_TUNING.detectRadius) return false;
          return physics
            .overlapSocketVolumes(
              vec3(cx - turned.x - padding, cy - turned.y - padding, cz - turned.z - padding),
              vec3(cx + turned.x + padding, cy + turned.y + padding, cz + turned.z + padding)
            )
            .includes(socket.id);
        });
        if (!dockable) {
          failures.push(`${socket.id} <- ${binding.instanceId} (hold ${hold.toFixed(2)} m)`);
        }
      }
    }

    return failures;
  };

  it('lets the player dock every shipped socket with the part held where the hands can reach it', () => {
    expect(undockablePairs(DEFAULT_MANIPULATION_TUNING.carryReach)).toEqual([]);
  });

  it('fails that check when the hold is pushed out of reach (the check has teeth)', () => {
    // A 2 m reach would float every part metres past the player's own stance: if this came back
    // empty the guard above would be proving nothing.
    expect(undockablePairs(2).length).toBeGreaterThan(0);
  });

  it('never places an enabled interaction target inside static geometry', () => {
    const physics = new KinematicPhysics();
    physics.setStaticColliders([...SHIPPED_WORLD.colliders, ...hubColliders(branchState)]);
    const embedded = SHIPPED_INTERACTABLES.filter(
      (item) => item.enabled && physics.isBoxBlocked(item.min, item.max)
    ).map((item) => item.id);
    expect(embedded).toEqual([]);
  });

  it('seats every pedestal/post-mounted fixed machine component flush on its support with no air gap', () => {
    const machines = [
      { label: 'P3', fixed: P3_FIXED, anchors: P3_ANCHORS, world: P3_WORLD },
      { label: 'BM-1', fixed: BM1_FIXED, anchors: BM1_ANCHORS, world: BM1_WORLD },
      { label: 'B1', fixed: B1_FIXED, anchors: B1_ANCHORS, world: B1_WORLD },
      { label: 'B2', fixed: B2_FIXED, anchors: B2_ANCHORS, world: B2_WORLD },
      { label: 'B3', fixed: B3_FIXED, anchors: B3_ANCHORS, world: B3_WORLD },
      { label: 'BM-2', fixed: BM2_FIXED, anchors: BM2_ANCHORS, world: BM2_WORLD },
      { label: 'C1', fixed: C1_FIXED, anchors: C1_ANCHORS, world: C1_WORLD },
      { label: 'C2', fixed: C2_FIXED, anchors: C2_ANCHORS, world: C2_WORLD },
      { label: 'C3', fixed: C3_FIXED, anchors: C3_ANCHORS, world: C3_WORLD },
      { label: 'CM-3', fixed: CM3_FIXED, anchors: CM3_ANCHORS, world: CM3_WORLD }
    ];
    const floating: string[] = [];

    for (const machine of machines) {
      for (const instance of machine.fixed) {
        const definition = componentDefinitionOf(instance.defId);
        const anchor = machine.anchors.find((entry) => entry.id === instance.spawnAnchorId);
        expect(definition, `${machine.label} ${instance.id} missing definition`).not.toBeNull();
        expect(anchor, `${machine.label} ${instance.id} missing anchor`).toBeDefined();
        if (!definition || !anchor) continue;

        const minY = anchor.pose.center.y - definition.halfExtents.y;
        if (minY <= 0.005) continue;

        const minX = anchor.pose.center.x - definition.halfExtents.x;
        const maxX = anchor.pose.center.x + definition.halfExtents.x;
        const minZ = anchor.pose.center.z - definition.halfExtents.z;
        const maxZ = anchor.pose.center.z + definition.halfExtents.z;
        const maxY = anchor.pose.center.y + definition.halfExtents.y;
        const isSelf = (mesh: {
          readonly min: { readonly x: number; readonly y: number; readonly z: number };
          readonly max: { readonly x: number; readonly y: number; readonly z: number };
        }): boolean =>
          Math.abs(mesh.min.x - minX) < 1e-4 &&
          Math.abs(mesh.max.x - maxX) < 1e-4 &&
          Math.abs(mesh.min.y - minY) < 1e-4 &&
          Math.abs(mesh.max.y - maxY) < 1e-4 &&
          Math.abs(mesh.min.z - minZ) < 1e-4 &&
          Math.abs(mesh.max.z - maxZ) < 1e-4;

        const supports = machine.world.meshes.filter((mesh) => !isSelf(mesh));
        const supported = supports.some((mesh) => {
          const overlapsX = mesh.min.x < maxX && mesh.max.x > minX;
          const overlapsZ = mesh.min.z < maxZ && mesh.max.z > minZ;
          // Either anchored inside the plinth/post or resting flush on its top face.
          return overlapsX && overlapsZ && mesh.min.y <= minY + 0.005 && mesh.max.y >= minY - 0.005;
        });

        if (!supported) {
          const bestTop = supports.reduce((top, mesh) => {
            const overlapsX = mesh.min.x < maxX && mesh.max.x > minX;
            const overlapsZ = mesh.min.z < maxZ && mesh.max.z > minZ;
            if (!overlapsX || !overlapsZ || mesh.max.y > minY + 0.005) return top;
            return Math.max(top, mesh.max.y);
          }, 0);
          floating.push(
            `${machine.label}/${instance.id}: bottom y=${minY.toFixed(2)} above support top y=${bestTop.toFixed(2)}`
          );
        }
      }
    }

    expect(floating).toEqual([]);
  });

  it('keeps C1 tuyere post and C3 cast-outlet post separated without overlapping geometry', () => {
    const overlaps: string[] = [];
    for (const c1Collider of C1_WORLD.colliders) {
      for (const c3Collider of C3_WORLD.colliders) {
        if (c1Collider.max.y <= 0 || c3Collider.max.y <= 0) continue;
        const ox = c1Collider.min.x < c3Collider.max.x && c1Collider.max.x > c3Collider.min.x;
        const oy = c1Collider.min.y < c3Collider.max.y && c1Collider.max.y > c3Collider.min.y;
        const oz = c1Collider.min.z < c3Collider.max.z && c1Collider.max.z > c3Collider.min.z;
        if (ox && oy && oz) {
          overlaps.push(
            `C1 [${c1Collider.min.x},${c1Collider.max.x}]x[${c1Collider.min.z},${c1Collider.max.z}] overlaps C3 [${c3Collider.min.x},${c3Collider.max.x}]x[${c3Collider.min.z},${c3Collider.max.z}]`
          );
        }
      }
    }

    expect(overlaps).toEqual([]);
  });

  it('tags all 10 shipped boiler meshes across Branches A, B, and C with model boiler-vessel and exact BOILER_DEF bounds', () => {
    const boilerMeshes = SHIPPED_WORLD.meshes.filter((mesh) => mesh.model === 'boiler-vessel');
    expect(boilerMeshes).toHaveLength(10);
    for (const mesh of boilerMeshes) {
      expect(mesh.max.x - mesh.min.x).toBeCloseTo(0.9, 5);
      expect(mesh.max.y - mesh.min.y).toBeCloseTo(1.2, 5);
      expect(mesh.max.z - mesh.min.z).toBeCloseTo(0.9, 5);
      expect(mesh.min.y).toBeCloseTo(0.5, 5);
    }
  });

  it('tags all 13 shipped outlet meshes across Branches A, B, and C with model pressure-outlet and exact OUTLET_DEF bounds', () => {
    const outletMeshes = SHIPPED_WORLD.meshes.filter((mesh) => mesh.model === 'pressure-outlet');
    expect(outletMeshes).toHaveLength(13);
    for (const mesh of outletMeshes) {
      expect(mesh.max.x - mesh.min.x).toBeCloseTo(0.56, 5);
      expect(mesh.max.y - mesh.min.y).toBeCloseTo(0.6, 5);
      expect(mesh.max.z - mesh.min.z).toBeCloseTo(0.56, 5);
      expect(Math.abs(mesh.min.y - 0.5) < 1e-5 || Math.abs(mesh.min.y - 0.6) < 1e-5).toBe(true);
    }
  });

  it('tags all 5 shipped manifold meshes across Branches A, B, and C with model valve-manifold and exact MANIFOLD_DEF bounds', () => {
    const manifoldMeshes = SHIPPED_WORLD.meshes.filter((mesh) => mesh.model === 'valve-manifold');
    expect(manifoldMeshes).toHaveLength(5);
    for (const mesh of manifoldMeshes) {
      expect(mesh.max.x - mesh.min.x).toBeCloseTo(3.2, 5);
      expect(mesh.max.y - mesh.min.y).toBeCloseTo(0.6, 5);
      expect(mesh.max.z - mesh.min.z).toBeCloseTo(0.8, 5);
      expect(mesh.min.y).toBeCloseTo(0, 5);
    }
  });

  it('tags all 10 shipped shaft meshes across Branches A, B, and C with model drive-shaft and exact SHAFT_DEF bounds', () => {
    const shaftMeshes = SHIPPED_WORLD.meshes.filter((mesh) => mesh.model === 'drive-shaft');
    expect(shaftMeshes).toHaveLength(10);
    for (const mesh of shaftMeshes) {
      expect(mesh.max.x - mesh.min.x).toBeCloseTo(0.32, 5);
      expect(mesh.max.y - mesh.min.y).toBeCloseTo(0.32, 5);
      expect(mesh.max.z - mesh.min.z).toBeCloseTo(1.0, 5);
    }
  });

  it('tags both shipped crucible vessel meshes in Branch C with model crucible-vessel and exact CRUCIBLE_VESSEL_DEF bounds', () => {
    const vesselMeshes = SHIPPED_WORLD.meshes.filter((mesh) => mesh.model === 'crucible-vessel');
    expect(vesselMeshes).toHaveLength(2);
    for (const mesh of vesselMeshes) {
      expect(mesh.max.x - mesh.min.x).toBeCloseTo(1.1, 5);
      expect(mesh.max.y - mesh.min.y).toBeCloseTo(1.4, 5);
      expect(mesh.max.z - mesh.min.z).toBeCloseTo(1.1, 5);
      expect(mesh.min.y).toBeCloseTo(0.3, 5);
    }
  });

  it('tags the shipped BM-1 dynamo mesh in Branch A with model bm1-dynamo and exact BM1_DYNAMO_DEF bounds', () => {
    const dynamoMeshes = SHIPPED_WORLD.meshes.filter((mesh) => mesh.model === 'bm1-dynamo');
    expect(dynamoMeshes).toHaveLength(1);
    const dynamo = dynamoMeshes[0]!;
    expect(dynamo.max.x - dynamo.min.x).toBeCloseTo(1.4, 5);
    expect(dynamo.max.y - dynamo.min.y).toBeCloseTo(1.3, 5);
    expect(dynamo.max.z - dynamo.min.z).toBeCloseTo(1.0, 5);
    expect(dynamo.min.y).toBeCloseTo(0.35, 5);
  });

  it('tags the shipped B2 governor mesh in Branch B with model governor and exact GOVERNOR_DEF bounds', () => {
    const governorMeshes = SHIPPED_WORLD.meshes.filter((mesh) => mesh.model === 'governor');
    expect(governorMeshes).toHaveLength(1);
    const governor = governorMeshes[0]!;
    expect(governor.max.x - governor.min.x).toBeCloseTo(1.0, 5);
    expect(governor.max.y - governor.min.y).toBeCloseTo(1.2, 5);
    expect(governor.max.z - governor.min.z).toBeCloseTo(1.0, 5);
    expect(governor.min.y).toBeCloseTo(0.4, 5);
  });

  it('tags all 33 compact machine plinths, posts, and pedestals across Branches A, B, and C with model machine-plinth and all 3 wide control panels with model control-panel', () => {
    const plinthMeshes = SHIPPED_WORLD.meshes.filter((mesh) => mesh.model === 'machine-plinth');
    expect(plinthMeshes).toHaveLength(33);
    for (const mesh of plinthMeshes) {
      const sizeX = mesh.max.x - mesh.min.x;
      const sizeY = mesh.max.y - mesh.min.y;
      const sizeZ = mesh.max.z - mesh.min.z;
      expect(mesh.min.y).toBeCloseTo(0, 5);
      expect(sizeY).toBeGreaterThanOrEqual(0.49);
      expect(sizeY).toBeLessThanOrEqual(0.85);
      const ratio = Math.max(sizeX, sizeZ) / Math.min(sizeX, sizeZ);
      expect(ratio).toBeLessThanOrEqual(1.7);
    }

    // Wide control panels (BM-1, BM-2, CM-3: width >= 5 m, depth <= 0.5 m, height 0.95 m) use tiled modular control-panel bays.
    const controlPanels = SHIPPED_WORLD.meshes.filter(
      (mesh) =>
        mesh.max.x - mesh.min.x >= 5 &&
        mesh.max.z - mesh.min.z <= 0.5 &&
        mesh.max.y - mesh.min.y <= 1.2
    );
    expect(controlPanels).toHaveLength(3);
    for (const panel of controlPanels) {
      expect(panel.model).toBe('control-panel');
      expect(panel.min.y).toBeCloseTo(0, 5);
      expect(panel.max.y).toBeCloseTo(0.95, 5);
      expect(panel.max.z - panel.min.z).toBeCloseTo(0.4, 5);
    }

    // All 4 pillow-block shaft bearing blocks (P1: 2, P2: 2) use model bearing-block around y = 1.20.
    const bearingBlocks = SHIPPED_WORLD.meshes.filter((mesh) => mesh.model === 'bearing-block');
    expect(bearingBlocks).toHaveLength(4);
    for (const block of bearingBlocks) {
      expect(block.max.x - block.min.x).toBeCloseTo(0.6, 5);
      expect(block.max.y - block.min.y).toBeCloseTo(0.36, 5);
      expect(block.max.z - block.min.z).toBeCloseTo(0.3, 5);
      expect(block.min.y).toBeCloseTo(1.02, 5);
      expect(block.max.y).toBeCloseTo(1.38, 5);
    }
  });

  it('tags all 12 staged console props across BM-1, BM-2, and CM-3 with model staged-prop and exact 0.50 x 0.40 x 0.40 bounds while keeping dynamic dormant/lit colours', () => {
    const groups = [
      { label: 'BM-1', dormant: 0x2f3439, meshes: bm1PropMeshes, activeId: 'bm1/prime-feed', activeColor: 0x5fb8a6 },
      { label: 'BM-2', dormant: 0x2f3439, meshes: bm2PropMeshes, activeId: 'bm2/prime-inlet', activeColor: 0xc06a4a },
      { label: 'CM-3', dormant: 0x2f3439, meshes: cm3PropMeshes, activeId: 'cm3/prime-blast', activeColor: 0xd2763f }
    ];
    let total = 0;
    for (const group of groups) {
      const dormantList = group.meshes(() => false);
      expect(dormantList, `${group.label} count`).toHaveLength(4);
      for (const prop of dormantList) {
        expect(prop.model, `${group.label} model`).toBe('staged-prop');
        expect(prop.max.x - prop.min.x).toBeCloseTo(0.5, 5);
        expect(prop.max.y - prop.min.y).toBeCloseTo(0.4, 5);
        expect(prop.max.z - prop.min.z).toBeCloseTo(0.4, 5);
        expect(prop.min.y).toBeCloseTo(1.05, 5);
        expect(prop.max.y).toBeCloseTo(1.45, 5);
        expect(prop.color).toBe(group.dormant);
      }
      const activeList = group.meshes((id) => id === group.activeId);
      expect(activeList[0]?.color).toBe(group.activeColor);
      expect(activeList[0]?.model).toBe('staged-prop');
      total += dormantList.length;
    }
    expect(total).toBe(12);
  });

  it('tags both P1 and P2 frame base rails with model frame-rail and exact 1.20 x 0.70 footprint bounds', () => {
    const rails = SHIPPED_WORLD.meshes.filter((mesh) => mesh.model === 'frame-rail');
    expect(rails).toHaveLength(2);
    const sorted = [...rails].sort((a, b) => a.min.x - b.min.x);
    expect(sorted[0]!.max.x - sorted[0]!.min.x).toBeCloseTo(1.2, 5);
    expect(sorted[0]!.min.y).toBeCloseTo(0, 5);
    expect(sorted[0]!.max.y).toBeCloseTo(0.7, 5);
    expect(sorted[0]!.max.z - sorted[0]!.min.z).toBeCloseTo(2.0, 5);
    expect(sorted[0]!.color).toBe(0x8b939c);

    expect(sorted[1]!.max.x - sorted[1]!.min.x).toBeCloseTo(1.2, 5);
    expect(sorted[1]!.min.y).toBeCloseTo(0, 5);
    expect(sorted[1]!.max.y).toBeCloseTo(0.7, 5);
    expect(sorted[1]!.max.z - sorted[1]!.min.z).toBeCloseTo(3.2, 5);
    expect(sorted[1]!.color).toBe(0x9a8f7c);
  });

  it('tags both P1 and P2 frame back plates with model frame-back-plate and exact 0.10 x 1.00 bounds', () => {
    const plates = SHIPPED_WORLD.meshes.filter((mesh) => mesh.model === 'frame-back-plate');
    expect(plates).toHaveLength(2);
    const sorted = [...plates].sort((a, b) => a.min.x - b.min.x);
    expect(sorted[0]!.max.x - sorted[0]!.min.x).toBeCloseTo(0.1, 5);
    expect(sorted[0]!.min.y).toBeCloseTo(0.7, 5);
    expect(sorted[0]!.max.y).toBeCloseTo(1.7, 5);
    expect(sorted[0]!.max.z - sorted[0]!.min.z).toBeCloseTo(2.0, 5);
    expect(sorted[0]!.color).toBe(0x8b939c);

    expect(sorted[1]!.max.x - sorted[1]!.min.x).toBeCloseTo(0.1, 5);
    expect(sorted[1]!.min.y).toBeCloseTo(0.7, 5);
    expect(sorted[1]!.max.y).toBeCloseTo(1.7, 5);
    expect(sorted[1]!.max.z - sorted[1]!.min.z).toBeCloseTo(3.2, 5);
    expect(sorted[1]!.color).toBe(0x9a8f7c);
  });

  it('tags both P1 and P2 frame top caps with model frame-top-cap and exact 1.10 x 0.10 bounds', () => {
    const caps = SHIPPED_WORLD.meshes.filter((mesh) => mesh.model === 'frame-top-cap');
    expect(caps).toHaveLength(2);
    const sorted = [...caps].sort((a, b) => a.min.x - b.min.x);
    expect(sorted[0]!.max.x - sorted[0]!.min.x).toBeCloseTo(1.1, 5);
    expect(sorted[0]!.min.y).toBeCloseTo(1.7, 5);
    expect(sorted[0]!.max.y).toBeCloseTo(1.8, 5);
    expect(sorted[0]!.max.z - sorted[0]!.min.z).toBeCloseTo(2.0, 5);
    expect(sorted[0]!.color).toBe(0x8b939c);

    expect(sorted[1]!.max.x - sorted[1]!.min.x).toBeCloseTo(1.1, 5);
    expect(sorted[1]!.min.y).toBeCloseTo(1.7, 5);
    expect(sorted[1]!.max.y).toBeCloseTo(1.8, 5);
    expect(sorted[1]!.max.z - sorted[1]!.min.z).toBeCloseTo(3.2, 5);
    expect(sorted[1]!.color).toBe(0x9a8f7c);
  });

  it('has zero overlapping shipped room-shell walls (no corner Z-fighting or duplicate wall colliders) while keeping all Branch B/C corners sealed', () => {
    const walls = SHIPPED_WORLD.meshes.filter((mesh) => mesh.min.y === 0 && mesh.max.y === 4);
    expect(walls.length).toBe(13);

    const overlaps: string[] = [];
    for (let i = 0; i < walls.length; i += 1) {
      for (let j = i + 1; j < walls.length; j += 1) {
        const a = walls[i]!;
        const b = walls[j]!;
        const ox = Math.min(a.max.x, b.max.x) - Math.max(a.min.x, b.min.x);
        const oy = Math.min(a.max.y, b.max.y) - Math.max(a.min.y, b.min.y);
        const oz = Math.min(a.max.z, b.max.z) - Math.max(a.min.z, b.min.z);
        if (ox > 1e-6 && oy > 1e-6 && oz > 1e-6) {
          overlaps.push(
            `(${a.min.x},${a.min.z})..(${a.max.x},${a.max.z}) <-> (${b.min.x},${b.min.z})..(${b.max.x},${b.max.z}) [${ox.toFixed(2)}x${oy.toFixed(2)}x${oz.toFixed(2)}]`
          );
        }
      }
    }
    expect(overlaps).toEqual([]);

    // Confirm all six trimmed Branch B/C perimeter corners stay enclosed by solid wall colliders.
    const physics = new KinematicPhysics();
    physics.setStaticColliders([...SHIPPED_WORLD.colliders, ...hubColliders(branchState)]);
    const capsule = DEFAULT_PLAYER_TUNING.capsule;
    const cornerCenters = [
      { x: -8.5, z: 20.5 },
      { x: 8.5, z: 20.5 },
      { x: -8.5, z: 33.5 },
      { x: 8.5, z: 33.5 },
      { x: 24.5, z: 20.5 },
      { x: 24.5, z: 33.5 }
    ];
    for (const c of cornerCenters) {
      expect(physics.isPoseValid(vec3(c.x, 0.01, c.z), capsule), `corner (${c.x}, ${c.z}) open`).toBe(false);
    }
  });
});
