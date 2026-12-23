import { describe, expect, it } from 'vitest';

import { SHIPPED_LATCHES, latchInteractables } from '../../src/data/latches.ts';

describe('latchInteractables', () => {
  it('lists only closed latches as prop interactables with verb Release', () => {
    const open = latchInteractables(SHIPPED_LATCHES, () => false);
    expect(open).toHaveLength(1);
    expect(open[0]!.id).toBe(SHIPPED_LATCHES[0]!.id);
    expect(open[0]!.kind).toBe('prop');
    expect(open[0]!.verb).toBe('Release');
    expect(open[0]!.min.y).toBeLessThanOrEqual(1.2);

    const released = latchInteractables(SHIPPED_LATCHES, () => true);
    expect(released).toHaveLength(0);
  });
});
