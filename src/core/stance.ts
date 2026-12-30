/**
 * L0 PLATFORM CORE — single source of truth for player stance specs, transition timings,
 * horizontal prone body footprint, and ceiling-checked stance resolution.
 *
 * Consumed by `PlayerController`, `CameraRig`, `weapon-mount`, and `KinematicPhysics`
 * so heights, radii, speeds, and prone body bounds never drift across layers.
 */

import type { Vec3 } from './vec3.ts';

export type Stance = 'stand' | 'crouch' | 'prone';

export interface StanceCapsule {
  readonly radius: number;
  readonly height: number;
  readonly stepHeight: number;
}

export interface ProneBodyDims {
  readonly halfW: number;
  readonly halfL: number;
  /** Signed forward shift (m) along facing direction; negative pulls box toward feet/pack. */
  readonly rearOffset: number;
}

export interface StanceSpec {
  readonly capsule: StanceCapsule;
  readonly eyeHeight: number;
  readonly weaponHeight: number;
  readonly speedScale: number;
  readonly slopeLimitDeg: number;
  readonly allowSprint: boolean;
  readonly allowJump: boolean;
  readonly proneBody?: ProneBodyDims;
}

export interface ProneObb {
  readonly center: Vec3;
  readonly halfExtents: Vec3;
  readonly yaw: number;
}

export const STANCE_SPECS: Readonly<Record<Stance, StanceSpec>> = {
  stand: {
    capsule: { radius: 0.32, height: 1.7, stepHeight: 0.35 },
    eyeHeight: 1.44,
    weaponHeight: 1.42,
    speedScale: 1.0,
    slopeLimitDeg: 45,
    allowSprint: true,
    allowJump: true
  },
  crouch: {
    capsule: { radius: 0.32, height: 1.15, stepHeight: 0.3 },
    eyeHeight: 1.02,
    weaponHeight: 1.04,
    speedScale: 0.55,
    slopeLimitDeg: 42,
    allowSprint: false,
    allowJump: false
  },
  prone: {
    capsule: { radius: 0.3, height: 0.48, stepHeight: 0.15 },
    eyeHeight: 0.42,
    weaponHeight: 0.26,
    speedScale: 0.32,
    slopeLimitDeg: 32,
    allowSprint: false,
    allowJump: false,
    proneBody: { halfW: 0.3, halfL: 0.825, rearOffset: -0.12 }
  }
};

/** Symmetric stance transition durations (seconds). */
export const STANCE_TRANSITION_SECONDS: Readonly<{
  readonly standCrouch: number;
  readonly crouchProne: number;
  readonly standProne: number;
}> = {
  standCrouch: 0.2,
  crouchProne: 0.32,
  standProne: 0.46
};

export function finite(value: number): number {
  return Number.isFinite(value) ? value : 0;
}

export function stanceTransitionDuration(from: Stance, to: Stance): number {
  if (from === to) return 0;
  if ((from === 'stand' && to === 'crouch') || (from === 'crouch' && to === 'stand')) {
    return STANCE_TRANSITION_SECONDS.standCrouch;
  }
  if ((from === 'crouch' && to === 'prone') || (from === 'prone' && to === 'crouch')) {
    return STANCE_TRANSITION_SECONDS.crouchProne;
  }
  return STANCE_TRANSITION_SECONDS.standProne;
}

function smoothBlend(t: number): number {
  const c = Number.isFinite(t) ? Math.min(Math.max(t, 0), 1) : 1;
  return c * c * (3 - 2 * c);
}

/** Smoothly interpolated eye height (m) between two stances using smoothstep `t` in [0, 1]. */
export function stanceEyeHeight(from: Stance, to: Stance, t: number): number {
  const a = STANCE_SPECS[from].eyeHeight;
  const b = STANCE_SPECS[to].eyeHeight;
  if (!Number.isFinite(t) || t >= 1) return b;
  if (t <= 0) return a;
  return a + (b - a) * smoothBlend(t);
}

/** Smoothly interpolated weapon shoulder height (m) between two stances (zero transition pop). */
export function stanceWeaponHeight(from: Stance, to: Stance, t: number): number {
  const a = STANCE_SPECS[from].weaponHeight;
  const b = STANCE_SPECS[to].weaponHeight;
  if (!Number.isFinite(t) || t >= 1) return b;
  if (t <= 0) return a;
  return a + (b - a) * smoothBlend(t);
}

/** Smoothly interpolated speed scale between two stances (eliminates abrupt speed snaps). */
export function stanceSpeedScale(from: Stance, to: Stance, t: number): number {
  const a = STANCE_SPECS[from].speedScale;
  const b = STANCE_SPECS[to].speedScale;
  if (!Number.isFinite(t) || t >= 1) return b;
  if (t <= 0) return a;
  return a + (b - a) * smoothBlend(t);
}

export interface StanceTorsoBox {
  readonly halfWidth: number;
  readonly halfDepth: number;
  /** Optional forward shift (m) along facing direction; negative shifts the volume rearward. */
  readonly forwardOffset?: number;
  readonly minHeight: number;
  readonly maxHeight: number;
}

/** Stance-aware torso clearance box so crouch/prone arms never clip the chest, pack, or floor. */
export const STANCE_TORSO_CLEARANCE: Readonly<Record<Stance, StanceTorsoBox>> = {
  stand: { halfWidth: 0.2, halfDepth: 0.14, minHeight: 0.8, maxHeight: 1.62 },
  crouch: { halfWidth: 0.2, halfDepth: 0.16, minHeight: 0.48, maxHeight: 1.12 },
  // Shift rearward (-0.22 m) so forward spans [-0.58, +0.14] m: protects the prone torso and
  // backpack behind the braced elbows without pushing the rear weapon grip (+0.18 m) forward.
  prone: { halfWidth: 0.22, halfDepth: 0.36, forwardOffset: -0.22, minHeight: 0.04, maxHeight: 0.34 }
};

export function torsoClearanceFor(stance: Stance): StanceTorsoBox {
  return STANCE_TORSO_CLEARANCE[stance];
}

const STANCE_RANK: Readonly<Record<Stance, number>> = {
  prone: 0,
  crouch: 1,
  stand: 2
};

/**
 * Resolve desired stance with mandatory upward clearance check when raising.
 * - Lowering always succeeds immediately.
 * - `prone -> stand` blocked falls back to `crouch` when clear, else stays `prone`.
 * - `crouch -> stand` blocked stays `crouch`.
 */
export function resolveStanceTransition(
  current: Stance,
  desired: Stance,
  canOccupy: (stance: Stance) => boolean
): Stance {
  if (current === desired) return current;
  if (STANCE_RANK[desired] < STANCE_RANK[current]) return desired;
  if (canOccupy(desired)) return desired;
  if (current === 'prone' && desired === 'stand' && canOccupy('crouch')) {
    return 'crouch';
  }
  return current;
}

/**
 * Horizontal oriented box matching a lying-down body aligned to `facingYaw`.
 * Uses Three.js convention: forward = `(-sin(yaw), 0, -cos(yaw))`, local +Z = `(sin(yaw), 0, cos(yaw))`.
 */
export function proneObbAt(feet: Vec3, facingYaw: number, out?: ProneObb): ProneObb {
  const spec = STANCE_SPECS.prone;
  const body = spec.proneBody!;
  const yaw = finite(facingYaw);
  const sin = Math.sin(yaw);
  const cos = Math.cos(yaw);
  // Shift along forward * rearOffset (negative = shift backward toward legs/backpack).
  const fx = -sin;
  const fz = -cos;
  const cx = finite(feet.x) + fx * body.rearOffset;
  const cy = finite(feet.y) + spec.capsule.height * 0.5;
  const cz = finite(feet.z) + fz * body.rearOffset;
  if (out) {
    out.center.x = cx;
    out.center.y = cy;
    out.center.z = cz;
    out.halfExtents.x = body.halfW;
    out.halfExtents.y = spec.capsule.height * 0.5;
    out.halfExtents.z = body.halfL;
    (out as { yaw: number }).yaw = yaw;
    return out;
  }
  return {
    center: { x: cx, y: cy, z: cz },
    halfExtents: { x: body.halfW, y: spec.capsule.height * 0.5, z: body.halfL },
    yaw
  };
}
