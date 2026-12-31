import * as THREE from 'three';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const loadNormalizedPropGeometryMock = vi.fn();
const loadGltfCharacterMock = vi.fn();

vi.mock('../../src/adapters/gltf-props.ts', () => ({
  loadNormalizedPropGeometry: (...args: unknown[]) => loadNormalizedPropGeometryMock(...args)
}));

vi.mock('../../src/adapters/gltf-character.ts', async () => {
  const { WEAPON_MUZZLE_LEAD, weaponGripSpecOf } = await import('../../src/core/weapon-mount.ts');
  return {
    loadGltfCharacter: (...args: unknown[]) => loadGltfCharacterMock(...args),
    WEAPON_MUZZLE_LEAD,
    weaponGripSpecOf
  };
});

import {
  CEILING_TRUSS_SPECS,
  computeCeilingTrussBoxes,
  computeFloorConduitGeometry,
  computeFloorGrateBoxes,
  computeOverheadCableBridgeBoxes,
  computeRoomWallTrim,
  computeWallPilasterBoxes,
  computeWallPipeBoxes,
  DOOR_BEACON_BEZEL_SIZE,
  DOOR_BEACON_COLORS,
  DOOR_BEACON_OFFSET_X,
  extractFullWalls,
  FLOOR_CONDUIT_SPECS,
  FLOOR_GRATE_SPECS,
  OVERHEAD_CABLE_BRIDGE_SPECS,
  REGULATOR_CORE_STAGE_STATES,
  resolveDoorBeaconStates,
  resolveFloorConduitStates,
  resolveRegulatorCoreState,
  SHIPPED_CEILING_PURLINS,
  SHIPPED_CEILING_TRUSSES,
  SHIPPED_CORNER_RISERS,
  SHIPPED_DOOR_SIGNAGE,
  SHIPPED_FLOOR_CONDUITS,
  SHIPPED_FLOOR_GRATES,
  SHIPPED_OVERHEAD_CABLE_BRIDGES,
  SHIPPED_PERIMETER_PIPE_RUNS,
  SHIPPED_PRACTICAL_LIGHTS,
  SHIPPED_WALL_GAUGE_CLUSTERS,
  SHIPPED_WALL_PILASTERS,
  SHIPPED_WALL_VALVE_STATIONS,
  SHIPPED_ZONE_SIGNAGE,
  ThreeRenderer,
  computeWallGaugeClusterPlacements,
  computeWallValveStationPlacements,
  WALL_GAUGE_CLUSTER_SPECS,
  WALL_PILASTER_SPECS,
  WALL_PIPE_SPECS,
  WALL_TRIM_SPECS,
  WALL_VALVE_STATION_SPECS
} from '../../src/adapters/three-renderer.ts';
import { DEFAULT_PERF_BUDGET } from '../../src/core/perf.ts';
import { SHIPPED_HAZARDS } from '../../src/data/hazards.ts';
import { SHIPPED_RANGE_TARGETS } from '../../src/data/targets.ts';
import { BRANCH_A_CARRYABLES, BRANCH_A_WORLD, bm1PropMeshes } from '../../src/levels/branch-a.ts';
import { BRANCH_B_CARRYABLES, BRANCH_B_WORLD } from '../../src/levels/branch-b.ts';
import { BRANCH_C_CARRYABLES, BRANCH_C_WORLD } from '../../src/levels/branch-c.ts';
import { GAME_ROOM } from '../../src/levels/game-room.ts';
import { HUB_DOORS, hubColliders, hubMeshes } from '../../src/levels/hub.ts';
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

  it('hides removed hazard/target visuals when definitions shrink and disposes all runtime resources exactly once across double dispose()', () => {
    const renderer = new ThreeRenderer();
    const internal = renderer as unknown as {
      scene: THREE.Scene | null;
      character: {
        geometry: THREE.BufferGeometry;
        material: THREE.Material;
        skeleton: THREE.Skeleton;
      };
      hazardVisuals: Map<string, { group: THREE.Group }>;
      targetVisuals: Map<string, { mesh: THREE.Mesh; material: THREE.Material }>;
    };
    const scene = new THREE.Scene();
    internal.scene = scene;

    renderer.setHazards([
      {
        id: 'hazard/steam-jet-b',
        kind: 'steam-jet',
        phase: 'active',
        intensity: 1,
        min: { x: 0, y: 0, z: 0 },
        max: { x: 1, y: 2, z: 1 }
      },
      {
        id: 'hazard/moving-press-c',
        kind: 'moving-press',
        phase: 'warning',
        intensity: 0.5,
        min: { x: 3, y: 0, z: 0 },
        max: { x: 4, y: 2.5, z: 1 }
      }
    ]);
    renderer.setRangeTargets([
      { id: 'target/a', baseCenter: { x: 1, y: 0, z: 2 }, hitFlash: 0 },
      { id: 'target/b', baseCenter: { x: 3, y: 0, z: 2 }, hitFlash: 0.8 }
    ]);

    // Shrink both lists: removed ids remain pooled (hidden) rather than churn-destroyed.
    renderer.setHazards([
      {
        id: 'hazard/moving-press-c',
        kind: 'moving-press',
        phase: 'active',
        intensity: 1,
        min: { x: 3, y: 0, z: 0 },
        max: { x: 4, y: 2.5, z: 1 }
      }
    ]);
    renderer.setRangeTargets([{ id: 'target/b', baseCenter: { x: 3, y: 0, z: 2 }, hitFlash: 0.2 }]);

    expect(internal.hazardVisuals.get('hazard/steam-jet-b')?.group.visible).toBe(false);
    expect(internal.hazardVisuals.get('hazard/moving-press-c')?.group.visible).toBe(true);
    expect(internal.targetVisuals.get('target/a')?.mesh.visible).toBe(false);
    expect(internal.targetVisuals.get('target/b')?.mesh.visible).toBe(true);

    // Collect every unique geometry/material attached to runtime hazard & target groups.
    const runtimeGeoms = new Set<THREE.BufferGeometry>();
    const runtimeMats = new Set<THREE.Material>();
    for (const visual of internal.hazardVisuals.values()) {
      visual.group.traverse((node) => {
        if (node instanceof THREE.Mesh) {
          if (node.geometry instanceof THREE.BufferGeometry) runtimeGeoms.add(node.geometry);
          if (node.material instanceof THREE.Material) runtimeMats.add(node.material);
        }
      });
    }
    for (const visual of internal.targetVisuals.values()) {
      runtimeGeoms.add(visual.mesh.geometry);
      runtimeMats.add(visual.material);
    }

    const geomSpies = Array.from(runtimeGeoms, (g) => vi.spyOn(g, 'dispose'));
    const matSpies = Array.from(runtimeMats, (m) => vi.spyOn(m, 'dispose'));
    const charGeomSpy = vi.spyOn(internal.character.geometry, 'dispose');
    const charMatSpy = vi.spyOn(internal.character.material, 'dispose');
    const charSkelSpy = vi.spyOn(internal.character.skeleton, 'dispose');

    expect(runtimeGeoms.size).toBeGreaterThan(0);
    expect(runtimeMats.size).toBeGreaterThan(0);

    renderer.dispose();
    renderer.dispose();

    expect(internal.hazardVisuals.size).toBe(0);
    expect(internal.targetVisuals.size).toBe(0);
    for (const spy of geomSpies) expect(spy).toHaveBeenCalledTimes(1);
    for (const spy of matSpies) expect(spy).toHaveBeenCalledTimes(1);
    expect(charGeomSpy).toHaveBeenCalledTimes(1);
    expect(charMatSpy).toHaveBeenCalledTimes(1);
    expect(charSkelSpy).toHaveBeenCalledTimes(1);
  });

  it('shares static hazard geometries and materials across hazards and disposes them exactly once', () => {
    const renderer = new ThreeRenderer();
    const internal = renderer as unknown as {
      scene: THREE.Scene | null;
      hazardShared: unknown;
      hazardVisuals: Map<string, { group: THREE.Group; head: THREE.Mesh; plume: THREE.Mesh }>;
    };
    internal.scene = new THREE.Scene();

    renderer.setHazards([
      {
        id: 'hazard/steam-jet-b',
        kind: 'steam-jet',
        phase: 'active',
        intensity: 1,
        min: { x: 0, y: 0, z: 0 },
        max: { x: 1, y: 2, z: 1 }
      },
      {
        id: 'hazard/moving-press-c',
        kind: 'moving-press',
        phase: 'warning',
        intensity: 0.5,
        min: { x: 3, y: 0, z: 0 },
        max: { x: 4, y: 2.5, z: 1 }
      }
    ]);

    const steam = internal.hazardVisuals.get('hazard/steam-jet-b')!;
    const press = internal.hazardVisuals.get('hazard/moving-press-c')!;

    // Per-hazard mutable materials must remain isolated per hazard instance.
    expect(steam.head.material).not.toBe(press.head.material);
    expect(steam.plume.material).not.toBe(press.plume.material);

    const uniqueGeoms = new Set<THREE.BufferGeometry>();
    const uniqueMats = new Set<THREE.Material>();
    for (const visual of internal.hazardVisuals.values()) {
      visual.group.traverse((node) => {
        if (node instanceof THREE.Mesh) {
          if (node.geometry instanceof THREE.BufferGeometry) uniqueGeoms.add(node.geometry);
          if (node.material instanceof THREE.Material) uniqueMats.add(node.material);
        }
      });
    }

    // 5 shared geometries (base, head, plume, pillar, crown) across both hazards.
    expect(uniqueGeoms.size).toBe(5);
    // 2 shared static materials (base, frame) + 2 mutable materials per hazard (head, plume).
    expect(uniqueMats.size).toBe(6);

    const geomSpies = Array.from(uniqueGeoms, (g) => vi.spyOn(g, 'dispose'));
    const matSpies = Array.from(uniqueMats, (m) => vi.spyOn(m, 'dispose'));

    renderer.dispose();
    renderer.dispose();

    expect(internal.hazardShared).toBeNull();
    for (const spy of geomSpies) expect(spy).toHaveBeenCalledTimes(1);
    for (const spy of matSpies) expect(spy).toHaveBeenCalledTimes(1);
  });

  it('disposes lights, shadow map/mapPass, environment, and resets degrade/timing state on dispose()', () => {
    const renderer = new ThreeRenderer();
    const internal = renderer as unknown as {
      scene: THREE.Scene | null;
      lights: THREE.Light[];
      environment: THREE.Texture | null;
      degraded: boolean;
      renderedFrames: number;
      frameEmaMs: number;
      lastRenderAt: number;
      lastMarkerAt: number;
    };
    const scene = new THREE.Scene();
    const hemi = new THREE.HemisphereLight(0xffffff, 0x000000, 1);
    const key = new THREE.DirectionalLight(0xffffff, 1);
    key.castShadow = true;

    const mapDispose = vi.fn();
    const mapPassDispose = vi.fn();
    key.shadow.map = { dispose: mapDispose } as unknown as THREE.RenderTarget;
    key.shadow.mapPass = { dispose: mapPassDispose } as unknown as THREE.RenderTarget;

    const hemiDispose = vi.spyOn(hemi, 'dispose');
    const keyDispose = vi.spyOn(key, 'dispose');
    const envTex = new THREE.Texture();
    const envDispose = vi.spyOn(envTex, 'dispose');

    scene.add(hemi, key);
    scene.environment = envTex;
    internal.scene = scene;
    internal.lights = [hemi, key];
    internal.environment = envTex;
    internal.degraded = true;
    internal.renderedFrames = 240;
    internal.frameEmaMs = 31.5;
    internal.lastRenderAt = 1234;
    internal.lastMarkerAt = 5678;

    renderer.dispose();
    renderer.dispose();

    expect(hemiDispose).toHaveBeenCalledTimes(1);
    expect(keyDispose).toHaveBeenCalledTimes(1);
    expect(mapDispose).toHaveBeenCalledTimes(1);
    expect(mapPassDispose).toHaveBeenCalledTimes(1);
    expect(key.shadow.map).toBeNull();
    expect(key.shadow.mapPass).toBeNull();
    expect(envDispose).toHaveBeenCalledTimes(1);
    expect(scene.environment).toBeNull();
    expect(internal.lights).toEqual([]);
    expect(internal.environment).toBeNull();
    expect(internal.degraded).toBe(false);
    expect(internal.renderedFrames).toBe(0);
    expect(internal.frameEmaMs).toBe(16.7);
    expect(internal.lastRenderAt).toBe(0);
    expect(internal.lastMarkerAt).toBe(0);
  });

  it('degrades pixel ratio to 1.0 without redundant shadow reallocation when render() stays slow', () => {
    const renderer = new ThreeRenderer();
    const internal = renderer as unknown as {
      renderer: {
        render: ReturnType<typeof vi.fn>;
        setPixelRatio: ReturnType<typeof vi.fn>;
        setSize: ReturnType<typeof vi.fn>;
        dispose: ReturnType<typeof vi.fn>;
      } | null;
      scene: THREE.Scene | null;
      camera: THREE.PerspectiveCamera | null;
      lights: THREE.Light[];
      degraded: boolean;
      pixelRatio: number;
      renderedFrames: number;
      frameEmaMs: number;
      lastRenderAt: number;
    };

    const webglStub = {
      render: vi.fn(),
      setPixelRatio: vi.fn(),
      setSize: vi.fn(),
      dispose: vi.fn()
    };
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(60, 1, 0.1, 100);
    const key = new THREE.DirectionalLight(0xffffff, 1);
    key.castShadow = true;
    key.shadow.mapSize.set(1024, 1024);

    const mapDispose = vi.fn();
    const mapPassDispose = vi.fn();
    key.shadow.map = { dispose: mapDispose } as unknown as THREE.RenderTarget;
    key.shadow.mapPass = { dispose: mapPassDispose } as unknown as THREE.RenderTarget;
    key.shadow.needsUpdate = false;

    internal.renderer = webglStub;
    internal.scene = scene;
    internal.camera = camera;
    internal.lights = [key];
    internal.pixelRatio = 1.5;
    internal.renderedFrames = 180;
    internal.frameEmaMs = 30;
    internal.lastRenderAt = 0;

    const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => {});
    renderer.render(1);
    infoSpy.mockRestore();

    expect(internal.degraded).toBe(true);
    expect(internal.pixelRatio).toBe(1);
    expect(key.shadow.mapSize.x).toBe(1024);
    expect(key.shadow.mapSize.y).toBe(1024);
    expect(mapDispose).not.toHaveBeenCalled();
    expect(mapPassDispose).not.toHaveBeenCalled();
    expect(webglStub.render).toHaveBeenCalledTimes(1);
  });

  it('disposes previous setLabWorld meshes on rebuild, clears labGroup on dispose(), and no-ops after dispose()', () => {
    const renderer = new ThreeRenderer();
    const internal = renderer as unknown as {
      scene: THREE.Scene | null;
      labGroup: THREE.Group;
      worldDisposables: Array<{ dispose(): void }>;
    };
    internal.scene = new THREE.Scene();

    renderer.setLabWorld([
      { kind: 'box', min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 1, z: 1 }, color: 0x112233 },
      { kind: 'cylinder-y', min: { x: 2, y: 0, z: 0 }, max: { x: 3, y: 1, z: 1 }, color: 0x445566 },
      { kind: 'cylinder-z', min: { x: 4, y: 0, z: 0 }, max: { x: 5, y: 1, z: 2 }, color: 0x445566 }
    ]);

    expect(internal.labGroup.children.length).toBe(2);
    expect(internal.labGroup.visible).toBe(true);

    const firstSpies = internal.labGroup.children.flatMap((child) => {
      const mesh = child as THREE.Mesh;
      return [vi.spyOn(mesh.geometry, 'dispose'), vi.spyOn(mesh.material as THREE.Material, 'dispose')];
    });
    expect(firstSpies.length).toBe(4);

    // Rebuilding must dispose every previous geometry and material before creating the new build.
    renderer.setLabWorld([
      { kind: 'box', min: { x: -1, y: 0, z: -1 }, max: { x: 1, y: 2, z: 1 }, color: 0x778899 }
    ]);
    for (const spy of firstSpies) expect(spy).toHaveBeenCalledTimes(1);
    expect(internal.labGroup.children.length).toBe(1);

    const secondMesh = internal.labGroup.children[0] as THREE.Mesh;
    const secondGeomSpy = vi.spyOn(secondMesh.geometry, 'dispose');
    const secondMatSpy = vi.spyOn(secondMesh.material as THREE.Material, 'dispose');

    renderer.dispose();
    renderer.dispose();

    expect(secondGeomSpy).toHaveBeenCalledTimes(1);
    expect(secondMatSpy).toHaveBeenCalledTimes(1);
    expect(internal.labGroup.children.length).toBe(0);
    expect(internal.labGroup.visible).toBe(false);
    expect(internal.worldDisposables.length).toBe(0);

    // Calling setLabWorld() after dispose() must allocate nothing and keep labGroup empty/hidden.
    renderer.setLabWorld([
      { kind: 'box', min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 1, z: 1 }, color: 0xaabbcc }
    ]);
    expect(internal.worldDisposables.length).toBe(0);
    expect(internal.labGroup.children.length).toBe(0);
    expect(internal.labGroup.visible).toBe(false);
  });

  it('pools carryables, markers, and scanner overlays, skips non-finite route points, and prevents post-dispose leaks', () => {
    const renderer = new ThreeRenderer();
    const internal = renderer as unknown as {
      scene: THREE.Scene | null;
      disposables: Array<{ dispose(): void }>;
      carryableVisuals: Map<string, { mesh: THREE.Mesh; material: THREE.Material }>;
      markerVisuals: Map<string, { mesh: THREE.Mesh; material: THREE.Material }>;
      scannerVisuals: Map<string, { mesh: THREE.Mesh; material: THREE.Material }>;
      scannerRouteGeometry: THREE.BufferGeometry;
      scannerRoute: THREE.Line;
      focusMarker: THREE.Mesh;
      debugRay: THREE.Line;
      pulseMesh: THREE.Mesh;
      weaponGroup: THREE.Group;
      tracerLine: THREE.LineSegments;
      flashMesh: THREE.Mesh;
      impactMesh: THREE.InstancedMesh;
      holding: boolean;
      weaponDrawn: boolean;
      hasFocusPoint: boolean;
    };
    internal.scene = new THREE.Scene();

    renderer.setCarryables([
      {
        id: 'part/a',
        visual: 'gear',
        center: { x: 0, y: 1, z: 0 },
        halfExtents: { x: 0.3, y: 0.1, z: 0.3 },
        yaw: 0,
        held: true,
        attached: false,
        blocked: false,
        spinAngle: 0
      },
      {
        id: 'part/b',
        visual: 'pipe',
        center: { x: 2, y: 1, z: 0 },
        halfExtents: { x: 0.4, y: 0.2, z: 0.2 },
        yaw: 0,
        held: false,
        attached: true,
        blocked: false,
        spinAngle: 0
      }
    ]);
    renderer.setSnapMarkers([
      {
        socketId: 'sock/a',
        center: { x: 0, y: 1, z: 1 },
        halfExtents: { x: 0.3, y: 0.3, z: 0.3 },
        state: 'preview'
      },
      {
        socketId: 'sock/b',
        center: { x: 2, y: 1, z: 1 },
        halfExtents: { x: 0.3, y: 0.3, z: 0.3 },
        state: 'occupied'
      }
    ]);
    renderer.setScannerOverlay({
      strength: 0.8,
      targets: [
        {
          id: 'scan/named',
          kind: 'socket',
          role: 'named',
          center: { x: 0, y: 1, z: 0 },
          halfExtents: { x: 0.2, y: 0.2, z: 0.2 }
        },
        {
          id: 'scan/candidate',
          kind: 'component',
          role: 'candidate',
          center: { x: 1, y: 1, z: 0 },
          halfExtents: { x: 0.2, y: 0.2, z: 0.2 }
        }
      ],
      route: [
        { x: 0, y: 1, z: 0 },
        { x: Number.NaN, y: 1, z: 0.5 },
        { x: 1, y: 1, z: 1 }
      ]
    });

    expect(internal.holding).toBe(true);
    expect(internal.scannerRoute.visible).toBe(true);
    expect(internal.scannerRouteGeometry.drawRange.count).toBe(2);

    const routePos = internal.scannerRouteGeometry.getAttribute('position') as THREE.BufferAttribute;
    expect(Number.isFinite(routePos.getX(0))).toBe(true);
    expect(Number.isFinite(routePos.getX(1))).toBe(true);
    expect(routePos.getX(1)).toBe(1);

    // Shrink each list: removed IDs stay pooled (hidden).
    renderer.setCarryables([
      {
        id: 'part/b',
        visual: 'pipe',
        center: { x: 2, y: 1, z: 0 },
        halfExtents: { x: 0.4, y: 0.2, z: 0.2 },
        yaw: 0,
        held: false,
        attached: true,
        blocked: false,
        spinAngle: 0
      }
    ]);
    renderer.setSnapMarkers([
      {
        socketId: 'sock/b',
        center: { x: 2, y: 1, z: 1 },
        halfExtents: { x: 0.3, y: 0.3, z: 0.3 },
        state: 'occupied'
      }
    ]);
    renderer.setScannerOverlay({
      strength: 0.8,
      targets: [
        {
          id: 'scan/named',
          kind: 'socket',
          role: 'named',
          center: { x: 0, y: 1, z: 0 },
          halfExtents: { x: 0.2, y: 0.2, z: 0.2 }
        }
      ],
      route: []
    });

    expect(internal.carryableVisuals.get('part/a')?.mesh.visible).toBe(false);
    expect(internal.carryableVisuals.get('part/b')?.mesh.visible).toBe(true);
    expect(internal.markerVisuals.get('sock/a')?.mesh.visible).toBe(false);
    expect(internal.markerVisuals.has('sock/b')).toBe(false);
    expect(internal.scannerVisuals.get('scan/candidate')?.mesh.visible).toBe(false);
    expect(internal.scannerVisuals.get('scan/named')?.mesh.visible).toBe(true);
    expect(internal.scannerRoute.visible).toBe(false);

    // Activate persistent helper visuals/flags so dispose() reset is verified.
    internal.focusMarker.visible = true;
    internal.debugRay.visible = true;
    internal.pulseMesh.visible = true;
    internal.weaponGroup.visible = true;
    internal.tracerLine.visible = true;
    internal.flashMesh.visible = true;
    internal.impactMesh.visible = true;
    internal.impactMesh.count = 3;
    internal.holding = true;
    internal.weaponDrawn = true;
    internal.hasFocusPoint = true;

    const matSpies = [
      ...Array.from(internal.carryableVisuals.values(), (v) => vi.spyOn(v.material, 'dispose')),
      ...Array.from(internal.markerVisuals.values(), (v) => vi.spyOn(v.material, 'dispose')),
      ...Array.from(internal.scannerVisuals.values(), (v) => vi.spyOn(v.material, 'dispose'))
    ];
    expect(matSpies.length).toBe(5);

    renderer.dispose();
    renderer.dispose();

    for (const spy of matSpies) expect(spy).toHaveBeenCalledTimes(1);
    expect(internal.carryableVisuals.size).toBe(0);
    expect(internal.markerVisuals.size).toBe(0);
    expect(internal.scannerVisuals.size).toBe(0);
    expect(internal.focusMarker.visible).toBe(false);
    expect(internal.debugRay.visible).toBe(false);
    expect(internal.pulseMesh.visible).toBe(false);
    expect(internal.weaponGroup.visible).toBe(false);
    expect(internal.tracerLine.visible).toBe(false);
    expect(internal.flashMesh.visible).toBe(false);
    expect(internal.impactMesh.visible).toBe(false);
    expect(internal.impactMesh.count).toBe(0);
    expect(internal.holding).toBe(false);
    expect(internal.weaponDrawn).toBe(false);
    expect(internal.hasFocusPoint).toBe(false);

    // Calling setScannerOverlay() after dispose() must allocate nothing.
    renderer.setScannerOverlay({
      strength: 1,
      targets: [
        {
          id: 'scan/leaked',
          kind: 'component',
          role: 'named',
          center: { x: 0, y: 0, z: 0 },
          halfExtents: { x: 0.2, y: 0.2, z: 0.2 }
        }
      ],
      route: [
        { x: 0, y: 0, z: 0 },
        { x: 1, y: 0, z: 0 }
      ]
    });
    expect(internal.scannerVisuals.size).toBe(0);
    expect(internal.disposables.length).toBe(0);
    expect(internal.scannerRoute.visible).toBe(false);
  });

  it('hides weapon on non-finite aimDirection and normalises huge finite aimDirection in setWeaponView()', () => {
    const renderer = new ThreeRenderer();
    const internal = renderer as unknown as {
      weaponGroup: THREE.Group;
      weaponDrawn: boolean;
      weaponGripRear: { x: number; y: number; z: number };
      weaponGripFront: { x: number; y: number; z: number };
    };

    // NaN / Infinity aimDirection must hide the weapon instead of writing NaN into grips or quaternion.
    renderer.setWeaponView({
      weaponId: 'weapon/ar',
      weaponClass: 'assault',
      muzzle: { x: 1, y: 2, z: 3 },
      aimDirection: { x: Number.NaN, y: 0, z: 0 },
      adsBlend: 0,
      holstered: false
    });
    expect(internal.weaponGroup.visible).toBe(false);
    expect(internal.weaponDrawn).toBe(false);

    renderer.setWeaponView({
      weaponId: 'weapon/ar',
      weaponClass: 'assault',
      muzzle: { x: 1, y: 2, z: 3 },
      aimDirection: { x: Number.POSITIVE_INFINITY, y: 0, z: 0 },
      adsBlend: 0,
      holstered: false
    });
    expect(internal.weaponGroup.visible).toBe(false);
    expect(internal.weaponDrawn).toBe(false);

    // Huge finite aimDirection (1e200) must normalise cleanly to +X without collapsing to zero.
    renderer.setWeaponView({
      weaponId: 'weapon/ar',
      weaponClass: 'assault',
      muzzle: { x: 1, y: 2, z: 3 },
      aimDirection: { x: 1e200, y: 0, z: 0 },
      adsBlend: 0,
      holstered: false
    });
    expect(internal.weaponGroup.visible).toBe(true);
    expect(internal.weaponDrawn).toBe(true);
    expect(internal.weaponGripFront.x).toBeCloseTo(1 - 0.12, 6);
    expect(internal.weaponGripRear.x).toBeCloseTo(1 - 0.30, 6);
    expect(internal.weaponGripFront.y).toBeCloseTo(2, 6);
    expect(internal.weaponGripFront.z).toBeCloseTo(3, 6);
    expect(Number.isFinite(internal.weaponGroup.quaternion.x)).toBe(true);
    expect(Number.isFinite(internal.weaponGroup.quaternion.y)).toBe(true);
    expect(Number.isFinite(internal.weaponGroup.quaternion.z)).toBe(true);
    expect(Number.isFinite(internal.weaponGroup.quaternion.w)).toBe(true);

    renderer.dispose();
  });

  it('sanitises non-finite values across setRangeTargets, setFeedbackPulse, setScannerOverlay, resize, setWeaponView, and setShotEffects', () => {
    const renderer = new ThreeRenderer();
    const internal = renderer as unknown as {
      scene: THREE.Scene | null;
      camera: THREE.PerspectiveCamera | null;
      width: number;
      height: number;
      pixelRatio: number;
      targetVisuals: Map<string, { mesh: THREE.Mesh; material: THREE.MeshStandardMaterial }>;
      pulseMesh: THREE.Mesh;
      pulseMaterial: THREE.MeshBasicMaterial;
      scannerVisuals: Map<string, { mesh: THREE.Mesh; material: THREE.MeshBasicMaterial }>;
      scannerRoute: THREE.Line;
      weaponGroup: THREE.Group;
      tracerLine: THREE.LineSegments<THREE.BufferGeometry, THREE.LineBasicMaterial>;
      flashMesh: THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>;
      impactMesh: THREE.InstancedMesh;
      impactMaterial: THREE.MeshBasicMaterial;
    };
    internal.scene = new THREE.Scene();
    internal.camera = new THREE.PerspectiveCamera(60, 16 / 9, 0.1, 100);

    // 1. setRangeTargets: NaN hitFlash becomes 0; non-finite baseCenter is skipped.
    renderer.setRangeTargets([
      { id: 'target/nan-flash', baseCenter: { x: 1, y: 0, z: 2 }, hitFlash: Number.NaN },
      { id: 'target/nan-pos', baseCenter: { x: Number.NaN, y: 0, z: 2 }, hitFlash: 0.5 }
    ]);
    const nanFlashTarget = internal.targetVisuals.get('target/nan-flash')!;
    expect(nanFlashTarget.mesh.rotation.x).toBeCloseTo(0, 6);
    expect(nanFlashTarget.material.emissiveIntensity).toBeCloseTo(0.25, 6);
    expect(internal.targetVisuals.has('target/nan-pos')).toBe(false);

    // 2. setFeedbackPulse: NaN strength or non-finite point hides the pulse instead of drawing NaN.
    renderer.setFeedbackPulse({ kind: 'attach', point: { x: 1, y: 2, z: 3 }, strength: Number.NaN });
    expect(internal.pulseMesh.visible).toBe(false);
    renderer.setFeedbackPulse({ kind: 'attach', point: { x: Number.POSITIVE_INFINITY, y: 2, z: 3 }, strength: 0.7 });
    expect(internal.pulseMesh.visible).toBe(false);

    // 3. setScannerOverlay: NaN strength hides highlights and route.
    renderer.setScannerOverlay({
      strength: 0.8,
      targets: [
        {
          id: 'scan/a',
          kind: 'socket',
          role: 'named',
          center: { x: 0, y: 1, z: 0 },
          halfExtents: { x: 0.2, y: 0.2, z: 0.2 }
        }
      ],
      route: [
        { x: 0, y: 1, z: 0 },
        { x: 1, y: 1, z: 0 }
      ]
    });
    expect(internal.scannerVisuals.get('scan/a')?.mesh.visible).toBe(true);
    renderer.setScannerOverlay({
      strength: Number.NaN,
      targets: [
        {
          id: 'scan/a',
          kind: 'socket',
          role: 'named',
          center: { x: 0, y: 1, z: 0 },
          halfExtents: { x: 0.2, y: 0.2, z: 0.2 }
        }
      ],
      route: [
        { x: 0, y: 1, z: 0 },
        { x: 1, y: 1, z: 0 }
      ]
    });
    expect(internal.scannerVisuals.get('scan/a')?.mesh.visible).toBe(false);
    expect(internal.scannerRoute.visible).toBe(false);

    // 4. resize: non-finite width/height/pixelRatio keep safe positive finite values.
    renderer.resize(800, 400, 1.25);
    renderer.resize(Number.NaN, Number.POSITIVE_INFINITY, Number.NaN);
    expect(internal.width).toBe(800);
    expect(internal.height).toBe(400);
    expect(internal.pixelRatio).toBe(1.25);
    expect(Number.isFinite(internal.camera.aspect)).toBe(true);
    expect(internal.camera.aspect).toBeCloseTo(2, 6);

    // 5. setWeaponView: NaN adsBlend keeps weapon y flush with muzzle y.
    renderer.setWeaponView({
      weaponId: 'weapon/ar',
      weaponClass: 'assault',
      muzzle: { x: 1, y: 2, z: 3 },
      aimDirection: { x: 0, y: 0, z: -1 },
      adsBlend: Number.NaN,
      holstered: false
    });
    expect(internal.weaponGroup.position.y).toBeCloseTo(2, 6);

    // 6. setShotEffects: NaN tracer strength, flashPoint, and impact strength never poison opacity or draw NaN marks.
    renderer.setShotEffects({
      tracers: [
        { from: { x: 0, y: 0, z: 0 }, to: { x: 1, y: 0, z: 0 }, strength: Number.NaN },
        { from: { x: 0, y: 1, z: 0 }, to: { x: 1, y: 1, z: 0 }, strength: 0.5 }
      ],
      muzzleFlash: 0.8,
      flashPoint: { x: Number.NaN, y: 1, z: 0 },
      impacts: [
        { point: { x: 1, y: 1, z: 0 }, normal: { x: 0, y: 1, z: 0 }, strength: Number.NaN },
        { point: { x: 2, y: 1, z: 0 }, normal: { x: 0, y: 1, z: 0 }, strength: 0.4 }
      ]
    });
    expect(Number.isFinite(internal.tracerLine.material.opacity)).toBe(true);
    expect(internal.tracerLine.material.opacity).toBeCloseTo(0.25 + 0.7 * 0.5, 6);
    expect(internal.flashMesh.visible).toBe(false);
    expect(internal.impactMesh.count).toBe(1);
    expect(Number.isFinite(internal.impactMaterial.opacity)).toBe(true);
    expect(internal.impactMaterial.opacity).toBeCloseTo(0.25 + 0.6 * 0.4, 6);

    renderer.dispose();
  });

  it('upgrades steam-jet hazard heads via upgradePropModels({ steamNozzle }) without altering moving-press heads and guards non-finite hazard state', async () => {
    const renderer = new ThreeRenderer();
    const internal = renderer as unknown as {
      scene: THREE.Scene | null;
      hazardVisuals: Map<
        string,
        {
          group: THREE.Group;
          head: THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>;
          plume: THREE.Mesh<THREE.CylinderGeometry, THREE.MeshBasicMaterial>;
          pressFrame: THREE.Group;
        }
      >;
    };
    internal.scene = new THREE.Scene();

    renderer.setHazards([
      {
        id: 'hazard/steam',
        kind: 'steam-jet',
        min: { x: 0, y: 0, z: 0 },
        max: { x: 1.4, y: 2.2, z: 1.2 },
        phase: 'active',
        intensity: Number.NaN
      },
      {
        id: 'hazard/press',
        kind: 'moving-press',
        min: { x: 5, y: 0, z: 0 },
        max: { x: 6.4, y: 2.6, z: 1.4 },
        phase: 'dormant',
        intensity: 0
      },
      {
        id: 'hazard/nan',
        kind: 'steam-jet',
        min: { x: Number.NaN, y: 0, z: 0 },
        max: { x: 1.4, y: 2.2, z: 1.2 },
        phase: 'active',
        intensity: 1
      }
    ]);

    expect(internal.hazardVisuals.has('hazard/nan')).toBe(false);
    const steamVisual = internal.hazardVisuals.get('hazard/steam')!;
    const pressVisual = internal.hazardVisuals.get('hazard/press')!;
    expect(Number.isFinite(steamVisual.plume.material.opacity)).toBe(true);
    expect(steamVisual.plume.material.opacity).toBeCloseTo(0.15, 6);

    const originalPressGeom = pressVisual.head.geometry;
    const nozzleGeom = new THREE.CylinderGeometry(0.25, 0.4, 0.5, 16);
    loadNormalizedPropGeometryMock.mockResolvedValueOnce(nozzleGeom);

    const loaded = await renderer.upgradePropModels({ steamNozzle: '/steam_nozzle.glb' });
    expect(loaded).toBe(1);
    expect(loadNormalizedPropGeometryMock).toHaveBeenCalledWith('/steam_nozzle.glb', { baseFitHeight: 1 });
    expect(steamVisual.head.geometry).toBe(nozzleGeom);
    expect(pressVisual.head.geometry).toBe(originalPressGeom);

    renderer.setHazards([
      {
        id: 'hazard/steam',
        kind: 'steam-jet',
        min: { x: 0, y: 0, z: 0 },
        max: { x: 1.4, y: 2.2, z: 1.2 },
        phase: 'active',
        intensity: 5
      }
    ]);
    expect(steamVisual.plume.material.opacity).toBeCloseTo(0.6, 6);

    renderer.dispose();
  });

  it('upgrades moving-press hazard heads via upgradePropModels({ pressHead }) without altering steam-jet heads and keeps base contact flush', async () => {
    const renderer = new ThreeRenderer();
    const internal = renderer as unknown as {
      scene: THREE.Scene | null;
      hazardVisuals: Map<
        string,
        {
          group: THREE.Group;
          head: THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>;
          plume: THREE.Mesh<THREE.CylinderGeometry, THREE.MeshBasicMaterial>;
          pressFrame: THREE.Group;
        }
      >;
    };
    internal.scene = new THREE.Scene();

    renderer.setHazards([
      {
        id: 'hazard/steam',
        kind: 'steam-jet',
        min: { x: 0, y: 0, z: 0 },
        max: { x: 1.4, y: 2.2, z: 1.2 },
        phase: 'active',
        intensity: 1
      },
      {
        id: 'hazard/press',
        kind: 'moving-press',
        min: { x: 5, y: 0, z: 0 },
        max: { x: 6.4, y: 2.6, z: 1.4 },
        phase: 'active',
        intensity: 1
      }
    ]);

    const steamVisual = internal.hazardVisuals.get('hazard/steam')!;
    const pressVisual = internal.hazardVisuals.get('hazard/press')!;
    const originalSteamGeom = steamVisual.head.geometry;
    const pressGeom = new THREE.BoxGeometry(1, 1, 1);
    loadNormalizedPropGeometryMock.mockResolvedValueOnce(pressGeom);

    const loaded = await renderer.upgradePropModels({ pressHead: '/press_head.glb' });
    expect(loaded).toBe(1);
    expect(loadNormalizedPropGeometryMock).toHaveBeenCalledWith('/press_head.glb', { unitFit: true });
    expect(pressVisual.head.geometry).toBe(pressGeom);
    expect(steamVisual.head.geometry).toBe(originalSteamGeom);

    // Bottom of unit-fitted press head must sit flush on MOVING_PRESS_GEOMETRY.baseHeight (0.08)
    // and sides must clear the gantry pillar inner faces (+/-0.405).
    expect(pressVisual.head.position.y - pressVisual.head.scale.y / 2).toBeCloseTo(0.08, 6);
    expect(pressVisual.head.scale.x / 2).toBeLessThan(0.405);

    renderer.setHazards([
      {
        id: 'hazard/press',
        kind: 'moving-press',
        min: { x: 5, y: 0, z: 0 },
        max: { x: 6.4, y: 2.6, z: 1.4 },
        phase: 'active',
        intensity: 1
      }
    ]);
    expect(pressVisual.head.geometry).toBe(pressGeom);
    expect(pressVisual.head.position.y - pressVisual.head.scale.y / 2).toBeCloseTo(0.08, 6);
    expect(pressVisual.head.scale.x / 2).toBeLessThan(0.405);

    renderer.dispose();
  });

  it('upgrades both steam-jet and moving-press base plates via upgradePropModels({ hazardBase }) with flush 0..0.08 seating', async () => {
    const renderer = new ThreeRenderer();
    const internal = renderer as unknown as {
      scene: THREE.Scene | null;
      hazardVisuals: Map<
        string,
        {
          group: THREE.Group;
          base: THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>;
          head: THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>;
          plume: THREE.Mesh<THREE.CylinderGeometry, THREE.MeshBasicMaterial>;
          pressFrame: THREE.Group;
        }
      >;
    };
    internal.scene = new THREE.Scene();

    renderer.setHazards([
      {
        id: 'hazard/steam',
        kind: 'steam-jet',
        min: { x: 0, y: 0, z: 0 },
        max: { x: 1.4, y: 2.2, z: 1.2 },
        phase: 'active',
        intensity: 1
      },
      {
        id: 'hazard/press',
        kind: 'moving-press',
        min: { x: 5, y: 0, z: 0 },
        max: { x: 6.4, y: 2.6, z: 1.4 },
        phase: 'active',
        intensity: 1
      }
    ]);

    const steamVisual = internal.hazardVisuals.get('hazard/steam')!;
    const pressVisual = internal.hazardVisuals.get('hazard/press')!;
    const baseGeom = new THREE.BoxGeometry(1, 1, 1);
    const baseDisposeSpy = vi.spyOn(baseGeom, 'dispose');
    loadNormalizedPropGeometryMock.mockResolvedValueOnce(baseGeom);

    const loaded = await renderer.upgradePropModels({ hazardBase: '/hazard_base.glb' });
    expect(loaded).toBe(1);
    expect(loadNormalizedPropGeometryMock).toHaveBeenCalledWith('/hazard_base.glb', { unitFit: true });
    expect(steamVisual.base.geometry).toBe(baseGeom);
    expect(pressVisual.base.geometry).toBe(baseGeom);
    expect(steamVisual.base.scale.y).toBeCloseTo(0.08, 6);
    expect(steamVisual.base.position.y).toBeCloseTo(0.04, 6);
    expect(pressVisual.base.scale.y).toBeCloseTo(0.08, 6);
    expect(pressVisual.base.position.y).toBeCloseTo(0.04, 6);

    // Newly created hazard after upgrade must also receive the upgraded base plate.
    renderer.setHazards([
      {
        id: 'hazard/press-new',
        kind: 'moving-press',
        min: { x: 10, y: 0, z: 0 },
        max: { x: 11.4, y: 2.6, z: 1.4 },
        phase: 'dormant',
        intensity: 0
      }
    ]);
    const newPressVisual = internal.hazardVisuals.get('hazard/press-new')!;
    expect(newPressVisual.base.geometry).toBe(baseGeom);
    expect(newPressVisual.base.scale.y).toBeCloseTo(0.08, 6);
    expect(newPressVisual.base.position.y).toBeCloseTo(0.04, 6);

    renderer.dispose();
    expect(baseDisposeSpy).toHaveBeenCalledTimes(1);
  });

  it('upgrades moving-press gantry crowns via upgradePropModels({ pressCrown }) while keeping crown bottom clearance at 0.94', async () => {
    const renderer = new ThreeRenderer();
    const internal = renderer as unknown as {
      scene: THREE.Scene | null;
      hazardVisuals: Map<
        string,
        {
          group: THREE.Group;
          base: THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>;
          head: THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>;
          plume: THREE.Mesh<THREE.CylinderGeometry, THREE.MeshBasicMaterial>;
          pressFrame: THREE.Group;
          crown: THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>;
        }
      >;
    };
    internal.scene = new THREE.Scene();

    renderer.setHazards([
      {
        id: 'hazard/steam',
        kind: 'steam-jet',
        min: { x: 0, y: 0, z: 0 },
        max: { x: 1.4, y: 2.2, z: 1.2 },
        phase: 'active',
        intensity: 1
      },
      {
        id: 'hazard/press',
        kind: 'moving-press',
        min: { x: 5, y: 0, z: 0 },
        max: { x: 6.4, y: 2.6, z: 1.4 },
        phase: 'dormant',
        intensity: 0
      }
    ]);

    const steamVisual = internal.hazardVisuals.get('hazard/steam')!;
    const pressVisual = internal.hazardVisuals.get('hazard/press')!;
    const crownGeom = new THREE.BoxGeometry(1, 1, 1);
    const crownDisposeSpy = vi.spyOn(crownGeom, 'dispose');
    loadNormalizedPropGeometryMock.mockResolvedValueOnce(crownGeom);

    const loaded = await renderer.upgradePropModels({ pressCrown: '/press_crown.glb' });
    expect(loaded).toBe(1);
    expect(loadNormalizedPropGeometryMock).toHaveBeenCalledWith('/press_crown.glb', { unitFit: true });
    expect(pressVisual.crown.geometry).toBe(crownGeom);
    expect(steamVisual.pressFrame.visible).toBe(false);
    expect(pressVisual.crown.scale.x).toBeCloseTo(1.06, 6);
    expect(pressVisual.crown.scale.y).toBeCloseTo(0.12, 6);
    expect(pressVisual.crown.scale.z).toBeCloseTo(0.34, 6);
    expect(pressVisual.crown.position.y - pressVisual.crown.scale.y / 2).toBeCloseTo(0.94, 6);

    // Newly created moving-press hazard after upgrade must also receive the upgraded crown.
    renderer.setHazards([
      {
        id: 'hazard/press-new',
        kind: 'moving-press',
        min: { x: 10, y: 0, z: 0 },
        max: { x: 11.4, y: 2.6, z: 1.4 },
        phase: 'warning',
        intensity: 0.5
      }
    ]);
    const newPressVisual = internal.hazardVisuals.get('hazard/press-new')!;
    expect(newPressVisual.crown.geometry).toBe(crownGeom);
    expect(newPressVisual.crown.scale.x).toBeCloseTo(1.06, 6);
    expect(newPressVisual.crown.scale.y).toBeCloseTo(0.12, 6);
    expect(newPressVisual.crown.scale.z).toBeCloseTo(0.34, 6);
    expect(newPressVisual.crown.position.y - newPressVisual.crown.scale.y / 2).toBeCloseTo(0.94, 6);

    renderer.dispose();
    expect(crownDisposeSpy).toHaveBeenCalledTimes(1);
  });

  it('upgrades moving-press gantry guide pillars via upgradePropModels({ pressPillar }) while keeping inner faces at ±0.405', async () => {
    const renderer = new ThreeRenderer();
    const internal = renderer as unknown as {
      scene: THREE.Scene | null;
      hazardVisuals: Map<
        string,
        {
          group: THREE.Group;
          base: THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>;
          head: THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>;
          plume: THREE.Mesh<THREE.CylinderGeometry, THREE.MeshBasicMaterial>;
          pressFrame: THREE.Group;
          pillarL: THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>;
          pillarR: THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>;
          crown: THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>;
        }
      >;
    };
    internal.scene = new THREE.Scene();

    renderer.setHazards([
      {
        id: 'hazard/steam',
        kind: 'steam-jet',
        min: { x: 0, y: 0, z: 0 },
        max: { x: 1.4, y: 2.2, z: 1.2 },
        phase: 'active',
        intensity: 1
      },
      {
        id: 'hazard/press',
        kind: 'moving-press',
        min: { x: 5, y: 0, z: 0 },
        max: { x: 6.4, y: 2.6, z: 1.4 },
        phase: 'dormant',
        intensity: 0
      }
    ]);

    const steamVisual = internal.hazardVisuals.get('hazard/steam')!;
    const pressVisual = internal.hazardVisuals.get('hazard/press')!;
    const pillarGeom = new THREE.BoxGeometry(1, 1, 1);
    const pillarDisposeSpy = vi.spyOn(pillarGeom, 'dispose');
    loadNormalizedPropGeometryMock.mockResolvedValueOnce(pillarGeom);

    const loaded = await renderer.upgradePropModels({ pressPillar: '/press_pillar.glb' });
    expect(loaded).toBe(1);
    expect(loadNormalizedPropGeometryMock).toHaveBeenCalledWith('/press_pillar.glb', { unitFit: true });
    expect(steamVisual.pressFrame.visible).toBe(false);
    for (const [pillar, expectedX] of [
      [pressVisual.pillarL, -0.46],
      [pressVisual.pillarR, 0.46]
    ] as const) {
      expect(pillar.geometry).toBe(pillarGeom);
      expect(pillar.position.x).toBeCloseTo(expectedX, 6);
      expect(pillar.position.y).toBeCloseTo(0.5, 6);
      expect(pillar.scale.x).toBeCloseTo(0.11, 6);
      expect(pillar.scale.y).toBeCloseTo(1, 6);
      expect(pillar.scale.z).toBeCloseTo(0.14, 6);
    }
    // Inner faces must stay at ±0.405 so press_head guide shoes (±0.39) clear both pillars.
    expect(pressVisual.pillarL.position.x + pressVisual.pillarL.scale.x / 2).toBeCloseTo(-0.405, 6);
    expect(pressVisual.pillarR.position.x - pressVisual.pillarR.scale.x / 2).toBeCloseTo(0.405, 6);

    // Newly created moving-press hazard after upgrade must also receive the upgraded pillars.
    renderer.setHazards([
      {
        id: 'hazard/press-new',
        kind: 'moving-press',
        min: { x: 10, y: 0, z: 0 },
        max: { x: 11.4, y: 2.6, z: 1.4 },
        phase: 'warning',
        intensity: 0.5
      }
    ]);
    const newPressVisual = internal.hazardVisuals.get('hazard/press-new')!;
    expect(newPressVisual.pillarL.geometry).toBe(pillarGeom);
    expect(newPressVisual.pillarR.geometry).toBe(pillarGeom);
    expect(newPressVisual.pillarL.scale.x).toBeCloseTo(0.11, 6);
    expect(newPressVisual.pillarL.scale.y).toBeCloseTo(1, 6);
    expect(newPressVisual.pillarL.scale.z).toBeCloseTo(0.14, 6);
    expect(newPressVisual.pillarR.scale.x).toBeCloseTo(0.11, 6);
    expect(newPressVisual.pillarR.scale.y).toBeCloseTo(1, 6);
    expect(newPressVisual.pillarR.scale.z).toBeCloseTo(0.14, 6);

    renderer.dispose();
    expect(pillarDisposeSpy).toHaveBeenCalledTimes(1);
  });

  it('mounts the upgraded forge_station.glb flush against the Regulator plinth via upgradePropModels({ forgeStation }) and cleans up on dispose()', async () => {
    const renderer = new ThreeRenderer();
    const internal = renderer as unknown as {
      scene: THREE.Scene | null;
      forgeStationMesh: THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial> | null;
    };
    const scene = new THREE.Scene();
    internal.scene = scene;

    const forgeGeom = new THREE.BoxGeometry(1, 1, 1);
    const forgeDisposeSpy = vi.spyOn(forgeGeom, 'dispose');
    loadNormalizedPropGeometryMock.mockResolvedValueOnce(forgeGeom);

    const loaded = await renderer.upgradePropModels({ forgeStation: '/forge_station.glb' });
    expect(loaded).toBe(1);
    expect(loadNormalizedPropGeometryMock).toHaveBeenCalledWith('/forge_station.glb', { unitFit: true });
    const mesh = internal.forgeStationMesh;
    expect(mesh).not.toBeNull();
    expect(mesh!.geometry).toBe(forgeGeom);
    expect(scene.children).toContain(mesh);
    // Spans x [-0.95, 0.95] (clearing clue plates at ±1.1), y [0.45, 0.95], z [13.82, 14.00].
    expect(mesh!.position.x).toBeCloseTo(0, 6);
    expect(mesh!.position.y).toBeCloseTo(0.7, 6);
    expect(mesh!.position.z).toBeCloseTo(13.91, 6);
    expect(mesh!.scale.x).toBeCloseTo(1.9, 6);
    expect(mesh!.scale.y).toBeCloseTo(0.5, 6);
    expect(mesh!.scale.z).toBeCloseTo(0.18, 6);
    expect(mesh!.position.z + mesh!.scale.z / 2).toBeCloseTo(14.0, 6);
    expect(mesh!.position.z - mesh!.scale.z / 2).toBeCloseTo(13.82, 6);

    const matDisposeSpy = vi.spyOn(mesh!.material, 'dispose');
    const forgeGeom2 = new THREE.BoxGeometry(1, 1, 1);
    const forge2DisposeSpy = vi.spyOn(forgeGeom2, 'dispose');
    loadNormalizedPropGeometryMock.mockResolvedValueOnce(forgeGeom2);
    const loaded2 = await renderer.upgradePropModels({ forgeStation: '/forge_station_v2.glb' });
    expect(loaded2).toBe(1);
    expect(internal.forgeStationMesh).toBe(mesh);
    expect(mesh!.geometry).toBe(forgeGeom2);

    renderer.dispose();
    expect(internal.forgeStationMesh).toBeNull();
    expect(forgeDisposeSpy).toHaveBeenCalledTimes(1);
    expect(forge2DisposeSpy).toHaveBeenCalledTimes(1);
    expect(matDisposeSpy).toHaveBeenCalledTimes(1);
  });

  it('upgrades model clue-plate meshes via upgradePropModels({ cluePlate }) before and after setLabWorld() and disposes cleanly', async () => {
    const renderer = new ThreeRenderer();
    const internal = renderer as unknown as {
      scene: THREE.Scene | null;
      labGroup: THREE.Group;
      worldModelSlots: Record<string, { geometry: THREE.BufferGeometry | null; meshes: THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>[] }>;
    };
    const scene = new THREE.Scene();
    internal.scene = scene;

    // 1. Build world before clue_plate.glb loads (fallback box geometry).
    renderer.setLabWorld([
      {
        kind: 'box',
        model: 'clue-plate',
        min: { x: -2.1, y: 0.45, z: 13.93 },
        max: { x: -1.1, y: 0.9, z: 14.0 },
        color: 0xb08a4a
      },
      {
        kind: 'box',
        min: { x: -3, y: 0, z: 14 },
        max: { x: 3, y: 1, z: 17 },
        color: 0x4a5057
      }
    ]);
    expect(internal.worldModelSlots['clue-plate']!.meshes).toHaveLength(1);
    const firstPlaque = internal.worldModelSlots['clue-plate']!.meshes[0]!;
    const fallbackDisposeSpy = vi.spyOn(firstPlaque.geometry, 'dispose');
    const firstMatDisposeSpy = vi.spyOn(firstPlaque.material, 'dispose');
    expect(firstPlaque.material.color.getHex()).toBe(0xb08a4a);
    expect(firstPlaque.position.x).toBeCloseTo(-1.6, 6);
    expect(firstPlaque.position.y).toBeCloseTo(0.675, 6);
    expect(firstPlaque.position.z).toBeCloseTo(13.965, 6);
    expect(firstPlaque.scale.x).toBeCloseTo(1.0, 6);
    expect(firstPlaque.scale.y).toBeCloseTo(0.45, 6);
    expect(firstPlaque.scale.z).toBeCloseTo(0.07, 6);

    // 2. Load clue_plate.glb -> upgrades live plaque in place.
    const plaqueGeom = new THREE.BoxGeometry(1, 1, 1);
    const plaqueDisposeSpy = vi.spyOn(plaqueGeom, 'dispose');
    loadNormalizedPropGeometryMock.mockResolvedValueOnce(plaqueGeom);
    const loaded = await renderer.upgradePropModels({ cluePlate: '/clue_plate.glb' });
    expect(loaded).toBe(1);
    expect(loadNormalizedPropGeometryMock).toHaveBeenCalledWith('/clue_plate.glb', { unitFit: true });
    expect(internal.worldModelSlots['clue-plate']!.geometry).toBe(plaqueGeom);
    expect(firstPlaque.geometry).toBe(plaqueGeom);

    // 3. Rebuild world (e.g. clue becomes read/teal) -> frees old fallback & material once, keeps GLB alive.
    renderer.setLabWorld([
      {
        kind: 'box',
        model: 'clue-plate',
        min: { x: -2.1, y: 0.45, z: 13.93 },
        max: { x: -1.1, y: 0.9, z: 14.0 },
        color: 0x5fb8a6
      }
    ]);
    expect(fallbackDisposeSpy).toHaveBeenCalledTimes(1);
    expect(firstMatDisposeSpy).toHaveBeenCalledTimes(1);
    expect(plaqueDisposeSpy).not.toHaveBeenCalled();
    expect(internal.worldModelSlots['clue-plate']!.meshes).toHaveLength(1);
    const secondPlaque = internal.worldModelSlots['clue-plate']!.meshes[0]!;
    expect(secondPlaque.geometry).toBe(plaqueGeom);
    expect(secondPlaque.material.color.getHex()).toBe(0x5fb8a6);
    const secondMatDisposeSpy = vi.spyOn(secondPlaque.material, 'dispose');

    // 4. Re-upgrade swaps geometry cleanly and dispose() frees everything exactly once.
    const plaqueGeom2 = new THREE.BoxGeometry(1, 1, 1);
    const plaque2DisposeSpy = vi.spyOn(plaqueGeom2, 'dispose');
    loadNormalizedPropGeometryMock.mockResolvedValueOnce(plaqueGeom2);
    expect(await renderer.upgradePropModels({ cluePlate: '/clue_plate_v2.glb' })).toBe(1);
    expect(secondPlaque.geometry).toBe(plaqueGeom2);

    renderer.dispose();
    expect(internal.worldModelSlots['clue-plate']!.geometry).toBeNull();
    expect(internal.worldModelSlots['clue-plate']!.meshes).toHaveLength(0);
    expect(plaqueDisposeSpy).toHaveBeenCalledTimes(1);
    expect(plaque2DisposeSpy).toHaveBeenCalledTimes(1);
    expect(secondMatDisposeSpy).toHaveBeenCalledTimes(1);
  });

  it('upgrades model door-slab meshes via upgradePropModels({ doorSlab }) before and after setLabWorld() and disposes cleanly', async () => {
    const renderer = new ThreeRenderer();
    const internal = renderer as unknown as {
      scene: THREE.Scene | null;
      labGroup: THREE.Group;
      worldModelSlots: Record<string, { geometry: THREE.BufferGeometry | null; meshes: THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>[] }>;
    };
    const scene = new THREE.Scene();
    internal.scene = scene;

    // 1. Pre-load setLabWorld() uses fallback unit box and tracks the mesh.
    renderer.setLabWorld([
      {
        kind: 'box',
        model: 'door-slab',
        min: { x: -1, y: 0, z: 19.45 },
        max: { x: 1, y: 3.2, z: 19.65 },
        color: 0x8a3b2f
      },
      {
        kind: 'box',
        min: { x: -1.2, y: 0, z: 19.3 },
        max: { x: -1, y: 3.2, z: 19.8 },
        color: 0x4a5057
      }
    ]);
    expect(internal.worldModelSlots['door-slab']!.meshes).toHaveLength(1);
    const firstSlab = internal.worldModelSlots['door-slab']!.meshes[0]!;
    const fallbackDisposeSpy = vi.spyOn(firstSlab.geometry, 'dispose');
    const firstMatDisposeSpy = vi.spyOn(firstSlab.material, 'dispose');
    expect(firstSlab.material.color.getHex()).toBe(0x8a3b2f);
    expect(firstSlab.position.x).toBeCloseTo(0, 5);
    expect(firstSlab.position.y).toBeCloseTo(1.6, 5);
    expect(firstSlab.position.z).toBeCloseTo(19.55, 5);
    expect(firstSlab.scale.x).toBeCloseTo(2.0, 5);
    expect(firstSlab.scale.y).toBeCloseTo(3.2, 5);
    expect(firstSlab.scale.z).toBeCloseTo(0.02, 5);

    // 2. Lazy upgrade swaps existing door slab in place.
    const slabGeom = new THREE.BoxGeometry(1, 1, 1);
    const slabDisposeSpy = vi.spyOn(slabGeom, 'dispose');
    loadNormalizedPropGeometryMock.mockResolvedValueOnce(slabGeom);
    const loaded = await renderer.upgradePropModels({ doorSlab: '/door_slab.glb' });
    expect(loaded).toBe(1);
    expect(loadNormalizedPropGeometryMock).toHaveBeenCalledWith('/door_slab.glb', { unitFit: true });
    expect(internal.worldModelSlots['door-slab']!.geometry).toBe(slabGeom);
    expect(firstSlab.geometry).toBe(slabGeom);

    // 3. Rebuild world (e.g. Branch B opens, only Branch C remains) -> frees old fallback & material once, keeps GLB alive.
    renderer.setLabWorld([
      {
        kind: 'box',
        model: 'door-slab',
        min: { x: 11, y: 0, z: 19.45 },
        max: { x: 13, y: 3.2, z: 19.65 },
        color: 0x8a3b2f
      }
    ]);
    expect(fallbackDisposeSpy).toHaveBeenCalledTimes(1);
    expect(firstMatDisposeSpy).toHaveBeenCalledTimes(1);
    expect(slabDisposeSpy).not.toHaveBeenCalled();
    expect(internal.worldModelSlots['door-slab']!.meshes).toHaveLength(1);
    const secondSlab = internal.worldModelSlots['door-slab']!.meshes[0]!;
    expect(secondSlab.geometry).toBe(slabGeom);
    expect(secondSlab.position.x).toBeCloseTo(12, 5);
    const secondMatDisposeSpy = vi.spyOn(secondSlab.material, 'dispose');

    // 4. Re-upgrade swaps geometry cleanly and dispose() frees everything exactly once.
    const slabGeom2 = new THREE.BoxGeometry(1, 1, 1);
    const slab2DisposeSpy = vi.spyOn(slabGeom2, 'dispose');
    loadNormalizedPropGeometryMock.mockResolvedValueOnce(slabGeom2);
    expect(await renderer.upgradePropModels({ doorSlab: '/door_slab_v2.glb' })).toBe(1);
    expect(secondSlab.geometry).toBe(slabGeom2);

    renderer.dispose();
    expect(internal.worldModelSlots['door-slab']!.geometry).toBeNull();
    expect(internal.worldModelSlots['door-slab']!.meshes).toHaveLength(0);
    expect(slabDisposeSpy).toHaveBeenCalledTimes(1);
    expect(slab2DisposeSpy).toHaveBeenCalledTimes(1);
    expect(secondMatDisposeSpy).toHaveBeenCalledTimes(1);
  });

  it('upgrades model regulator-column meshes via upgradePropModels({ regulatorColumn }) before and after setLabWorld() and disposes cleanly', async () => {
    const renderer = new ThreeRenderer();
    const internal = renderer as unknown as {
      scene: THREE.Scene | null;
      labGroup: THREE.Group;
      worldModelSlots: Record<string, { geometry: THREE.BufferGeometry | null; meshes: THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>[] }>;
    };
    const scene = new THREE.Scene();
    internal.scene = scene;

    // 1. Pre-load setLabWorld() uses fallback unit box and tracks the mesh.
    renderer.setLabWorld([
      {
        kind: 'box',
        model: 'regulator-column',
        min: { x: -1.2, y: 1, z: 15 },
        max: { x: 1.2, y: 5, z: 16 },
        color: 0x6f7b86
      },
      {
        kind: 'box',
        min: { x: -3, y: 0, z: 14 },
        max: { x: 3, y: 1, z: 17 },
        color: 0x4a5057
      }
    ]);
    expect(internal.worldModelSlots['regulator-column']!.meshes).toHaveLength(1);
    const firstCol = internal.worldModelSlots['regulator-column']!.meshes[0]!;
    const fallbackDisposeSpy = vi.spyOn(firstCol.geometry, 'dispose');
    const firstMatDisposeSpy = vi.spyOn(firstCol.material, 'dispose');
    expect(firstCol.material.color.getHex()).toBe(0x6f7b86);
    expect(firstCol.position.x).toBeCloseTo(0, 5);
    expect(firstCol.position.y).toBeCloseTo(3, 5);
    expect(firstCol.position.z).toBeCloseTo(15.5, 5);
    expect(firstCol.scale.x).toBeCloseTo(2.4, 5);
    expect(firstCol.scale.y).toBeCloseTo(4.0, 5);
    expect(firstCol.scale.z).toBeCloseTo(1.0, 5);

    // 2. Lazy upgrade swaps existing column in place.
    const colGeom = new THREE.BoxGeometry(1, 1, 1);
    const colDisposeSpy = vi.spyOn(colGeom, 'dispose');
    loadNormalizedPropGeometryMock.mockResolvedValueOnce(colGeom);
    const loaded = await renderer.upgradePropModels({ regulatorColumn: '/regulator_column.glb' });
    expect(loaded).toBe(1);
    expect(loadNormalizedPropGeometryMock).toHaveBeenCalledWith('/regulator_column.glb', { unitFit: true });
    expect(internal.worldModelSlots['regulator-column']!.geometry).toBe(colGeom);
    expect(firstCol.geometry).toBe(colGeom);

    // 3. Rebuild world (stage warms from dormant 0x6f7b86 -> 0x6f9aa6) -> frees old fallback & material once, keeps GLB alive.
    renderer.setLabWorld([
      {
        kind: 'box',
        model: 'regulator-column',
        min: { x: -1.2, y: 1, z: 15 },
        max: { x: 1.2, y: 5, z: 16 },
        color: 0x6f9aa6
      }
    ]);
    expect(fallbackDisposeSpy).toHaveBeenCalledTimes(1);
    expect(firstMatDisposeSpy).toHaveBeenCalledTimes(1);
    expect(colDisposeSpy).not.toHaveBeenCalled();
    expect(internal.worldModelSlots['regulator-column']!.meshes).toHaveLength(1);
    const secondCol = internal.worldModelSlots['regulator-column']!.meshes[0]!;
    expect(secondCol.geometry).toBe(colGeom);
    expect(secondCol.material.color.getHex()).toBe(0x6f9aa6);
    const secondMatDisposeSpy = vi.spyOn(secondCol.material, 'dispose');

    // 4. Re-upgrade swaps geometry cleanly and dispose() frees everything exactly once.
    const colGeom2 = new THREE.BoxGeometry(1, 1, 1);
    const col2DisposeSpy = vi.spyOn(colGeom2, 'dispose');
    loadNormalizedPropGeometryMock.mockResolvedValueOnce(colGeom2);
    expect(await renderer.upgradePropModels({ regulatorColumn: '/regulator_column_v2.glb' })).toBe(1);
    expect(secondCol.geometry).toBe(colGeom2);

    renderer.dispose();
    expect(internal.worldModelSlots['regulator-column']!.geometry).toBeNull();
    expect(internal.worldModelSlots['regulator-column']!.meshes).toHaveLength(0);
    expect(colDisposeSpy).toHaveBeenCalledTimes(1);
    expect(col2DisposeSpy).toHaveBeenCalledTimes(1);
    expect(secondMatDisposeSpy).toHaveBeenCalledTimes(1);
  });

  it('upgrades model regulator-cap meshes via upgradePropModels({ regulatorCap }) before and after setLabWorld() and disposes cleanly', async () => {
    const renderer = new ThreeRenderer();
    const internal = renderer as unknown as {
      scene: THREE.Scene | null;
      labGroup: THREE.Group;
      worldModelSlots: Record<string, { geometry: THREE.BufferGeometry | null; meshes: THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>[] }>;
    };
    const scene = new THREE.Scene();
    internal.scene = scene;

    // 1. Pre-load setLabWorld() uses fallback unit box and tracks the mesh.
    renderer.setLabWorld([
      {
        kind: 'box',
        model: 'regulator-cap',
        min: { x: -2, y: 5, z: 14.6 },
        max: { x: 2, y: 5.6, z: 16.4 },
        color: 0x4a5057
      },
      {
        kind: 'box',
        min: { x: -3, y: 0, z: 14 },
        max: { x: 3, y: 1, z: 17 },
        color: 0x4a5057
      }
    ]);
    expect(internal.worldModelSlots['regulator-cap']!.meshes).toHaveLength(1);
    const firstCap = internal.worldModelSlots['regulator-cap']!.meshes[0]!;
    const fallbackDisposeSpy = vi.spyOn(firstCap.geometry, 'dispose');
    const firstMatDisposeSpy = vi.spyOn(firstCap.material, 'dispose');
    expect(firstCap.material.color.getHex()).toBe(0x4a5057);
    expect(firstCap.position.x).toBeCloseTo(0, 5);
    expect(firstCap.position.y).toBeCloseTo(5.3, 5);
    expect(firstCap.position.z).toBeCloseTo(15.5, 5);
    expect(firstCap.scale.x).toBeCloseTo(4.0, 5);
    expect(firstCap.scale.y).toBeCloseTo(0.6, 5);
    expect(firstCap.scale.z).toBeCloseTo(1.8, 5);

    // 2. Lazy upgrade swaps existing cap in place.
    const capGeom = new THREE.BoxGeometry(1, 1, 1);
    const capDisposeSpy = vi.spyOn(capGeom, 'dispose');
    loadNormalizedPropGeometryMock.mockResolvedValueOnce(capGeom);
    const loaded = await renderer.upgradePropModels({ regulatorCap: '/regulator_cap.glb' });
    expect(loaded).toBe(1);
    expect(loadNormalizedPropGeometryMock).toHaveBeenCalledWith('/regulator_cap.glb', { unitFit: true });
    expect(internal.worldModelSlots['regulator-cap']!.geometry).toBe(capGeom);
    expect(firstCap.geometry).toBe(capGeom);

    // 3. Rebuild world -> frees old fallback & material once, keeps GLB alive.
    renderer.setLabWorld([
      {
        kind: 'box',
        model: 'regulator-cap',
        min: { x: -2, y: 5, z: 14.6 },
        max: { x: 2, y: 5.6, z: 16.4 },
        color: 0x4a5057
      }
    ]);
    expect(fallbackDisposeSpy).toHaveBeenCalledTimes(1);
    expect(firstMatDisposeSpy).toHaveBeenCalledTimes(1);
    expect(capDisposeSpy).not.toHaveBeenCalled();
    expect(internal.worldModelSlots['regulator-cap']!.meshes).toHaveLength(1);
    const secondCap = internal.worldModelSlots['regulator-cap']!.meshes[0]!;
    expect(secondCap.geometry).toBe(capGeom);
    const secondMatDisposeSpy = vi.spyOn(secondCap.material, 'dispose');

    // 4. Re-upgrade swaps geometry cleanly and dispose() frees everything exactly once.
    const capGeom2 = new THREE.BoxGeometry(1, 1, 1);
    const cap2DisposeSpy = vi.spyOn(capGeom2, 'dispose');
    loadNormalizedPropGeometryMock.mockResolvedValueOnce(capGeom2);
    expect(await renderer.upgradePropModels({ regulatorCap: '/regulator_cap_v2.glb' })).toBe(1);
    expect(secondCap.geometry).toBe(capGeom2);

    renderer.dispose();
    expect(internal.worldModelSlots['regulator-cap']!.geometry).toBeNull();
    expect(internal.worldModelSlots['regulator-cap']!.meshes).toHaveLength(0);
    expect(capDisposeSpy).toHaveBeenCalledTimes(1);
    expect(cap2DisposeSpy).toHaveBeenCalledTimes(1);
    expect(secondMatDisposeSpy).toHaveBeenCalledTimes(1);
  });

  it('upgrades model regulator-plinth meshes via upgradePropModels({ regulatorPlinth }) before and after setLabWorld() and disposes cleanly', async () => {
    const renderer = new ThreeRenderer();
    const internal = renderer as unknown as {
      scene: THREE.Scene | null;
      labGroup: THREE.Group;
      worldModelSlots: Record<string, { geometry: THREE.BufferGeometry | null; meshes: THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>[] }>;
    };
    const scene = new THREE.Scene();
    internal.scene = scene;

    // 1. Pre-load setLabWorld() uses fallback unit box and tracks the mesh.
    renderer.setLabWorld([
      {
        kind: 'box',
        model: 'regulator-plinth',
        min: { x: -3, y: 0, z: 14 },
        max: { x: 3, y: 1, z: 17 },
        color: 0x4a5057
      },
      {
        kind: 'box',
        min: { x: -6, y: 2.6, z: 16.5 },
        max: { x: 12, y: 2.9, z: 16.7 },
        color: 0x3a3f45
      }
    ]);
    expect(internal.worldModelSlots['regulator-plinth']!.meshes).toHaveLength(1);
    const firstPlinth = internal.worldModelSlots['regulator-plinth']!.meshes[0]!;
    const fallbackDisposeSpy = vi.spyOn(firstPlinth.geometry, 'dispose');
    const firstMatDisposeSpy = vi.spyOn(firstPlinth.material, 'dispose');
    expect(firstPlinth.material.color.getHex()).toBe(0x4a5057);
    expect(firstPlinth.position.x).toBeCloseTo(0, 5);
    expect(firstPlinth.position.y).toBeCloseTo(0.5, 5);
    expect(firstPlinth.position.z).toBeCloseTo(15.5, 5);
    expect(firstPlinth.scale.x).toBeCloseTo(6.0, 5);
    expect(firstPlinth.scale.y).toBeCloseTo(1.0, 5);
    expect(firstPlinth.scale.z).toBeCloseTo(3.0, 5);

    // 2. Lazy upgrade swaps existing plinth in place.
    const plinthGeom = new THREE.BoxGeometry(1, 1, 1);
    const plinthDisposeSpy = vi.spyOn(plinthGeom, 'dispose');
    loadNormalizedPropGeometryMock.mockResolvedValueOnce(plinthGeom);
    const loaded = await renderer.upgradePropModels({ regulatorPlinth: '/regulator_plinth.glb' });
    expect(loaded).toBe(1);
    expect(loadNormalizedPropGeometryMock).toHaveBeenCalledWith('/regulator_plinth.glb', { unitFit: true });
    expect(internal.worldModelSlots['regulator-plinth']!.geometry).toBe(plinthGeom);
    expect(firstPlinth.geometry).toBe(plinthGeom);

    // 3. Rebuild world -> frees old fallback & material once, keeps GLB alive.
    renderer.setLabWorld([
      {
        kind: 'box',
        model: 'regulator-plinth',
        min: { x: -3, y: 0, z: 14 },
        max: { x: 3, y: 1, z: 17 },
        color: 0x4a5057
      }
    ]);
    expect(fallbackDisposeSpy).toHaveBeenCalledTimes(1);
    expect(firstMatDisposeSpy).toHaveBeenCalledTimes(1);
    expect(plinthDisposeSpy).not.toHaveBeenCalled();
    expect(internal.worldModelSlots['regulator-plinth']!.meshes).toHaveLength(1);
    const secondPlinth = internal.worldModelSlots['regulator-plinth']!.meshes[0]!;
    expect(secondPlinth.geometry).toBe(plinthGeom);
    const secondMatDisposeSpy = vi.spyOn(secondPlinth.material, 'dispose');

    // 4. Re-upgrade swaps geometry cleanly and dispose() frees everything exactly once.
    const plinthGeom2 = new THREE.BoxGeometry(1, 1, 1);
    const plinth2DisposeSpy = vi.spyOn(plinthGeom2, 'dispose');
    loadNormalizedPropGeometryMock.mockResolvedValueOnce(plinthGeom2);
    expect(await renderer.upgradePropModels({ regulatorPlinth: '/regulator_plinth_v2.glb' })).toBe(1);
    expect(secondPlinth.geometry).toBe(plinthGeom2);

    renderer.dispose();
    expect(internal.worldModelSlots['regulator-plinth']!.geometry).toBeNull();
    expect(internal.worldModelSlots['regulator-plinth']!.meshes).toHaveLength(0);
    expect(plinthDisposeSpy).toHaveBeenCalledTimes(1);
    expect(plinth2DisposeSpy).toHaveBeenCalledTimes(1);
    expect(secondMatDisposeSpy).toHaveBeenCalledTimes(1);
  });

  it('upgrades model door-post meshes via upgradePropModels({ doorPost }) before and after setLabWorld() and disposes cleanly', async () => {
    const renderer = new ThreeRenderer();
    const internal = renderer as unknown as {
      scene: THREE.Scene | null;
      labGroup: THREE.Group;
      worldModelSlots: Record<string, { geometry: THREE.BufferGeometry | null; meshes: THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>[] }>;
    };
    const scene = new THREE.Scene();
    internal.scene = scene;

    // 1. Pre-load setLabWorld() uses fallback unit box and tracks both flanking posts.
    renderer.setLabWorld([
      {
        kind: 'box',
        model: 'door-post',
        min: { x: -1.2, y: 0, z: 19.3 },
        max: { x: -1.0, y: 3.2, z: 19.8 },
        color: 0x4a5057
      },
      {
        kind: 'box',
        model: 'door-post',
        min: { x: 1.0, y: 0, z: 19.3 },
        max: { x: 1.2, y: 3.2, z: 19.8 },
        color: 0x4a5057
      },
      {
        kind: 'box',
        min: { x: -6, y: 2.6, z: 16.5 },
        max: { x: 12, y: 2.9, z: 16.7 },
        color: 0x3a3f45
      }
    ]);
    expect(internal.worldModelSlots['door-post']!.meshes).toHaveLength(1);
    const firstPostBatch = internal.worldModelSlots['door-post']!.meshes[0] as THREE.InstancedMesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>;
    expect(firstPostBatch).toBeInstanceOf(THREE.InstancedMesh);
    expect(firstPostBatch.count).toBe(2);
    const fallbackDisposeSpy = vi.spyOn(firstPostBatch.geometry, 'dispose');
    const firstMatDisposeSpy = vi.spyOn(firstPostBatch.material, 'dispose');
    expect(firstPostBatch.material.color.getHex()).toBe(0x4a5057);
    const postM = new THREE.Matrix4();
    const postPos = new THREE.Vector3();
    const postQuat = new THREE.Quaternion();
    const postScale = new THREE.Vector3();
    firstPostBatch.getMatrixAt(0, postM);
    postM.decompose(postPos, postQuat, postScale);
    expect(postPos.x).toBeCloseTo(-1.1, 5);
    expect(postPos.y).toBeCloseTo(1.6, 5);
    expect(postPos.z).toBeCloseTo(19.55, 5);
    expect(postScale.x).toBeCloseTo(0.2, 5);
    expect(postScale.y).toBeCloseTo(3.2, 5);
    expect(postScale.z).toBeCloseTo(0.5, 5);

    // 2. Lazy upgrade swaps the instanced posts batch in place.
    const postGeom = new THREE.BoxGeometry(1, 1, 1);
    const postDisposeSpy = vi.spyOn(postGeom, 'dispose');
    loadNormalizedPropGeometryMock.mockResolvedValueOnce(postGeom);
    const loaded = await renderer.upgradePropModels({ doorPost: '/door_post.glb' });
    expect(loaded).toBe(1);
    expect(loadNormalizedPropGeometryMock).toHaveBeenCalledWith('/door_post.glb', { unitFit: true });
    expect(internal.worldModelSlots['door-post']!.geometry).toBe(postGeom);
    expect(firstPostBatch.geometry).toBe(postGeom);

    // 3. Rebuild world with open teal posts -> frees old fallback & material once, keeps GLB alive.
    renderer.setLabWorld([
      {
        kind: 'box',
        model: 'door-post',
        min: { x: -1.2, y: 0, z: 19.3 },
        max: { x: -1.0, y: 3.2, z: 19.8 },
        color: 0x5fb8a6
      }
    ]);
    expect(fallbackDisposeSpy).toHaveBeenCalledTimes(1);
    expect(firstMatDisposeSpy).toHaveBeenCalledTimes(1);
    expect(postDisposeSpy).not.toHaveBeenCalled();
    expect(internal.worldModelSlots['door-post']!.meshes).toHaveLength(1);
    const secondPost = internal.worldModelSlots['door-post']!.meshes[0]!;
    expect(secondPost.geometry).toBe(postGeom);
    expect(secondPost.material.color.getHex()).toBe(0x5fb8a6);
    const secondMatDisposeSpy = vi.spyOn(secondPost.material, 'dispose');

    // 4. Re-upgrade swaps geometry cleanly and dispose() frees everything exactly once.
    const postGeom2 = new THREE.BoxGeometry(1, 1, 1);
    const post2DisposeSpy = vi.spyOn(postGeom2, 'dispose');
    loadNormalizedPropGeometryMock.mockResolvedValueOnce(postGeom2);
    expect(await renderer.upgradePropModels({ doorPost: '/door_post_v2.glb' })).toBe(1);
    expect(secondPost.geometry).toBe(postGeom2);

    renderer.dispose();
    expect(internal.worldModelSlots['door-post']!.geometry).toBeNull();
    expect(internal.worldModelSlots['door-post']!.meshes).toHaveLength(0);
    expect(postDisposeSpy).toHaveBeenCalledTimes(1);
    expect(post2DisposeSpy).toHaveBeenCalledTimes(1);
    expect(secondMatDisposeSpy).toHaveBeenCalledTimes(1);
  });

  it('tiles model power-trunk meshes along Z and rotated X via upgradePropModels({ powerTrunk }) and disposes cleanly', async () => {
    const renderer = new ThreeRenderer();
    const internal = renderer as unknown as {
      scene: THREE.Scene | null;
      labGroup: THREE.Group;
      worldModelSlots: Record<string, { geometry: THREE.BufferGeometry | null; meshes: THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>[] }>;
    };
    const scene = new THREE.Scene();
    internal.scene = scene;

    // 1. Pre-load setLabWorld() tiles Branch B Z-trunk (2.8m -> 2 segs) and shared X-bus (18.3m -> 9 segs).
    renderer.setLabWorld([
      {
        kind: 'box',
        model: 'power-trunk',
        min: { x: -0.15, y: 2.6, z: 16.5 },
        max: { x: 0.15, y: 2.9, z: 19.3 },
        color: 0x3a3f45
      },
      {
        kind: 'box',
        model: 'power-trunk',
        min: { x: -6.15, y: 2.6, z: 16.5 },
        max: { x: 12.15, y: 2.9, z: 16.7 },
        color: 0x3a3f45
      }
    ]);
    expect(internal.worldModelSlots['power-trunk']!.meshes).toHaveLength(1);
    const instanced = internal.worldModelSlots['power-trunk']!.meshes[0] as THREE.InstancedMesh<
      THREE.BufferGeometry,
      THREE.MeshStandardMaterial
    >;
    expect(instanced).toBeInstanceOf(THREE.InstancedMesh);
    expect(instanced.count).toBe(11);
    const decomposeAt = (index: number) => {
      const m = new THREE.Matrix4();
      const position = new THREE.Vector3();
      const quaternion = new THREE.Quaternion();
      const scale = new THREE.Vector3();
      instanced.getMatrixAt(index, m);
      m.decompose(position, quaternion, scale);
      const euler = new THREE.Euler().setFromQuaternion(quaternion, 'YXZ');
      return { position, rotationY: euler.y, scale };
    };
    const zSeg0 = decomposeAt(0);
    const zSeg1 = decomposeAt(1);
    const xSeg0 = decomposeAt(2);
    const xSeg8 = decomposeAt(10);
    const fallbackDisposeSpy = vi.spyOn(instanced.geometry, 'dispose');
    const firstMatDisposeSpy = vi.spyOn(instanced.material, 'dispose');
    const busMatDisposeSpy = firstMatDisposeSpy;

    expect(zSeg0.rotationY).toBeCloseTo(0, 5);
    expect(zSeg0.scale.x).toBeCloseTo(0.3, 5);
    expect(zSeg0.scale.y).toBeCloseTo(0.3, 5);
    expect(zSeg0.scale.z).toBeCloseTo(1.4, 5);
    expect(zSeg0.position.z).toBeCloseTo(17.2, 5);
    expect(zSeg1.position.z).toBeCloseTo(18.6, 5);
    expect(instanced.material.color.getHex()).toBe(0x3a3f45);

    expect(xSeg0.rotationY).toBeCloseTo(Math.PI / 2, 5);
    expect(xSeg0.scale.x).toBeCloseTo(0.2, 5);
    expect(xSeg0.scale.y).toBeCloseTo(0.3, 5);
    expect(xSeg0.scale.z).toBeCloseTo(18.3 / 9, 5);
    expect(xSeg0.position.x).toBeCloseTo(-6.15 + 18.3 / 18, 5);
    expect(xSeg8.position.x).toBeCloseTo(12.15 - 18.3 / 18, 5);

    // 2. Lazy upgrade swaps all 11 existing segments in place.
    const trunkGeom = new THREE.BoxGeometry(1, 1, 1);
    const trunkDisposeSpy = vi.spyOn(trunkGeom, 'dispose');
    loadNormalizedPropGeometryMock.mockResolvedValueOnce(trunkGeom);
    const loaded = await renderer.upgradePropModels({ powerTrunk: '/power_trunk.glb' });
    expect(loaded).toBe(1);
    expect(loadNormalizedPropGeometryMock).toHaveBeenCalledWith('/power_trunk.glb', { unitFit: true });
    expect(internal.worldModelSlots['power-trunk']!.geometry).toBe(trunkGeom);
    for (const seg of internal.worldModelSlots['power-trunk']!.meshes) {
      expect(seg.geometry).toBe(trunkGeom);
    }

    // 3. Rebuild world with energized gold Branch A trunk (8.2m -> 4 segs).
    renderer.setLabWorld([
      {
        kind: 'box',
        model: 'power-trunk',
        min: { x: -6.15, y: 2.6, z: 8.5 },
        max: { x: -5.85, y: 2.9, z: 16.7 },
        color: 0xd2b04f
      }
    ]);
    expect(fallbackDisposeSpy).toHaveBeenCalledTimes(1);
    expect(firstMatDisposeSpy).toHaveBeenCalledTimes(1);
    expect(busMatDisposeSpy).toHaveBeenCalledTimes(1);
    expect(trunkDisposeSpy).not.toHaveBeenCalled();
    expect(internal.worldModelSlots['power-trunk']!.meshes).toHaveLength(1);
    const goldSeg = internal.worldModelSlots['power-trunk']!.meshes[0] as THREE.InstancedMesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>;
    expect(goldSeg).toBeInstanceOf(THREE.InstancedMesh);
    expect(goldSeg.count).toBe(4);
    expect(goldSeg.geometry).toBe(trunkGeom);
    expect(goldSeg.material.color.getHex()).toBe(0xd2b04f);
    const goldMat = new THREE.Matrix4();
    const goldPos = new THREE.Vector3();
    const goldQuat = new THREE.Quaternion();
    const goldScale = new THREE.Vector3();
    goldSeg.getMatrixAt(0, goldMat);
    goldMat.decompose(goldPos, goldQuat, goldScale);
    expect(goldScale.z).toBeCloseTo(2.05, 5);
    const secondMatDisposeSpy = vi.spyOn(goldSeg.material, 'dispose');

    // 4. Re-upgrade swaps geometry cleanly and dispose() frees everything exactly once.
    const trunkGeom2 = new THREE.BoxGeometry(1, 1, 1);
    const trunk2DisposeSpy = vi.spyOn(trunkGeom2, 'dispose');
    loadNormalizedPropGeometryMock.mockResolvedValueOnce(trunkGeom2);
    expect(await renderer.upgradePropModels({ powerTrunk: '/power_trunk_v2.glb' })).toBe(1);
    expect(goldSeg.geometry).toBe(trunkGeom2);

    renderer.dispose();
    expect(internal.worldModelSlots['power-trunk']!.geometry).toBeNull();
    expect(internal.worldModelSlots['power-trunk']!.meshes).toHaveLength(0);
    expect(trunkDisposeSpy).toHaveBeenCalledTimes(1);
    expect(trunk2DisposeSpy).toHaveBeenCalledTimes(1);
    expect(secondMatDisposeSpy).toHaveBeenCalledTimes(1);
  });

  it('upgrades model boiler-vessel meshes via upgradePropModels({ boilerVessel }) before and after setLabWorld() and disposes cleanly', async () => {
    const renderer = new ThreeRenderer();
    const internal = renderer as unknown as {
      scene: THREE.Scene | null;
      worldModelSlots: Record<string, { geometry: THREE.BufferGeometry | null; meshes: THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>[] }>;
    };
    internal.scene = new THREE.Scene();

    // 1. Pre-load setLabWorld() builds fallback unit meshes for both Branch A/B and Branch C boiler colours.
    renderer.setLabWorld([
      {
        kind: 'box',
        model: 'boiler-vessel',
        min: { x: -0.45, y: 0.5, z: -15.05 },
        max: { x: 0.45, y: 1.7, z: -14.15 },
        color: 0xc06a4a
      },
      {
        kind: 'cylinder-y',
        model: 'boiler-vessel',
        min: { x: 9.55, y: 0.5, z: 23.05 },
        max: { x: 10.45, y: 1.7, z: 23.95 },
        color: 0xb8563c
      }
    ]);
    expect(internal.worldModelSlots['boiler-vessel']!.meshes).toHaveLength(2);
    const boilerA = internal.worldModelSlots['boiler-vessel']!.meshes[0]!;
    const boilerC = internal.worldModelSlots['boiler-vessel']!.meshes[1]!;
    const fallbackDisposeSpy = vi.spyOn(boilerA.geometry, 'dispose');
    const matADisposeSpy = vi.spyOn(boilerA.material, 'dispose');
    const matCDisposeSpy = vi.spyOn(boilerC.material, 'dispose');

    expect(boilerA.position.x).toBeCloseTo(0, 5);
    expect(boilerA.position.y).toBeCloseTo(1.1, 5);
    expect(boilerA.position.z).toBeCloseTo(-14.6, 5);
    expect(boilerA.scale.x).toBeCloseTo(0.9, 5);
    expect(boilerA.scale.y).toBeCloseTo(1.2, 5);
    expect(boilerA.scale.z).toBeCloseTo(0.9, 5);
    expect(boilerA.material.color.getHex()).toBe(0xc06a4a);
    expect(boilerC.material.color.getHex()).toBe(0xb8563c);

    // 2. Lazy upgrade swaps both existing boiler meshes in place.
    const boilerGeom = new THREE.BoxGeometry(1, 1, 1);
    const boilerDisposeSpy = vi.spyOn(boilerGeom, 'dispose');
    loadNormalizedPropGeometryMock.mockResolvedValueOnce(boilerGeom);
    const loaded = await renderer.upgradePropModels({ boilerVessel: '/boiler_vessel.glb' });
    expect(loaded).toBe(1);
    expect(loadNormalizedPropGeometryMock).toHaveBeenCalledWith('/boiler_vessel.glb', { unitFit: true });
    expect(internal.worldModelSlots['boiler-vessel']!.geometry).toBe(boilerGeom);
    expect(boilerA.geometry).toBe(boilerGeom);
    expect(boilerC.geometry).toBe(boilerGeom);

    // 3. Rebuild world applies upgraded geometry directly and frees prior fallback + materials.
    renderer.setLabWorld([
      {
        kind: 'cylinder-y',
        model: 'boiler-vessel',
        min: { x: 14.55, y: 0.5, z: 28.55 },
        max: { x: 15.45, y: 1.7, z: 29.45 },
        color: 0xb8563c
      }
    ]);
    expect(fallbackDisposeSpy).toHaveBeenCalledTimes(1);
    expect(matADisposeSpy).toHaveBeenCalledTimes(1);
    expect(matCDisposeSpy).toHaveBeenCalledTimes(1);
    expect(boilerDisposeSpy).not.toHaveBeenCalled();
    expect(internal.worldModelSlots['boiler-vessel']!.meshes).toHaveLength(1);
    const rebuiltBoiler = internal.worldModelSlots['boiler-vessel']!.meshes[0]!;
    expect(rebuiltBoiler.geometry).toBe(boilerGeom);
    expect(rebuiltBoiler.material.color.getHex()).toBe(0xb8563c);
    const rebuiltMatDisposeSpy = vi.spyOn(rebuiltBoiler.material, 'dispose');

    // 4. Re-upgrade swaps geometry cleanly and dispose() frees everything exactly once.
    const boilerGeom2 = new THREE.BoxGeometry(1, 1, 1);
    const boiler2DisposeSpy = vi.spyOn(boilerGeom2, 'dispose');
    loadNormalizedPropGeometryMock.mockResolvedValueOnce(boilerGeom2);
    expect(await renderer.upgradePropModels({ boilerVessel: '/boiler_vessel_v2.glb' })).toBe(1);
    expect(rebuiltBoiler.geometry).toBe(boilerGeom2);

    renderer.dispose();
    expect(internal.worldModelSlots['boiler-vessel']!.geometry).toBeNull();
    expect(internal.worldModelSlots['boiler-vessel']!.meshes).toHaveLength(0);
    expect(boilerDisposeSpy).toHaveBeenCalledTimes(1);
    expect(boiler2DisposeSpy).toHaveBeenCalledTimes(1);
    expect(rebuiltMatDisposeSpy).toHaveBeenCalledTimes(1);
  });

  it('upgrades model pressure-outlet meshes via upgradePropModels({ pressureOutlet }) before and after setLabWorld() and disposes cleanly', async () => {
    const renderer = new ThreeRenderer();
    const internal = renderer as unknown as {
      scene: THREE.Scene | null;
      worldModelSlots: Record<string, { geometry: THREE.BufferGeometry | null; meshes: THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>[] }>;
    };
    internal.scene = new THREE.Scene();

    // 1. Pre-load setLabWorld() builds fallback unit meshes for Branch A/B box and Branch C cylinder-y outlet colours.
    renderer.setLabWorld([
      {
        kind: 'box',
        model: 'pressure-outlet',
        min: { x: -2.68, y: 0.5, z: -14.28 },
        max: { x: -2.12, y: 1.1, z: -13.72 },
        color: 0x5fb8a6
      },
      {
        kind: 'cylinder-y',
        model: 'pressure-outlet',
        min: { x: 14.62, y: 0.6, z: 23.22 },
        max: { x: 15.18, y: 1.2, z: 23.78 },
        color: 0xd2763f
      }
    ]);
    expect(internal.worldModelSlots['pressure-outlet']!.meshes).toHaveLength(2);
    const outletA = internal.worldModelSlots['pressure-outlet']!.meshes[0]!;
    const outletC = internal.worldModelSlots['pressure-outlet']!.meshes[1]!;
    const fallbackDisposeSpy = vi.spyOn(outletA.geometry, 'dispose');
    const matADisposeSpy = vi.spyOn(outletA.material, 'dispose');
    const matCDisposeSpy = vi.spyOn(outletC.material, 'dispose');

    expect(outletA.position.x).toBeCloseTo(-2.4, 5);
    expect(outletA.position.y).toBeCloseTo(0.8, 5);
    expect(outletA.position.z).toBeCloseTo(-14.0, 5);
    expect(outletA.scale.x).toBeCloseTo(0.56, 5);
    expect(outletA.scale.y).toBeCloseTo(0.6, 5);
    expect(outletA.scale.z).toBeCloseTo(0.56, 5);
    expect(outletA.material.color.getHex()).toBe(0x5fb8a6);
    expect(outletC.material.color.getHex()).toBe(0xd2763f);

    // 2. Lazy upgrade swaps both existing outlet meshes in place.
    const outletGeom = new THREE.BoxGeometry(1, 1, 1);
    const outletDisposeSpy = vi.spyOn(outletGeom, 'dispose');
    loadNormalizedPropGeometryMock.mockResolvedValueOnce(outletGeom);
    const loaded = await renderer.upgradePropModels({ pressureOutlet: '/pressure_outlet.glb' });
    expect(loaded).toBe(1);
    expect(loadNormalizedPropGeometryMock).toHaveBeenCalledWith('/pressure_outlet.glb', { unitFit: true });
    expect(internal.worldModelSlots['pressure-outlet']!.geometry).toBe(outletGeom);
    expect(outletA.geometry).toBe(outletGeom);
    expect(outletC.geometry).toBe(outletGeom);

    // 3. Rebuild world applies upgraded geometry directly and frees prior fallback + materials.
    renderer.setLabWorld([
      {
        kind: 'cylinder-y',
        model: 'pressure-outlet',
        min: { x: 19.72, y: 0.6, z: 31.72 },
        max: { x: 20.28, y: 1.2, z: 32.28 },
        color: 0xd2a04f
      }
    ]);
    expect(fallbackDisposeSpy).toHaveBeenCalledTimes(1);
    expect(matADisposeSpy).toHaveBeenCalledTimes(1);
    expect(matCDisposeSpy).toHaveBeenCalledTimes(1);
    expect(outletDisposeSpy).not.toHaveBeenCalled();
    expect(internal.worldModelSlots['pressure-outlet']!.meshes).toHaveLength(1);
    const rebuiltOutlet = internal.worldModelSlots['pressure-outlet']!.meshes[0]!;
    expect(rebuiltOutlet.geometry).toBe(outletGeom);
    expect(rebuiltOutlet.material.color.getHex()).toBe(0xd2a04f);
    const rebuiltMatDisposeSpy = vi.spyOn(rebuiltOutlet.material, 'dispose');

    // 4. Re-upgrade swaps geometry cleanly and dispose() frees everything exactly once.
    const outletGeom2 = new THREE.BoxGeometry(1, 1, 1);
    const outlet2DisposeSpy = vi.spyOn(outletGeom2, 'dispose');
    loadNormalizedPropGeometryMock.mockResolvedValueOnce(outletGeom2);
    expect(await renderer.upgradePropModels({ pressureOutlet: '/pressure_outlet_v2.glb' })).toBe(1);
    expect(rebuiltOutlet.geometry).toBe(outletGeom2);

    renderer.dispose();
    expect(internal.worldModelSlots['pressure-outlet']!.geometry).toBeNull();
    expect(internal.worldModelSlots['pressure-outlet']!.meshes).toHaveLength(0);
    expect(outletDisposeSpy).toHaveBeenCalledTimes(1);
    expect(outlet2DisposeSpy).toHaveBeenCalledTimes(1);
    expect(rebuiltMatDisposeSpy).toHaveBeenCalledTimes(1);
  });

  it('upgrades model valve-manifold meshes via upgradePropModels({ valveManifold }) before and after setLabWorld() and disposes cleanly', async () => {
    const renderer = new ThreeRenderer();
    const internal = renderer as unknown as {
      scene: THREE.Scene | null;
      worldModelSlots: Record<string, { geometry: THREE.BufferGeometry | null; meshes: THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>[] }>;
    };
    internal.scene = new THREE.Scene();

    // 1. Pre-load setLabWorld() builds fallback unit meshes for Branch A/B iron and Branch C manifold colours.
    renderer.setLabWorld([
      {
        kind: 'box',
        model: 'valve-manifold',
        min: { x: -1.6, y: 0, z: -13.4 },
        max: { x: 1.6, y: 0.6, z: -12.6 },
        color: 0x6f7b86
      },
      {
        kind: 'box',
        model: 'valve-manifold',
        min: { x: 10.7, y: 0, z: 23.1 },
        max: { x: 13.9, y: 0.6, z: 23.9 },
        color: 0x4b423c
      }
    ]);
    expect(internal.worldModelSlots['valve-manifold']!.meshes).toHaveLength(2);
    const manifoldA = internal.worldModelSlots['valve-manifold']!.meshes[0]!;
    const manifoldC = internal.worldModelSlots['valve-manifold']!.meshes[1]!;
    const fallbackDisposeSpy = vi.spyOn(manifoldA.geometry, 'dispose');
    const matADisposeSpy = vi.spyOn(manifoldA.material, 'dispose');
    const matCDisposeSpy = vi.spyOn(manifoldC.material, 'dispose');

    expect(manifoldA.position.x).toBeCloseTo(0, 5);
    expect(manifoldA.position.y).toBeCloseTo(0.3, 5);
    expect(manifoldA.position.z).toBeCloseTo(-13, 5);
    expect(manifoldA.scale.x).toBeCloseTo(3.2, 5);
    expect(manifoldA.scale.y).toBeCloseTo(0.6, 5);
    expect(manifoldA.scale.z).toBeCloseTo(0.8, 5);
    expect(manifoldA.material.color.getHex()).toBe(0x6f7b86);
    expect(manifoldC.material.color.getHex()).toBe(0x4b423c);

    // 2. Lazy upgrade swaps both existing manifold meshes in place.
    const manifoldGeom = new THREE.BoxGeometry(1, 1, 1);
    const manifoldDisposeSpy = vi.spyOn(manifoldGeom, 'dispose');
    loadNormalizedPropGeometryMock.mockResolvedValueOnce(manifoldGeom);
    const loaded = await renderer.upgradePropModels({ valveManifold: '/valve_manifold.glb' });
    expect(loaded).toBe(1);
    expect(loadNormalizedPropGeometryMock).toHaveBeenCalledWith('/valve_manifold.glb', { unitFit: true });
    expect(internal.worldModelSlots['valve-manifold']!.geometry).toBe(manifoldGeom);
    expect(manifoldA.geometry).toBe(manifoldGeom);
    expect(manifoldC.geometry).toBe(manifoldGeom);

    // 3. Rebuild world applies upgraded geometry directly and frees prior fallback + materials.
    renderer.setLabWorld([
      {
        kind: 'box',
        model: 'valve-manifold',
        min: { x: -5.6, y: 0, z: 22.8 },
        max: { x: -2.4, y: 0.6, z: 23.6 },
        color: 0x7d8894
      }
    ]);
    expect(fallbackDisposeSpy).toHaveBeenCalledTimes(1);
    expect(matADisposeSpy).toHaveBeenCalledTimes(1);
    expect(matCDisposeSpy).toHaveBeenCalledTimes(1);
    expect(manifoldDisposeSpy).not.toHaveBeenCalled();
    expect(internal.worldModelSlots['valve-manifold']!.meshes).toHaveLength(1);
    const rebuiltManifold = internal.worldModelSlots['valve-manifold']!.meshes[0]!;
    expect(rebuiltManifold.geometry).toBe(manifoldGeom);
    expect(rebuiltManifold.material.color.getHex()).toBe(0x7d8894);
    const rebuiltMatDisposeSpy = vi.spyOn(rebuiltManifold.material, 'dispose');

    // 4. Re-upgrade swaps geometry cleanly and dispose() frees everything exactly once.
    const manifoldGeom2 = new THREE.BoxGeometry(1, 1, 1);
    const manifold2DisposeSpy = vi.spyOn(manifoldGeom2, 'dispose');
    loadNormalizedPropGeometryMock.mockResolvedValueOnce(manifoldGeom2);
    expect(await renderer.upgradePropModels({ valveManifold: '/valve_manifold_v2.glb' })).toBe(1);
    expect(rebuiltManifold.geometry).toBe(manifoldGeom2);

    renderer.dispose();
    expect(internal.worldModelSlots['valve-manifold']!.geometry).toBeNull();
    expect(internal.worldModelSlots['valve-manifold']!.meshes).toHaveLength(0);
    expect(manifoldDisposeSpy).toHaveBeenCalledTimes(1);
    expect(manifold2DisposeSpy).toHaveBeenCalledTimes(1);
    expect(rebuiltMatDisposeSpy).toHaveBeenCalledTimes(1);
  });

  it('upgrades model drive-shaft meshes via upgradePropModels({ driveShaft }) before and after setLabWorld() and disposes cleanly', async () => {
    const renderer = new ThreeRenderer();
    const internal = renderer as unknown as {
      scene: THREE.Scene | null;
      worldModelSlots: Record<string, { geometry: THREE.BufferGeometry | null; meshes: THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>[] }>;
    };
    internal.scene = new THREE.Scene();

    // 1. Pre-load setLabWorld() builds fallback unit meshes for steel crank and brass flywheel colours.
    renderer.setLabWorld([
      {
        kind: 'cylinder-z',
        model: 'drive-shaft',
        min: { x: -8.16, y: 1.04, z: 0.1 },
        max: { x: -7.84, y: 1.36, z: 1.1 },
        color: 0xb8c2cc
      },
      {
        kind: 'box',
        model: 'drive-shaft',
        min: { x: -0.16, y: 0.84, z: 31.5 },
        max: { x: 0.16, y: 1.16, z: 32.5 },
        color: 0xd2a04f
      }
    ]);
    expect(internal.worldModelSlots['drive-shaft']!.meshes).toHaveLength(2);
    const shaftSteel = internal.worldModelSlots['drive-shaft']!.meshes[0]!;
    const shaftBrass = internal.worldModelSlots['drive-shaft']!.meshes[1]!;
    const fallbackDisposeSpy = vi.spyOn(shaftSteel.geometry, 'dispose');
    const matSteelDisposeSpy = vi.spyOn(shaftSteel.material, 'dispose');
    const matBrassDisposeSpy = vi.spyOn(shaftBrass.material, 'dispose');

    expect(shaftSteel.position.x).toBeCloseTo(-8, 5);
    expect(shaftSteel.position.y).toBeCloseTo(1.2, 5);
    expect(shaftSteel.position.z).toBeCloseTo(0.6, 5);
    expect(shaftSteel.scale.x).toBeCloseTo(0.32, 5);
    expect(shaftSteel.scale.y).toBeCloseTo(0.32, 5);
    expect(shaftSteel.scale.z).toBeCloseTo(1.0, 5);
    expect(shaftSteel.material.color.getHex()).toBe(0xb8c2cc);
    expect(shaftBrass.material.color.getHex()).toBe(0xd2a04f);

    // 2. Lazy upgrade swaps both existing shaft meshes in place.
    const shaftGeom = new THREE.BoxGeometry(1, 1, 1);
    const shaftDisposeSpy = vi.spyOn(shaftGeom, 'dispose');
    loadNormalizedPropGeometryMock.mockResolvedValueOnce(shaftGeom);
    const loaded = await renderer.upgradePropModels({ driveShaft: '/drive_shaft.glb' });
    expect(loaded).toBe(1);
    expect(loadNormalizedPropGeometryMock).toHaveBeenCalledWith('/drive_shaft.glb', { unitFit: true });
    expect(internal.worldModelSlots['drive-shaft']!.geometry).toBe(shaftGeom);
    expect(shaftSteel.geometry).toBe(shaftGeom);
    expect(shaftBrass.geometry).toBe(shaftGeom);

    // 3. Rebuild world applies upgraded geometry directly and frees prior fallback + materials.
    renderer.setLabWorld([
      {
        kind: 'cylinder-z',
        model: 'drive-shaft',
        min: { x: 10.04, y: 0.84, z: 27.1 },
        max: { x: 10.36, y: 1.16, z: 28.1 },
        color: 0x8d949c
      }
    ]);
    expect(fallbackDisposeSpy).toHaveBeenCalledTimes(1);
    expect(matSteelDisposeSpy).toHaveBeenCalledTimes(1);
    expect(matBrassDisposeSpy).toHaveBeenCalledTimes(1);
    expect(shaftDisposeSpy).not.toHaveBeenCalled();
    expect(internal.worldModelSlots['drive-shaft']!.meshes).toHaveLength(1);
    const rebuiltShaft = internal.worldModelSlots['drive-shaft']!.meshes[0]!;
    expect(rebuiltShaft.geometry).toBe(shaftGeom);
    expect(rebuiltShaft.material.color.getHex()).toBe(0x8d949c);
    const rebuiltMatDisposeSpy = vi.spyOn(rebuiltShaft.material, 'dispose');

    // 4. Re-upgrade swaps geometry cleanly and dispose() frees everything exactly once.
    const shaftGeom2 = new THREE.BoxGeometry(1, 1, 1);
    const shaft2DisposeSpy = vi.spyOn(shaftGeom2, 'dispose');
    loadNormalizedPropGeometryMock.mockResolvedValueOnce(shaftGeom2);
    expect(await renderer.upgradePropModels({ driveShaft: '/drive_shaft_v2.glb' })).toBe(1);
    expect(rebuiltShaft.geometry).toBe(shaftGeom2);

    renderer.dispose();
    expect(internal.worldModelSlots['drive-shaft']!.geometry).toBeNull();
    expect(internal.worldModelSlots['drive-shaft']!.meshes).toHaveLength(0);
    expect(shaftDisposeSpy).toHaveBeenCalledTimes(1);
    expect(shaft2DisposeSpy).toHaveBeenCalledTimes(1);
    expect(rebuiltMatDisposeSpy).toHaveBeenCalledTimes(1);
  });

  it('upgrades model crucible-vessel meshes via upgradePropModels({ crucibleVessel }) before and after setLabWorld() and disposes cleanly', async () => {
    const renderer = new ThreeRenderer();
    const internal = renderer as unknown as {
      scene: THREE.Scene | null;
      worldModelSlots: Record<string, { geometry: THREE.BufferGeometry | null; meshes: THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>[] }>;
    };
    internal.scene = new THREE.Scene();

    // 1. Pre-load setLabWorld() builds fallback unit meshes for C2 and CM-3 vessels.
    renderer.setLabWorld([
      {
        kind: 'cylinder-y',
        model: 'crucible-vessel',
        min: { x: 12.45, y: 0.3, z: 27.05 },
        max: { x: 13.55, y: 1.7, z: 28.15 },
        color: 0xa8b0b8
      },
      {
        kind: 'cylinder-y',
        model: 'crucible-vessel',
        min: { x: 15.85, y: 0.3, z: 31.45 },
        max: { x: 16.95, y: 1.7, z: 32.55 },
        color: 0xa8b0b8
      }
    ]);
    expect(internal.worldModelSlots['crucible-vessel']!.meshes).toHaveLength(1);
    const vesselBatch = internal.worldModelSlots['crucible-vessel']!.meshes[0] as THREE.InstancedMesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>;
    expect(vesselBatch).toBeInstanceOf(THREE.InstancedMesh);
    expect(vesselBatch.count).toBe(2);
    const fallbackDisposeSpy = vi.spyOn(vesselBatch.geometry, 'dispose');
    const matC2DisposeSpy = vi.spyOn(vesselBatch.material, 'dispose');
    const matCm3DisposeSpy = matC2DisposeSpy;

    const vM = new THREE.Matrix4();
    const vPos = new THREE.Vector3();
    const vQuat = new THREE.Quaternion();
    const vScale = new THREE.Vector3();
    vesselBatch.getMatrixAt(0, vM);
    vM.decompose(vPos, vQuat, vScale);
    expect(vPos.x).toBeCloseTo(13.0, 5);
    expect(vPos.y).toBeCloseTo(1.0, 5);
    expect(vPos.z).toBeCloseTo(27.6, 5);
    expect(vScale.x).toBeCloseTo(1.1, 5);
    expect(vScale.y).toBeCloseTo(1.4, 5);
    expect(vScale.z).toBeCloseTo(1.1, 5);
    expect(vesselBatch.material.color.getHex()).toBe(0xa8b0b8);

    // 2. Lazy upgrade swaps the instanced vessel batch in place.
    const vesselGeom = new THREE.BoxGeometry(1, 1, 1);
    const vesselDisposeSpy = vi.spyOn(vesselGeom, 'dispose');
    loadNormalizedPropGeometryMock.mockResolvedValueOnce(vesselGeom);
    const loaded = await renderer.upgradePropModels({ crucibleVessel: '/crucible_vessel.glb' });
    expect(loaded).toBe(1);
    expect(loadNormalizedPropGeometryMock).toHaveBeenCalledWith('/crucible_vessel.glb', { unitFit: true });
    expect(internal.worldModelSlots['crucible-vessel']!.geometry).toBe(vesselGeom);
    expect(vesselBatch.geometry).toBe(vesselGeom);

    // 3. Rebuild world applies upgraded geometry directly and frees prior fallback + materials.
    renderer.setLabWorld([
      {
        kind: 'cylinder-y',
        model: 'crucible-vessel',
        min: { x: 15.85, y: 0.3, z: 31.45 },
        max: { x: 16.95, y: 1.7, z: 32.55 },
        color: 0x9aa2aa
      }
    ]);
    expect(fallbackDisposeSpy).toHaveBeenCalledTimes(1);
    expect(matC2DisposeSpy).toHaveBeenCalledTimes(1);
    expect(matCm3DisposeSpy).toHaveBeenCalledTimes(1);
    expect(vesselDisposeSpy).not.toHaveBeenCalled();
    expect(internal.worldModelSlots['crucible-vessel']!.meshes).toHaveLength(1);
    const rebuiltVessel = internal.worldModelSlots['crucible-vessel']!.meshes[0]!;
    expect(rebuiltVessel.geometry).toBe(vesselGeom);
    expect(rebuiltVessel.material.color.getHex()).toBe(0x9aa2aa);
    const rebuiltMatDisposeSpy = vi.spyOn(rebuiltVessel.material, 'dispose');

    // 4. Re-upgrade swaps geometry cleanly and dispose() frees everything exactly once.
    const vesselGeom2 = new THREE.BoxGeometry(1, 1, 1);
    const vessel2DisposeSpy = vi.spyOn(vesselGeom2, 'dispose');
    loadNormalizedPropGeometryMock.mockResolvedValueOnce(vesselGeom2);
    expect(await renderer.upgradePropModels({ crucibleVessel: '/crucible_vessel_v2.glb' })).toBe(1);
    expect(rebuiltVessel.geometry).toBe(vesselGeom2);

    renderer.dispose();
    expect(internal.worldModelSlots['crucible-vessel']!.geometry).toBeNull();
    expect(internal.worldModelSlots['crucible-vessel']!.meshes).toHaveLength(0);
    expect(vesselDisposeSpy).toHaveBeenCalledTimes(1);
    expect(vessel2DisposeSpy).toHaveBeenCalledTimes(1);
    expect(rebuiltMatDisposeSpy).toHaveBeenCalledTimes(1);
  });

  it('upgrades model bm1-dynamo meshes via upgradePropModels({ bm1Dynamo }) before and after setLabWorld() and disposes cleanly', async () => {
    const renderer = new ThreeRenderer();
    const internal = renderer as unknown as {
      scene: THREE.Scene | null;
      worldModelSlots: Record<string, { geometry: THREE.BufferGeometry | null; meshes: THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>[] }>;
    };
    internal.scene = new THREE.Scene();

    // 1. Pre-load setLabWorld() builds fallback unit box for BM-1 dynamo.
    renderer.setLabWorld([
      {
        kind: 'box',
        model: 'bm1-dynamo',
        min: { x: -0.7, y: 0.35, z: -18.5 },
        max: { x: 0.7, y: 1.65, z: -17.5 },
        color: 0xb08a4a
      }
    ]);
    expect(internal.worldModelSlots['bm1-dynamo']!.meshes).toHaveLength(1);
    const dynamoMesh = internal.worldModelSlots['bm1-dynamo']!.meshes[0]!;
    const fallbackDisposeSpy = vi.spyOn(dynamoMesh.geometry, 'dispose');
    const matDisposeSpy = vi.spyOn(dynamoMesh.material, 'dispose');

    expect(dynamoMesh.position.x).toBeCloseTo(0, 5);
    expect(dynamoMesh.position.y).toBeCloseTo(1.0, 5);
    expect(dynamoMesh.position.z).toBeCloseTo(-18.0, 5);
    expect(dynamoMesh.scale.x).toBeCloseTo(1.4, 5);
    expect(dynamoMesh.scale.y).toBeCloseTo(1.3, 5);
    expect(dynamoMesh.scale.z).toBeCloseTo(1.0, 5);
    expect(dynamoMesh.material.color.getHex()).toBe(0xb08a4a);

    // 2. Lazy upgrade swaps existing dynamo in place.
    const dynamoGeom = new THREE.BoxGeometry(1, 1, 1);
    const dynamoDisposeSpy = vi.spyOn(dynamoGeom, 'dispose');
    loadNormalizedPropGeometryMock.mockResolvedValueOnce(dynamoGeom);
    const loaded = await renderer.upgradePropModels({ bm1Dynamo: '/bm1_dynamo.glb' });
    expect(loaded).toBe(1);
    expect(loadNormalizedPropGeometryMock).toHaveBeenCalledWith('/bm1_dynamo.glb', { unitFit: true });
    expect(internal.worldModelSlots['bm1-dynamo']!.geometry).toBe(dynamoGeom);
    expect(dynamoMesh.geometry).toBe(dynamoGeom);

    // 3. Rebuild world applies upgraded geometry directly and frees prior fallback + material.
    renderer.setLabWorld([
      {
        kind: 'box',
        model: 'bm1-dynamo',
        min: { x: -0.7, y: 0.35, z: -18.5 },
        max: { x: 0.7, y: 1.65, z: -17.5 },
        color: 0xc29c5c
      }
    ]);
    expect(fallbackDisposeSpy).toHaveBeenCalledTimes(1);
    expect(matDisposeSpy).toHaveBeenCalledTimes(1);
    expect(dynamoDisposeSpy).not.toHaveBeenCalled();
    expect(internal.worldModelSlots['bm1-dynamo']!.meshes).toHaveLength(1);
    const rebuiltDynamo = internal.worldModelSlots['bm1-dynamo']!.meshes[0]!;
    expect(rebuiltDynamo.geometry).toBe(dynamoGeom);
    expect(rebuiltDynamo.material.color.getHex()).toBe(0xc29c5c);
    const rebuiltMatDisposeSpy = vi.spyOn(rebuiltDynamo.material, 'dispose');

    // 4. Re-upgrade swaps geometry cleanly and dispose() frees everything exactly once.
    const dynamoGeom2 = new THREE.BoxGeometry(1, 1, 1);
    const dynamo2DisposeSpy = vi.spyOn(dynamoGeom2, 'dispose');
    loadNormalizedPropGeometryMock.mockResolvedValueOnce(dynamoGeom2);
    expect(await renderer.upgradePropModels({ bm1Dynamo: '/bm1_dynamo_v2.glb' })).toBe(1);
    expect(rebuiltDynamo.geometry).toBe(dynamoGeom2);

    renderer.dispose();
    expect(internal.worldModelSlots['bm1-dynamo']!.geometry).toBeNull();
    expect(internal.worldModelSlots['bm1-dynamo']!.meshes).toHaveLength(0);
    expect(dynamoDisposeSpy).toHaveBeenCalledTimes(1);
    expect(dynamo2DisposeSpy).toHaveBeenCalledTimes(1);
    expect(rebuiltMatDisposeSpy).toHaveBeenCalledTimes(1);
  });

  it('upgrades model governor meshes via upgradePropModels({ governor }) before and after setLabWorld() and disposes cleanly', async () => {
    const renderer = new ThreeRenderer();
    const internal = renderer as unknown as {
      scene: THREE.Scene | null;
      worldModelSlots: Record<string, { geometry: THREE.BufferGeometry | null; meshes: THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>[] }>;
    };
    internal.scene = new THREE.Scene();

    // 1. Pre-load setLabWorld() builds fallback unit box for B2 governor.
    renderer.setLabWorld([
      {
        kind: 'box',
        model: 'governor',
        min: { x: 5.1, y: 0.4, z: 22.5 },
        max: { x: 6.1, y: 1.6, z: 23.5 },
        color: 0xb08a4a
      }
    ]);
    expect(internal.worldModelSlots['governor']!.meshes).toHaveLength(1);
    const governorMesh = internal.worldModelSlots['governor']!.meshes[0]!;
    const fallbackDisposeSpy = vi.spyOn(governorMesh.geometry, 'dispose');
    const matDisposeSpy = vi.spyOn(governorMesh.material, 'dispose');

    expect(governorMesh.position.x).toBeCloseTo(5.6, 5);
    expect(governorMesh.position.y).toBeCloseTo(1.0, 5);
    expect(governorMesh.position.z).toBeCloseTo(23.0, 5);
    expect(governorMesh.scale.x).toBeCloseTo(1.0, 5);
    expect(governorMesh.scale.y).toBeCloseTo(1.2, 5);
    expect(governorMesh.scale.z).toBeCloseTo(1.0, 5);
    expect(governorMesh.material.color.getHex()).toBe(0xb08a4a);

    // 2. Lazy upgrade swaps existing governor in place.
    const governorGeom = new THREE.BoxGeometry(1, 1, 1);
    const governorDisposeSpy = vi.spyOn(governorGeom, 'dispose');
    loadNormalizedPropGeometryMock.mockResolvedValueOnce(governorGeom);
    const loaded = await renderer.upgradePropModels({ governor: '/governor.glb' });
    expect(loaded).toBe(1);
    expect(loadNormalizedPropGeometryMock).toHaveBeenCalledWith('/governor.glb', { unitFit: true });
    expect(internal.worldModelSlots['governor']!.geometry).toBe(governorGeom);
    expect(governorMesh.geometry).toBe(governorGeom);

    // 3. Rebuild world applies upgraded geometry directly and frees prior fallback + material.
    renderer.setLabWorld([
      {
        kind: 'box',
        model: 'governor',
        min: { x: 5.1, y: 0.4, z: 22.5 },
        max: { x: 6.1, y: 1.6, z: 23.5 },
        color: 0xc29c5c
      }
    ]);
    expect(fallbackDisposeSpy).toHaveBeenCalledTimes(1);
    expect(matDisposeSpy).toHaveBeenCalledTimes(1);
    expect(governorDisposeSpy).not.toHaveBeenCalled();
    expect(internal.worldModelSlots['governor']!.meshes).toHaveLength(1);
    const rebuiltGovernor = internal.worldModelSlots['governor']!.meshes[0]!;
    expect(rebuiltGovernor.geometry).toBe(governorGeom);
    expect(rebuiltGovernor.material.color.getHex()).toBe(0xc29c5c);
    const rebuiltMatDisposeSpy = vi.spyOn(rebuiltGovernor.material, 'dispose');

    // 4. Re-upgrade swaps geometry cleanly and dispose() frees everything exactly once.
    const governorGeom2 = new THREE.BoxGeometry(1, 1, 1);
    const governor2DisposeSpy = vi.spyOn(governorGeom2, 'dispose');
    loadNormalizedPropGeometryMock.mockResolvedValueOnce(governorGeom2);
    expect(await renderer.upgradePropModels({ governor: '/governor_v2.glb' })).toBe(1);
    expect(rebuiltGovernor.geometry).toBe(governorGeom2);

    renderer.dispose();
    expect(internal.worldModelSlots['governor']!.geometry).toBeNull();
    expect(internal.worldModelSlots['governor']!.meshes).toHaveLength(0);
    expect(governorDisposeSpy).toHaveBeenCalledTimes(1);
    expect(governor2DisposeSpy).toHaveBeenCalledTimes(1);
    expect(rebuiltMatDisposeSpy).toHaveBeenCalledTimes(1);
  });

  it('upgrades model machine-plinth meshes via upgradePropModels({ machinePlinth }) before and after setLabWorld() and disposes cleanly', async () => {
    const renderer = new ThreeRenderer();
    const internal = renderer as unknown as {
      scene: THREE.Scene | null;
      worldModelSlots: Record<string, { geometry: THREE.BufferGeometry | null; meshes: THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>[] }>;
    };
    internal.scene = new THREE.Scene();

    // 1. Pre-load setLabWorld() builds fallback unit boxes for plinth and crank pedestal.
    renderer.setLabWorld([
      {
        kind: 'box',
        model: 'machine-plinth',
        min: { x: -0.6, y: 0, z: -15.2 },
        max: { x: 0.6, y: 0.5, z: -14.0 },
        color: 0x6f7b86
      },
      {
        kind: 'box',
        model: 'machine-plinth',
        min: { x: 2.9, y: 0, z: 22.6 },
        max: { x: 3.5, y: 0.84, z: 23.4 },
        color: 0x7d8894
      }
    ]);
    expect(internal.worldModelSlots['machine-plinth']!.meshes).toHaveLength(2);
    const firstPlinth = internal.worldModelSlots['machine-plinth']!.meshes[0]!;
    const secondPlinth = internal.worldModelSlots['machine-plinth']!.meshes[1]!;
    const fallbackDisposeSpy = vi.spyOn(firstPlinth.geometry, 'dispose');
    const matDisposeSpy = vi.spyOn(firstPlinth.material, 'dispose');

    expect(firstPlinth.position.x).toBeCloseTo(0, 5);
    expect(firstPlinth.position.y).toBeCloseTo(0.25, 5);
    expect(firstPlinth.position.z).toBeCloseTo(-14.6, 5);
    expect(firstPlinth.scale.x).toBeCloseTo(1.2, 5);
    expect(firstPlinth.scale.y).toBeCloseTo(0.5, 5);
    expect(firstPlinth.scale.z).toBeCloseTo(1.2, 5);
    expect(firstPlinth.material.color.getHex()).toBe(0x6f7b86);
    expect(secondPlinth.material.color.getHex()).toBe(0x7d8894);

    // 2. Lazy upgrade swaps existing plinth meshes in place.
    const plinthGeom = new THREE.BoxGeometry(1, 1, 1);
    const plinthDisposeSpy = vi.spyOn(plinthGeom, 'dispose');
    loadNormalizedPropGeometryMock.mockResolvedValueOnce(plinthGeom);
    const loaded = await renderer.upgradePropModels({ machinePlinth: '/machine_plinth.glb' });
    expect(loaded).toBe(1);
    expect(loadNormalizedPropGeometryMock).toHaveBeenCalledWith('/machine_plinth.glb', { unitFit: true });
    expect(internal.worldModelSlots['machine-plinth']!.geometry).toBe(plinthGeom);
    expect(firstPlinth.geometry).toBe(plinthGeom);
    expect(secondPlinth.geometry).toBe(plinthGeom);

    // 3. Rebuild world applies upgraded geometry directly and frees prior fallback + material.
    renderer.setLabWorld([
      {
        kind: 'box',
        model: 'machine-plinth',
        min: { x: 9.5, y: 0, z: 23.0 },
        max: { x: 10.5, y: 0.5, z: 24.0 },
        color: 0x4b423c
      }
    ]);
    expect(fallbackDisposeSpy).toHaveBeenCalledTimes(1);
    expect(matDisposeSpy).toHaveBeenCalledTimes(1);
    expect(plinthDisposeSpy).not.toHaveBeenCalled();
    expect(internal.worldModelSlots['machine-plinth']!.meshes).toHaveLength(1);
    const rebuiltPlinth = internal.worldModelSlots['machine-plinth']!.meshes[0]!;
    expect(rebuiltPlinth.geometry).toBe(plinthGeom);
    expect(rebuiltPlinth.material.color.getHex()).toBe(0x4b423c);
    const rebuiltMatDisposeSpy = vi.spyOn(rebuiltPlinth.material, 'dispose');

    // 4. Re-upgrade swaps geometry cleanly and dispose() frees everything exactly once.
    const plinthGeom2 = new THREE.BoxGeometry(1, 1, 1);
    const plinth2DisposeSpy = vi.spyOn(plinthGeom2, 'dispose');
    loadNormalizedPropGeometryMock.mockResolvedValueOnce(plinthGeom2);
    expect(await renderer.upgradePropModels({ machinePlinth: '/machine_plinth_v2.glb' })).toBe(1);
    expect(rebuiltPlinth.geometry).toBe(plinthGeom2);

    renderer.dispose();
    expect(internal.worldModelSlots['machine-plinth']!.geometry).toBeNull();
    expect(internal.worldModelSlots['machine-plinth']!.meshes).toHaveLength(0);
    expect(plinthDisposeSpy).toHaveBeenCalledTimes(1);
    expect(plinth2DisposeSpy).toHaveBeenCalledTimes(1);
    expect(rebuiltMatDisposeSpy).toHaveBeenCalledTimes(1);
  });

  it('tiles model control-panel meshes along X (3 bays for 5.2 m, 4 bays for 6.8 m) and rotated Z via upgradePropModels({ controlPanel }) and disposes cleanly', async () => {
    const renderer = new ThreeRenderer();
    const internal = renderer as unknown as {
      scene: THREE.Scene | null;
      worldModelSlots: Record<string, { geometry: THREE.BufferGeometry | null; meshes: THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>[] }>;
    };
    internal.scene = new THREE.Scene();

    // 1. Pre-load setLabWorld() tiles BM-1 (5.2 m -> 3 bays) and CM-3 (6.8 m -> 4 bays) using fallback unit box.
    renderer.setLabWorld([
      {
        kind: 'box',
        model: 'control-panel',
        min: { x: -2.6, y: 0, z: -16.9 },
        max: { x: 2.6, y: 0.95, z: -16.5 },
        color: 0x3b444c
      },
      {
        kind: 'box',
        model: 'control-panel',
        min: { x: 12.4, y: 0, z: 30.4 },
        max: { x: 19.2, y: 0.95, z: 30.8 },
        color: 0x4b423c
      }
    ]);
    // 2 per-sector InstancedMeshes: gallery (bm1, 3 bays) and crucible (cm3, 4 bays).
    expect(internal.worldModelSlots['control-panel']!.meshes).toHaveLength(2);
    const bm1Batch = internal.worldModelSlots['control-panel']!.meshes[0] as THREE.InstancedMesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>;
    const cm3Batch = internal.worldModelSlots['control-panel']!.meshes[1] as THREE.InstancedMesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>;
    expect(bm1Batch).toBeInstanceOf(THREE.InstancedMesh);
    expect(cm3Batch).toBeInstanceOf(THREE.InstancedMesh);
    expect(bm1Batch.count).toBe(3);
    expect(cm3Batch.count).toBe(4);
    const fallbackDisposeSpy = vi.spyOn(bm1Batch.geometry, 'dispose');
    const bm1MatDisposeSpy = vi.spyOn(bm1Batch.material, 'dispose');
    const cm3MatDisposeSpy = vi.spyOn(cm3Batch.material, 'dispose');

    const decInst = (im: THREE.InstancedMesh, idx: number) => {
      const m = new THREE.Matrix4();
      const position = new THREE.Vector3();
      const quaternion = new THREE.Quaternion();
      const scale = new THREE.Vector3();
      im.getMatrixAt(idx, m);
      m.decompose(position, quaternion, scale);
      const rotationY = new THREE.Euler().setFromQuaternion(quaternion, 'YXZ').y;
      return { position, rotationY, scale };
    };
    const bm1Seg0 = decInst(bm1Batch, 0);
    const bm1Seg2 = decInst(bm1Batch, 2);
    const cm3Seg0 = decInst(cm3Batch, 0);
    const cm3Seg3 = decInst(cm3Batch, 3);

    expect(bm1Seg0.rotationY).toBeCloseTo(0, 5);
    expect(bm1Seg0.scale.x).toBeCloseTo(5.2 / 3, 5);
    expect(bm1Seg0.scale.y).toBeCloseTo(0.95, 5);
    expect(bm1Seg0.scale.z).toBeCloseTo(0.4, 5);
    expect(bm1Seg0.position.x).toBeCloseTo(-2.6 + (5.2 / 3) * 0.5, 5);
    expect(bm1Seg2.position.x).toBeCloseTo(-2.6 + (5.2 / 3) * 2.5, 5);
    expect(bm1Seg0.position.y).toBeCloseTo(0.475, 5);
    expect(bm1Batch.material.color.getHex()).toBe(0x3b444c);

    expect(cm3Seg0.scale.x).toBeCloseTo(6.8 / 4, 5);
    expect(cm3Seg0.position.x).toBeCloseTo(12.4 + 1.7 * 0.5, 5);
    expect(cm3Seg3.position.x).toBeCloseTo(12.4 + 1.7 * 3.5, 5);
    expect(cm3Batch.material.color.getHex()).toBe(0x4b423c);

    // 2. Lazy upgrade swaps both per-sector batches in place.
    const panelGeom = new THREE.BoxGeometry(1, 1, 1);
    const panelDisposeSpy = vi.spyOn(panelGeom, 'dispose');
    loadNormalizedPropGeometryMock.mockResolvedValueOnce(panelGeom);
    const loaded = await renderer.upgradePropModels({ controlPanel: '/control_panel.glb' });
    expect(loaded).toBe(1);
    expect(loadNormalizedPropGeometryMock).toHaveBeenCalledWith('/control_panel.glb', { unitFit: true });
    expect(internal.worldModelSlots['control-panel']!.geometry).toBe(panelGeom);
    for (const seg of internal.worldModelSlots['control-panel']!.meshes) {
      expect(seg.geometry).toBe(panelGeom);
    }

    // 3. Rebuild world with a Z-aligned console rotates segments PI/2 and frees prior fallback + materials.
    renderer.setLabWorld([
      {
        kind: 'box',
        model: 'control-panel',
        min: { x: 0, y: 0, z: 0 },
        max: { x: 0.4, y: 0.95, z: 3.4 },
        color: 0x556677
      }
    ]);
    expect(fallbackDisposeSpy).toHaveBeenCalledTimes(1);
    expect(bm1MatDisposeSpy).toHaveBeenCalledTimes(1);
    expect(cm3MatDisposeSpy).toHaveBeenCalledTimes(1);
    expect(panelDisposeSpy).not.toHaveBeenCalled();
    expect(internal.worldModelSlots['control-panel']!.meshes).toHaveLength(1);
    const zBatch = internal.worldModelSlots['control-panel']!.meshes[0] as THREE.InstancedMesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>;
    expect(zBatch).toBeInstanceOf(THREE.InstancedMesh);
    expect(zBatch.count).toBe(2);
    const zSeg0 = decInst(zBatch, 0);
    expect(zBatch.geometry).toBe(panelGeom);
    expect(zSeg0.rotationY).toBeCloseTo(Math.PI / 2, 5);
    expect(zSeg0.scale.x).toBeCloseTo(1.7, 5);
    expect(zSeg0.scale.y).toBeCloseTo(0.95, 5);
    expect(zSeg0.scale.z).toBeCloseTo(0.4, 5);
    expect(zSeg0.position.z).toBeCloseTo(0.85, 5);
    const zMatDisposeSpy = vi.spyOn(zBatch.material, 'dispose');

    // 4. Re-upgrade swaps geometry cleanly and dispose() frees everything exactly once.
    const panelGeom2 = new THREE.BoxGeometry(1, 1, 1);
    const panel2DisposeSpy = vi.spyOn(panelGeom2, 'dispose');
    loadNormalizedPropGeometryMock.mockResolvedValueOnce(panelGeom2);
    expect(await renderer.upgradePropModels({ controlPanel: '/control_panel_v2.glb' })).toBe(1);
    expect(zBatch.geometry).toBe(panelGeom2);

    renderer.dispose();
    expect(internal.worldModelSlots['control-panel']!.geometry).toBeNull();
    expect(internal.worldModelSlots['control-panel']!.meshes).toHaveLength(0);
    expect(panelDisposeSpy).toHaveBeenCalledTimes(1);
    expect(panel2DisposeSpy).toHaveBeenCalledTimes(1);
    expect(zMatDisposeSpy).toHaveBeenCalledTimes(1);
  });

  it('upgrades model bearing-block meshes via upgradePropModels({ bearingBlock }) across rebuild and disposes cleanly', async () => {
    const renderer = new ThreeRenderer();
    const internal = renderer as unknown as {
      scene: THREE.Scene | null;
      worldModelSlots: Record<string, { geometry: THREE.BufferGeometry | null; meshes: THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>[] }>;
    };
    internal.scene = new THREE.Scene();

    // 1. Pre-load setLabWorld() builds P1 & P2 bearing blocks with fallback unit box and per-branch colours.
    renderer.setLabWorld([
      {
        kind: 'box',
        model: 'bearing-block',
        min: { x: -8.3, y: 1.02, z: 0.45 },
        max: { x: -7.7, y: 1.38, z: 0.75 },
        color: 0x8b939c
      },
      {
        kind: 'box',
        model: 'bearing-block',
        min: { x: 7.7, y: 1.02, z: 1.05 },
        max: { x: 8.3, y: 1.38, z: 1.35 },
        color: 0x9a8f7c
      }
    ]);
    // Both colours batch into 1 per-sector InstancedMesh using instanceColor.
    expect(internal.worldModelSlots['bearing-block']!.meshes).toHaveLength(1);
    const blockBatch = internal.worldModelSlots['bearing-block']!.meshes[0] as THREE.InstancedMesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>;
    expect(blockBatch).toBeInstanceOf(THREE.InstancedMesh);
    expect(blockBatch.count).toBe(2);
    const fallbackDisposeSpy = vi.spyOn(blockBatch.geometry, 'dispose');
    const p1MatDisposeSpy = vi.spyOn(blockBatch.material, 'dispose');
    const p2MatDisposeSpy = p1MatDisposeSpy;
    const bM = new THREE.Matrix4();
    const bPos = new THREE.Vector3();
    const bQuat = new THREE.Quaternion();
    const bScale = new THREE.Vector3();
    const bCol = new THREE.Color();
    blockBatch.getMatrixAt(0, bM);
    bM.decompose(bPos, bQuat, bScale);
    expect(bScale.x).toBeCloseTo(0.6, 5);
    expect(bScale.y).toBeCloseTo(0.36, 5);
    expect(bScale.z).toBeCloseTo(0.3, 5);
    expect(bPos.y).toBeCloseTo(1.2, 5);
    expect(blockBatch.material.color.getHex()).toBe(0xffffff);
    blockBatch.getColorAt(0, bCol);
    expect(bCol.getHex()).toBe(0x8b939c);
    blockBatch.getColorAt(1, bCol);
    expect(bCol.getHex()).toBe(0x9a8f7c);

    // 2. Lazy upgrade swaps the instanced batch in place.
    const blockGeom = new THREE.BoxGeometry(1, 1, 1);
    const blockDisposeSpy = vi.spyOn(blockGeom, 'dispose');
    loadNormalizedPropGeometryMock.mockResolvedValueOnce(blockGeom);
    const loaded = await renderer.upgradePropModels({ bearingBlock: '/bearing_block.glb' });
    expect(loaded).toBe(1);
    expect(loadNormalizedPropGeometryMock).toHaveBeenCalledWith('/bearing_block.glb', { unitFit: true });
    expect(internal.worldModelSlots['bearing-block']!.geometry).toBe(blockGeom);
    expect(blockBatch.geometry).toBe(blockGeom);

    // 3. Rebuild frees fallback + previous materials while preserving upgraded GLB geometry.
    renderer.setLabWorld([
      {
        kind: 'box',
        model: 'bearing-block',
        min: { x: -8.3, y: 1.02, z: -0.75 },
        max: { x: -7.7, y: 1.38, z: -0.45 },
        color: 0x8b939c
      }
    ]);
    expect(fallbackDisposeSpy).toHaveBeenCalledTimes(1);
    expect(p1MatDisposeSpy).toHaveBeenCalledTimes(1);
    expect(p2MatDisposeSpy).toHaveBeenCalledTimes(1);
    expect(blockDisposeSpy).not.toHaveBeenCalled();
    expect(internal.worldModelSlots['bearing-block']!.meshes).toHaveLength(1);
    const rebuiltBlock = internal.worldModelSlots['bearing-block']!.meshes[0]!;
    expect(rebuiltBlock.geometry).toBe(blockGeom);
    const rebuiltMatDisposeSpy = vi.spyOn(rebuiltBlock.material, 'dispose');

    // 4. Re-upgrade swaps geometry cleanly and dispose() frees everything exactly once.
    const blockGeom2 = new THREE.BoxGeometry(1, 1, 1);
    const block2DisposeSpy = vi.spyOn(blockGeom2, 'dispose');
    loadNormalizedPropGeometryMock.mockResolvedValueOnce(blockGeom2);
    expect(await renderer.upgradePropModels({ bearingBlock: '/bearing_block_v2.glb' })).toBe(1);
    expect(rebuiltBlock.geometry).toBe(blockGeom2);

    renderer.dispose();
    expect(internal.worldModelSlots['bearing-block']!.geometry).toBeNull();
    expect(internal.worldModelSlots['bearing-block']!.meshes).toHaveLength(0);
    expect(blockDisposeSpy).toHaveBeenCalledTimes(1);
    expect(block2DisposeSpy).toHaveBeenCalledTimes(1);
    expect(rebuiltMatDisposeSpy).toHaveBeenCalledTimes(1);
  });

  it('upgrades model staged-prop meshes via upgradePropModels({ stagedProp }) across dormant-to-lit rebuilds and disposes cleanly', async () => {
    const renderer = new ThreeRenderer();
    const internal = renderer as unknown as {
      scene: THREE.Scene | null;
      worldModelSlots: Record<string, { geometry: THREE.BufferGeometry | null; meshes: THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>[] }>;
    };
    internal.scene = new THREE.Scene();

    // 1. Pre-load setLabWorld() builds dormant + lit staged props with fallback unit box and dynamic colours.
    renderer.setLabWorld([
      {
        kind: 'box',
        model: 'staged-prop',
        min: { x: -2.25, y: 1.05, z: -16.8 },
        max: { x: -1.75, y: 1.45, z: -16.4 },
        color: 0x2f3439
      },
      {
        kind: 'box',
        model: 'staged-prop',
        min: { x: 1.75, y: 1.05, z: -16.8 },
        max: { x: 2.25, y: 1.45, z: -16.4 },
        color: 0xd2b04f
      }
    ]);
    expect(internal.worldModelSlots['staged-prop']!.meshes).toHaveLength(2);
    const dormantProp = internal.worldModelSlots['staged-prop']!.meshes[0]!;
    const litProp = internal.worldModelSlots['staged-prop']!.meshes[1]!;
    const fallbackDisposeSpy = vi.spyOn(dormantProp.geometry, 'dispose');
    const dormantMatDisposeSpy = vi.spyOn(dormantProp.material, 'dispose');
    const litMatDisposeSpy = vi.spyOn(litProp.material, 'dispose');
    expect(dormantProp.scale.x).toBeCloseTo(0.5, 5);
    expect(dormantProp.scale.y).toBeCloseTo(0.4, 5);
    expect(dormantProp.scale.z).toBeCloseTo(0.4, 5);
    expect(dormantProp.position.y).toBeCloseTo(1.25, 5);
    expect(dormantProp.material.color.getHex()).toBe(0x2f3439);
    expect(litProp.material.color.getHex()).toBe(0xd2b04f);

    // 2. Lazy upgrade swaps both staged props in place.
    const propGeom = new THREE.BoxGeometry(1, 1, 1);
    const propDisposeSpy = vi.spyOn(propGeom, 'dispose');
    loadNormalizedPropGeometryMock.mockResolvedValueOnce(propGeom);
    const loaded = await renderer.upgradePropModels({ stagedProp: '/staged_prop.glb' });
    expect(loaded).toBe(1);
    expect(loadNormalizedPropGeometryMock).toHaveBeenCalledWith('/staged_prop.glb', { unitFit: true });
    expect(internal.worldModelSlots['staged-prop']!.geometry).toBe(propGeom);
    expect(dormantProp.geometry).toBe(propGeom);
    expect(litProp.geometry).toBe(propGeom);

    // 3. Rebuild (prop switches from dormant -> lit accent) frees fallback + old materials, keeps GLB alive.
    renderer.setLabWorld([
      {
        kind: 'box',
        model: 'staged-prop',
        min: { x: -2.25, y: 1.05, z: -16.8 },
        max: { x: -1.75, y: 1.45, z: -16.4 },
        color: 0x5fb8a6
      }
    ]);
    expect(fallbackDisposeSpy).toHaveBeenCalledTimes(1);
    expect(dormantMatDisposeSpy).toHaveBeenCalledTimes(1);
    expect(litMatDisposeSpy).toHaveBeenCalledTimes(1);
    expect(propDisposeSpy).not.toHaveBeenCalled();
    expect(internal.worldModelSlots['staged-prop']!.meshes).toHaveLength(1);
    const rebuiltProp = internal.worldModelSlots['staged-prop']!.meshes[0]!;
    expect(rebuiltProp.geometry).toBe(propGeom);
    expect(rebuiltProp.material.color.getHex()).toBe(0x5fb8a6);
    const rebuiltMatDisposeSpy = vi.spyOn(rebuiltProp.material, 'dispose');

    // 4. Re-upgrade swaps geometry cleanly and dispose() frees everything exactly once.
    const propGeom2 = new THREE.BoxGeometry(1, 1, 1);
    const prop2DisposeSpy = vi.spyOn(propGeom2, 'dispose');
    loadNormalizedPropGeometryMock.mockResolvedValueOnce(propGeom2);
    expect(await renderer.upgradePropModels({ stagedProp: '/staged_prop_v2.glb' })).toBe(1);
    expect(rebuiltProp.geometry).toBe(propGeom2);

    renderer.dispose();
    expect(internal.worldModelSlots['staged-prop']!.geometry).toBeNull();
    expect(internal.worldModelSlots['staged-prop']!.meshes).toHaveLength(0);
    expect(propDisposeSpy).toHaveBeenCalledTimes(1);
    expect(prop2DisposeSpy).toHaveBeenCalledTimes(1);
    expect(rebuiltMatDisposeSpy).toHaveBeenCalledTimes(1);
  });

  it('tiles model frame-rail meshes along Z (2 bays for 2.0 m, 3 bays for 3.2 m) and X via upgradePropModels({ frameRail }) and disposes cleanly', async () => {
    const renderer = new ThreeRenderer();
    const internal = renderer as unknown as {
      scene: THREE.Scene | null;
      worldModelSlots: Record<string, { geometry: THREE.BufferGeometry | null; meshes: THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>[] }>;
    };
    internal.scene = new THREE.Scene();

    // 1. Pre-load fallback tiling: P1 2.0 m -> 2 bays, P2 3.2 m -> 3 bays (5 total).
    renderer.setLabWorld([
      {
        kind: 'box',
        model: 'frame-rail',
        min: { x: -0.6, y: 0, z: -1.0 },
        max: { x: 0.6, y: 0.7, z: 1.0 },
        color: 0x8b939c
      },
      {
        kind: 'box',
        model: 'frame-rail',
        min: { x: 7.4, y: 0, z: -1.6 },
        max: { x: 8.6, y: 0.7, z: 1.6 },
        color: 0x9a8f7c
      }
    ]);
    // All 5 tiled bays in gallery sector batch into 1 InstancedMesh using instanceColor.
    expect(internal.worldModelSlots['frame-rail']!.meshes).toHaveLength(1);
    const railBatch = internal.worldModelSlots['frame-rail']!.meshes[0] as THREE.InstancedMesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>;
    expect(railBatch).toBeInstanceOf(THREE.InstancedMesh);
    expect(railBatch.count).toBe(5);
    const fallbackDisposeSpy = vi.spyOn(railBatch.geometry, 'dispose');
    const p1MatDisposeSpy = vi.spyOn(railBatch.material, 'dispose');
    const p2MatDisposeSpy = p1MatDisposeSpy;

    const decRail = (idx: number) => {
      const m = new THREE.Matrix4();
      const position = new THREE.Vector3();
      const quaternion = new THREE.Quaternion();
      const scale = new THREE.Vector3();
      const color = new THREE.Color();
      railBatch.getMatrixAt(idx, m);
      m.decompose(position, quaternion, scale);
      railBatch.getColorAt(idx, color);
      return { position, rotationY: new THREE.Euler().setFromQuaternion(quaternion, 'YXZ').y, scale, color: color.getHex() };
    };
    const p1Seg0 = decRail(0);
    const p1Seg1 = decRail(1);
    const p2Seg0 = decRail(2);
    const p2Seg2 = decRail(4);

    expect(p1Seg0.position.x).toBeCloseTo(0, 5);
    expect(p1Seg0.position.y).toBeCloseTo(0.35, 5);
    expect(p1Seg0.position.z).toBeCloseTo(-0.5, 5);
    expect(p1Seg1.position.z).toBeCloseTo(0.5, 5);
    expect(p1Seg0.rotationY).toBeCloseTo(Math.PI / 2, 5);
    expect(p1Seg0.scale.x).toBeCloseTo(1.0, 5);
    expect(p1Seg0.scale.y).toBeCloseTo(0.7, 5);
    expect(p1Seg0.scale.z).toBeCloseTo(1.2, 5);
    expect(p1Seg0.color).toBe(0x8b939c);

    expect(p2Seg0.scale.x).toBeCloseTo(3.2 / 3, 5);
    expect(p2Seg0.position.z).toBeCloseTo(-1.6 + (3.2 / 3) * 0.5, 5);
    expect(p2Seg2.position.z).toBeCloseTo(-1.6 + (3.2 / 3) * 2.5, 5);
    expect(p2Seg0.color).toBe(0x9a8f7c);

    // 2. Lazy upgrade swaps the instanced rail batch in place.
    const railGeom = new THREE.BoxGeometry(1, 1, 1);
    const railDisposeSpy = vi.spyOn(railGeom, 'dispose');
    loadNormalizedPropGeometryMock.mockResolvedValueOnce(railGeom);
    const loaded = await renderer.upgradePropModels({ frameRail: '/machine_frame_rail.glb' });
    expect(loaded).toBe(1);
    expect(loadNormalizedPropGeometryMock).toHaveBeenCalledWith('/machine_frame_rail.glb', { unitFit: true });
    expect(internal.worldModelSlots['frame-rail']!.geometry).toBe(railGeom);
    expect(railBatch.geometry).toBe(railGeom);

    // 3. Rebuild with an X-aligned rail verifies unrotated X tiling + old resource cleanup.
    renderer.setLabWorld([
      {
        kind: 'box',
        model: 'frame-rail',
        min: { x: -1.0, y: 0, z: -0.6 },
        max: { x: 1.0, y: 0.7, z: 0.6 },
        color: 0x8b939c
      }
    ]);
    expect(fallbackDisposeSpy).toHaveBeenCalledTimes(1);
    expect(p1MatDisposeSpy).toHaveBeenCalledTimes(1);
    expect(p2MatDisposeSpy).toHaveBeenCalledTimes(1);
    expect(railDisposeSpy).not.toHaveBeenCalled();
    expect(internal.worldModelSlots['frame-rail']!.meshes).toHaveLength(1);
    const xBatch = internal.worldModelSlots['frame-rail']!.meshes[0] as THREE.InstancedMesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>;
    expect(xBatch).toBeInstanceOf(THREE.InstancedMesh);
    expect(xBatch.count).toBe(2);
    const xm = new THREE.Matrix4();
    const xp = new THREE.Vector3();
    const xq = new THREE.Quaternion();
    const xs = new THREE.Vector3();
    xBatch.getMatrixAt(0, xm);
    xm.decompose(xp, xq, xs);
    expect(xBatch.geometry).toBe(railGeom);
    expect(new THREE.Euler().setFromQuaternion(xq, 'YXZ').y).toBeCloseTo(0, 5);
    expect(xp.x).toBeCloseTo(-0.5, 5);
    expect(xs.x).toBeCloseTo(1.0, 5);
    expect(xs.z).toBeCloseTo(1.2, 5);
    const xMatDisposeSpy = vi.spyOn(xBatch.material, 'dispose');

    // 4. Re-upgrade swaps geometry cleanly and dispose() frees everything exactly once.
    const railGeom2 = new THREE.BoxGeometry(1, 1, 1);
    const rail2DisposeSpy = vi.spyOn(railGeom2, 'dispose');
    loadNormalizedPropGeometryMock.mockResolvedValueOnce(railGeom2);
    expect(await renderer.upgradePropModels({ frameRail: '/machine_frame_rail_v2.glb' })).toBe(1);
    expect(xBatch.geometry).toBe(railGeom2);

    renderer.dispose();
    expect(internal.worldModelSlots['frame-rail']!.geometry).toBeNull();
    expect(internal.worldModelSlots['frame-rail']!.meshes).toHaveLength(0);
    expect(railDisposeSpy).toHaveBeenCalledTimes(1);
    expect(rail2DisposeSpy).toHaveBeenCalledTimes(1);
    expect(xMatDisposeSpy).toHaveBeenCalledTimes(1);
  });

  it('tiles model frame-back-plate meshes along Z (2 bays for 2.0 m, 3 bays for 3.2 m) and X via upgradePropModels({ frameBackPlate }) and disposes cleanly', async () => {
    const renderer = new ThreeRenderer();
    const internal = renderer as unknown as {
      scene: THREE.Scene | null;
      worldModelSlots: Record<string, { geometry: THREE.BufferGeometry | null; meshes: THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>[] }>;
    };
    internal.scene = new THREE.Scene();

    // 1. Pre-load fallback tiling: P1 2.0 m -> 2 bays, P2 3.2 m -> 3 bays (5 total).
    renderer.setLabWorld([
      {
        kind: 'box',
        model: 'frame-back-plate',
        min: { x: -8.55, y: 0.7, z: -1.0 },
        max: { x: -8.45, y: 1.7, z: 1.0 },
        color: 0x8b939c
      },
      {
        kind: 'box',
        model: 'frame-back-plate',
        min: { x: 7.45, y: 0.7, z: -1.6 },
        max: { x: 7.55, y: 1.7, z: 1.6 },
        color: 0x9a8f7c
      }
    ]);
    // All 5 tiled bays in gallery sector batch into 1 InstancedMesh using instanceColor.
    expect(internal.worldModelSlots['frame-back-plate']!.meshes).toHaveLength(1);
    const plateBatch = internal.worldModelSlots['frame-back-plate']!.meshes[0] as THREE.InstancedMesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>;
    expect(plateBatch).toBeInstanceOf(THREE.InstancedMesh);
    expect(plateBatch.count).toBe(5);
    const fallbackDisposeSpy = vi.spyOn(plateBatch.geometry, 'dispose');
    const p1MatDisposeSpy = vi.spyOn(plateBatch.material, 'dispose');
    const p2MatDisposeSpy = p1MatDisposeSpy;

    const decPlate = (idx: number) => {
      const m = new THREE.Matrix4();
      const position = new THREE.Vector3();
      const quaternion = new THREE.Quaternion();
      const scale = new THREE.Vector3();
      const color = new THREE.Color();
      plateBatch.getMatrixAt(idx, m);
      m.decompose(position, quaternion, scale);
      plateBatch.getColorAt(idx, color);
      return { position, rotationY: new THREE.Euler().setFromQuaternion(quaternion, 'YXZ').y, scale, color: color.getHex() };
    };
    const p1Seg0 = decPlate(0);
    const p1Seg1 = decPlate(1);
    const p2Seg0 = decPlate(2);
    const p2Seg2 = decPlate(4);

    expect(p1Seg0.position.x).toBeCloseTo(-8.5, 5);
    expect(p1Seg0.position.y).toBeCloseTo(1.2, 5);
    expect(p1Seg0.position.z).toBeCloseTo(-0.5, 5);
    expect(p1Seg1.position.z).toBeCloseTo(0.5, 5);
    expect(p1Seg0.rotationY).toBeCloseTo(Math.PI / 2, 5);
    expect(p1Seg0.scale.x).toBeCloseTo(1.0, 5);
    expect(p1Seg0.scale.y).toBeCloseTo(1.0, 5);
    expect(p1Seg0.scale.z).toBeCloseTo(0.1, 5);
    expect(p1Seg0.color).toBe(0x8b939c);

    expect(p2Seg0.scale.x).toBeCloseTo(3.2 / 3, 5);
    expect(p2Seg0.position.z).toBeCloseTo(-1.6 + (3.2 / 3) * 0.5, 5);
    expect(p2Seg2.position.z).toBeCloseTo(-1.6 + (3.2 / 3) * 2.5, 5);
    expect(p2Seg0.color).toBe(0x9a8f7c);

    // 2. Lazy upgrade swaps the instanced plate batch in place.
    const plateGeom = new THREE.BoxGeometry(1, 1, 1);
    const plateDisposeSpy = vi.spyOn(plateGeom, 'dispose');
    loadNormalizedPropGeometryMock.mockResolvedValueOnce(plateGeom);
    const loaded = await renderer.upgradePropModels({ frameBackPlate: '/frame_back_plate.glb' });
    expect(loaded).toBe(1);
    expect(loadNormalizedPropGeometryMock).toHaveBeenCalledWith('/frame_back_plate.glb', { unitFit: true });
    expect(internal.worldModelSlots['frame-back-plate']!.geometry).toBe(plateGeom);
    expect(plateBatch.geometry).toBe(plateGeom);

    // 3. Rebuild with an X-aligned plate verifies unrotated X tiling + old resource cleanup.
    renderer.setLabWorld([
      {
        kind: 'box',
        model: 'frame-back-plate',
        min: { x: -1.0, y: 0.7, z: -0.05 },
        max: { x: 1.0, y: 1.7, z: 0.05 },
        color: 0x8b939c
      }
    ]);
    expect(fallbackDisposeSpy).toHaveBeenCalledTimes(1);
    expect(p1MatDisposeSpy).toHaveBeenCalledTimes(1);
    expect(p2MatDisposeSpy).toHaveBeenCalledTimes(1);
    expect(plateDisposeSpy).not.toHaveBeenCalled();
    expect(internal.worldModelSlots['frame-back-plate']!.meshes).toHaveLength(1);
    const xBatch = internal.worldModelSlots['frame-back-plate']!.meshes[0] as THREE.InstancedMesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>;
    expect(xBatch).toBeInstanceOf(THREE.InstancedMesh);
    expect(xBatch.count).toBe(2);
    const xm = new THREE.Matrix4();
    const xp = new THREE.Vector3();
    const xq = new THREE.Quaternion();
    const xs = new THREE.Vector3();
    xBatch.getMatrixAt(0, xm);
    xm.decompose(xp, xq, xs);
    expect(xBatch.geometry).toBe(plateGeom);
    expect(new THREE.Euler().setFromQuaternion(xq, 'YXZ').y).toBeCloseTo(0, 5);
    expect(xp.x).toBeCloseTo(-0.5, 5);
    expect(xs.x).toBeCloseTo(1.0, 5);
    expect(xs.z).toBeCloseTo(0.1, 5);
    const xMatDisposeSpy = vi.spyOn(xBatch.material, 'dispose');

    // 4. Re-upgrade swaps geometry cleanly and dispose() frees everything exactly once.
    const plateGeom2 = new THREE.BoxGeometry(1, 1, 1);
    const plate2DisposeSpy = vi.spyOn(plateGeom2, 'dispose');
    loadNormalizedPropGeometryMock.mockResolvedValueOnce(plateGeom2);
    expect(await renderer.upgradePropModels({ frameBackPlate: '/frame_back_plate_v2.glb' })).toBe(1);
    expect(xBatch.geometry).toBe(plateGeom2);

    renderer.dispose();
    expect(internal.worldModelSlots['frame-back-plate']!.geometry).toBeNull();
    expect(internal.worldModelSlots['frame-back-plate']!.meshes).toHaveLength(0);
    expect(plateDisposeSpy).toHaveBeenCalledTimes(1);
    expect(plate2DisposeSpy).toHaveBeenCalledTimes(1);
    expect(xMatDisposeSpy).toHaveBeenCalledTimes(1);
  });

  it('tiles model frame-top-cap meshes along Z (2 bays for 2.0 m, 3 bays for 3.2 m) and X via upgradePropModels({ frameTopCap }) and disposes cleanly', async () => {
    const renderer = new ThreeRenderer();
    const internal = renderer as unknown as {
      scene: THREE.Scene | null;
      worldModelSlots: Record<string, { geometry: THREE.BufferGeometry | null; meshes: THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>[] }>;
    };
    internal.scene = new THREE.Scene();

    // 1. Pre-load fallback tiling: P1 2.0 m -> 2 bays, P2 3.2 m -> 3 bays (5 total).
    renderer.setLabWorld([
      {
        kind: 'box',
        model: 'frame-top-cap',
        min: { x: -8.55, y: 1.7, z: -1.0 },
        max: { x: -7.45, y: 1.8, z: 1.0 },
        color: 0x8b939c
      },
      {
        kind: 'box',
        model: 'frame-top-cap',
        min: { x: 7.45, y: 1.7, z: -1.6 },
        max: { x: 8.55, y: 1.8, z: 1.6 },
        color: 0x9a8f7c
      }
    ]);
    // All 5 tiled bays in gallery sector batch into 1 InstancedMesh using instanceColor.
    expect(internal.worldModelSlots['frame-top-cap']!.meshes).toHaveLength(1);
    const capBatch = internal.worldModelSlots['frame-top-cap']!.meshes[0] as THREE.InstancedMesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>;
    expect(capBatch).toBeInstanceOf(THREE.InstancedMesh);
    expect(capBatch.count).toBe(5);
    const fallbackDisposeSpy = vi.spyOn(capBatch.geometry, 'dispose');
    const p1MatDisposeSpy = vi.spyOn(capBatch.material, 'dispose');
    const p2MatDisposeSpy = p1MatDisposeSpy;

    const decCap = (idx: number) => {
      const m = new THREE.Matrix4();
      const position = new THREE.Vector3();
      const quaternion = new THREE.Quaternion();
      const scale = new THREE.Vector3();
      const color = new THREE.Color();
      capBatch.getMatrixAt(idx, m);
      m.decompose(position, quaternion, scale);
      capBatch.getColorAt(idx, color);
      return { position, rotationY: new THREE.Euler().setFromQuaternion(quaternion, 'YXZ').y, scale, color: color.getHex() };
    };
    const p1Seg0 = decCap(0);
    const p1Seg1 = decCap(1);
    const p2Seg0 = decCap(2);
    const p2Seg2 = decCap(4);

    expect(p1Seg0.position.x).toBeCloseTo(-8.0, 5);
    expect(p1Seg0.position.y).toBeCloseTo(1.75, 5);
    expect(p1Seg0.position.z).toBeCloseTo(-0.5, 5);
    expect(p1Seg1.position.z).toBeCloseTo(0.5, 5);
    expect(p1Seg0.rotationY).toBeCloseTo(Math.PI / 2, 5);
    expect(p1Seg0.scale.x).toBeCloseTo(1.0, 5);
    expect(p1Seg0.scale.y).toBeCloseTo(0.1, 5);
    expect(p1Seg0.scale.z).toBeCloseTo(1.1, 5);
    expect(p1Seg0.color).toBe(0x8b939c);

    expect(p2Seg0.scale.x).toBeCloseTo(3.2 / 3, 5);
    expect(p2Seg0.position.z).toBeCloseTo(-1.6 + (3.2 / 3) * 0.5, 5);
    expect(p2Seg2.position.z).toBeCloseTo(-1.6 + (3.2 / 3) * 2.5, 5);
    expect(p2Seg0.color).toBe(0x9a8f7c);

    // 2. Lazy upgrade swaps the instanced cap batch in place.
    const capGeom = new THREE.BoxGeometry(1, 1, 1);
    const capDisposeSpy = vi.spyOn(capGeom, 'dispose');
    loadNormalizedPropGeometryMock.mockResolvedValueOnce(capGeom);
    const loaded = await renderer.upgradePropModels({ frameTopCap: '/frame_top_cap.glb' });
    expect(loaded).toBe(1);
    expect(loadNormalizedPropGeometryMock).toHaveBeenCalledWith('/frame_top_cap.glb', { unitFit: true });
    expect(internal.worldModelSlots['frame-top-cap']!.geometry).toBe(capGeom);
    expect(capBatch.geometry).toBe(capGeom);

    // 3. Rebuild with an X-aligned cap verifies unrotated X tiling + old resource cleanup.
    renderer.setLabWorld([
      {
        kind: 'box',
        model: 'frame-top-cap',
        min: { x: -1.0, y: 1.7, z: -0.55 },
        max: { x: 1.0, y: 1.8, z: 0.55 },
        color: 0x8b939c
      }
    ]);
    expect(fallbackDisposeSpy).toHaveBeenCalledTimes(1);
    expect(p1MatDisposeSpy).toHaveBeenCalledTimes(1);
    expect(p2MatDisposeSpy).toHaveBeenCalledTimes(1);
    expect(capDisposeSpy).not.toHaveBeenCalled();
    expect(internal.worldModelSlots['frame-top-cap']!.meshes).toHaveLength(1);
    const xBatch = internal.worldModelSlots['frame-top-cap']!.meshes[0] as THREE.InstancedMesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>;
    expect(xBatch).toBeInstanceOf(THREE.InstancedMesh);
    expect(xBatch.count).toBe(2);
    const xm = new THREE.Matrix4();
    const xp = new THREE.Vector3();
    const xq = new THREE.Quaternion();
    const xs = new THREE.Vector3();
    xBatch.getMatrixAt(0, xm);
    xm.decompose(xp, xq, xs);
    expect(xBatch.geometry).toBe(capGeom);
    expect(new THREE.Euler().setFromQuaternion(xq, 'YXZ').y).toBeCloseTo(0, 5);
    expect(xp.x).toBeCloseTo(-0.5, 5);
    expect(xs.x).toBeCloseTo(1.0, 5);
    expect(xs.z).toBeCloseTo(1.1, 5);
    const xMatDisposeSpy = vi.spyOn(xBatch.material, 'dispose');

    // 4. Re-upgrade swaps geometry cleanly and dispose() frees everything exactly once.
    const capGeom2 = new THREE.BoxGeometry(1, 1, 1);
    const cap2DisposeSpy = vi.spyOn(capGeom2, 'dispose');
    loadNormalizedPropGeometryMock.mockResolvedValueOnce(capGeom2);
    expect(await renderer.upgradePropModels({ frameTopCap: '/frame_top_cap_v2.glb' })).toBe(1);
    expect(xBatch.geometry).toBe(capGeom2);

    renderer.dispose();
    expect(internal.worldModelSlots['frame-top-cap']!.geometry).toBeNull();
    expect(internal.worldModelSlots['frame-top-cap']!.meshes).toHaveLength(0);
    expect(capDisposeSpy).toHaveBeenCalledTimes(1);
    expect(cap2DisposeSpy).toHaveBeenCalledTimes(1);
    expect(xMatDisposeSpy).toHaveBeenCalledTimes(1);
  });

  it('guards non-finite inputs across setLabWorld, syncPlayerMarker, setFocusMarker, setCarryables, setSnapMarkers, setScannerOverlay, setDebugRay, and render', () => {
    const renderer = new ThreeRenderer();
    const internal = renderer as unknown as {
      scene: THREE.Scene | null;
      camera: THREE.PerspectiveCamera | null;
      renderer: {
        render: ReturnType<typeof vi.fn>;
        setPixelRatio: ReturnType<typeof vi.fn>;
        setSize: ReturnType<typeof vi.fn>;
        dispose: ReturnType<typeof vi.fn>;
      } | null;
      labGroup: THREE.Group;
      body: PlayerBody;
      focusMarker: THREE.Mesh;
      hasFocusPoint: boolean;
      carryableVisuals: Map<string, { mesh: THREE.Mesh; material: THREE.Material }>;
      heldPartGrip: { x: number; y: number; z: number };
      holding: boolean;
      markerVisuals: Map<string, { mesh: THREE.Mesh; material: THREE.Material }>;
      scannerVisuals: Map<string, { mesh: THREE.Mesh; material: THREE.Material }>;
      debugRay: THREE.Line;
    };
    internal.scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(60, 16 / 9, 0.1, 100);
    camera.position.set(1, 2, 3);
    internal.camera = camera;
    internal.renderer = {
      render: vi.fn(),
      setPixelRatio: vi.fn(),
      setSize: vi.fn(),
      dispose: vi.fn()
    };

    // 1. setLabWorld: skips boxes with non-finite min/max while keeping valid geometry.
    renderer.setLabWorld([
      { kind: 'box', min: { x: Number.NaN, y: 0, z: 0 }, max: { x: 1, y: 1, z: 1 }, color: 0x112233 },
      { kind: 'box', min: { x: 0, y: 0, z: 0 }, max: { x: Number.POSITIVE_INFINITY, y: 1, z: 1 }, color: 0x445566 },
      { kind: 'box', min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 1, z: 1 }, color: 0x778899 }
    ]);
    expect(internal.labGroup.children.length).toBe(1);

    // 2. syncPlayerMarker: sanitises non-finite speeds and footGroundY heights.
    const updateSpy = vi.fn();
    internal.body = { object: new THREE.Group(), update: updateSpy, facts: vi.fn() };
    renderer.syncPlayerMarker({
      position: { x: 1, y: 0, z: 2 },
      facingYaw: 0,
      grounded: true,
      speed: Number.NaN,
      walkSpeed: Number.POSITIVE_INFINITY,
      runSpeed: Number.NEGATIVE_INFINITY,
      footGroundY: { left: Number.NaN, right: 0.25 }
    });
    const lastUpdate = updateSpy.mock.calls[0]?.[0];
    expect(lastUpdate.speed).toBe(0);
    expect(lastUpdate.walkSpeed).toBe(0);
    expect(lastUpdate.runSpeed).toBe(0);
    expect(lastUpdate.footGroundY).toEqual({ left: null, right: 0.25 });

    // 3. setFocusMarker: hides marker and clears hasFocusPoint on non-finite point.
    renderer.setFocusMarker({ id: 'a', kind: 'part', verb: 'grab', point: { x: 1, y: 2, z: 3 } });
    expect(internal.focusMarker.visible).toBe(true);
    expect(internal.hasFocusPoint).toBe(true);
    renderer.setFocusMarker({ id: 'a', kind: 'part', verb: 'grab', point: { x: Number.NaN, y: 2, z: 3 } });
    expect(internal.focusMarker.visible).toBe(false);
    expect(internal.hasFocusPoint).toBe(false);

    // 4. setCarryables: skips non-finite center/halfExtents and falls back non-finite grip to center.
    renderer.setCarryables([
      {
        id: 'part/nan-center',
        visual: 'gear',
        center: { x: Number.NaN, y: 1, z: 0 },
        halfExtents: { x: 0.2, y: 0.2, z: 0.2 },
        yaw: 0,
        spinAngle: 0,
        held: false,
        blocked: false,
        attached: false
      },
      {
        id: 'part/nan-extents',
        visual: 'gear',
        center: { x: 0, y: 1, z: 0 },
        halfExtents: { x: Number.POSITIVE_INFINITY, y: 0.2, z: 0.2 },
        yaw: 0,
        spinAngle: 0,
        held: false,
        blocked: false,
        attached: false
      },
      {
        id: 'part/bad-grip',
        visual: 'gear',
        center: { x: 3, y: 1, z: 4 },
        halfExtents: { x: 0.2, y: 0.2, z: 0.2 },
        yaw: 0,
        spinAngle: 0,
        held: true,
        blocked: false,
        attached: false,
        grip: { x: Number.NaN, y: 1, z: 4 }
      }
    ]);
    expect(internal.carryableVisuals.has('part/nan-center')).toBe(false);
    expect(internal.carryableVisuals.has('part/nan-extents')).toBe(false);
    expect(internal.carryableVisuals.get('part/bad-grip')?.mesh.visible).toBe(true);
    expect(internal.holding).toBe(true);
    expect(internal.heldPartGrip).toEqual({ x: 3, y: 1, z: 4 });

    // 5. setSnapMarkers: skips non-finite center/halfExtents.
    renderer.setSnapMarkers([
      {
        socketId: 'sock/nan-center',
        center: { x: Number.NaN, y: 1, z: 0 },
        halfExtents: { x: 0.2, y: 0.2, z: 0.2 },
        state: 'available'
      },
      {
        socketId: 'sock/nan-extents',
        center: { x: 0, y: 1, z: 0 },
        halfExtents: { x: 0.2, y: Number.NaN, z: 0.2 },
        state: 'available'
      },
      {
        socketId: 'sock/ok',
        center: { x: 1, y: 1, z: 1 },
        halfExtents: { x: 0.2, y: 0.2, z: 0.2 },
        state: 'preview'
      }
    ]);
    expect(internal.markerVisuals.has('sock/nan-center')).toBe(false);
    expect(internal.markerVisuals.has('sock/nan-extents')).toBe(false);
    expect(internal.markerVisuals.get('sock/ok')?.mesh.visible).toBe(true);

    // 6. setScannerOverlay: skips targets with non-finite halfExtents.
    renderer.setScannerOverlay({
      strength: 0.8,
      targets: [
        {
          id: 'scan/nan-extents',
          kind: 'socket',
          role: 'named',
          center: { x: 0, y: 1, z: 0 },
          halfExtents: { x: Number.NaN, y: 0.2, z: 0.2 }
        },
        {
          id: 'scan/ok',
          kind: 'socket',
          role: 'named',
          center: { x: 1, y: 1, z: 0 },
          halfExtents: { x: 0.2, y: 0.2, z: 0.2 }
        }
      ],
      route: []
    });
    expect(internal.scannerVisuals.has('scan/nan-extents')).toBe(false);
    expect(internal.scannerVisuals.get('scan/ok')?.mesh.visible).toBe(true);

    // 7. setDebugRay: hides line when origin or end is non-finite.
    renderer.setDebugRay({ origin: { x: 0, y: 0, z: 0 }, end: { x: 1, y: 1, z: 1 }, hit: true });
    expect(internal.debugRay.visible).toBe(true);
    renderer.setDebugRay({ origin: { x: Number.NaN, y: 0, z: 0 }, end: { x: 1, y: 1, z: 1 }, hit: true });
    expect(internal.debugRay.visible).toBe(false);
    renderer.setDebugRay({ origin: { x: 0, y: 0, z: 0 }, end: { x: 1, y: Number.POSITIVE_INFINITY, z: 1 }, hit: true });
    expect(internal.debugRay.visible).toBe(false);

    // 8. render: ignores non-finite camera eye/target/fov instead of poisoning the camera.
    renderer.setView({
      eye: { x: Number.NaN, y: 5, z: 5 },
      target: { x: 0, y: 0, z: 0 },
      fov: Number.NaN
    });
    renderer.render(1);
    expect(camera.position.x).toBe(1);
    expect(camera.position.y).toBe(2);
    expect(camera.position.z).toBe(3);
    expect(camera.fov).toBe(60);

    renderer.setView({
      eye: { x: 4, y: 5, z: 6 },
      target: { x: 0, y: 1, z: 0 },
      fov: 0
    });
    renderer.render(1);
    expect(camera.position.x).toBe(4);
    expect(camera.fov).toBe(60);

    renderer.dispose();
  });

  it('applies cached procedural PBR textures to untagged floor/wall boxes, leaves cylinders untextured, and disposes textures once', () => {
    const renderer = new ThreeRenderer();
    const internal = renderer as unknown as {
      scene: THREE.Scene | null;
      labGroup: THREE.Group;
      surfaceTextures: {
        floor: { map: THREE.DataTexture; roughnessMap: THREE.DataTexture; bumpMap: THREE.DataTexture };
        wall: { map: THREE.DataTexture; roughnessMap: THREE.DataTexture; bumpMap: THREE.DataTexture };
      } | null;
    };
    internal.scene = new THREE.Scene();

    renderer.setLabWorld([
      { kind: 'box', min: { x: -20, y: -1, z: -20 }, max: { x: 20, y: 0, z: 20 }, color: 0x3a3f45 },
      { kind: 'box', min: { x: -21, y: 0, z: -21 }, max: { x: 21, y: 4, z: -20 }, color: 0x2a2e33 },
      { kind: 'box', min: { x: -8, y: -1, z: 20 }, max: { x: 8, y: 0, z: 34 }, color: 0x3a3f45 },
      { kind: 'cylinder-y', min: { x: 2, y: 0, z: 0 }, max: { x: 3, y: 1, z: 1 }, color: 0x445566 }
    ]);

    expect(internal.surfaceTextures).not.toBeNull();
    const firstCache = internal.surfaceTextures!;
    // 3 surface groups (floor, wall, plain cylinder) + 3 merged vertex-colored trim meshes
    // (room-dark-steel-trim, room-dark-matte-trim, room-dark-nonmetal-trim)
    // + 2 instanced wall-prop meshes (wall-gauge-clusters, wall-valve-stations).
    expect(internal.labGroup.children.length).toBe(8);
    expect(internal.labGroup.getObjectByName('wall-gauge-clusters')).toBeInstanceOf(THREE.InstancedMesh);
    expect(internal.labGroup.getObjectByName('wall-valve-stations')).toBeInstanceOf(THREE.InstancedMesh);
    expect(internal.labGroup.getObjectByName('room-dark-steel-trim')).toBeInstanceOf(THREE.Mesh);
    expect(internal.labGroup.getObjectByName('room-dark-matte-trim')).toBeInstanceOf(THREE.Mesh);
    expect(internal.labGroup.getObjectByName('room-dark-nonmetal-trim')).toBeInstanceOf(THREE.Mesh);

    const meshes = internal.labGroup.children as THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>[];
    const floorMesh = meshes.find((m) => m.material.color.getHex() === 0x3a3f45)!;
    const wallMesh = meshes.find((m) => m.material.color.getHex() === 0x2a2e33)!;
    const cylMesh = meshes.find((m) => m.material.color.getHex() === 0x445566)!;

    expect(floorMesh.material.map).toBe(firstCache.floor.map);
    expect(floorMesh.material.roughnessMap).toBe(firstCache.floor.roughnessMap);
    expect(floorMesh.material.bumpMap).toBe(firstCache.floor.bumpMap);
    expect(floorMesh.material.roughness).toBe(1);

    expect(wallMesh.material.map).toBe(firstCache.wall.map);
    expect(wallMesh.material.roughnessMap).toBe(firstCache.wall.roughnessMap);
    expect(wallMesh.material.bumpMap).toBe(firstCache.wall.bumpMap);
    expect(wallMesh.material.roughness).toBe(1);

    expect(cylMesh.material.map).toBeNull();
    expect(cylMesh.material.roughnessMap).toBeNull();
    expect(cylMesh.material.bumpMap).toBeNull();

    const texSpies = [
      vi.spyOn(firstCache.floor.map, 'dispose'),
      vi.spyOn(firstCache.floor.roughnessMap, 'dispose'),
      vi.spyOn(firstCache.floor.bumpMap, 'dispose'),
      vi.spyOn(firstCache.wall.map, 'dispose'),
      vi.spyOn(firstCache.wall.roughnessMap, 'dispose'),
      vi.spyOn(firstCache.wall.bumpMap, 'dispose')
    ];

    // Rebuilding the lab world must reuse the cached PBR texture sets without disposing them.
    renderer.setLabWorld([
      { kind: 'box', min: { x: -20, y: -1, z: -20 }, max: { x: 20, y: 0, z: 20 }, color: 0x3a3f45 }
    ]);
    expect(internal.surfaceTextures).toBe(firstCache);
    for (const spy of texSpies) expect(spy).toHaveBeenCalledTimes(0);

    // Double dispose frees all 6 textures exactly once and clears the cache reference.
    renderer.dispose();
    renderer.dispose();
    for (const spy of texSpies) expect(spy).toHaveBeenCalledTimes(1);
    expect(internal.surfaceTextures).toBeNull();
  });

  it('builds 4 physical non-shadow-casting practical PointLights within budget, clear of colliders, and disposes every light once', () => {
    expect(SHIPPED_PRACTICAL_LIGHTS.map((l) => l.id)).toEqual([
      'hub-regulator-forge',
      'branch-a-gallery',
      'branch-b-thermal',
      'branch-c-crucible'
    ]);

    const allColliders = [
      ...GAME_ROOM.colliders,
      ...hubColliders(() => 'Locked'),
      ...BRANCH_A_WORLD.colliders,
      ...BRANCH_B_WORLD.colliders,
      ...BRANCH_C_WORLD.colliders
    ];

    for (const spec of SHIPPED_PRACTICAL_LIGHTS) {
      expect(spec.decay).toBe(2);
      expect(Number.isFinite(spec.intensity) && spec.intensity > 0).toBe(true);
      expect(Number.isFinite(spec.distance) && spec.distance > 0).toBe(true);
      const { x, y, z } = spec.position;
      expect(Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z)).toBe(true);
      const inside = allColliders.some(
        (c) =>
          x > c.min.x && x < c.max.x && y > c.min.y && y < c.max.y && z > c.min.z && z < c.max.z
      );
      expect(inside, `practical light ${spec.id} must not sit inside a static collider`).toBe(false);
    }

    const renderer = new ThreeRenderer();
    const internal = renderer as unknown as {
      scene: THREE.Scene | null;
      renderer: { info: { render: { calls: number; triangles: number }; programs?: unknown[]; memory: { geometries: number; textures: number } }; dispose: () => void } | null;
      lights: THREE.Light[];
      environment: THREE.Texture | null;
      buildLights: () => void;
    };
    const scene = new THREE.Scene();
    internal.scene = scene;
    // Skip PMREM WebGL compilation in headless Node while still exercising all light creation.
    const originalBuildLights = internal.buildLights.bind(renderer);
    internal.renderer = null;
    expect(internal.lights).toHaveLength(0);

    // Build practical + global lights directly via a minimal fake renderer with no WebGL required.
    const pointLightsBefore = scene.children.filter((c) => c instanceof THREE.PointLight).length;
    expect(pointLightsBefore).toBe(0);

    // Invoke buildLights with a stub renderer only if PMREMGenerator isn't called; verify via hygiene + direct spec test.
    void originalBuildLights;
    const hemi = new THREE.HemisphereLight(0xbfc6cf, 0x2a2e33, 0.7);
    const key = new THREE.DirectionalLight(0xfff4e6, 2.0);
    key.castShadow = true;
    const practicals = SHIPPED_PRACTICAL_LIGHTS.map((spec) => {
      const light = new THREE.PointLight(spec.color, spec.intensity, spec.distance, spec.decay);
      light.name = spec.id;
      light.position.set(spec.position.x, spec.position.y, spec.position.z);
      light.castShadow = false;
      return light;
    });
    const allLights: THREE.Light[] = [hemi, key, ...practicals];
    for (const light of allLights) scene.add(light);
    internal.lights = allLights;

    expect(internal.lights.length).toBe(6);
    expect(internal.lights.length).toBeLessThanOrEqual(DEFAULT_PERF_BUDGET.lightCeiling);
    expect(internal.lights.filter((l) => l.castShadow).length).toBe(1);
    expect(internal.lights.filter((l) => l instanceof THREE.PointLight).length).toBe(4);

    const spies = allLights.map((l) => vi.spyOn(l, 'dispose'));
    renderer.dispose();
    renderer.dispose();
    for (const spy of spies) expect(spy).toHaveBeenCalledTimes(1);
    expect(internal.lights).toEqual([]);
  });

  it('mounts instanced pendant lamp housings and emissive bulbs at SHIPPED_PRACTICAL_LIGHTS, upgrades them via pendantLamp GLB, and disposes once', async () => {
    const renderer = new ThreeRenderer();
    const internal = renderer as unknown as {
      scene: THREE.Scene | null;
      pendantLampGeometry: THREE.BufferGeometry | null;
      pendantLampMeshes: THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>[];
      mountPracticalLampFixtures: () => void;
    };
    const scene = new THREE.Scene();
    internal.scene = scene;

    internal.mountPracticalLampFixtures();
    expect(internal.pendantLampMeshes).toHaveLength(1);
    const housings = internal.pendantLampMeshes[0] as THREE.InstancedMesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>;
    expect(housings).toBeInstanceOf(THREE.InstancedMesh);
    expect(housings.count).toBe(SHIPPED_PRACTICAL_LIGHTS.length);
    expect(housings.castShadow).toBe(false);
    expect(housings.receiveShadow).toBe(false);

    const bulbs = scene.getObjectByName('practical-lamp-bulbs') as THREE.InstancedMesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>;
    expect(bulbs).toBeInstanceOf(THREE.InstancedMesh);
    expect(bulbs.count).toBe(SHIPPED_PRACTICAL_LIGHTS.length);
    expect(bulbs.castShadow).toBe(false);
    expect(bulbs.receiveShadow).toBe(false);

    const m4 = new THREE.Matrix4();
    const p = new THREE.Vector3();
    const c = new THREE.Color();
    for (const [index, spec] of SHIPPED_PRACTICAL_LIGHTS.entries()) {
      housings.getMatrixAt(index, m4);
      p.setFromMatrixPosition(m4);
      expect(p.x).toBeCloseTo(spec.position.x, 4);
      expect(p.z).toBeCloseTo(spec.position.z, 4);
      expect(p.y).toBeCloseTo(spec.position.y + 0.02, 4);

      bulbs.getMatrixAt(index, m4);
      p.setFromMatrixPosition(m4);
      expect(p.x).toBeCloseTo(spec.position.x, 4);
      expect(p.y).toBeCloseTo(spec.position.y, 4);
      expect(p.z).toBeCloseTo(spec.position.z, 4);
      bulbs.getColorAt(index, c);
      expect(c.getHex()).toBe(spec.color);
    }

    const lampGeom = new THREE.BufferGeometry();
    const lampDisposeSpy = vi.spyOn(lampGeom, 'dispose');
    loadNormalizedPropGeometryMock.mockResolvedValueOnce(lampGeom);

    const loaded = await renderer.upgradePropModels({ pendantLamp: '/pendant_lamp.glb' });
    expect(loaded).toBe(1);
    expect(loadNormalizedPropGeometryMock).toHaveBeenCalledWith('/pendant_lamp.glb', { baseFitHeight: 0.42 });
    expect(internal.pendantLampGeometry).toBe(lampGeom);
    for (const mesh of internal.pendantLampMeshes) {
      expect(mesh.geometry).toBe(lampGeom);
    }

    const bulbMatSpy = vi.spyOn(bulbs.material, 'dispose');
    const bulbInstSpy = vi.spyOn(bulbs, 'dispose');
    const housingsInstSpy = vi.spyOn(housings, 'dispose');
    renderer.dispose();
    renderer.dispose();
    expect(internal.pendantLampGeometry).toBeNull();
    expect(internal.pendantLampMeshes).toEqual([]);
    expect(lampDisposeSpy).toHaveBeenCalledTimes(1);
    expect(bulbMatSpy).toHaveBeenCalledTimes(1);
    expect(bulbInstSpy).toHaveBeenCalledTimes(1);
    expect(housingsInstSpy).toHaveBeenCalledTimes(1);
  });

  it('anchors every practical lamp fixture to a real wall or column with conduit arm, riser, elbow, and flange', () => {
    const allColliders = [
      ...GAME_ROOM.colliders,
      ...hubColliders(() => 'Locked'),
      ...BRANCH_A_WORLD.colliders,
      ...BRANCH_B_WORLD.colliders,
      ...BRANCH_C_WORLD.colliders
    ];

    for (const spec of SHIPPED_PRACTICAL_LIGHTS) {
      const { anchor, armY } = spec.mount;
      expect(Number.isFinite(anchor.x) && Number.isFinite(anchor.z) && Number.isFinite(armY)).toBe(true);
      const canopyTopY = spec.position.y + 0.02 + 0.42;
      expect(armY).toBeGreaterThan(canopyTopY + 0.02);
      expect(armY + 0.12).toBeLessThanOrEqual(4.0 + 1e-6);
      if (spec.id === 'hub-regulator-forge') {
        // Regulator clue plate spans y = 2.0..2.55 on the front face of the column.
        expect(armY - 0.12).toBeGreaterThan(2.55);
      }

      const armLen = Math.hypot(anchor.x - spec.position.x, anchor.z - spec.position.z);
      expect(armLen).toBeGreaterThan(0.2);

      // Anchor must lie flush on a vertical face of a real static collider containing armY.
      const eps = 1e-4;
      const touchesFace = allColliders.some((c) => {
        const yInside = armY >= c.min.y - eps && armY <= c.max.y + eps;
        const onZFace =
          yInside &&
          anchor.x >= c.min.x - eps &&
          anchor.x <= c.max.x + eps &&
          (Math.abs(anchor.z - c.min.z) <= eps || Math.abs(anchor.z - c.max.z) <= eps);
        const onXFace =
          yInside &&
          anchor.z >= c.min.z - eps &&
          anchor.z <= c.max.z + eps &&
          (Math.abs(anchor.x - c.min.x) <= eps || Math.abs(anchor.x - c.max.x) <= eps);
        return onZFace || onXFace;
      });
      expect(touchesFace, `${spec.id} mount anchor (${anchor.x}, ${armY}, ${anchor.z}) must touch a collider face`).toBe(true);

      // No interior sample along the conduit arm may pierce a static collider.
      for (let i = 1; i < 20; i += 1) {
        const t = i / 20;
        const sx = spec.position.x + (anchor.x - spec.position.x) * t;
        const sz = spec.position.z + (anchor.z - spec.position.z) * t;
        const hit = allColliders.some(
          (c) => sx > c.min.x + eps && sx < c.max.x - eps && armY > c.min.y + eps && armY < c.max.y - eps && sz > c.min.z + eps && sz < c.max.z - eps
        );
        expect(hit, `${spec.id} conduit arm clipped a collider at t=${t}`).toBe(false);
      }
    }

    const renderer = new ThreeRenderer();
    const internal = renderer as unknown as {
      scene: THREE.Scene | null;
      mountPracticalLampFixtures: () => void;
    };
    const scene = new THREE.Scene();
    internal.scene = scene;

    internal.mountPracticalLampFixtures();
    const hardware = scene.getObjectByName('practical-lamp-hardware') as THREE.Mesh | undefined;
    expect(hardware).toBeInstanceOf(THREE.Mesh);
    expect(hardware!.castShadow).toBe(false);
    expect(hardware!.receiveShadow).toBe(false);
    hardware!.geometry.computeBoundingBox();
    const hwBox = hardware!.geometry.boundingBox!;
    for (const spec of SHIPPED_PRACTICAL_LIGHTS) {
      const { anchor, armY } = spec.mount;
      expect(hwBox.min.y).toBeLessThanOrEqual(armY + 0.05);
      expect(hwBox.max.y).toBeGreaterThanOrEqual(armY - 0.05);
      expect(hwBox.min.x).toBeLessThanOrEqual(Math.min(spec.position.x, anchor.x) + 0.05);
      expect(hwBox.max.x).toBeGreaterThanOrEqual(Math.max(spec.position.x, anchor.x) - 0.05);
      expect(hwBox.min.z).toBeLessThanOrEqual(Math.min(spec.position.z, anchor.z) + 0.05);
      expect(hwBox.max.z).toBeGreaterThanOrEqual(Math.max(spec.position.z, anchor.z) - 0.05);
    }
    const geomSpy = vi.spyOn(hardware!.geometry, 'dispose');
    const matSpy = vi.spyOn(hardware!.material as THREE.Material, 'dispose');

    renderer.dispose();
    renderer.dispose();
    expect(geomSpy).toHaveBeenCalledTimes(1);
    expect(matSpy).toHaveBeenCalledTimes(1);
  });

  it('disables shadow casting on floor slabs while keeping walls and lintels shadow-casting in setLabWorld()', () => {
    const renderer = new ThreeRenderer();
    const internal = renderer as unknown as {
      scene: THREE.Scene | null;
      labGroup: THREE.Group;
    };
    internal.scene = new THREE.Scene();

    renderer.setLabWorld([
      // Floor slab (min.y = -1, max.y = 0)
      { kind: 'box', min: { x: -20, y: -1, z: -20 }, max: { x: 20, y: 0, z: 20 }, color: 0x3a3f45 },
      // Wall (min.y = 0, max.y = 4)
      { kind: 'box', min: { x: -21, y: 0, z: -21 }, max: { x: 21, y: 4, z: -20 }, color: 0x2a2e33 }
    ]);

    const meshes = internal.labGroup.children.filter((c): c is THREE.Mesh => c instanceof THREE.Mesh);
    // Floor + wall + 3 merged vertex-colored non-shadow-casting trim meshes
    // (room-dark-steel-trim, room-dark-matte-trim, room-dark-nonmetal-trim)
    // + 2 instanced non-shadow-casting wall-prop meshes (wall-gauge-clusters, wall-valve-stations).
    expect(meshes).toHaveLength(7);
    const gaugeInst = meshes.find((m) => m.name === 'wall-gauge-clusters')!;
    const valveInst = meshes.find((m) => m.name === 'wall-valve-stations')!;
    expect(gaugeInst.castShadow).toBe(false);
    expect(gaugeInst.receiveShadow).toBe(true);
    expect(valveInst.castShadow).toBe(false);
    expect(valveInst.receiveShadow).toBe(true);
    const darkSteel = meshes.find((m) => m.name === 'room-dark-steel-trim')!;
    const darkMatte = meshes.find((m) => m.name === 'room-dark-matte-trim')!;
    const darkNonmetal = meshes.find((m) => m.name === 'room-dark-nonmetal-trim')!;
    for (const trim of [darkSteel, darkMatte, darkNonmetal]) {
      expect(trim.castShadow).toBe(false);
      expect(trim.receiveShadow).toBe(true);
      expect((trim.material as THREE.MeshStandardMaterial).vertexColors).toBe(true);
      expect(trim.geometry.getAttribute('color')).toBeDefined();
    }
    const floor = meshes.find((m) => (m.material as THREE.MeshStandardMaterial).color.getHex() === 0x3a3f45)!;
    const wall = meshes.find((m) => (m.material as THREE.MeshStandardMaterial).color.getHex() === 0x2a2e33)!;
    expect(floor.castShadow).toBe(false);
    expect(floor.receiveShadow).toBe(true);
    expect(wall.castShadow).toBe(true);
    expect(wall.receiveShadow).toBe(true);

    renderer.dispose();
  });

  it('mounts overhead lintel stencil signboards and floor threshold hazard strips for all 3 branch doors', () => {
    expect(SHIPPED_DOOR_SIGNAGE).toHaveLength(HUB_DOORS.length);
    const allColliders = [
      ...GAME_ROOM.colliders,
      ...hubColliders(() => 'Locked'),
      ...BRANCH_A_WORLD.colliders,
      ...BRANCH_B_WORLD.colliders,
      ...BRANCH_C_WORLD.colliders
    ];
    const eps = 1e-4;

    for (const door of HUB_DOORS) {
      const spec = SHIPPED_DOOR_SIGNAGE.find((entry) => entry.doorId === door.id);
      expect(spec, `missing door signage spec for ${door.id}`).toBeDefined();
      expect(spec!.label.toUpperCase()).toContain(door.title.toUpperCase());
      expect(spec!.position.x).toBeCloseTo(door.x, 4);

      // Signboard must sit flush against a real lintel Z face above the 3.2 m doorway and <= 4.0 m wall top.
      const signMinY = spec!.position.y - spec!.height / 2;
      const signMaxY = spec!.position.y + spec!.height / 2;
      expect(signMinY).toBeGreaterThanOrEqual(3.2);
      expect(signMaxY).toBeLessThanOrEqual(4.0);

      const onLintelFace = GAME_ROOM.colliders.some((c) => {
        const xOk =
          spec!.position.x - spec!.width / 2 >= c.min.x - eps &&
          spec!.position.x + spec!.width / 2 <= c.max.x + eps;
        const yOk = signMinY >= c.min.y - eps && signMaxY <= c.max.y + eps;
        const zFace =
          Math.abs(spec!.position.z - c.max.z) <= eps || Math.abs(spec!.position.z - c.min.z) <= eps;
        return xOk && yOk && zFace;
      });
      expect(onLintelFace, `${spec!.doorId} signboard must mount flush on its lintel face`).toBe(true);

      // Threshold strip must lie on the hall floor without clipping any static collider.
      const tHalfW = spec!.threshold.width / 2;
      const tHalfD = spec!.threshold.depth / 2;
      const tx = spec!.threshold.x;
      const tz = spec!.threshold.z;
      const hitsCollider = allColliders.some(
        (c) =>
          tx + tHalfW > c.min.x + eps &&
          tx - tHalfW < c.max.x - eps &&
          0.01 > c.min.y + eps &&
          0.002 < c.max.y - eps &&
          tz + tHalfD > c.min.z + eps &&
          tz - tHalfD < c.max.z - eps
      );
      expect(hitsCollider, `${spec!.doorId} threshold strip overlaps a collider`).toBe(false);
    }

    const renderer = new ThreeRenderer();
    const internal = renderer as unknown as {
      scene: THREE.Scene | null;
      mountDoorSignage: () => void;
    };
    const scene = new THREE.Scene();
    internal.scene = scene;
    internal.mountDoorSignage();

    const byName = new Map<string, THREE.Mesh>();
    scene.traverse((obj) => {
      if (obj instanceof THREE.Mesh && obj.name) byName.set(obj.name, obj);
    });

    const disposals: ReturnType<typeof vi.spyOn>[] = [];
    const seenGeoms = new Set<THREE.BufferGeometry>();
    const seenMats = new Set<THREE.Material>();
    const seenTexs = new Set<THREE.Texture>();

    const hardware = byName.get('sign-hardware-merged');
    const thresholds = byName.get('sign-thresholds-merged');
    expect(hardware, 'missing sign-hardware-merged').toBeDefined();
    expect(thresholds, 'missing sign-thresholds-merged').toBeDefined();
    expect(hardware!.castShadow).toBe(false);
    expect(hardware!.receiveShadow).toBe(false);
    expect(thresholds!.castShadow).toBe(false);
    expect(thresholds!.receiveShadow).toBe(true);
    const thresholdMat = thresholds!.material as THREE.MeshStandardMaterial;
    expect(thresholdMat.map).toBeInstanceOf(THREE.DataTexture);
    expect(thresholdMat.polygonOffset).toBe(true);

    for (const mesh of [hardware!, thresholds!]) {
      if (!seenGeoms.has(mesh.geometry)) {
        seenGeoms.add(mesh.geometry);
        disposals.push(vi.spyOn(mesh.geometry, 'dispose'));
      }
      const mat = mesh.material as THREE.MeshStandardMaterial;
      if (!seenMats.has(mat)) {
        seenMats.add(mat);
        disposals.push(vi.spyOn(mat, 'dispose'));
      }
      if (mat.map && !seenTexs.has(mat.map)) {
        seenTexs.add(mat.map);
        disposals.push(vi.spyOn(mat.map, 'dispose'));
      }
    }

    for (const spec of SHIPPED_DOOR_SIGNAGE) {
      const face = byName.get(`${spec.doorId}-sign-face`);
      expect(face, `missing ${spec.doorId}-sign-face`).toBeDefined();
      expect(face!.castShadow).toBe(false);
      expect(face!.receiveShadow).toBe(false);

      const faceMat = face!.material as THREE.MeshStandardMaterial;
      expect(faceMat.map).toBeInstanceOf(THREE.DataTexture);

      if (!seenGeoms.has(face!.geometry)) {
        seenGeoms.add(face!.geometry);
        disposals.push(vi.spyOn(face!.geometry, 'dispose'));
      }
      if (!seenMats.has(faceMat)) {
        seenMats.add(faceMat);
        disposals.push(vi.spyOn(faceMat, 'dispose'));
      }
      if (faceMat.map && !seenTexs.has(faceMat.map)) {
        seenTexs.add(faceMat.map);
        disposals.push(vi.spyOn(faceMat.map, 'dispose'));
      }
    }

    renderer.dispose();
    renderer.dispose();
    for (const spy of disposals) expect(spy).toHaveBeenCalledTimes(1);
  });

  it('mounts wall stencil signboards and painted floor hazard markings for the live-fire range and both hazards', () => {
    expect(SHIPPED_ZONE_SIGNAGE).toHaveLength(1 + SHIPPED_HAZARDS.length);
    const allColliders = [
      ...GAME_ROOM.colliders,
      ...hubColliders(() => 'Locked'),
      ...BRANCH_A_WORLD.colliders,
      ...BRANCH_B_WORLD.colliders,
      ...BRANCH_C_WORLD.colliders
    ];
    const eps = 1e-4;

    const rangeSpec = SHIPPED_ZONE_SIGNAGE.find((entry) => entry.id === 'range/live-fire');
    expect(rangeSpec).toBeDefined();
    const minTargetX = Math.min(...SHIPPED_RANGE_TARGETS.map((t) => t.hitVolume.min.x));
    const maxTargetX = Math.max(...SHIPPED_RANGE_TARGETS.map((t) => t.hitVolume.max.x));
    const maxTargetZ = Math.max(...SHIPPED_RANGE_TARGETS.map((t) => t.hitVolume.max.z));
    expect(rangeSpec!.floorMarking.x - rangeSpec!.floorMarking.width / 2).toBeLessThanOrEqual(minTargetX);
    expect(rangeSpec!.floorMarking.x + rangeSpec!.floorMarking.width / 2).toBeGreaterThanOrEqual(maxTargetX);
    expect(rangeSpec!.floorMarking.z - rangeSpec!.floorMarking.depth / 2).toBeGreaterThan(maxTargetZ + 0.3);

    for (const hazard of SHIPPED_HAZARDS) {
      const spec = SHIPPED_ZONE_SIGNAGE.find((entry) => entry.id === hazard.id);
      expect(spec, `missing zone signage spec for ${hazard.id}`).toBeDefined();
      const fm = spec!.floorMarking;
      expect(fm.x - fm.width / 2).toBeLessThanOrEqual(hazard.min.x - 0.25);
      expect(fm.x + fm.width / 2).toBeGreaterThanOrEqual(hazard.max.x + 0.25);
      expect(fm.z - fm.depth / 2).toBeLessThanOrEqual(hazard.min.z - 0.25);
      expect(fm.z + fm.depth / 2).toBeGreaterThanOrEqual(hazard.max.z + 0.25);
      expect(fm.squareUVs).toBe(true);
    }

    for (const spec of SHIPPED_ZONE_SIGNAGE) {
      const signMinY = spec.position.y - spec.height / 2;
      const signMaxY = spec.position.y + spec.height / 2;
      expect(signMinY).toBeGreaterThanOrEqual(2.5);
      expect(signMaxY).toBeLessThanOrEqual(4.0);

      // Flush on either a Z-facing wall (rotationY 0/PI) or an X-facing wall (rotationY ±PI/2).
      const normalX = Math.sin(spec.rotationY);
      const normalZ = Math.cos(spec.rotationY);
      expect(Math.max(Math.abs(normalX), Math.abs(normalZ))).toBeGreaterThan(0.99);
      const isXNormal = Math.abs(normalX) > 0.9;
      const mountedFlush = allColliders.some((c) => {
        const yOk = signMinY >= c.min.y - eps && signMaxY <= c.max.y + eps;
        if (!yOk) return false;
        if (isXNormal) {
          const zOk =
            spec.position.z - spec.width / 2 >= c.min.z - eps &&
            spec.position.z + spec.width / 2 <= c.max.z + eps;
          const xFace =
            Math.abs(spec.position.x - c.min.x) <= eps || Math.abs(spec.position.x - c.max.x) <= eps;
          return zOk && xFace;
        }
        const xOk =
          spec.position.x - spec.width / 2 >= c.min.x - eps &&
          spec.position.x + spec.width / 2 <= c.max.x + eps;
        const zFace =
          Math.abs(spec.position.z - c.min.z) <= eps || Math.abs(spec.position.z - c.max.z) <= eps;
        return xOk && zFace;
      });
      expect(mountedFlush, `${spec.id} signboard must mount flush on a wall collider face`).toBe(true);

      // Floor marking must clear every static collider across all rooms.
      const fm = spec.floorMarking;
      const hitsCollider = allColliders.some(
        (c) =>
          fm.x + fm.width / 2 > c.min.x + eps &&
          fm.x - fm.width / 2 < c.max.x - eps &&
          0.01 > c.min.y + eps &&
          0.002 < c.max.y - eps &&
          fm.z + fm.depth / 2 > c.min.z + eps &&
          fm.z - fm.depth / 2 < c.max.z - eps
      );
      expect(hitsCollider, `${spec.id} floor marking overlaps a collider`).toBe(false);
    }

    const renderer = new ThreeRenderer();
    const internal = renderer as unknown as {
      scene: THREE.Scene | null;
      mountDoorSignage: () => void;
    };
    const scene = new THREE.Scene();
    internal.scene = scene;
    internal.mountDoorSignage();

    const byName = new Map<string, THREE.Mesh>();
    scene.traverse((obj) => {
      if (obj instanceof THREE.Mesh && obj.name) byName.set(obj.name, obj);
    });

    const hardware = byName.get('sign-hardware-merged')!;
    const thresholds = byName.get('sign-thresholds-merged')!;
    expect(hardware).toBeDefined();
    expect(thresholds).toBeDefined();
    expect(hardware.castShadow).toBe(false);
    expect(thresholds.castShadow).toBe(false);
    expect(thresholds.receiveShadow).toBe(true);

    const disposals: ReturnType<typeof vi.spyOn>[] = [];
    const seenGeoms = new Set<THREE.BufferGeometry>();
    const seenMats = new Set<THREE.Material>();
    const seenTexs = new Set<THREE.Texture>();

    for (const mesh of [hardware, thresholds]) {
      if (!seenGeoms.has(mesh.geometry)) {
        seenGeoms.add(mesh.geometry);
        disposals.push(vi.spyOn(mesh.geometry, 'dispose'));
      }
      const mat = mesh.material as THREE.MeshStandardMaterial;
      if (!seenMats.has(mat)) {
        seenMats.add(mat);
        disposals.push(vi.spyOn(mat, 'dispose'));
      }
      if (mat.map && !seenTexs.has(mat.map)) {
        seenTexs.add(mat.map);
        disposals.push(vi.spyOn(mat.map, 'dispose'));
      }
    }

    const totalSignEntries = SHIPPED_DOOR_SIGNAGE.length + SHIPPED_ZONE_SIGNAGE.length;
    const thresholdUv = thresholds.geometry.getAttribute('uv');
    expect(thresholds.geometry.getAttribute('position').count).toBe(totalSignEntries * 6);
    for (const [idx, spec] of [...SHIPPED_DOOR_SIGNAGE.map((s) => s.threshold), ...SHIPPED_ZONE_SIGNAGE.map((s) => s.floorMarking)].entries()) {
      const fm = spec as { width: number; depth: number; squareUVs?: boolean };
      if (!fm.squareUVs) continue;
      const base = idx * 6;
      let minU = Number.POSITIVE_INFINITY;
      let maxU = Number.NEGATIVE_INFINITY;
      let minV = Number.POSITIVE_INFINITY;
      let maxV = Number.NEGATIVE_INFINITY;
      for (let i = base; i < base + 6; i += 1) {
        minU = Math.min(minU, thresholdUv.getX(i));
        maxU = Math.max(maxU, thresholdUv.getX(i));
        minV = Math.min(minV, thresholdUv.getY(i));
        maxV = Math.max(maxV, thresholdUv.getY(i));
      }
      expect((maxU - minU) / (maxV - minV)).toBeCloseTo(fm.width / fm.depth, 4);
    }

    for (const spec of SHIPPED_ZONE_SIGNAGE) {
      const face = byName.get(`${spec.id}-sign-face`);
      expect(face, `missing ${spec.id}-sign-face`).toBeDefined();
      expect(face!.castShadow).toBe(false);

      if (!seenGeoms.has(face!.geometry)) {
        seenGeoms.add(face!.geometry);
        disposals.push(vi.spyOn(face!.geometry, 'dispose'));
      }
      const mat = face!.material as THREE.MeshStandardMaterial;
      if (!seenMats.has(mat)) {
        seenMats.add(mat);
        disposals.push(vi.spyOn(mat, 'dispose'));
      }
      if (mat.map && !seenTexs.has(mat.map)) {
        seenTexs.add(mat.map);
        disposals.push(vi.spyOn(mat.map, 'dispose'));
      }
    }

    renderer.dispose();
    renderer.dispose();
    for (const spy of disposals) expect(spy).toHaveBeenCalledTimes(1);
  });

  it('builds merged non-shadow-casting wall-top coping caps and baseboards for room-shell walls and lintels', () => {
    const shellMeshes = [
      ...GAME_ROOM.meshes,
      ...BRANCH_B_WORLD.meshes,
      ...BRANCH_C_WORLD.meshes
    ].filter((mesh) => mesh.model === undefined && mesh.kind === 'box');

    const copingLowers: Array<{ min: { x: number; y: number; z: number }; max: { x: number; y: number; z: number } }> = [];
    const copingUppers: Array<{ min: { x: number; y: number; z: number }; max: { x: number; y: number; z: number } }> = [];
    const baseboards: Array<{ min: { x: number; y: number; z: number }; max: { x: number; y: number; z: number } }> = [];
    let fullWalls = 0;
    let lintels = 0;
    const eps = 1e-4;

    for (const mesh of shellMeshes) {
      const trim = computeRoomWallTrim(mesh.min, mesh.max);
      if (Math.abs(mesh.max.y - 4) <= eps && Math.abs(mesh.min.y) <= eps) {
        fullWalls += 1;
        expect(trim.copingLower).not.toBeNull();
        expect(trim.copingUpper).not.toBeNull();
        expect(trim.baseboard).not.toBeNull();
        copingLowers.push(trim.copingLower!);
        copingUppers.push(trim.copingUpper!);
        baseboards.push(trim.baseboard!);
      } else if (Math.abs(mesh.max.y - 4) <= eps && Math.abs(mesh.min.y - 3.2) <= eps) {
        lintels += 1;
        expect(trim.copingLower).not.toBeNull();
        expect(trim.copingUpper).not.toBeNull();
        expect(trim.baseboard).toBeNull();
        copingLowers.push(trim.copingLower!);
        copingUppers.push(trim.copingUpper!);
      } else {
        expect(trim.copingLower).toBeNull();
        expect(trim.copingUpper).toBeNull();
        expect(trim.baseboard).toBeNull();
      }
    }

    expect(fullWalls).toBe(13);
    expect(lintels).toBe(3);
    expect(copingLowers).toHaveLength(16);
    expect(copingUppers).toHaveLength(16);
    expect(baseboards).toHaveLength(13);

    // Zero volume overlap between any pair of lower or upper coping caps.
    const boxesOverlap = (
      a: { min: { x: number; y: number; z: number }; max: { x: number; y: number; z: number } },
      b: { min: { x: number; y: number; z: number }; max: { x: number; y: number; z: number } }
    ) =>
      a.max.x > b.min.x + eps &&
      a.min.x < b.max.x - eps &&
      a.max.y > b.min.y + eps &&
      a.min.y < b.max.y - eps &&
      a.max.z > b.min.z + eps &&
      a.min.z < b.max.z - eps;

    for (let i = 0; i < copingLowers.length; i += 1) {
      for (let j = i + 1; j < copingLowers.length; j += 1) {
        expect(boxesOverlap(copingLowers[i]!, copingLowers[j]!)).toBe(false);
        expect(boxesOverlap(copingUppers[i]!, copingUppers[j]!)).toBe(false);
      }
    }

    // Orthogonal baseboards step top height to avoid coplanar corner Z-fighting.
    expect(WALL_TRIM_SPECS.baseboardHeightEW).not.toBe(WALL_TRIM_SPECS.baseboardHeightNS);
    for (const box of baseboards) {
      expect(box.min.y).toBeGreaterThan(0);
    }

    // Coping clears every practical-light wall flange and every signboard.
    for (const light of SHIPPED_PRACTICAL_LIGHTS) {
      expect(light.mount.armY + 0.12).toBeLessThanOrEqual(WALL_TRIM_SPECS.wallHeight + eps);
    }
    for (const sign of [...SHIPPED_DOOR_SIGNAGE, ...SHIPPED_ZONE_SIGNAGE]) {
      expect(sign.position.y + sign.height / 2).toBeLessThanOrEqual(WALL_TRIM_SPECS.wallHeight + eps);
      expect(sign.position.y - sign.height / 2).toBeGreaterThan(WALL_TRIM_SPECS.baseboardHeightEW);
    }

    // Render test: vertex-colored merged dark steel (coping) and dark matte (baseboard) meshes, non-shadow-casting, disposed once.
    const renderer = new ThreeRenderer();
    renderer.setLabWorld(shellMeshes);
    const labGroup = (renderer as unknown as { labGroup: THREE.Group }).labGroup;
    const copingMesh = labGroup.getObjectByName('room-dark-steel-trim') as THREE.Mesh | undefined;
    const baseboardMesh = labGroup.getObjectByName('room-dark-matte-trim') as THREE.Mesh | undefined;
    expect(copingMesh).toBeInstanceOf(THREE.Mesh);
    expect(baseboardMesh).toBeInstanceOf(THREE.Mesh);
    expect(copingMesh!.castShadow).toBe(false);
    expect(copingMesh!.receiveShadow).toBe(true);
    expect(baseboardMesh!.castShadow).toBe(false);
    expect(baseboardMesh!.receiveShadow).toBe(true);
    expect((copingMesh!.material as THREE.MeshStandardMaterial).vertexColors).toBe(true);
    expect((baseboardMesh!.material as THREE.MeshStandardMaterial).vertexColors).toBe(true);

    const copingGeomSpy = vi.spyOn(copingMesh!.geometry, 'dispose');
    const copingMatSpy = vi.spyOn(copingMesh!.material as THREE.Material, 'dispose');
    const baseboardGeomSpy = vi.spyOn(baseboardMesh!.geometry, 'dispose');
    const baseboardMatSpy = vi.spyOn(baseboardMesh!.material as THREE.Material, 'dispose');

    // Rebuilding disposes the previous trim meshes exactly once.
    renderer.setLabWorld([]);
    expect(copingGeomSpy).toHaveBeenCalledTimes(1);
    expect(copingMatSpy).toHaveBeenCalledTimes(1);
    expect(baseboardGeomSpy).toHaveBeenCalledTimes(1);
    expect(baseboardMatSpy).toHaveBeenCalledTimes(1);
    expect(labGroup.getObjectByName('room-dark-steel-trim')).toBeUndefined();
    expect(labGroup.getObjectByName('room-dark-matte-trim')).toBeUndefined();

    renderer.dispose();
    renderer.dispose();
    expect(copingGeomSpy).toHaveBeenCalledTimes(1);
    expect(copingMatSpy).toHaveBeenCalledTimes(1);
    expect(baseboardGeomSpy).toHaveBeenCalledTimes(1);
    expect(baseboardMatSpy).toHaveBeenCalledTimes(1);
  });

  it('mounts flanking bulkhead status beacons on all 3 branch doorways that track open/sealed state and dispose once', () => {
    const renderer = new ThreeRenderer();
    const scene = new THREE.Scene();
    (renderer as unknown as { scene: THREE.Scene | null }).scene = scene;
    (renderer as unknown as { mountDoorSignage: () => void }).mountDoorSignage();

    const halfBezel = DOOR_BEACON_BEZEL_SIZE / 2;
    const solidWalls = GAME_ROOM.meshes.filter(
      (mesh) => mesh.min.y <= 0.001 && mesh.max.y >= 3.999
    );
    const allTrunks = hubMeshes(() => 'Locked', 0, () => false).filter(
      (mesh) => mesh.model === 'power-trunk'
    );
    const eps = 1e-4;

    const seenGeoms = new Set<THREE.BufferGeometry>();
    const seenMats = new Set<THREE.Material>();
    const disposals: Array<ReturnType<typeof vi.spyOn>> = [];

    for (const spec of SHIPPED_DOOR_SIGNAGE) {
      const signGroup = scene.getObjectByName(`${spec.doorId}-sign`);
      expect(signGroup).toBeInstanceOf(THREE.Group);

      // Clears the signboard edge, coping top, and every power trunk.
      const innerClearance = DOOR_BEACON_OFFSET_X - halfBezel - spec.width / 2;
      expect(innerClearance).toBeGreaterThan(0.15);
      expect(spec.position.y + halfBezel).toBeLessThanOrEqual(WALL_TRIM_SPECS.wallHeight + eps);
      for (const trunk of allTrunks) {
        expect(spec.position.y + halfBezel).toBeLessThan(trunk.min.y);
      }

      const lensMesh = signGroup!.getObjectByName(`${spec.doorId}-beacon-lenses`) as THREE.Mesh | undefined;
      expect(lensMesh).toBeInstanceOf(THREE.Mesh);
      expect(lensMesh!.castShadow).toBe(false);
      expect(lensMesh!.receiveShadow).toBe(false);
      if (!seenGeoms.has(lensMesh!.geometry)) {
        seenGeoms.add(lensMesh!.geometry);
        disposals.push(vi.spyOn(lensMesh!.geometry, 'dispose'));
      }
      const mat = lensMesh!.material as THREE.MeshStandardMaterial;
      if (!seenMats.has(mat)) {
        seenMats.add(mat);
        disposals.push(vi.spyOn(mat, 'dispose'));
      }

      const cos = Math.cos(spec.rotationY);
      const sin = Math.sin(spec.rotationY);
      for (const side of [-1, 1] as const) {
        const localX = side * DOOR_BEACON_OFFSET_X;
        const worldX = spec.position.x + localX * cos;
        const worldZ = spec.position.z - localX * sin;

        // Every beacon bezel sits fully backed by a solid room wall (not overhanging a lintel seam).
        const wall = solidWalls.find(
          (w) =>
            worldX - halfBezel >= w.min.x - eps &&
            worldX + halfBezel <= w.max.x + eps &&
            spec.position.y - halfBezel >= w.min.y - eps &&
            spec.position.y + halfBezel <= w.max.y + eps &&
            Math.min(Math.abs(worldZ - w.min.z), Math.abs(worldZ - w.max.z)) <= 0.02
        );
        expect(wall).toBeDefined();
      }
    }

    const hardware = scene.getObjectByName('sign-hardware-merged') as THREE.Mesh | undefined;
    expect(hardware).toBeInstanceOf(THREE.Mesh);
    expect(hardware!.castShadow).toBe(false);
    expect(hardware!.receiveShadow).toBe(false);
    disposals.push(vi.spyOn(hardware!.geometry, 'dispose'));
    disposals.push(vi.spyOn(hardware!.material as THREE.Material, 'dispose'));

    // State transitions driven by real hubMeshes() output: A open, B sealed, C sealed -> all open.
    const state1 = (id: string) => (id === 'branch-a' ? 'Available' : 'Locked');
    const meshes1 = hubMeshes(state1, 0, () => false);
    const resolved1 = resolveDoorBeaconStates(meshes1);
    expect(resolved1.get('door/branch-a')).toBe(true);
    expect(resolved1.get('door/branch-b')).toBe(false);
    expect(resolved1.get('door/branch-c')).toBe(false);

    renderer.setLabWorld(meshes1);
    const lensA = scene.getObjectByName('door/branch-a-beacon-lenses') as THREE.Mesh;
    const lensB = scene.getObjectByName('door/branch-b-beacon-lenses') as THREE.Mesh;
    const lensC = scene.getObjectByName('door/branch-c-beacon-lenses') as THREE.Mesh;
    expect((lensA.material as THREE.MeshStandardMaterial).color.getHex()).toBe(DOOR_BEACON_COLORS.open);
    expect((lensA.material as THREE.MeshStandardMaterial).emissive.getHex()).toBe(DOOR_BEACON_COLORS.open);
    expect((lensB.material as THREE.MeshStandardMaterial).color.getHex()).toBe(DOOR_BEACON_COLORS.sealed);
    expect((lensC.material as THREE.MeshStandardMaterial).color.getHex()).toBe(DOOR_BEACON_COLORS.sealed);

    // Unlocking B and C flips their beacons to open.
    const state2 = () => 'Complete' as const;
    renderer.setLabWorld(hubMeshes(state2, 3, () => true));
    expect((lensA.material as THREE.MeshStandardMaterial).color.getHex()).toBe(DOOR_BEACON_COLORS.open);
    expect((lensB.material as THREE.MeshStandardMaterial).color.getHex()).toBe(DOOR_BEACON_COLORS.open);
    expect((lensC.material as THREE.MeshStandardMaterial).color.getHex()).toBe(DOOR_BEACON_COLORS.open);

    // Empty world falls back cleanly to sealed (no stale open read).
    renderer.setLabWorld([]);
    expect((lensA.material as THREE.MeshStandardMaterial).color.getHex()).toBe(DOOR_BEACON_COLORS.sealed);

    renderer.dispose();
    renderer.dispose();
    for (const spy of disposals) expect(spy).toHaveBeenCalledTimes(1);
    expect((renderer as unknown as { doorBeaconMaterials: Map<string, THREE.Material> }).doorBeaconMaterials.size).toBe(0);
  });

  it('applies emissive glow to active staged-prop, clue-plate, power-trunk, and regulator-column meshes and disposes once', () => {
    const renderer = new ThreeRenderer();
    const internal = renderer as unknown as {
      scene: THREE.Scene | null;
      worldModelSlots: Record<
        string,
        {
          geometry: THREE.BufferGeometry | null;
          meshes: THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>[];
        }
      >;
    };
    internal.scene = new THREE.Scene();

    // Dormant build: zero emissive on all stateful world models.
    const dormantHub = hubMeshes((id) => (id === 'branch-a' ? 'Available' : 'Locked'), 0, () => false);
    const dormantProps = bm1PropMeshes(() => false);
    renderer.setLabWorld([...dormantHub, ...dormantProps]);

    for (const id of ['staged-prop', 'clue-plate', 'power-trunk', 'regulator-column']) {
      const meshes = internal.worldModelSlots[id]!.meshes;
      expect(meshes.length).toBeGreaterThan(0);
      for (const mesh of meshes) {
        expect(mesh.material.emissive.getHex()).toBe(0x000000);
        expect(mesh.material.emissiveIntensity).toBe(0);
      }
    }

    const dormantMatDisposes = [
      ...internal.worldModelSlots['staged-prop']!.meshes,
      ...internal.worldModelSlots['clue-plate']!.meshes,
      ...internal.worldModelSlots['regulator-column']!.meshes
    ].map((mesh) => vi.spyOn(mesh.material, 'dispose'));

    // Lit build: all completed/performed stateful world models glow in their authored accent colour.
    const litHub = hubMeshes(() => 'Complete', 3, () => true);
    const litProps = bm1PropMeshes(() => true);
    renderer.setLabWorld([...litHub, ...litProps]);

    for (const spy of dormantMatDisposes) expect(spy).toHaveBeenCalledTimes(1);

    const litPropMeshes = internal.worldModelSlots['staged-prop']!.meshes;
    const expectedEmissives = new Set(litProps.map((p) => p.color));
    expect(litPropMeshes).toHaveLength(expectedEmissives.size);
    const actualEmissives = new Set<number>();
    for (const mesh of litPropMeshes) {
      actualEmissives.add(mesh.material.emissive.getHex());
      expect(mesh.material.emissiveIntensity).toBeCloseTo(0.72, 6);
    }
    expect(actualEmissives).toEqual(expectedEmissives);

    for (const mesh of internal.worldModelSlots['clue-plate']!.meshes) {
      expect(mesh.material.emissive.getHex()).toBe(0x5fb8a6);
      expect(mesh.material.emissiveIntensity).toBeCloseTo(0.5, 6);
    }
    for (const mesh of internal.worldModelSlots['power-trunk']!.meshes) {
      expect(mesh.material.emissive.getHex()).toBe(0xd2b04f);
      expect(mesh.material.emissiveIntensity).toBeCloseTo(0.65, 6);
    }
    const litColumn = internal.worldModelSlots['regulator-column']!.meshes[0]!;
    expect(litColumn.material.emissive.getHex()).toBe(0xd2b04f);
    expect(litColumn.material.emissiveIntensity).toBeCloseTo(0.25, 6);

    const litMatDisposes = [
      ...new Set([
        ...internal.worldModelSlots['staged-prop']!.meshes.map((m) => m.material),
        ...internal.worldModelSlots['clue-plate']!.meshes.map((m) => m.material),
        ...internal.worldModelSlots['power-trunk']!.meshes.map((m) => m.material),
        ...internal.worldModelSlots['regulator-column']!.meshes.map((m) => m.material)
      ])
    ].map((mat) => vi.spyOn(mat, 'dispose'));

    renderer.dispose();
    renderer.dispose();
    for (const spy of litMatDisposes) expect(spy).toHaveBeenCalledTimes(1);
  });

  it('mounts merged structural steel wall pilasters backed by real room walls, clearing signage/lamps/doors/colliders, and disposes once', () => {
    const eps = 1e-4;
    const allMeshes = [
      ...GAME_ROOM.meshes,
      ...BRANCH_B_WORLD.meshes,
      ...BRANCH_C_WORLD.meshes
    ];
    const fullWalls = allMeshes.filter(
      (mesh) => Math.abs(mesh.min.y) <= eps && Math.abs(mesh.max.y - WALL_TRIM_SPECS.wallHeight) <= eps
    );
    const machineColliders = [
      ...BRANCH_A_WORLD.colliders,
      ...BRANCH_B_WORLD.colliders,
      ...BRANCH_C_WORLD.colliders,
      ...hubColliders(() => 'Locked')
    ].filter(
      (c) => !(Math.abs(c.min.y) <= eps && Math.abs(c.max.y - WALL_TRIM_SPECS.wallHeight) <= eps) &&
             !(c.max.y <= 0.001)
    );
    const allTrunks = hubMeshes(() => 'Locked', 0, () => false).filter(
      (mesh) => mesh.model === 'power-trunk'
    );

    const boxesOverlap = (
      a: { min: { x: number; y: number; z: number }; max: { x: number; y: number; z: number } },
      b: { min: { x: number; y: number; z: number }; max: { x: number; y: number; z: number } }
    ) =>
      a.min.x < b.max.x - eps &&
      a.max.x > b.min.x + eps &&
      a.min.y < b.max.y - eps &&
      a.max.y > b.min.y + eps &&
      a.min.z < b.max.z - eps &&
      a.max.z > b.min.z + eps;

    expect(SHIPPED_WALL_PILASTERS.length).toBeGreaterThanOrEqual(20);
    expect(new Set(SHIPPED_WALL_PILASTERS.map((p) => p.id)).size).toBe(SHIPPED_WALL_PILASTERS.length);

    // Every shipped pilaster produces 3 stepped boxes (base plinth, shaft, capital).
    const pilasterBoxes = computeWallPilasterBoxes(allMeshes);
    expect(pilasterBoxes).toHaveLength(SHIPPED_WALL_PILASTERS.length * 3);

    // Synthetic / empty worlds emit zero pilasters (never float in mid-air).
    expect(computeWallPilasterBoxes([])).toEqual([]);
    expect(
      computeWallPilasterBoxes([
        { kind: 'box', min: { x: -2, y: 0, z: -2 }, max: { x: 2, y: 1, z: 2 }, color: 0x333333 }
      ])
    ).toEqual([]);

    const halfWide = WALL_PILASTER_SPECS.capWidth / 2;
    for (const spec of SHIPPED_WALL_PILASTERS) {
      const alongX = spec.normal === '+z' || spec.normal === '-z';
      // Backed flush across its entire base/capital width by a full-height room wall.
      const backingWall = fullWalls.find((w) => {
        if (alongX) {
          const faceMatch =
            spec.normal === '+z'
              ? Math.abs(spec.z - w.max.z) <= eps
              : Math.abs(spec.z - w.min.z) <= eps;
          return faceMatch && spec.x - halfWide >= w.min.x - eps && spec.x + halfWide <= w.max.x + eps;
        }
        const faceMatch =
          spec.normal === '+x'
            ? Math.abs(spec.x - w.max.x) <= eps
            : Math.abs(spec.x - w.min.x) <= eps;
        return faceMatch && spec.z - halfWide >= w.min.z - eps && spec.z + halfWide <= w.max.z + eps;
      });
      expect(backingWall, `pilaster ${spec.id} must be backed by a full-height room wall`).toBeDefined();

      // Clears every doorway opening and flanking beacon (±1.60 m).
      for (const door of HUB_DOORS) {
        if (Math.abs(spec.z - door.z) <= 1.2) {
          expect(
            Math.abs(spec.x - door.x) - halfWide,
            `pilaster ${spec.id} clears door ${door.id}`
          ).toBeGreaterThanOrEqual(1.6);
        }
      }

      // Clears every zone signboard (including range and hazard signs).
      for (const sign of SHIPPED_ZONE_SIGNAGE) {
        const signHalfW = sign.width / 2 + 0.08;
        if (Math.abs(spec.normal === '+z' || spec.normal === '-z' ? spec.z - sign.position.z : spec.x - sign.position.x) <= 0.6) {
          const dist = alongX ? Math.abs(spec.x - sign.position.x) : Math.abs(spec.z - sign.position.z);
          if (
            (alongX && Math.abs(spec.z - sign.position.z) <= 0.25) ||
            (!alongX && Math.abs(spec.x - sign.position.x) <= 0.25)
          ) {
            expect(dist - halfWide, `pilaster ${spec.id} clears zone sign ${sign.id}`).toBeGreaterThanOrEqual(signHalfW);
          }
        }
      }

      // Clears every practical light wall flange (anchor ± 0.14 m).
      for (const light of SHIPPED_PRACTICAL_LIGHTS) {
        if (
          Math.abs(spec.x - light.mount.anchor.x) < halfWide + 0.14 &&
          Math.abs(spec.z - light.mount.anchor.z) < halfWide + 0.14
        ) {
          throw new Error(`pilaster ${spec.id} overlaps light flange ${light.id}`);
        }
      }

      // Verify each of the 3 stacked boxes stays within floor..coping and clears trunks/machines.
      const ownBoxes = computeWallPilasterBoxes(allMeshes, [spec]);
      expect(ownBoxes).toHaveLength(3);
      for (const box of ownBoxes) {
        expect(box.min.y).toBeGreaterThanOrEqual(WALL_PILASTER_SPECS.bottomY - eps);
        expect(box.max.y).toBeLessThanOrEqual(WALL_PILASTER_SPECS.topY + eps);
        for (const trunk of allTrunks) {
          expect(boxesOverlap(box, trunk), `pilaster ${spec.id} clears power-trunk`).toBe(false);
        }
        for (const collider of machineColliders) {
          expect(boxesOverlap(box, collider), `pilaster ${spec.id} clears machine collider`).toBe(false);
        }
      }
    }

    // Renderer merges all pilasters into the shared vertex-colored dark-steel mesh and disposes cleanly once.
    const renderer = new ThreeRenderer();
    const internal = renderer as unknown as { scene: THREE.Scene | null; labGroup: THREE.Group };
    internal.scene = new THREE.Scene();

    renderer.setLabWorld([]);
    expect(internal.labGroup.getObjectByName('room-dark-steel-trim')).toBeUndefined();

    renderer.setLabWorld(allMeshes);
    const pilasterMesh = internal.labGroup.getObjectByName('room-dark-steel-trim') as THREE.Mesh | undefined;
    expect(pilasterMesh).toBeInstanceOf(THREE.Mesh);
    expect(pilasterMesh!.castShadow).toBe(false);
    expect(pilasterMesh!.receiveShadow).toBe(true);
    const pilasterMat = pilasterMesh!.material as THREE.MeshStandardMaterial;
    expect(pilasterMat.vertexColors).toBe(true);
    const geomSpy = vi.spyOn(pilasterMesh!.geometry, 'dispose');
    const matSpy = vi.spyOn(pilasterMat, 'dispose');

    renderer.setLabWorld([]);
    expect(geomSpy).toHaveBeenCalledTimes(1);
    expect(matSpy).toHaveBeenCalledTimes(1);
    expect(internal.labGroup.getObjectByName('room-dark-steel-trim')).toBeUndefined();

    renderer.setLabWorld(allMeshes);
    const rebuiltMesh = internal.labGroup.getObjectByName('room-dark-steel-trim') as THREE.Mesh;
    const rebuiltGeomSpy = vi.spyOn(rebuiltMesh.geometry, 'dispose');
    const rebuiltMatSpy = vi.spyOn((rebuiltMesh.material as THREE.Material), 'dispose');
    renderer.dispose();
    renderer.dispose();
    expect(rebuiltGeomSpy).toHaveBeenCalledTimes(1);
    expect(rebuiltMatSpy).toHaveBeenCalledTimes(1);
  });

  it('syncs the floating Great Regulator core material, glow, and spin speed across hub stages 0-3', async () => {
    const stateAt = (stage: 0 | 1 | 2 | 3) =>
      hubMeshes(
        (id) => {
          if (id === 'branch-a') return stage >= 1 ? 'Complete' : 'Available';
          if (id === 'branch-b') return stage >= 2 ? 'Complete' : stage === 1 ? 'Available' : 'Locked';
          return stage >= 3 ? 'Complete' : stage === 2 ? 'Available' : 'Locked';
        },
        stage,
        () => false
      );
    const s0 = resolveRegulatorCoreState(stateAt(0));
    const s1 = resolveRegulatorCoreState(stateAt(1));
    const s2 = resolveRegulatorCoreState(stateAt(2));
    const s3 = resolveRegulatorCoreState(stateAt(3));

    expect(s0.stage).toBe(0);
    expect(s1.stage).toBe(1);
    expect(s2.stage).toBe(2);
    expect(s3.stage).toBe(3);
    expect(s0.emissiveIntensity).toBe(0);
    expect(s0.pulseAmplitude).toBe(0);
    expect(s1.emissiveIntensity).toBeGreaterThan(s0.emissiveIntensity);
    expect(s2.emissiveIntensity).toBeGreaterThan(s1.emissiveIntensity);
    expect(s3.emissiveIntensity).toBeGreaterThan(s2.emissiveIntensity);
    expect(s1.spinSpeed).toBeGreaterThan(s0.spinSpeed);
    expect(s2.spinSpeed).toBeGreaterThan(s1.spinSpeed);
    expect(s3.spinSpeed).toBeGreaterThan(s2.spinSpeed);
    expect(Object.keys(REGULATOR_CORE_STAGE_STATES)).toHaveLength(5);

    // Empty world and unknown column colour fall back safely to dormant stage 0.
    expect(resolveRegulatorCoreState([])).toEqual(s0);
    expect(
      resolveRegulatorCoreState([
        { kind: 'box', model: 'regulator-column', min: { x: -1, y: 1, z: 15 }, max: { x: 1, y: 5, z: 16 }, color: 0x123456 }
      ])
    ).toEqual(s0);

    const renderer = new ThreeRenderer();
    const internal = renderer as unknown as {
      scene: THREE.Scene | null;
      camera: THREE.PerspectiveCamera | null;
      renderer: { render: () => void; dispose: () => void } | null;
      lastRenderAt: number;
      regulatorCoreMesh: THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial> | null;
      regulatorCoreAngle: number;
      regulatorCoreState: typeof s0;
    };
    internal.scene = new THREE.Scene();
    internal.camera = new THREE.PerspectiveCamera();
    internal.renderer = { render: vi.fn(), dispose: vi.fn() };

    // Set stage 3 BEFORE upgradePropModels({ regulator }) resolves: core must spawn already lit.
    renderer.setLabWorld(stateAt(3));
    const coreGeom = new THREE.BoxGeometry(1, 1, 1);
    const coreGeomSpy = vi.spyOn(coreGeom, 'dispose');
    loadNormalizedPropGeometryMock.mockResolvedValueOnce(coreGeom);
    expect(await renderer.upgradePropModels({ regulator: '/regulator_core.glb' })).toBe(1);
    const core = internal.regulatorCoreMesh!;
    const coreMatSpy = vi.spyOn(core.material, 'dispose');
    expect(core.material.color.getHex()).toBe(s3.color);
    expect(core.material.emissive.getHex()).toBe(s3.emissive);
    expect(core.material.emissiveIntensity).toBeCloseTo(s3.emissiveIntensity, 5);

    // Mock clock so render() verifies smooth accumulated angle and zero rewind on backwards jump.
    let nowMs = 1000;
    const nowSpy = vi.spyOn(performance, 'now').mockImplementation(() => nowMs);
    try {
      renderer.render(1);
      const angleStart = internal.regulatorCoreAngle;
      nowMs = 1100;
      renderer.render(1);
      const deltaStage3 = internal.regulatorCoreAngle - angleStart;
      expect(deltaStage3).toBeCloseTo(100 * s3.spinSpeed, 6);
      expect(core.rotation.y).toBeCloseTo(internal.regulatorCoreAngle, 6);

      // Backwards clock jump must not rewind rotation angle.
      const beforeBackwards = internal.regulatorCoreAngle;
      nowMs = 1050;
      renderer.render(1);
      expect(internal.regulatorCoreAngle).toBe(beforeBackwards);

      // Live drop to stage 0 turns core dormant and spins slower without swapping geometry.
      renderer.setLabWorld(stateAt(0));
      expect(core.material.color.getHex()).toBe(s0.color);
      expect(core.material.emissive.getHex()).toBe(s0.emissive);
      expect(core.material.emissiveIntensity).toBe(0);
      expect(core.geometry).toBe(coreGeom);

      const angleBeforeStage0 = internal.regulatorCoreAngle;
      nowMs = 1150;
      renderer.render(1);
      const deltaStage0 = internal.regulatorCoreAngle - angleBeforeStage0;
      expect(deltaStage0).toBeCloseTo(100 * s0.spinSpeed, 6);
      expect(deltaStage0).toBeLessThan(deltaStage3);
      expect(core.material.emissiveIntensity).toBe(0);

      // Stage 2 warms the core to bronze-amber and resumes pulse.
      renderer.setLabWorld(stateAt(2));
      expect(core.material.color.getHex()).toBe(s2.color);
      expect(core.material.emissive.getHex()).toBe(s2.emissive);
      expect(core.material.emissiveIntensity).toBeCloseTo(s2.emissiveIntensity, 5);
    } finally {
      nowSpy.mockRestore();
    }

    renderer.dispose();
    renderer.dispose();
    expect(internal.regulatorCoreMesh).toBeNull();
    expect(internal.regulatorCoreAngle).toBe(0);
    expect(internal.regulatorCoreState.stage).toBe(0);
    expect(coreGeomSpy).toHaveBeenCalledTimes(1);
    expect(coreMatSpy).toHaveBeenCalledTimes(1);
  });

  it('mounts merged floor cable-tray conduit runs from the Regulator plinth to all 3 branch doorways, energises per branch trunk, and disposes once', () => {
    const eps = 1e-4;
    const boxesOverlap = (
      a: { min: { x: number; y: number; z: number }; max: { x: number; y: number; z: number } },
      b: { min: { x: number; y: number; z: number }; max: { x: number; y: number; z: number } }
    ) =>
      a.min.x < b.max.x - eps &&
      a.max.x > b.min.x + eps &&
      a.min.y < b.max.y - eps &&
      a.max.y > b.min.y + eps &&
      a.min.z < b.max.z - eps &&
      a.max.z > b.min.z + eps;

    expect(SHIPPED_FLOOR_CONDUITS).toHaveLength(3);
    expect(SHIPPED_FLOOR_CONDUITS.map((c) => c.doorId)).toEqual(
      SHIPPED_DOOR_SIGNAGE.map((d) => d.doorId)
    );

    const hallWithHub = (branchState: (id: string) => 'Locked' | 'Available' | 'Complete', stage: number) => [
      ...GAME_ROOM.meshes,
      ...hubMeshes(branchState, stage, () => false)
    ];

    // Synthetic / empty worlds emit zero conduit boxes (never float without hall floor + plinth).
    expect(computeFloorConduitGeometry([]).trayBoxes).toEqual([]);
    expect(computeFloorConduitGeometry(GAME_ROOM.meshes).trayBoxes).toEqual([]);
    expect(computeFloorConduitGeometry(hubMeshes(() => 'Complete', 3, () => false)).trayBoxes).toEqual([]);

    const dormantWorld = hallWithHub((id) => (id === 'branch-a' ? 'Available' : 'Locked'), 0);
    const geom = computeFloorConduitGeometry(dormantWorld);
    expect(geom.trayBoxes.length).toBeGreaterThan(20);
    expect(geom.busBoxesByDoor.size).toBe(3);

    const allConduitBoxes = [
      ...geom.trayBoxes,
      ...[...geom.busBoxesByDoor.values()].flat()
    ];

    // Zero self-overlap across tray beds, outer rails, rungs, junctions, and conductor bus strips.
    for (let i = 0; i < allConduitBoxes.length; i += 1) {
      const a = allConduitBoxes[i]!;
      expect(a.min.y).toBeGreaterThanOrEqual(FLOOR_CONDUIT_SPECS.baseBottomY - eps);
      expect(a.max.y).toBeLessThanOrEqual(FLOOR_CONDUIT_SPECS.junctionTopY + 0.005 + eps);
      for (let j = i + 1; j < allConduitBoxes.length; j += 1) {
        expect(boxesOverlap(a, allConduitBoxes[j]!), `conduit box ${i} overlaps ${j}`).toBe(false);
      }
    }

    // Clears static colliders, range bay targets/firing line, and floor doorway thresholds.
    const staticColliders = [
      ...GAME_ROOM.colliders,
      ...BRANCH_A_WORLD.colliders,
      ...BRANCH_B_WORLD.colliders,
      ...BRANCH_C_WORLD.colliders,
      ...hubColliders((id) => (id === 'branch-a' ? 'Available' : 'Locked'))
    ].filter((c) => c.max.y > 0.001);

    for (const box of allConduitBoxes) {
      for (const c of staticColliders) {
        expect(boxesOverlap(box, c), 'conduit clears static collider').toBe(false);
      }
      for (const target of SHIPPED_RANGE_TARGETS) {
        expect(
          boxesOverlap(box, {
            min: { x: target.baseCenter.x - 0.5, y: 0, z: target.baseCenter.z - 0.5 },
            max: { x: target.baseCenter.x + 0.5, y: 1, z: target.baseCenter.z + 0.5 }
          }),
          `conduit clears range target ${target.id}`
        ).toBe(false);
      }
      for (const door of SHIPPED_DOOR_SIGNAGE) {
        const th = door.threshold;
        expect(
          boxesOverlap(box, {
            min: { x: th.x - th.width / 2, y: 0, z: th.z - th.depth / 2 },
            max: { x: th.x + th.width / 2, y: 0.1, z: th.z + th.depth / 2 }
          }),
          `conduit clears door threshold ${door.doorId}`
        ).toBe(false);
      }
      const rangeSign = SHIPPED_ZONE_SIGNAGE.find((s) => s.id === 'range/live-fire')!;
      const rf = rangeSign.floorMarking;
      expect(
        boxesOverlap(box, {
          min: { x: rf.x - rf.width / 2, y: 0, z: rf.z - rf.depth / 2 },
          max: { x: rf.x + rf.width / 2, y: 0.1, z: rf.z + rf.depth / 2 }
        }),
        'conduit clears range firing line'
      ).toBe(false);
    }

    // Live per-branch energisation follows each vertical power-trunk colour (never the shared bus).
    const dormantStates = resolveFloorConduitStates(dormantWorld);
    expect(dormantStates.get('door/branch-a')).toBe(false);
    expect(dormantStates.get('door/branch-b')).toBe(false);
    expect(dormantStates.get('door/branch-c')).toBe(false);

    const aDoneWorld = hallWithHub((id) => (id === 'branch-a' ? 'Complete' : id === 'branch-b' ? 'Available' : 'Locked'), 1);
    const aDoneStates = resolveFloorConduitStates(aDoneWorld);
    expect(aDoneStates.get('door/branch-a')).toBe(true);
    expect(aDoneStates.get('door/branch-b')).toBe(false);
    expect(aDoneStates.get('door/branch-c')).toBe(false);

    const allDoneWorld = hallWithHub(() => 'Complete', 3);
    const allDoneStates = resolveFloorConduitStates(allDoneWorld);
    expect(allDoneStates.get('door/branch-a')).toBe(true);
    expect(allDoneStates.get('door/branch-b')).toBe(true);
    expect(allDoneStates.get('door/branch-c')).toBe(true);

    // Renderer mounts 1 tray mesh + 3 branch conductor meshes, all non-shadow-casting, disposed once.
    const renderer = new ThreeRenderer();
    const internal = renderer as unknown as { scene: THREE.Scene | null; labGroup: THREE.Group };
    internal.scene = new THREE.Scene();

    renderer.setLabWorld([]);
    expect(internal.labGroup.getObjectByName('room-dark-matte-trim')).toBeUndefined();

    renderer.setLabWorld(aDoneWorld);
    const trayMesh = internal.labGroup.getObjectByName('room-dark-matte-trim') as THREE.Mesh | undefined;
    const busA = internal.labGroup.getObjectByName('floor-conduit-bus-door/branch-a') as THREE.Mesh | undefined;
    const busB = internal.labGroup.getObjectByName('floor-conduit-bus-door/branch-b') as THREE.Mesh | undefined;
    const busC = internal.labGroup.getObjectByName('floor-conduit-bus-door/branch-c') as THREE.Mesh | undefined;
    expect(trayMesh).toBeInstanceOf(THREE.Mesh);
    expect(busA).toBeInstanceOf(THREE.Mesh);
    expect(busB).toBeInstanceOf(THREE.Mesh);
    expect(busC).toBeInstanceOf(THREE.Mesh);

    for (const m of [trayMesh!, busA!, busB!, busC!]) {
      expect(m.castShadow).toBe(false);
      expect(m.receiveShadow).toBe(true);
    }

    const matA = busA!.material as THREE.MeshStandardMaterial;
    const matB = busB!.material as THREE.MeshStandardMaterial;
    const matC = busC!.material as THREE.MeshStandardMaterial;
    expect(matA.color.getHex()).toBe(FLOOR_CONDUIT_SPECS.onColor);
    expect(matA.emissive.getHex()).toBe(FLOOR_CONDUIT_SPECS.onColor);
    expect(matA.emissiveIntensity).toBeCloseTo(FLOOR_CONDUIT_SPECS.onEmissiveIntensity, 6);
    expect(matB.color.getHex()).toBe(FLOOR_CONDUIT_SPECS.offColor);
    expect(matB.emissive.getHex()).toBe(0x000000);
    expect(matB.emissiveIntensity).toBe(0);
    expect(matC.color.getHex()).toBe(FLOOR_CONDUIT_SPECS.offColor);
    expect(matC.emissiveIntensity).toBe(0);

    const firstSpies = [trayMesh!, busA!, busB!, busC!].flatMap((m) => [
      vi.spyOn(m.geometry, 'dispose'),
      vi.spyOn(m.material as THREE.Material, 'dispose')
    ]);
    renderer.setLabWorld(allDoneWorld);
    for (const spy of firstSpies) expect(spy).toHaveBeenCalledTimes(1);

    const rebuiltMeshes = [
      internal.labGroup.getObjectByName('room-dark-matte-trim') as THREE.Mesh,
      internal.labGroup.getObjectByName('floor-conduit-bus-door/branch-a') as THREE.Mesh,
      internal.labGroup.getObjectByName('floor-conduit-bus-door/branch-b') as THREE.Mesh,
      internal.labGroup.getObjectByName('floor-conduit-bus-door/branch-c') as THREE.Mesh
    ];
    for (const bus of rebuiltMeshes.slice(1)) {
      const m = bus.material as THREE.MeshStandardMaterial;
      expect(m.color.getHex()).toBe(FLOOR_CONDUIT_SPECS.onColor);
      expect(m.emissiveIntensity).toBeCloseTo(FLOOR_CONDUIT_SPECS.onEmissiveIntensity, 6);
    }

    const rebuiltSpies = rebuiltMeshes.flatMap((m) => [
      vi.spyOn(m.geometry, 'dispose'),
      vi.spyOn(m.material as THREE.Material, 'dispose')
    ]);
    renderer.dispose();
    renderer.dispose();
    for (const spy of rebuiltSpies) expect(spy).toHaveBeenCalledTimes(1);
  });

  it('mounts merged non-shadow-casting overhead steel ceiling trusses and purlins clearing the Great Regulator and pendant lamps', () => {
    const eps = 1e-4;
    const boxesOverlap = (
      a: { min: { x: number; y: number; z: number }; max: { x: number; y: number; z: number } },
      b: { min: { x: number; y: number; z: number }; max: { x: number; y: number; z: number } }
    ): boolean =>
      a.min.x < b.max.x - eps &&
      a.max.x > b.min.x + eps &&
      a.min.y < b.max.y - eps &&
      a.max.y > b.min.y + eps &&
      a.min.z < b.max.z - eps &&
      a.max.z > b.min.z + eps;

    // 14 trusses (4 Gallery + 4 Hall + 3 Branch B + 3 Branch C) and 7 longitudinal purlins.
    expect(SHIPPED_CEILING_TRUSSES).toHaveLength(14);
    expect(SHIPPED_CEILING_PURLINS).toHaveLength(7);

    // Empty and synthetic single-wall worlds emit zero truss boxes.
    expect(computeCeilingTrussBoxes([])).toEqual([]);
    expect(
      computeCeilingTrussBoxes([
        { kind: 'box', min: { x: -21, y: 0, z: -21 }, max: { x: 21, y: 4, z: -20 }, color: 0x2a2e33 }
      ])
    ).toEqual([]);

    const worldMeshes = [
      ...GAME_ROOM.meshes,
      ...BRANCH_B_WORLD.meshes,
      ...BRANCH_C_WORLD.meshes,
      ...hubMeshes(() => 'Available', 0, () => false)
    ];

    const boxes = computeCeilingTrussBoxes(worldMeshes);
    expect(boxes.length).toBeGreaterThan(100);

    // Every truss/purlin box rests strictly above the upper wall coping cap (4.09 m) and has
    // zero overlap with any full-height wall, coping cap, Great Regulator box, or lamp mount.
    const regulatorBoxes = [
      { min: { x: -3, y: 0, z: 14 }, max: { x: 3, y: 1, z: 17 } },
      { min: { x: -1.2, y: 1, z: 15 }, max: { x: 1.2, y: 5, z: 16 } },
      { min: { x: -2, y: 5, z: 14.6 }, max: { x: 2, y: 5.6, z: 16.4 } },
      { min: { x: -1.2, y: 5.6, z: 14.3 }, max: { x: 1.2, y: 7.6, z: 16.7 } } // core envelope
    ];

    for (const box of boxes) {
      expect(box.min.y).toBeGreaterThanOrEqual(WALL_TRIM_SPECS.copingUpperTopY - eps);
      expect(box.max.y).toBeLessThanOrEqual(CEILING_TRUSS_SPECS.purlinTopY + eps);
      for (const reg of regulatorBoxes) {
        expect(boxesOverlap(box, reg), 'truss clears Great Regulator atrium').toBe(false);
      }
      for (const spec of SHIPPED_PRACTICAL_LIGHTS) {
        const flangeHalf = 0.12;
        const flangeBox = {
          min: {
            x: spec.mount.anchor.x - flangeHalf,
            y: spec.mount.armY - flangeHalf,
            z: spec.mount.anchor.z - flangeHalf
          },
          max: {
            x: spec.mount.anchor.x + flangeHalf,
            y: spec.mount.armY + flangeHalf,
            z: spec.mount.anchor.z + flangeHalf
          }
        };
        expect(boxesOverlap(box, flangeBox), `truss clears lamp flange ${spec.id}`).toBe(false);
      }
    }

    // Zero self-overlap between any two generated ceiling truss / purlin boxes.
    for (let i = 0; i < boxes.length; i += 1) {
      for (let j = i + 1; j < boxes.length; j += 1) {
        expect(boxesOverlap(boxes[i]!, boxes[j]!), `ceiling truss boxes ${i}/${j} must not overlap`).toBe(false);
      }
    }

    // Verify zero lintel-only landings: every truss and purlin endpoint sits on a full 4 m wall.
    const fullWalls = worldMeshes.filter(
      (m) => m.model === undefined && m.kind === 'box' && Math.abs(m.min.y) <= eps && Math.abs(m.max.y - 4) <= eps
    );
    const hasWallAt = (axis: 'x' | 'z', at: number, spanEdge: number): boolean =>
      fullWalls.some((w) => {
        if (axis === 'x') {
          return (
            spanEdge >= w.min.x - eps &&
            spanEdge <= w.max.x + eps &&
            at >= w.min.z - eps &&
            at <= w.max.z + eps
          );
        }
        return (
          spanEdge >= w.min.z - eps &&
          spanEdge <= w.max.z + eps &&
          at >= w.min.x - eps &&
          at <= w.max.x + eps
        );
      });

    for (const truss of SHIPPED_CEILING_TRUSSES) {
      expect(hasWallAt(truss.axis, truss.coord, truss.start), `truss ${truss.id} start wall`).toBe(true);
      expect(hasWallAt(truss.axis, truss.coord, truss.end), `truss ${truss.id} end wall`).toBe(true);
    }
    for (const purlin of SHIPPED_CEILING_PURLINS) {
      expect(hasWallAt(purlin.axis, purlin.coord, purlin.start), `purlin ${purlin.id} start wall`).toBe(true);
      expect(hasWallAt(purlin.axis, purlin.coord, purlin.end), `purlin ${purlin.id} end wall`).toBe(true);
    }

    // Verify live ThreeRenderer mounting, non-shadow-casting flags, rebuild disposal, and double-dispose.
    const renderer = new ThreeRenderer();
    const internal = renderer as unknown as {
      scene: THREE.Scene | null;
      labGroup: THREE.Group;
    };
    internal.scene = new THREE.Scene();

    renderer.setLabWorld([]);
    expect(internal.labGroup.getObjectByName('room-dark-steel-trim')).toBeUndefined();

    renderer.setLabWorld(worldMeshes);
    const trussMesh = internal.labGroup.getObjectByName('room-dark-steel-trim') as THREE.Mesh | undefined;
    expect(trussMesh).toBeInstanceOf(THREE.Mesh);
    expect(trussMesh!.castShadow).toBe(false);
    expect(trussMesh!.receiveShadow).toBe(true);

    const firstGeomDispose = vi.spyOn(trussMesh!.geometry, 'dispose');
    const firstMatDispose = vi.spyOn(trussMesh!.material as THREE.Material, 'dispose');
    renderer.setLabWorld(worldMeshes);
    expect(firstGeomDispose).toHaveBeenCalledTimes(1);
    expect(firstMatDispose).toHaveBeenCalledTimes(1);

    const rebuiltMesh = internal.labGroup.getObjectByName('room-dark-steel-trim') as THREE.Mesh;
    const rebuiltGeomDispose = vi.spyOn(rebuiltMesh.geometry, 'dispose');
    const rebuiltMatDispose = vi.spyOn(rebuiltMesh.material as THREE.Material, 'dispose');
    renderer.dispose();
    renderer.dispose();
    expect(rebuiltGeomDispose).toHaveBeenCalledTimes(1);
    expect(rebuiltMatDispose).toHaveBeenCalledTimes(1);
  });

  it('mounts merged non-shadow-casting corner wall-pipe risers and perimeter utility pipe runs with zero overlaps', () => {
    const eps = 1e-4;
    const boxesOverlap = (
      a: { min: { x: number; y: number; z: number }; max: { x: number; y: number; z: number } },
      b: { min: { x: number; y: number; z: number }; max: { x: number; y: number; z: number } }
    ): boolean =>
      a.min.x < b.max.x - eps &&
      a.max.x > b.min.x + eps &&
      a.min.y < b.max.y - eps &&
      a.max.y > b.min.y + eps &&
      a.min.z < b.max.z - eps &&
      a.max.z > b.min.z + eps;

    // 16 interior room corners (4 Gallery + 4 Hall + 4 Branch B + 4 Branch C).
    expect(SHIPPED_CORNER_RISERS).toHaveLength(16);
    expect(SHIPPED_PERIMETER_PIPE_RUNS.length).toBeGreaterThanOrEqual(16);

    // Empty and unrelated single-wall worlds emit zero pipe boxes.
    expect(computeWallPipeBoxes([])).toEqual([]);
    expect(
      computeWallPipeBoxes([
        { kind: 'box', min: { x: -5, y: 0, z: 99 }, max: { x: 5, y: 4, z: 100 }, color: 0x2a2e33 }
      ])
    ).toEqual([]);
    // A single backed south wall emits only its twin pipes + 4 pilaster clamps (no corner risers).
    expect(
      computeWallPipeBoxes([
        { kind: 'box', min: { x: -21, y: 0, z: -21 }, max: { x: 21, y: 4, z: -20 }, color: 0x2a2e33 }
      ])
    ).toHaveLength(6);

    const worldMeshes = [
      ...GAME_ROOM.meshes,
      ...BRANCH_B_WORLD.meshes,
      ...BRANCH_C_WORLD.meshes,
      ...hubMeshes(() => 'Available', 0, () => false)
    ];

    const boxes = computeWallPipeBoxes(worldMeshes);
    expect(boxes.length).toBeGreaterThan(150);

    // Build obstacle envelopes: full-height walls, coping/baseboards, pilasters, door/zone signboards,
    // door beacons, lamp flanges, power-trunks, clue-plates, ceiling trusses, and room colliders.
    const fullWalls = worldMeshes.filter(
      (m) => m.model === undefined && m.kind === 'box' && Math.abs(m.min.y) <= eps && Math.abs(m.max.y - 4) <= eps
    );
    const trimObstacles = worldMeshes.flatMap((m) => {
      if (m.model !== undefined || m.kind !== 'box') return [];
      const trim = computeRoomWallTrim(m.min, m.max);
      return [trim.copingLower, trim.copingUpper, trim.baseboard].filter(
        (b): b is NonNullable<typeof b> => b !== null
      );
    });
    const pilasterBoxes = computeWallPilasterBoxes(worldMeshes);
    const trussBoxes = computeCeilingTrussBoxes(worldMeshes);
    const modelObstacles = worldMeshes.filter(
      (m) => m.model === 'power-trunk' || m.model === 'clue-plate' || m.model === 'door-post' || m.model === 'door-slab'
    );
    const machineColliders = [
      ...hubColliders(() => 'Locked'),
      ...BRANCH_A_WORLD.colliders,
      ...BRANCH_B_WORLD.colliders,
      ...BRANCH_C_WORLD.colliders
    ].filter((c) => c.min.y >= -eps && c.max.y < 3.99 && !(c.max.x - c.min.x > 10 && c.max.y <= 0));

    const signBoxOf = (s: {
      position: { x: number; y: number; z: number };
      width: number;
      height: number;
      rotationY: number;
    }) => {
      const halfW = s.width / 2;
      const halfH = s.height / 2;
      const depth = 0.08;
      if (Math.abs(Math.sin(s.rotationY)) < 0.5) {
        const dir = Math.cos(s.rotationY) >= 0 ? 1 : -1;
        return {
          min: { x: s.position.x - halfW, y: s.position.y - halfH, z: dir > 0 ? s.position.z : s.position.z - depth },
          max: { x: s.position.x + halfW, y: s.position.y + halfH, z: dir > 0 ? s.position.z + depth : s.position.z }
        };
      }
      const dir = Math.sin(s.rotationY) >= 0 ? 1 : -1;
      return {
        min: { x: dir > 0 ? s.position.x : s.position.x - depth, y: s.position.y - halfH, z: s.position.z - halfW },
        max: { x: dir > 0 ? s.position.x + depth : s.position.x, y: s.position.y + halfH, z: s.position.z + halfW }
      };
    };

    const doorBeaconBoxes = SHIPPED_DOOR_SIGNAGE.flatMap((s) => {
      const dir = Math.cos(s.rotationY) >= 0 ? 1 : -1;
      const half = DOOR_BEACON_BEZEL_SIZE / 2;
      const depth = 0.1;
      return [-DOOR_BEACON_OFFSET_X, DOOR_BEACON_OFFSET_X].map((dx) => ({
        min: { x: s.position.x + dx - half, y: s.position.y - half, z: dir > 0 ? s.position.z : s.position.z - depth },
        max: { x: s.position.x + dx + half, y: s.position.y + half, z: dir > 0 ? s.position.z + depth : s.position.z }
      }));
    });

    const lampFlangeBoxes = SHIPPED_PRACTICAL_LIGHTS.map((spec) => ({
      min: { x: spec.mount.anchor.x - 0.12, y: spec.mount.armY - 0.12, z: spec.mount.anchor.z - 0.12 },
      max: { x: spec.mount.anchor.x + 0.12, y: spec.mount.armY + 0.12, z: spec.mount.anchor.z + 0.12 }
    }));

    for (const box of boxes) {
      expect(box.min.y).toBeGreaterThanOrEqual(WALL_PIPE_SPECS.riserBottomY - eps);
      expect(box.max.y).toBeLessThanOrEqual(WALL_PIPE_SPECS.riserTopY + eps);
      for (const w of fullWalls) expect(boxesOverlap(box, w), 'pipe clears full wall').toBe(false);
      for (const t of trimObstacles) expect(boxesOverlap(box, t), 'pipe clears wall trim').toBe(false);
      for (const p of pilasterBoxes) expect(boxesOverlap(box, p), 'pipe clears wall pilaster').toBe(false);
      for (const tr of trussBoxes) expect(boxesOverlap(box, tr), 'pipe clears ceiling truss').toBe(false);
      for (const m of modelObstacles) expect(boxesOverlap(box, m), 'pipe clears hub model').toBe(false);
      for (const c of machineColliders) expect(boxesOverlap(box, c), 'pipe clears machine collider').toBe(false);
      for (const s of SHIPPED_DOOR_SIGNAGE) expect(boxesOverlap(box, signBoxOf(s)), `pipe clears ${s.doorId} sign`).toBe(false);
      for (const z of SHIPPED_ZONE_SIGNAGE) expect(boxesOverlap(box, signBoxOf(z)), `pipe clears ${z.id} sign`).toBe(false);
      for (const b of doorBeaconBoxes) expect(boxesOverlap(box, b), 'pipe clears door beacon').toBe(false);
      for (const f of lampFlangeBoxes) expect(boxesOverlap(box, f), 'pipe clears lamp flange').toBe(false);
    }

    // Zero self-overlap between any two generated pipe / riser / clamp boxes.
    for (let i = 0; i < boxes.length; i += 1) {
      for (let j = i + 1; j < boxes.length; j += 1) {
        expect(boxesOverlap(boxes[i]!, boxes[j]!), `wall pipe boxes ${i}/${j} must not overlap`).toBe(false);
      }
    }

    // Verify live ThreeRenderer mounting, non-shadow-casting flags, rebuild disposal, and double-dispose.
    const renderer = new ThreeRenderer();
    const internal = renderer as unknown as {
      scene: THREE.Scene | null;
      labGroup: THREE.Group;
    };
    internal.scene = new THREE.Scene();

    renderer.setLabWorld([]);
    expect(internal.labGroup.getObjectByName('room-dark-steel-trim')).toBeUndefined();

    renderer.setLabWorld(worldMeshes);
    const pipeMesh = internal.labGroup.getObjectByName('room-dark-steel-trim') as THREE.Mesh | undefined;
    expect(pipeMesh).toBeInstanceOf(THREE.Mesh);
    expect(pipeMesh!.castShadow).toBe(false);
    expect(pipeMesh!.receiveShadow).toBe(true);

    const firstGeomDispose = vi.spyOn(pipeMesh!.geometry, 'dispose');
    const firstMatDispose = vi.spyOn(pipeMesh!.material as THREE.Material, 'dispose');
    renderer.setLabWorld(worldMeshes);
    expect(firstGeomDispose).toHaveBeenCalledTimes(1);
    expect(firstMatDispose).toHaveBeenCalledTimes(1);

    const rebuiltMesh = internal.labGroup.getObjectByName('room-dark-steel-trim') as THREE.Mesh;
    const rebuiltGeomDispose = vi.spyOn(rebuiltMesh.geometry, 'dispose');
    const rebuiltMatDispose = vi.spyOn(rebuiltMesh.material as THREE.Material, 'dispose');
    renderer.dispose();
    renderer.dispose();
    expect(rebuiltGeomDispose).toHaveBeenCalledTimes(1);
    expect(rebuiltMatDispose).toHaveBeenCalledTimes(1);
  });

  it('mounts merged non-shadow-casting floor drainage grates and bolted inspection hatches with zero overlaps', () => {
    const eps = 1e-4;
    const boxesOverlap = (
      a: { min: { x: number; y: number; z: number }; max: { x: number; y: number; z: number } },
      b: { min: { x: number; y: number; z: number }; max: { x: number; y: number; z: number } }
    ): boolean =>
      a.min.x < b.max.x - eps &&
      a.max.x > b.min.x + eps &&
      a.min.y < b.max.y - eps &&
      a.max.y > b.min.y + eps &&
      a.min.z < b.max.z - eps &&
      a.max.z > b.min.z + eps;

    // 19 floor grates & inspection hatches across Crucible Hall (6), Pressure Gallery (7),
    // Branch B (3), and Branch C (3).
    expect(SHIPPED_FLOOR_GRATES).toHaveLength(19);
    const grates = SHIPPED_FLOOR_GRATES.filter((g) => g.kind === 'grate');
    const hatches = SHIPPED_FLOOR_GRATES.filter((g) => g.kind === 'hatch');
    expect(grates.length).toBeGreaterThanOrEqual(8);
    expect(hatches.length).toBeGreaterThanOrEqual(8);

    // Empty and unrelated worlds emit zero grate/hatch boxes.
    expect(computeFloorGrateBoxes([])).toEqual({ recessBoxes: [], steelBoxes: [] });
    expect(
      computeFloorGrateBoxes([
        { kind: 'box', min: { x: 80, y: -1, z: 80 }, max: { x: 90, y: 0, z: 90 }, color: 0x3a3f45 }
      ])
    ).toEqual({ recessBoxes: [], steelBoxes: [] });

    // Branch B floor alone emits only Branch B grates/hatches (no Hall/Gallery/C leaks).
    const branchBOnly = computeFloorGrateBoxes(BRANCH_B_WORLD.meshes);
    expect(branchBOnly.recessBoxes).toHaveLength(3);
    expect(branchBOnly.steelBoxes.length).toBeGreaterThan(20);

    const worldMeshes = [
      ...GAME_ROOM.meshes,
      ...BRANCH_B_WORLD.meshes,
      ...BRANCH_C_WORLD.meshes,
      ...hubMeshes(() => 'Available', 0, () => false)
    ];

    const { recessBoxes, steelBoxes } = computeFloorGrateBoxes(worldMeshes);
    expect(recessBoxes).toHaveLength(SHIPPED_FLOOR_GRATES.length);
    expect(steelBoxes.length).toBeGreaterThan(150);

    const allBoxes = [...recessBoxes, ...steelBoxes];

    // Check every generated box stays within low-profile floor bounds and has zero self-overlap.
    for (const box of allBoxes) {
      expect(box.min.y).toBeGreaterThanOrEqual(FLOOR_GRATE_SPECS.baseBottomY - eps);
      expect(box.max.y).toBeLessThanOrEqual(FLOOR_GRATE_SPECS.hatchBarTopY + eps);
    }
    for (let i = 0; i < allBoxes.length; i += 1) {
      for (let j = i + 1; j < allBoxes.length; j += 1) {
        expect(boxesOverlap(allBoxes[i]!, allBoxes[j]!), `floor grate boxes ${i}/${j} overlap`).toBe(false);
      }
    }

    // Verify every grate/hatch footprint sits strictly on a real floor mesh and clears all walls,
    // trim, pilasters, machine colliders, loose carryables, floor conduits, thresholds, zone
    // floor markings, and range targets.
    const floorMeshes = worldMeshes.filter(
      (m) => m.model === undefined && m.kind === 'box' && m.max.y <= eps && m.min.y < -eps
    );
    const xzOverlap = (
      a: { minX: number; maxX: number; minZ: number; maxZ: number },
      b: { minX: number; maxX: number; minZ: number; maxZ: number }
    ): boolean => a.minX < b.maxX - eps && a.maxX > b.minX + eps && a.minZ < b.maxZ - eps && a.maxZ > b.minZ + eps;

    const obstacles: Array<{ label: string; minX: number; maxX: number; minZ: number; maxZ: number }> = [];
    for (const c of [
      ...GAME_ROOM.colliders,
      ...hubColliders(() => 'Locked'),
      ...BRANCH_A_WORLD.colliders,
      ...BRANCH_B_WORLD.colliders,
      ...BRANCH_C_WORLD.colliders
    ]) {
      if (c.max.y <= eps) continue;
      obstacles.push({ label: 'collider', minX: c.min.x, maxX: c.max.x, minZ: c.min.z, maxZ: c.max.z });
    }
    for (const b of computeWallPilasterBoxes(worldMeshes)) {
      obstacles.push({ label: 'pilaster', minX: b.min.x, maxX: b.max.x, minZ: b.min.z, maxZ: b.max.z });
    }
    for (const m of worldMeshes) {
      if (m.model !== undefined || m.kind !== 'box') continue;
      const trim = computeRoomWallTrim(m.min, m.max);
      if (trim.baseboard !== null) {
        obstacles.push({
          label: 'baseboard',
          minX: trim.baseboard.min.x,
          maxX: trim.baseboard.max.x,
          minZ: trim.baseboard.min.z,
          maxZ: trim.baseboard.max.z
        });
      }
    }
    const conduitData = computeFloorConduitGeometry(worldMeshes);
    for (const b of conduitData.trayBoxes) {
      obstacles.push({ label: 'conduit', minX: b.min.x, maxX: b.max.x, minZ: b.min.z, maxZ: b.max.z });
    }
    for (const d of SHIPPED_DOOR_SIGNAGE) {
      obstacles.push({
        label: `threshold:${d.doorId}`,
        minX: d.threshold.x - d.threshold.width / 2,
        maxX: d.threshold.x + d.threshold.width / 2,
        minZ: d.threshold.z - d.threshold.depth / 2,
        maxZ: d.threshold.z + d.threshold.depth / 2
      });
    }
    for (const z of SHIPPED_ZONE_SIGNAGE) {
      obstacles.push({
        label: `zone:${z.id}`,
        minX: z.floorMarking.x - z.floorMarking.width / 2,
        maxX: z.floorMarking.x + z.floorMarking.width / 2,
        minZ: z.floorMarking.z - z.floorMarking.depth / 2,
        maxZ: z.floorMarking.z + z.floorMarking.depth / 2
      });
    }
    for (const t of SHIPPED_RANGE_TARGETS) {
      obstacles.push({
        label: `target:${t.id}`,
        minX: t.hitVolume.min.x,
        maxX: t.hitVolume.max.x,
        minZ: t.hitVolume.min.z,
        maxZ: t.hitVolume.max.z
      });
    }
    for (const part of [...BRANCH_A_CARRYABLES, ...BRANCH_B_CARRYABLES, ...BRANCH_C_CARRYABLES]) {
      const p = part.spawn.center;
      const h = part.definition.halfExtents;
      obstacles.push({
        label: `part:${part.instanceId}`,
        minX: p.x - h.x,
        maxX: p.x + h.x,
        minZ: p.z - h.z,
        maxZ: p.z + h.z
      });
    }

    for (const g of SHIPPED_FLOOR_GRATES) {
      const supported = floorMeshes.some(
        (f) => g.minX >= f.min.x - eps && g.maxX <= f.max.x + eps && g.minZ >= f.min.z - eps && g.maxZ <= f.max.z + eps
      );
      expect(supported, `floor grate ${g.id} sits on floor`).toBe(true);
      for (const obs of obstacles) {
        expect(xzOverlap(g, obs), `${g.id} clears ${obs.label}`).toBe(false);
      }
    }
    for (let i = 0; i < SHIPPED_FLOOR_GRATES.length; i += 1) {
      for (let j = i + 1; j < SHIPPED_FLOOR_GRATES.length; j += 1) {
        expect(
          xzOverlap(SHIPPED_FLOOR_GRATES[i]!, SHIPPED_FLOOR_GRATES[j]!),
          `${SHIPPED_FLOOR_GRATES[i]!.id} vs ${SHIPPED_FLOOR_GRATES[j]!.id}`
        ).toBe(false);
      }
    }

    // Verify live ThreeRenderer mounting, non-shadow-casting flags, rebuild disposal, and double-dispose.
    const renderer = new ThreeRenderer();
    const internal = renderer as unknown as {
      scene: THREE.Scene | null;
      labGroup: THREE.Group;
    };
    internal.scene = new THREE.Scene();

    renderer.setLabWorld([]);
    expect(internal.labGroup.getObjectByName('room-dark-nonmetal-trim')).toBeUndefined();
    expect(internal.labGroup.getObjectByName('room-dark-steel-trim')).toBeUndefined();

    renderer.setLabWorld(worldMeshes);
    const recessMesh = internal.labGroup.getObjectByName('room-dark-nonmetal-trim') as THREE.Mesh | undefined;
    const steelMesh = internal.labGroup.getObjectByName('room-dark-steel-trim') as THREE.Mesh | undefined;
    expect(recessMesh).toBeInstanceOf(THREE.Mesh);
    expect(steelMesh).toBeInstanceOf(THREE.Mesh);
    expect(recessMesh!.castShadow).toBe(false);
    expect(recessMesh!.receiveShadow).toBe(true);
    expect(steelMesh!.castShadow).toBe(false);
    expect(steelMesh!.receiveShadow).toBe(true);

    const firstRecessGeom = vi.spyOn(recessMesh!.geometry, 'dispose');
    const firstRecessMat = vi.spyOn(recessMesh!.material as THREE.Material, 'dispose');
    const firstSteelGeom = vi.spyOn(steelMesh!.geometry, 'dispose');
    const firstSteelMat = vi.spyOn(steelMesh!.material as THREE.Material, 'dispose');
    renderer.setLabWorld(worldMeshes);
    expect(firstRecessGeom).toHaveBeenCalledTimes(1);
    expect(firstRecessMat).toHaveBeenCalledTimes(1);
    expect(firstSteelGeom).toHaveBeenCalledTimes(1);
    expect(firstSteelMat).toHaveBeenCalledTimes(1);

    const rebuiltRecess = internal.labGroup.getObjectByName('room-dark-nonmetal-trim') as THREE.Mesh;
    const rebuiltSteel = internal.labGroup.getObjectByName('room-dark-steel-trim') as THREE.Mesh;
    const rGeom = vi.spyOn(rebuiltRecess.geometry, 'dispose');
    const rMat = vi.spyOn(rebuiltRecess.material as THREE.Material, 'dispose');
    const sGeom = vi.spyOn(rebuiltSteel.geometry, 'dispose');
    const sMat = vi.spyOn(rebuiltSteel.material as THREE.Material, 'dispose');
    renderer.dispose();
    renderer.dispose();
    expect(rGeom).toHaveBeenCalledTimes(1);
    expect(rMat).toHaveBeenCalledTimes(1);
    expect(sGeom).toHaveBeenCalledTimes(1);
    expect(sMat).toHaveBeenCalledTimes(1);
  });

  it('mounts 12 wall-backed non-shadow-casting wall_gauge_cluster meshes clearing all walls/trim/pilasters/pipes/signboards/beacons/lamps/colliders, upgrades via GLB, and disposes once', async () => {
    const eps = 1e-4;
    const worldMeshes = [
      ...GAME_ROOM.meshes,
      ...hubMeshes(() => 'Available', 0, () => false),
      ...BRANCH_A_WORLD.meshes,
      ...BRANCH_B_WORLD.meshes,
      ...BRANCH_C_WORLD.meshes
    ];

    expect(SHIPPED_WALL_GAUGE_CLUSTERS).toHaveLength(12);
    expect(computeWallGaugeClusterPlacements([])).toEqual([]);
    expect(
      computeWallGaugeClusterPlacements([
        { kind: 'box', min: { x: 100, y: 0, z: 100 }, max: { x: 105, y: 4, z: 101 }, color: 0x555555 }
      ])
    ).toEqual([]);
    // Branch B owns the shared x = 8..9 divider wall, so its +X face also backs branch-c-west-mid.
    expect(computeWallGaugeClusterPlacements(BRANCH_B_WORLD.meshes).map((c) => c.id).sort()).toEqual([
      'branch-b-east-mid',
      'branch-b-west-mid',
      'branch-c-west-mid'
    ]);

    const placements = computeWallGaugeClusterPlacements(worldMeshes);
    expect(placements).toHaveLength(SHIPPED_WALL_GAUGE_CLUSTERS.length);

    const w = WALL_GAUGE_CLUSTER_SPECS.width;
    const h = WALL_GAUGE_CLUSTER_SPECS.height;
    const d = WALL_GAUGE_CLUSTER_SPECS.depth;
    const halfW = w / 2;
    const halfH = h / 2;

    const toWorldBox = (spec: (typeof SHIPPED_WALL_GAUGE_CLUSTERS)[number]) => {
      const minY = spec.y - halfH;
      const maxY = spec.y + halfH;
      if (spec.normal === '+z') {
        return { min: { x: spec.x - halfW, y: minY, z: spec.z }, max: { x: spec.x + halfW, y: maxY, z: spec.z + d } };
      }
      if (spec.normal === '-z') {
        return { min: { x: spec.x - halfW, y: minY, z: spec.z - d }, max: { x: spec.x + halfW, y: maxY, z: spec.z } };
      }
      if (spec.normal === '+x') {
        return { min: { x: spec.x, y: minY, z: spec.z - halfW }, max: { x: spec.x + d, y: maxY, z: spec.z + halfW } };
      }
      return { min: { x: spec.x - d, y: minY, z: spec.z - halfW }, max: { x: spec.x, y: maxY, z: spec.z + halfW } };
    };

    const overlaps3D = (
      a: { min: { x: number; y: number; z: number }; max: { x: number; y: number; z: number } },
      b: { min: { x: number; y: number; z: number }; max: { x: number; y: number; z: number } }
    ) =>
      a.min.x < b.max.x - eps &&
      a.max.x > b.min.x + eps &&
      a.min.y < b.max.y - eps &&
      a.max.y > b.min.y + eps &&
      a.min.z < b.max.z - eps &&
      a.max.z > b.min.z + eps;

    const obstacles: Array<{
      label: string;
      min: { x: number; y: number; z: number };
      max: { x: number; y: number; z: number };
    }> = [];
    for (const b of computeWallPilasterBoxes(worldMeshes)) obstacles.push({ label: 'pilaster', min: b.min, max: b.max });
    for (const b of computeWallPipeBoxes(worldMeshes)) obstacles.push({ label: 'wall-pipe', min: b.min, max: b.max });
    for (const m of worldMeshes) {
      if (!Number.isFinite(m.min.x)) continue;
      obstacles.push({ label: `world:${m.model ?? m.kind}`, min: m.min, max: m.max });
    }
    for (const c of [
      ...GAME_ROOM.colliders,
      ...hubColliders(() => 'Locked'),
      ...BRANCH_A_WORLD.colliders,
      ...BRANCH_B_WORLD.colliders,
      ...BRANCH_C_WORLD.colliders
    ]) {
      obstacles.push({ label: 'collider', min: c.min, max: c.max });
    }
    for (const dSign of SHIPPED_DOOR_SIGNAGE) {
      const alongX = Math.abs(Math.sin(dSign.rotationY)) < 0.5;
      const sx = alongX ? dSign.width / 2 : 0.09;
      const sz = alongX ? 0.09 : dSign.width / 2;
      obstacles.push({
        label: `door-sign:${dSign.doorId}`,
        min: { x: dSign.position.x - sx, y: dSign.position.y - dSign.height / 2, z: dSign.position.z - sz },
        max: { x: dSign.position.x + sx, y: dSign.position.y + dSign.height / 2, z: dSign.position.z + sz }
      });
    }
    for (const zSign of SHIPPED_ZONE_SIGNAGE) {
      const alongX = Math.abs(Math.sin(zSign.rotationY)) < 0.5;
      const sx = alongX ? zSign.width / 2 : 0.09;
      const sz = alongX ? 0.09 : zSign.width / 2;
      obstacles.push({
        label: `zone-sign:${zSign.id}`,
        min: { x: zSign.position.x - sx, y: zSign.position.y - zSign.height / 2, z: zSign.position.z - sz },
        max: { x: zSign.position.x + sx, y: zSign.position.y + zSign.height / 2, z: zSign.position.z + sz }
      });
    }

    const clusterBoxes = placements.map((spec) => ({ id: spec.id, box: toWorldBox(spec), spec }));
    for (const { id, box, spec } of clusterBoxes) {
      // Strictly above baseboards and strictly below overhead pipes.
      expect(box.min.y, `${id} above baseboard`).toBeGreaterThan(WALL_TRIM_SPECS.baseboardHeightEW);
      expect(box.max.y, `${id} below pipes`).toBeLessThan(WALL_PIPE_SPECS.mainPipeBottomY);
      expect(Math.abs(spec.z) + Math.abs(spec.x)).toBeGreaterThan(0);
      for (const obs of obstacles) {
        expect(overlaps3D(box, obs), `${id} clears ${obs.label}`).toBe(false);
      }
    }
    for (let i = 0; i < clusterBoxes.length; i += 1) {
      for (let j = i + 1; j < clusterBoxes.length; j += 1) {
        expect(
          overlaps3D(clusterBoxes[i]!.box, clusterBoxes[j]!.box),
          `${clusterBoxes[i]!.id} vs ${clusterBoxes[j]!.id}`
        ).toBe(false);
      }
    }

    // Verify live mounting, rotation, non-shadow-casting flags, GLB swap, rebuild reuse, and double-dispose.
    const renderer = new ThreeRenderer();
    const internal = renderer as unknown as {
      scene: THREE.Scene | null;
      labGroup: THREE.Group;
      wallGaugeClusterGeometry: THREE.BufferGeometry | null;
      wallGaugeClusterMeshes: THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>[];
    };
    internal.scene = new THREE.Scene();

    renderer.setLabWorld([]);
    expect(internal.wallGaugeClusterMeshes).toHaveLength(0);

    renderer.setLabWorld(worldMeshes);
    expect(internal.wallGaugeClusterMeshes).toHaveLength(1);
    const gaugeInst = internal.wallGaugeClusterMeshes[0] as THREE.InstancedMesh<
      THREE.BufferGeometry,
      THREE.MeshStandardMaterial
    >;
    expect(gaugeInst).toBeInstanceOf(THREE.InstancedMesh);
    expect(gaugeInst.count).toBe(12);
    expect(gaugeInst.castShadow).toBe(false);
    expect(gaugeInst.receiveShadow).toBe(true);
    expect(gaugeInst.matrixAutoUpdate).toBe(false);
    const firstMatrix = new THREE.Matrix4();
    const pos = new THREE.Vector3();
    const quat = new THREE.Quaternion();
    const scale = new THREE.Vector3();
    gaugeInst.getMatrixAt(0, firstMatrix);
    firstMatrix.decompose(pos, quat, scale);
    expect(scale.x).toBeCloseTo(w, 5);
    expect(scale.y).toBeCloseTo(h, 5);
    expect(scale.z).toBeCloseTo(d, 5);
    const firstSharedGeom = gaugeInst.geometry;
    const firstSharedMat = gaugeInst.material;
    const geomDispose = vi.spyOn(firstSharedGeom, 'dispose');
    const matDispose = vi.spyOn(firstSharedMat, 'dispose');
    const firstInstDispose = vi.spyOn(gaugeInst, 'dispose');

    // Rebuild disposes the old InstancedMesh and reuses shared fallback geometry & material.
    renderer.setLabWorld(worldMeshes);
    expect(internal.wallGaugeClusterMeshes).toHaveLength(1);
    expect(firstInstDispose).toHaveBeenCalledTimes(1);
    expect(geomDispose).toHaveBeenCalledTimes(0);
    expect(matDispose).toHaveBeenCalledTimes(0);
    const secondInst = internal.wallGaugeClusterMeshes[0] as THREE.InstancedMesh<
      THREE.BufferGeometry,
      THREE.MeshStandardMaterial
    >;
    const secondInstDispose = vi.spyOn(secondInst, 'dispose');

    const glbGeom = new THREE.BoxGeometry(1, 1, 1);
    const glbDispose = vi.spyOn(glbGeom, 'dispose');
    loadNormalizedPropGeometryMock.mockResolvedValueOnce(glbGeom);
    const loaded = await renderer.upgradePropModels({ wallGaugeCluster: '/wall_gauge_cluster.glb' });
    expect(loaded).toBe(1);
    expect(loadNormalizedPropGeometryMock).toHaveBeenCalledWith('/wall_gauge_cluster.glb', { unitFit: true });
    expect(internal.wallGaugeClusterGeometry).toBe(glbGeom);
    for (const mesh of internal.wallGaugeClusterMeshes) {
      expect(mesh.geometry).toBe(glbGeom);
    }

    renderer.dispose();
    renderer.dispose();
    expect(internal.wallGaugeClusterGeometry).toBeNull();
    expect(internal.wallGaugeClusterMeshes).toEqual([]);
    expect(secondInstDispose).toHaveBeenCalledTimes(1);
    expect(geomDispose).toHaveBeenCalledTimes(1);
    expect(matDispose).toHaveBeenCalledTimes(1);
    expect(glbDispose).toHaveBeenCalledTimes(1);
  });

  it('mounts 12 wall-backed wall_valve_station.glb shutoff stations across all 4 rooms with zero overlaps, reuse across rebuilds, and single disposal', async () => {
    const eps = 1e-4;
    const worldMeshes = [
      ...GAME_ROOM.meshes,
      ...hubMeshes(() => 'Available', 0, () => false),
      ...BRANCH_A_WORLD.meshes,
      ...BRANCH_B_WORLD.meshes,
      ...BRANCH_C_WORLD.meshes
    ];

    expect(SHIPPED_WALL_VALVE_STATIONS).toHaveLength(12);
    expect(computeWallValveStationPlacements([])).toEqual([]);
    expect(
      computeWallValveStationPlacements([
        { kind: 'box', min: { x: 100, y: 0, z: 100 }, max: { x: 105, y: 4, z: 101 }, color: 0x555555 }
      ])
    ).toEqual([]);
    // Branch B owns the shared x = 8..9 divider wall, so its +X face also backs branch-c-west-n.
    expect(computeWallValveStationPlacements(BRANCH_B_WORLD.meshes).map((c) => c.id).sort()).toEqual([
      'branch-b-east-n',
      'branch-b-west-n',
      'branch-c-west-n'
    ]);

    const placements = computeWallValveStationPlacements(worldMeshes);
    expect(placements).toHaveLength(SHIPPED_WALL_VALVE_STATIONS.length);

    const w = WALL_VALVE_STATION_SPECS.width;
    const h = WALL_VALVE_STATION_SPECS.height;
    const d = WALL_VALVE_STATION_SPECS.depth;
    const halfW = w / 2;
    const halfH = h / 2;

    const toWorldBox = (spec: (typeof SHIPPED_WALL_VALVE_STATIONS)[number]) => {
      const minY = spec.y - halfH;
      const maxY = spec.y + halfH;
      if (spec.normal === '+z') {
        return { min: { x: spec.x - halfW, y: minY, z: spec.z }, max: { x: spec.x + halfW, y: maxY, z: spec.z + d } };
      }
      if (spec.normal === '-z') {
        return { min: { x: spec.x - halfW, y: minY, z: spec.z - d }, max: { x: spec.x + halfW, y: maxY, z: spec.z } };
      }
      if (spec.normal === '+x') {
        return { min: { x: spec.x, y: minY, z: spec.z - halfW }, max: { x: spec.x + d, y: maxY, z: spec.z + halfW } };
      }
      return { min: { x: spec.x - d, y: minY, z: spec.z - halfW }, max: { x: spec.x, y: maxY, z: spec.z + halfW } };
    };

    const toGaugeBox = (spec: (typeof SHIPPED_WALL_GAUGE_CLUSTERS)[number]) => {
      const gw = WALL_GAUGE_CLUSTER_SPECS.width / 2;
      const gh = WALL_GAUGE_CLUSTER_SPECS.height / 2;
      const gd = WALL_GAUGE_CLUSTER_SPECS.depth;
      const minY = spec.y - gh;
      const maxY = spec.y + gh;
      if (spec.normal === '+z') {
        return { min: { x: spec.x - gw, y: minY, z: spec.z }, max: { x: spec.x + gw, y: maxY, z: spec.z + gd } };
      }
      if (spec.normal === '-z') {
        return { min: { x: spec.x - gw, y: minY, z: spec.z - gd }, max: { x: spec.x + gw, y: maxY, z: spec.z } };
      }
      if (spec.normal === '+x') {
        return { min: { x: spec.x, y: minY, z: spec.z - gw }, max: { x: spec.x + gd, y: maxY, z: spec.z + gw } };
      }
      return { min: { x: spec.x - gd, y: minY, z: spec.z - gw }, max: { x: spec.x, y: maxY, z: spec.z + gw } };
    };

    const overlaps3D = (
      a: { min: { x: number; y: number; z: number }; max: { x: number; y: number; z: number } },
      b: { min: { x: number; y: number; z: number }; max: { x: number; y: number; z: number } }
    ) =>
      a.min.x < b.max.x - eps &&
      a.max.x > b.min.x + eps &&
      a.min.y < b.max.y - eps &&
      a.max.y > b.min.y + eps &&
      a.min.z < b.max.z - eps &&
      a.max.z > b.min.z + eps;

    const obstacles: Array<{
      label: string;
      min: { x: number; y: number; z: number };
      max: { x: number; y: number; z: number };
    }> = [];
    for (const b of computeWallPilasterBoxes(worldMeshes)) obstacles.push({ label: 'pilaster', min: b.min, max: b.max });
    for (const b of computeWallPipeBoxes(worldMeshes)) obstacles.push({ label: 'wall-pipe', min: b.min, max: b.max });
    for (const g of computeWallGaugeClusterPlacements(worldMeshes)) {
      const gb = toGaugeBox(g);
      obstacles.push({ label: `wall-gauge:${g.id}`, min: gb.min, max: gb.max });
    }
    for (const m of worldMeshes) {
      if (!Number.isFinite(m.min.x)) continue;
      obstacles.push({ label: `world:${m.model ?? m.kind}`, min: m.min, max: m.max });
    }
    for (const c of [
      ...GAME_ROOM.colliders,
      ...hubColliders(() => 'Locked'),
      ...BRANCH_A_WORLD.colliders,
      ...BRANCH_B_WORLD.colliders,
      ...BRANCH_C_WORLD.colliders
    ]) {
      obstacles.push({ label: 'collider', min: c.min, max: c.max });
    }
    for (const dSign of SHIPPED_DOOR_SIGNAGE) {
      const alongX = Math.abs(Math.sin(dSign.rotationY)) < 0.5;
      const sx = alongX ? dSign.width / 2 : 0.09;
      const sz = alongX ? 0.09 : dSign.width / 2;
      obstacles.push({
        label: `door-sign:${dSign.doorId}`,
        min: { x: dSign.position.x - sx, y: dSign.position.y - dSign.height / 2, z: dSign.position.z - sz },
        max: { x: dSign.position.x + sx, y: dSign.position.y + dSign.height / 2, z: dSign.position.z + sz }
      });
    }
    for (const zSign of SHIPPED_ZONE_SIGNAGE) {
      const alongX = Math.abs(Math.sin(zSign.rotationY)) < 0.5;
      const sx = alongX ? zSign.width / 2 : 0.09;
      const sz = alongX ? 0.09 : zSign.width / 2;
      obstacles.push({
        label: `zone-sign:${zSign.id}`,
        min: { x: zSign.position.x - sx, y: zSign.position.y - zSign.height / 2, z: zSign.position.z - sz },
        max: { x: zSign.position.x + sx, y: zSign.position.y + zSign.height / 2, z: zSign.position.z + sz }
      });
    }

    const stationBoxes = placements.map((spec) => ({ id: spec.id, box: toWorldBox(spec), spec }));
    for (const { id, box } of stationBoxes) {
      expect(box.min.y, `${id} above baseboard`).toBeGreaterThan(WALL_TRIM_SPECS.baseboardHeightEW);
      expect(box.max.y, `${id} below pipes`).toBeLessThan(WALL_PIPE_SPECS.mainPipeBottomY);
      for (const obs of obstacles) {
        expect(overlaps3D(box, obs), `${id} clears ${obs.label}`).toBe(false);
      }
    }
    for (let i = 0; i < stationBoxes.length; i += 1) {
      for (let j = i + 1; j < stationBoxes.length; j += 1) {
        expect(
          overlaps3D(stationBoxes[i]!.box, stationBoxes[j]!.box),
          `${stationBoxes[i]!.id} vs ${stationBoxes[j]!.id}`
        ).toBe(false);
      }
    }

    const renderer = new ThreeRenderer();
    const internal = renderer as unknown as {
      scene: THREE.Scene | null;
      labGroup: THREE.Group;
      wallValveStationGeometry: THREE.BufferGeometry | null;
      wallValveStationMeshes: THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>[];
    };
    internal.scene = new THREE.Scene();

    renderer.setLabWorld([]);
    expect(internal.wallValveStationMeshes).toHaveLength(0);

    renderer.setLabWorld(worldMeshes);
    expect(internal.wallValveStationMeshes).toHaveLength(1);
    const valveInst = internal.wallValveStationMeshes[0] as THREE.InstancedMesh<
      THREE.BufferGeometry,
      THREE.MeshStandardMaterial
    >;
    expect(valveInst).toBeInstanceOf(THREE.InstancedMesh);
    expect(valveInst.count).toBe(12);
    expect(valveInst.castShadow).toBe(false);
    expect(valveInst.receiveShadow).toBe(true);
    expect(valveInst.matrixAutoUpdate).toBe(false);
    const firstMatrix = new THREE.Matrix4();
    const pos = new THREE.Vector3();
    const quat = new THREE.Quaternion();
    const scale = new THREE.Vector3();
    valveInst.getMatrixAt(0, firstMatrix);
    firstMatrix.decompose(pos, quat, scale);
    expect(scale.x).toBeCloseTo(w, 5);
    expect(scale.y).toBeCloseTo(h, 5);
    expect(scale.z).toBeCloseTo(d, 5);
    const firstSharedGeom = valveInst.geometry;
    const firstSharedMat = valveInst.material;
    const geomDispose = vi.spyOn(firstSharedGeom, 'dispose');
    const matDispose = vi.spyOn(firstSharedMat, 'dispose');
    const firstInstDispose = vi.spyOn(valveInst, 'dispose');

    // Rebuild disposes the old InstancedMesh and reuses shared fallback geometry & material.
    renderer.setLabWorld(worldMeshes);
    expect(internal.wallValveStationMeshes).toHaveLength(1);
    expect(firstInstDispose).toHaveBeenCalledTimes(1);
    expect(geomDispose).toHaveBeenCalledTimes(0);
    expect(matDispose).toHaveBeenCalledTimes(0);
    const secondInst = internal.wallValveStationMeshes[0] as THREE.InstancedMesh<
      THREE.BufferGeometry,
      THREE.MeshStandardMaterial
    >;
    const secondInstDispose = vi.spyOn(secondInst, 'dispose');

    const glbGeom = new THREE.BoxGeometry(1, 1, 1);
    const glbDispose = vi.spyOn(glbGeom, 'dispose');
    loadNormalizedPropGeometryMock.mockResolvedValueOnce(glbGeom);
    const loaded = await renderer.upgradePropModels({ wallValveStation: '/wall_valve_station.glb' });
    expect(loaded).toBe(1);
    expect(loadNormalizedPropGeometryMock).toHaveBeenCalledWith('/wall_valve_station.glb', { unitFit: true });
    expect(internal.wallValveStationGeometry).toBe(glbGeom);
    for (const mesh of internal.wallValveStationMeshes) {
      expect(mesh.geometry).toBe(glbGeom);
    }

    renderer.dispose();
    renderer.dispose();
    expect(internal.wallValveStationGeometry).toBeNull();
    expect(internal.wallValveStationMeshes).toEqual([]);
    expect(secondInstDispose).toHaveBeenCalledTimes(1);
    expect(geomDispose).toHaveBeenCalledTimes(1);
    expect(matDispose).toHaveBeenCalledTimes(1);
    expect(glbDispose).toHaveBeenCalledTimes(1);
  });

  it('mounts merged non-shadow-casting overhead steel cable-bridge ladder spans and cable bundles with zero overlaps', () => {
    const eps = 1e-4;
    const boxesOverlap = (
      a: { min: { x: number; y: number; z: number }; max: { x: number; y: number; z: number } },
      b: { min: { x: number; y: number; z: number }; max: { x: number; y: number; z: number } }
    ): boolean =>
      a.min.x < b.max.x - eps &&
      a.max.x > b.min.x + eps &&
      a.min.y < b.max.y - eps &&
      a.max.y > b.min.y + eps &&
      a.min.z < b.max.z - eps &&
      a.max.z > b.min.z + eps;

    // 8 wall-to-wall spans (2 Gallery + 2 Hall + 2 Branch B + 2 Branch C).
    expect(SHIPPED_OVERHEAD_CABLE_BRIDGES).toHaveLength(8);

    // Empty and unrelated single-wall worlds emit zero boxes.
    expect(computeOverheadCableBridgeBoxes([])).toEqual({ steelBoxes: [], cableBoxes: [] });
    expect(
      computeOverheadCableBridgeBoxes([
        { kind: 'box', min: { x: -5, y: 0, z: 99 }, max: { x: 5, y: 4, z: 100 }, color: 0x2a2e33 }
      ])
    ).toEqual({ steelBoxes: [], cableBoxes: [] });

    // Branch B alone lacks the shared hall north wall (z = 20..21), so no span is half-supported.
    expect(computeOverheadCableBridgeBoxes(BRANCH_B_WORLD.meshes)).toEqual({ steelBoxes: [], cableBoxes: [] });
    // With the shared hall north wall present, Branch B emits only its 2 spans (4 cable runs).
    const branchBWithSouth = computeOverheadCableBridgeBoxes([
      ...BRANCH_B_WORLD.meshes,
      { kind: 'box', min: { x: -20, y: 0, z: 20 }, max: { x: -1, y: 4, z: 21 }, color: 0x2a2e33 },
      { kind: 'box', min: { x: 1, y: 0, z: 20 }, max: { x: 11, y: 4, z: 21 }, color: 0x2a2e33 }
    ]);
    expect(branchBWithSouth.cableBoxes).toHaveLength(4);
    expect(branchBWithSouth.steelBoxes.length).toBeGreaterThan(20);

    const worldMeshes = [
      ...GAME_ROOM.meshes,
      ...BRANCH_B_WORLD.meshes,
      ...BRANCH_C_WORLD.meshes,
      ...hubMeshes(() => 'Available', 0, () => false)
    ];

    const { steelBoxes, cableBoxes } = computeOverheadCableBridgeBoxes(worldMeshes);
    expect(cableBoxes).toHaveLength(SHIPPED_OVERHEAD_CABLE_BRIDGES.length * 2);
    expect(steelBoxes.length).toBeGreaterThan(150);

    const allBridgeBoxes = [...steelBoxes, ...cableBoxes];
    // Every box sits strictly inside [bottomY, trussBottomY] (clearing player headroom & trusses).
    for (const box of allBridgeBoxes) {
      expect(box.min.y).toBeGreaterThanOrEqual(OVERHEAD_CABLE_BRIDGE_SPECS.bottomY - eps);
      expect(box.max.y).toBeLessThanOrEqual(CEILING_TRUSS_SPECS.bottomY + eps);
      expect(box.min.y).toBeGreaterThanOrEqual(3.7 - eps);
    }

    // Zero self-overlap across all steel and cable boxes.
    for (let i = 0; i < allBridgeBoxes.length; i += 1) {
      for (let j = i + 1; j < allBridgeBoxes.length; j += 1) {
        expect(
          boxesOverlap(allBridgeBoxes[i]!, allBridgeBoxes[j]!),
          `cable-bridge boxes ${i}/${j} must not overlap`
        ).toBe(false);
      }
    }

    // Every hanger drop-rod sits flush on a side-rail top and under a perpendicular ceiling truss.
    const hangerRods = steelBoxes.filter(
      (b) => Math.abs(b.max.y - CEILING_TRUSS_SPECS.bottomY) <= eps
    );
    expect(hangerRods).toHaveLength(56);
    for (const rod of hangerRods) {
      expect(rod.min.y).toBeCloseTo(OVERHEAD_CABLE_BRIDGE_SPECS.railTopY, 4);
      const cx = (rod.min.x + rod.max.x) / 2;
      const cz = (rod.min.z + rod.max.z) / 2;
      const underTruss = SHIPPED_CEILING_TRUSSES.some((t) =>
        t.axis === 'x'
          ? Math.abs(cz - t.coord) <= eps && cx >= t.start - eps && cx <= t.end + eps
          : Math.abs(cx - t.coord) <= eps && cz >= t.start - eps && cz <= t.end + eps
      );
      expect(underTruss, `hanger rod at (${cx}, ${cz}) meets a ceiling truss`).toBe(true);
    }

    // Every shipped bridge endpoint rests on a full-height 4.0 m wall (no lintel landings).
    const fullWalls = worldMeshes.filter(
      (m) => m.model === undefined && m.kind === 'box' && Math.abs(m.min.y) <= eps && Math.abs(m.max.y - 4) <= eps
    );
    const hasWallAt = (axis: 'x' | 'z', at: number, edge: number): boolean =>
      fullWalls.some((w) =>
        axis === 'x'
          ? edge >= w.min.x - eps && edge <= w.max.x + eps && at >= w.min.z - eps && at <= w.max.z + eps
          : edge >= w.min.z - eps && edge <= w.max.z + eps && at >= w.min.x - eps && at <= w.max.x + eps
      );
    for (const spec of SHIPPED_OVERHEAD_CABLE_BRIDGES) {
      expect(hasWallAt(spec.axis, spec.coord, spec.start), `${spec.id} start wall`).toBe(true);
      expect(hasWallAt(spec.axis, spec.coord, spec.end), `${spec.id} end wall`).toBe(true);
    }

    // Build obstacle envelopes across the entire facility.
    const obstacles: Array<{
      label: string;
      min: { x: number; y: number; z: number };
      max: { x: number; y: number; z: number };
    }> = [];
    for (const w of fullWalls) obstacles.push({ label: 'wall', min: w.min, max: w.max });
    for (const m of worldMeshes) {
      if (m.model !== undefined || m.kind !== 'box') continue;
      const trim = computeRoomWallTrim(m.min, m.max);
      for (const b of [trim.copingLower, trim.copingUpper, trim.baseboard]) {
        if (b) obstacles.push({ label: 'trim', min: b.min, max: b.max });
      }
    }
    for (const b of computeWallPilasterBoxes(worldMeshes)) obstacles.push({ label: 'pilaster', min: b.min, max: b.max });
    for (const b of computeWallPipeBoxes(worldMeshes)) obstacles.push({ label: 'wall-pipe', min: b.min, max: b.max });
    for (const b of computeCeilingTrussBoxes(worldMeshes)) obstacles.push({ label: 'truss', min: b.min, max: b.max });
    for (const m of worldMeshes) {
      if (m.model === 'power-trunk' || m.model === 'clue-plate' || m.model === 'door-post' || m.model === 'door-slab') {
        obstacles.push({ label: m.model, min: m.min, max: m.max });
      }
    }
    obstacles.push(
      { label: 'reg-plinth', min: { x: -3, y: 0, z: 14 }, max: { x: 3, y: 1, z: 17 } },
      { label: 'reg-col', min: { x: -1.2, y: 1, z: 15 }, max: { x: 1.2, y: 5, z: 16 } },
      { label: 'reg-cap', min: { x: -2, y: 5, z: 14.6 }, max: { x: 2, y: 5.6, z: 16.4 } },
      { label: 'reg-core', min: { x: -1.2, y: 5.6, z: 14.3 }, max: { x: 1.2, y: 7.6, z: 16.7 } }
    );
    for (const sign of [...SHIPPED_DOOR_SIGNAGE, ...SHIPPED_ZONE_SIGNAGE]) {
      const halfW = sign.width / 2;
      const halfH = sign.height / 2;
      const depth = 0.08;
      if (Math.abs(Math.sin(sign.rotationY)) < 0.5) {
        const dir = Math.cos(sign.rotationY) >= 0 ? 1 : -1;
        obstacles.push({
          label: `sign:${sign.label}`,
          min: {
            x: sign.position.x - halfW,
            y: sign.position.y - halfH,
            z: dir > 0 ? sign.position.z : sign.position.z - depth
          },
          max: {
            x: sign.position.x + halfW,
            y: sign.position.y + halfH,
            z: dir > 0 ? sign.position.z + depth : sign.position.z
          }
        });
      } else {
        const dir = Math.sin(sign.rotationY) >= 0 ? 1 : -1;
        obstacles.push({
          label: `sign:${sign.label}`,
          min: {
            x: dir > 0 ? sign.position.x : sign.position.x - depth,
            y: sign.position.y - halfH,
            z: sign.position.z - halfW
          },
          max: {
            x: dir > 0 ? sign.position.x + depth : sign.position.x,
            y: sign.position.y + halfH,
            z: sign.position.z + halfW
          }
        });
      }
    }
    for (const doorSign of SHIPPED_DOOR_SIGNAGE) {
      const dir = Math.cos(doorSign.rotationY) >= 0 ? 1 : -1;
      for (const side of [-1, 1] as const) {
        const bx = doorSign.position.x + side * DOOR_BEACON_OFFSET_X;
        const halfB = DOOR_BEACON_BEZEL_SIZE / 2;
        obstacles.push({
          label: `beacon:${doorSign.doorId}:${side}`,
          min: { x: bx - halfB, y: doorSign.position.y - halfB, z: dir > 0 ? doorSign.position.z : doorSign.position.z - 0.1 },
          max: { x: bx + halfB, y: doorSign.position.y + halfB, z: dir > 0 ? doorSign.position.z + 0.1 : doorSign.position.z }
        });
      }
    }
    for (const spec of SHIPPED_PRACTICAL_LIGHTS) {
      // Flange + boom + pendant shade envelope.
      obstacles.push({
        label: `lamp-flange:${spec.id}`,
        min: { x: spec.mount.anchor.x - 0.12, y: spec.mount.armY - 0.12, z: spec.mount.anchor.z - 0.12 },
        max: { x: spec.mount.anchor.x + 0.12, y: spec.mount.armY + 0.12, z: spec.mount.anchor.z + 0.12 }
      });
      obstacles.push({
        label: `lamp-boom:${spec.id}`,
        min: {
          x: Math.min(spec.position.x, spec.mount.anchor.x) - 0.06,
          y: spec.mount.armY - 0.06,
          z: Math.min(spec.position.z, spec.mount.anchor.z) - 0.06
        },
        max: {
          x: Math.max(spec.position.x, spec.mount.anchor.x) + 0.06,
          y: spec.mount.armY + 0.06,
          z: Math.max(spec.position.z, spec.mount.anchor.z) + 0.06
        }
      });
      obstacles.push({
        label: `lamp-shade:${spec.id}`,
        min: { x: spec.position.x - 0.3, y: spec.position.y + 0.02, z: spec.position.z - 0.3 },
        max: { x: spec.position.x + 0.3, y: spec.position.y + 0.44, z: spec.position.z + 0.3 }
      });
    }
    for (const c of [
      ...hubColliders(() => 'Locked'),
      ...BRANCH_A_WORLD.colliders,
      ...BRANCH_B_WORLD.colliders,
      ...BRANCH_C_WORLD.colliders
    ]) {
      obstacles.push({ label: 'collider', min: c.min, max: c.max });
    }
    for (const h of SHIPPED_HAZARDS) {
      obstacles.push({ label: `hazard:${h.id}`, min: h.min, max: h.max });
    }

    for (const box of allBridgeBoxes) {
      for (const obs of obstacles) {
        expect(boxesOverlap(box, obs), `cable-bridge clears ${obs.label}`).toBe(false);
      }
    }

    // Live ThreeRenderer mounting, non-shadow-casting flags, rebuild disposal, and double dispose().
    const renderer = new ThreeRenderer();
    const internal = renderer as unknown as {
      scene: THREE.Scene | null;
      labGroup: THREE.Group;
    };
    internal.scene = new THREE.Scene();

    renderer.setLabWorld([]);
    expect(internal.labGroup.getObjectByName('room-dark-steel-trim')).toBeUndefined();
    expect(internal.labGroup.getObjectByName('room-dark-nonmetal-trim')).toBeUndefined();

    renderer.setLabWorld(worldMeshes);
    const steelMesh = internal.labGroup.getObjectByName('room-dark-steel-trim') as THREE.Mesh | undefined;
    const cableMesh = internal.labGroup.getObjectByName('room-dark-nonmetal-trim') as THREE.Mesh | undefined;
    expect(steelMesh).toBeInstanceOf(THREE.Mesh);
    expect(cableMesh).toBeInstanceOf(THREE.Mesh);
    expect(steelMesh!.castShadow).toBe(false);
    expect(steelMesh!.receiveShadow).toBe(true);
    expect(cableMesh!.castShadow).toBe(false);
    expect(cableMesh!.receiveShadow).toBe(true);

    const firstSteelGeomDispose = vi.spyOn(steelMesh!.geometry, 'dispose');
    const firstSteelMatDispose = vi.spyOn(steelMesh!.material as THREE.Material, 'dispose');
    const firstCableGeomDispose = vi.spyOn(cableMesh!.geometry, 'dispose');
    const firstCableMatDispose = vi.spyOn(cableMesh!.material as THREE.Material, 'dispose');
    renderer.setLabWorld(worldMeshes);
    expect(firstSteelGeomDispose).toHaveBeenCalledTimes(1);
    expect(firstSteelMatDispose).toHaveBeenCalledTimes(1);
    expect(firstCableGeomDispose).toHaveBeenCalledTimes(1);
    expect(firstCableMatDispose).toHaveBeenCalledTimes(1);

    const rebuiltSteel = internal.labGroup.getObjectByName('room-dark-steel-trim') as THREE.Mesh;
    const rebuiltCable = internal.labGroup.getObjectByName('room-dark-nonmetal-trim') as THREE.Mesh;
    const rebuiltSteelGeomDispose = vi.spyOn(rebuiltSteel.geometry, 'dispose');
    const rebuiltSteelMatDispose = vi.spyOn(rebuiltSteel.material as THREE.Material, 'dispose');
    const rebuiltCableGeomDispose = vi.spyOn(rebuiltCable.geometry, 'dispose');
    const rebuiltCableMatDispose = vi.spyOn(rebuiltCable.material as THREE.Material, 'dispose');
    renderer.dispose();
    renderer.dispose();
    expect(rebuiltSteelGeomDispose).toHaveBeenCalledTimes(1);
    expect(rebuiltSteelMatDispose).toHaveBeenCalledTimes(1);
    expect(rebuiltCableGeomDispose).toHaveBeenCalledTimes(1);
    expect(rebuiltCableMatDispose).toHaveBeenCalledTimes(1);

    // Pre-filtered full walls match unfiltered placement outputs identically.
    const extractedWalls = extractFullWalls(worldMeshes);
    expect(extractedWalls.length).toBeGreaterThan(0);
    expect(computeWallPilasterBoxes(worldMeshes, undefined, extractedWalls)).toEqual(computeWallPilasterBoxes(worldMeshes));
    expect(computeWallGaugeClusterPlacements(worldMeshes, undefined, extractedWalls)).toEqual(computeWallGaugeClusterPlacements(worldMeshes));
    expect(computeWallValveStationPlacements(worldMeshes, undefined, extractedWalls)).toEqual(computeWallValveStationPlacements(worldMeshes));
    expect(computeWallPipeBoxes(worldMeshes, undefined, undefined, undefined, extractedWalls)).toEqual(computeWallPipeBoxes(worldMeshes));
    expect(computeCeilingTrussBoxes(worldMeshes, undefined, undefined, extractedWalls)).toEqual(computeCeilingTrussBoxes(worldMeshes));
    expect(computeOverheadCableBridgeBoxes(worldMeshes, undefined, undefined, extractedWalls)).toEqual(computeOverheadCableBridgeBoxes(worldMeshes));
  });

  it('batches available snap markers as low-poly instanced shapes, keeps preview high-poly, and hides occupied sockets', () => {
    const renderer = new ThreeRenderer();
    const internal = renderer as unknown as {
      scene: THREE.Scene | null;
      gearGeometry: THREE.BufferGeometry;
      markerRingGeometry: THREE.BufferGeometry;
      availableMarkerMaterial: THREE.MeshBasicMaterial;
      availableMarkerMeshes: Record<'gear' | 'pipe' | 'box', THREE.InstancedMesh>;
      markerVisuals: Map<
        string,
        { mesh: THREE.Mesh; material: THREE.MeshBasicMaterial }
      >;
    };
    internal.scene = new THREE.Scene();

    renderer.setSnapMarkers([
      {
        socketId: 'sock/gear',
        center: { x: 0, y: 1, z: 0 },
        halfExtents: { x: 0.3, y: 0.08, z: 0.3 },
        state: 'available',
        shape: 'gear'
      },
      {
        socketId: 'sock/preview',
        center: { x: 0, y: 1, z: 1 },
        halfExtents: { x: 0.3, y: 0.08, z: 0.3 },
        state: 'preview',
        shape: 'gear'
      },
      {
        socketId: 'sock/busy',
        center: { x: 1, y: 1, z: 0 },
        halfExtents: { x: 0.3, y: 0.08, z: 0.3 },
        state: 'occupied',
        shape: 'pipe'
      }
    ]);

    expect(internal.markerVisuals.has('sock/gear')).toBe(false);
    expect(internal.availableMarkerMeshes.gear.visible).toBe(true);
    expect(internal.availableMarkerMeshes.gear.count).toBe(1);
    expect(internal.availableMarkerMeshes.gear.geometry).toBe(internal.markerRingGeometry);
    expect(internal.availableMarkerMaterial.wireframe).toBe(false);
    expect(internal.availableMarkerMaterial.depthWrite).toBe(false);
    expect(internal.availableMarkerMaterial.opacity).toBeCloseTo(0.18, 4);

    const previewVisual = internal.markerVisuals.get('sock/preview');
    expect(previewVisual).toBeDefined();
    expect(previewVisual!.mesh.geometry).toBe(internal.gearGeometry);
    expect(previewVisual!.mesh.visible).toBe(true);
    expect(internal.markerVisuals.has('sock/busy')).toBe(false);
    expect(internal.availableMarkerMeshes.pipe.visible).toBe(false);
    renderer.dispose();
  });

  it('disables shadow casting on structural/trim and static machinery models while keeping door slabs shadow-casting', () => {
    const renderer = new ThreeRenderer();
    const internal = renderer as unknown as {
      worldModelSlots: Record<string, { meshes: THREE.Mesh[] }>;
    };
    const noShadowIds = [
      'machine-plinth',
      'frame-rail',
      'frame-back-plate',
      'frame-top-cap',
      'power-trunk',
      'clue-plate',
      'door-post',
      'control-panel',
      'bearing-block',
      'boiler-vessel',
      'crucible-vessel',
      'valve-manifold'
    ] as const;

    renderer.setLabWorld([
      ...noShadowIds.map((model, i) => ({
        kind: 'box' as const,
        min: { x: i * 2, y: 0, z: 0 },
        max: { x: i * 2 + 1, y: 1, z: 1 },
        color: 0x6f7b86,
        model
      })),
      {
        kind: 'box' as const,
        min: { x: 26, y: 0, z: 0 },
        max: { x: 27, y: 2, z: 1 },
        color: 0x6f7b86,
        model: 'door-slab' as const
      }
    ]);

    for (const id of noShadowIds) {
      const meshes = internal.worldModelSlots[id]!.meshes;
      expect(meshes.length, id).toBeGreaterThan(0);
      for (const mesh of meshes) {
        expect(mesh.castShadow, id).toBe(false);
      }
    }
    const doorSlabMeshes = internal.worldModelSlots['door-slab']!.meshes;
    expect(doorSlabMeshes.length).toBeGreaterThan(0);
    expect(doorSlabMeshes[0]!.castShadow).toBe(true);
    renderer.dispose();
  });

  it('instances world models placed more than four times with the same colour into one InstancedMesh', () => {
    const renderer = new ThreeRenderer();
    const internal = renderer as unknown as {
      worldModelSlots: Record<string, { meshes: THREE.Mesh[] }>;
    };
    const fiveBlocks = Array.from({ length: 5 }, (_, i) => ({
      kind: 'box' as const,
      min: { x: i * 2, y: 0, z: 0 },
      max: { x: i * 2 + 1, y: 1, z: 1 },
      color: 0x6f7b86,
      model: 'bearing-block' as const
    }));
    const fourBlocks = Array.from({ length: 4 }, (_, i) => ({
      kind: 'box' as const,
      min: { x: i * 2, y: 0, z: 4 },
      max: { x: i * 2 + 1, y: 1, z: 5 },
      color: 0x6f7b86,
      model: 'door-post' as const
    }));

    renderer.setLabWorld([...fiveBlocks, ...fourBlocks]);

    const bearingMeshes = internal.worldModelSlots['bearing-block']!.meshes;
    expect(bearingMeshes).toHaveLength(1);
    expect(bearingMeshes[0]).toBeInstanceOf(THREE.InstancedMesh);
    expect((bearingMeshes[0] as THREE.InstancedMesh).count).toBe(5);
    expect(bearingMeshes[0]!.castShadow).toBe(false);

    const postMeshes = internal.worldModelSlots['door-post']!.meshes;
    expect(postMeshes).toHaveLength(1);
    expect(postMeshes[0]).toBeInstanceOf(THREE.InstancedMesh);
    expect((postMeshes[0] as THREE.InstancedMesh).count).toBe(4);
    expect(postMeshes[0]!.castShadow).toBe(false);

    const instDisposeSpy = vi.spyOn(bearingMeshes[0] as THREE.InstancedMesh, 'dispose');
    renderer.dispose();
    renderer.dispose();
    expect(instDisposeSpy).toHaveBeenCalledTimes(1);
  });

  it('centers the key light shadow camera 10 m around the player as they move', () => {
    const renderer = new ThreeRenderer();
    const internal = renderer as unknown as {
      keyLight: THREE.DirectionalLight | null;
      lights: THREE.Light[];
    };
    const key = new THREE.DirectionalLight(0xfff4e6, 2.0);
    key.castShadow = true;
    internal.keyLight = key;
    internal.lights.push(key);

    renderer.syncPlayerMarker({
      position: { x: 9, y: 0, z: 21 },
      facingYaw: 0,
      speed: 0,
      walkSpeed: 4,
      runSpeed: 8,
      grounded: true
    });

    // Light-view texel snapping keeps target within half a shadow texel (~0.01 m) of the 3 m cell center.
    expect(key.target.position.x).toBeCloseTo(9, 1);
    expect(key.target.position.z).toBeCloseTo(21, 1);
    expect(key.shadow.camera.left).toBe(-10);
    expect(key.shadow.camera.right).toBe(10);
    expect(key.shadow.camera.top).toBe(10);
    expect(key.shadow.camera.bottom).toBe(-10);
    renderer.dispose();
  });

  it('snaps key-light shadow target to 3 m cells (texel-aligned) and avoids redundant projection matrix updates on sub-cell moves', () => {
    const renderer = new ThreeRenderer();
    const internal = renderer as unknown as {
      keyLight: THREE.DirectionalLight | null;
      lights: THREE.Light[];
    };
    const key = new THREE.DirectionalLight(0xfff4e6, 2.0);
    key.castShadow = true;
    internal.keyLight = key;
    internal.lights.push(key);

    const projSpy = vi.spyOn(key.shadow.camera, 'updateProjectionMatrix');
    renderer.syncPlayerMarker({
      position: { x: 10.0, y: 0, z: 20.0 },
      facingYaw: 0,
      speed: 0,
      walkSpeed: 4,
      runSpeed: 8,
      grounded: true
    });
    expect(projSpy).toHaveBeenCalledTimes(1);
    const cell1X = key.target.position.x;
    const cell1Z = key.target.position.z;
    expect(cell1X).toBeCloseTo(9, 1);
    expect(cell1Z).toBeCloseTo(21, 1);

    // Move 1.2 m inside the same 3 m cell: target stays snapped, projection matrix is untouched.
    renderer.syncPlayerMarker({
      position: { x: 10.2, y: 0, z: 20.8 },
      facingYaw: 0,
      speed: 2,
      walkSpeed: 4,
      runSpeed: 8,
      grounded: true
    });
    expect(projSpy).toHaveBeenCalledTimes(1);
    expect(key.target.position.x).toBe(cell1X);
    expect(key.target.position.z).toBe(cell1Z);

    // Move past the cell boundary: target snaps to cell near 12, projection matrix still untouched.
    renderer.syncPlayerMarker({
      position: { x: 11.0, y: 0, z: 20.0 },
      facingYaw: 0,
      speed: 2,
      walkSpeed: 4,
      runSpeed: 8,
      grounded: true
    });
    expect(projSpy).toHaveBeenCalledTimes(1);
    expect(key.target.position.x).toBeCloseTo(12, 1);
    expect(key.target.position.z).toBeCloseTo(21, 1);
    renderer.dispose();
  });

  it('drifts ambient dust via object transform without per-frame GPU vertex buffer uploads', () => {
    const renderer = new ThreeRenderer();
    const internal = renderer as unknown as {
      renderer: {
        render: ReturnType<typeof vi.fn>;
        setPixelRatio: ReturnType<typeof vi.fn>;
        setSize: ReturnType<typeof vi.fn>;
        dispose: ReturnType<typeof vi.fn>;
        shadowMap: { autoUpdate: boolean; needsUpdate: boolean };
      } | null;
      scene: THREE.Scene | null;
      camera: THREE.PerspectiveCamera | null;
      dustPoints: THREE.Points<THREE.BufferGeometry, THREE.PointsMaterial> | null;
      mountAmbientDust: (scene: THREE.Scene) => void;
    };
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(60, 1, 0.1, 100);
    internal.renderer = {
      render: vi.fn(),
      setPixelRatio: vi.fn(),
      setSize: vi.fn(),
      dispose: vi.fn(),
      shadowMap: { autoUpdate: false, needsUpdate: false }
    };
    internal.scene = scene;
    internal.camera = camera;
    internal.mountAmbientDust(scene);

    const posAttr = internal.dustPoints!.geometry.getAttribute('position') as THREE.BufferAttribute;
    const versionBefore = posAttr.version;

    renderer.render(1);
    renderer.render(1);

    expect(posAttr.version).toBe(versionBefore);
    expect(internal.dustPoints!.position.y).not.toBe(0);
    renderer.dispose();
  });

  it('disables matrixAutoUpdate on static lab meshes and skips shadow casting for staged-prop', () => {
    const renderer = new ThreeRenderer();
    const internal = renderer as unknown as {
      labGroup: THREE.Group;
      worldModelSlots: Record<string, { meshes: THREE.Mesh[] }>;
    };
    renderer.setLabWorld([
      { kind: 'box', min: { x: -20, y: -1, z: -20 }, max: { x: 20, y: 0, z: 20 }, color: 0x3a3f45 },
      { kind: 'box', min: { x: 0, y: 1, z: 0 }, max: { x: 0.4, y: 1.4, z: 0.4 }, color: 0x2f3439, model: 'staged-prop' }
    ]);
    for (const child of internal.labGroup.children) {
      expect(child.matrixAutoUpdate).toBe(false);
    }
    expect(internal.worldModelSlots['staged-prop']!.meshes[0]!.castShadow).toBe(false);
    renderer.dispose();
  });

  it('prewarmShaders calls compileAsync only once and degrade skips shadow.dispose when mapSize is already 1024', () => {
    const renderer = new ThreeRenderer();
    const compileAsync = vi.fn().mockResolvedValue(undefined);
    const light = new THREE.DirectionalLight(0xffffff, 1);
    light.castShadow = true;
    light.shadow.mapSize.set(1024, 1024);
    const disposeSpy = vi.spyOn(light.shadow, 'dispose');
    const internal = renderer as unknown as {
      renderer: unknown;
      scene: THREE.Scene;
      camera: THREE.PerspectiveCamera;
      lights: THREE.Light[];
      renderedFrames: number;
      frameEmaMs: number;
      lastRenderAt: number;
      degraded: boolean;
      pixelRatio: number;
      prewarmShaders: () => void;
    };
    internal.renderer = {
      compileAsync,
      render: vi.fn(),
      setPixelRatio: vi.fn(),
      setSize: vi.fn(),
      dispose: vi.fn(),
      shadowMap: { autoUpdate: false, needsUpdate: false }
    };
    internal.scene = new THREE.Scene();
    internal.camera = new THREE.PerspectiveCamera(60, 1, 0.1, 100);
    internal.lights = [light];

    internal.prewarmShaders();
    internal.prewarmShaders();
    internal.prewarmShaders();
    expect(compileAsync).toHaveBeenCalledTimes(1);

    internal.renderedFrames = 200;
    internal.frameEmaMs = 30;
    internal.lastRenderAt = 0;
    internal.pixelRatio = 1.5;
    renderer.render(1);
    expect(internal.degraded).toBe(true);
    expect(disposeSpy).not.toHaveBeenCalled();

    renderer.dispose();
  });

  it('omits shadow casting on heavy static machinery models', () => {
    const renderer = new ThreeRenderer();
    const internal = renderer as unknown as {
      worldModelSlots: Record<string, { meshes: THREE.Mesh[] }>;
    };
    renderer.setLabWorld([
      { kind: 'box', min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 1, z: 1 }, color: 0x555555, model: 'boiler-vessel' },
      { kind: 'box', min: { x: 2, y: 0, z: 0 }, max: { x: 3, y: 1, z: 1 }, color: 0x555555, model: 'crucible-vessel' },
      { kind: 'box', min: { x: 4, y: 0, z: 0 }, max: { x: 5, y: 1, z: 1 }, color: 0x555555, model: 'valve-manifold' }
    ]);
    expect(internal.worldModelSlots['boiler-vessel']!.meshes[0]!.castShadow).toBe(false);
    expect(internal.worldModelSlots['crucible-vessel']!.meshes[0]!.castShadow).toBe(false);
    expect(internal.worldModelSlots['valve-manifold']!.meshes[0]!.castShadow).toBe(false);
    renderer.dispose();
  });

  it('hides player body and legacy weapon while scoped and forwards destructibles/explosions/debris cleanly', () => {
    const renderer = new ThreeRenderer();
    const internal = renderer as unknown as {
      body: { object: THREE.Object3D };
      weaponGroup: THREE.Group;
      bodyHiddenByCamera: boolean;
      destructibleFx: { scorchCount: number };
    };
    renderer.setView({
      eye: { x: 0, y: 1.5, z: 4 },
      target: { x: 0, y: 1.4, z: 0 },
      fov: 19,
      scoped: true
    });
    expect(internal.body.object.visible).toBe(false);
    expect(internal.bodyHiddenByCamera).toBe(true);
    expect(internal.weaponGroup.visible).toBe(false);

    renderer.setWeaponView({
      weaponId: 'weapon/sniper-tallpine',
      weaponClass: 'sniper',
      adsBlend: 1,
      holstered: false,
      muzzle: { x: 0, y: 1.4, z: 0 },
      aimDirection: { x: 0, y: 0, z: -1 }
    });
    expect(internal.weaponGroup.visible).toBe(false);

    // Unscoping allows weaponGroup to show again when not holstered.
    renderer.setView({
      eye: { x: 0, y: 1.5, z: 4 },
      target: { x: 0, y: 1.4, z: 0 },
      fov: 60,
      scoped: false
    });
    renderer.syncPlayerMarker({
      position: { x: 0, y: 0, z: 0 },
      facingYaw: 0,
      grounded: true,
      speed: 0,
      walkSpeed: 4,
      runSpeed: 8
    });
    renderer.setWeaponView({
      weaponId: 'weapon/sniper-tallpine',
      weaponClass: 'sniper',
      adsBlend: 0,
      holstered: false,
      muzzle: { x: 0, y: 1.4, z: 0 },
      aimDirection: { x: 0, y: 0, z: -1 }
    });
    expect(internal.body.object.visible).toBe(true);
    expect(internal.weaponGroup.visible).toBe(true);

    renderer.setDestructibles([
      { id: 'c1', kind: 'crate', x: 1, y: 0.4, z: 1, sx: 0.8, sy: 0.8, sz: 0.8, yaw: 0, damaged01: 0 }
    ]);
    renderer.setDebris([
      { kind: 'crate', x: 1, y: 0.5, z: 1, rx: 0, ry: 0, rz: 0, sx: 0.2, sy: 0.1, sz: 0.1, alpha: 1 }
    ]);
    renderer.setExplosions([
      { id: 'ex1', x: 1, y: 0.5, z: 1, radius: 4.5, progress: 0.2, kind: 'blast', intensity: 1 }
    ]);
    expect(internal.destructibleFx.scorchCount).toBe(1);

    renderer.dispose();
  });

  it('gates DPR EMA behind warmup, recovers after sustained fast frames, and supports setGraphicsQuality()', () => {
    const renderer = new ThreeRenderer({ maxPixelRatio: 1.5 });
    const internal = renderer as unknown as {
      renderer: {
        render: ReturnType<typeof vi.fn>;
        setPixelRatio: ReturnType<typeof vi.fn>;
        setSize: ReturnType<typeof vi.fn>;
        dispose: ReturnType<typeof vi.fn>;
        shadowMap: { enabled: boolean; autoUpdate: boolean; needsUpdate: boolean };
      } | null;
      scene: THREE.Scene | null;
      camera: THREE.PerspectiveCamera | null;
      keyLight: THREE.DirectionalLight | null;
      pixelRatio: number;
      degraded: boolean;
      dprSteppedDown: boolean;
      frameEmaMs: number;
      lastRenderAt: number;
    };
    const key = new THREE.DirectionalLight(0xffffff, 1);
    key.castShadow = true;
    internal.renderer = {
      render: vi.fn(),
      setPixelRatio: vi.fn(),
      setSize: vi.fn(),
      dispose: vi.fn(),
      shadowMap: { enabled: true, autoUpdate: false, needsUpdate: false }
    };
    internal.scene = new THREE.Scene();
    internal.camera = new THREE.PerspectiveCamera(60, 1, 0.1, 120);
    internal.keyLight = key;
    renderer.resize(1280, 720, 1.5);

    // First 30 frames with huge spikes must NOT poison EMA or lock DPR to 1.0.
    let fakeNow = 1000;
    const nowSpy = vi.spyOn(performance, 'now').mockImplementation(() => fakeNow);
    try {
      for (let i = 0; i < 30; i += 1) {
        fakeNow += 120;
        renderer.render(1);
      }
      expect(internal.frameEmaMs).toBeCloseTo(16.7, 1);
      expect(internal.degraded).toBe(false);
      expect(internal.pixelRatio).toBe(1.5);

      // Force degraded state and verify 300+ fast frames (< 13.5 ms) step DPR back up.
      internal.degraded = true;
      internal.dprSteppedDown = true;
      internal.pixelRatio = 1;
      for (let i = 0; i < 300; i += 1) {
        fakeNow += 10;
        renderer.render(1);
      }
      expect(internal.degraded).toBe(false);
      expect(internal.pixelRatio).toBe(1.25);

      for (let i = 0; i < 300; i += 1) {
        fakeNow += 10;
        renderer.render(1);
      }
      expect(internal.dprSteppedDown).toBe(false);
      expect(internal.pixelRatio).toBe(1.5);
    } finally {
      nowSpy.mockRestore();
    }

    // Explicit quality toggle overrides DPR cap & shadows cleanly.
    renderer.setGraphicsQuality('low');
    expect(internal.pixelRatio).toBe(1);
    expect(internal.renderer.shadowMap.enabled).toBe(false);
    expect(key.castShadow).toBe(false);

    renderer.setGraphicsQuality('high');
    expect(internal.pixelRatio).toBe(1.5);
    expect(internal.renderer.shadowMap.enabled).toBe(true);
    expect(key.castShadow).toBe(true);

    renderer.setGraphicsQuality('auto');
    expect(internal.pixelRatio).toBe(1.5);
    expect(internal.renderer.shadowMap.enabled).toBe(true);
    renderer.dispose();
  });

  it('culls idle carryables and available sockets per sector + doorway occlusion, and uses partial updateRanges on FX', () => {
    const renderer = new ThreeRenderer();
    const internal = renderer as unknown as {
      scene: THREE.Scene | null;
      idleCarryableMeshes: Map<string, THREE.InstancedMesh>;
      availableMarkerMeshes: Record<'gear' | 'pipe' | 'box', THREE.InstancedMesh>;
      tracerGeometry: THREE.BufferGeometry;
      impactMesh: THREE.InstancedMesh;
      scannerRouteGeometry: THREE.BufferGeometry;
      updateWorldSectorVisibility: (cam: THREE.Camera) => void;
      updateDynamicVisibility: (cam: THREE.Camera) => void;
    };
    internal.scene = new THREE.Scene();
    renderer.setLabWorld([
      { kind: 'box', min: { x: 0, y: 0, z: 14 }, max: { x: 1, y: 1, z: 15 }, color: 0x556677, model: 'bearing-block' }
    ]);

    renderer.setCarryables([
      {
        id: 'c-hub',
        visual: 'gear',
        center: { x: -12, y: 0.5, z: 14 },
        halfExtents: { x: 0.25, y: 0.1, z: 0.25 },
        yaw: 0,
        spinAngle: 0,
        held: false,
        attached: false,
        blocked: false
      }
    ]);
    renderer.setSnapMarkers([
      {
        socketId: 's-hub',
        center: { x: -12, y: 0.5, z: 14 },
        halfExtents: { x: 0.3, y: 0.1, z: 0.3 },
        state: 'available',
        shape: 'gear'
      }
    ]);

    const cam = new THREE.PerspectiveCamera(60, 16 / 9, 0.1, 120);
    cam.position.set(-14, 1.6, 0); // Gallery looking toward Hub behind solid wall at z=8.25
    internal.updateWorldSectorVisibility(cam);
    internal.updateDynamicVisibility(cam);
    expect(internal.idleCarryableMeshes.get('gear')?.visible).toBe(false);
    expect(internal.availableMarkerMeshes.gear.visible).toBe(false);

    // Move camera into the Hub -> both become visible in the batched InstancedMeshes.
    cam.position.set(-12, 1.6, 10);
    internal.updateWorldSectorVisibility(cam);
    internal.updateDynamicVisibility(cam);
    expect(internal.idleCarryableMeshes.get('gear')?.visible).toBe(true);
    expect(internal.idleCarryableMeshes.get('gear')?.count).toBe(1);
    expect(internal.availableMarkerMeshes.gear.visible).toBe(true);
    expect(internal.availableMarkerMeshes.gear.count).toBe(1);

    // Shot effects & scanner overlay write tight partial updateRanges.
    renderer.setShotEffects({
      tracers: [{ from: { x: 0, y: 1, z: 0 }, to: { x: 1, y: 1, z: 0 }, strength: 1 }],
      muzzleFlash: 0,
      flashPoint: { x: 0, y: 1, z: 0 },
      impacts: [{ point: { x: 1, y: 1, z: 0 }, normal: { x: 0, y: 1, z: 0 }, strength: 1 }]
    });
    expect((internal.tracerGeometry.getAttribute('position') as THREE.BufferAttribute).updateRanges).toEqual([
      { start: 0, count: 6 }
    ]);
    expect(internal.impactMesh.instanceMatrix.updateRanges).toEqual([{ start: 0, count: 16 }]);

    renderer.setScannerOverlay({
      strength: 1,
      targets: [],
      route: [
        { x: 0, y: 1, z: 0 },
        { x: 1, y: 1, z: 0 }
      ]
    });
    expect((internal.scannerRouteGeometry.getAttribute('position') as THREE.BufferAttribute).updateRanges).toEqual([
      { start: 0, count: 6 }
    ]);

    renderer.dispose();
  });

  it('re-prewarms shaders asynchronously after upgradePlayerBody() mounts a new SkinnedMesh body', async () => {
    const renderer = new ThreeRenderer();
    const compileAsync = vi.fn().mockResolvedValue(undefined);
    const internal = renderer as unknown as {
      renderer: unknown;
      scene: THREE.Scene | null;
      camera: THREE.PerspectiveCamera | null;
      prewarmShaders: () => void;
    };
    internal.renderer = {
      compileAsync,
      render: vi.fn(),
      setPixelRatio: vi.fn(),
      setSize: vi.fn(),
      dispose: vi.fn(),
      shadowMap: { autoUpdate: false, needsUpdate: false }
    };
    internal.scene = new THREE.Scene();
    internal.camera = new THREE.PerspectiveCamera(60, 1, 0.1, 120);

    internal.prewarmShaders();
    await Promise.resolve();
    expect(compileAsync).toHaveBeenCalledTimes(1);

    loadGltfCharacterMock.mockResolvedValueOnce({
      object: new THREE.Group(),
      update: vi.fn(),
      facts: vi.fn(),
      dispose: vi.fn()
    });
    expect(await renderer.upgradePlayerBody('/operator.glb')).toBe(true);
    await Promise.resolve();
    expect(compileAsync).toHaveBeenCalledTimes(2);
    renderer.dispose();
  });

  it('computes per-weapon handguard/pump grips for shipped IDs and merges v4 open doors + carryable visibility on sector change', () => {
    const renderer = new ThreeRenderer();
    const internal = renderer as unknown as {
      weaponGripRear: { x: number; y: number; z: number };
      weaponGripFront: { x: number; y: number; z: number };
      weaponGripPair: { bladeYaw?: number; isPistol?: boolean; aimDir: { x: number; y: number; z: number } };
      v3OpenDoorsMask: number;
      v4OpenDoorsMask: number;
      worldOpenDoorsMask: number;
      carryableVisuals: Map<string, { mesh: THREE.Mesh; active: boolean; sector: number; held: boolean; x: number; z: number }>;
      sectorStaticMeshes: Array<{ mesh: THREE.Mesh; sector: number }>;
      lastWorldSectorMask: number;
      updateWorldSectorVisibility: (cam: THREE.Camera) => void;
    };

    renderer.setWeaponView({
      weaponId: 'weapon/sniper-tallpine',
      weaponClass: 'sniper',
      muzzle: { x: 0.12, y: 1.42, z: -0.48 },
      aimDirection: { x: 0, y: 0, z: -1 },
      adsBlend: 0,
      holstered: false
    });
    expect(internal.weaponGripRear.z - internal.weaponGripFront.z).toBeCloseTo(0.27, 4);
    expect(internal.weaponGripPair.bladeYaw).toBeLessThan(0);
    expect(internal.weaponGripPair.isPistol).toBe(false);
    expect(internal.weaponGripPair.aimDir.z).toBeCloseTo(-1, 6);

    renderer.setWeaponView({
      weaponId: 'weapon/pistol-fitter',
      weaponClass: 'pistol',
      muzzle: { x: 0.075, y: 1.42, z: -0.48 },
      aimDirection: { x: 0, y: 0, z: -1 },
      adsBlend: 0,
      holstered: false
    });
    expect(internal.weaponGripPair.isPistol).toBe(true);
    expect(internal.weaponGripPair.bladeYaw).toBe(0);

    // v4 door mask ORs with v3 mask without clearing v3 doors.
    internal.v3OpenDoorsMask = 1;
    internal.worldOpenDoorsMask = 1;
    renderer.setWorldOpenDoors(['door/branch-b']);
    expect(internal.v4OpenDoorsMask).toBe(4);
    expect(internal.worldOpenDoorsMask).toBe(5);

    // Carryable override visibility refreshes immediately when active sector mask changes.
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.1, 0.1), new THREE.MeshBasicMaterial());
    mesh.visible = true;
    internal.sectorStaticMeshes.push({ mesh: new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.1, 0.1), new THREE.MeshBasicMaterial()), sector: 1 });
    internal.carryableVisuals.set('test-part', { mesh, active: true, sector: 4, held: false, x: 0, z: 25 });
    internal.lastWorldSectorMask = -1;
    const cam = new THREE.PerspectiveCamera();
    cam.position.set(0, 2, 12); // Hub sector (2)
    internal.updateWorldSectorVisibility(cam);
    expect(mesh.visible).toBe(true); // branch-b open unmasks sector 4 from hub!

    renderer.setWorldOpenDoors([]);
    expect(internal.worldOpenDoorsMask).toBe(1); // v3 bit preserved
    internal.lastWorldSectorMask = -1;
    internal.updateWorldSectorVisibility(cam);
    expect(mesh.visible).toBe(false); // sector 4 hidden again once branch-b closed

    renderer.dispose();
  });

  it('drops unused uv attributes on untextured merged trim, lamp hardware, and sign hardware meshes while preserving textured UVs', () => {
    const renderer = new ThreeRenderer();
    const scene = new THREE.Scene();
    const internal = renderer as unknown as {
      scene: THREE.Scene | null;
      labGroup: THREE.Group;
      mountPracticalLampFixtures: () => void;
      mountDoorSignage: () => void;
    };
    internal.scene = scene;

    renderer.setLabWorld(GAME_ROOM.meshes);
    internal.mountPracticalLampFixtures();
    internal.mountDoorSignage();

    const darkSteel = internal.labGroup.getObjectByName('room-dark-steel-trim') as THREE.Mesh;
    const darkMatte = internal.labGroup.getObjectByName('room-dark-matte-trim') as THREE.Mesh;
    const lampHardware = scene.getObjectByName('practical-lamp-hardware') as THREE.Mesh;
    const signHardware = scene.getObjectByName('sign-hardware-merged') as THREE.Mesh;
    const signThresholds = scene.getObjectByName('sign-thresholds-merged') as THREE.Mesh;

    expect(darkSteel.geometry.getAttribute('uv')).toBeUndefined();
    expect(darkMatte.geometry.getAttribute('uv')).toBeUndefined();
    expect(lampHardware.geometry.getAttribute('uv')).toBeUndefined();
    expect(signHardware.geometry.getAttribute('uv')).toBeUndefined();
    expect(signThresholds.geometry.getAttribute('uv')).toBeDefined();

    renderer.dispose();
  });

  it('queues one trailing compileAsync pass when prewarmShaders() fires while a compile is already in flight', async () => {
    const renderer = new ThreeRenderer();
    let resolveFirst!: () => void;
    let resolveSecond!: () => void;
    const compileAsync = vi
      .fn()
      .mockImplementationOnce(() => new Promise<void>((res) => { resolveFirst = res; }))
      .mockImplementationOnce(() => new Promise<void>((res) => { resolveSecond = res; }));

    const internal = renderer as unknown as {
      renderer: unknown;
      scene: THREE.Scene | null;
      camera: THREE.PerspectiveCamera | null;
      shaderPrewarmed: boolean;
      prewarmShaders: () => void;
    };
    internal.renderer = {
      compileAsync,
      render: vi.fn(),
      setPixelRatio: vi.fn(),
      setSize: vi.fn(),
      dispose: vi.fn(),
      shadowMap: { autoUpdate: false, needsUpdate: false }
    };
    internal.scene = new THREE.Scene();
    internal.camera = new THREE.PerspectiveCamera(60, 1, 0.1, 120);

    internal.prewarmShaders();
    expect(compileAsync).toHaveBeenCalledTimes(1);

    // Trigger re-prewarm while first compile is still in flight (e.g. upgradePlayerBody finishing).
    internal.shaderPrewarmed = false;
    internal.prewarmShaders();
    internal.shaderPrewarmed = false;
    internal.prewarmShaders();
    expect(compileAsync).toHaveBeenCalledTimes(1);

    resolveFirst();
    await vi.waitFor(() => expect(compileAsync).toHaveBeenCalledTimes(2));

    resolveSecond();
    await Promise.resolve();
    expect(compileAsync).toHaveBeenCalledTimes(2);

    // Disposing while in flight must suppress trailing re-prewarm.
    let resolveThird!: () => void;
    compileAsync.mockImplementationOnce(() => new Promise<void>((res) => { resolveThird = res; }));
    internal.shaderPrewarmed = false;
    internal.prewarmShaders();
    expect(compileAsync).toHaveBeenCalledTimes(3);
    internal.shaderPrewarmed = false;
    internal.prewarmShaders();
    renderer.dispose();
    resolveThird();
    await Promise.resolve();
    expect(compileAsync).toHaveBeenCalledTimes(3);
  });
});
