/**
 * L4 ADAPTER — custom kinematic physics (ADR-004, ARCH §20) with 2D XZ spatial hash.
 *
 * No solver, no impulses: capsules are moved explicitly and resolved against
 * static AABBs and kinematic carryable boxes with axis-separated sliding,
 * step-up, sub-stepping, and a final de-penetration pass.
 *
 * v4.0.0 upgrades:
 *  - Uniform 2D XZ spatial hash (`CELL_SIZE = 4 m`) rebuilt on collider mutation,
 *    replacing O(N) full-world scans inside sub-steps, depenetration, and rays.
 *  - Module-level scratch vectors/buffers so hot loops stay allocation-free.
 *  - Horizontal prone body OBB blocking check (`isProneBoxBlocked`) so legs/backpack
 *    cannot clip walls while lying down or turning prone.
 *  - `castRayDynamic` supporting static + yaw-rotated carryable boxes (exact local slab).
 */

import { vec3, vec3IsFinite, type Vec3 } from '../core/vec3.ts';
import { circleOverlapsOrientedBox, obbOverlapsAabb, obbOverlapsObb } from '../core/geometry.ts';
import { proneObbAt, type ProneObb } from '../core/stance.ts';
import type {
  CapsuleSpec,
  InteractionHit,
  InteractableVolume,
  MoveResult,
  OrientedBox,
  PhysicsPort,
  RayHit,
  SocketVolume,
  StaticCollider,
  SurfaceKind
} from '../ports/physics-port.ts';

const SKIN = 0.002;
const SUBSTEP_LENGTH = 0.08;
const WORLD_MIN = -1000;
const WORLD_MAX = 1000;
const DEPENETRATE_ITERATIONS = 4;
const CELL_SIZE = 4;
const INV_CELL_SIZE = 1 / CELL_SIZE;
const MAX_CELLS_PER_ITEM = 64;
const MAX_QUERY_CELLS = 256;
const MAX_DDA_STEPS = 128;

interface InternalSolid {
  readonly id: string | undefined;
  readonly isStatic: boolean;
  readonly min: Vec3;
  readonly max: Vec3;
  readonly center: Vec3;
  readonly half: Vec3;
  readonly yaw: number;
  readonly surface?: SurfaceKind | undefined;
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

interface GridEntry<T extends { readonly min: Vec3; readonly max: Vec3 }> {
  readonly item: T;
  stamp: number;
}

/** Packed integer cell key for XZ coordinates inside [-1000, 1000] (zero string allocs). */
function cellKey(cx: number, cz: number): number {
  return (cx + 32768) * 65536 + (cz + 32768);
}

/**
 * Uniform 2D XZ spatial hash with oversized spillover list and stamp deduplication.
 * Callers pass a dedicated `out` array to keep nested queries re-entrancy safe.
 */
class SpatialGrid<T extends { readonly min: Vec3; readonly max: Vec3 }> {
  private readonly cells = new Map<number, GridEntry<T>[]>();
  private readonly all: GridEntry<T>[] = [];
  private readonly oversized: T[] = [];
  private stamp = 1;

  rebuild(items: ReadonlyArray<T>): void {
    this.cells.clear();
    this.all.length = 0;
    this.oversized.length = 0;
    this.stamp = 1;
    for (let i = 0; i < items.length; i += 1) {
      const item = items[i]!;
      const minX = Math.floor(item.min.x * INV_CELL_SIZE);
      const maxX = Math.floor(item.max.x * INV_CELL_SIZE);
      const minZ = Math.floor(item.min.z * INV_CELL_SIZE);
      const maxZ = Math.floor(item.max.z * INV_CELL_SIZE);
      const span = (maxX - minX + 1) * (maxZ - minZ + 1);
      if (!Number.isFinite(span) || span > MAX_CELLS_PER_ITEM) {
        this.oversized.push(item);
        continue;
      }
      const entry: GridEntry<T> = { item, stamp: 0 };
      this.all.push(entry);
      for (let cx = minX; cx <= maxX; cx += 1) {
        for (let cz = minZ; cz <= maxZ; cz += 1) {
          const key = cellKey(cx, cz);
          let bucket = this.cells.get(key);
          if (!bucket) {
            bucket = [];
            this.cells.set(key, bucket);
          }
          bucket.push(entry);
        }
      }
    }
  }

  /** Collect unique candidates whose XZ cells overlap `[minX..maxX, minZ..maxZ]` into `out`. */
  queryXZ(minX: number, minZ: number, maxX: number, maxZ: number, out: T[], fallback: ReadonlyArray<T>): T[] {
    out.length = 0;
    return this.appendQueryXZ(minX, minZ, maxX, maxZ, out, fallback);
  }

  /** Append unique candidates overlapping `[minX..maxX, minZ..maxZ]` into `out` without clearing it. */
  appendQueryXZ(minX: number, minZ: number, maxX: number, maxZ: number, out: T[], fallback: ReadonlyArray<T>): T[] {
    if (fallback.length === 0) return out;
    const cMinX = Math.floor(minX * INV_CELL_SIZE);
    const cMaxX = Math.floor(maxX * INV_CELL_SIZE);
    const cMinZ = Math.floor(minZ * INV_CELL_SIZE);
    const cMaxZ = Math.floor(maxZ * INV_CELL_SIZE);
    const span = (cMaxX - cMinX + 1) * (cMaxZ - cMinZ + 1);
    if (!Number.isFinite(span) || span > MAX_QUERY_CELLS) {
      for (let i = 0; i < fallback.length; i += 1) out.push(fallback[i]!);
      return out;
    }
    const stamp = this.nextStamp();
    for (let i = 0; i < this.oversized.length; i += 1) out.push(this.oversized[i]!);
    for (let cx = cMinX; cx <= cMaxX; cx += 1) {
      for (let cz = cMinZ; cz <= cMaxZ; cz += 1) {
        const bucket = this.cells.get(cellKey(cx, cz));
        if (!bucket) continue;
        for (let i = 0; i < bucket.length; i += 1) {
          const entry = bucket[i]!;
          if (entry.stamp !== stamp) {
            entry.stamp = stamp;
            out.push(entry.item);
          }
        }
      }
    }
    return out;
  }

  /** Append unique candidates along the 2D XZ ray segment via Amanatides-Woo DDA traversal. */
  appendQueryRayXZ(
    ox: number, oz: number, dx: number, dz: number, maxDist: number,
    out: T[], fallback: ReadonlyArray<T>
  ): T[] {
    if (fallback.length === 0) return out;
    const ex = ox + dx * maxDist;
    const ez = oz + dz * maxDist;
    let cx = Math.floor(ox * INV_CELL_SIZE);
    let cz = Math.floor(oz * INV_CELL_SIZE);
    const endX = Math.floor(ex * INV_CELL_SIZE);
    const endZ = Math.floor(ez * INV_CELL_SIZE);
    if (cx === endX && cz === endZ) {
      return this.appendQueryXZ(
        Math.min(ox, ex), Math.min(oz, ez), Math.max(ox, ex), Math.max(oz, ez), out, fallback
      );
    }

    const startLen = out.length;
    const stamp = this.nextStamp();
    for (let i = 0; i < this.oversized.length; i += 1) out.push(this.oversized[i]!);

    const stepX = dx > 0 ? 1 : dx < 0 ? -1 : 0;
    const stepZ = dz > 0 ? 1 : dz < 0 ? -1 : 0;
    const tDeltaX = stepX !== 0 ? Math.abs(CELL_SIZE / dx) : Infinity;
    const tDeltaZ = stepZ !== 0 ? Math.abs(CELL_SIZE / dz) : Infinity;
    let tMaxX = stepX > 0 ? ((cx + 1) * CELL_SIZE - ox) / dx : stepX < 0 ? (cx * CELL_SIZE - ox) / dx : Infinity;
    let tMaxZ = stepZ > 0 ? ((cz + 1) * CELL_SIZE - oz) / dz : stepZ < 0 ? (cz * CELL_SIZE - oz) / dz : Infinity;

    for (let step = 0; step < MAX_DDA_STEPS; step += 1) {
      const bucket = this.cells.get(cellKey(cx, cz));
      if (bucket) {
        for (let i = 0; i < bucket.length; i += 1) {
          const entry = bucket[i]!;
          if (entry.stamp !== stamp) {
            entry.stamp = stamp;
            out.push(entry.item);
          }
        }
      }
      if (cx === endX && cz === endZ) return out;
      if (tMaxX < tMaxZ) {
        cx += stepX;
        tMaxX += tDeltaX;
      } else {
        cz += stepZ;
        tMaxZ += tDeltaZ;
      }
    }

    // Ray exceeded DDA cap: append full fallback list without wiping prior segments.
    out.length = startLen;
    for (let i = 0; i < fallback.length; i += 1) out.push(fallback[i]!);
    return out;
  }

  private nextStamp(): number {
    this.stamp += 1;
    if (this.stamp >= 0x3fffffff) {
      this.stamp = 1;
      for (let i = 0; i < this.all.length; i += 1) this.all[i]!.stamp = 0;
    }
    return this.stamp;
  }

  clear(): void {
    this.cells.clear();
    this.all.length = 0;
    this.oversized.length = 0;
    this.stamp = 1;
  }
}

// Module-level scratch state (hot-loop allocation-free).
const _from = vec3();
const _total = vec3();
const _sub = vec3();
const _pos = vec3();
const _dir = vec3();
const _grownMin = vec3();
const _grownMax = vec3();
const _hitNormal = vec3();
const _bestNormal = vec3();
const _stepOut = { x: 0, y: 0, z: 0, hitWall: false, hitHead: false, supported: false, groundY: 0, surface: undefined as SurfaceKind | undefined };
const _stepLand = { x: 0, y: 0, z: 0, groundY: 0, surface: undefined as SurfaceKind | undefined };
const _supportOut = { y: 0, groundY: 0, supported: false, surface: undefined as SurfaceKind | undefined };
const _probeOut = { supported: false, groundY: 0, surface: undefined as SurfaceKind | undefined };
let _supportSurface: SurfaceKind | undefined;
const _solidCandidates: InternalSolid[] = [];
const _stepCandidates: InternalSolid[] = [];
const _proneObb: ProneObb = { center: vec3(), halfExtents: vec3(), yaw: 0 };
const _proneHalfSafe = vec3();
const _proneCenterSafe = vec3();
const _rayHitScratch = { distance: 0, nx: 0, ny: 0, nz: 0 };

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

function sanitiseStaticSolid(collider: StaticCollider): InternalSolid | null {
  if (!vec3IsFinite(collider.min) || !vec3IsFinite(collider.max)) return null;
  const min = vec3(
    Math.min(collider.min.x, collider.max.x),
    Math.min(collider.min.y, collider.max.y),
    Math.min(collider.min.z, collider.max.z)
  );
  const max = vec3(
    Math.max(collider.min.x, collider.max.x),
    Math.max(collider.min.y, collider.max.y),
    Math.max(collider.min.z, collider.max.z)
  );
  return solidFromAabb(min, max, true, collider.surface);
}

function sanitiseAabb(collider: StaticCollider): { min: Vec3; max: Vec3 } | null {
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

function solidFromAabb(min: Vec3, max: Vec3, isStatic: boolean, surface?: SurfaceKind): InternalSolid {
  return {
    id: undefined,
    isStatic,
    min,
    max,
    center: vec3((min.x + max.x) / 2, (min.y + max.y) / 2, (min.z + max.z) / 2),
    half: vec3((max.x - min.x) / 2, (max.y - min.y) / 2, (max.z - min.z) / 2),
    yaw: 0,
    surface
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
    id: box.id,
    isStatic: false,
    min: vec3(center.x - rx, center.y - half.y, center.z - rz),
    max: vec3(center.x + rx, center.y + half.y, center.z + rz),
    center,
    half,
    yaw
  };
}

function normaliseInto(direction: Vec3, out: Vec3): boolean {
  const length = Math.hypot(direction.x, direction.y, direction.z);
  if (!Number.isFinite(length) || !(length > 0)) return false;
  const inverse = 1 / length;
  if (!Number.isFinite(inverse)) return false;
  out.x = direction.x * inverse;
  out.y = direction.y * inverse;
  out.z = direction.z * inverse;
  return true;
}

/** Combined static + dynamic solid query view (avoids rebuilding static colliders on carryable updates). */
interface SolidWorld {
  readonly staticSolids: ReadonlyArray<InternalSolid>;
  readonly dynamicSolids: ReadonlyArray<InternalSolid>;
  readonly staticGrid: SpatialGrid<InternalSolid>;
  readonly dynamicGrid: SpatialGrid<InternalSolid>;
}

function querySolidsXZ(
  minX: number, minZ: number, maxX: number, maxZ: number,
  out: InternalSolid[], world: SolidWorld
): InternalSolid[] {
  out.length = 0;
  world.staticGrid.appendQueryXZ(minX, minZ, maxX, maxZ, out, world.staticSolids);
  world.dynamicGrid.appendQueryXZ(minX, minZ, maxX, maxZ, out, world.dynamicSolids);
  return out;
}

/** True when the capsule (feet y, height) overlaps any solid in the queried cells. */
function capsuleOverlapsAt(
  x: number,
  y: number,
  z: number,
  spec: ResolvedSpec,
  world: SolidWorld
): boolean {
  const list = querySolidsXZ(
    x - spec.radius, z - spec.radius,
    x + spec.radius, z + spec.radius,
    _solidCandidates, world
  );
  for (let i = 0; i < list.length; i += 1) {
    const solid = list[i]!;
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

  private staticSolids: InternalSolid[] = [];
  private dynamicSolids: InternalSolid[] = [];
  private readonly staticSolidGrid = new SpatialGrid<InternalSolid>();
  private readonly dynamicGrid = new SpatialGrid<InternalSolid>();
  private readonly solidWorld: SolidWorld = {
    staticSolids: this.staticSolids,
    dynamicSolids: this.dynamicSolids,
    staticGrid: this.staticSolidGrid,
    dynamicGrid: this.dynamicGrid
  };
  private interactables: InternalInteractable[] = [];
  private sockets: InternalInteractable[] = [];

  setStaticColliders(colliders: ReadonlyArray<StaticCollider>): void {
    const nextSolids: InternalSolid[] = [];
    for (let i = 0; i < colliders.length; i += 1) {
      const solid = sanitiseStaticSolid(colliders[i]!);
      if (solid) nextSolids.push(solid);
    }
    this.staticSolids = nextSolids;
    (this.solidWorld as { staticSolids: ReadonlyArray<InternalSolid> }).staticSolids = nextSolids;
    this.staticSolidGrid.rebuild(nextSolids);
  }

  setCarryableColliders(colliders: ReadonlyArray<StaticCollider>): void {
    const nextSolids: InternalSolid[] = [];
    for (let i = 0; i < colliders.length; i += 1) {
      const clean = sanitiseAabb(colliders[i]!);
      if (clean) nextSolids.push(solidFromAabb(clean.min, clean.max, false));
    }
    this.dynamicSolids = nextSolids;
    (this.solidWorld as { dynamicSolids: ReadonlyArray<InternalSolid> }).dynamicSolids = nextSolids;
    this.dynamicGrid.rebuild(nextSolids);
  }

  setCarryableBoxes(boxes: ReadonlyArray<OrientedBox>): void {
    const nextSolids: InternalSolid[] = [];
    for (let i = 0; i < boxes.length; i += 1) {
      const solid = sanitiseOrientedBox(boxes[i]!);
      if (solid) nextSolids.push(solid);
    }
    this.dynamicSolids = nextSolids;
    (this.solidWorld as { dynamicSolids: ReadonlyArray<InternalSolid> }).dynamicSolids = nextSolids;
    this.dynamicGrid.rebuild(nextSolids);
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
    for (let i = 0; i < this.sockets.length; i += 1) {
      const socket = this.sockets[i]!;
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
    if (!normaliseInto(direction, _dir)) return [];

    const hits: InteractionHit[] = [];
    for (let i = 0; i < this.interactables.length; i += 1) {
      const volume = this.interactables[i]!;
      if (rayVsAabbNoAlloc(origin, _dir, volume.min, volume.max, max)) {
        const t = _rayHitScratch.distance;
        hits.push({
          id: volume.id,
          distance: t,
          point: { x: origin.x + _dir.x * t, y: origin.y + _dir.y * t, z: origin.z + _dir.z * t },
          normal: { x: _rayHitScratch.nx, y: _rayHitScratch.ny, z: _rayHitScratch.nz }
        });
      }
    }
    return hits;
  }

  /** Static-only AABB overlap via spatial hash. */
  isBoxBlocked(min: Vec3, max: Vec3): boolean {
    if (!vec3IsFinite(min) || !vec3IsFinite(max)) return false;
    const list = this.staticSolidGrid.queryXZ(min.x, min.z, max.x, max.z, _solidCandidates, this.staticSolids);
    for (let i = 0; i < list.length; i += 1) {
      const collider = list[i]!;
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

  /** Static-only oriented-box overlap via spatial hash. */
  isOrientedBoxBlocked(center: Vec3, halfExtents: Vec3, yaw: number): boolean {
    if (!vec3IsFinite(center) || !vec3IsFinite(halfExtents) || !Number.isFinite(yaw)) return false;
    const rx = Math.abs(Math.cos(yaw)) * Math.abs(halfExtents.x) + Math.abs(Math.sin(yaw)) * Math.abs(halfExtents.z);
    const rz = Math.abs(Math.sin(yaw)) * Math.abs(halfExtents.x) + Math.abs(Math.cos(yaw)) * Math.abs(halfExtents.z);
    const list = this.staticSolidGrid.queryXZ(
      center.x - rx, center.z - rz,
      center.x + rx, center.z + rz,
      _solidCandidates, this.staticSolids
    );
    for (let i = 0; i < list.length; i += 1) {
      const collider = list[i]!;
      if (obbOverlapsAabb(center, halfExtents, yaw, collider.min, collider.max)) return true;
    }
    return false;
  }

  /**
   * Prone horizontal OBB overlap against static colliders and non-ignored carryables.
   * Lifts the bottom edge by `SKIN * 2` (4 mm) so sub-mm floor rounding never jams prone movement.
   */
  isProneBoxBlocked(feet: Vec3, facingYaw: number, ignoreId?: string): boolean {
    if (!vec3IsFinite(feet) || !Number.isFinite(facingYaw)) return false;
    proneObbAt(feet, facingYaw, _proneObb);
    const lift = SKIN * 2;
    const halfY = Math.max(0.02, _proneObb.halfExtents.y - lift * 0.5);
    _proneCenterSafe.x = _proneObb.center.x;
    _proneCenterSafe.y = _proneObb.center.y + lift * 0.5;
    _proneCenterSafe.z = _proneObb.center.z;
    _proneHalfSafe.x = _proneObb.halfExtents.x;
    _proneHalfSafe.y = halfY;
    _proneHalfSafe.z = _proneObb.halfExtents.z;

    const rx =
      Math.abs(Math.cos(_proneObb.yaw)) * _proneHalfSafe.x +
      Math.abs(Math.sin(_proneObb.yaw)) * _proneHalfSafe.z;
    const rz =
      Math.abs(Math.sin(_proneObb.yaw)) * _proneHalfSafe.x +
      Math.abs(Math.cos(_proneObb.yaw)) * _proneHalfSafe.z;
    const list = querySolidsXZ(
      _proneCenterSafe.x - rx, _proneCenterSafe.z - rz,
      _proneCenterSafe.x + rx, _proneCenterSafe.z + rz,
      _solidCandidates, this.solidWorld
    );
    for (let i = 0; i < list.length; i += 1) {
      const solid = list[i]!;
      if (ignoreId !== undefined && solid.id === ignoreId) continue;
      if (solid.yaw === 0) {
        if (obbOverlapsAabb(_proneCenterSafe, _proneHalfSafe, _proneObb.yaw, solid.min, solid.max)) {
          return true;
        }
      } else if (
        obbOverlapsObb(
          _proneCenterSafe, _proneHalfSafe, _proneObb.yaw,
          solid.center, solid.half, solid.yaw
        )
      ) {
        return true;
      }
    }
    return false;
  }

  dispose(): void {
    this.staticSolids = [];
    this.dynamicSolids = [];
    (this.solidWorld as { staticSolids: ReadonlyArray<InternalSolid> }).staticSolids = this.staticSolids;
    (this.solidWorld as { dynamicSolids: ReadonlyArray<InternalSolid> }).dynamicSolids = this.dynamicSolids;
    this.staticSolidGrid.clear();
    this.dynamicGrid.clear();
    this.interactables = [];
    this.sockets = [];
  }

  moveAndSlide(feet: Vec3, displacement: Vec3, spec: CapsuleSpec, out: Vec3): MoveResult {
    const resolved = sanitiseSpec(spec);
    _from.x = clampWorld(feet.x);
    _from.y = clampWorld(feet.y);
    _from.z = clampWorld(feet.z);
    _total.x = clampDisplacement(displacement.x);
    _total.y = clampDisplacement(displacement.y);
    _total.z = clampDisplacement(displacement.z);

    const length = Math.hypot(_total.x, _total.y, _total.z);
    const substeps = Math.max(1, Math.ceil(length / SUBSTEP_LENGTH));
    _sub.x = _total.x / substeps;
    _sub.y = _total.y / substeps;
    _sub.z = _total.z / substeps;

    let hitWall = false;
    let hitHead = false;

    _pos.x = _from.x;
    _pos.y = _from.y;
    _pos.z = _from.z;
    for (let i = 0; i < substeps; i += 1) {
      slideOne(_pos, _sub, resolved, this.solidWorld);
      _pos.x = _stepOut.x;
      _pos.y = _stepOut.y;
      _pos.z = _stepOut.z;
      hitWall = hitWall || _stepOut.hitWall;
      hitHead = hitHead || _stepOut.hitHead;
    }

    depenetrate(_pos, resolved, this.solidWorld);
    probeDown(_pos, resolved, this.solidWorld);

    out.x = clampWorld(_pos.x);
    out.y = clampWorld(_pos.y);
    out.z = clampWorld(_pos.z);

    return _probeOut.surface === undefined
      ? { position: out, hitWall, hitHead, supported: _probeOut.supported, groundY: _probeOut.groundY }
      : {
          position: out,
          hitWall,
          hitHead,
          supported: _probeOut.supported,
          groundY: _probeOut.groundY,
          groundSurface: _probeOut.surface
        };
  }

  isPoseValid(feet: Vec3, spec: CapsuleSpec): boolean {
    if (!vec3IsFinite(feet)) return false;
    return !capsuleOverlapsAt(feet.x, feet.y, feet.z, sanitiseSpec(spec), this.solidWorld);
  }

  castRay(origin: Vec3, direction: Vec3, maxDistance: number): RayHit | null {
    if (!vec3IsFinite(origin) || !vec3IsFinite(direction)) return null;
    const max = clampFinite(maxDistance, 0, WORLD_MAX);
    if (!normaliseInto(direction, _dir)) return null;

    _solidCandidates.length = 0;
    const list = this.staticSolidGrid.appendQueryRayXZ(
      origin.x, origin.z, _dir.x, _dir.z, max, _solidCandidates, this.staticSolids
    );

    let bestDist = Infinity;
    let found = false;
    for (let i = 0; i < list.length; i += 1) {
      const c = list[i]!;
      if (rayVsAabbNoAlloc(origin, _dir, c.min, c.max, Math.min(max, bestDist))) {
        if (_rayHitScratch.distance < bestDist) {
          bestDist = _rayHitScratch.distance;
          _bestNormal.x = _rayHitScratch.nx;
          _bestNormal.y = _rayHitScratch.ny;
          _bestNormal.z = _rayHitScratch.nz;
          found = true;
        }
      }
    }
    if (!found) return null;
    return {
      distance: bestDist,
      point: { x: origin.x + _dir.x * bestDist, y: origin.y + _dir.y * bestDist, z: origin.z + _dir.z * bestDist },
      normal: { x: _bestNormal.x, y: _bestNormal.y, z: _bestNormal.z }
    };
  }

  castRayDynamic(origin: Vec3, direction: Vec3, maxDistance: number, ignoreId?: string): RayHit | null {
    if (!vec3IsFinite(origin) || !vec3IsFinite(direction)) return null;
    const max = clampFinite(maxDistance, 0, WORLD_MAX);
    if (!normaliseInto(direction, _dir)) return null;

    _solidCandidates.length = 0;
    this.staticSolidGrid.appendQueryRayXZ(
      origin.x, origin.z, _dir.x, _dir.z, max, _solidCandidates, this.staticSolids
    );
    this.dynamicGrid.appendQueryRayXZ(
      origin.x, origin.z, _dir.x, _dir.z, max, _solidCandidates, this.dynamicSolids
    );
    const list = _solidCandidates;

    let bestDist = Infinity;
    let found = false;
    for (let i = 0; i < list.length; i += 1) {
      const s = list[i]!;
      if (ignoreId !== undefined && s.id === ignoreId) continue;
      const limit = Math.min(max, bestDist);
      const hit = s.yaw === 0
        ? rayVsAabbNoAlloc(origin, _dir, s.min, s.max, limit)
        : rayVsObbNoAlloc(origin, _dir, s.center, s.half, s.yaw, limit);
      if (hit && _rayHitScratch.distance < bestDist) {
        bestDist = _rayHitScratch.distance;
        _bestNormal.x = _rayHitScratch.nx;
        _bestNormal.y = _rayHitScratch.ny;
        _bestNormal.z = _rayHitScratch.nz;
        found = true;
      }
    }
    if (!found) return null;
    return {
      distance: bestDist,
      point: { x: origin.x + _dir.x * bestDist, y: origin.y + _dir.y * bestDist, z: origin.z + _dir.z * bestDist },
      normal: { x: _bestNormal.x, y: _bestNormal.y, z: _bestNormal.z }
    };
  }

  castSphere(origin: Vec3, radius: number, direction: Vec3, maxDistance: number): RayHit | null {
    if (!Number.isFinite(radius) || radius <= 0) {
      return this.castRay(origin, direction, maxDistance);
    }
    if (!vec3IsFinite(origin) || !vec3IsFinite(direction)) return null;
    const max = clampFinite(maxDistance, 0, WORLD_MAX);
    if (!normaliseInto(direction, _dir)) return null;

    const endX = origin.x + _dir.x * max;
    const endZ = origin.z + _dir.z * max;
    const list = this.staticSolidGrid.queryXZ(
      Math.min(origin.x, endX) - radius, Math.min(origin.z, endZ) - radius,
      Math.max(origin.x, endX) + radius, Math.max(origin.z, endZ) + radius,
      _solidCandidates, this.staticSolids
    );

    let bestDist = Infinity;
    let found = false;
    for (let i = 0; i < list.length; i += 1) {
      const c = list[i]!;
      _grownMin.x = c.min.x - radius;
      _grownMin.y = c.min.y - radius;
      _grownMin.z = c.min.z - radius;
      _grownMax.x = c.max.x + radius;
      _grownMax.y = c.max.y + radius;
      _grownMax.z = c.max.z + radius;
      if (rayVsAabbNoAlloc(origin, _dir, _grownMin, _grownMax, Math.min(max, bestDist))) {
        if (_rayHitScratch.distance < bestDist) {
          bestDist = _rayHitScratch.distance;
          _bestNormal.x = _rayHitScratch.nx;
          _bestNormal.y = _rayHitScratch.ny;
          _bestNormal.z = _rayHitScratch.nz;
          found = true;
        }
      }
    }
    if (!found) return null;
    return {
      distance: bestDist,
      point: { x: origin.x + _dir.x * bestDist, y: origin.y + _dir.y * bestDist, z: origin.z + _dir.z * bestDist },
      normal: { x: _bestNormal.x, y: _bestNormal.y, z: _bestNormal.z }
    };
  }
}

/** One sub-step: resolve X, then Z (slide), then Y (land or head) into `_stepOut`. */
function slideOne(
  position: Vec3,
  delta: Vec3,
  spec: ResolvedSpec,
  world: SolidWorld
): void {
  let x = position.x;
  let y = position.y;
  let z = position.z;
  let hitWall = false;
  let hitHead = false;
  let supported = false;
  let groundY = y;
  let groundSurface: SurfaceKind | undefined;

  for (let a = 0; a < 2; a += 1) {
    const isX = a === 0;
    const moved = isX ? x + delta.x : z + delta.z;
    const candidateX = isX ? moved : x;
    const candidateZ = isX ? z : moved;

    if (!capsuleOverlapsAt(candidateX, y, candidateZ, spec, world)) {
      x = candidateX;
      z = candidateZ;
      continue;
    }

    if (tryStepUp(x, y, z, isX, moved, spec, world)) {
      x = _stepLand.x;
      y = _stepLand.y;
      z = _stepLand.z;
      supported = true;
      groundY = _stepLand.groundY;
      groundSurface = _stepLand.surface;
    } else {
      hitWall = true;
    }
  }

  const movedY = y + delta.y;
  if (!capsuleOverlapsAt(x, movedY, z, spec, world)) {
    y = movedY;
  } else if (delta.y <= 0) {
    landOnSupport(x, y, z, spec, world);
    y = _supportOut.y;
    supported = _supportOut.supported;
    groundY = _supportOut.groundY;
    groundSurface = _supportOut.surface;
  } else {
    y = clampHead(x, y, z, spec, world);
    hitHead = true;
  }

  _stepOut.x = x;
  _stepOut.y = y;
  _stepOut.z = z;
  _stepOut.hitWall = hitWall;
  _stepOut.hitHead = hitHead;
  _stepOut.supported = supported;
  _stepOut.groundY = groundY;
  _stepOut.surface = groundSurface;
}

/** Step onto an obstacle top no taller than `stepHeight` (re-entrancy safe). */
function tryStepUp(
  x: number, y: number, z: number, isX: boolean, moved: number,
  spec: ResolvedSpec, world: SolidWorld
): boolean {
  if (spec.stepHeight <= 0) return false;
  const aheadX = isX ? moved : x;
  const aheadZ = isX ? z : moved;
  // Populate dedicated `_stepCandidates` before nested `capsuleOverlapsAt` uses `_solidCandidates`.
  const list = querySolidsXZ(
    aheadX - spec.radius, aheadZ - spec.radius,
    aheadX + spec.radius, aheadZ + spec.radius,
    _stepCandidates, world
  );
  // Pick the highest valid steppable surface under the footprint (avoids seam order quirks).
  let bestTop = -Infinity;
  let bestSurface: SurfaceKind | undefined;
  for (let i = 0; i < list.length; i += 1) {
    const collider = list[i]!;
    const top = collider.max.y;
    if (top <= y + SKIN || top - y > spec.stepHeight || top <= bestTop) continue;
    if (
      !circleOverlapsOrientedBox(
        aheadX, aheadZ, spec.radius,
        collider.center.x, collider.center.z,
        collider.half.x, collider.half.z, collider.yaw
      )
    ) {
      continue;
    }
    if (capsuleOverlapsAt(aheadX, top + SKIN, aheadZ, spec, world)) continue;
    bestTop = top;
    bestSurface = collider.surface;
  }
  if (!Number.isFinite(bestTop)) return false;
  _stepLand.x = aheadX;
  _stepLand.y = bestTop + SKIN;
  _stepLand.z = aheadZ;
  _stepLand.groundY = bestTop;
  _stepLand.surface = bestSurface;
  return true;
}

function supportTopUnder(
  x: number, y: number, z: number,
  spec: ResolvedSpec, world: SolidWorld
): number | null {
  const list = querySolidsXZ(
    x - spec.radius, z - spec.radius,
    x + spec.radius, z + spec.radius,
    _solidCandidates, world
  );
  let best: number | null = null;
  let bestSurface: SurfaceKind | undefined;
  for (let i = 0; i < list.length; i += 1) {
    const collider = list[i]!;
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
      bestSurface = collider.surface;
    }
  }
  _supportSurface = best === null ? undefined : bestSurface;
  return best;
}

function landOnSupport(
  x: number, y: number, z: number,
  spec: ResolvedSpec, world: SolidWorld
): void {
  const top = supportTopUnder(x, y, z, spec, world);
  if (top === null) {
    _supportOut.y = y;
    _supportOut.groundY = y;
    _supportOut.supported = false;
    _supportOut.surface = undefined;
  } else {
    _supportOut.y = top + SKIN;
    _supportOut.groundY = top;
    _supportOut.supported = true;
    _supportOut.surface = _supportSurface;
  }
}

function clampHead(
  x: number, y: number, z: number,
  spec: ResolvedSpec, world: SolidWorld
): number {
  const list = querySolidsXZ(
    x - spec.radius, z - spec.radius,
    x + spec.radius, z + spec.radius,
    _solidCandidates, world
  );
  let ceiling: number | null = null;
  for (let i = 0; i < list.length; i += 1) {
    const collider = list[i]!;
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
  position: Vec3, spec: ResolvedSpec, world: SolidWorld
): void {
  const top = supportTopUnder(position.x, position.y, position.z, spec, world);
  if (top === null) {
    _probeOut.supported = false;
    _probeOut.groundY = position.y;
    _probeOut.surface = undefined;
  } else {
    const supported = position.y - top <= SKIN * 4;
    _probeOut.supported = supported;
    _probeOut.groundY = top;
    _probeOut.surface = supported ? _supportSurface : undefined;
  }
}

function firstOverlap(
  position: Vec3, spec: ResolvedSpec, world: SolidWorld
): InternalSolid | null {
  const list = querySolidsXZ(
    position.x - spec.radius, position.z - spec.radius,
    position.x + spec.radius, position.z + spec.radius,
    _solidCandidates, world
  );
  for (let i = 0; i < list.length; i += 1) {
    const collider = list[i]!;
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

/** Minimum translation vector push-out (allocation-free). */
function depenetrate(
  position: Vec3, spec: ResolvedSpec, world: SolidWorld
): void {
  for (let iteration = 0; iteration < DEPENETRATE_ITERATIONS; iteration += 1) {
    const blocker = firstOverlap(position, spec, world);
    if (!blocker) return;

    const dx = position.x - blocker.center.x;
    const dz = position.z - blocker.center.z;
    const cos = Math.cos(blocker.yaw);
    const sin = Math.sin(blocker.yaw);
    let localX = dx;
    let localZ = dz;
    if (blocker.yaw !== 0) {
      localX = dx * cos - dz * sin;
      localZ = dx * sin + dz * cos;
    }

    const r = spec.radius;
    const hx = blocker.half.x;
    const hz = blocker.half.z;
    const a0 = hx + r - localX;
    const a1 = localX + hx + r;
    const a2 = hz + r - localZ;
    const a3 = localZ + hz + r;
    const a4 = blocker.max.y - position.y;
    const a5 = position.y + spec.height - blocker.min.y;

    let bestAmt = a0;
    let axis = 0;
    let sign = 1;
    if (a1 < bestAmt) { bestAmt = a1; axis = 0; sign = -1; }
    if (a2 < bestAmt) { bestAmt = a2; axis = 2; sign = 1; }
    if (a3 < bestAmt) { bestAmt = a3; axis = 2; sign = -1; }
    if (a4 < bestAmt) { bestAmt = a4; axis = 1; sign = 1; }
    if (a5 < bestAmt) { bestAmt = a5; axis = 1; sign = -1; }

    const push = Math.max(bestAmt, 0) + SKIN;
    if (axis === 0) {
      const localPush = push * sign;
      position.x += localPush * cos;
      position.z -= localPush * sin;
    } else if (axis === 2) {
      const localPush = push * sign;
      position.x += localPush * sin;
      position.z += localPush * cos;
    } else {
      position.y += push * sign;
    }
  }
}

/** Allocation-free slab-method ray vs AABB. Writes result into `_rayHitScratch`. */
function rayVsAabbNoAlloc(
  origin: Vec3, direction: Vec3, min: Vec3, max: Vec3, maxDistance: number
): boolean {
  let tMin = 0;
  let tMax = maxDistance;
  let nx = 0;
  let ny = 1;
  let nz = 0;
  let hitFace = false;

  for (let axis = 0; axis < 3; axis += 1) {
    const o = axis === 0 ? origin.x : axis === 1 ? origin.y : origin.z;
    const d = axis === 0 ? direction.x : axis === 1 ? direction.y : direction.z;
    const bMin = axis === 0 ? min.x : axis === 1 ? min.y : min.z;
    const bMax = axis === 0 ? max.x : axis === 1 ? max.y : max.z;
    if (Math.abs(d) < 1e-12) {
      if (o < bMin || o > bMax) return false;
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
      nx = axis === 0 ? faceSign : 0;
      ny = axis === 1 ? faceSign : 0;
      nz = axis === 2 ? faceSign : 0;
      hitFace = true;
    }
    tMax = Math.min(tMax, t2);
    if (tMin > tMax) return false;
  }

  if (tMin < 0 || tMin > maxDistance) return false;
  // Origin started inside AABB: report nearest face outward normal instead of hard-coded +Y.
  if (!hitFace) {
    let best = origin.x - min.x;
    nx = -1; ny = 0; nz = 0;
    let d = max.x - origin.x;
    if (d < best) { best = d; nx = 1; ny = 0; nz = 0; }
    d = origin.y - min.y;
    if (d < best) { best = d; nx = 0; ny = -1; nz = 0; }
    d = max.y - origin.y;
    if (d < best) { best = d; nx = 0; ny = 1; nz = 0; }
    d = origin.z - min.z;
    if (d < best) { best = d; nx = 0; ny = 0; nz = -1; }
    d = max.z - origin.z;
    if (d < best) { nx = 0; ny = 0; nz = 1; }
  }
  _rayHitScratch.distance = tMin;
  _rayHitScratch.nx = nx;
  _rayHitScratch.ny = ny;
  _rayHitScratch.nz = nz;
  return true;
}

const _localOrigin = vec3();
const _localDir = vec3();
const _localMin = vec3();
const _localMax = vec3();

/** Allocation-free ray vs yaw-rotated box (inverse XZ transform into local frame). */
function rayVsObbNoAlloc(
  origin: Vec3, direction: Vec3, center: Vec3, half: Vec3, yaw: number, maxDistance: number
): boolean {
  const cos = Math.cos(yaw);
  const sin = Math.sin(yaw);
  const ox = origin.x - center.x;
  const oz = origin.z - center.z;
  _localOrigin.x = ox * cos - oz * sin;
  _localOrigin.y = origin.y - center.y;
  _localOrigin.z = ox * sin + oz * cos;
  _localDir.x = direction.x * cos - direction.z * sin;
  _localDir.y = direction.y;
  _localDir.z = direction.x * sin + direction.z * cos;
  _localMin.x = -half.x;
  _localMin.y = -half.y;
  _localMin.z = -half.z;
  _localMax.x = half.x;
  _localMax.y = half.y;
  _localMax.z = half.z;
  if (!rayVsAabbNoAlloc(_localOrigin, _localDir, _localMin, _localMax, maxDistance)) return false;
  const lx = _rayHitScratch.nx;
  const lz = _rayHitScratch.nz;
  _hitNormal.x = lx * cos + lz * sin;
  _hitNormal.z = -lx * sin + lz * cos;
  _rayHitScratch.nx = _hitNormal.x;
  _rayHitScratch.nz = _hitNormal.z;
  return true;
}
