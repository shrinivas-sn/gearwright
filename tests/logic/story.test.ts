import { describe, expect, it } from 'vitest';

import { storyFor } from '../../src/data/story.ts';

describe('storyFor', () => {
  it('returns the exact line for branches A–D and null for branch-e', () => {
    expect(storyFor('branch-a')).toBe('Gallery line restored. The thermal hall is open.');
    expect(storyFor('branch-b')).toBe('Steam line restored. The Crucible is open.');
    expect(storyFor('branch-c')).toBe('Crucible restored. Two more bays in the hall need you: the Regulator Works.');
    expect(storyFor('branch-d')).toBe('Works running. One machine left: the Regulator Drive, west of the gallery.');
    expect(storyFor('branch-e')).toBeNull();
    expect(storyFor('unknown')).toBeNull();
  });
});
