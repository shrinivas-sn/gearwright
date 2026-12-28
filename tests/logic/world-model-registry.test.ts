import { describe, expect, it } from 'vitest';

import {
  resolveWorldModelEmissive,
  WORLD_MODEL_SPECS,
  computeTiledBayTransforms,
  type WorldModelId
} from '../../src/adapters/three-renderer.ts';
import { bm1PropMeshes } from '../../src/levels/branch-a.ts';
import { bm2PropMeshes } from '../../src/levels/branch-b.ts';
import { cm3PropMeshes } from '../../src/levels/branch-c.ts';
import { hubMeshes } from '../../src/levels/hub.ts';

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
  'clue-plate',
  'turbine',
  'stopcock-lever'
];

describe('WORLD_MODEL_SPECS registry', () => {
  it('covers all 23 authored world models with unique urlKeys and valid PBR ranges', () => {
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
      if (spec.emissive !== undefined) {
        expect(spec.emissive.dormantColors.length).toBeGreaterThan(0);
        expect(Number.isFinite(spec.emissive.intensity)).toBe(true);
        expect(spec.emissive.intensity).toBeGreaterThan(0);
      }
    }

    expect(WORLD_MODEL_SPECS['staged-prop'].emissive).toEqual({ dormantColors: [0x2f3439], intensity: 0.72 });
    expect(WORLD_MODEL_SPECS['clue-plate'].emissive).toEqual({ dormantColors: [0x2f3439], intensity: 0.5 });
    expect(WORLD_MODEL_SPECS['power-trunk'].emissive).toEqual({ dormantColors: [0x3a3f45], intensity: 0.65 });
    expect(WORLD_MODEL_SPECS['regulator-column'].emissive).toEqual({ dormantColors: [0x6f7b86], intensity: 0.25 });
    expect(WORLD_MODEL_SPECS['machine-plinth'].emissive).toBeUndefined();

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

describe('resolveWorldModelEmissive', () => {
  it('stays dark for dormant staged console props and glows in each prop accent colour when performed', () => {
    for (const build of [bm1PropMeshes, bm2PropMeshes, cm3PropMeshes]) {
      const dormant = build(() => false);
      expect(dormant.length).toBeGreaterThan(0);
      for (const mesh of dormant) {
        expect(mesh.model).toBe('staged-prop');
        expect(resolveWorldModelEmissive('staged-prop', mesh.color)).toEqual({
          emissive: 0x000000,
          emissiveIntensity: 0
        });
      }

      const performed = build(() => true);
      for (const mesh of performed) {
        expect(mesh.model).toBe('staged-prop');
        expect(resolveWorldModelEmissive('staged-prop', mesh.color)).toEqual({
          emissive: mesh.color,
          emissiveIntensity: 0.72
        });
      }
    }
  });

  it('tracks live hubMeshes() state transitions for power trunks, clue plates, and Regulator column', () => {
    // Stage 0: all branches locked, no clues discovered — everything dormant.
    const stage0 = hubMeshes(
      (id) => (id === 'branch-a' ? 'Available' : 'Locked'),
      0,
      () => false
    );
    for (const mesh of stage0) {
      if (mesh.model === 'power-trunk' || mesh.model === 'clue-plate' || mesh.model === 'regulator-column') {
        expect(resolveWorldModelEmissive(mesh.model, mesh.color)).toEqual({
          emissive: 0x000000,
          emissiveIntensity: 0
        });
      }
    }

    // Stage 1: branch A complete, clue A awake but unread — trunks & Regulator warm, clue plate glows amber.
    const stage1 = hubMeshes(
      (id) => (id === 'branch-a' ? 'Complete' : id === 'branch-b' ? 'Available' : 'Locked'),
      1,
      () => false
    );
    const energizedTrunks = stage1.filter(
      (m) => m.model === 'power-trunk' && resolveWorldModelEmissive('power-trunk', m.color).emissiveIntensity > 0
    );
    expect(energizedTrunks.length).toBe(2); // branch-a trunk + shared bus
    for (const trunk of energizedTrunks) {
      expect(resolveWorldModelEmissive('power-trunk', trunk.color)).toEqual({
        emissive: trunk.color,
        emissiveIntensity: 0.65
      });
    }

    const awakePlates = stage1.filter(
      (m) => m.model === 'clue-plate' && resolveWorldModelEmissive('clue-plate', m.color).emissiveIntensity > 0
    );
    expect(awakePlates).toHaveLength(1);
    expect(resolveWorldModelEmissive('clue-plate', awakePlates[0]!.color)).toEqual({
      emissive: 0xb08a4a,
      emissiveIntensity: 0.5
    });

    const stage1Column = stage1.find((m) => m.model === 'regulator-column')!;
    expect(resolveWorldModelEmissive('regulator-column', stage1Column.color)).toEqual({
      emissive: stage1Column.color,
      emissiveIntensity: 0.25
    });

    // Stage 3: all complete, all clues read — all trunks, plates (teal), and column emit.
    const stage3 = hubMeshes(() => 'Complete', 3, () => true);
    for (const plate of stage3.filter((m) => m.model === 'clue-plate')) {
      expect(resolveWorldModelEmissive('clue-plate', plate.color)).toEqual({
        emissive: 0x5fb8a6,
        emissiveIntensity: 0.5
      });
    }
    for (const trunk of stage3.filter((m) => m.model === 'power-trunk')) {
      expect(resolveWorldModelEmissive('power-trunk', trunk.color)).toEqual({
        emissive: 0xd2b04f,
        emissiveIntensity: 0.65
      });
    }
    const stage3Column = stage3.find((m) => m.model === 'regulator-column')!;
    expect(resolveWorldModelEmissive('regulator-column', stage3Column.color)).toEqual({
      emissive: 0xd2b04f,
      emissiveIntensity: 0.25
    });

    // Non-emissive structural model always returns zero regardless of colour.
    expect(resolveWorldModelEmissive('machine-plinth', 0xd2b04f)).toEqual({
      emissive: 0x000000,
      emissiveIntensity: 0
    });
  });
});
