import { describe, expect, it } from 'vitest';

import { LATCH_W3, SHIPPED_LATCHES } from '../../src/data/latches.ts';
import { latchesHit } from '../../src/gameplay/latch.ts';
import type { WeaponImpact } from '../../src/gameplay/weapon-system.ts';

function impact(hitId: string | null, hitKind: WeaponImpact['hitKind']): WeaponImpact {
  return {
    weaponId: 'weapon/ar-vanguard',
    weaponClass: 'ar',
    origin: { x: 0, y: 1, z: 0 },
    point: { x: 16.5, y: 2.2, z: -4.6 },
    normal: { x: 0, y: 0, z: 1 },
    hitId,
    hitKind,
    distance: 5
  };
}

describe('latchesHit', () => {
  it('returns a closed latch id once even when struck by multiple pellets', () => {
    const hits = latchesHit(
      [impact(LATCH_W3, 'target'), impact(LATCH_W3, 'target')],
      SHIPPED_LATCHES,
      () => false
    );
    expect(hits).toEqual([LATCH_W3]);
  });

  it('ignores already-open latches and world/part impacts', () => {
    expect(latchesHit([impact(LATCH_W3, 'target')], SHIPPED_LATCHES, () => true)).toEqual([]);
    expect(latchesHit([impact(null, 'world'), impact('gear-a', 'part')], SHIPPED_LATCHES, () => false)).toEqual([]);
  });
});
