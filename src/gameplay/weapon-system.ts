/**
 * L2 — weapons (16/10/2026 weapons pass).
 *
 * The runtime owner of everything the player's weapon is doing: which slot is up, what is
 * in the magazine, whether the trigger is cycling, how far the aim has drifted, and where
 * every bullet currently in flight is. It owns **runtime** state only — nothing here is
 * saved, and nothing here can touch the Logical Machine Graph (SHOOTING-MECHANIC §5.1: a
 * shot may never attach, detach, validate or complete anything; a bullet can only report
 * *what it hit*).
 *
 * ## Shape of the thing
 *
 * ARCH §20's model, extended exactly one step. The world is still static colliders plus
 * kinematic carries; a bullet is the first object in the game with a *free* velocity, so it
 * is simulated the way §20.3 says everything else must be: fixed-step, swept (a 300 m/s
 * bullet travels 10 m in one 30 Hz step, so a point test would tunnel through the world
 * entirely — a segment sweep cannot), clamped to a fixed pool, and deterministic. There is
 * no `Math.random()` in this file: spread and recoil are authored patterns walked by index.
 *
 * ## Why the port's `castRay` is not the whole story
 *
 * `PhysicsPort.castRay` hits **static** colliders only — carryable colliders are
 * deliberately excluded from it (see the port). A bullet therefore asks two questions per
 * step and takes the nearer answer: the world ray, and a segment test against the *hit
 * volumes* the caller supplies (loose parts from the manipulation layer, range targets from
 * the level). That keeps the port unchanged and still lets a shot stop on a crate.
 *
 * ## Ownership
 *
 * - `WeaponSystem` owns slots, ammo, timers, bloom, the projectile pool and its counters.
 * - The **camera rig** owns its pose, so recoil leaves here as a one-step *impulse*
 *   (`recoilKick`); the rig accumulates and recovers it (ARCH §12.1's single-writer rule).
 * - The **player controller** owns locomotion, so ADS/crouch speed is published as a
 *   `moveScale` the composition multiplies into the player step.
 * - Presentation (tracers, flashes, sound, HUD) is an L4 concern and never reads back.
 */

import {
  vec3,
  vec3Copy,
  vec3Cross,
  vec3Normalize,
  vec3Sanitize,
  vec3Set,
  type Vec3
} from '../core/vec3.ts';
import type { PhysicsPort } from '../ports/physics-port.ts';
import {
  FIRE_MODE_LABEL,
  KNIFE_SPEC,
  MAG_MOD_ORDER,
  MAG_MOD_SPECS,
  SCOPE_ORDER,
  SCOPE_SPECS,
  SPREAD_PATTERN,
  WEAPON_CLASS_LABEL,
  weaponDefinitionOf,
  type FireMode,
  type MagModKind,
  type ScopeKind,
  type WeaponClass,
  type WeaponDefinition
} from '../data/weapons.ts';

/**
 * Yaw-rotated box data matching `src/core/geometry.ts` (Three.js `rotation.y = yaw`).
 */
export interface HitVolumeObb {
  readonly center: Vec3;
  readonly halfExtents: Vec3;
  readonly yaw: number;
}

/**
 * A volume a bullet can strike that the physics port's static ray cannot name: a loose part
 * (owned by the manipulation layer) or a range target (owned by the level). The caller
 * resolves ids to world boxes; this system only tests and reports.
 */
export interface HitVolume {
  readonly id: string;
  readonly kind: 'part' | 'target';
  readonly min: Vec3;
  readonly max: Vec3;
  /** Optional yaw-rotated footprint; when set, bullets test the true OBB instead of `min`/`max`. */
  readonly obb?: HitVolumeObb;
}

export interface WeaponStepInput {
  /** Left mouse button pressed this step (an edge: what a semi-auto weapon fires on). */
  readonly firePressed: boolean;
  /** Left mouse button held this step (what an automatic weapon cycles on). */
  readonly fireHeld: boolean;
  /** Right mouse button held: aim down sights. */
  readonly ads: boolean;
  /** `R` edge. */
  readonly reload: boolean;
  /** `B` edge: cycle the current weapon's fire mode. */
  readonly fireModeNext: boolean;
  /** v5.3.0 optional tactical combat edges/states. */
  readonly scopeCycle?: boolean | undefined;
  readonly magCycle?: boolean | undefined;
  readonly holdBreath?: boolean | undefined;
  readonly melee?: boolean | undefined;
  /** `Q` edge: move to the next slot. */
  readonly switchNext: boolean;
  /** Digit key this step as a 0-based slot, or null. */
  readonly slot: number | null;
  /** Stance facts (the player controller's own state, read-only here). */
  readonly crouched: boolean;
  /** v4.0.0: optional prone stance for tighter spread/recoil stability. */
  readonly prone?: boolean | undefined;
  /** True while the player is supported; an airborne shot blooms like a moving one. */
  readonly grounded: boolean;
  /** Horizontal speed, m/s. */
  readonly speed: number;
  /** The player's walk speed, so "moving" is a fraction rather than a raw number. */
  readonly walkSpeed: number;
  /** World point bullets leave from (the composition resolves it from the drawn weapon). */
  readonly muzzle: Vec3;
  /** Normalised aim direction the composition already converged on the reticle. */
  readonly aimDirection: Vec3;
  /** Part/target boxes a bullet may strike (see the file header). */
  readonly hitVolumes: ReadonlyArray<HitVolume>;
}

/** One trigger pull: the round the player asked for, and where it went. */
export interface WeaponShot {
  readonly bulletId?: number;
  readonly weaponId: string;
  readonly weaponClass: WeaponClass;
  /** 1-based index within the current spray (resets when the trigger is released). */
  readonly index: number;
  readonly origin: Vec3;
  readonly direction: Vec3;
  /** Cone radius this round was fired with, radians. */
  readonly spread: number;
}

export interface WeaponImpact {
  readonly bulletId?: number;
  readonly weaponId: string;
  readonly weaponClass: WeaponClass;
  /** Where the bullet came from — enough for the L4 tracer to draw its own segment. */
  readonly origin: Vec3;
  readonly point: Vec3;
  readonly normal: Vec3;
  /** The volume struck, or null for static world geometry. */
  readonly hitId: string | null;
  readonly hitKind: 'world' | 'part' | 'target';
  readonly distance: number;
}

/** The HUD/renderer read model. Read-only semantics: consumers must treat it as frozen. */
export interface WeaponView {
  readonly weaponId: string;
  readonly name: string;
  readonly weaponClass: WeaponClass;
  readonly classLabel: string;
  readonly activeSlot: number;
  readonly slotCount: number;
  readonly slotNames: ReadonlyArray<string>;
  readonly magazine: number;
  readonly magazineSize: number;
  readonly reserve: number;
  readonly fireMode: FireMode;
  readonly fireModeLabel: string;
  readonly canCycleFireMode: boolean;
  readonly reloading: boolean;
  /** 0…1 while reloading, 0 otherwise. */
  readonly reloadProgress: number;
  readonly swapping: boolean;
  readonly adsBlend: number;
  /** Field-of-view multiplier at full aim — the camera rig reads it (it owns the lens). */
  readonly adsFovScale: number;
  /** Current cone radius in radians — what the crosshair's gap is drawn from. */
  readonly spread: number;
  /** False while the weapon cannot fire (empty, reloading, or still coming up). */
  readonly canFire: boolean;
  /** Locomotion multiplier the player step applies (ADS slows the walk). */
  readonly moveScale: number;
  readonly liveBullets: number;
  /** v5.3.0 optional scope/mag/knife/sway read model. */
  readonly scope?: ScopeKind;
  readonly scopeActive?: boolean;
  readonly holdingBreath?: boolean;
  readonly lookSensScale?: number;
  readonly scopeSway?: { readonly pitch: number; readonly yaw: number };
  readonly magMod?: MagModKind;
  readonly meleeActive?: boolean;
  readonly meleeProgress?: number;
}

export interface WeaponStepResult {
  readonly shots: ReadonlyArray<WeaponShot>;
  readonly impacts: ReadonlyArray<WeaponImpact>;
  readonly reloadStarted: boolean;
  readonly reloadFinished: boolean;
  readonly switchedTo: number | null;
  readonly fireModeChanged: FireMode | null;
  readonly scopeChanged?: ScopeKind | null;
  readonly magModChanged?: MagModKind | null;
  readonly meleeStarted?: boolean;
  readonly meleeActive?: boolean;
  /** A trigger pull that could not fire, and why (the honest answer to a dead trigger). */
  readonly refused: 'empty' | 'reloading' | 'swapping' | 'cooldown' | null;
  /**
   * One-step camera impulse, radians. The rig owns the accumulator and the recovery
   * (ARCH §12.1), so this is a request, not a pose write.
   */
  readonly recoilKick: { readonly pitch: number; readonly yaw: number };
  readonly view: WeaponView;
}

export interface WeaponStats {
  readonly shotsFired: number;
  readonly roundsSpent: number;
  readonly reloads: number;
  readonly switches: number;
  readonly impacts: number;
  readonly liveBullets: number;
  /** Highest simultaneous live bullets seen — the pool's real high-water mark. */
  readonly poolPeak: number;
  /** Bullets the pool refused to spawn because it was full (must stay 0 in practice). */
  readonly poolDrops: number;
}

export interface WeaponTuning {
  /** Fixed pool capacity. A shotgun's 8 pellets fit several times over. */
  readonly poolSize: number;
  /** Rate (1/s) the aiming stance blends in and out. */
  readonly adsBlendRate: number;
  /** Bloom added by a *crouched* shot vs a standing one (multiplier). */
  readonly crouchBloomScale: number;
}

export const DEFAULT_WEAPON_TUNING: WeaponTuning = {
  poolSize: 96,
  adsBlendRate: 9,
  crouchBloomScale: 0.6
};

interface SlotState {
  readonly definition: WeaponDefinition;
  magazine: number;
  reserve: number;
}

interface Bullet {
  active: boolean;
  bulletId: number;
  readonly position: Vec3;
  readonly velocity: Vec3;
  /** Origin kept per bullet so an impact can draw its own tracer. */
  readonly origin: Vec3;
  travelled: number;
  drop: number;
  range: number;
  weaponId: string;
  weaponClass: WeaponClass;
}

/** A read model mutated in place; the public surface is the readonly `WeaponView`. */
interface MutableView {
  weaponId: string;
  name: string;
  weaponClass: WeaponClass;
  classLabel: string;
  activeSlot: number;
  slotCount: number;
  slotNames: ReadonlyArray<string>;
  magazine: number;
  magazineSize: number;
  reserve: number;
  fireMode: FireMode;
  fireModeLabel: string;
  canCycleFireMode: boolean;
  reloading: boolean;
  reloadProgress: number;
  swapping: boolean;
  adsBlend: number;
  adsFovScale: number;
  spread: number;
  canFire: boolean;
  moveScale: number;
  liveBullets: number;
  scope: ScopeKind;
  scopeActive: boolean;
  holdingBreath: boolean;
  lookSensScale: number;
  scopeSway: { pitch: number; yaw: number };
  magMod: MagModKind;
  meleeActive: boolean;
  meleeProgress: number;
}

/** A box entry test's answer: distance along the segment, plus the face that was crossed. */
export interface BoxEntry {
  readonly distance: number;
  readonly axis: 'x' | 'y' | 'z';
  /** +1 when the face points along the axis, −1 against it. */
  readonly sign: number;
}

/** Result of a segment/oriented-box entry test: metres along the segment and world outward normal. */
export interface OrientedBoxEntry {
  readonly distance: number;
  readonly normal: Vec3;
}

const EMPTY_SHOTS: ReadonlyArray<WeaponShot> = [];
const EMPTY_IMPACTS: ReadonlyArray<WeaponImpact> = [];
const ZERO_RECOIL = { pitch: 0, yaw: 0 };
const ORIGIN_FALLBACK = vec3();
const PRONE_STABILITY_SCALE = 0.55;

export class WeaponSystem {
  private readonly physics: PhysicsPort;
  private readonly tuning: WeaponTuning;
  private readonly slots: SlotState[];
  private readonly bullets: Bullet[];
  private readonly slotNames: ReadonlyArray<string>;
  private readonly view: MutableView;
  private readonly canHolster: boolean;
  private isHolstered: boolean;

  private activeSlot = 0;
  private fireModeIndex = 0;
  private scopeIndex = 0;
  private magModIndex = 0;
  private swayClock = 0;
  private holdingBreath = false;
  private meleeTimer = 0;
  private meleeCooldown = 0;
  private readonly meleeHitIds = new Set<string>();
  /** Counts down between rounds; ≤ 0 means the weapon may fire. */
  private fireCooldown = 0;
  private swapTimer = 0;
  private reloadTimer = 0;
  private reloadDuration = 0;
  private reloading = false;
  /** Rounds still owed to a burst the player has already asked for. */
  private burstRemaining = 0;
  private adsBlend = 0;
  /** Extra cone above the weapon's base, grown per shot and bled off over time. */
  private bloom = 0;
  /** Index into the recoil pattern *and* the spread walk: one spray, one walk. */
  private patternIndex = 0;
  private triggerHeldLastStep = false;
  /** This step's stance-scaled recoil, written by `fireShot` and read by `step`. */
  private kickPitch = 0;
  private kickYaw = 0;

  // Scratch (no per-step allocation in the hot path).
  private readonly scratchRight = vec3();
  private readonly scratchUp = vec3(0, 1, 0);
  private readonly scratchForward = vec3();
  private readonly scratchSegment = vec3();
  /** The same sweep as a unit vector, so the box test's distances come back in metres. */
  private readonly scratchUnitSegment = vec3();
  private readonly scratchNormal = vec3();

  private shotsFired = 0;
  private roundsSpent = 0;
  private reloads = 0;
  private switches = 0;
  private impacts = 0;
  private poolPeak = 0;
  private poolDrops = 0;
  private activeBulletCount = 0;
  private nextBulletId = 1;

  constructor(
    physics: PhysicsPort,
    definitions: ReadonlyArray<WeaponDefinition>,
    loadout: ReadonlyArray<string>,
    tuning: Partial<WeaponTuning> = {},
    options: { canHolster?: boolean } = {}
  ) {
    this.physics = physics;
    this.tuning = { ...DEFAULT_WEAPON_TUNING, ...tuning };
    this.canHolster = options.canHolster === true;
    this.isHolstered = this.canHolster;

    this.slots = [];
    for (const id of loadout) {
      const definition =
        definitions.find((entry) => entry.id === id) ?? weaponDefinitionOf(id) ?? null;
      if (definition === null) {
        // A loadout naming a weapon the table does not hold is a content bug, not a crash:
        // the slot is skipped and the game keeps a working weapon list (R-9's shape).
        console.warn(`[weapons] loadout entry has no definition: ${id}`);
        continue;
      }
      this.slots.push({
        definition,
        magazine: definition.magazineSize,
        reserve: definition.reserveAmmo
      });
    }
    if (this.slots.length === 0) {
      throw new Error('WeaponSystem: the loadout resolved to no usable weapons');
    }

    this.bullets = [];
    for (let index = 0; index < this.tuning.poolSize; index += 1) {
      this.bullets.push({
        active: false,
        bulletId: 0,
        position: vec3(),
        velocity: vec3(),
        origin: vec3(),
        travelled: 0,
        drop: 0,
        range: 0,
        weaponId: '',
        weaponClass: 'ar'
      });
    }

    this.slotNames = this.slots.map((entry) => entry.definition.name);
    const first = this.definition;
    this.view = {
      weaponId: first.id,
      name: first.name,
      weaponClass: first.class,
      classLabel: WEAPON_CLASS_LABEL[first.class],
      activeSlot: 0,
      slotCount: this.slots.length,
      slotNames: this.slotNames,
      magazine: this.slot().magazine,
      magazineSize: first.magazineSize,
      reserve: this.slot().reserve,
      fireMode: this.fireMode,
      fireModeLabel: FIRE_MODE_LABEL[this.fireMode],
      canCycleFireMode: first.fireModes.length > 1,
      reloading: false,
      reloadProgress: 0,
      swapping: false,
      adsBlend: 0,
      adsFovScale: first.adsFovScale,
      spread: first.spread.base,
      canFire: true,
      moveScale: 1,
      liveBullets: 0,
      scope: '1x',
      scopeActive: false,
      holdingBreath: false,
      lookSensScale: 1,
      scopeSway: { pitch: 0, yaw: 0 },
      magMod: 'stock',
      meleeActive: false,
      meleeProgress: 0
    };
  }

  /** The slot currently held. */
  get definition(): WeaponDefinition {
    return this.slot().definition;
  }

  get activeSlotIndex(): number {
    return this.activeSlot;
  }

  get holstered(): boolean {
    return this.isHolstered;
  }

  get currentScope(): ScopeKind {
    return SCOPE_ORDER[this.scopeIndex] ?? '1x';
  }

  get currentMagMod(): MagModKind {
    return MAG_MOD_ORDER[this.magModIndex] ?? 'stock';
  }

  get isMeleeActive(): boolean {
    return this.meleeTimer > 0;
  }

  get meleeSweepActive(): boolean {
    if (this.meleeTimer <= 0) return false;
    const elapsed = KNIFE_SPEC.durationSec - this.meleeTimer;
    return elapsed >= KNIFE_SPEC.activeStartSec && elapsed <= KNIFE_SPEC.activeEndSec;
  }

  get meleeHitSet(): Set<string> {
    return this.meleeHitIds;
  }

  effectiveMagazineSize(def: WeaponDefinition = this.definition): number {
    const spec = MAG_MOD_SPECS[this.currentMagMod];
    return Math.max(1, Math.ceil(def.magazineSize * spec.capScale));
  }

  /** True while a reload is running (the HUD's progress bar reads it). */
  get isReloading(): boolean {
    return this.reloading;
  }

  /** Live bullets in flight (O(1) tracked counter; pool stays bounded). */
  get liveBullets(): number {
    return this.activeBulletCount;
  }

  stats(): WeaponStats {
    return {
      shotsFired: this.shotsFired,
      roundsSpent: this.roundsSpent,
      reloads: this.reloads,
      switches: this.switches,
      impacts: this.impacts,
      liveBullets: this.liveBullets,
      poolPeak: this.poolPeak,
      poolDrops: this.poolDrops
    };
  }

  /** Current read model without stepping (the HUD/renderer read this between steps). */
  snapshot(): WeaponView {
    this.refreshView();
    return this.view;
  }

  /**
   * Select a slot directly (a digit key). Returns true when the slot exists *and* changed;
   * a switch costs `swapTime` before the weapon will fire, which is what makes swapping
   * during a fight a decision rather than a detail.
   */
  selectSlot(index: number): boolean {
    if (!Number.isInteger(index) || index < 0 || index >= this.slots.length) return false;
    if (this.canHolster && this.isHolstered) {
      this.isHolstered = false;
      this.activeSlot = index;
      this.fireModeIndex = 0;
      this.swapTimer = this.definition.swapTime;
      this.cancelReload();
      this.burstRemaining = 0;
      const newCeiling = Math.max(0, this.definition.spread.max - this.definition.spread.base);
      this.bloom = Math.min(this.bloom * 0.5, newCeiling);
      this.patternIndex = 0;
      this.fireCooldown = 0;
      this.switches += 1;
      return true;
    }
    if (index === this.activeSlot) {
      if (!this.canHolster) return false;
      this.isHolstered = true;
      this.swapTimer = 0;
      this.cancelReload();
      this.burstRemaining = 0;
      this.adsBlend = 0;
      this.holdingBreath = false;
      this.meleeTimer = 0;
      this.meleeHitIds.clear();
      this.triggerHeldLastStep = false;
      this.kickPitch = 0;
      this.kickYaw = 0;
      return true;
    }
    this.activeSlot = index;
    this.fireModeIndex = 0;
    this.swapTimer = this.definition.swapTime;
    this.cancelReload();
    this.burstRemaining = 0;
    const newCeiling = Math.max(0, this.definition.spread.max - this.definition.spread.base);
    this.bloom = Math.min(this.bloom * 0.5, newCeiling);
    this.patternIndex = 0;
    this.fireCooldown = 0;
    this.switches += 1;
    return true;
  }

  /** Clear transient input-driven latches (blur / visibility loss) without dropping reload or bullets. */
  suspend(): void {
    this.adsBlend = 0;
    this.burstRemaining = 0;
    this.triggerHeldLastStep = false;
    this.kickPitch = 0;
    this.kickYaw = 0;
    this.refreshView();
  }

  /** Drop every runtime state that must not survive a respawn or a fresh load. */
  reset(): void {
    for (const bullet of this.bullets) bullet.active = false;
    this.activeBulletCount = 0;
    this.swapTimer = 0;
    this.fireCooldown = 0;
    this.cancelReload();
    this.burstRemaining = 0;
    this.bloom = 0;
    this.patternIndex = 0;
    this.adsBlend = 0;
    this.scopeIndex = 0;
    this.magModIndex = 0;
    this.swayClock = 0;
    this.holdingBreath = false;
    this.meleeTimer = 0;
    this.meleeCooldown = 0;
    this.meleeHitIds.clear();
    this.triggerHeldLastStep = false;
    this.kickPitch = 0;
    this.kickYaw = 0;
    this.refreshView();
  }

  step(dt: number, input: WeaponStepInput): WeaponStepResult {
    const clampedDt = Number.isFinite(dt) && dt > 0 && dt <= 0.25 ? dt : 1 / 30;

    // ---- 1. Slot selection (the only thing that outranks the trigger) ----------------
    let switchedTo: number | null = null;
    if (input.slot !== null && this.selectSlot(input.slot)) switchedTo = this.activeSlot;
    if (input.switchNext) {
      const target = this.canHolster && this.isHolstered
        ? this.activeSlot
        : (this.activeSlot + 1) % this.slots.length;
      if (this.selectSlot(target)) switchedTo = this.activeSlot;
    }

    if (this.isHolstered) {
      this.adsBlend = 0;
      this.burstRemaining = 0;
      this.triggerHeldLastStep = false;
      this.kickPitch = 0;
      this.kickYaw = 0;
      if (this.bloom > 0) {
        this.bloom = Math.max(0, this.bloom - this.definition.spread.recovery * clampedDt);
      }
      const impacts = this.stepBullets(clampedDt, input.hitVolumes);
      this.refreshView(input);
      return {
        shots: EMPTY_SHOTS,
        impacts,
        reloadStarted: false,
        reloadFinished: false,
        switchedTo,
        fireModeChanged: null,
        refused: null,
        recoilKick: ZERO_RECOIL,
        view: this.view
      };
    }

    // ---- 2. Fire-mode, scope, mag mod & knife ---------------------------------------
    this.swayClock += clampedDt;
    if (this.meleeCooldown > 0) this.meleeCooldown = Math.max(0, this.meleeCooldown - clampedDt);
    if (this.meleeTimer > 0) this.meleeTimer = Math.max(0, this.meleeTimer - clampedDt);

    let fireModeChanged: FireMode | null = null;
    if (input.fireModeNext && this.definition.fireModes.length > 1) {
      this.fireModeIndex = (this.fireModeIndex + 1) % this.definition.fireModes.length;
      this.burstRemaining = 0;
      fireModeChanged = this.fireMode;
    }

    let scopeChanged: ScopeKind | null = null;
    if (input.scopeCycle === true) {
      this.scopeIndex = (this.scopeIndex + 1) % SCOPE_ORDER.length;
      scopeChanged = this.currentScope;
    }

    let magModChanged: MagModKind | null = null;
    if (input.magCycle === true) {
      this.magModIndex = (this.magModIndex + 1) % MAG_MOD_ORDER.length;
      this.cancelReload();
      // Preserve excess rounds in reserve when shrinking back to stock/quickdraw.
      for (const s of this.slots) {
        const cap = this.effectiveMagazineSize(s.definition);
        if (s.magazine > cap) {
          s.reserve += s.magazine - cap;
          s.magazine = cap;
        }
      }
      magModChanged = this.currentMagMod;
    }

    let meleeStarted = false;
    if (input.melee === true && this.meleeTimer <= 0 && this.meleeCooldown <= 0) {
      this.meleeTimer = KNIFE_SPEC.durationSec;
      this.meleeCooldown = KNIFE_SPEC.cooldownSec;
      this.meleeHitIds.clear();
      this.cancelReload();
      this.burstRemaining = 0;
      meleeStarted = true;
    }

    // ---- 3. Aim stance ---------------------------------------------------------------
    const adsGoal = input.ads && !this.reloading && this.meleeTimer <= 0 ? 1 : 0;
    const adsBlendStep = 1 - Math.exp(-this.tuning.adsBlendRate * clampedDt);
    this.adsBlend += (adsGoal - this.adsBlend) * adsBlendStep;
    if (this.adsBlend < 1e-4) this.adsBlend = 0;
    this.holdingBreath = input.holdBreath === true && this.adsBlend > 0.25 && this.meleeTimer <= 0;

    // ---- 4. Timers -------------------------------------------------------------------
    if (this.swapTimer > 0) this.swapTimer = Math.max(0, this.swapTimer - clampedDt);
    if (this.fireCooldown > 0) {
      this.fireCooldown -= clampedDt;
      if (this.fireCooldown < -clampedDt) this.fireCooldown = -clampedDt;
    } else {
      this.fireCooldown = 0;
    }
    let reloadFinished = false;
    if (this.reloading) {
      this.reloadTimer -= clampedDt;
      if (this.reloadTimer <= 0) reloadFinished = this.finishReload();
    }

    // ---- 5. Reload request -----------------------------------------------------------
    let reloadStarted = false;
    if (input.reload && !this.reloading && this.swapTimer <= 0 && this.meleeTimer <= 0) {
      const slot = this.slot();
      if (slot.magazine < this.effectiveMagazineSize(slot.definition) && slot.reserve > 0) {
        reloadStarted = this.beginReload();
      }
    }

    // ---- 6. The trigger --------------------------------------------------------------
    // Intent first, then readiness: the order matters, because the answer to "nothing
    // happened" has to name the *reason* (`refused`), and an empty magazine is the one
    // refusal the player genuinely caused by pulling a trigger.
    const triggerActive = this.wantsToFire(input);
    if (triggerActive && !this.triggerHeldLastStep) {
      // A fresh pull starts the spray over: the first shot is precise and begins the
      // recoil pattern at its first entry, which is the discipline tap-firing rewards.
      this.patternIndex = 0;
    }
    this.triggerHeldLastStep = triggerActive || input.fireHeld || input.firePressed;

    this.kickPitch = 0;
    this.kickYaw = 0;
    const shots: WeaponShot[] = [];
    let refused: WeaponStepResult['refused'] = null;
    if (triggerActive) {
      if (this.meleeTimer > 0) {
        refused = 'cooldown';
        this.burstRemaining = 0;
      } else if (this.swapTimer > 0) {
        refused = 'swapping';
        this.burstRemaining = 0;
      } else if (this.reloading) {
        refused = 'reloading';
        this.burstRemaining = 0;
      } else if (this.slot().magazine <= 0) {
        refused = 'empty';
        this.burstRemaining = 0;
      } else if (this.fireCooldown > 0) {
        refused = 'cooldown';
      } else {
        this.fireShot(input, shots);
        // Preserve fractional cooldown overshoot (clamped to -clampedDt) so 30 Hz stepping
        // does not systematically quantize authored RPM downward.
        this.fireCooldown = Math.max(-clampedDt, this.fireCooldown) + 60 / Math.max(this.definition.rpm, 1);
      }
    }

    // Bloom recovers only while the trigger is quiet, so sustained fire keeps its cost.
    if (shots.length === 0) {
      const recovery = this.definition.spread.recovery * clampedDt;
      if (this.bloom > 0) this.bloom = Math.max(0, this.bloom - recovery);
    }

    // ---- 7. Bullets ------------------------------------------------------------------
    const impacts = this.stepBullets(clampedDt, input.hitVolumes);

    // ---- 8. Report -------------------------------------------------------------------
    this.refreshView(input);
    return {
      shots: shots.length === 0 ? EMPTY_SHOTS : shots,
      impacts,
      reloadStarted,
      reloadFinished,
      switchedTo,
      fireModeChanged,
      scopeChanged,
      magModChanged,
      meleeStarted,
      meleeActive: this.meleeSweepActive,
      refused,
      recoilKick:
        this.kickPitch === 0 && this.kickYaw === 0
          ? ZERO_RECOIL
          : { pitch: this.kickPitch, yaw: this.kickYaw },
      view: this.view
    };
  }

  // ---------------------------------------------------------------------------------
  // Firing
  // ---------------------------------------------------------------------------------

  private get fireMode(): FireMode {
    const modes = this.definition.fireModes;
    return modes[this.fireModeIndex] ?? modes[0] ?? 'single';
  }

  /** Is the trigger asking for a round right now? (Intent only — readiness is checked next.) */
  private wantsToFire(input: WeaponStepInput): boolean {
    const mode = this.fireMode;
    if (mode === 'auto') return input.fireHeld || input.firePressed;
    if (mode === 'burst') {
      if (input.firePressed) {
        this.burstRemaining = Math.max(this.burstRemaining, this.definition.burstCount ?? 3);
      }
      return this.burstRemaining > 0;
    }
    return input.firePressed;
  }

  private fireShot(input: WeaponStepInput, out: WeaponShot[]): void {
    const definition = this.definition;
    const slot = this.slot();
    slot.magazine -= 1;
    this.shotsFired += 1;
    if (this.burstRemaining > 0) this.burstRemaining -= 1;

    const spread = this.currentSpread(input);
    const index = this.patternIndex + 1;

    // Aim basis: a small-angle tilt of the converged aim direction, so the cone is a real
    // cone in world space rather than a yaw/pitch pair that would skew near the poles.
    // Always re-seed scratchUp from world up (with a horizontal fallback at zenith/nadir)
    // so prior shots never poison or twist the basis.
    vec3Copy(this.scratchForward, input.aimDirection);
    vec3Normalize(this.scratchForward, this.scratchForward);
    if (Math.abs(this.scratchForward.y) > 0.99) {
      vec3Set(this.scratchUp, 0, 0, 1);
    } else {
      vec3Set(this.scratchUp, 0, 1, 0);
    }
    vec3Cross(this.scratchRight, this.scratchUp, this.scratchForward);
    vec3Normalize(this.scratchRight, this.scratchRight);
    vec3Cross(this.scratchUp, this.scratchForward, this.scratchRight);
    vec3Normalize(this.scratchUp, this.scratchUp);

    const pellets = Math.max(1, Math.floor(definition.pellets));
    const bulletId = this.nextBulletId++;
    let centre: Vec3 = input.aimDirection;
    let rounds = 0;
    for (let pellet = 0; pellet < pellets; pellet += 1) {
      const walk = this.patternIndex + pellet;
      const entry = SPREAD_PATTERN[walk % SPREAD_PATTERN.length] ?? { x: 0, y: 0 };
      const offsetX = entry.x * spread;
      const offsetY = entry.y * spread;
      const direction = vec3(
        this.scratchForward.x + this.scratchRight.x * offsetX + this.scratchUp.x * offsetY,
        this.scratchForward.y + this.scratchRight.y * offsetX + this.scratchUp.y * offsetY,
        this.scratchForward.z + this.scratchRight.z * offsetX + this.scratchUp.z * offsetY
      );
      vec3Normalize(direction, direction);
      if (pellet === 0) centre = direction;
      if (this.spawnBullet(definition, input.muzzle, direction, bulletId)) rounds += 1;
    }
    this.roundsSpent += rounds;

    // --- recoil: the pattern's next entry, scaled by stance ---------------------------
    const pattern = definition.recoilPattern;
    const step = pattern[this.patternIndex % Math.max(pattern.length, 1)] ?? { pitch: 0, yaw: 0 };
    const postureRecoil = input.prone ? PRONE_STABILITY_SCALE : input.crouched ? definition.crouchRecoilScale : 1;
    const stanceScale = (1 + (definition.adsRecoilScale - 1) * this.adsBlend) * postureRecoil;
    this.kickPitch = step.pitch * stanceScale;
    this.kickYaw = step.yaw * stanceScale;

    // --- bloom ------------------------------------------------------------------------
    const bloomScale = input.prone ? PRONE_STABILITY_SCALE : input.crouched ? this.tuning.crouchBloomScale : 1;
    const ceiling = Math.max(0, definition.spread.max - definition.spread.base);
    this.bloom = Math.min(ceiling, this.bloom + definition.spread.perShot * bloomScale);
    this.patternIndex += 1;

    out.push({
      bulletId,
      weaponId: definition.id,
      weaponClass: definition.class,
      index,
      origin: { x: input.muzzle.x, y: input.muzzle.y, z: input.muzzle.z },
      direction: { x: centre.x, y: centre.y, z: centre.z },
      spread
    });
  }

  /** The cone radius right now: base + bloom + movement, scaled by stance. */
  private currentSpread(input: WeaponStepInput): number {
    const definition = this.definition;
    const movingRatio = Math.min(1, Math.max(0, input.speed / Math.max(input.walkSpeed, 0.01)));
    const airborne = input.grounded ? 0 : 1;
    const movement = definition.spread.move * Math.max(movingRatio, airborne * 0.8);
    const raw = definition.spread.base + this.bloom + movement;
    const adsScale = 1 + (definition.adsSpreadScale - 1) * this.adsBlend;
    const postureScale = input.prone ? PRONE_STABILITY_SCALE : input.crouched ? definition.crouchSpreadScale : 1;
    return raw * adsScale * postureScale;
  }

  // ---------------------------------------------------------------------------------
  // Ammo
  // ---------------------------------------------------------------------------------

  private beginReload(): boolean {
    const slot = this.slot();
    const empty = slot.magazine <= 0;
    const reloadScale = MAG_MOD_SPECS[this.currentMagMod].reloadScale;
    this.reloading = true;
    this.reloadDuration = (empty ? slot.definition.reloadEmptyTime : slot.definition.reloadTime) * reloadScale;
    this.reloadTimer = this.reloadDuration;
    this.burstRemaining = 0;
    this.reloads += 1;
    return true;
  }

  private finishReload(): boolean {
    const slot = this.slot();
    this.reloading = false;
    this.reloadTimer = 0;
    this.reloadDuration = 0;
    const needed = this.effectiveMagazineSize(slot.definition) - slot.magazine;
    const taken = Math.min(needed, slot.reserve);
    slot.magazine += taken;
    slot.reserve -= taken;
    return true;
  }

  private cancelReload(): void {
    this.reloading = false;
    this.reloadTimer = 0;
    this.reloadDuration = 0;
  }

  // ---------------------------------------------------------------------------------
  // Projectiles
  // ---------------------------------------------------------------------------------

  private spawnBullet(definition: WeaponDefinition, origin: Vec3, direction: Vec3, bulletId: number): boolean {
    for (const bullet of this.bullets) {
      if (bullet.active) continue;
      bullet.active = true;
      bullet.bulletId = bulletId;
      vec3Sanitize(bullet.origin, origin, ORIGIN_FALLBACK);
      vec3Copy(bullet.position, bullet.origin);
      bullet.velocity.x = direction.x * definition.bulletSpeed;
      bullet.velocity.y = direction.y * definition.bulletSpeed;
      bullet.velocity.z = direction.z * definition.bulletSpeed;
      bullet.travelled = 0;
      bullet.drop = definition.bulletDrop;
      bullet.range = definition.range;
      bullet.weaponId = definition.id;
      bullet.weaponClass = definition.class;
      this.activeBulletCount += 1;
      if (this.activeBulletCount > this.poolPeak) this.poolPeak = this.activeBulletCount;
      return true;
    }
    // The pool is a budget, not a hope: a full pool reports the drop instead of growing.
    this.poolDrops += 1;
    return false;
  }

  private stepBullets(
    dt: number,
    volumes: ReadonlyArray<HitVolume>
  ): ReadonlyArray<WeaponImpact> {
    if (this.activeBulletCount === 0) return EMPTY_IMPACTS;
    let impacts: WeaponImpact[] | null = null;
    for (const bullet of this.bullets) {
      if (!bullet.active) continue;

      const remainingRange = bullet.range - bullet.travelled;
      if (!(remainingRange > 0)) {
        bullet.active = false;
        this.activeBulletCount -= 1;
        continue;
      }

      bullet.velocity.y -= bullet.drop * dt;
      const segmentX = bullet.velocity.x * dt;
      const segmentY = bullet.velocity.y * dt;
      const segmentZ = bullet.velocity.z * dt;
      const segmentLength = Math.hypot(segmentX, segmentY, segmentZ);
      if (!Number.isFinite(segmentLength) || segmentLength <= 1e-6) {
        bullet.active = false;
        this.activeBulletCount -= 1;
        continue;
      }
      const maxCheckDistance = Math.min(segmentLength, remainingRange);
      vec3Set(this.scratchSegment, segmentX, segmentY, segmentZ);
      vec3Set(
        this.scratchUnitSegment,
        segmentX / segmentLength,
        segmentY / segmentLength,
        segmentZ / segmentLength
      );

      // 1. World (prefer castRayDynamic so moved/carried crates stop rounds too).
      const worldHit = this.physics.castRayDynamic
        ? this.physics.castRayDynamic(bullet.position, this.scratchSegment, maxCheckDistance)
        : this.physics.castRay(bullet.position, this.scratchSegment, maxCheckDistance);
      let bestDistance = worldHit === null ? maxCheckDistance : worldHit.distance;
      let bestNormal: Vec3 | null = worldHit === null ? null : worldHit.normal;
      let bestVolume: HitVolume | null = null;

      // 2. Volumes: loose parts and range targets. When `castRayDynamic` answered step 1,
      //    a named volume sitting on the exact same carryable ties it in distance — let the
      //    named volume win within 1 mm so `hitKind: 'part'` and `hitId` are preserved.
      //    When static `castRay` answered step 1 (or an earlier volume already won), strict `<`
      //    preserves static world geometry and the earlier volume on exact-distance ties.
      const tieEpsilon = this.physics.castRayDynamic ? 1e-3 : 0;
      for (const volume of volumes) {
        const allowTie = bestNormal !== null && bestVolume === null && tieEpsilon > 0;
        const volumeMaxDistance = allowTie ? bestDistance + tieEpsilon : bestDistance;
        if (volume.obb !== undefined) {
          const hitDistance = segmentOrientedBoxEntryInto(
            bullet.position,
            this.scratchUnitSegment,
            volume.obb,
            volumeMaxDistance,
            OBB_CANDIDATE_NORMAL
          );
          if (
            hitDistance === null ||
            (bestNormal !== null &&
              (allowTie ? hitDistance > bestDistance + tieEpsilon : hitDistance >= bestDistance))
          ) continue;
          bestDistance = hitDistance;
          bestVolume = volume;
          vec3Set(
            this.scratchNormal,
            OBB_CANDIDATE_NORMAL.x,
            OBB_CANDIDATE_NORMAL.y,
            OBB_CANDIDATE_NORMAL.z
          );
          bestNormal = this.scratchNormal;
          continue;
        }
        const hit = segmentBoxEntry(
          bullet.position,
          this.scratchUnitSegment,
          volume,
          volumeMaxDistance
        );
        if (
          hit === null ||
          (bestNormal !== null &&
            (allowTie ? hit.distance > bestDistance + tieEpsilon : hit.distance >= bestDistance))
        ) continue;
        bestDistance = hit.distance;
        bestVolume = volume;
        const sign = hit.sign;
        vec3Set(
          this.scratchNormal,
          hit.axis === 'x' ? sign : 0,
          hit.axis === 'y' ? sign : 0,
          hit.axis === 'z' ? sign : 0
        );
        bestNormal = this.scratchNormal;
      }

      if (bestNormal !== null) {
        if (impacts === null) impacts = [];
        impacts.push({
          bulletId: bullet.bulletId,
          weaponId: bullet.weaponId,
          weaponClass: bullet.weaponClass,
          origin: { x: bullet.origin.x, y: bullet.origin.y, z: bullet.origin.z },
          point: {
            x: bullet.position.x + (segmentX / segmentLength) * bestDistance,
            y: bullet.position.y + (segmentY / segmentLength) * bestDistance,
            z: bullet.position.z + (segmentZ / segmentLength) * bestDistance
          },
          normal: { x: bestNormal.x, y: bestNormal.y, z: bestNormal.z },
          hitId: bestVolume === null ? null : bestVolume.id,
          hitKind: bestVolume === null ? 'world' : bestVolume.kind,
          distance: bestDistance
        });
        this.impacts += 1;
        bullet.active = false;
        this.activeBulletCount -= 1;
        continue;
      }

      // 3. Still flying.
      if (segmentLength >= remainingRange) {
        bullet.active = false;
        this.activeBulletCount -= 1;
        continue;
      }
      bullet.position.x += segmentX;
      bullet.position.y += segmentY;
      bullet.position.z += segmentZ;
      bullet.travelled += segmentLength;
    }
    return impacts === null ? EMPTY_IMPACTS : impacts;
  }

  // ---------------------------------------------------------------------------------
  // Read model
  // ---------------------------------------------------------------------------------

  private slot(): SlotState {
    return this.slots[this.activeSlot] ?? (this.slots[0] as SlotState);
  }

  private refreshView(input?: WeaponStepInput): void {
    const definition = this.definition;
    const slot = this.slot();
    this.view.weaponId = definition.id;
    this.view.name = definition.name;
    this.view.weaponClass = definition.class;
    this.view.classLabel = WEAPON_CLASS_LABEL[definition.class];
    this.view.activeSlot = this.activeSlot;
    this.view.slotCount = this.slots.length;
    this.view.slotNames = this.slotNames;
    const scope = this.currentScope;
    const scopeSpec = SCOPE_SPECS[scope];
    const magMod = this.currentMagMod;
    const magCap = this.effectiveMagazineSize(definition);
    this.view.magazine = slot.magazine;
    this.view.magazineSize = magCap;
    this.view.reserve = slot.reserve;
    this.view.fireMode = this.fireMode;
    this.view.fireModeLabel = FIRE_MODE_LABEL[this.fireMode];
    this.view.canCycleFireMode = definition.fireModes.length > 1;
    this.view.reloading = this.reloading;
    this.view.reloadProgress =
      this.reloading && this.reloadDuration > 0
        ? Math.min(1, Math.max(0, 1 - this.reloadTimer / this.reloadDuration))
        : 0;
    this.view.swapping = this.swapTimer > 0;
    this.view.adsBlend = this.adsBlend;
    this.view.adsFovScale = scopeSpec.adsFovScale ?? definition.adsFovScale;
    this.view.scope = scope;
    this.view.scopeActive = scope !== '1x' && this.adsBlend > 0.35 && this.meleeTimer <= 0;
    this.view.holdingBreath = this.holdingBreath;
    this.view.lookSensScale = this.adsBlend > 0.25 ? scopeSpec.sensScale : 1;
    const swayAmp =
      this.adsBlend > 0.1
        ? scopeSpec.swayAmp * this.adsBlend * (this.holdingBreath ? 0.15 : 1)
        : 0;
    this.view.scopeSway.pitch = swayAmp > 0 ? Math.sin(this.swayClock * 1.9) * swayAmp : 0;
    this.view.scopeSway.yaw = swayAmp > 0 ? Math.cos(this.swayClock * 1.3) * swayAmp * 0.65 : 0;
    this.view.magMod = magMod;
    this.view.meleeActive = this.meleeSweepActive;
    this.view.meleeProgress =
      this.meleeTimer > 0
        ? Math.min(1, Math.max(0, 1 - this.meleeTimer / KNIFE_SPEC.durationSec))
        : 0;
    // Between steps the last *stepped* cone is the honest one; the base cone is only the
    // pre-first-step answer, and even that is a real cone the first shot would use.
    this.view.spread = input === undefined ? this.view.spread : this.currentSpread(input);
    this.view.canFire =
      !this.isHolstered &&
      this.swapTimer <= 0 &&
      !this.reloading &&
      this.meleeTimer <= 0 &&
      slot.magazine > 0;
    this.view.moveScale = 1 + (definition.adsMoveScale - 1) * this.adsBlend;
    this.view.liveBullets = this.liveBullets;
  }
}

/**
 * Slab test: where a segment enters an axis-aligned box, or null when it misses or enters
 * beyond `maxDistance`. A bullet that starts *inside* the box reports 0. Pure,
 * allocation-free, and the only collision code this system owns — the port's own queries
 * cannot see carryables (see the file header).
 *
 * Distances are measured in units of `segment`, so **pass a unit-length segment** to read
 * them as metres — which is what the caller does, because a castRay result and the impact
 * point are both metres (a 165 m/s bullet sweeps 5.5 m per step, so mixing the two units
 * would silently push every part hit to a fraction of where it happened).
 */
export function segmentBoxEntry(
  origin: Vec3,
  segment: Vec3,
  box: { readonly min: Vec3; readonly max: Vec3 },
  maxDistance: number
): BoxEntry | null {
  let enter = 0;
  let exit = maxDistance;
  let axis: 'x' | 'y' | 'z' = 'x';
  let sign = 1;

  for (let axisIndex = 0; axisIndex < 3; axisIndex += 1) {
    const direction = axisIndex === 0 ? segment.x : axisIndex === 1 ? segment.y : segment.z;
    const start = axisIndex === 0 ? origin.x : axisIndex === 1 ? origin.y : origin.z;
    const low = axisIndex === 0 ? box.min.x : axisIndex === 1 ? box.min.y : box.min.z;
    const high = axisIndex === 0 ? box.max.x : axisIndex === 1 ? box.max.y : box.max.z;

    if (!Number.isFinite(direction) || Math.abs(direction) < 1e-9) {
      // Parallel to this slab: either always inside it or never.
      if (start < low || start > high) return null;
      continue;
    }

    const inverse = 1 / direction;
    let near = (low - start) * inverse;
    let far = (high - start) * inverse;
    let nearSign = -1;
    if (near > far) {
      const swap = near;
      near = far;
      far = swap;
      nearSign = 1;
    }
    if (far < exit) exit = far;
    if (near > enter) {
      enter = near;
      axis = axisIndex === 0 ? 'x' : axisIndex === 1 ? 'y' : 'z';
      sign = nearSign;
    }
    if (enter > exit) return null;
  }

  if (enter > maxDistance) return null;
  // Starting inside the box: there is no crossed face, so the answer takes the entry face
  // the slabs agree on (or a stable default) rather than inventing a normal.
  return { distance: Math.max(0, enter), axis, sign: enter === 0 ? 1 : sign };
}

/** Reused input/output scratch for `segmentOrientedBoxEntryInto` (never returned directly). */
const OBB_LOCAL_ORIGIN = vec3();
const OBB_LOCAL_SEGMENT = vec3();
const OBB_LOCAL_BOX = { min: vec3(), max: vec3() };
const OBB_CANDIDATE_NORMAL = vec3();

/** Allocation-free segment vs yaw-rotated box entry test writing world outward normal to `outNormal`. */
function segmentOrientedBoxEntryInto(
  origin: Vec3,
  segment: Vec3,
  obb: HitVolumeObb,
  maxDistance: number,
  outNormal: Vec3
): number | null {
  const dx = origin.x - obb.center.x;
  const dy = origin.y - obb.center.y;
  const dz = origin.z - obb.center.z;
  const cos = Math.cos(obb.yaw);
  const sin = Math.sin(obb.yaw);

  // World -> local: lx = dx·cos − dz·sin, lz = dx·sin + dz·cos.
  OBB_LOCAL_ORIGIN.x = dx * cos - dz * sin;
  OBB_LOCAL_ORIGIN.y = dy;
  OBB_LOCAL_ORIGIN.z = dx * sin + dz * cos;
  OBB_LOCAL_SEGMENT.x = segment.x * cos - segment.z * sin;
  OBB_LOCAL_SEGMENT.y = segment.y;
  OBB_LOCAL_SEGMENT.z = segment.x * sin + segment.z * cos;

  OBB_LOCAL_BOX.min.x = -obb.halfExtents.x;
  OBB_LOCAL_BOX.min.y = -obb.halfExtents.y;
  OBB_LOCAL_BOX.min.z = -obb.halfExtents.z;
  OBB_LOCAL_BOX.max.x = obb.halfExtents.x;
  OBB_LOCAL_BOX.max.y = obb.halfExtents.y;
  OBB_LOCAL_BOX.max.z = obb.halfExtents.z;

  const hit = segmentBoxEntry(OBB_LOCAL_ORIGIN, OBB_LOCAL_SEGMENT, OBB_LOCAL_BOX, maxDistance);
  if (hit === null) return null;

  // Local -> world normal: x maps to (cos, 0, -sin), z maps to (sin, 0, cos).
  const sign = hit.sign;
  if (hit.axis === 'x') {
    outNormal.x = sign * cos;
    outNormal.y = 0;
    outNormal.z = -sign * sin;
  } else if (hit.axis === 'y') {
    outNormal.x = 0;
    outNormal.y = sign;
    outNormal.z = 0;
  } else {
    outNormal.x = sign * sin;
    outNormal.y = 0;
    outNormal.z = sign * cos;
  }
  return hit.distance;
}

/**
 * Segment vs yaw-rotated box entry test. Transforms the segment into the box's local
 * frame (inverse of Three.js `rotation.y = yaw`, matching `src/core/geometry.ts`),
 * delegates to `segmentBoxEntry`, and rotates the hit face normal back to world space.
 * Pass a unit-length `segment` to read `distance` as metres.
 */
export function segmentOrientedBoxEntry(
  origin: Vec3,
  segment: Vec3,
  obb: HitVolumeObb,
  maxDistance: number
): OrientedBoxEntry | null {
  const normal = vec3();
  const distance = segmentOrientedBoxEntryInto(origin, segment, obb, maxDistance, normal);
  if (distance === null) return null;
  return { distance, normal };
}
