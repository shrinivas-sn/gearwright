import { describe, expect, it } from 'vitest';

import {
  WORLD_MODEL_SPECS,
  computeTiledBayTransforms,
  type WorldModelId
} from '../../src/adapters/three-renderer.ts';

const EXPECTED_WORLD_MODELS: ReadonlyArray<WorldModelId> = [
  'power-trunk',
  'control-panel',
  'frame-rail',
  'frame-back-plate',
  'frame-top-cap',
  'boiler-vessel',
  'pressure-outlet',
  'valve-manifold',
  'drive-shaft',
  'crucible-vessel',
  'bm1-dynamo',
  'governor',
  'machine-plinth',
  'bearing-block',
  'staged-prop',
  'door-slab',
  'door-post',
  'regulator-column',
  'regulator-cap',
  'regulator-plinth',
  'clue-plate'
];

describe('WORLD_MODEL_SPECS registry', () => {
  it('covers all 21 authored world models with unique urlKeys and valid PBR ranges', () => {
    const ids = Object.keys(WORLD_MODEL_SPECS) as WorldModelId[];
    expect(ids.sort()).toEqual([...EXPECTED_WORLD_MODELS].sort());

    const urlKeys = new Set<string>();
    for (const id of EXPECTED_WORLD_MODELS) {
      const spec = WORLD_MODEL_SPECS[id];
      expect(spec).toBeDefined();
      expect(urlKeys.has(spec.urlKey)).toBe(false);
      urlKeys.add(spec.urlKey);
      expect(spec.roughness).toBeGreaterThanOrEqual(0);
      expect(spec.roughness).toBeLessThanOrEqual(1);
      expect(spec.metalness).toBeGreaterThanOrEqual(0);
      expect(spec.metalness).toBeLessThanOrEqual(1);
      if (spec.tiled !== undefined) {
        expect(spec.tiled.maxBayLength).toBeGreaterThan(0);
        expect(['x', 'z']).toContain(spec.tiled.nativeAxis);
      }
    }

    expect(WORLD_MODEL_SPECS['power-trunk'].tiled).toEqual({ maxBayLength: 2.1, nativeAxis: 'z' });
    expect(WORLD_MODEL_SPECS['control-panel'].tiled).toEqual({ maxBayLength: 1.8, nativeAxis: 'x' });
    expect(WORLD_MODEL_SPECS['frame-rail'].tiled).toEqual({ maxBayLength: 1.2, nativeAxis: 'x' });
    expect(WORLD_MODEL_SPECS['frame-back-plate'].tiled).toEqual({ maxBayLength: 1.2, nativeAxis: 'x' });
    expect(WORLD_MODEL_SPECS['frame-top-cap'].tiled).toEqual({ maxBayLength: 1.2, nativeAxis: 'x' });
  });
});

describe('computeTiledBayTransforms', () => {
  it('tiles Z-native bays seamlessly along Z (unrotated) and X (rotated 90°)', () => {
    // 4.0 m along Z at maxBayLength 2.1 => 2 × 2.0 m segments, unrotated
    const zRun = computeTiledBayTransforms(
      { x: -0.15, y: 0, z: 16.5 },
      { x: 0.15, y: 0.2, z: 20.5 },
      { maxBayLength: 2.1, nativeAxis: 'z' }
    );
    expect(zRun).toHaveLength(2);
    expect(zRun[0]).toEqual({
      position: { x: 0, y: 0.1, z: 17.5 },
      scale: { x: 0.3, y: 0.2, z: 2 },
      rotationY: 0
    });
    expect(zRun[1]).toEqual({
      position: { x: 0, y: 0.1, z: 19.5 },
      scale: { x: 0.3, y: 0.2, z: 2 },
      rotationY: 0
    });

    // 18.3 m along X at maxBayLength 2.1 => 9 equal segments rotated PI/2
    const xRun = computeTiledBayTransforms(
      { x: -6.15, y: 0, z: 16.5 },
      { x: 12.15, y: 0.2, z: 16.8 },
      { maxBayLength: 2.1, nativeAxis: 'z' }
    );
    expect(xRun).toHaveLength(9);
    const expectedSegLen = 18.3 / 9;
    expect(xRun[0]!.rotationY).toBeCloseTo(Math.PI / 2, 10);
    expect(xRun[0]!.position.x).toBeCloseTo(-6.15 + expectedSegLen * 0.5, 10);
    expect(xRun[8]!.position.x).toBeCloseTo(12.15 - expectedSegLen * 0.5, 10);
    expect(xRun[0]!.scale.x).toBeCloseTo(0.3, 10);
    expect(xRun[0]!.scale.y).toBeCloseTo(0.2, 10);
    expect(xRun[0]!.scale.z).toBeCloseTo(expectedSegLen, 10);
  });

  it('tiles X-native bays seamlessly along X (unrotated) and Z (rotated 90°)', () => {
    // 5.2 m along X at maxBayLength 1.8 => 3 equal segments, unrotated
    const xRun = computeTiledBayTransforms(
      { x: -2.6, y: 0, z: 1 },
      { x: 2.6, y: 0.95, z: 1.4 },
      { maxBayLength: 1.8, nativeAxis: 'x' }
    );
    expect(xRun).toHaveLength(3);
    const segX = 5.2 / 3;
    expect(xRun[0]!.rotationY).toBe(0);
    expect(xRun[0]!.position.x).toBeCloseTo(-2.6 + segX * 0.5, 10);
    expect(xRun[2]!.position.x).toBeCloseTo(2.6 - segX * 0.5, 10);
    expect(xRun[0]!.scale.x).toBeCloseTo(segX, 10);
    expect(xRun[0]!.scale.y).toBeCloseTo(0.95, 10);
    expect(xRun[0]!.scale.z).toBeCloseTo(0.4, 10);

    // 3.2 m along Z at maxBayLength 1.2 => 3 equal segments rotated PI/2
    const zRun = computeTiledBayTransforms(
      { x: 4, y: 1.7, z: -1.6 },
      { x: 5.1, y: 1.8, z: 1.6 },
      { maxBayLength: 1.2, nativeAxis: 'x' }
    );
    expect(zRun).toHaveLength(3);
    const segZ = 3.2 / 3;
    expect(zRun[0]!.rotationY).toBeCloseTo(Math.PI / 2, 10);
    expect(zRun[0]!.position.z).toBeCloseTo(-1.6 + segZ * 0.5, 10);
    expect(zRun[2]!.position.z).toBeCloseTo(1.6 - segZ * 0.5, 10);
    expect(zRun[0]!.scale.x).toBeCloseTo(segZ, 10);
    expect(zRun[0]!.scale.y).toBeCloseTo(0.1, 10);
    expect(zRun[0]!.scale.z).toBeCloseTo(1.1, 10);
  });

  it('keeps square footprints unrotated and clamps degenerate spans to 0.001 m', () => {
    const zSquare = computeTiledBayTransforms(
      { x: 0, y: 0, z: 0 },
      { x: 1, y: 1, z: 1 },
      { maxBayLength: 2, nativeAxis: 'z' }
    );
    expect(zSquare).toHaveLength(1);
    expect(zSquare[0]!.rotationY).toBe(0);

    const xSquare = computeTiledBayTransforms(
      { x: 0, y: 0, z: 0 },
      { x: 1, y: 1, z: 1 },
      { maxBayLength: 2, nativeAxis: 'x' }
    );
    expect(xSquare).toHaveLength(1);
    expect(xSquare[0]!.rotationY).toBe(0);

    const degenerate = computeTiledBayTransforms(
      { x: 2, y: 3, z: 4 },
      { x: 2, y: 3, z: 4 },
      { maxBayLength: 1.2, nativeAxis: 'x' }
    );
    expect(degenerate).toHaveLength(1);
    expect(degenerate[0]!.scale).toEqual({ x: 0.001, y: 0.001, z: 0.001 });
  });
});
