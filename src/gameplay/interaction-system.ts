/**
 * L2 — interaction: turn "where the player looks" into a valid, explicit target
 * (ARCH §18, milestone M2 — targeting only, no grabbing).
 *
 * Pure and headless: it reads camera + physics, ranks candidates and publishes a
 * `FocusTarget`. It NEVER changes world state (ARCH §18 contract) — only the
 * manipulation SM (M3) acts on a focus.
 */

import { type Vec3 } from '../core/vec3.ts';
import type { InteractableVolume, PhysicsPort } from '../ports/physics-port.ts';

export type InteractableKind = 'socket' | 'attached' | 'loose' | 'scanner' | 'prop';

/** Contexts that can filter the same ray differently (ARCH §19). */
export type InteractionContext = 'Exploration' | 'Manipulation' | 'ScannerMode';

/** Authored interaction data (level content). Geometry is an axis-aligned box. */
export interface Interactable {
  readonly id: string;
  readonly kind: InteractableKind;
  readonly min: Vec3;
  readonly max: Vec3;
  readonly enabled: boolean;
  /** Prompt verb shown when focused ("Inspect", "Insert", …). */
  readonly verb: string;
  readonly socketId?: string | undefined;
  /** Contexts this target is visible in; omitted means all of them. */
  readonly contexts?: readonly InteractionContext[] | undefined;
}

export interface FocusTarget {
  readonly id: string;
  readonly kind: InteractableKind;
  readonly socketId: string | null;
  readonly verb: string;
  /**
   * Distance from the player anchor to the ray point — ARCH §18 `interactRange`
   * is a *reach* limit, not an eye-to-hit limit. Measuring from the camera would
   * tie the reach to the camera arm (4.2 m), which both makes forward targets
   * unreachable and lets an occluded camera grab from far away.
   */
  readonly distance: number;
  /** Ray point on the target (used for the focus marker). */
  readonly point: Vec3;
}

export interface FocusChanged {
  readonly previous: FocusTarget | null;
  readonly current: FocusTarget | null;
}

export interface InteractionTuning {
  /** Selection range in metres (ARCH §18 `interactRange`, default 3.0). */
  readonly range: number;
  /** Steps a candidate must win before it can acquire focus (anti-flicker). */
  readonly stableSteps: number;
  /** Steps a competing candidate must win before focus switches away. */
  readonly switchSteps: number;
}

export const DEFAULT_INTERACTION_TUNING: InteractionTuning = {
  range: 3,
  stableSteps: 3,
  switchSteps: 6
};

/** Lower wins. socket preview > attached > loose > scanner > read-only prop. */
const PRIORITY: Record<InteractableKind, number> = {
  socket: 0,
  attached: 1,
  loose: 2,
  scanner: 3,
  prop: 4
};

/** Anything closer than this (minus epsilon) counts as a closer static blocker. */
const LOS_EPSILON = 1e-3;

/** Steep downward pitch threshold (direction.y) where flat floor carryables get soft aim assist. */
const STEEP_PITCH_DIR_Y = -0.35;
/** Maximum height of a low-profile floor carryable eligible for steep-pitch aim assist (m). */
const FLOOR_ASSIST_MAX_HEIGHT = 0.45;
/** Perpendicular ray-to-box forgiveness (m) when pitching sharply down at a floor carryable. */
const FLOOR_ASSIST_RADIUS = 0.22;

function clampAxis(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}

interface RayBoxHitScratch {
  distance: number;
  t: number;
  point: { x: number; y: number; z: number };
}

/**
 * Closest distance between a forward ray (origin, unit dir, t >= 0) and an AABB,
 * plus the clamped point on the box nearest that ray segment. Writes into `out` to
 * stay allocation-free; returns false when behind the origin or past `maxRayDistance`.
 */
function rayDistanceToBox(
  origin: Vec3,
  direction: Vec3,
  min: Vec3,
  max: Vec3,
  maxRayDistance: number,
  out: RayBoxHitScratch
): boolean {
  const cx = (min.x + max.x) * 0.5;
  const cy = (min.y + max.y) * 0.5;
  const cz = (min.z + max.z) * 0.5;
  let t = (cx - origin.x) * direction.x + (cy - origin.y) * direction.y + (cz - origin.z) * direction.z;
  if (!Number.isFinite(t) || t < 0) return false;
  if (t > maxRayDistance) t = maxRayDistance;

  let px = 0;
  let py = 0;
  let pz = 0;
  let rx = 0;
  let ry = 0;
  let rz = 0;
  // Two cheap projection iterations converge cleanly for small flat AABBs on a ray.
  for (let iter = 0; iter < 2; iter += 1) {
    rx = origin.x + direction.x * t;
    ry = origin.y + direction.y * t;
    rz = origin.z + direction.z * t;
    px = clampAxis(rx, min.x, max.x);
    py = clampAxis(ry, min.y, max.y);
    pz = clampAxis(rz, min.z, max.z);
    t = (px - origin.x) * direction.x + (py - origin.y) * direction.y + (pz - origin.z) * direction.z;
    if (!Number.isFinite(t) || t < 0) return false;
    if (t > maxRayDistance) t = maxRayDistance;
  }

  rx = origin.x + direction.x * t;
  ry = origin.y + direction.y * t;
  rz = origin.z + direction.z * t;
  px = clampAxis(rx, min.x, max.x);
  py = clampAxis(ry, min.y, max.y);
  pz = clampAxis(rz, min.z, max.z);
  const dx = rx - px;
  const dy = ry - py;
  const dz = rz - pz;
  out.distance = Math.hypot(dx, dy, dz);
  out.t = t;
  out.point.x = px;
  out.point.y = py;
  out.point.z = pz;
  return true;
}

function distanceTo(a: Vec3, b: Vec3): number {
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
}

/**
 * How much further than the reach the eye can sit from the player. The ray query
 * must span the eye-to-target distance, which includes the whole camera arm.
 */
function cameraArmAllowance(camera: InteractionCamera): number {
  return distanceTo(camera.eye, camera.anchor) + 1;
}

const ALL_CONTEXTS: readonly InteractionContext[] = ['Exploration', 'Manipulation', 'ScannerMode'];

export interface InteractionCamera {
  readonly eye: Vec3;
  readonly target: Vec3;
  /** Player position (feet) the `interactRange` reach is measured from. */
  readonly anchor: Vec3;
}

export class InteractionSystem {
  private readonly physics: PhysicsPort;
  private readonly tuning: InteractionTuning;
  private context: InteractionContext;
  private byId = new Map<string, Interactable>();
  private currentFocus: FocusTarget | null = null;
  private pendingId: string | null = null;
  private pendingSteps = 0;
  private readonly rayNearScratch: RayBoxHitScratch = { distance: 0, t: 0, point: { x: 0, y: 0, z: 0 } };
  private readonly rayDirScratch = { x: 0, y: 0, z: 0 };

  constructor(
    physics: PhysicsPort,
    interactables: ReadonlyArray<Interactable> = [],
    tuning: Partial<InteractionTuning> = {},
    context: InteractionContext = 'Exploration'
  ) {
    this.physics = physics;
    const range =
      tuning.range !== undefined && Number.isFinite(tuning.range) && tuning.range > 0
        ? tuning.range
        : DEFAULT_INTERACTION_TUNING.range;
    const stableSteps =
      tuning.stableSteps !== undefined && Number.isFinite(tuning.stableSteps) && tuning.stableSteps >= 1
        ? Math.floor(tuning.stableSteps)
        : DEFAULT_INTERACTION_TUNING.stableSteps;
    const switchSteps =
      tuning.switchSteps !== undefined && Number.isFinite(tuning.switchSteps) && tuning.switchSteps >= 1
        ? Math.floor(tuning.switchSteps)
        : DEFAULT_INTERACTION_TUNING.switchSteps;
    this.tuning = { range, stableSteps, switchSteps };
    this.context = context;
    this.setInteractables(interactables);
  }

  get activeContext(): InteractionContext {
    return this.context;
  }

  setContext(context: InteractionContext): void {
    if (context === this.context) return;
    this.context = context;
    // Re-focus from scratch in the new context: candidates differ per context.
    this.reset();
  }

  get focus(): FocusTarget | null {
    return this.currentFocus;
  }

  /**
   * ARCH §18's `interactRange`, in metres (the §28 upgrade pipeline raises it).
   *
   * The setter exists so a modifier does not require rebuilding the system — but it is
   * deliberately **state-only**: it never re-focuses, never clears a pending candidate
   * and never resets the stability timer, so raising the reach mid-hold cannot drop the
   * player's target or make a socket flicker. A value that is not finite and positive is
   * ignored rather than clamped: a bad modifier is a caller bug, and silently turning a
   * 4 m reach into 0 would look like the upgrade broke the game.
   */
  setRange(metres: number): void {
    if (!Number.isFinite(metres) || metres <= 0) return;
    (this.tuning as { range: number }).range = metres;
  }

  get range(): number {
    return this.tuning.range;
  }

  /** Replace the interactable set (level load) and mirror the volumes to physics. */
  setInteractables(interactables: ReadonlyArray<Interactable>): void {
    this.byId = new Map(interactables.map((item) => [item.id, item]));
    this.mirrorVolumes();
    if (this.currentFocus !== null) {
      const replacement = this.byId.get(this.currentFocus.id);
      if (
        !replacement ||
        !replacement.enabled ||
        !this.isVisibleInContext(replacement) ||
        replacement.kind !== this.currentFocus.kind ||
        replacement.verb !== this.currentFocus.verb ||
        (replacement.socketId ?? null) !== this.currentFocus.socketId
      ) {
        this.currentFocus = null;
      }
    }
    this.pendingId = null;
    this.pendingSteps = 0;
  }

  /**
   * Add or update the supplied interactables by id without discarding unrelated
   * entries, runtime volume moves, kind/verb flips, or enabled flags.
   * Mirrors volumes to physics while leaving focus stability untouched.
   */
  upsertInteractables(interactables: ReadonlyArray<Interactable>): void {
    if (interactables.length === 0) return;
    for (const item of interactables) {
      this.byId.set(item.id, item);
    }
    this.mirrorVolumes();
  }

  /**
   * M3 addition — keep the mirrored geometry of a *moving* target in sync (the
   * carryable in the player's hands). Geometry only: focus/pending state and world
   * state are untouched, so the §18 contract ("never changes world state") holds,
   * and a carried object never resets the player's focus stability timer.
   */
  moveVolume(id: string, min: Vec3, max: Vec3): void {
    const existing = this.byId.get(id);
    if (!existing) return;
    this.byId.set(id, {
      ...existing,
      min: { x: min.x, y: min.y, z: min.z },
      max: { x: max.x, y: max.y, z: max.z }
    });
    this.mirrorVolumes();
  }

  setEnabled(id: string, enabled: boolean): void {
    const existing = this.byId.get(id);
    if (!existing) return;
    this.byId.set(id, { ...existing, enabled });
  }

  /**
   * M6 addition — re-describe a target whose *meaning* changed while it stayed the
   * same object: a loose component becomes an attached one (and back again) as the
   * L1 graph gains or loses its attachment edge (`§19`: an attached component is
   * the `DetachPrompt` target; a loose one is a grab target).
   *
   * The world composition owns this sync because attachment is graph truth and the
   * interaction layer deliberately never reads the graph itself (§18). Geometry is
   * untouched: the schema is the same box, only kind/verb change.
   */
  setKind(id: string, kind: InteractableKind, verb: string): void {
    const existing = this.byId.get(id);
    if (!existing) return;
    this.byId.set(id, { ...existing, kind, verb });
  }

  reset(): void {
    this.currentFocus = null;
    this.pendingId = null;
    this.pendingSteps = 0;
  }

  /**
   * One fixed step. Returns a `FocusChanged` only when the focused target
   * actually changes (handled drive prompts/highlights on that edge).
   */
  update(camera: InteractionCamera): FocusChanged | null {
    const best = this.selectCandidate(camera);

    if (best === null) {
      this.pendingId = null;
      this.pendingSteps = 0;
      if (this.currentFocus !== null) {
        const previous = this.currentFocus;
        this.currentFocus = null;
        return { previous, current: null };
      }
      return null;
    }

    if (this.currentFocus !== null && this.currentFocus.id === best.id) {
      // Same target: refresh the cached distance/point, no event.
      this.currentFocus = best;
      this.pendingId = null;
      this.pendingSteps = 0;
      return null;
    }

    // Stability gate: acquiring needs `stableSteps`; switching away is stickier.
    const required = this.currentFocus === null ? this.tuning.stableSteps : this.tuning.switchSteps;
    if (this.pendingId === best.id) {
      this.pendingSteps += 1;
    } else {
      this.pendingId = best.id;
      this.pendingSteps = 1;
    }

    if (this.pendingSteps >= required) {
      const previous = this.currentFocus;
      this.currentFocus = best;
      this.pendingId = null;
      this.pendingSteps = 0;
      return { previous, current: best };
    }

    return null;
  }

  /** Highest-priority, nearest valid candidate for the current camera/context. */
  private selectCandidate(camera: InteractionCamera): FocusTarget | null {
    const origin = camera.eye;
    const direction = {
      x: camera.target.x - camera.eye.x,
      y: camera.target.y - camera.eye.y,
      z: camera.target.z - camera.eye.z
    };
    const length = Math.hypot(direction.x, direction.y, direction.z);
    if (!(length > 0) || !Number.isFinite(length)) return null;
    direction.x /= length;
    direction.y /= length;
    direction.z /= length;

    // The ray still only has to travel from the eye to the first target it meets;
    // the range limit is applied to the reach from the player afterwards.
    const maxRayDistance = this.tuning.range + cameraArmAllowance(camera);
    if (!Number.isFinite(maxRayDistance) || maxRayDistance <= 0) return null;
    const hits = this.physics.queryInteractionRay(origin, direction, maxRayDistance);

    let best: FocusTarget | null = null;
    let bestPriority = Number.POSITIVE_INFINITY;
    for (const hit of hits) {
      const item = this.byId.get(hit.id);
      if (!item || !item.enabled) continue;
      if (!this.isVisibleInContext(item)) continue;
      if (!Number.isFinite(hit.distance) || hit.distance < 0) continue;
      const reach = distanceTo(camera.anchor, hit.point);
      if (!Number.isFinite(reach) || reach > this.tuning.range) continue;
      // LOS is an eye-space test: the same ray, stopped just short of the target.
      if (this.isBlocked(origin, direction, hit.distance)) continue;
      if (this.physics.isBoxBlocked(item.min, item.max)) continue;

      const priority = PRIORITY[item.kind];
      const better =
        best === null || priority < bestPriority || (priority === bestPriority && reach < best.distance);
      if (better) {
        bestPriority = priority;
        best = {
          id: item.id,
          kind: item.kind,
          socketId: item.socketId ?? null,
          verb: item.verb,
          distance: reach,
          point: { x: hit.point.x, y: hit.point.y, z: hit.point.z }
        };
      }
    }

    if (best !== null) return best;

    // Steep-pitch assist for flat floor carryables (e.g. gear-a, plate-a): when looking sharply
    // down at a 14 cm-tall part, a razor-thin ray from shoulder offset can kiss the floor just
    // beside its edge. Fall back only when the strict ray hit nothing, preserving priority,
    // reach limit, context visibility, box-blocked checks, and static wall LOS.
    if (direction.y < STEEP_PITCH_DIR_Y) {
      let bestRayDist = FLOOR_ASSIST_RADIUS;
      for (const item of this.byId.values()) {
        if (!item.enabled || item.kind !== 'loose') continue;
        if (!this.isVisibleInContext(item)) continue;
        if (item.max.y - item.min.y > FLOOR_ASSIST_MAX_HEIGHT) continue;
        if (!rayDistanceToBox(origin, direction, item.min, item.max, maxRayDistance, this.rayNearScratch)) continue;
        const nearDist = this.rayNearScratch.distance;
        if (nearDist > bestRayDist) continue;
        const nearPoint = this.rayNearScratch.point;
        const reach = distanceTo(camera.anchor, nearPoint);
        if (!Number.isFinite(reach) || reach > this.tuning.range) continue;
        const toDx = nearPoint.x - origin.x;
        const toDy = nearPoint.y - origin.y;
        const toDz = nearPoint.z - origin.z;
        const toDist = Math.hypot(toDx, toDy, toDz);
        if (!Number.isFinite(toDist) || toDist <= LOS_EPSILON) continue;
        this.rayDirScratch.x = toDx / toDist;
        this.rayDirScratch.y = toDy / toDist;
        this.rayDirScratch.z = toDz / toDist;
        if (this.isBlocked(origin, this.rayDirScratch, toDist)) continue;
        if (this.physics.isBoxBlocked(item.min, item.max)) continue;
        if (nearDist < bestRayDist || best === null || reach < best.distance) {
          bestRayDist = nearDist;
          best = {
            id: item.id,
            kind: item.kind,
            socketId: item.socketId ?? null,
            verb: item.verb,
            distance: reach,
            point: { x: nearPoint.x, y: nearPoint.y, z: nearPoint.z }
          };
        }
      }
    }

    return best;
  }

  private mirrorVolumes(): void {
    const volumes: InteractableVolume[] = [];
    for (const item of this.byId.values()) {
      volumes.push({ id: item.id, min: item.min, max: item.max });
    }
    this.physics.setInteractableVolumes(volumes);
  }

  private isVisibleInContext(item: Interactable): boolean {
    const contexts = item.contexts ?? ALL_CONTEXTS;
    return contexts.includes(this.context);
  }

  private isBlocked(origin: Vec3, direction: Vec3, targetDistance: number): boolean {
    const blocker = this.physics.castRay(origin, direction, Math.max(0, targetDistance - LOS_EPSILON));
    return blocker !== null && blocker.distance < targetDistance - LOS_EPSILON;
  }
}
