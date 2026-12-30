/**
 * LEVEL — Act 3 "Regulator Works" (W1 Gear Train, W2 Stopcocks, W3 Turbine).
 * Content-only placement in free floor space of the hall and gallery.
 */

import {
  BOILER_2_DEF,
  BOILER_3_DEF,
  BOILER_DEF,
  componentDefinitionOf,
  DRIVEN_SHAFT_DEF,
  GEAR_DEF,
  IDLER_GEAR_DEF,
  LARGE_GEAR_DEF,
  MANIFOLD_DEF,
  OUTLET_DEF,
  SHAFT_DEF,
  SMALL_GEAR_DEF,
  TURBINE_DEF,
  VALVE_DEF
} from '../data/components.ts';
import {
  W1_FIRST_DEF,
  W1_SECOND_DEF,
  W2_FEED_1_DEF,
  W2_FEED_2_DEF,
  W2_FEED_3_DEF,
  W2_OUT_DEF,
  W3_DRIVE_DEF,
  W3_STEAM_DEF
} from '../data/sockets.ts';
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
  { min: [-17.3, 0, 16.6], max: [-16.7, 0.84, 17.4], color: WORKS_IRON, solid: true, model: 'machine-plinth' },
  { min: [-14.9, 0, 16.6], max: [-14.3, 0.84, 17.4], color: WORKS_IRON, solid: true, model: 'machine-plinth' },
  { min: [-12.5, 0, 16.6], max: [-11.9, 0.84, 17.4], color: WORKS_IRON, solid: true, model: 'machine-plinth' }
];

export const W1_WORLD: PlacedWorld = {
  colliders: structureColliders(W1_BOXES),
  meshes: [
    ...structureMeshes(W1_BOXES),
    componentMesh(w1AnchorPose('anchor/w1-shaft'), SHAFT_DEF.halfExtents, 0xb8c2cc, 'cylinder-z', 'drive-shaft'),
    componentMesh(w1AnchorPose('anchor/w1-lay'), DRIVEN_SHAFT_DEF.halfExtents, 0xb8c2cc, 'cylinder-z', 'drive-shaft'),
    componentMesh(w1AnchorPose('anchor/w1-wheel'), DRIVEN_SHAFT_DEF.halfExtents, 0xb8c2cc, 'cylinder-z', 'drive-shaft')
  ]
};

export const W1_INTERACTABLES: ReadonlyArray<Interactable> = interactablesOf(W1_CARRYABLES);
export const W1_INITIAL_ATTACHMENTS: ReadonlyArray<Attachment> = [];

/* --- W2 "Stopcocks" (east hall) ------------------------------------------- */

export const W2_ANCHORS: ReadonlyArray<Anchor> = [
  { id: 'anchor/w2-boiler-1', pose: poseAt(14.4, 1.1, 18) },
  { id: 'anchor/w2-boiler-2', pose: poseAt(16.4, 1.1, 18) },
  { id: 'anchor/w2-boiler-3', pose: poseAt(18.4, 1.1, 18) },
  { id: 'anchor/w2-feed-1', pose: poseAt(14.4, 1, 16.6) },
  { id: 'anchor/w2-feed-2', pose: poseAt(16.4, 1, 16.6) },
  { id: 'anchor/w2-feed-3', pose: poseAt(18.4, 1, 16.6) },
  { id: 'anchor/w2-manifold', pose: poseAt(16.4, 0.3, 15.3) },
  { id: 'anchor/w2-out', pose: poseAt(16.4, 1, 14) },
  { id: 'anchor/w2-gauge', pose: poseAt(16.4, 0.9, 12.7) },
  { id: 'anchor/w2-valve-1', pose: poseAt(14.6, 0.12, 9.8) },
  { id: 'anchor/w2-valve-2', pose: poseAt(15.8, 0.12, 9.8) },
  { id: 'anchor/w2-valve-3', pose: poseAt(17, 0.12, 9.8) },
  { id: 'anchor/w2-valve-4', pose: poseAt(18.2, 0.12, 9.8) }
];

export const w2AnchorPose = anchorLookup(W2_ANCHORS, 'W2');

export const W2_FIXED: ReadonlyArray<ComponentInstance> = [
  { id: 'w2-boiler-1', defId: BOILER_DEF.id, kind: 'fixed', spawnAnchorId: 'anchor/w2-boiler-1', flags: {} },
  { id: 'w2-boiler-2', defId: BOILER_2_DEF.id, kind: 'fixed', spawnAnchorId: 'anchor/w2-boiler-2', flags: {} },
  { id: 'w2-boiler-3', defId: BOILER_3_DEF.id, kind: 'fixed', spawnAnchorId: 'anchor/w2-boiler-3', flags: {} },
  { id: 'w2-manifold', defId: MANIFOLD_DEF.id, kind: 'fixed', spawnAnchorId: 'anchor/w2-manifold', flags: {} },
  { id: 'w2-gauge', defId: OUTLET_DEF.id, kind: 'fixed', spawnAnchorId: 'anchor/w2-gauge', flags: {} }
];

export const W2_LOOSE_PARTS: ReadonlyArray<ComponentInstance> = [
  { id: 'valve-w2-1', defId: VALVE_DEF.id, kind: 'carryable', spawnAnchorId: 'anchor/w2-valve-1', flags: { required: 'W2', unique: true } },
  { id: 'valve-w2-2', defId: VALVE_DEF.id, kind: 'carryable', spawnAnchorId: 'anchor/w2-valve-2', flags: { required: 'W2', unique: true } },
  { id: 'valve-w2-3', defId: VALVE_DEF.id, kind: 'carryable', spawnAnchorId: 'anchor/w2-valve-3', flags: { required: 'W2', unique: true } },
  { id: 'valve-w2-4', defId: VALVE_DEF.id, kind: 'carryable', spawnAnchorId: 'anchor/w2-valve-4', flags: { required: 'W2', unique: true } }
];

export const W2_COMPONENTS: ReadonlyArray<ComponentInstance> = [...W2_FIXED, ...W2_LOOSE_PARTS];
export const W2_CARRYABLES: ReadonlyArray<CarryableBinding> = carryablesOf(W2_LOOSE_PARTS, w2AnchorPose);

export const W2_SOCKETS: ReadonlyArray<SocketInstance> = [
  { id: 'socket-w2-feed-1', defId: W2_FEED_1_DEF.id, pose: w2AnchorPose('anchor/w2-feed-1'), halfExtents: { x: 0.4, y: 0.4, z: 0.4 } },
  { id: 'socket-w2-feed-2', defId: W2_FEED_2_DEF.id, pose: w2AnchorPose('anchor/w2-feed-2'), halfExtents: { x: 0.4, y: 0.4, z: 0.4 } },
  { id: 'socket-w2-feed-3', defId: W2_FEED_3_DEF.id, pose: w2AnchorPose('anchor/w2-feed-3'), halfExtents: { x: 0.4, y: 0.4, z: 0.4 } },
  { id: 'socket-w2-out', defId: W2_OUT_DEF.id, pose: w2AnchorPose('anchor/w2-out'), halfExtents: { x: 0.4, y: 0.4, z: 0.4 } }
];

const W2_BOXES: ReadonlyArray<StructureBox> = [
  { min: [13.9, 0, 17.5], max: [14.9, 0.5, 18.5], color: WORKS_IRON, solid: true, model: 'machine-plinth' },
  { min: [15.9, 0, 17.5], max: [16.9, 0.5, 18.5], color: WORKS_IRON, solid: true, model: 'machine-plinth' },
  { min: [17.9, 0, 17.5], max: [18.9, 0.5, 18.5], color: WORKS_IRON, solid: true, model: 'machine-plinth' },
  { min: [16.1, 0, 12.4], max: [16.7, 0.6, 13], color: WORKS_IRON, solid: true, model: 'machine-plinth' }
];

export const W2_WORLD: PlacedWorld = {
  colliders: structureColliders(W2_BOXES),
  meshes: [
    ...structureMeshes(W2_BOXES),
    componentMesh(w2AnchorPose('anchor/w2-boiler-1'), BOILER_DEF.halfExtents, 0xc06a4a, 'cylinder-y', 'boiler-vessel'),
    componentMesh(w2AnchorPose('anchor/w2-boiler-2'), BOILER_2_DEF.halfExtents, 0xc06a4a, 'cylinder-y', 'boiler-vessel'),
    componentMesh(w2AnchorPose('anchor/w2-boiler-3'), BOILER_3_DEF.halfExtents, 0xc06a4a, 'cylinder-y', 'boiler-vessel'),
    componentMesh(w2AnchorPose('anchor/w2-manifold'), MANIFOLD_DEF.halfExtents, WORKS_IRON, 'box', 'valve-manifold'),
    componentMesh(w2AnchorPose('anchor/w2-gauge'), OUTLET_DEF.halfExtents, 0xd2a04f, 'cylinder-y', 'pressure-outlet')
  ]
};

export const W2_INTERACTABLES: ReadonlyArray<Interactable> = interactablesOf(W2_CARRYABLES);
export const W2_INITIAL_ATTACHMENTS: ReadonlyArray<Attachment> = [];

export const W2_LEVERS: ReadonlyArray<LeverSpec> = [
  { id: 'gate/w2-1', title: 'Stopcock 1', x: 14.8, z: 11.2 },
  { id: 'gate/w2-2', title: 'Stopcock 2', x: 16.4, z: 11.2 },
  { id: 'gate/w2-3', title: 'Stopcock 3', x: 18, z: 11.2 }
];

/* --- W3 "Turbine" (gallery east bay) -------------------------------------- */

export const W3_ANCHORS: ReadonlyArray<Anchor> = [
  { id: 'anchor/w3-boiler', pose: poseAt(12, 1.1, -8) },
  { id: 'anchor/w3-steam', pose: poseAt(13.4, 1, -8) },
  { id: 'anchor/w3-turbine', pose: poseAt(14.8, 1, -8) },
  { id: 'anchor/w3-drive', pose: poseAt(16.2, 1, -8) },
  { id: 'anchor/w3-wheel', pose: poseAt(17.6, 1, -8) },
  { id: 'anchor/w3-valve', pose: poseAt(12.5, 0.12, -5) },
  { id: 'anchor/w3-gear-std', pose: poseAt(14, 0.07, -5) },
  { id: 'anchor/w3-gear-small', pose: poseAt(16.5, 0.07, -4.6) }
];

export const w3AnchorPose = anchorLookup(W3_ANCHORS, 'W3');

export const W3_FIXED: ReadonlyArray<ComponentInstance> = [
  { id: 'w3-boiler', defId: BOILER_DEF.id, kind: 'fixed', spawnAnchorId: 'anchor/w3-boiler', flags: {} },
  { id: 'w3-turbine', defId: TURBINE_DEF.id, kind: 'fixed', spawnAnchorId: 'anchor/w3-turbine', flags: {} },
  { id: 'w3-wheel', defId: DRIVEN_SHAFT_DEF.id, kind: 'fixed', spawnAnchorId: 'anchor/w3-wheel', flags: {} }
];

export const W3_LOOSE_PARTS: ReadonlyArray<ComponentInstance> = [
  { id: 'valve-w3', defId: VALVE_DEF.id, kind: 'carryable', spawnAnchorId: 'anchor/w3-valve', flags: { required: 'W3', unique: true } },
  { id: 'gear-w3-std', defId: GEAR_DEF.id, kind: 'carryable', spawnAnchorId: 'anchor/w3-gear-std', flags: { unique: true } },
  { id: 'gear-w3-small', defId: SMALL_GEAR_DEF.id, kind: 'carryable', spawnAnchorId: 'anchor/w3-gear-small', flags: { required: 'W3', unique: true } }
];

export const W3_COMPONENTS: ReadonlyArray<ComponentInstance> = [...W3_FIXED, ...W3_LOOSE_PARTS];
export const W3_CARRYABLES: ReadonlyArray<CarryableBinding> = carryablesOf(W3_LOOSE_PARTS, w3AnchorPose);

export const W3_SOCKETS: ReadonlyArray<SocketInstance> = [
  { id: 'socket-w3-steam', defId: W3_STEAM_DEF.id, pose: w3AnchorPose('anchor/w3-steam'), halfExtents: { x: 0.4, y: 0.4, z: 0.4 } },
  { id: 'socket-w3-drive', defId: W3_DRIVE_DEF.id, pose: w3AnchorPose('anchor/w3-drive'), halfExtents: { x: 0.4, y: 0.4, z: 0.4 } }
];

const W3_BOXES: ReadonlyArray<StructureBox> = [
  { min: [11.5, 0, -8.5], max: [12.5, 0.5, -7.5], color: WORKS_IRON, solid: true, model: 'machine-plinth' },
  { min: [14.35, 0, -8.45], max: [15.25, 0.55, -7.55], color: WORKS_IRON, solid: true, model: 'machine-plinth' },
  { min: [17.3, 0, -8.4], max: [17.9, 0.84, -7.6], color: WORKS_IRON, solid: true, model: 'machine-plinth' }
];

export const W3_WORLD: PlacedWorld = {
  colliders: structureColliders(W3_BOXES),
  meshes: [
    ...structureMeshes(W3_BOXES),
    componentMesh(w3AnchorPose('anchor/w3-boiler'), BOILER_DEF.halfExtents, 0xc06a4a, 'cylinder-y', 'boiler-vessel'),
    componentMesh(w3AnchorPose('anchor/w3-turbine'), TURBINE_DEF.halfExtents, 0x8a97a6, 'cylinder-y', 'turbine'),
    componentMesh(w3AnchorPose('anchor/w3-wheel'), DRIVEN_SHAFT_DEF.halfExtents, 0xb8c2cc, 'cylinder-z', 'drive-shaft')
  ]
};

export const W3_INTERACTABLES: ReadonlyArray<Interactable> = interactablesOf(W3_CARRYABLES);
export const W3_INITIAL_ATTACHMENTS: ReadonlyArray<Attachment> = [];

/** Shot-latched open steel-bar cage over `gear-w3-small` (empty once opened or with `?guns=0`). */
export function w3CageBoxes(open: boolean): { colliders: StaticCollider[]; meshes: LabWorldMesh[] } {
  if (open) return { colliders: [], meshes: [] };
  const postColor = 0x3b4148;
  const barColor = 0x525a64;
  // Colliders enclose the part completely so it cannot be grabbed until the latch opens.
  const colliders: StaticCollider[] = [
    { min: { x: 15.85, y: 0, z: -5.25 }, max: { x: 15.95, y: 1.5, z: -3.95 } },
    { min: { x: 17.05, y: 0, z: -5.25 }, max: { x: 17.15, y: 1.5, z: -3.95 } },
    { min: { x: 15.95, y: 0, z: -4.05 }, max: { x: 17.05, y: 1.5, z: -3.95 } },
    { min: { x: 15.95, y: 0, z: -5.25 }, max: { x: 17.05, y: 1.5, z: -5.15 } },
    { min: { x: 15.85, y: 1.5, z: -5.25 }, max: { x: 17.15, y: 1.6, z: -3.95 } },
    { min: { x: 16.4, y: 1.6, z: -4.7 }, max: { x: 16.6, y: 1.95, z: -4.5 } }
  ];
  // Visuals: open steel corner posts + horizontal & vertical bars so the brass gear inside is clearly visible.
  const bars: ReadonlyArray<StructureBox> = [
    // 4 corner posts (butt flush under the top rim at y = 1.48)
    { min: [15.85, 0, -5.25], max: [15.95, 1.48, -5.15], color: postColor, solid: false },
    { min: [17.05, 0, -5.25], max: [17.15, 1.48, -5.15], color: postColor, solid: false },
    { min: [15.85, 0, -4.05], max: [15.95, 1.48, -3.95], color: postColor, solid: false },
    { min: [17.05, 0, -4.05], max: [17.15, 1.48, -3.95], color: postColor, solid: false },
    // Top rim frame
    { min: [15.85, 1.48, -5.25], max: [17.15, 1.58, -5.15], color: postColor, solid: false },
    { min: [15.85, 1.48, -4.05], max: [17.15, 1.58, -3.95], color: postColor, solid: false },
    { min: [15.85, 1.48, -5.15], max: [15.95, 1.58, -4.05], color: postColor, solid: false },
    { min: [17.05, 1.48, -5.15], max: [17.15, 1.58, -4.05], color: postColor, solid: false },
    // Crossbars supporting the latch plate (split X-bar butts flush against Z-bar)
    { min: [16.44, 1.48, -5.15], max: [16.56, 1.56, -4.05], color: barColor, solid: false },
    { min: [15.95, 1.48, -4.66], max: [16.44, 1.56, -4.54], color: barColor, solid: false },
    { min: [16.56, 1.48, -4.66], max: [17.05, 1.56, -4.54], color: barColor, solid: false },
    // Front & back vertical slats
    { min: [16.22, 0.04, -4.03], max: [16.27, 1.48, -3.97], color: barColor, solid: false },
    { min: [16.475, 0.04, -4.03], max: [16.525, 1.48, -3.97], color: barColor, solid: false },
    { min: [16.73, 0.04, -4.03], max: [16.78, 1.48, -3.97], color: barColor, solid: false },
    { min: [16.22, 0.04, -5.23], max: [16.27, 1.48, -5.17], color: barColor, solid: false },
    { min: [16.475, 0.04, -5.23], max: [16.525, 1.48, -5.17], color: barColor, solid: false },
    { min: [16.73, 0.04, -5.23], max: [16.78, 1.48, -5.17], color: barColor, solid: false },
    // Left & right vertical slats
    { min: [15.87, 0.04, -4.85], max: [15.93, 1.48, -4.80], color: barColor, solid: false },
    { min: [15.87, 0.04, -4.62], max: [15.93, 1.48, -4.57], color: barColor, solid: false },
    { min: [15.87, 0.04, -4.39], max: [15.93, 1.48, -4.34], color: barColor, solid: false },
    { min: [17.07, 0.04, -4.85], max: [17.13, 1.48, -4.80], color: barColor, solid: false },
    { min: [17.07, 0.04, -4.62], max: [17.13, 1.48, -4.57], color: barColor, solid: false },
    { min: [17.07, 0.04, -4.39], max: [17.13, 1.48, -4.34], color: barColor, solid: false },
    // Machined roof mounting flange + four corner bolt caps seated flush on the crossbars (y = 1.56)
    { min: [16.28, 1.56, -4.80], max: [16.72, 1.62, -4.40], color: postColor, solid: false },
    { min: [16.30, 1.62, -4.78], max: [16.36, 1.66, -4.72], color: 0x8b95a0, solid: false },
    { min: [16.64, 1.62, -4.78], max: [16.70, 1.66, -4.72], color: 0x8b95a0, solid: false },
    { min: [16.30, 1.62, -4.48], max: [16.36, 1.66, -4.42], color: 0x8b95a0, solid: false },
    { min: [16.64, 1.62, -4.48], max: [16.70, 1.66, -4.42], color: 0x8b95a0, solid: false },
    // Lower cradle cheek plates framing the rotary latch release drum
    { min: [16.28, 1.80, -4.68], max: [16.34, 2.34, -4.52], color: postColor, solid: false },
    { min: [16.66, 1.80, -4.68], max: [16.72, 2.34, -4.52], color: postColor, solid: false },
    // Top tie bar & chamfered gauge hood rail
    { min: [16.28, 2.34, -4.67], max: [16.72, 2.40, -4.53], color: barColor, solid: false },
    // Slim red-oxide lock lever handle offset to the right cheek
    { min: [16.72, 2.08, -4.63], max: [16.78, 2.16, -4.57], color: 0xc2483c, solid: false },
    { min: [16.75, 2.16, -4.62], max: [16.79, 2.34, -4.58], color: 0xc2483c, solid: false }
  ];
  return {
    colliders,
    meshes: [
      ...structureMeshes(bars),
      // Tapered cylindrical collar housing + brass compression ring
      {
        kind: 'cylinder-y',
        min: { x: 16.38, y: 1.62, z: -4.72 },
        max: { x: 16.62, y: 1.82, z: -4.48 },
        color: 0x2f353c
      },
      {
        kind: 'cylinder-y',
        min: { x: 16.36, y: 1.70, z: -4.74 },
        max: { x: 16.64, y: 1.75, z: -4.46 },
        color: 0xb88f42
      },
      // Horizontal pivot axle through the cradle cheeks
      {
        kind: 'cylinder-z',
        min: { x: 16.45, y: 2.07, z: -4.72 },
        max: { x: 16.55, y: 2.17, z: -4.48 },
        color: 0x9aa4ae
      },
      // Outer machined gauge bezel drum + glowing amber-brass target face (fits LATCH_W3 hitVolume)
      {
        kind: 'cylinder-z',
        min: { x: 16.33, y: 1.95, z: -4.69 },
        max: { x: 16.67, y: 2.29, z: -4.51 },
        color: 0x464d55
      },
      {
        kind: 'cylinder-z',
        min: { x: 16.39, y: 2.01, z: -4.73 },
        max: { x: 16.61, y: 2.23, z: -4.47 },
        color: 0xe8b23a,
        glow: 0.65
      },
      // Small crimson center striker pin marking the shootable release point
      {
        kind: 'cylinder-z',
        min: { x: 16.46, y: 2.08, z: -4.75 },
        max: { x: 16.54, y: 2.16, z: -4.45 },
        color: 0xc2483c,
        glow: 0.35
      }
    ]
  };
}

/* --- Combined Regulator Works exports ------------------------------------- */

export const WORKS_WORLD: PlacedWorld = {
  colliders: [...W1_WORLD.colliders, ...W2_WORLD.colliders, ...W3_WORLD.colliders],
  meshes: [...W1_WORLD.meshes, ...W2_WORLD.meshes, ...W3_WORLD.meshes]
};
export const WORKS_COMPONENTS: ReadonlyArray<ComponentInstance> = [...W1_COMPONENTS, ...W2_COMPONENTS, ...W3_COMPONENTS];
export const WORKS_SOCKETS: ReadonlyArray<SocketInstance> = [...W1_SOCKETS, ...W2_SOCKETS, ...W3_SOCKETS];
export const WORKS_CARRYABLES: ReadonlyArray<CarryableBinding> = [...W1_CARRYABLES, ...W2_CARRYABLES, ...W3_CARRYABLES];
export const WORKS_INTERACTABLES: ReadonlyArray<Interactable> = [...W1_INTERACTABLES, ...W2_INTERACTABLES, ...W3_INTERACTABLES];
export const WORKS_INITIAL_ATTACHMENTS: ReadonlyArray<Attachment> = [...W1_INITIAL_ATTACHMENTS, ...W2_INITIAL_ATTACHMENTS, ...W3_INITIAL_ATTACHMENTS];
export const WORKS_LEVERS: ReadonlyArray<LeverSpec> = [...W2_LEVERS];
