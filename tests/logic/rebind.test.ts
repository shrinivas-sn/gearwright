import { describe, expect, it } from 'vitest';

import { DEFAULT_BINDINGS } from '../../src/gameplay/input-system.ts';
import { rebind } from '../../src/gameplay/rebind.ts';

describe('rebind', () => {
  it('swaps keys when another action in a shared group already uses the code', () => {
    const next = rebind(DEFAULT_BINDINGS, 'forward', 'KeyE');
    expect(next.forward).toBe('KeyE');
    expect(next.primary).toBe('KeyW');
  });

  it('leaves unrelated shared keys across exclusive groups alone (reload and secondary both R)', () => {
    expect(DEFAULT_BINDINGS.reload).toBe('KeyR');
    expect(DEFAULT_BINDINGS.secondary).toBe('KeyR');
    const next = rebind(DEFAULT_BINDINGS, 'reload', 'KeyT');
    expect(next.reload).toBe('KeyT');
    expect(next.secondary).toBe('KeyR');
  });

  it('refuses Escape, KeyP, and Digit1-Digit5 without changing bindings', () => {
    for (const bad of ['Escape', 'KeyP', 'Digit1', 'Digit2', 'Digit3', 'Digit4', 'Digit5']) {
      expect(rebind(DEFAULT_BINDINGS, 'forward', bad)).toBe(DEFAULT_BINDINGS);
    }
  });
});
