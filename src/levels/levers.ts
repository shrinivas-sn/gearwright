/**
 * LEVEL helper — pullable levers that toggle `SwitchBoard` gate ids.
 * Fixed props beside machines: no new input key, no new physics path.
 */

import type { Interactable } from '../gameplay/interaction-system.ts';
import type { StaticCollider } from '../ports/physics-port.ts';
import type { LabWorldMesh } from '../ports/render-port.ts';

export interface LeverSpec {
  readonly id: string;
  readonly title: string;
  readonly x: number;
  readonly z: number;
}

const LEVER_ON_COLOR = 0xc06a4a;
const LEVER_OFF_COLOR = 0x2f3439;

export function leverInteractables(levers: ReadonlyArray<LeverSpec>): Interactable[] {
  return levers.map((lever) => ({
    id: lever.id,
    kind: 'prop',
    verb: 'Pull',
    enabled: true,
    contexts: ['Exploration'],
    min: { x: lever.x - 0.25, y: 1.05, z: lever.z - 0.2 },
    max: { x: lever.x + 0.25, y: 1.45, z: lever.z + 0.2 }
  }));
}

export function leverMeshes(
  levers: ReadonlyArray<LeverSpec>,
  isOn: (id: string) => boolean
): LabWorldMesh[] {
  return levers.map((lever) => ({
    kind: 'box',
    model: 'staged-prop',
    min: { x: lever.x - 0.25, y: 1.05, z: lever.z - 0.2 },
    max: { x: lever.x + 0.25, y: 1.45, z: lever.z + 0.2 },
    color: isOn(lever.id) ? LEVER_ON_COLOR : LEVER_OFF_COLOR
  }));
}

export function leverColliders(levers: ReadonlyArray<LeverSpec>): StaticCollider[] {
  return levers.map((lever) => ({
    min: { x: lever.x - 0.1, y: 0, z: lever.z - 0.1 },
    max: { x: lever.x + 0.1, y: 1.05, z: lever.z + 0.1 }
  }));
}
