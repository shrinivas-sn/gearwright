import { describe, expect, it } from 'vitest';

import {
  PLAY_BOUNDS,
  isLost,
  lostPartIds,
  recallIds
} from '../../src/gameplay/recovery.ts';

describe('recovery — lost parts & recall', () => {
  it('flags positions outside PLAY_BOUNDS or non-finite as lost', () => {
    expect(isLost({ x: 0, y: 1, z: 0 })).toBe(false);
    expect(isLost({ x: 0, y: PLAY_BOUNDS.minY - 0.1, z: 0 })).toBe(true);
    expect(isLost({ x: PLAY_BOUNDS.maxX + 1, y: 1, z: 0 })).toBe(true);
    expect(isLost({ x: Number.NaN, y: 1, z: 0 })).toBe(true);
    expect(isLost({ x: 0, y: Number.POSITIVE_INFINITY, z: 0 })).toBe(true);
  });

  it('lostPartIds lists only lost parts that are neither held nor attached', () => {
    const parts = [
      { id: 'loose-ok', center: { x: 0, y: 1, z: 0 }, held: false, attached: false },
      { id: 'loose-lost', center: { x: 0, y: -2, z: 0 }, held: false, attached: false },
      { id: 'held-lost', center: { x: 0, y: -2, z: 0 }, held: true, attached: false },
      { id: 'attached-lost', center: { x: 0, y: -2, z: 0 }, held: false, attached: true }
    ];
    expect(lostPartIds(parts)).toEqual(['loose-lost']);
  });

  it('recallIds lists every part that is neither held nor attached', () => {
    const parts = [
      { id: 'loose-a', center: { x: 0, y: 1, z: 0 }, held: false, attached: false },
      { id: 'held-b', center: { x: 0, y: 1, z: 0 }, held: true, attached: false },
      { id: 'attached-c', center: { x: 0, y: 1, z: 0 }, held: false, attached: true },
      { id: 'loose-d', center: { x: 10, y: 1, z: 10 }, held: false, attached: false }
    ];
    expect(recallIds(parts)).toEqual(['loose-a', 'loose-d']);
  });
});
