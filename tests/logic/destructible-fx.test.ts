import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';

import {
  DestructibleFx,
  MAX_DEBRIS_SHARDS,
  MAX_SCORCH_DECALS,
  MAX_SHOCKWAVES
} from '../../src/adapters/destructible-fx.ts';
import type {
  DebrisRenderState,
  DestructibleRenderState,
  ExplosionRenderState
} from '../../src/ports/render-port.ts';

function getChild<T extends THREE.Object3D>(fx: DestructibleFx, name: string): T {
  const found = fx.group.getObjectByName(name);
  if (found === undefined) throw new Error(`Missing DestructibleFx child: ${name}`);
  return found as T;
}

describe('DestructibleFx — pooled destructibles, debris shards & layered blast VFX', () => {
  it('keeps zero active VFX meshes and zero active lights when idle', () => {
    const fx = new DestructibleFx();
    try {
      const names = [
        'destruct_crates',
        'destruct_barrels',
        'destruct_drums',
        'destruct_glass',
        'debris_wood',
        'debris_wedge',
        'blast_puffs',
        'blast_sparks',
        'blast_shockwaves',
        'blast_scorch_decals'
      ];
      for (const name of names) {
        expect(getChild(fx, name).visible).toBe(false);
      }
      // Flash light stays visible at intensity 0 so the first blast never triggers a shader recompile.
      const flashLight = getChild<THREE.PointLight>(fx, 'blast_flash_light');
      expect(flashLight.visible).toBe(true);
      expect(flashLight.intensity).toBe(0);
      expect(fx.scorchCount).toBe(0);
    } finally {
      fx.dispose();
    }
  });

  it('batches intact props across 4 InstancedMeshes with castShadow disabled and burning drum glow', () => {
    const fx = new DestructibleFx();
    try {
      const states: DestructibleRenderState[] = [
        { id: 'c1', kind: 'crate', x: 0, y: 0.4, z: 0, sx: 0.8, sy: 0.8, sz: 0.8, yaw: 0, damaged01: 0.5 },
        { id: 'b1', kind: 'barrel', x: 2, y: 0.5, z: 0, sx: 0.6, sy: 1, sz: 0.6, yaw: 0, damaged01: 0.2 },
        { id: 'd1', kind: 'explosive-drum', x: 4, y: 0.5, z: 0, sx: 0.6, sy: 1, sz: 0.6, yaw: 0, damaged01: 0.8, burning: true },
        { id: 'g1', kind: 'glass-panel', x: 6, y: 1.0, z: 0, sx: 1.6, sy: 2.0, sz: 0.08, yaw: 0.2, damaged01: 0 }
      ];
      fx.setDestructibles(states);

      const crates = getChild<THREE.InstancedMesh>(fx, 'destruct_crates');
      const barrels = getChild<THREE.InstancedMesh>(fx, 'destruct_barrels');
      const drums = getChild<THREE.InstancedMesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>>(fx, 'destruct_drums');
      const glass = getChild<THREE.InstancedMesh>(fx, 'destruct_glass');

      expect(crates.visible && crates.count === 1 && !crates.castShadow).toBe(true);
      expect(barrels.visible && barrels.count === 1 && !barrels.castShadow).toBe(true);
      expect(drums.visible && drums.count === 1 && !drums.castShadow).toBe(true);
      expect(glass.visible && glass.count === 1 && !glass.castShadow).toBe(true);
      expect(drums.material.emissiveIntensity).toBeGreaterThan(0.4);

      // Clearing burning drum extinguishes emissive and hides empty batches.
      fx.setDestructibles([]);
      expect(crates.visible).toBe(false);
      expect(drums.visible).toBe(false);
      expect(drums.material.emissiveIntensity).toBe(0);
    } finally {
      fx.dispose();
    }
  });

  it('splits debris shards between wood splinters and metal/glass wedges and respects pool cap', () => {
    const fx = new DestructibleFx();
    try {
      const debris: DebrisRenderState[] = [];
      for (let i = 0; i < MAX_DEBRIS_SHARDS + 10; i += 1) {
        debris.push({
          kind: i < 5 ? 'crate' : 'glass-panel',
          x: i * 0.05,
          y: 0.5,
          z: 0,
          rx: 0,
          ry: 0,
          rz: 0,
          sx: 0.2,
          sy: 0.1,
          sz: 0.1,
          alpha: i === 0 ? 0 : 0.8
        });
      }
      fx.setDebris(debris);
      const wood = getChild<THREE.InstancedMesh>(fx, 'debris_wood');
      const wedge = getChild<THREE.InstancedMesh>(fx, 'debris_wedge');
      expect(wood.visible).toBe(true);
      expect(wood.count).toBe(4); // index 0 had alpha=0
      expect(wedge.visible).toBe(true);
      expect(wedge.count).toBe(MAX_DEBRIS_SHARDS);
    } finally {
      fx.dispose();
    }
  });

  it('drives layered blasts (puffs, sparks, shockwaves, scorch ring buffer, transient flash) and disposes cleanly', () => {
    const fx = new DestructibleFx();
    try {
      const blasts: ExplosionRenderState[] = Array.from({ length: 6 }, (_, i) => ({
        id: `blast-${i}`,
        x: i * 2,
        y: 0.5,
        z: 0,
        radius: 4.5,
        progress: 0.1,
        kind: 'blast' as const,
        intensity: 1
      }));
      fx.setExplosions(blasts);

      const puffs = getChild<THREE.InstancedMesh>(fx, 'blast_puffs');
      const sparks = getChild<THREE.Points>(fx, 'blast_sparks');
      const waves = getChild<THREE.InstancedMesh>(fx, 'blast_shockwaves');
      const scorch = getChild<THREE.InstancedMesh>(fx, 'blast_scorch_decals');
      const light = getChild<THREE.PointLight>(fx, 'blast_flash_light');

      expect(puffs.visible && puffs.count > 0).toBe(true);
      expect(sparks.visible && sparks.geometry.drawRange.count > 0).toBe(true);
      expect(waves.visible && waves.count === MAX_SHOCKWAVES).toBe(true);
      expect(scorch.visible && scorch.count === 6).toBe(true);
      expect(light.visible && light.intensity > 0 && !light.castShadow).toBe(true);

      // Completed blast hides transient waves/puffs/sparks, zeroes flash intensity (stays visible), retains scorch decal.
      fx.setExplosions([{ id: 'blast-0', x: 0, y: 0.5, z: 0, radius: 4.5, progress: 1.0, kind: 'blast', intensity: 1 }]);
      expect(puffs.visible).toBe(false);
      expect(sparks.visible).toBe(false);
      expect(waves.visible).toBe(false);
      expect(light.visible).toBe(true);
      expect(light.intensity).toBe(0);
      expect(scorch.visible && scorch.count === 6).toBe(true);

      // Ring buffer caps scorch decals at MAX_SCORCH_DECALS.
      for (let i = 6; i < MAX_SCORCH_DECALS + 5; i += 1) {
        fx.setExplosions([{ id: `blast-${i}`, x: i, y: 0.5, z: 0, radius: 4.5, progress: 0.2, kind: 'blast', intensity: 1 }]);
      }
      expect(fx.scorchCount).toBe(MAX_SCORCH_DECALS);
      expect(scorch.count).toBe(MAX_SCORCH_DECALS);

      // Reset clears scorch decals and transient FX.
      fx.reset();
      expect(fx.scorchCount).toBe(0);
      expect(scorch.visible).toBe(false);

      // Shatter VFX skips thick charcoal smoke puffs while emitting bright glints/sparks.
      fx.setExplosions([{ id: 'glass-1', x: 0, y: 1, z: 0, radius: 1.5, progress: 0.2, kind: 'shatter', intensity: 1 }]);
      expect(puffs.visible).toBe(false);
      expect(puffs.count).toBe(0);
      expect(sparks.visible && sparks.geometry.drawRange.count > 0).toBe(true);
      expect(waves.visible).toBe(false);
      expect(light.visible).toBe(true);
      expect(light.intensity).toBe(0);

      const woodGeoSpy = vi.spyOn(getChild<THREE.InstancedMesh>(fx, 'debris_wood').geometry, 'dispose');
      const lightSpy = vi.spyOn(light, 'dispose');
      fx.dispose();
      fx.dispose();
      expect(woodGeoSpy).toHaveBeenCalledTimes(1);
      expect(lightSpy).toHaveBeenCalledTimes(1);
    } finally {
      fx.dispose();
    }
  });

  it('frustum-culls intact prop batches when all instances are offscreen and skips redundant GPU uploads', () => {
    const fx = new DestructibleFx();
    try {
      const states: DestructibleRenderState[] = [
        { id: 'c1', kind: 'crate', x: 0, y: 0.4, z: 14, sx: 0.8, sy: 0.8, sz: 0.8, yaw: 0, damaged01: 0 }
      ];
      fx.setDestructibles(states);
      const crates = getChild<THREE.InstancedMesh>(fx, 'destruct_crates');
      const setMatrixSpy = vi.spyOn(crates, 'setMatrixAt');
      // Identical undamaged frame skips matrix uploads completely.
      fx.setDestructibles(states);
      expect(setMatrixSpy).not.toHaveBeenCalled();

      // Camera looking away (south from z=-3 toward -Z, like finale-south) hides offscreen crates.
      const cam = new THREE.PerspectiveCamera(60, 16 / 9, 0.1, 100);
      cam.position.set(-14.5, 1.5, -3);
      cam.lookAt(-14.5, 1.5, -20);
      cam.updateMatrixWorld(true);
      fx.updateVisibility(cam);
      expect(crates.visible).toBe(false);

      // Camera facing the crate reveals it immediately.
      cam.position.set(0, 1.5, 10);
      cam.lookAt(0, 0.4, 14);
      cam.updateMatrixWorld(true);
      fx.updateVisibility(cam);
      expect(crates.visible).toBe(true);
    } finally {
      fx.dispose();
    }
  });

  it('occlusion-culls destructibles behind solid partition wall while keeping doorway sightlines visible', () => {
    const fx = new DestructibleFx();
    try {
      const barrels = getChild<THREE.InstancedMesh>(fx, 'destruct_barrels');
      const glasses = getChild<THREE.InstancedMesh>(fx, 'destruct_glass');
      fx.setDestructibles([
        { id: 'b1', kind: 'barrel', x: -11.4, y: 0.48, z: 13.8, sx: 0.64, sy: 0.96, sz: 0.64, yaw: 0, damaged01: 0 },
        { id: 'g1', kind: 'glass-panel', x: -2.5, y: 0.9, z: 10.2, sx: 1.3, sy: 1.8, sz: 0.12, yaw: 0.1, damaged01: 0 }
      ]);

      // Looking north from gallery (-14.5, 2.76, -6.99) — both sit behind solid partition wall sections.
      const cam = new THREE.PerspectiveCamera(60, 16 / 9, 0.1, 100);
      cam.position.set(-14.5, 2.76, -6.99);
      cam.lookAt(-14.5, 1.5, 14);
      cam.updateMatrixWorld(true);
      fx.updateVisibility(cam);
      expect(barrels.visible).toBe(false);
      expect(glasses.visible).toBe(false);

      // Looking north straight through the open branch-a doorway (x = -6) sees a hub crate placed in line.
      fx.setDestructibles([
        { id: 'b-door', kind: 'barrel', x: -6.0, y: 0.48, z: 14.0, sx: 0.64, sy: 0.96, sz: 0.64, yaw: 0, damaged01: 0 }
      ]);
      cam.position.set(-6.0, 1.6, 4.0);
      cam.lookAt(-6.0, 0.5, 14.0);
      cam.updateMatrixWorld(true);
      fx.updateVisibility(cam);
      expect(barrels.visible).toBe(true);
    } finally {
      fx.dispose();
    }
  });

  it('uses partial updateRanges on debris/FX buffers and only re-uploads explosive-drum while burning', () => {
    const fx = new DestructibleFx();
    try {
      const states: DestructibleRenderState[] = [
        { id: 'c1', kind: 'crate', x: 0, y: 0.4, z: 0, sx: 0.8, sy: 0.8, sz: 0.8, yaw: 0, damaged01: 0 },
        { id: 'd1', kind: 'explosive-drum', x: 2, y: 0.5, z: 0, sx: 0.6, sy: 1, sz: 0.6, yaw: 0, damaged01: 0.5, burning: true }
      ];
      fx.setDestructibles(states);
      const crates = getChild<THREE.InstancedMesh>(fx, 'destruct_crates');
      const drums = getChild<THREE.InstancedMesh>(fx, 'destruct_drums');
      const crateSetMatrix = vi.spyOn(crates, 'setMatrixAt');
      const drumSetMatrix = vi.spyOn(drums, 'setMatrixAt');

      // Second identical frame with burning drum re-uploads ONLY the drum batch.
      fx.setDestructibles(states);
      expect(crateSetMatrix).not.toHaveBeenCalled();
      expect(drumSetMatrix).toHaveBeenCalledTimes(1);
      expect(drums.instanceMatrix.updateRanges).toEqual([{ start: 0, count: 16 }]);

      fx.setDebris([
        { kind: 'crate', x: 0, y: 1, z: 0, rx: 0, ry: 0, rz: 0, sx: 0.2, sy: 0.1, sz: 0.1, alpha: 1 }
      ]);
      const wood = getChild<THREE.InstancedMesh>(fx, 'debris_wood');
      expect(wood.instanceMatrix.updateRanges).toEqual([{ start: 0, count: 16 }]);
      if (wood.instanceColor !== null) {
        expect(wood.instanceColor.updateRanges).toEqual([{ start: 0, count: 3 }]);
      }

      fx.setExplosions([
        { id: 'ex-range', x: 0, y: 0.5, z: 0, radius: 3, progress: 0.2, kind: 'blast', intensity: 1 }
      ]);
      const puffs = getChild<THREE.InstancedMesh>(fx, 'blast_puffs');
      const waves = getChild<THREE.InstancedMesh>(fx, 'blast_shockwaves');
      const sparks = getChild<THREE.Points>(fx, 'blast_sparks');
      const posAttr = sparks.geometry.getAttribute('position') as THREE.BufferAttribute;
      expect(puffs.instanceMatrix.updateRanges).toEqual([{ start: 0, count: puffs.count * 16 }]);
      expect(waves.instanceMatrix.updateRanges).toEqual([{ start: 0, count: waves.count * 16 }]);
      expect(posAttr.updateRanges).toEqual([{ start: 0, count: sparks.geometry.drawRange.count * 3 }]);
    } finally {
      fx.dispose();
    }
  });
});
