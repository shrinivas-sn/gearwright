import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';

import { ThreeRenderer } from '../../src/adapters/three-renderer.ts';

function collectUniqueOwnedResources(renderer: ThreeRenderer): {
  geometries: Map<THREE.BufferGeometry, string[]>;
  materials: Map<THREE.Material, string[]>;
} {
  const geometries = new Map<THREE.BufferGeometry, string[]>();
  const materials = new Map<THREE.Material, string[]>();

  const recordGeometry = (geom: THREE.BufferGeometry, label: string) => {
    const labels = geometries.get(geom) ?? [];
    labels.push(label);
    geometries.set(geom, labels);
  };

  const recordMaterial = (mat: THREE.Material, label: string) => {
    const labels = materials.get(mat) ?? [];
    labels.push(label);
    materials.set(mat, labels);
  };

  const visitObject3D = (obj: THREE.Object3D, label: string) => {
    if (
      obj instanceof THREE.Mesh ||
      obj instanceof THREE.Line ||
      obj instanceof THREE.LineSegments ||
      obj instanceof THREE.InstancedMesh
    ) {
      if (obj.geometry instanceof THREE.BufferGeometry) {
        recordGeometry(obj.geometry, `${label}.geometry`);
      }
      if (Array.isArray(obj.material)) {
        obj.material.forEach((m, i) => {
          if (m instanceof THREE.Material) recordMaterial(m, `${label}.material[${i}]`);
        });
      } else if (obj.material instanceof THREE.Material) {
        recordMaterial(obj.material, `${label}.material`);
      }
    }
    obj.children.forEach((child, i) => visitObject3D(child, `${label}.children[${i}]`));
  };

  for (const [key, value] of Object.entries(renderer as unknown as Record<string, unknown>)) {
    // CharacterRig owns and disposes its own GPU resources via character.dispose().
    if (key === 'character' || key === 'body') continue;
    if (value instanceof THREE.BufferGeometry) {
      recordGeometry(value, key);
    } else if (value instanceof THREE.Material) {
      recordMaterial(value, key);
    } else if (value instanceof THREE.Object3D) {
      visitObject3D(value, key);
    }
  }

  return { geometries, materials };
}

describe('ThreeRenderer constructor resource disposal', () => {
  it('disposes every owned constructor geometry and material exactly once', () => {
    const renderer = new ThreeRenderer();
    const { geometries, materials } = collectUniqueOwnedResources(renderer);

    expect(geometries.size).toBeGreaterThan(0);
    expect(materials.size).toBeGreaterThan(0);

    const geomSpies = Array.from(geometries.entries()).map(([geom, labels]) => ({
      labels,
      spy: vi.spyOn(geom, 'dispose')
    }));
    const matSpies = Array.from(materials.entries()).map(([mat, labels]) => ({
      labels,
      spy: vi.spyOn(mat, 'dispose')
    }));

    renderer.dispose();

    const leakedGeoms = geomSpies.filter(({ spy }) => spy.mock.calls.length === 0).map(({ labels }) => labels.join('/'));
    const doubleDisposedGeoms = geomSpies
      .filter(({ spy }) => spy.mock.calls.length > 1)
      .map(({ labels, spy }) => `${labels.join('/')} (${spy.mock.calls.length}x)`);
    const leakedMats = matSpies.filter(({ spy }) => spy.mock.calls.length === 0).map(({ labels }) => labels.join('/'));
    const doubleDisposedMats = matSpies
      .filter(({ spy }) => spy.mock.calls.length > 1)
      .map(({ labels, spy }) => `${labels.join('/')} (${spy.mock.calls.length}x)`);

    expect(leakedGeoms).toEqual([]);
    expect(doubleDisposedGeoms).toEqual([]);
    expect(leakedMats).toEqual([]);
    expect(doubleDisposedMats).toEqual([]);
  });
});
