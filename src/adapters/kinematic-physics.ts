/**
 * L4 ADAPTER — custom kinematic physics (ADR-004, ARCH §20).
 *
 * No solver, no impulses: capsules are moved explicitly and resolved against a
 * list of static AABBs and kinematic carryable boxes with axis-separated sliding,
 * step-up, sub-stepping, and a final de-penetration pass. Resting objects are not
 * simulated at all.
 *
 * Shape facts this adapter is responsible for (17/12/2026 physics pass):
 *  - The player's horizontal cross-section is a **circle** (a capsule footprint), not
 *    the square `x ± r, z ± r` the MVP shipped. The square reached `r·√2` into every
 *    corner and snagged where a round body would slide past.
 *  - Carryables may be **yaw-rotated boxes**. They are tested as oriented boxes (2D SAT
 *    in XZ + Y interval) instead of their inflated AABB — a 0.6 × 0.24 m valve at 45°
 *    used to occupy a 0.594 × 0.594 m square.
 *  - De-penetration uses the correct minimum translation per axis: the old code
 *    computed the distance for one direction and applied it with the opposite sign,
 *    pushing an embedded capsule deeper in.
 */

import { vec3, vec3IsFinite, type Vec3 } from '../core/vec3.ts';
import { circleOverlapsOrientedBox, obbOverlapsAabb } from '../core/geometry.ts';
import type {
  CapsuleSpec,
  InteractionHit,
  InteractableVolume,
  MoveResult,
  OrientedBox,
  PhysicsPort,
  RayHit,
  SocketVolume,
  StaticCollider
} from '../ports/physics-port.ts';

const SKIN = 0.002;
const SUBSTEP_LENGTH = 0.08;
const WORLD_MIN = -1000;
const WORLD_MAX = 1000;
const DEPENETRATE_ITERATIONS = 4;

interface InternalCollider {
  readonly min: Vec3;
  readonly max: Vec3;
}

/** A solid the capsule collides with: static AABBs are yaw-0 boxes. */
interface InternalSolid {
  readonly min: Vec3;
  readonly max: Vec3;
  readonly center: Vec3;
  readonly half: Vec3;
  readonly yaw: number;
}

interface InternalInteractable {
  readonly id: string;
  readonly min: Vec3;
  readonly max: Vec3;
}

interface ResolvedSpec {
  readonly radius: number;
  readonly height: number;
  readonly stepHeight: number;
}

function clampWorld(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(Math.max(value, WORLD_MIN), WORLD_MAX);
}

function clampFinite(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(Math.max(value, min), max);
}

function clampDisplacement(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(Math.max(value, -60), 60);
}

function sanitiseAabb(collider: StaticCollider): InternalCollider | null {
  if (!vec3IsFinite(collider.min) || !vec3IsFinite(collider.max)) return null;
  return {
    min: vec3(
      Math.min(collider.min.x, collider.max.x),
      Math.min(collider.min.y, collider.max.y),
      Math.min(collider.min.z, collider.max.z)
    ),
    max: vec3(
      Math.max(collider.min.x, collider.max.x),
      Math.max(collider.min.y, collider.max.y),
      Math.max(collider.min.z, collider.max.z)
    )
  };
}

function sanitiseSpec(spec: CapsuleSpec): ResolvedSpec {
  return {
    radius: clampFinite(spec.radius, 0.05, 2),
    height: clampFinite(spec.height, 0.3, 5),
    stepHeight: clampFinite(spec.stepHeight, 0, 1)
  };
}

function solidFromAabb(min: Vec3, max: Vec3): InternalSolid {
  return {
    min,
    max,
    center: vec3((min.x + max.x) / 2, (min.y + max.y) / 2, (min.z + max.z) / 2),
    half: vec3((max.x - min.x) / 2, (max.y - min.y) / 2, (max.z - min.z) / 2),
    yaw: 0
  };
}

function sanitiseOrientedBox(box: OrientedBox): InternalSolid | null {
  if (!vec3IsFinite(box.center) || !vec3IsFinite(box.halfExtents)) return null;
  const half = vec3(
    Math.abs(box.halfExtents.x),
    Math.abs(box.halfExtents.y),
    Math.abs(box.halfExtents.z)
  );
  const center = vec3(box.center.x, box.center.y, box.center.z);
  const yaw = Number.isFinite(box.yaw) ? box.yaw : 0;
  const rx = Math.abs(Math.cos(yaw)) * half.x + Math.abs(Math.sin(yaw)) * half.z;
  const rz = Math.abs(Math.sin(yaw)) * half.x + Math.abs(Math.cos(yaw)) * half.z;
  return {
    min: vec3(center.x - rx, center.y - half.y, center.z - rz),
    max: vec3(center.x + rx, center.y + half.y, center.z + rz),
    center,
    half,
    yaw
  };
}

/** True when the capsule (feet y, height) overlaps a solid — circle footprint in XZ. */
function capsuleOverlapsAt(
  x: number,
  y: number,
  z: number,
  spec: ResolvedSpec,
  solids: ReadonlyArray<InternalSolid>
): boolean {
  for (const solid of solids) {
    if (y >= solid.max.y || y + spec.height <= solid.min.y) continue;
    if (
      circleOverlapsOrientedBox(
        x, z, spec.radius,
        solid.center.x, solid.center.z,
        solid.half.x, solid.half.z, solid.yaw
      )
    ) {
      return true;
    }
  }
  return false;
}

export class KinematicPhysics implements PhysicsPort {
  readonly kind = 'kinematic';

  private colliders: InternalCollider[] = [];
  private carryables: InternalCollider[] = [];
  /** Oriented carryable boxes (yaw-rotated parts); replaces the AABB path when provided. */
  private carryableBoxes: InternalSolid[] = [];
  /** Static + carryable, rebuilt on either change: what the player capsule collides with. */
  private solids: InternalSolid[] = [];
  private interactables: InternalInteractable[] = [];
  private sockets: InternalInteractable[] = [];

  setStaticColliders(colliders: ReadonlyArray<StaticCollider>): void {
    // Deep copy: external mutation of definition data must never move the world.
    const next: InternalCollider[] = [];
    for (const collider of colliders) {
      const clean = sanitiseAabb(collider);
      if (clean) next.push(clean);
    }
    this.colliders = next;
    this.rebuildSolids();
  }

  setCarryableColliders(colliders: ReadonlyArray<StaticCollider>): void {
    const next: InternalCollider[] = [];
    for (const collider of colliders) {
      const clean = sanitiseAabb(collider);
      if (clean) next.push(clean);
    }
    this.carryables = next;
    this.carryableBoxes = [];
    this.rebuildSolids();
  }

  setCarryableBoxes(boxes: ReadonlyArray<OrientedBox>): void {
    const next: InternalSolid[] = [];
    for (const box of boxes) {
      const solid = sanitiseOrientedBox(box);
      if (solid) next.push(solid);
    }
    this.carryableBoxes = next;
    this.carryables = [];
    this.rebuildSolids();
  }

  setInteractableVolumes(volumes: ReadonlyArray<InteractableVolume>): void {
    this.interactables = volumes.map((volume) => ({
      id: volume.id,
      min: vec3(volume.min.x, volume.min.y, volume.min.z),
      max: vec3(volume.max.x, volume.max.y, volume.max.z)
    }));
  }

  setSocketVolumes(volumes: ReadonlyArray<SocketVolume>): void {
    this.sockets = volumes.map((volume) => ({
      id: volume.id,
      min: vec3(volume.min.x, volume.min.y, volume.min.z),
      max: vec3(volume.max.x, volume.max.y, volume.max.z)
    }));
  }

  overlapSocketVolumes(min: Vec3, max: Vec3): ReadonlyArray<string> {
    if (!vec3IsFinite(min) || !vec3IsFinite(max)) return [];
    const ids: string[] = [];
    for (const socket of this.sockets) {
      if (
        min.x < socket.max.x && max.x > socket.min.x &&
        min.y < socket.max.y && max.y > socket.min.y &&
        min.z < socket.max.z && max.z > socket.min.z
      ) {
        ids.push(socket.id);
      }
    }
    return ids;
  }

  queryInteractionRay(
    origin: Vec3,
    direction: Vec3,
    maxDistance: number
  ): ReadonlyArray<InteractionHit> {
    if (!vec3IsFinite(origin) || !vec3IsFinite(direction)) return [];
    const max = clampFinite(maxDistance, 0, WORLD_MAX);
    const dir = normalisedOrNull(direction);
    if (!dir) return [];

    const hits: InteractionHit[] = [];
    for (const volume of this.interactables) {
      const hit = rayVsAabb(origin, dir, volume, max);
      if (hit) {
        hits.push({ id: volume.id, distance: hit.distance, point: hit.point, normal: hit.normal });
      }
    }
    return hits;
  }

  /** Static-only AABB overlap (embedded-target filter; carryables excluded by contract). */
  isBoxBlocked(min: Vec3, max: Vec3): boolean {
    if (!vec3IsFinite(min) || !vec3IsFinite(max)) return false;
    for (const collider of this.colliders) {
      if (
        min.x < collider.max.x && max.x > collider.min.x &&
        min.y < collider.max.y && max.y > collider.min.y &&
        min.z < collider.max.z && max.z > collider.min.z
      ) {
        return true;
      }
    }
    return false;
  }

  /**
   * Static-only oriented-box overlap. A yaw-rotated part is tested by its true
   * footprint (SAT in XZ plus Y interval), not by its inflated AABB.
   */
  isOrientedBoxBlocked(center: Vec3, halfExtents: Vec3, yaw: number): boolean {
    if (!vec3IsFinite(center) || !vec3IsFinite(halfExtents) || !Number.isFinite(yaw)) return false;
    for (const collider of this.colliders) {
      if (obbOverlapsAabb(center, halfExtents, yaw, collider.min, collider.max)) return true;
    }
    return false;
  }

  dispose(): void {
    this.colliders = [];
    this.carryables = [];
    this.carryableBoxes = [];
    this.solids = [];
    this.interactables = [];
    this.sockets = [];
  }

  moveAndSlide(feet: Vec3, displacement: Vec3, spec: CapsuleSpec, out: Vec3): MoveResult {
    const resolved = sanitiseSpec(spec);
    const from = vec3(clampWorld(feet.x), clampWorld(feet.y), clampWorld(feet.z));
    const total = vec3(
      clampDisplacement(displacement.x),
      clampDisplacement(displacement.y),
      clampDisplacement(displacement.z)
    );

    const length = Math.sqrt(total.x * total.x + total.y * total.y + total.z * total.z);
    const substeps = Math.max(1, Math.ceil(length / SUBSTEP_LENGTH));
    const sub = vec3(total.x / substeps, total.y / substeps, total.z / substeps);

    let hitWall = false;
    let hitHead = false;

    const position = vec3(from.x, from.y, from.z);
    for (let i = 0; i < substeps; i += 1) {
      const stepResult = slideOne(position, sub, resolved, this.solids);
      position.x = stepResult.x;
      position.y = stepResult.y;
      position.z = stepResult.z;
      hitWall = hitWall || stepResult.hitWall;
      hitHead = hitHead || stepResult.hitHead;
    }

    // Final de-penetration pass: guarantee the reported pose is never embedded.
    depenetrate(position, resolved, this.solids);

    // `supported` describes the pose that was actually reached, not "touched ground at
    // some point during this move". Accumulating it across sub-steps meant a move that
    // crossed a ledge claimed ground after leaving it (the whole sweep gets resolved in
    // one call when the frame stalls), so the controller skipped gravity and let the
    // player jump from mid-air.
    const probe = probeDown(position, resolved, this.solids);

    out.x = clampWorld(position.x);
    out.y = clampWorld(position.y);
    out.z = clampWorld(position.z);

    return { position: out, hitWall, hitHead, supported: probe.supported, groundY: probe.groundY };
  }

  isPoseValid(feet: Vec3, spec: CapsuleSpec): boolean {
    if (!vec3IsFinite(feet)) return false;
    return !capsuleOverlapsAt(feet.x, feet.y, feet.z, sanitiseSpec(spec), this.solids);
  }

  private rebuildSolids(): void {
    const solids: InternalSolid[] = [];
    for (const collider of this.colliders) solids.push(solidFromAabb(collider.min, collider.max));
    for (const collider of this.carryables) solids.push(solidFromAabb(collider.min, collider.max));
    for (const box of this.carryableBoxes) solids.push(box);
    this.solids = solids;
  }

  castRay(origin: Vec3, direction: Vec3, maxDistance: number): RayHit | null {
    if (!vec3IsFinite(origin) || !vec3IsFinite(direction)) return null;
    const max = clampFinite(maxDistance, 0, WORLD_MAX);
    const dir = normalisedOrNull(direction);
    if (!dir) return null;

    let best: RayHit | null = null;
    for (const collider of this.colliders) {
      const hit = rayVsAabb(origin, dir, collider, max);
      if (hit && (!best || hit.distance < best.distance)) {
        best = hit;
      }
    }
    return best;
  }

  castSphere(origin: Vec3, radius: number, direction: Vec3, maxDistance: number): RayHit | null {
    // Minkowski expansion: sweep the sphere centre against radius-grown boxes.
    if (!Number.isFinite(radius) || radius <= 0) {
      return this.castRay(origin, direction, maxDistance);
    }
    if (!vec3IsFinite(origin) || !vec3IsFinite(direction)) return null;
    const max = clampFinite(maxDistance, 0, WORLD_MAX);
    const dir = normalisedOrNull(direction);
    if (!dir) return null;

    const grownMin = vec3();
    const grownMax = vec3();
    let best: RayHit | null = null;
    for (const collider of this.colliders) {
      grownMin.x = collider.min.x - radius;
      grownMin.y = collider.min.y - radius;
      grownMin.z = collider.min.z - radius;
      grownMax.x = collider.max.x + radius;
      grownMax.y = collider.max.y + radius;
      grownMax.z = collider.max.z + radius;
      const hit = rayVsAabb(origin, dir, { min: grownMin, max: grownMax }, max);
      if (hit && (!best || hit.distance < best.distance)) {
        best = hit;
      }
    }
    return best;
  }
}

interface SlideStep {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly hitWall: boolean;
  readonly hitHead: boolean;
  readonly supported: boolean;
  readonly groundY: number;
}

function normalisedOrNull(direction: Vec3): Vec3 | null {
  const length = Math.hypot(direction.x, direction.y, direction.z);
  if (!Number.isFinite(length) || !(length > 0)) return null;
  const inverse = 1 / length;
  if (!Number.isFinite(inverse)) return null;
  return vec3(direction.x * inverse, direction.y * inverse, direction.z * inverse);
}

/** One sub-step: resolve X, then Z (slide), then Y (land or head). */
function slideOne(
  position: Vec3, delta: Vec3, spec: ResolvedSpec, colliders: ReadonlyArray<InternalSolid>
): SlideStep {
  let x = position.x;
  let y = position.y;
  let z = position.z;
  let hitWall = false;
  let hitHead = false;
  let supported = false;
  let groundY = y;

  for (const axis of ['x', 'z'] as const) {
    const moved = axis === 'x' ? x + delta.x : z + delta.z;
    const candidateX = axis === 'x' ? moved : x;
    const candidateZ = axis === 'z' ? moved : z;

    if (!capsuleOverlapsAt(candidateX, y, candidateZ, spec, colliders)) {
      x = candidateX;
      z = candidateZ;
      continue;
    }

    // Blocked: try stepping onto the ledge before reporting a wall hit.
    const landed = tryStepUp(x, y, z, axis, moved, spec, colliders);
    if (landed !== null) {
      x = landed.x;
      y = landed.y;
      z = landed.z;
      supported = true;
      groundY = landed.groundY;
    } else {
      hitWall = true;
    }
  }

  const movedY = y + delta.y;
  if (!capsuleOverlapsAt(x, movedY, z, spec, colliders)) {
    y = movedY;
  } else if (delta.y <= 0) {
    const support = landOnSupport(x, y, z, spec, colliders);
    y = support.y;
    // The move was blocked below, but that is not the same as touching down: if the
    // blocker has no top under the footprint, this is a wall/lip, not a floor, and
    // claiming `supported` here would hand the controller phantom ground.
    supported = support.supported;
    groundY = support.groundY;
  } else {
    y = clampHead(x, y, z, spec, colliders);
    hitHead = true;
  }

  return { x, y, z, hitWall, hitHead, supported, groundY };
}

/** Step onto an obstacle top no taller than `stepHeight` (stairs/ledges). */
function tryStepUp(
  x: number, y: number, z: number, axis: 'x' | 'z', moved: number,
  spec: ResolvedSpec, colliders: ReadonlyArray<InternalSolid>
): { x: number; y: number; z: number; groundY: number } | null {
  if (spec.stepHeight <= 0) return null;
  const aheadX = axis === 'x' ? moved : x;
  const aheadZ = axis === 'z' ? moved : z;
  for (const collider of colliders) {
    const top = collider.max.y;
    if (top <= y + SKIN || top - y > spec.stepHeight) continue;
    // Only something actually under the ahead footprint is a step — a low box elsewhere
    // in the room must not lift the player.
    if (
      !circleOverlapsOrientedBox(
        aheadX, aheadZ, spec.radius,
        collider.center.x, collider.center.z,
        collider.half.x, collider.half.z, collider.yaw
      )
    ) {
      continue;
    }
    if (capsuleOverlapsAt(aheadX, top + SKIN, aheadZ, spec, colliders)) continue;
    return { x: aheadX, y: top + SKIN, z: aheadZ, groundY: top };
  }
  return null;
}

/**
 * Highest surface top at or just below the feet whose footprint the capsule overlaps.
 * `null` means there is genuinely nothing underfoot — open air, or a wall face — and
 * callers must not treat that as ground. Returning the current `y` here (the old
 * behaviour) made the whole world "supportive": the player stuck to whatever altitude
 * they were at while walking off a ledge, never accelerated under gravity, and could
 * jump from mid-air.
 */
function supportTopUnder(
  x: number, y: number, z: number, spec: ResolvedSpec, colliders: ReadonlyArray<InternalSolid>
): number | null {
  let best: number | null = null;
  for (const collider of colliders) {
    if (collider.max.y > y + SKIN * 2) continue;
    if (collider.max.y < y - spec.height * 2) continue;
    if (
      !circleOverlapsOrientedBox(
        x, z, spec.radius,
        collider.center.x, collider.center.z,
        collider.half.x, collider.half.z, collider.yaw
      )
    ) {
      continue;
    }
    if (best === null || collider.max.y > best) {
      best = collider.max.y;
    }
  }
  return best;
}

function landOnSupport(
  x: number, y: number, z: number, spec: ResolvedSpec, colliders: ReadonlyArray<InternalSolid>
): { y: number; groundY: number; supported: boolean } {
  const top = supportTopUnder(x, y, z, spec, colliders);
  if (top === null) return { y, groundY: y, supported: false };
  return { y: top + SKIN, groundY: top, supported: true };
}

function clampHead(
  x: number, y: number, z: number, spec: ResolvedSpec, colliders: ReadonlyArray<InternalSolid>
): number {
  let ceiling: number | null = null;
  for (const collider of colliders) {
    if (
      !circleOverlapsOrientedBox(
        x, z, spec.radius,
        collider.center.x, collider.center.z,
        collider.half.x, collider.half.z, collider.yaw
      )
    ) {
      continue;
    }
    if (collider.min.y >= y + spec.height - SKIN && (ceiling === null || collider.min.y < ceiling)) {
      ceiling = collider.min.y;
    }
  }
  return ceiling === null ? y : Math.min(y, ceiling - spec.height - SKIN);
}

function probeDown(
  position: Vec3, spec: ResolvedSpec, colliders: ReadonlyArray<InternalSolid>
): { supported: boolean; groundY: number } {
  const top = supportTopUnder(position.x, position.y, position.z, spec, colliders);
  if (top === null) return { supported: false, groundY: position.y };
  return { supported: position.y - top <= SKIN * 4, groundY: top };
}

function firstOverlap(
  position: Vec3, spec: ResolvedSpec, colliders: ReadonlyArray<InternalSolid>
): InternalSolid | null {
  for (const collider of colliders) {
    if (position.y >= collider.max.y || position.y + spec.height <= collider.min.y) continue;
    if (
      circleOverlapsOrientedBox(
        position.x, position.z, spec.radius,
        collider.center.x, collider.center.z,
        collider.half.x, collider.half.z, collider.yaw
      )
    ) {
      return collider;
    }
  }
  return null;
}

/**
 * Push out along the axis of least penetration (minimum translation vector).
 *
 * The old implementation computed each distance for one direction and applied it with
 * the opposite sign, so an embedded capsule was pushed further in; with four iterations
 * it could end up right through a wall. Each candidate here is "the distance to clear
 * this face", paired with the sign that moves away from it. For a yawed solid the push
 * is computed in the solid's local frame and rotated back into world space.
 */
function depenetrate(
  position: Vec3, spec: ResolvedSpec, colliders: ReadonlyArray<InternalSolid>
): void {
  for (let iteration = 0; iteration < DEPENETRATE_ITERATIONS; iteration += 1) {
    const blocker = firstOverlap(position, spec, colliders);
    if (!blocker) return;

    const dx = position.x - blocker.center.x;
    const dz = position.z - blocker.center.z;
    const cos = Math.cos(blocker.yaw);
    const sin = Math.sin(blocker.yaw);
    let localX = dx;
    let localZ = dz;
    if (blocker.yaw !== 0) {
      // World → local (inverse of local +X = (cos, −sin), local +Z = (sin, cos)).
      localX = dx * cos - dz * sin;
      localZ = dx * sin + dz * cos;
    }

    const radius = spec.radius;
    const halfX = blocker.half.x;
    const halfZ = blocker.half.z;
    const feet = position.y;
    const head = position.y + spec.height;

    const candidates: ReadonlyArray<{ amount: number; axis: 0 | 1 | 2; sign: number }> = [
      { amount: halfX + radius - localX, axis: 0, sign: 1 },   // clear the local +X face
      { amount: localX + halfX + radius, axis: 0, sign: -1 },  // clear the local −X face
      { amount: halfZ + radius - localZ, axis: 2, sign: 1 },   // clear the local +Z face
      { amount: localZ + halfZ + radius, axis: 2, sign: -1 },  // clear the local −Z face
      { amount: blocker.max.y - feet, axis: 1, sign: 1 },      // stand on top
      { amount: head - blocker.min.y, axis: 1, sign: -1 }      // clear underneath
    ];
    let chosen = candidates[0]!;
    for (let i = 1; i < candidates.length; i += 1) {
      const candidate = candidates[i]!;
      if (candidate.amount < chosen.amount) chosen = candidate;
    }

    const push = Math.max(chosen.amount, 0) + SKIN;
    if (chosen.axis === 0) {
      // Local push (p, 0) → world (p·cos, −p·sin).
      const localPush = push * chosen.sign;
      position.x += localPush * cos;
      position.z -= localPush * sin;
    } else if (chosen.axis === 2) {
      // Local push (0, p) → world (p·sin, p·cos).
      const localPush = push * chosen.sign;
      position.x += localPush * sin;
      position.z += localPush * cos;
    } else {
      position.y += push * chosen.sign;
    }
  }
}

function axisOf(v: Vec3, axis: number): number { return axis === 0 ? v.x : axis === 1 ? v.y : v.z; }

/** Slab-method ray vs AABB. Returns the entry hit, or null. */
function rayVsAabb(origin: Vec3, direction: Vec3, box: InternalCollider, maxDistance: number): RayHit | null {
  let tMin = 0;
  let tMax = maxDistance;
  let normal = vec3(0, 1, 0);

  for (let axis = 0; axis < 3; axis += 1) {
    const o = axisOf(origin, axis);
    const d = axisOf(direction, axis);
    const bMin = axisOf(box.min, axis);
    const bMax = axisOf(box.max, axis);
    if (Math.abs(d) < 1e-12) {
      // Parallel: inside the slab means the axis never clips the ray.
      if (o < bMin || o > bMax) return null;
      continue;
    }
    let t1 = (bMin - o) / d;
    let t2 = (bMax - o) / d;
    let faceSign = -1;
    if (t1 > t2) {
      const swap = t1;
      t1 = t2;
      t2 = swap;
      faceSign = 1;
    }
    if (t1 > tMin) {
      tMin = t1;
      normal = vec3(
        axis === 0 ? faceSign : 0,
        axis === 1 ? faceSign : 0,
        axis === 2 ? faceSign : 0
      );
    }
    tMax = Math.min(tMax, t2);
    if (tMin > tMax) return null;
  }

  if (tMin < 0 || tMin > maxDistance) return null;
  return {
    distance: tMin,
    point: vec3(
      origin.x + direction.x * tMin,
      origin.y + direction.y * tMin,
      origin.z + direction.z * tMin
    ),
    normal
  };
}
