/** L4 — shared focus-to-puzzle resolution so HUD, hints, scanner, and engagement agree. */

export interface FocusIdentity {
  readonly id: string;
  readonly kind?: string | undefined;
  readonly socketId?: string | null | undefined;
}

/**
 * Resolve a focused interactable to its owning puzzle. Sockets check `socketId` (falling
 * back to `id` when absent or empty) before `componentId`; non-sockets check `componentId`
 * first and still fall back to `socketId` so aliased socket targets match everywhere.
 */
export function resolveFocusedPuzzle<TPuzzle>(
  focus: FocusIdentity | null,
  puzzleOfComponent: (componentId: string) => TPuzzle | null,
  puzzleOfSocket: (socketId: string) => TPuzzle | null
): TPuzzle | null {
  if (focus === null) return null;
  const socketId =
    typeof focus.socketId === 'string' && focus.socketId.length > 0 ? focus.socketId : focus.id;
  if (focus.kind === 'socket') {
    return puzzleOfSocket(socketId) ?? puzzleOfComponent(focus.id);
  }
  return puzzleOfComponent(focus.id) ?? puzzleOfSocket(socketId);
}
