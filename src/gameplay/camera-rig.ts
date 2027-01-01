/**
 * L2 — third-person orbit camera (ARCH §17): spring-arm rig with deterministic
 * damping, sphere-cast occlusion resolve, occlusion hysteresis, manipulation
 * framing mode, and recentring. Consumes `PhysicsPort` only; owns camera pose.
 *
 * Fixed-step pure: every intermediate value is stored, nothing is allocated
 * per step beyond small scratch tuples, and identical inputs reproduce poses.
 */

import { STANCE_SPECS, type Stance } from '../core/stance.ts';
import { vec3, vec3Cross, vec3Normalize, type Vec3 } from '../core/vec3.ts';
import type { PhysicsPort } from '../ports/physics-port.ts';

export type CameraMode = 'follow' | 'manipulation';

export interface CameraPoseState {
  readonly eye: Vec3;
  readonly target: Vec3;
  readonly fov: number;
  /** v2.0.0: camera roll in radians (tactical lean / strafe tilt). */
  readonly roll: number;
  /** v5.3.0: true while zoomed through a 2x/3x/4x optical scope. */
  readonly scoped?: boolean;
}

export interface CameraPlayerState {
  readonly position: Vec3;
  readonly facingYaw: number;
}

export interface CameraTuning {
  /** Shoulder height of the look target above the player position (feet). */
  readonly targetHeight: number;
  readonly distance: number;
  readonly minDistance: number;
  readonly maxDistance: number;
  /**
   * Pitch limits, radians. Pitch is the *view* angle, not the eye's elevation:
   * negative looks down (the eye rides above the look target — the third-person
   * default), positive looks up (the eye drops below it). `minPitch` therefore
   * bounds how far *down* the player can aim.
   */
  readonly minPitch: number;
  readonly maxPitch: number;
  /**
   * Mouse-look sensitivity: radians of rotation per pixel of travel, expressed
   * as `value * fixedDt` (so `value` is rad/s at the 30 Hz step). Full sweep
   * feel: ~`fixedDt / value` px per radian — see the sensitivity test.
   */
  readonly yawSpeed: number;
  readonly pitchSpeed: number;
  /** Exponential convergence rates (1/s). */
  readonly positionBlend: number;
  readonly targetBlend: number;
  readonly skin: number;
  readonly collisionRadius: number;
  readonly recenterDelay: number;
  readonly recenterSpeed: number;
  readonly manipulationOffset: number;
  /** Extra target height while framing a manipulation (ARCH §17 "slightly higher"). */
  readonly manipulationLift: number;
  /**
   * Convergence rate (1/s) of the mode blend. The manipulation framing is eased
   * over ~0.25 s and never snaps (ARCH §17); rate 12 reaches ~95% in that time.
   */
  readonly modeBlendRate: number;
  readonly fov: number;
  /** Metres the look target sits to the camera's right (over-the-shoulder). 0 = centred. */
  readonly shoulderOffset?: number | undefined;
  /**
   * Weapons pass (16/10/2026): metres the arm shortens at full ADS, so aiming pulls the
   * camera in toward the sights instead of only zooming the lens.
   */
  readonly adsArmShorten: number;
  /** Metres the framing target rises at full ADS (the sights sit above the hip line). */
  readonly adsTargetLift: number;
  /** 1/s rate the accumulated recoil bleeds back toward zero (the kick is temporary). */
  readonly recoilRecovery: number;
  /** Radians ceiling on the accumulated recoil, per axis (a spray cannot outrun the clamp). */
  readonly maxRecoilPitch: number;
  readonly maxRecoilYaw: number;
}

export const DEFAULT_CAMERA_TUNING: CameraTuning = {
  targetHeight: STANCE_SPECS.stand.eyeHeight,
  distance: 4.2,
  minDistance: 0.8,
  maxDistance: 4.2,
  minPitch: -1.1,
  maxPitch: 0.55,
  yawSpeed: 0.25,
  pitchSpeed: 0.18,
  // Follow feel (v6.0.0): smoothly damped eye/target chase so sprint start/stop breathes
  // naturally without lag or wall clipping (hard spring-arm clamp still runs after damping).
  positionBlend: 18,
  targetBlend: 22,
  skin: 0.16,
  collisionRadius: 0.24,
  recenterDelay: 2.5,
  recenterSpeed: 1.6,
  manipulationOffset: 0.9,
  manipulationLift: 0.2,
  modeBlendRate: 12,
  fov: 60,
  // ADS shortens the arm by about a quarter of the full pull and lifts the framing above the
  // shoulder pauldron/collar line; the FOV itself comes from the weapon (`adsFovScale`).
  adsArmShorten: 1.1,
  adsTargetLift: 0.16,
  // ~95% of a kick is gone in 0.4 s: a spray walks the view, holding still brings it back.
  recoilRecovery: 7.5,
  // 0.14 rad ≈ 8° per axis — a rifle's pattern can never spin the camera away from the player.
  maxRecoilPitch: 0.14,
  maxRecoilYaw: 0.14
};

/**
 * Aim-down-sights state as the camera needs it: how far into the aim the player is (eased by
 * the weapon layer, which owns the blend) and how far the lens closes at full aim.
 */
export interface CameraAdsState {
  /** 0…1 blend. */
  readonly blend: number;
  /** Field-of-view multiplier at full ADS (1 = unchanged, lower = zoomed in). */
  readonly fovScale: number;
}

export interface CameraStepInput {
  readonly lookDeltaX: number;
  readonly lookDeltaY: number;
  readonly player: CameraPlayerState;
  readonly mode: CameraMode;
  /** Seconds since look input was last non-zero (drives auto-recentre). */
  readonly idleTime: number;
  /** False while the player stands still: the auto-recentre never fights a player at a machine. Absent = legacy (recentre by idle time only). */
  readonly playerMoving?: boolean | undefined;
  /**
   * Weapons pass: this step's recoil impulse in radians, or absent for none. A *request* —
   * the rig owns the accumulator, the clamp and the recovery (ARCH §12.1: only the rig
   * writes its own pose), so the weapon layer just reports what the shot kicked.
   */
  readonly recoil?: { readonly pitch: number; readonly yaw: number } | undefined;
  /** Weapons pass: aim-down-sights state, or absent when not aiming. */
  readonly ads?: CameraAdsState | undefined;
  /** v2.0.0 PUBG-style camera controls (all optional). */
  readonly freeLook?: boolean | undefined;
  readonly shoulderSide?: -1 | 1 | undefined;
  readonly lean?: number | undefined;
  readonly sprinting?: boolean | undefined;
  readonly crouched?: boolean | undefined;
  readonly prone?: boolean | undefined;
  /** v4.0.0: optional authoritative stance & ground height for smooth eye lerp + floor clamp. */
  readonly stance?: Stance | undefined;
  /** v5.0.0: authoritative smoothly-interpolated eye height (m) from PlayerController (eliminates double-lerp). */
  readonly eyeHeight?: number | undefined;
  readonly groundY?: number | undefined;
  readonly landDip?: number | undefined;
  readonly reduceMotion?: boolean | undefined;
  /** v5.3.0: optical scope sensitivity scale, breathing sway offset, and scoped flag. */
  readonly lookSensScale?: number | undefined;
  readonly scopeSway?: { readonly pitch: number; readonly yaw: number } | undefined;
  readonly scoped?: boolean | undefined;
}

export interface OrbitConfig {
  readonly center: Vec3;
  readonly radius: number;
  readonly height: number;
  readonly speed: number;
  readonly fov?: number;
  /** Optional starting angle (radians, 0 = +Z, PI = -Z / south front view). */
  readonly startAngle?: number;
}

const FULL_CIRCLE = Math.PI * 2;
const OCCLUSION_HYSTERESIS = 0.08;
const OCCLUSION_RECOVER_RATE = 10;
const STANCE_HEIGHT_LERP_RATE = 12;
const PRONE_MIN_DISTANCE = 1.1;
const PRONE_FLOOR_CLEARANCE = 0.32;
const PRONE_CLOSE_BIAS_RANGE = 2.2;
const PRONE_CLOSE_BIAS_LIFT = 0.22;
/** Extra lateral over-the-shoulder clearance during ADS so helmet/shoulder stay off the reticle. */
const ADS_SHOULDER_SCALE_BONUS = 0.25;

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

function wrapAngle(angle: number): number {
  let wrapped = angle % FULL_CIRCLE;
  if (wrapped > Math.PI) wrapped -= FULL_CIRCLE;
  if (wrapped < -Math.PI) wrapped += FULL_CIRCLE;
  return wrapped;
}
export class CameraRig {
  private readonly physics: PhysicsPort;
  private readonly tuning: CameraTuning;
  private readonly eye: Vec3;
  private readonly desired: Vec3;
  private readonly target: Vec3;
  private readonly prevEye: Vec3;
  private readonly prevTarget: Vec3;
  private readonly desiredTarget: Vec3;
  private readonly lastPlayerPosition: Vec3;
  private readonly direction: Vec3;
  private readonly right: Vec3;
  private readonly up: Vec3;
  private readonly scratchRight: Vec3;

  private yaw = 0;
  private pitch = -0.32;
  private distance: number;
  private armLength: number;
  private prevArmLength: number;
  private prevFov: number;
  private prevRoll = 0;
  private shakeIntensity = 0;
  private shakePitch = 0;
  private shakeYaw = 0;
  private swayPitch = 0;
  private swayYaw = 0;
  private scopedView = false;
  private lookSensScale = 1;
  private occludedDistance: number | null = null;
  private isProneView = false;
  private groundFloorY = 0;
  /** 0 = follow framing, 1 = fully in manipulation framing (eased, never snapped). */
  private modeBlend = 0;
  /** Weapons pass: accumulated, clamped and self-recovering recoil offset (radians). */
  private recoilPitch = 0;
  private recoilYaw = 0;
  /** Weapons pass: 0…1 ADS blend and the lens multiplier it applies at full aim. */
  private adsBlend = 0;
  private adsFovScale = 1;
  private baseFov: number;
  /** v2.0.0 PUBG camera state. */
  private freeLookYaw = 0;
  private freeLookPitch = 0;
  private shoulderBlend = 1;
  private leanBlend = 0;
  private sprintFovBlend = 0;
  private stanceHeightOffset = 0;
  private landDipBlend = 0;
  private breathTime = 0;
  private roll = 0;
  private orbit: OrbitConfig | null = null;
  private orbitAngle = 0.6;
  private initialised = false;
  /** v5.0.0: pre-allocated scratch buffers for zero-alloc aimLine & previewPoseInto. */
  private readonly aimTargetScratch: Vec3 = vec3();
  private readonly aimEyeScratch: Vec3 = vec3();
  private readonly previewDirScratch: Vec3 = vec3();
  private readonly previewRightScratch: Vec3 = vec3();
  private readonly previewAnchorScratch: Vec3 = vec3();

  constructor(physics: PhysicsPort, tuning: Partial<CameraTuning> = {}) {
    this.physics = physics;
    this.tuning = { ...DEFAULT_CAMERA_TUNING, ...tuning };
    this.baseFov = this.tuning.fov;
    this.distance = this.tuning.distance;
    this.armLength = this.tuning.distance;
    this.prevArmLength = this.tuning.distance;
    this.prevFov = this.baseFov;
    this.eye = vec3();
    this.desired = vec3();
    this.target = vec3();
    this.prevEye = vec3();
    this.prevTarget = vec3();
    this.desiredTarget = vec3();
    this.lastPlayerPosition = vec3();
    this.direction = vec3();
    this.right = vec3();
    this.up = vec3(0, 1, 0);
    this.scratchRight = vec3();
  }

  /**
   * One fixed step. Returns copies of the pose; L4 applies them via
   * `RenderPort.setView` — nothing here touches the renderer.
   */
  step(dt: number, input: CameraStepInput): CameraPoseState {
    const clampedDt = Number.isFinite(dt) && dt > 0 && dt <= 0.25 ? dt : 1 / 30;
    this.breathTime += clampedDt;
    this.prevArmLength = this.armLength;
    this.prevFov = this.currentFov();
    this.prevRoll = this.roll;
    this.prevEye.x = this.eye.x;
    this.prevEye.y = this.eye.y;
    this.prevEye.z = this.eye.z;
    this.prevTarget.x = this.target.x;
    this.prevTarget.y = this.target.y;
    this.prevTarget.z = this.target.z;

    if (this.orbit !== null) {
      this.orbitAngle = wrapAngle(this.orbitAngle + this.orbit.speed * clampedDt);
      const goalX = this.orbit.center.x + Math.sin(this.orbitAngle) * this.orbit.radius;
      const goalY = this.orbit.center.y + this.orbit.height;
      const goalZ = this.orbit.center.z + Math.cos(this.orbitAngle) * this.orbit.radius;
      this.desired.x = goalX;
      this.desired.y = goalY;
      this.desired.z = goalZ;
      this.desiredTarget.x = this.orbit.center.x;
      this.desiredTarget.y = this.orbit.center.y;
      this.desiredTarget.z = this.orbit.center.z;
      this.roll = 0;
      if (!this.initialised) {
        this.eye.x = goalX;
        this.eye.y = goalY;
        this.eye.z = goalZ;
        this.target.x = this.orbit.center.x;
        this.target.y = this.orbit.center.y;
        this.target.z = this.orbit.center.z;
        this.prevEye.x = goalX;
        this.prevEye.y = goalY;
        this.prevEye.z = goalZ;
        this.prevTarget.x = this.target.x;
        this.prevTarget.y = this.target.y;
        this.prevTarget.z = this.target.z;
        this.initialised = true;
      } else {
        this.damp(this.eye, this.desired, 4, clampedDt);
        this.damp(this.target, this.desiredTarget, 5, clampedDt);
      }
      return this.snapshot();
    }

    this.applyRecoil(input, clampedDt);
    this.lookSensScale =
      input.lookSensScale !== undefined && Number.isFinite(input.lookSensScale)
        ? clamp(input.lookSensScale, 0.15, 1.5)
        : 1;
    this.scopedView = input.scoped === true;
    this.swayPitch = input.scopeSway !== undefined && Number.isFinite(input.scopeSway.pitch) ? input.scopeSway.pitch : 0;
    this.swayYaw = input.scopeSway !== undefined && Number.isFinite(input.scopeSway.yaw) ? input.scopeSway.yaw : 0;
    if (this.shakeIntensity > 0) {
      this.shakeIntensity *= Math.exp(-10 * clampedDt);
      if (this.shakeIntensity < 0.005) this.shakeIntensity = 0;
      const amp = input.reduceMotion ? 0 : this.shakeIntensity * 0.028;
      this.shakePitch = Math.sin(this.breathTime * 47) * amp;
      this.shakeYaw = Math.cos(this.breathTime * 59) * amp * 0.8;
    } else {
      this.shakePitch = 0;
      this.shakeYaw = 0;
    }
    this.integrateLook(input, clampedDt);
    this.applyAds(input);
    this.isProneView = input.stance === 'prone' || input.prone === true;
    this.groundFloorY = Number.isFinite(input.groundY)
      ? (input.groundY as number)
      : Number.isFinite(input.player.position.y)
        ? input.player.position.y
        : this.groundFloorY;
    this.advanceCameraFeel(input, clampedDt);
    if (!input.freeLook) this.recentreBehindPlayer(input, clampedDt);
    this.advanceModeBlend(input, clampedDt);
    this.solveDistances();
    if (Number.isFinite(input.player.position.x)) this.lastPlayerPosition.x = input.player.position.x;
    if (Number.isFinite(input.player.position.y)) this.lastPlayerPosition.y = input.player.position.y;
    if (Number.isFinite(input.player.position.z)) this.lastPlayerPosition.z = input.player.position.z;
    const breathY =
      this.adsBlend > 0.05 && !input.reduceMotion
        ? Math.sin(this.breathTime * 2.1) * 0.012 * this.adsBlend
        : 0;
    this.desiredTarget.x = this.lastPlayerPosition.x;
    const baseHeight =
      input.eyeHeight !== undefined && Number.isFinite(input.eyeHeight)
        ? input.eyeHeight
        : this.tuning.targetHeight + this.stanceHeightOffset;
    this.desiredTarget.y =
      this.lastPlayerPosition.y +
      baseHeight -
      this.landDipBlend * 0.22 +
      breathY +
      this.tuning.manipulationLift * this.modeBlend +
      this.tuning.adsTargetLift * this.adsBlend;
    this.desiredTarget.z = this.lastPlayerPosition.z;
    this.applyShoulderOffset();
    this.placeAndCollide(clampedDt);

    if (!this.initialised) {
      this.eye.x = this.desired.x;
      this.eye.y = this.desired.y;
      this.eye.z = this.desired.z;
      this.target.x = this.desiredTarget.x;
      this.target.y = this.desiredTarget.y;
      this.target.z = this.desiredTarget.z;
      this.prevEye.x = this.eye.x;
      this.prevEye.y = this.eye.y;
      this.prevEye.z = this.eye.z;
      this.prevTarget.x = this.target.x;
      this.prevTarget.y = this.target.y;
      this.prevTarget.z = this.target.z;
      this.initialised = true;
    } else {
      this.damp(this.eye, this.desired, this.tuning.positionBlend, clampedDt);
      this.damp(this.target, this.desiredTarget, this.tuning.targetBlend, clampedDt);
      // Hard wall spring-arm safety: damping may breathe backward, never lag past the
      // wall-clearance plane perpendicular to `direction` (preserves prone `closeLift`).
      if (this.occludedDistance !== null) {
        const maxProj =
          (this.desired.x - this.desiredTarget.x) * this.direction.x +
          (this.desired.y - this.desiredTarget.y) * this.direction.y +
          (this.desired.z - this.desiredTarget.z) * this.direction.z;
        const proj =
          (this.eye.x - this.desiredTarget.x) * this.direction.x +
          (this.eye.y - this.desiredTarget.y) * this.direction.y +
          (this.eye.z - this.desiredTarget.z) * this.direction.z;
        if (proj > maxProj) {
          const pull = proj - maxProj;
          this.eye.x -= this.direction.x * pull;
          this.eye.y -= this.direction.y * pull;
          this.eye.z -= this.direction.z * pull;
        }
      }
      if (this.isProneView && this.eye.y < this.groundFloorY + PRONE_FLOOR_CLEARANCE) {
        this.eye.y = this.groundFloorY + PRONE_FLOOR_CLEARANCE;
      }
    }

    return this.snapshot();
  }

  /** Add a damped blast camera shake impulse in [0, 1]. */
  addShake(amount: number): void {
    if (!Number.isFinite(amount) || amount <= 0) return;
    this.shakeIntensity = Math.min(1, Math.max(this.shakeIntensity, amount));
  }

  get currentShakeIntensity(): number {
    return this.shakeIntensity;
  }

  /** Activate or clear cinematic orbit mode (Title / Ending screens). */
  setOrbitMode(config: OrbitConfig | null): void {
    this.orbit = config;
    if (config !== null) {
      this.roll = 0;
      if (config.startAngle !== undefined && Number.isFinite(config.startAngle)) {
        this.orbitAngle = wrapAngle(config.startAngle);
      }
    }
  }

  snapshot(): CameraPoseState {
    return {
      eye: { x: this.eye.x, y: this.eye.y, z: this.eye.z },
      target: { x: this.target.x, y: this.target.y, z: this.target.z },
      fov: this.currentFov(),
      roll: this.roll,
      ...(this.scopedView ? { scoped: true } : {})
    };
  }

  /** Zero-alloc snapshot writer for hot render/sim loops. */
  snapshotInto(out: { eye: Vec3; target: Vec3; fov: number; roll: number; scoped?: boolean }): CameraPoseState {
    out.eye.x = this.eye.x;
    out.eye.y = this.eye.y;
    out.eye.z = this.eye.z;
    out.target.x = this.target.x;
    out.target.y = this.target.y;
    out.target.z = this.target.z;
    out.fov = this.currentFov();
    out.roll = this.roll;
    if (this.scopedView) out.scoped = true;
    else delete out.scoped;
    return out;
  }

  /**
   * Free-look offsets (radians), applied to the camera and character head ONLY —
   * never to weapon aim or torso orientation.
   */
  get freeLookOffsets(): { readonly yaw: number; readonly pitch: number } {
    return { yaw: this.freeLookYaw, pitch: this.freeLookPitch };
  }

  get currentFreeLookYaw(): number {
    return this.freeLookYaw;
  }

  get currentFreeLookPitch(): number {
    return this.freeLookPitch;
  }

  /**
   * Base aim line (base yaw/pitch + recoil, EXCLUDING `freeLookYaw`/`freeLookPitch`), written
   * into `out` with zero allocations. Weapons mount on this line so holding `AltLeft` free-look
   * never drags the rifle or prone arms behind the character's head.
   */
  aimPoseInto(out: { eye: Vec3; target: Vec3 }): { eye: Vec3; target: Vec3 } {
    const pitch = clamp(
      this.pitch + this.recoilPitch + this.swayPitch,
      this.tuning.minPitch,
      this.tuning.maxPitch
    );
    const yaw = wrapAngle(this.yaw + this.recoilYaw + this.swayYaw);
    const cosPitch = Math.cos(pitch);
    const dx = Math.sin(yaw) * cosPitch;
    const dy = -Math.sin(pitch);
    const dz = Math.cos(yaw) * cosPitch;
    // Use un-occluded `this.distance` (not free-look-occluded `this.armLength`) so looking down
    // into the floor with AltLeft never shifts the weapon's aim line.
    const arm = Math.max(this.distance, this.tuning.minDistance);
    this.aimTargetScratch.x = this.target.x;
    this.aimTargetScratch.y = this.target.y;
    this.aimTargetScratch.z = this.target.z;
    this.aimEyeScratch.x = this.aimTargetScratch.x + dx * arm;
    this.aimEyeScratch.y = this.aimTargetScratch.y + dy * arm;
    this.aimEyeScratch.z = this.aimTargetScratch.z + dz * arm;
    out.eye.x = this.aimEyeScratch.x;
    out.eye.y = this.aimEyeScratch.y;
    out.eye.z = this.aimEyeScratch.z;
    out.target.x = this.aimTargetScratch.x;
    out.target.y = this.aimTargetScratch.y;
    out.target.z = this.aimTargetScratch.z;
    return out;
  }

  /**
   * Render-frame base aim line (pendingLook-aware, EXCLUDING `freeLookYaw`/`freeLookPitch`),
   * zero-alloc. Presentation only: leaves `aimPoseInto` untouched for deterministic sim ticks,
   * while letting weapon mount and hand IK track the current render frame's camera turn with
   * zero 30 Hz rotational shear.
   */
  previewAimPoseInto(
    input: {
      readonly anchor?: Vec3 | undefined;
      readonly pendingLookX: number;
      readonly pendingLookY: number;
      readonly dt: number;
      readonly freeLook?: boolean | undefined;
    },
    out: { eye: Vec3; target: Vec3 },
    alpha = 1
  ): { eye: Vec3; target: Vec3 } {
    const blend = Number.isFinite(alpha) ? clamp(alpha, 0, 1) : 1;
    const dt = Number.isFinite(input.dt) && input.dt > 0 ? input.dt : 1 / 30;
    const applyLook = input.freeLook !== true;
    const lookX =
      applyLook && Number.isFinite(input.pendingLookX) ? input.pendingLookX * this.lookSensScale : 0;
    const lookY =
      applyLook && Number.isFinite(input.pendingLookY) ? input.pendingLookY * this.lookSensScale : 0;
    const pitch = clamp(
      this.pitch + lookY * this.tuning.pitchSpeed * dt + this.recoilPitch + this.swayPitch,
      this.tuning.minPitch,
      this.tuning.maxPitch
    );
    const yaw = wrapAngle(this.yaw - lookX * this.tuning.yawSpeed * dt + this.recoilYaw + this.swayYaw);
    const cosPitch = Math.cos(pitch);
    const dx = Math.sin(yaw) * cosPitch;
    const dy = -Math.sin(pitch);
    const dz = Math.cos(yaw) * cosPitch;
    const arm = Math.max(this.distance, this.tuning.minDistance);
    const tx =
      input.anchor !== undefined
        ? input.anchor.x
        : this.initialised
          ? this.prevTarget.x + (this.target.x - this.prevTarget.x) * blend
          : this.target.x;
    const ty =
      input.anchor !== undefined
        ? input.anchor.y
        : this.initialised
          ? this.prevTarget.y + (this.target.y - this.prevTarget.y) * blend
          : this.target.y;
    const tz =
      input.anchor !== undefined
        ? input.anchor.z
        : this.initialised
          ? this.prevTarget.z + (this.target.z - this.prevTarget.z) * blend
          : this.target.z;
    this.aimTargetScratch.x = tx;
    this.aimTargetScratch.y = ty;
    this.aimTargetScratch.z = tz;
    this.aimEyeScratch.x = tx + dx * arm;
    this.aimEyeScratch.y = ty + dy * arm;
    this.aimEyeScratch.z = tz + dz * arm;
    out.eye.x = this.aimEyeScratch.x;
    out.eye.y = this.aimEyeScratch.y;
    out.eye.z = this.aimEyeScratch.z;
    out.target.x = tx;
    out.target.y = ty;
    out.target.z = tz;
    return out;
  }

  /**
   * Current yaw — consumed by `PlayerController` for camera-relative motion. Deliberately the
   * *base* yaw: recoil moves the view, never the direction "forward" means, or a spray would
   * steer the player who is compensating for it.
   */
  get currentYaw(): number {
    return this.yaw;
  }

  /**
   * Field of view right now: the lens, zoomed by the ADS blend. Read by `snapshot()`, by
   * `previewPose()` and by the renderer, so the drawn frame and the simulation cannot
   * disagree about how far in the player is aimed.
   */
  setFov(degrees: number): void {
    if (!Number.isFinite(degrees)) return;
    this.baseFov = clamp(degrees, 50, 90);
  }

  currentFov(): number {
    if (this.orbit?.fov !== undefined) return this.orbit.fov;
    const base = this.baseFov + this.sprintFovBlend * 5;
    return base * (1 + (this.adsFovScale - 1) * this.adsBlend);
  }

  /**
   * Render-time pose (presentation only, never fed back into the sim): the rig's current
   * yaw/pitch plus look deltas the next fixed step has not consumed yet, orbiting the given
   * (interpolated) anchor at the current arm length. It mutates nothing, so the simulation
   * stays deterministic — but the view answers the mouse every rendered frame.
   */
  previewPose(input: {
    readonly anchor: Vec3;
    readonly pendingLookX: number;
    readonly pendingLookY: number;
    readonly dt: number;
  }): CameraPoseState {
    const out: { eye: Vec3; target: Vec3; fov: number; roll: number } = {
      eye: { x: 0, y: 0, z: 0 },
      target: { x: 0, y: 0, z: 0 },
      fov: 60,
      roll: 0
    };
    return this.previewPoseInto(input, out);
  }

  /**
   * Zero-alloc render-time pose with full `step()` parity: includes prone `closeLift` and
   * updates shoulder/lean lateral offset at the previewed `viewYaw` (no flick swim or wall pop).
   */
  previewPoseInto(
    input: {
      readonly anchor: Vec3;
      readonly pendingLookX: number;
      readonly pendingLookY: number;
      readonly dt: number;
    },
    out: { eye: Vec3; target: Vec3; fov: number; roll: number; scoped?: boolean },
    alpha = 1
  ): CameraPoseState {
    const blend = Number.isFinite(alpha) ? clamp(alpha, 0, 1) : 1;
    const dt = Number.isFinite(input.dt) && input.dt > 0 ? input.dt : 1 / 30;
    const lookX = Number.isFinite(input.pendingLookX) ? input.pendingLookX * this.lookSensScale : 0;
    const lookY = Number.isFinite(input.pendingLookY) ? input.pendingLookY * this.lookSensScale : 0;
    const yaw = wrapAngle(this.yaw + this.freeLookYaw - lookX * this.tuning.yawSpeed * dt + this.recoilYaw + this.swayYaw + this.shakeYaw);
    const pitch = clamp(
      this.pitch + this.freeLookPitch + lookY * this.tuning.pitchSpeed * dt + this.recoilPitch + this.swayPitch + this.shakePitch,
      this.tuning.minPitch,
      this.tuning.maxPitch
    );
    const cosPitch = Math.cos(pitch);
    const dir = this.previewDirScratch;
    dir.x = Math.sin(yaw) * cosPitch;
    dir.y = -Math.sin(pitch);
    dir.z = Math.cos(yaw) * cosPitch;

    const anchor = this.previewAnchorScratch;
    anchor.x = input.anchor.x;
    anchor.y = input.anchor.y;
    anchor.z = input.anchor.z;

    // Re-orient the shoulder + lean offset when pending look rotates the view (eliminates swim).
    const rawOffset = this.effectiveShoulderOffset();
    if (Math.abs(rawOffset) >= 1e-4 && lookX !== 0) {
      const oldYaw = wrapAngle(this.yaw + this.freeLookYaw + this.recoilYaw + this.swayYaw + this.shakeYaw);
      const oldRx = Math.cos(oldYaw);
      const oldRz = -Math.sin(oldYaw);
      const newRx = Math.cos(yaw);
      const newRz = -Math.sin(yaw);
      const shiftX = (newRx - oldRx) * rawOffset;
      const shiftZ = (newRz - oldRz) * rawOffset;
      const stepLen = Math.hypot(shiftX, shiftZ);
      if (stepLen > 1e-5) {
        this.previewRightScratch.x = shiftX / stepLen;
        this.previewRightScratch.y = 0;
        this.previewRightScratch.z = shiftZ / stepLen;
        const sideHit = this.physics.castSphere(
          anchor,
          this.tuning.collisionRadius * 0.5,
          this.previewRightScratch,
          stepLen + this.tuning.skin
        );
        const allow =
          sideHit && Number.isFinite(sideHit.distance)
            ? Math.max(0, sideHit.distance - this.tuning.skin)
            : stepLen;
        anchor.x += this.previewRightScratch.x * allow;
        anchor.z += this.previewRightScratch.z * allow;
      }
    }

    let arm = this.initialised
      ? this.prevArmLength + (this.armLength - this.prevArmLength) * blend
      : this.armLength;
    const minDist = this.isProneView ? Math.max(this.tuning.minDistance, PRONE_MIN_DISTANCE) : this.tuning.minDistance;
    const hit = this.physics.castSphere(anchor, this.tuning.collisionRadius, dir, arm + this.tuning.skin);
    if (hit && Number.isFinite(hit.distance)) {
      arm = Math.min(arm, Math.max(minDist, hit.distance - this.tuning.skin));
    }
    const closeLift =
      this.isProneView && arm < PRONE_CLOSE_BIAS_RANGE
        ? ((PRONE_CLOSE_BIAS_RANGE - arm) / (PRONE_CLOSE_BIAS_RANGE - PRONE_MIN_DISTANCE)) * PRONE_CLOSE_BIAS_LIFT
        : 0;
    const rawEyeY = anchor.y + dir.y * arm + closeLift;
    const eyeY = this.isProneView ? Math.max(rawEyeY, this.groundFloorY + PRONE_FLOOR_CLEARANCE) : rawEyeY;

    const currFov = this.currentFov();
    out.eye.x = anchor.x + dir.x * arm;
    out.eye.y = eyeY;
    out.eye.z = anchor.z + dir.z * arm;
    out.target.x = anchor.x;
    out.target.y = anchor.y;
    out.target.z = anchor.z;
    out.fov = this.initialised ? this.prevFov + (currFov - this.prevFov) * blend : currFov;
    out.roll = this.initialised ? this.prevRoll + (this.roll - this.prevRoll) * blend : this.roll;
    if (this.scopedView) out.scoped = true;
    else delete out.scoped;
    return out;
  }

  /**
   * The kick from the last shot: accumulate it, clamp it, bleed it back. Clamping *before*
   * the bleed is what makes the ceiling real — a held trigger keeps adding to an
   * accumulator that cannot grow past `maxRecoilPitch`/`maxRecoilYaw`, so a long spray walks
   * the view to its limit and no further.
   */
  private applyRecoil(input: CameraStepInput, dt: number): void {
    const kick = input.recoil;
    if (kick !== undefined) {
      if (Number.isFinite(kick.pitch)) this.recoilPitch += kick.pitch;
      if (Number.isFinite(kick.yaw)) this.recoilYaw += kick.yaw;
    }
    this.recoilPitch = clamp(this.recoilPitch, -this.tuning.maxRecoilPitch, this.tuning.maxRecoilPitch);
    this.recoilYaw = clamp(this.recoilYaw, -this.tuning.maxRecoilYaw, this.tuning.maxRecoilYaw);
    const bleed = Math.exp(-this.tuning.recoilRecovery * dt);
    this.recoilPitch *= bleed;
    this.recoilYaw *= bleed;
    // Snap the settled tail to zero so a recovery test (and the harness) can read "back".
    if (Math.abs(this.recoilPitch) < 1e-5) this.recoilPitch = 0;
    if (Math.abs(this.recoilYaw) < 1e-5) this.recoilYaw = 0;
  }

  private applyAds(input: CameraStepInput): void {
    const ads = input.ads;
    const blend = ads === undefined ? 0 : clamp(ads.blend, 0, 1);
    this.adsBlend = Number.isFinite(blend) ? blend : 0;
    const fovScale = ads === undefined ? 1 : ads.fovScale;
    this.adsFovScale = clamp(Number.isFinite(fovScale) ? fovScale : 1, 0.05, 1);
  }

  /** The pitch the view is actually solved at: the player's look plus the recoil/sway/shake offset. */
  private viewPitch(): number {
    return clamp(
      this.pitch + this.freeLookPitch + this.recoilPitch + this.swayPitch + this.shakePitch,
      this.tuning.minPitch,
      this.tuning.maxPitch
    );
  }

  private advanceCameraFeel(input: CameraStepInput, dt: number): void {
    const shoulderGoal = input.shoulderSide === -1 ? -1 : 1;
    this.shoulderBlend += (shoulderGoal - this.shoulderBlend) * (1 - Math.exp(-10 * dt));
    const leanGoal = clamp(Number.isFinite(input.lean) ? (input.lean ?? 0) : 0, -1, 1);
    this.leanBlend += (leanGoal - this.leanBlend) * (1 - Math.exp(-11 * dt));
    this.roll = input.reduceMotion ? 0 : -this.leanBlend * 0.105;
    const sprintGoal = input.sprinting && !input.reduceMotion && this.adsBlend < 0.1 ? 1 : 0;
    this.sprintFovBlend += (sprintGoal - this.sprintFovBlend) * (1 - Math.exp(-8.5 * dt));
    if (input.eyeHeight === undefined || !Number.isFinite(input.eyeHeight)) {
      const stance: Stance = input.stance ?? (input.prone ? 'prone' : input.crouched ? 'crouch' : 'stand');
      const stanceGoal = STANCE_SPECS[stance].eyeHeight - this.tuning.targetHeight;
      this.stanceHeightOffset += (stanceGoal - this.stanceHeightOffset) * (1 - Math.exp(-STANCE_HEIGHT_LERP_RATE * dt));
    }
    const dipGoal = clamp(Number.isFinite(input.landDip) ? (input.landDip ?? 0) : 0, 0, 1);
    this.landDipBlend += (dipGoal - this.landDipBlend) * (1 - Math.exp(-16 * dt));
  }

  private integrateLook(input: CameraStepInput, dt: number): void {
    const lookX = Number.isFinite(input.lookDeltaX) ? input.lookDeltaX : 0;
    const lookY = Number.isFinite(input.lookDeltaY) ? input.lookDeltaY : 0;
    if (input.freeLook) {
      this.freeLookYaw = wrapAngle(this.freeLookYaw - lookX * this.lookSensScale * this.tuning.yawSpeed * dt);
      this.freeLookPitch = clamp(
        this.freeLookPitch + lookY * this.lookSensScale * this.tuning.pitchSpeed * dt,
        this.tuning.minPitch - this.pitch,
        this.tuning.maxPitch - this.pitch
      );
      return;
    }
    const spring = Math.exp(-12 * dt);
    this.freeLookYaw *= spring;
    this.freeLookPitch *= spring;
    if (Math.abs(this.freeLookYaw) < 1e-4) this.freeLookYaw = 0;
    if (Math.abs(this.freeLookPitch) < 1e-4) this.freeLookPitch = 0;
    this.yaw = wrapAngle(this.yaw - lookX * this.lookSensScale * this.tuning.yawSpeed * dt);
    const nextPitch = this.pitch + lookY * this.lookSensScale * this.tuning.pitchSpeed * dt;
    this.pitch = Math.min(this.tuning.maxPitch, Math.max(this.tuning.minPitch, nextPitch));
  }

  private recentreBehindPlayer(input: CameraStepInput, dt: number): void {
    if (input.playerMoving === false) return;
    if (!Number.isFinite(input.idleTime) || input.idleTime < this.tuning.recenterDelay) return;
    if (!Number.isFinite(input.player.facingYaw)) return;
    // Camera yaw aligns with the player's facing so the eye sits behind them
    // (yaw 0 = looking toward -Z, three.js convention).
    const targetYaw = wrapAngle(input.player.facingYaw);
    const diff = wrapAngle(targetYaw - this.yaw);
    const maxStep = this.tuning.recenterSpeed * dt;
    this.yaw = wrapAngle(this.yaw + Math.min(Math.max(diff, -maxStep), maxStep));
  }

  private effectiveShoulderOffset(): number {
    const baseShoulder = this.tuning.shoulderOffset ?? 0;
    if (Math.abs(baseShoulder) < 1e-4) return this.leanBlend * 0.42;
    const adsClearance = baseShoulder * (1 + ADS_SHOULDER_SCALE_BONUS * this.adsBlend);
    return adsClearance * this.shoulderBlend + this.leanBlend * 0.42;
  }

  /** Over-the-shoulder + tactical lean offset, pulled in if a wall sits to the side. */
  private applyShoulderOffset(): void {
    const rawOffset = this.effectiveShoulderOffset();
    if (Math.abs(rawOffset) < 1e-4) return;
    const sign = rawOffset >= 0 ? 1 : -1;
    const mag = Math.abs(rawOffset);
    const viewYaw = wrapAngle(this.yaw + this.freeLookYaw + this.recoilYaw);
    this.scratchRight.x = Math.cos(viewYaw) * sign;
    this.scratchRight.y = 0;
    this.scratchRight.z = -Math.sin(viewYaw) * sign;
    const hit = this.physics.castSphere(
      this.desiredTarget,
      this.tuning.collisionRadius * 0.5,
      this.scratchRight,
      mag + this.tuning.skin
    );
    const offset = hit && Number.isFinite(hit.distance) ? Math.max(0, hit.distance - this.tuning.skin) : mag;
    this.desiredTarget.x += this.scratchRight.x * offset;
    this.desiredTarget.z += this.scratchRight.z * offset;
  }

  private advanceModeBlend(input: CameraStepInput, dt: number): void {
    const goal = input.mode === 'manipulation' ? 1 : 0;
    const blend = 1 - Math.exp(-this.tuning.modeBlendRate * dt);
    this.modeBlend += (goal - this.modeBlend) * blend;
    if (this.modeBlend < 1e-4) this.modeBlend = 0;
  }

  /**
   * Framing target: closer (ARCH §17) and slightly higher while manipulating, and closer
   * still while aiming down the sights.
   */
  private solveDistances(): void {
    const framed =
      this.tuning.distance -
      this.tuning.manipulationOffset * this.modeBlend -
      this.tuning.adsArmShorten * this.adsBlend;
    this.distance = Math.max(this.tuning.minDistance, framed);
  }

  private placeAndCollide(dt: number): void {
    // The view angle solved here is the base look *plus* recoil: the kick is a temporary
    // offset owned by this rig, never a write into the player's aim.
    const viewPitch = this.viewPitch();
    const viewYaw = wrapAngle(this.yaw + this.freeLookYaw + this.recoilYaw + this.swayYaw + this.shakeYaw);
    const cosPitch = Math.cos(viewPitch);
    const sinPitch = Math.sin(viewPitch);

    this.direction.x = Math.sin(viewYaw) * cosPitch;
    this.direction.y = -sinPitch;
    this.direction.z = Math.cos(viewYaw) * cosPitch;
    vec3Normalize(this.direction, this.direction);

    const anchor = this.desiredTarget;
    const minDist = this.isProneView ? Math.max(this.tuning.minDistance, PRONE_MIN_DISTANCE) : this.tuning.minDistance;
    const previousOccluded = this.occludedDistance;
    const hit = this.physics.castSphere(
      anchor,
      this.tuning.collisionRadius,
      this.direction,
      this.distance + this.tuning.skin
    );

    // Pull in immediately on hit; smooth back out at 10/s with 0.08 m hysteresis (no strobe).
    if (hit && Number.isFinite(hit.distance)) {
      const pulled = Math.max(minDist, hit.distance - this.tuning.skin);
      this.occludedDistance = previousOccluded === null ? pulled : Math.min(previousOccluded, pulled);
    } else if (previousOccluded !== null) {
      const next = previousOccluded + (this.distance - previousOccluded) * (1 - Math.exp(-OCCLUSION_RECOVER_RATE * dt));
      this.occludedDistance = next >= this.distance - OCCLUSION_HYSTERESIS ? null : next;
    }

    const effective = this.occludedDistance ?? this.distance;
    const clamped = Math.min(Math.max(effective, minDist), this.tuning.maxDistance);
    this.armLength = clamped;

    const closeLift =
      this.isProneView && clamped < PRONE_CLOSE_BIAS_RANGE
        ? ((PRONE_CLOSE_BIAS_RANGE - clamped) / (PRONE_CLOSE_BIAS_RANGE - PRONE_MIN_DISTANCE)) * PRONE_CLOSE_BIAS_LIFT
        : 0;
    this.desired.x = anchor.x + this.direction.x * clamped;
    this.desired.y = anchor.y + this.direction.y * clamped + closeLift;
    this.desired.z = anchor.z + this.direction.z * clamped;
    if (this.isProneView && this.desired.y < this.groundFloorY + PRONE_FLOOR_CLEARANCE) {
      this.desired.y = this.groundFloorY + PRONE_FLOOR_CLEARANCE;
    }

    // Camera-right = up × (target→eye), kept hot for manipulation framing (Phase 4).
    vec3Cross(this.right, this.up, this.direction);
    vec3Normalize(this.right, this.right);
  }

  private damp(current: Vec3, goal: Vec3, rate: number, dt: number): void {
    const blend = 1 - Math.exp(-rate * dt);
    current.x += (goal.x - current.x) * blend;
    current.y += (goal.y - current.y) * blend;
    current.z += (goal.z - current.z) * blend;
  }
}