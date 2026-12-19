import { describe, expect, it, vi } from 'vitest';

import { resolveFocusedPuzzle } from '../../src/presentation/focus-puzzle.ts';

describe('resolveFocusedPuzzle', () => {
  it('returns null when nothing is focused', () => {
    const byComponent = vi.fn(() => 'P1');
    const bySocket = vi.fn(() => 'P2');

    expect(resolveFocusedPuzzle(null, byComponent, bySocket)).toBeNull();
    expect(byComponent).not.toHaveBeenCalled();
    expect(bySocket).not.toHaveBeenCalled();
  });

  it('resolves a loose component by component id before falling back to socket id', () => {
    const byComponent = vi.fn((id: string) => (id === 'gear-a' ? 'P1' : null));
    const bySocket = vi.fn(() => 'WRONG');

    expect(
      resolveFocusedPuzzle({ id: 'gear-a', kind: 'loose', socketId: null }, byComponent, bySocket)
    ).toBe('P1');
    expect(byComponent).toHaveBeenCalledWith('gear-a');
    expect(bySocket).not.toHaveBeenCalled();
  });

  it('resolves a socket interactable via socketId before component id', () => {
    const byComponent = vi.fn((id: string) => (id === 'dock-alias' ? 'WRONG_COMP' : null));
    const bySocket = vi.fn((id: string) => (id === 'socket-mesh' ? 'P1' : null));

    expect(
      resolveFocusedPuzzle(
        { id: 'dock-alias', kind: 'socket', socketId: 'socket-mesh' },
        byComponent,
        bySocket
      )
    ).toBe('P1');
    expect(bySocket).toHaveBeenCalledWith('socket-mesh');
    expect(byComponent).not.toHaveBeenCalled();
  });

  it('falls back to focus.id when socketId is empty or omitted', () => {
    const byComponent = vi.fn(() => null);
    const bySocket = vi.fn((id: string) => (id === 'socket-p1-mesh' ? 'P1' : null));

    expect(
      resolveFocusedPuzzle({ id: 'socket-p1-mesh', kind: 'socket', socketId: '' }, byComponent, bySocket)
    ).toBe('P1');
    expect(
      resolveFocusedPuzzle({ id: 'socket-p1-mesh' }, byComponent, bySocket)
    ).toBe('P1');
    expect(bySocket).toHaveBeenNthCalledWith(1, 'socket-p1-mesh');
    expect(bySocket).toHaveBeenNthCalledWith(2, 'socket-p1-mesh');
  });

  it('falls back to socketId lookup even when kind is not socket', () => {
    const byComponent = vi.fn(() => null);
    const bySocket = vi.fn((id: string) => (id === 'socket-b1' ? 'B1' : null));

    expect(
      resolveFocusedPuzzle({ id: 'alias-b1', kind: 'prop', socketId: 'socket-b1' }, byComponent, bySocket)
    ).toBe('B1');
    expect(byComponent).toHaveBeenCalledWith('alias-b1');
    expect(bySocket).toHaveBeenCalledWith('socket-b1');
  });
});
