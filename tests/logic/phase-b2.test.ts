import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';

import { KinematicPhysics } from '../../src/adapters/kinematic-physics.ts';
import { ThreeRenderer } from '../../src/adapters/three-renderer.ts';
import { createApp } from '../../src/app.ts';
import { vec3 } from '../../src/core/vec3.ts';
import { WEAPON_DEFINITIONS } from '../../src/data/weapons.ts';
import { WeaponSystem, type WeaponStepInput } from '../../src/gameplay/weapon-system.ts';
import { EMPTY_RENDER_STATS, type RenderPort } from '../../src/ports/render-port.ts';

function minimalStep(over: Partial<WeaponStepInput> = {}): WeaponStepInput {
  return {
    firePressed: false,
    fireHeld: false,
    ads: false,
    reload: false,
    fireModeNext: false,
    switchNext: false,
    slot: null,
    crouched: false,
    grounded: true,
    speed: 0,
    walkSpeed: 4,
    muzzle: vec3(0, 1.2, 0),
    aimDirection: vec3(0, 0, -1),
    hitVolumes: [],
    ...over
  };
}

describe('ThreeRenderer.restoreContextResources (r186)', () => {
  it('clears InstancedMesh update ranges, flags buffers/textures/shadows for re-upload, and handles null scene', () => {
    const renderer = new ThreeRenderer();
    // Safe no-op before init
    expect(() => renderer.restoreContextResources()).not.toThrow();

    const scene = new THREE.Scene();
    const geom = new THREE.BoxGeometry(1, 1, 1);
    const tex = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
    tex.needsUpdate = false;
    const mat = new THREE.MeshStandardMaterial({ map: tex });
    const inst = new THREE.InstancedMesh(geom, mat, 4);
    inst.setColorAt(0, new THREE.Color(0xff0000));
    inst.instanceMatrix.addUpdateRange(0, 16);
    inst.instanceColor!.addUpdateRange(0, 3);
    const matVerBefore = inst.instanceMatrix.version;
    const colVerBefore = inst.instanceColor!.version;
    const texVerBefore = tex.version;

    scene.add(inst);
    const fakeRenderer = { shadowMap: { needsUpdate: false } };
    const r = renderer as unknown as {
      scene: THREE.Scene | null;
      renderer: { shadowMap: { needsUpdate: boolean } } | null;
    };
    r.scene = scene;
    r.renderer = fakeRenderer;

    renderer.restoreContextResources();

    expect(inst.instanceMatrix.updateRanges).toHaveLength(0);
    expect(inst.instanceColor!.updateRanges).toHaveLength(0);
    expect(inst.instanceMatrix.version).toBeGreaterThan(matVerBefore);
    expect(inst.instanceColor!.version).toBeGreaterThan(colVerBefore);
    expect(tex.version).toBeGreaterThan(texVerBefore);
    expect(fakeRenderer.shadowMap.needsUpdate).toBe(true);

    geom.dispose();
    mat.dispose();
    tex.dispose();
  });
});

describe('createApp.handleContextRestored', () => {
  it('invokes resource restore callback before recovering lifecycle to running', () => {
    const port: RenderPort = {
      kind: 'fake',
      init: () => true,
      resize: () => {},
      render: () => {},
      setView: () => {},
      setLabWorld: () => {},
      syncPlayerMarker: () => {},
      setFocusMarker: () => {},
      setDebugRay: () => {},
      setCarryables: () => {},
      setSnapMarkers: () => {},
      setFeedbackPulse: () => {},
      setScannerOverlay: () => {},
      stats: () => EMPTY_RENDER_STATS,
      dispose: () => {}
    };
    const app = createApp({
      canvas: {} as HTMLCanvasElement,
      renderPort: port,
      initialViewport: { width: 1280, height: 720, pixelRatio: 1 },
      clock: () => 0
    });
    expect(app.start()).toBe(true);
    app.handleContextLost();
    expect(app.lifecycle.state).toBe('error');

    const statesAtRestore: string[] = [];
    const onRestore = vi.fn(() => statesAtRestore.push(app.lifecycle.state));
    app.handleContextRestored(onRestore);

    expect(onRestore).toHaveBeenCalledTimes(1);
    expect(statesAtRestore).toEqual(['error']);
    expect(app.lifecycle.state).toBe('running');
  });
});

describe('WeaponSystem — Phase B2 prone stability, bulletId & castRayDynamic', () => {
  it('applies tighter spread/recoil while prone and pairs shot.bulletId with impact.bulletId', () => {
    const phys = new KinematicPhysics();
    phys.setStaticColliders([
      { min: vec3(-20, -1, -20), max: vec3(20, 0, 20) },
      { min: vec3(-5, 0, -12), max: vec3(5, 4, -11.5) }
    ]);

    const standSys = new WeaponSystem(phys, WEAPON_DEFINITIONS, ['weapon/ar-vanguard']);
    const proneSys = new WeaponSystem(phys, WEAPON_DEFINITIONS, ['weapon/ar-vanguard']);

    const standShot = standSys.step(1 / 30, minimalStep({ firePressed: true, fireHeld: true }));
    const proneShot = proneSys.step(1 / 30, minimalStep({ firePressed: true, fireHeld: true, prone: true }));

    expect(proneShot.shots[0]!.spread).toBeLessThan(standShot.shots[0]!.spread);
    expect(proneShot.recoilKick.pitch).toBeCloseTo(standShot.recoilKick.pitch * 0.55, 6);
    expect(proneShot.shots[0]!.bulletId).toBe(1);
    expect(proneSys.liveBullets).toBe(1);

    // Step forward until bullet strikes the wall at z = -11.5 (165 m/s -> 5.5 m/step).
    let impactId: number | undefined;
    for (let i = 0; i < 10; i += 1) {
      const r = proneSys.step(1 / 30, minimalStep({ prone: true }));
      if (r.impacts.length > 0) impactId = r.impacts[0]!.bulletId;
    }
    expect(impactId).toBe(1);
    expect(proneSys.liveBullets).toBe(0);
  });

  it('hits dynamic oriented carryable boxes via castRayDynamic and resets liveBullets cleanly', () => {
    const phys = new KinematicPhysics();
    phys.setStaticColliders([{ min: vec3(-20, -1, -20), max: vec3(20, 0, 20) }]);
    phys.setCarryableBoxes([
      { id: 'crate-9', center: vec3(0, 1.2, -9), halfExtents: vec3(0.8, 0.8, 0.4), yaw: Math.PI / 4 }
    ]);

    const sys = new WeaponSystem(phys, WEAPON_DEFINITIONS, ['weapon/ar-vanguard']);
    const fired = sys.step(1 / 30, minimalStep({ firePressed: true, fireHeld: true }));
    expect(fired.shots).toHaveLength(1);
    expect(sys.liveBullets).toBe(1);

    let hit = false;
    for (let i = 0; i < 5; i += 1) {
      const res = sys.step(1 / 30, minimalStep());
      if (res.impacts.length > 0) hit = true;
    }
    expect(hit).toBe(true);
    expect(sys.liveBullets).toBe(0);

    // Fire again and immediately reset — active counter must return to 0.
    sys.step(1 / 30, minimalStep({ firePressed: true, fireHeld: true }));
    expect(sys.liveBullets).toBeGreaterThan(0);
    sys.reset();
    expect(sys.liveBullets).toBe(0);
  });
});
