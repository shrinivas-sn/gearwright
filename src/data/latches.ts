/**
 * CONTENT — shot-released latches (Act 3).
 * Reuses `HitVolume` (`kind: 'target'`) so weapons release puzzle cages with
 * zero combat or new physics path.
 */

import type { HitVolume } from '../gameplay/weapon-system.ts';
import type { Interactable } from '../gameplay/interaction-system.ts';

export interface LatchDefinition {
  readonly id: string;
  readonly hitVolume: HitVolume;
}

export const LATCH_W3 = 'latch/w3-cage';

export const SHIPPED_LATCHES: ReadonlyArray<LatchDefinition> = [
  {
    id: LATCH_W3,
    hitVolume: {
      id: LATCH_W3,
      kind: 'target',
      min: { x: 16.25, y: 1.95, z: -4.75 },
      max: { x: 16.75, y: 2.45, z: -4.45 }
    }
  }
];

export function latchInteractables(
  latches: ReadonlyArray<LatchDefinition>,
  isOpen: (latchId: string) => boolean
): ReadonlyArray<Interactable> {
  return latches
    .filter((latch) => !isOpen(latch.id))
    .map((latch) => ({
      id: latch.id,
      kind: 'prop' as const,
      label: 'Cage latch',
      verb: 'Release',
      enabled: true,
      contexts: ['Exploration'] as const,
      min: {
        x: latch.hitVolume.min.x,
        y: Math.min(latch.hitVolume.min.y, 1.2),
        z: latch.hitVolume.min.z
      },
      max: { ...latch.hitVolume.max }
    }));
}
