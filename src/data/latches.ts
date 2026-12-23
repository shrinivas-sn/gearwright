/**
 * CONTENT — shot-released latches (Act 3).
 * Reuses `HitVolume` (`kind: 'target'`) so weapons release puzzle cages with
 * zero combat or new physics path.
 */

import type { HitVolume } from '../gameplay/weapon-system.ts';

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
