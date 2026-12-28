import { describe, expect, it } from 'vitest';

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
  StaticCollider
} from '../../src/ports/physics-port.ts';

class VaultPhysics implements PhysicsPort {
  readonly kind = 'vault-fake';
  supported = true;
  hitWall = false;
  lastCapsule: CapsuleSpec | null = null;
  blockingHeight = 0;
  ledgeHeight = 0;

  moveAndSlide(feet: Vec3, displacement: Vec3, spec: CapsuleSpec, out: Vec3): MoveResult {
    this.lastCapsule = { ...spec };
    out.x = feet.x + displacement.x;
    out.y = feet.y + displacement.y;
    out.z = feet.z + displacement.z;
    if (this.ledgeHeight > 0 && out.z < -0.2 && out.y < this.ledgeHeight) out.y = this.ledgeHeight;
    return { position: out, hitWall: this.hitWall, hitHead: false, supported: this.supported, groundY: out.y };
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
});
