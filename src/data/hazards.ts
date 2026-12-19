/**
 * CONTENT — industrial hazards (ARCH §3: steam jet + moving press).
 *
 * Placed in open side-bays of Branch B (Steam Works) and Branch C (Great Crucible)
 * so they telegraph clearly and never block any puzzle's main route.
 */

import type { HazardDefinition } from '../gameplay/hazard-system.ts';

export const SHIPPED_HAZARDS: ReadonlyArray<HazardDefinition> = [
  {
    id: 'hazard/steam-jet-b',
    kind: 'steam-jet',
    label: 'High-Pressure Steam Vent',
    min: { x: 5.5, y: 0, z: 21.6 },
    max: { x: 6.9, y: 2.2, z: 22.8 },
    pushDirection: { x: -1, y: 0, z: 0 },
    pushSpeed: 7.5,
    cycleSeconds: 4.5,
    warningSeconds: 1.1,
    activeSeconds: 1.4,
    phaseOffset: 0
  },
  {
    id: 'hazard/moving-press-c',
    kind: 'moving-press',
    label: 'Forging Drop Press',
    min: { x: 21.3, y: 0, z: 21.8 },
    max: { x: 22.7, y: 2.6, z: 23.2 },
    pushDirection: { x: -1, y: 0, z: 0 },
    pushSpeed: 7.0,
    cycleSeconds: 4.0,
    warningSeconds: 1.0,
    activeSeconds: 1.2,
    phaseOffset: 1.5
  }
];
