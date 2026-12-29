/**
 * L2 — player locomotion (ARCH §16 + GOD-MODE ADR-019: grounded walk/run/turn +
 * a small utility hop). The controller owns player position/orientation
 * (§12.1) and speaks to the world exclusively through `PhysicsPort`.
 *
 * Deterministic at fixed dt: identical action/state sequences produce identical
 * positions, which later milestones use for replay-style tests (EC-MAN-12).
 *
 * GOD-MODE (ADR-019): the hop is a short, low, locomotion-grade vertical bump —
 * enough to clear low clutter / feel responsive on the workshop floor, never a
 * parkour system. It is edge-triggered (`jump: true` = "pressed this step"),
 * grounded-only, coyote/buffer assisted, and fully deterministic at fixed dt.
 */

import {
  STANCE_SPECS,
  resolveStanceTransition,
  stanceTransitionDuration,
  type Stance
} from '../core/stance.ts';
import {
  vec3,
  vec3Length,
  vec3Sanitize,
  vec3Scale,
  vec3Set,
  type Vec3
} from '../core/vec3.ts';
import type { CapsuleSpec, PhysicsPort } from '../ports/physics-port.ts';

export interface PlayerTuning {
  readonly walkSpeed: number;
  readonly runSpeed: number;
  /** Seconds to reach full speed from rest. */
  readonly accelerationTime: number;
  /** Seconds to stop when input is released. */
  readonly decelerationTime: number;
  /** Capsule spec (feet position, height from feet). */
  readonly capsule: CapsuleSpec;
  /**
   * Stance pass (16/10/2026): the capsule used while crouched. Same feet, a lower
   * top — which is what lets a crouched player pass under low geometry.
   */
  readonly crouchCapsule: CapsuleSpec;
  /** Multiplier on walk speed while crouched (sprinting is unavailable crouched). */
  readonly crouchSpeedScale: number;
  /** v2.0.0: prone capsule (same feet, belly-crawl height). */
  readonly proneCapsule: CapsuleSpec;
  /** Multiplier on walk speed while prone. */
  readonly proneSpeedScale: number;
  /** v2.0.0: PUBG-style directional speed multipliers relative to camera forward. */
  readonly strafeSpeedScale: number;
  readonly backSpeedScale: number;
  /** v2.0.0: contextual vault / mantle bounds (metres above feet). */
  readonly vaultMinHeight: number;
  readonly vaultMaxHeight: number;
  readonly vaultDuration: number;
  readonly gravity: number;
  /** Terminal fall speed. */
  readonly maxFallSpeed: number;
  /** GOD-MODE ADR-019: hop take-off velocity (m/s). ~4.6 clears low clutter. */
  readonly jumpSpeed: number;
  /** Seconds after leaving ground a buffered press still fires. */
  readonly coyoteTime: number;
  /** Seconds a pressed edge is remembered before landing. */
  readonly jumpBufferTime: number;
}

export const DEFAULT_PLAYER_TUNING: PlayerTuning = {
  // Speed pass (16/10/2026, owner request: "the character feels a little bit slow"),
  // tightened again on 19/10/2026 ("not moving smoothly or even fast"). Values are at the
  // top of ARCH §16's workshop range — 4.0 m/s walk, 8.0 m/s sprint — with shorter ramps
  // (55 ms to full speed, 45 ms to stop) so the input is answered on the first two steps
  // instead of easing in. The hazard-telegraph ceiling is still the limit; this is a
  // responsiveness pass, not a shooter-speed one.
  walkSpeed: 4.0,
  runSpeed: 8.0,
  // v3.0.0 movement feel pass: crisp, grounded acceleration and foot-plant stop
  // without the sluggish 110 ms/85 ms drift from v2.0.0 (95% speed in ~185 ms,
  // 95% stop in ~145 ms, clean zero-snap below stop threshold).
  accelerationTime: 0.062,
  decelerationTime: 0.048,
  capsule: { ...STANCE_SPECS.stand.capsule },
  crouchCapsule: { ...STANCE_SPECS.crouch.capsule },
  crouchSpeedScale: STANCE_SPECS.crouch.speedScale,
  proneCapsule: { ...STANCE_SPECS.prone.capsule },
  proneSpeedScale: STANCE_SPECS.prone.speedScale,
  strafeSpeedScale: 0.85,
  backSpeedScale: 0.72,
  vaultMinHeight: 0.42,
  vaultMaxHeight: 1.35,
  vaultDuration: 0.38,
  gravity: 16,
  maxFallSpeed: 14,
  jumpSpeed: 4.6,
  coyoteTime: 0.12,
  jumpBufferTime: 0.15
};

export interface PlayerDynamicState {
  readonly position: Vec3;
  readonly velocity: Vec3;
  readonly facingYaw: number;
  readonly grounded: boolean;
  readonly groundY: number;
  readonly speed: number;
  /** v4.0.0: authoritative stance from `STANCE_SPECS`. */
  readonly stance: Stance;
  /** v4.0.0: 0..1 progress through the active stance transition. */
  readonly stanceBlend: number;
  /** v4.0.0: smoothly interpolated eye/camera target height above feet (m). */
  readonly eyeHeight: number;
  /** Stance pass: true while the crouched capsule is the one being simulated. */
  readonly crouched: boolean;
  /** v2.0.0: true while prone (belly-crawl stance). */
  readonly prone: boolean;
  /** v2.0.0: true while actively vaulting/mantling onto a low ledge. */
  readonly vaulting: boolean;
  /** v2.0.0: 0..1 landing compression dip decaying smoothly after touchdown. */
  readonly landDip: number;
  /**
   * Weapons pass (16/10/2026): the speed this controller calls a *walk*, so a consumer can
   * speak in fractions of it (the weapon layer's moving-bloom term) instead of guessing a
   * number that only the tuning knows.
   */
  readonly walkSpeed: number;
}

/**
 * Camera-relative move intents. `cameraYaw` is the yaw (radians) of the camera's
 * forward direction around Y: intent (0,1) means "away from camera".
 */
export interface PlayerStepInput {
  readonly moveX: number;
  readonly moveZ: number;
  readonly run: boolean;
  readonly cameraYaw: number;
  /**
   * Multiplier on walk/run speed (M3 addition). ARCH §15 gives the Manipulation
   * context a *slow strafe*, so the manipulation layer scales locomotion instead
   * of the player owning a second speed table.
   */
  readonly speedScale?: number | undefined;
  /**
   * GOD-MODE ADR-019: Space was pressed this step. Edge, not hold — a held jump
   * never re-fires; the hop is a single grounded-only vertical bump per press.
   */
  readonly jump: boolean;
  /**
   * Stance pass: crouch is *held*, not toggled (BGMI's PC crouch), so it is plain
   * state with no latch to get out of step with the key. While crouched the player
   * uses `crouchCapsule`, cannot sprint, and walks at `crouchSpeedScale`. Releasing
   * the key only stands the player up where standing is legal.
   */
  readonly crouch: boolean;
  /** v2.0.0: optional prone intent (toggle handled by InputSystem). */
  readonly prone?: boolean | undefined;
  /**
   * Optional yaw (radians) to face even when stationary or strafing (e.g. while carrying a
   * held object placed along `cameraYaw`, so both arms naturally flank it).
   */
  readonly faceYaw?: number | undefined;
}

export class PlayerController {
  private readonly physics: PhysicsPort;
  private readonly tuning: PlayerTuning;
  private readonly position: Vec3;
  private readonly velocity: Vec3;
  private readonly displacement: Vec3;
  private readonly horizontal: Vec3;
  private readonly resolved: Vec3;

  private facingYaw = 0;
  private grounded = false;
  private groundY: number;
  private spawn: Vec3;
  /** Authoritative stance state (stand / crouch / prone) + smooth visual blend. */
  private crouched = false;
  private prone = false;
  private stance: Stance = 'stand';
  private stanceBlend = 1;
  private stanceDuration = 0;
  private stanceFromEye = STANCE_SPECS.stand.eyeHeight;
  private eyeHeight = STANCE_SPECS.stand.eyeHeight;
  private vaultTimer = 0;
  private vaultStart = vec3();
  private vaultEnd = vec3();
  private landDip = 0;

  // GOD-MODE ADR-019 hop state: grounded-only, coyote/buffer assisted, one hop per press.
  private timeSinceGrounded = 0;
  private jumpBuffer = 0;
  private jumpCooldown = 0;

  constructor(physics: PhysicsPort, spawn: Vec3, tuning: Partial<PlayerTuning> = {}) {
    const merged: PlayerTuning = {
      ...DEFAULT_PLAYER_TUNING,
      ...tuning,
      capsule: { ...DEFAULT_PLAYER_TUNING.capsule, ...tuning.capsule },
      crouchCapsule: { ...DEFAULT_PLAYER_TUNING.crouchCapsule, ...tuning.crouchCapsule },
      proneCapsule: { ...DEFAULT_PLAYER_TUNING.proneCapsule, ...tuning.proneCapsule }
    };
    if (!(merged.walkSpeed > 0) || !(merged.runSpeed >= merged.walkSpeed)) {
      throw new RangeError('PlayerController: runSpeed must be >= walkSpeed > 0');
    }
    this.physics = physics;
    this.tuning = merged;
    this.position = vec3(spawn.x, spawn.y, spawn.z);
    this.velocity = vec3();
    this.displacement = vec3();
    this.horizontal = vec3();
    this.resolved = vec3();
    this.spawn = vec3(spawn.x, spawn.y, spawn.z);
    this.groundY = spawn.y;
  }

  step(dt: number, input: PlayerStepInput): PlayerDynamicState {
    const clampedDt = Number.isFinite(dt) && dt > 0 && dt <= 0.25 ? dt : 1 / 30;

    // Sanitize owned state every step: a poisoned value never survives into
    // the next step's math (ARCH §38 pose sanitizer, L2 edition).
    vec3Sanitize(this.position, this.position, this.spawn);
    vec3Sanitize(this.velocity, this.velocity, vec3());

    // Decay landing recovery compression dip.
    if (this.landDip > 0) {
      this.landDip = Math.max(0, this.landDip - clampedDt * 3.8);
    }

    // Active contextual vault / mantle interpolation (deterministic at fixed dt).
    if (this.vaultTimer > 0) {
      this.vaultTimer = Math.max(0, this.vaultTimer - clampedDt);
      const t = 1 - this.vaultTimer / this.tuning.vaultDuration;
      const smooth = t * t * (3 - 2 * t);
      const arc = Math.sin(t * Math.PI) * VAULT_ARC_HEIGHT;
      this.position.x = this.vaultStart.x + (this.vaultEnd.x - this.vaultStart.x) * smooth;
      this.position.z = this.vaultStart.z + (this.vaultEnd.z - this.vaultStart.z) * smooth;
      this.position.y = this.vaultStart.y + (this.vaultEnd.y - this.vaultStart.y) * smooth + arc;
      vec3Set(this.velocity, 0, 0, 0);
      if (this.vaultTimer === 0) {
        this.grounded = true;
        this.groundY = this.vaultEnd.y;
        this.landDip = Math.max(this.landDip, 0.28);
      }
      return this.snapshot();
    }

    // 0. Stance (stand / crouch / prone): resolve capsule *before* motion with mandatory ceiling check.
    const desiredStance: Stance = input.crouch === true
      ? 'crouch'
      : input.prone === true && !input.run && !input.jump
        ? 'prone'
        : 'stand';
    const nextStance = resolveStanceTransition(
      this.stance,
      desiredStance,
      (candidate) => this.physics.isPoseValid(this.position, this.capsuleFor(candidate))
    );
    if (nextStance !== this.stance) {
      // Entering prone near a wall: allow a larger scoot (<= 0.48 m) so pressing Z flush
      // against a wall slides the body inside instead of embedding the head/rifle.
      if (nextStance === 'prone' && this.physics.isProneBoxBlocked?.(this.position, this.facingYaw)) {
        this.tryPronePushback(this.facingYaw, PRONE_ENTER_MAX_PUSHBACK);
      }
      this.beginStanceTransition(nextStance);
    }
    this.advanceStanceBlend(clampedDt);
    const capsule = this.capsuleFor(this.stance);

    // 1. Intent -> camera-relative horizontal direction with PUBG directional ratios.
    const sin = Math.sin(input.cameraYaw);
    const cos = Math.cos(input.cameraYaw);
    const forwardX = -sin;
    const forwardZ = -cos;
    const intentX = forwardX * input.moveZ + cos * input.moveX;
    const intentZ = forwardZ * input.moveZ + -sin * input.moveX;
    const intentLength = Math.hypot(intentX, intentZ);
    const hasIntent = Number.isFinite(intentLength) && intentLength > 1e-6;

    // Sprinting & jumping follow the single stance table.
    const stanceSpec = STANCE_SPECS[this.stance];
    const sprinting = input.run && stanceSpec.allowSprint;
    const stanceScale = this.prone
      ? this.tuning.proneSpeedScale
      : this.crouched
        ? this.tuning.crouchSpeedScale
        : 1;
    // Continuous directional curve (no step jumps across diagonal angles).
    const inputLen = Math.hypot(input.moveX, input.moveZ);
    let dirScale = 1;
    if (hasIntent && !sprinting && Number.isFinite(inputLen) && inputLen > 1e-6) {
      const fwdDot = input.moveZ / inputLen;
      if (fwdDot >= 0) {
        dirScale =
          this.tuning.strafeSpeedScale + (1 - this.tuning.strafeSpeedScale) * fwdDot;
      } else {
        dirScale =
          this.tuning.strafeSpeedScale +
          (this.tuning.strafeSpeedScale - this.tuning.backSpeedScale) * fwdDot;
      }
    }
    const maxSpeed =
      (sprinting ? this.tuning.runSpeed : this.tuning.walkSpeed) *
      stanceScale *
      dirScale *
      clampSpeedScale(input.speedScale);
    if (hasIntent) {
      vec3Set(
        this.horizontal,
        (intentX / intentLength) * maxSpeed,
        0,
        (intentZ / intentLength) * maxSpeed
      );
    } else {
      vec3Set(this.horizontal, 0, 0, 0);
    }

    // 2. Horizontal velocity approaches target with crisp grounded response,
    //    faster counter-strafe reversals, and clean settle to zero (no micro-slide).
    const reversing =
      hasIntent &&
      this.velocity.x * this.horizontal.x + this.velocity.z * this.horizontal.z < -0.1;
    const responseTime = hasIntent
      ? reversing
        ? this.tuning.decelerationTime * 0.72
        : this.tuning.accelerationTime
      : this.tuning.decelerationTime;
    const blend = 1 - Math.exp(-clampedDt / Math.max(responseTime, 1e-4));
    this.velocity.x += (this.horizontal.x - this.velocity.x) * blend;
    this.velocity.z += (this.horizontal.z - this.velocity.z) * blend;
    if (!hasIntent && Math.hypot(this.velocity.x, this.velocity.z) < STOP_EPSILON_SPEED) {
      this.velocity.x = 0;
      this.velocity.z = 0;
    }

    // 3. Face `faceYaw` when explicitly constrained (e.g. holding a part along cameraYaw),
    //    otherwise face the intended travel direction smoothly at a capped turn rate:
    //    no snapping, no stall when reversing through zero velocity, and no wobble
    //    during short deceleration coast-down.
    const hasFaceYaw = input.faceYaw !== undefined && Number.isFinite(input.faceYaw);
    if (hasFaceYaw || hasIntent) {
      const targetYaw = hasFaceYaw ? (input.faceYaw as number) : Math.atan2(-intentX, -intentZ);
      let diff = targetYaw - this.facingYaw;
      while (diff > Math.PI) diff -= Math.PI * 2;
      while (diff < -Math.PI) diff += Math.PI * 2;
      const maxTurn = PLAYER_TURN_RATE * clampedDt;
      const easedTurn = diff * (1 - Math.exp(-clampedDt / PLAYER_TURN_SMOOTH_TIME));
      let nextYaw = this.facingYaw + Math.min(Math.max(easedTurn, -maxTurn), maxTurn);
      while (nextYaw > Math.PI) nextYaw -= Math.PI * 2;
      while (nextYaw < -Math.PI) nextYaw += Math.PI * 2;
      if (this.prone && this.physics.isProneBoxBlocked?.(this.position, nextYaw)) {
        // Wall-safe prone turning: try <= 0.18 m pushback; if still blocked, clamp yaw
        // unless the current yaw is itself blocked (let the player turn clear of a wall).
        if (this.tryPronePushback(nextYaw, PRONE_MAX_PUSHBACK)) {
          this.facingYaw = nextYaw;
        } else if (this.physics.isProneBoxBlocked(this.position, this.facingYaw)) {
          this.facingYaw = nextYaw;
        }
      } else {
        this.facingYaw = nextYaw;
      }
    }

    // 4. Vertical: stick down while supported; otherwise fall with a terminal speed.
    // NOTE: `this.grounded` here is still last step's value (the authoritative update is at 5b),
    // so this branch is the *continuous* effect — it keeps a continuously-supported player from
    // drifting upward and enforces the grounded-stick floor while you were already on the ground.
    // The *landing* damping (killing a fast fall the step you touch down) is applied in the 5b
    // grounded branch, which runs after `this.grounded` is set from `result.supported`.
    if (this.grounded) {
      this.velocity.y = Math.min(0, this.velocity.y);
      if (this.velocity.y > -GROUNDED_STICK_SPEED) this.velocity.y = -GROUNDED_STICK_SPEED;
    } else {
      this.velocity.y = Math.max(
        this.velocity.y - this.tuning.gravity * clampedDt,
        -this.tuning.maxFallSpeed
      );
    }

    // 5. Displacement goes through the port; authoritative motion ends here.
    vec3Scale(this.displacement, this.velocity, clampedDt);
    const result = this.physics.moveAndSlide(
      this.position,
      this.displacement,
      capsule,
      this.resolved
    );

    vec3Sanitize(this.resolved, this.resolved, this.spawn);
    this.position.x = this.resolved.x;
    this.position.y = this.resolved.y;
    this.position.z = this.resolved.z;

    // 5b. GOD-MODE ADR-019: grounded-only hop, edge-triggered with coyote + buffer.
    // The hop reads `result` (the authoritative post-move grounding), so it lives after the
    // port call. It is deterministic at fixed dt.
    //
    // Contract:
    //   - grounded Space edge this step -> hop now.
    //   - airborne Space edge this step while coyote still open -> hop now.
    //   - airborne Space edge this step with nothing open -> seed the buffer for a future landing.
    //   - on landing (was airborne, now grounded) with a live buffer -> fire once this step.
    // The coyote window is real time since leaving the ground, not a position delta (which goes
    // negative after falling past the spawn height). The buffer is real time and counts down every
    // airborne step. A short post-hop cooldown keeps a fake physics that spuriously re-reports
    // `supported` from double-firing the same press.
    const wasGrounded = this.grounded;
    this.grounded = result.supported;
    this.groundY = result.groundY;

    // Landing: was airborne, now grounded. A live buffer fires once on this step,
    // before the grounded/airborne branches clear it.
    const allowJump = stanceSpec.allowJump;
    if (!wasGrounded && this.grounded && this.jumpBuffer > 0 && this.jumpCooldown <= 0 && allowJump) {
      this.velocity.y = this.tuning.jumpSpeed;
      this.jumpBuffer = 0;
      this.jumpCooldown = 1e-3;
    }

    if (this.grounded) {
      // On the ground: refresh the coyote timer and clear any buffer that did not land in time.
      this.timeSinceGrounded = 0;
      this.jumpBuffer = 0;
      this.jumpCooldown = 0;

      // Landing damping: kill a fast fall the step you actually touch down. The continuous
      // grounded-stick branch above used last step's grounding, so a terminal landing would
      // otherwise keep its -14 m/s into the floor on the landing step (the next step is the first
      // one that sees `this.grounded` as true from last step). God-mode ADR-019 is a *utility* hop,
      // not a parkour system, so a hard clamp to the grounded stick on landing is the right shape —
      // it feels like the floor catching you, not a bounce.
      if (this.velocity.y < -GROUNDED_STICK_SPEED) {
        if (!wasGrounded && this.velocity.y < -3.2) {
          this.landDip = Math.min(1, Math.max(this.landDip, (-this.velocity.y - 2.5) / 10));
        }
        this.velocity.y = -GROUNDED_STICK_SPEED;
      }

      if (input.jump && allowJump && this.jumpCooldown <= 0) {
        if (hasIntent && result.hitWall && this.tryStartVault(intentX / intentLength, intentZ / intentLength)) {
          return this.snapshot();
        }
        this.velocity.y = this.tuning.jumpSpeed;
        this.jumpCooldown = 1e-3;
      }
    } else {
      // Airborne: advance the coyote timer in real time.
      this.timeSinceGrounded += clampedDt;
      const coyoteOpen = this.timeSinceGrounded < this.tuning.coyoteTime;

      if (input.jump && allowJump && this.jumpCooldown <= 0) {
        if (coyoteOpen) {
          // Coyote: Space pressed shortly after leaving the ledge.
          this.velocity.y = this.tuning.jumpSpeed;
          this.jumpBuffer = 0;
          this.jumpCooldown = 1e-3;
        } else {
          // Nothing to fire right now: seed the buffer for a future landing.
          // The buffer lives in real time and counts down every airborne step.
          this.jumpBuffer = this.tuning.jumpBufferTime;
        }
      } else if (!input.jump && this.jumpCooldown <= 0 && this.jumpBuffer > 0) {
        // No edge this step: the buffer counts down in real time.
        this.jumpBuffer = Math.max(0, this.jumpBuffer - clampedDt);
      }
    }

    return this.snapshot();
  }

  /** Apply an external displacement (e.g. hazard pushback) through the physics capsule. */
  nudge(delta: Vec3): void {
    if (!isFiniteVec3(delta)) return;
    const capsule = this.prone
      ? this.tuning.proneCapsule
      : this.crouched
        ? this.tuning.crouchCapsule
        : this.tuning.capsule;
    this.physics.moveAndSlide(this.position, delta, capsule, this.resolved);
    vec3Sanitize(this.resolved, this.resolved, this.spawn);
    this.position.x = this.resolved.x;
    this.position.y = this.resolved.y;
    this.position.z = this.resolved.z;
  }

  /** Instantly relocate (spawn / checkpoint respawn); zeroes velocity. */
  teleport(position: Vec3): void {
    if (!isFiniteVec3(position)) return;
    this.position.x = position.x;
    this.position.y = position.y;
    this.position.z = position.z;
    vec3Set(this.velocity, 0, 0, 0);
    this.grounded = false;
    this.groundY = position.y;
    this.timeSinceGrounded = 0;
    this.jumpBuffer = 0;
    this.jumpCooldown = 0;
    // A respawn is a fresh stance: keeping a crouch across a teleport could strand the
    // player crouched in a tight spot they never crouched into.
    this.crouched = false;
    this.prone = false;
    this.stance = 'stand';
    this.stanceBlend = 1;
    this.stanceDuration = 0;
    this.stanceFromEye = STANCE_SPECS.stand.eyeHeight;
    this.eyeHeight = STANCE_SPECS.stand.eyeHeight;
    this.vaultTimer = 0;
    this.landDip = 0;
  }

  /**
   * Contextual vault/mantle: checks forward landing spot AND peak parabolic arc headroom
   * (`+0.22 m`) via `isPoseValid` so the player never vaults through a low ceiling.
   */
  private tryStartVault(dirX: number, dirZ: number): boolean {
    const forwardDist = 0.72;
    const destX = this.position.x + dirX * forwardDist;
    const destZ = this.position.z + dirZ * forwardDist;
    for (let h = this.tuning.vaultMinHeight; h <= this.tuning.vaultMaxHeight + 0.001; h += 0.1) {
      const candidateY = this.position.y + h;
      const candidate = vec3(destX, candidateY, destZ);
      const below = vec3(destX, candidateY - 0.14, destZ);
      if (
        this.physics.isPoseValid(candidate, this.tuning.crouchCapsule) &&
        !this.physics.isPoseValid(below, this.tuning.crouchCapsule)
      ) {
        const arcPeakY = Math.max(this.position.y, candidateY) + VAULT_ARC_HEIGHT;
        const midArc = vec3(this.position.x + dirX * (forwardDist * 0.5), arcPeakY, this.position.z + dirZ * (forwardDist * 0.5));
        const destArc = vec3(destX, candidateY + VAULT_ARC_HEIGHT, destZ);
        if (
          !this.physics.isPoseValid(midArc, this.tuning.crouchCapsule) ||
          !this.physics.isPoseValid(destArc, this.tuning.crouchCapsule)
        ) {
          continue;
        }
        this.vaultStart = vec3(this.position.x, this.position.y, this.position.z);
        this.vaultEnd = candidate;
        this.vaultTimer = this.tuning.vaultDuration;
        this.beginStanceTransition('stand');
        return true;
      }
    }
    return false;
  }

  private capsuleFor(stance: Stance): CapsuleSpec {
    return stance === 'prone'
      ? this.tuning.proneCapsule
      : stance === 'crouch'
        ? this.tuning.crouchCapsule
        : this.tuning.capsule;
  }

  private beginStanceTransition(next: Stance): void {
    this.stanceDuration = stanceTransitionDuration(this.stance, next);
    this.stanceFromEye = this.eyeHeight;
    this.stanceBlend = this.stanceDuration > 0 ? 0 : 1;
    this.stance = next;
    this.crouched = next === 'crouch';
    this.prone = next === 'prone';
    if (this.stanceDuration === 0) {
      this.eyeHeight = STANCE_SPECS[next].eyeHeight;
    }
  }

  private advanceStanceBlend(dt: number): void {
    const targetEye = STANCE_SPECS[this.stance].eyeHeight;
    if (this.stanceBlend < 1 && this.stanceDuration > 0) {
      this.stanceBlend = Math.min(1, this.stanceBlend + dt / this.stanceDuration);
      const s = this.stanceBlend * this.stanceBlend * (3 - 2 * this.stanceBlend);
      this.eyeHeight = this.stanceFromEye + (targetEye - this.stanceFromEye) * s;
    } else {
      this.stanceBlend = 1;
      this.eyeHeight = targetEye;
    }
  }

  /** Try bounded radial pushback so going prone / turning near a wall never clips legs/pack. */
  private tryPronePushback(targetYaw: number, maxPush: number): boolean {
    const check = this.physics.isProneBoxBlocked;
    if (!check) return true;
    const sin = Math.sin(targetYaw);
    const cos = Math.cos(targetYaw);
    const probe = vec3();
    for (let r = 0.06; r <= maxPush + 1e-6; r += 0.06) {
      for (let i = 0; i < 8; i += 1) {
        const angle = (i * Math.PI) / 4;
        const dx = (Math.cos(angle) * cos + Math.sin(angle) * sin) * r;
        const dz = (Math.cos(angle) * -sin + Math.sin(angle) * cos) * r;
        probe.x = this.position.x + dx;
        probe.y = this.position.y;
        probe.z = this.position.z + dz;
        if (!check.call(this.physics, probe, targetYaw) && this.physics.isPoseValid(probe, this.tuning.proneCapsule)) {
          this.position.x = probe.x;
          this.position.z = probe.z;
          return true;
        }
      }
    }
    return false;
  }

  setSpawn(position: Vec3): void {
    if (!isFiniteVec3(position)) return;
    this.spawn = vec3(position.x, position.y, position.z);
  }

  snapshot(): PlayerDynamicState {
    return {
      position: { x: this.position.x, y: this.position.y, z: this.position.z },
      velocity: { x: this.velocity.x, y: this.velocity.y, z: this.velocity.z },
      facingYaw: this.facingYaw,
      grounded: this.grounded,
      groundY: this.groundY,
      speed: vec3Length(this.velocity),
      stance: this.stance,
      stanceBlend: this.stanceBlend,
      eyeHeight: this.eyeHeight,
      crouched: this.crouched,
      prone: this.prone,
      vaulting: this.vaultTimer > 0,
      landDip: this.landDip,
      walkSpeed: this.tuning.walkSpeed
    };
  }
}

function isFiniteVec3(v: Vec3): boolean {
  return Number.isFinite(v.x) && Number.isFinite(v.y) && Number.isFinite(v.z);
}

/** Speed multiplier sanitizer: absent or malformed input means "full speed". */
function clampSpeedScale(scale: number | undefined): number {
  if (scale === undefined || !Number.isFinite(scale)) return 1;
  return Math.min(Math.max(scale, 0.1), 1);
}

// Radians per second the character may rotate (ARCH §16: face travel, no snapping).
// Raised 12 -> 14 in the 16/10 speed pass and 14 -> 18 on 19/10: at an 8 m/s sprint a
// 14 rad/s turn takes ~0.22 s to reverse, which reads as the body lagging the thumb. 18
// keeps the turn visibly eased (no snapping) while the feet follow the input inside one
// stride.
const PLAYER_TURN_RATE = 18;
// Exponential smoothing time constant (s) for eased yaw convergence inside the rate cap.
const PLAYER_TURN_SMOOTH_TIME = 0.055;
// Horizontal speed below which coasting snaps cleanly to rest (no micro-slide drift).
const STOP_EPSILON_SPEED = 0.04;
// Downward stick speed applied while grounded so contact is never marginal.
const GROUNDED_STICK_SPEED = 1;
// Parabolic arc height added during contextual vault/mantle (checked against overhead ceilings).
const VAULT_ARC_HEIGHT = 0.22;
// Maximum pushback radius per step when turning prone next to a wall (m).
const PRONE_MAX_PUSHBACK = 0.18;
// Maximum initial scoot when entering prone flush against a wall (front reach 0.705 - r 0.30).
const PRONE_ENTER_MAX_PUSHBACK = 0.48;