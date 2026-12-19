import * as THREE from 'three';
import { describe, expect, it } from 'vitest';

import {
  computeKeyLightShadowConfig,
  KEY_LIGHT_OFFSET,
  SHIPPED_SHADOW_BOUNDS
} from '../../src/adapters/three-renderer.ts';
import { SHIPPED_WORLD } from '../../src/levels/shipped-content.ts';

describe('ThreeRenderer directional shadow frustum', () => {
  it('encloses every shipped world collider corner and the Regulator core', () => {
    const config = computeKeyLightShadowConfig(SHIPPED_SHADOW_BOUNDS, KEY_LIGHT_OFFSET);

    let minX = Infinity;
    let minY = Infinity;
    let minZ = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    let maxZ = -Infinity;
    for (const c of SHIPPED_WORLD.colliders) {
      minX = Math.min(minX, c.min.x);
      minY = Math.min(minY, c.min.y);
      minZ = Math.min(minZ, c.min.z);
      maxX = Math.max(maxX, c.max.x);
      maxY = Math.max(maxY, c.max.y);
      maxZ = Math.max(maxZ, c.max.z);
    }
    // Include the floating Great Regulator core above the hub column (y ≈ 6.45, radius ≈ 1.3).
    maxY = Math.max(maxY, 7.8);

    const cam = new THREE.OrthographicCamera(
      config.left,
      config.right,
      config.top,
      config.bottom,
      config.near,
      config.far
    );
    cam.position.set(config.position.x, config.position.y, config.position.z);
    cam.up.set(0, 1, 0);
    cam.lookAt(config.target.x, config.target.y, config.target.z);
    cam.updateMatrixWorld(true);
    cam.updateProjectionMatrix();

    const corners: THREE.Vector3[] = [];
    for (const x of [minX, maxX]) {
      for (const y of [minY, maxY]) {
        for (const z of [minZ, maxZ]) {
          corners.push(new THREE.Vector3(x, y, z));
        }
      }
    }

    for (const corner of corners) {
      const view = corner.clone().applyMatrix4(cam.matrixWorldInverse);
      const dist = -view.z;
      expect(view.x).toBeGreaterThanOrEqual(config.left);
      expect(view.x).toBeLessThanOrEqual(config.right);
      expect(view.y).toBeGreaterThanOrEqual(config.bottom);
      expect(view.y).toBeLessThanOrEqual(config.top);
      expect(dist).toBeGreaterThanOrEqual(config.near);
      expect(dist).toBeLessThanOrEqual(config.far);
    }
  });
});
