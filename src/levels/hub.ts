/**
 * LEVEL — Crucible Hall, the hub (ARCH §6, §40 `levels/`).
 *
 * The hub is where progression becomes *visible*: the Great Regulator (inactive and
 * only partially revealed in the MVP) sits at the centre, Branch A's door opens from the hall
 * into the Pressure Gallery through the partition wall, and B and C open on the north wall
 * into the Steam Works and the Great Crucible. A door whose branch is still `Locked` is drawn
 * as a red slab; when its branch lands the slab goes away by itself.
 *
 * Two rules shape this file:
 *
 *  1. **Doors name branches; nothing about access is geometry.** A door carries a
 *     `branchId`, and whether it blocks is answered by `ProgressionSystem.canEnter`
 *     (§26: "Branch gating is enforced by `AccessGate` reading `BranchState` — never
 *     by scene geometry"). The slab's *volume* is authored here; its *passability*
 *     never is.
 *  2. **Hub visuals only read progression.** `hubMeshes` takes the branch states and
 *     the stage index and returns boxes — it cannot mutate anything (§26: "Hub visuals
 *     never mutate progression").
 *
 * Both builders are pure functions of progression state, which is what makes
 * `renderPort.setLabWorld` (documented idempotent) safe to call again when a stage
 * advances.
 */

import {
  CLUE_CRUCIBLE_PLATE,
  CLUE_DEFINITIONS,
  CLUE_REGULATOR_PLATE,
  CLUE_THERMAL_PLATE,
  clueDefinitionOf
} from '../data/clues.ts';
import type { BranchState } from '../game-state/progression-system.ts';
import type { Interactable } from '../gameplay/interaction-system.ts';
import type { StaticCollider } from '../ports/physics-port.ts';
import type { LabWorldMesh } from '../ports/render-port.ts';

export interface HubDoor {
  readonly id: string;
  readonly branchId: string;
  readonly title: string;
  /** Centre X of the doorway; the doorway spans ±1 m either side. */
  readonly x: number;
  /** Z of the door frame's south face. */
  readonly z: number;
}

/** Doors B/C sit flush against the north wall's south face (z = 20, posts 19.5..20.0). */
const DOOR_Z = 19.5;

/**
 * The three branch doors (§6). A opens from the start, B once A completes, C once B does;
 * whether each one is *passable* is copied from the branch state, never authored here.
 * Adding a branch is one entry here plus its content — the gate needs no change.
 *
 * C's doorway is east of B's (x = 12 against B's x = 0) because the two rooms share the north
 * wall: the Crucible sits east of the Steam Works, and both doorways are real gaps cut in
 * `levels/game-room.ts`. Putting C's door at the old x = 6 would have opened into the Steam
 * Works' own east floor, inside another branch's room.
 */
export const HUB_DOORS: ReadonlyArray<HubDoor> = [
  { id: 'door/branch-a', branchId: 'branch-a', title: 'Pressure Gallery', x: -6, z: 8.0 },
  { id: 'door/branch-b', branchId: 'branch-b', title: 'Thermal Line', x: 0, z: DOOR_Z },
  { id: 'door/branch-c', branchId: 'branch-c', title: 'Great Crucible', x: 12, z: DOOR_Z }
];
const DOOR_HALF_WIDTH = 1.0;
const DOOR_POST_WIDTH = 0.2;
const DOOR_HEIGHT = 3.2;

const HUB_STONE = 0x4a5057;
const HUB_REGULATOR = 0x6f7b86;
const HUB_SEALED = 0x8a3b2f;
const HUB_OPEN = 0x5fb8a6;
const HUB_TRUNK_OFF = 0x3a3f45;
const HUB_TRUNK_ON = 0xd2b04f;
const TRUNK_HALF_WIDTH = 0.15;
/** Routed cleanly above the doorway signboards (3.32..3.88), beacons (3.49..3.71), and cable bridges (3.74..3.88), and below wall coping (4.00). */
export const POWER_TRUNK_Y_MIN = 3.9;
export const POWER_TRUNK_Y_MAX = 3.99;
const BUS_Z_MIN = 16.5;
const BUS_Z_MAX = 16.7;
/** A clue plate: dark until its branch lands, then lit, then read (§6 beats 5/8). */
const HUB_PLATE_DORMANT = 0x2f3439;
const HUB_PLATE_AWAKE = 0xb08a4a;
const HUB_PLATE_READ = 0x5fb8a6;

/** Regulator colours by hub stage — Dormant stays cold; each stage warms it. */
const REGULATOR_BY_STAGE: ReadonlyArray<number> = [HUB_REGULATOR, 0x6f9aa6, 0xb08a4a, HUB_TRUNK_ON];

interface Box {
  readonly min: readonly [number, number, number];
  readonly max: readonly [number, number, number];
  readonly color: number;
  readonly model?:
    | 'clue-plate'
    | 'door-slab'
    | 'door-post'
    | 'power-trunk'
    | 'regulator-column'
    | 'regulator-cap'
    | 'regulator-plinth';
}

/**
 * The Great Regulator's fixed structure (ARCH §6: "inactive central machine ... partial
 * reveal"). It is a plinth, a column and a cap — deliberately not a working machine in
 * the MVP, so it is level geometry rather than a component with ports.
 */
/**
 * The Regulator column's *front* face (z) — the plane the clue plate is bolted flat
 * to, and a **static collider**. It is named because two authored numbers must agree
 * about it: an interactable whose box overlaps a collider is discarded by
 * `InteractionSystem` (ARCH §18), so the plate's interaction volume has to stop short
 * of this plane (see `PLATE_TOUCH_BOX`). Leaving the two numbers independent is what
 * made the plate silently unreadable once already.
 */
const COLUMN_FRONT_Z = 15;

const REGULATOR_BOXES: ReadonlyArray<Box> = [
  // Plinth (solid): the machine's footprint.
  { min: [-3, 0, 14], max: [3, 1, 17], color: HUB_STONE, model: 'regulator-plinth' },
  // Column (solid): the thing that lights up as branches come online.
  { min: [-1.2, 1, COLUMN_FRONT_Z], max: [1.2, 5, 16], color: HUB_REGULATOR, model: 'regulator-column' },
  // Cap.
  { min: [-2, 5, 14.6], max: [2, 5.6, 16.4], color: HUB_STONE, model: 'regulator-cap' }
];

/** The plinth and column block movement; the cap is above head height. */
const REGULATOR_SOLID_FROM = 0;
const REGULATOR_SOLID_TO = 1;

/**
 * §6 beats 5/8's clue plate: flush on the column's *front* face (z = 15, the side the
 * player walks up from), at chest-to-eye height so the interaction reach (3 m from the
 * player) comfortably covers it while the plinth keeps the player at arm's length.
 *
 * Pure presentation: a plate is never a collider, so it cannot block the walk up to
 * the Regulator or the ray that reads it.
 */
const PLATE_HALF_WIDTH = 0.6;
const PLATE_Y_FROM = 2.0;
const PLATE_Y_TO = 2.55;
/** Flush on the column: the plate's back face *is* the column's front plane. */
const PLATE_Z_BACK = COLUMN_FRONT_Z;
const PLATE_Z_FRONT = COLUMN_FRONT_Z - 0.07;

/** The plate's authored world box (render geometry). */
const PLATE_BOX = {
  min: [-PLATE_HALF_WIDTH, PLATE_Y_FROM, PLATE_Z_FRONT] as const,
  max: [PLATE_HALF_WIDTH, PLATE_Y_TO, PLATE_Z_BACK] as const
};

/**
 * The plate's *interaction* volume: slightly proud of the plate to the front, sides,
 * top and bottom so the ray finds it without pixel-hunting (§18).
 *
 * It must **not** be proud at the back: the plate is flush on the column, so the back
 * direction points straight into a static collider, and `InteractionSystem` drops any
 * interactable whose box overlaps one (§18). A box that crossed `COLUMN_FRONT_Z`
 * would therefore make the clue permanently unreadable — silently, because nothing
 * else about the plate looks wrong.
 */
const PLATE_TOUCH_BOX = {
  min: [-PLATE_HALF_WIDTH - 0.1, PLATE_Y_FROM - 0.2, PLATE_Z_FRONT - 0.25] as const,
  max: [PLATE_HALF_WIDTH + 0.1, PLATE_Y_TO + 0.2, COLUMN_FRONT_Z - 0.01] as const
};

interface PlatePlacement {
  readonly box: {
    readonly min: readonly [number, number, number];
    readonly max: readonly [number, number, number];
  };
  readonly touch: {
    readonly min: readonly [number, number, number];
    readonly max: readonly [number, number, number];
  };
}

/**
 * Per-clue plate placement (level data, exactly like every other authored box here).
 *
 * With one clue the plate was a single constant; with two it is a *row*, because two
 * plates at the same coordinates would silently share a focus ray — the second clue
 * becomes unreadable while everything still builds and the hub still draws a plate.
 * The first plate keeps its original geometry (the Regulator column's front face);
 * the Thermal Line's plate is bolted lower and to the left, on the plinth's front
 * face, so it clears the column and both are reachable in turn.
 */
const PLATE_PLACEMENTS: Readonly<Record<string, PlatePlacement>> = {
  [CLUE_REGULATOR_PLATE]: { box: PLATE_BOX, touch: PLATE_TOUCH_BOX },
  [CLUE_THERMAL_PLATE]: {
    // Plinth front face is z = 14; the plate is flush against it (back at 14.0),
    // with its interaction volume stopping short of the collider (14.0), left of
    // the column (which begins at x = -1.2 above y = 1).
    box: { min: [-2.1, 0.45, 13.93], max: [-1.1, 0.9, 14.0] },
    touch: { min: [-2.2, 0.3, 13.68], max: [-1.0, 1.05, 13.99] }
  },
  [CLUE_CRUCIBLE_PLATE]: {
    // The third plate mirrors the thermal one on the plinth's *right*, so the three story
    // beats read as a row: two low on the plinth either side of the column, one on the
    // column itself. Same flush-against-z=14 rule and the same "stop short of the collider"
    // arithmetic: the plinth is solid, and a touch box that crossed z = 14 would make the
    // clue silently unreadable (§18).
    box: { min: [1.1, 0.45, 13.93], max: [2.1, 0.9, 14.0] },
    touch: { min: [1.0, 0.3, 13.68], max: [2.2, 1.05, 13.99] }
  }
};

/** A clue with no authored placement falls back to the column plate (§6 beat 8). */
function platePlacementOf(clueId: string): PlatePlacement {
  return PLATE_PLACEMENTS[clueId] ?? { box: PLATE_BOX, touch: PLATE_TOUCH_BOX };
}

function boxMesh(box: Box): LabWorldMesh {
  return {
    kind: 'box',
    ...(box.model !== undefined ? { model: box.model } : {}),
    min: { x: box.min[0], y: box.min[1], z: box.min[2] },
    max: { x: box.max[0], y: box.max[1], z: box.max[2] },
    color: box.color
  };
}

function boxCollider(box: Box): StaticCollider {
  return {
    min: { x: box.min[0], y: box.min[1], z: box.min[2] },
    max: { x: box.max[0], y: box.max[1], z: box.max[2] }
  };
}

/** A door's posts and its (conditional) slab, as boxes. */
function doorBoxes(door: HubDoor, enterable: boolean): Box[] {
  const left: Box = {
    min: [door.x - DOOR_HALF_WIDTH - DOOR_POST_WIDTH, 0, door.z],
    max: [door.x - DOOR_HALF_WIDTH, DOOR_HEIGHT, door.z + 0.5],
    color: enterable ? HUB_OPEN : HUB_STONE,
    model: 'door-post'
  };
  const right: Box = {
    min: [door.x + DOOR_HALF_WIDTH, 0, door.z],
    max: [door.x + DOOR_HALF_WIDTH + DOOR_POST_WIDTH, DOOR_HEIGHT, door.z + 0.5],
    color: enterable ? HUB_OPEN : HUB_STONE,
    model: 'door-post'
  };
  const boxes = [left, right];
  // The slab exists only while the branch is not enterable: §6's "sealed, visual".
  if (!enterable) {
    boxes.push({
      min: [door.x - DOOR_HALF_WIDTH, 0, door.z + 0.15],
      max: [door.x + DOOR_HALF_WIDTH, DOOR_HEIGHT, door.z + 0.35],
      color: HUB_SEALED,
      model: 'door-slab'
    });
  }
  return boxes;
}

/**
 * The hub's static geometry for a given progression state.
 *
 * `branchState` is passed in rather than imported so this file stays pure level data —
 * it reads progression, it never reaches for a system (§11).
 */
/**
 * §6 beats 5/8: a clue plate is *live* once the branch it reports on is Complete.
 *
 * Exported and pure so the plate's interaction target, its geometry and the
 * composition's discovery trigger all read the same rule — a plate can never be
 * inspectable while its clue is still asleep, or vice versa.
 */
export function cluePlateActive(
  branchState: (branchId: string) => BranchState,
  clueId: string
): boolean {
  const clue = clueDefinitionOf(clueId);
  return clue !== null && branchState(clue.branchId) === 'Complete';
}

/**
 * The hub's interaction targets (ARCH §18/§694 "clue plates — mostly read-only
 * interactables"). One per clue in `data/clues.ts`: a `prop`, so it can never outrank
 * a part in a ray (§18 priority) and never offers a grab.
 *
 * `enabled` is the plateau's *activation*, read from branch state: a dormant plate is
 * not focusable at all, which is why a sealed/partial branch shows nothing to read.
 */
/**
 * ARCH §28's forge: the Great Regulator's own fitting, between the two low clue plates and
 * directly beneath the column. It is the hub machine every branch feeds, which is why the
 * materials come back here instead of into a menu.
 *
 * Geometry follows the plates' rule exactly — flush against the plinth's front face (z = 14,
 * a **static collider**) with the interaction volume stopping just short of the plane, so the
 * target is never discarded by `InteractionSystem` for overlapping a collider (§18).
 */
const FORGE_BOX = { min: [-0.95, 0.45, 13.9] as const, max: [0.95, 0.95, 14.0] as const };
const FORGE_TOUCH_BOX = {
  min: [-1.05, 0.3, 13.66] as const,
  max: [1.05, 1.1, 13.99] as const
};

/** The forge target's id, named so the composition and the harness agree on one string. */
export const FORGE_INTERACTABLE_ID = 'forge/regulator';

/**
 * The forge's interaction target and its render geometry.
 *
 * `verb` is written by the composition from the live pipeline (which upgrade is next and
 * whether it is affordable), so this level file stays pure data — it never reads an
 * upgrade level, exactly as it never reads a branch state directly.
 */
export function forgeInteractable(verb: string): Interactable {
  return {
    id: FORGE_INTERACTABLE_ID,
    kind: 'prop',
    min: { x: FORGE_TOUCH_BOX.min[0], y: FORGE_TOUCH_BOX.min[1], z: FORGE_TOUCH_BOX.min[2] },
    max: { x: FORGE_TOUCH_BOX.max[0], y: FORGE_TOUCH_BOX.max[1], z: FORGE_TOUCH_BOX.max[2] },
    enabled: true,
    verb,
    // Exploration only, like the plates: forging mid-carry would be a context leak (§18).
    contexts: ['Exploration']
  };
}

/** The forge installation's own boxes (presentation; nothing here is a collider). */
export function forgeMeshes(): ReadonlyArray<LabWorldMesh> {
  return [
    boxMesh({
      min: [FORGE_BOX.min[0], FORGE_BOX.min[1], FORGE_BOX.min[2]],
      max: [FORGE_BOX.max[0], FORGE_BOX.max[1], FORGE_BOX.max[2]],
      color: 0x6f5a3a
    })
  ];
}

export function hubInteractables(
  branchState: (branchId: string) => BranchState
): ReadonlyArray<Interactable> {
  return CLUE_DEFINITIONS.map((clue) => {
    const touch = platePlacementOf(clue.id).touch;
    return {
      id: clue.id,
      kind: 'prop' as const,
      min: { x: touch.min[0], y: touch.min[1], z: touch.min[2] },
      max: { x: touch.max[0], y: touch.max[1], z: touch.max[2] },
      enabled: cluePlateActive(branchState, clue.id),
      verb: 'Inspect',
      // Exploration only: reading a plate mid-carry would be a context leak (§18).
      contexts: ['Exploration'] as const
    };
  });
}

function clampStageIndex(stageIndex: number): number {
  const maxStage = REGULATOR_BY_STAGE.length - 1;
  return Number.isNaN(stageIndex)
    ? 0
    : Math.max(0, Math.min(Math.floor(stageIndex), maxStage));
}

/**
 * Deterministic cache key covering every input `hubMeshes` (and the staged rigs) read:
 * hub stage, staged action version, door branch states, and per-clue awake/read states.
 */
export function hubVisualKey(
  branchState: (branchId: string) => BranchState,
  stageIndex: number,
  actionsVersion: number,
  hasClue: (clueId: string) => boolean
): string {
  const doors = HUB_DOORS.map((door) => `${door.branchId}:${branchState(door.branchId)}`).join(',');
  const clues = CLUE_DEFINITIONS.map(
    (clue) => `${clue.id}:${cluePlateActive(branchState, clue.id) ? 1 : 0}:${hasClue(clue.id) ? 1 : 0}`
  ).join(',');
  return `${clampStageIndex(stageIndex)}:${actionsVersion}:${doors}:${clues}`;
}

export function hubMeshes(
  branchState: (branchId: string) => BranchState,
  stageIndex: number,
  hasClue: (clueId: string) => boolean
): ReadonlyArray<LabWorldMesh> {
  const safeStage = clampStageIndex(stageIndex);
  const regulatorColor = REGULATOR_BY_STAGE[safeStage] ?? HUB_REGULATOR;
  const meshes: LabWorldMesh[] = [
    ...REGULATOR_BOXES.map((box, index) =>
      boxMesh(index === 1 ? { ...box, color: regulatorColor } : box)
    )
  ];

  for (const door of HUB_DOORS) {
    meshes.push(...doorBoxes(door, branchState(door.branchId) !== 'Locked').map(boxMesh));
    // The trunk line from this door to the shared bus lights when the branch completes.
    // A door south of the Regulator (Branch A, in the partition) runs north past the
    // plinth to BUS_Z_MAX; a north-wall door runs south to BUS_Z_MIN so every trunk connects.
    const southOfRegulator = door.z < 14;
    meshes.push(
      boxMesh({
        min: [door.x - TRUNK_HALF_WIDTH, POWER_TRUNK_Y_MIN, southOfRegulator ? door.z + 0.5 : BUS_Z_MIN],
        max: [door.x + TRUNK_HALF_WIDTH, POWER_TRUNK_Y_MAX, southOfRegulator ? BUS_Z_MAX : door.z],
        color: branchState(door.branchId) === 'Complete' ? HUB_TRUNK_ON : HUB_TRUNK_OFF,
        model: 'power-trunk'
      })
    );
  }

  // The shared bus that ties every trunk into the Regulator. Derived from HUB_DOORS so moving
  // or adding a branch door keeps its trunk connected. Stage 1 is "Pressure Line Online".
  if (HUB_DOORS.length > 0) {
    const busMinX = Math.min(...HUB_DOORS.map((door) => door.x)) - TRUNK_HALF_WIDTH;
    const busMaxX = Math.max(...HUB_DOORS.map((door) => door.x)) + TRUNK_HALF_WIDTH;
    meshes.push(
      boxMesh({
        min: [busMinX, POWER_TRUNK_Y_MIN, BUS_Z_MIN],
        max: [busMaxX, POWER_TRUNK_Y_MAX, BUS_Z_MAX],
        color: safeStage >= 1 ? HUB_TRUNK_ON : HUB_TRUNK_OFF,
        model: 'power-trunk'
      })
    );
  }

  // The clue plates (§6 beats 5/8). Dormant → awake → read: the plate itself reports
  // whether its story beat has happened, so the hub never draws a lie about progress.
  for (const clue of CLUE_DEFINITIONS) {
    const awake = cluePlateActive(branchState, clue.id);
    const placement = platePlacementOf(clue.id).box;
    meshes.push({
      ...boxMesh({
        min: placement.min,
        max: placement.max,
        color: !awake ? HUB_PLATE_DORMANT : hasClue(clue.id) ? HUB_PLATE_READ : HUB_PLATE_AWAKE
      }),
      model: 'clue-plate'
    });
  }

  return meshes;
}

/**
 * The hub's blocking volumes: the Regulator's plinth and column, each door's posts, and
 * the slab of any branch that is **not** enterable.
 *
 * Evaluate this *after* a save has been loaded. In the MVP the answer is stable either
 * way — Branch A is `Available` or `Complete` (never `Locked`), and B/C are sealed
 * forever — so the decision never has to change mid-session, and no dynamic-collider
 * port is needed. A door that must *open* during play would need one; that arrives with
 * Branch B's content.
 */
export function hubColliders(
  branchState: (branchId: string) => BranchState
): ReadonlyArray<StaticCollider> {
  const colliders: StaticCollider[] = REGULATOR_BOXES.slice(REGULATOR_SOLID_FROM, REGULATOR_SOLID_TO + 1).map(
    boxCollider
  );
  for (const door of HUB_DOORS) {
    const enterable = branchState(door.branchId) !== 'Locked';
    for (const box of doorBoxes(door, enterable)) colliders.push(boxCollider(box));
  }
  return colliders;
}
