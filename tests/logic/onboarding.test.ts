import { describe, expect, it } from 'vitest';

import { nextStep, promptFor } from '../../src/presentation/onboarding.ts';

describe('onboarding', () => {
  it('advances move → pickup → fit → done, and jumps to done if fittedCount > 0', () => {
    expect(nextStep('move', { movedMetres: 1.5, holding: false, fittedCount: 0 })).toBe('move');
    expect(nextStep('move', { movedMetres: 2.0, holding: false, fittedCount: 0 })).toBe('pickup');
    expect(nextStep('pickup', { movedMetres: 2.0, holding: true, fittedCount: 0 })).toBe('fit');
    expect(nextStep('fit', { movedMetres: 2.0, holding: false, fittedCount: 1 })).toBe('done');
    expect(nextStep('move', { movedMetres: 0, holding: false, fittedCount: 1 })).toBe('done');
  });

  it('uses the supplied binding key names in prompts', () => {
    const keys = { move: 'I J K L', grab: 'G' };
    expect(promptFor('move', keys)).toBe('Move with I J K L / Arrows · double-tap or Shift to run');
    expect(promptFor('pickup', keys)).toBe('Look at a loose part and press G to grab');
    expect(promptFor('fit', keys)).toBe('Carry to a faint shape · G fit · Q/F rotate · R drop');
    expect(promptFor('done', keys)).toBeNull();
  });
});
