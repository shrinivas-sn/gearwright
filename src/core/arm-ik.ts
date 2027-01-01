/**
 * L0 PLATFORM CORE — grip reach, elbow stability and two-hand carry geometry.
 *
 * The arm pass (18/10/2026) found that the "broken hands" were not a sampling problem: the bodies
 * were being asked to put a hand on a point a human arm cannot reach, and the imported body's bend
 * plane was taken from whichever side the current clip happened to leave the elbow on — which flips
 * when the arm is nearly straight. Both are geometry, so both live here: numbers in, numbers out,
 * no `three`, no allocation in the frame loop (every entry point writes into an `out` buffer, the
 * same convention as `vec3.ts` and `character-pose.ts`).
 *
 * Four ideas, each pinned by `tests/logic/arm-ik.test.ts`:
 *  1. **Reach is a hard constraint.** A hand target beyond the arm is clamped *along its own
 *     direction*, never dropped and never pulled back toward the body, so the arm keeps aiming at
 *     the thing even when it cannot touch it.
 *  2. **The elbow has one plane and keeps it.** `ElbowPole` follows a preferred bend direction at a
 *     bounded angular rate, so a fast aim sweep rotates the arm instead of teleporting the elbow
 *     from one side to the other.
 *  3. **Two hands bracket a part.** A carried object is held at two points either side of its
 *     centre, not both hands on the same atom (which is what makes a carry read as touching a
 *     prop rather than holding it).
 *  4. **Hands stay outside the body.** `clampOutsideTorso` pushes a grip point that has ended up
 *     inside the torso out through the nearest face, and `clampTurnDirection` gives the wrist a
 *     bounded step back toward the forearm's line, so the hand neither folds backwards nor spins
 *     through the chest when the aim swings behind the character.
 */

import { torsoClearanceFor, type Stance } from './stance.ts';
import type { Vec3 } from './vec3.ts';

const EPS = 1e-6;
/** A grip point exactly at full reach leaves a visibly locked elbow; keep a hair inside it. */
const REACH_MARGIN = 1e-3;
/** Half the distance between the two hands on a carried part, metres. */
export const CARRY_HAND_SPREAD = 0.17;
/** Minimum / maximum half-spread (m) when bracketing a carried part via `splitGripForPart`. */
export const CARRY_MIN_HAND_SPREAD = 0.07;
export const CARRY_MAX_HAND_SPREAD = 0.34;
/** Forearm pronation (negative) and supination (positive) limits, radians (~−80°..+90°). */
export const FOREARM_PRONATION_LIMIT = -1.4;
export const FOREARM_SUPINATION_LIMIT = 1.57;

/** Mutable target the caller owns (the `out`-buffer discipline). */
export interface GripPoint {
  x: number;
  y: number;
  z: number;
}

/** Mutable critically damped spring state (zero-alloc). */
export interface SpringState {
  value: number;
  velocity: number;
}

/** Minimal mutable quaternion buffer (compatible with `THREE.Quaternion`, zero-alloc). */
export interface QuatLike {
  x: number;
  y: number;
  z: number;
  w: number;
}

export function createSpringState(value = 0, velocity = 0): SpringState {
  return { value: finite(value), velocity: finite(velocity) };
}

/**
 * Holden's exact closed-form critically damped spring (*Spring-It-On*).
 * Unconditionally stable for any `dt >= 0`, zero allocations, finite-safe.
 * Mutates `state` in place and returns `state.value`.
 */
export function dampSpringScalar(
  state: SpringState,
  goal: number,
  halfLife: number,
  dt: number
): number {
  const safeGoal = finite(goal);
  const safeDt = Math.max(finite(dt), 0);
  const currentVal = finite(state.value);
  const currentVel = finite(state.velocity);
  state.value = currentVal;
  state.velocity = currentVel;
  if (safeDt <= 0) return currentVal;
  const safeHalfLife = finite(halfLife);
  if (!(safeHalfLife > 1e-5)) {
    state.value = safeGoal;
    state.velocity = 0;
    return safeGoal;
  }
  const y = (2 * Math.LN2) / safeHalfLife;
  const j0 = currentVal - safeGoal;
  const j1 = currentVel + j0 * y;
  const eydt = Math.exp(-y * safeDt);
  const nextVal = eydt * (j0 + j1 * safeDt) + safeGoal;
  const nextVel = eydt * (currentVel - j1 * y * safeDt);
  if (!Number.isFinite(nextVal) || !Number.isFinite(nextVel)) {
    state.value = safeGoal;
    state.velocity = 0;
    return safeGoal;
  }
  state.value = nextVal;
  state.velocity = nextVel;
  return nextVal;
}

/**
 * Shortest-arc critically damped angular spring (radians).
 * Wraps the current angle and error into `(−π, π]` so crossing ±π never spins the long way round.
 */
export function dampSpringAngle(
  state: SpringState,
  goalRad: number,
  halfLife: number,
  dt: number
): number {
  const current = wrapAngle(state.value);
  const delta = wrapAngle(finite(goalRad) - current);
  state.value = current;
  const stepped = dampSpringScalar(state, current + delta, halfLife, dt);
  const wrapped = wrapAngle(stepped);
  state.value = wrapped;
  return wrapped;
}

/**
 * Chou's swing-twist quaternion decomposition: `q = qSwing * qTwist`, where `qTwist` is a pure
 * rotation around `axis` (normalised internally) and `qSwing` is perpendicular to it.
 *
 * Includes the 180° perpendicular singularity guard (defaults twist to identity) and enforces
 * shortest-arc hemisphere (`outTwist.w >= 0`). Returns the signed twist angle in `(−π, π]`.
 * Zero allocations; safe to alias `outSwing` with `q` when `outTwist` is distinct.
 */
export function decomposeSwingTwist(
  q: Readonly<QuatLike>,
  axis: Vec3,
  outSwing: QuatLike,
  outTwist: QuatLike
): number {
  let qx = finite(q.x);
  let qy = finite(q.y);
  let qz = finite(q.z);
  let qw = finite(q.w);
  const qLen = Math.hypot(qx, qy, qz, qw);
  if (!(qLen > EPS) || !Number.isFinite(qLen)) {
    outSwing.x = 0;
    outSwing.y = 0;
    outSwing.z = 0;
    outSwing.w = 1;
    outTwist.x = 0;
    outTwist.y = 0;
    outTwist.z = 0;
    outTwist.w = 1;
    return 0;
  }
  qx /= qLen;
  qy /= qLen;
  qz /= qLen;
  qw /= qLen;

  let ax = finite(axis.x);
  let ay = finite(axis.y);
  let az = finite(axis.z);
  const aLen = Math.hypot(ax, ay, az);
  if (!(aLen > EPS) || !Number.isFinite(aLen)) {
    outSwing.x = qx;
    outSwing.y = qy;
    outSwing.z = qz;
    outSwing.w = qw;
    outTwist.x = 0;
    outTwist.y = 0;
    outTwist.z = 0;
    outTwist.w = 1;
    return 0;
  }
  ax /= aLen;
  ay /= aLen;
  az /= aLen;

  const proj = qx * ax + qy * ay + qz * az;
  let tx = ax * proj;
  let ty = ay * proj;
  let tz = az * proj;
  let tw = qw;
  const tLenSq = tx * tx + ty * ty + tz * tz + tw * tw;
  if (tLenSq > 1e-8 && Number.isFinite(tLenSq)) {
    const invT = 1 / Math.sqrt(tLenSq);
    tx *= invT;
    ty *= invT;
    tz *= invT;
    tw *= invT;
    if (tw < 0) {
      tx = -tx;
      ty = -ty;
      tz = -tz;
      tw = -tw;
    }
  } else {
    // 180° perpendicular singularity: treat twist as identity.
    tx = 0;
    ty = 0;
    tz = 0;
    tw = 1;
  }

  // qSwing = q * conj(qTwist)
  const cx = -tx;
  const cy = -ty;
  const cz = -tz;
  const cw = tw;
  const sx = qw * cx + qx * cw + qy * cz - qz * cy;
  const sy = qw * cy - qx * cz + qy * cw + qz * cx;
  const sz = qw * cz + qx * cy - qy * cx + qz * cw;
  const sw = qw * cw - qx * cx - qy * cy - qz * cz;
  const sLen = Math.hypot(sx, sy, sz, sw);
  if (sLen > EPS && Number.isFinite(sLen)) {
    outSwing.x = sx / sLen;
    outSwing.y = sy / sLen;
    outSwing.z = sz / sLen;
    outSwing.w = sw / sLen;
  } else {
    outSwing.x = 0;
    outSwing.y = 0;
    outSwing.z = 0;
    outSwing.w = 1;
  }
  outTwist.x = tx;
  outTwist.y = ty;
  outTwist.z = tz;
  outTwist.w = tw;

  return wrapAngle(2 * Math.atan2(tx * ax + ty * ay + tz * az, tw));
}

/**
 * Clamp an asymmetric twist angle (radians) into `[minAngle, maxAngle]`.
 * Defaults to forearm pronation `FOREARM_PRONATION_LIMIT` (−1.40 rad) .. supination
 * `FOREARM_SUPINATION_LIMIT` (+1.57 rad).
 */
export function clampTwistAngle(
  angle: number,
  minAngle: number = FOREARM_PRONATION_LIMIT,
  maxAngle: number = FOREARM_SUPINATION_LIMIT
): number {
  const value = wrapAngle(angle);
  const lo = finite(minAngle);
  const hi = finite(maxAngle);
  const min = Math.min(lo, hi);
  const max = Math.max(lo, hi);
  return Math.min(Math.max(value, min), max);
}

function finite(value: number): number {
  return Number.isFinite(value) ? value : 0;
}

/**
 * Clamp `target` into the shell `[minReach, maxReach]` around `root`, along the root→target
 * direction, writing the result into `out`. Returns the distance the hand can actually achieve
 * (0 for a degenerate or non-finite target, which callers treat as "no solve").
 *
 * Direction is preserved: a target out of reach is *aimed at*, not abandoned. This is the property
 * that keeps a reaching arm pointing at the part instead of snapping back to the body.
 */
export function clampGripTarget(
  root: Vec3,
  target: Vec3,
  minReach: number,
  maxReach: number,
  out: GripPoint
): number {
  const rx = finite(root.x);
  const ry = finite(root.y);
  const rz = finite(root.z);
  let dx = finite(target.x) - rx;
  let dy = finite(target.y) - ry;
  let dz = finite(target.z) - rz;
  const distance = Math.hypot(dx, dy, dz);
  if (!(distance > EPS) || !Number.isFinite(distance)) {
    out.x = rx;
    out.y = ry;
    out.z = rz;
    return 0;
  }

  const min = Math.max(finite(minReach), 0);
  const max = Math.max(finite(maxReach), min + REACH_MARGIN);
  // Min reach is a bone-length constraint (a two-bone chain cannot fold tighter than |a−b|);
  // max reach is the straight arm.
  const reach = Math.min(Math.max(distance, min), max - REACH_MARGIN);
  out.x = rx + (dx / distance) * reach;
  out.y = ry + (dy / distance) * reach;
  out.z = rz + (dz / distance) * reach;
  return reach;
}

/**
 * Split a carried part's centre into a left/right grip, `spread` metres either side of it along
 * the character's lateral axis. `rightX`/`rightZ` is that axis in the same space as the target
 * (world or character), unit length; `spread` is half the separation between the hands.
 */
export function splitGrip(
  target: Vec3,
  rightX: number,
  rightZ: number,
  spread: number,
  outLeft: GripPoint,
  outRight: GripPoint
): void {
  const half = Math.max(finite(spread), 0);
  const ax = finite(rightX);
  const az = finite(rightZ);
  const length = Math.hypot(ax, az);
  // A degenerate axis means the body has no lateral direction this frame: put both hands on the
  // centre rather than inventing one, so the arms still aim at the part.
  const sx = length > EPS ? (ax / length) * half : 0;
  const sz = length > EPS ? (az / length) * half : 0;
  const tx = finite(target.x);
  const ty = finite(target.y);
  const tz = finite(target.z);
  outLeft.x = tx - sx;
  outLeft.y = ty;
  outLeft.z = tz - sz;
  outRight.x = tx + sx;
  outRight.y = ty;
  outRight.z = tz + sz;
}

/**
 * Split a carried part's grip anchor into left/right hand targets that bracket the actual side
 * faces/rims of a yaw-rotated part along the body's lateral axis `(rightX, rightZ)`.
 *
 * Computes the box's exact projected half-width along `right` in the part's own rotated frame
 * (`|lx|*hx + |lz|*hz`), clamped into `[minSpread, maxSpread]` (default `[0.07, 0.34]` m) so tiny
 * plates never stack both hands on one point and wide crates stay within arm span.
 * Returns the applied half-spread (metres). Falls back to `CARRY_HAND_SPREAD` on invalid extents.
 */
export function splitGripForPart(
  target: Vec3,
  rightX: number,
  rightZ: number,
  halfExtents: { readonly x: number; readonly y?: number; readonly z: number },
  heldYaw: number,
  outLeft: GripPoint,
  outRight: GripPoint,
  minSpread: number = CARRY_MIN_HAND_SPREAD,
  maxSpread: number = CARRY_MAX_HAND_SPREAD
): number {
  const lo = Math.max(finite(minSpread), 0);
  const hi = Math.max(finite(maxSpread), lo);
  const ax = finite(rightX);
  const az = finite(rightZ);
  const axisLen = Math.hypot(ax, az);
  if (!(axisLen > EPS) || !Number.isFinite(axisLen)) {
    splitGrip(target, 0, 0, 0, outLeft, outRight);
    return 0;
  }
  const rx = ax / axisLen;
  const rz = az / axisLen;

  const hx = Math.abs(finite(halfExtents.x));
  const hz = Math.abs(finite(halfExtents.z));
  let spread: number;
  if (hx > EPS || hz > EPS) {
    // Transform body lateral axis into box-local frame (`rotation.y = heldYaw`, matching `carryGripPoint`).
    const cos = Math.cos(finite(heldYaw));
    const sin = Math.sin(finite(heldYaw));
    const lx = cos * rx - sin * rz;
    const lz = sin * rx + cos * rz;
    const projectedHalfWidth = Math.abs(lx) * hx + Math.abs(lz) * hz;
    spread = Math.min(Math.max(projectedHalfWidth, lo), hi);
  } else {
    spread = Math.min(Math.max(CARRY_HAND_SPREAD, lo), hi);
  }

  splitGrip(target, rx, rz, spread, outLeft, outRight);
  return spread;
}

/**
 * How far in front of the torso anchor a carried part's **centre** must sit so that its near
 * face lands inside a two-handed grip.
 *
 * The old carry used one fixed distance (1.35 m) for every part, which no arm can span: the
 * hands clamped at their reach and the part floated ~0.9 m beyond the fingers for the whole
 * carry — it read as telekinesis, and it is what "the hands move oddly" looked like from the
 * outside. The distance is now the part's own size plus the reach the body has with its elbows
 * bent, so the hands close on the surface of a gear and on the surface of a boiler alike.
 *
 * The part's plan-view **circumradius** (half-diagonal, `hypot(hx, hz)`) is used rather than the
 * extent along the current aim line. That is the one number that bounds the box in *every* yaw —
 * the largest half extent does not, because a box turned 45° presents its corner, which sticks out
 * `hypot(hx, hz)` — so the value is **rotation-invariant**: turning a part in your hands (the
 * `Q`/`F` rotate) never lunges it toward or away from the chest, and no orientation can put a
 * corner through the player's own capsule.
 *
 * `minDistance` guards a very thin part (a plate's 0.05 m half extent would otherwise sit inside
 * the body); `maxDistance` keeps the deal the old constant made — nothing is ever carried further
 * out than that — so a large part is clamped, never floated.
 */
export function carryHoldDistance(
  halfExtents: { readonly x: number; readonly z: number },
  reach: number,
  minDistance: number,
  maxDistance: number
): number {
  const min = Math.max(finite(minDistance), 0);
  const max = Math.max(finite(maxDistance), min);
  const footprint = Math.hypot(finite(halfExtents.x), finite(halfExtents.z));
  const wanted = Math.max(finite(reach), 0) + footprint;
  return Math.min(Math.max(wanted, min), max);
}

/**
 * The point on a yaw-rotated box's surface nearest `from` — the face a carried part presents to
 * the hands, writing into `out`. Returns the distance from the box's centre to that face (0 for a
 * degenerate input, which callers treat as "no grip").
 *
 * The carry hands the rig the part's *centre* today, and a rig can only pull a hand toward a
 * point: aiming at the middle of a gear is aiming at the far side of it through its own body, so
 * the hands stopped wherever the arms ran out instead of closing on the part. The near face is
 * the support point of the box along the ray from the player — the same ray a person would put
 * their hands on.
 *
 * Pure numbers: the box is only ever yawed (the game's one rotation axis), so this is a ray-exit
 * distance in the box's own frame and a rigid rotation back out.
 */
export function carryGripPoint(
  center: Vec3,
  halfExtents: { readonly x: number; readonly y: number; readonly z: number },
  yaw: number,
  from: Vec3,
  out: GripPoint
): number {
  const cx = finite(center.x);
  const cy = finite(center.y);
  const cz = finite(center.z);
  out.x = cx;
  out.y = cy;
  out.z = cz;

  let dx = finite(from.x) - cx;
  let dy = finite(from.y) - cy;
  let dz = finite(from.z) - cz;
  const length = Math.hypot(dx, dy, dz);
  if (!(length > EPS) || !Number.isFinite(length)) return 0;
  dx /= length;
  dy /= length;
  dz /= length;

  // Into the box's frame (`rotation.y = yaw`, the renderer's own convention), then back out: the
  // rotation is rigid, so the exit parameter is the same number in both frames.
  const cos = Math.cos(finite(yaw));
  const sin = Math.sin(finite(yaw));
  const lx = cos * dx - sin * dz;
  const ly = dy;
  const lz = sin * dx + cos * dz;

  let exit = Number.POSITIVE_INFINITY;
  if (Math.abs(lx) > EPS) exit = Math.min(exit, Math.abs(finite(halfExtents.x)) / Math.abs(lx));
  if (Math.abs(ly) > EPS) exit = Math.min(exit, Math.abs(finite(halfExtents.y)) / Math.abs(ly));
  if (Math.abs(lz) > EPS) exit = Math.min(exit, Math.abs(finite(halfExtents.z)) / Math.abs(lz));
  if (!Number.isFinite(exit) || !(exit > 0)) return 0;

  const reach = Math.min(exit, length);
  out.x = cx + dx * reach;
  out.y = cy + dy * reach;
  out.z = cz + dz * reach;
  return reach;
}

/**
 * The torso volume a hand is not allowed to enter, in the body's own frame. Deliberately a box
 * rather than a cylinder: a person is wider across the shoulders (±0.20 m) than deep (0.14 m),
 * and a cylinder that cleared the shoulders would push every normal two-handed grip off the gun.
 */
export interface TorsoClearance {
  /** Half-width along the body's lateral axis, metres. */
  readonly halfWidth: number;
  /** Half-depth along the body's forward axis, metres. */
  readonly halfDepth: number;
  /** Optional forward shift (m) along facing direction; negative shifts the volume rearward. */
  readonly forwardOffset?: number;
  /** Bottom of the torso volume above the feet, metres. */
  readonly minHeight: number;
  /** Top of the torso volume above the feet, metres. */
  readonly maxHeight: number;
}

export const DEFAULT_TORSO_CLEARANCE: TorsoClearance = {
  halfWidth: 0.2,
  halfDepth: 0.14,
  minHeight: 0.8,
  maxHeight: 1.62
};

/**
 * Push `target` out of the body's torso box through the nearest face, writing into `out`.
 *
 * The axes are the *game's*: `rightX`/`rightZ` is the body's lateral unit vector (the same one
 * `splitGrip` takes), so the volume follows the character's facing rather than the world. A point
 * outside the box — which is every normal grip in front of the chest — is copied through
 * untouched, and a target above or below the torso (a hand reaching down to a low part) is never
 * moved. Returns true when the point had to be moved.
 *
 * This is a safety net, not the primary solve: the mount and the carry target are already placed
 * where a person can reach. It exists so an aim that swings behind the character can never drag
 * a forearm through the ribcage.
 */
export function clampOutsideTorso(
  feet: Vec3,
  rightX: number,
  rightZ: number,
  target: Vec3,
  clearance: TorsoClearance,
  out: GripPoint
): boolean {
  const tx = finite(target.x);
  const ty = finite(target.y);
  const tz = finite(target.z);
  out.x = tx;
  out.y = ty;
  out.z = tz;

  const height = ty - finite(feet.y);
  if (height < clearance.minHeight || height > clearance.maxHeight) return false;

  // Normalise the lateral axis; a degenerate axis means the body has no frame this frame, so
  // there is no volume to test against and the hand is left where the caller put it.
  const axisLength = Math.hypot(finite(rightX), finite(rightZ));
  if (!(axisLength > EPS)) return false;
  const rx = finite(rightX) / axisLength;
  const rz = finite(rightZ) / axisLength;
  // Forward is the lateral axis turned 90°: right = (cosθ, −sinθ), forward = (−sinθ, −cosθ),
  // so forward = (rz, −rx). Same convention as `PlayerController`'s facing yaw.
  const fx = rz;
  const fz = -rx;

  const dx = tx - finite(feet.x);
  const dz = tz - finite(feet.z);
  const lateral = dx * rx + dz * rz;
  const forward = dx * fx + dz * fz - finite(clearance.forwardOffset ?? 0);

  const halfWidth = Math.max(finite(clearance.halfWidth), 0);
  const halfDepth = Math.max(finite(clearance.halfDepth), 0);
  if (Math.abs(lateral) >= halfWidth || Math.abs(forward) >= halfDepth) return false;

  // How far to each face. Leaving through the front is the natural exit for a hand; ties are
  // resolved in that order (front, back, right, left) so the result is deterministic.
  const toFront = halfDepth - forward;
  const toBack = halfDepth + forward;
  const toRight = halfWidth - lateral;
  const toLeft = halfWidth + lateral;
  let best = toFront;
  let axis = 0; // 0 = forward, 1 = right
  let sign = 1;
  if (toBack < best) {
    best = toBack;
    axis = 0;
    sign = -1;
  }
  if (toRight < best) {
    best = toRight;
    axis = 1;
    sign = 1;
  }
  if (toLeft < best) {
    best = toLeft;
    axis = 1;
    sign = -1;
  }

  if (axis === 0) {
    out.x = tx + fx * best * sign;
    out.z = tz + fz * best * sign;
  } else {
    out.x = tx + rx * best * sign;
    out.z = tz + rz * best * sign;
  }
  return true;
}

/**
 * Stance-aware torso clearance (v5.0.0): uses smaller crouch/prone clearance volumes so hands
 * never clip through the chest, floor, or backpack while crouched or lying prone.
 */
export function clampOutsideTorsoForStance(
  feet: Vec3,
  rightX: number,
  rightZ: number,
  target: Vec3,
  stance: Stance,
  out: GripPoint
): boolean {
  return clampOutsideTorso(feet, rightX, rightZ, target, torsoClearanceFor(stance), out);
}

/**
 * Rotate the body's lateral right axis by the active chest `aimTwist` (radians about +Y)
 * so the elbow pole stays anchored to the twisted shoulders rather than the feet.
 */
export function chestRightFromTwist(
  bodyRightX: number,
  bodyRightZ: number,
  twistRad: number,
  out: { x: number; z: number }
): { x: number; z: number } {
  const angle = finite(twistRad);
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  const rx = finite(bodyRightX);
  const rz = finite(bodyRightZ);
  // Three.js +Y rotation: x' = x*cos + z*sin, z' = -x*sin + z*cos.
  out.x = rx * cos + rz * sin;
  out.z = -rx * sin + rz * cos;
  return out;
}

/** Clamp head free-look / look-at yaw and pitch into natural anatomical bounds (radians). */
export function clampHeadLookAngles(
  yaw: number,
  pitch: number,
  maxYaw: number,
  maxPitch: number,
  out: { yaw: number; pitch: number }
): { yaw: number; pitch: number } {
  const limY = Math.max(finite(maxYaw), 0);
  const limP = Math.max(finite(maxPitch), 0);
  out.yaw = clampTwist(yaw, limY);
  out.pitch = Math.min(Math.max(finite(pitch), -limP), limP);
  return out;
}

/**
 * Rotate `current` toward `target` by at most `maxTurn` radians, writing a unit direction into
 * `out`. Returns false only when one of the inputs is degenerate.
 *
 * The wrist uses this to settle back onto the forearm's line: the forearm is aimed with a
 * shortest-arc rotation, which leaves the hand's own direction to the clip, so a grip can leave a
 * hand pointing at the shoulder — fingers through the gun, knuckles through the wrist. Correcting
 * in bounded steps (rather than snapping to the forearm) is what makes a fast aim sweep read as a
 * wrist turning, never a hand teleporting. A target exactly behind `current` has no shortest arc,
 * so the input direction is kept: refusing to guess is the stable answer.
 */
export function clampTurnDirection(
  current: Vec3,
  target: Vec3,
  maxTurn: number,
  out: GripPoint
): boolean {
  let cx = finite(current.x);
  let cy = finite(current.y);
  let cz = finite(current.z);
  let tx = finite(target.x);
  let ty = finite(target.y);
  let tz = finite(target.z);
  const currentLength = Math.hypot(cx, cy, cz);
  const targetLength = Math.hypot(tx, ty, tz);
  if (
    !(currentLength > EPS) ||
    !Number.isFinite(currentLength) ||
    !(targetLength > EPS) ||
    !Number.isFinite(targetLength)
  ) {
    out.x = 0;
    out.y = 0;
    out.z = 0;
    return false;
  }
  cx /= currentLength;
  cy /= currentLength;
  cz /= currentLength;
  tx /= targetLength;
  ty /= targetLength;
  tz /= targetLength;

  const dot = Math.min(Math.max(cx * tx + cy * ty + cz * tz, -1), 1);
  const angle = Math.acos(dot);
  const max = Math.max(finite(maxTurn), 0);
  if (angle <= max) {
    out.x = tx;
    out.y = ty;
    out.z = tz;
    return true;
  }
  if (max <= 0) {
    out.x = cx;
    out.y = cy;
    out.z = cz;
    return true;
  }

  // Rodrigues about the unit axis perpendicular to both, through exactly `max` radians.
  let axx = cy * tz - cz * ty;
  let axy = cz * tx - cx * tz;
  let axz = cx * ty - cy * tx;
  const axisLength = Math.hypot(axx, axy, axz);
  if (!(axisLength > EPS) || !Number.isFinite(axisLength)) {
    // Exactly opposite (or identical to numerical noise): hold the current direction.
    out.x = cx;
    out.y = cy;
    out.z = cz;
    return true;
  }
  axx /= axisLength;
  axy /= axisLength;
  axz /= axisLength;
  const cos = Math.cos(max);
  const sin = Math.sin(max);
  const crossX = axy * cz - axz * cy;
  const crossY = axz * cx - axx * cz;
  const crossZ = axx * cy - axy * cx;
  out.x = cx * cos + crossX * sin;
  out.y = cy * cos + crossY * sin;
  out.z = cz * cos + crossZ * sin;
  return true;
}

/** Largest torso twist toward the aim, radians (~52°). Beyond this the character has to step. */
export const MAX_AIM_TWIST = 0.9;

/**
 * Body-relative yaw that points the chest at a horizontal direction `(x, z)`.
 *
 * The character faces −Z at yaw 0, so forward(θ) = (−sinθ, 0, −cosθ) and the inverse is
 * `atan2(−x, −z)`. Used to **square the torso toward the aim**, the battle-royale stance: the legs
 * keep walking where the player steers while the chest turns to the target, which is what lets
 * both hands reach the weapon instead of one arm crossing the body.
 */
export function aimYawOf(x: number, z: number): number {
  const vx = finite(x);
  const vz = finite(z);
  // A zero-length direction has no yaw (atan2(−0, −0) is −π, which would read as "behind").
  if (Math.abs(vx) < 1e-9 && Math.abs(vz) < 1e-9) return 0;
  return Math.atan2(-vx, -vz);
}

/** Wrap an angle into (−π, π]. */
export function wrapAngle(angle: number): number {
  if (!Number.isFinite(angle)) return 0;
  const wrapped = angle % (Math.PI * 2);
  if (wrapped > Math.PI) return wrapped - Math.PI * 2;
  if (wrapped <= -Math.PI) return wrapped + Math.PI * 2;
  return wrapped;
}

/** Clamp a twist to ±`limit` radians, taking the short way round. */
export function clampTwist(angle: number, limit: number): number {
  const value = wrapAngle(angle);
  const max = Math.max(finite(limit), 0);
  return Math.min(Math.max(value, -max), max);
}

/**
 * A stable elbow bend direction. The elbow lies on the side of the shoulder→hand line that this
 * vector names (projected perpendicular to the aim), and it may turn no faster than `turnRate`
 * radians per second. That bounded turn is the whole point: it makes a 180° aim flick a sweep of
 * the elbow plane rather than an instantaneous flip, which is what produced the forearm whip in
 * the imported body.
 *
 * Stateful by design (it carries last frame's plane), so it is a class with an explicit `reset()`
 * for a body swap or a teleport.
 */
export class ElbowPole {
  private x = 0;
  private y = 0;
  private z = 0;
  private ready = false;

  reset(): void {
    this.ready = false;
  }

  /** Last solved pole, unit length (zero before the first solve). Copied into `out`. */
  current(out: GripPoint): GripPoint {
    out.x = this.x;
    out.y = this.y;
    out.z = this.z;
    return out;
  }

  /**
   * Rotate the held pole synchronously with a body/chest yaw delta (radians about `+Y`, matching
   * `chestRightFromTwist`). Call before `update()` whenever the torso turns so fast 90°/180°
   * rotations carry the elbow plane with the shoulders instead of lagging behind in world space.
   */
  rotateYaw(deltaYaw: number): void {
    if (!this.ready) return;
    const angle = finite(deltaYaw);
    if (angle === 0) return;
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);
    const nx = this.x * cos + this.z * sin;
    const nz = -this.x * sin + this.z * cos;
    const len = Math.hypot(nx, this.y, nz);
    if (len > EPS && Number.isFinite(len)) {
      this.x = nx / len;
      this.y /= len;
      this.z = nz / len;
    }
  }

  /**
   * Set the stored pole explicitly (e.g. when switching between world-space and local-space
   * callers or seeding from a chest-local frame). Normalises internally; ignores zero/non-finite.
   */
  setLocalDirection(x: number, y: number, z: number): void {
    const vx = finite(x);
    const vy = finite(y);
    const vz = finite(z);
    const len = Math.hypot(vx, vy, vz);
    if (!(len > EPS) || !Number.isFinite(len)) return;
    this.x = vx / len;
    this.y = vy / len;
    this.z = vz / len;
    this.ready = true;
  }

  /**
   * Advance the pole by at most `turnRate * dt` radians toward `preferred`, keeping it
   * perpendicular to `dir` (the unit shoulder→hand direction). Writes a unit vector into `out`.
   */
  update(
    dir: Vec3,
    preferred: Vec3,
    dt: number,
    turnRate: number,
    out: GripPoint
  ): GripPoint {
    let dx = finite(dir.x);
    let dy = finite(dir.y);
    let dz = finite(dir.z);
    const dirLength = Math.hypot(dx, dy, dz);
    if (!(dirLength > EPS) || !Number.isFinite(dirLength)) {
      // No direction: leave the elbow wherever it was (a solve will refuse this frame anyway).
      out.x = this.x;
      out.y = this.y;
      out.z = this.z;
      return out;
    }
    dx /= dirLength;
    dy /= dirLength;
    dz /= dirLength;

    // Candidate: the preferred bend direction with its component along the aim removed.
    let cx = finite(preferred.x);
    let cy = finite(preferred.y);
    let cz = finite(preferred.z);
    let along = cx * dx + cy * dy + cz * dz;
    cx -= dx * along;
    cy -= dy * along;
    cz -= dz * along;
    let candidateLength = Math.hypot(cx, cy, cz);
    if (!(candidateLength > EPS) || !Number.isFinite(candidateLength)) {
      // Preferred is parallel to the aim: any perpendicular will do. Try "down" first (elbows
      // hang below the shoulder→hand line), then "forward", then the character's right, so the
      // fallback is deterministic rather than different on every frame.
      for (const [ax, ay, az] of [
        [0, -1, 0],
        [0, 0, -1],
        [1, 0, 0]
      ] as const) {
        const alongAxis = ax * dx + ay * dy + az * dz;
        cx = ax - dx * alongAxis;
        cy = ay - dy * alongAxis;
        cz = az - dz * alongAxis;
        candidateLength = Math.hypot(cx, cy, cz);
        if (candidateLength > EPS && Number.isFinite(candidateLength)) break;
      }
      if (!(candidateLength > EPS) || !Number.isFinite(candidateLength)) {
        // Unreachable for a unit direction, but never divide by zero.
        cx = 1;
        cy = 0;
        cz = 0;
        candidateLength = 1;
      }
    }
    cx /= candidateLength;
    cy /= candidateLength;
    cz /= candidateLength;

    if (!this.ready) {
      this.x = cx;
      this.y = cy;
      this.z = cz;
      this.ready = true;
      out.x = cx;
      out.y = cy;
      out.z = cz;
      return out;
    }

    // Keep last frame's plane, projected perpendicular to *this* frame's aim first (the aim may
    // have moved, and a stale pole would put the elbow outside the bending plane).
    let px = this.x;
    let py = this.y;
    let pz = this.z;
    along = px * dx + py * dy + pz * dz;
    px -= dx * along;
    py -= dy * along;
    pz -= dz * along;
    const previousLength = Math.hypot(px, py, pz);
    if (!(previousLength > EPS) || !Number.isFinite(previousLength)) {
      // Last frame's pole is now parallel to the aim: there is no continuous answer, so adopt the
      // candidate outright rather than dividing by zero.
      this.x = cx;
      this.y = cy;
      this.z = cz;
      out.x = cx;
      out.y = cy;
      out.z = cz;
      return out;
    }
    px /= previousLength;
    py /= previousLength;
    pz /= previousLength;

    // Angle between the held plane and the preferred one, and the bounded step toward it.
    const dot = Math.min(Math.max(px * cx + py * cy + pz * cz, -1), 1);
    const angle = Math.acos(dot);
    const step = Math.max(finite(turnRate), 0) * Math.max(finite(dt), 0);
    let nx: number;
    let ny: number;
    let nz: number;
    if (step <= 0) {
      // A zero-length frame (paused, or the first sample after a teleport) does not snap the
      // elbow onto the preferred plane: hold the plane and let the re-projection below keep it
      // perpendicular to the aim.
      nx = px;
      ny = py;
      nz = pz;
    } else if (angle <= step) {
      nx = cx;
      ny = cy;
      nz = cz;
    } else {
      // Axis of the shortest arc between the two planes.
      let axx = py * cz - pz * cy;
      let axy = pz * cx - px * cz;
      let axz = px * cy - py * cx;
      let axisLength = Math.hypot(axx, axy, axz);
      if (!(axisLength > EPS) || !Number.isFinite(axisLength)) {
        // Exactly opposite: pick any axis perpendicular to the held pole (deterministic).
        axx = -py;
        axy = px;
        axz = 0;
        axisLength = Math.hypot(axx, axy, axz);
        if (!(axisLength > EPS) || !Number.isFinite(axisLength)) {
          axx = 0;
          axy = -pz;
          axz = py;
          axisLength = Math.hypot(axx, axy, axz);
        }
      }
      axx /= axisLength;
      axy /= axisLength;
      axz /= axisLength;
      const cos = Math.cos(step);
      const sin = Math.sin(step);
      const pDot = axx * px + axy * py + axz * pz;
      const crossX = axy * pz - axz * py;
      const crossY = axz * px - axx * pz;
      const crossZ = axx * py - axy * px;
      nx = px * cos + crossX * sin + axx * pDot * (1 - cos);
      ny = py * cos + crossY * sin + axy * pDot * (1 - cos);
      nz = pz * cos + crossZ * sin + axz * pDot * (1 - cos);
    }

    // The rotation was in the plane perpendicular to the old aim; re-project onto the new one so
    // the pole is exactly perpendicular to this frame's shoulder→hand direction.
    along = nx * dx + ny * dy + nz * dz;
    nx -= dx * along;
    ny -= dy * along;
    nz -= dz * along;
    let length = Math.hypot(nx, ny, nz);
    if (!(length > EPS) || !Number.isFinite(length)) {
      nx = cx;
      ny = cy;
      nz = cz;
      length = 1;
    }
    this.x = nx / length;
    this.y = ny / length;
    this.z = nz / length;
    out.x = this.x;
    out.y = this.y;
    out.z = this.z;
    return out;
  }
}
