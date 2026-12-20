/**
 * L2 — sandbox shooting range hit tracking & flash decay (ADR-020).
 *
 * Deterministic fixed-step simulation, zero DOM or renderer imports. Tracks per-target
 * hit counts, total range hits, and hit-flash decay so weapon impacts on `kind: 'target'`
 * produce consistent visual tilt, audio, and HUD feedback.
 */

import type { Vec3 } from '../core/vec3.ts';
import type { RangeTargetDefinition } from '../data/targets.ts';
import type { WeaponImpact } from './weapon-system.ts';

export interface RangeTargetState {
  readonly id: string;
  readonly label: string;
  readonly baseCenter: Vec3;
  readonly hitFlash: number;
  readonly hitCount: number;
}

export interface RangeHitEvent {
  readonly targetId: string;
  readonly label: string;
  readonly hitCount: number;
  readonly totalHits: number;
  readonly point: Vec3;
}

export interface RangeStepResult {
  readonly states: ReadonlyArray<RangeTargetState>;
  readonly hits: ReadonlyArray<RangeHitEvent>;
  readonly totalHits: number;
}

const FLASH_DECAY_PER_SECOND = 3.2;

interface MutableTargetEntry {
  readonly def: RangeTargetDefinition;
  hitFlash: number;
  hitCount: number;
}

export class RangeSystem {
  private readonly entries: MutableTargetEntry[];
  private readonly byId = new Map<string, MutableTargetEntry>();
  private totalHits = 0;

  constructor(definitions: ReadonlyArray<RangeTargetDefinition>) {
    this.entries = [];
    for (const def of definitions) {
      if (this.byId.has(def.id)) continue;
      const entry: MutableTargetEntry = { def, hitFlash: 0, hitCount: 0 };
      this.byId.set(def.id, entry);
      this.entries.push(entry);
    }
  }

  step(dt: number, impacts: ReadonlyArray<WeaponImpact>): RangeStepResult {
    const safeDt = Number.isFinite(dt) && dt > 0 ? dt : 0;

    for (const entry of this.entries) {
      entry.hitFlash = Math.max(0, entry.hitFlash - safeDt * FLASH_DECAY_PER_SECOND);
    }

    const hits: RangeHitEvent[] = [];
    for (const impact of impacts) {
      if (impact.hitKind !== 'target' || impact.hitId === null) continue;
      const entry = this.byId.get(impact.hitId);
      if (entry === undefined) continue;
      entry.hitFlash = 1;
      entry.hitCount += 1;
      this.totalHits += 1;
      hits.push({
        targetId: entry.def.id,
        label: entry.def.label,
        hitCount: entry.hitCount,
        totalHits: this.totalHits,
        point: impact.point
      });
    }

    const states: RangeTargetState[] = this.entries.map((entry) => ({
      id: entry.def.id,
      label: entry.def.label,
      baseCenter: entry.def.baseCenter,
      hitFlash: entry.hitFlash,
      hitCount: entry.hitCount
    }));

    return {
      states,
      hits,
      totalHits: this.totalHits
    };
  }

  reset(): void {
    this.totalHits = 0;
    for (const entry of this.entries) {
      entry.hitFlash = 0;
      entry.hitCount = 0;
    }
  }
}
