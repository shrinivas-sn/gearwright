import { describe, expect, it } from 'vitest';

import { RangeSystem } from '../../src/gameplay/range-system.ts';
import type { RangeTargetDefinition } from '../../src/data/targets.ts';
import type { WeaponImpact } from '../../src/gameplay/weapon-system.ts';

const TEST_TARGETS: ReadonlyArray<RangeTargetDefinition> = [
  {
    id: 'target/west',
    label: 'Range Target 1',
    baseCenter: { x: 5.5, y: 0, z: 1.8 },
    hitVolume: {
      id: 'target/west',
      kind: 'target',
      min: { x: 5.15, y: 0.85, z: 1.64 },
      max: { x: 5.85, y: 1.6, z: 1.96 }
    }
  },
  {
    id: 'target/east',
    label: 'Range Target 2',
    baseCenter: { x: 8.9, y: 0, z: 1.8 },
    hitVolume: {
      id: 'target/east',
      kind: 'target',
      min: { x: 8.55, y: 0.85, z: 1.64 },
      max: { x: 9.25, y: 1.6, z: 1.96 }
    }
  }
];

function makeImpact(hitKind: WeaponImpact['hitKind'], hitId: string | null): WeaponImpact {
  return {
    weaponId: 'weapon/ar-1',
    weaponClass: 'ar',
    origin: { x: 5.5, y: 1.2, z: 5.8 },
    point: { x: 5.5, y: 1.2, z: 1.8 },
    normal: { x: 0, y: 0, z: 1 },
    distance: 4.0,
    hitKind,
    hitId
  };
}

describe('RangeSystem — shooting range hit tracking & flash decay', () => {
  it('ignores non-target impacts and keeps initial state at zero', () => {
    const range = new RangeSystem(TEST_TARGETS);
    const result = range.step(0.016, [makeImpact('world', null), makeImpact('part', 'part/gear-1')]);

    expect(result.hits).toHaveLength(0);
    expect(result.totalHits).toBe(0);
    expect(result.states.map((s) => s.hitFlash)).toEqual([0, 0]);
    expect(result.states.map((s) => s.hitCount)).toEqual([0, 0]);
  });

  it('records target hits, increments per-target and total counts, and decays flash', () => {
    const range = new RangeSystem(TEST_TARGETS);

    const hitStep = range.step(0.016, [makeImpact('target', 'target/west')]);
    expect(hitStep.totalHits).toBe(1);
    expect(hitStep.hits).toHaveLength(1);
    expect(hitStep.hits[0]).toMatchObject({
      targetId: 'target/west',
      label: 'Range Target 1',
      hitCount: 1,
      totalHits: 1
    });
    expect(hitStep.states[0]?.hitFlash).toBe(1);
    expect(hitStep.states[1]?.hitFlash).toBe(0);

    // Flash decays smoothly over time and hits accumulate per target
    const decayStep = range.step(0.25, [makeImpact('target', 'target/east')]);
    expect(decayStep.totalHits).toBe(2);
    expect(decayStep.states[0]?.hitFlash).toBeLessThan(1);
    expect(decayStep.states[0]?.hitFlash).toBeGreaterThan(0);
    expect(decayStep.states[0]?.hitCount).toBe(1);
    expect(decayStep.states[1]?.hitFlash).toBe(1);
    expect(decayStep.states[1]?.hitCount).toBe(1);

    // Full decay clamps at 0
    const settled = range.step(1.0, []);
    expect(settled.states[0]?.hitFlash).toBe(0);
    expect(settled.states[1]?.hitFlash).toBe(0);
  });

  it('resets all counts and flashes cleanly', () => {
    const range = new RangeSystem(TEST_TARGETS);
    range.step(0.016, [makeImpact('target', 'target/west')]);
    range.reset();

    const afterReset = range.step(0.016, []);
    expect(afterReset.totalHits).toBe(0);
    expect(afterReset.states.map((s) => s.hitCount)).toEqual([0, 0]);
    expect(afterReset.states.map((s) => s.hitFlash)).toEqual([0, 0]);
  });

  it('ignores target impacts with unknown or null hitId', () => {
    const range = new RangeSystem(TEST_TARGETS);
    const result = range.step(0.016, [
      makeImpact('target', null),
      makeImpact('target', 'target/does-not-exist')
    ]);

    expect(result.hits).toHaveLength(0);
    expect(result.totalHits).toBe(0);
    expect(result.states.map((s) => s.hitCount)).toEqual([0, 0]);
    expect(result.states.map((s) => s.hitFlash)).toEqual([0, 0]);
  });

  it('does not corrupt or decay hitFlash when dt is zero, negative, NaN, or Infinity', () => {
    const range = new RangeSystem(TEST_TARGETS);
    range.step(0.016, [makeImpact('target', 'target/west')]);

    for (const badDt of [0, -0.5, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      const res = range.step(badDt, []);
      expect(res.states[0]?.hitFlash).toBe(1);
      expect(res.states[0]?.hitCount).toBe(1);
      expect(res.totalHits).toBe(1);
    }

    // Valid dt still decays normally afterwards.
    const decayed = range.step(0.125, []);
    expect(decayed.states[0]?.hitFlash).toBeCloseTo(1 - 0.125 * 3.2, 5);
  });

  it('deduplicates duplicate target ids keeping the first definition', () => {
    const duplicateTargets: ReadonlyArray<RangeTargetDefinition> = [
      TEST_TARGETS[0]!,
      {
        ...TEST_TARGETS[0]!,
        label: 'Shadowed Duplicate Target'
      },
      TEST_TARGETS[1]!
    ];

    const range = new RangeSystem(duplicateTargets);
    const hitStep = range.step(0.016, [makeImpact('target', 'target/west')]);

    expect(hitStep.states).toHaveLength(2);
    expect(hitStep.states.map((s) => s.id)).toEqual(['target/west', 'target/east']);
    expect(hitStep.states[0]).toMatchObject({
      id: 'target/west',
      label: 'Range Target 1',
      hitCount: 1,
      hitFlash: 1
    });
    expect(hitStep.hits[0]).toMatchObject({
      targetId: 'target/west',
      label: 'Range Target 1',
      hitCount: 1,
      totalHits: 1
    });
  });
});
