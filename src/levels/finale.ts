/**
 * LEVEL — Finale "Regulator Drive" (west gallery, x -19..-10, z -18..-4).
 * Combines levers, pressure totals, the drive turbine, gear sizes, and staged priming.
 */

import {
  BOILER_2_DEF,
  BOILER_3_DEF,
  BOILER_DEF,
  componentDefinitionOf,
  DRIVEN_SHAFT_DEF,
  DRIVE_TURBINE_DEF,
  GEAR_DEF,
  IDLER_GEAR_DEF,
  LARGE_GEAR_DEF,
  MANIFOLD_DEF,
  SMALL_GEAR_DEF,
  VALVE_DEF
} from '../data/components.ts';
import { F1_ENGAGE_ACTION, F1_PRIMING_ACTIONS } from '../data/actions.ts';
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

const FINALE_IRON = 0x6f7b86;

export const F1_ANCHORS: ReadonlyArray<Anchor> = [
  { id: 'anchor/f1-boiler-1', pose: poseAt(-18, 1.1, -15) },
  { id: 'anchor/f1-boiler-2', pose: poseAt(-15.5, 1.1, -15) },
  { id: 'anchor/f1-boiler-3', pose: poseAt(-13, 1.1, -15) },
  { id: 'anchor/f1-manifold', pose: poseAt(-15.5, 0.3, -12) },
  { id: 'anchor/f1-turbine', pose: poseAt(-15.5, 1.0, -9.2) },
  { id: 'anchor/f1-lay', pose: poseAt(-13.1, 1, -9.2) },
  { id: 'anchor/f1-wheel', pose: poseAt(-10.7, 1, -9.2) },
  { id: 'anchor/f1-feed-1', pose: poseAt(-18, 1, -13.4) },
  { id: 'anchor/f1-feed-2', pose: poseAt(-15.5, 1, -13.4) },
  { id: 'anchor/f1-feed-3', pose: poseAt(-13, 1, -13.4) },
  { id: 'anchor/f1-steam', pose: poseAt(-15.5, 1, -10.6) },
  { id: 'anchor/f1-first', pose: poseAt(-14.3, 1, -9.2) },
  { id: 'anchor/f1-second', pose: poseAt(-11.9, 1, -9.2) },
  { id: 'anchor/f1-valve-1', pose: poseAt(-18, 0.12, -5) },
  { id: 'anchor/f1-valve-2', pose: poseAt(-17, 0.12, -5) },
  { id: 'anchor/f1-valve-3', pose: poseAt(-16, 0.12, -5) },
  { id: 'anchor/f1-valve-4', pose: poseAt(-15, 0.12, -5) },
  { id: 'anchor/f1-gear-small', pose: poseAt(-14, 0.07, -5) },
  { id: 'anchor/f1-gear-large', pose: poseAt(-13, 0.07, -5) },
  { id: 'anchor/f1-gear-std', pose: poseAt(-12, 0.07, -5) },
  { id: 'anchor/f1-idler', pose: poseAt(-11, 0.07, -5) }
];

export const f1AnchorPose = anchorLookup(F1_ANCHORS, 'F1');

export const F1_FIXED: ReadonlyArray<ComponentInstance> = [
  { id: 'f1-boiler-1', defId: BOILER_DEF.id, kind: 'fixed', spawnAnchorId: 'anchor/f1-boiler-1', flags: {} },
  { id: 'f1-boiler-2', defId: BOILER_2_DEF.id, kind: 'fixed', spawnAnchorId: 'anchor/f1-boiler-2', flags: {} },
  { id: 'f1-boiler-3', defId: BOILER_3_DEF.id, kind: 'fixed', spawnAnchorId: 'anchor/f1-boiler-3', flags: {} },
  { id: 'f1-manifold', defId: MANIFOLD_DEF.id, kind: 'fixed', spawnAnchorId: 'anchor/f1-manifold', flags: {} },
  { id: 'f1-turbine', defId: DRIVE_TURBINE_DEF.id, kind: 'fixed', spawnAnchorId: 'anchor/f1-turbine', flags: {} },
  { id: 'f1-lay', defId: DRIVEN_SHAFT_DEF.id, kind: 'fixed', spawnAnchorId: 'anchor/f1-lay', flags: {} },
  { id: 'f1-wheel', defId: DRIVEN_SHAFT_DEF.id, kind: 'fixed', spawnAnchorId: 'anchor/f1-wheel', flags: {} }
];

export const F1_LOOSE_PARTS: ReadonlyArray<ComponentInstance> = [
  { id: 'valve-f1-1', defId: VALVE_DEF.id, kind: 'carryable', spawnAnchorId: 'anchor/f1-valve-1', flags: { required: 'F1', unique: true } },
  { id: 'valve-f1-2', defId: VALVE_DEF.id, kind: 'carryable', spawnAnchorId: 'anchor/f1-valve-2', flags: { required: 'F1', unique: true } },
  { id: 'valve-f1-3', defId: VALVE_DEF.id, kind: 'carryable', spawnAnchorId: 'anchor/f1-valve-3', flags: { required: 'F1', unique: true } },
  { id: 'valve-f1-4', defId: VALVE_DEF.id, kind: 'carryable', spawnAnchorId: 'anchor/f1-valve-4', flags: { required: 'F1', unique: true } },
  { id: 'gear-f1-small', defId: SMALL_GEAR_DEF.id, kind: 'carryable', spawnAnchorId: 'anchor/f1-gear-small', flags: { required: 'F1', unique: true } },
  { id: 'gear-f1-large', defId: LARGE_GEAR_DEF.id, kind: 'carryable', spawnAnchorId: 'anchor/f1-gear-large', flags: { unique: true } },
  { id: 'gear-f1-std', defId: GEAR_DEF.id, kind: 'carryable', spawnAnchorId: 'anchor/f1-gear-std', flags: { unique: true } },
  { id: 'idler-f1', defId: IDLER_GEAR_DEF.id, kind: 'carryable', spawnAnchorId: 'anchor/f1-idler', flags: { required: 'F1', unique: true } }
];

export const F1_COMPONENTS: ReadonlyArray<ComponentInstance> = [...F1_FIXED, ...F1_LOOSE_PARTS];
export const F1_CARRYABLES: ReadonlyArray<CarryableBinding> = carryablesOf(F1_LOOSE_PARTS, f1AnchorPose);

export const F1_SOCKETS: ReadonlyArray<SocketInstance> = [
  { id: 'socket-f1-feed-1', defId: 'def/f1-feed-1', pose: f1AnchorPose('anchor/f1-feed-1'), halfExtents: { x: 0.4, y: 0.4, z: 0.4 } },
  { id: 'socket-f1-feed-2', defId: 'def/f1-feed-2', pose: f1AnchorPose('anchor/f1-feed-2'), halfExtents: { x: 0.4, y: 0.4, z: 0.4 } },
  { id: 'socket-f1-feed-3', defId: 'def/f1-feed-3', pose: f1AnchorPose('anchor/f1-feed-3'), halfExtents: { x: 0.4, y: 0.4, z: 0.4 } },
  { id: 'socket-f1-steam', defId: 'def/f1-steam', pose: f1AnchorPose('anchor/f1-steam'), halfExtents: { x: 0.4, y: 0.4, z: 0.4 } },
  { id: 'socket-f1-first', defId: 'def/f1-first', pose: f1AnchorPose('anchor/f1-first'), halfExtents: { x: 0.4, y: 0.4, z: 0.4 } },
  { id: 'socket-f1-second', defId: 'def/f1-second', pose: f1AnchorPose('anchor/f1-second'), halfExtents: { x: 0.4, y: 0.4, z: 0.4 } }
];

export const F1_LEVERS: ReadonlyArray<LeverSpec> = [
  { id: 'gate/f1-1', title: 'Regulator feed 1', x: -18, z: -7 },
  { id: 'gate/f1-2', title: 'Regulator feed 2', x: -17, z: -7 },
  { id: 'gate/f1-3', title: 'Regulator feed 3', x: -16, z: -7 }
];

export interface F1PropSpec {
  readonly id: string;
  readonly verb: string;
  readonly x: number;
  readonly z: number;
  readonly accent: number;
}

const F1_PROP_HALF = { x: 0.25, y: 0.2, z: 0.2 } as const;
const F1_PROP_Y = 1.25;
const F1_PROP_DORMANT = 0x2f3439;

export const F1_PROPS: ReadonlyArray<F1PropSpec> = [
  { id: F1_PRIMING_ACTIONS[0]!, verb: 'Prime', x: -14.5, z: -7, accent: 0x5fb8a6 },
  { id: F1_PRIMING_ACTIONS[1]!, verb: 'Prime', x: -13.5, z: -7, accent: 0x5fb8a6 },
  { id: F1_PRIMING_ACTIONS[2]!, verb: 'Prime', x: -12.5, z: -7, accent: 0x5fb8a6 },
  { id: F1_ENGAGE_ACTION, verb: 'Engage', x: -11.2, z: -7, accent: 0xe8b23a }
];

export function f1PropInteractables(enabled: boolean): ReadonlyArray<Interactable> {
  return F1_PROPS.map((prop): Interactable => ({
    id: prop.id,
    kind: 'prop',
    min: { x: prop.x - F1_PROP_HALF.x, y: F1_PROP_Y - F1_PROP_HALF.y, z: prop.z - F1_PROP_HALF.z },
    max: { x: prop.x + F1_PROP_HALF.x, y: F1_PROP_Y + F1_PROP_HALF.y, z: prop.z + F1_PROP_HALF.z },
    enabled,
    verb: prop.verb,
    contexts: ['Exploration'] as const
  }));
}

export function f1PropMeshes(performed: (actionId: string) => boolean): ReadonlyArray<LabWorldMesh> {
  return F1_PROPS.map((prop): LabWorldMesh => ({
    kind: 'box',
    model: 'staged-prop',
    min: { x: prop.x - F1_PROP_HALF.x, y: F1_PROP_Y - F1_PROP_HALF.y, z: prop.z - F1_PROP_HALF.z },
    max: { x: prop.x + F1_PROP_HALF.x, y: F1_PROP_Y + F1_PROP_HALF.y, z: prop.z + F1_PROP_HALF.z },
    color: performed(prop.id) ? prop.accent : F1_PROP_DORMANT
  }));
}

const F1_BOXES: ReadonlyArray<StructureBox> = [
  { min: [-18.5, 0, -15.5], max: [-17.5, 0.5, -14.5], color: FINALE_IRON, solid: true, model: 'machine-plinth' },
  { min: [-16, 0, -15.5], max: [-15, 0.5, -14.5], color: FINALE_IRON, solid: true, model: 'machine-plinth' },
  { min: [-13.5, 0, -15.5], max: [-12.5, 0.5, -14.5], color: FINALE_IRON, solid: true, model: 'machine-plinth' },
  { min: [-15.95, 0, -9.65], max: [-15.05, 0.55, -8.75], color: FINALE_IRON, solid: true, model: 'machine-plinth' },
  { min: [-13.4, 0, -9.6], max: [-12.8, 0.84, -8.8], color: FINALE_IRON, solid: true, model: 'machine-plinth' },
  { min: [-11.0, 0, -9.6], max: [-10.4, 0.84, -8.8], color: FINALE_IRON, solid: true, model: 'machine-plinth' }
];

export const F1_WORLD: PlacedWorld = {
  colliders: structureColliders(F1_BOXES),
  meshes: [
    ...structureMeshes(F1_BOXES),
    componentMesh(f1AnchorPose('anchor/f1-boiler-1'), BOILER_DEF.halfExtents, 0xc06a4a, 'cylinder-y', 'boiler-vessel'),
    componentMesh(f1AnchorPose('anchor/f1-boiler-2'), BOILER_2_DEF.halfExtents, 0xc06a4a, 'cylinder-y', 'boiler-vessel'),
    componentMesh(f1AnchorPose('anchor/f1-boiler-3'), BOILER_3_DEF.halfExtents, 0xc06a4a, 'cylinder-y', 'boiler-vessel'),
    componentMesh(f1AnchorPose('anchor/f1-manifold'), MANIFOLD_DEF.halfExtents, FINALE_IRON, 'box', 'valve-manifold'),
    componentMesh(f1AnchorPose('anchor/f1-turbine'), DRIVE_TURBINE_DEF.halfExtents, 0x8a97a6, 'cylinder-y', 'turbine'),
    componentMesh(f1AnchorPose('anchor/f1-lay'), DRIVEN_SHAFT_DEF.halfExtents, 0xb8c2cc, 'cylinder-z', 'drive-shaft'),
    componentMesh(f1AnchorPose('anchor/f1-wheel'), DRIVEN_SHAFT_DEF.halfExtents, 0xb8c2cc, 'cylinder-z', 'drive-shaft')
  ]
};

export const F1_INTERACTABLES: ReadonlyArray<Interactable> = interactablesOf(F1_CARRYABLES);
export const F1_INITIAL_ATTACHMENTS: ReadonlyArray<Attachment> = [];
