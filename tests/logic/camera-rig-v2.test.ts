import { describe, expect, it } from 'vitest';

import { vec3, type Vec3 } from '../../src/core/vec3.ts';
import { CameraRig, DEFAULT_CAMERA_TUNING, type CameraStepInput } from '../../src/gameplay/camera-rig.ts';
import type {
  CapsuleSpec,
  InteractionHit,
  InteractableVolume,
  MoveResult,
  PhysicsPort,
  RayHit,
  SocketVolume,
  StaticCollider
} from '../../src/ports/physics-port.ts';

class EmptyPhysics implements PhysicsPort {
  readonly kind = 'empty';
  moveAndSlide(_f: Vec3, _d: Vec3, _s: CapsuleSpec, out: Vec3): MoveResult {
    return { position: out, hitWall: false, hitHead: false, supported: true, groundY: out.y };
  }
  castRay(): RayHit | null { return null; }
  castSphere(): RayHit | null { return null; }
  isPoseValid(): boolean { return true; }
  setStaticColliders(_c: ReadonlyArray<StaticCollider>): void {}
  setCarryableColliders(_c: ReadonlyArray<StaticCollider>): void {}
  setSocketVolumes(_v: ReadonlyArray<SocketVolume>): void {}
  overlapSocketVolumes(): ReadonlyArray<string> { return []; }
  setInteractableVolumes(_v: ReadonlyArray<InteractableVolume>): void {}
  queryInteractionRay(): ReadonlyArray<InteractionHit> { return []; }
  isBoxBlocked(): boolean { return false; }
  dispose(): void {}
}

const DT = 1 / 30;
function step(rig: CameraRig, over: Partial<CameraStepInput> = {}) {
  return rig.step(DT, {
    lookDeltaX: 0,
    lookDeltaY: 0,
    player: { position: vec3(0, 0, 0), facingYaw: 0 },
    mode: 'follow',
    idleTime: 0,
    ...over
  });
}

describe('CameraRig v2.0.0 — PUBG PC camera feel', () => {
  it('decouples free-look from movement yaw and springs back on release', () => {
    const rig = new CameraRig(new EmptyPhysics());
    step(rig);
    const held = step(rig, { freeLook: true, lookDeltaX: 120 });
    expect(rig.currentYaw).toBe(0);
    expect(Math.abs(held.eye.x)).toBeGreaterThan(0.5);

    let after = held;
    for (let i = 0; i < 40; i += 1) after = step(rig, { freeLook: false });
    expect(Math.abs(after.eye.x)).toBeLessThan(0.05);
  });

  it('smoothly swaps shoulder side and applies tactical lean roll + sprint FOV boost', () => {
    const rig = new CameraRig(new EmptyPhysics(), { shoulderOffset: 0.55 });
    const right = step(rig, { shoulderSide: 1 });
    expect(right.target.x).toBeGreaterThan(0.3);

    let left = right;
    for (let i = 0; i < 30; i += 1) left = step(rig, { shoulderSide: -1 });
    expect(left.target.x).toBeLessThan(-0.3);

    let leaned = left;
    for (let i = 0; i < 20; i += 1) leaned = step(rig, { shoulderSide: 1, lean: 1, sprinting: true });
    expect(leaned.roll).toBeLessThan(-0.05);
    expect(leaned.fov).toBeGreaterThan(DEFAULT_CAMERA_TUNING.fov + 3);
  });

  it('lowers target height for crouch and prone, and supports cinematic orbit mode', () => {
    const rig = new CameraRig(new EmptyPhysics());
    const stand = step(rig);
    let crouch = stand;
    for (let i = 0; i < 25; i += 1) crouch = step(rig, { crouched: true });
    expect(crouch.target.y).toBeLessThan(stand.target.y - 0.3);

    let prone = crouch;
    for (let i = 0; i < 25; i += 1) prone = step(rig, { prone: true });
    expect(prone.target.y).toBeLessThan(crouch.target.y - 0.3);

    rig.setOrbitMode({ center: vec3(0, 4, 15), radius: 12, height: 3, speed: 0.5, fov: 55 });
    const p1 = step(rig);
    const p2 = step(rig);
    expect(p1.fov).toBe(55);
    expect(p1.eye.x).not.toBeCloseTo(p2.eye.x, 4);
  });

  it('honors startAngle when entering orbit mode so hero framing begins on the chosen side', () => {
    const rig = new CameraRig(new EmptyPhysics());
    const startAngle = Math.PI + 0.55;
    rig.setOrbitMode({
      center: vec3(0, 3.9, 15.5),
      radius: 6.8,
      height: 1.4,
      speed: 0.1,
      fov: 60,
      startAngle
    });
    const first = step(rig);
    expect(first.eye.z).toBeLessThan(11);
    expect(first.eye.x).toBeLessThan(-2);
    expect(first.eye.y).toBeCloseTo(5.3, 4);
    expect(first.fov).toBe(60);
  });

  it('includes optical scope sway in aimPoseInto while still excluding free-look offsets', () => {
    const rig = new CameraRig(new EmptyPhysics());
    step(rig);
    const base = rig.aimPoseInto({ eye: vec3(), target: vec3() });
    const baseDirY = base.target.y - base.eye.y;
    const baseDirX = base.target.x - base.eye.x;

    // Adding scope sway must shift aimPoseInto to match the crosshair.
    step(rig, { scopeSway: { pitch: 0.04, yaw: 0.03 } });
    const swayed = rig.aimPoseInto({ eye: vec3(), target: vec3() });
    expect(swayed.target.y - swayed.eye.y).not.toBeCloseTo(baseDirY, 3);
    expect(swayed.target.x - swayed.eye.x).not.toBeCloseTo(baseDirX, 3);

    // Holding Alt free-look without sway must NOT drag aimPoseInto away from base yaw.
    step(rig, { freeLook: true, lookDeltaX: 160, scopeSway: { pitch: 0, yaw: 0 } });
    const freeLookAim = rig.aimPoseInto({ eye: vec3(), target: vec3() });
    expect(freeLookAim.target.x - freeLookAim.eye.x).toBeCloseTo(baseDirX, 5);
  });

  it('applies lookSensScale consistently during freeLook in integrateLook and previewPoseInto', () => {
    const rig = new CameraRig(new EmptyPhysics());
    step(rig, { lookSensScale: 0.4 });
    const before = rig.freeLookOffsets.yaw;
    const preview = rig.previewPose({
      anchor: rig.snapshot().target,
      pendingLookX: 100,
      pendingLookY: 0,
      dt: DT
    });
    step(rig, { freeLook: true, lookDeltaX: 100, lookSensScale: 0.4 });
    const after = rig.freeLookOffsets.yaw;
    const pDirX = preview.eye.x - preview.target.x;
    const pDirZ = preview.eye.z - preview.target.z;
    const pYaw = Math.atan2(pDirX, pDirZ);
    expect(Math.abs(after - before)).toBeGreaterThan(0);
    expect(after - before).toBeCloseTo(pYaw, 4);
  });

  it('previewAimPoseInto applies pendingLook without mutating aimPoseInto and ignores it in freeLook', () => {
    const rig = new CameraRig(new EmptyPhysics());
    step(rig);
    const simBefore = rig.aimPoseInto({ eye: vec3(), target: vec3() });
    const prevAim = rig.previewAimPoseInto(
      { pendingLookX: 80, pendingLookY: -20, dt: DT, freeLook: false },
      { eye: vec3(), target: vec3() }
    );
    const simAfter = rig.aimPoseInto({ eye: vec3(), target: vec3() });
    // Deterministic sim aim must stay completely untouched.
    expect(simAfter.eye.x).toBeCloseTo(simBefore.eye.x, 6);
    expect(simAfter.eye.y).toBeCloseTo(simBefore.eye.y, 6);
    // Preview aim reflects the pending mouse rotation on the current render frame.
    expect(prevAim.eye.x).not.toBeCloseTo(simBefore.eye.x, 2);
    expect(prevAim.eye.y).not.toBeCloseTo(simBefore.eye.y, 2);
    // Holding freeLook excludes pendingLook from the weapon aim line.
    const freePrevAim = rig.previewAimPoseInto(
      { pendingLookX: 80, pendingLookY: -20, dt: DT, freeLook: true },
      { eye: vec3(), target: vec3() }
    );
    expect(freePrevAim.eye.x).toBeCloseTo(simBefore.eye.x, 6);
    expect(freePrevAim.eye.y).toBeCloseTo(simBefore.eye.y, 6);
  });
});
