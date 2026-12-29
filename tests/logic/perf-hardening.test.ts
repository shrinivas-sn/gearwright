import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';

import { extractMergedGeometry } from '../../src/adapters/gltf-props.ts';
import { KinematicPhysics } from '../../src/adapters/kinematic-physics.ts';
import {
  applyCachedCameraThreat,
  applyCachedObjectiveStatus,
  cacheObjectiveNodes,
  cacheThreatNodes
} from '../../src/adapters/v4-assets.ts';
import { vec3 } from '../../src/core/vec3.ts';

describe('v5.0.0 perf & physics hardening', () => {
  it('extractMergedGeometry preserves index buffers for indexed-only GLTF sub-meshes', () => {
    const root = new THREE.Group();
    const boxA = new THREE.BoxGeometry(1, 1, 1);
    const boxB = new THREE.BoxGeometry(1, 1, 1);
    boxB.translate(2, 0, 0);
    expect(boxA.index).not.toBeNull();
    expect(boxB.index).not.toBeNull();

    root.add(new THREE.Mesh(boxA, new THREE.MeshBasicMaterial()));
    root.add(new THREE.Mesh(boxB, new THREE.MeshBasicMaterial()));

    const merged = extractMergedGeometry(root);
    expect(merged).not.toBeNull();
    expect(merged!.index).not.toBeNull();
    // 2 indexed BoxGeometries have 48 vertices (vs 72 if expanded to non-indexed).
    expect(merged!.getAttribute('position').count).toBe(48);
    expect(merged!.index!.count).toBe(72);

    boxA.dispose();
    boxB.dispose();
    merged!.dispose();
  });

  it('extractMergedGeometry safely expands to non-indexed when mixing indexed and non-indexed sub-meshes', () => {
    const root = new THREE.Group();
    const indexed = new THREE.BoxGeometry(1, 1, 1);
    const nonIndexed = new THREE.BoxGeometry(1, 1, 1).toNonIndexed();
    root.add(new THREE.Mesh(indexed, new THREE.MeshBasicMaterial()));
    root.add(new THREE.Mesh(nonIndexed, new THREE.MeshBasicMaterial()));

    const merged = extractMergedGeometry(root);
    expect(merged).not.toBeNull();
    expect(merged!.index).toBeNull();
    expect(merged!.getAttribute('position').count).toBe(72);

    indexed.dispose();
    nonIndexed.dispose();
    merged!.dispose();
  });

  it('cacheObjectiveNodes and cacheThreatNodes update emissives without traversing per frame', () => {
    const root = new THREE.Group();
    const ledMat = new THREE.MeshStandardMaterial({ emissive: new THREE.Color(0x000000) });
    const led = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.05, 0.05), ledMat);
    led.name = 'status_led';
    root.add(led);

    const objNodes = cacheObjectiveNodes(root);
    const traverseSpy = vi.spyOn(root, 'traverse');
    applyCachedObjectiveStatus(objNodes, 'done');
    applyCachedObjectiveStatus(objNodes, 'done');
    expect(traverseSpy).not.toHaveBeenCalled();
    expect(ledMat.emissive.getHex()).toBe(0x22ee77);

    const threatRoot = new THREE.Group();
    const head = new THREE.Group();
    head.name = 'camera_head';
    const camLedMat = new THREE.MeshStandardMaterial({ emissive: new THREE.Color(0x000000) });
    const camLed = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.05, 0.05), camLedMat);
    camLed.name = 'camera_led';
    head.add(camLed);
    threatRoot.add(head);

    const threatNodes = cacheThreatNodes(threatRoot);
    const threatTraverseSpy = vi.spyOn(threatRoot, 'traverse');
    applyCachedCameraThreat(threatNodes, 0.35, 0.8, false);
    applyCachedCameraThreat(threatNodes, 0.55, 0.8, false);
    expect(threatTraverseSpy).not.toHaveBeenCalled();
    expect(head.rotation.y).toBeCloseTo(0.55, 5);
    expect(camLedMat.emissive.getHex()).toBe(0xff3322);

    led.geometry.dispose();
    ledMat.dispose();
    camLed.geometry.dispose();
    camLedMat.dispose();
  });

  it('KinematicPhysics rayVsAabbNoAlloc reports nearest exit face normal instead of bogus +Y when origin is inside', () => {
    const physics = new KinematicPhysics();
    physics.setStaticColliders([{ min: vec3(-2, 0, -2), max: vec3(2, 4, 2) }]);

    // Inside box near the +X face (x = 1.9 vs max.x = 2.0): nearest face is +X, not +Y.
    const hit = physics.castRay(vec3(1.9, 2, 0), vec3(1, 0, 0), 5);
    expect(hit).not.toBeNull();
    expect(hit!.distance).toBe(0);
    expect(hit!.normal.x).toBe(1);
    expect(hit!.normal.y).toBe(0);
    expect(hit!.normal.z).toBe(0);
  });

  it('KinematicPhysics splits static and dynamic grids so updating carryables preserves static ray/overlap queries', () => {
    const physics = new KinematicPhysics();
    physics.setStaticColliders([
      { min: vec3(-20, -1, -20), max: vec3(20, 0, 20) },
      { min: vec3(10, 0, -2), max: vec3(11, 3, 2) }
    ]);

    // Update dynamic carryable multiple times.
    physics.setCarryableBoxes([
      { id: 'c1', center: vec3(2, 0.25, 0), halfExtents: vec3(0.25, 0.25, 0.25), yaw: 0 }
    ]);
    const dynHit1 = physics.castRayDynamic(vec3(0, 0.25, 0), vec3(1, 0, 0), 15);
    expect(dynHit1?.distance).toBeCloseTo(1.75, 4);

    // Move dynamic carryable away: long diagonal static ray still hits wall at x=10 via DDA.
    physics.setCarryableBoxes([
      { id: 'c1', center: vec3(-5, 0.25, -5), halfExtents: vec3(0.25, 0.25, 0.25), yaw: 0 }
    ]);
    const wallHit = physics.castRay(vec3(-10, 1, 0), vec3(1, 0, 0), 30);
    expect(wallHit?.distance).toBeCloseTo(20, 4);

    // Sub-mm dip below floor y=0 does not falsely block prone OBB.
    expect(physics.isProneBoxBlocked(vec3(0, -0.001, 0), 0)).toBe(false);
  });
});
