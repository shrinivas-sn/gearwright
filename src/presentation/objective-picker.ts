/**
 * L4 presentation helper — picks which puzzle the HUD objective names.
 * Pure, engine-free: a focused puzzle always wins; otherwise the nearest
 * `InProgress` puzzle by squared horizontal distance wins (ties keep the
 * earlier entry).
 */

export interface ObjectiveCandidate<T> {
  readonly puzzle: T;
  readonly state: string;
  readonly x: number;
  readonly z: number;
}

export function pickObjective<T>(
  focused: T | null,
  player: { readonly x: number; readonly z: number },
  candidates: ReadonlyArray<ObjectiveCandidate<T>>
): T | null {
  if (focused !== null) return focused;
  let best: T | null = null;
  let bestDistSq = Number.POSITIVE_INFINITY;
  for (const candidate of candidates) {
    if (candidate.state !== 'InProgress') continue;
    const dx = candidate.x - player.x;
    const dz = candidate.z - player.z;
    const distSq = dx * dx + dz * dz;
    if (distSq < bestDistSq) {
      bestDistSq = distSq;
      best = candidate.puzzle;
    }
  }
  return best;
}
