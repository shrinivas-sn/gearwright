import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';

import {
  applyWorldBoxUVs,
  createSurfaceTextureSet,
  isFloorSurfaceBox
} from '../../src/adapters/procedural-textures.ts';
import { BRANCH_B_WORLD } from '../../src/levels/branch-b.ts';
import { BRANCH_C_WORLD } from '../../src/levels/branch-c.ts';
import { GAME_ROOM } from '../../src/levels/game-room.ts';

function isPowerOfTwo(n: number): boolean {
  return n > 0 && (n & (n - 1)) === 0;
}

function statsOfChannel(tex: THREE.DataTexture, channel: 0 | 1 | 2): {
  min: number;
  max: number;
  mean: number;
  edgeDeltaX: number;
  edgeDeltaY: number;
} {
  const image = tex.image as { data: Uint8Array; width: number; height: number };
  const { data, width, height } = image;
  let min = 255;
  let max = 0;
  let sum = 0;
  const count = width * height;
  for (let i = 0; i < count; i += 1) {
    const v = data[i * 4 + channel] ?? 0;
    if (v < min) min = v;
    if (v > max) max = v;
    sum += v;
  }
  let deltaX = 0;
  for (let y = 0; y < height; y += 1) {
    const left = data[(y * width) * 4 + channel] ?? 0;
    const right = data[(y * width + (width - 1)) * 4 + channel] ?? 0;
    deltaX += Math.abs(left - right);
  }
  let deltaY = 0;
  for (let x = 0; x < width; x += 1) {
    const top = data[x * 4 + channel] ?? 0;
    const bottom = data[((height - 1) * width + x) * 4 + channel] ?? 0;
    deltaY += Math.abs(top - bottom);
  }
  return {
    min,
    max,
    mean: sum / count,
    edgeDeltaX: deltaX / height,
    edgeDeltaY: deltaY / width
  };
}

describe('procedural PBR room shell textures', () => {
  it.each(['floor', 'wall'] as const)(
    'creates deterministic, seamless, mipmapped %s PBR DataTextures with RGBA roughness/bump channels',
    (kind) => {
      const a = createSurfaceTextureSet(kind, 128);
      const b = createSurfaceTextureSet(kind, 128);

      for (const tex of [a.map, a.roughnessMap, a.bumpMap]) {
        expect(tex).toBeInstanceOf(THREE.DataTexture);
        expect(isPowerOfTwo(tex.image.width)).toBe(true);
        expect(isPowerOfTwo(tex.image.height)).toBe(true);
        expect(tex.format).toBe(THREE.RGBAFormat);
        expect(tex.wrapS).toBe(THREE.RepeatWrapping);
        expect(tex.wrapT).toBe(THREE.RepeatWrapping);
        expect(tex.generateMipmaps).toBe(true);
        expect(tex.minFilter).toBe(THREE.LinearMipmapLinearFilter);
        expect(tex.magFilter).toBe(THREE.LinearFilter);
        expect(tex.version).toBeGreaterThan(0);
      }

      expect(a.map.colorSpace).toBe(THREE.SRGBColorSpace);
      expect(a.roughnessMap.colorSpace).toBe(THREE.NoColorSpace);
      expect(a.bumpMap.colorSpace).toBe(THREE.NoColorSpace);

      // Deterministic pixel output across invocations.
      expect(Buffer.from((a.map.image as { data: Uint8Array }).data)).toEqual(
        Buffer.from((b.map.image as { data: Uint8Array }).data)
      );
      expect(Buffer.from((a.roughnessMap.image as { data: Uint8Array }).data)).toEqual(
        Buffer.from((b.roughnessMap.image as { data: Uint8Array }).data)
      );
      expect(Buffer.from((a.bumpMap.image as { data: Uint8Array }).data)).toEqual(
        Buffer.from((b.bumpMap.image as { data: Uint8Array }).data)
      );

      // Albedo stays near neutral-bright so multiplying by authored room colour preserves hue & luminance.
      const albedoStats = statsOfChannel(a.map, 0);
      expect(albedoStats.mean).toBeGreaterThan(190);
      expect(albedoStats.mean).toBeLessThan(248);
      expect(albedoStats.max - albedoStats.min).toBeGreaterThan(40);
      expect(albedoStats.edgeDeltaX).toBeLessThan(18);
      expect(albedoStats.edgeDeltaY).toBeLessThan(18);

      // Roughness green channel is populated (Three.js reads .g in roughnessMap).
      const roughStats = statsOfChannel(a.roughnessMap, 1);
      expect(roughStats.min).toBeGreaterThan(120);
      expect(roughStats.max).toBeLessThanOrEqual(255);
      expect(roughStats.max - roughStats.min).toBeGreaterThan(25);
      expect(roughStats.edgeDeltaX).toBeLessThan(18);
      expect(roughStats.edgeDeltaY).toBeLessThan(18);

      const bumpStats = statsOfChannel(a.bumpMap, 0);
      expect(bumpStats.max - bumpStats.min).toBeGreaterThan(80);
      expect(bumpStats.edgeDeltaX).toBeLessThan(18);
      expect(bumpStats.edgeDeltaY).toBeLessThan(18);

      // Idempotent disposal frees each texture exactly once.
      const spies = [
        vi.spyOn(a.map, 'dispose'),
        vi.spyOn(a.roughnessMap, 'dispose'),
        vi.spyOn(a.bumpMap, 'dispose')
      ];
      a.dispose();
      a.dispose();
      for (const spy of spies) expect(spy).toHaveBeenCalledTimes(1);
      b.dispose();
    }
  );

  it('produces distinct patterns for floor vs wall textures', () => {
    const floor = createSurfaceTextureSet('floor', 64);
    const wall = createSurfaceTextureSet('wall', 64);
    expect(Buffer.from((floor.bumpMap.image as { data: Uint8Array }).data)).not.toEqual(
      Buffer.from((wall.bumpMap.image as { data: Uint8Array }).data)
    );
    floor.dispose();
    wall.dispose();
  });

  it('projects continuous world-space UVs onto translated boxes across adjacent rooms', () => {
    const hallFloor = new THREE.BoxGeometry(40, 1, 40);
    hallFloor.translate(0, -0.5, 0); // x: -20..20, y: -1..0, z: -20..20
    applyWorldBoxUVs(hallFloor, 2);

    const branchBFloor = new THREE.BoxGeometry(16, 1, 14);
    branchBFloor.translate(0, -0.5, 27); // x: -8..8, y: -1..0, z: 20..34
    applyWorldBoxUVs(branchBFloor, 2);

    const readTopUVAt = (geom: THREE.BufferGeometry, x: number, z: number): [number, number] | null => {
      const pos = geom.getAttribute('position');
      const norm = geom.getAttribute('normal');
      const uv = geom.getAttribute('uv');
      for (let i = 0; i < pos.count; i += 1) {
        if (norm.getY(i) > 0.5 && Math.abs(pos.getX(i) - x) < 1e-4 && Math.abs(pos.getZ(i) - z) < 1e-4) {
          return [uv.getX(i), uv.getY(i)];
        }
      }
      return null;
    };

    // At the shared world seam z = 20, both geometries produce identical world-space UVs.
    expect(readTopUVAt(hallFloor, 20, 20)).toEqual([10, 10]);
    expect(readTopUVAt(hallFloor, -20, 20)).toEqual([-10, 10]);
    expect(readTopUVAt(branchBFloor, 8, 20)).toEqual([4, 10]);
    expect(readTopUVAt(branchBFloor, -8, 20)).toEqual([-4, 10]);

    // Vertical wall faces map (x, y) for ±Z faces and (z, y) for ±X faces.
    const wall = new THREE.BoxGeometry(10, 4, 1);
    wall.translate(5, 2, 20.5); // x: 0..10, y: 0..4, z: 20..21
    applyWorldBoxUVs(wall, 2);
    const pos = wall.getAttribute('position');
    const norm = wall.getAttribute('normal');
    const uv = wall.getAttribute('uv');
    let checkedZ = 0;
    let checkedX = 0;
    for (let i = 0; i < pos.count; i += 1) {
      if (Math.abs(norm.getZ(i)) > 0.5) {
        expect(uv.getX(i)).toBeCloseTo(pos.getX(i) / 2, 5);
        expect(uv.getY(i)).toBeCloseTo(pos.getY(i) / 2, 5);
        checkedZ += 1;
      } else if (Math.abs(norm.getX(i)) > 0.5) {
        expect(uv.getX(i)).toBeCloseTo(pos.getZ(i) / 2, 5);
        expect(uv.getY(i)).toBeCloseTo(pos.getY(i) / 2, 5);
        checkedX += 1;
      }
    }
    expect(checkedZ).toBeGreaterThan(0);
    expect(checkedX).toBeGreaterThan(0);

    // Safe no-op on incomplete geometry.
    const empty = new THREE.BufferGeometry();
    expect(() => applyWorldBoxUVs(empty, 2)).not.toThrow();

    hallFloor.dispose();
    branchBFloor.dispose();
    wall.dispose();
    empty.dispose();
  });

  it('classifies all shipped floors as floor and all walls/partitions/lintels as wall', () => {
    const shell = [
      ...GAME_ROOM.meshes,
      ...BRANCH_B_WORLD.meshes.filter((m) => m.model === undefined),
      ...BRANCH_C_WORLD.meshes.filter((m) => m.model === undefined)
    ];
    const floors = shell.filter((m) => isFloorSurfaceBox(m.min, m.max));
    const walls = shell.filter((m) => !isFloorSurfaceBox(m.min, m.max));

    expect(floors).toHaveLength(3);
    for (const floor of floors) {
      expect(floor.max.y).toBe(0);
    }
    expect(walls.length).toBeGreaterThanOrEqual(13);
    for (const wall of walls) {
      expect(wall.max.y).toBe(4);
    }
  });
});
