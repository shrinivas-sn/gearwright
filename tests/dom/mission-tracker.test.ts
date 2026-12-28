import { describe, expect, it } from 'vitest';

import { MissionTracker, type ActProgress } from '../../src/presentation/mission-tracker.ts';

describe('MissionTracker', () => {
  it('pools chip nodes and skips DOM replacement when progress is unchanged', () => {
    const root = document.createElement('div');
    const tracker = new MissionTracker(root);
    const acts: ActProgress[] = [
      { label: 'A1', done: 1, total: 4, active: true, unlocked: true },
      { label: 'A2', done: 0, total: 8, active: false, unlocked: false }
    ];

    tracker.update(1, 16, acts);
    const firstChips = [...root.querySelectorAll<HTMLSpanElement>('.gw-tracker-chip')];
    expect(firstChips).toHaveLength(2);
    expect(firstChips[0]?.textContent).toBe('A1 1/4');
    expect(firstChips[0]?.dataset.state).toBe('active');
    expect(firstChips[1]?.dataset.state).toBe('locked');

    // Identical update keeps exact same chip elements and skips text rewrites.
    tracker.update(1, 16, acts);
    const secondChips = [...root.querySelectorAll<HTMLSpanElement>('.gw-tracker-chip')];
    expect(secondChips[0]).toBe(firstChips[0]);
    expect(secondChips[1]).toBe(firstChips[1]);

    // Progress update reuses the same pooled chip elements instead of replaceChildren().
    tracker.update(4, 16, [
      { label: 'A1', done: 4, total: 4, active: false, unlocked: true },
      { label: 'A2', done: 0, total: 8, active: true, unlocked: true }
    ]);
    const thirdChips = [...root.querySelectorAll<HTMLSpanElement>('.gw-tracker-chip')];
    expect(thirdChips[0]).toBe(firstChips[0]);
    expect(thirdChips[1]).toBe(firstChips[1]);
    expect(thirdChips[0]?.dataset.state).toBe('done');
    expect(thirdChips[1]?.dataset.state).toBe('active');
    expect(root.querySelector('.gw-tracker-summary')?.textContent).toBe('4 / 16 machines restored');

    tracker.dispose();
  });
});
