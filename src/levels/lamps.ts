/**
 * L4/level helper — glowing indicator lamps for each puzzle machine and a
 * matching bank along the front edge of the Great Regulator plinth.
 * Pure presentation: zero colliders, zero new lights (emissive meshes only).
 */

import type { LabWorldMesh } from '../ports/render-port.ts';

export interface LampSpot {
  readonly puzzleId: string;
  readonly x: number;
  readonly z: number;
}

const LIT_COLOR = 0x7dffa0;
const LIT_GLOW = 1.6;
const UNLIT_COLOR = 0x4a1c16;
const UNLIT_GLOW = 0.25;

export function lampMeshes(
  spots: ReadonlyArray<LampSpot>,
  isComplete: (puzzleId: string) => boolean
): ReadonlyArray<LabWorldMesh> {
  const out: LabWorldMesh[] = [];
  for (let i = 0; i < spots.length; i += 1) {
    const spot = spots[i]!;
    const complete = isComplete(spot.puzzleId);
    const color = complete ? LIT_COLOR : UNLIT_COLOR;
    const glow = complete ? LIT_GLOW : UNLIT_GLOW;

    // Machine lamp: 0.18 m cylinder centred at (x, 2.6, z).
    out.push({
      kind: 'cylinder-y',
      min: { x: spot.x - 0.09, y: 2.6 - 0.09, z: spot.z - 0.09 },
      max: { x: spot.x + 0.09, y: 2.6 + 0.09, z: spot.z + 0.09 },
      color,
      glow
    });

    // Regulator plinth lamp: 0.16 m cylinder centred at (-2.85 + i * 0.38, 1.08, 14.1).
    const rx = -2.85 + i * 0.38;
    out.push({
      kind: 'cylinder-y',
      min: { x: rx - 0.08, y: 1.08 - 0.08, z: 14.1 - 0.08 },
      max: { x: rx + 0.08, y: 1.08 + 0.08, z: 14.1 + 0.08 },
      color,
      glow
    });
  }
  return out;
}
