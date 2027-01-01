import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';

const clonedMaterialDisposes: ReturnType<typeof vi.fn>[] = [];
const protoMaterialDisposes: ReturnType<typeof vi.fn>[] = [];

vi.mock('../../src/adapters/gltf-props.ts', async () => {
  const actual = await vi.importActual<typeof import('../../src/adapters/gltf-props.ts')>(
    '../../src/adapters/gltf-props.ts'
  );
  return {
    ...actual,
    loadMultiPartProp: vi.fn(async (url: string) => {
      const root = new THREE.Group();
      root.name = url;
      const bodyGeo = new THREE.BoxGeometry(0.2, 0.2, 0.2);
      const bodyMat = new THREE.MeshStandardMaterial({ color: 0x444444 });
      const protoSpy = vi.spyOn(bodyMat, 'dispose');
      protoMaterialDisposes.push(protoSpy);
      const body = new THREE.Mesh(bodyGeo, bodyMat);
      body.name = 'body';
      root.add(body);

      const ledNodeName = url.includes('security_door_frame')
        ? 'status_light'
        : url.includes('security_camera')
          ? 'camera_led'
          : url.includes('wall_turret')
            ? 'turret_optic'
            : url.includes('laser_emitter')
              ? 'laser_lens'
              : url.includes('fuse_cell')
                ? 'fuse_amber_glow'
                : 'status_led';

      const ledGeo = new THREE.BoxGeometry(0.05, 0.05, 0.05);
      const ledMat = new THREE.MeshStandardMaterial({
        color: 0x111111,
        emissive: new THREE.Color(0xff0000)
      });
      const led = new THREE.Mesh(ledGeo, ledMat);
      led.name = ledNodeName;

      if (url.includes('security_camera')) {
        const head = new THREE.Group();
        head.name = 'camera_head';
        head.add(led);
        root.add(head);
      } else if (url.includes('wall_turret')) {
        const head = new THREE.Group();
        head.name = 'turret_head';
        head.add(led);
        root.add(head);
      } else {
        root.add(led);
      }

      const nodes = new Map<string, THREE.Object3D>();
      root.traverse((n) => {
        if (n.name) nodes.set(n.name, n);
      });
      return { root, nodes, meshes: [body, led], size: new THREE.Vector3(0.2, 0.2, 0.2) };
    })
  };
});

import { KinematicPhysics } from '../../src/adapters/kinematic-physics.ts';
import { V4Runtime } from '../../src/v4-runtime.ts';

describe('V4Runtime — disposal, drawer dirty-gating & per-frame hygiene', () => {
  it('disposes every cloned emissive material spawned for doors, objectives, and threats', async () => {
    clonedMaterialDisposes.length = 0;
    protoMaterialDisposes.length = 0;

    const host = document.createElement('div');
    const rt = new V4Runtime({
      container: host,
      physics: new KinematicPhysics(),
      getGearMountTarget: () => null
    });

    // Sector streaming (v5.5.0): visit each sector so its GLBs load and mount.
    for (const pos of [
      { x: -4.5, z: 12 },
      { x: -6.0, z: 0.0 },
      { x: 0.0, z: 25.0 },
      { x: 22.0, z: 30.0 }
    ]) {
      rt.step(1 / 30, { x: pos.x, y: 0.02, z: pos.z }, 0, 'stand');
      await new Promise((r) => setTimeout(r, 20));
      rt.step(1 / 30, { x: pos.x, y: 0.02, z: pos.z }, 0, 'stand');
    }

    // Collect every material attached to emissive nodes across worldGroup that is distinct
    // from prototype materials (i.e. cloned by spawnInstance).
    const protoMats = new Set<THREE.Material>();
    for (const key of [
      'security_door_frame',
      'wall_breaker_panel',
      'terminal_console',
      'keycard_panel',
      'supply_crate',
      'security_camera',
      'wall_turret',
      'laser_emitter',
      'fuse_cell'
    ] as const) {
      const proto = rt.cache.peek(key);
      if (proto === null) continue;
      for (const m of proto.meshes) {
        if (m.material instanceof THREE.Material) protoMats.add(m.material);
      }
    }

    const clonedMats = new Set<THREE.Material>();
    rt.worldGroup.traverse((node) => {
      if (!(node instanceof THREE.Mesh)) return;
      if (node.material instanceof THREE.Material && !protoMats.has(node.material)) {
        // Ignore shared runtime materials (ringMat, beamMat, placeholderMat, coneMat).
        if (
          node.material instanceof THREE.MeshStandardMaterial &&
          node.material.color.getHex() === 0x111111
        ) {
          clonedMats.add(node.material);
        }
      }
    });

    // 6 doors + 4 objectives with GLB + 6 threats = 16 cloned emissive MeshStandardMaterials.
    expect(clonedMats.size).toBeGreaterThanOrEqual(15);
    for (const mat of clonedMats) {
      clonedMaterialDisposes.push(vi.spyOn(mat, 'dispose'));
    }

    rt.dispose();

    for (const spy of clonedMaterialDisposes) {
      expect(spy).toHaveBeenCalledTimes(1);
    }
  });

  it('gates drawer DOM sync on dirty version / toggle / movement instead of every 30 Hz tick', () => {
    const host = document.createElement('div');
    const rt = new V4Runtime({
      container: host,
      physics: new KinematicPhysics(),
      getGearMountTarget: () => null
    });

    const drawer = (rt as unknown as { drawer: { update: (...args: unknown[]) => void } }).drawer;
    const updateSpy = vi.spyOn(drawer, 'update');

    // Opening drawer triggers one immediate sync.
    expect(rt.handleKey('Tab')).toBe(true);
    expect(updateSpy).toHaveBeenCalledTimes(1);

    // Stepping 10 idle frames at the same position with unchanged controller version does zero redraws.
    for (let i = 0; i < 10; i += 1) {
      rt.step(1 / 30, { x: -4.5, y: 0.02, z: 12 }, 0, 'stand');
    }
    expect(updateSpy).toHaveBeenCalledTimes(1);

    // Changing loadout (version bump) triggers exactly one redraw.
    rt.controller.equipSlot(null);
    rt.step(1 / 30, { x: -4.5, y: 0.02, z: 12 }, 0, 'stand');
    expect(updateSpy).toHaveBeenCalledTimes(2);

    // Moving > 0.15 m triggers a nearby-pickup refresh.
    rt.step(1 / 30, { x: -4.1, y: 0.02, z: 12 }, 0, 'stand');
    expect(updateSpy).toHaveBeenCalledTimes(3);

    rt.dispose();
  });

  it('defers off-sector GLB fetches at boot and streams them once the sector is visited', async () => {
    const host = document.createElement('div');
    const rt = new V4Runtime({
      container: host,
      physics: new KinematicPhysics(),
      getGearMountTarget: () => null
    });
    await new Promise((r) => setTimeout(r, 20));
    rt.step(1 / 30, { x: -4.5, y: 0.02, z: 12 }, 0, 'stand');
    expect(rt.cache.isSettled('wall_turret')).toBe(false);
    expect(rt.cache.isSettled('security_camera')).toBe(false);

    rt.step(1 / 30, { x: 22, y: 0.02, z: 30 }, 0, 'stand');
    await new Promise((r) => setTimeout(r, 20));
    rt.step(1 / 30, { x: 22, y: 0.02, z: 30 }, 0, 'stand');
    expect(rt.cache.isSettled('wall_turret')).toBe(true);
    expect(rt.cache.isSettled('security_camera')).toBe(false);

    rt.step(1 / 30, { x: -6, y: 0.02, z: 0 }, 0, 'stand');
    await new Promise((r) => setTimeout(r, 20));
    expect(rt.cache.isSettled('security_camera')).toBe(true);
    rt.dispose();
  });

  it('copies cameraEye into private scratch so external mutations cannot corrupt sector state', () => {
    const host = document.createElement('div');
    const rt = new V4Runtime({
      container: host,
      physics: new KinematicPhysics(),
      getGearMountTarget: () => null
    });

    const callerEye = { x: -4.5, y: 1.8, z: 12.0 };
    rt.present(1, callerEye);
    // Mutate caller's object into crucible sector.
    callerEye.x = 20;
    callerEye.z = 30;

    // Triggering setExternalOpenDoors re-runs updateVisibleSectors using internal scratch copy (still hub).
    rt.setExternalOpenDoors([]);
    const internalEye = (rt as unknown as { lastCameraEyeScratch: { x: number; y: number; z: number } })
      .lastCameraEyeScratch;
    expect(internalEye).toEqual({ x: -4.5, y: 1.8, z: 12.0 });

    rt.dispose();
  });
});
