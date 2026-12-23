import { describe, expect, it } from 'vitest';

import {
  REGULATOR_CORE_STAGE_STATES,
  resolveRegulatorCoreState
} from '../../src/adapters/three-renderer.ts';

describe('regulator finale state', () => {
  it('returns stage 4 with the highest spin speed for column color 0xffe29a', () => {
    const state = resolveRegulatorCoreState([
      {
        kind: 'box',
        model: 'regulator-column',
        min: { x: -1.2, y: 1, z: 15 },
        max: { x: 1.2, y: 5, z: 16 },
        color: 0xffe29a
      }
    ]);
    expect(state.stage).toBe(4);
    expect(state.color).toBe(0xffe29a);
    expect(state.emissive).toBe(0xd9a520);
    expect(state.emissiveIntensity).toBeCloseTo(1.4, 5);
    expect(state.spinSpeed).toBeCloseTo(0.0014, 6);
    for (const [key, other] of Object.entries(REGULATOR_CORE_STAGE_STATES)) {
      if (Number(key) === 0xffe29a) continue;
      expect(state.spinSpeed).toBeGreaterThan(other.spinSpeed);
    }
  });
});
