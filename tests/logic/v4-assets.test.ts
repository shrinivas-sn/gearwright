import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';

import {
  createDefaultLoadout,
  type LoadoutState,
  type WeaponSlot
} from '../../src/game-state/loadout.ts';
import type { MultiPartProp } from '../../src/adapters/gltf-props.ts';
import { KinematicPhysics } from '../../src/adapters/kinematic-physics.ts';
import { LOADOUT, WEAPON_DEFINITIONS } from '../../src/data/weapons.ts';
import { WeaponSystem } from '../../src/gameplay/weapon-system.ts';
import {
  applyCameraThreat,
  applyDoorProgress,
  applyObjectiveStatus,
  createCharacterGearSyncState,
  DOOR_LEAF_SLIDE_SPAN,
  resolveVisualMuzzle,
  shouldRouteWeaponKeyToLegacy,
  shouldSuppressHandWeapon,
  syncCharacterGear,
  syncLegacyWeaponToV4Slot,
  V4_ASSET_URLS,
  V4_WEAPON_MUZZLE_Z,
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

    // Emissive material clone isolates per-instance tinting and reports cloned materials for disposal.
    const clonedOut: THREE.Material[] = [];
    const inst1 = cache.spawnInstance('keycard_panel', {
      cloneEmissiveNodes: ['status_led'],
      clonedMaterialsOut: clonedOut
    })!;
    const inst2 = cache.spawnInstance('keycard_panel', {
      cloneEmissiveNodes: ['status_led'],
      clonedMaterialsOut: clonedOut
    })!;
    expect(clonedOut).toHaveLength(2);
    applyObjectiveStatus(inst1, 'done');
    const led1Mat = (inst1.getObjectByName('status_led') as THREE.Mesh).material as THREE.MeshStandardMaterial;
    const led2Mat = (inst2.getObjectByName('status_led') as THREE.Mesh).material as THREE.MeshStandardMaterial;
    expect(clonedOut[0]).toBe(led1Mat);
    expect(clonedOut[1]).toBe(led2Mat);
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

  it('shouldRouteWeaponKeyToLegacy preserves Digit1-Digit3 legacy fallback only when closed and slot empty or absent from LOADOUT', () => {
    const defaultLoadout = createDefaultLoadout('weapon/pistol-fitter', 15, 30);
    expect(shouldRouteWeaponKeyToLegacy('Digit1', false, defaultLoadout, LOADOUT)).toBe(true);
    expect(shouldRouteWeaponKeyToLegacy('Digit2', false, defaultLoadout, LOADOUT)).toBe(true);
    expect(shouldRouteWeaponKeyToLegacy('Digit3', false, defaultLoadout, LOADOUT)).toBe(true);
    expect(shouldRouteWeaponKeyToLegacy('Digit4', false, defaultLoadout, LOADOUT)).toBe(false);
    expect(shouldRouteWeaponKeyToLegacy('Digit1', true, defaultLoadout, LOADOUT)).toBe(false);
    expect(shouldRouteWeaponKeyToLegacy('Digit3', true, defaultLoadout, LOADOUT)).toBe(false);

    const withAr: LoadoutState = {
      ...defaultLoadout,
      activeSlot: 'primary1',
      slots: {
        ...defaultLoadout.slots,
        primary1: { defId: 'weapon/ar-vanguard', mag: 30 }
      }
    };
    expect(shouldRouteWeaponKeyToLegacy('Digit1', false, withAr, LOADOUT)).toBe(false);
    expect(shouldRouteWeaponKeyToLegacy('Digit2', false, withAr, LOADOUT)).toBe(true);
    expect(shouldRouteWeaponKeyToLegacy('Digit3', false, withAr, LOADOUT)).toBe(true);
  });

  it('syncLegacyWeaponToV4Slot avoids same-slot holster toggle and holsters on non-LOADOUT/null slots', () => {
    const physics = new KinematicPhysics();
    const weapons = new WeaponSystem(physics, WEAPON_DEFINITIONS, [...LOADOUT], {}, { canHolster: true });
    const loadout: LoadoutState = {
      ...createDefaultLoadout('weapon/pistol-fitter', 15, 30),
      activeSlot: 'primary1',
      slots: {
        primary1: { defId: 'weapon/ar-vanguard', mag: 30 },
        primary2: { defId: 'weapon/dmr-longline', mag: 10 },
        sidearm: { defId: 'weapon/pistol-fitter', mag: 15 }
      }
    };

    // Draw primary1 (Vanguard AR) from initial holstered state.
    expect(weapons.holstered).toBe(true);
    syncLegacyWeaponToV4Slot(weapons, 'primary1', loadout, LOADOUT);
    expect(weapons.holstered).toBe(false);
    expect(weapons.snapshot().weaponId).toBe('weapon/ar-vanguard');
    expect(weapons.snapshot().name).toBe('Vanguard AR');

    // Re-selecting primary1 MUST NOT toggle-holster WeaponSystem.
    syncLegacyWeaponToV4Slot(weapons, 'primary1', loadout, LOADOUT);
    expect(weapons.holstered).toBe(false);
    expect(weapons.snapshot().weaponId).toBe('weapon/ar-vanguard');

    // Switching to primary2 (Longline DMR) updates HUD name and active slot index.
    syncLegacyWeaponToV4Slot(weapons, 'primary2', loadout, LOADOUT);
    expect(weapons.holstered).toBe(false);
    expect(weapons.activeSlotIndex).toBe(2);
    expect(weapons.snapshot().name).toBe('Longline DMR');

    // Selecting sidearm (Fitter P9, absent from LOADOUT) holsters legacy WeaponSystem so HUD
    // never shows stale Longline DMR while v4 holds Fitter P9.
    syncLegacyWeaponToV4Slot(weapons, 'sidearm', loadout, LOADOUT);
    expect(weapons.holstered).toBe(true);

    // Selecting null while already holstered is a no-op (stays holstered).
    syncLegacyWeaponToV4Slot(weapons, null, loadout, LOADOUT);
    expect(weapons.holstered).toBe(true);
  });

  it('syncCharacterGear activeWeaponDefIdOverride keeps hand_r matched to Digit1/Digit3 HUD weapon without duplicating holstered slots', async () => {
    const loader = vi.fn(async (url: string) => {
      if (url.includes('weapon_ar_vanguard')) return makeProp('weapon_ar_vanguard');
      if (url.includes('weapon_dmr_longline')) return makeProp('weapon_dmr_longline');
      if (url.includes('weapon_pistol_fitter')) return makeProp('weapon_pistol_fitter');
      return null;
    });
    const cache = new V4AssetCache(loader);
    await Promise.all([
      cache.load('weapon_ar_vanguard'),
      cache.load('weapon_dmr_longline'),
      cache.load('weapon_pistol_fitter')
    ]);

    const { target, calls, mounted } = makeFakeGearTarget();
    const syncState = createCharacterGearSyncState();
    const defaultLoadout = createDefaultLoadout('weapon/pistol-fitter', 15, 30);

    // Digit1 on default loadout: legacy WeaponSystem draws Vanguard AR while v4 sidearm stays Fitter P9.
    // hand_r MUST display Vanguard AR (not Fitter P9), and Fitter P9 moves to the hip holster.
    expect(syncCharacterGear(target, defaultLoadout, cache, syncState, 'weapon/ar-vanguard')).toBe(true);
    expect(mounted.active?.name).toBe('weapon_ar_vanguard');
    expect(mounted.holster.sidearm?.name).toBe('weapon_pistol_fitter');
    expect(mounted.holster.primary1).toBeNull();

    // Unchanged override frame skips reparenting.
    const prevCalls = { ...calls, holster: { ...calls.holster } };
    expect(syncCharacterGear(target, defaultLoadout, cache, syncState, 'weapon/ar-vanguard')).toBe(false);
    expect(calls).toEqual(prevCalls);

    // Digit3 on default loadout: legacy WeaponSystem draws Longline DMR while v4 sidearm stays Fitter P9.
    expect(syncCharacterGear(target, defaultLoadout, cache, syncState, 'weapon/dmr-longline')).toBe(true);
    expect(mounted.active?.name).toBe('weapon_dmr_longline');
    expect(mounted.holster.sidearm?.name).toBe('weapon_pistol_fitter');

    // If a non-active v4 slot already holds Longline DMR, that sling is cleared to avoid duplicates.
    const withSlungDmr: LoadoutState = {
      ...defaultLoadout,
      activeSlot: 'sidearm',
      slots: {
        primary1: { defId: 'weapon/dmr-longline', mag: 10 },
        primary2: null,
        sidearm: { defId: 'weapon/pistol-fitter', mag: 15 }
      }
    };
    expect(syncCharacterGear(target, withSlungDmr, cache, syncState, 'weapon/dmr-longline')).toBe(true);
    expect(mounted.active?.name).toBe('weapon_dmr_longline');
    expect(mounted.holster.primary1).toBeNull();
    expect(mounted.holster.sidearm?.name).toBe('weapon_pistol_fitter');

    // Clearing override (holstered / carrying) restores v4 activeSlot (Fitter P9) to hand_r.
    expect(syncCharacterGear(target, defaultLoadout, cache, syncState, null)).toBe(true);
    expect(mounted.active?.name).toBe('weapon_pistol_fitter');
    expect(mounted.holster.sidearm).toBeNull();

    // Unknown override weapon id clears hand_r rather than showing a mismatched weapon.
    expect(syncCharacterGear(target, defaultLoadout, cache, syncState, 'weapon/unknown')).toBe(true);
    expect(mounted.active).toBeNull();
    expect(mounted.holster.sidearm?.name).toBe('weapon_pistol_fitter');

    cache.dispose();
  });

  it('syncCharacterGear suppressHandWeapon clears hand_r while carrying and holsters all owned v4 weapons', async () => {
    const loader = vi.fn(async (url: string) => {
      if (url.includes('weapon_ar_vanguard')) return makeProp('weapon_ar_vanguard');
      if (url.includes('weapon_pistol_fitter')) return makeProp('weapon_pistol_fitter');
      return null;
    });
    const cache = new V4AssetCache(loader);
    await Promise.all([cache.load('weapon_ar_vanguard'), cache.load('weapon_pistol_fitter')]);

    const { target, calls, mounted } = makeFakeGearTarget();
    const syncState = createCharacterGearSyncState();
    const defaultLoadout = createDefaultLoadout('weapon/pistol-fitter', 15, 30);

    // Start with default sidearm (Fitter P9) mounted in hand_r.
    expect(syncCharacterGear(target, defaultLoadout, cache, syncState, null, false)).toBe(true);
    expect(mounted.active?.name).toBe('weapon_pistol_fitter');
    expect(mounted.holster.sidearm).toBeNull();

    // Carrying (manipulation.isHolding === true): hand_r MUST be empty (never Fitter P9
    // clipping the carried gear-a), and sidearm holsters cleanly on the hip.
    expect(syncCharacterGear(target, defaultLoadout, cache, syncState, null, true)).toBe(true);
    expect(mounted.active).toBeNull();
    expect(mounted.holster.sidearm?.name).toBe('weapon_pistol_fitter');

    // Unchanged frame while carrying does zero reparenting.
    const prevCalls = { ...calls, holster: { ...calls.holster } };
    expect(syncCharacterGear(target, defaultLoadout, cache, syncState, null, true)).toBe(false);
    expect(calls).toEqual(prevCalls);

    // Also works when v4 owns a primary weapon + sidearm: both stay slung/holstered.
    const armedLoadout: LoadoutState = {
      ...defaultLoadout,
      activeSlot: 'primary1',
      slots: {
        primary1: { defId: 'weapon/ar-vanguard', mag: 30 },
        primary2: null,
        sidearm: { defId: 'weapon/pistol-fitter', mag: 15 }
      }
    };
    expect(syncCharacterGear(target, armedLoadout, cache, syncState, 'weapon/ar-vanguard', true)).toBe(true);
    expect(mounted.active).toBeNull();
    expect(mounted.holster.primary1?.name).toBe('weapon_ar_vanguard');
    expect(mounted.holster.sidearm?.name).toBe('weapon_pistol_fitter');

    // Releasing carry restores hand_r cleanly and clears its holster slot.
    expect(syncCharacterGear(target, defaultLoadout, cache, syncState, null, false)).toBe(true);
    expect(mounted.active?.name).toBe('weapon_pistol_fitter');
    expect(mounted.holster.sidearm).toBeNull();

    cache.dispose();
  });

  it('exposes measured per-weapon GLB muzzle Z offsets and resolves visual muzzle origins accurately', () => {
    expect(V4_WEAPON_MUZZLE_Z['weapon/pistol-fitter']).toBeCloseTo(0.171, 3);
    expect(V4_WEAPON_MUZZLE_Z['weapon/smg-rumble']).toBeCloseTo(0.349, 3);
    expect(V4_WEAPON_MUZZLE_Z['weapon/ar-vanguard']).toBeCloseTo(0.585, 3);
    expect(V4_WEAPON_MUZZLE_Z['weapon/shotgun-yardboss']).toBeCloseTo(0.640, 3);
    expect(V4_WEAPON_MUZZLE_Z['weapon/dmr-longline']).toBeCloseTo(0.766, 3);
    expect(V4_WEAPON_MUZZLE_Z['weapon/sniper-tallpine']).toBeCloseTo(0.916, 3);

    const out = { x: 0, y: 0, z: 0 };
    const origin = { x: 0, y: 1.4, z: -0.48 };
    const dir = { x: 0, y: 0, z: -1 };

    // Pistol tip (0.171) is 0.129 m behind the 0.30 m rear-grip->sim-muzzle offset.
    resolveVisualMuzzle(origin, dir, 'weapon/pistol-fitter', out);
    expect(out.z).toBeCloseTo(-0.48 + (0.30 - 0.171), 4);

    // Sniper tip (0.916) is 0.616 m ahead of the sim muzzle.
    resolveVisualMuzzle(origin, dir, 'weapon/sniper-tallpine', out);
    expect(out.z).toBeCloseTo(-0.48 - (0.916 - 0.30), 4);

    // Unknown weapon id copies origin unchanged.
    resolveVisualMuzzle(origin, dir, 'weapon/unknown', out);
    expect(out).toEqual(origin);
  });

  it('shouldSuppressHandWeapon clears hand_r on carry or explicit KeyX holster without breaking non-LOADOUT sidearm', () => {
    const defaultLoadout = createDefaultLoadout('weapon/pistol-fitter', 15, 30);
    // Carrying always suppresses hand_r.
    expect(shouldSuppressHandWeapon(true, false, false, defaultLoadout, LOADOUT)).toBe(true);
    // Active legacy weapon never suppresses.
    expect(shouldSuppressHandWeapon(false, false, false, defaultLoadout, LOADOUT)).toBe(false);
    // Explicit holster (KeyX / double-tap Digit1) suppresses even default Fitter P9 sidearm.
    expect(shouldSuppressHandWeapon(false, true, true, defaultLoadout, LOADOUT)).toBe(true);
    // Non-explicit legacy holster with non-LOADOUT v4 sidearm preserves sidearm in hand_r.
    expect(shouldSuppressHandWeapon(false, true, false, defaultLoadout, LOADOUT)).toBe(false);
    // Non-explicit legacy holster when v4 active slot is in LOADOUT (e.g. AR) suppresses hand_r.
    const withAr: LoadoutState = {
      ...defaultLoadout,
      activeSlot: 'primary1',
      slots: { ...defaultLoadout.slots, primary1: { defId: 'weapon/ar-vanguard', mag: 30 } }
    };
    expect(shouldSuppressHandWeapon(false, true, false, withAr, LOADOUT)).toBe(true);
    // Null active slot while legacy holstered suppresses hand_r.
    const emptyActive: LoadoutState = { ...defaultLoadout, activeSlot: null };
    expect(shouldSuppressHandWeapon(false, true, false, emptyActive, LOADOUT)).toBe(true);
  });

  it('tunes weapon GLB materials once at load so optic lenses become dark anti-reflective glass', async () => {
    const lensMat = new THREE.MeshStandardMaterial({ color: 0x00ffff, roughness: 0.5, metalness: 0.1 });
    const lens = new THREE.Mesh(new THREE.BoxGeometry(0.03, 0.03, 0.01), lensMat);
    lens.name = 'optic_lens';
    const cache = new V4AssetCache(async () => makeProp('weapon_ar_vanguard', lens));
    await cache.load('weapon_ar_vanguard');
    expect(lensMat.color.getHex()).toBe(0x0d1b24);
    expect(lensMat.metalness).toBeGreaterThanOrEqual(0.9);
    expect(lensMat.roughness).toBeLessThanOrEqual(0.1);
    expect(lensMat.envMapIntensity).toBeGreaterThan(1.2);
    cache.dispose();
  });
});
