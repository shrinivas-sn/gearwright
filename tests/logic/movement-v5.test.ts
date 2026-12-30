import { describe, expect, it } from 'vitest';

import { KinematicPhysics } from '../../src/adapters/kinematic-physics.ts';
import {
  chestRightFromTwist,
  clampHeadLookAngles,
  clampOutsideTorsoForStance
} from '../../src/core/arm-ik.ts';
import {
  createLocomotionBlendState,
  sampleLocomotionBlend
} from '../../src/core/character-clips.ts';
import { GaitDriver } from '../../src/core/character-pose.ts';
import {
  STANCE_SPECS,
  stanceEyeHeight,
  stanceSpeedScale,
  stanceWeaponHeight,
  torsoClearanceFor
} from '../../src/core/stance.ts';
import { vec3, type Vec3 } from '../../src/core/vec3.ts';
import { createWeaponMount, resolveWeaponMount } from '../../src/core/weapon-mount.ts';
import { CameraRig } from '../../src/gameplay/camera-rig.ts';
import { FootGrounding } from '../../src/gameplay/foot-grounding.ts';
import { InputSystem, neutralSample } from '../../src/gameplay/input-system.ts';
import { PlayerController, type PlayerStepInput } from '../../src/gameplay/player-controller.ts';
import type {
  CapsuleSpec,
  InteractionHit,
  MoveResult,
  PhysicsPort,
  RayHit,
  StaticCollider
} from '../../src/ports/physics-port.ts';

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

class CountingRayPhysics implements PhysicsPort {
  readonly kind = 'counting-fake';
  rayCalls = 0;
  moveAndSlide(feet: Vec3, displacement: Vec3, _spec: CapsuleSpec, out: Vec3): MoveResult {
    out.x = feet.x + displacement.x;
    out.y = feet.y + displacement.y;
    out.z = feet.z + displacement.z;
    return { position: out, hitWall: false, hitHead: false, supported: true, groundY: out.y };
  }
  castRay(origin: Vec3): RayHit | null {
    this.rayCalls += 1;
    return { distance: 0.9, point: vec3(origin.x, 0, origin.z), normal: vec3(0, 1, 0) };
  }
  castSphere(): RayHit | null { return null; }
  isPoseValid(): boolean { return true; }
  setStaticColliders(): void {}
  setCarryableColliders(): void {}
  setSocketVolumes(): void {}
  overlapSocketVolumes(): ReadonlyArray<string> { return []; }
  setInteractableVolumes(): void {}
  queryInteractionRay(): ReadonlyArray<InteractionHit> { return []; }
  isBoxBlocked(): boolean { return false; }
  dispose(): void {}
}

describe('v5.0.0 — zero idle walk-leak & horizontal gait', () => {
  it('reports horizontalSpeed = 0 and speed = 0 while standing grounded despite stick velocity', () => {
    const phys = new KinematicPhysics();
    phys.setStaticColliders([box([-10, -1, -10], [10, 0, 10])]);
    const pc = new PlayerController(phys, vec3(0, 0.002, 0));
    let s = pc.step(DT, NEUTRAL);
    for (let i = 0; i < 10; i += 1) s = pc.step(DT, NEUTRAL);
    expect(s.grounded).toBe(true);
    expect(s.velocity.y).toBeLessThan(0); // grounded stick active
    expect(s.horizontalSpeed).toBe(0);
    expect(s.speed).toBe(0);
    expect(s.moveLocalX).toBe(0);
    expect(s.moveLocalZ).toBe(0);
  });

  it('keeps horizontalSpeed = 0 during vertical freefall', () => {
    const phys = new KinematicPhysics();
    phys.setStaticColliders([box([-10, -1, -10], [10, 0, 10])]);
    const pc = new PlayerController(phys, vec3(0, 10, 0));
    let s = pc.step(DT, NEUTRAL);
    for (let i = 0; i < 20; i += 1) s = pc.step(DT, NEUTRAL);
    expect(s.grounded).toBe(false);
    expect(s.verticalVelocity).toBeLessThan(-5);
    expect(s.horizontalSpeed).toBe(0);
    expect(s.airTime).toBeGreaterThan(0.5);
    expect(s.jumpPhase).toBe('fall');
  });

  it('advances GaitDriver forward on walk and backward on backpedal, never on zero horiz', () => {
    const g = new GaitDriver();
    g.advanceHorizontal(0, DT, 0.5, 1);
    expect(g.phase).toBe(0);
    g.advanceHorizontal(0.2, DT, 0.5, 1);
    const fwdPhase = g.phase;
    expect(fwdPhase).toBeGreaterThan(0);
    g.advanceHorizontal(0.2, DT, 0.5, -1);
    expect(g.phase).toBeCloseTo(0, 6);
  });
});

describe('v5.0.0 — 2D directional locomotion & state-machine blendspace', () => {
  const sumLower = (w: ReturnType<typeof createLocomotionBlendState>['lower']): number =>
    w.idle + w.fwd + w.back + w.left + w.right + w.jog + w.sprint +
    w.crouchIdle + w.crouchFwd + w.crouchBack + w.crouchLeft + w.crouchRight +
    w.proneIdle + w.proneCrawl + w.jumpStart + w.fall + w.land + w.vault + w.turnL + w.turnR;

  it('keeps idle = 1.0 when horizontalSpeed = 0 even with stick velocity', () => {
    const out = createLocomotionBlendState();
    sampleLocomotionBlend({
      horizontalSpeed: 0,
      walkSpeed: 4,
      runSpeed: 8,
      moveLocalX: 0,
      moveLocalZ: 0,
      stance: 'stand',
      grounded: true,
      verticalVelocity: -1,
      airTime: 0,
      vaulting: false,
      landDip: 0,
      turnRate: 0
    }, out);
    expect(out.primary).toBe('idle');
    expect(out.lower.idle).toBe(1);
    expect(out.lower.fwd).toBe(0);
    expect(sumLower(out.lower)).toBeCloseTo(1, 9);
  });

  it('blends 4-way strafe/backpedal, forward sprint cone, crouch, prone, air, vault & turn', () => {
    const out = createLocomotionBlendState();
    // Right strafe walk
    sampleLocomotionBlend({
      horizontalSpeed: 3.4, walkSpeed: 4, runSpeed: 8, moveLocalX: 1, moveLocalZ: 0,
      stance: 'stand', grounded: true, verticalVelocity: 0, airTime: 0, vaulting: false, landDip: 0, turnRate: 0
    }, out);
    expect(out.lower.right).toBeGreaterThan(0.7);
    expect(out.lower.sprint).toBe(0);
    expect(sumLower(out.lower)).toBeCloseTo(1, 9);

    // Sideways speed above walk never triggers sprint (forward-cone only!)
    sampleLocomotionBlend({
      horizontalSpeed: 8, walkSpeed: 4, runSpeed: 8, moveLocalX: -1, moveLocalZ: 0,
      stance: 'stand', grounded: true, verticalVelocity: 0, airTime: 0, vaulting: false, landDip: 0, turnRate: 0
    }, out);
    expect(out.lower.left).toBeCloseTo(1, 6);
    expect(out.lower.sprint).toBe(0);

    // Forward sprint
    sampleLocomotionBlend({
      horizontalSpeed: 8, walkSpeed: 4, runSpeed: 8, moveLocalX: 0, moveLocalZ: 1,
      stance: 'stand', grounded: true, verticalVelocity: 0, airTime: 0, vaulting: false, landDip: 0, turnRate: 0
    }, out);
    expect(out.primary).toBe('sprint');
    expect(out.lower.sprint).toBeCloseTo(1, 6);

    // Prone idle vs crawl
    sampleLocomotionBlend({
      horizontalSpeed: 0, walkSpeed: 4, runSpeed: 8, moveLocalX: 0, moveLocalZ: 0,
      stance: 'prone', grounded: true, verticalVelocity: -1, airTime: 0, vaulting: false, landDip: 0, turnRate: 0
    }, out);
    expect(out.primary).toBe('proneIdle');
    expect(out.lower.proneIdle).toBe(1);

    // Crouch move
    sampleLocomotionBlend({
      horizontalSpeed: 2.2, walkSpeed: 4, runSpeed: 8, moveLocalX: 0, moveLocalZ: -1,
      stance: 'crouch', grounded: true, verticalVelocity: 0, airTime: 0, vaulting: false, landDip: 0, turnRate: 0
    }, out);
    expect(out.primary).toBe('crouchMove');
    expect(out.lower.crouchBack).toBeCloseTo(1, 6);

    // Jump takeoff vs fall
    sampleLocomotionBlend({
      horizontalSpeed: 2, walkSpeed: 4, runSpeed: 8, moveLocalX: 0, moveLocalZ: 1,
      stance: 'stand', grounded: false, verticalVelocity: 4, airTime: 0.05, vaulting: false, landDip: 0, turnRate: 0
    }, out);
    expect(out.primary).toBe('jumpStart');
    expect(sumLower(out.lower)).toBeCloseTo(1, 9);

    sampleLocomotionBlend({
      horizontalSpeed: 2, walkSpeed: 4, runSpeed: 8, moveLocalX: 0, moveLocalZ: 1,
      stance: 'stand', grounded: false, verticalVelocity: -4, airTime: 0.4, vaulting: false, landDip: 0, turnRate: 0
    }, out);
    expect(out.primary).toBe('fall');
    expect(sumLower(out.lower)).toBeCloseTo(1, 9);

    // Stationary turn-in-place
    sampleLocomotionBlend({
      horizontalSpeed: 0, walkSpeed: 4, runSpeed: 8, moveLocalX: 0, moveLocalZ: 0,
      stance: 'stand', grounded: true, verticalVelocity: 0, airTime: 0, vaulting: false, landDip: 0, turnRate: 3
    }, out);
    expect(out.primary).toBe('turnLeft');
    expect(out.lower.turnL).toBeGreaterThan(0.5);
    expect(sumLower(out.lower)).toBeCloseTo(1, 9);

    // Upper-body overlays
    sampleLocomotionBlend({
      horizontalSpeed: 2, walkSpeed: 4, runSpeed: 8, moveLocalX: 0, moveLocalZ: 1,
      stance: 'stand', grounded: true, verticalVelocity: 0, airTime: 0, vaulting: false, landDip: 0, turnRate: 0,
      adsBlend: 0.75, reloading: true, firing: true, freeLook: true, lean: -1
    }, out);
    expect(out.upper).toEqual({ aim: 0.75, carry: 0, reload: 1, fire: 1, freeLook: 1, lean: -1 });
  });
});

describe('v5.0.0 — smooth stance transitions & torso clearance', () => {
  it('interpolates eyeHeight, weaponHeight & speedScale monotonically with zero pop', () => {
    expect(stanceEyeHeight('stand', 'prone', 0)).toBe(STANCE_SPECS.stand.eyeHeight);
    expect(stanceEyeHeight('stand', 'prone', 1)).toBe(STANCE_SPECS.prone.eyeHeight);
    expect(stanceWeaponHeight('crouch', 'prone', 0.5)).toBeCloseTo(
      (STANCE_SPECS.crouch.weaponHeight + STANCE_SPECS.prone.weaponHeight) / 2,
      5
    );
    expect(stanceSpeedScale('stand', 'prone', 0.5)).toBeGreaterThan(STANCE_SPECS.prone.speedScale);
    expect(stanceSpeedScale('stand', 'prone', 0.5)).toBeLessThan(STANCE_SPECS.stand.speedScale);
    expect(torsoClearanceFor('prone').minHeight).toBeLessThan(0.1);
  });

  it('pushes hands out of crouch and prone torsos (never disabled below 0.8 m)', () => {
    const out = { x: 0, y: 0, z: 0 };
    const moved = clampOutsideTorsoForStance(
      vec3(0, 0, 0), 1, 0, vec3(0, 0.2, 0), 'prone', out
    );
    expect(moved).toBe(true);
    expect(Math.abs(out.x) >= 0.22 - 1e-6 || out.z <= -0.14 + 1e-6 || out.z >= 0.58 - 1e-6).toBe(true);
  });

  it('rotates elbow pole right axis with chest twist and clamps head look angles', () => {
    const r = chestRightFromTwist(1, 0, Math.PI / 2, { x: 0, z: 0 });
    expect(r.x).toBeCloseTo(0, 5);
    expect(r.z).toBeCloseTo(-1, 5);
    const h = clampHeadLookAngles(2.5, -1.2, 1.1, 0.65, { yaw: 0, pitch: 0 });
    expect(h.yaw).toBeCloseTo(1.1, 5);
    expect(h.pitch).toBeCloseTo(-0.65, 5);
  });

  it('ramps weaponHeight smoothly across stand -> prone instead of instant 1.16 m pop', () => {
    const phys = new KinematicPhysics();
    phys.setStaticColliders([box([-10, -1, -10], [10, 0, 10])]);
    const pc = new PlayerController(phys, vec3(0, 0.002, 0));
    const start = pc.step(DT, NEUTRAL);
    const first = pc.step(DT, { ...NEUTRAL, prone: true });
    expect(first.weaponHeight).toBeLessThan(start.weaponHeight);
    expect(first.weaponHeight).toBeGreaterThan(STANCE_SPECS.prone.weaponHeight + 0.5);
    const mount = resolveWeaponMount(
      { eye: vec3(0, 1, 3), target: vec3(0, 1, -5) },
      { position: first.position, facingYaw: 0, crouched: first.crouched, prone: first.prone, weaponHeight: first.weaponHeight },
      createWeaponMount()
    );
    expect(mount.muzzle.y).toBeCloseTo(first.position.y + first.weaponHeight, 5);
  });
});

describe('v5.0.0 — directional sprint lock, air control & turn rates', () => {
  it('blocks sideways/backpedal sprint when torso facing is locked (ADS / carry / fire)', () => {
    const phys = new KinematicPhysics();
    phys.setStaticColliders([box([-20, -1, -20], [20, 0, 20])]);
    const pc = new PlayerController(phys, vec3(0, 0.002, 0));
    let s = pc.step(DT, NEUTRAL);
    for (let i = 0; i < 30; i += 1) {
      s = pc.step(DT, { ...NEUTRAL, moveX: 1, run: true, faceYaw: 0 });
    }
    expect(s.horizontalSpeed).toBeLessThanOrEqual(4.0 * 0.86);
    expect(s.moveLocalX).toBeGreaterThan(0.7);
  });

  it('reduces acceleration while airborne compared to grounded', () => {
    const phys = new KinematicPhysics();
    phys.setStaticColliders([box([-20, -1, -20], [20, 0, 20])]);
    const gPc = new PlayerController(phys, vec3(0, 0.002, 0));
    const aPc = new PlayerController(phys, vec3(0, 10, 0));
    gPc.step(DT, NEUTRAL);
    const g = gPc.step(DT, { ...NEUTRAL, moveZ: 1 });
    const a = aPc.step(DT, { ...NEUTRAL, moveZ: 1 });
    expect(a.horizontalSpeed).toBeLessThan(g.horizontalSpeed * 0.6);
  });

  it('turns slower when prone than standing', () => {
    const phys = new KinematicPhysics();
    phys.setStaticColliders([box([-20, -1, -20], [20, 0, 20])]);
    const standPc = new PlayerController(phys, vec3(0, 0.002, 0));
    const pronePc = new PlayerController(phys, vec3(0, 0.002, 0));
    pronePc.step(DT, { ...NEUTRAL, prone: true });
    const s = standPc.step(DT, { ...NEUTRAL, faceYaw: Math.PI / 2 });
    const p = pronePc.step(DT, { ...NEUTRAL, prone: true, faceYaw: Math.PI / 2 });
    expect(Math.abs(p.facingYaw)).toBeLessThan(Math.abs(s.facingYaw));
  });
});

describe('v5.0.0 — CameraRig free-look separation & previewPose parity', () => {
  it('excludes freeLook from aimPoseInto so AltLeft never drags the weapon', () => {
    const phys = new KinematicPhysics();
    phys.setStaticColliders([box([-20, -1, -20], [20, 0, 20])]);
    const rig = new CameraRig(phys);
    rig.step(DT, {
      lookDeltaX: 0, lookDeltaY: 0, player: { position: vec3(0, 0, 0), facingYaw: 0 },
      mode: 'follow', idleTime: 0, stance: 'prone', groundY: 0
    });
    const baseAim = rig.aimPoseInto({ eye: vec3(), target: vec3() });
    // Rotate 1.5 rad (~86°) with freeLook active (no 2*PI wrap).
    for (let i = 0; i < 6; i += 1) {
      rig.step(DT, {
        lookDeltaX: 30, lookDeltaY: 15, player: { position: vec3(0, 0, 0), facingYaw: 0 },
        mode: 'follow', idleTime: 0, freeLook: true, stance: 'prone', groundY: 0
      });
    }
    const afterAim = rig.aimPoseInto({ eye: vec3(), target: vec3() });
    expect(afterAim.eye.x).toBeCloseTo(baseAim.eye.x, 4);
    expect(afterAim.eye.z).toBeCloseTo(baseAim.eye.z, 4);
    expect(Math.abs(rig.currentFreeLookYaw)).toBeGreaterThan(0.5);
  });

  it('matches step() eye height in previewPoseInto when prone near a wall (includes closeLift)', () => {
    const phys = new KinematicPhysics();
    phys.setStaticColliders([
      box([-20, -1, -20], [20, 0, 20]),
      box([-5, 0, 0.8], [5, 3, 1.2])
    ]);
    const rig = new CameraRig(phys);
    let pose = rig.step(DT, {
      lookDeltaX: 0, lookDeltaY: 0, player: { position: vec3(0, 0, 0), facingYaw: 0 },
      mode: 'follow', idleTime: 0, stance: 'prone', groundY: 0
    });
    for (let i = 0; i < 30; i += 1) {
      pose = rig.step(DT, {
        lookDeltaX: 0, lookDeltaY: 0, player: { position: vec3(0, 0, 0), facingYaw: 0 },
        mode: 'follow', idleTime: 0, stance: 'prone', groundY: 0
      });
    }
    const preview = rig.previewPoseInto(
      { anchor: pose.target, pendingLookX: 0, pendingLookY: 0, dt: DT },
      { eye: vec3(), target: vec3(), fov: 60, roll: 0 }
    );
    expect(Math.abs(preview.eye.y - pose.eye.y)).toBeLessThan(0.01);
  });
});

describe('v5.0.0 — FootGrounding dirty cache & InputSystem prone-preserve', () => {
  it('skips redundant raycasts when stationary (cache: true) or skip=true', () => {
    const phys = new CountingRayPhysics();
    const fg = new FootGrounding(phys);
    fg.step(vec3(0, 0, 0), 0, { cache: true });
    expect(phys.rayCalls).toBe(2);
    fg.step(vec3(0.001, 0, 0.001), 0.002, { cache: true });
    expect(phys.rayCalls).toBe(2); // cache hit!
    fg.step(vec3(0.2, 0, 0), 0, { cache: true });
    expect(phys.rayCalls).toBe(4); // moved -> re-probed
    fg.step(vec3(0.5, 0, 0), 0, { cache: true, skip: true });
    expect(phys.rayCalls).toBe(4); // skipped when prone/airborne
    expect(fg.leftGroundY).toBeNull();
  });

  it('preserves prone latch when entering Manipulation context', () => {
    const input = new InputSystem();
    expect(input.sample(neutralSample({ pressed: new Set(['KeyZ']), held: new Set(['KeyZ']) }), 0).prone).toBe(true);
    input.setContext('Manipulation');
    expect(input.sample(neutralSample(), 33).prone).toBe(true);
  });

  it('executes a full multi-step jump arc (grounded=false, apex, fall, land) with real KinematicPhysics', () => {
    const phys = new KinematicPhysics();
    phys.setStaticColliders([box([-10, -1, -10], [10, 0, 10])]);
    const pc = new PlayerController(phys, vec3(0, 0.002, 0));

    // Settle onto the floor first.
    let s = pc.step(DT, NEUTRAL);
    for (let i = 0; i < 5; i += 1) s = pc.step(DT, NEUTRAL);
    expect(s.grounded).toBe(true);
    expect(s.position.y).toBeCloseTo(0, 2);

    // Press Space for one step: must enter takeoff with grounded = false immediately.
    const takeoff = pc.step(DT, { ...NEUTRAL, jump: true });
    expect(takeoff.grounded).toBe(false);
    expect(takeoff.velocity.y).toBeCloseTo(4.6, 5);
    expect(takeoff.jumpPhase).toBe('takeoff');

    // Step through the arc; holding/re-pressing Space during early air time must NOT double-jump.
    let maxY = takeoff.position.y;
    let sawAirborne = false;
    let sawApex = false;
    let sawFall = false;
    for (let i = 0; i < 35; i += 1) {
      s = pc.step(DT, i === 1 ? { ...NEUTRAL, jump: true } : NEUTRAL);
      if (i === 1) {
        // Must not reset velocity back to jumpSpeed via coyote window right after takeoff.
        expect(s.velocity.y).toBeLessThan(4.5);
      }
      if (!s.grounded && s.position.y > 0.1) sawAirborne = true;
      if (s.position.y > maxY) maxY = s.position.y;
      if (s.jumpPhase === 'apex') sawApex = true;
      if (s.jumpPhase === 'fall') sawFall = true;
    }

    expect(sawAirborne).toBe(true);
    expect(maxY).toBeGreaterThan(0.5);
    expect(sawApex).toBe(true);
    expect(sawFall).toBe(true);
    expect(s.grounded).toBe(true);
    expect(s.position.y).toBeCloseTo(0, 2);
    expect(s.velocity.y).toBeCloseTo(-1, 5);
  });

  it('bounces cleanly into a real jump arc on a buffered landing with KinematicPhysics', () => {
    const phys = new KinematicPhysics();
    phys.setStaticColliders([box([-10, -1, -10], [10, 0, 10])]);
    const pc = new PlayerController(phys, vec3(0, 2.0, 0));

    // Fall until just above the floor (past coyote window), then seed jump buffer.
    let s = pc.step(DT, NEUTRAL);
    for (let i = 0; i < 13; i += 1) s = pc.step(DT, NEUTRAL);
    expect(s.grounded).toBe(false);
    expect(s.position.y).toBeGreaterThan(0.05);

    let maxBounceY = 0;
    let bounced = false;
    let landedAfterBounce = false;
    s = pc.step(DT, { ...NEUTRAL, jump: true });
    for (let i = 0; i < 40; i += 1) {
      s = pc.step(DT, NEUTRAL);
      if (!bounced && !s.grounded && s.velocity.y > 0) {
        bounced = true;
      }
      if (bounced) {
        if (s.position.y > maxBounceY) maxBounceY = s.position.y;
        if (s.grounded) landedAfterBounce = true;
      }
    }

    expect(bounced).toBe(true);
    expect(maxBounceY).toBeGreaterThan(0.4);
    expect(landedAfterBounce).toBe(true);
    expect(s.grounded).toBe(true);
  });
});

describe('v5.2.0 — coyote double-jump guard', () => {
  it('blocks a second airborne jump immediately after a coyote hop', () => {
    const ledgePhys = new KinematicPhysics();
    ledgePhys.setStaticColliders([
      box([-10, -1, -10], [10, 0, 10]),
      box([-1, 0, -1], [1, 2, 1])
    ]);
    const groundedPc = new PlayerController(ledgePhys, vec3(0.95, 2.002, 0));
    let s = groundedPc.step(DT, NEUTRAL);
    expect(s.grounded).toBe(true);
    // Walk right off the platform into the coyote window.
    for (let i = 0; i < 6 && s.grounded; i += 1) {
      s = groundedPc.step(DT, { ...NEUTRAL, moveX: 1 });
    }
    expect(s.grounded).toBe(false);
    const coyoteHop = groundedPc.step(DT, { ...NEUTRAL, jump: true });
    expect(coyoteHop.velocity.y).toBeCloseTo(4.6, 5);
    const secondPress = groundedPc.step(DT, { ...NEUTRAL, jump: true });
    expect(secondPress.velocity.y).toBeLessThan(4.5);
  });
});
