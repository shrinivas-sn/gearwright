import { describe, expect, it, vi } from 'vitest';

import { EndingScreen, formatPlayTime } from '../../src/presentation/ending-screen.ts';

describe('formatPlayTime', () => {
  it('formats hours and minutes, omitting hours when under an hour', () => {
    expect(formatPlayTime(3900)).toBe('1 h 5 min');
    expect(formatPlayTime(2520)).toBe('42 min');
    expect(formatPlayTime(0)).toBe('0 min');
    expect(formatPlayTime(-10)).toBe('0 min');
  });
});

describe('EndingScreen', () => {
  it('renders stats with hint count, credit line, and requires two clicks for New game', () => {
    const root = document.createElement('div');
    const screen = new EndingScreen(root);
    const onNewGame = vi.fn();
    const onContinue = vi.fn();
    screen.onNewGame(onNewGame);
    screen.onContinue(onContinue);

    screen.show({ playtimeSec: 3900, hintsAsked: 7, machinesRestored: 16 });
    expect(screen.visible).toBe(true);
    expect(root.textContent).toContain('The Great Regulator turns again');
    expect(root.textContent).toContain('1 h 5 min');
    expect(root.textContent).toContain('Hints asked: 7');
    expect(root.textContent).toContain('Machines restored: 16');
    expect(root.textContent).toContain('CREDITS.md');

    const newBtn = root.querySelector<HTMLButtonElement>('.gw-ending-new');
    expect(newBtn).not.toBeNull();
    newBtn!.click();
    expect(onNewGame).toHaveBeenCalledTimes(0);
    expect(newBtn!.textContent).toBe('Click again to erase progress');
    newBtn!.click();
    expect(onNewGame).toHaveBeenCalledTimes(1);

    const contBtn = root.querySelector<HTMLButtonElement>('.gw-ending-continue');
    contBtn!.click();
    expect(onContinue).toHaveBeenCalledTimes(1);

    screen.hide();
    expect(screen.visible).toBe(false);
    screen.dispose();
  });
});
