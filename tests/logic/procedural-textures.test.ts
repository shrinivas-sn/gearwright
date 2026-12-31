import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';

import {
  applyWorldBoxUVs,
  createHazardStripeTexture,
  createSignboardTexture,
  createSurfaceTextureSet,
  isFloorSurfaceBox
} from '../../src/adapters/procedural-textures.ts';
import { S1_VAULT_ENCLOSURE } from '../../src/levels/branch-a.ts';
import { BRANCH_B_WORLD } from '../../src/levels/branch-b.ts';
import { BRANCH_C_WORLD, S3_VAULT_ENCLOSURE } from '../../src/levels/branch-c.ts';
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
    const vaultSet = new Set(S3_VAULT_ENCLOSURE.meshes);
    const shell = [
      ...GAME_ROOM.meshes,
      ...BRANCH_B_WORLD.meshes.filter((m) => m.model === undefined),
      ...BRANCH_C_WORLD.meshes.filter((m) => m.model === undefined)
    ];
    const floors = shell.filter((m) => isFloorSurfaceBox(m.min, m.max));
    const walls = shell.filter((m) => !isFloorSurfaceBox(m.min, m.max));
    const outerWalls = walls.filter((m) => !vaultSet.has(m));

    expect(floors).toHaveLength(3);
    for (const floor of floors) {
      expect(floor.max.y).toBe(0);
    }
    expect(outerWalls.length).toBeGreaterThanOrEqual(13);
    for (const wall of outerWalls) {
      expect(wall.max.y).toBe(4);
    }
    // Interior v4 vault bulkhead enclosures (capped below overhead cable bridges) classify as walls at 3.2 m / 3.25 m cap.
    for (const mesh of [...S1_VAULT_ENCLOSURE.meshes, ...S3_VAULT_ENCLOSURE.meshes]) {
      expect(isFloorSurfaceBox(mesh.min, mesh.max)).toBe(false);
      expect([3.2, 3.25]).toContain(mesh.max.y);
    }
  });
});

describe('procedural doorway signboard and hazard stripe textures', () => {
  it('creates deterministic power-of-two RGBA stencil signboards with right-side-up glyphs', () => {
    const a = createSignboardTexture('A: PRESSURE GALLERY', 0xffbe73);
    const b = createSignboardTexture('A: PRESSURE GALLERY', 0xffbe73);
    const c = createSignboardTexture('B: THERMAL LINE', 0x8fd0f0);

    for (const tex of [a, b, c]) {
      expect(tex).toBeInstanceOf(THREE.DataTexture);
      expect(tex.image.width).toBe(512);
      expect(tex.image.height).toBe(128);
      expect(isPowerOfTwo(tex.image.width)).toBe(true);
      expect(isPowerOfTwo(tex.image.height)).toBe(true);
      expect(tex.format).toBe(THREE.RGBAFormat);
      expect(tex.colorSpace).toBe(THREE.SRGBColorSpace);
      expect(tex.wrapS).toBe(THREE.ClampToEdgeWrapping);
      expect(tex.wrapT).toBe(THREE.ClampToEdgeWrapping);
      expect(tex.generateMipmaps).toBe(true);
      expect(tex.minFilter).toBe(THREE.LinearMipmapLinearFilter);
      expect(tex.magFilter).toBe(THREE.LinearFilter);
      expect(tex.version).toBeGreaterThan(0);
    }

    expect(Buffer.from((a.image as { data: Uint8Array }).data)).toEqual(
      Buffer.from((b.image as { data: Uint8Array }).data)
    );
    expect(Buffer.from((a.image as { data: Uint8Array }).data)).not.toEqual(
      Buffer.from((c.image as { data: Uint8Array }).data)
    );

    // Orientation check for Three.js DataTexture (flipY=false -> higher y is TOP of plaque):
    // In 'T', the wide crossbar sits strictly in the upper half and never in the lower half.
    const tTex = createSignboardTexture('T', 0xffbe73);
    const { data, width, height } = tTex.image as { data: Uint8Array; width: number; height: number };
    const brightCount = (yMin: number, yMax: number): number => {
      let count = 0;
      for (let y = yMin; y < yMax; y += 1) {
        for (let x = Math.floor(width * 0.35); x < Math.floor(width * 0.65); x += 1) {
          const r = data[(y * width + x) * 4] ?? 0;
          if (r > 180) count += 1;
        }
      }
      return count;
    };
    const midY = Math.floor(height / 2);
    // Sample inside the lettering band (excluding symmetric accent stripes at y=11..15 and 112..116).
    expect(brightCount(midY, height - 24)).toBeGreaterThan(brightCount(24, midY) * 1.4);

    // Empty/unsupported strings never throw.
    const empty = createSignboardTexture('', 0xffffff);
    const odd = createSignboardTexture('?', 0xffffff);
    empty.dispose();
    odd.dispose();

    const disposeSpy = vi.spyOn(a, 'dispose');
    a.dispose();
    expect(disposeSpy).toHaveBeenCalledTimes(1);
    b.dispose();
    c.dispose();
    tTex.dispose();
  });

  it('creates deterministic seamless diagonal amber/slate hazard stripe DataTextures', () => {
    const a = createHazardStripeTexture(128);
    const b = createHazardStripeTexture(128);
    expect(a).toBeInstanceOf(THREE.DataTexture);
    expect(a.image.width).toBe(128);
    expect(a.image.height).toBe(128);
    expect(a.format).toBe(THREE.RGBAFormat);
    expect(a.colorSpace).toBe(THREE.SRGBColorSpace);
    expect(a.wrapS).toBe(THREE.RepeatWrapping);
    expect(a.wrapT).toBe(THREE.RepeatWrapping);
    expect(a.generateMipmaps).toBe(true);
    expect(a.version).toBeGreaterThan(0);

    expect(Buffer.from((a.image as { data: Uint8Array }).data)).toEqual(
      Buffer.from((b.image as { data: Uint8Array }).data)
    );

    const stats = statsOfChannel(a, 0);
    expect(stats.max - stats.min).toBeGreaterThan(100);
    expect(stats.edgeDeltaX).toBeLessThan(24);
    expect(stats.edgeDeltaY).toBeLessThan(24);

    const disposeSpy = vi.spyOn(a, 'dispose');
    a.dispose();
    expect(disposeSpy).toHaveBeenCalledTimes(1);
    b.dispose();
  });
});
