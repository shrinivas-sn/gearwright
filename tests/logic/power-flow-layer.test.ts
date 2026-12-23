import * as THREE from 'three';
import { describe, expect, it } from 'vitest';

import { PowerFlowLayer } from '../../src/adapters/fx/power-flow.ts';

function firstInstanceZ(mesh: THREE.InstancedMesh): number {
  const matrix = new THREE.Matrix4();
  mesh.getMatrixAt(0, matrix);
  const pos = new THREE.Vector3();
  pos.setFromMatrixPosition(matrix);
  return pos.z;
}

describe('PowerFlowLayer', () => {
  it('places beads 0.45 m apart, advances them on update, and clears on empty set', () => {
    const scene = new THREE.Scene();
    const layer = new PowerFlowLayer(scene);
    const meshes = scene.children.filter(
      (child): child is THREE.InstancedMesh => child instanceof THREE.InstancedMesh
    );
    expect(meshes).toHaveLength(2);
    const rotationMesh = meshes[0]!;
    const pressureMesh = meshes[1]!;

    layer.set([
      {
        from: { x: 0, y: 1, z: 0 },
        to: { x: 0, y: 1, z: 0.9 },
        carrier: 'rotation'
      }
    ]);
    expect(rotationMesh.count).toBe(2);
    expect(pressureMesh.count).toBe(0);
    const z0 = firstInstanceZ(rotationMesh);

    layer.update(0.1);
    const z1 = firstInstanceZ(rotationMesh);
    expect(z1).toBeGreaterThan(z0);

    layer.set([]);
    expect(rotationMesh.count).toBe(0);
    expect(pressureMesh.count).toBe(0);

    layer.dispose();
  });
});
