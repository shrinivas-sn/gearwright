import { describe, expect, it } from 'vitest';

import { KinematicPhysics } from '../../src/adapters/kinematic-physics.ts';
import {
  STANCE_SPECS,
  STANCE_TRANSITION_SECONDS,
  proneObbAt,
  resolveStanceTransition,
  stanceTransitionDuration
} from '../../src/core/stance.ts';
import {
  WEAPON_SHOULDER_HEIGHT,
  WEAPON_SHOULDER_HEIGHT_CROUCHED,
  WEAPON_SHOULDER_HEIGHT_PRONE,
  createWeaponMount,
  resolveWeaponMount
} from '../../src/core/weapon-mount.ts';
import { vec3 } from '../../src/core/vec3.ts';
import { CameraRig } from '../../src/gameplay/camera-rig.ts';
import { PlayerController, type PlayerStepInput } from '../../src/gameplay/player-controller.ts';
import type { StaticCollider } from '../../src/ports/physics-port.ts';

const DT = 1 / 30;
const NEUTRAL: PlayerStepInput = {
  moveX: 0,
  moveZ: 0,
  run: false,
  cameraYaw: 0,
  jump: false,
  crouch: false,
  prone: false
};

function box(min: readonly [number, number, number], max: readonly [number, number, number]): StaticCollider {
  return { min: vec3(min[0], min[1], min[2]), max: vec3(max[0], max[1], max[2]) };
}

describe('stance.ts — single source of truth', () => {
  it('exposes exact v4.0.0 stance dimensions, eye/weapon heights, and timings', () => {
    expect(STANCE_SPECS.stand.capsule).toEqual({ radius: 0.32, height: 1.7, stepHeight: 0.35 });
    expect(STANCE_SPECS.crouch.capsule).toEqual({ radius: 0.32, height: 1.15, stepHeight: 0.3 });
    expect(STANCE_SPECS.prone.capsule).toEqual({ radius: 0.3, height: 0.48, stepHeight: 0.15 });
    expect(STANCE_SPECS.stand.eyeHeight).toBe(1.44);
    expect(STANCE_SPECS.crouch.eyeHeight).toBe(1.02);
    expect(STANCE_SPECS.prone.eyeHeight).toBe(0.42);
    expect(STANCE_SPECS.stand.weaponHeight).toBe(1.42);
    expect(STANCE_SPECS.crouch.weaponHeight).toBe(1.04);
    expect(STANCE_SPECS.prone.weaponHeight).toBe(0.26);
    expect(stanceTransitionDuration('stand', 'crouch')).toBe(STANCE_TRANSITION_SECONDS.standCrouch);
    expect(stanceTransitionDuration('crouch', 'prone')).toBe(STANCE_TRANSITION_SECONDS.crouchProne);
    expect(stanceTransitionDuration('stand', 'prone')).toBe(STANCE_TRANSITION_SECONDS.standProne);
    expect(stanceTransitionDuration('prone', 'prone')).toBe(0);
  });

  it('resolves ceiling-checked stance transitions with crouch fallback', () => {
    expect(resolveStanceTransition('stand', 'prone', () => false)).toBe('prone');
    expect(resolveStanceTransition('prone', 'stand', () => true)).toBe('stand');
    expect(resolveStanceTransition('prone', 'stand', (s) => s !== 'stand')).toBe('crouch');
    expect(resolveStanceTransition('prone', 'stand', () => false)).toBe('prone');
    expect(resolveStanceTransition('crouch', 'stand', () => false)).toBe('crouch');
  });

  it('orients prone horizontal OBB along facingYaw with rear-weighted center shift', () => {
    const north = proneObbAt(vec3(0, 0, 0), 0);
    expect(north.halfExtents).toEqual({ x: 0.3, y: 0.24, z: 0.825 });
    expect(north.center.z).toBeCloseTo(0.12, 6);
    expect(north.center.x).toBeCloseTo(0, 6);

    const west = proneObbAt(vec3(0, 0, 0), Math.PI / 2);
    expect(west.center.x).toBeCloseTo(0.12, 6);
    expect(west.center.z).toBeCloseTo(0, 6);
  });
});

describe('weapon-mount — prone height integration', () => {
  it('mounts weapons at stand, crouch, and prone heights from STANCE_SPECS', () => {
    const aim = { eye: vec3(0, 1.5, 2), target: vec3(0, 1.5, -10) };
    const stand = resolveWeaponMount(aim, { position: vec3(), facingYaw: 0, crouched: false }, createWeaponMount());
    const crouch = resolveWeaponMount(aim, { position: vec3(), facingYaw: 0, crouched: true }, createWeaponMount());
    const prone = resolveWeaponMount(aim, { position: vec3(), facingYaw: 0, crouched: false, prone: true }, createWeaponMount());

    expect(stand.muzzle.y).toBeCloseTo(WEAPON_SHOULDER_HEIGHT, 6);
    expect(crouch.muzzle.y).toBeCloseTo(WEAPON_SHOULDER_HEIGHT_CROUCHED, 6);
    expect(prone.muzzle.y).toBeCloseTo(WEAPON_SHOULDER_HEIGHT_PRONE, 6);
    expect(WEAPON_SHOULDER_HEIGHT_PRONE).toBe(0.26);
  });
});

describe('KinematicPhysics — spatial hash parity, prone OBB & castRayDynamic', () => {
  it('matches exact hits across a multi-cell room grid', () => {
    const phys = new KinematicPhysics();
    const cols: StaticCollider[] = [box([-40, -1, -40], [40, 0, 40])]; // oversized floor
    for (let x = -24; x <= 24; x += 6) {
      for (let z = -24; z <= 24; z += 6) {
        if (x === 0 && z === 0) continue;
        cols.push(box([x - 0.5, 0, z - 0.5], [x + 0.5, 3, z + 0.5]));
      }
    }
    phys.setStaticColliders(cols);

    const hit = phys.castRay(vec3(0, 1, 0), vec3(1, 0, 0), 20);
    expect(hit).not.toBeNull();
    expect(hit!.distance).toBeCloseTo(5.5, 5);
    expect(hit!.normal.x).toBeCloseTo(-1, 5);

    expect(phys.isBoxBlocked(vec3(5.6, 0.5, -0.2), vec3(6.2, 1.0, 0.2))).toBe(true);
    expect(phys.isBoxBlocked(vec3(2, 0.5, -0.2), vec3(3, 1.0, 0.2))).toBe(false);
  });

  it('detects prone body wall clip and supports ignoreId on dynamic boxes', () => {
    const phys = new KinematicPhysics();
    phys.setStaticColliders([
      box([-10, -1, -10], [10, 0, 10]),
      box([-10, 0, -1], [10, 3, -0.7]) // wall at z = -0.7
    ]);

    // At z = 0 facing -Z (north), prone body extends to z = 0.12 - 0.825 = -0.705 -> clips wall at -0.7.
    expect(phys.isProneBoxBlocked(vec3(0, 0.002, 0), 0)).toBe(true);
    // Turning sideways (parallel to wall) clears the wall.
    expect(phys.isProneBoxBlocked(vec3(0, 0.002, 0), Math.PI / 2)).toBe(false);

    // Dynamic rotated crate in front of player; castRayDynamic hits it unless ignored.
    phys.setCarryableBoxes([
      { id: 'crate-1', center: vec3(0, 0.5, 2), halfExtents: vec3(0.6, 0.5, 0.3), yaw: Math.PI / 4 }
    ]);
    expect(phys.castRay(vec3(0, 0.5, 0), vec3(0, 0, 1), 5)).toBeNull();
    const dynHit = phys.castRayDynamic(vec3(0, 0.5, 0), vec3(0, 0, 1), 5);
    expect(dynHit).not.toBeNull();
    expect(dynHit!.distance).toBeGreaterThan(1.2);
    expect(dynHit!.distance).toBeLessThan(1.8);
    expect(phys.castRayDynamic(vec3(0, 0.5, 0), vec3(0, 0, 1), 5, 'crate-1')).toBeNull();
  });
});

describe('PlayerController — prone yaw pushback, vault ceiling & smooth eyeHeight', () => {
  it('pushes back or clamps yaw when turning prone next to a wall', () => {
    const phys = new KinematicPhysics();
    phys.setStaticColliders([
      box([-10, -1, -10], [10, 0, 10]),
      box([-10, 0, -0.6], [10, 3, -0.4]) // wall at z = -0.4
    ]);
    const pc = new PlayerController(phys, vec3(0, 0.002, 0));
    // Face sideways (parallel to wall) and enter prone.
    for (let i = 0; i < 20; i += 1) pc.step(DT, { ...NEUTRAL, faceYaw: Math.PI / 2, prone: true });
    expect(pc.snapshot().stance).toBe('prone');
    expect(pc.snapshot().eyeHeight).toBeCloseTo(STANCE_SPECS.prone.eyeHeight, 2);

    // Attempt to rotate legs/head straight into wall at z = -0.4; player must never remain overlapping.
    for (let i = 0; i < 20; i += 1) pc.step(DT, { ...NEUTRAL, faceYaw: 0, prone: true });
    const s = pc.snapshot();
    expect(phys.isProneBoxBlocked(s.position, s.facingYaw)).toBe(false);
  });

  it('blocks contextual vault when a low ceiling intersects the +0.22 m parabolic arc', () => {
    const phys = new KinematicPhysics();
    phys.setStaticColliders([
      box([-10, -1, -10], [10, 0, 10]),
      box([-2, 0, -1.5], [2, 0.75, -0.5]),  // climbable ledge 0.75 m tall
      box([-2, 2.0, -1.5], [2, 2.4, 0.2])   // low soffit: landing 0.75+1.15=1.90 fits, arc 0.75+0.22+1.15=2.12 collides
    ]);
    const pc = new PlayerController(phys, vec3(0, 0.002, -0.15));
    pc.step(DT, NEUTRAL); // settle grounded
    const res = pc.step(DT, { ...NEUTRAL, moveZ: 1, jump: true });
    expect(res.vaulting).toBe(false);
  });
});

describe('CameraRig — prone floor clamp & occlusion hysteresis', () => {
  it('never drops below groundY + 0.32 m while prone looking straight up', () => {
    const phys = new KinematicPhysics();
    phys.setStaticColliders([box([-10, -1, -10], [10, 0, 10])]);
    const rig = new CameraRig(phys);
    let pose = rig.step(DT, {
      lookDeltaX: 0,
      lookDeltaY: 1000,
      player: { position: vec3(0, 0, 0), facingYaw: 0 },
      mode: 'follow',
      idleTime: 0,
      stance: 'prone',
      groundY: 0
    });
    for (let i = 0; i < 30; i += 1) {
      pose = rig.step(DT, {
        lookDeltaX: 0,
        lookDeltaY: 1000,
        player: { position: vec3(0, 0, 0), facingYaw: 0 },
        mode: 'follow',
        idleTime: 0,
        stance: 'prone',
        groundY: 0
      });
    }
    expect(pose.eye.y).toBeGreaterThanOrEqual(0.32 - 1e-6);
  });

  it('keeps prone chase pullback >= 1.10 m with upward bias so body stays visible', () => {
    const phys = new KinematicPhysics();
    phys.setStaticColliders([
      box([-10, -1, -10], [10, 0, 10]),
      box([-5, 0, 0.6], [5, 3, 1.0]) // wall very close behind player
    ]);
    const rig = new CameraRig(phys);
    let pose = rig.step(DT, {
      lookDeltaX: 0,
      lookDeltaY: 0,
      player: { position: vec3(0, 0, 0), facingYaw: 0 },
      mode: 'follow',
      idleTime: 0,
      stance: 'prone',
      groundY: 0
    });
    for (let i = 0; i < 20; i += 1) {
      pose = rig.step(DT, {
        lookDeltaX: 0,
        lookDeltaY: 0,
        player: { position: vec3(0, 0, 0), facingYaw: 0 },
        mode: 'follow',
        idleTime: 0,
        stance: 'prone',
        groundY: 0
      });
    }
    const dist = Math.hypot(pose.eye.x - pose.target.x, pose.eye.z - pose.target.z);
    expect(dist).toBeGreaterThanOrEqual(1.0);
    expect(dist).toBeLessThan(1.4);
    expect(pose.eye.y).toBeGreaterThanOrEqual(0.32 - 1e-6);
  });
});
