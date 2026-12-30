/**
 * L4 — the weapons presenter (ARCH §32.1's "who decides what / who decides how" split, §40
 * `presentation/`).
 *
 * `WeaponSystem` decides *what happened*: a round left the muzzle, a bullet stopped on a
 * wall. This file decides *how long that stays on screen*: tracers, the muzzle flash and the
 * impacts are pooled, aged here, and handed to the render port once per frame. Nothing in
 * this file is read back into logic, and nothing here can attach, detach, validate or
 * complete anything (§5.1 non-negotiable 1) — the presenter's only output is a picture.
 *
 * Two disciplines, both borrowed from the pulse clock and the scanner overlay because they
 * are what keep a shoot-out from costing frames:
 *
 *   1. **Fixed pools, fixed capacity.** A tracer and an impact have an authored lifetime; a
 *      pool that fills drops its oldest entry instead of growing. So "fire forever" costs the
 *      same as "fire once", which is exactly what the plan's budget rule demands and what the
 *      `guns` harness scenario asserts.
 *   2. **Nothing is allocated per step or per frame.** The pools hold pre-built state objects
 *      and the arrays handed to the port are the pools themselves, truncated by `length`.
 *
 * The presenter runs in two halves, like the composer: `step` on the fixed step (so the
 * lifetimes are deterministic and replayable) and `present` once per rendered frame (so the
 * drawn frame matches the interpolation the rest of the frame is using).
 *
 * The port's render states are **read-only views**; these pools are the mutable half and are
 * structurally assignable to them. That split is deliberate — the port promises the renderer
 * cannot write back, and this file is the only writer.
 */

import type { RenderPort } from '../ports/render-port.ts';
import type { Vec3 } from '../core/vec3.ts';
import {
  WEAPON_GRIP_BACK_OFFSET,
  WEAPON_MUZZLE_LEAD,
  resolveVisualMuzzle,
  weaponGripSpecOf
} from '../core/weapon-mount.ts';
import type { WeaponStepResult, WeaponView } from '../gameplay/weapon-system.ts';

/** Presentation tuning. Feel, not content: recorded with the other tuning numbers. */
export interface WeaponEffectsTuning {
  /** Seconds a tracer is drawn for. */
  readonly tracerSeconds: number;
  /** Seconds an impact pulse is drawn for. */
  readonly impactSeconds: number;
  /** Seconds the muzzle flash is drawn for. */
  readonly flashSeconds: number;
  /** Metres a tracer from a shot that hit nothing is drawn out to. */
  readonly missTracerDistance: number;
  readonly maxTracers: number;
  readonly maxImpacts: number;
}

export const DEFAULT_WEAPON_EFFECTS_TUNING: WeaponEffectsTuning = {
  // A tracer is a gesture, not a projectile: at 30 Hz three steps is a visible streak.
  tracerSeconds: 0.1,
  impactSeconds: 0.3,
  flashSeconds: 0.06,
  missTracerDistance: 35,
  maxTracers: 24,
  maxImpacts: 16
};

/**
 * The mutable mirror of one port view. One object per pooled entry, held for the whole
 * session, so handing the port "this frame's tracers" allocates nothing.
 */
interface MutableTracerView {
  readonly from: Vec3;
  readonly to: Vec3;
  strength: number;
}

interface MutableImpactView {
  readonly point: Vec3;
  readonly normal: Vec3;
  strength: number;
}

interface MutableShotEffectsView {
  readonly tracers: MutableTracerView[];
  readonly impacts: MutableImpactView[];
  muzzleFlash: number;
  readonly flashPoint: Vec3;
}

interface MutableWeaponView {
  weaponId: string;
  weaponClass: string;
  adsBlend: number;
  holstered: boolean;
  readonly muzzle: Vec3;
  readonly aimDirection: Vec3;
}

interface TracerEntry {
  readonly from: Vec3;
  readonly to: Vec3;
  readonly view: MutableTracerView;
  remaining: number;
}

interface ImpactEntry {
  readonly view: MutableImpactView;
  remaining: number;
}

export class WeaponEffects {
  private readonly port: RenderPort;
  private readonly tuning: WeaponEffectsTuning;
  private readonly tracers: TracerEntry[] = [];
  private readonly impacts: ImpactEntry[] = [];
  private readonly tracerList: MutableTracerView[] = [];
  private readonly impactList: MutableImpactView[] = [];
  private readonly shotEffects: MutableShotEffectsView;
  private readonly weaponView: MutableWeaponView;
  private readonly visualMuzzleScratch = { x: 0, y: 0, z: 0 };
  private readonly missEndScratch = { x: 0, y: 0, z: 0 };
  private readonly usedImpacts = new Set<number>();
  private flashRemaining = 0;
  /**
   * Last hand-off, so a steady frame writes nothing (the scanner's own discipline).
   * `null` means "nothing handed over yet", so the first frame always sends — which is what
   * clears the port of whatever a previous session left behind. It tracks *both* halves
   * (effects **and** the drawn weapon): a weapon that comes up with no shot fired, or is
   * holstered with no tracer fading, is a real change the port has to hear.
   */
  private lastDrewNothing: boolean | null = null;

  constructor(port: RenderPort, tuning: WeaponEffectsTuning = DEFAULT_WEAPON_EFFECTS_TUNING) {
    this.port = port;
    this.tuning = {
      tracerSeconds:
        Number.isFinite(tuning.tracerSeconds) && tuning.tracerSeconds > 0
          ? tuning.tracerSeconds
          : DEFAULT_WEAPON_EFFECTS_TUNING.tracerSeconds,
      impactSeconds:
        Number.isFinite(tuning.impactSeconds) && tuning.impactSeconds > 0
          ? tuning.impactSeconds
          : DEFAULT_WEAPON_EFFECTS_TUNING.impactSeconds,
      flashSeconds:
        Number.isFinite(tuning.flashSeconds) && tuning.flashSeconds > 0
          ? tuning.flashSeconds
          : DEFAULT_WEAPON_EFFECTS_TUNING.flashSeconds,
      missTracerDistance:
        Number.isFinite(tuning.missTracerDistance) && tuning.missTracerDistance >= 0
          ? tuning.missTracerDistance
          : DEFAULT_WEAPON_EFFECTS_TUNING.missTracerDistance,
      maxTracers:
        Number.isFinite(tuning.maxTracers) && tuning.maxTracers >= 1
          ? Math.floor(tuning.maxTracers)
          : DEFAULT_WEAPON_EFFECTS_TUNING.maxTracers,
      maxImpacts:
        Number.isFinite(tuning.maxImpacts) && tuning.maxImpacts >= 1
          ? Math.floor(tuning.maxImpacts)
          : DEFAULT_WEAPON_EFFECTS_TUNING.maxImpacts
    };

    for (let index = 0; index < this.tuning.maxTracers; index += 1) {
      const from = { x: 0, y: 0, z: 0 };
      const to = { x: 0, y: 0, z: 0 };
      this.tracers.push({ from, to, view: { from, to, strength: 0 }, remaining: 0 });
    }
    for (let index = 0; index < this.tuning.maxImpacts; index += 1) {
      const point = { x: 0, y: 0, z: 0 };
      const normal = { x: 0, y: 0, z: 0 };
      this.impacts.push({ view: { point, normal, strength: 0 }, remaining: 0 });
    }

    this.shotEffects = {
      tracers: this.tracerList,
      impacts: this.impactList,
      muzzleFlash: 0,
      flashPoint: { x: 0, y: 0, z: 0 }
    };
    this.weaponView = {
      weaponId: '',
      weaponClass: '',
      adsBlend: 0,
      holstered: true,
      muzzle: { x: 0, y: 0, z: 0 },
      aimDirection: { x: 0, y: 0, z: -1 }
    };
  }

  /**
   * One fixed step: age the pools, then take this step's shots and impacts. A drawn tracer
   * ends where the bullet actually stopped when there is an impact to name (so the streak
   * agrees with the mark it left), and at the weapon's own reach when it hit nothing.
   */
  step(dt: number, result: WeaponStepResult | null, view: WeaponView | null): void {
    const clampedDt = Number.isFinite(dt) && dt > 0 && dt <= 0.25 ? dt : 1 / 30;

    this.age(clampedDt);

    if (result !== null && view !== null) {
      const impacts = result.impacts;
      const hasShots = result.shots.length > 0;
      const hasImpacts = impacts.length > 0;
      if (hasShots && hasImpacts) this.usedImpacts.clear();
      for (const shot of result.shots) {
        const matchedIndex = hasImpacts ? findMatchingImpact(shot, impacts, this.usedImpacts) : -1;
        const impact = matchedIndex >= 0 ? impacts[matchedIndex] ?? null : null;
        if (matchedIndex >= 0) this.usedImpacts.add(matchedIndex);
        let end: Vec3;
        if (impact === null) {
          this.missEndScratch.x = shot.origin.x + shot.direction.x * this.tuning.missTracerDistance;
          this.missEndScratch.y = shot.origin.y + shot.direction.y * this.tuning.missTracerDistance;
          this.missEndScratch.z = shot.origin.z + shot.direction.z * this.tuning.missTracerDistance;
          end = this.missEndScratch;
        } else {
          end = impact.point;
        }
        const shotWeaponId = shot.weaponId || view.weaponId;
        const shotGrip = weaponGripSpecOf(shotWeaponId);
        const shotRearBack =
          shotGrip !== null ? WEAPON_MUZZLE_LEAD - shotGrip.rearForward : WEAPON_GRIP_BACK_OFFSET;
        const visualOrigin = resolveVisualMuzzle(
          shot.origin,
          shot.direction,
          shotWeaponId,
          this.visualMuzzleScratch,
          shotRearBack
        );
        this.addTracer(visualOrigin, end);
      }
      for (const impact of impacts) {
        this.addImpact(impact.point, impact.normal);
      }
      if (hasShots) {
        const firstShot = result.shots[0]!;
        const flashWeaponId = firstShot.weaponId || view.weaponId;
        const flashGrip = weaponGripSpecOf(flashWeaponId);
        const flashRearBack =
          flashGrip !== null ? WEAPON_MUZZLE_LEAD - flashGrip.rearForward : WEAPON_GRIP_BACK_OFFSET;
        this.flashRemaining = this.tuning.flashSeconds;
        resolveVisualMuzzle(
          firstShot.origin,
          firstShot.direction,
          flashWeaponId,
          this.shotEffects.flashPoint,
          flashRearBack
        );
      }
    }

    this.weaponView.weaponId = view?.weaponId ?? '';
    this.weaponView.weaponClass = view?.weaponClass ?? '';
    const rawAds = view?.adsBlend ?? 0;
    this.weaponView.adsBlend = Number.isFinite(rawAds) ? rawAds : 0;
    this.weaponView.holstered = view === null;
  }

  /** Where the drawn weapon is, and where it points. Called with the mount the sim fired from. */
  aim(muzzle: Vec3, aimDirection: Vec3, holstered: boolean): void {
    this.weaponView.muzzle.x = muzzle.x;
    this.weaponView.muzzle.y = muzzle.y;
    this.weaponView.muzzle.z = muzzle.z;
    this.weaponView.aimDirection.x = aimDirection.x;
    this.weaponView.aimDirection.y = aimDirection.y;
    this.weaponView.aimDirection.z = aimDirection.z;
    this.weaponView.holstered = holstered;
  }

  /** Once per rendered frame: hand the port this frame's picture, or clear it once. */
  present(): void {
    // Build this frame's lists *first*, then ask whether there is anything to draw. Asking
    // before the rebuild reads the previous frame's arrays, which is how a shot fired this
    // step could be judged "nothing" and never reach the port at all.
    this.tracerList.length = 0;
    for (const tracer of this.tracers) {
      if (tracer.remaining <= 0) continue;
      tracer.view.strength = tracer.remaining / this.tuning.tracerSeconds;
      this.tracerList.push(tracer.view);
    }
    this.impactList.length = 0;
    for (const impact of this.impacts) {
      if (impact.remaining <= 0) continue;
      impact.view.strength = impact.remaining / this.tuning.impactSeconds;
      this.impactList.push(impact.view);
    }
    this.shotEffects.muzzleFlash =
      this.flashRemaining > 0 ? this.flashRemaining / this.tuning.flashSeconds : 0;

    const holstered = this.weaponView.holstered;
    // Two independent hand-offs, each cleared with `null` rather than handed an empty
    // object: a tracer pool that emptied must *clear* the port, and a holstered weapon must
    // stop being drawn. Both are cheap, but "nothing to draw" is a fact worth saying once.
    const hasEffects =
      this.tracerList.length > 0 ||
      this.impactList.length > 0 ||
      this.shotEffects.muzzleFlash > 0;

    if (holstered && !hasEffects && this.lastDrewNothing === true) return;
    this.lastDrewNothing = holstered && !hasEffects;
    this.port.setShotEffects?.(hasEffects ? this.shotEffects : null);
    this.port.setWeaponView?.(holstered ? null : this.weaponView);
  }

  /**
   * What the last `present` handed over — diagnostics for the live harness. Counts only:
   * the pools themselves are reused every frame, so handing out the entries would hand out
   * live mutable state (and the port's states are read-only for exactly that reason).
   */
  get drawnTracers(): number {
    return this.tracerList.length;
  }

  get drawnImpacts(): number {
    return this.impactList.length;
  }

  /** Drop everything: a respawn or a fresh level must not draw the last fight's tracers. */
  reset(): void {
    for (const tracer of this.tracers) tracer.remaining = 0;
    for (const impact of this.impacts) impact.remaining = 0;
    this.tracerList.length = 0;
    this.impactList.length = 0;
    this.usedImpacts.clear();
    this.flashRemaining = 0;
    // Force the next `present` to hand the port a clear, even if the last frame was already
    // empty (the port may hold a picture this presenter no longer knows about).
    this.lastDrewNothing = null;
  }

  private age(dt: number): void {
    for (const tracer of this.tracers) {
      if (tracer.remaining > 0) tracer.remaining = Math.max(0, tracer.remaining - dt);
    }
    for (const impact of this.impacts) {
      if (impact.remaining > 0) impact.remaining = Math.max(0, impact.remaining - dt);
    }
    if (this.flashRemaining > 0) this.flashRemaining = Math.max(0, this.flashRemaining - dt);
  }

  /** Oldest-wins-the-slot: the pool is a budget, so a full pool replaces, never grows. */
  private addTracer(from: Vec3, to: Vec3): void {
    const list = this.tracers;
    let slot = list[0] as TracerEntry;
    for (let i = 0; i < list.length; i += 1) {
      const entry = list[i]!;
      if (entry.remaining <= 0) {
        slot = entry;
        break;
      }
      if (entry.remaining < slot.remaining) slot = entry;
    }
    slot.remaining = this.tuning.tracerSeconds;
    slot.from.x = from.x;
    slot.from.y = from.y;
    slot.from.z = from.z;
    slot.to.x = to.x;
    slot.to.y = to.y;
    slot.to.z = to.z;
  }

  private addImpact(point: Vec3, normal: Vec3): void {
    const list = this.impacts;
    let slot = list[0] as ImpactEntry;
    for (let i = 0; i < list.length; i += 1) {
      const entry = list[i]!;
      if (entry.remaining <= 0) {
        slot = entry;
        break;
      }
      if (entry.remaining < slot.remaining) slot = entry;
    }
    slot.remaining = this.tuning.impactSeconds;
    slot.view.point.x = point.x;
    slot.view.point.y = point.y;
    slot.view.point.z = point.z;
    slot.view.normal.x = normal.x;
    slot.view.normal.y = normal.y;
    slot.view.normal.z = normal.z;
  }
}

type MaybeId = { readonly bulletId?: number };

/**
 * Pair a freshly fired shot with its own impact (never blindly by array index):
 * prefers matching optional `bulletId`, otherwise requires matching muzzle origin
 * (<= 0.15 m) and aligned ray direction (dot >= 0.96).
 */
function findMatchingImpact(
  shot: WeaponStepResult['shots'][number],
  impacts: WeaponStepResult['impacts'],
  used: ReadonlySet<number>
): number {
  const shotId = (shot as MaybeId).bulletId;
  let bestIndex = -1;
  let bestDist = Number.POSITIVE_INFINITY;
  for (let i = 0; i < impacts.length; i += 1) {
    if (used.has(i)) continue;
    const impact = impacts[i];
    if (impact === undefined) continue;
    const impactId = (impact as MaybeId).bulletId;
    if (shotId !== undefined && impactId !== undefined) {
      if (shotId === impactId) return i;
      continue;
    }
    const ox = impact.origin.x - shot.origin.x;
    const oy = impact.origin.y - shot.origin.y;
    const oz = impact.origin.z - shot.origin.z;
    if (ox * ox + oy * oy + oz * oz > 0.15 * 0.15) continue;
    const dx = impact.point.x - shot.origin.x;
    const dy = impact.point.y - shot.origin.y;
    const dz = impact.point.z - shot.origin.z;
    const len = Math.hypot(dx, dy, dz);
    if (!(len > 1e-5)) continue;
    const dot = (dx * shot.direction.x + dy * shot.direction.y + dz * shot.direction.z) / len;
    if (dot >= 0.96 && impact.distance < bestDist) {
      bestDist = impact.distance;
      bestIndex = i;
    }
  }
  return bestIndex;
}
