/**
 * L4 ADAPTER — Three.js renderer implementing `RenderPort` (ARCH §10 L4, ADR-003).
 *
 * Phase 1 (M0) scope: initialise WebGL2, present a basic placeholder scene, report
 * statistics, resize correctly, and dispose cleanly. It contains **no gameplay**.
 *
 * Boundaries respected:
 *  - This is the only place `three` is imported for rendering.
 *  - It never mutates game state; it renders whatever it is told to render.
 *  - `alpha` is accepted for API completeness and is presentation-only (ARCH §14).
 */

import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { CharacterRig, type CharacterUpdate, type PlayerBody } from './character-rig.ts';
import { PowerFlowLayer } from './fx/power-flow.ts';
import {
  applyWorldBoxUVs,
  createHazardStripeTexture,
  createSignboardTexture,
  createSurfaceTextureSet,
  isFloorSurfaceBox,
  type SurfaceTextureSet
} from './procedural-textures.ts';
import {
  EMPTY_RENDER_STATS,
  type CameraPose,
  type CarryableRenderState,
  type CharacterFacts,
  type DebugRayState,
  type FeedbackPulseKind,
  type FeedbackPulseState,
  type FocusMarkerState,
  type HazardRenderState,
  type LabWorldMesh,
  type PowerSegmentState,
  type PlayerMarkerState,
  type RangeTargetRenderState,
  type RenderPort,
  type RenderStats,
  type ScannerOverlayState,
  type ShotEffectsRenderState,
  type SnapMarkerState,
  type WaypointBeaconState,
  type WeaponRenderState
} from '../ports/render-port.ts';

/** Pulse colours per feedback kind (ARCH §33.2 rule 4: always paired with shape/motion). */
const PULSE_COLORS: Record<FeedbackPulseKind, number> = {
  attach: 0x6be86b,
  refuse: 0xd2604f,
  detach: 0xe8b23a,
  complete: 0xbfe0ff
};

/**
 * Scanner reveal colours per role (M10, ARCH §29.3) — cool blue for what the requirement
 * names, instrument amber for what could satisfy it. The *shape* differs too (box vs
 * octahedron), so the two reads stay apart without colour (§33.2 rule 4).
 */
const SCANNER_COLORS: Record<'named' | 'candidate', number> = {
  named: 0xbfe0ff,
  candidate: 0xe8b23a
};

/** Flow-path capacity: a machine's chain is a handful of nodes, never a crowd. */
const SCANNER_ROUTE_CAPACITY = 64;

/**
 * Weapons pass (16/10/2026). The drawn weapon is built once along −Z from a tip at the local
 * origin, so placing the group at the muzzle and aiming its +Z along the shot direction puts the
 * barrel tip exactly where the bullet leaves — the picture and the simulation share one point by
 * construction, not by a tuned offset.
 *
 * The two-handed grip is read off the same geometry: the rear hand sits on the stock the
 * `setWeaponView` mount implies, and the front hand on the barrel — both measured back from the
 * muzzle along the shot direction, so the IK targets and the drawn mesh can never disagree.
 */
const WEAPON_BODY_LENGTH = 0.34;
const WEAPON_BARREL_LENGTH = 0.3;
const WEAPON_STOCK_LENGTH = 0.24;
/** Metres back from the muzzle the rear hand grips (the stock the weapon mesh draws). */
export const WEAPON_REAR_GRIP_OFFSET = 0.30;
/** Metres back from the muzzle the front hand grips (mid-barrel on the drawn mesh). */
export const WEAPON_FRONT_GRIP_OFFSET = 0.12;
/** Minimum aim-vector length accepted by `setWeaponView()` (matches `sqrt(1e-9)`). */
const MIN_WEAPON_AIM_LENGTH = 3.1622776601683795e-5;

export interface ShadowBounds {
  readonly min: { readonly x: number; readonly y: number; readonly z: number };
  readonly max: { readonly x: number; readonly y: number; readonly z: number };
}

export interface KeyLightShadowConfig {
  readonly target: { readonly x: number; readonly y: number; readonly z: number };
  readonly position: { readonly x: number; readonly y: number; readonly z: number };
  readonly left: number;
  readonly right: number;
  readonly top: number;
  readonly bottom: number;
  readonly near: number;
  readonly far: number;
}

/** World AABB enclosing Crucible Hall, Branches A/B/C, and the Great Regulator core. */
export const SHIPPED_SHADOW_BOUNDS: ShadowBounds = {
  min: { x: -21, y: -1, z: -21 },
  max: { x: 25, y: 8, z: 34 }
};

/** Directional key light offset from the shadow bounds center. */
export const KEY_LIGHT_OFFSET = { x: 12, y: 24, z: 10 } as const;

/** Tight player-centered shadow map defaults (~2.34 cm/texel over 24 m with 4x less fill than 2048). */
const KEY_SHADOW_MAP_SIZE = 1024;
const KEY_SHADOW_HALF_EXTENT = 12;
const KEY_SHADOW_CELL_SIZE = 2.0;
const KEY_SHADOW_DYNAMIC_REFRESH_MS = 33;
const KEY_SHADOW_DEGRADED_REFRESH_MS = 66;
const KEY_SHADOW_MOVE_EPS = 0.05;
const KEY_SHADOW_YAW_EPS = 0.12;

export interface PracticalLightMount {
  readonly anchor: { readonly x: number; readonly z: number };
  readonly armY: number;
}

export interface PracticalLightSpec {
  readonly id: string;
  readonly color: number;
  readonly intensity: number;
  readonly distance: number;
  readonly decay: number;
  readonly position: { readonly x: number; readonly y: number; readonly z: number };
  readonly mount: PracticalLightMount;
}

/**
 * Four non-shadow-casting physical practical accent lights giving each wing a distinct
 * warm/cool lighting read while keeping total active lights at 6 (<= 6 MVP budget,
 * <= 8 ceiling in `DEFAULT_PERF_BUDGET`; 1 shadow caster). Each declares a wall or
 * column `mount` anchor so its pendant fixture connects physically to real architecture.
 */
export const SHIPPED_PRACTICAL_LIGHTS: ReadonlyArray<PracticalLightSpec> = [
  {
    id: 'hub-regulator-forge',
    color: 0xffae5e,
    intensity: 22,
    distance: 20,
    decay: 2,
    position: { x: 0, y: 2.8, z: 12.6 },
    mount: { anchor: { x: 0, z: 15.0 }, armY: 3.34 }
  },
  {
    id: 'branch-a-gallery',
    color: 0xffbe73,
    intensity: 24,
    distance: 22,
    decay: 2,
    position: { x: 0, y: 3.3, z: -13.5 },
    mount: { anchor: { x: 0, z: -20.0 }, armY: 3.84 }
  },
  {
    id: 'branch-b-thermal',
    color: 0x8fd0f0,
    intensity: 22,
    distance: 18,
    decay: 2,
    position: { x: 0, y: 3.3, z: 27.5 },
    mount: { anchor: { x: 0, z: 33.0 }, armY: 3.84 }
  },
  {
    id: 'branch-c-crucible',
    color: 0xff9248,
    intensity: 26,
    distance: 20,
    decay: 2,
    position: { x: 16, y: 3.3, z: 28.0 },
    mount: { anchor: { x: 16, z: 33.0 }, armY: 3.84 }
  }
];

export interface DoorSignageSpec {
  readonly doorId: string;
  readonly label: string;
  readonly accent: number;
  readonly position: { readonly x: number; readonly y: number; readonly z: number };
  readonly width: number;
  readonly height: number;
  readonly rotationY: number;
  readonly threshold: {
    readonly x: number;
    readonly z: number;
    readonly width: number;
    readonly depth: number;
  };
}

/**
 * Overhead lintel stencil signboards and painted floor hazard thresholds for all 3 branch doors,
 * mounted flush on Crucible Hall's doorway lintels above the 3.2 m opening and clear of trunks.
 */
export const DOOR_BEACON_COLORS = {
  open: 0x5fb8a6,
  sealed: 0xd25543
} as const;

export const DOOR_BEACON_OFFSET_X = 1.44;
export const DOOR_BEACON_BEZEL_SIZE = 0.22;
export const DOOR_BEACON_BEZEL_DEPTH = 0.05;
export const DOOR_BEACON_LENS_RADIUS = 0.066;

export const SHIPPED_DOOR_SIGNAGE: ReadonlyArray<DoorSignageSpec> = [
  {
    doorId: 'door/branch-a',
    label: 'A: PRESSURE GALLERY',
    accent: 0xffbe73,
    position: { x: -6, y: 3.6, z: 8.5 },
    width: 2.24,
    height: 0.56,
    rotationY: 0,
    threshold: { x: -6, z: 8.75, width: 2.0, depth: 0.46 }
  },
  {
    doorId: 'door/branch-b',
    label: 'B: THERMAL LINE',
    accent: 0x8fd0f0,
    position: { x: 0, y: 3.6, z: 20.0 },
    width: 2.24,
    height: 0.56,
    rotationY: Math.PI,
    threshold: { x: 0, z: 19.05, width: 2.0, depth: 0.46 }
  },
  {
    doorId: 'door/branch-c',
    label: 'C: GREAT CRUCIBLE',
    accent: 0xff9248,
    position: { x: 12, y: 3.6, z: 20.0 },
    width: 2.24,
    height: 0.56,
    rotationY: Math.PI,
    threshold: { x: 12, z: 19.05, width: 2.0, depth: 0.46 }
  }
];

/**
 * Pure helper mapping each shipped branch doorway to `true` (open: flanking posts present, no
 * blocking `door-slab`) or `false` (sealed / absent) from the current `LabWorldMesh` array.
 */
export function resolveDoorBeaconStates(meshes: ReadonlyArray<LabWorldMesh>): Map<string, boolean> {
  const states = new Map<string, boolean>();
  for (const spec of SHIPPED_DOOR_SIGNAGE) {
    let hasPost = false;
    let hasSlab = false;
    for (const mesh of meshes) {
      if (mesh.model !== 'door-post' && mesh.model !== 'door-slab') continue;
      if (!isFinitePoint(mesh.min) || !isFinitePoint(mesh.max)) continue;
      const cx = (mesh.min.x + mesh.max.x) / 2;
      const cz = (mesh.min.z + mesh.max.z) / 2;
      if (Math.abs(cz - spec.position.z) >= 1.0) continue;
      if (mesh.model === 'door-slab' && Math.abs(cx - spec.position.x) < 1.2) {
        hasSlab = true;
      } else if (mesh.model === 'door-post' && Math.abs(cx - spec.position.x) < 1.5) {
        hasPost = true;
      }
    }
    states.set(spec.doorId, hasPost && !hasSlab);
  }
  return states;
}

export interface ZoneSignageSpec {
  readonly id: string;
  readonly label: string;
  readonly accent: number;
  readonly position: { readonly x: number; readonly y: number; readonly z: number };
  readonly width: number;
  readonly height: number;
  readonly rotationY: number;
  readonly floorMarking: {
    readonly x: number;
    readonly z: number;
    readonly width: number;
    readonly depth: number;
    readonly squareUVs?: boolean;
  };
}

/**
 * Wall-mounted stencil signboards and painted floor hazard markings for the live-fire range bay
 * and both industrial hazards, sharing the same GPU geometry and stripe texture as door signage.
 */
export const SHIPPED_ZONE_SIGNAGE: ReadonlyArray<ZoneSignageSpec> = [
  {
    id: 'range/live-fire',
    label: 'RANGE: LIVE FIRE',
    accent: 0xe8b23a,
    position: { x: 7.2, y: 3.15, z: 8.5 },
    width: 2.24,
    height: 0.56,
    rotationY: 0,
    floorMarking: { x: 7.2, z: 11.4, width: 4.8, depth: 0.38 }
  },
  {
    id: 'hazard/steam-jet-b',
    label: 'CAUTION: STEAM VENT',
    accent: 0x8fd0f0,
    position: { x: 8.0, y: 3.15, z: 27.0 },
    width: 2.24,
    height: 0.56,
    rotationY: -Math.PI / 2,
    floorMarking: { x: 6.2, z: 27.0, width: 2.0, depth: 1.8, squareUVs: true }
  },
  {
    id: 'hazard/moving-press-c',
    label: 'CAUTION: DROP PRESS',
    accent: 0xff9248,
    position: { x: 24.0, y: 3.15, z: 22.5 },
    width: 2.24,
    height: 0.56,
    rotationY: -Math.PI / 2,
    floorMarking: { x: 22.0, z: 22.5, width: 2.0, depth: 2.0, squareUVs: true }
  }
];

export interface RoomWallTrim {
  readonly copingLower: WallTrimBox | null;
  readonly copingUpper: WallTrimBox | null;
  readonly baseboard: WallTrimBox | null;
}

export interface WallTrimBox {
  readonly min: { readonly x: number; readonly y: number; readonly z: number };
  readonly max: { readonly x: number; readonly y: number; readonly z: number };
}

/**
 * Architectural room-shell trim dimensions for 4.0 m walls and 3.2..4.0 m doorway lintels:
 * a two-tier machined steel parapet cap on top (zero overlap at wall corners) and a
 * ground-level steel kick-plate baseboard (2 mm E-W vs N-S height step avoids corner Z-fighting).
 */
export const WALL_TRIM_SPECS = {
  wallHeight: 4.0,
  lintelBottomY: 3.2,
  copingLowerTopY: 4.04,
  copingUpperTopY: 4.09,
  copingUpperInset: 0.06,
  baseboardBottomY: 0.004,
  baseboardHeightEW: 0.16,
  baseboardHeightNS: 0.158,
  baseboardProtrude: 0.02,
  copingColor: 0x4b535c,
  baseboardColor: 0x1e2226
} as const;

export function computeRoomWallTrim(
  min: { readonly x: number; readonly y: number; readonly z: number },
  max: { readonly x: number; readonly y: number; readonly z: number }
): RoomWallTrim {
  const eps = 1e-4;
  const isWallTop = Math.abs(max.y - WALL_TRIM_SPECS.wallHeight) <= eps;
  const isFullWall = isWallTop && Math.abs(min.y) <= eps;
  const isLintel = isWallTop && Math.abs(min.y - WALL_TRIM_SPECS.lintelBottomY) <= eps;
  if (!isFullWall && !isLintel) {
    return { copingLower: null, copingUpper: null, baseboard: null };
  }
  const sizeX = max.x - min.x;
  const sizeZ = max.z - min.z;
  if (sizeX <= eps || sizeZ <= eps) {
    return { copingLower: null, copingUpper: null, baseboard: null };
  }
  const alongX = sizeX >= sizeZ;
  const inset = Math.min(WALL_TRIM_SPECS.copingUpperInset, (alongX ? sizeZ : sizeX) * 0.25);

  const copingLower: WallTrimBox = {
    min: { x: min.x, y: max.y, z: min.z },
    max: { x: max.x, y: WALL_TRIM_SPECS.copingLowerTopY, z: max.z }
  };
  const copingUpper: WallTrimBox = alongX
    ? {
        min: { x: min.x, y: WALL_TRIM_SPECS.copingLowerTopY, z: min.z + inset },
        max: { x: max.x, y: WALL_TRIM_SPECS.copingUpperTopY, z: max.z - inset }
      }
    : {
        min: { x: min.x + inset, y: WALL_TRIM_SPECS.copingLowerTopY, z: min.z },
        max: { x: max.x - inset, y: WALL_TRIM_SPECS.copingUpperTopY, z: max.z }
      };

  if (!isFullWall) {
    return { copingLower, copingUpper, baseboard: null };
  }

  const p = WALL_TRIM_SPECS.baseboardProtrude;
  const baseboard: WallTrimBox = alongX
    ? {
        min: { x: min.x, y: WALL_TRIM_SPECS.baseboardBottomY, z: min.z - p },
        max: { x: max.x, y: WALL_TRIM_SPECS.baseboardHeightEW, z: max.z + p }
      }
    : {
        min: { x: min.x - p, y: WALL_TRIM_SPECS.baseboardBottomY, z: min.z },
        max: { x: max.x + p, y: WALL_TRIM_SPECS.baseboardHeightNS, z: max.z }
      };
  return { copingLower, copingUpper, baseboard };
}

export type WallPilasterNormal = '+x' | '-x' | '+z' | '-z';

export interface WallPilasterSpec {
  readonly id: string;
  readonly x: number;
  readonly z: number;
  readonly normal: WallPilasterNormal;
}

/**
 * Structural steel bay pilasters mounted flush against full-height room walls across
 * Crucible Hall, Pressure Gallery, Branch B, and Branch C — adding architectural vertical
 * rhythm in a single merged non-shadow-casting draw call (`room-wall-pilasters`).
 */
export const WALL_PILASTER_SPECS = {
  bottomY: 0.004,
  baseTopY: 0.22,
  capBottomY: 3.78,
  topY: 3.998,
  shaftWidth: 0.28,
  shaftDepth: 0.09,
  capWidth: 0.4,
  capDepth: 0.14,
  color: 0x3f4750,
  roughness: 0.48,
  metalness: 0.6
} as const;

export const SHIPPED_WALL_PILASTERS: ReadonlyArray<WallPilasterSpec> = [
  // Crucible Hall & Pressure Gallery south wall (z = -20, +z; frames lamp mount at x = 0).
  { id: 'hall-south-w2', x: -14, z: -20, normal: '+z' },
  { id: 'hall-south-w1', x: -7, z: -20, normal: '+z' },
  { id: 'hall-south-e1', x: 7, z: -20, normal: '+z' },
  { id: 'hall-south-e2', x: 14, z: -20, normal: '+z' },
  // West wall (x = -20, +x).
  { id: 'hall-west-s3', x: -20, z: -16, normal: '+x' },
  { id: 'hall-west-s2', x: -20, z: -10, normal: '+x' },
  { id: 'hall-west-s1', x: -20, z: -4, normal: '+x' },
  { id: 'hall-west-s0', x: -20, z: 2, normal: '+x' },
  { id: 'hall-west-n1', x: -20, z: 14, normal: '+x' },
  // East wall (x = 20, -x).
  { id: 'hall-east-s3', x: 20, z: -16, normal: '-x' },
  { id: 'hall-east-s2', x: 20, z: -10, normal: '-x' },
  { id: 'hall-east-s1', x: 20, z: -4, normal: '-x' },
  { id: 'hall-east-s0', x: 20, z: 2, normal: '-x' },
  { id: 'hall-east-n1', x: 20, z: 14, normal: '-x' },
  // Crucible Hall north wall (z = 20, -z; clears Branch B & C doorways + beacons).
  { id: 'hall-north-w2', x: -14, z: 20, normal: '-z' },
  { id: 'hall-north-w1', x: -10, z: 20, normal: '-z' },
  { id: 'hall-north-m1', x: 6, z: 20, normal: '-z' },
  { id: 'hall-north-e1', x: 16, z: 20, normal: '-z' },
  // Partition wall Hall side (z = 8.5, +z; clears Branch A door & range sign).
  { id: 'part-north-w2', x: -14, z: 8.5, normal: '+z' },
  { id: 'part-north-w1', x: -10, z: 8.5, normal: '+z' },
  { id: 'part-north-e1', x: 2, z: 8.5, normal: '+z' },
  { id: 'part-north-e2', x: 12, z: 8.5, normal: '+z' },
  { id: 'part-north-e3', x: 16, z: 8.5, normal: '+z' },
  // Partition wall Gallery side (z = 8.0, -z; clears Branch A door).
  { id: 'part-south-w2', x: -14, z: 8.0, normal: '-z' },
  { id: 'part-south-w1', x: -10, z: 8.0, normal: '-z' },
  { id: 'part-south-e1', x: 0, z: 8.0, normal: '-z' },
  { id: 'part-south-e2', x: 8, z: 8.0, normal: '-z' },
  { id: 'part-south-e3', x: 16, z: 8.0, normal: '-z' },
  // Branch B — Thermal Line.
  { id: 'b-west-1', x: -8, z: 24, normal: '+x' },
  { id: 'b-west-2', x: -8, z: 27, normal: '+x' },
  { id: 'b-west-3', x: -8, z: 30, normal: '+x' },
  { id: 'b-east-1', x: 8, z: 24, normal: '-x' },
  { id: 'b-east-2', x: 8, z: 30, normal: '-x' },
  { id: 'b-north-w', x: -5, z: 33, normal: '-z' },
  { id: 'b-north-e', x: 5, z: 33, normal: '-z' },
  // Branch C — Great Crucible.
  { id: 'c-west-1', x: 9, z: 24, normal: '+x' },
  { id: 'c-west-2', x: 9, z: 27, normal: '+x' },
  { id: 'c-west-3', x: 9, z: 30, normal: '+x' },
  { id: 'c-east-1', x: 24, z: 26, normal: '-x' },
  { id: 'c-east-2', x: 24, z: 30, normal: '-x' },
  { id: 'c-north-w', x: 12, z: 33, normal: '-z' },
  { id: 'c-north-e', x: 20, z: 33, normal: '-z' },
  { id: 'c-south-w', x: 16, z: 21, normal: '+z' },
  { id: 'c-south-e', x: 20, z: 21, normal: '+z' }
];

function wallPilasterBox(
  spec: WallPilasterSpec,
  halfWidth: number,
  depth: number,
  minY: number,
  maxY: number
): WallTrimBox {
  switch (spec.normal) {
    case '+z':
      return {
        min: { x: spec.x - halfWidth, y: minY, z: spec.z },
        max: { x: spec.x + halfWidth, y: maxY, z: spec.z + depth }
      };
    case '-z':
      return {
        min: { x: spec.x - halfWidth, y: minY, z: spec.z - depth },
        max: { x: spec.x + halfWidth, y: maxY, z: spec.z }
      };
    case '+x':
      return {
        min: { x: spec.x, y: minY, z: spec.z - halfWidth },
        max: { x: spec.x + depth, y: maxY, z: spec.z + halfWidth }
      };
    case '-x':
      return {
        min: { x: spec.x - depth, y: minY, z: spec.z - halfWidth },
        max: { x: spec.x, y: maxY, z: spec.z + halfWidth }
      };
  }
}

/**
 * Pure helper generating stepped base/shaft/capital boxes only for pilasters whose full
 * width is backed flush by a real full-height room wall inside `meshes`.
 */
export function computeWallPilasterBoxes(
  meshes: ReadonlyArray<LabWorldMesh>,
  specs: ReadonlyArray<WallPilasterSpec> = SHIPPED_WALL_PILASTERS
): WallTrimBox[] {
  const eps = 1e-4;
  const fullWalls = meshes.filter(
    (mesh) =>
      mesh.model === undefined &&
      mesh.kind === 'box' &&
      isFinitePoint(mesh.min) &&
      isFinitePoint(mesh.max) &&
      Math.abs(mesh.min.y) <= eps &&
      Math.abs(mesh.max.y - WALL_TRIM_SPECS.wallHeight) <= eps
  );
  if (fullWalls.length === 0) return [];

  const halfCap = WALL_PILASTER_SPECS.capWidth / 2;
  const halfShaft = WALL_PILASTER_SPECS.shaftWidth / 2;
  const boxes: WallTrimBox[] = [];
  for (const spec of specs) {
    const backed = fullWalls.some((w) => {
      if (spec.normal === '+z') {
        return Math.abs(spec.z - w.max.z) <= eps && spec.x - halfCap >= w.min.x - eps && spec.x + halfCap <= w.max.x + eps;
      }
      if (spec.normal === '-z') {
        return Math.abs(spec.z - w.min.z) <= eps && spec.x - halfCap >= w.min.x - eps && spec.x + halfCap <= w.max.x + eps;
      }
      if (spec.normal === '+x') {
        return Math.abs(spec.x - w.max.x) <= eps && spec.z - halfCap >= w.min.z - eps && spec.z + halfCap <= w.max.z + eps;
      }
      return Math.abs(spec.x - w.min.x) <= eps && spec.z - halfCap >= w.min.z - eps && spec.z + halfCap <= w.max.z + eps;
    });
    if (!backed) continue;
    boxes.push(
      wallPilasterBox(spec, halfCap, WALL_PILASTER_SPECS.capDepth, WALL_PILASTER_SPECS.bottomY, WALL_PILASTER_SPECS.baseTopY),
      wallPilasterBox(spec, halfShaft, WALL_PILASTER_SPECS.shaftDepth, WALL_PILASTER_SPECS.baseTopY, WALL_PILASTER_SPECS.capBottomY),
      wallPilasterBox(spec, halfCap, WALL_PILASTER_SPECS.capDepth, WALL_PILASTER_SPECS.capBottomY, WALL_PILASTER_SPECS.topY)
    );
  }
  return boxes;
}

export interface WallGaugeClusterSpec {
  readonly id: string;
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly normal: WallPilasterNormal;
}

/**
 * Dimensions and material finish for Sculta 3D `wall_gauge_cluster.glb` twin pressure-gauge
 * manifolds mounted flush on full-height perimeter walls at player eye level across all 4
 * facility rooms (`castShadow = false`, `receiveShadow = true`).
 */
export const WALL_GAUGE_CLUSTER_SPECS = {
  width: 0.78,
  height: 0.62,
  depth: 0.19,
  defaultY: 2.05,
  color: 0x5c6670,
  roughness: 0.44,
  metalness: 0.62
} as const;

export const SHIPPED_WALL_GAUGE_CLUSTERS: ReadonlyArray<WallGaugeClusterSpec> = [
  // Pressure Gallery / Branch A (4).
  { id: 'gallery-south-w', x: -10.5, y: WALL_GAUGE_CLUSTER_SPECS.defaultY, z: -20, normal: '+z' },
  { id: 'gallery-south-e', x: 10.5, y: WALL_GAUGE_CLUSTER_SPECS.defaultY, z: -20, normal: '+z' },
  { id: 'gallery-west-mid', x: -20, y: WALL_GAUGE_CLUSTER_SPECS.defaultY, z: -7, normal: '+x' },
  { id: 'gallery-east-mid', x: 20, y: WALL_GAUGE_CLUSTER_SPECS.defaultY, z: -7, normal: '-x' },
  // Crucible Hall (4).
  { id: 'hall-west-mid', x: -20, y: WALL_GAUGE_CLUSTER_SPECS.defaultY, z: 16.5, normal: '+x' },
  { id: 'hall-east-mid', x: 20, y: WALL_GAUGE_CLUSTER_SPECS.defaultY, z: 16.5, normal: '-x' },
  { id: 'hall-south-w', x: -12, y: WALL_GAUGE_CLUSTER_SPECS.defaultY, z: 8.5, normal: '+z' },
  { id: 'hall-north-w', x: -12, y: WALL_GAUGE_CLUSTER_SPECS.defaultY, z: 20, normal: '-z' },
  // Branch B — Thermal Line (2).
  { id: 'branch-b-west-mid', x: -8, y: WALL_GAUGE_CLUSTER_SPECS.defaultY, z: 25.5, normal: '+x' },
  { id: 'branch-b-east-mid', x: 8, y: WALL_GAUGE_CLUSTER_SPECS.defaultY, z: 25.5, normal: '-x' },
  // Branch C — Great Crucible (2).
  { id: 'branch-c-west-mid', x: 9, y: WALL_GAUGE_CLUSTER_SPECS.defaultY, z: 25.5, normal: '+x' },
  { id: 'branch-c-east-mid', x: 24, y: WALL_GAUGE_CLUSTER_SPECS.defaultY, z: 28, normal: '-x' }
];

/**
 * Pure helper returning only the wall gauge clusters whose full backplate width is backed
 * flush by a real full-height 4.0 m room wall inside `meshes`.
 */
function filterWallBackedSpecs<T extends WallGaugeClusterSpec>(
  meshes: ReadonlyArray<LabWorldMesh>,
  specs: ReadonlyArray<T>,
  width: number
): T[] {
  const eps = 1e-4;
  const fullWalls = meshes.filter(
    (mesh) =>
      mesh.model === undefined &&
      mesh.kind === 'box' &&
      isFinitePoint(mesh.min) &&
      isFinitePoint(mesh.max) &&
      Math.abs(mesh.min.y) <= eps &&
      Math.abs(mesh.max.y - WALL_TRIM_SPECS.wallHeight) <= eps
  );
  if (fullWalls.length === 0) return [];

  const halfW = width / 2;
  const placements: T[] = [];
  for (const spec of specs) {
    const backed = fullWalls.some((w) => {
      if (spec.normal === '+z') {
        return Math.abs(spec.z - w.max.z) <= eps && spec.x - halfW >= w.min.x - eps && spec.x + halfW <= w.max.x + eps;
      }
      if (spec.normal === '-z') {
        return Math.abs(spec.z - w.min.z) <= eps && spec.x - halfW >= w.min.x - eps && spec.x + halfW <= w.max.x + eps;
      }
      if (spec.normal === '+x') {
        return Math.abs(spec.x - w.max.x) <= eps && spec.z - halfW >= w.min.z - eps && spec.z + halfW <= w.max.z + eps;
      }
      return Math.abs(spec.x - w.min.x) <= eps && spec.z - halfW >= w.min.z - eps && spec.z + halfW <= w.max.z + eps;
    });
    if (backed) placements.push(spec);
  }
  return placements;
}

export function computeWallGaugeClusterPlacements(
  meshes: ReadonlyArray<LabWorldMesh>,
  specs: ReadonlyArray<WallGaugeClusterSpec> = SHIPPED_WALL_GAUGE_CLUSTERS
): WallGaugeClusterSpec[] {
  return filterWallBackedSpecs(meshes, specs, WALL_GAUGE_CLUSTER_SPECS.width);
}

/**
 * Dimensions and material finish for Sculta 3D `wall_valve_station.glb` shutoff gate-valve
 * stations mounted flush on full-height perimeter walls across all 4 facility rooms
 * (`castShadow = false`, `receiveShadow = true`).
 */
export const WALL_VALVE_STATION_SPECS = {
  width: 0.52,
  height: 0.88,
  depth: 0.24,
  defaultY: 1.65,
  color: 0x6b4b38,
  roughness: 0.42,
  metalness: 0.58
} as const;

export const SHIPPED_WALL_VALVE_STATIONS: ReadonlyArray<WallGaugeClusterSpec> = [
  // Pressure Gallery / Branch A (4).
  { id: 'gallery-south-w', x: -17, y: WALL_VALVE_STATION_SPECS.defaultY, z: -20, normal: '+z' },
  { id: 'gallery-south-e', x: 17, y: WALL_VALVE_STATION_SPECS.defaultY, z: -20, normal: '+z' },
  { id: 'gallery-west-s', x: -20, y: WALL_VALVE_STATION_SPECS.defaultY, z: -13, normal: '+x' },
  { id: 'gallery-east-s', x: 20, y: WALL_VALVE_STATION_SPECS.defaultY, z: -13, normal: '-x' },
  // Crucible Hall (4).
  { id: 'hall-west-s', x: -20, y: WALL_VALVE_STATION_SPECS.defaultY, z: 11.25, normal: '+x' },
  { id: 'hall-east-s', x: 20, y: WALL_VALVE_STATION_SPECS.defaultY, z: 11.25, normal: '-x' },
  { id: 'hall-south-e', x: 14, y: WALL_VALVE_STATION_SPECS.defaultY, z: 8.5, normal: '+z' },
  { id: 'hall-north-m', x: 4, y: WALL_VALVE_STATION_SPECS.defaultY, z: 20, normal: '-z' },
  // Branch B — Thermal Line (2).
  { id: 'branch-b-west-n', x: -8, y: WALL_VALVE_STATION_SPECS.defaultY, z: 28.5, normal: '+x' },
  { id: 'branch-b-east-n', x: 8, y: WALL_VALVE_STATION_SPECS.defaultY, z: 31.5, normal: '-x' },
  // Branch C — Great Crucible (2).
  { id: 'branch-c-west-n', x: 9, y: WALL_VALVE_STATION_SPECS.defaultY, z: 28.5, normal: '+x' },
  { id: 'branch-c-east-n', x: 24, y: WALL_VALVE_STATION_SPECS.defaultY, z: 31.5, normal: '-x' }
];

/**
 * Pure helper returning only the wall valve stations whose full backplate width is backed
 * flush by a real full-height 4.0 m room wall inside `meshes`.
 */
export function computeWallValveStationPlacements(
  meshes: ReadonlyArray<LabWorldMesh>,
  specs: ReadonlyArray<WallGaugeClusterSpec> = SHIPPED_WALL_VALVE_STATIONS
): WallGaugeClusterSpec[] {
  return filterWallBackedSpecs(meshes, specs, WALL_VALVE_STATION_SPECS.width);
}

export interface CornerRiserSpec {
  readonly id: string;
  readonly x: number;
  readonly z: number;
  readonly dirX: 1 | -1;
  readonly dirZ: 1 | -1;
}

export interface PerimeterPipeRunSpec {
  readonly id: string;
  readonly axis: 'x' | 'z';
  readonly wallCoord: number;
  readonly normal: WallPilasterNormal;
  readonly start: number;
  readonly end: number;
  readonly capStart?: boolean;
  readonly capEnd?: boolean;
}

/**
 * Industrial corner vertical wall-pipe risers and overhead perimeter twin utility pipe runs
 * across all 4 facility rooms. Pipes run in front of steel bay pilaster shafts (clamped by
 * flush saddle plates) and connect cleanly into the corner risers while clearing doorways,
 * beacons, signboards, lamp flanges, and wall coping in one merged draw call (`room-wall-pipes`).
 */
export const WALL_PIPE_SPECS = {
  riserBottomY: 0.004,
  riserBaseTopY: 0.1,
  riserTopY: 3.998,
  riserCapBottomY: 3.938,
  riserBaseOffsetMin: 0.03,
  riserBaseOffsetMax: 0.25,
  riserShaftOffsetMin: 0.06,
  riserShaftOffsetMax: 0.22,
  riserBandOffsetMin: 0.045,
  riserBandOffsetMax: 0.235,
  riserBandYs: [
    [0.98, 1.06],
    [1.98, 2.06],
    [2.98, 3.06]
  ] as const,
  mainPipeBottomY: 3.5,
  mainPipeTopY: 3.6,
  mainPipeDepthMin: 0.1,
  mainPipeDepthMax: 0.2,
  conduitBottomY: 3.63,
  conduitTopY: 3.69,
  conduitDepthMin: 0.1,
  conduitDepthMax: 0.16,
  clampBottomY: 3.49,
  clampTopY: 3.7,
  clampDepthMin: 0.09,
  clampDepthMax: 0.1,
  clampHalfWidth: 0.12,
  capWidth: 0.08,
  color: 0x3b424b,
  roughness: 0.44,
  metalness: 0.68
} as const;

export const SHIPPED_CORNER_RISERS: ReadonlyArray<CornerRiserSpec> = [
  // Pressure Gallery interior corners.
  { id: 'gallery-sw', x: -20, z: -20, dirX: 1, dirZ: 1 },
  { id: 'gallery-se', x: 20, z: -20, dirX: -1, dirZ: 1 },
  { id: 'gallery-nw', x: -20, z: 8.0, dirX: 1, dirZ: -1 },
  { id: 'gallery-ne', x: 20, z: 8.0, dirX: -1, dirZ: -1 },
  // Crucible Hall interior corners.
  { id: 'hall-sw', x: -20, z: 8.5, dirX: 1, dirZ: 1 },
  { id: 'hall-se', x: 20, z: 8.5, dirX: -1, dirZ: 1 },
  { id: 'hall-nw', x: -20, z: 20, dirX: 1, dirZ: -1 },
  { id: 'hall-ne', x: 20, z: 20, dirX: -1, dirZ: -1 },
  // Branch B — Thermal Line interior corners.
  { id: 'b-sw', x: -8, z: 21, dirX: 1, dirZ: 1 },
  { id: 'b-se', x: 8, z: 21, dirX: -1, dirZ: 1 },
  { id: 'b-nw', x: -8, z: 33, dirX: 1, dirZ: -1 },
  { id: 'b-ne', x: 8, z: 33, dirX: -1, dirZ: -1 },
  // Branch C — Great Crucible interior corners.
  { id: 'c-sw', x: 9, z: 21, dirX: 1, dirZ: 1 },
  { id: 'c-se', x: 24, z: 21, dirX: -1, dirZ: 1 },
  { id: 'c-nw', x: 9, z: 33, dirX: 1, dirZ: -1 },
  { id: 'c-ne', x: 24, z: 33, dirX: -1, dirZ: -1 }
];

export const SHIPPED_PERIMETER_PIPE_RUNS: ReadonlyArray<PerimeterPipeRunSpec> = [
  // Pressure Gallery.
  { id: 'gallery-south', axis: 'x', wallCoord: -20, normal: '+z', start: -19.78, end: 19.78 },
  { id: 'gallery-west', axis: 'z', wallCoord: -20, normal: '+x', start: -19.78, end: 7.78 },
  { id: 'gallery-east', axis: 'z', wallCoord: 20, normal: '-x', start: -19.78, end: 7.78 },
  { id: 'gallery-north-w', axis: 'x', wallCoord: 8.0, normal: '-z', start: -19.78, end: -7.8, capEnd: true },
  { id: 'gallery-north-e', axis: 'x', wallCoord: 8.0, normal: '-z', start: -4.2, end: 19.78, capStart: true },
  // Crucible Hall.
  { id: 'hall-west', axis: 'z', wallCoord: -20, normal: '+x', start: 8.72, end: 19.78 },
  { id: 'hall-east', axis: 'z', wallCoord: 20, normal: '-x', start: 8.72, end: 19.78 },
  { id: 'hall-south-w', axis: 'x', wallCoord: 8.5, normal: '+z', start: -19.78, end: -7.8, capEnd: true },
  { id: 'hall-south-e', axis: 'x', wallCoord: 8.5, normal: '+z', start: -4.2, end: 19.78, capStart: true },
  { id: 'hall-north-w', axis: 'x', wallCoord: 20, normal: '-z', start: -19.78, end: -1.8, capEnd: true },
  { id: 'hall-north-m', axis: 'x', wallCoord: 20, normal: '-z', start: 1.8, end: 10.2, capStart: true, capEnd: true },
  { id: 'hall-north-e', axis: 'x', wallCoord: 20, normal: '-z', start: 13.8, end: 19.78, capStart: true },
  // Branch B — Thermal Line.
  { id: 'b-west', axis: 'z', wallCoord: -8, normal: '+x', start: 21.22, end: 32.78 },
  { id: 'b-east', axis: 'z', wallCoord: 8, normal: '-x', start: 21.22, end: 32.78 },
  { id: 'b-north', axis: 'x', wallCoord: 33, normal: '-z', start: -7.78, end: 7.78 },
  { id: 'b-south-w', axis: 'x', wallCoord: 21, normal: '+z', start: -7.78, end: -1.8, capEnd: true },
  { id: 'b-south-e', axis: 'x', wallCoord: 21, normal: '+z', start: 1.8, end: 7.78, capStart: true },
  // Branch C — Great Crucible.
  { id: 'c-west', axis: 'z', wallCoord: 9, normal: '+x', start: 21.22, end: 32.78 },
  { id: 'c-east', axis: 'z', wallCoord: 24, normal: '-x', start: 21.22, end: 32.78 },
  { id: 'c-north', axis: 'x', wallCoord: 33, normal: '-z', start: 9.22, end: 23.78 },
  { id: 'c-south-w', axis: 'x', wallCoord: 21, normal: '+z', start: 9.22, end: 10.2, capEnd: true },
  { id: 'c-south-e', axis: 'x', wallCoord: 21, normal: '+z', start: 13.8, end: 23.78, capStart: true }
];

function cornerOffsetRange(
  origin: number,
  dir: 1 | -1,
  offsetMin: number,
  offsetMax: number
): [number, number] {
  return dir > 0 ? [origin + offsetMin, origin + offsetMax] : [origin - offsetMax, origin - offsetMin];
}

function wallDepthRange(
  wallCoord: number,
  normal: WallPilasterNormal,
  depthMin: number,
  depthMax: number
): [number, number] {
  return normal === '+x' || normal === '+z'
    ? [wallCoord + depthMin, wallCoord + depthMax]
    : [wallCoord - depthMax, wallCoord - depthMin];
}

function perimeterWallBox(
  axis: 'x' | 'z',
  wallCoord: number,
  normal: WallPilasterNormal,
  minAlong: number,
  maxAlong: number,
  depthMin: number,
  depthMax: number,
  minY: number,
  maxY: number
): WallTrimBox {
  const [dMin, dMax] = wallDepthRange(wallCoord, normal, depthMin, depthMax);
  if (axis === 'x') {
    return {
      min: { x: minAlong, y: minY, z: dMin },
      max: { x: maxAlong, y: maxY, z: dMax }
    };
  }
  return {
    min: { x: dMin, y: minY, z: minAlong },
    max: { x: dMax, y: maxY, z: maxAlong }
  };
}

/**
 * Pure helper generating non-overlapping corner vertical wall-pipe risers, horizontal twin
 * perimeter utility pipe runs, pilaster saddle clamps, and doorway-end return riser stubs —
 * emitted only when backed by real full-height 4 m room walls inside `meshes`.
 */
export function computeWallPipeBoxes(
  meshes: ReadonlyArray<LabWorldMesh>,
  risers: ReadonlyArray<CornerRiserSpec> = SHIPPED_CORNER_RISERS,
  runs: ReadonlyArray<PerimeterPipeRunSpec> = SHIPPED_PERIMETER_PIPE_RUNS,
  pilasters: ReadonlyArray<WallPilasterSpec> = SHIPPED_WALL_PILASTERS
): WallTrimBox[] {
  const eps = 1e-4;
  const fullWalls = meshes.filter(
    (mesh) =>
      mesh.model === undefined &&
      mesh.kind === 'box' &&
      isFinitePoint(mesh.min) &&
      isFinitePoint(mesh.max) &&
      Math.abs(mesh.min.y) <= eps &&
      Math.abs(mesh.max.y - WALL_TRIM_SPECS.wallHeight) <= eps
  );
  if (fullWalls.length === 0) return [];

  const wallBackedAt = (wallCoord: number, normal: WallPilasterNormal, minAlong: number, maxAlong: number): boolean =>
    fullWalls.some((w) => {
      if (normal === '+z') {
        return Math.abs(wallCoord - w.max.z) <= eps && minAlong >= w.min.x - eps && maxAlong <= w.max.x + eps;
      }
      if (normal === '-z') {
        return Math.abs(wallCoord - w.min.z) <= eps && minAlong >= w.min.x - eps && maxAlong <= w.max.x + eps;
      }
      if (normal === '+x') {
        return Math.abs(wallCoord - w.max.x) <= eps && minAlong >= w.min.z - eps && maxAlong <= w.max.z + eps;
      }
      return Math.abs(wallCoord - w.min.x) <= eps && minAlong >= w.min.z - eps && maxAlong <= w.max.z + eps;
    });

  const s = WALL_PIPE_SPECS;
  const boxes: WallTrimBox[] = [];

  for (const r of risers) {
    const normalX: WallPilasterNormal = r.dirX > 0 ? '+x' : '-x';
    const normalZ: WallPilasterNormal = r.dirZ > 0 ? '+z' : '-z';
    if (!wallBackedAt(r.x, normalX, r.z, r.z)) continue;
    if (!wallBackedAt(r.z, normalZ, r.x, r.x)) continue;

    const pushCornerTier = (offMin: number, offMax: number, minY: number, maxY: number) => {
      const [xMin, xMax] = cornerOffsetRange(r.x, r.dirX, offMin, offMax);
      const [zMin, zMax] = cornerOffsetRange(r.z, r.dirZ, offMin, offMax);
      boxes.push({ min: { x: xMin, y: minY, z: zMin }, max: { x: xMax, y: maxY, z: zMax } });
    };

    pushCornerTier(s.riserBaseOffsetMin, s.riserBaseOffsetMax, s.riserBottomY, s.riserBaseTopY);
    let cursorY: number = s.riserBaseTopY;
    for (const [bandMinY, bandMaxY] of s.riserBandYs) {
      pushCornerTier(s.riserShaftOffsetMin, s.riserShaftOffsetMax, cursorY, bandMinY);
      pushCornerTier(s.riserBandOffsetMin, s.riserBandOffsetMax, bandMinY, bandMaxY);
      cursorY = bandMaxY;
    }
    pushCornerTier(s.riserShaftOffsetMin, s.riserShaftOffsetMax, cursorY, s.riserCapBottomY);
    pushCornerTier(s.riserBaseOffsetMin, s.riserBaseOffsetMax, s.riserCapBottomY, s.riserTopY);
  }

  for (const run of runs) {
    if (run.end <= run.start) continue;
    if (!wallBackedAt(run.wallCoord, run.normal, run.start, run.end)) continue;

    boxes.push(
      perimeterWallBox(
        run.axis,
        run.wallCoord,
        run.normal,
        run.start,
        run.end,
        s.mainPipeDepthMin,
        s.mainPipeDepthMax,
        s.mainPipeBottomY,
        s.mainPipeTopY
      ),
      perimeterWallBox(
        run.axis,
        run.wallCoord,
        run.normal,
        run.start,
        run.end,
        s.conduitDepthMin,
        s.conduitDepthMax,
        s.conduitBottomY,
        s.conduitTopY
      )
    );

    if (run.capStart) {
      boxes.push(
        perimeterWallBox(
          run.axis,
          run.wallCoord,
          run.normal,
          run.start,
          Math.min(run.end, run.start + s.capWidth),
          s.conduitDepthMin,
          s.conduitDepthMax,
          s.conduitTopY,
          s.riserTopY
        )
      );
    }
    if (run.capEnd) {
      boxes.push(
        perimeterWallBox(
          run.axis,
          run.wallCoord,
          run.normal,
          Math.max(run.start, run.end - s.capWidth),
          run.end,
          s.conduitDepthMin,
          s.conduitDepthMax,
          s.conduitTopY,
          s.riserTopY
        )
      );
    }

    for (const pilaster of pilasters) {
      if (pilaster.normal !== run.normal) continue;
      const wallPos = run.axis === 'x' ? pilaster.z : pilaster.x;
      if (Math.abs(wallPos - run.wallCoord) > eps) continue;
      const alongPos = run.axis === 'x' ? pilaster.x : pilaster.z;
      if (alongPos - s.clampHalfWidth < run.start - eps || alongPos + s.clampHalfWidth > run.end + eps) continue;
      if (!wallBackedAt(run.wallCoord, run.normal, alongPos - s.clampHalfWidth, alongPos + s.clampHalfWidth)) continue;
      boxes.push(
        perimeterWallBox(
          run.axis,
          run.wallCoord,
          run.normal,
          alongPos - s.clampHalfWidth,
          alongPos + s.clampHalfWidth,
          s.clampDepthMin,
          s.clampDepthMax,
          s.clampBottomY,
          s.clampTopY
        )
      );
    }
  }

  return boxes;
}

export interface FloorConduitSegment {
  readonly start: { readonly x: number; readonly z: number };
  readonly end: { readonly x: number; readonly z: number };
}

export interface FloorConduitRunSpec {
  readonly doorId: string;
  readonly trunkX: number;
  readonly segments: ReadonlyArray<FloorConduitSegment>;
  readonly junctions: ReadonlyArray<{ readonly x: number; readonly z: number }>;
}

/**
 * Low-profile floor cable-tray conduit runs guiding the eye from the Great Regulator plinth
 * to all 3 branch doorway thresholds. Outer trays share one merged steel draw call; center
 * conductor rails energise per branch directly from each vertical `power-trunk` colour.
 */
export const FLOOR_CONDUIT_SPECS = {
  baseBottomY: 0.004,
  bedTopY: 0.011,
  railTopY: 0.024,
  busBottomY: 0.011,
  busTopY: 0.021,
  halfWidth: 0.22,
  railWidth: 0.045,
  busHalfWidth: 0.055,
  rungSpacing: 0.72,
  rungHalfLen: 0.035,
  rungTopY: 0.015,
  junctionHalfSize: 0.26,
  junctionTopY: 0.028,
  junctionCapHalfSize: 0.07,
  junctionCapTopY: 0.032,
  trayColor: 0x353b42,
  trayRoughness: 0.56,
  trayMetalness: 0.58,
  offColor: 0x3a3f45,
  onColor: 0xd2b04f,
  onEmissiveIntensity: 0.55
} as const;

export const SHIPPED_FLOOR_CONDUITS: ReadonlyArray<FloorConduitRunSpec> = [
  {
    doorId: 'door/branch-a',
    trunkX: -6,
    segments: [
      { start: { x: -3.0, z: 15.5 }, end: { x: -5.74, z: 15.5 } },
      { start: { x: -6.0, z: 15.24 }, end: { x: -6.0, z: 8.98 } }
    ],
    junctions: [{ x: -6.0, z: 15.5 }]
  },
  {
    doorId: 'door/branch-b',
    trunkX: 0,
    segments: [{ start: { x: 0, z: 17.0 }, end: { x: 0, z: 18.82 } }],
    junctions: []
  },
  {
    doorId: 'door/branch-c',
    trunkX: 12,
    segments: [
      { start: { x: 3.0, z: 15.5 }, end: { x: 11.74, z: 15.5 } },
      { start: { x: 12.0, z: 15.76 }, end: { x: 12.0, z: 18.82 } }
    ],
    junctions: [{ x: 12.0, z: 15.5 }]
  }
];

/**
 * Pure helper mapping each branch doorway's floor conduit run to `true` when its vertical
 * `power-trunk` mesh is energised (`0xd2b04f`), ignoring the horizontal shared bus trunk.
 */
export function resolveFloorConduitStates(
  meshes: ReadonlyArray<LabWorldMesh>,
  specs: ReadonlyArray<FloorConduitRunSpec> = SHIPPED_FLOOR_CONDUITS
): Map<string, boolean> {
  const states = new Map<string, boolean>();
  for (const spec of specs) {
    let energised = false;
    for (const mesh of meshes) {
      if (mesh.model !== 'power-trunk') continue;
      if (!isFinitePoint(mesh.min) || !isFinitePoint(mesh.max)) continue;
      const sizeX = mesh.max.x - mesh.min.x;
      const sizeZ = mesh.max.z - mesh.min.z;
      if (sizeZ <= sizeX) continue;
      const cx = (mesh.min.x + mesh.max.x) / 2;
      if (Math.abs(cx - spec.trunkX) < 0.25 && mesh.color === FLOOR_CONDUIT_SPECS.onColor) {
        energised = true;
        break;
      }
    }
    states.set(spec.doorId, energised);
  }
  return states;
}

/**
 * Pure helper generating non-overlapping floor cable-tray beds, outer flange rails,
 * transverse rungs, corner junction plates, and per-branch conductor strips — emitted only
 * when both the Crucible Hall floor and `regulator-plinth` exist inside `meshes`.
 */
export function computeFloorConduitGeometry(
  meshes: ReadonlyArray<LabWorldMesh>,
  specs: ReadonlyArray<FloorConduitRunSpec> = SHIPPED_FLOOR_CONDUITS
): { trayBoxes: WallTrimBox[]; busBoxesByDoor: Map<string, WallTrimBox[]> } {
  const eps = 1e-4;
  const hasPlinth = meshes.some(
    (mesh) => mesh.model === 'regulator-plinth' && isFinitePoint(mesh.min) && isFinitePoint(mesh.max)
  );
  const hasHallFloor = meshes.some(
    (mesh) =>
      mesh.model === undefined &&
      mesh.kind === 'box' &&
      isFinitePoint(mesh.min) &&
      isFinitePoint(mesh.max) &&
      isFloorSurfaceBox(mesh.min, mesh.max) &&
      mesh.min.x <= -12 + eps &&
      mesh.max.x >= 13 - eps &&
      mesh.min.z <= 8.5 + eps &&
      mesh.max.z >= 19.5 - eps
  );
  if (!hasPlinth || !hasHallFloor) {
    return { trayBoxes: [], busBoxesByDoor: new Map() };
  }

  const s = FLOOR_CONDUIT_SPECS;
  const trayBoxes: WallTrimBox[] = [];
  const busBoxesByDoor = new Map<string, WallTrimBox[]>();

  for (const spec of specs) {
    const busBoxes: WallTrimBox[] = [];
    for (const seg of spec.segments) {
      const dx = seg.end.x - seg.start.x;
      const dz = seg.end.z - seg.start.z;
      const alongX = Math.abs(dx) >= Math.abs(dz);
      const minX = Math.min(seg.start.x, seg.end.x);
      const maxX = Math.max(seg.start.x, seg.end.x);
      const minZ = Math.min(seg.start.z, seg.end.z);
      const maxZ = Math.max(seg.start.z, seg.end.z);
      const span = alongX ? maxX - minX : maxZ - minZ;
      if (span <= eps) continue;

      if (alongX) {
        const cz = (minZ + maxZ) / 2;
        trayBoxes.push(
          { min: { x: minX, y: s.baseBottomY, z: cz - s.halfWidth }, max: { x: maxX, y: s.bedTopY, z: cz + s.halfWidth } },
          { min: { x: minX, y: s.bedTopY, z: cz - s.halfWidth }, max: { x: maxX, y: s.railTopY, z: cz - s.halfWidth + s.railWidth } },
          { min: { x: minX, y: s.bedTopY, z: cz + s.halfWidth - s.railWidth }, max: { x: maxX, y: s.railTopY, z: cz + s.halfWidth } }
        );
        busBoxes.push({
          min: { x: minX, y: s.busBottomY, z: cz - s.busHalfWidth },
          max: { x: maxX, y: s.busTopY, z: cz + s.busHalfWidth }
        });
        const innerOuter = s.halfWidth - s.railWidth;
        if (span > s.rungSpacing * 0.6) {
          const count = Math.max(1, Math.floor(span / s.rungSpacing));
          const step = span / (count + 1);
          for (let i = 1; i <= count; i += 1) {
            const rx = minX + i * step;
            trayBoxes.push(
              { min: { x: rx - s.rungHalfLen, y: s.bedTopY, z: cz - innerOuter }, max: { x: rx + s.rungHalfLen, y: s.rungTopY, z: cz - s.busHalfWidth } },
              { min: { x: rx - s.rungHalfLen, y: s.bedTopY, z: cz + s.busHalfWidth }, max: { x: rx + s.rungHalfLen, y: s.rungTopY, z: cz + innerOuter } }
            );
          }
        }
      } else {
        const cx = (minX + maxX) / 2;
        trayBoxes.push(
          { min: { x: cx - s.halfWidth, y: s.baseBottomY, z: minZ }, max: { x: cx + s.halfWidth, y: s.bedTopY, z: maxZ } },
          { min: { x: cx - s.halfWidth, y: s.bedTopY, z: minZ }, max: { x: cx - s.halfWidth + s.railWidth, y: s.railTopY, z: maxZ } },
          { min: { x: cx + s.halfWidth - s.railWidth, y: s.bedTopY, z: minZ }, max: { x: cx + s.halfWidth, y: s.railTopY, z: maxZ } }
        );
        busBoxes.push({
          min: { x: cx - s.busHalfWidth, y: s.busBottomY, z: minZ },
          max: { x: cx + s.busHalfWidth, y: s.busTopY, z: maxZ }
        });
        const innerOuter = s.halfWidth - s.railWidth;
        if (span > s.rungSpacing * 0.6) {
          const count = Math.max(1, Math.floor(span / s.rungSpacing));
          const step = span / (count + 1);
          for (let i = 1; i <= count; i += 1) {
            const rz = minZ + i * step;
            trayBoxes.push(
              { min: { x: cx - innerOuter, y: s.bedTopY, z: rz - s.rungHalfLen }, max: { x: cx - s.busHalfWidth, y: s.rungTopY, z: rz + s.rungHalfLen } },
              { min: { x: cx + s.busHalfWidth, y: s.bedTopY, z: rz - s.rungHalfLen }, max: { x: cx + innerOuter, y: s.rungTopY, z: rz + s.rungHalfLen } }
            );
          }
        }
      }
    }

    for (const j of spec.junctions) {
      trayBoxes.push({
        min: { x: j.x - s.junctionHalfSize, y: s.baseBottomY, z: j.z - s.junctionHalfSize },
        max: { x: j.x + s.junctionHalfSize, y: s.junctionTopY, z: j.z + s.junctionHalfSize }
      });
      busBoxes.push({
        min: { x: j.x - s.junctionCapHalfSize, y: s.junctionTopY, z: j.z - s.junctionCapHalfSize },
        max: { x: j.x + s.junctionCapHalfSize, y: s.junctionCapTopY, z: j.z + s.junctionCapHalfSize }
      });
    }

    busBoxesByDoor.set(spec.doorId, busBoxes);
  }

  return { trayBoxes, busBoxesByDoor };
}

export type FloorGrateKind = 'grate' | 'hatch';

export interface FloorGrateSpec {
  readonly id: string;
  readonly kind: FloorGrateKind;
  readonly minX: number;
  readonly maxX: number;
  readonly minZ: number;
  readonly maxZ: number;
}

/**
 * Low-profile industrial steel floor drainage grates and bolted inspection hatches placed
 * across open floor bays of all 4 facility rooms. Outer frames, slats, lids, bolts, and
 * handles merge into one steel draw call; recessed dark sump liners merge into one matte
 * backing draw call (`castShadow = false`, `receiveShadow = true`).
 */
export const FLOOR_GRATE_SPECS = {
  baseBottomY: 0.004,
  recessTopY: 0.008,
  frameTopY: 0.018,
  frameWidth: 0.08,
  slatTopY: 0.017,
  slatWidth: 0.04,
  slatSpacing: 0.14,
  tieHalfWidth: 0.025,
  hatchLidGap: 0.024,
  hatchLidTopY: 0.019,
  hatchBoltHalfSize: 0.028,
  hatchBoltInset: 0.1,
  hatchBoltTopY: 0.026,
  hatchCleatHalfWidth: 0.022,
  hatchHandleHalfLen: 0.14,
  hatchHandleHalfWidth: 0.022,
  hatchCleatTopY: 0.025,
  hatchBarTopY: 0.03,
  recessColor: 0x15181c,
  recessRoughness: 0.92,
  recessMetalness: 0.15,
  steelColor: 0x3b424a,
  steelRoughness: 0.48,
  steelMetalness: 0.64
} as const;

export const SHIPPED_FLOOR_GRATES: ReadonlyArray<FloorGrateSpec> = [
  // Crucible Hall (6)
  { id: 'hall-grate-west', kind: 'grate', minX: -15.0, maxX: -9.0, minZ: 12.6, maxZ: 13.6 },
  { id: 'hall-grate-east', kind: 'grate', minX: 14.0, maxX: 18.0, minZ: 12.6, maxZ: 13.6 },
  { id: 'hall-grate-range-side', kind: 'grate', minX: 5.4, maxX: 9.0, minZ: 12.2, maxZ: 13.0 },
  { id: 'hall-hatch-sw', kind: 'hatch', minX: -16.0, maxX: -14.4, minZ: 9.6, maxZ: 11.2 },
  { id: 'hall-hatch-nw', kind: 'hatch', minX: -16.0, maxX: -14.4, minZ: 16.8, maxZ: 18.4 },
  { id: 'hall-hatch-ne', kind: 'hatch', minX: 16.0, maxX: 17.6, minZ: 16.8, maxZ: 18.4 },
  // Pressure Gallery / Branch A (7)
  { id: 'gallery-grate-west-aisle', kind: 'grate', minX: -4.0, maxX: -2.8, minZ: -7.0, maxZ: 3.0 },
  { id: 'gallery-grate-east-aisle', kind: 'grate', minX: 2.8, maxX: 4.0, minZ: -7.0, maxZ: 3.0 },
  { id: 'gallery-grate-cross', kind: 'grate', minX: -2.2, maxX: 2.2, minZ: -9.2, maxZ: -8.2 },
  { id: 'gallery-hatch-sw', kind: 'hatch', minX: -15.2, maxX: -13.6, minZ: -14.8, maxZ: -13.2 },
  { id: 'gallery-hatch-nw', kind: 'hatch', minX: -15.2, maxX: -13.6, minZ: 2.2, maxZ: 3.8 },
  { id: 'gallery-hatch-se', kind: 'hatch', minX: 13.6, maxX: 15.2, minZ: -14.8, maxZ: -13.2 },
  { id: 'gallery-hatch-ne', kind: 'hatch', minX: 13.6, maxX: 15.2, minZ: 2.2, maxZ: 3.8 },
  // Thermal Line / Branch B (3)
  { id: 'branch-b-grate-center', kind: 'grate', minX: -1.4, maxX: 1.4, minZ: 25.4, maxZ: 26.4 },
  { id: 'branch-b-grate-west', kind: 'grate', minX: -6.4, maxX: -5.2, minZ: 25.8, maxZ: 29.4 },
  { id: 'branch-b-hatch-nw', kind: 'hatch', minX: -6.8, maxX: -5.4, minZ: 30.6, maxZ: 32.0 },
  // Great Crucible / Branch C (3)
  { id: 'branch-c-grate-east', kind: 'grate', minX: 18.2, maxX: 22.0, minZ: 26.6, maxZ: 27.6 },
  { id: 'branch-c-grate-south', kind: 'grate', minX: 17.0, maxX: 20.2, minZ: 21.3, maxZ: 22.1 },
  { id: 'branch-c-hatch-sw', kind: 'hatch', minX: 10.4, maxX: 11.8, minZ: 29.8, maxZ: 31.2 }
];

/**
 * Pure helper generating strictly non-overlapping recessed pit backing boxes and raised steel
 * frame/slat/lid/bolt/handle boxes for each floor grate or hatch whose XZ footprint sits
 * fully on a real floor mesh inside `meshes`.
 */
export function computeFloorGrateBoxes(
  meshes: ReadonlyArray<LabWorldMesh>,
  specs: ReadonlyArray<FloorGrateSpec> = SHIPPED_FLOOR_GRATES
): { recessBoxes: WallTrimBox[]; steelBoxes: WallTrimBox[] } {
  const eps = 1e-4;
  const floorMeshes = meshes.filter(
    (mesh) =>
      mesh.model === undefined &&
      mesh.kind === 'box' &&
      isFinitePoint(mesh.min) &&
      isFinitePoint(mesh.max) &&
      isFloorSurfaceBox(mesh.min, mesh.max)
  );
  if (floorMeshes.length === 0) {
    return { recessBoxes: [], steelBoxes: [] };
  }

  const s = FLOOR_GRATE_SPECS;
  const fw = s.frameWidth;
  const recessBoxes: WallTrimBox[] = [];
  const steelBoxes: WallTrimBox[] = [];

  for (const spec of specs) {
    const supported = floorMeshes.some(
      (f) =>
        spec.minX >= f.min.x - eps &&
        spec.maxX <= f.max.x + eps &&
        spec.minZ >= f.min.z - eps &&
        spec.maxZ <= f.max.z + eps
    );
    if (!supported) continue;

    const ix0 = spec.minX + fw;
    const ix1 = spec.maxX - fw;
    const iz0 = spec.minZ + fw;
    const iz1 = spec.maxZ - fw;
    if (ix1 - ix0 <= 0.1 || iz1 - iz0 <= 0.1) continue;

    // 4 disjoint outer perimeter frame rails.
    steelBoxes.push(
      { min: { x: spec.minX, y: s.baseBottomY, z: spec.minZ }, max: { x: spec.minX + fw, y: s.frameTopY, z: spec.maxZ } },
      { min: { x: spec.maxX - fw, y: s.baseBottomY, z: spec.minZ }, max: { x: spec.maxX, y: s.frameTopY, z: spec.maxZ } },
      { min: { x: ix0, y: s.baseBottomY, z: spec.minZ }, max: { x: ix1, y: s.frameTopY, z: spec.minZ + fw } },
      { min: { x: ix0, y: s.baseBottomY, z: spec.maxZ - fw }, max: { x: ix1, y: s.frameTopY, z: spec.maxZ } }
    );

    // Dark matte recessed pit / shadow-gap liner strictly below slats/lid.
    recessBoxes.push({
      min: { x: ix0, y: s.baseBottomY, z: iz0 },
      max: { x: ix1, y: s.recessTopY, z: iz1 }
    });

    const cx = (ix0 + ix1) / 2;
    const cz = (iz0 + iz1) / 2;

    if (spec.kind === 'grate') {
      const innerSpanX = ix1 - ix0;
      const innerSpanZ = iz1 - iz0;
      const halfSlat = s.slatWidth / 2;
      if (innerSpanX >= innerSpanZ) {
        // E–W trench grate: longitudinal tie strap along X, bearing slats split along Z.
        steelBoxes.push({
          min: { x: ix0, y: s.recessTopY, z: cz - s.tieHalfWidth },
          max: { x: ix1, y: s.slatTopY, z: cz + s.tieHalfWidth }
        });
        const count = Math.max(1, Math.floor(innerSpanX / s.slatSpacing));
        const step = innerSpanX / (count + 1);
        for (let i = 1; i <= count; i += 1) {
          const sx = ix0 + i * step;
          steelBoxes.push(
            { min: { x: sx - halfSlat, y: s.recessTopY, z: iz0 }, max: { x: sx + halfSlat, y: s.slatTopY, z: cz - s.tieHalfWidth } },
            { min: { x: sx - halfSlat, y: s.recessTopY, z: cz + s.tieHalfWidth }, max: { x: sx + halfSlat, y: s.slatTopY, z: iz1 } }
          );
        }
      } else {
        // N–S trench grate: longitudinal tie strap along Z, bearing slats split along X.
        steelBoxes.push({
          min: { x: cx - s.tieHalfWidth, y: s.recessTopY, z: iz0 },
          max: { x: cx + s.tieHalfWidth, y: s.slatTopY, z: iz1 }
        });
        const count = Math.max(1, Math.floor(innerSpanZ / s.slatSpacing));
        const step = innerSpanZ / (count + 1);
        for (let i = 1; i <= count; i += 1) {
          const sz = iz0 + i * step;
          steelBoxes.push(
            { min: { x: ix0, y: s.recessTopY, z: sz - halfSlat }, max: { x: cx - s.tieHalfWidth, y: s.slatTopY, z: sz + halfSlat } },
            { min: { x: cx + s.tieHalfWidth, y: s.recessTopY, z: sz - halfSlat }, max: { x: ix1, y: s.slatTopY, z: sz + halfSlat } }
          );
        }
      }
      continue;
    }

    // Bolted inspection hatch: inset steel lid, 4 corner hex bolt bosses, and center lift handle.
    const lx0 = ix0 + s.hatchLidGap;
    const lx1 = ix1 - s.hatchLidGap;
    const lz0 = iz0 + s.hatchLidGap;
    const lz1 = iz1 - s.hatchLidGap;
    if (lx1 - lx0 <= 0.08 || lz1 - lz0 <= 0.08) continue;

    steelBoxes.push({
      min: { x: lx0, y: s.recessTopY, z: lz0 },
      max: { x: lx1, y: s.hatchLidTopY, z: lz1 }
    });

    const b = s.hatchBoltHalfSize;
    const inset = s.hatchBoltInset;
    if (lx1 - lx0 > (inset + b) * 2 && lz1 - lz0 > (inset + b) * 2) {
      const boltCoords: ReadonlyArray<readonly [number, number]> = [
        [lx0 + inset, lz0 + inset],
        [lx1 - inset, lz0 + inset],
        [lx0 + inset, lz1 - inset],
        [lx1 - inset, lz1 - inset]
      ];
      for (const [bx, bz] of boltCoords) {
        steelBoxes.push({
          min: { x: bx - b, y: s.hatchLidTopY, z: bz - b },
          max: { x: bx + b, y: s.hatchBoltTopY, z: bz + b }
        });
      }
    }

    const hlen = s.hatchHandleHalfLen;
    const hhw = s.hatchHandleHalfWidth;
    const chw = s.hatchCleatHalfWidth;
    if (lx1 - lx0 > hlen * 2 + 0.1) {
      steelBoxes.push(
        { min: { x: cx - hlen, y: s.hatchLidTopY, z: cz - hhw }, max: { x: cx - hlen + chw * 2, y: s.hatchCleatTopY, z: cz + hhw } },
        { min: { x: cx + hlen - chw * 2, y: s.hatchLidTopY, z: cz - hhw }, max: { x: cx + hlen, y: s.hatchCleatTopY, z: cz + hhw } },
        { min: { x: cx - hlen, y: s.hatchCleatTopY, z: cz - hhw }, max: { x: cx + hlen, y: s.hatchBarTopY, z: cz + hhw } }
      );
    }
  }

  return { recessBoxes, steelBoxes };
}

export type CeilingTrussAxis = 'x' | 'z';

export interface CeilingTrussSpec {
  readonly id: string;
  readonly axis: CeilingTrussAxis;
  /** Perpendicular coordinate (Z when spanning X, X when spanning Z). */
  readonly coord: number;
  /** Inner wall face start coordinate along `axis`. */
  readonly start: number;
  /** Inner wall face end coordinate along `axis`. */
  readonly end: number;
}

export interface CeilingPurlinSpec {
  readonly id: string;
  readonly axis: CeilingTrussAxis;
  /** Perpendicular coordinate (Z when spanning X, X when spanning Z). */
  readonly coord: number;
  /** Inner wall face start coordinate along `axis`. */
  readonly start: number;
  /** Inner wall face end coordinate along `axis`. */
  readonly end: number;
}

/**
 * Overhead open-bay structural steel ceiling trusses and roof purlins spanning full-height
 * room walls across Pressure Gallery, Crucible Hall, Branch B, and Branch C. Mounted above
 * the upper wall coping (`4.09 m`) and rendered as one merged non-shadow-casting mesh
 * (`room-ceiling-trusses`) so the key directional light and open sky-well over the Great
 * Regulator remain unobstructed.
 */
export const CEILING_TRUSS_SPECS = {
  bottomY: WALL_TRIM_SPECS.copingUpperTopY,
  bottomChordTopY: 4.23,
  topChordBottomY: 4.71,
  topChordTopY: 4.87,
  purlinBottomY: 4.87,
  purlinTopY: 4.97,
  bottomChordHalfWidth: 0.1,
  topChordHalfWidth: 0.12,
  postHalfWidth: 0.07,
  postHalfThickness: 0.05,
  purlinHalfWidth: 0.07,
  wallBearing: 0.25,
  targetBayLength: 3.0,
  color: 0x383f47,
  roughness: 0.5,
  metalness: 0.62
} as const;

export const SHIPPED_CEILING_TRUSSES: ReadonlyArray<CeilingTrussSpec> = [
  // Pressure Gallery (E-W trusses seated directly above paired west/east wall pilasters).
  { id: 'gallery-ew-s3', axis: 'x', coord: -16, start: -20, end: 20 },
  { id: 'gallery-ew-s2', axis: 'x', coord: -10, start: -20, end: 20 },
  { id: 'gallery-ew-s1', axis: 'x', coord: -4, start: -20, end: 20 },
  { id: 'gallery-ew-s0', axis: 'x', coord: 2, start: -20, end: 20 },
  // Crucible Hall (N-S trusses flanking the Great Regulator sky-well atrium).
  { id: 'hall-ns-w2', axis: 'z', coord: -14, start: 8.5, end: 20 },
  { id: 'hall-ns-w1', axis: 'z', coord: -10, start: 8.5, end: 20 },
  { id: 'hall-ns-e1', axis: 'z', coord: 6, start: 8.5, end: 20 },
  { id: 'hall-ns-e2', axis: 'z', coord: 16, start: 8.5, end: 20 },
  // Branch B — Thermal Line (E-W trusses seated above west/east pilasters).
  { id: 'branch-b-ew-1', axis: 'x', coord: 24, start: -8, end: 8 },
  { id: 'branch-b-ew-2', axis: 'x', coord: 27, start: -8, end: 8 },
  { id: 'branch-b-ew-3', axis: 'x', coord: 30, start: -8, end: 8 },
  // Branch C — Great Crucible (E-W trusses clearing lamp mounts and doorways).
  { id: 'branch-c-ew-1', axis: 'x', coord: 24, start: 9, end: 24 },
  { id: 'branch-c-ew-2', axis: 'x', coord: 27, start: 9, end: 24 },
  { id: 'branch-c-ew-3', axis: 'x', coord: 30, start: 9, end: 24 }
];

export const SHIPPED_CEILING_PURLINS: ReadonlyArray<CeilingPurlinSpec> = [
  // Pressure Gallery longitudinal tie-purlins.
  { id: 'gallery-purlin-w', axis: 'z', coord: -12, start: -20, end: 8 },
  { id: 'gallery-purlin-c', axis: 'z', coord: 0, start: -20, end: 8 },
  { id: 'gallery-purlin-e', axis: 'z', coord: 12, start: -20, end: 8 },
  // Branch B purlins framing the central thermal pendant lamp.
  { id: 'branch-b-purlin-w', axis: 'z', coord: -4, start: 21, end: 33 },
  { id: 'branch-b-purlin-e', axis: 'z', coord: 4, start: 21, end: 33 },
  // Branch C purlins clearing Branch C doorway lintel (x = 10.7..13.3) and flanking lamp (x = 16).
  { id: 'branch-c-purlin-w', axis: 'z', coord: 14, start: 21, end: 33 },
  { id: 'branch-c-purlin-e', axis: 'z', coord: 20, start: 21, end: 33 }
];

function ceilingBeamBox(
  axis: CeilingTrussAxis,
  coord: number,
  minAlong: number,
  maxAlong: number,
  halfWidth: number,
  minY: number,
  maxY: number
): WallTrimBox {
  if (axis === 'x') {
    return {
      min: { x: minAlong, y: minY, z: coord - halfWidth },
      max: { x: maxAlong, y: maxY, z: coord + halfWidth }
    };
  }
  return {
    min: { x: coord - halfWidth, y: minY, z: minAlong },
    max: { x: coord + halfWidth, y: maxY, z: maxAlong }
  };
}

/**
 * Pure helper emitting non-overlapping steel chord, vertical web-post, and roof-purlin
 * boxes only for spans whose both endpoints rest on full-height 4 m room walls in `meshes`.
 */
export function computeCeilingTrussBoxes(
  meshes: ReadonlyArray<LabWorldMesh>,
  trusses: ReadonlyArray<CeilingTrussSpec> = SHIPPED_CEILING_TRUSSES,
  purlins: ReadonlyArray<CeilingPurlinSpec> = SHIPPED_CEILING_PURLINS
): WallTrimBox[] {
  const eps = 1e-4;
  const fullWalls = meshes.filter(
    (mesh) =>
      mesh.model === undefined &&
      mesh.kind === 'box' &&
      isFinitePoint(mesh.min) &&
      isFinitePoint(mesh.max) &&
      Math.abs(mesh.min.y) <= eps &&
      Math.abs(mesh.max.y - WALL_TRIM_SPECS.wallHeight) <= eps
  );
  if (fullWalls.length === 0) return [];

  const supported = (axis: CeilingTrussAxis, coord: number, edge: number): boolean =>
    fullWalls.some((w) => {
      if (axis === 'x') {
        return (
          edge >= w.min.x - eps &&
          edge <= w.max.x + eps &&
          coord >= w.min.z - eps &&
          coord <= w.max.z + eps
        );
      }
      return (
        edge >= w.min.z - eps &&
        edge <= w.max.z + eps &&
        coord >= w.min.x - eps &&
        coord <= w.max.x + eps
      );
    });

  const s = CEILING_TRUSS_SPECS;
  const boxes: WallTrimBox[] = [];

  for (const truss of trusses) {
    if (truss.end <= truss.start) continue;
    if (!supported(truss.axis, truss.coord, truss.start)) continue;
    if (!supported(truss.axis, truss.coord, truss.end)) continue;

    const minAlong = truss.start - s.wallBearing;
    const maxAlong = truss.end + s.wallBearing;
    boxes.push(
      ceilingBeamBox(truss.axis, truss.coord, minAlong, maxAlong, s.bottomChordHalfWidth, s.bottomY, s.bottomChordTopY),
      ceilingBeamBox(truss.axis, truss.coord, minAlong, maxAlong, s.topChordHalfWidth, s.topChordBottomY, s.topChordTopY)
    );

    const span = truss.end - truss.start;
    const bays = Math.max(2, Math.round(span / s.targetBayLength));
    const step = span / bays;
    for (let i = 0; i <= bays; i += 1) {
      const pos = truss.start + i * step;
      boxes.push(
        ceilingBeamBox(
          truss.axis,
          truss.coord,
          pos - s.postHalfThickness,
          pos + s.postHalfThickness,
          s.postHalfWidth,
          s.bottomChordTopY,
          s.topChordBottomY
        )
      );
    }
  }

  for (const purlin of purlins) {
    if (purlin.end <= purlin.start) continue;
    if (!supported(purlin.axis, purlin.coord, purlin.start)) continue;
    if (!supported(purlin.axis, purlin.coord, purlin.end)) continue;

    boxes.push(
      ceilingBeamBox(
        purlin.axis,
        purlin.coord,
        purlin.start - s.wallBearing,
        purlin.end + s.wallBearing,
        s.purlinHalfWidth,
        s.purlinBottomY,
        s.purlinTopY
      )
    );
  }

  return boxes;
}

export type OverheadCableBridgeAxis = 'x' | 'z';

export interface OverheadCableBridgeSpec {
  readonly id: string;
  readonly axis: OverheadCableBridgeAxis;
  readonly coord: number;
  readonly start: number;
  readonly end: number;
}

/**
 * Suspended overhead industrial steel cable-bridge ladder spans and twin bundled
 * power/data cable runs crossing all 4 facility rooms below the steel ceiling trusses
 * (`3.74..3.88 m`, clearing player headroom and perimeter wall pipes). Each span anchors
 * flush into full-height 4.0 m room walls at both ends and hangs mid-span from twin
 * vertical steel drop-rods meeting perpendicular ceiling truss bottom chords (`4.09 m`).
 */
export const OVERHEAD_CABLE_BRIDGE_SPECS = {
  bottomY: 3.74,
  rungTopY: 3.77,
  cableTopY: 3.815,
  railTopY: 3.88,
  halfWidth: 0.32,
  railThickness: 0.05,
  bracketHalfWidth: 0.38,
  endBracketDepth: 0.08,
  rungHalfThickness: 0.0275,
  targetRungSpacing: 0.95,
  cableOffset: 0.13,
  cableHalfWidth: 0.045,
  hangerHalfSize: 0.02,
  steelColor: 0x3a424c,
  steelRoughness: 0.48,
  steelMetalness: 0.64,
  cableColor: 0x1f2329,
  cableRoughness: 0.78,
  cableMetalness: 0.14
} as const;

export const SHIPPED_OVERHEAD_CABLE_BRIDGES: ReadonlyArray<OverheadCableBridgeSpec> = [
  // Pressure Gallery (N-S spans flanking central lamp boom at x = 0, crossing all 4 E-W trusses).
  { id: 'gallery-ns-w', axis: 'z', coord: -12, start: -20, end: 8.0 },
  { id: 'gallery-ns-e', axis: 'z', coord: 12, start: -20, end: 8.0 },
  // Crucible Hall (E-W spans clearing Great Regulator sky-well, crossing all 4 N-S trusses).
  { id: 'hall-ew-south', axis: 'x', coord: 11.25, start: -20, end: 20 },
  { id: 'hall-ew-north', axis: 'x', coord: 18.25, start: -20, end: 20 },
  // Branch B — Thermal Line (N-S spans flanking central lamp boom, crossing all 3 E-W trusses).
  { id: 'branch-b-ns-w', axis: 'z', coord: -4, start: 21, end: 33 },
  { id: 'branch-b-ns-e', axis: 'z', coord: 4, start: 21, end: 33 },
  // Branch C — Great Crucible (N-S spans clearing doorway C & lamp boom, crossing all 3 E-W trusses).
  { id: 'branch-c-ns-w', axis: 'z', coord: 14.5, start: 21, end: 33 },
  { id: 'branch-c-ns-e', axis: 'z', coord: 22, start: 21, end: 33 }
];

function cableBridgeBox(
  axis: OverheadCableBridgeAxis,
  minAlong: number,
  maxAlong: number,
  minAcross: number,
  maxAcross: number,
  minY: number,
  maxY: number
): WallTrimBox {
  if (axis === 'x') {
    return {
      min: { x: minAlong, y: minY, z: minAcross },
      max: { x: maxAlong, y: maxY, z: maxAcross }
    };
  }
  return {
    min: { x: minAcross, y: minY, z: minAlong },
    max: { x: maxAcross, y: maxY, z: maxAlong }
  };
}

/**
 * Pure helper generating non-overlapping steel channel rails, ladder rungs, wall end
 * mounting brackets, ceiling-truss hanger drop-rods, and bundled cable runs only for spans
 * whose both endpoints rest on full-height 4.0 m room walls inside `meshes`.
 */
export function computeOverheadCableBridgeBoxes(
  meshes: ReadonlyArray<LabWorldMesh>,
  specs: ReadonlyArray<OverheadCableBridgeSpec> = SHIPPED_OVERHEAD_CABLE_BRIDGES,
  trusses: ReadonlyArray<CeilingTrussSpec> = SHIPPED_CEILING_TRUSSES
): { steelBoxes: WallTrimBox[]; cableBoxes: WallTrimBox[] } {
  const eps = 1e-4;
  const fullWalls = meshes.filter(
    (mesh) =>
      mesh.model === undefined &&
      mesh.kind === 'box' &&
      isFinitePoint(mesh.min) &&
      isFinitePoint(mesh.max) &&
      Math.abs(mesh.min.y) <= eps &&
      Math.abs(mesh.max.y - WALL_TRIM_SPECS.wallHeight) <= eps
  );
  if (fullWalls.length === 0) return { steelBoxes: [], cableBoxes: [] };

  const supported = (axis: OverheadCableBridgeAxis, coord: number, edge: number): boolean =>
    fullWalls.some((w) =>
      axis === 'x'
        ? edge >= w.min.x - eps && edge <= w.max.x + eps && coord >= w.min.z - eps && coord <= w.max.z + eps
        : edge >= w.min.z - eps && edge <= w.max.z + eps && coord >= w.min.x - eps && coord <= w.max.x + eps
    );

  const s = OVERHEAD_CABLE_BRIDGE_SPECS;
  const innerAcrossHalf = s.halfWidth - s.railThickness;
  const railCenterOffset = s.halfWidth - s.railThickness / 2;
  const steelBoxes: WallTrimBox[] = [];
  const cableBoxes: WallTrimBox[] = [];

  for (const spec of specs) {
    const innerStart = spec.start + s.endBracketDepth;
    const innerEnd = spec.end - s.endBracketDepth;
    if (innerEnd <= innerStart + eps) continue;
    if (!supported(spec.axis, spec.coord, spec.start)) continue;
    if (!supported(spec.axis, spec.coord, spec.end)) continue;

    // Flush wall anchor brackets at both room-wall endpoints.
    steelBoxes.push(
      cableBridgeBox(
        spec.axis,
        spec.start,
        innerStart,
        spec.coord - s.bracketHalfWidth,
        spec.coord + s.bracketHalfWidth,
        s.bottomY,
        s.railTopY
      ),
      cableBridgeBox(
        spec.axis,
        innerEnd,
        spec.end,
        spec.coord - s.bracketHalfWidth,
        spec.coord + s.bracketHalfWidth,
        s.bottomY,
        s.railTopY
      )
    );

    // Left and right outer side channel rails spanning cleanly between end brackets.
    steelBoxes.push(
      cableBridgeBox(
        spec.axis,
        innerStart,
        innerEnd,
        spec.coord - s.halfWidth,
        spec.coord - innerAcrossHalf,
        s.bottomY,
        s.railTopY
      ),
      cableBridgeBox(
        spec.axis,
        innerStart,
        innerEnd,
        spec.coord + innerAcrossHalf,
        spec.coord + s.halfWidth,
        s.bottomY,
        s.railTopY
      )
    );

    // Transverse ladder rungs seated flush between the inner faces of the side rails.
    const span = innerEnd - innerStart;
    const rungCount = Math.max(2, Math.floor(span / s.targetRungSpacing));
    const step = span / (rungCount + 1);
    for (let i = 1; i <= rungCount; i += 1) {
      const pos = innerStart + i * step;
      steelBoxes.push(
        cableBridgeBox(
          spec.axis,
          pos - s.rungHalfThickness,
          pos + s.rungHalfThickness,
          spec.coord - innerAcrossHalf,
          spec.coord + innerAcrossHalf,
          s.bottomY,
          s.rungTopY
        )
      );
    }

    // Twin bundled power/data cable runs resting flush on top of the ladder rungs.
    for (const side of [-1, 1] as const) {
      const cableCenter = spec.coord + side * s.cableOffset;
      cableBoxes.push(
        cableBridgeBox(
          spec.axis,
          innerStart,
          innerEnd,
          cableCenter - s.cableHalfWidth,
          cableCenter + s.cableHalfWidth,
          s.rungTopY,
          s.cableTopY
        )
      );
    }

    // Twin vertical steel hanger drop-rods rising from side rails to overhead ceiling trusses.
    for (const truss of trusses) {
      if (truss.axis === spec.axis) continue;
      if (truss.coord < innerStart + 0.3 || truss.coord > innerEnd - 0.3) continue;
      if (spec.coord < truss.start + 0.1 || spec.coord > truss.end - 0.1) continue;
      for (const side of [-1, 1] as const) {
        const rodCenter = spec.coord + side * railCenterOffset;
        steelBoxes.push(
          cableBridgeBox(
            spec.axis,
            truss.coord - s.hangerHalfSize,
            truss.coord + s.hangerHalfSize,
            rodCenter - s.hangerHalfSize,
            rodCenter + s.hangerHalfSize,
            s.railTopY,
            CEILING_TRUSS_SPECS.bottomY
          )
        );
      }
    }
  }

  return { steelBoxes, cableBoxes };
}

/**
 * Compute an orthographic directional shadow frustum that encloses all 8 corners of `bounds`
 * in light view space so far rooms (Branch B / Branch C) never clip out of the shadow map.
 */
export function computeKeyLightShadowConfig(
  bounds: ShadowBounds,
  offset: { readonly x: number; readonly y: number; readonly z: number },
  padding = 2
): KeyLightShadowConfig {
  const target = {
    x: (bounds.min.x + bounds.max.x) / 2,
    y: 0,
    z: (bounds.min.z + bounds.max.z) / 2
  };
  const position = {
    x: target.x + offset.x,
    y: target.y + offset.y,
    z: target.z + offset.z
  };

  const probe = new THREE.OrthographicCamera();
  probe.position.set(position.x, position.y, position.z);
  probe.up.set(0, 1, 0);
  probe.lookAt(target.x, target.y, target.z);
  probe.updateMatrixWorld(true);

  let minX = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  let minDist = Number.POSITIVE_INFINITY;
  let maxDist = Number.NEGATIVE_INFINITY;

  const corner = new THREE.Vector3();
  for (const x of [bounds.min.x, bounds.max.x]) {
    for (const y of [bounds.min.y, bounds.max.y]) {
      for (const z of [bounds.min.z, bounds.max.z]) {
        corner.set(x, y, z).applyMatrix4(probe.matrixWorldInverse);
        const dist = -corner.z;
        minX = Math.min(minX, corner.x);
        maxX = Math.max(maxX, corner.x);
        minY = Math.min(minY, corner.y);
        maxY = Math.max(maxY, corner.y);
        minDist = Math.min(minDist, dist);
        maxDist = Math.max(maxDist, dist);
      }
    }
  }

  return {
    target,
    position,
    left: minX - padding,
    right: maxX + padding,
    bottom: minY - padding,
    top: maxY + padding,
    near: Math.max(0.5, minDist - padding),
    far: maxDist + padding
  };
}

/** Shared moving-press mesh proportions so ram contact matches the base plate exactly. */
export const MOVING_PRESS_GEOMETRY = {
  baseHeight: 0.08,
  headBaseHeight: 0.45,
  headScaleY: 0.55,
  crownHeightRatio: 0.12
} as const;

function clamp01Finite(value: number): number {
  return Number.isFinite(value) ? Math.min(Math.max(value, 0), 1) : 0;
}

function isFinitePoint(point: { readonly x: number; readonly y: number; readonly z: number }): boolean {
  return Number.isFinite(point.x) && Number.isFinite(point.y) && Number.isFinite(point.z);
}

/**
 * Compute the local Y center of a moving-press ram head so:
 * - `active` seats the bottom of the head flush on the base plate top,
 * - `dormant` parks raised beneath the gantry crown beam,
 * - `warning` lowers/trembles strictly between base contact and crown clearance.
 */
export function computeMovingPressHeadY(
  height: number,
  phase: 'dormant' | 'warning' | 'active',
  intensity: number
): number {
  const sy = Number.isFinite(height) ? Math.max(0.2, height) : 0.2;
  const headHalfH = (MOVING_PRESS_GEOMETRY.headBaseHeight * MOVING_PRESS_GEOMETRY.headScaleY) / 2;
  const activeY = MOVING_PRESS_GEOMETRY.baseHeight + headHalfH;
  const maxY = Math.max(activeY, sy * (1 - MOVING_PRESS_GEOMETRY.crownHeightRatio / 2) - headHalfH);
  if (phase === 'active') return activeY;
  if (phase === 'dormant') return Math.min(Math.max(sy * 0.82, activeY), maxY);
  const clampedIntensity = clamp01Finite(intensity);
  return Math.min(Math.max(sy * 0.78 - clampedIntensity * 0.25, activeY), maxY);
}

export type WorldModelId = NonNullable<LabWorldMesh['model']>;

export interface PropModelUrls {
  readonly gear?: string;
  readonly valve?: string;
  readonly pipe?: string;
  readonly plate?: string;
  readonly crate?: string;
  readonly rifle?: string;
  readonly regulator?: string;
  readonly target?: string;
  readonly steamNozzle?: string;
  readonly pressHead?: string;
  readonly hazardBase?: string;
  readonly pressCrown?: string;
  readonly pressPillar?: string;
  readonly forgeStation?: string;
  readonly cluePlate?: string;
  readonly doorSlab?: string;
  readonly doorPost?: string;
  readonly powerTrunk?: string;
  readonly regulatorColumn?: string;
  readonly regulatorCap?: string;
  readonly regulatorPlinth?: string;
  readonly boilerVessel?: string;
  readonly pressureOutlet?: string;
  readonly valveManifold?: string;
  readonly driveShaft?: string;
  readonly crucibleVessel?: string;
  readonly bm1Dynamo?: string;
  readonly governor?: string;
  readonly machinePlinth?: string;
  readonly controlPanel?: string;
  readonly bearingBlock?: string;
  readonly stagedProp?: string;
  readonly frameRail?: string;
  readonly frameBackPlate?: string;
  readonly frameTopCap?: string;
  readonly pendantLamp?: string;
  readonly wallGaugeCluster?: string;
  readonly wallValveStation?: string;
  readonly turbine?: string;
  readonly gearSmall?: string;
  readonly gearLarge?: string;
  readonly gearIdler?: string;
  readonly valveShutoff?: string;
  readonly stopcockLever?: string;
}

export interface TiledWorldModelConfig {
  readonly maxBayLength: number;
  readonly nativeAxis: 'x' | 'z';
}

export interface WorldModelEmissiveConfig {
  readonly dormantColors: ReadonlyArray<number>;
  readonly intensity: number;
}

export interface WorldModelEmissiveState {
  readonly emissive: number;
  readonly emissiveIntensity: number;
}

export interface WorldModelSpec {
  readonly urlKey: keyof PropModelUrls;
  readonly roughness: number;
  readonly metalness: number;
  readonly tiled?: TiledWorldModelConfig;
  readonly emissive?: WorldModelEmissiveConfig;
}

export interface TiledBayTransform {
  readonly position: { readonly x: number; readonly y: number; readonly z: number };
  readonly scale: { readonly x: number; readonly y: number; readonly z: number };
  readonly rotationY: number;
}

/**
 * Single source of truth for all 21 authored Sculta world models: PBR finish, GLB URL key,
 * and optional axis-aligned bay tiling rules shared by `setLabWorld()`, `upgradePropModels()`,
 * and `dispose()`.
 */
export const WORLD_MODEL_SPECS: Readonly<Record<WorldModelId, WorldModelSpec>> = {
  'power-trunk': {
    urlKey: 'powerTrunk',
    roughness: 0.42,
    metalness: 0.55,
    tiled: { maxBayLength: 2.1, nativeAxis: 'z' },
    emissive: { dormantColors: [0x3a3f45], intensity: 0.65 }
  },
  'control-panel': { urlKey: 'controlPanel', roughness: 0.52, metalness: 0.46, tiled: { maxBayLength: 1.8, nativeAxis: 'x' } },
  'frame-rail': { urlKey: 'frameRail', roughness: 0.56, metalness: 0.45, tiled: { maxBayLength: 1.2, nativeAxis: 'x' } },
  'frame-back-plate': { urlKey: 'frameBackPlate', roughness: 0.56, metalness: 0.45, tiled: { maxBayLength: 1.2, nativeAxis: 'x' } },
  'frame-top-cap': { urlKey: 'frameTopCap', roughness: 0.56, metalness: 0.45, tiled: { maxBayLength: 1.2, nativeAxis: 'x' } },
  'boiler-vessel': { urlKey: 'boilerVessel', roughness: 0.52, metalness: 0.45 },
  'pressure-outlet': { urlKey: 'pressureOutlet', roughness: 0.48, metalness: 0.45 },
  'valve-manifold': { urlKey: 'valveManifold', roughness: 0.52, metalness: 0.52 },
  'drive-shaft': { urlKey: 'driveShaft', roughness: 0.38, metalness: 0.68 },
  'crucible-vessel': { urlKey: 'crucibleVessel', roughness: 0.44, metalness: 0.58 },
  'bm1-dynamo': { urlKey: 'bm1Dynamo', roughness: 0.44, metalness: 0.58 },
  governor: { urlKey: 'governor', roughness: 0.44, metalness: 0.58 },
  'machine-plinth': { urlKey: 'machinePlinth', roughness: 0.58, metalness: 0.42 },
  'bearing-block': { urlKey: 'bearingBlock', roughness: 0.48, metalness: 0.52 },
  'staged-prop': {
    urlKey: 'stagedProp',
    roughness: 0.44,
    metalness: 0.48,
    emissive: { dormantColors: [0x2f3439], intensity: 0.72 }
  },
  'door-slab': { urlKey: 'doorSlab', roughness: 0.58, metalness: 0.42 },
  'door-post': { urlKey: 'doorPost', roughness: 0.58, metalness: 0.38 },
  'regulator-column': {
    urlKey: 'regulatorColumn',
    roughness: 0.56,
    metalness: 0.38,
    emissive: { dormantColors: [0x6f7b86], intensity: 0.25 }
  },
  'regulator-cap': { urlKey: 'regulatorCap', roughness: 0.62, metalness: 0.35 },
  'regulator-plinth': { urlKey: 'regulatorPlinth', roughness: 0.68, metalness: 0.35 },
  'clue-plate': {
    urlKey: 'cluePlate',
    roughness: 0.45,
    metalness: 0.52,
    emissive: { dormantColors: [0x2f3439], intensity: 0.5 }
  },
  turbine: { urlKey: 'turbine', roughness: 0.42, metalness: 0.72 },
  'stopcock-lever': { urlKey: 'stopcockLever', roughness: 0.44, metalness: 0.65 }
};

/**
 * Resolve diegetic emissive glow for stateful Sculta world models (`staged-prop`, `clue-plate`,
 * `power-trunk`, `regulator-column`) directly from the model's authored colour so lit consoles,
 * energised power trunks, awake/read clue plaques, and warming Regulator stages glow in sync with
 * level state with zero extra draw calls.
 */
export function resolveWorldModelEmissive(
  modelId: WorldModelId,
  color: number
): WorldModelEmissiveState {
  const cfg = WORLD_MODEL_SPECS[modelId].emissive;
  if (cfg === undefined || !Number.isFinite(color) || cfg.dormantColors.includes(color)) {
    return { emissive: 0x000000, emissiveIntensity: 0 };
  }
  return { emissive: color, emissiveIntensity: cfg.intensity };
}

export interface RegulatorCoreStageState {
  readonly stage: 0 | 1 | 2 | 3 | 4;
  readonly color: number;
  readonly emissive: number;
  readonly emissiveIntensity: number;
  readonly spinSpeed: number;
  readonly tiltAmplitude: number;
  readonly pulseAmplitude: number;
}

const DEFAULT_REGULATOR_CORE_STATE: RegulatorCoreStageState = {
  stage: 0,
  color: 0x74808c,
  emissive: 0x000000,
  emissiveIntensity: 0,
  spinSpeed: 0.00008,
  tiltAmplitude: 0.04,
  pulseAmplitude: 0
};

/**
 * Visual appearance and motion profile for the floating Great Regulator core keyed by the
 * shipped `regulator-column` stage colours in `levels/hub.ts` (dormant cold iron through
 * radiant brass-gold when all three branches are restored).
 */
export const REGULATOR_CORE_STAGE_STATES: Readonly<Record<number, RegulatorCoreStageState>> = {
  0x6f7b86: DEFAULT_REGULATOR_CORE_STATE,
  0x6f9aa6: {
    stage: 1,
    color: 0x8fbcc9,
    emissive: 0x2f5f6d,
    emissiveIntensity: 0.35,
    spinSpeed: 0.00022,
    tiltAmplitude: 0.1,
    pulseAmplitude: 0.08
  },
  0xb08a4a: {
    stage: 2,
    color: 0xc9a15a,
    emissive: 0x6b4712,
    emissiveIntensity: 0.55,
    spinSpeed: 0.00038,
    tiltAmplitude: 0.14,
    pulseAmplitude: 0.12
  },
  0xd2b04f: {
    stage: 3,
    color: 0xe8c45e,
    emissive: 0x9c6e18,
    emissiveIntensity: 0.85,
    spinSpeed: 0.00055,
    tiltAmplitude: 0.18,
    pulseAmplitude: 0.18
  },
  0xffe29a: {
    stage: 4,
    color: 0xffe29a,
    emissive: 0xd9a520,
    emissiveIntensity: 1.4,
    spinSpeed: 0.0014,
    tiltAmplitude: 0.2,
    pulseAmplitude: 0.2
  }
};

/**
 * Resolve the floating Great Regulator core's visual state directly from the `regulator-column`
 * colour in `meshes`, keeping core glow and rotation synchronized with hub progression without
 * extra draw calls or `RenderPort` changes.
 */
export function resolveRegulatorCoreState(
  meshes: ReadonlyArray<LabWorldMesh>
): RegulatorCoreStageState {
  for (const mesh of meshes) {
    if (mesh.model !== 'regulator-column') continue;
    if (Object.hasOwn(REGULATOR_CORE_STAGE_STATES, mesh.color)) {
      const matched = REGULATOR_CORE_STAGE_STATES[mesh.color];
      if (matched !== undefined) return matched;
    }
  }
  return DEFAULT_REGULATOR_CORE_STATE;
}

const WORLD_MODEL_IDS = Object.keys(WORLD_MODEL_SPECS) as ReadonlyArray<WorldModelId>;

/** Structural/trim world models whose shadows are omitted to stay inside the draw-call budget. */
export const NO_SHADOW_WORLD_MODELS: ReadonlySet<WorldModelId> = new Set<WorldModelId>([
  'machine-plinth',
  'frame-rail',
  'frame-back-plate',
  'frame-top-cap',
  'power-trunk',
  'clue-plate',
  'door-post',
  'control-panel',
  'bearing-block',
  'stopcock-lever',
  'staged-prop'
]);

interface WorldModelSlot {
  geometry: THREE.BufferGeometry | null;
  meshes: THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>[];
}

function createWorldModelSlots(): Record<WorldModelId, WorldModelSlot> {
  const slots = {} as Record<WorldModelId, WorldModelSlot>;
  for (const id of WORLD_MODEL_IDS) {
    slots[id] = { geometry: null, meshes: [] };
  }
  return slots;
}

/**
 * Compute seamless equal-length bay transforms along a box's major horizontal axis.
 * Z-native assets (`power-trunk`) keep `scale.z = segLen` and rotate PI/2 when spanning X;
 * X-native assets (`control-panel`, `frame-*`) keep `scale.x = segLen` and rotate PI/2 when spanning Z.
 */
export function computeTiledBayTransforms(
  min: { readonly x: number; readonly y: number; readonly z: number },
  max: { readonly x: number; readonly y: number; readonly z: number },
  config: TiledWorldModelConfig
): TiledBayTransform[] {
  const sizeX = Math.max(0.001, max.x - min.x);
  const sizeY = Math.max(0.001, max.y - min.y);
  const sizeZ = Math.max(0.001, max.z - min.z);
  const alongX = config.nativeAxis === 'z' ? sizeX > sizeZ : sizeX >= sizeZ;
  const span = alongX ? sizeX : sizeZ;
  const crossDepth = alongX ? sizeZ : sizeX;
  const count = Math.max(1, Math.ceil(span / config.maxBayLength));
  const segLen = span / count;
  const centerX = min.x + sizeX / 2;
  const centerY = min.y + sizeY / 2;
  const centerZ = min.z + sizeZ / 2;
  const transforms: TiledBayTransform[] = [];
  for (let i = 0; i < count; i += 1) {
    const offset = (i + 0.5) * segLen;
    if (config.nativeAxis === 'z') {
      transforms.push({
        position: alongX
          ? { x: min.x + offset, y: centerY, z: centerZ }
          : { x: centerX, y: centerY, z: min.z + offset },
        scale: { x: crossDepth, y: sizeY, z: segLen },
        rotationY: alongX ? Math.PI / 2 : 0
      });
    } else {
      transforms.push({
        position: alongX
          ? { x: min.x + offset, y: centerY, z: centerZ }
          : { x: centerX, y: centerY, z: min.z + offset },
        scale: { x: segLen, y: sizeY, z: crossDepth },
        rotationY: alongX ? 0 : Math.PI / 2
      });
    }
  }
  return transforms;
}
/** Pools, not growth: a sustained fight costs what a single shot costs (the plan's budget rule). */
const TRACER_CAPACITY = 24;
const IMPACT_CAPACITY = 16;

/** One procedural weapon: receiver + barrel + stock + magazine, merged into one draw call. */
function buildWeaponGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const push = (x: number, y: number, z: number, sx: number, sy: number, sz: number) => {
    const box = new THREE.BoxGeometry(sx, sy, sz);
    box.translate(x, y, z);
    parts.push(box);
  };
  // Local −Z is *backwards* from the muzzle (the tip sits at the local origin).
  push(0, 0, -0.06, 0.07, 0.16, WEAPON_BODY_LENGTH);
  push(0, 0.015, -0.06 - WEAPON_BODY_LENGTH / 2 - WEAPON_BARREL_LENGTH / 2, 0.035, 0.035, WEAPON_BARREL_LENGTH);
  push(0, -0.02, -0.06 - WEAPON_BODY_LENGTH / 2 - WEAPON_STOCK_LENGTH / 2, 0.05, 0.1, WEAPON_STOCK_LENGTH);
  push(0, -0.13, -0.1, 0.05, 0.16, 0.1);
  const merged = mergeGeometries(parts, false) ?? parts[0] ?? new THREE.BoxGeometry(1, 1, 1);
  for (const part of parts) part.dispose();
  return merged;
}

/** Unit gear (fits a 1×1×1 box, centred, axis = Y) — scaled per part like the box. */
function buildGearGeometry(teeth: number): THREE.BufferGeometry {
  const outer = 0.5;
  const root = 0.4;
  const shape = new THREE.Shape();
  const step = (Math.PI * 2) / teeth;
  for (let i = 0; i < teeth; i += 1) {
    const a0 = i * step;
    const points: ReadonlyArray<readonly [number, number]> = [
      [root, a0],
      [outer, a0 + step * 0.25],
      [outer, a0 + step * 0.5],
      [root, a0 + step * 0.75]
    ];
    for (const [radius, angle] of points) {
      const x = Math.cos(angle) * radius;
      const y = Math.sin(angle) * radius;
      if (i === 0 && radius === root && angle === a0) shape.moveTo(x, y);
      else shape.lineTo(x, y);
    }
  }
  shape.closePath();
  const hole = new THREE.Path();
  hole.absarc(0, 0, 0.12, 0, Math.PI * 2, true);
  shape.holes.push(hole);
  const geometry = new THREE.ExtrudeGeometry(shape, { depth: 1, bevelEnabled: false, curveSegments: 12 });
  geometry.rotateX(-Math.PI / 2); // extrusion (+Z) becomes +Y
  geometry.translate(0, -0.5, 0); // centre the thickness
  return geometry;
}

/** Unit pipe segment with flanges (fits a 1×1×1 box, axis = X). */
function buildPipeGeometry(): THREE.BufferGeometry {
  const body = new THREE.CylinderGeometry(0.42, 0.42, 1, 20);
  body.rotateZ(Math.PI / 2);
  const flangeA = new THREE.CylinderGeometry(0.5, 0.5, 0.12, 20);
  flangeA.rotateZ(Math.PI / 2);
  flangeA.translate(-0.44, 0, 0);
  const flangeB = flangeA.clone();
  flangeB.translate(0.88, 0, 0);
  const merged = mergeGeometries([body, flangeA, flangeB], false);
  body.dispose();
  flangeA.dispose();
  flangeB.dispose();
  return merged ?? new THREE.BoxGeometry(1, 1, 1);
}

/** One pooled carryable visual: the mesh plus its own material (per-object tint). */
interface CarryableVisual {
  readonly mesh: THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>;
  readonly material: THREE.MeshStandardMaterial;
}

/** One pooled socket-marker visual (wireframe box, tinted per occupancy state). */
interface MarkerVisual {
  readonly mesh: THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>;
  readonly material: THREE.MeshBasicMaterial;
}

/**
 * One pooled scanner highlight (M10). The geometry is swapped per reveal because the
 * *role* decides the shape, and both geometries are shared, so switching is free.
 */
interface ScannerVisual {
  readonly mesh: THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>;
  readonly material: THREE.MeshBasicMaterial;
}

export interface RendererOptions {
  /** Cap on devicePixelRatio (quality tier dependent, ARCH §35.2). */
  readonly maxPixelRatio?: number;
  /** Draw a placeholder scene so baseline performance can be measured (dev/diagnostic). */
  readonly placeholderScene?: boolean;
}

export class ThreeRenderer implements RenderPort {
  readonly kind = 'three';

  private renderer: THREE.WebGLRenderer | null = null;
  private scene: THREE.Scene | null = null;
  private camera: THREE.PerspectiveCamera | null = null;
  private environment: THREE.Texture | null = null;
  private lights: THREE.Light[] = [];
  private keyLight: THREE.DirectionalLight | null = null;
  private keyShadowCenterX = Number.NaN;
  private keyShadowCenterZ = Number.NaN;
  private keyShadowCameraConfigured = false;
  private keyShadowDirty = true;
  private keyShadowForceImmediate = true;
  private keyShadowLastRefreshAt = 0;
  private keyShadowPlayerX = Number.NaN;
  private keyShadowPlayerZ = Number.NaN;
  private keyShadowPlayerYaw = Number.NaN;
  private keyShadowPlayerStance = -1;
  private disposables: Array<{ dispose(): void }> = [];
  private worldDisposables: Array<{ dispose(): void }> = [];
  private pendingWorldModelBatches: Map<
    string,
    {
      modelId: WorldModelId;
      color: number;
      glow: WorldModelEmissiveState;
      entries: Array<{ position: THREE.Vector3; rotationY: number; scale: THREE.Vector3 }>;
    }
  > = new Map();
  private powerFlow: PowerFlowLayer | null = null;
  private surfaceTextures: { floor: SurfaceTextureSet; wall: SurfaceTextureSet } | null = null;
  private readonly options: Required<RendererOptions>;
  private width = 1;
  private height = 1;
  private pixelRatio = 1;
  private frameEmaMs = 16.7;
  private lastRenderAt = 0;
  private renderedFrames = 0;
  private degraded = false;
  private disposed = false;
  /** The player's body: a procedurally-built skinned humanoid (see `character-rig.ts`). */
  private readonly character = new CharacterRig();
  /**
   * Whichever body is on screen. The procedural rig is the default and the fallback;
   * `upgradePlayerBody` swaps an imported humanoid in behind the same `PlayerBody` seam
   * (CHARACTER-3D.md §5), and nothing else in this file has to know which one it got.
   */
  private body: PlayerBody = this.character;
  /** One mutable buffer, rewritten every frame — `syncPlayerMarker` allocates nothing. */
  private readonly characterUpdate: CharacterUpdate = {
    position: { x: 0, y: 0, z: 0 },
    facingYaw: 0,
    speed: 0,
    walkSpeed: 1.8,
    runSpeed: 4.2,
    grounded: true,
    carrying: false,
    dt: 0,
    holdTarget: null,
    weaponGrip: null,
    footGroundY: null,
    lookTarget: null,
    cameraDistance: Number.POSITIVE_INFINITY
  };
  /** One mutable foot-ground buffer, so the per-frame path allocates nothing. */
  private readonly footGround = { left: null as number | null, right: null as number | null };
  /** The focused object's point, kept from `setFocusMarker` so the head can look at it. */
  private readonly focusPoint = { x: 0, y: 0, z: 0 };
  private hasFocusPoint = false;
  /** Where the held part is, remembered from `setCarryables` (its centre). */
  private readonly heldPartCenter = { x: 0, y: 0, z: 0 };
  /**
   * The point on the held part's surface nearest the body — what the hands actually close on.
   * Written by `setCarryables` (the same frame the part moves) and handed to the body as its
   * grip target. Aiming the IK at the *centre* made the hands stop wherever the arms ran out:
   * for anything bigger than a hand, the middle of a part is behind its own front face.
   */
  private readonly heldPartGrip = { x: 0, y: 0, z: 0 };
  private holding = false;
  /**
   * Last drawn weapon's grip, remembered from `setWeaponView` for the body's IK. `setWeaponView`
   * runs *before* `syncPlayerMarker` in the frame (main.ts, 18/10 pass), so the body reads this
   * frame's mount — the grip and the hands cannot trail each other. Still never fed back into logic.
   */
  private readonly weaponGripRear = { x: 0, y: 0, z: 0 };
  private readonly weaponGripFront = { x: 0, y: 0, z: 0 };
  private readonly weaponGripPair = { rear: this.weaponGripRear, front: this.weaponGripFront };
  private weaponDrawn = false;
  private lastMarkerAt = 0;
  private readonly labGroup: THREE.Group;
  private readonly focusMarker: THREE.Mesh;
  private readonly debugRay: THREE.Line;
  /**
   * Carryables and socket markers are pooled by id (M6): the level authors a set,
   * and the renderer reuses one box per id across frames. Shared unit geometries
   * keep the draw cost flat as content grows.
   */
  private readonly carryableGeometry: THREE.BoxGeometry;
  private crateGeometry: THREE.BufferGeometry;
  private gearGeometry: THREE.BufferGeometry;
  private gearSmallGeometry: THREE.BufferGeometry;
  private gearLargeGeometry: THREE.BufferGeometry;
  private gearIdlerGeometry: THREE.BufferGeometry;
  private pipeGeometry: THREE.BufferGeometry;
  private valveGeometry: THREE.BufferGeometry;
  private valveShutoffGeometry: THREE.BufferGeometry;
  private plateGeometry: THREE.BufferGeometry;
  private waypointGroup: THREE.Group | null = null;
  private waypointDiamond: THREE.Mesh<THREE.OctahedronGeometry, THREE.MeshBasicMaterial> | null = null;
  private waypointBeam: THREE.Mesh<THREE.CylinderGeometry, THREE.MeshBasicMaterial> | null = null;
  private dustPoints: THREE.Points<THREE.BufferGeometry, THREE.PointsMaterial> | null = null;
  private regulatorCoreMesh: THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial> | null = null;
  private regulatorCoreState: RegulatorCoreStageState = DEFAULT_REGULATOR_CORE_STATE;
  private regulatorCoreAngle = 0;
  private forgeStationMesh: THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial> | null = null;
  private readonly worldModelSlots: Record<WorldModelId, WorldModelSlot> = createWorldModelSlots();
  private steamNozzleGeometry: THREE.BufferGeometry | null = null;
  private pressHeadGeometry: THREE.BufferGeometry | null = null;
  private hazardBaseGeometry: THREE.BufferGeometry | null = null;
  private pressCrownGeometry: THREE.BufferGeometry | null = null;
  private pressPillarGeometry: THREE.BufferGeometry | null = null;
  private pendantLampGeometry: THREE.BufferGeometry | null = null;
  private pendantLampMeshes: THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>[] = [];
  private wallGaugeClusterGeometry: THREE.BufferGeometry | null = null;
  private wallGaugeClusterFallbackGeometry: THREE.BufferGeometry | null = null;
  private wallGaugeClusterMaterial: THREE.MeshStandardMaterial | null = null;
  private wallGaugeClusterMeshes: THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>[] = [];
  private wallValveStationGeometry: THREE.BufferGeometry | null = null;
  private wallValveStationFallbackGeometry: THREE.BufferGeometry | null = null;
  private wallValveStationMaterial: THREE.MeshStandardMaterial | null = null;
  private wallValveStationMeshes: THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>[] = [];
  private readonly doorBeaconMaterials = new Map<string, THREE.MeshStandardMaterial>();
  private readonly carryableVisuals = new Map<string, CarryableVisual>();
  private readonly markerGeometry: THREE.BoxGeometry;
  private readonly markerVisuals = new Map<string, MarkerVisual>();
  private hazardShared: {
    readonly baseMat: THREE.MeshStandardMaterial;
    readonly baseGeom: THREE.BoxGeometry;
    readonly headGeom: THREE.BoxGeometry;
    readonly plumeGeom: THREE.CylinderGeometry;
    readonly frameMat: THREE.MeshStandardMaterial;
    readonly pillarGeom: THREE.BoxGeometry;
    readonly crownGeom: THREE.BoxGeometry;
  } | null = null;
  private readonly hazardVisuals = new Map<
    string,
    {
      readonly group: THREE.Group;
      readonly base: THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>;
      readonly head: THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>;
      readonly plume: THREE.Mesh<THREE.CylinderGeometry, THREE.MeshBasicMaterial>;
      readonly pressFrame: THREE.Group;
      readonly pillarL: THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>;
      readonly pillarR: THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>;
      readonly crown: THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>;
    }
  >();
  private targetGeometry: THREE.BufferGeometry;
  private readonly targetVisuals = new Map<
    string,
    {
      readonly mesh: THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>;
      readonly material: THREE.MeshStandardMaterial;
    }
  >();
  /**
   * Scanner reveal (M10, §29.3): one pooled highlight per entity id (a box for a named
   * entity, an octahedron for a candidate) plus a single flow-path polyline whose buffer
   * is written per reveal and drawn only as far as the route reaches.
   */
  private readonly scannerBoxGeometry: THREE.BoxGeometry;
  private readonly scannerShapeGeometry: THREE.OctahedronGeometry;
  private readonly scannerVisuals = new Map<string, ScannerVisual>();
  private readonly scannerRouteGeometry: THREE.BufferGeometry;
  private readonly scannerRoute: THREE.Line;
  private readonly scannerRouteMaterial: THREE.LineBasicMaterial;
  private readonly pulseMesh: THREE.Mesh<THREE.IcosahedronGeometry, THREE.MeshBasicMaterial>;
  private readonly pulseMaterial: THREE.MeshBasicMaterial;
  private reduceMotion = false;
  /**
   * Weapons pass: the drawn weapon (one merged mesh), a fixed tracer segment buffer (one
   * `LineSegments`, drawn as far as its draw range reaches), one muzzle flash, and the impact
   * marks as a **single instanced mesh** — one draw call for the whole pool, so the frame cost
   * of a shoot-out is constant rather than proportional to how many impacts are fading at once.
   * Everything here is created once (constructor) and rewritten in place.
   */
  private readonly weaponGroup: THREE.Group;
  private readonly weaponMesh: THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>;
  private readonly tracerGeometry: THREE.BufferGeometry;
  private readonly tracerLine: THREE.LineSegments<THREE.BufferGeometry, THREE.LineBasicMaterial>;
  private readonly flashMesh: THREE.Mesh<THREE.SphereGeometry, THREE.MeshBasicMaterial>;
  private readonly impactGeometry: THREE.OctahedronGeometry;
  private readonly impactMaterial: THREE.MeshBasicMaterial;
  private readonly impactMesh: THREE.InstancedMesh<THREE.OctahedronGeometry, THREE.MeshBasicMaterial>;
  /** Scratch for the per-frame instanced matrices — no allocation on the render path. */
  private readonly impactMatrix = new THREE.Matrix4();
  private readonly impactQuaternion = new THREE.Quaternion();
  private readonly impactScale = new THREE.Vector3();
  private readonly impactPosition = new THREE.Vector3();
  /** Scratch for aiming the weapon group — no allocation on the per-frame path. */
  private readonly muzzleScratch = new THREE.Vector3();
  private readonly aimScratch = new THREE.Vector3();
  /** Scratch objects for world-model/wall-prop instancing — avoids hot-path allocations. */
  private readonly scratchQuat = new THREE.Quaternion();
  private readonly scratchMatrix = new THREE.Matrix4();
  private readonly scratchPos = new THREE.Vector3();
  private readonly scratchScale = new THREE.Vector3();
  private readonly scratchYAxis = new THREE.Vector3(0, 1, 0);
  private readonly scratchOffsetMatrix = new THREE.Matrix4();
  /** Pooled `seen` sets reused every frame across renderer setters (zero GC churn). */
  private readonly seenCarryables = new Set<string>();
  private readonly seenMarkers = new Set<string>();
  private readonly seenHazards = new Set<string>();
  private readonly seenTargets = new Set<string>();
  private readonly seenScanner = new Set<string>();
  private view: CameraPose | null = null;

  constructor(options: RendererOptions = {}) {
    this.options = {
      maxPixelRatio: options.maxPixelRatio ?? 1.5,
      placeholderScene: options.placeholderScene ?? false
    };
    this.labGroup = new THREE.Group();
    this.labGroup.visible = false;

    // Focus highlight (M2): a wireframe box parked on the focused target.
    this.focusMarker = new THREE.Mesh(
      new THREE.BoxGeometry(0.5, 0.5, 0.5),
      new THREE.MeshBasicMaterial({ color: 0x74e0a8, wireframe: true, transparent: true, opacity: 0.9 })
    );
    this.focusMarker.visible = false;

    // Interaction ray debug line (M2, debug-only).
    const rayGeometry = new THREE.BufferGeometry();
    rayGeometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(6), 3));
    this.debugRay = new THREE.Line(
      rayGeometry,
      new THREE.LineBasicMaterial({ color: 0x8ab4f8 })
    );
    this.debugRay.visible = false;

    // Carryables and socket markers (M6): one shared unit box each, scaled per
    // frame so the authored half extents stay the single source of truth. The
    // per-id meshes and materials are created lazily in `setCarryables` /
    // `setSnapMarkers`, because the level decides how many exist.
    this.carryableGeometry = new THREE.BoxGeometry(1, 1, 1);
    this.crateGeometry = this.carryableGeometry;
    this.gearGeometry = buildGearGeometry(12);
    this.gearSmallGeometry = this.gearGeometry;
    this.gearLargeGeometry = this.gearGeometry;
    this.gearIdlerGeometry = this.gearGeometry;
    this.pipeGeometry = buildPipeGeometry();
    this.valveGeometry = this.pipeGeometry;
    this.valveShutoffGeometry = this.pipeGeometry;
    this.plateGeometry = this.carryableGeometry;
    this.targetGeometry = new THREE.BoxGeometry(0.65, 1.55, 0.14);
    this.targetGeometry.translate(0, 0.775, 0);
    this.markerGeometry = new THREE.BoxGeometry(1, 1, 1);

    // Feedback pulse (M6): one short, localised burst, drawn only while the L4
    // composer reports a strength above zero.
    this.pulseMaterial = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      wireframe: true,
      transparent: true,
      opacity: 0.8
    });
    this.pulseMesh = new THREE.Mesh(new THREE.IcosahedronGeometry(1, 1), this.pulseMaterial);
    this.pulseMesh.visible = false;

    // Scanner reveal (M10, §29.3): shared geometries (the role picks one) and a line
    // whose point buffer is sized once — a reveal never allocates a GPU resource.
    this.scannerBoxGeometry = new THREE.BoxGeometry(1, 1, 1);
    this.scannerShapeGeometry = new THREE.OctahedronGeometry(0.5, 0);
    this.scannerRouteGeometry = new THREE.BufferGeometry();
    this.scannerRouteGeometry.setAttribute(
      'position',
      new THREE.BufferAttribute(new Float32Array(SCANNER_ROUTE_CAPACITY * 3), 3)
    );
    this.scannerRouteGeometry.setDrawRange(0, 0);
    this.scannerRouteMaterial = new THREE.LineBasicMaterial({
      color: SCANNER_COLORS.named,
      transparent: true,
      opacity: 0.9
    });
    this.scannerRoute = new THREE.Line(this.scannerRouteGeometry, this.scannerRouteMaterial);
    this.scannerRoute.visible = false;
    this.scannerRoute.frustumCulled = false;

    // Weapons pass: one merged procedural weapon, a fixed-capacity tracer segment buffer (two
    // vertices per tracer, drawn as far as `drawRange` reaches), one flash and a pooled set of
    // impact marks. Nothing is added or removed at runtime.
    this.weaponGroup = new THREE.Group();
    this.weaponGroup.visible = false;
    this.weaponMesh = new THREE.Mesh(
      buildWeaponGeometry(),
      new THREE.MeshStandardMaterial({ color: 0x2f3338, roughness: 0.55, metalness: 0.45 })
    );
    this.weaponMesh.castShadow = true;
    this.weaponGroup.add(this.weaponMesh);

    this.tracerGeometry = new THREE.BufferGeometry();
    this.tracerGeometry.setAttribute(
      'position',
      new THREE.BufferAttribute(new Float32Array(TRACER_CAPACITY * 2 * 3), 3)
    );
    this.tracerGeometry.setDrawRange(0, 0);
    this.tracerLine = new THREE.LineSegments(
      this.tracerGeometry,
      new THREE.LineBasicMaterial({ color: 0xffd79a, transparent: true, opacity: 0.85 })
    );
    this.tracerLine.visible = false;
    this.tracerLine.frustumCulled = false;

    this.flashMesh = new THREE.Mesh(
      new THREE.SphereGeometry(0.09, 8, 6),
      new THREE.MeshBasicMaterial({ color: 0xffe9b0, transparent: true, opacity: 0.9 })
    );
    this.flashMesh.visible = false;

    // Impacts: one instanced draw for the whole pool. (Per-mark meshes were the first cut;
    // they cost one draw call each the moment several marks are fading, which is exactly the
    // "stats() must not grow with how much you shoot" rule the plan sets.)
    this.impactGeometry = new THREE.OctahedronGeometry(0.5, 0);
    this.impactMaterial = new THREE.MeshBasicMaterial({
      color: 0xffcf8a,
      transparent: true,
      opacity: 0.7
    });
    this.impactMesh = new THREE.InstancedMesh(
      this.impactGeometry,
      this.impactMaterial,
      IMPACT_CAPACITY
    );
    this.impactMesh.count = 0;
    this.impactMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.impactMesh.frustumCulled = false;
    this.impactMesh.visible = false;

    this.disposables.push(
      this.weaponMesh.geometry,
      this.weaponMesh.material,
      this.tracerGeometry,
      this.tracerLine.material,
      this.flashMesh.geometry,
      this.flashMesh.material,
      this.impactGeometry,
      this.impactMaterial,
      this.impactMesh,
      this.focusMarker.geometry,
      this.focusMarker.material as THREE.Material,
      rayGeometry,
      this.debugRay.material as THREE.Material,
      this.carryableGeometry,
      this.gearGeometry,
      this.pipeGeometry,
      this.targetGeometry,
      this.markerGeometry,
      this.pulseMesh.geometry,
      this.pulseMaterial,
      this.scannerBoxGeometry,
      this.scannerShapeGeometry,
      this.scannerRouteGeometry,
      this.scannerRouteMaterial
    );
  }

  init(canvas: HTMLCanvasElement): boolean {
    if (this.renderer) return true;

    let renderer: THREE.WebGLRenderer;
    try {
      // a low-poly scene should not force a laptop's discrete GPU on
      renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'default' });
    } catch {
      // No WebGL2 / context creation refused -> caller surfaces EC-BRN-10.
      return false;
    }

    if (!renderer.capabilities.isWebGL2) {
      renderer.dispose();
      return false;
    }

    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.25;
    // PLAN T5.1: one shadow map. PCFSoftShadowMap was removed in r186 (it warns and falls back),
    // so PCFShadowMap is the correct soft-ish filter here.
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFShadowMap;
    renderer.shadowMap.autoUpdate = false;
    renderer.shadowMap.needsUpdate = true;
    renderer.setClearColor(0x1b1d20, 1);
    this.renderer = renderer;
    this.disposed = false;

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x24272c);
    scene.fog = new THREE.Fog(0x24272c, 32, 90);
    this.scene = scene;

    const camera = new THREE.PerspectiveCamera(60, this.width / this.height, 0.1, 400);
    camera.position.set(6, 5, 9);
    camera.lookAt(0, 0.6, 0);
    this.camera = camera;

    this.buildLights();
    this.buildPlaceholderScene();
    // The player's body is scene furniture from the start: it stays hidden until the first
    // `syncPlayerMarker`, which also positions it.
    scene.add(this.body.object);
    scene.add(this.labGroup);
    scene.add(this.focusMarker);
    scene.add(this.debugRay);
    scene.add(this.pulseMesh);
    scene.add(this.scannerRoute);
    scene.add(this.weaponGroup);
    scene.add(this.tracerLine);
    scene.add(this.flashMesh);
    scene.add(this.impactMesh);
    this.mountWaypointBeacon(scene);
    this.mountAmbientDust(scene);
    this.powerFlow = new PowerFlowLayer(scene);
    this.applyViewport();
    return true;
  }

  setView(pose: CameraPose): void {
    this.view = pose;
  }

  /** Rebuilds the static world: frees the previous build, then one merged mesh per colour. */
  setLabWorld(meshes: ReadonlyArray<LabWorldMesh>): void {
    if (this.disposed) return;
    // Free the previous build first: this runs on every hub stage and staged press.
    for (const item of this.worldDisposables) item.dispose();
    this.worldDisposables = [];
    for (const id of WORLD_MODEL_IDS) {
      this.worldModelSlots[id].meshes = [];
    }
    this.labGroup.clear();

    // One merged mesh per surface + colour: same look, a fraction of the draw calls.
    type ShellSurface = 'floor' | 'wall' | 'plain';
    const byKey = new Map<
      string,
      { color: number; surface: ShellSurface; glow: number; geometries: THREE.BufferGeometry[] }
    >();
    const copingGeoms: THREE.BufferGeometry[] = [];
    const baseboardGeoms: THREE.BufferGeometry[] = [];
    const pushTrimBox = (target: THREE.BufferGeometry[], box: WallTrimBox) => {
      const sx = Math.max(0.001, box.max.x - box.min.x);
      const sy = Math.max(0.001, box.max.y - box.min.y);
      const sz = Math.max(0.001, box.max.z - box.min.z);
      const geom = new THREE.BoxGeometry(sx, sy, sz);
      geom.translate(box.min.x + sx / 2, box.min.y + sy / 2, box.min.z + sz / 2);
      target.push(geom);
    };
    this.pendingWorldModelBatches.clear();
    for (const mesh of meshes) {
      if (!isFinitePoint(mesh.min) || !isFinitePoint(mesh.max)) continue;
      if (mesh.model !== undefined) {
        this.placeWorldModel(mesh, mesh.model);
        continue;
      }
      const sizeX = Math.max(0.001, mesh.max.x - mesh.min.x);
      const sizeY = Math.max(0.001, mesh.max.y - mesh.min.y);
      const sizeZ = Math.max(0.001, mesh.max.z - mesh.min.z);
      let geometry: THREE.BufferGeometry;
      let surface: ShellSurface = 'plain';
      if (mesh.kind === 'cylinder-z') {
        const radius = Math.min(sizeX, sizeY) / 2;
        geometry = new THREE.CylinderGeometry(radius, radius, sizeZ, 16);
        geometry.rotateX(Math.PI / 2);
        geometry.translate(mesh.min.x + sizeX / 2, mesh.min.y + sizeY / 2, mesh.min.z + sizeZ / 2);
      } else if (mesh.kind === 'cylinder-y') {
        const radius = Math.min(sizeX, sizeZ) / 2;
        geometry = new THREE.CylinderGeometry(radius, radius, sizeY, 16);
        geometry.translate(mesh.min.x + sizeX / 2, mesh.min.y + sizeY / 2, mesh.min.z + sizeZ / 2);
      } else {
        geometry = new THREE.BoxGeometry(sizeX, sizeY, sizeZ);
        geometry.translate(mesh.min.x + sizeX / 2, mesh.min.y + sizeY / 2, mesh.min.z + sizeZ / 2);
        applyWorldBoxUVs(geometry, 2.0);
        surface = isFloorSurfaceBox(mesh.min, mesh.max) ? 'floor' : 'wall';
        if (surface === 'wall') {
          const trim = computeRoomWallTrim(mesh.min, mesh.max);
          if (trim.copingLower !== null) pushTrimBox(copingGeoms, trim.copingLower);
          if (trim.copingUpper !== null) pushTrimBox(copingGeoms, trim.copingUpper);
          if (trim.baseboard !== null) pushTrimBox(baseboardGeoms, trim.baseboard);
        }
      }
      const glow = mesh.glow ?? 0;
      const key = `${surface}:${mesh.color}:${glow}`;
      const entry = byKey.get(key);
      if (entry) {
        entry.geometries.push(geometry);
      } else {
        byKey.set(key, { color: mesh.color, surface, glow, geometries: [geometry] });
      }
    }
    const addMergedTrim = (
      name: string,
      geometries: THREE.BufferGeometry[],
      color: number,
      roughness: number,
      metalness: number,
      emissive = 0x000000,
      emissiveIntensity = 0
    ) => {
      if (geometries.length === 0) return;
      const material = new THREE.MeshStandardMaterial({
        color,
        roughness,
        metalness,
        emissive,
        emissiveIntensity
      });
      this.worldDisposables.push(material);
      const merged = geometries.length === 1 ? geometries[0] ?? null : mergeGeometries(geometries, false);
      if (merged === null) {
        for (const geometry of geometries) {
          this.worldDisposables.push(geometry);
          const trimMesh = new THREE.Mesh(geometry, material);
          trimMesh.name = name;
          trimMesh.castShadow = false;
          trimMesh.receiveShadow = true;
          trimMesh.matrixAutoUpdate = false;
          trimMesh.updateMatrix();
          this.labGroup.add(trimMesh);
        }
        return;
      }
      if (geometries.length > 1) for (const geometry of geometries) geometry.dispose();
      this.worldDisposables.push(merged);
      const trimMesh = new THREE.Mesh(merged, material);
      trimMesh.name = name;
      trimMesh.castShadow = false;
      trimMesh.receiveShadow = true;
      trimMesh.matrixAutoUpdate = false;
      trimMesh.updateMatrix();
      this.labGroup.add(trimMesh);
    };
    addMergedTrim('room-wall-coping', copingGeoms, WALL_TRIM_SPECS.copingColor, 0.44, 0.62);
    addMergedTrim('room-wall-baseboard', baseboardGeoms, WALL_TRIM_SPECS.baseboardColor, 0.56, 0.52);
    const pilasterGeoms: THREE.BufferGeometry[] = [];
    for (const box of computeWallPilasterBoxes(meshes)) pushTrimBox(pilasterGeoms, box);
    addMergedTrim(
      'room-wall-pilasters',
      pilasterGeoms,
      WALL_PILASTER_SPECS.color,
      WALL_PILASTER_SPECS.roughness,
      WALL_PILASTER_SPECS.metalness
    );
    const trussGeoms: THREE.BufferGeometry[] = [];
    for (const box of computeCeilingTrussBoxes(meshes)) pushTrimBox(trussGeoms, box);
    addMergedTrim(
      'room-ceiling-trusses',
      trussGeoms,
      CEILING_TRUSS_SPECS.color,
      CEILING_TRUSS_SPECS.roughness,
      CEILING_TRUSS_SPECS.metalness
    );
    const pipeGeoms: THREE.BufferGeometry[] = [];
    for (const box of computeWallPipeBoxes(meshes)) pushTrimBox(pipeGeoms, box);
    addMergedTrim(
      'room-wall-pipes',
      pipeGeoms,
      WALL_PIPE_SPECS.color,
      WALL_PIPE_SPECS.roughness,
      WALL_PIPE_SPECS.metalness
    );
    const bridgeGeomData = computeOverheadCableBridgeBoxes(meshes);
    if (bridgeGeomData.steelBoxes.length > 0) {
      const bridgeSteelGeoms: THREE.BufferGeometry[] = [];
      for (const box of bridgeGeomData.steelBoxes) pushTrimBox(bridgeSteelGeoms, box);
      addMergedTrim(
        'room-cable-bridge-steel',
        bridgeSteelGeoms,
        OVERHEAD_CABLE_BRIDGE_SPECS.steelColor,
        OVERHEAD_CABLE_BRIDGE_SPECS.steelRoughness,
        OVERHEAD_CABLE_BRIDGE_SPECS.steelMetalness
      );
    }
    if (bridgeGeomData.cableBoxes.length > 0) {
      const bridgeCableGeoms: THREE.BufferGeometry[] = [];
      for (const box of bridgeGeomData.cableBoxes) pushTrimBox(bridgeCableGeoms, box);
      addMergedTrim(
        'room-cable-bridge-cables',
        bridgeCableGeoms,
        OVERHEAD_CABLE_BRIDGE_SPECS.cableColor,
        OVERHEAD_CABLE_BRIDGE_SPECS.cableRoughness,
        OVERHEAD_CABLE_BRIDGE_SPECS.cableMetalness
      );
    }
    const conduitGeomData = computeFloorConduitGeometry(meshes);
    if (conduitGeomData.trayBoxes.length > 0) {
      const trayGeoms: THREE.BufferGeometry[] = [];
      for (const box of conduitGeomData.trayBoxes) pushTrimBox(trayGeoms, box);
      addMergedTrim(
        'floor-conduit-tray',
        trayGeoms,
        FLOOR_CONDUIT_SPECS.trayColor,
        FLOOR_CONDUIT_SPECS.trayRoughness,
        FLOOR_CONDUIT_SPECS.trayMetalness
      );
      const conduitStates = resolveFloorConduitStates(meshes);
      for (const [doorId, busBoxes] of conduitGeomData.busBoxesByDoor) {
        const busGeoms: THREE.BufferGeometry[] = [];
        for (const box of busBoxes) pushTrimBox(busGeoms, box);
        const on = conduitStates.get(doorId) === true;
        addMergedTrim(
          `floor-conduit-bus-${doorId}`,
          busGeoms,
          on ? FLOOR_CONDUIT_SPECS.onColor : FLOOR_CONDUIT_SPECS.offColor,
          on ? 0.36 : 0.54,
          on ? 0.68 : 0.5,
          on ? FLOOR_CONDUIT_SPECS.onColor : 0x000000,
          on ? FLOOR_CONDUIT_SPECS.onEmissiveIntensity : 0
        );
      }
    }
    const grateGeomData = computeFloorGrateBoxes(meshes);
    if (grateGeomData.recessBoxes.length > 0) {
      const recessGeoms: THREE.BufferGeometry[] = [];
      for (const box of grateGeomData.recessBoxes) pushTrimBox(recessGeoms, box);
      addMergedTrim(
        'floor-grate-recess',
        recessGeoms,
        FLOOR_GRATE_SPECS.recessColor,
        FLOOR_GRATE_SPECS.recessRoughness,
        FLOOR_GRATE_SPECS.recessMetalness
      );
    }
    if (grateGeomData.steelBoxes.length > 0) {
      const steelGeoms: THREE.BufferGeometry[] = [];
      for (const box of grateGeomData.steelBoxes) pushTrimBox(steelGeoms, box);
      addMergedTrim(
        'floor-grate-steel',
        steelGeoms,
        FLOOR_GRATE_SPECS.steelColor,
        FLOOR_GRATE_SPECS.steelRoughness,
        FLOOR_GRATE_SPECS.steelMetalness
      );
    }
    for (const { color, surface, glow, geometries } of byKey.values()) {
      let material: THREE.MeshStandardMaterial;
      if (surface === 'floor' || surface === 'wall') {
        const textures = this.ensureSurfaceTextures();
        const texSet = surface === 'floor' ? textures.floor : textures.wall;
        material = new THREE.MeshStandardMaterial({
          color,
          map: texSet.map,
          roughnessMap: texSet.roughnessMap,
          roughness: 1.0,
          bumpMap: texSet.bumpMap,
          bumpScale: surface === 'floor' ? 0.03 : 0.035,
          metalness: surface === 'floor' ? 0.14 : 0.18
        });
      } else if (glow > 0) {
        material = new THREE.MeshStandardMaterial({
          color,
          roughness: 0.35,
          metalness: 0.1,
          emissive: color,
          emissiveIntensity: glow
        });
      } else {
        material = new THREE.MeshStandardMaterial({ color, roughness: 0.85, metalness: 0.15 });
      }
      this.worldDisposables.push(material);
      const merged = geometries.length === 1 ? geometries[0] ?? null : mergeGeometries(geometries, false);
      if (merged === null) {
        // Merge refused (never expected for boxes): fall back to one mesh per box.
        for (const geometry of geometries) {
          this.worldDisposables.push(geometry);
          const mesh = new THREE.Mesh(geometry, material);
          mesh.castShadow = surface !== 'floor';
          mesh.receiveShadow = true;
          mesh.matrixAutoUpdate = false;
          mesh.updateMatrix();
          this.labGroup.add(mesh);
        }
        continue;
      }
      if (geometries.length > 1) for (const geometry of geometries) geometry.dispose();
      this.worldDisposables.push(merged);
      const mesh = new THREE.Mesh(merged, material);
      mesh.castShadow = surface !== 'floor';
      mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false;
      mesh.updateMatrix();
      this.labGroup.add(mesh);
    }
    this.flushWorldModelBatches(this.pendingWorldModelBatches);
    this.pendingWorldModelBatches.clear();
    this.labGroup.visible = this.labGroup.children.length > 0;
    this.mountWallGaugeClusters(meshes);
    this.mountWallValveStations(meshes);
    this.updateDoorBeacons(meshes);
    this.updateRegulatorCore(meshes);
    this.markShadowDirty(true);
  }

  /** Player-body facts for tooling (the harness asserts the body is built, drawn and placed). */
  characterFacts(): CharacterFacts {
    return this.body.facts();
  }

  /**
   * Swap the procedural body for an imported humanoid (ARCH §10 L4 · CHARACTER-3D.md §5). The
   * loader is imported lazily, so its chunk and the model are only ever fetched by a player who
   * gets this far; a refused fetch, a model without a skeleton, or a file with no idle/walk/run
   * clip leaves the procedural rig exactly where it was and reports `false`.
   *
   * The procedural rig is kept (hidden, out of the scene) rather than disposed: it is the fallback,
   * and re-mounting it costs nothing but an object swap.
   */
  async upgradePlayerBody(url: string, animationUrls?: readonly string[]): Promise<boolean> {
    if (this.disposed || this.scene === null) return false;
    const { loadGltfCharacter } = await import('./gltf-character.ts');
    if (this.disposed || this.scene === null) return false;
    const body = await loadGltfCharacter(animationUrls !== undefined ? { url, animationUrls } : { url });
    if (body === null) return false;
    if (this.disposed || this.scene === null) {
      body.dispose?.();
      return false;
    }
    this.scene.remove(this.character.object);
    this.scene.add(body.object);
    this.body = body;
    this.markShadowDirty(true);
    return true;
  }

  /**
   * Swap procedural carryable, weapon, and Regulator geometries for Sculta-generated `.glb`
   * models loaded lazily in the background. Any failed load leaves its procedural fallback
   * untouched.
   */
  async upgradePropModels(urls: PropModelUrls): Promise<number> {
    if (this.disposed || this.scene === null) return 0;
    const { loadNormalizedPropGeometry } = await import('./gltf-props.ts');
    if (this.disposed || this.scene === null) return 0;
    let loaded = 0;

    const trySwap = async (
      url: string | undefined,
      apply: (geom: THREE.BufferGeometry) => void,
      options?: { unitFit?: boolean; uniformFit?: boolean; alignMuzzleLength?: number; baseFitHeight?: number }
    ): Promise<void> => {
      if (!url || this.disposed || this.scene === null) return;
      const geom = await loadNormalizedPropGeometry(url, options);
      if (geom === null) return;
      if (this.disposed || this.scene === null) {
        geom.dispose();
        return;
      }
      this.disposables.push(geom);
      apply(geom);
      loaded += 1;
    };

    await Promise.all([
      trySwap(urls.gear, (g) => {
        this.gearGeometry = g;
      }),
      trySwap(urls.gearSmall, (g) => {
        this.gearSmallGeometry = g;
      }),
      trySwap(urls.gearLarge, (g) => {
        this.gearLargeGeometry = g;
      }),
      trySwap(urls.gearIdler, (g) => {
        this.gearIdlerGeometry = g;
      }),
      trySwap(urls.valve, (g) => {
        this.valveGeometry = g;
      }),
      trySwap(urls.valveShutoff, (g) => {
        this.valveShutoffGeometry = g;
      }),
      trySwap(urls.pipe, (g) => {
        this.pipeGeometry = g;
      }),
      trySwap(urls.plate, (g) => {
        this.plateGeometry = g;
      }),
      trySwap(urls.crate, (g) => {
        this.crateGeometry = g;
      }),
      trySwap(
        urls.rifle,
        (g) => {
          this.weaponMesh.geometry = g;
        },
        { alignMuzzleLength: 0.65 }
      ),
      trySwap(
        urls.regulator,
        (g) => {
          if (this.scene === null) return;
          if (this.regulatorCoreMesh !== null) {
            this.regulatorCoreMesh.geometry = g;
            return;
          }
          const coreState = this.regulatorCoreState;
          const mat = new THREE.MeshStandardMaterial({
            color: coreState.color,
            metalness: 0.78,
            roughness: 0.32,
            emissive: coreState.emissive,
            emissiveIntensity: coreState.emissiveIntensity
          });
          this.disposables.push(mat);
          const mesh = new THREE.Mesh(g, mat);
          mesh.position.set(0, 6.45, 15.5);
          mesh.scale.setScalar(2.4);
          mesh.castShadow = true;
          mesh.receiveShadow = true;
          this.scene.add(mesh);
          this.regulatorCoreMesh = mesh;
        },
        { uniformFit: true }
      ),
      trySwap(
        urls.target,
        (g) => {
          this.targetGeometry = g;
          for (const visual of this.targetVisuals.values()) {
            visual.mesh.geometry = g;
          }
        },
        { baseFitHeight: 1.59 }
      ),
      trySwap(
        urls.steamNozzle,
        (g) => {
          this.steamNozzleGeometry = g;
          for (const visual of this.hazardVisuals.values()) {
            if (!visual.pressFrame.visible) {
              visual.head.geometry = g;
            }
          }
        },
        { baseFitHeight: 1 }
      ),
      trySwap(
        urls.pressHead,
        (g) => {
          this.pressHeadGeometry = g;
          const headH = MOVING_PRESS_GEOMETRY.headBaseHeight * MOVING_PRESS_GEOMETRY.headScaleY;
          for (const visual of this.hazardVisuals.values()) {
            if (visual.pressFrame.visible) {
              visual.head.geometry = g;
              visual.head.scale.set(0.78, headH, 0.7225);
            }
          }
        },
        { unitFit: true }
      ),
      trySwap(
        urls.hazardBase,
        (g) => {
          this.hazardBaseGeometry = g;
          for (const visual of this.hazardVisuals.values()) {
            visual.base.geometry = g;
            visual.base.scale.set(1, MOVING_PRESS_GEOMETRY.baseHeight, 1);
            visual.base.position.y = MOVING_PRESS_GEOMETRY.baseHeight / 2;
          }
        },
        { unitFit: true }
      ),
      trySwap(
        urls.pressCrown,
        (g) => {
          this.pressCrownGeometry = g;
          for (const visual of this.hazardVisuals.values()) {
            visual.crown.geometry = g;
            visual.crown.scale.set(1.06, MOVING_PRESS_GEOMETRY.crownHeightRatio, 0.34);
            visual.crown.position.set(0, 1, 0);
          }
        },
        { unitFit: true }
      ),
      trySwap(
        urls.pressPillar,
        (g) => {
          this.pressPillarGeometry = g;
          for (const visual of this.hazardVisuals.values()) {
            visual.pillarL.geometry = g;
            visual.pillarL.scale.set(0.11, 1, 0.14);
            visual.pillarR.geometry = g;
            visual.pillarR.scale.set(0.11, 1, 0.14);
          }
        },
        { unitFit: true }
      ),
      trySwap(
        urls.forgeStation,
        (g) => {
          if (this.scene === null) return;
          if (this.forgeStationMesh !== null) {
            this.forgeStationMesh.geometry = g;
            return;
          }
          const mat = new THREE.MeshStandardMaterial({
            color: 0x9b7644,
            metalness: 0.72,
            roughness: 0.4,
            emissive: 0x2a1a08,
            emissiveIntensity: 0.25
          });
          this.disposables.push(mat);
          const mesh = new THREE.Mesh(g, mat);
          mesh.position.set(0, 0.7, 13.91);
          mesh.scale.set(1.9, 0.5, 0.18);
          mesh.castShadow = true;
          mesh.receiveShadow = true;
          this.scene.add(mesh);
          this.forgeStationMesh = mesh;
        },
        { unitFit: true }
      ),
      trySwap(
        urls.pendantLamp,
        (g) => {
          this.pendantLampGeometry = g;
          for (const mesh of this.pendantLampMeshes) {
            mesh.geometry = g;
          }
        },
        { baseFitHeight: 0.42 }
      ),
      trySwap(
        urls.wallGaugeCluster,
        (g) => {
          this.wallGaugeClusterGeometry = g;
          for (const mesh of this.wallGaugeClusterMeshes) {
            mesh.geometry = g;
            if (mesh instanceof THREE.InstancedMesh) {
              mesh.computeBoundingSphere();
            }
          }
        },
        { unitFit: true }
      ),
      trySwap(
        urls.wallValveStation,
        (g) => {
          this.wallValveStationGeometry = g;
          for (const mesh of this.wallValveStationMeshes) {
            mesh.geometry = g;
            if (mesh instanceof THREE.InstancedMesh) {
              mesh.computeBoundingSphere();
            }
          }
        },
        { unitFit: true }
      ),
      ...WORLD_MODEL_IDS.map((id) => {
        const spec = WORLD_MODEL_SPECS[id];
        return trySwap(
          urls[spec.urlKey],
          (g) => {
            const slot = this.worldModelSlots[id];
            slot.geometry = g;
            for (const mesh of slot.meshes) {
              mesh.geometry = g;
              if (mesh instanceof THREE.InstancedMesh) {
                mesh.computeBoundingSphere();
              }
            }
          },
          { unitFit: true }
        );
      })
    ]);
    if (loaded > 0) this.markShadowDirty(true);
    return loaded;
  }

  /**
   * Drive the player's body for this frame. The character animates itself from the state it is
   * handed here plus the held part it last saw in `setCarryables` (which runs later in the same
   * frame — a 33 ms lag on the grip, invisible and never fed back into logic).
   */
  syncPlayerMarker(state: PlayerMarkerState): void {
    const now = performance.now();
    const dt = this.lastMarkerAt > 0 ? Math.min(Math.max(now - this.lastMarkerAt, 0) / 1000, 0.25) : 0;
    this.lastMarkerAt = now;

    const update = this.characterUpdate;
    update.position.x = Number.isFinite(state.position.x) ? state.position.x : 0;
    update.position.y = Number.isFinite(state.position.y) ? state.position.y : 0;
    update.position.z = Number.isFinite(state.position.z) ? state.position.z : 0;
    update.facingYaw = Number.isFinite(state.facingYaw) ? state.facingYaw : 0;
    update.speed = Number.isFinite(state.speed) ? state.speed : 0;
    update.walkSpeed = Number.isFinite(state.walkSpeed) ? state.walkSpeed : 0;
    update.runSpeed = Number.isFinite(state.runSpeed) ? state.runSpeed : 0;
    update.grounded = state.grounded;
    update.carrying = this.holding;
    update.dt = dt;
    update.crouched = state.crouched === true;
    update.prone = state.prone === true;
    update.sprinting = state.sprinting === true;
    update.lean = state.lean ?? 0;
    update.vaulting = state.vaulting === true;
    update.landDip = state.landDip ?? 0;
    update.holdTarget = this.holding ? this.heldPartGrip : null;
    update.weaponGrip = !this.holding && this.weaponDrawn ? this.weaponGripPair : null;
    // Copied into one mutable buffer: the rig keeps no reference to the caller's snapshot.
    const ground = state.footGroundY;
    if (ground === undefined) {
      update.footGroundY = null;
    } else {
      this.footGround.left = ground.left !== null && Number.isFinite(ground.left) ? ground.left : null;
      this.footGround.right = ground.right !== null && Number.isFinite(ground.right) ? ground.right : null;
      update.footGroundY = this.footGround;
    }
    const view = this.view;
    update.lookTarget = this.hasFocusPoint ? this.focusPoint : view === null ? null : view.target;
    update.cameraDistance =
      view === null
        ? Number.POSITIVE_INFINITY
        : Math.hypot(view.eye.x - update.position.x, view.eye.y - update.position.y, view.eye.z - update.position.z);
    const stanceMask =
      (update.crouched ? 1 : 0) |
      (update.prone ? 2 : 0) |
      (update.carrying ? 4 : 0) |
      (this.weaponDrawn ? 8 : 0) |
      (update.grounded ? 16 : 0);
    this.updateKeyLightShadow(update.position.x, update.position.z, update.facingYaw, stanceMask);
    this.body.update(update);
  }

  setFocusMarker(state: FocusMarkerState | null): void {
    if (!state || !isFinitePoint(state.point)) {
      this.focusMarker.visible = false;
      this.hasFocusPoint = false;
      return;
    }
    // The character looks at what the player is aiming at (falling back to the camera's aim).
    this.hasFocusPoint = true;
    this.focusPoint.x = state.point.x;
    this.focusPoint.y = state.point.y;
    this.focusPoint.z = state.point.z;
    this.focusMarker.position.set(state.point.x, state.point.y, state.point.z);
    this.focusMarker.visible = true;
  }

  setCarryables(states: ReadonlyArray<CarryableRenderState>): void {
    if (!this.scene) return;
    const seen = this.seenCarryables;
    seen.clear();
    let anyHeld = false;
    let shadowChanged = false;
    for (const state of states) {
      const { center, halfExtents } = state;
      if (!isFinitePoint(center) || !isFinitePoint(halfExtents)) continue;
      seen.add(state.id);
      const visual = this.carryableVisual(state.id);
      const geometry =
        state.visual === 'gear-small'
          ? this.gearSmallGeometry
          : state.visual === 'gear-large'
            ? this.gearLargeGeometry
            : state.visual === 'gear-idler'
              ? this.gearIdlerGeometry
              : state.visual === 'gear'
                ? this.gearGeometry
                : state.visual === 'valve-shutoff'
                  ? this.valveShutoffGeometry
                  : state.visual === 'valve'
                    ? this.valveGeometry
                    : state.visual === 'pipe'
                      ? this.pipeGeometry
                      : state.visual === 'plate' || state.visual === 'blanking-plate'
                        ? this.plateGeometry
                        : this.crateGeometry;
      if (visual.mesh.geometry !== geometry) {
        visual.mesh.geometry = geometry;
        shadowChanged = true;
      }
      const prevX = visual.mesh.position.x;
      const prevY = visual.mesh.position.y;
      const prevZ = visual.mesh.position.z;
      const wasVisible = visual.mesh.visible;
      visual.mesh.position.set(center.x, center.y, center.z);
      if (
        !wasVisible ||
        Math.abs(center.x - prevX) > KEY_SHADOW_MOVE_EPS ||
        Math.abs(center.y - prevY) > KEY_SHADOW_MOVE_EPS ||
        Math.abs(center.z - prevZ) > KEY_SHADOW_MOVE_EPS
      ) {
        shadowChanged = true;
      }
      visual.mesh.scale.set(
        Math.max(0.001, halfExtents.x * 2),
        Math.max(0.001, halfExtents.y * 2),
        Math.max(0.001, halfExtents.z * 2)
      );
      // `spinAngle` is presentation-only motion added on top of the logical yaw
      // (M6): non-finite values can only come from a bad caller, never from logic.
      const yaw = Number.isFinite(state.yaw) ? state.yaw : 0;
      const spin = Number.isFinite(state.spinAngle) ? state.spinAngle : 0;
      visual.mesh.rotation.y = yaw + spin;
      // State is readable without colour alone (ARCH §18 feedback): held objects
      // glow warm, a refused step flashes the hazard tint, and a machine over its declared
      // ceiling redlines (§24.1 `overpressure`). A machine that is over-fed is still
      // `running`, so without that last case it would draw the healthy green of one that
      // works — the state is visible in the world, not only in the HUD (§24 rule 6).
      const overpressured = state.overpressured === true && state.attached;
      const idleColor =
        state.visual === 'gear-small'
          ? 0xe0b44e
          : state.visual === 'gear-large'
            ? 0x6a849e
            : state.visual === 'gear-idler'
              ? 0xd47642
              : state.visual === 'valve-shutoff'
                ? 0xc2483c
                : state.visual === 'blanking-plate'
                  ? 0x7c8692
                  : 0x5fb8a6;
      const color = state.blocked
        ? 0xd2604f
        : state.held
          ? 0xe8b23a
          : overpressured
            ? 0xe0503c
            : state.attached
              ? 0x6be86b
              : idleColor;
      visual.material.color.setHex(color);
      const powered = state.powered === true && state.attached;
      visual.material.emissive.setHex(
        state.held
          ? 0x6b4d12
          : overpressured
            ? 0x8a1e12
            : powered
              ? 0x2f7a2f
              : state.attached
                ? 0x1c4a1c
                : 0x1f3f39
      );
      visual.material.emissiveIntensity = state.held ? 0.85 : overpressured ? 1 : powered ? 0.9 : 0.3;
      visual.mesh.visible = true;
      // The player's hands grip whatever this call says is held — on its near face, not at its
      // centre, so the arms close on the part instead of reaching through it.
      if (state.held) {
        anyHeld = true;
        this.heldPartCenter.x = center.x;
        this.heldPartCenter.y = center.y;
        this.heldPartCenter.z = center.z;
        if (state.grip !== undefined && isFinitePoint(state.grip)) {
          this.heldPartGrip.x = state.grip.x;
          this.heldPartGrip.y = state.grip.y;
          this.heldPartGrip.z = state.grip.z;
        } else {
          this.heldPartGrip.x = center.x;
          this.heldPartGrip.y = center.y;
          this.heldPartGrip.z = center.z;
        }
      }
    }
    this.holding = anyHeld;
    // A component that left the level's set is hidden, not destroyed: the pool is
    // keyed by id and reused if it comes back.
    for (const [id, visual] of this.carryableVisuals) {
      if (!seen.has(id) && visual.mesh.visible) {
        visual.mesh.visible = false;
        shadowChanged = true;
      }
    }
    if (shadowChanged) this.markShadowDirty(false);
  }

  setReduceMotion(enabled: boolean): void {
    this.reduceMotion = enabled;
  }

  setSnapMarkers(states: ReadonlyArray<SnapMarkerState>): void {
    if (!this.scene) return;
    const seen = this.seenMarkers;
    seen.clear();
    const pulse = this.reduceMotion ? 1 : 1 + 0.05 * Math.sin(performance.now() * 0.008);
    for (const state of states) {
      if (!isFinitePoint(state.center) || !isFinitePoint(state.halfExtents)) continue;
      seen.add(state.socketId);
      const visual = this.markerVisual(state.socketId);
      if (state.state === 'occupied') {
        visual.mesh.visible = false;
        continue;
      }
      const geometry =
        state.shape === 'gear'
          ? this.gearGeometry
          : state.shape === 'pipe'
            ? this.pipeGeometry
            : state.shape === 'plate'
              ? this.plateGeometry
              : this.crateGeometry;
      if (visual.mesh.geometry !== geometry) visual.mesh.geometry = geometry;
      visual.mesh.position.set(state.center.x, state.center.y, state.center.z);
      const s = state.state === 'preview' ? pulse : 1;
      visual.mesh.scale.set(
        Math.max(0.001, state.halfExtents.x * 2 * s),
        Math.max(0.001, state.halfExtents.y * 2 * s),
        Math.max(0.001, state.halfExtents.z * 2 * s)
      );
      visual.material.color.setHex(state.state === 'preview' ? 0xe8b23a : 0x5fb8a6);
      visual.material.opacity = state.state === 'preview' ? 0.55 : 0.18;
      visual.mesh.visible = true;
    }
    for (const [id, visual] of this.markerVisuals) {
      if (!seen.has(id)) visual.mesh.visible = false;
    }
  }

  setPowerFlow(segments: ReadonlyArray<PowerSegmentState>): void {
    this.powerFlow?.set(segments);
  }

  setWaypointBeacon(state: WaypointBeaconState | null): void {
    if (this.waypointGroup === null || this.waypointDiamond === null || this.waypointBeam === null) return;
    if (state === null || !isFinitePoint(state.position)) {
      this.waypointGroup.visible = false;
      return;
    }
    const color =
      state.kind === 'part'
        ? 0xe8b23a
        : state.kind === 'socket'
          ? 0x6be86b
          : state.kind === 'action'
            ? 0x5fb8e8
            : 0xffd268;
    this.waypointDiamond.material.color.setHex(color);
    this.waypointBeam.material.color.setHex(color);
    this.waypointGroup.position.set(state.position.x, state.position.y, state.position.z);
    this.waypointGroup.visible = true;
  }

  private mountWaypointBeacon(scene: THREE.Scene): void {
    const group = new THREE.Group();
    const beamGeom = new THREE.CylinderGeometry(0.035, 0.09, 3.2, 8, 1, true);
    const beamMat = new THREE.MeshBasicMaterial({
      color: 0xe8b23a,
      transparent: true,
      opacity: 0.18,
      depthWrite: false,
      side: THREE.DoubleSide
    });
    const beam = new THREE.Mesh(beamGeom, beamMat);
    beam.position.y = 1.6;
    const diamondGeom = new THREE.OctahedronGeometry(0.24, 0);
    const diamondMat = new THREE.MeshBasicMaterial({
      color: 0xe8b23a,
      transparent: true,
      opacity: 0.85,
      depthWrite: false
    });
    const diamond = new THREE.Mesh(diamondGeom, diamondMat);
    diamond.position.y = 2.6;
    group.add(beam, diamond);
    group.visible = false;
    scene.add(group);
    this.disposables.push(beamGeom, beamMat, diamondGeom, diamondMat);
    this.waypointGroup = group;
    this.waypointBeam = beam;
    this.waypointDiamond = diamond;
  }

  private mountAmbientDust(scene: THREE.Scene): void {
    const count = 120;
    const positions = new Float32Array(count * 3);
    let seed = 1337;
    const rand = (): number => {
      seed = (seed * 16807) % 2147483647;
      return (seed - 1) / 2147483646;
    };
    for (let i = 0; i < count; i += 1) {
      positions[i * 3] = -20 + rand() * 44;
      positions[i * 3 + 1] = 0.6 + rand() * 5.8;
      positions[i * 3 + 2] = -20 + rand() * 52;
    }
    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    const mat = new THREE.PointsMaterial({
      color: 0xd8cdb8,
      size: 0.09,
      transparent: true,
      opacity: 0.34,
      depthWrite: false
    });
    const points = new THREE.Points(geom, mat);
    scene.add(points);
    this.disposables.push(geom, mat);
    this.dustPoints = points;
  }

  private ensureHazardShared() {
    if (this.hazardShared !== null) return this.hazardShared;
    const baseMat = new THREE.MeshStandardMaterial({ color: 0x3b4046, roughness: 0.7, metalness: 0.6 });
    const baseGeom = new THREE.BoxGeometry(1, MOVING_PRESS_GEOMETRY.baseHeight, 1);
    const headGeom = new THREE.BoxGeometry(0.85, MOVING_PRESS_GEOMETRY.headBaseHeight, 0.85);
    const plumeGeom = new THREE.CylinderGeometry(0.28, 0.42, 1, 16);
    const frameMat = new THREE.MeshStandardMaterial({ color: 0x454b52, roughness: 0.6, metalness: 0.7 });
    const pillarGeom = new THREE.BoxGeometry(0.11, 1, 0.14);
    const crownGeom = new THREE.BoxGeometry(1.06, MOVING_PRESS_GEOMETRY.crownHeightRatio, 0.34);
    this.disposables.push(baseMat, baseGeom, headGeom, plumeGeom, frameMat, pillarGeom, crownGeom);
    this.hazardShared = { baseMat, baseGeom, headGeom, plumeGeom, frameMat, pillarGeom, crownGeom };
    return this.hazardShared;
  }

  setHazards(states: ReadonlyArray<HazardRenderState>): void {
    if (!this.scene) return;
    const seen = this.seenHazards;
    seen.clear();
    const shared = states.length > 0 ? this.ensureHazardShared() : null;
    for (const state of states) {
      if (!isFinitePoint(state.min) || !isFinitePoint(state.max)) continue;
      seen.add(state.id);
      let visual = this.hazardVisuals.get(state.id);
      if (!visual && shared !== null) {
        const group = new THREE.Group();
        const base = new THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>(
          this.hazardBaseGeometry ?? shared.baseGeom,
          shared.baseMat
        );
        if (this.hazardBaseGeometry !== null) {
          base.scale.set(1, MOVING_PRESS_GEOMETRY.baseHeight, 1);
        }
        base.position.y = MOVING_PRESS_GEOMETRY.baseHeight / 2;
        const headMat = new THREE.MeshStandardMaterial({ color: 0x8a4836, roughness: 0.45, metalness: 0.65 });
        const head = new THREE.Mesh(shared.headGeom, headMat);
        const plumeMat = new THREE.MeshBasicMaterial({
          color: 0xdff4ff,
          transparent: true,
          opacity: 0.0,
          depthWrite: false
        });
        const plume = new THREE.Mesh(shared.plumeGeom, plumeMat);
        // Gantry frame for moving-press hazards: two vertical guide pillars and a top crown beam
        // so the drop press reads as industrial machinery instead of a floating block.
        const pressFrame = new THREE.Group();
        const pillarL = new THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>(
          this.pressPillarGeometry ?? shared.pillarGeom,
          shared.frameMat
        );
        if (this.pressPillarGeometry !== null) {
          pillarL.scale.set(0.11, 1, 0.14);
        }
        pillarL.position.set(-0.46, 0.5, 0);
        const pillarR = new THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>(
          this.pressPillarGeometry ?? shared.pillarGeom,
          shared.frameMat
        );
        if (this.pressPillarGeometry !== null) {
          pillarR.scale.set(0.11, 1, 0.14);
        }
        pillarR.position.set(0.46, 0.5, 0);
        const crown = new THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>(
          this.pressCrownGeometry ?? shared.crownGeom,
          shared.frameMat
        );
        if (this.pressCrownGeometry !== null) {
          crown.scale.set(1.06, MOVING_PRESS_GEOMETRY.crownHeightRatio, 0.34);
        }
        crown.position.set(0, 1, 0);
        pressFrame.add(pillarL, pillarR, crown);
        pressFrame.visible = false;
        group.add(base, head, plume, pressFrame);
        this.disposables.push(headMat, plumeMat);
        this.scene.add(group);
        visual = { group, base, head, plume, pressFrame, pillarL, pillarR, crown };
        this.hazardVisuals.set(state.id, visual);
      }
      if (!visual || shared === null) continue;

      const cx = (state.min.x + state.max.x) / 2;
      const cz = (state.min.z + state.max.z) / 2;
      const sx = Math.max(0.2, state.max.x - state.min.x);
      const sy = Math.max(0.2, state.max.y - state.min.y);
      const sz = Math.max(0.2, state.max.z - state.min.z);
      const intensity = clamp01Finite(state.intensity);
      visual.group.position.set(cx, state.min.y, cz);
      visual.group.scale.set(sx, 1, sz);
      visual.group.visible = true;
      if (this.hazardBaseGeometry !== null && visual.base.geometry !== this.hazardBaseGeometry) {
        visual.base.geometry = this.hazardBaseGeometry;
        visual.base.scale.set(1, MOVING_PRESS_GEOMETRY.baseHeight, 1);
        visual.base.position.y = MOVING_PRESS_GEOMETRY.baseHeight / 2;
      }

      if (state.kind === 'steam-jet') {
        visual.pressFrame.visible = false;
        visual.head.visible = true;
        if (this.steamNozzleGeometry !== null) {
          if (visual.head.geometry !== this.steamNozzleGeometry) {
            visual.head.geometry = this.steamNozzleGeometry;
          }
          visual.head.scale.set(0.45, 0.42, 0.45);
          visual.head.position.set(0, MOVING_PRESS_GEOMETRY.baseHeight, 0);
        } else {
          if (visual.head.geometry !== shared.headGeom) {
            visual.head.geometry = shared.headGeom;
          }
          visual.head.scale.set(0.55, 0.25, 0.55);
          visual.head.position.set(0, 0.1, 0);
        }
        visual.head.material.emissive.setHex(
          state.phase === 'active' ? 0x88ccee : state.phase === 'warning' ? 0xc47a20 : 0x111418
        );
        visual.head.material.emissiveIntensity = state.phase === 'dormant' ? 0.15 : 0.85;
        visual.plume.visible = state.phase !== 'dormant';
        const plumeH = sy * (state.phase === 'active' ? 0.95 : 0.32);
        const plumeBaseY = this.steamNozzleGeometry !== null ? 0.4 : 0.08;
        visual.plume.scale.set(1, plumeH, 1);
        visual.plume.position.set(0, plumeH / 2 + plumeBaseY, 0);
        visual.plume.material.color.setHex(state.phase === 'active' ? 0xe4f6ff : 0xf4a840);
        visual.plume.material.opacity = state.phase === 'active' ? 0.45 * intensity + 0.15 : 0.28;
      } else {
        visual.plume.visible = false;
        visual.pressFrame.visible = true;
        visual.pressFrame.scale.set(1, sy, 1);
        if (this.pressCrownGeometry !== null && visual.crown.geometry !== this.pressCrownGeometry) {
          visual.crown.geometry = this.pressCrownGeometry;
          visual.crown.scale.set(1.06, MOVING_PRESS_GEOMETRY.crownHeightRatio, 0.34);
          visual.crown.position.set(0, 1, 0);
        }
        if (this.pressPillarGeometry !== null && visual.pillarL.geometry !== this.pressPillarGeometry) {
          visual.pillarL.geometry = this.pressPillarGeometry;
          visual.pillarL.scale.set(0.11, 1, 0.14);
        }
        if (this.pressPillarGeometry !== null && visual.pillarR.geometry !== this.pressPillarGeometry) {
          visual.pillarR.geometry = this.pressPillarGeometry;
          visual.pillarR.scale.set(0.11, 1, 0.14);
        }
        visual.head.visible = true;
        if (this.pressHeadGeometry !== null) {
          if (visual.head.geometry !== this.pressHeadGeometry) {
            visual.head.geometry = this.pressHeadGeometry;
          }
          const headH = MOVING_PRESS_GEOMETRY.headBaseHeight * MOVING_PRESS_GEOMETRY.headScaleY;
          visual.head.scale.set(0.78, headH, 0.7225);
        } else {
          if (visual.head.geometry !== shared.headGeom) {
            visual.head.geometry = shared.headGeom;
          }
          visual.head.scale.set(0.85, MOVING_PRESS_GEOMETRY.headScaleY, 0.85);
        }
        // Raised in dormant, trembling in warning, seated flush on the base plate in active.
        const travelY = computeMovingPressHeadY(sy, state.phase, intensity);
        visual.head.position.set(0, travelY, 0);
        visual.head.material.emissive.setHex(
          state.phase === 'active' ? 0xd24830 : state.phase === 'warning' ? 0xd48a20 : 0x111418
        );
        visual.head.material.emissiveIntensity = state.phase === 'dormant' ? 0.15 : 0.9;
      }
    }
    for (const [id, visual] of this.hazardVisuals) {
      if (!seen.has(id)) visual.group.visible = false;
    }
  }

  setRangeTargets(states: ReadonlyArray<RangeTargetRenderState>): void {
    if (!this.scene) return;
    const seen = this.seenTargets;
    seen.clear();
    let shadowChanged = false;
    for (const state of states) {
      if (!isFinitePoint(state.baseCenter)) continue;
      seen.add(state.id);
      let visual = this.targetVisuals.get(state.id);
      if (!visual) {
        const material = new THREE.MeshStandardMaterial({
          color: 0xd2553c,
          roughness: 0.45,
          metalness: 0.45,
          emissive: 0x30120c,
          emissiveIntensity: 0.25
        });
        const mesh = new THREE.Mesh(this.targetGeometry, material);
        mesh.castShadow = true;
        mesh.receiveShadow = true;
        this.disposables.push(material);
        this.scene.add(mesh);
        visual = { mesh, material };
        this.targetVisuals.set(state.id, visual);
        shadowChanged = true;
      }
      if (visual.mesh.geometry !== this.targetGeometry) {
        visual.mesh.geometry = this.targetGeometry;
        shadowChanged = true;
      }
      const prevRotX = visual.mesh.rotation.x;
      const wasVisible = visual.mesh.visible;
      visual.mesh.position.set(state.baseCenter.x, state.baseCenter.y, state.baseCenter.z);
      const flash = clamp01Finite(state.hitFlash);
      const nextRotX = -flash * 0.28;
      visual.mesh.rotation.x = nextRotX;
      if (!wasVisible || Math.abs(nextRotX - prevRotX) > 0.02) {
        shadowChanged = true;
      }
      visual.material.emissive.setHex(flash > 0.05 ? 0xf2a63c : 0x30120c);
      visual.material.emissiveIntensity = 0.25 + flash * 0.95;
      visual.mesh.visible = true;
    }
    for (const [id, visual] of this.targetVisuals) {
      if (!seen.has(id) && visual.mesh.visible) {
        visual.mesh.visible = false;
        shadowChanged = true;
      }
    }
    if (shadowChanged) this.markShadowDirty(false);
  }

  setFeedbackPulse(state: FeedbackPulseState | null): void {
    const strength = state ? clamp01Finite(state.strength) : 0;
    if (state === null || strength <= 0 || !isFinitePoint(state.point)) {
      this.pulseMesh.visible = false;
      return;
    }
    const point = state.point;
    this.pulseMesh.position.set(point.x, point.y, point.z);
    // The burst grows as it fades, so the *shape* change carries the signal even
    // for a colour-blind player (§32.4 rule 2).
    this.pulseMesh.scale.setScalar(0.35 + 0.55 * (1 - strength));
    this.pulseMaterial.color.setHex(PULSE_COLORS[state.kind]);
    this.pulseMaterial.opacity = strength * 0.8;
    this.pulseMesh.visible = true;
  }

  /**
   * Scanner reveal (M10, ARCH §29.3): the entities a failed requirement points at, plus
   * the flow path between its endpoints. Two shapes keep the roles readable without
   * colour, the fade is the presenter's strength, and an id that is no longer revealed is
   * *hidden* rather than removed (pooled, like every other marker in this renderer).
   *
   * A malformed or empty state is drawn as nothing at all — never as an exception: this
   * is presentation, and §29.3 makes it visual-only by construction.
   */
  setScannerOverlay(state: ScannerOverlayState | null): void {
    if (!this.scene) return;
    const strength = state ? clamp01Finite(state.strength) : 0;
    if (state === null || strength <= 0) {
      for (const visual of this.scannerVisuals.values()) visual.mesh.visible = false;
      this.scannerRoute.visible = false;
      return;
    }

    const seen = this.seenScanner;
    seen.clear();
    for (const target of state.targets) {
      if (!isFinitePoint(target.center) || !isFinitePoint(target.halfExtents)) {
        continue;
      }
      seen.add(target.id);
      const visual = this.scannerVisual(target.id);
      visual.mesh.geometry =
        target.role === 'named' ? this.scannerBoxGeometry : this.scannerShapeGeometry;
      visual.mesh.position.set(target.center.x, target.center.y, target.center.z);
      // A little margin so the highlight reads as a rig around the entity, not as a
      // second copy of it, and never degenerate for a wafer-thin part.
      visual.mesh.scale.set(
        Math.max(Math.abs(target.halfExtents.x) * 2 * 1.35, 0.18),
        Math.max(Math.abs(target.halfExtents.y) * 2 * 1.35, 0.18),
        Math.max(Math.abs(target.halfExtents.z) * 2 * 1.35, 0.18)
      );
      visual.material.color.setHex(SCANNER_COLORS[target.role]);
      visual.material.opacity = 0.35 + 0.55 * strength;
      visual.mesh.visible = true;
    }
    for (const [id, visual] of this.scannerVisuals) {
      if (!seen.has(id)) visual.mesh.visible = false;
    }

    // Flow path: one polyline, drawn as far as the route reaches. Fewer than two points
    // is not a path, so nothing is drawn (an endpoint pair is the presenter's fallback).
    const attribute = this.scannerRouteGeometry.getAttribute('position') as THREE.BufferAttribute;
    let written = 0;
    for (const point of state.route) {
      if (written >= SCANNER_ROUTE_CAPACITY) break;
      if (!isFinitePoint(point)) {
        continue;
      }
      attribute.setXYZ(written, point.x, point.y, point.z);
      written += 1;
    }
    attribute.needsUpdate = true;
    this.scannerRouteGeometry.setDrawRange(0, written);
    this.scannerRouteMaterial.opacity = 0.35 + 0.55 * strength;
    this.scannerRoute.visible = written >= 2;
  }

  /** Reuse-or-create the pooled carryable visual for an id. */
  private carryableVisual(id: string): CarryableVisual {
    const existing = this.carryableVisuals.get(id);
    if (existing) return existing;
    const material = new THREE.MeshStandardMaterial({
      color: 0x5fb8a6,
      roughness: 0.4,
      metalness: 0.55,
      emissive: 0x1f3f39,
      emissiveIntensity: 0.3
    });
    const mesh = new THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>(this.carryableGeometry, material);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.visible = false;
    this.scene?.add(mesh);
    this.disposables.push(material);
    const visual: CarryableVisual = { mesh, material };
    this.carryableVisuals.set(id, visual);
    return visual;
  }

  /** Reuse-or-create the pooled socket-marker visual for a socket id. */
  private markerVisual(socketId: string): MarkerVisual {
    const existing = this.markerVisuals.get(socketId);
    if (existing) return existing;
    const material = new THREE.MeshBasicMaterial({
      color: 0x5fb8a6,
      wireframe: false,
      transparent: true,
      depthWrite: false,
      opacity: 0.18
    });
    const mesh = new THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>(
      this.crateGeometry,
      material
    );
    mesh.visible = false;
    this.scene?.add(mesh);
    this.disposables.push(material);
    const visual: MarkerVisual = { mesh, material };
    this.markerVisuals.set(socketId, visual);
    return visual;
  }

  /**
   * Reuse-or-create the pooled scanner highlight for an entity id. One material per id,
   * so a role change (box ↔ octahedron) only swaps the shared geometry and re-tints.
   */
  private scannerVisual(id: string): ScannerVisual {
    const existing = this.scannerVisuals.get(id);
    if (existing) return existing;
    const material = new THREE.MeshBasicMaterial({
      color: SCANNER_COLORS.named,
      wireframe: true,
      transparent: true,
      opacity: 0.5
    });
    const mesh = new THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>(
      this.scannerBoxGeometry,
      material
    );
    mesh.visible = false;
    this.scene?.add(mesh);
    this.disposables.push(material);
    const visual: ScannerVisual = { mesh, material };
    this.scannerVisuals.set(id, visual);
    return visual;
  }

  setDebugRay(state: DebugRayState | null): void {
    if (!state || !isFinitePoint(state.origin) || !isFinitePoint(state.end)) {
      this.debugRay.visible = false;
      return;
    }
    const attribute = this.debugRay.geometry.getAttribute('position') as THREE.BufferAttribute;
    attribute.setXYZ(0, state.origin.x, state.origin.y, state.origin.z);
    attribute.setXYZ(1, state.end.x, state.end.y, state.end.z);
    attribute.needsUpdate = true;
    (this.debugRay.material as THREE.LineBasicMaterial).color.setHex(state.hit ? 0x6be86b : 0x4a5568);
    this.debugRay.visible = true;
  }

  resize(width: number, height: number, pixelRatio: number): void {
    if (Number.isFinite(width)) this.width = Math.max(1, Math.floor(width));
    if (Number.isFinite(height)) this.height = Math.max(1, Math.floor(height));
    if (this.degraded) {
      this.pixelRatio = 1;
    } else if (Number.isFinite(pixelRatio)) {
      this.pixelRatio = Math.min(Math.max(0.5, pixelRatio), this.options.maxPixelRatio);
    }

    if (this.camera) {
      this.camera.aspect = this.width / this.height;
      this.camera.updateProjectionMatrix();
    }
    this.applyViewport();
  }

  render(_alpha: number): void {
    const renderer = this.renderer;
    const scene = this.scene;
    const camera = this.camera;
    if (!renderer || !scene || !camera) return;

    // PLAN T5.4: if frames stay slow (EMA > 24 ms after 3 s of play), drop to pixel ratio 1 and
    // a 1024 shadow map once. Presentation only; never touches the simulation.
    const now = performance.now();
    let frameDtMs = 0;
    if (this.lastRenderAt > 0) {
      const frameMs = now - this.lastRenderAt;
      if (Number.isFinite(frameMs) && frameMs > 0) {
        frameDtMs = Math.min(frameMs, 250);
      }
      if (frameMs < 250) this.frameEmaMs = this.frameEmaMs * 0.95 + frameMs * 0.05;
    }
    this.lastRenderAt = now;
    this.powerFlow?.update(Math.min(frameDtMs / 1000, 0.05));
    if (this.waypointGroup !== null && this.waypointGroup.visible && this.waypointDiamond !== null) {
      const pulseY = this.reduceMotion ? 2.6 : 2.6 + Math.sin(now * 0.004) * 0.22;
      this.waypointDiamond.position.y = pulseY;
      this.waypointDiamond.rotation.y = this.reduceMotion ? 0 : now * 0.0022;
    }
    if (this.dustPoints !== null && !this.reduceMotion) {
      this.dustPoints.position.set(
        Math.sin(now * 0.00017) * 0.3,
        Math.sin(now * 0.00038) * 0.22,
        Math.cos(now * 0.00015) * 0.3
      );
    }
    this.renderedFrames += 1;
    if (!this.degraded && this.renderedFrames > 180 && this.frameEmaMs > 24) {
      this.degraded = true;
      this.pixelRatio = 1;
      this.applyViewport();
      for (const light of this.lights) {
        if (light instanceof THREE.DirectionalLight && light.castShadow) {
          light.shadow.mapSize.set(1024, 1024);
          light.shadow.dispose();
          light.shadow.map = null;
          light.shadow.mapPass = null;
          light.shadow.needsUpdate = true;
        }
      }
      if (renderer.shadowMap) renderer.shadowMap.needsUpdate = true;
      this.keyShadowDirty = false;
      this.keyShadowForceImmediate = false;
      this.keyShadowLastRefreshAt = now;
      console.info(`[render] sustained ${this.frameEmaMs.toFixed(1)} ms frames — pixel ratio 1, shadow map 1024`);
    }

    // Interpolation is visual-only (ADR-003): pose application never feeds back
    // into simulation state.
    const pose = this.view;
    if (pose) {
      if (isFinitePoint(pose.eye) && isFinitePoint(pose.target)) {
        camera.position.set(pose.eye.x, pose.eye.y, pose.eye.z);
        camera.up.set(0, 1, 0);
        camera.lookAt(pose.target.x, pose.target.y, pose.target.z);
        if (pose.roll !== undefined && Number.isFinite(pose.roll) && Math.abs(pose.roll) > 1e-5) {
          camera.rotateZ(pose.roll);
        }
      }
      if (Number.isFinite(pose.fov) && pose.fov > 0 && pose.fov < 180 && Math.abs(camera.fov - pose.fov) > 1e-4) {
        camera.fov = pose.fov;
        camera.updateProjectionMatrix();
      }
    }
    if (this.regulatorCoreMesh !== null) {
      const coreState = this.regulatorCoreState;
      this.regulatorCoreAngle += frameDtMs * coreState.spinSpeed;
      this.regulatorCoreMesh.rotation.y = this.regulatorCoreAngle;
      this.regulatorCoreMesh.rotation.x = Math.sin(now * 0.0005) * coreState.tiltAmplitude;
      const pulse =
        coreState.pulseAmplitude > 0
          ? 1 + Math.sin(now * 0.0018) * coreState.pulseAmplitude
          : 1;
      this.regulatorCoreMesh.material.emissiveIntensity = coreState.emissiveIntensity * pulse;
    }

    if (this.keyLight !== null && this.keyShadowDirty) {
      const intervalMs = this.degraded ? KEY_SHADOW_DEGRADED_REFRESH_MS : KEY_SHADOW_DYNAMIC_REFRESH_MS;
      if (
        this.keyShadowForceImmediate ||
        this.keyShadowLastRefreshAt === 0 ||
        now - this.keyShadowLastRefreshAt >= intervalMs
      ) {
        this.keyLight.shadow.needsUpdate = true;
        if (renderer.shadowMap) renderer.shadowMap.needsUpdate = true;
        this.keyShadowDirty = false;
        this.keyShadowForceImmediate = false;
        this.keyShadowLastRefreshAt = now;
      }
    }

    renderer.render(scene, camera);
  }

  /**
   * Weapons pass: draw the held weapon, or hide it (`null`/holstered). The group is placed at
   * the muzzle the simulation fires from and aimed along the shot direction, so the drawn barrel
   * tip and the bullet's origin are the same point — no tuned offset to drift.
   */
  setWeaponView(state: WeaponRenderState | null): void {
    if (state === null || state.holstered) {
      this.weaponGroup.visible = false;
      this.weaponDrawn = false;
      return;
    }
    const muzzle = this.muzzleScratch.set(state.muzzle.x, state.muzzle.y, state.muzzle.z);
    this.aimScratch.set(state.aimDirection.x, state.aimDirection.y, state.aimDirection.z);
    const aimLength = Math.hypot(this.aimScratch.x, this.aimScratch.y, this.aimScratch.z);
    if (
      !Number.isFinite(muzzle.x) || !Number.isFinite(muzzle.y) || !Number.isFinite(muzzle.z) ||
      !Number.isFinite(aimLength) || aimLength < MIN_WEAPON_AIM_LENGTH
    ) {
      this.weaponGroup.visible = false;
      this.weaponDrawn = false;
      return;
    }
    this.aimScratch.set(
      this.aimScratch.x / aimLength,
      this.aimScratch.y / aimLength,
      this.aimScratch.z / aimLength
    );
    this.weaponGroup.position.copy(muzzle);
    this.weaponGroup.lookAt(
      muzzle.x + this.aimScratch.x,
      muzzle.y + this.aimScratch.y,
      muzzle.z + this.aimScratch.z
    );
    // Aiming brings the weapon up to the sights: a small, readable shift rather than a rig.
    this.weaponGroup.position.y += 0.05 * clamp01Finite(state.adsBlend);
    this.weaponGroup.visible = true;
    // The body's two-handed grip, read off the same mount the mesh draws: the rear hand on the
    // stock, the front hand on the barrel, measured back from the muzzle along the shot line.
    this.weaponGripRear.x = muzzle.x - this.aimScratch.x * WEAPON_REAR_GRIP_OFFSET;
    this.weaponGripRear.y = muzzle.y - this.aimScratch.y * WEAPON_REAR_GRIP_OFFSET;
    this.weaponGripRear.z = muzzle.z - this.aimScratch.z * WEAPON_REAR_GRIP_OFFSET;
    this.weaponGripFront.x = muzzle.x - this.aimScratch.x * WEAPON_FRONT_GRIP_OFFSET;
    this.weaponGripFront.y = muzzle.y - this.aimScratch.y * WEAPON_FRONT_GRIP_OFFSET;
    this.weaponGripFront.z = muzzle.z - this.aimScratch.z * WEAPON_FRONT_GRIP_OFFSET;
    this.weaponDrawn = true;
  }

  /**
   * Weapons pass: this frame's tracers, muzzle flash and impact marks. All three are fixed
   * pools — the tracer buffer's `drawRange` is the live count and the impact meshes are shown
   * and hidden in place — so the frame cost does not grow with how much was fired.
   */
  setShotEffects(state: ShotEffectsRenderState | null): void {
    if (state === null) {
      this.tracerLine.visible = false;
      this.flashMesh.visible = false;
      this.impactMesh.count = 0;
      this.impactMesh.visible = false;
      return;
    }

    const attribute = this.tracerGeometry.getAttribute('position') as THREE.BufferAttribute;
    let drawn = 0;
    let strongest = 0;
    for (const tracer of state.tracers) {
      if (drawn >= TRACER_CAPACITY) break;
      const { from, to } = tracer;
      if (!isFinitePoint(from) || !isFinitePoint(to)) {
        continue;
      }
      attribute.setXYZ(drawn * 2, from.x, from.y, from.z);
      attribute.setXYZ(drawn * 2 + 1, to.x, to.y, to.z);
      drawn += 1;
      strongest = Math.max(strongest, clamp01Finite(tracer.strength));
    }
    if (drawn > 0) attribute.needsUpdate = true;
    this.tracerGeometry.setDrawRange(0, drawn * 2);
    this.tracerLine.visible = drawn > 0;
    this.tracerLine.material.opacity = 0.25 + 0.7 * strongest;

    const flash = clamp01Finite(state.muzzleFlash);
    this.flashMesh.visible = flash > 0 && isFinitePoint(state.flashPoint);
    if (this.flashMesh.visible) {
      this.flashMesh.position.set(state.flashPoint.x, state.flashPoint.y, state.flashPoint.z);
      this.flashMesh.scale.setScalar(0.7 + 0.8 * flash);
      this.flashMesh.material.opacity = 0.35 + 0.6 * flash;
    }

    // Impacts: one instanced mesh, so N marks cost one draw call. The fade rides the mark's
    // *size* (the motion carries the signal, §33.2 rule 4) plus the strongest mark's opacity —
    // a per-instance opacity would need a shader for a read nobody can resolve at 0.16 m.
    let marks = 0;
    let strongestMark = 0;
    for (const impact of state.impacts) {
      if (marks >= IMPACT_CAPACITY) break;
      const strength = clamp01Finite(impact.strength);
      if (strength <= 0 || !isFinitePoint(impact.point)) {
        continue;
      }
      this.impactPosition.set(impact.point.x, impact.point.y, impact.point.z);
      this.impactScale.setScalar(0.1 + 0.16 * strength);
      this.impactMatrix.compose(this.impactPosition, this.impactQuaternion, this.impactScale);
      this.impactMesh.setMatrixAt(marks, this.impactMatrix);
      marks += 1;
      strongestMark = Math.max(strongestMark, strength);
    }
    if (marks > 0) this.impactMesh.instanceMatrix.needsUpdate = true;
    this.impactMesh.count = marks;
    this.impactMesh.visible = marks > 0;
    this.impactMaterial.opacity = 0.25 + 0.6 * strongestMark;
  }

  stats(): RenderStats {
    const renderer = this.renderer;
    if (!renderer) return EMPTY_RENDER_STATS;
    const info = renderer.info;
    let visibleLights = 0;
    for (const light of this.lights) if (light.visible) visibleLights += 1;
    return {
      drawCalls: info.render.calls,
      triangles: info.render.triangles,
      lights: visibleLights,
      programs: info.programs?.length ?? 0,
      geometries: info.memory.geometries,
      textures: info.memory.textures
    };
  }

  dispose(): void {
    this.disposed = true;
    for (const item of this.worldDisposables) item.dispose();
    this.worldDisposables = [];
    this.powerFlow?.dispose();
    this.powerFlow = null;
    this.surfaceTextures?.floor.dispose();
    this.surfaceTextures?.wall.dispose();
    this.surfaceTextures = null;
    for (const item of this.disposables) item.dispose();
    this.disposables = [];
    for (const light of this.lights) {
      light.dispose();
      if (light instanceof THREE.DirectionalLight) {
        light.shadow.map = null;
        light.shadow.mapPass = null;
      }
    }
    this.lights = [];
    this.keyLight = null;
    this.keyShadowCenterX = Number.NaN;
    this.keyShadowCenterZ = Number.NaN;
    this.keyShadowCameraConfigured = false;
    this.keyShadowDirty = true;
    this.keyShadowForceImmediate = true;
    this.keyShadowLastRefreshAt = 0;
    this.keyShadowPlayerX = Number.NaN;
    this.keyShadowPlayerZ = Number.NaN;
    this.keyShadowPlayerYaw = Number.NaN;
    this.keyShadowPlayerStance = -1;
    this.seenCarryables.clear();
    this.seenMarkers.clear();
    this.seenHazards.clear();
    this.seenTargets.clear();
    this.seenScanner.clear();
    this.character.dispose();
    if (this.body !== this.character) {
      this.body.dispose?.();
      this.body = this.character;
    }
    this.carryableVisuals.clear();
    this.markerVisuals.clear();
    this.hazardVisuals.clear();
    this.hazardShared = null;
    this.steamNozzleGeometry = null;
    this.pressHeadGeometry = null;
    this.hazardBaseGeometry = null;
    this.pressCrownGeometry = null;
    this.pressPillarGeometry = null;
    this.pendantLampGeometry = null;
    this.pendantLampMeshes = [];
    this.wallGaugeClusterGeometry = null;
    this.wallGaugeClusterFallbackGeometry = null;
    this.wallGaugeClusterMaterial = null;
    this.wallGaugeClusterMeshes = [];
    this.wallValveStationGeometry = null;
    this.wallValveStationFallbackGeometry = null;
    this.wallValveStationMaterial = null;
    this.wallValveStationMeshes = [];
    this.doorBeaconMaterials.clear();
    this.targetVisuals.clear();
    this.regulatorCoreMesh = null;
    this.regulatorCoreState = DEFAULT_REGULATOR_CORE_STATE;
    this.regulatorCoreAngle = 0;
    this.forgeStationMesh = null;
    for (const id of WORLD_MODEL_IDS) {
      const slot = this.worldModelSlots[id];
      slot.geometry = null;
      slot.meshes = [];
    }
    this.waypointGroup = null;
    this.waypointDiamond = null;
    this.waypointBeam = null;
    this.dustPoints = null;
    this.scannerVisuals.clear();
    this.scannerRoute.visible = false;
    this.labGroup.clear();
    this.labGroup.visible = false;
    this.focusMarker.visible = false;
    this.debugRay.visible = false;
    this.pulseMesh.visible = false;
    this.weaponGroup.visible = false;
    this.tracerLine.visible = false;
    this.flashMesh.visible = false;
    this.impactMesh.visible = false;
    this.impactMesh.count = 0;
    this.holding = false;
    this.weaponDrawn = false;
    this.hasFocusPoint = false;
    if (this.scene !== null) {
      this.scene.environment = null;
      this.scene.clear();
    }
    this.environment?.dispose();
    this.environment = null;
    this.scene = null;
    this.camera = null;
    this.renderer?.dispose();
    this.renderer = null;
    this.degraded = false;
    this.renderedFrames = 0;
    this.lastRenderAt = 0;
    this.frameEmaMs = 16.7;
    this.lastMarkerAt = 0;
  }

  private placeWorldModel(mesh: LabWorldMesh, modelId: WorldModelId): void {
    const key = `${modelId}:${mesh.color}`;
    let batch = this.pendingWorldModelBatches.get(key);
    if (batch === undefined) {
      batch = {
        modelId,
        color: mesh.color,
        glow: resolveWorldModelEmissive(modelId, mesh.color),
        entries: []
      };
      this.pendingWorldModelBatches.set(key, batch);
    }
    const spec = WORLD_MODEL_SPECS[modelId];
    if (spec.tiled !== undefined) {
      for (const transform of computeTiledBayTransforms(mesh.min, mesh.max, spec.tiled)) {
        batch.entries.push({
          position: new THREE.Vector3(transform.position.x, transform.position.y, transform.position.z),
          rotationY: transform.rotationY,
          scale: new THREE.Vector3(transform.scale.x, transform.scale.y, transform.scale.z)
        });
      }
      return;
    }
    const sizeX = Math.max(0.001, mesh.max.x - mesh.min.x);
    const sizeY = Math.max(0.001, mesh.max.y - mesh.min.y);
    const sizeZ = Math.max(0.001, mesh.max.z - mesh.min.z);
    batch.entries.push({
      position: new THREE.Vector3(mesh.min.x + sizeX / 2, mesh.min.y + sizeY / 2, mesh.min.z + sizeZ / 2),
      rotationY: 0,
      scale: new THREE.Vector3(sizeX, sizeY, sizeZ)
    });
  }

  private flushWorldModelBatches(
    batches: Map<
      string,
      {
        modelId: WorldModelId;
        color: number;
        glow: WorldModelEmissiveState;
        entries: Array<{ position: THREE.Vector3; rotationY: number; scale: THREE.Vector3 }>;
      }
    >
  ): void {
    const fallbackByModel = new Map<WorldModelId, THREE.BufferGeometry>();
    const quat = this.scratchQuat;
    const yAxis = this.scratchYAxis;
    const matrix = this.scratchMatrix;
    for (const { modelId, color, glow, entries } of batches.values()) {
      const spec = WORLD_MODEL_SPECS[modelId];
      const slot = this.worldModelSlots[modelId];
      const material = new THREE.MeshStandardMaterial({
        color,
        roughness: spec.roughness,
        metalness: spec.metalness,
        emissive: glow.emissive,
        emissiveIntensity: glow.emissiveIntensity
      });
      this.worldDisposables.push(material);
      let geometry = slot.geometry;
      if (geometry === null) {
        let fallback = fallbackByModel.get(modelId);
        if (fallback === undefined) {
          fallback = new THREE.BoxGeometry(1, 1, 1);
          fallbackByModel.set(modelId, fallback);
          this.worldDisposables.push(fallback);
        }
        geometry = fallback;
      }
      const castShadow = !NO_SHADOW_WORLD_MODELS.has(modelId);
      if (entries.length > 4) {
        const instanced = new THREE.InstancedMesh(geometry, material, entries.length);
        for (let i = 0; i < entries.length; i += 1) {
          const entry = entries[i]!;
          quat.setFromAxisAngle(yAxis, entry.rotationY);
          matrix.compose(entry.position, quat, entry.scale);
          instanced.setMatrixAt(i, matrix);
        }
        instanced.instanceMatrix.needsUpdate = true;
        instanced.computeBoundingSphere();
        instanced.castShadow = castShadow;
        instanced.receiveShadow = true;
        instanced.matrixAutoUpdate = false;
        instanced.updateMatrix();
        this.worldDisposables.push(instanced);
        this.labGroup.add(instanced);
        slot.meshes.push(instanced);
        continue;
      }
      for (const entry of entries) {
        const propMesh = new THREE.Mesh(geometry, material);
        propMesh.position.copy(entry.position);
        propMesh.rotation.y = entry.rotationY;
        propMesh.scale.copy(entry.scale);
        propMesh.castShadow = castShadow;
        propMesh.receiveShadow = true;
        propMesh.matrixAutoUpdate = false;
        propMesh.updateMatrix();
        this.labGroup.add(propMesh);
        slot.meshes.push(propMesh);
      }
    }
  }

  private markShadowDirty(immediate: boolean): void {
    this.keyShadowDirty = true;
    if (immediate) {
      this.keyShadowForceImmediate = true;
      if (this.keyLight !== null) this.keyLight.shadow.needsUpdate = true;
      if (this.renderer?.shadowMap) this.renderer.shadowMap.needsUpdate = true;
    }
  }

  private updateKeyLightShadow(x: number, z: number, yaw = 0, stanceMask = 0): void {
    const key = this.keyLight;
    if (key === null) return;

    const shadowCamera = key.shadow.camera;
    if (
      !this.keyShadowCameraConfigured ||
      shadowCamera.left !== -KEY_SHADOW_HALF_EXTENT ||
      shadowCamera.right !== KEY_SHADOW_HALF_EXTENT ||
      shadowCamera.top !== KEY_SHADOW_HALF_EXTENT ||
      shadowCamera.bottom !== -KEY_SHADOW_HALF_EXTENT ||
      shadowCamera.near !== 1 ||
      shadowCamera.far !== 60
    ) {
      shadowCamera.left = -KEY_SHADOW_HALF_EXTENT;
      shadowCamera.right = KEY_SHADOW_HALF_EXTENT;
      shadowCamera.top = KEY_SHADOW_HALF_EXTENT;
      shadowCamera.bottom = -KEY_SHADOW_HALF_EXTENT;
      shadowCamera.near = 1;
      shadowCamera.far = 60;
      shadowCamera.updateProjectionMatrix();
      this.keyShadowCameraConfigured = true;
      this.markShadowDirty(true);
    }

    const snapX = Math.round(x / KEY_SHADOW_CELL_SIZE) * KEY_SHADOW_CELL_SIZE;
    const snapZ = Math.round(z / KEY_SHADOW_CELL_SIZE) * KEY_SHADOW_CELL_SIZE;
    const cellShifted =
      !Number.isFinite(this.keyShadowCenterX) ||
      !Number.isFinite(this.keyShadowCenterZ) ||
      snapX !== this.keyShadowCenterX ||
      snapZ !== this.keyShadowCenterZ;

    if (cellShifted) {
      this.keyShadowCenterX = snapX;
      this.keyShadowCenterZ = snapZ;
      key.target.position.set(snapX, 0, snapZ);
      key.position.set(snapX + KEY_LIGHT_OFFSET.x, KEY_LIGHT_OFFSET.y, snapZ + KEY_LIGHT_OFFSET.z);
      key.target.updateMatrixWorld();
      this.keyShadowPlayerX = x;
      this.keyShadowPlayerZ = z;
      this.keyShadowPlayerYaw = yaw;
      this.keyShadowPlayerStance = stanceMask;
      this.markShadowDirty(true);
      return;
    }

    const playerChanged =
      !Number.isFinite(this.keyShadowPlayerX) ||
      !Number.isFinite(this.keyShadowPlayerZ) ||
      Math.abs(x - this.keyShadowPlayerX) > KEY_SHADOW_MOVE_EPS ||
      Math.abs(z - this.keyShadowPlayerZ) > KEY_SHADOW_MOVE_EPS ||
      Math.abs(yaw - this.keyShadowPlayerYaw) > KEY_SHADOW_YAW_EPS ||
      stanceMask !== this.keyShadowPlayerStance;
    if (playerChanged) {
      this.keyShadowPlayerX = x;
      this.keyShadowPlayerZ = z;
      this.keyShadowPlayerYaw = yaw;
      this.keyShadowPlayerStance = stanceMask;
      this.markShadowDirty(false);
    }
  }

  private ensureSurfaceTextures(): { floor: SurfaceTextureSet; wall: SurfaceTextureSet } {
    if (this.surfaceTextures === null) {
      this.surfaceTextures = {
        floor: createSurfaceTextureSet('floor'),
        wall: createSurfaceTextureSet('wall')
      };
    }
    return this.surfaceTextures;
  }

  private applyViewport(): void {
    this.renderer?.setPixelRatio(this.pixelRatio);
    this.renderer?.setSize(this.width, this.height, false);
  }

  private buildLights(): void {
    if (!this.scene || !this.renderer) return;
    const scene = this.scene;
    const hemisphere = new THREE.HemisphereLight(0xbfc6cf, 0x2a2e33, 1.15);
    scene.add(hemisphere);
    this.lights.push(hemisphere);

    const shadowConfig = computeKeyLightShadowConfig(SHIPPED_SHADOW_BOUNDS, KEY_LIGHT_OFFSET);
    const key = new THREE.DirectionalLight(0xfff4e6, 2.0);
    key.position.set(shadowConfig.position.x, shadowConfig.position.y, shadowConfig.position.z);
    key.target.position.set(shadowConfig.target.x, shadowConfig.target.y, shadowConfig.target.z);
    key.castShadow = true;
    key.shadow.mapSize.set(KEY_SHADOW_MAP_SIZE, KEY_SHADOW_MAP_SIZE);
    const shadowCamera = key.shadow.camera;
    shadowCamera.left = shadowConfig.left;
    shadowCamera.right = shadowConfig.right;
    shadowCamera.top = shadowConfig.top;
    shadowCamera.bottom = shadowConfig.bottom;
    shadowCamera.near = shadowConfig.near;
    shadowCamera.far = shadowConfig.far;
    shadowCamera.updateProjectionMatrix();
    key.shadow.bias = -0.0005;
    key.shadow.normalBias = 0.02;
    key.shadow.needsUpdate = true;
    scene.add(key);
    scene.add(key.target);
    this.lights.push(key);
    this.keyLight = key;
    this.keyShadowCenterX = Number.NaN;
    this.keyShadowCenterZ = Number.NaN;
    this.keyShadowCameraConfigured = false;
    this.keyShadowDirty = true;
    this.keyShadowForceImmediate = true;
    this.keyShadowLastRefreshAt = 0;

    for (const spec of SHIPPED_PRACTICAL_LIGHTS) {
      const point = new THREE.PointLight(spec.color, spec.intensity, spec.distance, spec.decay);
      point.name = spec.id;
      point.position.set(spec.position.x, spec.position.y, spec.position.z);
      point.castShadow = false;
      scene.add(point);
      this.lights.push(point);
    }
    this.mountPracticalLampFixtures();
    this.mountDoorSignage();

    // Soft studio reflections so metal reads as metal (no texture download).
    const pmrem = new THREE.PMREMGenerator(this.renderer);
    const room = new RoomEnvironment();
    this.environment = pmrem.fromScene(room, 0.04).texture;
    scene.environment = this.environment;
    scene.environmentIntensity = 0.35;
    room.dispose();
    pmrem.dispose();
  }

  private buildWallPropInstancedMesh(
    name: string,
    placements: ReadonlyArray<WallGaugeClusterSpec>,
    geometry: THREE.BufferGeometry,
    material: THREE.MeshStandardMaterial,
    width: number,
    height: number,
    depth: number
  ): THREE.InstancedMesh<THREE.BufferGeometry, THREE.MeshStandardMaterial> {
    const instanced = new THREE.InstancedMesh(geometry, material, placements.length);
    instanced.name = name;
    const localOffset = this.scratchOffsetMatrix;
    this.scratchPos.set(0, 0, depth / 2);
    this.scratchQuat.identity();
    this.scratchScale.set(width, height, depth);
    localOffset.compose(this.scratchPos, this.scratchQuat, this.scratchScale);

    for (let i = 0; i < placements.length; i += 1) {
      const spec = placements[i]!;
      const rotY =
        spec.normal === '+z'
          ? 0
          : spec.normal === '-z'
            ? Math.PI
            : spec.normal === '+x'
              ? Math.PI / 2
              : -Math.PI / 2;
      this.scratchPos.set(spec.x, spec.y, spec.z);
      this.scratchQuat.setFromAxisAngle(this.scratchYAxis, rotY);
      this.scratchScale.set(1, 1, 1);
      this.scratchMatrix.compose(this.scratchPos, this.scratchQuat, this.scratchScale);
      this.scratchMatrix.multiply(localOffset);
      instanced.setMatrixAt(i, this.scratchMatrix);
    }
    instanced.instanceMatrix.needsUpdate = true;
    instanced.computeBoundingSphere();
    instanced.castShadow = false;
    instanced.receiveShadow = true;
    instanced.matrixAutoUpdate = false;
    instanced.updateMatrix();
    this.worldDisposables.push(instanced);
    this.labGroup.add(instanced);
    return instanced;
  }

  private mountWallGaugeClusters(meshes: ReadonlyArray<LabWorldMesh>): void {
    this.wallGaugeClusterMeshes = [];
    const placements = computeWallGaugeClusterPlacements(meshes);
    if (placements.length === 0) return;

    if (this.wallGaugeClusterFallbackGeometry === null) {
      this.wallGaugeClusterFallbackGeometry = new THREE.BoxGeometry(1, 1, 1);
      this.disposables.push(this.wallGaugeClusterFallbackGeometry);
    }
    if (this.wallGaugeClusterMaterial === null) {
      this.wallGaugeClusterMaterial = new THREE.MeshStandardMaterial({
        color: WALL_GAUGE_CLUSTER_SPECS.color,
        roughness: WALL_GAUGE_CLUSTER_SPECS.roughness,
        metalness: WALL_GAUGE_CLUSTER_SPECS.metalness
      });
      this.disposables.push(this.wallGaugeClusterMaterial);
    }

    const geometry = this.wallGaugeClusterGeometry ?? this.wallGaugeClusterFallbackGeometry;
    const material = this.wallGaugeClusterMaterial;
    const { width, height, depth } = WALL_GAUGE_CLUSTER_SPECS;
    const instanced = this.buildWallPropInstancedMesh(
      'wall-gauge-clusters',
      placements,
      geometry,
      material,
      width,
      height,
      depth
    );
    this.wallGaugeClusterMeshes.push(instanced);
    this.labGroup.visible = true;
  }

  private mountWallValveStations(meshes: ReadonlyArray<LabWorldMesh>): void {
    this.wallValveStationMeshes = [];
    const placements = computeWallValveStationPlacements(meshes);
    if (placements.length === 0) return;

    if (this.wallValveStationFallbackGeometry === null) {
      this.wallValveStationFallbackGeometry = new THREE.BoxGeometry(1, 1, 1);
      this.disposables.push(this.wallValveStationFallbackGeometry);
    }
    if (this.wallValveStationMaterial === null) {
      this.wallValveStationMaterial = new THREE.MeshStandardMaterial({
        color: WALL_VALVE_STATION_SPECS.color,
        roughness: WALL_VALVE_STATION_SPECS.roughness,
        metalness: WALL_VALVE_STATION_SPECS.metalness
      });
      this.disposables.push(this.wallValveStationMaterial);
    }

    const geometry = this.wallValveStationGeometry ?? this.wallValveStationFallbackGeometry;
    const material = this.wallValveStationMaterial;
    const { width, height, depth } = WALL_VALVE_STATION_SPECS;
    const instanced = this.buildWallPropInstancedMesh(
      'wall-valve-stations',
      placements,
      geometry,
      material,
      width,
      height,
      depth
    );
    this.wallValveStationMeshes.push(instanced);
    this.labGroup.visible = true;
  }

  private mountPracticalLampFixtures(): void {
    if (!this.scene || this.disposed) return;
    const scene = this.scene;
    const fallbackGeom = new THREE.ConeGeometry(0.3, 0.42, 16);
    fallbackGeom.translate(0, 0.21, 0);
    const housingMat = new THREE.MeshStandardMaterial({
      color: 0x3a3f46,
      roughness: 0.48,
      metalness: 0.62
    });
    const bulbGeom = new THREE.SphereGeometry(0.095, 12, 10);
    const riserGeom = new THREE.CylinderGeometry(0.022, 0.022, 1, 10);
    const elbowGeom = new THREE.BoxGeometry(0.09, 0.09, 0.09);
    const armGeom = new THREE.CylinderGeometry(0.028, 0.028, 1, 10);
    const flangeGeom = new THREE.BoxGeometry(0.24, 0.24, 0.04);
    this.disposables.push(fallbackGeom, housingMat, bulbGeom, riserGeom, elbowGeom, armGeom, flangeGeom);

    const up = new THREE.Vector3(0, 1, 0);
    const fwd = new THREE.Vector3(0, 0, 1);
    const dir = new THREE.Vector3();
    const negDir = new THREE.Vector3();
    const flangeThickness = 0.04;
    const lampHeight = 0.42;

    const geom = this.pendantLampGeometry ?? fallbackGeom;
    for (const spec of SHIPPED_PRACTICAL_LIGHTS) {
      const housingY = spec.position.y + 0.02;
      const housing = new THREE.Mesh(geom, housingMat);
      housing.name = `${spec.id}-lamp`;
      housing.position.set(spec.position.x, housingY, spec.position.z);
      housing.castShadow = false;
      housing.receiveShadow = false;
      housing.matrixAutoUpdate = false;
      housing.updateMatrix();
      scene.add(housing);
      this.pendantLampMeshes.push(housing);

      const bulbMat = new THREE.MeshStandardMaterial({
        color: spec.color,
        emissive: spec.color,
        emissiveIntensity: 2.2,
        roughness: 0.2,
        metalness: 0.0
      });
      this.disposables.push(bulbMat);
      const bulb = new THREE.Mesh(bulbGeom, bulbMat);
      bulb.name = `${spec.id}-bulb`;
      bulb.position.set(spec.position.x, spec.position.y, spec.position.z);
      bulb.castShadow = false;
      bulb.receiveShadow = false;
      bulb.matrixAutoUpdate = false;
      bulb.updateMatrix();
      scene.add(bulb);

      const { anchor, armY } = spec.mount;
      const canopyTopY = housingY + lampHeight;
      const dropLen = Math.max(0.01, armY - canopyTopY);
      const riser = new THREE.Mesh(riserGeom, housingMat);
      riser.name = `${spec.id}-riser`;
      riser.position.set(spec.position.x, canopyTopY + dropLen / 2, spec.position.z);
      riser.scale.set(1, dropLen, 1);
      riser.castShadow = false;
      riser.receiveShadow = false;
      riser.matrixAutoUpdate = false;
      riser.updateMatrix();
      scene.add(riser);

      const elbow = new THREE.Mesh(elbowGeom, housingMat);
      elbow.name = `${spec.id}-elbow`;
      elbow.position.set(spec.position.x, armY, spec.position.z);
      elbow.castShadow = false;
      elbow.receiveShadow = false;
      elbow.matrixAutoUpdate = false;
      elbow.updateMatrix();
      scene.add(elbow);

      const dx = anchor.x - spec.position.x;
      const dz = anchor.z - spec.position.z;
      const armLen = Math.hypot(dx, dz);
      if (armLen > 0.04) {
        const ux = dx / armLen;
        const uz = dz / armLen;
        dir.set(ux, 0, uz);
        negDir.set(-ux, 0, -uz);

        const tubeLen = Math.max(0.01, armLen - flangeThickness);
        const arm = new THREE.Mesh(armGeom, housingMat);
        arm.name = `${spec.id}-arm`;
        arm.position.set(
          spec.position.x + ux * (tubeLen / 2),
          armY,
          spec.position.z + uz * (tubeLen / 2)
        );
        arm.scale.set(1, tubeLen, 1);
        arm.quaternion.setFromUnitVectors(up, dir);
        arm.castShadow = false;
        arm.receiveShadow = false;
        arm.matrixAutoUpdate = false;
        arm.updateMatrix();
        scene.add(arm);

        const flange = new THREE.Mesh(flangeGeom, housingMat);
        flange.name = `${spec.id}-flange`;
        flange.position.set(
          anchor.x - ux * (flangeThickness / 2),
          armY,
          anchor.z - uz * (flangeThickness / 2)
        );
        flange.quaternion.setFromUnitVectors(fwd, negDir);
        flange.castShadow = false;
        flange.receiveShadow = false;
        flange.matrixAutoUpdate = false;
        flange.updateMatrix();
        scene.add(flange);
      }
    }
  }

  private mountDoorSignage(): void {
    if (!this.scene || this.disposed) return;
    const scene = this.scene;
    const housingDepth = 0.09;
    const housingGeom = new THREE.BoxGeometry(1, 1, housingDepth);
    const housingMat = new THREE.MeshStandardMaterial({
      color: 0x353b42,
      roughness: 0.54,
      metalness: 0.58
    });
    const faceGeom = new THREE.PlaneGeometry(1, 1);
    const hazardTex = createHazardStripeTexture(128);
    const thresholdMat = new THREE.MeshStandardMaterial({
      map: hazardTex,
      roughness: 0.86,
      metalness: 0.08,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -1
    });
    const beaconBezelGeom = new THREE.BoxGeometry(
      DOOR_BEACON_BEZEL_SIZE,
      DOOR_BEACON_BEZEL_SIZE,
      DOOR_BEACON_BEZEL_DEPTH
    );
    const beaconCollarGeom = new THREE.CylinderGeometry(0.082, 0.088, 0.04, 16);
    beaconCollarGeom.rotateX(Math.PI / 2);
    const beaconLensGeom = new THREE.SphereGeometry(DOOR_BEACON_LENS_RADIUS, 14, 10);
    this.disposables.push(
      housingGeom,
      housingMat,
      faceGeom,
      hazardTex,
      thresholdMat,
      beaconBezelGeom,
      beaconCollarGeom,
      beaconLensGeom
    );
    const doorBeaconIds = new Set(SHIPPED_DOOR_SIGNAGE.map((spec) => spec.doorId));

    const entries: ReadonlyArray<ZoneSignageSpec> = [
      ...SHIPPED_DOOR_SIGNAGE.map((spec) => ({
        id: spec.doorId,
        label: spec.label,
        accent: spec.accent,
        position: spec.position,
        width: spec.width,
        height: spec.height,
        rotationY: spec.rotationY,
        floorMarking: spec.threshold
      })),
      ...SHIPPED_ZONE_SIGNAGE
    ];

    for (const spec of entries) {
      const group = new THREE.Group();
      group.name = `${spec.id}-sign`;
      group.position.set(spec.position.x, spec.position.y, spec.position.z);
      group.rotation.y = spec.rotationY;

      const housing = new THREE.Mesh(housingGeom, housingMat);
      housing.name = `${spec.id}-sign-housing`;
      housing.scale.set(spec.width, spec.height, 1);
      housing.position.set(0, 0, housingDepth / 2);
      housing.castShadow = false;
      housing.receiveShadow = false;
      housing.matrixAutoUpdate = false;
      housing.updateMatrix();
      group.add(housing);

      const signTex = createSignboardTexture(spec.label, spec.accent);
      const faceMat = new THREE.MeshStandardMaterial({
        map: signTex,
        emissiveMap: signTex,
        emissive: new THREE.Color(0xffffff),
        emissiveIntensity: 0.28,
        roughness: 0.45,
        metalness: 0.2
      });
      this.disposables.push(signTex, faceMat);
      const face = new THREE.Mesh(faceGeom, faceMat);
      face.name = `${spec.id}-sign-face`;
      face.scale.set(Math.max(0.1, spec.width - 0.08), Math.max(0.1, spec.height - 0.08), 1);
      face.position.set(0, 0, housingDepth + 0.002);
      face.castShadow = false;
      face.receiveShadow = false;
      face.matrixAutoUpdate = false;
      face.updateMatrix();
      group.add(face);

      if (doorBeaconIds.has(spec.id)) {
        const lensMat = new THREE.MeshStandardMaterial({
          color: DOOR_BEACON_COLORS.sealed,
          emissive: DOOR_BEACON_COLORS.sealed,
          emissiveIntensity: 1.6,
          roughness: 0.24,
          metalness: 0.05
        });
        this.disposables.push(lensMat);
        this.doorBeaconMaterials.set(spec.id, lensMat);

        for (const [side, suffix] of [
          [-1, 'L'],
          [1, 'R']
        ] as const) {
          const beacon = new THREE.Group();
          beacon.name = `${spec.id}-beacon-${suffix}`;
          beacon.position.set(side * DOOR_BEACON_OFFSET_X, 0, 0);

          const bezel = new THREE.Mesh(beaconBezelGeom, housingMat);
          bezel.name = `${spec.id}-beacon-${suffix}-bezel`;
          bezel.position.set(0, 0, DOOR_BEACON_BEZEL_DEPTH / 2);
          bezel.castShadow = false;
          bezel.receiveShadow = false;
          bezel.matrixAutoUpdate = false;
          bezel.updateMatrix();
          beacon.add(bezel);

          const collar = new THREE.Mesh(beaconCollarGeom, housingMat);
          collar.name = `${spec.id}-beacon-${suffix}-collar`;
          collar.position.set(0, 0, 0.055);
          collar.castShadow = false;
          collar.receiveShadow = false;
          collar.matrixAutoUpdate = false;
          collar.updateMatrix();
          beacon.add(collar);

          const lens = new THREE.Mesh(beaconLensGeom, lensMat);
          lens.name = `${spec.id}-beacon-${suffix}-lens`;
          lens.position.set(0, 0, 0.056);
          lens.castShadow = false;
          lens.receiveShadow = false;
          lens.matrixAutoUpdate = false;
          lens.updateMatrix();
          beacon.add(lens);

          beacon.matrixAutoUpdate = false;
          beacon.updateMatrix();
          group.add(beacon);
        }
      }

      group.matrixAutoUpdate = false;
      group.updateMatrix();
      scene.add(group);

      const fm = spec.floorMarking;
      const thresholdGeom = new THREE.PlaneGeometry(fm.width, fm.depth);
      const uv = thresholdGeom.getAttribute('uv');
      if (uv) {
        const repeatX = fm.squareUVs ? fm.width / 0.92 : fm.width / Math.max(0.1, fm.depth * 2);
        const repeatY = fm.squareUVs ? fm.depth / 0.92 : 1;
        for (let i = 0; i < uv.count; i += 1) {
          uv.setXY(i, uv.getX(i) * repeatX, uv.getY(i) * repeatY);
        }
        uv.needsUpdate = true;
      }
      this.disposables.push(thresholdGeom);
      const threshold = new THREE.Mesh(thresholdGeom, thresholdMat);
      threshold.name = `${spec.id}-threshold`;
      threshold.rotation.x = -Math.PI / 2;
      threshold.position.set(fm.x, 0.006, fm.z);
      threshold.castShadow = false;
      threshold.receiveShadow = true;
      threshold.matrixAutoUpdate = false;
      threshold.updateMatrix();
      scene.add(threshold);
    }
  }

  private updateDoorBeacons(meshes: ReadonlyArray<LabWorldMesh>): void {
    if (this.doorBeaconMaterials.size === 0) return;
    const states = resolveDoorBeaconStates(meshes);
    for (const [doorId, mat] of this.doorBeaconMaterials) {
      const open = states.get(doorId) === true;
      const color = open ? DOOR_BEACON_COLORS.open : DOOR_BEACON_COLORS.sealed;
      mat.color.setHex(color);
      mat.emissive.setHex(color);
      mat.emissiveIntensity = open ? 1.4 : 1.6;
    }
  }

  private updateRegulatorCore(meshes: ReadonlyArray<LabWorldMesh>): void {
    this.regulatorCoreState = resolveRegulatorCoreState(meshes);
    if (this.regulatorCoreMesh === null) return;
    const mat = this.regulatorCoreMesh.material;
    mat.color.setHex(this.regulatorCoreState.color);
    mat.emissive.setHex(this.regulatorCoreState.emissive);
    mat.emissiveIntensity = this.regulatorCoreState.emissiveIntensity;
  }

  /**
   * Grey-box placeholder so Phase 1 can confirm rendering + measure a baseline.
   * Replaced by real level data in later milestones; never load-bearing for logic.
   */
  private buildPlaceholderScene(): void {
    if (!this.options.placeholderScene || !this.scene) return;
    const scene = this.scene;

    const ground = new THREE.Mesh(
      new THREE.BoxGeometry(40, 0.4, 40),
      new THREE.MeshStandardMaterial({ color: 0x3a3f45, roughness: 0.95, metalness: 0.05 })
    );
    ground.position.y = -0.2;
    scene.add(ground);
    this.track(ground);

    const grid = new THREE.GridHelper(40, 40, 0x6b7178, 0x2a2e33);
    grid.position.y = 0.002;
    scene.add(grid);
    this.disposables.push(grid.geometry, grid.material as THREE.Material);

    const boxGeometry = new THREE.BoxGeometry(1.2, 1.2, 1.2);
    const boxMaterial = new THREE.MeshStandardMaterial({ color: 0x8b939c, roughness: 0.7, metalness: 0.25 });
    this.disposables.push(boxGeometry, boxMaterial);

    const positions: ReadonlyArray<readonly [number, number, number]> = [
      [0, 0.6, 0],
      [2.1, 0.6, 0.8],
      [-1.9, 0.6, 1.4],
      [0.6, 1.8, -1.7]
    ];
    for (const [x, y, z] of positions) {
      const box = new THREE.Mesh(boxGeometry, boxMaterial);
      box.position.set(x, y, z);
      scene.add(box);
    }
  }

  private track(object: THREE.Mesh): void {
    this.disposables.push(object.geometry);
    const material = object.material;
    if (Array.isArray(material)) {
      this.disposables.push(...material);
    } else {
      this.disposables.push(material);
    }
  }
}