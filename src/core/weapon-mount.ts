/**
 * L0 PLATFORM CORE — where the drawn weapon sits, from stance + aim alone.
 *
 * This used to live in the composition (`main.ts`) and took its origin from
 * `characterFacts().handR` — the *rendered* right hand — every fixed step. That made a closed loop:
 * muzzle → rear-grip IK target → hand position → next step's muzzle. The hand chased its own
 * output forward until the arm's reach clamp locked it straight, and every millimetre of grip
 * wobble re-steered the gun. A simulated weapon must not depend on a rendered one.
 *
 * So the mount is a pure function of the player's stance and the camera's aim line, in metres:
 *  - the gun rides on the **right of the aim line** (not of the body), so it stays where a
 *    third-person camera expects it while the character turns to follow;
 *  - its origin is a shoulder-height point ahead of the chest, and the **muzzle** is `MUZZLE_LEAD`
 *    further along the aim; the barrel's convergence point is re-computed from the muzzle onto the
 *    camera's own line, so the shot still lands under the reticle;
 *  - crouching drops it with the body.
 *
 * The two-bone grip targets derived from this (`WEAPON_REAR_GRIP_OFFSET` / front) are then
 * reachable by both arms, which is what stops the "hands hovering beside the gun" look. Nothing
 * here reads a renderer or allocates.
 */

import { STANCE_SPECS, finite } from './stance.ts';
import type { Vec3 } from './vec3.ts';

/** Height of the weapon's origin above the feet, standing, metres (single source of truth). */
export const WEAPON_SHOULDER_HEIGHT = STANCE_SPECS.stand.weaponHeight;
/** The same, crouched. The stance drops the whole upper body, so the mount drops with it. */
export const WEAPON_SHOULDER_HEIGHT_CROUCHED = STANCE_SPECS.crouch.weaponHeight;
/** The same, prone (belly-crawl mount height so the rifle never floats at standing eye level). */
export const WEAPON_SHOULDER_HEIGHT_PRONE = STANCE_SPECS.prone.weaponHeight;
/**
 * Measured palm-centre offset relative to `hand_r` wrist origin (`operator.glb` socket_hand:
 * `[0, 0.06, 0.02]` m, magnitude ~0.0632 m). Shared between adapters and grip IK so rotating the
 * wrist compensates the lever arm instead of drifting the weapon pivot off the palm.
 */
export const PALM_TO_WRIST_OFFSET: Readonly<{ readonly x: number; readonly y: number; readonly z: number }> =
  Object.freeze({ x: 0, y: 0.06, z: 0.02 });
/** Scalar distance (m) from wrist bone origin to palm grip centre. */
export const PALM_TO_WRIST_DISTANCE = Math.hypot(
  PALM_TO_WRIST_OFFSET.x,
  PALM_TO_WRIST_OFFSET.y,
  PALM_TO_WRIST_OFFSET.z
);

/**
 * Resolve stance-aware weapon shoulder height (m). Single source of truth shared by
 * `resolveWeaponMount` and adapter clearance offsets so crouch/prone never desync.
 */
export function weaponHeightForStance(
  crouched: boolean,
  prone = false,
  weaponHeight?: number
): number {
  if (weaponHeight !== undefined && Number.isFinite(weaponHeight)) return weaponHeight;
  if (prone) return WEAPON_SHOULDER_HEIGHT_PRONE;
  if (crouched) return WEAPON_SHOULDER_HEIGHT_CROUCHED;
  return WEAPON_SHOULDER_HEIGHT;
}
/**
 * Lateral offset of the gun from the aim line, metres. Slightly right of centre, not at the
 * shoulder: the gun has to be *reachable by both arms*, and the imported body's arms are 0.46 m
 * from shoulder to wrist. Biasing it out to 0.1 m put the fore-end 0.48 m from the left shoulder,
 * which the arm could not span — the left hand sat at full extension and was dragged around by the
 * walk clip's own chest sway (measured in the `arms` harness scenario).
 */
export const WEAPON_SIDE_OFFSET = 0.04;
/**
 * Distance from the grip origin to the muzzle, metres. The rear hand then sits
 * `MUZZLE_LEAD − WEAPON_REAR_GRIP_OFFSET` = 0.18 m ahead of the shoulder line and the front hand
 * `MUZZLE_LEAD − WEAPON_FRONT_GRIP_OFFSET` = 0.36 m out — 0.436 m from the *left* shoulder, inside
 * the 0.464 m the imported arm can actually span, with 2.8 cm of margin for the chest's walk sway.
 * (At 0.55 the fore-end was 0.48 m out: unreachable, and the supporting hand sat clamped.)
 */
export const WEAPON_MUZZLE_LEAD = 0.48;
/**
 * Metres back from `WEAPON_MUZZLE_LEAD` where the weapon GLB pivot (`socket_hand` rear grip) sits.
 * Matches `WEAPON_REAR_GRIP_OFFSET` in `three-renderer.ts` so visual muzzle offsets resolve
 * straight from each weapon's measured GLB barrel tip without changing IK reach.
 */
export const WEAPON_GRIP_BACK_OFFSET = 0.30;

/**
 * Per-weapon ergonomic grip geometry measured from each shipped weapon GLB (`assets/models/weapon_*.glb`,
 * rear-grip pivot `(0,0,0)`, muzzle `+Z`, buttstock `-Z`) against `operator.glb`'s measured arm reach
 * (`upperarm 0.2966 m + lowerarm 0.2798 m = 0.5764 m`, shoulders `±0.20 m`).
 *
 * - `sideOffset` seats the buttstock in the right shoulder pocket instead of centre chest.
 * - `rearForward` puts the firing hand forward enough that the buttstock meets the pocket front
 *   rather than clipping back through the neck/shoulder.
 * - `frontForward` places the left support hand out on the **handguard / foregrip / pump**
 *   (not huddled back on the magazine/receiver), with `bladeYawRad` angling the shooter's torso
 *   so the left shoulder reaches forward naturally with a bent elbow.
 */
export interface WeaponGripSpec {
  /** Lateral offset right of the aim line (m). */
  readonly sideOffset: number;
  /** Vertical offset relative to stance `weaponHeight` (m). */
  readonly heightOffset: number;
  /** Firing (rear) hand distance ahead of the shoulder plane (m). */
  readonly rearForward: number;
  /** Support (front) hand distance ahead of the shoulder plane (m). */
  readonly frontForward: number;
  /** Lateral offset for the support hand relative to the barrel axis (m; negative = left). */
  readonly frontSideOffset: number;
  /** Vertical offset for the support hand relative to the barrel axis (m; negative = underside). */
  readonly frontYOffset: number;
  /** Tactical torso-blading yaw (rad; negative pulls right shoulder back & left shoulder forward). */
  readonly bladeYawRad: number;
  /** Inward lateral tuck while ADS (m; negative moves toward centre sightline). */
  readonly adsSideOffset: number;
  /** Lift toward cheek/optic line while ADS (m). */
  readonly adsHeightOffset: number;
  /** Compact one-hand / cup-grip sidearm flag. */
  readonly isPistol: boolean;
}

export const WEAPON_GRIP_SPECS: Readonly<Record<string, WeaponGripSpec>> = {
  'weapon/pistol-fitter': {
    // Sidearm (z: -0.047..+0.171): compact forward isosceles cup-grip.
    sideOffset: 0.075,
    heightOffset: -0.07,
    rearForward: 0.34,
    frontForward: 0.325,
    frontSideOffset: -0.026,
    frontYOffset: -0.024,
    bladeYawRad: 0,
    adsSideOffset: -0.025,
    adsHeightOffset: 0.05,
    isPistol: true
  },
  'weapon/smg-rumble': {
    // SMG (z: -0.214..+0.349): stock in right shoulder pocket + forward vertical grip.
    sideOffset: 0.105,
    heightOffset: -0.1,
    rearForward: 0.27,
    frontForward: 0.45,
    frontSideOffset: -0.012,
    frontYOffset: -0.035,
    bladeYawRad: -0.24,
    adsSideOffset: -0.02,
    adsHeightOffset: 0.045,
    isPistol: false
  },
  'weapon/ar-vanguard': {
    // Assault rifle (z: -0.277..+0.585): stock seated in shoulder pocket, left hand on handguard (+0.23 m).
    sideOffset: 0.11,
    heightOffset: -0.1,
    rearForward: 0.29,
    frontForward: 0.52,
    frontSideOffset: -0.015,
    frontYOffset: 0.015,
    bladeYawRad: -0.34,
    adsSideOffset: -0.02,
    adsHeightOffset: 0.045,
    isPistol: false
  },
  'weapon/shotgun-yardboss': {
    // Pump shotgun (z: -0.304..+0.640): stock in shoulder pocket, left hand forward on pump (+0.25 m).
    sideOffset: 0.115,
    heightOffset: -0.105,
    rearForward: 0.3,
    frontForward: 0.55,
    frontSideOffset: -0.015,
    frontYOffset: 0.005,
    bladeYawRad: -0.38,
    adsSideOffset: -0.02,
    adsHeightOffset: 0.04,
    isPistol: false
  },
  'weapon/dmr-longline': {
    // DMR (z: -0.307..+0.766): stock in shoulder pocket, left hand on forward rail (+0.26 m).
    sideOffset: 0.115,
    heightOffset: -0.095,
    rearForward: 0.3,
    frontForward: 0.56,
    frontSideOffset: -0.015,
    frontYOffset: 0.01,
    bladeYawRad: -0.42,
    adsSideOffset: -0.022,
    adsHeightOffset: 0.05,
    isPistol: false
  },
  'weapon/sniper-tallpine': {
    // Bolt sniper (z: -0.294..+0.916): stock in shoulder pocket, left hand on fore-end (+0.27 m).
    sideOffset: 0.12,
    heightOffset: -0.095,
    rearForward: 0.3,
    frontForward: 0.57,
    frontSideOffset: -0.015,
    frontYOffset: 0.01,
    bladeYawRad: -0.44,
    adsSideOffset: -0.025,
    adsHeightOffset: 0.05,
    isPistol: false
  }
};

/** Lookup per-weapon grip geometry, or `null` for unknown weapon IDs. */
export function weaponGripSpecOf(weaponId: string | null | undefined): WeaponGripSpec | null {
  if (typeof weaponId !== 'string' || weaponId.length === 0) return null;
  return WEAPON_GRIP_SPECS[weaponId] ?? null;
}

/**
 * Measured forward barrel tip (`max.z`, metres, rear-grip origin) for each shipped weapon GLB
 * (`assets/models/weapon_*.glb`). Keeps flash/tracer origins pinned to the rendered barrel tip
 * while `WEAPON_MUZZLE_LEAD` continues to govern the reachable arm-IK envelope.
 */
export const WEAPON_MUZZLE_LOCAL_Z: Readonly<Record<string, number>> = {
  'weapon/pistol-fitter': 0.171,
  'weapon/smg-rumble': 0.349,
  'weapon/ar-vanguard': 0.585,
  'weapon/shotgun-yardboss': 0.640,
  'weapon/dmr-longline': 0.766,
  'weapon/sniper-tallpine': 0.916
};

/** Return the weapon GLB's local barrel tip Z (metres), or `null` for unknown weapon IDs. */
export function weaponMuzzleLocalZ(weaponId: string | null | undefined): number | null {
  if (typeof weaponId !== 'string' || weaponId.length === 0) return null;
  const z = WEAPON_MUZZLE_LOCAL_Z[weaponId];
  return typeof z === 'number' && Number.isFinite(z) ? z : null;
}

/**
 * Shift a simulation shot origin (`WEAPON_MUZZLE_LEAD` ahead of shoulder) along the shot
 * direction onto the rendered weapon GLB's barrel tip, writing into `out` (zero allocations).
 * Falls back to copying `shotOrigin` verbatim when `weaponId` has no authored muzzle offset.
 */
export function resolveVisualMuzzle(
  shotOrigin: Vec3,
  shotDirection: Vec3,
  weaponId: string | null | undefined,
  out: { x: number; y: number; z: number },
  rearBackOffset: number = WEAPON_GRIP_BACK_OFFSET
): { x: number; y: number; z: number } {
  const ox = finite(shotOrigin.x);
  const oy = finite(shotOrigin.y);
  const oz = finite(shotOrigin.z);
  const localZ = weaponMuzzleLocalZ(weaponId);
  if (localZ === null) {
    out.x = ox;
    out.y = oy;
    out.z = oz;
    return out;
  }
  const dx = finite(shotDirection.x);
  const dy = finite(shotDirection.y);
  const dz = finite(shotDirection.z);
  const len = Math.hypot(dx, dy, dz);
  if (!(len > 1e-6) || !Number.isFinite(len)) {
    out.x = ox;
    out.y = oy;
    out.z = oz;
    return out;
  }
  const shift = localZ - finite(rearBackOffset);
  out.x = ox + (dx / len) * shift;
  out.y = oy + (dy / len) * shift;
  out.z = oz + (dz / len) * shift;
  return out;
}
/** How far along the camera's line the aim is converged, metres. */
export const AIM_CONVERGENCE_M = 60;

/** The aim line the weapon is mounted on: the camera's eye and the point it is looking at. */
export interface WeaponAimLine {
  readonly eye: Vec3;
  readonly target: Vec3;
}

/** The stance the mount follows. `position` is at the player's feet. */
export interface WeaponStance {
  readonly position: Vec3;
  readonly facingYaw: number;
  readonly crouched: boolean;
  readonly prone?: boolean | undefined;
  /** v5.0.0: smoothly interpolated weapon shoulder height (m) — eliminates stance transition pops. */
  readonly weaponHeight?: number | undefined;
  /** Optional per-weapon shoulder-pocket lateral offset (m); defaults to `WEAPON_SIDE_OFFSET`. */
  readonly sideOffset?: number | undefined;
}

/** Mutable mount, rewritten every step (no allocation in the fixed loop). */
export interface WeaponMount {
  readonly muzzle: { x: number; y: number; z: number };
  readonly aimDirection: { x: number; y: number; z: number };
}

export function createWeaponMount(): WeaponMount {
  return {
    muzzle: { x: 0, y: 0, z: 0 },
    aimDirection: { x: 0, y: 0, z: -1 }
  };
}

/**
 * Resolve the mount for this step into `out`. Returns `out` (the caller owns the buffer).
 *
 * Degenerate input never produces NaN: a zero-length camera line falls back to the body's facing,
 * and an aim that is exactly vertical falls back to the body's own lateral axis.
 */
export function resolveWeaponMount(
  aim: WeaponAimLine,
  stance: WeaponStance,
  out: WeaponMount
): WeaponMount {
  const feetX = finite(stance.position.x);
  const feetY = finite(stance.position.y);
  const feetZ = finite(stance.position.z);
  const yaw = finite(stance.facingYaw);

  // 1. The aim direction (unit). A zero-length line means "straight ahead from the body".
  let dx = finite(aim.target.x) - finite(aim.eye.x);
  let dy = finite(aim.target.y) - finite(aim.eye.y);
  let dz = finite(aim.target.z) - finite(aim.eye.z);
  let length = Math.hypot(dx, dy, dz);
  if (!(length > 1e-6) || !Number.isFinite(length)) {
    dx = -Math.sin(yaw);
    dy = 0;
    dz = -Math.cos(yaw);
    length = 1;
  }
  dx /= length;
  dy /= length;
  dz /= length;

  // 2. The lateral axis: horizontal, perpendicular to the aim, on the shooter's right. The body's
  //    own right is the fallback for a near-vertical aim (looking straight up/down).
  let rightX = -dz;
  let rightZ = dx;
  let rightLength = Math.hypot(rightX, rightZ);
  if (!(rightLength > 1e-4)) {
    rightX = Math.cos(yaw);
    rightZ = -Math.sin(yaw);
    rightLength = 1;
  }
  rightX /= rightLength;
  rightZ /= rightLength;

  // 3. Origin at shoulder height, right of the aim line. Smooth `weaponHeight` eliminates
  //    crouch <-> prone pops; otherwise falls back to discrete `STANCE_SPECS` heights.
  const height = weaponHeightForStance(stance.crouched, stance.prone === true, stance.weaponHeight);
  const sideOffset =
    stance.sideOffset !== undefined && Number.isFinite(stance.sideOffset)
      ? stance.sideOffset
      : WEAPON_SIDE_OFFSET;
  const originX = feetX + rightX * sideOffset;
  const originY = feetY + height;
  const originZ = feetZ + rightZ * sideOffset;
  out.muzzle.x = originX + dx * WEAPON_MUZZLE_LEAD;
  out.muzzle.y = originY + dy * WEAPON_MUZZLE_LEAD;
  out.muzzle.z = originZ + dz * WEAPON_MUZZLE_LEAD;

  // 4. Converge from the muzzle onto the camera's own line, so a barrel that is not at the eye
  //    still puts its rounds under the reticle instead of parallel to it.
  const aimX = finite(aim.eye.x) + dx * AIM_CONVERGENCE_M;
  const aimY = finite(aim.eye.y) + dy * AIM_CONVERGENCE_M;
  const aimZ = finite(aim.eye.z) + dz * AIM_CONVERGENCE_M;
  let ax = aimX - out.muzzle.x;
  let ay = aimY - out.muzzle.y;
  let az = aimZ - out.muzzle.z;
  const aimLength = Math.hypot(ax, ay, az);
  if (!(aimLength > 1e-6) || !Number.isFinite(aimLength)) {
    ax = dx;
    ay = dy;
    az = dz;
  } else {
    ax /= aimLength;
    ay /= aimLength;
    az /= aimLength;
  }
  out.aimDirection.x = ax;
  out.aimDirection.y = ay;
  out.aimDirection.z = az;
  return out;
}

/** Input for sprint low-ready weapon carry pose (pure, zero allocations). */
export interface LowReadyGripInput {
  readonly rear: Vec3;
  readonly front: Vec3;
  readonly aimDir: Vec3;
  readonly bodyRightX: number;
  readonly bodyRightZ: number;
  /** 0 = combat ready, 1 = full sprint low-ready carry diagonally across chest. */
  readonly blend: number;
  readonly isPistol?: boolean | undefined;
}

/** Mutated output buffer for sprint low-ready grip and weapon orientation. */
export interface LowReadyGripOut {
  readonly rear: { x: number; y: number; z: number };
  readonly front: { x: number; y: number; z: number };
  readonly aimDir: { x: number; y: number; z: number };
  /** Extra torso-twist adjustment (rad) while carrying diagonally across chest. */
  bladeDelta: number;
  /** Weapon cant roll about its local +Z barrel axis (rad; negative hugs chest plate). */
  rollRad: number;
}

export function createLowReadyGripOut(): LowReadyGripOut {
  return {
    rear: { x: 0, y: 0, z: 0 },
    front: { x: 0, y: 0, z: 0 },
    aimDir: { x: 0, y: 0, z: -1 },
    bladeDelta: 0,
    rollRad: 0
  };
}

/**
 * Blend a combat-ready two-handed weapon grip into a crisp diagonal sprint low-ready carry pose.
 *
 * - Long guns drop slightly right-of-ribcage and sweep diagonally left & down across the chest
 *   with a slight inward roll so the optic hugs the carrier without poking the chin or torso.
 * - Pistols tuck compactly in front of the sternum pitched downward.
 * - Preserves the exact weapon grip span (`|front - rear|`) and relative support-hand offset so
 *   both hands stay solidly grounded on the rifle/pistol grip specs throughout the transition.
 */
export function resolveSprintLowReadyGrip(
  input: LowReadyGripInput,
  out: LowReadyGripOut
): LowReadyGripOut {
  const rx0 = finite(input.rear.x);
  const ry0 = finite(input.rear.y);
  const rz0 = finite(input.rear.z);
  const fx0 = finite(input.front.x);
  const fy0 = finite(input.front.y);
  const fz0 = finite(input.front.z);

  const b = Math.min(Math.max(finite(input.blend), 0), 1);

  // Unit aim direction (fall back to front - rear, then -Z).
  let ax = finite(input.aimDir.x);
  let ay = finite(input.aimDir.y);
  let az = finite(input.aimDir.z);
  let aLen = Math.hypot(ax, ay, az);
  if (!(aLen > 1e-6) || !Number.isFinite(aLen)) {
    ax = fx0 - rx0;
    ay = fy0 - ry0;
    az = fz0 - rz0;
    aLen = Math.hypot(ax, ay, az);
  }
  if (!(aLen > 1e-6) || !Number.isFinite(aLen)) {
    ax = 0;
    ay = 0;
    az = -1;
  } else {
    ax /= aLen;
    ay /= aLen;
    az /= aLen;
  }

  if (b <= 1e-6) {
    out.rear.x = rx0;
    out.rear.y = ry0;
    out.rear.z = rz0;
    out.front.x = fx0;
    out.front.y = fy0;
    out.front.z = fz0;
    out.aimDir.x = ax;
    out.aimDir.y = ay;
    out.aimDir.z = az;
    out.bladeDelta = 0;
    out.rollRad = 0;
    return out;
  }

  // Body horizontal basis: forward = (brZ, -brX) matching PlayerController's yaw convention.
  let brX = finite(input.bodyRightX);
  let brZ = finite(input.bodyRightZ);
  const brLen = Math.hypot(brX, brZ);
  if (!(brLen > 1e-6) || !Number.isFinite(brLen)) {
    brX = 1;
    brZ = 0;
  } else {
    brX /= brLen;
    brZ /= brLen;
  }
  const bfX = brZ;
  const bfZ = -brX;

  const isPistol = input.isPistol === true;
  const dropY = (isPistol ? -0.22 : -0.2) * b;
  const shiftRight = (isPistol ? 0.0 : 0.01) * b;
  const shiftFwd = (isPistol ? -0.08 : -0.06) * b;

  // Compute the ready weapon's orthonormal basis so the support hand's exact local offset
  // (forward span, lateral offset, underside Y offset) rides rigidly with the canted barrel.
  let urX = -az;
  let urY = 0;
  let urZ = ax;
  const urLen = Math.hypot(urX, urZ);
  if (urLen > 1e-4) {
    urX /= urLen;
    urZ /= urLen;
  } else {
    urX = brX;
    urZ = brZ;
  }
  // `right × aim` yields weapon local +Y (world up at level aim).
  const uuX = urY * az - urZ * ay;
  const uuY = urZ * ax - urX * az;
  const uuZ = urX * ay - urY * ax;

  const relX = fx0 - rx0;
  const relY = fy0 - ry0;
  const relZ = fz0 - rz0;
  const localFwd = relX * ax + relY * ay + relZ * az;
  const localRight = relX * urX + relY * urY + relZ * urZ;
  const localUp = relX * uuX + relY * uuY + relZ * uuZ;

  // Rotate aim direction diagonally left (+yaw about world +Y) then downward (pitch around
  // the new horizontal right axis).
  const yawLeft = (isPistol ? 0.3 : 0.72) * b;
  const pitchDown = (isPistol ? -0.58 : -0.38) * b;
  const cosY = Math.cos(yawLeft);
  const sinY = Math.sin(yawLeft);
  const yx = ax * cosY + az * sinY;
  const yy = ay;
  const yz = -ax * sinY + az * cosY;

  // Horizontal right perpendicular to yawed aim.
  let nrX = -yz;
  let nrZ = yx;
  const nrLen = Math.hypot(nrX, nrZ);
  if (nrLen > 1e-4) {
    nrX /= nrLen;
    nrZ /= nrLen;
  } else {
    nrX = brX;
    nrZ = brZ;
  }
  // Rodrigues pitch around (nrX, 0, nrZ): negative tilts muzzle downward.
  const cosP = Math.cos(pitchDown);
  const sinP = Math.sin(pitchDown);
  const crossX = -nrZ * yy;
  const crossY = nrZ * yx - nrX * yz;
  const crossZ = nrX * yy;
  const rDot = nrX * yx + nrZ * yz;
  let dx = yx * cosP + crossX * sinP + nrX * rDot * (1 - cosP);
  let dy = yy * cosP + crossY * sinP;
  let dz = yz * cosP + crossZ * sinP + nrZ * rDot * (1 - cosP);
  const dLen = Math.hypot(dx, dy, dz);
  if (dLen > 1e-6 && Number.isFinite(dLen)) {
    dx /= dLen;
    dy /= dLen;
    dz /= dLen;
  } else {
    dx = ax;
    dy = ay;
    dz = az;
  }

  // Orthonormal frame of the canted barrel matching `orientWeaponSocket`'s local +Z roll
  // (`rollRad < 0` tilts the top rail slightly left/outward away from the shooter's chin).
  const rollRad = (isPistol ? -0.18 : -0.34) * b;
  const buX = -dy * nrZ; // nr × d with nrY = 0
  const buY = nrZ * dx - nrX * dz;
  const buZ = dy * nrX;
  const cosR = Math.cos(rollRad);
  const sinR = Math.sin(rollRad);
  const rrX = nrX * cosR - buX * sinR;
  const rrY = -buY * sinR;
  const rrZ = nrZ * cosR - buZ * sinR;
  const ruX = buX * cosR + nrX * sinR;
  const ruY = buY * cosR;
  const ruZ = buZ * cosR + nrZ * sinR;

  const rearX = rx0 + brX * shiftRight + bfX * shiftFwd;
  const rearY = ry0 + dropY;
  const rearZ = rz0 + brZ * shiftRight + bfZ * shiftFwd;

  out.rear.x = rearX;
  out.rear.y = rearY;
  out.rear.z = rearZ;
  out.front.x = rearX + dx * localFwd + rrX * localRight + ruX * localUp;
  out.front.y = rearY + dy * localFwd + rrY * localRight + ruY * localUp;
  out.front.z = rearZ + dz * localFwd + rrZ * localRight + ruZ * localUp;
  out.aimDir.x = dx;
  out.aimDir.y = dy;
  out.aimDir.z = dz;
  out.bladeDelta = (isPistol ? 0.08 : 0.22) * b;
  out.rollRad = rollRad;
  return out;
}
