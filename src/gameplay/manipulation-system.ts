/**
 * L2 — manipulation: the state machine for *what the player's hands are doing*
 * (ARCH §19, milestones M3/M4/M6 — grab / carry / rotate / release, snap
 * preview, detach).
 *
 * Scope discipline (ARCH §41): M3 proved the SM against one object, M4 added the
 * reachable `SnapPreview`, and M6 completes the union with `DetachPrompt` and
 * generalises the SM to **every carryable the level authors** — the state
 * machine itself is unchanged, only the pose/binding state became per-instance
 * (still exactly one held object, invariant 1). Poses, `preGrabPose` and
 * `lastValidPose` are owned per record by the SM (ARCH §12.1); L4 physics is
 * only ever *queried* — it never decides a pose. Committed poses are quantised
 * to canonical precision so cancel/restore is exact and replayable (EC-MAN-12).
 *
 * Detach (§19 table rows):
 *   Targeting    | primary | target attached component | DetachPrompt
 *   DetachPrompt | detach (free space resolvable)     | Exploration, `MachineGraph.detach`
 *   DetachPrompt | cancel / look away                 | Exploration
 *
 * The graph write goes through the snap seam (`SnapSession.detach`) — the same
 * single-owner write path the attach confirm uses, so the SM never touches the
 * graph directly (invariant 2). The detached part is placed by the same
 * nearest-valid-pose search a release uses (never embedded, invariant 4).
 */

import { vec3, vec3Set, type Vec3 } from '../core/vec3.ts';
import type { Stance } from '../core/stance.ts';
import { carryHoldDistance } from '../core/arm-ik.ts';
import { obbOverlapsObb, obbOverlapsXZ, rotatedHalfExtents, writeObbFootprintPoints } from '../core/geometry.ts';
import {
  MASS_RANK,
  type ComponentDefinition,
  type MassClass,
  type Pose
} from '../game-state/component-model.ts';
import type { SnapReason } from '../game-state/snap-rules.ts';
import type { OrientedBox, PhysicsPort, StaticCollider } from '../ports/physics-port.ts';
import type { SnapCandidateView, SnapSession } from './snap-system.ts';

/**
 * Focus kinds the SM distinguishes. Mirrors the interaction layer's `InteractableKind`.
 */
export type ManipulationFocusKind = 'socket' | 'attached' | 'loose' | 'scanner' | 'prop';

/**
 * The part of the interaction layer's `FocusTarget` (ARCH §18) this system needs,
 * declared structurally rather than imported. The SM consumes the *contract* —
 * `id`, `kind`, `distance` — not the interaction implementation, which also keeps
 * `gameplay/` free of same-layer imports (machine-checked by the boundary suite).
 * `InteractionSystem`'s `FocusTarget` is assignable to this shape by design.
 */
export interface ManipulationFocus {
  readonly id: string;
  readonly kind: ManipulationFocusKind;
  readonly distance: number;
}

/** The seven §19 states. `SnapPreview`/`DetachPrompt` are M4/M6-reachable. */
export type ManipulationState =
  | 'Exploration'
  | 'Targeting'
  | 'Grab'
  | 'Manipulation'
  | 'Rotation'
  | 'SnapPreview'
  | 'DetachPrompt';

/** Typed rejection reasons (§21.3 reason-code rule, reused by tests and HUD). */
export type ManipulationReason =
  | 'NoTarget'
  | 'NotGrabbable'
  | 'MassTooHeavy'
  | 'OutOfRange'
  | 'NoFreeSpace'
  | 'AxisNotAllowed'
  /** Not a refusal: the release succeeded after the nearest-valid-pose search. */
  | 'Relocated';

/**
 * One authored carryable: the L1 component definition plus where its instance
 * starts. Identity and capability come from `data/`, placement from `levels/`.
 */
export interface CarryableBinding {
  readonly instanceId: string;
  readonly definition: ComponentDefinition;
  readonly spawn: Pose;
}

/**
 * Narrow view of the interaction layer used to keep a *moving* target's geometry
 * in sync (M3 addition, ARCH §18). Geometry only: focus state and world state are
 * never touched through this seam.
 */
export interface InteractableGeometrySink {
  moveVolume(id: string, min: Vec3, max: Vec3): void;
}

/** The subset of `ActionState` the SM consumes (ARCH §15 action set). */
export interface ManipulationActions {
  readonly primary: boolean;
  readonly secondary: boolean;
  readonly cancel: boolean;
  /** −1 / +1 rotate intent (Q/E); 0 when idle. */
  readonly rotate: number;
}

export interface ManipulationTuning {
  /**
   * Metres in front of the torso anchor that a **hand** can span with the elbows bent — the base
   * of every hold distance. The object itself is held at `carryReach + its plan-view circumradius`,
   * so its near face sits in the hands whatever its size and whichever way it is turned
   * (`carryHoldDistance`).
   */
  readonly carryReach: number;
  /** Smallest hold distance any part is given, whatever its size. */
  readonly holdDistanceMin: number;
  /** Largest hold distance any part is given, whatever its size. */
  readonly holdDistanceMax: number;
  /** Height above the player's feet of the hold anchor (a two-handed carry sits at the chest). */
  readonly holdHeight: number;
  /** Height above the player's feet of the hold anchor when crouched. */
  readonly crouchHoldHeight?: number | undefined;
  /** Height above the player's feet of the hold anchor when prone. */
  readonly proneHoldHeight?: number | undefined;
  /** Exponential convergence rate (1/s) of the object toward the hold pose. */
  readonly holdBlend: number;
  /**
   * Maximum *focus* distance (camera-space, same reference as the interaction
   * ray) at which a highlighted target may actually be grabbed. Kept at or above
   * the interaction range so "highlighted but refuses to grab" cannot happen.
   */
  readonly grabRange: number;
  /** Distance from the player anchor beyond which the hold soft-detaches (EC-MAN-07). */
  readonly maxHoldRange: number;
  /** Search radius for the nearest valid pose on release (EC-MAN-01: ≤ 0.5 m). */
  readonly releaseSearchRadius: number;
  /** Radians per second for rotate input. */
  readonly rotateSpeed: number;
  /** Per-step linear speed clamp for the held object (EC-PHY-04). */
  readonly maxLinearSpeed: number;
  /** Heaviest mass class the player can lift (guard `massWithinCapability`). */
  readonly maxMassClass: MassClass;
  /** How strongly a snap preview pulls the hold pose (M4); 0 disables the assist. */
  readonly assistEnabled: boolean;
  /** Config flag for the `hold range exceeded` row: drop vs keep holding. */
  readonly softDetach: boolean;
  /** v5.6.0: rotate-rate multiplier per mass class (heavy parts turn slower). */
  readonly massRotateScale?: Readonly<Record<MassClass, number>> | undefined;
  /** v5.6.0: hold-follow responsiveness multiplier per mass class (heavy parts lag more). */
  readonly massHoldBlendScale?: Readonly<Record<MassClass, number>> | undefined;
  /**
   * Radius of the nearest-valid-pose search when a component is detached from a
   * socket (§19 `DetachPrompt` → "free space resolvable"). Wider than the
   * release search: the part has to clear the machinery it was mounted in.
   */
  readonly detachSearchRadius: number;
}

export const DEFAULT_MANIPULATION_TUNING: ManipulationTuning = {
  // Carry-distance pass (19/10/2026). The fixed 1.35 m hold was rejected on 18/10 after `dock`
  // went red, with the note that the distance needed "a pass that reads the docking geometry
  // (part size, socket clearance) rather than the rig". That pass is now done, and it found the
  // 18/10 verdict was a harness artefact: `dockInto` only ever stands 1.2–2.3 m from a socket, so
  // a shorter hold never got the part inside the socket's volume. Measured against the shipped
  // geometry instead (real capsule, real colliders, `tests/logic/carry-reach.test.ts`):
  //   - the nearest standable stance to any socket is 0.93 m (P1/P2's mesh mounts, between the
  //     shafts); every other socket allows 0.35–0.73 m;
  //   - the snap predicate is a 1.3 m centre radius plus a padded-box overlap with the 0.8 m
  //     trigger volume, so standing 0.93 m out still leaves the part inside the volume.
  // So the hold is now derived from the part: its near face sits at `carryReach`, the reach the
  // imported body's 0.464 m arm has left once the elbows bend for a two-handed grip. The old
  // 1.35 m survives only as the ceiling, so nothing is ever carried further out than before.
  carryReach: 0.42,
  holdDistanceMin: 0.55,
  holdDistanceMax: 1.35,
  // Chest height on the 1.80 m body (shoulders 1.42 m): a two-handed carry sits level with the
  // hands, not at the waist. The shipped sockets sit at 0.8–1.2 m and their volumes are ±0.4 m,
  // so this height still engages every one of them (the vertical offset is at most 0.40 m).
  holdHeight: 1.2,
  crouchHoldHeight: 0.85,
  proneHoldHeight: 0.42,
  // Tighter carry responsiveness: reduces sprint lag (~0.33 m -> ~0.28 m at carry-run speed)
  // while staying smoothly exponential with zero snap.
  holdBlend: 42,
  grabRange: 3.2,
  maxHoldRange: 2.6,
  releaseSearchRadius: 0.5,
  // A quarter turn in ~0.46 s of held rotate input (was 0.71 s at 2.2). Turning a part
  // to face a socket is a frequent, repeated action, and the old rate made it a wait.
  rotateSpeed: 3.4,
  // Above the 6.3 m/s carrying run so the part can actually keep station; the per-step
  // clamp is what stops a snap-assist or a teleported player from yanking it.
  maxLinearSpeed: 9,
  maxMassClass: 'standard',
  assistEnabled: true,
  softDetach: true,
  detachSearchRadius: 1.2,
  // v5.6.0 mass/inertia feel: standard parts keep the existing tuning exactly; light parts
  // respond a little faster, heavy parts turn and follow noticeably slower.
  massRotateScale: { light: 1.2, standard: 1, heavy: 0.72 },
  massHoldBlendScale: { light: 1.08, standard: 1, heavy: 0.78 }
};

export interface ManipulationStepInput {
  readonly focus: ManipulationFocus | null;
  readonly actions: ManipulationActions;
  /** Optional player stance so carried parts lower cleanly when crouched or prone. */
  readonly stance?: Stance | undefined;
  readonly player: {
    readonly position: Vec3;
    readonly facingYaw: number;
    readonly cameraYaw: number;
  };
}

export type ManipulationEventType =
  | 'FocusAcquired'
  | 'FocusLost'
  | 'GrabArmed'
  | 'GrabRefused'
  | 'Grabbed'
  | 'RotationStarted'
  | 'RotationConfirmed'
  | 'RotationRolledBack'
  | 'RotationRefused'
  | 'Released'
  | 'ReleaseRefused'
  | 'Cancelled'
  | 'SoftDetached'
  | 'SnapCandidateChanged'
  | 'SnapCandidateCleared'
  | 'Attached'
  | 'AttachRefused'
  /** Detach path (ARCH §19 `DetachPrompt`), M6. */
  | 'DetachPrompted'
  | 'Detached'
  | 'DetachRefused'
  | 'DetachCancelled';

/** One per-step edge. Drained by the consumer (never accumulated silently). */
export interface ManipulationEvent {
  readonly type: ManipulationEventType;
  readonly id: string | null;
  /** Own rejection reasons, or the snap layer's when an attach is refused. */
  readonly reason?: ManipulationReason | SnapReason | undefined;
}

export interface ManipulationStepResult {
  readonly state: ManipulationState;
  readonly previousState: ManipulationState;
  readonly heldId: string | null;
  readonly pose: Pose;
  /** True when this step refused to move/rotate/place the object. */
  readonly blocked: boolean;
  /**
   * Per-step edges. The backing array is reused between steps (no per-step
   * allocation), so read it before the next `step()` call.
   */
  readonly events: ReadonlyArray<ManipulationEvent>;
}

/** Read-only view for presentation (mapped to `RenderPort.setCarryables`). */
export interface CarryableSnapshot extends Pose {
  readonly id: string;
  readonly halfExtents: Vec3;
  readonly held: boolean;
  readonly blocked: boolean;
}

/** Canonical pose precision (metres): makes cancel/restore exact and replayable. */
const CANONICAL_PRECISION = 1e-4;
const DEFAULT_CROUCH_HOLD_HEIGHT = 0.85;
const DEFAULT_PRONE_HOLD_HEIGHT = 0.42;
/** Skin kept between the swept object and geometry. */
const SKIN = 0.004;
/**
 * Smallest box-check chunk used while advancing a held part (metres). The swept probe
 * is the sphere inscribed in the part's box, so it cannot guard a flat part's corners;
 * advancing in chunks no larger than half the part's own thickness means the box check
 * runs often enough that nothing can pass a wall between two checks.
 */
const HOLD_CHUNK_MIN = 0.02;
/** Steps of the release search (0.1 m increments up to the 0.5 m cap). */
const RELEASE_SEARCH_STEPS = 5;
/** Fixed steps the snap assist stays suppressed after a detach (feel, not logic). */
const DETACH_ASSIST_GRACE_STEPS = 15;

/** Released parts fall (PLAN T1.3): gravity and terminal speed match the player's. */
const FALL_GRAVITY = 14;
const FALL_MAX_SPEED = 12;
/** v5.6.0: one bounded settle bounce on hard drops (impact speed above the threshold). */
const FALL_BOUNCE_MIN_SPEED = 1.6;
const FALL_BOUNCE_RESTITUTION = 0.18;
const FALL_MAX_BOUNCES = 1;
/** How far below a part the support probe looks (the room is far shallower). */
const SUPPORT_PROBE_DISTANCE = 50;
/** Inset of each support probe point from the part's own bottom edge (metres). */
const SUPPORT_PROBE_INSET = 0.02;

/** Screen-space order of the release search: deterministic, never data-dependent. */
const SEARCH_DIRECTIONS: ReadonlyArray<readonly [number, number]> = [
  [0, 0],
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
  [0.7071, 0.7071],
  [0.7071, -0.7071],
  [-0.7071, 0.7071],
  [-0.7071, -0.7071]
];

/** Wrap an angle difference into [-π, π]. */
function wrapToPi(angle: number): number {
  const twoPi = Math.PI * 2;
  let wrapped = angle % twoPi;
  if (wrapped > Math.PI) wrapped -= twoPi;
  if (wrapped < -Math.PI) wrapped += twoPi;
  return wrapped;
}

export function quantiseCanonical(value: number): number {
  return Math.round(value / CANONICAL_PRECISION) * CANONICAL_PRECISION;
}

/**
 * Per-instance SM state. The machine's rules are shared; only this data is
 * per carryable (ARCH §12.1: the SM owns the carried object's pose bookkeeping).
 */
interface CarryableRecord {
  readonly binding: CarryableBinding;
  /** Live pose — the SM's truth for this object, held or resting. */
  readonly pose: Pose;
  preGrabPose: Pose;
  lastValidPose: Pose;
  rotationEntryYaw: number;
  /** This object's last step refused a move/rotate/place (feedback tint). */
  blocked: boolean;
  /** True while the part is falling to its rest pose (never while held). */
  falling: boolean;
  /** Current fall speed, m/s (0 when resting; negative while rising from a settle bounce). */
  fallSpeed: number;
  /** v5.6.0: bounce count for the current fall (bounded by FALL_MAX_BOUNCES). */
  fallBounces: number;
  /**
   * This part's support may have moved (something it stands on was carried off,
   * rotated or detached) and its rest has to be re-checked before the next step.
   * Dirty-driven so a room full of resting parts costs nothing while nothing moves.
   */
  supportDirty: boolean;
  /** Published-mirror bookkeeping (no per-step allocation). */
  publishedCenter: Vec3 | null;
  publishedYaw: number;
}

export class ManipulationSystem {
  private readonly physics: PhysicsPort;
  private readonly geometry: InteractableGeometrySink | null;
  private readonly snap: SnapSession | null;
  private readonly tuning: ManipulationTuning;

  /** Per-carryable records, keyed by instance id; `order` keeps primary first. */
  private readonly records = new Map<string, CarryableRecord>();
  private readonly order: string[] = [];

  private stateValue: ManipulationState = 'Exploration';
  private focusId: string | null = null;
  private heldObjectId: string | null = null;
  /** Previous camera yaw used to decouple angular orbit follow from linear speed cap. */
  private lastHoldCameraYaw: number | null = null;
  private lastHoldOrbitId: string | null = null;
  /** Latest candidate published by the snap layer (ARCH §19 SM data). */
  private snapCandidate: SnapCandidateView | null = null;
  /** Fixed steps of snap-assist suppression after a detach (pull the part out). */
  private detachGrace = 0;

  private blocked = false;
  private rotateSpeedScale = 1;
  private readonly events: ManipulationEvent[] = [];

  // Scratch (no per-step allocation).
  private readonly scratchHalfExtents = vec3();
  private readonly scratchOtherHalf = vec3();
  private readonly scratchBox = { min: vec3(), max: vec3() };
  private readonly scratchCandidate = { center: vec3(), yaw: 0 };
  private readonly scratchOrigin = vec3();
  private readonly scratchDown = vec3(0, -1, 0);
  private readonly scratchDirection = vec3();
  /** The box a record is vacating, captured before a move overwrites its mirror. */
  private readonly scratchVacated = { min: vec3(), max: vec3() };
  /** Five bottom-face probe points for the yawed footprint: four corners + centre. */
  private readonly scratchSupportPoints: ReadonlyArray<Vec3> = [vec3(), vec3(), vec3(), vec3(), vec3()];
  /** Reused collider publishing buffers (zero per-move array/object churn). */
  private readonly colliderBoxBuffer: OrientedBox[] = [];
  private readonly colliderBoxPool: Array<{ center: Vec3; halfExtents: Vec3; yaw: number }> = [];
  private readonly colliderAabbBuffer: StaticCollider[] = [];
  private readonly colliderAabbPool: Array<{ min: Vec3; max: Vec3 }> = [];

  constructor(
    physics: PhysicsPort,
    binding: CarryableBinding | ReadonlyArray<CarryableBinding>,
    geometry: InteractableGeometrySink | null = null,
    snap: SnapSession | null = null,
    tuning: Partial<ManipulationTuning> = {}
  ) {
    this.physics = physics;
    this.geometry = geometry;
    this.snap = snap;
    this.tuning = { ...DEFAULT_MANIPULATION_TUNING, ...tuning };
    for (const entry of Array.isArray(binding) ? binding : [binding]) {
      this.upsertRecord(entry);
    }
    this.publishAll(true);
  }

  /** Create/replace the record for a binding, resetting it to its spawn pose. */
  private upsertRecord(binding: CarryableBinding): CarryableRecord {
    const existing = this.records.get(binding.instanceId);
    if (existing) {
      this.records.delete(binding.instanceId);
      const index = this.order.indexOf(binding.instanceId);
      if (index >= 0) this.order.splice(index, 1);
    }
    const pose = {
      center: {
        x: binding.spawn.center.x,
        y: binding.spawn.center.y,
        z: binding.spawn.center.z
      },
      yaw: binding.spawn.yaw
    };
    const record: CarryableRecord = {
      binding,
      pose,
      preGrabPose: this.clonePose(pose),
      lastValidPose: this.clonePose(pose),
      rotationEntryYaw: pose.yaw,
      blocked: false,
      falling: false,
      fallSpeed: 0,
      fallBounces: 0,
      supportDirty: true,
      publishedCenter: null,
      publishedYaw: pose.yaw
    };
    this.records.set(binding.instanceId, record);
    this.order.push(binding.instanceId);
    return record;
  }

  /** Register an additional authored carryable (level load). */
  addBinding(binding: CarryableBinding): void {
    this.upsertRecord(binding);
    this.publishAll(true);
  }

  /** §28 upgrade hook: scale carried part rotation speed (clamped [1, 2]). */
  setRotateSpeedScale(scale: number): void {
    this.rotateSpeedScale = Number.isFinite(scale) ? Math.min(Math.max(scale, 1), 2) : 1;
  }

  get state(): ManipulationState {
    return this.stateValue;
  }

  get isHolding(): boolean {
    return this.heldObjectId !== null;
  }

  get heldId(): string | null {
    return this.heldObjectId;
  }

  get focusedId(): string | null {
    return this.focusId;
  }

  /** True when the previous step refused to move/rotate/place the object. */
  get isBlocked(): boolean {
    return this.blocked;
  }

  /** Every authored carryable, in construction order (primary first). */
  get carryableIds(): ReadonlyArray<string> {
    return this.order;
  }

  /** The record the pose getters describe: the held object, else the primary. */
  private get activeRecord(): CarryableRecord | null {
    if (this.heldObjectId !== null) return this.records.get(this.heldObjectId) ?? null;
    const primary = this.order[0];
    return primary !== undefined ? this.records.get(primary) ?? null : null;
  }

  private recordOf(id: string | null): CarryableRecord | null {
    return id !== null ? this.records.get(id) ?? null : null;
  }

  get currentPose(): Pose {
    return this.clonePose(this.activeRecord?.pose ?? { center: vec3(), yaw: 0 });
  }

  get canonicalLastValidPose(): Pose {
    return this.clonePose(this.activeRecord?.lastValidPose ?? { center: vec3(), yaw: 0 });
  }

  get preGrab(): Pose {
    return this.clonePose(this.activeRecord?.preGrabPose ?? { center: vec3(), yaw: 0 });
  }

  /** The L1 definition this system was first authored with (back-compat view). */
  get componentDefinition(): ComponentDefinition | null {
    const primary = this.order[0];
    return primary !== undefined ? this.records.get(primary)?.binding.definition ?? null : null;
  }

  /** Primary (first-authored) instance id (level/back-compat consumers). */
  get instanceId(): string {
    return this.order[0] ?? '';
  }

  /** True while a socket preview is active (ARCH §19 `SnapPreview`). */
  get previewSocketId(): string | null {
    return this.stateValue === 'SnapPreview' ? this.snapCandidate?.socketId ?? null : null;
  }

  /** Read-only presentation state for the primary record (back-compat). */
  snapshot(): CarryableSnapshot | null {
    const primary = this.order[0];
    return primary !== undefined ? this.snapshotOf(this.records.get(primary)!) : null;
  }

  /** Read-only presentation state for every authored carryable. */
  snapshots(): ReadonlyArray<CarryableSnapshot> {
    return this.order.map((id) => this.snapshotOf(this.records.get(id)!));
  }

  /** O(1) read-only live pose lookup for one authored carryable, or null if unknown. */
  poseOf(instanceId: string): Pose | null {
    const record = this.records.get(instanceId);
    return record ? this.clonePose(record.pose) : null;
  }

  /**
   * Read-only view of one record's last committed pose — the save layer's
   * EC-SAVE-02 hook: a held object is persisted at its `lastValidPose`, never
   * "in hand". `null` when the id is not an authored carryable.
   */
  lastValidPoseOf(instanceId: string): Pose | null {
    const record = this.records.get(instanceId);
    return record ? this.clonePose(record.lastValidPose) : null;
  }

  /**
   * Load path (ARCH §31.5, M9): adopt a component's persisted pose with **no** SM
   * transition. The composition calls this once, at boot, after the save layer has
   * rebuilt the graph, and hands over only the parts the graph does not place — an
   * attached component's pose *is* its socket's (§21.3), so restoring one here would
   * be a second, competing source for a transform that already has an owner.
   *
   * The pose is quantised to canonical precision like any other committed pose, so a
   * save/reload round trip is exact and replayable (EC-MAN-12). Returns false when the
   * id is not an authored carryable, or while something is held: nothing may move a
   * part that is in the player's hands.
   */
  restorePose(instanceId: string, pose: Pose): boolean {
    const record = this.records.get(instanceId);
    if (!record || this.isHolding) return false;
    if (
      !Number.isFinite(pose.center.x) ||
      !Number.isFinite(pose.center.y) ||
      !Number.isFinite(pose.center.z) ||
      !Number.isFinite(pose.yaw)
    ) {
      return false;
    }
    this.restore(record, pose);
    record.lastValidPose = this.quantisePose(record.pose);
    record.preGrabPose = this.clonePose(record.pose);
    record.rotationEntryYaw = record.pose.yaw;
    this.publishRecord(record, true);
    this.startFall(record);
    return true;
  }

  private snapshotOf(record: CarryableRecord): CarryableSnapshot {
    return {
      id: record.binding.instanceId,
      center: { x: record.pose.center.x, y: record.pose.center.y, z: record.pose.center.z },
      yaw: record.pose.yaw,
      halfExtents: {
        x: record.binding.definition.halfExtents.x,
        y: record.binding.definition.halfExtents.y,
        z: record.binding.definition.halfExtents.z
      },
      held: this.heldObjectId === record.binding.instanceId,
      blocked: record.blocked
    };
  }

  /**
   * One fixed step. Order inside the step: cancel/drop edges → rotation →
   * hold-pose follow → hold-range check. Returns the SM state and any edges.
   */
  step(dt: number, input: ManipulationStepInput): ManipulationStepResult {
    const stepDt = Number.isFinite(dt) && dt > 0 && dt <= 0.25 ? dt : 1 / 30;
    const previousState = this.stateValue;
    this.events.length = 0;
    this.blocked = false;
    if (this.detachGrace > 0) this.detachGrace -= 1;
    // Settle first: a part whose support went away this step starts falling before
    // the fall integrator runs, so it never spends a frame resting on nothing.
    this.stepSettle();
    this.stepFalling(stepDt);

    if (this.stateValue === 'Exploration') {
      this.focusId = input.focus?.id ?? null;
      if (input.focus !== null) {
        this.stateValue = 'Targeting';
        this.emit('FocusAcquired', input.focus.id);
      }
    } else if (this.stateValue === 'Targeting') {
      if (input.focus === null || input.focus.id !== this.focusId) {
        const lost = this.focusId;
        this.focusId = null;
        this.stateValue = 'Exploration';
        this.emit('FocusLost', lost);
      } else if (input.actions.primary) {
        this.tryGrab(input.focus);
      }
    } else if (this.stateValue === 'Grab') {
      // `hold confirmed (≥1 step)` / `release before confirm` (ARCH §19 table):
      // the armed grab becomes a hold one step later unless it is dropped first.
      if (input.actions.secondary || input.actions.cancel) {
        const record = this.recordOf(this.heldObjectId);
        this.heldObjectId = null;
        this.transition('Exploration');
        if (record) {
          this.restore(record, record.preGrabPose);
          this.publishRecord(record, true);
          this.startFall(record);
        }
        this.emit('Cancelled', this.focusId ?? null);
      } else {
        this.transition('Manipulation');
        this.emit('Grabbed', this.heldObjectId);
      }
    } else if (this.stateValue === 'DetachPrompt') {
      // §19 rows: `detach` (free space resolvable) → Exploration with the graph
      // edge removed; `cancel / look away` → Exploration, graph untouched.
      const focusGone = input.focus === null || input.focus.id !== this.focusId;
      if (input.actions.cancel || focusGone) {
        const id = this.focusId;
        this.focusId = null;
        this.transition('Exploration');
        this.emit('DetachCancelled', id);
      } else if (input.actions.secondary || input.actions.primary) {
        // The same key that opened the prompt confirms it (E), and the drop key still works (R).
        this.tryDetach();
      }
    } else if (this.isHolding) {
      const held = this.recordOf(this.heldObjectId);
      if (held) this.stepHolding(held, stepDt, input);
    } else {
      // Defensive: no holding state may exist without a held object (invariant 1).
      this.transition('Exploration');
    }

    return {
      state: this.stateValue,
      previousState,
      heldId: this.heldObjectId,
      pose: this.clonePose(this.activeRecord?.pose ?? { center: vec3(), yaw: 0 }),
      blocked: this.blocked,
      events: this.events
    };
  }

  /**
   * Blur / visibility loss / context loss (EC-BRN-05): never resume holding.
   *
   * This transition happens *outside* a step (the caller is the platform edge), so
   * it emits no step edge — `events` belongs to the step that returns them, and
   * the caller already knows it suspended. The next step reports state
   * `Exploration` with no held object.
   */
  suspend(): void {
    if (!this.isHolding) {
      this.stateValue = 'Exploration';
      this.focusId = null;
      return;
    }
    const record = this.recordOf(this.heldObjectId);
    if (record) {
      this.restore(record, record.lastValidPose);
      this.publishRecord(record, true);
    }
    this.heldObjectId = null;
    this.focusId = null;
    this.transition('Exploration');
  }

  private stepHolding(record: CarryableRecord, dt: number, input: ManipulationStepInput): void {
    // Drop — table rows `Manipulation | release` / `Rotation | …`, bound to the
    // secondary key (ARCH §15 "Cancel / drop"; RMB capture is input-map work).
    if (input.actions.secondary) {
      if (this.stateValue === 'SnapPreview') {
        // The §19 table gives SnapPreview no release row, so the drop binding maps
        // to its cancel row: back to Manipulation with the LMG untouched. A slip of
        // the hand can therefore never dock a component.
        this.exitPreview();
        return;
      }
      this.release(record);
      return;
    }

    // Cancel (Esc): Rotation rolls the yaw back; SnapPreview leaves the preview;
    // Grab/Manipulation restores the pre-grab pose exactly (invariant 3).
    if (input.actions.cancel) {
      if (this.stateValue === 'Rotation') {
        record.pose.yaw = record.rotationEntryYaw;
        this.transition('Manipulation');
        this.emit('RotationRolledBack', record.binding.instanceId);
        this.publishRecord(record, true);
      } else if (this.stateValue === 'SnapPreview') {
        this.exitPreview();
      } else {
        this.restore(record, record.preGrabPose);
        this.heldObjectId = null;
        this.transition('Exploration');
        this.publishRecord(record, true);
        this.startFall(record);
        this.emit('Cancelled', record.binding.instanceId);
      }
      return;
    }

    // Snap layer (M4): the candidate was computed by `SnapSystem` from the pose this
    // step produced (§14 order: manipulation 5 -> snap 6), so the SM acts on it one
    // step later — deterministic, and invisible at 30 Hz.
    this.syncSnapPreview(record);

    if (this.stateValue === 'SnapPreview') {
      if (input.actions.primary) {
        this.confirmAttach(record);
        return;
      }
      // Rotating while docked is allowed and harmless: the preview re-evaluates
      // every step and the committed pose is the socket's (EC-SNAP-03).
      if (input.actions.rotate !== 0) this.applyRotation(record, dt, input.actions.rotate);
      this.followHold(record, dt, input);
      return;
    }

    if (this.stateValue === 'Rotation' && input.actions.primary) {
      this.transition('Manipulation');
      this.emit('RotationConfirmed', record.binding.instanceId);
    }

    if (input.actions.rotate !== 0 || this.stateValue === 'Rotation') {
      this.applyRotation(record, dt, input.actions.rotate);
    }

    this.followHold(record, dt, input);

    // `Manipulation | hold range exceeded | config: softDetach` (EC-MAN-07).
    if (
      this.tuning.softDetach &&
      this.holdRangeExceeded(record, input.player.position, input.stance)
    ) {
      // Drop it where it is (a carried pose never embeds in walls), nudged clear of other
      // parts if needed — never teleported back to where it was picked up.
      let dropPose: Pose | null = this.quantisePose(record.pose);
      if (this.poseBlocked(record, dropPose)) {
        dropPose = this.findNearestValidPose(record, this.tuning.releaseSearchRadius);
      }
      this.restore(record, dropPose ?? record.lastValidPose);
      record.lastValidPose = this.quantisePose(record.pose);
      this.heldObjectId = null;
      this.transition('Exploration');
      this.publishRecord(record, true);
      this.startFall(record);
      this.emit('SoftDetached', record.binding.instanceId);
    }
  }

  /**
   * Mirror the snap layer's published candidate into the SM's own state (ARCH §19
   * lists `snapCandidate` as SM data). Entering `SnapPreview` and leaving it are the
   * only transitions here; the candidate itself is never recomputed by the SM.
   */
  private syncSnapPreview(record: CarryableRecord): void {
    const candidate = this.detachGrace > 0 ? null : this.snap?.candidate ?? null;

    if (this.stateValue === 'Manipulation' || this.stateValue === 'Rotation') {
      if (candidate === null || candidate.componentId !== record.binding.instanceId) return;
      // A candidate while rotating confirms the rotation: the socket pose is canonical
      // anyway (§21.3), so making the player click "confirm rotation" first was a trap.
      if (this.stateValue === 'Rotation') this.emit('RotationConfirmed', record.binding.instanceId);
      this.snapCandidate = candidate;
      this.transition('SnapPreview');
      this.emit('SnapCandidateChanged', record.binding.instanceId);
      return;
    }

    if (this.stateValue !== 'SnapPreview') return;
    if (candidate === null || candidate.socketId !== this.snapCandidate?.socketId) {
      // `SnapPreview | socket left volume / invalidated -> Manipulation`, and no LMG
      // change either way (ARCH §19 table).
      this.snapCandidate = null;
      this.transition('Manipulation');
      this.emit('SnapCandidateCleared', record.binding.instanceId);
      return;
    }
    this.snapCandidate = candidate; // refresh distance/proximity/assist weight
  }

  /** Leave a preview without touching the graph (cancel / drop rows of §19). */
  private exitPreview(): void {
    if (this.stateValue !== 'SnapPreview') return;
    const held = this.recordOf(this.heldObjectId);
    this.snapCandidate = null;
    this.transition('Manipulation');
    this.emit('SnapCandidateCleared', held?.binding.instanceId ?? null);
  }

  /**
   * `SnapPreview | confirm | still valid at the confirm step -> Exploration` with
   * `MachineGraph.attach` (ARCH §19). The re-validation runs inside `SnapSystem
   * .commit` in this same sim step, so a socket that turned invalid between preview
   * and confirm aborts with the graph untouched and the component still in hand
   * (EC-SNAP-04).
   */
  private confirmAttach(record: CarryableRecord): void {
    const candidate = this.snapCandidate;
    if (candidate === null || this.snap === null) {
      this.exitPreview();
      return;
    }

    const result = this.snap.commit(candidate.componentId, candidate.socketId, record.pose);
    if (!result.ok) {
      this.snapCandidate = null;
      this.transition('Manipulation');
      this.publishRecord(record, true);
      this.emit('AttachRefused', record.binding.instanceId, result.reason);
      return;
    }

    // The socket pose becomes canonical for this component (ARCH §21.3): the SM
    // adopts it exactly — absorbing the player's partial rotation — commits it as
    // `lastValidPose`, and stops tracking the component, which is no longer held.
    this.adoptPose(record, candidate.targetPose);
    record.lastValidPose = this.quantisePose(record.pose);
    this.heldObjectId = null;
    this.snapCandidate = null;
    this.transition('Exploration');
    this.publishRecord(record, true);
    this.emit('Attached', record.binding.instanceId);
  }

  /**
   * `DetachPrompt | detach | free space resolvable -> Exploration` with
   * `MachineGraph.detach` (ARCH §19, M6). The free-space search runs *before*
   * the graph write: if no valid pose exists the refusal leaves the part
   * attached and the prompt open (EC-MAN-01 — nothing is ever embedded, and a
   * refused detach cannot strand a required part outside the machine).
   */
  private tryDetach(): void {
    const id = this.focusId;
    const record = this.recordOf(id);
    if (id === null || record === null || this.snap?.detach === undefined) {
      this.emit('DetachRefused', id);
      this.exitDetachPrompt();
      return;
    }

    const freePose = this.findNearestValidPose(record, this.tuning.detachSearchRadius);
    if (freePose === null) {
      this.blocked = true;
      record.blocked = true;
      this.emit('DetachRefused', id);
      return; // stay in DetachPrompt: the part is still mounted
    }

    if (!this.snap.detach(id)) {
      this.emit('DetachRefused', id);
      this.exitDetachPrompt();
      return;
    }

    this.adoptPose(record, freePose);
    record.lastValidPose = this.quantisePose(record.pose);
    this.heldObjectId = null;
    this.detachGrace = DETACH_ASSIST_GRACE_STEPS;
    this.focusId = null;
    this.transition('Exploration');
    this.publishRecord(record, true);
    this.startFall(record);
    this.emit('Detached', id);
  }

  private exitDetachPrompt(): void {
    this.focusId = null;
    this.transition('Exploration');
  }

  private tryGrab(target: ManipulationFocus): void {
    if (target.kind === 'attached') {
      // §19: `Targeting | primary | target attached component -> DetachPrompt`
      // (show detach affordance). The graph is only written once the prompt's
      // detach trigger fires with free space resolvable.
      if (this.stateValue === 'Targeting' && this.records.has(target.id)) {
        this.focusId = target.id;
        this.transition('DetachPrompt');
        this.emit('DetachPrompted', target.id);
      }
      return;
    }

    const record = this.records.get(target.id) ?? null;
    if (record === null || target.kind !== 'loose' || !record.binding.definition.grabbable) {
      this.reject('NotGrabbable');
      return;
    }
    if (target.distance > this.tuning.grabRange) {
      this.reject('OutOfRange');
      return;
    }
    if (
      MASS_RANK[record.binding.definition.massClass] > MASS_RANK[this.tuning.maxMassClass]
    ) {
      this.reject('MassTooHeavy');
      return;
    }

    // Catching a falling part is allowed; it stops falling in the player's hands.
    record.falling = false;
    record.fallSpeed = 0;
    record.fallBounces = 0;
    record.preGrabPose = this.clonePose(record.pose);
    record.lastValidPose = this.quantisePose(record.pose);
    this.heldObjectId = record.binding.instanceId;
    this.lastHoldCameraYaw = null;
    this.lastHoldOrbitId = null;
    this.transition('Grab');
    this.publishRecord(record, true);
    this.emit('GrabArmed', record.binding.instanceId);
  }

  /**
   * `Manipulation | release | pose valid` → Exploration (lastValidPose updated).
   * An invalid pose is first recovered by the nearest-valid-pose search
   * (EC-MAN-01, ≤ `releaseSearchRadius`); only if that fails does the release get
   * refused and the hold retained (EC-MAN-11) — never an embedded object.
   */
  private release(record: CarryableRecord): void {
    if (!this.poseBlocked(record, record.pose)) {
      this.commitRelease(record);
      return;
    }
    const relocated = this.findNearestValidPose(record, this.tuning.releaseSearchRadius);
    if (relocated === null) {
      this.blocked = true;
      record.blocked = true;
      this.emit('ReleaseRefused', record.binding.instanceId, 'NoFreeSpace');
      return;
    }
    this.restore(record, relocated);
    this.commitRelease(record, 'Relocated');
  }

  private commitRelease(record: CarryableRecord, reason?: ManipulationReason): void {
    record.lastValidPose = this.quantisePose(record.pose);
    this.heldObjectId = null;
    this.transition('Exploration');
    this.publishRecord(record, true);
    this.startFall(record);
    this.emit('Released', record.binding.instanceId, reason);
  }

  /** Deterministic nearest-valid-pose search around `record.pose` (EC-MAN-01). */
  private findNearestValidPose(record: CarryableRecord, radius: number): Pose | null {
    const step = radius / RELEASE_SEARCH_STEPS;
    for (let ring = 1; ring <= RELEASE_SEARCH_STEPS; ring += 1) {
      const ringRadius = ring * step;
      // Lift first: the common case is an object sunk into a floor or a step face.
      this.scratchCandidate.center.x = record.pose.center.x;
      this.scratchCandidate.center.y = record.pose.center.y + ringRadius;
      this.scratchCandidate.center.z = record.pose.center.z;
      if (!this.poseBlocked(record, this.scratchCandidate)) {
        return this.clonePose(this.scratchCandidate);
      }
      for (const [dx, dz] of SEARCH_DIRECTIONS) {
        this.scratchCandidate.center.x = record.pose.center.x + dx * ringRadius;
        this.scratchCandidate.center.y = record.pose.center.y;
        this.scratchCandidate.center.z = record.pose.center.z + dz * ringRadius;
        if (!this.poseBlocked(record, this.scratchCandidate)) {
          return this.clonePose(this.scratchCandidate);
        }
      }
    }
    return null;
  }

  private holdHeightFor(stance: Stance | undefined, halfHeight?: number): number {
    const crouchH = this.tuning.crouchHoldHeight ?? DEFAULT_CROUCH_HOLD_HEIGHT;
    const proneH = this.tuning.proneHoldHeight ?? DEFAULT_PRONE_HOLD_HEIGHT;
    let height = this.tuning.holdHeight;
    if (stance === 'prone') height = Math.min(height, proneH);
    else if (stance === 'crouch') height = Math.min(height, crouchH);
    if ((stance === 'crouch' || stance === 'prone') && halfHeight !== undefined) {
      height = Math.max(height, halfHeight + 0.04);
    }
    return height;
  }

  private holdRangeExceeded(
    record: CarryableRecord,
    playerPosition: Vec3,
    stance?: Stance
  ): boolean {
    const holdY = this.holdHeightFor(stance, record.binding.definition.halfExtents.y);
    const dx = record.pose.center.x - playerPosition.x;
    const dy = record.pose.center.y - (playerPosition.y + holdY);
    const dz = record.pose.center.z - playerPosition.z;
    return Math.hypot(dx, dy, dz) > this.tuning.maxHoldRange;
  }

  /**
   * Highest support surface under the part's footprint (static geometry via rays, other
   * parts via their oriented footprints), or null when nothing is below — then the part
   * stays put, which is also what every scripted-physics test expects.
   *
   * Probe points follow the part's actual yaw (17/12/2026): the old rotated-AABB corners
   * sampled empty air beside a diagonal part, so it could settle on a support only one
   * corner of its inflated box touched.
   */
  private supportTopBelow(record: CarryableRecord, pose: Pose): number | null {
    const half = record.binding.definition.halfExtents;
    const bottom = pose.center.y - half.y;
    writeObbFootprintPoints(pose.center, half, pose.yaw, SUPPORT_PROBE_INSET, this.scratchSupportPoints);
    let best: number | null = null;
    for (const point of this.scratchSupportPoints) {
      this.scratchOrigin.x = point.x;
      this.scratchOrigin.y = bottom + 0.001;
      this.scratchOrigin.z = point.z;
      const hit = this.physics.castRay(this.scratchOrigin, this.scratchDown, SUPPORT_PROBE_DISTANCE);
      if (hit !== null && hit.point.y <= bottom + 0.002 && (best === null || hit.point.y > best)) {
        best = hit.point.y;
      }
    }
    for (const id of this.order) {
      if (id === record.binding.instanceId || id === this.heldObjectId) continue;
      const other = this.records.get(id);
      if (!other) continue;
      if (!obbOverlapsXZ(pose.center, half, pose.yaw, other.pose.center, other.binding.definition.halfExtents, other.pose.yaw)) {
        continue;
      }
      const top = other.pose.center.y + other.binding.definition.halfExtents.y;
      if (top <= bottom + 0.002 && (best === null || top > best)) best = top;
    }
    return best;
  }

  /**
   * Is this part mounted in a socket? Read through the optional `SnapSession` seam, so
   * a test double that knows nothing about mounting simply reports "no".
   */
  private isAnchored(record: CarryableRecord): boolean {
    return this.snap?.isAttached?.(record.binding.instanceId) ?? false;
  }

  /**
   * The height a falling part is heading for, re-read from the live world: the support
   * directly under its current pose plus its own half-extent, or `null` when there is
   * nothing below it at all.
   */
  private restYFor(record: CarryableRecord): number | null {
    const support = this.supportTopBelow(record, record.pose);
    if (support === null) return null;
    return quantiseCanonical(support + record.binding.definition.halfExtents.y);
  }

  /**
   * Start a fall toward the support below. The *rest* pose becomes `lastValidPose` at once,
   * so a save taken mid-fall never records a floating part (EC-SAVE-02's spirit).
   */
  private startFall(record: CarryableRecord): void {
    // A mounted part's pose belongs to its socket (ARCH §21.3): gravity must never
    // touch it. Without this, every docked part that is not sitting over solid
    // geometry would leave its machine the moment its pose was restored from a save.
    if (this.isAnchored(record)) return;
    const restY = this.restYFor(record);
    if (restY === null) return;
    if (record.pose.center.y - restY <= CANONICAL_PRECISION) return;
    const rest: Pose = {
      center: {
        x: quantiseCanonical(record.pose.center.x),
        y: restY,
        z: quantiseCanonical(record.pose.center.z)
      },
      yaw: record.pose.yaw
    };
    if (this.poseBlocked(record, rest)) return; // never fall into geometry
    record.lastValidPose = rest;
    record.falling = true;
    record.fallSpeed = 0;
    record.fallBounces = 0;
  }

  /**
   * Gravity settle (M11): a resting part only rests while something is under it. Every
   * part a move may have un-supported is re-checked here, so carrying the bottom part of
   * a stack away makes the ones above it drop — instead of leaving them hanging in the
   * air. Dirty-driven: a room full of parts nobody touched costs one loop and no queries.
   */
  private stepSettle(): void {
    for (const id of this.order) {
      const record = this.records.get(id);
      if (!record || !record.supportDirty) continue;
      record.supportDirty = false;
      if (record.falling || id === this.heldObjectId) continue;
      if (this.isAnchored(record)) continue;
      this.startFall(record);
    }
  }

  /**
   * Advance every falling, un-held part one step; lands exactly on its rest height.
   *
   * The rest height is re-read from the world every step rather than frozen when the
   * fall started: a part descending underneath must carry this one down with it, and a
   * part that lands on a machine or on another part rests on the height it really
   * reached. When there is nothing below at all, the last committed rest pose stands.
   */
  private stepFalling(dt: number): void {
    for (const id of this.order) {
      const record = this.records.get(id);
      if (!record || !record.falling || id === this.heldObjectId) continue;
      const restY = this.restYFor(record) ?? record.lastValidPose.center.y;
      // Keep the committed rest pose in step with the live support, so a save taken
      // mid-fall still records where the part is actually going to come to rest.
      record.lastValidPose.center.y = restY;
      record.fallSpeed = Math.min(record.fallSpeed + FALL_GRAVITY * dt, FALL_MAX_SPEED);
      const nextY = record.pose.center.y - record.fallSpeed * dt;
      if (nextY <= restY) {
        record.pose.center.y = restY;
        if (record.fallSpeed > FALL_BOUNCE_MIN_SPEED && record.fallBounces < FALL_MAX_BOUNCES) {
          record.fallBounces += 1;
          record.fallSpeed = -record.fallSpeed * FALL_BOUNCE_RESTITUTION;
        } else {
          record.falling = false;
          record.fallSpeed = 0;
        }
      } else {
        record.pose.center.y = nextY;
      }
      this.publishRecord(record, false);
    }
  }

  private applyRotation(record: CarryableRecord, dt: number, rotate: number): void {
    if (!record.binding.definition.allowedAxes.includes('y')) {
      this.blocked = true;
      record.blocked = true;
      this.emit('RotationRefused', record.binding.instanceId, 'AxisNotAllowed');
      return;
    }
    if (this.stateValue === 'Manipulation') {
      record.rotationEntryYaw = record.pose.yaw;
      this.transition('Rotation');
      this.emit('RotationStarted', record.binding.instanceId);
    }
    if (rotate === 0) return;

    // Refuse an increment that would rotate the box into geometry: the object is
    // never embedded, even transiently (ARCH §20.3 "objects entering walls").
    const massRotate = this.tuning.massRotateScale?.[record.binding.definition.massClass] ?? 1;
    const nextYaw =
      record.pose.yaw + rotate * this.tuning.rotateSpeed * this.rotateSpeedScale * massRotate * dt;
    if (!this.tryYaw(record, nextYaw)) {
      this.blocked = true;
      record.blocked = true;
      this.emit('RotationRefused', record.binding.instanceId, 'NoFreeSpace');
      return;
    }
    this.publishRecord(record, false);
  }

  /**
   * Adopt a yaw only if the rotated footprint stays free of geometry, so the object
   * is never embedded even transiently (ARCH §20.3 "objects entering walls").
   */
  private tryYaw(record: CarryableRecord, nextYaw: number): boolean {
    if (this.staticBlocked(record.pose.center, record.binding.definition.halfExtents, nextYaw)) {
      return false;
    }
    if (this.overlapsOtherParts(record, record.pose.center, nextYaw)) return false;
    record.pose.yaw = nextYaw;
    return true;
  }

  /** Static-geometry blocking test at a centre + yaw (true OBB; AABB fallback if port lacks it). */
  private staticBlocked(center: Vec3, halfExtents: Vec3, yaw: number): boolean {
    if (this.physics.isOrientedBoxBlocked) {
      return this.physics.isOrientedBoxBlocked(center, halfExtents, yaw);
    }
    this.boxForCenter(center, halfExtents, yaw, this.scratchBox);
    return this.physics.isBoxBlocked(this.scratchBox.min, this.scratchBox.max);
  }

  /**
   * The carry distance for *this* part: its near face in the hands (see `carryHoldDistance`).
   * A part's own size decides it, so a gear and a boiler are both held where an arm can reach —
   * the fixed constant this replaces could only ever suit one of them.
   */
  private holdDistanceFor(record: CarryableRecord): number {
    return carryHoldDistance(
      record.binding.definition.halfExtents,
      this.tuning.carryReach,
      this.tuning.holdDistanceMin,
      this.tuning.holdDistanceMax
    );
  }

  private followHold(record: CarryableRecord, dt: number, input: ManipulationStepInput): void {
    const { position, cameraYaw } = input.player;
    const anchorX = position.x;
    const anchorY = position.y + this.holdHeightFor(input.stance, record.binding.definition.halfExtents.y);
    const anchorZ = position.z;
    // Hold target from player + camera (ARCH §20.1): the object sits in front of
    // the view, anchored to the player so it never flies off when the player spins.
    const forwardX = -Math.sin(cameraYaw);
    const forwardZ = -Math.cos(cameraYaw);
    const holdDistance = this.holdDistanceFor(record);
    let desiredX = anchorX + forwardX * holdDistance;
    let desiredY = anchorY;
    let desiredZ = anchorZ + forwardZ * holdDistance;
    let desiredYaw: number | null = null;

    // Snap assist (ARCH §21.2 "assist, never force"): proportional to proximity and
    // capped below 1, so the component eases into the dock while the player keeps
    // control and can still pull back out of the volume.
    const assist = this.tuning.assistEnabled ? this.snapCandidate : null;
    const assistWeight = assist !== null ? Math.min(Math.max(assist.assistWeight, 0), 1) : 0;
    if (assist !== null) {
      desiredX += (assist.targetPose.center.x - desiredX) * assistWeight;
      desiredY += (assist.targetPose.center.y - desiredY) * assistWeight;
      desiredZ += (assist.targetPose.center.z - desiredZ) * assistWeight;
      desiredYaw = record.pose.yaw + wrapToPi(assist.targetPose.yaw - record.pose.yaw) * assistWeight;
    }

    const half = record.binding.definition.halfExtents;
    const probeRadius = Math.min(half.x, half.y, half.z);

    // Decouple angular orbit follow around the player from `maxLinearSpeed`:
    // when the player rotates rapidly (e.g. 180 deg in 0.2 s at 0.9 m needs ~14.1 m/s),
    // sweep the carried part cleanly along its circular arc around the player instead of
    // lagging behind the hands or cutting straight across the chest. Collision is still
    // substepped against static geometry and other parts so it never tunnels through walls.
    let orbited = false;
    if (
      this.lastHoldCameraYaw !== null &&
      this.lastHoldOrbitId === record.binding.instanceId &&
      Number.isFinite(cameraYaw)
    ) {
      const orbitDelta = wrapToPi(cameraYaw - this.lastHoldCameraYaw) * (1 - assistWeight);
      if (Math.abs(orbitDelta) > 1e-4) {
        const relX = record.pose.center.x - anchorX;
        const relZ = record.pose.center.z - anchorZ;
        const relDist = Math.hypot(relX, relZ);
        if (
          Number.isFinite(relDist) &&
          relDist > 1e-3 &&
          relDist <= this.tuning.maxHoldRange + 0.5
        ) {
          const maxArc = Math.max(HOLD_CHUNK_MIN, probeRadius * 0.5);
          const maxAngle = Math.max(0.05, Math.min(0.18, maxArc / Math.max(relDist, 0.1)));
          const steps = Math.max(1, Math.ceil(Math.abs(orbitDelta) / maxAngle));
          let acceptedX = record.pose.center.x;
          let acceptedZ = record.pose.center.z;
          let blockedOrbit = false;
          for (let i = 1; i <= steps; i += 1) {
            const angle = (orbitDelta * i) / steps;
            const c = Math.cos(angle);
            const s = Math.sin(angle);
            this.scratchCandidate.center.x = anchorX + (relX * c + relZ * s);
            this.scratchCandidate.center.y = record.pose.center.y;
            this.scratchCandidate.center.z = anchorZ + (-relX * s + relZ * c);
            this.scratchCandidate.yaw = record.pose.yaw;
            if (
              this.staticBlocked(this.scratchCandidate.center, half, this.scratchCandidate.yaw) ||
              this.overlapsOtherParts(record, this.scratchCandidate.center, this.scratchCandidate.yaw)
            ) {
              blockedOrbit = true;
              break;
            }
            acceptedX = this.scratchCandidate.center.x;
            acceptedZ = this.scratchCandidate.center.z;
          }
          if (acceptedX !== record.pose.center.x || acceptedZ !== record.pose.center.z) {
            record.pose.center.x = acceptedX;
            record.pose.center.z = acceptedZ;
            orbited = true;
          }
          if (blockedOrbit) {
            this.blocked = true;
            record.blocked = true;
          }
        }
      }
    }
    this.lastHoldCameraYaw = Number.isFinite(cameraYaw) ? cameraYaw : null;
    this.lastHoldOrbitId = record.binding.instanceId;

    const massHoldBlend = this.tuning.massHoldBlendScale?.[record.binding.definition.massClass] ?? 1;
    const blend = 1 - Math.exp(-this.tuning.holdBlend * massHoldBlend * dt);
    let dx = (desiredX - record.pose.center.x) * blend;
    let dy = (desiredY - record.pose.center.y) * blend;
    let dz = (desiredZ - record.pose.center.z) * blend;

    // Explicit speed clamp, no impulse accumulation (EC-PHY-04).
    const limit = this.tuning.maxLinearSpeed * dt;
    const length = Math.hypot(dx, dy, dz);
    if (!Number.isFinite(length) || !(length > 0)) {
      if (orbited) {
        if (desiredYaw !== null) this.tryYaw(record, desiredYaw);
        this.publishRecord(record, false);
      }
      return;
    }
    if (length > limit) {
      dx = (dx / length) * limit;
      dy = (dy / length) * limit;
      dz = (dz / length) * limit;
    }
    const travel = Math.hypot(dx, dy, dz);
    if (!Number.isFinite(travel) || !(travel > 1e-9)) {
      if (orbited) {
        if (desiredYaw !== null) this.tryYaw(record, desiredYaw);
        this.publishRecord(record, false);
      }
      return;
    }

    const dirX = dx / travel;
    const dirY = dy / travel;
    const dirZ = dz / travel;

    // Swept along the path so the object can never tunnel through geometry.
    vec3Set(this.scratchDirection, dirX, dirY, dirZ);
    const hit = this.physics.castSphere(
      record.pose.center,
      probeRadius,
      this.scratchDirection,
      travel + probeRadius
    );
    // A hit *at* the probe's origin is a degenerate starting contact — an object
    // resting on the floor reports its own support surface at distance 0, and
    // subtracting the skin there would pin the object in place forever. Falling
    // back to the destination box check is safe: it is the real embedding guard.
    const degenerate = hit !== null && hit.distance <= SKIN;
    const allowed = hit !== null && !degenerate ? Math.max(0, hit.distance - SKIN) : travel;

    let advanced = this.advanceAlong(record, dirX, dirY, dirZ, allowed);

    // **A carried part is lifted over low geometry, not abandoned against it.** The follow is
    // a straight line, so a part that drifts to chest height beside a 0.5 m plinth used to
    // stop dead: the very next chunk in the direction of the hold crossed the plinth, every
    // chunk failed, and the part was left behind while the player walked on — which then
    // soft-detached it (EC-MAN-07). The 19/10 carry-distance pass found this live: B2's valve
    // stalled at y = 0.55 on the governor's plinth with `blocked: true` and was dropped. The
    // long fixed hold had masked it by keeping the part's arc away from the machinery.
    //
    // Lifting first is what a person does, and it is always legal in this world: the hold is
    // chest-high, so there is nothing above a plinth to lift into (and the box check still
    // refuses it if there is). The horizontal move is then retried from the lifted pose.
    let lifted = false;
    if (advanced <= 0 && dy > 0) {
      const lift = this.advanceAlong(record, 0, 1, 0, Math.abs(dy));
      if (lift > 0) {
        record.pose.center.y += lift;
        lifted = true;
        advanced = this.advanceAlong(record, dirX, dirY, dirZ, allowed);
      }
    }

    if (advanced <= 0) {
      // **A carried part slides along geometry instead of wedging on a corner.** Found live on
      // 21/10/2026 playing the branch curve: carrying P1's gear past the mesh mount's bearing
      // block (1.02–1.38 m — exactly the carry height), the diagonal to the hold target clipped
      // the block's corner on every chunk. The part could not advance and could not go around,
      // even though sliding along x alone was free the whole way — so it stalled a metre short
      // while the player walked on, and then soft-detached. Lifting (above) handles a low
      // obstacle ahead; this handles a corner beside the path, and is what a person does: the
      // part drags along the machine instead of catching on it. Each axis move is still
      // chunk-checked, so a slide can never embed the part either.
      const slideX = dx !== 0 ? this.advanceAlong(record, Math.sign(dx), 0, 0, Math.abs(dx)) : 0;
      const slideZ = dz !== 0 ? this.advanceAlong(record, 0, 0, Math.sign(dz), Math.abs(dz)) : 0;
      if (slideX > 0 || slideZ > 0) {
        record.pose.center.x += Math.sign(dx) * slideX;
        record.pose.center.z += Math.sign(dz) * slideZ;
        // Still a refusal of the direction the hold asked for — the tint and the block flag say
        // so honestly — but the part keeps pace with the player instead of being left behind.
        this.blocked = true;
        record.blocked = true;
        this.publishRecord(record, false);
        return;
      }
    }

    if (advanced <= 0) {
      // Nowhere to go even upward, and neither axis alone is free: hold the previous (valid)
      // pose instead of embedding. If lift succeeded before the horizontal retry failed, publish
      // the raised height so physics and interaction stay in sync.
      this.blocked = true;
      record.blocked = true;
      if (lifted || orbited) this.publishRecord(record, false);
      return;
    }

    // A partial advance is still a refusal to go where the hold asked: the feedback
    // tint and the block flag report it, exactly as an all-or-nothing block did.
    if (advanced < allowed) {
      this.blocked = true;
      record.blocked = true;
    }

    if (desiredYaw !== null) this.tryYaw(record, desiredYaw);

    record.pose.center.x += dirX * advanced;
    record.pose.center.y += dirY * advanced;
    record.pose.center.z += dirZ * advanced;
    this.publishRecord(record, false);
  }

  /**
   * Move the held part along a unit direction in chunks of at most half its own thickness,
   * keeping the last chunk that is free of geometry. Returns the distance advanced (0 when the
   * very first chunk is blocked, never negative).
   *
   * The sphere sweep in `followHold` only guards the sphere inscribed in the part's box, so a
   * flat part sliding edge-on (a plate, a valve cover) could otherwise cross a thin wall between
   * two box checks; the full move is the first candidate, so an unobstructed follow still costs
   * exactly one box query.
   */
  private advanceAlong(
    record: CarryableRecord,
    dirX: number,
    dirY: number,
    dirZ: number,
    travel: number
  ): number {
    if (!(travel > 0)) return 0;
    const probeRadius = Math.min(
      record.binding.definition.halfExtents.x,
      record.binding.definition.halfExtents.y,
      record.binding.definition.halfExtents.z
    );
    const baseX = record.pose.center.x;
    const baseY = record.pose.center.y;
    const baseZ = record.pose.center.z;
    const chunkLimit = Math.max(HOLD_CHUNK_MIN, probeRadius * 0.5);
    const chunks = travel > chunkLimit ? Math.ceil(travel / chunkLimit) : 1;

    let advanced = 0;
    for (let index = 1; index <= chunks; index += 1) {
      const distance = (travel * index) / chunks;
      this.scratchCandidate.center.x = baseX + dirX * distance;
      this.scratchCandidate.center.y = baseY + dirY * distance;
      this.scratchCandidate.center.z = baseZ + dirZ * distance;
      this.scratchCandidate.yaw = record.pose.yaw;
      // Full box checks against static geometry *and* the other parts (a carried part
      // used to pass straight through a resting part); true yawed footprints, not AABBs.
      if (this.staticBlocked(this.scratchCandidate.center, record.binding.definition.halfExtents, this.scratchCandidate.yaw)) {
        break;
      }
      if (this.overlapsOtherParts(record, this.scratchCandidate.center, this.scratchCandidate.yaw)) {
        break;
      }
      advanced = distance;
    }
    return advanced;
  }

  private poseBlocked(record: CarryableRecord, pose: Pose): boolean {
    if (this.staticBlocked(pose.center, record.binding.definition.halfExtents, pose.yaw)) return true;
    return this.overlapsOtherCarryable(record, pose);
  }

  /** Would this pose overlap another (non-held) part? Parts may touch, never interpenetrate. */
  private overlapsOtherCarryable(record: CarryableRecord, pose: Pose): boolean {
    return this.overlapsOtherParts(record, pose.center, pose.yaw);
  }

  /** OBB-vs-OBB overlap of this part at (center, yaw) against every other part except the held one. */
  private overlapsOtherParts(record: CarryableRecord, center: Vec3, yaw: number): boolean {
    const half = record.binding.definition.halfExtents;
    for (const id of this.order) {
      if (id === record.binding.instanceId || id === this.heldObjectId) continue;
      const other = this.records.get(id);
      if (!other) continue;
      if (
        obbOverlapsObb(center, half, yaw, other.pose.center, other.binding.definition.halfExtents, other.pose.yaw)
      ) {
        return true;
      }
    }
    return false;
  }

  /** World AABB of the yawed object box. `centerOverride` avoids copying a pose. */
  private boxFor(
    record: CarryableRecord,
    yaw: number,
    out: { min: Vec3; max: Vec3 },
    centerOverride?: Vec3
  ): void {
    const center = centerOverride ?? record.pose.center;
    this.boxForCenter(center, record.binding.definition.halfExtents, yaw, out);
  }

  /** World AABB of an arbitrary centre/half/yaw box (rotated-AABB helper and fallback). */
  private boxForCenter(
    center: Vec3,
    halfExtents: Vec3,
    yaw: number,
    out: { min: Vec3; max: Vec3 }
  ): void {
    rotatedHalfExtents(halfExtents, yaw, this.scratchHalfExtents);
    out.min.x = center.x - this.scratchHalfExtents.x;
    out.min.y = center.y - this.scratchHalfExtents.y;
    out.min.z = center.z - this.scratchHalfExtents.z;
    out.max.x = center.x + this.scratchHalfExtents.x;
    out.max.y = center.y + this.scratchHalfExtents.y;
    out.max.z = center.z + this.scratchHalfExtents.z;
  }

  private restore(record: CarryableRecord, pose: Pose): void {
    record.pose.center.x = quantiseCanonical(pose.center.x);
    record.pose.center.y = quantiseCanonical(pose.center.y);
    record.pose.center.z = quantiseCanonical(pose.center.z);
    record.pose.yaw = pose.yaw;
  }

  /** Adopt a pose wholesale (socket canonical poses, detach relocation). */
  private adoptPose(record: CarryableRecord, pose: Pose): void {
    record.pose.center.x = pose.center.x;
    record.pose.center.y = pose.center.y;
    record.pose.center.z = pose.center.z;
    record.pose.yaw = pose.yaw;
    record.blocked = false;
  }

  private quantisePose(pose: Pose): Pose {
    return {
      center: {
        x: quantiseCanonical(pose.center.x),
        y: quantiseCanonical(pose.center.y),
        z: quantiseCanonical(pose.center.z)
      },
      yaw: pose.yaw
    };
  }

  private clonePose(pose: Pose): Pose {
    return { center: { x: pose.center.x, y: pose.center.y, z: pose.center.z }, yaw: pose.yaw };
  }

  private transition(next: ManipulationState): void {
    this.stateValue = next;
  }

  private reject(reason: ManipulationReason): void {
    this.blocked = true;
    this.emit('GrabRefused', this.focusId ?? this.instanceId, reason);
  }

  private emit(
    type: ManipulationEventType,
    id: string | null,
    reason?: ManipulationReason | SnapReason
  ): void {
    this.events.push(reason === undefined ? { type, id } : { type, id, reason });
  }

  /**
   * Mirror ONE object's box: its interaction volume follows its live pose, and
   * the full carryable collider set is re-published (resting objects stay solid,
   * the held one stays kinematic-solid — ARCH §20.1). Only pushes when the pose
   * actually changed, unless `force`.
   */
  private publishRecord(record: CarryableRecord, force: boolean): void {
    if (!force && record.publishedCenter !== null && !this.poseChanged(record)) return;

    // Capture the box this record is vacating *before* the mirror is overwritten: any
    // part standing on it has to re-check its support once the move lands.
    const prevCenter = record.publishedCenter;
    if (prevCenter !== null) {
      this.boxFor(record, record.publishedYaw, this.scratchVacated, prevCenter);
    }

    this.boxFor(record, record.pose.yaw, this.scratchBox, undefined);
    this.geometry?.moveVolume(
      record.binding.instanceId,
      vec3(this.scratchBox.min.x, this.scratchBox.min.y, this.scratchBox.min.z),
      vec3(this.scratchBox.max.x, this.scratchBox.max.y, this.scratchBox.max.z)
    );

    if (record.publishedCenter === null) {
      record.publishedCenter = vec3(record.pose.center.x, record.pose.center.y, record.pose.center.z);
    } else {
      record.publishedCenter.x = record.pose.center.x;
      record.publishedCenter.y = record.pose.center.y;
      record.publishedCenter.z = record.pose.center.z;
    }
    record.publishedYaw = record.pose.yaw;

    if (prevCenter !== null) {
      this.markSupportDirty(record, this.scratchVacated, this.scratchBox);
    }
    this.publishColliders();
  }

  /**
   * Flag every part whose footprint covers the box a moved part left or entered, so the
   * settle pass re-checks its support. This is what makes a stack behave: take the bottom
   * part out and the ones above it fall, on the step the move happened, wherever they are
   * in the room. Parts a move cannot affect are never queried.
   */
  private markSupportDirty(
    moved: CarryableRecord,
    from: { min: Vec3; max: Vec3 },
    to: { min: Vec3; max: Vec3 }
  ): void {
    for (const id of this.order) {
      if (id === moved.binding.instanceId) continue;
      const other = this.records.get(id);
      if (!other || other.falling) continue;
      rotatedHalfExtents(other.binding.definition.halfExtents, other.pose.yaw, this.scratchOtherHalf);
      const minX = other.pose.center.x - this.scratchOtherHalf.x;
      const maxX = other.pose.center.x + this.scratchOtherHalf.x;
      const minZ = other.pose.center.z - this.scratchOtherHalf.z;
      const maxZ = other.pose.center.z + this.scratchOtherHalf.z;
      if (
        (minX < from.max.x && maxX > from.min.x && minZ < from.max.z && maxZ > from.min.z) ||
        (minX < to.max.x && maxX > to.min.x && minZ < to.max.z && maxZ > to.min.z)
      ) {
        other.supportDirty = true;
      }
    }
  }

  /** Rebuild the whole kinematic carryable set from the per-record mirrors. */
  private publishColliders(): void {
    // Prefer true yawed boxes when the port supports them (17/12/2026): the player then
    // collides with a rotated part's real footprint instead of its inflated AABB.
    if (this.physics.setCarryableBoxes) {
      const boxes = this.colliderBoxBuffer;
      boxes.length = 0;
      let count = 0;
      for (const id of this.order) {
        const record = this.records.get(id);
        if (!record || record.publishedCenter === null) continue;
        // The part in the player's hands is not an obstacle for the player's own body.
        if (id === this.heldObjectId) continue;
        let slot = this.colliderBoxPool[count];
        if (slot === undefined) {
          slot = { center: vec3(), halfExtents: record.binding.definition.halfExtents, yaw: 0 };
          this.colliderBoxPool[count] = slot;
        }
        slot.center.x = record.publishedCenter.x;
        slot.center.y = record.publishedCenter.y;
        slot.center.z = record.publishedCenter.z;
        slot.halfExtents = record.binding.definition.halfExtents;
        slot.yaw = record.publishedYaw;
        boxes.push(slot);
        count += 1;
      }
      this.physics.setCarryableBoxes(boxes);
      return;
    }
    const colliders = this.colliderAabbBuffer;
    colliders.length = 0;
    let count = 0;
    for (const id of this.order) {
      const record = this.records.get(id);
      if (!record || record.publishedCenter === null) continue;
      if (id === this.heldObjectId) continue;
      const half = rotatedHalfExtents(
        record.binding.definition.halfExtents,
        record.publishedYaw,
        this.scratchHalfExtents
      );
      let slot = this.colliderAabbPool[count];
      if (slot === undefined) {
        slot = { min: vec3(), max: vec3() };
        this.colliderAabbPool[count] = slot;
      }
      slot.min.x = record.publishedCenter.x - half.x;
      slot.min.y = record.publishedCenter.y - half.y;
      slot.min.z = record.publishedCenter.z - half.z;
      slot.max.x = record.publishedCenter.x + half.x;
      slot.max.y = record.publishedCenter.y + half.y;
      slot.max.z = record.publishedCenter.z + half.z;
      colliders.push(slot);
      count += 1;
    }
    this.physics.setCarryableColliders(colliders);
  }

  private publishAll(force: boolean): void {
    for (const id of this.order) {
      const record = this.records.get(id);
      if (record) this.publishRecord(record, force);
    }
  }

  private poseChanged(record: CarryableRecord): boolean {
    const published = record.publishedCenter;
    if (published === null) return true;
    return (
      Math.abs(published.x - record.pose.center.x) > CANONICAL_PRECISION ||
      Math.abs(published.y - record.pose.center.y) > CANONICAL_PRECISION ||
      Math.abs(published.z - record.pose.center.z) > CANONICAL_PRECISION ||
      Math.abs(record.publishedYaw - record.pose.yaw) > CANONICAL_PRECISION
    );
  }
}
