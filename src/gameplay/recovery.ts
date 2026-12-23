/**
 * L2 gameplay helper — ensures loose carryable parts can never be lost outside
 * the playable rooms or permanently misplaced.
 */

import type { Vec3 } from '../core/vec3.ts';

export const PLAY_BOUNDS = {
  minX: -20.5,
  maxX: 24.5,
  minY: -0.5,
  maxY: 8,
  minZ: -20.5,
  maxZ: 33.5
} as const;

export interface RecoveryCandidate {
  readonly id: string;
  readonly center: Vec3;
  readonly held: boolean;
  readonly attached: boolean;
}

export function isLost(center: Vec3): boolean {
  if (!Number.isFinite(center.x) || !Number.isFinite(center.y) || !Number.isFinite(center.z)) {
    return true;
  }
  return (
    center.x < PLAY_BOUNDS.minX ||
    center.x > PLAY_BOUNDS.maxX ||
    center.y < PLAY_BOUNDS.minY ||
    center.y > PLAY_BOUNDS.maxY ||
    center.z < PLAY_BOUNDS.minZ ||
    center.z > PLAY_BOUNDS.maxZ
  );
}

export function lostPartIds(parts: ReadonlyArray<RecoveryCandidate>): ReadonlyArray<string> {
  return parts
    .filter((part) => !part.held && !part.attached && isLost(part.center))
    .map((part) => part.id);
}

export function recallIds(parts: ReadonlyArray<RecoveryCandidate>): ReadonlyArray<string> {
  return parts
    .filter((part) => !part.held && !part.attached)
    .map((part) => part.id);
}
