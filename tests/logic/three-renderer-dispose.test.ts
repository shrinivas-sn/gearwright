import * as THREE from 'three';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const loadNormalizedPropGeometryMock = vi.fn();
const loadGltfCharacterMock = vi.fn();

vi.mock('../../src/adapters/gltf-props.ts', () => ({
  loadNormalizedPropGeometry: (...args: unknown[]) => loadNormalizedPropGeometryMock(...args)
}));

vi.mock('../../src/adapters/gltf-character.ts', () => ({
  loadGltfCharacter: (...args: unknown[]) => loadGltfCharacterMock(...args)
}));

import { ThreeRenderer } from '../../src/adapters/three-renderer.ts';
import type { PlayerBody } from '../../src/adapters/character-rig.ts';

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

beforeEach(() => {
  loadNormalizedPropGeometryMock.mockReset();
  loadGltfCharacterMock.mockReset();
});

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

  it('disposes late-resolving prop GLB geometries and skips scene mutation if dispose() races upgradePropModels()', async () => {
    const renderer = new ThreeRenderer();
    const internal = renderer as unknown as {
      scene: THREE.Scene | null;
      gearGeometry: THREE.BufferGeometry;
      weaponMesh: THREE.Mesh;
      regulatorCoreMesh: THREE.Mesh | null;
    };
    internal.scene = new THREE.Scene();

    const gearLoad = deferred<THREE.BufferGeometry | null>();
    const rifleLoad = deferred<THREE.BufferGeometry | null>();
    const regulatorLoad = deferred<THREE.BufferGeometry | null>();

    loadNormalizedPropGeometryMock.mockImplementation((url: string) => {
      if (url === '/gear.glb') return gearLoad.promise;
      if (url === '/rifle.glb') return rifleLoad.promise;
      if (url === '/regulator.glb') return regulatorLoad.promise;
      return Promise.resolve(null);
    });

    const originalGear = internal.gearGeometry;
    const originalWeaponGeom = internal.weaponMesh.geometry;

    const upgradePromise = renderer.upgradePropModels({
      gear: '/gear.glb',
      rifle: '/rifle.glb',
      regulator: '/regulator.glb'
    });

    // Wait until all GLB loads are genuinely in flight before disposing.
    await vi.waitFor(() => {
      expect(loadNormalizedPropGeometryMock).toHaveBeenCalledTimes(3);
    });
    renderer.dispose();

    const lateGear = new THREE.BoxGeometry(1, 1, 1);
    const lateRifle = new THREE.BoxGeometry(1, 1, 1);
    const lateRegulator = new THREE.BoxGeometry(1, 1, 1);
    const gearDispose = vi.spyOn(lateGear, 'dispose');
    const rifleDispose = vi.spyOn(lateRifle, 'dispose');
    const regulatorDispose = vi.spyOn(lateRegulator, 'dispose');

    gearLoad.resolve(lateGear);
    rifleLoad.resolve(lateRifle);
    regulatorLoad.resolve(lateRegulator);

    const loaded = await upgradePromise;

    expect(loaded).toBe(0);
    expect(gearDispose).toHaveBeenCalledTimes(1);
    expect(rifleDispose).toHaveBeenCalledTimes(1);
    expect(regulatorDispose).toHaveBeenCalledTimes(1);
    expect(internal.gearGeometry).toBe(originalGear);
    expect(internal.weaponMesh.geometry).toBe(originalWeaponGeom);
    expect(internal.regulatorCoreMesh).toBeNull();
  });

  it('disposes a late-resolving imported PlayerBody and does not throw if dispose() races upgradePlayerBody()', async () => {
    const renderer = new ThreeRenderer();
    const internal = renderer as unknown as {
      scene: THREE.Scene | null;
      body: PlayerBody;
    };
    internal.scene = new THREE.Scene();
    const initialBody = internal.body;

    const bodyLoad = deferred<PlayerBody | null>();
    loadGltfCharacterMock.mockImplementation(() => bodyLoad.promise);

    const upgradePromise = renderer.upgradePlayerBody('/worker.glb');

    // Wait until loadGltfCharacter is genuinely in flight before disposing.
    await vi.waitFor(() => {
      expect(loadGltfCharacterMock).toHaveBeenCalledTimes(1);
    });
    renderer.dispose();

    const disposeBody = vi.fn();
    const lateBody: PlayerBody = {
      object: new THREE.Group(),
      update: vi.fn(),
      facts: vi.fn(),
      dispose: disposeBody
    };
    bodyLoad.resolve(lateBody);

    await expect(upgradePromise).resolves.toBe(false);
    expect(disposeBody).toHaveBeenCalledTimes(1);
    expect(internal.body).toBe(initialBody);
  });

  it('returns early without loading if upgradePropModels() or upgradePlayerBody() is called after dispose()', async () => {
    const renderer = new ThreeRenderer();
    const internal = renderer as unknown as { scene: THREE.Scene | null };
    internal.scene = new THREE.Scene();
    renderer.dispose();

    await expect(renderer.upgradePropModels({ gear: '/gear.glb' })).resolves.toBe(0);
    await expect(renderer.upgradePlayerBody('/worker.glb')).resolves.toBe(false);
    expect(loadNormalizedPropGeometryMock).not.toHaveBeenCalled();
    expect(loadGltfCharacterMock).not.toHaveBeenCalled();
  });
});
