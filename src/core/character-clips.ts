/**
 * Pure clip-blend maths for a clip-driven player body (CHARACTER-3D.md §5).
 *
 * The procedural rig *samples* a pose function; an imported humanoid *plays* authored clips. This
 * module is the part of that mapping that can be tested headlessly: which clip is carrying the body
 * at a given speed, and where inside its cycle the feet are — driven by the same distance-based
 * phase the procedural gait uses (`GaitDriver`), so an imported body keeps the project's "feet
 * never slide" property instead of running on wall-clock time (ADR-003, ARCH §31).
 *
 * Nothing here touches three, a bone, or game state: it is numbers in, numbers out.
 */

import { clamp01 } from './interp.ts';
import type { Stance } from './stance.ts';

const TAU = Math.PI * 2;

/**
 * Reusable weight buffer. Mutable by design, like `CharacterPose`: the hot path writes into one of
 * these every frame (ARCH §14).
 */
export interface ClipWeights {
  /** Standing / breathing. */
  idle: number;
  walk: number;
  run: number;
}

export function createClipWeights(): ClipWeights {
  return { idle: 1, walk: 0, run: 0 };
}

/**
 * Split the body's motion across idle/walk/run. The three weights always sum to 1, so a body that
 * cross-fades on them can never go partially transparent or double-pose; `speed` is clamped to the
 * run ceiling and a non-finite value reads as standing still.
 */
export function sampleClipWeights(
  speed: number,
  walkSpeed: number,
  runSpeed: number,
  out: ClipWeights
): ClipWeights {
  const walk = Number.isFinite(walkSpeed) && walkSpeed > 0 ? walkSpeed : 1.8;
  const run = Number.isFinite(runSpeed) && runSpeed > walk ? runSpeed : walk * 2;
  const value = Number.isFinite(speed) ? Math.min(Math.max(speed, 0), run) : 0;

  // Full walk weight at the walk speed; everything above it hands over to the run clip.
  const moving = clamp01(value / walk);
  const running = clamp01((value - walk) / (run - walk));

  out.idle = 1 - moving;
  out.walk = moving * (1 - running);
  out.run = moving * running;
  return out;
}

/**
 * Where inside a one-cycle clip the body is, from the gait phase (radians). Both the procedural
 * gait and an exported walk/run cycle cover exactly one full stride, so this is the whole
 * phase → time mapping: `clipTime = clipFraction(phase) * clip.duration`. Non-finite in, 0 out.
 */
export function clipFraction(phase: number): number {
  if (!Number.isFinite(phase)) return 0;
  const fraction = (phase % TAU) / TAU;
  return fraction < 0 ? fraction + 1 : fraction;
}

/** High-level locomotion state machine tag (v5.0.0). */
export type LocomotionState =
  | 'idle'
  | 'walk'
  | 'jog'
  | 'sprint'
  | 'crouchIdle'
  | 'crouchMove'
  | 'proneIdle'
  | 'proneCrawl'
  | 'jumpStart'
  | 'fall'
  | 'land'
  | 'vault'
  | 'turnLeft'
  | 'turnRight';

/**
 * Reusable zero-alloc lower-body weight buffer for the 2D directional + state-machine blendspace.
 * Active lower-body weights sum to 1.0 (never partially transparent or double-posed).
 */
export interface DirectionalWeights {
  idle: number;
  fwd: number;
  back: number;
  left: number;
  right: number;
  jog: number;
  sprint: number;
  crouchIdle: number;
  crouchFwd: number;
  crouchBack: number;
  crouchLeft: number;
  crouchRight: number;
  proneIdle: number;
  proneCrawl: number;
  jumpStart: number;
  fall: number;
  land: number;
  vault: number;
  turnL: number;
  turnR: number;
}

/** Reusable zero-alloc upper-body overlay weight buffer (masked over `spine_01+`). */
export interface UpperBodyWeights {
  aim: number;
  carry: number;
  reload: number;
  fire: number;
  freeLook: number;
  lean: number;
}

export interface LocomotionBlendInput {
  /** Horizontal ground speed excluding vertical velocity / grounded stick (m/s). */
  readonly horizontalSpeed: number;
  readonly walkSpeed: number;
  readonly runSpeed: number;
  /** Character-space horizontal direction/magnitude (-1..1; +X = right, +Z = forward). */
  readonly moveLocalX: number;
  readonly moveLocalZ: number;
  readonly stance: Stance;
  readonly grounded: boolean;
  readonly verticalVelocity: number;
  readonly airTime: number;
  readonly vaulting: boolean;
  readonly landDip: number;
  /** Yaw angular velocity (rad/s; + = turning left / CCW). */
  readonly turnRate: number;
  readonly carrying?: boolean | undefined;
  readonly adsBlend?: number | undefined;
  readonly reloading?: boolean | undefined;
  readonly firing?: boolean | undefined;
  readonly freeLook?: boolean | undefined;
  readonly lean?: number | undefined;
}

export interface LocomotionBlendState {
  primary: LocomotionState;
  readonly lower: DirectionalWeights;
  readonly upper: UpperBodyWeights;
}

export function createDirectionalWeights(): DirectionalWeights {
  return {
    idle: 1,
    fwd: 0,
    back: 0,
    left: 0,
    right: 0,
    jog: 0,
    sprint: 0,
    crouchIdle: 0,
    crouchFwd: 0,
    crouchBack: 0,
    crouchLeft: 0,
    crouchRight: 0,
    proneIdle: 0,
    proneCrawl: 0,
    jumpStart: 0,
    fall: 0,
    land: 0,
    vault: 0,
    turnL: 0,
    turnR: 0
  };
}

export function createUpperBodyWeights(): UpperBodyWeights {
  return { aim: 0, carry: 0, reload: 0, fire: 0, freeLook: 0, lean: 0 };
}

export function createLocomotionBlendState(): LocomotionBlendState {
  return {
    primary: 'idle',
    lower: createDirectionalWeights(),
    upper: createUpperBodyWeights()
  };
}

function finiteOr(v: number | undefined, fallback: number): number {
  return v !== undefined && Number.isFinite(v) ? v : fallback;
}

function zeroDirectional(w: DirectionalWeights): void {
  w.idle = 0;
  w.fwd = 0;
  w.back = 0;
  w.left = 0;
  w.right = 0;
  w.jog = 0;
  w.sprint = 0;
  w.crouchIdle = 0;
  w.crouchFwd = 0;
  w.crouchBack = 0;
  w.crouchLeft = 0;
  w.crouchRight = 0;
  w.proneIdle = 0;
  w.proneCrawl = 0;
  w.jumpStart = 0;
  w.fall = 0;
  w.land = 0;
  w.vault = 0;
  w.turnL = 0;
  w.turnR = 0;
}

/**
 * Pure 2D directional + state-machine blendspace evaluator (v5.0.0, zero allocations).
 * Lower-body weights always sum to 1.0 across every speed, direction, stance, and air state.
 */
export function sampleLocomotionBlend(
  input: LocomotionBlendInput,
  out: LocomotionBlendState
): LocomotionBlendState {
  const w = out.lower;
  const u = out.upper;
  zeroDirectional(w);

  // Upper-body overlay weights (independent of lower-body gait).
  const carrying = input.carrying === true;
  u.carry = carrying ? 1 : 0;
  u.aim = carrying ? 0 : clamp01(finiteOr(input.adsBlend, 0));
  u.reload = carrying ? 0 : input.reloading === true ? 1 : 0;
  u.fire = carrying ? 0 : input.firing === true ? 1 : 0;
  u.freeLook = input.freeLook === true ? 1 : 0;
  u.lean = Math.min(Math.max(finiteOr(input.lean, 0), -1), 1);

  const walk = Math.max(finiteOr(input.walkSpeed, 4.0), 0.1);
  const run = Math.max(finiteOr(input.runSpeed, walk * 2), walk + 0.1);
  const hSpeed = Math.max(finiteOr(input.horizontalSpeed, 0), 0);
  const rawX = finiteOr(input.moveLocalX, 0);
  const rawZ = finiteOr(input.moveLocalZ, 0);
  const dirLen = Math.hypot(rawX, rawZ);
  // Default to forward when speed > 0 without directional hint.
  const nx = dirLen > 1e-4 ? rawX / dirLen : 0;
  const nz = dirLen > 1e-4 ? rawZ / dirLen : hSpeed > 1e-4 ? 1 : 0;
  // Normalize 4-way cardinal shares so fwd+back+left+right = 1.0 (smooth diagonal blend).
  const wFwdRaw = Math.max(nz, 0);
  const wBackRaw = Math.max(-nz, 0);
  const wRightRaw = Math.max(nx, 0);
  const wLeftRaw = Math.max(-nx, 0);
  const cardinalSum = wFwdRaw + wBackRaw + wLeftRaw + wRightRaw;
  const sFwd = cardinalSum > 1e-5 ? wFwdRaw / cardinalSum : 1;
  const sBack = cardinalSum > 1e-5 ? wBackRaw / cardinalSum : 0;
  const sRight = cardinalSum > 1e-5 ? wRightRaw / cardinalSum : 0;
  const sLeft = cardinalSum > 1e-5 ? wLeftRaw / cardinalSum : 0;

  // 1. Vault overrides locomotion cleanly.
  if (input.vaulting) {
    w.vault = 1;
    out.primary = 'vault';
    return out;
  }

  // 2. Airborne states: smooth takeoff -> falling cross-fade (no hard vy step).
  if (!input.grounded) {
    const vy = finiteOr(input.verticalVelocity, 0);
    const airTime = Math.max(finiteOr(input.airTime, 0), 0);
    const byTime = clamp01((airTime - 0.06) / 0.18);
    const byVy = clamp01((0.9 - vy) / 1.4);
    const fallBlend = Math.max(byTime, byVy);
    w.jumpStart = 1 - fallBlend;
    w.fall = fallBlend;
    out.primary = fallBlend > 0.5 ? 'fall' : 'jumpStart';
    return out;
  }

  // 3. Turn-in-place pulse when stationary standing.
  const turnRate = finiteOr(input.turnRate, 0);
  const landDip = clamp01(finiteOr(input.landDip, 0));
  // Smooth stationary envelope (0.04..0.16 m/s) avoids a hard snap starting/stopping walk.
  const stationaryBlend = 1 - clamp01((hSpeed - 0.04) / 0.12);

  // 4. Prone stance: strictly idle vs crawl (zero walk/run leak!).
  if (input.stance === 'prone') {
    const crawlSpeed = walk * 0.32;
    const moving = clamp01((hSpeed - 0.04) / Math.max(crawlSpeed - 0.04, 0.1));
    w.proneIdle = 1 - moving;
    w.proneCrawl = moving;
    out.primary = moving > 0.1 ? 'proneCrawl' : 'proneIdle';
    return out;
  }

  // 5. Crouch stance: crouch-idle + 4-way directional crouch-walk blend.
  if (input.stance === 'crouch') {
    const crouchSpeed = walk * 0.55;
    const moving = clamp01((hSpeed - 0.05) / Math.max(crouchSpeed - 0.05, 0.1));
    w.crouchIdle = 1 - moving;
    w.crouchFwd = moving * sFwd;
    w.crouchBack = moving * sBack;
    w.crouchLeft = moving * sLeft;
    w.crouchRight = moving * sRight;
    out.primary = moving > 0.1 ? 'crouchMove' : 'crouchIdle';
    return out;
  }

  // 6. Standing locomotion: idle / turn-in-place / 4-way walk / jog / forward sprint.
  //    Landing dip blends cleanly over the standing base without snapping at 0.08 m/s;
  //    while running, retain a 0.42 cushion floor so jump->land still compresses smoothly.
  const landEnvelope = 0.42 + 0.58 * stationaryBlend;
  const landWeight = Math.min(landDip * 0.85, 1) * clamp01((landDip - 0.08) / 0.2) * landEnvelope;
  const baseScale = 1 - landWeight;

  const turnWeightRaw =
    Math.abs(turnRate) > 0.65 && landWeight < 0.6
      ? clamp01((Math.abs(turnRate) - 0.65) / 2.2) * baseScale * stationaryBlend
      : 0;
  if (turnWeightRaw > 0) {
    if (turnRate > 0) w.turnL = turnWeightRaw;
    else w.turnR = turnWeightRaw;
  }

  const moving = clamp01((hSpeed - 0.04) / Math.max(walk - 0.04, 0.1));
  const jogCeiling = walk + (run - walk) * 0.52;
  // Forward cone gates jog->sprint linearly (no f² dip on gentle diagonals); strafe/backpedal stay in walk.
  const fwdSprintFactor = clamp01((nz - 0.2) / 0.65);
  const aboveWalk = clamp01((hSpeed - walk) / Math.max(jogCeiling - walk, 0.1)) * fwdSprintFactor;
  const toSprint = clamp01((hSpeed - jogCeiling) / Math.max(run - jogCeiling, 0.1));

  const locoBudget = Math.max(0, baseScale - turnWeightRaw);
  const walkShare = moving * (1 - aboveWalk);
  const jogShare = moving * aboveWalk * (1 - toSprint);
  const sprintShare = moving * aboveWalk * toSprint;

  w.idle = (1 - moving) * locoBudget;
  w.fwd = walkShare * sFwd * locoBudget;
  w.back = walkShare * sBack * locoBudget;
  w.left = walkShare * sLeft * locoBudget;
  w.right = walkShare * sRight * locoBudget;
  w.jog = jogShare * locoBudget;
  w.sprint = sprintShare * locoBudget;
  w.land = landWeight;

  if (stationaryBlend > 0.6 && moving < 0.15) {
    if (turnWeightRaw > 0.15) out.primary = turnRate > 0 ? 'turnLeft' : 'turnRight';
    else out.primary = landWeight > 0.35 ? 'land' : 'idle';
  } else if (sprintShare > 0.35) out.primary = 'sprint';
  else if (jogShare > 0.35) out.primary = 'jog';
  else out.primary = 'walk';
  return out;
}

/**
 * Exponentially damp `current` toward `target` by `alpha` (0..1) and renormalize active weights
 * so the sum stays 1.0 (zero allocations, zero T-pose/double-pose gaps). Tiny residuals snap to 0
 * so inactive clips cleanly settle out of blending.
 */
export function smoothDirectionalWeights(
  current: DirectionalWeights,
  target: DirectionalWeights,
  alpha: number
): DirectionalWeights {
  const t = clamp01(finiteOr(alpha, 1));
  if (t >= 0.999) {
    current.idle = target.idle;
    current.fwd = target.fwd;
    current.back = target.back;
    current.left = target.left;
    current.right = target.right;
    current.jog = target.jog;
    current.sprint = target.sprint;
    current.crouchIdle = target.crouchIdle;
    current.crouchFwd = target.crouchFwd;
    current.crouchBack = target.crouchBack;
    current.crouchLeft = target.crouchLeft;
    current.crouchRight = target.crouchRight;
    current.proneIdle = target.proneIdle;
    current.proneCrawl = target.proneCrawl;
    current.jumpStart = target.jumpStart;
    current.fall = target.fall;
    current.land = target.land;
    current.vault = target.vault;
    current.turnL = target.turnL;
    current.turnR = target.turnR;
    return current;
  }

  const damp = (c: number, g: number): number => {
    const v = c + (g - c) * t;
    return v < 1e-4 && g === 0 ? 0 : v < 0 ? 0 : v;
  };
  current.idle = damp(current.idle, target.idle);
  current.fwd = damp(current.fwd, target.fwd);
  current.back = damp(current.back, target.back);
  current.left = damp(current.left, target.left);
  current.right = damp(current.right, target.right);
  current.jog = damp(current.jog, target.jog);
  current.sprint = damp(current.sprint, target.sprint);
  current.crouchIdle = damp(current.crouchIdle, target.crouchIdle);
  current.crouchFwd = damp(current.crouchFwd, target.crouchFwd);
  current.crouchBack = damp(current.crouchBack, target.crouchBack);
  current.crouchLeft = damp(current.crouchLeft, target.crouchLeft);
  current.crouchRight = damp(current.crouchRight, target.crouchRight);
  current.proneIdle = damp(current.proneIdle, target.proneIdle);
  current.proneCrawl = damp(current.proneCrawl, target.proneCrawl);
  current.jumpStart = damp(current.jumpStart, target.jumpStart);
  current.fall = damp(current.fall, target.fall);
  current.land = damp(current.land, target.land);
  current.vault = damp(current.vault, target.vault);
  current.turnL = damp(current.turnL, target.turnL);
  current.turnR = damp(current.turnR, target.turnR);

  const sum =
    current.idle +
    current.fwd +
    current.back +
    current.left +
    current.right +
    current.jog +
    current.sprint +
    current.crouchIdle +
    current.crouchFwd +
    current.crouchBack +
    current.crouchLeft +
    current.crouchRight +
    current.proneIdle +
    current.proneCrawl +
    current.jumpStart +
    current.fall +
    current.land +
    current.vault +
    current.turnL +
    current.turnR;
  if (sum > 1e-5 && Math.abs(sum - 1) > 1e-6) {
    const inv = 1 / sum;
    current.idle *= inv;
    current.fwd *= inv;
    current.back *= inv;
    current.left *= inv;
    current.right *= inv;
    current.jog *= inv;
    current.sprint *= inv;
    current.crouchIdle *= inv;
    current.crouchFwd *= inv;
    current.crouchBack *= inv;
    current.crouchLeft *= inv;
    current.crouchRight *= inv;
    current.proneIdle *= inv;
    current.proneCrawl *= inv;
    current.jumpStart *= inv;
    current.fall *= inv;
    current.land *= inv;
    current.vault *= inv;
    current.turnL *= inv;
    current.turnR *= inv;
  } else if (!(sum > 1e-5)) {
    current.idle = 1;
  }
  return current;
}
