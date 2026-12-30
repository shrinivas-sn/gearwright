import { describe, expect, it } from 'vitest';

import { lampMeshes } from '../../src/levels/lamps.ts';

describe('lampMeshes', () => {
  it('emits a grounded post, collar, machine lamp, and Regulator lamp per spot, lit when complete and dim otherwise', () => {
    const spots = [
      { puzzleId: 'P1', x: -5, z: 4 },
      { puzzleId: 'P2', x: 5, z: 4 }
    ];
    const meshes = lampMeshes(spots, (id) => id === 'P1');
    expect(meshes).toHaveLength(8);

    // P1 group: post (y=0..1.90), collar (y=1.90..1.96), lamp lens (y=1.96..2.14), Regulator plinth lamp (y=1.00..1.16)
    const [p1Post, p1Collar, p1Lamp, p1Reg, p2Post, p2Collar, p2Lamp, p2Reg] = meshes;
    expect(p1Post?.kind).toBe('cylinder-y');
    expect(p1Post?.min.y).toBe(0);
    expect(p1Post?.max.y).toBeCloseTo(1.9, 5);
    expect(p1Post?.glow).toBe(0);
    expect(p1Collar?.min.y).toBeCloseTo(p1Post!.max.y, 5);
    expect(p1Collar?.max.y).toBeCloseTo(1.96, 5);
    expect(p1Collar?.glow).toBe(0);
    expect(p1Lamp?.min.y).toBeCloseTo(p1Collar!.max.y, 5);
    expect(p1Lamp?.max.y).toBeLessThanOrEqual(2.2);
    expect(p1Lamp?.color).toBe(0x7dffa0);
    expect(p1Lamp?.glow).toBe(1.6);
    expect(p1Reg?.color).toBe(0x7dffa0);
    expect(p1Reg?.glow).toBe(1.6);
    expect(p1Reg?.kind).toBe('cylinder-y');
    expect(p1Reg?.min.y).toBeCloseTo(1.0, 5);

    // P2 pair: grounded stanchion + dim red glow 0.25
    expect(p2Post?.min.y).toBe(0);
    expect(p2Collar?.min.y).toBeCloseTo(p2Post!.max.y, 5);
    expect(p2Lamp?.min.y).toBeCloseTo(p2Collar!.max.y, 5);
    expect(p2Lamp?.color).toBe(0x4a1c16);
    expect(p2Lamp?.glow).toBe(0.25);
    expect(p2Reg?.color).toBe(0x4a1c16);
    expect(p2Reg?.glow).toBe(0.25);

    // Check Regulator lamp centres along front edge of plinth
    expect((p1Reg!.min.x + p1Reg!.max.x) / 2).toBeCloseTo(-2.85, 5);
    expect((p2Reg!.min.x + p2Reg!.max.x) / 2).toBeCloseTo(-2.85 + 0.38, 5);
  });

  it('keeps the B1 indicator lamp grounded and clear of the thermal camera lens ray at (0, 2.6, 26.5)', () => {
    const meshes = lampMeshes([{ puzzleId: 'B1', x: 0, z: 26.5 }], () => false);
    const lens = meshes[2]!;
    expect(meshes[0]!.min.y).toBe(0);
    expect(lens.max.y).toBeLessThan(2.2);
  });
});
