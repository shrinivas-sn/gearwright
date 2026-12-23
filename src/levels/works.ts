/**
 * LEVEL — Act 3 "Regulator Works" (W1 Gear Train, W2 Stopcocks, W3 Turbine).
 * Content-only placement in free floor space of the hall and gallery.
 */

import {
  componentDefinitionOf,
  DRIVEN_SHAFT_DEF,
  GEAR_DEF,
  IDLER_GEAR_DEF,
  LARGE_GEAR_DEF,
  SHAFT_DEF,
  SMALL_GEAR_DEF
} from '../data/components.ts';
import { W1_FIRST_DEF, W1_SECOND_DEF } from '../data/sockets.ts';
import type { Attachment } from '../game-state/machine-graph.ts';
import type { Pose, SocketInstance } from '../game-state/component-model.ts';
import type { ComponentInstance } from '../game-state/component-registry.ts';
import type { CarryableBinding } from '../gameplay/manipulation-system.ts';
import type { Interactable } from '../gameplay/interaction-system.ts';
import type { StaticCollider } from '../ports/physics-port.ts';
import type { LabWorldMesh } from '../ports/render-port.ts';
import type { PlacedWorld } from './lab-world.ts';
import type { LeverSpec } from './levers.ts';

interface Anchor {
  readonly id: string;
  readonly pose: Pose;
}

function poseAt(x: number, y: number, z: number, yaw = 0): Pose {
  return { center: { x, y, z }, yaw };
}

function anchorLookup(anchors: ReadonlyArray<Anchor>, label: string) {
  return (anchorId: string): Pose => {
    const anchor = anchors.find((entry) => entry.id === anchorId);
    if (!anchor) throw new Error(`Unknown ${label} anchor: ${anchorId}`);
    return { center: { ...anchor.pose.center }, yaw: anchor.pose.yaw };
  };
}

function componentMesh(
  pose: Pose,
  halfExtents: { readonly x: number; readonly y: number; readonly z: number },
  color: number,
  kind: LabWorldMesh['kind'] = 'box',
  model?: LabWorldMesh['model']
): LabWorldMesh {
  const base: LabWorldMesh = {
    kind,
    min: { x: pose.center.x - halfExtents.x, y: pose.center.y - halfExtents.y, z: pose.center.z - halfExtents.z },
    max: { x: pose.center.x + halfExtents.x, y: pose.center.y + halfExtents.y, z: pose.center.z + halfExtents.z },
    color
  };
  return model === undefined ? base : { ...base, model };
}

interface StructureBox {
  readonly min: readonly [number, number, number];
  readonly max: readonly [number, number, number];
  readonly color: number;
  readonly solid: boolean;
  readonly model?: LabWorldMesh['model'];
}

function structureColliders(boxes: ReadonlyArray<StructureBox>): StaticCollider[] {
  return boxes
    .filter((box) => box.solid)
    .map((box) => ({
      min: { x: box.min[0], y: box.min[1], z: box.min[2] },
      max: { x: box.max[0], y: box.max[1], z: box.max[2] }
    }));
}

function structureMeshes(boxes: ReadonlyArray<StructureBox>): LabWorldMesh[] {
  return boxes.map((box) => {
    const base: LabWorldMesh = {
      kind: 'box',
      min: { x: box.min[0], y: box.min[1], z: box.min[2] },
      max: { x: box.max[0], y: box.max[1], z: box.max[2] },
      color: box.color
    };
    return box.model === undefined ? base : { ...base, model: box.model };
  });
}

function interactablesOf(bindings: ReadonlyArray<CarryableBinding>): Interactable[] {
  return bindings.map((binding): Interactable => {
    const center = binding.spawn.center;
    const half = binding.definition.halfExtents;
    return {
      id: binding.instanceId,
      kind: 'loose',
      min: { x: center.x - half.x, y: center.y - half.y, z: center.z - half.z },
      max: { x: center.x + half.x, y: center.y + half.y, z: center.z + half.z },
      enabled: true,
      verb: 'Grab'
    };
  });
}

function carryablesOf(
  parts: ReadonlyArray<ComponentInstance>,
  poseOf: (anchorId: string) => Pose
): CarryableBinding[] {
  return parts.map((instance) => {
    const definition = componentDefinitionOf(instance.defId);
    if (definition === null) throw new Error(`Unknown component definition: ${instance.defId}`);
    return { instanceId: instance.id, definition, spawn: poseOf(instance.spawnAnchorId) };
  });
}

const WORKS_IRON = 0x6f7b86;

/* --- W1 "Gear Train" (west hall) ------------------------------------------ */

export const W1_ANCHORS: ReadonlyArray<Anchor> = [
  { id: 'anchor/w1-shaft', pose: poseAt(-17, 1, 17) },
  { id: 'anchor/w1-lay', pose: poseAt(-14.6, 1, 17) },
  { id: 'anchor/w1-wheel', pose: poseAt(-12.2, 1, 17) },
  { id: 'anchor/w1-first', pose: poseAt(-15.8, 1, 17) },
  { id: 'anchor/w1-second', pose: poseAt(-13.4, 1, 17) },
  { id: 'anchor/w1-gear-small', pose: poseAt(-16.5, 0.07, 14) },
  { id: 'anchor/w1-gear-large', pose: poseAt(-15.4, 0.07, 14) },
  { id: 'anchor/w1-gear-std', pose: poseAt(-14.2, 0.07, 14) },
  { id: 'anchor/w1-idler', pose: poseAt(-13, 0.07, 14) }
];

export const w1AnchorPose = anchorLookup(W1_ANCHORS, 'W1');

export const W1_FIXED: ReadonlyArray<ComponentInstance> = [
  { id: 'w1-shaft', defId: SHAFT_DEF.id, kind: 'fixed', spawnAnchorId: 'anchor/w1-shaft', flags: {} },
  { id: 'w1-lay', defId: DRIVEN_SHAFT_DEF.id, kind: 'fixed', spawnAnchorId: 'anchor/w1-lay', flags: {} },
  { id: 'w1-wheel', defId: DRIVEN_SHAFT_DEF.id, kind: 'fixed', spawnAnchorId: 'anchor/w1-wheel', flags: {} }
];

export const W1_LOOSE_PARTS: ReadonlyArray<ComponentInstance> = [
  { id: 'gear-w1-small', defId: SMALL_GEAR_DEF.id, kind: 'carryable', spawnAnchorId: 'anchor/w1-gear-small', flags: { required: 'W1', unique: true } },
  { id: 'gear-w1-large', defId: LARGE_GEAR_DEF.id, kind: 'carryable', spawnAnchorId: 'anchor/w1-gear-large', flags: { unique: true } },
  { id: 'gear-w1-std', defId: GEAR_DEF.id, kind: 'carryable', spawnAnchorId: 'anchor/w1-gear-std', flags: { unique: true } },
  { id: 'idler-w1', defId: IDLER_GEAR_DEF.id, kind: 'carryable', spawnAnchorId: 'anchor/w1-idler', flags: { required: 'W1', unique: true } }
];

export const W1_COMPONENTS: ReadonlyArray<ComponentInstance> = [...W1_FIXED, ...W1_LOOSE_PARTS];

export const W1_CARRYABLES: ReadonlyArray<CarryableBinding> = carryablesOf(W1_LOOSE_PARTS, w1AnchorPose);

export const W1_SOCKETS: ReadonlyArray<SocketInstance> = [
  {
    id: 'socket-w1-first',
    defId: W1_FIRST_DEF.id,
    pose: w1AnchorPose('anchor/w1-first'),
    halfExtents: { x: 0.4, y: 0.4, z: 0.4 }
  },
  {
    id: 'socket-w1-second',
    defId: W1_SECOND_DEF.id,
    pose: w1AnchorPose('anchor/w1-second'),
    halfExtents: { x: 0.4, y: 0.4, z: 0.4 }
  }
];

const W1_BOXES: ReadonlyArray<StructureBox> = [
  { min: [-17.3, 0, 16.6], max: [-16.7, 0.84, 17.4], color: WORKS_IRON, solid: true },
  { min: [-14.9, 0, 16.6], max: [-14.3, 0.84, 17.4], color: WORKS_IRON, solid: true },
  { min: [-12.5, 0, 16.6], max: [-11.9, 0.84, 17.4], color: WORKS_IRON, solid: true }
];

export const W1_WORLD: PlacedWorld = {
  colliders: structureColliders(W1_BOXES),
  meshes: [
    ...structureMeshes(W1_BOXES),
    componentMesh(w1AnchorPose('anchor/w1-shaft'), SHAFT_DEF.halfExtents, 0xb8c2cc, 'cylinder-z'),
    componentMesh(w1AnchorPose('anchor/w1-lay'), DRIVEN_SHAFT_DEF.halfExtents, 0xb8c2cc, 'cylinder-z'),
    componentMesh(w1AnchorPose('anchor/w1-wheel'), DRIVEN_SHAFT_DEF.halfExtents, 0xb8c2cc, 'cylinder-z')
  ]
};

export const W1_INTERACTABLES: ReadonlyArray<Interactable> = interactablesOf(W1_CARRYABLES);
export const W1_INITIAL_ATTACHMENTS: ReadonlyArray<Attachment> = [];

/* --- Combined Regulator Works exports ------------------------------------- */

export const WORKS_WORLD: PlacedWorld = {
  colliders: [...W1_WORLD.colliders],
  meshes: [...W1_WORLD.meshes]
};
export const WORKS_COMPONENTS: ReadonlyArray<ComponentInstance> = [...W1_COMPONENTS];
export const WORKS_SOCKETS: ReadonlyArray<SocketInstance> = [...W1_SOCKETS];
export const WORKS_CARRYABLES: ReadonlyArray<CarryableBinding> = [...W1_CARRYABLES];
export const WORKS_INTERACTABLES: ReadonlyArray<Interactable> = [...W1_INTERACTABLES];
export const WORKS_INITIAL_ATTACHMENTS: ReadonlyArray<Attachment> = [...W1_INITIAL_ATTACHMENTS];
export const WORKS_LEVERS: ReadonlyArray<LeverSpec> = [];
