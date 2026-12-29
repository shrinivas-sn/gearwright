import { describe, expect, it } from 'vitest';

import { vec3, type Vec3 } from '../../src/core/vec3.ts';
import { KinematicPhysics } from '../../src/adapters/kinematic-physics.ts';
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

/** Records/collapses motion: the controller owns velocity, the port owns placement. */
class FakePhysics implements PhysicsPort {
  readonly kind = 'fake';
  supported = true;
  calls = 0;
  lastDisplacement: Vec3 = vec3();
  /** The capsule the controller actually simulated this step (stance assertions). */
  lastCapsule: CapsuleSpec | null = null;
  /** Stance tests: pretend a low beam is over the player's head. */
  blockingHeight = 0;

  moveAndSlide(feet: Vec3, displacement: Vec3, spec: CapsuleSpec, out: Vec3): MoveResult {
    this.calls += 1;
    this.lastCapsule = { ...spec };
    this.lastDisplacement = vec3(displacement.x, displacement.y, displacement.z);
    out.x = feet.x + displacement.x;
    out.y = feet.y + displacement.y;
    out.z = feet.z + displacement.z;
    return { position: out, hitWall: false, hitHead: false, supported: this.supported, groundY: out.y };
  }

  castRay(_origin: Vec3, _direction: Vec3, _maxDistance: number): RayHit | null {
    return null;
  }

  castSphere(_origin: Vec3, _radius: number, _direction: Vec3, _maxDistance: number): RayHit | null {
    return null;
  }

  isPoseValid(_feet: Vec3, spec: CapsuleSpec): boolean {
    return !this.blockingHeight || spec.height <= this.blockingHeight;
  }

  setStaticColliders(_colliders: ReadonlyArray<StaticCollider>): void {}

  setCarryableColliders(_colliders: ReadonlyArray<StaticCollider>): void {}

  setSocketVolumes(_volumes: ReadonlyArray<SocketVolume>): void {}

  overlapSocketVolumes(_min: Vec3, _max: Vec3): ReadonlyArray<string> {
    return [];
  }

  setInteractableVolumes(_volumes: ReadonlyArray<InteractableVolume>): void {}

  queryInteractionRay(_origin: Vec3, _direction: Vec3, _maxDistance: number): ReadonlyArray<InteractionHit> {
    return [];
  }

  isBoxBlocked(_min: Vec3, _max: Vec3): boolean {
    return false;
  }

  dispose(): void {}
}

const DT = 1 / 30;
const NEUTRAL: PlayerStepInput = {
  moveX: 0,
  moveZ: 0,
  run: false,
  cameraYaw: 0,
  jump: false,
  crouch: false
};

function run(controller: PlayerController, steps: number, input: PlayerStepInput) {
  let snapshot = controller.snapshot();
  for (let i = 0; i < steps; i += 1) {
    snapshot = controller.step(DT, input);
  }
  return snapshot;
}

describe('PlayerController — construction', () => {
  it('rejects tuning where run speed is below walk speed', () => {
    const physics = new FakePhysics();
    expect(() => new PlayerController(physics, vec3(), { walkSpeed: 2, runSpeed: 1 })).toThrow(RangeError);
  });

  it('rejects a non-positive walk speed', () => {
    const physics = new FakePhysics();
    expect(() => new PlayerController(physics, vec3(), { walkSpeed: 0 })).toThrow(RangeError);
  });
});

describe('PlayerController — camera-relative intent (ARCH §16)', () => {
  it('moves toward -Z for forward intent at camera yaw 0', () => {
    const physics = new FakePhysics();
    const controller = new PlayerController(physics, vec3(0, 0, 0));

    const state = run(controller, 90, { ...NEUTRAL, moveZ: 1 });

    expect(state.position.z).toBeLessThan(-1);
    expect(Math.abs(state.position.x)).toBeLessThan(0.001);
  });

  it('rotates the forward vector with camera yaw', () => {
    const physics = new FakePhysics();
    const controller = new PlayerController(physics, vec3(0, 0, 0));

    // yaw = +90deg -> forward is (-1, 0): movement goes toward -X.
    const state = run(controller, 90, { ...NEUTRAL, moveZ: 1, cameraYaw: Math.PI / 2 });

    expect(state.position.x).toBeLessThan(-1);
    expect(Math.abs(state.position.z)).toBeLessThan(0.05);
  });

  it('moves right (+X) for right intent at camera yaw 0', () => {
    const physics = new FakePhysics();
    const controller = new PlayerController(physics, vec3(0, 0, 0));

    const state = run(controller, 90, { ...NEUTRAL, moveX: 1 });

    expect(state.position.x).toBeGreaterThan(1);
    expect(Math.abs(state.position.z)).toBeLessThan(0.05);
  });

  it('sends all motion through the physics port', () => {
    const physics = new FakePhysics();
    const controller = new PlayerController(physics, vec3(0, 0, 0));

    run(controller, 10, { ...NEUTRAL, moveZ: 1 });

    expect(physics.calls).toBe(10);
    expect(physics.lastDisplacement.z).toBeLessThan(0);
  });
});

describe('PlayerController — speed and acceleration', () => {
  it('approaches the walk speed without overshooting it', () => {
    const physics = new FakePhysics();
    const controller = new PlayerController(physics, vec3(0, 0, 0));

    const horizontal = (state: { velocity: Vec3 }): number =>
      Math.sqrt(state.velocity.x * state.velocity.x + state.velocity.z * state.velocity.z);

    const early = run(controller, 1, { ...NEUTRAL, moveZ: 1 });
    expect(horizontal(early)).toBeLessThan(2.2);

    const settled = run(controller, 120, { ...NEUTRAL, moveZ: 1 });
    expect(horizontal(settled)).toBeCloseTo(DEFAULT_PLAYER_TUNING.walkSpeed, 5);
  });

  it('moves faster while running', () => {
    const physics = new FakePhysics();
    const controller = new PlayerController(physics, vec3(0, 0, 0));

    const state = run(controller, 120, { ...NEUTRAL, moveZ: 1, run: true });
    const horizontal = Math.sqrt(state.velocity.x * state.velocity.x + state.velocity.z * state.velocity.z);

    expect(horizontal).toBeGreaterThan(DEFAULT_PLAYER_TUNING.walkSpeed);
    expect(horizontal).toBeCloseTo(DEFAULT_PLAYER_TUNING.runSpeed, 5);
  });

  it('is tuned brisker than the pre-16/10 workshop speeds, without being a shooter sprint', () => {
    // The speed pass is a *feel* change, so pin the intent rather than one magic number:
    // clearly faster than the 3.0/6.0 the owner called slow, and still inside ARCH §16's
    // traversal-safety ceiling where a hazard telegraph stays readable at walk pace.
    expect(DEFAULT_PLAYER_TUNING.walkSpeed).toBeGreaterThan(3.0);
    expect(DEFAULT_PLAYER_TUNING.runSpeed).toBeGreaterThan(6.0);
    expect(DEFAULT_PLAYER_TUNING.walkSpeed).toBeLessThanOrEqual(4.0);
    expect(DEFAULT_PLAYER_TUNING.runSpeed).toBeLessThanOrEqual(8.0);
    expect(DEFAULT_PLAYER_TUNING.runSpeed / DEFAULT_PLAYER_TUNING.walkSpeed).toBeGreaterThan(1.8);
  });
});

describe('PlayerController — rotation', () => {
  it('caps the turn rate (faces travel without snapping)', () => {
    const physics = new FakePhysics();
    const controller = new PlayerController(physics, vec3(0, 0, 0));

    const state = controller.step(DT, { ...NEUTRAL, moveX: 1 });

    // Turn rate is a feel number (14 rad/s since the 16/10 speed pass), pinned here as
    // "a full turn takes a few tenths of a second": a snap would be an instant ±90°.
    const turned = Math.abs(state.facingYaw);
    expect(turned).toBeGreaterThan(0.3);
    expect(turned).toBeLessThan(Math.PI / 4);
  });

  it('converges toward the direction of travel', () => {
    const physics = new FakePhysics();
    const controller = new PlayerController(physics, vec3(0, 0, 0));

    const state = run(controller, 90, { ...NEUTRAL, moveX: 1 });

    expect(state.facingYaw).toBeCloseTo(-Math.PI / 2, 2);
  });
});

describe('PlayerController — real physics: leaving a ledge', () => {
  const CAPSULE: CapsuleSpec = { radius: 0.32, height: 1.7, stepHeight: 0.35 };
  const SKIN = 0.002;

  /** A 4 m platform over the floor, so a fall leaves time to observe gravity. */
  function ledgeWorld() {
    const physics = new KinematicPhysics();
    physics.setStaticColliders([
      { min: vec3(-10, -1, -10), max: vec3(10, 0, 10) },
      { min: vec3(-1, 0, -5), max: vec3(1, 4, 5) }
    ]);
    return physics;
  }

  it('falls under gravity once the platform edge is behind it — and cannot hop mid-air', () => {
    const physics = ledgeWorld();
    const controller = new PlayerController(physics, vec3(0, 4 + SKIN, 0));

    // Walk east (camera yaw 0: +X is strafe-right) off the 2 m-wide platform. 18 steps is
    // ~0.6 s: clear of the edge at the 4 m/s walk, ~0.25 s of fall (twice the coyote window),
    // and still well above the floor. The 19/10 speed pass shortened this from 29 steps — at
    // the new pace 1 s of walking reaches the floor and the assertion below would read a landed
    // player, not an airborne one.
    let state = controller.step(DT, { ...NEUTRAL, moveX: 1 });
    for (let i = 0; i < 18; i += 1) state = controller.step(DT, { ...NEUTRAL, moveX: 1 });

    // ~0.6 s in: still falling, and clearly past the coyote window.
    expect(state.position.x).toBeGreaterThan(1);
    expect(state.grounded).toBe(false);
    expect(state.position.y).toBeLessThan(4 - SKIN);
    expect(state.position.y).toBeGreaterThan(0);
    expect(state.velocity.y).toBeLessThan(-2);

    const hopped = controller.step(DT, { ...NEUTRAL, jump: true });
    expect(hopped.grounded).toBe(false);
    expect(hopped.velocity.y).toBeLessThan(0);
  });

  it('lands on the floor at the end of the fall and is grounded again', () => {
    const physics = ledgeWorld();
    const controller = new PlayerController(physics, vec3(0, 4 + SKIN, 0));

    let state = controller.step(DT, { ...NEUTRAL, moveX: 1 });
    for (let i = 0; i < 39; i += 1) state = controller.step(DT, { ...NEUTRAL, moveX: 1 });
    for (let i = 0; i < 60; i += 1) state = controller.step(DT, NEUTRAL);

    expect(state.grounded).toBe(true);
    expect(state.groundY).toBeCloseTo(0, 3);
    expect(state.position.y).toBeCloseTo(SKIN, 3);
    expect(physics.isPoseValid(state.position, CAPSULE)).toBe(true);
  });
});

describe('PlayerController — gravity and grounding', () => {
  it('sticks to the ground while supported', () => {
    const physics = new FakePhysics();
    const controller = new PlayerController(physics, vec3(0, 0, 0));

    run(controller, 1, NEUTRAL);
    const state = run(controller, 1, NEUTRAL);

    expect(state.grounded).toBe(true);
    expect(state.velocity.y).toBeCloseTo(-1, 6);
  });

  it('falls under gravity with a terminal speed when unsupported', () => {
    const physics = new FakePhysics();
    physics.supported = false;
    const controller = new PlayerController(physics, vec3(0, 10, 0));

    const state = run(controller, 120, NEUTRAL);

    expect(state.grounded).toBe(false);
    expect(state.velocity.y).toBeCloseTo(-14, 5);
  });
});

describe('PlayerController — stance pass: crouch', () => {
  it('simulates the crouched capsule while crouched, and the standing one otherwise', () => {
    const physics = new FakePhysics();
    const controller = new PlayerController(physics, vec3(0, 0, 0));

    controller.step(DT, { ...NEUTRAL, crouch: true });
    expect(physics.lastCapsule?.height).toBe(DEFAULT_PLAYER_TUNING.crouchCapsule.height);
    expect(controller.snapshot().crouched).toBe(true);

    controller.step(DT, NEUTRAL);
    expect(physics.lastCapsule?.height).toBe(DEFAULT_PLAYER_TUNING.capsule.height);
    expect(controller.snapshot().crouched).toBe(false);
  });

  it('crouch-walks at the crouch scale and ignores the sprint modifier', () => {
    const horizontal = (state: { velocity: Vec3 }): number =>
      Math.sqrt(state.velocity.x * state.velocity.x + state.velocity.z * state.velocity.z);

    const crouched = run(new PlayerController(new FakePhysics(), vec3(0, 0, 0)), 120, {
      ...NEUTRAL,
      moveZ: 1,
      crouch: true
    });
    expect(horizontal(crouched)).toBeCloseTo(
      DEFAULT_PLAYER_TUNING.walkSpeed * DEFAULT_PLAYER_TUNING.crouchSpeedScale,
      5
    );

    // Sprinting is a standing stance: crouched + run must not beat crouch-walking.
    const crouchedSprint = run(new PlayerController(new FakePhysics(), vec3(0, 0, 0)), 120, {
      ...NEUTRAL,
      moveZ: 1,
      crouch: true,
      run: true
    });
    expect(horizontal(crouchedSprint)).toBeCloseTo(horizontal(crouched), 6);
  });

  it('refuses to stand up under low geometry and stays crouched', () => {
    const physics = new FakePhysics();
    // 1.4 m of headroom: the 1.15 m crouch fits, the 1.7 m stand does not.
    physics.blockingHeight = 1.4;
    const controller = new PlayerController(physics, vec3(0, 0, 0));

    controller.step(DT, { ...NEUTRAL, crouch: true });
    expect(controller.snapshot().crouched).toBe(true);

    // Key released, but standing is not legal here: the player stays low.
    const held = run(controller, 30, NEUTRAL);
    expect(held.crouched).toBe(true);
    expect(physics.lastCapsule?.height).toBe(DEFAULT_PLAYER_TUNING.crouchCapsule.height);

    // Out from under the beam: the next step stands the player up again.
    physics.blockingHeight = 0;
    const stood = controller.step(DT, NEUTRAL);
    expect(stood.crouched).toBe(false);
    expect(physics.lastCapsule?.height).toBe(DEFAULT_PLAYER_TUNING.capsule.height);
  });

  it('disallows hopping while crouched (STANCE_SPECS), and a teleport clears the stance', () => {
    const physics = new FakePhysics();
    const controller = new PlayerController(physics, vec3(0, 0, 0));

    const attempt = controller.step(DT, { ...NEUTRAL, crouch: true, jump: true });
    expect(attempt.velocity.y).toBeLessThan(0);
    expect(attempt.stance).toBe('crouch');

    controller.teleport(vec3(3, 0, 3));
    expect(controller.snapshot().crouched).toBe(false);
    expect(controller.snapshot().stance).toBe('stand');
  });
});

describe('PlayerController — state hygiene and determinism', () => {
  it('clamps an invalid dt to the default fixed step', () => {
    const input = { ...NEUTRAL, moveZ: 1 };
    const invalid = new PlayerController(new FakePhysics(), vec3(0, 0, 0)).step(
      Number.NaN,
      input
    );
    const zero = new PlayerController(new FakePhysics(), vec3(0, 0, 0)).step(0, input);
    const reference = new PlayerController(new FakePhysics(), vec3(0, 0, 0)).step(DT, input);

    expect(Number.isFinite(invalid.position.x)).toBe(true);
    expect(invalid.position.z).toBeCloseTo(reference.position.z, 12);
    expect(zero.position.z).toBeCloseTo(reference.position.z, 12);
  });

  it('produces identical states for identical input sequences', () => {
    const sequence: PlayerStepInput[] = [
      { ...NEUTRAL, moveZ: 1 },
      { ...NEUTRAL, moveZ: 1, moveX: 1 },
      { ...NEUTRAL, moveX: 1, run: true },
      NEUTRAL,
      { ...NEUTRAL, moveZ: 1, run: true }
    ];

    const first = new PlayerController(new FakePhysics(), vec3(0, 0, 0));
    const second = new PlayerController(new FakePhysics(), vec3(0, 0, 0));

    const firstStates = sequence.map((input) => first.step(DT, input));
    const secondStates = sequence.map((input) => second.step(DT, input));

    expect(firstStates).toEqual(secondStates);
  });

  it('teleports instantly, zeroing velocity and grounding', () => {
    const physics = new FakePhysics();
    const controller = new PlayerController(physics, vec3(0, 0, 0));
    run(controller, 30, { ...NEUTRAL, moveZ: 1 });

    controller.teleport(vec3(5, 2, 3));
    const state = controller.snapshot();

    expect(state.position).toEqual({ x: 5, y: 2, z: 3 });
    expect(state.speed).toBe(0);
    expect(state.grounded).toBe(false);
    expect(state.groundY).toBe(2);
  });
});

describe('PlayerController — GOD-MODE ADR-019 hop', () => {
  it('hops once on a grounded Space edge and leaves grounded immediately without crushing velocity', () => {
    const physics = new FakePhysics();
    const controller = new PlayerController(physics, vec3(0, 0, 0));

    // Grounded press this step: velocity becomes jumpSpeed and player leaves ground.
    const press = controller.step(DT, { ...NEUTRAL, jump: true });
    expect(press.velocity.y).toBeCloseTo(4.6, 5);
    expect(press.grounded).toBe(false);
    expect(press.jumpPhase).toBe('takeoff');

    // The next step applies gravity instead of crushing jumpSpeed down to -1 before moving.
    const after = controller.step(DT, NEUTRAL);
    expect(after.velocity.y).toBeCloseTo(4.6 - 16 * DT, 5);
    // FakePhysics still reports supported=true, so the player re-grounds on that probe.
    expect(after.grounded).toBe(true);

    // Once re-grounded, the grounded stick clamps on the subsequent step.
    const stick = controller.step(DT, NEUTRAL);
    expect(stick.velocity.y).toBeCloseTo(-1, 6);
    expect(stick.grounded).toBe(true);
  });

  it('seeds the buffer only when Space is pressed while airborne with no assist open', () => {
    const physics = new FakePhysics();
    physics.supported = false;
    const controller = new PlayerController(physics, vec3(0, 10, 0));

    // Fall back onto a ledge first so the test starts from a known grounded state.
    physics.supported = true;
    const onLedge = controller.step(DT, NEUTRAL);
    expect(onLedge.grounded).toBe(true);

    // Step off the ledge.
    physics.supported = false;
    const justLeft = controller.step(DT, NEUTRAL);
    expect(justLeft.grounded).toBe(false);

    // One step later, coyote is still open, so an airborne press fires once (coyote), not seeds.
    const coyotePress = controller.step(DT, { ...NEUTRAL, jump: true });
    expect(coyotePress.velocity.y).toBeCloseTo(4.6, 5);
  });

  it('does not hop after the coyote window has closed, and seeds the buffer instead', () => {
    const physics = new FakePhysics();
    physics.supported = false;
    const controller = new PlayerController(physics, vec3(0, 10, 0));

    // Leave the ledge and fall well past the coyote window (0.12 s).
    // 120 steps at 1/30 s = 4 s of fall, far past the coyote window.
    run(controller, 120, NEUTRAL);
    expect(controller.snapshot().grounded).toBe(false);

    // Pressing Space with no coyote/buffer open seeds the buffer, it does not hop.
    const pressed = controller.step(DT, { ...NEUTRAL, jump: true });
    expect(pressed.velocity.y).toBeCloseTo(-14, 4);
    expect(pressed.grounded).toBe(false);
  });

  it('fires once when a buffered jump lands inside the buffer window', () => {
    const physics = new FakePhysics();
    physics.supported = false;
    const controller = new PlayerController(physics, vec3(0, 10, 0));

    // Fall long enough for the coyote window to close AND velocity to reach terminal.
    // 30 steps at 1/30 s = 1 s: far past the 0.12 s coyote window and past the ~27 steps needed for terminal -14.
    run(controller, 30, NEUTRAL);
    expect(controller.snapshot().grounded).toBe(false);
    expect(controller.snapshot().velocity.y).toBeCloseTo(-14, 4);

    // Press Space while airborne with no assist open: seeds the buffer (0.15 s), no hop.
    controller.step(DT, { ...NEUTRAL, jump: true });
    expect(controller.snapshot().grounded).toBe(false);
    expect(controller.snapshot().velocity.y).toBeCloseTo(-14, 4);

    // Land inside the buffer window: the land step fires the buffered hop and leaves ground.
    physics.supported = true;
    const landed = controller.step(DT, NEUTRAL);
    expect(landed.grounded).toBe(false);
    expect(landed.velocity.y).toBeCloseTo(4.6, 5);
    expect(landed.jumpPhase).toBe('takeoff');
  });

  it('does not fire when a buffered jump lands after the buffer window', () => {
    const physics = new FakePhysics();
    physics.supported = false;
    const controller = new PlayerController(physics, vec3(0, 10, 0));

    // Fall long enough for the coyote window to close AND velocity to reach terminal.
    run(controller, 30, NEUTRAL);
    expect(controller.snapshot().grounded).toBe(false);
    expect(controller.snapshot().velocity.y).toBeCloseTo(-14, 4);

    // Press Space while airborne with no assist open: seeds the buffer (0.15 s), no hop.
    controller.step(DT, { ...NEUTRAL, jump: true });
    expect(controller.snapshot().grounded).toBe(false);
    expect(controller.snapshot().velocity.y).toBeCloseTo(-14, 4);

    // Fall long enough that the buffer expires before landing (0.15 s).
    // 120 steps at 1/30 s = 4 s, far past the buffer window.
    run(controller, 120, NEUTRAL);

    // Land after the buffer window: no hop fires (buffer expired), and the landing step
    // damps the terminal fall to the grounded-stick speed (the floor catches you),
    // so the land step and the step after both read the grounded-stick velocity.
    physics.supported = true;
    const landed = controller.step(DT, NEUTRAL);
    expect(landed.grounded).toBe(true);
    expect(landed.velocity.y).toBeCloseTo(-1, 6);
    const after = controller.step(DT, NEUTRAL);
    expect(after.grounded).toBe(true);
    expect(after.velocity.y).toBeCloseTo(-1, 6);
  });
});

describe('PlayerController — extreme and non-finite movement intent', () => {
  it('normalises huge finite intent and ignores non-finite intent without poisoning velocity', () => {
    const physics = new FakePhysics();
    const controller = new PlayerController(physics, vec3(0, 0, 0));

    // Huge finite moveX overflows intentX^2 under Math.sqrt, collapsing intent to zero.
    const huge = controller.step(DT, { ...NEUTRAL, moveX: 1e200, moveZ: 0 });
    expect(Number.isFinite(huge.velocity.x)).toBe(true);
    expect(huge.velocity.x).toBeGreaterThan(0);

    // Non-finite moveX must be ignored (decelerate cleanly) instead of producing NaN velocity.
    const inf = controller.step(DT, { ...NEUTRAL, moveX: Number.POSITIVE_INFINITY, moveZ: 0 });
    expect(Number.isFinite(inf.velocity.x)).toBe(true);
    expect(Number.isFinite(physics.lastDisplacement.x)).toBe(true);
    expect(inf.velocity.x).toBeLessThan(huge.velocity.x);

    const nan = controller.step(DT, { ...NEUTRAL, moveX: Number.NaN, moveZ: 0 });
    expect(Number.isFinite(nan.velocity.x)).toBe(true);
    expect(Number.isFinite(physics.lastDisplacement.x)).toBe(true);
    expect(nan.velocity.x).toBeLessThan(inf.velocity.x);
  });

  it('ignores non-finite nudge, teleport, and setSpawn coordinates', () => {
    const physics = new FakePhysics();
    const controller = new PlayerController(physics, vec3(1, 0, 2));
    controller.step(DT, NEUTRAL);
    const beforeCalls = physics.calls;
    const beforePos = controller.snapshot().position;

    controller.nudge(vec3(Number.NaN, 0, 0));
    controller.nudge(vec3(0, 0, Number.POSITIVE_INFINITY));
    expect(physics.calls).toBe(beforeCalls);
    expect(controller.snapshot().position).toEqual(beforePos);

    controller.teleport(vec3(Number.NaN, 5, 0));
    expect(controller.snapshot().position).toEqual(beforePos);
    expect(controller.snapshot().groundY).toBe(beforePos.y);

    controller.setSpawn(vec3(Number.POSITIVE_INFINITY, 0, 0));
    // Force sanitizer fallback via a poisoned physics response.
    physics.moveAndSlide = (_feet, _disp, _spec, out) => {
      out.x = Number.NaN;
      out.y = Number.NaN;
      out.z = Number.NaN;
      return { position: out, hitWall: false, hitHead: false, supported: true, groundY: 0 };
    };
    const recovered = controller.step(DT, NEUTRAL);
    expect(recovered.position).toEqual({ x: 1, y: 0, z: 2 });
  });

  it('clears jump buffer, coyote time, and cooldown across teleport', () => {
    const physics = new FakePhysics();
    physics.supported = false;
    const controller = new PlayerController(physics, vec3(0, 10, 0));

    // Fall past coyote window and seed a jump buffer while airborne.
    run(controller, 30, NEUTRAL);
    controller.step(DT, { ...NEUTRAL, jump: true });

    // Teleport to a fresh spawn floor: the stale buffer must not fire on landing.
    // On the first step after teleport, velocity starts at 0 so gravity alone yields -g*dt.
    controller.teleport(vec3(5, 0, 5));
    physics.supported = true;
    const landed = controller.step(DT, NEUTRAL);
    expect(landed.grounded).toBe(true);
    expect(landed.velocity.y).toBeCloseTo(-DEFAULT_PLAYER_TUNING.gravity * DT, 6);

    // Teleport onto a new spot and confirm no stale cooldown blocks a fresh grounded hop.
    physics.supported = false;
    controller.teleport(vec3(5, 10, 5));
    physics.supported = true;
    const hopped = controller.step(DT, { ...NEUTRAL, jump: true });
    expect(hopped.velocity.y).toBeCloseTo(DEFAULT_PLAYER_TUNING.jumpSpeed, 5);
  });
});
