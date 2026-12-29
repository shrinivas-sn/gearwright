import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';

import {
  createDefaultLoadout,
  type LoadoutState,
  type WeaponSlot
} from '../../src/game-state/loadout.ts';
import type { MultiPartProp } from '../../src/adapters/gltf-props.ts';
import {
  applyCameraThreat,
  applyDoorProgress,
  applyObjectiveStatus,
  createCharacterGearSyncState,
  DOOR_LEAF_SLIDE_SPAN,
  syncCharacterGear,
  V4_ASSET_URLS,
  V4AssetCache,
  type GearMountTarget
} from '../../src/adapters/v4-assets.ts';

function makeProp(name: string, extraChild?: THREE.Object3D): MultiPartProp {
  const root = new THREE.Group();
  root.name = name;
  const mesh = new THREE.Mesh(
    new THREE.BoxGeometry(0.1, 0.1, 0.1),
    new THREE.MeshStandardMaterial({ color: 0x555555 })
  );
  mesh.name = `${name}_mesh`;
  root.add(mesh);
  if (extraChild !== undefined) root.add(extraChild);
  const nodes = new Map<string, THREE.Object3D>();
  root.traverse((n) => {
    if (n.name) nodes.set(n.name, n);
  });
  return { root, nodes, meshes: [mesh], size: new THREE.Vector3(0.1, 0.1, 0.1) };
}

function makeFakeGearTarget() {
  const calls = {
    backpack: 0,
    active: 0,
    holster: { primary1: 0, primary2: 0, sidearm: 0 }
  };
  const mounted: {
    backpack: THREE.Object3D | null;
    active: THREE.Object3D | null;
    holster: Record<WeaponSlot, THREE.Object3D | null>;
  } = {
    backpack: null,
    active: null,
    holster: { primary1: null, primary2: null, sidearm: null }
  };
  const target: GearMountTarget = {
    setBackpackObject(obj) {
      calls.backpack += 1;
      mounted.backpack = obj;
      return true;
    },
    setHolsteredWeapon(slot, obj) {
      calls.holster[slot] += 1;
      mounted.holster[slot] = obj;
      return true;
    },
    setActiveWeaponObject(obj) {
      calls.active += 1;
      mounted.active = obj;
      return true;
    }
  };
  return { target, calls, mounted };
}

describe('v4-assets cache, gear sync & world visual helpers', () => {
  it('registers all 22 expected v4.0.0 GLB URLs', () => {
    expect(Object.keys(V4_ASSET_URLS)).toHaveLength(22);
    for (const url of Object.values(V4_ASSET_URLS)) {
      expect(url.endsWith('.glb')).toBe(true);
    }
  });

  it('V4AssetCache loads once, caches failures, isolates emissive clones, and disposes cleanly', async () => {
    const loader = vi.fn(async (url: string) => {
      if (url.includes('missing')) return null;
      const led = new THREE.Mesh(
        new THREE.BoxGeometry(0.05, 0.05, 0.05),
        new THREE.MeshStandardMaterial({ color: 0x111111, emissive: new THREE.Color(0xff0000) })
      );
      led.name = 'status_led';
      return makeProp('panel', led);
    });

    const cache = new V4AssetCache(loader);
    // Concurrent calls share one fetch.
    const [a, b] = await Promise.all([cache.load('keycard_panel'), cache.load('keycard_panel')]);
    expect(a).not.toBeNull();
    expect(b).toBe(a);
    expect(loader).toHaveBeenCalledTimes(1);

    // Emissive material clone isolates per-instance tinting.
    const inst1 = cache.spawnInstance('keycard_panel', { cloneEmissiveNodes: ['status_led'] })!;
    const inst2 = cache.spawnInstance('keycard_panel', { cloneEmissiveNodes: ['status_led'] })!;
    applyObjectiveStatus(inst1, 'done');
    const led1Mat = (inst1.getObjectByName('status_led') as THREE.Mesh).material as THREE.MeshStandardMaterial;
    const led2Mat = (inst2.getObjectByName('status_led') as THREE.Mesh).material as THREE.MeshStandardMaterial;
    expect(led1Mat.emissive.getHex()).toBe(0x22ee77);
    expect(led2Mat.emissive.getHex()).toBe(0xff0000);

    // Dispose cleans prototype GPU buffers once.
    const geoSpy = vi.spyOn(a!.meshes[0]!.geometry, 'dispose');
    cache.dispose();
    expect(geoSpy).toHaveBeenCalledTimes(1);
    expect(cache.peek('keycard_panel')).toBeNull();
  });

  it('syncCharacterGear diffs state, moves active slot from holster to hand, and skips unchanged frames', async () => {
    const loader = vi.fn(async (url: string) => {
      if (url.includes('backpack_lv2')) return makeProp('backpack_lv2');
      if (url.includes('weapon_ar_vanguard')) return makeProp('weapon_ar_vanguard');
      if (url.includes('weapon_pistol_fitter')) return makeProp('weapon_pistol_fitter');
      return null;
    });
    const cache = new V4AssetCache(loader);
    await Promise.all([
      cache.load('backpack_lv2'),
      cache.load('weapon_ar_vanguard'),
      cache.load('weapon_pistol_fitter')
    ]);

    const { target, calls, mounted } = makeFakeGearTarget();
    const syncState = createCharacterGearSyncState();
    const loadout: LoadoutState = {
      ...createDefaultLoadout('weapon/pistol-fitter', 15, 30),
      backpackTier: 2,
      activeSlot: 'primary1',
      slots: {
        primary1: { defId: 'weapon/ar-vanguard', mag: 30 },
        primary2: null,
        sidearm: { defId: 'weapon/pistol-fitter', mag: 15 }
      }
    };

    expect(syncCharacterGear(target, loadout, cache, syncState)).toBe(true);
    expect(mounted.backpack?.name).toBe('backpack_lv2');
    expect(mounted.active?.name).toBe('weapon_ar_vanguard');
    expect(mounted.holster.primary1).toBeNull();
    expect(mounted.holster.sidearm?.name).toBe('weapon_pistol_fitter');

    // Unchanged frame does zero reparenting or cloning.
    const prevCalls = { ...calls, holster: { ...calls.holster } };
    expect(syncCharacterGear(target, loadout, cache, syncState)).toBe(false);
    expect(calls).toEqual(prevCalls);

    // Switching active slot to sidearm moves pistol to hand and slings AR back onto primary1.
    const switched: LoadoutState = { ...loadout, activeSlot: 'sidearm' };
    expect(syncCharacterGear(target, switched, cache, syncState)).toBe(true);
    expect(mounted.active?.name).toBe('weapon_pistol_fitter');
    expect(mounted.holster.primary1?.name).toBe('weapon_ar_vanguard');
    expect(mounted.holster.sidearm).toBeNull();

    cache.dispose();
  });

  it('applyDoorProgress slides leaves symmetrically and clamps [0, 1]', () => {
    const left = new THREE.Object3D();
    const right = new THREE.Object3D();

    applyDoorProgress(left, right, 0.5);
    expect(left.position.x).toBeCloseTo(-DOOR_LEAF_SLIDE_SPAN * 0.5, 5);
    expect(right.position.x).toBeCloseTo(DOOR_LEAF_SLIDE_SPAN * 0.5, 5);

    applyDoorProgress(left, right, 2.0);
    expect(left.position.x).toBeCloseTo(-DOOR_LEAF_SLIDE_SPAN, 5);
    expect(right.position.x).toBeCloseTo(DOOR_LEAF_SLIDE_SPAN, 5);

    applyDoorProgress(left, right, -1.0);
    expect(left.position.x).toBeCloseTo(0, 5);
    expect(right.position.x).toBeCloseTo(0, 5);
  });

  it('applyCameraThreat rotates swivel head and updates camera_led color/off states', () => {
    const cam = new THREE.Group();
    const head = new THREE.Group();
    head.name = 'camera_head';
    const led = new THREE.Mesh(
      new THREE.BoxGeometry(0.05, 0.05, 0.05),
      new THREE.MeshStandardMaterial({ emissive: new THREE.Color(0x000000) })
    );
    led.name = 'camera_led';
    head.add(led);
    cam.add(head);

    const mat = led.material as THREE.MeshStandardMaterial;

    applyCameraThreat(cam, 0.4, 0.1, false);
    expect(head.rotation.y).toBeCloseTo(0.4, 5);
    expect(mat.emissive.getHex()).toBe(0x22ee77);

    applyCameraThreat(cam, 0.5, 0.5, false);
    expect(mat.emissive.getHex()).toBe(0xffaa18);

    applyCameraThreat(cam, 0.6, 0.9, false);
    expect(mat.emissive.getHex()).toBe(0xff3322);

    applyCameraThreat(cam, 0.7, 1.0, true);
    expect(mat.emissive.getHex()).toBe(0x000000);
    expect(mat.emissiveIntensity).toBe(0);

    led.geometry.dispose();
    mat.dispose();
  });

  it('applyCameraThreat supports wall_turret.glb turret_head + turret_optic nodes', () => {
    const turret = new THREE.Group();
    const head = new THREE.Group();
    head.name = 'turret_head';
    const optic = new THREE.Mesh(
      new THREE.BoxGeometry(0.05, 0.05, 0.05),
      new THREE.MeshStandardMaterial({ emissive: new THREE.Color(0x000000) })
    );
    optic.name = 'turret_optic';
    head.add(optic);
    turret.add(head);

    const mat = optic.material as THREE.MeshStandardMaterial;
    applyCameraThreat(turret, -0.35, 0.85, false);
    expect(head.rotation.y).toBeCloseTo(-0.35, 5);
    expect(mat.emissive.getHex()).toBe(0xff3322);

    applyCameraThreat(turret, -0.35, 0, true);
    expect(mat.emissive.getHex()).toBe(0x000000);
    expect(mat.emissiveIntensity).toBe(0);

    optic.geometry.dispose();
    mat.dispose();
  });
});
