import { describe, expect, it } from 'vitest';

import {
  CheckpointSystem,
  FALLBACK_CHECKPOINT_ID
} from '../../src/game-state/checkpoint-system.ts';

describe('CheckpointSystem — fallback & restore authority', () => {
  it('restores the authoritative anchorId for a defined checkpoint id', () => {
    const checkpoints = new CheckpointSystem([
      { id: FALLBACK_CHECKPOINT_ID, anchorId: 'spawn/lab' },
      { id: 'CP-01', anchorId: 'anchor/branch-a' }
    ]);

    checkpoints.restore({ id: 'CP-01', anchorId: 'anchor/stale-or-corrupt' });

    expect(checkpoints.snapshot).toEqual({ id: 'CP-01', anchorId: 'anchor/branch-a' });
  });

  it('falls back to the configured fallback instead of keeping the previous checkpoint on unknown id', () => {
    const checkpoints = new CheckpointSystem(
      [
        { id: 'CP-01', anchorId: 'anchor/branch-a' },
        { id: FALLBACK_CHECKPOINT_ID, anchorId: 'anchor/hub-start' }
      ]
    );

    expect(checkpoints.snapshot).toEqual({ id: FALLBACK_CHECKPOINT_ID, anchorId: 'anchor/hub-start' });
    expect(checkpoints.mark('CP-01')).toBe(true);
    expect(checkpoints.currentId).toBe('CP-01');

    checkpoints.restore({ id: 'CP-99', anchorId: 'anchor/removed' });
    expect(checkpoints.snapshot).toEqual({ id: FALLBACK_CHECKPOINT_ID, anchorId: 'anchor/hub-start' });
  });

  it('honours an explicit custom fallback across initial state, unknown restore, and resetAll', () => {
    const checkpoints = new CheckpointSystem(
      [{ id: 'CP-01', anchorId: 'anchor/branch-a' }],
      { id: 'CP-CUSTOM', anchorId: 'anchor/custom' }
    );

    expect(checkpoints.snapshot).toEqual({ id: 'CP-CUSTOM', anchorId: 'anchor/custom' });

    checkpoints.mark('CP-01');
    checkpoints.restore({ id: 'CP-MISSING', anchorId: 'anchor/missing' });
    expect(checkpoints.snapshot).toEqual({ id: 'CP-CUSTOM', anchorId: 'anchor/custom' });

    checkpoints.mark('CP-01');
    checkpoints.resetAll();
    expect(checkpoints.snapshot).toEqual({ id: 'CP-CUSTOM', anchorId: 'anchor/custom' });
  });
});
