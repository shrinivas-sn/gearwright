/**
 * L2 gameplay helper — returns which closed latches were struck by this step's
 * weapon impacts, deduplicated so multi-pellet hits release a latch once.
 */

import type { LatchDefinition } from '../data/latches.ts';
import type { WeaponImpact } from './weapon-system.ts';

export function latchesHit(
  impacts: ReadonlyArray<WeaponImpact>,
  latches: ReadonlyArray<LatchDefinition>,
  isOpen: (id: string) => boolean
): ReadonlyArray<string> {
  if (impacts.length === 0 || latches.length === 0) return [];
  const validIds = new Set(latches.map((entry) => entry.id));
  const released = new Set<string>();
  for (const impact of impacts) {
    if (impact.hitKind !== 'target' || impact.hitId === null) continue;
    if (!validIds.has(impact.hitId) || isOpen(impact.hitId)) continue;
    released.add(impact.hitId);
  }
  return [...released];
}
