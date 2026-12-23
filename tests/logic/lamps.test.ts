import { describe, expect, it } from 'vitest';

import { lampMeshes } from '../../src/levels/lamps.ts';

describe('lampMeshes', () => {
  it('emits one machine lamp and one Regulator lamp per spot, lit when complete and dim otherwise', () => {
    const spots = [
      { puzzleId: 'P1', x: -5, z: 4 },
      { puzzleId: 'P2', x: 5, z: 4 }
    ];
    const meshes = lampMeshes(spots, (id) => id === 'P1');
    expect(meshes).toHaveLength(4);

    // P1 pair: bright green glow 1.6
    expect(meshes[0]?.color).toBe(0x7dffa0);
    expect(meshes[0]?.glow).toBe(1.6);
    expect(meshes[0]?.kind).toBe('cylinder-y');
    expect(meshes[1]?.color).toBe(0x7dffa0);
    expect(meshes[1]?.glow).toBe(1.6);
    expect(meshes[1]?.kind).toBe('cylinder-y');

    // P2 pair: dim red glow 0.25
    expect(meshes[2]?.color).toBe(0x4a1c16);
    expect(meshes[2]?.glow).toBe(0.25);
    expect(meshes[3]?.color).toBe(0x4a1c16);
    expect(meshes[3]?.glow).toBe(0.25);

    // Check Regulator lamp centres along front edge of plinth
    expect((meshes[1]!.min.x + meshes[1]!.max.x) / 2).toBeCloseTo(-2.85, 5);
    expect((meshes[3]!.min.x + meshes[3]!.max.x) / 2).toBeCloseTo(-2.85 + 0.38, 5);
  });
});
