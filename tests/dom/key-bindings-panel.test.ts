import { describe, expect, it, vi } from 'vitest';

import { buildKeyBindingsPanel } from '../../src/presentation/key-bindings-panel.ts';

describe('buildKeyBindingsPanel', () => {
  it('renders a row per action, captures next keydown, refuses forbidden keys, and resets', () => {
    const onChange = vi.fn();
    const initial = {
      forward: 'KeyW',
      back: 'KeyS',
      left: 'KeyA',
      right: 'KeyD',
      run: 'ShiftLeft',
      primary: 'KeyE',
      secondary: 'KeyR',
      rotateLeft: 'KeyQ',
      rotateRight: 'KeyF',
      hint: 'KeyH',
      jump: 'Space',
      crouch: 'KeyC',
      reload: 'KeyR',
      weaponNext: 'KeyQ',
      fireMode: 'KeyB'
    };
    const panel = buildKeyBindingsPanel(document, initial, onChange);

    const rows = panel.querySelectorAll('.gw-keybind-row');
    expect(rows.length).toBe(15);

    const forwardBtn = rows[0]!.querySelector('button')!;
    forwardBtn.click();
    expect(forwardBtn.textContent).toBe('Press a key...');

    // Forbidden key does nothing
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyP', bubbles: true }));
    expect(onChange).toHaveBeenCalledTimes(0);

    // Valid key emits action + code
    forwardBtn.click();
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'ArrowUp', bubbles: true }));
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith({ action: 'forward', code: 'ArrowUp' });

    // Reset button
    const resetBtn = panel.querySelector<HTMLButtonElement>('.gw-keybind-reset')!;
    resetBtn.click();
    expect(onChange).toHaveBeenCalledTimes(2);
    expect(onChange).toHaveBeenLastCalledWith({ reset: true });
  });
});
