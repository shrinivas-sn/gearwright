/**
 * CONTENT — sandbox shooting range targets (ADR-020).
 *
 * Placed in the south-east bay of Crucible Hall (north of the z = 8.0–8.5 partition
 * wall, which serves as the backstop) so players can test weapon handling, recoil
 * patterns, ADS, and bullet impacts without interfering with any puzzle route.
 */

import type { HitVolume } from '../gameplay/weapon-system.ts';

export interface RangeTargetDefinition {
  readonly id: string;
  readonly label: string;
  readonly baseCenter: { readonly x: number; readonly y: number; readonly z: number };
  readonly hitVolume: HitVolume;
}

function makeTarget(id: string, label: string, x: number, z: number): RangeTargetDefinition {
  return {
    id,
    label,
    baseCenter: { x, y: 0, z },
    hitVolume: {
      id,
      kind: 'target',
      min: { x: x - 0.35, y: 0.85, z: z - 0.16 },
      max: { x: x + 0.35, y: 1.60, z: z + 0.16 }
    }
  };
}

export const SHIPPED_RANGE_TARGETS: ReadonlyArray<RangeTargetDefinition> = [
  makeTarget('target/range-west', 'Range Target 1', 5.5, 10.2),
  makeTarget('target/range-mid', 'Range Target 2', 7.2, 10.2),
  makeTarget('target/range-east', 'Range Target 3', 8.9, 10.2)
];

export const SHIPPED_RANGE_HIT_VOLUMES: ReadonlyArray<HitVolume> = SHIPPED_RANGE_TARGETS.map(
  (t) => t.hitVolume
);
