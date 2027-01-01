/**
 * L2 — Phase-2/3 world composition (ARCH §40 `gameplay/`): input -> player ->
 * camera -> interaction -> manipulation, stepped in the exact order ARCH §14
 * mandates. Constructed by the composition root and driven from the fixed step —
 * no DOM, no rendering here.
 *
 * Each system is stepped through an explicit `WorldSystems` bundle so tests can
 * substitute fakes per seam (TEST §3), and so later phases extend the sequence
 * by adding one field rather than rewriting the wiring.
 */

import { rotatedHalfExtents } from '../core/geometry.ts';
import { vec3, vec3Normalize, vec3Sub, type Vec3 } from '../core/vec3.ts';
import { InputSystem, type ActionState, type RawInputSample } from './input-system.ts';
import { PlayerController, type PlayerDynamicState } from './player-controller.ts';
import { CameraRig, type CameraPoseState } from './camera-rig.ts';
import {
  type HitVolume,
  type WeaponStepResult,
  type WeaponSystem
} from './weapon-system.ts';
import { type FocusChanged, type InteractionSystem } from './interaction-system.ts';
import { type ManipulationStepResult, type ManipulationSystem } from './manipulation-system.ts';
import { type SnapCandidateView, type SnapSystem } from './snap-system.ts';
import { type FeedbackIntent, type FeedbackModel } from './feedback-model.ts';
import type { MachineChanged, MachineGraph } from '../game-state/machine-graph.ts';
import type { PuzzleSystem, PuzzleUpdate } from '../game-state/puzzle-system.ts';

/**
 * Locomotion scales while something is held (ARCH §15: the Manipulation context is a
 * *slow strafe*), owned by the composition that knows both systems.
 *
 * Carry-feel pass (17/10/2026): a held part used to scale the player by one flat 0.55
 * whatever they were doing, so carrying quietly deleted the run — the slow strafe
 * became the only strafe. Two scales keep the mechanic's weight while making a carried
 * run a real (and slower than empty-handed) option: 0.6 walking, 0.85 at a run
 * (7.4 m/s → 6.29 m/s carrying, 4.44 m/s carrying at a walk).
 */
export const CARRY_WALK_SCALE = 0.6;
export const CARRY_RUN_SCALE = 0.85;

/** A part's muzzle point and the direction it is aimed along (weapons pass). */
export interface WeaponMount {
  readonly muzzle: Vec3;
  readonly aimDirection: Vec3;
}

/** What the composition knows when it resolves the mount: the solved camera, the player. */
export interface WeaponMountRequest {
  readonly camera: CameraPoseState;
  readonly player: PlayerDynamicState;
}

/** Shootable volume of one loose part, mutated in place (no per-step allocation). */
interface PartVolume {
  readonly id: string;
  readonly kind: 'part';
  readonly min: Vec3;
  readonly max: Vec3;
  readonly obb: {
    readonly center: Vec3;
    readonly halfExtents: Vec3;
    yaw: number;
  };
}

/** Chest height of the fallback muzzle above the player's feet (crouched, then standing). */
const FALLBACK_MUZZLE_HEIGHT = 1.35;
const FALLBACK_MUZZLE_HEIGHT_CROUCHED = 0.95;
const EMPTY_HIT_VOLUMES: ReadonlyArray<HitVolume> = [];

export interface WorldSystems {
  readonly input: InputSystem;
  readonly player: PlayerController;
  readonly camera: CameraRig;
  /** Optional from M2 onward (targeting); absent keeps Phase-2 wiring intact. */
  readonly interaction?: InteractionSystem | undefined;
  /** Optional from M3 onward (grab/carry/rotate/release). */
  readonly manipulation?: ManipulationSystem | undefined;
  /** Optional from M4 onward (socket candidates + attach). */
  readonly snap?: SnapSystem | undefined;
  /** Optional from M4 onward: the L1 attachment graph (dirty-driven recompute). */
  readonly graph?: MachineGraph | undefined;
  /**
   * Optional from M6 onward: the puzzle SMs + completion latches (§25). M8 made
   * this a list — a branch ships several puzzles, and each is stepped independently
   * (they share the one machine graph, which is the whole point of §23).
   */
  readonly puzzles?: ReadonlyArray<PuzzleSystem> | undefined;
  /**
   * §28 upgrade hook: resolves the effective carried walk/run scale from its base
   * (`CARRY_WALK_SCALE` or `CARRY_RUN_SCALE`). Absent = base (the shipped feel). The
   * composition delegates to `UpgradeSystem.valueOf('carrySpeedScale', base)`, so this
   * file never imports L1 state and `upgrade/load` actually lifts 0.6 / 0.85 instead of
   * being clamped at 1.0 before multiplication.
   */
  readonly carrySpeedScale?: ((base: number) => number) | undefined;
  /** Optional from M6 onward: the deterministic feedback model (§32.1). */
  readonly feedback?: FeedbackModel | undefined;
  /**
   * Optional from ADR-018 onward: the staged action log, as a cheap change token. A
   * staged requirement can change outcome with no structural change at all, so puzzle
   * evaluation has to be driven by *both* inputs. The world never reads the log itself;
   * it only watches the version move (§35.3).
   */
  readonly stagedVersion?: (() => number) | undefined;
  /**
   * Optional from the weapons pass (16/10/2026): the L2 weapon system. Runtime state only
   * — nothing it holds is saved, and nothing it does can reach the machine graph.
   */
  readonly weapons?: WeaponSystem | undefined;
  /**
   * Optional: where the drawn weapon is and what it is aimed at. The composition resolves it
   * (the drawn muzzle lives in the renderer, the converged aim in the camera), so L2 never
   * imports either. Absent = the camera's own line from a chest-height muzzle.
   */
  readonly weaponMount?: ((request: WeaponMountRequest) => WeaponMount) | undefined;
  /** Optional sandbox range targets (`kind: 'target'`) merged into bullet hit volumes. */
  readonly rangeTargets?: ReadonlyArray<HitVolume> | undefined;
  /** Optional dynamic provider for destructible prop bullet hit volumes. */
  readonly destructibleTargets?: (() => ReadonlyArray<HitVolume>) | undefined;
}

export interface WorldStepResult {
  readonly actions: ActionState;
  readonly player: PlayerDynamicState;
  readonly camera: CameraPoseState;
  readonly cameraYaw: number;
  /** Focus edge event for this step, or null (M2+). */
  readonly focus: FocusChanged | null;
  /** Manipulation state after this step, or null when absent (M3+). */
  readonly manipulation: ManipulationStepResult | null;
  /** Snap candidate after this step, or null (M4+). */
  readonly snap: SnapCandidateView | null;
  /** Structural machine change consumed this step, or null (M4+). */
  readonly machine: MachineChanged | null;
  /** Puzzle evaluations after this step (one per composed puzzle; M6/M8). */
  readonly puzzles: ReadonlyArray<PuzzleUpdate>;
  /** Feedback intents this step produced, or null when no model is composed (M6+). */
  readonly feedback: ReadonlyArray<FeedbackIntent> | null;
  /** Weapon state after this step, or null when no weapon system is composed (weapons pass). */
  readonly weapon: WeaponStepResult | null;
}

export interface WorldConfig {
  /** Seconds of zero look input before the camera recentres behind the player. */
  readonly lookIdleEpsilon?: number | undefined;
}

export class PhaseWorld {
  private readonly systems: WorldSystems;
  private lookIdleTime = 0;
  private simTimeMs = 0;
  private manipulationContextActive = false;
  /** Last staged-log version seen (ADR-018): a move means "an action happened". */
  private stagedVersion = 0;
  /** Last attached-ness published to the interaction layer, per carryable (M6). */
  private readonly attachedState = new Map<string, boolean>();
  /** Last free/occupied state published to the interaction layer, per socket (M6). */
  private readonly socketFreeState = new Map<string, boolean>();

  // ---- Weapons pass (16/10/2026) ------------------------------------------------------
  /**
   * The previous weapon step's kick and aim blend, handed to the camera on the *next* step.
   * ARCH §14 order is load-bearing here: the shot must leave along the camera the player is
   * looking through *this* step, so its kick can only be felt from the next one (one step of
   * latency at a fixed 30 Hz, which is exactly what "a one-step impulse" means).
   */
  private readonly pendingRecoil = { pitch: 0, yaw: 0 };
  private reduceMotion = false;
  private shoulderSide: -1 | 1 = 1;
  private readonly cameraAds = { blend: 0, fovScale: 1 };
  private cameraLookSensScale = 1;
  private cameraScopeSway = { pitch: 0, yaw: 0 };
  private cameraScoped = false;
  /** The weapon's ADS locomotion scale, applied to the player on the following step. */
  private weaponMoveScale = 1;
  /** Stable per-part volumes, mutated in place so a fired step allocates nothing. */
  private readonly partVolumes = new Map<string, PartVolume>();
  private readonly partVolumeList: PartVolume[] = [];
  private readonly hitVolumeList: HitVolume[] = [];
  private readonly scratchHalfExtents = vec3();
  /** Fallback mount scratch (used only when no `weaponMount` is composed). */
  private readonly fallbackMuzzle = vec3();
  private readonly fallbackAim = vec3();
  private readonly fallbackMount: WeaponMount = {
    muzzle: this.fallbackMuzzle,
    aimDirection: this.fallbackAim
  };
  /** Base aim line (excludes freeLook) so AltLeft never drags weapon or prone arms. */
  private readonly aimPoseScratch = {
    eye: vec3(),
    target: vec3(),
    fov: 60,
    roll: 0
  };

  constructor(systems: WorldSystems) {
    this.systems = systems;
  }

  get currentShoulderSide(): -1 | 1 {
    return this.shoulderSide;
  }

  setReduceMotion(enabled: boolean): void {
    this.reduceMotion = enabled;
  }

  get input(): InputSystem {
    return this.systems.input;
  }

  get player(): PlayerController {
    return this.systems.player;
  }

  get camera(): CameraRig {
    return this.systems.camera;
  }

  get interaction(): InteractionSystem | null {
    return this.systems.interaction ?? null;
  }

  get manipulation(): ManipulationSystem | null {
    return this.systems.manipulation ?? null;
  }

  get snap(): SnapSystem | null {
    return this.systems.snap ?? null;
  }

  get puzzles(): ReadonlyArray<PuzzleSystem> {
    return this.systems.puzzles ?? [];
  }

  get feedback(): FeedbackModel | null {
    return this.systems.feedback ?? null;
  }

  get graph(): MachineGraph | null {
    return this.systems.graph ?? null;
  }

  get weapons(): WeaponSystem | null {
    return this.systems.weapons ?? null;
  }

  /**
   * One fixed step, in ARCH §14 order: input sampled -> player moved -> camera
   * solved -> focus resolved -> manipulation ticked. Returns the authoritative
   * snapshot of every system.
   */
  step(dt: number, raw: RawInputSample): WorldStepResult {
    // Contexts are exclusive (ARCH §19), so the input context follows the
    // manipulation state. Applied *before* sampling, so this step's action set is
    // already the right one — at most one step of latency, fully deterministic.
    const holding = this.systems.manipulation?.isHolding ?? false;
    if (holding !== this.manipulationContextActive) {
      this.manipulationContextActive = holding;
      this.systems.input.setContext(holding ? 'Manipulation' : 'Exploration');
    }

    const clampedStepDt = Number.isFinite(dt) && dt > 0 ? dt : 1 / 30;
    this.simTimeMs += clampedStepDt * 1000;
    const actions = this.systems.input.sample(raw, this.simTimeMs);

    if (actions.shoulderSwap) {
      this.shoulderSide = this.shoulderSide === 1 ? -1 : 1;
    }
    const hasDrawnWeapon = this.systems.weapons !== undefined && !this.systems.weapons.holstered;
    const lockFaceYaw =
      holding ||
      (this.systems.weapons !== undefined && (actions.ads || actions.fireHeld)) ||
      (hasDrawnWeapon && !actions.freeLook);
    const player = this.systems.player.step(dt, {
      moveX: actions.moveX,
      moveZ: actions.moveZ,
      run: actions.run,
      cameraYaw: this.systems.camera.currentYaw,
      // Keep the torso facing cameraYaw while carrying, ADS, or firing so strafing uses the
      // 2D directional blendspace and arms always flank the weapon/part cleanly.
      faceYaw: lockFaceYaw ? this.systems.camera.currentYaw : undefined,
      // Enforce forward-cone sprint during ADS/firing, while keeping carry-run backpedaling legal.
      lockSprintToForward: !holding && (actions.ads || actions.fireHeld),
      // Aiming really does slow the player: the weapon layer owns the ADS blend, so its
      // published locomotion scale rides here (one step behind, like every other cross-step
      // fact in this file). Holding a part keeps its own slow strafe — heavier at a walk
      // than at a run, so the part's mass reads as weight rather than as a tax.
      speedScale: holding
        ? this.carrySpeedFor(actions.run ? CARRY_RUN_SCALE : CARRY_WALK_SCALE)
        : this.weaponMoveScale,
      jump: actions.jump,
      // Stance pass: crouch & prone are locomotion state, so they go to the player owner.
      crouch: actions.crouch,
      prone: actions.prone
    });

    // GOD-MODE ADR-019: the Space hop edge is routed to the player controller through actions.jump.
    // Stance pass: crouch rides the same path (actions.crouch -> PlayerStepInput.crouch).

    const lookActive = actions.lookDeltaX !== 0 || actions.lookDeltaY !== 0;
    this.lookIdleTime = lookActive ? 0 : this.lookIdleTime + dt;

    const camera = this.systems.camera.step(dt, {
      lookDeltaX: actions.lookDeltaX,
      lookDeltaY: actions.lookDeltaY,
      player: { position: player.position, facingYaw: player.facingYaw },
      // Manipulation framing (ARCH §17): eased by the rig, never snapped.
      mode: holding ? 'manipulation' : 'follow',
      idleTime: this.lookIdleTime,
      playerMoving: Math.hypot(player.velocity.x, player.velocity.z) > 0.4,
      // The previous shot's kick and the aim blend, in the shape the rig's single answer
      // for "what is my own pose" takes: a request plus a blend, never a pose write.
      recoil: this.reduceMotion ? { pitch: 0, yaw: 0 } : this.pendingRecoil,
      ads: this.cameraAds,
      lookSensScale: this.cameraLookSensScale,
      scopeSway: this.cameraScopeSway,
      scoped: this.cameraScoped && !holding,
      freeLook: actions.freeLook,
      shoulderSide: this.shoulderSide,
      lean: actions.lean,
      sprinting:
        actions.run &&
        !player.crouched &&
        !player.prone &&
        player.horizontalSpeed > 4.5,
      crouched: player.crouched,
      prone: player.prone,
      stance: player.stance,
      eyeHeight: player.eyeHeight,
      groundY: player.groundY,
      landDip: player.landDip,
      reduceMotion: this.reduceMotion
    });

    // Weapons (ARCH §14 order, weapons pass): use base aim line (excluding AltLeft freeLook)
    // so free-look turns only the camera/head and never twists weapons or prone arm IK.
    this.systems.camera.aimPoseInto(this.aimPoseScratch);
    this.aimPoseScratch.fov = camera.fov;
    this.aimPoseScratch.roll = camera.roll;
    const weapon = this.stepWeapons(dt, actions, player, this.aimPoseScratch, holding);

    // Interaction runs next: it consumes the solved camera pose (ARCH §14 order).
    const interaction = this.systems.interaction;
    const focus =
      interaction?.update({ eye: camera.eye, target: camera.target, anchor: player.position }) ?? null;
    const focusTarget = interaction?.focus ?? null;

    // Manipulation last: it owns held-object state and the SM (ARCH §14 step 5).
    const manipulation =
      this.systems.manipulation?.step(dt, {
        focus: focusTarget,
        actions,
        stance: player.stance,
        player: {
          position: player.position,
          facingYaw: player.facingYaw,
          cameraYaw: this.systems.camera.currentYaw
        }
      }) ?? null;

    // The interaction context follows the *resulting* hold state: the same ray
    // filters differently per context (ARCH §18), and the carried object is out of
    // the picture while it is in the player's hands.
    if (interaction && manipulation) {
      const nextContext = manipulation.heldId !== null ? 'Manipulation' : 'Exploration';
      if (interaction.activeContext !== nextContext) interaction.setContext(nextContext);
    }

    // Snap (ARCH §14 step 6): candidate detection, ranking and assist. It reads the
    // pose the SM just produced, so the SM acts on this candidate next step.
    const snap = this.systems.snap ?? null;
    const heldId = manipulation?.heldId ?? null;
    const snapCandidate =
      snap === null
        ? null
        : snap.update({
            heldId,
            heldPose: heldId === null ? null : this.systems.manipulation?.currentPose ?? null
          });

    // Machine graph (ARCH §14 step 7): dirty-driven, never per-frame work.
    const machine = this.systems.graph?.recomputeIfDirty() ?? null;

    // Puzzle validation (ARCH §14 step 8, §25): each puzzle is evaluated when the
    // graph changed, when the staged action log moved (ADR-018 — a staged action
    // changes requirement outcomes with no structural change), or while its
    // stable-frame window is open — never as unconditional per-frame work. Every
    // puzzle reads the same authoritative graph plus the staged-input delta.
    const stagedVersion = this.systems.stagedVersion?.() ?? 0;
    const stagedChanged = stagedVersion !== this.stagedVersion;
    this.stagedVersion = stagedVersion;
    const puzzles = (this.systems.puzzles ?? []).map((puzzle) => puzzle.update(machine !== null || stagedChanged));

    // Feedback (ARCH §32.1): the L2 model decides *what* is warranted from this
    // step's edges. Its intents leave in the step result; the L4 composer (a
    // consumer outside this file) decides how they look.
    const feedback = this.systems.feedback?.step({ manipulation, machine, puzzles }) ?? null;

    this.syncAttachments();

    return {
      actions,
      player,
      camera,
      cameraYaw: this.systems.camera.currentYaw,
      focus,
      manipulation,
      snap: snapCandidate,
      machine,
      puzzles,
      feedback,
      weapon
    };
  }

  /**
   * One weapon step, or null when the pass is not composed. The hit volumes are the loose
   * parts the manipulation layer already poses (a held part is excluded — it is in the
   * player's hands, and `fire` is not routed in the Manipulation context at all), rebuilt
   * in place so a shot allocates nothing.
   */
  private stepWeapons(
    dt: number,
    actions: ActionState,
    player: PlayerDynamicState,
    camera: CameraPoseState,
    holding: boolean
  ): WeaponStepResult | null {
    const weapons = this.systems.weapons;
    if (!weapons) return null;

    const mount = this.systems.weaponMount?.({ camera, player }) ?? this.fallbackWeaponMount(camera, player);
    let hitVolumes: ReadonlyArray<HitVolume> = EMPTY_HIT_VOLUMES;
    if (!weapons.holstered || weapons.liveBullets > 0) {
      const parts = this.loosePartVolumes();
      const list = this.hitVolumeList;
      list.length = 0;
      for (const part of parts) list.push(part);
      if (this.systems.rangeTargets && this.systems.rangeTargets.length > 0) {
        for (const target of this.systems.rangeTargets) list.push(target);
      }
      if (this.systems.destructibleTargets) {
        const destr = this.systems.destructibleTargets();
        for (let i = 0; i < destr.length; i += 1) list.push(destr[i]!);
      }
      hitVolumes = list;
    }
    const result = weapons.step(dt, {
      firePressed: actions.fire,
      fireHeld: actions.fireHeld,
      // Aiming is a two-handed stance: it is not available with a part in hand.
      ads: actions.ads && !holding,
      reload: actions.reload,
      fireModeNext: actions.fireModeNext,
      scopeCycle: !holding && actions.scopeCycle === true,
      magCycle: !holding && actions.magCycle === true,
      holdBreath: !holding && actions.holdBreath === true,
      melee: !holding && actions.melee === true,
      switchNext: actions.weaponNext,
      slot: actions.weaponSlot,
      crouched: player.crouched,
      prone: player.prone,
      grounded: player.grounded,
      speed: player.speed,
      walkSpeed: player.walkSpeed,
      muzzle: mount.muzzle,
      aimDirection: mount.aimDirection,
      hitVolumes
    });

    this.pendingRecoil.pitch = result.recoilKick.pitch;
    this.pendingRecoil.yaw = result.recoilKick.yaw;
    this.cameraAds.blend = result.view.adsBlend;
    this.cameraAds.fovScale = result.view.adsFovScale;
    this.cameraLookSensScale = result.view.lookSensScale ?? 1;
    if (result.view.scopeSway !== undefined) {
      this.cameraScopeSway.pitch = result.view.scopeSway.pitch;
      this.cameraScopeSway.yaw = result.view.scopeSway.yaw;
    } else {
      this.cameraScopeSway.pitch = 0;
      this.cameraScopeSway.yaw = 0;
    }
    this.cameraScoped = result.view.scopeActive === true;
    this.weaponMoveScale = result.view.moveScale;
    return result;
  }

  /**
   * §28 hook read: the composition's effective carried speed scale for the given base
   * (`CARRY_WALK_SCALE` / `CARRY_RUN_SCALE`), defended here so a bad provider cannot make
   * the player move backwards or faster than a free run. Clamped to (0, 1]; anything
   * non-finite or non-positive falls back to `base`, which is the shipped feel.
   */
  private carrySpeedFor(base: number): number {
    const provided = this.systems.carrySpeedScale?.(base);
    if (provided === undefined || !Number.isFinite(provided) || provided <= 0) return base;
    return Math.min(provided, 1);
  }

  /** The parts a bullet may strike: every loose carryable, as the live box it occupies. */
  private loosePartVolumes(): ReadonlyArray<HitVolume> {
    const manipulation = this.systems.manipulation;
    this.partVolumeList.length = 0;
    if (!manipulation) return this.partVolumeList;

    for (const part of manipulation.snapshots()) {
      if (part.held) continue;
      let volume = this.partVolumes.get(part.id);
      if (volume === undefined) {
        volume = {
          id: part.id,
          kind: 'part',
          min: vec3(),
          max: vec3(),
          obb: {
            center: vec3(),
            halfExtents: vec3(),
            yaw: 0
          }
        };
        this.partVolumes.set(part.id, volume);
      }
      // Authored half extents + live yaw: `min`/`max` hold the rotated bounding box and
      // `obb` carries the true oriented box so bullets never clip empty corners or pass
      // through a turned part's ends.
      rotatedHalfExtents(part.halfExtents, part.yaw, this.scratchHalfExtents);
      volume.min.x = part.center.x - this.scratchHalfExtents.x;
      volume.min.y = part.center.y - this.scratchHalfExtents.y;
      volume.min.z = part.center.z - this.scratchHalfExtents.z;
      volume.max.x = part.center.x + this.scratchHalfExtents.x;
      volume.max.y = part.center.y + this.scratchHalfExtents.y;
      volume.max.z = part.center.z + this.scratchHalfExtents.z;
      volume.obb.center.x = part.center.x;
      volume.obb.center.y = part.center.y;
      volume.obb.center.z = part.center.z;
      volume.obb.halfExtents.x = part.halfExtents.x;
      volume.obb.halfExtents.y = part.halfExtents.y;
      volume.obb.halfExtents.z = part.halfExtents.z;
      volume.obb.yaw = part.yaw;
      this.partVolumeList.push(volume);
    }
    return this.partVolumeList;
  }

  /**
   * No mount composed: aim down the camera's own line from a chest-height muzzle. Only the
   * headless tests and a weapons-on composition without a drawn weapon take this path.
   */
  private fallbackWeaponMount(camera: CameraPoseState, player: PlayerDynamicState): WeaponMount {
    vec3Sub(this.fallbackAim, camera.target, camera.eye);
    vec3Normalize(this.fallbackAim, this.fallbackAim);
    const height = player.crouched ? FALLBACK_MUZZLE_HEIGHT_CROUCHED : FALLBACK_MUZZLE_HEIGHT;
    this.fallbackMuzzle.x = player.position.x;
    this.fallbackMuzzle.y = player.position.y + height;
    this.fallbackMuzzle.z = player.position.z;
    return this.fallbackMount;
  }

  /**
   * Keep the interaction layer's description of every carryable in step with the
   * graph (ARCH §18: kind and verb are authored *data*, but attachment is LMG
   * truth, so the derived description is composed here, in the world).
   *
   * M4 could only *disable* a docked component, because the detach path did not
   * exist yet. M6 flips it to the `attached` kind instead: it stays focusable, and
   * focusing it is exactly how the `DetachPrompt` row of §19 is reached.
   */
  private syncAttachments(): void {
    const snap = this.systems.snap;
    const interaction = this.systems.interaction;
    const manipulation = this.systems.manipulation;
    if (!snap || !interaction || !manipulation) return;

    for (const id of manipulation.carryableIds) {
      const attached = snap.attachedPose(id) !== null;
      if (attached === this.attachedState.get(id)) continue;
      this.attachedState.set(id, attached);
      interaction.setKind(id, attached ? 'attached' : 'loose', attached ? 'Remove' : 'Grab');
      // The focused target just changed meaning: drop focus so the next step
      // re-acquires it with the new kind and verb, never a stale prompt.
      interaction.reset();
    }

    // An occupied socket is no longer an insertion target. §18 ranks socket previews
    // above attached components precisely so a free socket can win a ray; leaving an
    // occupied one focusable would let its stale "Insert" prompt out-rank the part
    // sitting in it and hide the §19 detach affordance.
    for (const socketId of snap.socketIds) {
      const free = !snap.isSocketOccupied(socketId);
      if (free === this.socketFreeState.get(socketId)) continue;
      this.socketFreeState.set(socketId, free);
      interaction.setEnabled(socketId, free);
      interaction.reset();
    }
  }

  /**
   * Direct input-state clear (blur / visibility loss). The manipulation layer is
   * suspended too: a held object is released at its last valid pose and play
   * resumes in Exploration (EC-BRN-05), never mid-hold with stale latches.
   */
  clearInput(): void {
    this.systems.manipulation?.suspend();
    this.manipulationContextActive = false;
    // The trigger and aim stance are not held through a blur either.
    this.systems.weapons?.suspend();
    this.pendingRecoil.pitch = 0;
    this.pendingRecoil.yaw = 0;
    this.cameraAds.blend = 0;
    this.cameraAds.fovScale = 1;
    this.cameraLookSensScale = 1;
    this.cameraScopeSway.pitch = 0;
    this.cameraScopeSway.yaw = 0;
    this.cameraScoped = false;
    this.weaponMoveScale = 1;
    // Both the input and interaction contexts return to Exploration: play resumes
    // in the base context with no held object and no stale one-shot latches.
    this.systems.interaction?.setContext('Exploration');
    this.systems.interaction?.reset();
    this.systems.input.setContext('Exploration');
    this.systems.input.clearSnapshot();
  }
}
