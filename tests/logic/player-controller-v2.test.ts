import { describe, expect, it } from 'vitest';

import { KinematicPhysics } from '../../src/adapters/kinematic-physics.ts';
import { vec3, type Vec3 } from '../../src/core/vec3.ts';
import {
  DEFAULT_PLAYER_TUNING,
  PlayerController,
  type PlayerStepInput
} from '../../src/gameplay/player-controller.ts';
import type {
  CapsuleSpec,
  InteractionHit,
  InteractableVolume,
  MoveResult,
  PhysicsPort,
  RayHit,
  SocketVolume,
  StaticCollider,
  SurfaceKind
} from '../../src/ports/physics-port.ts';

class VaultPhysics implements PhysicsPort {
  readonly kind = 'vault-fake';
  supported = true;
  hitWall = false;
  lastCapsule: CapsuleSpec | null = null;
  blockingHeight = 0;
  ledgeHeight = 0;
  surface: SurfaceKind | undefined;

  moveAndSlide(feet: Vec3, displacement: Vec3, spec: CapsuleSpec, out: Vec3): MoveResult {
    this.lastCapsule = { ...spec };
    out.x = feet.x + displacement.x;
    out.y = feet.y + displacement.y;
    out.z = feet.z + displacement.z;
    if (this.ledgeHeight > 0 && out.z < -0.2 && out.y < this.ledgeHeight) out.y = this.ledgeHeight;
    return {
      position: out,
      hitWall: this.hitWall,
      hitHead: false,
      supported: this.supported,
      groundY: out.y,
      ...(this.surface !== undefined ? { groundSurface: this.surface } : {})
    };
  }
  castRay(): RayHit | null { return null; }
  castSphere(): RayHit | null { return null; }
  isPoseValid(feet: Vec3, spec: CapsuleSpec): boolean {
    if (this.blockingHeight > 0 && spec.height > this.blockingHeight) return false;
    if (this.ledgeHeight > 0 && feet.z < -0.2 && feet.y < this.ledgeHeight) return false;
    return true;
  }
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
const NEUTRAL: PlayerStepInput = { moveX: 0, moveZ: 0, run: false, cameraYaw: 0, jump: false, crouch: false, prone: false };

describe('PlayerController v2.0.0 — PUBG PC movement', () => {
  it('tunes grounded acceleration and stopping from the floor surface (v5.6.0)', () => {
    const speedAfterRelease = (surface: SurfaceKind | undefined, releaseSteps: number) => {
      const phys = new VaultPhysics();
      phys.surface = surface;
      const pc = new PlayerController(phys, vec3());
      let s = pc.snapshot();
      for (let i = 0; i < 60; i += 1) s = pc.step(DT, { ...NEUTRAL, moveZ: 1 });
      for (let i = 0; i < releaseSteps; i += 1) s = pc.step(DT, NEUTRAL);
      return Math.hypot(s.velocity.x, s.velocity.z);
    };

    const metal = speedAfterRelease('metal', 3);
    const slick = speedAfterRelease('slick', 3);
    const concrete = speedAfterRelease('concrete', 3);
    expect(slick).toBeGreaterThan(metal + 0.05);
    expect(concrete).toBeLessThan(metal - 0.05);
    expect(speedAfterRelease(undefined, 3)).toBeCloseTo(metal, 6);
  });

  it('uses slower strafe and backpedal speeds than forward walk', () => {
    const stepSpeed = (moveX: number, moveZ: number) => {
      const pc = new PlayerController(new VaultPhysics(), vec3());
      let s = pc.snapshot();
      for (let i = 0; i < 60; i += 1) s = pc.step(DT, { ...NEUTRAL, moveX, moveZ });
      return Math.hypot(s.velocity.x, s.velocity.z);
    };
    const fwd = stepSpeed(0, 1);
    const strafe = stepSpeed(1, 0);
    const back = stepSpeed(0, -1);
    expect(fwd).toBeCloseTo(DEFAULT_PLAYER_TUNING.walkSpeed, 1);
    expect(strafe).toBeLessThan(fwd);
    expect(back).toBeLessThan(strafe);
  });

  it('switches to prone capsule and crawls slowly, stepping up through crouch under low ceiling', () => {
    const phys = new VaultPhysics();
    const pc = new PlayerController(phys, vec3());
    let s = pc.step(DT, { ...NEUTRAL, prone: true, moveZ: 1 });
    expect(s.prone).toBe(true);
    expect(s.crouched).toBe(false);
    expect(phys.lastCapsule!.height).toBeCloseTo(DEFAULT_PLAYER_TUNING.proneCapsule.height, 4);
    for (let i = 0; i < 40; i += 1) s = pc.step(DT, { ...NEUTRAL, prone: true, moveZ: 1 });
    expect(Math.hypot(s.velocity.x, s.velocity.z)).toBeLessThan(2);

    // Ceiling allows crouch (1.2m) but not standing (1.7m)
    phys.blockingHeight = 1.25;
    s = pc.step(DT, { ...NEUTRAL, prone: false });
    expect(s.prone).toBe(false);
    expect(s.crouched).toBe(true);
  });

  it('performs contextual vault/mantle when pressing jump against a climbable ledge', () => {
    const phys = new VaultPhysics();
    phys.hitWall = true;
    phys.ledgeHeight = 0.72;
    const pc = new PlayerController(phys, vec3(0, 0, 0));
    pc.step(DT, { ...NEUTRAL }); // settle grounded
    const start = pc.step(DT, { ...NEUTRAL, moveZ: 1, jump: true });
    expect(start.vaulting).toBe(true);
    let end = start;
    for (let i = 0; i < 20; i += 1) end = pc.step(DT, { ...NEUTRAL });
    expect(end.vaulting).toBe(false);
    expect(end.position.y).toBeGreaterThan(0.6);
    expect(end.position.z).toBeLessThan(-0.3);
  });

  it('smoothly aligns facingYaw to faceYaw when stationary or strafing (carry pose)', () => {
    const pc = new PlayerController(new VaultPhysics(), vec3());
    const targetYaw = Math.PI / 2;
    let s = pc.snapshot();
    // Stationary: still turns toward targetYaw instead of staying locked at 0.
    for (let i = 0; i < 20; i += 1) s = pc.step(DT, { ...NEUTRAL, faceYaw: targetYaw });
    expect(s.facingYaw).toBeCloseTo(targetYaw, 2);

    // Strafing sideways: keeps facing targetYaw instead of spinning toward travel direction.
    for (let i = 0; i < 20; i += 1) {
      s = pc.step(DT, { ...NEUTRAL, cameraYaw: targetYaw, moveX: 1, faceYaw: targetYaw });
    }
    expect(s.facingYaw).toBeCloseTo(targetYaw, 2);
  });

  it('stops prone movement before the proneObb clips walls and preserves parallel sliding', () => {
    const phys = new KinematicPhysics();
    // Floor + wall along z = -1.0 (player faces north yaw = 0, prone head extends 0.705 m forward).
    phys.setStaticColliders([
      { min: { x: -10, y: -1, z: -10 }, max: { x: 10, y: 0, z: 10 } },
      { min: { x: -10, y: 0, z: -2 }, max: { x: 10, y: 3, z: -1 } }
    ]);
    const pc = new PlayerController(phys, vec3(0, 0, 0.5));
    // Settle standing, enter prone facing north (-Z), crawl straight into wall + diagonally.
    pc.step(DT, { ...NEUTRAL });
    let s = pc.step(DT, { ...NEUTRAL, prone: true });
    expect(s.prone).toBe(true);
    for (let i = 0; i < 60; i += 1) {
      s = pc.step(DT, { ...NEUTRAL, prone: true, moveZ: 1, faceYaw: 0 });
    }
    // Prone head front reaches 0.705 m ahead of feet, so feet must stay well behind z = -0.295 (wall at -1.0).
    expect(s.position.z).toBeGreaterThan(-0.32);
    expect(phys.isProneBoxBlocked(s.position, s.facingYaw)).toBe(false);

    // Crawling diagonally (+X forward-right while facing north) slides cleanly along +X without penetrating -Z wall.
    const startX = s.position.x;
    for (let i = 0; i < 30; i += 1) {
      s = pc.step(DT, { ...NEUTRAL, prone: true, moveX: 1, moveZ: 1, faceYaw: 0 });
    }
    expect(s.position.x).toBeGreaterThan(startX + 0.5);
    expect(phys.isProneBoxBlocked(s.position, s.facingYaw)).toBe(false);
  });

  it('allows an already-embedded prone player to crawl clear instead of trapping them', () => {
    const phys = new KinematicPhysics();
    phys.setStaticColliders([
      { min: { x: -10, y: -1, z: -10 }, max: { x: 10, y: 0, z: 10 } },
      { min: { x: -10, y: 0, z: -2 }, max: { x: 10, y: 3, z: -1 } }
    ]);
    const pc = new PlayerController(phys, vec3(0, 0, -0.5));
    pc.step(DT, { ...NEUTRAL });
    pc.teleport(vec3(0, 0, -0.5));
    let s = pc.step(DT, { ...NEUTRAL, prone: true, faceYaw: 0, moveZ: -1 });
    // Even if initially near/blocked, crawling backward (+Z) keeps moving away from the wall.
    const startZ = s.position.z;
    for (let i = 0; i < 20; i += 1) {
      s = pc.step(DT, { ...NEUTRAL, prone: true, faceYaw: 0, moveZ: -1 });
    }
    expect(s.position.z).toBeGreaterThan(startZ + 0.2);
  });

  it('transitions to crouch instead of stand when vaulting onto a ledge with a low ceiling', () => {
    const phys = new VaultPhysics();
    phys.hitWall = true;
    phys.ledgeHeight = 0.72;
    // Allow crouchCapsule (1.15 m) + vault arc, block standing capsule (1.70 m).
    phys.blockingHeight = 1.45;
    const pc = new PlayerController(phys, vec3(0, 0, 0));
    pc.step(DT, { ...NEUTRAL });
    const start = pc.step(DT, { ...NEUTRAL, moveZ: 1, jump: true });
    expect(start.vaulting).toBe(true);
    expect(start.stance).toBe('crouch');
    expect(start.crouched).toBe(true);
    let end = start;
    for (let i = 0; i < 20; i += 1) end = pc.step(DT, { ...NEUTRAL });
    expect(end.vaulting).toBe(false);
    expect(end.stance).toBe('crouch');
    expect(end.crouched).toBe(true);
  });

  it('reverts vertical step-up when constrainProneMove clamps horizontal motion off a ledge lip', () => {
    const phys = new KinematicPhysics();
    // Lower floor y=0, plus a wall/ledge at z in [-1.5, -0.5] (y in [0, 1.0]) so the elevated
    // pose still triggers proneObb blocking at the target while feet sit over empty air at y=0.
    phys.setStaticColliders([
      { min: { x: -10, y: -1, z: -10 }, max: { x: 10, y: 0, z: 10 } },
      { min: { x: -10, y: 0, z: -1.5 }, max: { x: 10, y: 1.0, z: -0.5 } }
    ]);
    // Override moveAndSlide to simulate a 0.12 m step-up at a forward move clamped by proneObb.
    const origMove = phys.moveAndSlide.bind(phys);
    let injectStep = false;
    phys.moveAndSlide = (feet, disp, spec, out) => {
      if (injectStep) {
        out.x = feet.x + disp.x;
        out.y = feet.y + 0.12;
        out.z = feet.z + disp.z - 0.1;
        return { position: out, hitWall: false, hitHead: false, supported: true, groundY: out.y };
      }
      return origMove(feet, disp, spec, out);
    };

    const pc = new PlayerController(phys, vec3(0, 0, 0.25));
    pc.step(DT, { ...NEUTRAL });
    let s = pc.step(DT, { ...NEUTRAL, prone: true, faceYaw: 0 });
    expect(s.prone).toBe(true);
    const prevY = s.position.y;
    // Feet sit at z = 0.25 (over lower floor); moving forward into z = -0.5 clamps Z back and y must stay at prevY.
    injectStep = true;
    s = pc.step(DT, { ...NEUTRAL, prone: true, faceYaw: 0, moveZ: 1 });
    expect(s.position.y).toBeCloseTo(prevY, 5);
    expect(phys.isProneBoxBlocked(s.position, s.facingYaw)).toBe(false);
  });

  it('ramps sprint speed smoothly across fwdDot [0, 0.55] with no cliff at 0.2', () => {
    const sampleSpeedAt = (fwdDot: number): number => {
      const phys = new KinematicPhysics();
      const pc = new PlayerController(phys, vec3(0, 0, 0));
      pc.step(DT, { ...NEUTRAL });
      const moveX = Math.sqrt(Math.max(0, 1 - fwdDot * fwdDot));
      let s = pc.step(DT, { ...NEUTRAL });
      for (let i = 0; i < 40; i += 1) {
        s = pc.step(DT, { ...NEUTRAL, moveX, moveZ: fwdDot, run: true, faceYaw: 0 });
      }
      return s.horizontalSpeed;
    };
    const s0 = sampleSpeedAt(0.0);
    const s19 = sampleSpeedAt(0.19);
    const s21 = sampleSpeedAt(0.21);
    const s55 = sampleSpeedAt(0.55);
    const s100 = sampleSpeedAt(1.0);
    // No discontinuous jump across 0.2.
    expect(Math.abs(s21 - s19)).toBeLessThan(0.5);
    // Monotonic smooth ramp from strafe-walk up to full sprint.
    expect(s19).toBeGreaterThan(s0);
    expect(s21).toBeGreaterThan(s19);
    expect(s55).toBeGreaterThan(s21);
    expect(s100).toBeCloseTo(s55, 2);
  });

  it('syncs prevVel on vault exit so there is no single-step bank spike', () => {
    const phys = new VaultPhysics();
    phys.ledgeHeight = 0.85;
    phys.hitWall = true;
    const pc = new PlayerController(phys, vec3(0, 0, 0));
    pc.step(DT, { ...NEUTRAL });
    const start = pc.step(DT, { ...NEUTRAL, moveZ: 1, jump: true });
    expect(start.vaulting).toBe(true);
    let exited = false;
    let s = start;
    for (let i = 0; i < 20; i += 1) {
      s = pc.step(DT, { ...NEUTRAL, moveZ: 1 });
      if (!s.vaulting) {
        exited = true;
        break;
      }
    }
    expect(exited).toBe(true);
    const next = pc.step(DT, { ...NEUTRAL, moveZ: 1 });
    // Previous bug spiked rawAccZ ~102 m/s^2 (saturated bankZ jump).
    expect(Math.abs(next.accelBankZ - s.accelBankZ)).toBeLessThan(0.25);
  });
});
