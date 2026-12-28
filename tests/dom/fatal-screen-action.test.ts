import { describe, expect, it, vi } from 'vitest';

import { showFatalScreen } from '../../src/presentation/fatal-screen.ts';

describe('showFatalScreen action button', () => {
  it('renders a button that invokes run when an action is provided', () => {
    const root = document.createElement('div');
    const run = vi.fn();
    showFatalScreen(root, 'The graphics stopped', 'Your progress was saved. Reload to continue.', {
      label: 'Reload',
      run
    });

    const buttons = root.querySelectorAll('button');
    expect(buttons.length).toBe(1);
    expect(buttons[0]!.textContent).toBe('Reload');
    const panel = root.querySelector('.gw-debug-panel') as HTMLElement;
    expect(panel.style.pointerEvents).toBe('auto');
    buttons[0]!.click();
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('renders no button when no action is provided', () => {
    const root = document.createElement('div');
    showFatalScreen(root, 'Fatal', 'Detail');
    expect(root.querySelectorAll('button').length).toBe(0);
  });
});
