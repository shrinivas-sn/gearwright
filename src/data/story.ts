/**
 * L2 — short act-completion story messages shown once per branch completion during play.
 */

const BRANCH_STORY: Readonly<Record<string, string>> = {
  'branch-a': 'Gallery line restored. The thermal hall is open.',
  'branch-b': 'Steam line restored. The Crucible is open.',
  'branch-c': 'Crucible restored. Two more bays in the hall need you: the Regulator Works.',
  'branch-d': 'Works running. One machine left: the Regulator Drive, west of the gallery.'
};

export function storyFor(branchId: string): string | null {
  return Object.hasOwn(BRANCH_STORY, branchId) ? BRANCH_STORY[branchId]! : null;
}
