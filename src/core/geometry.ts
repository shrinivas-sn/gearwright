/**
 * L0 PLATFORM CORE — small geometric helpers shared by gameplay systems.
 *
 * Deliberately tiny: just the maths that more than one L2 system needs and that must
 * stay engine-free (ARCH §11 rule R2). Anything bigger belongs in the system that owns
 * the concept.
 *
 * Two collision shapes live here:
 *
 *  - **Oriented box (OBB), yaw-only.** A component is a box rotated about Y, never X or
 *    Z (ARCH §20.1). Testing it with its rotated AABB was wrong: a 0.6 × 0.24 m valve at
 *    45° has an AABB of 0.594 × 0.594 m (2.45× its real area), so it reported collisions
 *    in empty corners. `obbOverlapsAabb` / `obbOverlapsObb` use the separating axis
 *    theorem (SAT) in the XZ plane plus a plain Y interval test — the standard four-axis
 *    2D test, because a yaw-only box's vertical faces never tilt.
 *  - **Circle (the player capsule footprint).** A capsule's horizontal cross-section is a
 *    circle, not a square: the old `x ± r, z ± r` box reached `r·√2` into a corner. The
 *    circle helpers use the closest point on the box, which is both exact and cheap.
 *
 * Rotation convention: a box's local +X maps to world `(cos yaw, 0, -sin yaw)` and its
 * local +Z maps to `(sin yaw, 0, cos yaw)` — the same rotation Three.js applies for
 * `mesh.rotation.y = yaw`, so collision and picture cannot disagree.
 */

import type { Vec3 } from './vec3.ts';

/**
 * Axis-aligned footprint of a box rotated about Y: the AABB that contains the
 * rotation. Used for interaction volumes and socket detection padding (where a
 * conservative box is the point), never for blocking checks anymore.
 */
export function rotatedHalfExtents(halfExtents: Vec3, yaw: number, out: Vec3): Vec3 {
  const cos = Math.abs(Math.cos(yaw));
  const sin = Math.abs(Math.sin(yaw));
  out.x = halfExtents.x * cos + halfExtents.z * sin;
  out.y = halfExtents.y;
  out.z = halfExtents.x * sin + halfExtents.z * cos;
  return out;
}

/** World-space projection radius of a yawed box onto a unit axis `(ax, az)`. */
function projectedRadius(
  halfX: number,
  halfZ: number,
  yaw: number,
  ax: number,
  az: number
): number {
  const cos = Math.cos(yaw);
  const sin = Math.sin(yaw);
  // Local +X = (cos, -sin), local +Z = (sin, cos).
  const ux = cos;
  const uz = -sin;
  const vx = sin;
  const vz = cos;
  return halfX * Math.abs(ux * ax + uz * az) + halfZ * Math.abs(vx * ax + vz * az);
}

function overlapOnAxis(
  ax: number,
  az: number,
  aCx: number, aCz: number, aHx: number, aHz: number, aYaw: number,
  bCx: number, bCz: number, bHx: number, bHz: number, bYaw: number
): boolean {
  const aCenter = aCx * ax + aCz * az;
  const bCenter = bCx * ax + bCz * az;
  const aRadius = projectedRadius(aHx, aHz, aYaw, ax, az);
  const bRadius = projectedRadius(bHx, bHz, bYaw, ax, az);
  // Touching faces are not overlapping (matches the strict AABB overlap convention).
  return Math.abs(aCenter - bCenter) < aRadius + bRadius;
}

/**
 * XZ overlap of two yaw-only boxes (SAT: the four edge normals of the two rectangles).
 * Vertical extent is ignored — callers that care test the Y interval themselves.
 */
export function obbOverlapsXZ(
  aCenter: Vec3,
  aHalf: Vec3,
  aYaw: number,
  bCenter: Vec3,
  bHalf: Vec3,
  bYaw: number
): boolean {
  const aCos = Math.cos(aYaw);
  const aSin = Math.sin(aYaw);
  const bCos = Math.cos(bYaw);
  const bSin = Math.sin(bYaw);
  const axes: ReadonlyArray<readonly [number, number]> = [
    [aCos, -aSin],
    [aSin, aCos],
    [bCos, -bSin],
    [bSin, bCos]
  ];
  for (const [ax, az] of axes) {
    if (
      !overlapOnAxis(
        ax, az,
        aCenter.x, aCenter.z, aHalf.x, aHalf.z, aYaw,
        bCenter.x, bCenter.z, bHalf.x, bHalf.z, bYaw
      )
    ) {
      return false;
    }
  }
  return true;
}

/**
 * Does a yaw-rotated box overlap an axis-aligned box? Full 3D test for yaw-only
 * rotation: the XZ plane uses SAT with the AABB's two world axes and the OBB's two
 * local axes; Y is a plain interval test.
 */
export function obbOverlapsAabb(
  center: Vec3,
  halfExtents: Vec3,
  yaw: number,
  min: Vec3,
  max: Vec3
): boolean {
  if (center.y - halfExtents.y >= max.y || center.y + halfExtents.y <= min.y) return false;
  const aCx = (min.x + max.x) / 2;
  const aCz = (min.z + max.z) / 2;
  const aHx = (max.x - min.x) / 2;
  const aHz = (max.z - min.z) / 2;
  const cos = Math.cos(yaw);
  const sin = Math.sin(yaw);
  const axes: ReadonlyArray<readonly [number, number]> = [
    [1, 0],
    [0, 1],
    [cos, -sin],
    [sin, cos]
  ];
  for (const [ax, az] of axes) {
    if (
      !overlapOnAxis(
        ax, az,
        aCx, aCz, aHx, aHz, 0,
        center.x, center.z, halfExtents.x, halfExtents.z, yaw
      )
    ) {
      return false;
    }
  }
  return true;
}

/** Full 3D overlap of two yaw-only boxes (XZ SAT + Y interval). */
export function obbOverlapsObb(
  aCenter: Vec3,
  aHalf: Vec3,
  aYaw: number,
  bCenter: Vec3,
  bHalf: Vec3,
  bYaw: number
): boolean {
  if (aCenter.y - aHalf.y >= bCenter.y + bHalf.y) return false;
  if (aCenter.y + aHalf.y <= bCenter.y - bHalf.y) return false;
  return obbOverlapsXZ(aCenter, aHalf, aYaw, bCenter, bHalf, bYaw);
}

/**
 * Circle vs axis-aligned box in the XZ plane (the player capsule's true footprint).
 * Touching is not overlapping.
 */
export function circleOverlapsBox(
  cx: number,
  cz: number,
  radius: number,
  minX: number,
  minZ: number,
  maxX: number,
  maxZ: number
): boolean {
  const closestX = Math.min(Math.max(cx, minX), maxX);
  const closestZ = Math.min(Math.max(cz, minZ), maxZ);
  const dx = cx - closestX;
  const dz = cz - closestZ;
  return dx * dx + dz * dz < radius * radius;
}

/**
 * Circle vs yaw-rotated box in the XZ plane. Rotating the circle centre into the box's
 * local frame turns it into the same closest-point test as `circleOverlapsBox`.
 */
export function circleOverlapsOrientedBox(
  cx: number,
  cz: number,
  radius: number,
  centerX: number,
  centerZ: number,
  halfX: number,
  halfZ: number,
  yaw: number
): boolean {
  const dx = cx - centerX;
  const dz = cz - centerZ;
  let lx = dx;
  let lz = dz;
  if (yaw !== 0) {
    const cos = Math.cos(yaw);
    const sin = Math.sin(yaw);
    // World → local is the inverse rotation: lx = dx·cos − dz·sin, lz = dx·sin + dz·cos.
    lx = dx * cos - dz * sin;
    lz = dx * sin + dz * cos;
  }
  const qx = Math.min(Math.max(lx, -halfX), halfX);
  const qz = Math.min(Math.max(lz, -halfZ), halfZ);
  const ex = lx - qx;
  const ez = lz - qz;
  return ex * ex + ez * ez < radius * radius;
}

/**
 * Five points on a yawed box's footprint: the four corners (each pulled `inset` metres
 * inward along its own axes so a support probe does not sit exactly on the edge) plus
 * the centre. Written into `out` (length 5) so callers allocate nothing per step.
 */
export function writeObbFootprintPoints(
  center: Vec3,
  halfExtents: Vec3,
  yaw: number,
  inset: number,
  out: ReadonlyArray<Vec3>
): void {
  const cos = Math.cos(yaw);
  const sin = Math.sin(yaw);
  const ix = Math.max(halfExtents.x - inset, 0);
  const iz = Math.max(halfExtents.z - inset, 0);
  // Corners in local (sx, sz) → world: x = cx + sx·cos + sz·sin, z = cz − sx·sin + sz·cos.
  const signs: ReadonlyArray<readonly [number, number]> = [
    [1, 1],
    [1, -1],
    [-1, 1],
    [-1, -1]
  ];
  for (let index = 0; index < 4; index += 1) {
    const [sx, sz] = signs[index]!;
    const lx = sx * ix;
    const lz = sz * iz;
    const point = out[index]!;
    point.x = center.x + lx * cos + lz * sin;
    point.y = center.y;
    point.z = center.z - lx * sin + lz * cos;
  }
  const middle = out[4]!;
  middle.x = center.x;
  middle.y = center.y;
  middle.z = center.z;
}
