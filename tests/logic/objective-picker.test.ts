import { describe, expect, it } from 'vitest';

import { pickObjective } from '../../src/presentation/objective-picker.ts';

describe('pickObjective', () => {
  it('prefers the focused puzzle over closer in-progress candidates', () => {
    const candidates = [
      { puzzle: 'P1', state: 'InProgress', x: 0, z: 0 },
      { puzzle: 'P2', state: 'InProgress', x: 20, z: 0 }
    ];
    expect(pickObjective('P2', { x: 0, z: 0 }, candidates)).toBe('P2');
  });

  it('picks the nearest InProgress puzzle by squared horizontal distance', () => {
    const candidates = [
      { puzzle: 'P1', state: 'InProgress', x: 10, z: 0 },
      { puzzle: 'P2', state: 'InProgress', x: 3, z: 4 },
      { puzzle: 'P3', state: 'InProgress', x: -8, z: 0 }
    ];
    expect(pickObjective(null, { x: 0, z: 0 }, candidates)).toBe('P2');
  });

  it('skips Complete and Locked candidates', () => {
    const candidates = [
      { puzzle: 'P1', state: 'Complete', x: 0, z: 0 },
      { puzzle: 'P2', state: 'Locked', x: 1, z: 0 },
      { puzzle: 'P3', state: 'InProgress', x: 15, z: 0 }
    ];
    expect(pickObjective(null, { x: 0, z: 0 }, candidates)).toBe('P3');
  });

  it('keeps the earlier entry on an exact distance tie', () => {
    const candidates = [
      { puzzle: 'A', state: 'InProgress', x: -5, z: 0 },
      { puzzle: 'B', state: 'InProgress', x: 5, z: 0 }
    ];
    expect(pickObjective(null, { x: 0, z: 0 }, candidates)).toBe('A');
  });

  it('returns null when no candidate is InProgress or list is empty', () => {
    expect(pickObjective(null, { x: 0, z: 0 }, [])).toBeNull();
    expect(
      pickObjective(null, { x: 0, z: 0 }, [{ puzzle: 'P1', state: 'Complete', x: 0, z: 0 }])
    ).toBeNull();
  });
});
