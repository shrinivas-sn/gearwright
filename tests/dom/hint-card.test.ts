import { describe, expect, it } from 'vitest';

import { HintCard } from '../../src/presentation/hint-card.ts';

describe('HintCard', () => {
  it('displays act, tier, puzzle title, goal, hint body, and closes cleanly', () => {
    const root = document.createElement('div');
    const card = new HintCard(root);
    expect(card.visible).toBe(false);

    card.show(
      {
        actLabel: 'Act 1 · Pressure Gallery',
        puzzleTitle: 'First Mesh',
        tier: 2,
        maxTier: 3,
        goalText: 'Bridge the two shafts with a gear.',
        hintText: 'Grab the brass gear on the west rack.',
        hintKey: 'H',
        grabKey: 'E'
      },
      0
    );
    expect(card.visible).toBe(true);
    expect(root.querySelector('.gw-hint-card-tier')?.textContent).toBe('HINT 2 / 3');
    expect(root.querySelector('.gw-hint-card-title')?.textContent).toBe('First Mesh');
    expect(root.querySelector('.gw-hint-card-body')?.textContent).toContain('brass gear');

    (root.querySelector('.gw-hint-card-close') as HTMLButtonElement).click();
    expect(card.visible).toBe(false);
    card.dispose();
  });

  it('hides the goal line when hintText duplicates goalText so copy never repeats twice', () => {
    const root = document.createElement('div');
    const card = new HintCard(root);
    card.show(
      {
        actLabel: 'Act 1 · Pressure Gallery',
        puzzleTitle: 'First Mesh',
        tier: 1,
        maxTier: 3,
        goalText: 'Restore First Mesh to bring the line online.',
        hintText: 'Restore First Mesh to bring the line online.',
        hintKey: 'H',
        grabKey: 'E'
      },
      0
    );
    const goal = root.querySelector('.gw-hint-card-goal');
    const body = root.querySelector('.gw-hint-card-body');
    expect(goal?.classList.contains('gw-hint-card-goal--hidden')).toBe(true);
    expect(goal?.textContent).toBe('');
    expect(body?.textContent).toBe('Restore First Mesh to bring the line online.');

    // Distinct copy restores the goal line cleanly.
    card.show(
      {
        actLabel: 'Act 1 · Pressure Gallery',
        puzzleTitle: 'First Mesh',
        tier: 2,
        maxTier: 3,
        goalText: 'Bridge the two shafts with a gear.',
        hintText: 'Grab the brass gear on the west rack.',
        hintKey: 'H',
        grabKey: 'E'
      },
      0
    );
    expect(goal?.classList.contains('gw-hint-card-goal--hidden')).toBe(false);
    expect(goal?.textContent).toBe('Bridge the two shafts with a gear.');
    card.dispose();
  });
});
