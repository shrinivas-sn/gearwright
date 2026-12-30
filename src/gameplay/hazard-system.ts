/**
 * L2 — industrial hazards (ARCH §3: "2 hazard types (steam jet, moving press)").
 *
 * Deterministic fixed-step simulation, zero DOM or renderer imports. Follows §2.3
 * ("Recovery before punishment") and ADR-020 (no health or death): touching an active
 * hazard pushes the player clear and emits a hit event for audio/HUD feedback without
 * ever corrupting progression or softlocking a puzzle.
 */

import { obbOverlapsAabb } from '../core/geometry.ts';
import { proneObbAt, type ProneObb } from '../core/stance.ts';
import { vec3, vec3IsFinite, vec3Normalize, type Vec3 } from '../core/vec3.ts';
import type { CapsuleSpec } from '../ports/physics-port.ts';
import { DEFAULT_PLAYER_TUNING } from './player-controller.ts';

export type HazardKind = 'steam-jet' | 'moving-press';
export type HazardPhase = 'dormant' | 'warning' | 'active';

export interface HazardDefinition {
  readonly id: string;
  readonly kind: HazardKind;
  readonly label: string;
  readonly min: Vec3;
  readonly max: Vec3;
  /** Unit horizontal push direction when the player is struck. */
  readonly pushDirection: Vec3;
  /** Push speed in m/s applied during knockback. */
  readonly pushSpeed: number;
  readonly cycleSeconds: number;
  readonly warningSeconds: number;
  readonly activeSeconds: number;
  readonly phaseOffset?: number;
}

export interface HazardState {
  readonly id: string;
  readonly kind: HazardKind;
  readonly label: string;
  readonly phase: HazardPhase;
  /** 0..1 progress within the active/warning phase (0 dormant, 1 peak active). */
  readonly intensity: number;
  readonly min: Vec3;
  readonly max: Vec3;
}

export interface HazardHit {
  readonly hazardId: string;
  readonly kind: HazardKind;
  readonly label: string;
  readonly pushVelocity: Vec3;
}

export interface HazardStepResult {
  readonly states: ReadonlyArray<HazardState>;
  readonly hit: HazardHit | null;
}

const HIT_COOLDOWN_SECONDS = 0.65;
/** Brief cross-hazard immunity so a second overlapping hazard cannot interrupt an active knockback (0.18s push). */
const GLOBAL_HIT_COOLDOWN_SECONDS = 0.25;
const PRONE_OBB_SCRATCH: ProneObb = { center: vec3(), halfExtents: vec3(), yaw: 0 };

function distanceToCenterXZ(pos: Vec3, min: Vec3, max: Vec3): number {
  const cx = min.x * 0.5 + max.x * 0.5;
  const cz = min.z * 0.5 + max.z * 0.5;
  return Math.hypot(pos.x - cx, pos.z - cz);
}

function overlapsCapsule(
  pos: Vec3,
  min: Vec3,
  max: Vec3,
  capsule: Pick<CapsuleSpec, 'radius' | 'height'>,
  facingYaw?: number
): boolean {
  if (
    !vec3IsFinite(pos) ||
    !vec3IsFinite(min) ||
    !vec3IsFinite(max) ||
    !Number.isFinite(capsule.radius) ||
    capsule.radius < 0 ||
    !Number.isFinite(capsule.height) ||
    capsule.height < 0
  ) {
    return false;
  }
  if (pos.y + capsule.height < min.y || pos.y > max.y) return false;
  const closestX = Math.min(Math.max(pos.x, min.x), max.x);
  const closestZ = Math.min(Math.max(pos.z, min.z), max.z);
  if (Math.hypot(pos.x - closestX, pos.z - closestZ) <= capsule.radius) return true;
  if (
    facingYaw !== undefined &&
    Number.isFinite(facingYaw) &&
    capsule.height <= DEFAULT_PLAYER_TUNING.proneCapsule.height + 1e-4
  ) {
    proneObbAt(pos, facingYaw, PRONE_OBB_SCRATCH);
    return obbOverlapsAabb(
      PRONE_OBB_SCRATCH.center,
      PRONE_OBB_SCRATCH.halfExtents,
      PRONE_OBB_SCRATCH.yaw,
      min,
      max
    );
  }
  return false;
}

export class HazardSystem {
  private readonly definitions: ReadonlyArray<HazardDefinition>;
  private readonly cooldowns = new Map<string, number>();
  private globalCooldown = 0;
  private elapsed = 0;

  constructor(definitions: ReadonlyArray<HazardDefinition>) {
    this.definitions = definitions;
  }

  step(
    dt: number,
    playerPosition: Vec3,
    capsule: Pick<CapsuleSpec, 'radius' | 'height'> = DEFAULT_PLAYER_TUNING.capsule,
    facingYaw?: number
  ): HazardStepResult {
    const safeDt = Number.isFinite(dt) && dt > 0 ? dt : 0;
    this.elapsed += safeDt;
    this.globalCooldown = Math.max(0, this.globalCooldown - safeDt);

    for (const [id, remaining] of this.cooldowns) {
      const next = remaining - safeDt;
      if (next <= 0) this.cooldowns.delete(id);
      else this.cooldowns.set(id, next);
    }

    const states: HazardState[] = [];
    let winningDef: HazardDefinition | null = null;
    let winningDist = Number.POSITIVE_INFINITY;

    for (const def of this.definitions) {
      if (!Number.isFinite(def.cycleSeconds)) {
        states.push({
          id: def.id,
          kind: def.kind,
          label: def.label,
          phase: 'dormant',
          intensity: 0,
          min: def.min,
          max: def.max
        });
        continue;
      }

      const cycle = Math.max(def.cycleSeconds, 0.5);
      const rawActive = Number.isFinite(def.activeSeconds) ? def.activeSeconds : 0.1;
      const rawWarn = Number.isFinite(def.warningSeconds) ? def.warningSeconds : 0.1;
      const activeDur = Math.min(Math.max(rawActive, 0.1), cycle * 0.8);
      const warnDur = Math.min(Math.max(rawWarn, 0.1), cycle - activeDur);
      const dormantDur = Math.max(0, cycle - activeDur - warnDur);
      const phaseOffset = Number.isFinite(def.phaseOffset) ? (def.phaseOffset ?? 0) : 0;
      const t = (((this.elapsed + phaseOffset) % cycle) + cycle) % cycle;

      let phase: HazardPhase = 'dormant';
      let intensity = 0;
      if (Number.isFinite(t)) {
        if (t >= dormantDur + warnDur) {
          phase = 'active';
          const p = (t - dormantDur - warnDur) / activeDur;
          intensity = 0.65 + 0.35 * Math.sin(p * Math.PI);
        } else if (t >= dormantDur) {
          phase = 'warning';
          intensity = ((t - dormantDur) / warnDur) * 0.5;
        }
      }

      states.push({
        id: def.id,
        kind: def.kind,
        label: def.label,
        phase,
        intensity,
        min: def.min,
        max: def.max
      });

      if (
        this.globalCooldown <= 0 &&
        phase === 'active' &&
        !this.cooldowns.has(def.id) &&
        overlapsCapsule(playerPosition, def.min, def.max, capsule, facingYaw)
      ) {
        const dist = distanceToCenterXZ(playerPosition, def.min, def.max);
        if (dist < winningDist || (winningDef === null && !Number.isNaN(dist))) {
          winningDist = dist;
          winningDef = def;
        }
      }
    }

    let hit: HazardHit | null = null;
    if (winningDef !== null) {
      this.cooldowns.set(winningDef.id, HIT_COOLDOWN_SECONDS);
      this.globalCooldown = GLOBAL_HIT_COOLDOWN_SECONDS;
      const dir = vec3Normalize(vec3(), winningDef.pushDirection);
      const pushSpeed =
        Number.isFinite(winningDef.pushSpeed) && winningDef.pushSpeed > 0
          ? winningDef.pushSpeed
          : 0;
      hit = {
        hazardId: winningDef.id,
        kind: winningDef.kind,
        label: winningDef.label,
        pushVelocity:
          pushSpeed > 0 ? vec3(dir.x * pushSpeed, 0, dir.z * pushSpeed) : vec3(0, 0, 0)
      };
    }

    return { states, hit };
  }

  reset(): void {
    this.elapsed = 0;
    this.globalCooldown = 0;
    this.cooldowns.clear();
  }
}
