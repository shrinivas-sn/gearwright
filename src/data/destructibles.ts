/**
 * CONTENT — v5.3.0 destructible world props (crates, metal barrels, explosive drums, glass panels).
 * Pure data (ARCH §40): all placements are verified clear of spawn (-4.5, 0, 12), HUB_DOORS,
 * puzzle plinths/carryables, V4_INITIAL_PICKUPS, c2-gauge-post, outlet-post, and furnace-plinth.
 */

import type { Vec3 } from '../core/vec3.ts';

export type DestructibleKind = 'crate' | 'barrel' | 'explosive-drum' | 'glass-panel';

export interface DestructibleExplosiveSpec {
  readonly radius: number;
  readonly damage: number;
  readonly impulse: number;
  readonly delaySec: number;
}

export interface DestructiblePropDef {
  readonly id: string;
  readonly kind: DestructibleKind;
  /** World center (y = halfExtents.y so base rests flush at y = 0). */
  readonly center: Vec3;
  readonly halfExtents: Vec3;
  readonly yaw: number;
  readonly hp: number;
  readonly solid: boolean;
  readonly explosive?: DestructibleExplosiveSpec;
}

export const DESTRUCTIBLE_PRESETS: Readonly<
  Record<
    DestructibleKind,
    {
      readonly halfExtents: Vec3;
      readonly hp: number;
      readonly solid: boolean;
      readonly explosive?: DestructibleExplosiveSpec;
    }
  >
> = {
  crate: {
    halfExtents: { x: 0.42, y: 0.42, z: 0.42 },
    hp: 50,
    solid: true
  },
  barrel: {
    halfExtents: { x: 0.32, y: 0.48, z: 0.32 },
    hp: 80,
    solid: true
  },
  'explosive-drum': {
    halfExtents: { x: 0.32, y: 0.48, z: 0.32 },
    hp: 40,
    solid: true,
    explosive: {
      radius: 4.5,
      damage: 90,
      impulse: 9.0,
      delaySec: 0.18
    }
  },
  'glass-panel': {
    halfExtents: { x: 0.65, y: 0.9, z: 0.06 },
    hp: 15,
    solid: true
  }
};

function prop(
  id: string,
  kind: DestructibleKind,
  x: number,
  z: number,
  yaw = 0
): DestructiblePropDef {
  const preset = DESTRUCTIBLE_PRESETS[kind];
  return {
    id,
    kind,
    center: { x, y: preset.halfExtents.y, z },
    halfExtents: { ...preset.halfExtents },
    yaw,
    hp: preset.hp,
    solid: preset.solid,
    ...(preset.explosive !== undefined ? { explosive: { ...preset.explosive } } : {})
  };
}

export const SHIPPED_DESTRUCTIBLES: ReadonlyArray<DestructiblePropDef> = [
  // Hub — west chain cluster (clearly visible from spawn)
  prop('prop/destr-hub-crate-1', 'crate', -9.5, 14.0, 0.15),
  prop('prop/destr-hub-drum-1', 'explosive-drum', -10.5, 14.6, 0),
  prop('prop/destr-hub-barrel-1', 'barrel', -11.4, 13.8, 0),
  // Hub — glass panel placed in the west destructible bay (instead of flat against the solid north partition wall)
  prop('prop/destr-hub-glass-1', 'glass-panel', -8.2, 13.6, 0.25),
  // Hub — east chain cluster
  prop('prop/destr-hub-crate-2', 'crate', 6.5, 13.5, -0.25),
  prop('prop/destr-hub-drum-2', 'explosive-drum', 7.5, 13.2, 0),
  prop('prop/destr-hub-barrel-2', 'barrel', 6.8, 15.2, 0),

  // Sector 1 — Pressure Gallery (branch-a)
  prop('prop/destr-s1-crate-1', 'crate', -8.8, 1.5, 0.3),
  prop('prop/destr-s1-drum-1', 'explosive-drum', -9.6, 1.0, 0),
  prop('prop/destr-s1-glass-1', 'glass-panel', 8.5, -2.0, -0.35),

  // Sector 2 — Thermal Line (branch-b)
  prop('prop/destr-s2-crate-1', 'crate', -5.2, 26.2, 0.12),
  prop('prop/destr-s2-drum-1', 'explosive-drum', -4.4, 26.5, 0),

  // Sector 3 — Great Crucible (branch-c), clear of hazard/moving-press-c (x: 21.3..22.7, z: 21.8..23.2)
  prop('prop/destr-s3-barrel-1', 'barrel', 20.3, 22.8, 0),
  prop('prop/destr-s3-drum-1', 'explosive-drum', 11.8, 29.2, 0)
];
