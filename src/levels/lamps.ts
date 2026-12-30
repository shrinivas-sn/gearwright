/**
 * L4/level helper — glowing indicator lamps for each puzzle machine and a
 * matching bank along the front edge of the Great Regulator plinth.
 * Pure presentation: zero colliders, zero new lights (emissive meshes +
 * grounded mounting stanchions only).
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

const POST_COLOR = 0x383f47;
const COLLAR_COLOR = 0x2f3439;

const POST_RADIUS = 0.03;
const POST_TOP_Y = 1.9;
const COLLAR_RADIUS = 0.11;
const COLLAR_TOP_Y = 1.96;
const LAMP_RADIUS = 0.09;
const LAMP_HEIGHT = 0.18;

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

    // Grounded stanchion post (y = 0..1.90) so the indicator never floats in midair.
    out.push({
      kind: 'cylinder-y',
      min: { x: spot.x - POST_RADIUS, y: 0, z: spot.z - POST_RADIUS },
      max: { x: spot.x + POST_RADIUS, y: POST_TOP_Y, z: spot.z + POST_RADIUS },
      color: POST_COLOR,
      glow: 0
    });

    // Mounting collar directly beneath the lens (y = 1.90..1.96).
    out.push({
      kind: 'cylinder-y',
      min: { x: spot.x - COLLAR_RADIUS, y: POST_TOP_Y, z: spot.z - COLLAR_RADIUS },
      max: { x: spot.x + COLLAR_RADIUS, y: COLLAR_TOP_Y, z: spot.z + COLLAR_RADIUS },
      color: COLLAR_COLOR,
      glow: 0
    });

    // Machine lamp lens: 0.18 m cylinder seated on collar at (x, 2.05, z),
    // cleanly below the third-person camera lens ray at close range.
    out.push({
      kind: 'cylinder-y',
      min: { x: spot.x - LAMP_RADIUS, y: COLLAR_TOP_Y, z: spot.z - LAMP_RADIUS },
      max: { x: spot.x + LAMP_RADIUS, y: COLLAR_TOP_Y + LAMP_HEIGHT, z: spot.z + LAMP_RADIUS },
      color,
      glow
    });

    // Regulator plinth lamp: 0.16 m cylinder seated flush on plinth top (y = 1.0) at (-2.85 + i * 0.38, 1.08, 14.1).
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
