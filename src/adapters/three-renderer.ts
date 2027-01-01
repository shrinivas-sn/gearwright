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
import { WEAPON_MUZZLE_LEAD, weaponGripSpecOf } from './gltf-character.ts';
import { DestructibleFx } from './destructible-fx.ts';
import { PowerFlowLayer } from './fx/power-flow.ts';
import { loadNormalizedPropGeometry } from './gltf-props.ts';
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
  type DebrisRenderState,
  type DebugRayState,
  type DestructibleRenderState,
  type ExplosionRenderState,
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
/** Metres back from the muzzle the rear hand grips (the stock the weapon mesh draws). */
export const WEAPON_REAR_GRIP_OFFSET = 0.30;
/** Metres back from the muzzle the front hand grips (mid-barrel on the drawn mesh). */
export const WEAPON_FRONT_GRIP_OFFSET = 0.12;
/** Minimum aim-vector length accepted by `setWeaponView()` (matches `sqrt(1e-9)`). */
const MIN_WEAPON_AIM_LENGTH = 3.1622776601683795e-5;

import {
  SHIPPED_SHADOW_BOUNDS,
  KEY_LIGHT_OFFSET,
  KEY_SHADOW_MAP_SIZE,
  KEY_SHADOW_HALF_EXTENT,
  KEY_SHADOW_CELL_SIZE,
  KEY_SHADOW_DYNAMIC_REFRESH_MS,
  KEY_SHADOW_DEGRADED_REFRESH_MS,
  KEY_SHADOW_MOVE_EPS,
  SHIPPED_PRACTICAL_LIGHTS,
  DOOR_BEACON_COLORS,
  DOOR_BEACON_OFFSET_X,
  DOOR_BEACON_BEZEL_SIZE,
  DOOR_BEACON_BEZEL_DEPTH,
  DOOR_BEACON_LENS_RADIUS,
  SHIPPED_DOOR_SIGNAGE,
  resolveDoorBeaconStates,
  type ZoneSignageSpec,
  SHIPPED_ZONE_SIGNAGE,
  type WallTrimBox,
  WALL_TRIM_SPECS,
  computeRoomWallTrim,
  extractFullWalls,
  WALL_PILASTER_SPECS,
  computeWallPilasterBoxes,
  type WallGaugeClusterSpec,
  WALL_GAUGE_CLUSTER_SPECS,
  computeWallGaugeClusterPlacements,
  WALL_VALVE_STATION_SPECS,
  computeWallValveStationPlacements,
  WALL_PIPE_SPECS,
  computeWallPipeBoxes,
  FLOOR_CONDUIT_SPECS,
  resolveFloorConduitStates,
  computeFloorConduitGeometry,
  FLOOR_GRATE_SPECS,
  computeFloorGrateBoxes,
  CEILING_TRUSS_SPECS,
  computeCeilingTrussBoxes,
  OVERHEAD_CABLE_BRIDGE_SPECS,
  computeOverheadCableBridgeBoxes,
  computeKeyLightShadowConfig,
  MOVING_PRESS_GEOMETRY,
  clamp01Finite,
  isFinitePoint,
  computeMovingPressHeadY,
  type WorldModelId,
  type PropModelUrls,
  type WorldModelEmissiveState,
  WORLD_MODEL_SPECS,
  resolveWorldModelEmissive,
  type RegulatorCoreStageState,
  DEFAULT_REGULATOR_CORE_STATE,
  resolveRegulatorCoreState,
  WORLD_MODEL_IDS,
  NO_SHADOW_WORLD_MODELS,
  type WorldModelSlot,
  createWorldModelSlots,
  computeTiledBayTransforms,
  TRACER_CAPACITY,
  IMPACT_CAPACITY,
  buildWeaponGeometry,
  buildGearGeometry,
  buildPipeGeometry
} from './room-geometry.ts';
export {
  type ShadowBounds,
  type KeyLightShadowConfig,
  SHIPPED_SHADOW_BOUNDS,
  KEY_LIGHT_OFFSET,
  type PracticalLightMount,
  type PracticalLightSpec,
  SHIPPED_PRACTICAL_LIGHTS,
  type DoorSignageSpec,
  DOOR_BEACON_COLORS,
  DOOR_BEACON_OFFSET_X,
  DOOR_BEACON_BEZEL_SIZE,
  DOOR_BEACON_BEZEL_DEPTH,
  DOOR_BEACON_LENS_RADIUS,
  SHIPPED_DOOR_SIGNAGE,
  resolveDoorBeaconStates,
  type ZoneSignageSpec,
  SHIPPED_ZONE_SIGNAGE,
  type RoomWallTrim,
  type WallTrimBox,
  WALL_TRIM_SPECS,
  computeRoomWallTrim,
  extractFullWalls,
  type WallPilasterNormal,
  type WallPilasterSpec,
  WALL_PILASTER_SPECS,
  SHIPPED_WALL_PILASTERS,
  computeWallPilasterBoxes,
  type WallGaugeClusterSpec,
  WALL_GAUGE_CLUSTER_SPECS,
  SHIPPED_WALL_GAUGE_CLUSTERS,
  computeWallGaugeClusterPlacements,
  WALL_VALVE_STATION_SPECS,
  SHIPPED_WALL_VALVE_STATIONS,
  computeWallValveStationPlacements,
  type CornerRiserSpec,
  type PerimeterPipeRunSpec,
  WALL_PIPE_SPECS,
  SHIPPED_CORNER_RISERS,
  SHIPPED_PERIMETER_PIPE_RUNS,
  computeWallPipeBoxes,
  type FloorConduitSegment,
  type FloorConduitRunSpec,
  FLOOR_CONDUIT_SPECS,
  SHIPPED_FLOOR_CONDUITS,
  resolveFloorConduitStates,
  computeFloorConduitGeometry,
  type FloorGrateKind,
  type FloorGrateSpec,
  FLOOR_GRATE_SPECS,
  SHIPPED_FLOOR_GRATES,
  computeFloorGrateBoxes,
  type CeilingTrussAxis,
  type CeilingTrussSpec,
  type CeilingPurlinSpec,
  CEILING_TRUSS_SPECS,
  SHIPPED_CEILING_TRUSSES,
  SHIPPED_CEILING_PURLINS,
  computeCeilingTrussBoxes,
  type OverheadCableBridgeAxis,
  type OverheadCableBridgeSpec,
  OVERHEAD_CABLE_BRIDGE_SPECS,
  SHIPPED_OVERHEAD_CABLE_BRIDGES,
  computeOverheadCableBridgeBoxes,
  computeKeyLightShadowConfig,
  MOVING_PRESS_GEOMETRY,
  computeMovingPressHeadY,
  type WorldModelId,
  type PropModelUrls,
  type TiledWorldModelConfig,
  type WorldModelEmissiveConfig,
  type WorldModelEmissiveState,
  type WorldModelSpec,
  type TiledBayTransform,
  WORLD_MODEL_SPECS,
  resolveWorldModelEmissive,
  type RegulatorCoreStageState,
  REGULATOR_CORE_STAGE_STATES,
  resolveRegulatorCoreState,
  NO_SHADOW_WORLD_MODELS,
  computeTiledBayTransforms
} from './room-geometry.ts';


const WORLD_SECTOR_GALLERY = 1;
const WORLD_SECTOR_HUB = 2;
const WORLD_SECTOR_WORKS = 4;
const WORLD_SECTOR_CRUCIBLE = 8;

const DPR_WARMUP_FRAMES = 30;
const DPR_MAX_SAMPLE_MS = 80;
const DPR_RECOVERY_FRAMES = 300;
const DPR_RECOVERY_THRESHOLD_MS = 13.5;
const MAX_IDLE_CARRYABLES_PER_KIND = 64;
const MAX_AVAILABLE_MARKERS_PER_KIND = 64;

export type GraphicsQualityMode = 'auto' | 'low' | 'high';

type IdleCarryableKey =
  | 'crate'
  | 'gear'
  | 'gear-small'
  | 'gear-large'
  | 'gear-idler'
  | 'valve'
  | 'valve-shutoff'
  | 'pipe'
  | 'plate';

type AvailableMarkerKey = 'gear' | 'pipe' | 'box';

interface OccluderWall {
  readonly z: number;
  readonly gaps: ReadonlyArray<readonly [number, number]>;
  readonly gapHeight: number;
}

/** Solid shipped partition walls used for conservative doorway-occlusion culling. */
const DOORWAY_OCCLUDER_WALLS: ReadonlyArray<OccluderWall> = [
  { z: 8.25, gaps: [[-7.2, -4.8]], gapHeight: 3.2 },
  {
    z: 20.5,
    gaps: [
      [-1.3, 1.3],
      [10.7, 13.3]
    ],
    gapHeight: 3.2
  }
];

function isSphereOccludedByDoorways(
  camX: number,
  camY: number,
  camZ: number,
  x: number,
  y: number,
  z: number,
  r: number,
  hr: number
): boolean {
  const dz = z - camZ;
  if (Math.abs(dz) < 1e-4) return false;
  for (let i = 0; i < DOORWAY_OCCLUDER_WALLS.length; i += 1) {
    const wall = DOORWAY_OCCLUDER_WALLS[i]!;
    const sideCam = camZ - wall.z;
    const sideObj = z - wall.z;
    if (sideCam * sideObj >= 0 || Math.abs(sideObj) <= r || Math.abs(sideCam) <= 0.25) {
      continue;
    }
    const t = (wall.z - camZ) / dz;
    if (t <= 0 || t >= 1) continue;
    const xHit = camX + (x - camX) * t;
    const yHit = camY + (y - camY) * t;
    const pad = hr * (1 + Math.min(0.5, Math.abs(1 - t) / Math.max(t, 0.25)) * 0.15);
    const xMin = xHit - pad;
    const xMax = xHit + pad;
    if (yHit - r > wall.gapHeight) return true;
    let seesGap = false;
    for (let g = 0; g < wall.gaps.length; g += 1) {
      const gap = wall.gaps[g]!;
      if (xMax >= gap[0] && xMin <= gap[1]) {
        seesGap = true;
        break;
      }
    }
    if (!seesGap) return true;
  }
  return false;
}

function classifyWorldSector(x: number, z: number): number {
  if (z < 8.25) return WORLD_SECTOR_GALLERY;
  if (z <= 20.5) return WORLD_SECTOR_HUB;
  if (x < 8.5) return WORLD_SECTOR_WORKS;
  return WORLD_SECTOR_CRUCIBLE;
}

interface SectorInstancedRecord {
  readonly mesh: THREE.InstancedMesh;
  readonly sectors: Uint8Array;
  readonly matrices: Float32Array;
  readonly total: number;
}

interface SectorStaticRecord {
  readonly mesh: THREE.Object3D;
  readonly sector: number;
}

interface IdleCarryableRecord {
  key: IdleCarryableKey;
  x: number;
  y: number;
  z: number;
  sx: number;
  sy: number;
  sz: number;
  yaw: number;
  color: number;
  sector: number;
  r: number;
  hr: number;
}

interface AvailableMarkerRecord {
  key: AvailableMarkerKey;
  x: number;
  y: number;
  z: number;
  sx: number;
  sy: number;
  sz: number;
  sector: number;
  r: number;
  hr: number;
}

interface PendingWorldModelEntry {
  position: THREE.Vector3;
  rotationY: number;
  scale: THREE.Vector3;
  color: number;
}

interface PendingWorldModelBatch {
  modelId: WorldModelId;
  sector: number;
  castShadow: boolean;
  glow: WorldModelEmissiveState;
  entries: PendingWorldModelEntry[];
}

/** One pooled carryable visual: the mesh plus its own material (per-object tint). */
interface CarryableVisual {
  readonly mesh: THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>;
  readonly material: THREE.MeshStandardMaterial;
  active: boolean;
  sector: number;
  held: boolean;
  x: number;
  z: number;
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
  private keyShadowPlayerStance = -1;
  private disposables: Array<{ dispose(): void }> = [];
  private worldDisposables: Array<{ dispose(): void }> = [];
  private sectorInstanced: SectorInstancedRecord[] = [];
  private sectorStaticMeshes: SectorStaticRecord[] = [];
  private lastWorldSectorMask = -1;
  private v3OpenDoorsMask = 0;
  private v4OpenDoorsMask = 0;
  private worldOpenDoorsMask = 0;
  private pendingWorldModelBatches: Map<string, PendingWorldModelBatch> = new Map();
  private powerFlow: PowerFlowLayer | null = null;
  private surfaceTextures: { floor: SurfaceTextureSet; wall: SurfaceTextureSet } | null = null;
  private readonly options: Required<RendererOptions>;
  private width = 1;
  private height = 1;
  private pixelRatio = 1;
  private lastRequestedPixelRatio = 1;
  private qualityMode: GraphicsQualityMode = 'auto';
  private shadowsEnabled = true;
  private frameEmaMs = 16.7;
  private lastRenderAt = 0;
  private renderedFrames = 0;
  private fastFrameStreak = 0;
  private dprSteppedDown = false;
  private degraded = false;
  private disposed = false;
  private shaderPrewarmed = false;
  private shaderPrewarmDirty = false;
  private shaderPrewarmInFlight: Promise<void> | null = null;
  private lastDynamicCamX = Number.NaN;
  private lastDynamicCamY = Number.NaN;
  private lastDynamicCamZ = Number.NaN;
  private lastDynamicSectorMask = -1;
  private idleCarryablesDirty = false;
  private availableMarkersDirty = false;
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
  private readonly heldPartHalfExtents = { x: 0.17, y: 0.17, z: 0.17 };
  private hasHeldPartHalfExtents = false;
  private heldPartYaw = 0;
  private heldPartShape: CarryableRenderState['heldShape'] = undefined;
  private holding = false;
  /**
   * Last drawn weapon's grip, remembered from `setWeaponView` for the body's IK. `setWeaponView`
   * runs *before* `syncPlayerMarker` in the frame (main.ts, 18/10 pass), so the body reads this
   * frame's mount — the grip and the hands cannot trail each other. Still never fed back into logic.
   */
  private readonly weaponGripRear = { x: 0, y: 0, z: 0 };
  private readonly weaponGripFront = { x: 0, y: 0, z: 0 };
  private readonly weaponAimDir = { x: 0, y: 0, z: -1 };
  private readonly weaponGripPair: {
    rear: { x: number; y: number; z: number };
    front: { x: number; y: number; z: number };
    aimDir: { x: number; y: number; z: number };
    bladeYaw?: number;
    isPistol?: boolean;
  } = { rear: this.weaponGripRear, front: this.weaponGripFront, aimDir: this.weaponAimDir };
  private weaponDrawn = false;
  private legacyWeaponVisible = true;
  private bodyHiddenByCamera = false;
  private cameraScoped = false;
  private readonly destructibleFx = new DestructibleFx();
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
  private readonly idleCarryables = new Map<string, IdleCarryableRecord>();
  private readonly idleCarryableMeshes = new Map<
    IdleCarryableKey,
    THREE.InstancedMesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>
  >();
  private readonly idleCarryableCounts: Record<IdleCarryableKey, number> = {
    crate: 0,
    gear: 0,
    'gear-small': 0,
    'gear-large': 0,
    'gear-idler': 0,
    valve: 0,
    'valve-shutoff': 0,
    pipe: 0,
    plate: 0
  };
  private readonly markerGeometry: THREE.BoxGeometry;
  private readonly markerRingGeometry: THREE.TorusGeometry;
  private readonly markerPipeGeometry: THREE.CylinderGeometry;
  private readonly availableMarkerMaterial: THREE.MeshBasicMaterial;
  private readonly availableMarkerMeshes: Readonly<
    Record<AvailableMarkerKey, THREE.InstancedMesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>>
  >;
  private readonly availableMarkers = new Map<string, AvailableMarkerRecord>();
  private readonly availableMarkerCounts: Record<AvailableMarkerKey, number> = {
    gear: 0,
    pipe: 0,
    box: 0
  };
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
  private readonly scratchColor = new THREE.Color();
  private readonly shadowLightForward = new THREE.Vector3();
  private readonly shadowLightRight = new THREE.Vector3();
  private readonly shadowLightUp = new THREE.Vector3();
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
    this.markerRingGeometry = new THREE.TorusGeometry(0.42, 0.05, 6, 12);
    this.markerRingGeometry.rotateX(Math.PI / 2);
    this.markerPipeGeometry = new THREE.CylinderGeometry(0.18, 0.18, 1, 12);
    this.availableMarkerMaterial = new THREE.MeshBasicMaterial({
      color: 0x5fb8a6,
      wireframe: false,
      transparent: true,
      depthWrite: false,
      opacity: 0.18
    });
    const makeAvailBatch = (
      name: string,
      geom: THREE.BufferGeometry
    ): THREE.InstancedMesh<THREE.BufferGeometry, THREE.MeshBasicMaterial> => {
      const im = new THREE.InstancedMesh(geom, this.availableMarkerMaterial, MAX_AVAILABLE_MARKERS_PER_KIND);
      im.name = name;
      im.count = 0;
      im.visible = false;
      im.castShadow = false;
      im.receiveShadow = false;
      im.frustumCulled = false;
      im.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      return im;
    };
    this.availableMarkerMeshes = {
      gear: makeAvailBatch('available-markers-gear', this.markerRingGeometry),
      pipe: makeAvailBatch('available-markers-pipe', this.markerPipeGeometry),
      box: makeAvailBatch('available-markers-box', this.markerGeometry)
    };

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
      new THREE.MeshStandardMaterial({
        color: 0x262b32,
        roughness: 0.42,
        metalness: 0.62,
        envMapIntensity: 1.2
      })
    );
    this.weaponMesh.castShadow = false;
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
      this.markerRingGeometry,
      this.markerPipeGeometry,
      this.availableMarkerMaterial,
      this.availableMarkerMeshes.gear,
      this.availableMarkerMeshes.pipe,
      this.availableMarkerMeshes.box,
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
      renderer = new THREE.WebGLRenderer({
        canvas,
        antialias: true,
        powerPreference: 'high-performance'
      });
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
    renderer.shadowMap.enabled = this.shadowsEnabled;
    renderer.shadowMap.type = THREE.PCFShadowMap;
    renderer.shadowMap.autoUpdate = false;
    renderer.shadowMap.needsUpdate = this.shadowsEnabled;
    renderer.setClearColor(0x1b1d20, 1);
    this.renderer = renderer;
    this.disposed = false;

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x24272c);
    scene.fog = new THREE.Fog(0x24272c, 32, 90);
    this.scene = scene;

    const camera = new THREE.PerspectiveCamera(60, this.width / this.height, 0.1, 120);
    camera.position.set(6, 5, 9);
    camera.lookAt(0, 0.6, 0);
    this.camera = camera;

    this.buildLights();
    this.buildPlaceholderScene();
    // The player's body is scene furniture from the start: it stays hidden until the first
    // `syncPlayerMarker`, which also positions it.
    scene.add(this.body.object);
    scene.add(this.labGroup);
    scene.add(this.availableMarkerMeshes.gear);
    scene.add(this.availableMarkerMeshes.pipe);
    scene.add(this.availableMarkerMeshes.box);
    scene.add(this.focusMarker);
    scene.add(this.debugRay);
    scene.add(this.pulseMesh);
    scene.add(this.scannerRoute);
    scene.add(this.weaponGroup);
    scene.add(this.tracerLine);
    scene.add(this.flashMesh);
    scene.add(this.impactMesh);
    scene.add(this.destructibleFx.group);
    this.mountWaypointBeacon(scene);
    this.mountAmbientDust(scene);
    this.powerFlow = new PowerFlowLayer(scene);
    this.applyViewport();
    return true;
  }

  setView(pose: CameraPose): void {
    this.view = pose;
    this.cameraScoped = pose.scoped === true;
    if (this.cameraScoped) {
      this.body.object.visible = false;
      this.bodyHiddenByCamera = true;
      this.weaponGroup.visible = false;
    }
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
    this.sectorInstanced = [];
    this.sectorStaticMeshes = [];
    this.lastWorldSectorMask = -1;
    this.lastDynamicSectorMask = -1;
    this.labGroup.clear();

    // One merged mesh per surface + colour: same look, a fraction of the draw calls.
    type ShellSurface = 'floor' | 'wall' | 'plain';
    const byKey = new Map<
      string,
      { color: number; surface: ShellSurface; glow: number; geometries: THREE.BufferGeometry[] }
    >();
    const darkSteelGeoms: THREE.BufferGeometry[] = [];
    const darkMatteGeoms: THREE.BufferGeometry[] = [];
    const darkNonmetalGeoms: THREE.BufferGeometry[] = [];
    const colorScratch = this.scratchColor;
    const pushColoredTrimBox = (target: THREE.BufferGeometry[], box: WallTrimBox, colorHex: number) => {
      const sx = Math.max(0.001, box.max.x - box.min.x);
      const sy = Math.max(0.001, box.max.y - box.min.y);
      const sz = Math.max(0.001, box.max.z - box.min.z);
      const geom = new THREE.BoxGeometry(sx, sy, sz);
      // Untextured vertex-colored trim never reads UVs; drop before merge to cut VRAM & copy cost.
      geom.deleteAttribute('uv');
      geom.translate(box.min.x + sx / 2, box.min.y + sy / 2, box.min.z + sz / 2);
      const count = geom.getAttribute('position').count;
      const colors = new Float32Array(count * 3);
      colorScratch.setHex(colorHex);
      const cr = colorScratch.r;
      const cg = colorScratch.g;
      const cb = colorScratch.b;
      for (let i = 0; i < count; i += 1) {
        const o = i * 3;
        colors[o] = cr;
        colors[o + 1] = cg;
        colors[o + 2] = cb;
      }
      geom.setAttribute('color', new THREE.BufferAttribute(colors, 3));
      target.push(geom);
    };
    const pushTrimBox = (target: THREE.BufferGeometry[], box: WallTrimBox) => {
      const sx = Math.max(0.001, box.max.x - box.min.x);
      const sy = Math.max(0.001, box.max.y - box.min.y);
      const sz = Math.max(0.001, box.max.z - box.min.z);
      const geom = new THREE.BoxGeometry(sx, sy, sz);
      // Untextured vertex-colored trim never reads UVs; drop before merge to cut VRAM & copy cost.
      geom.deleteAttribute('uv');
      geom.translate(box.min.x + sx / 2, box.min.y + sy / 2, box.min.z + sz / 2);
      target.push(geom);
    };
    const fullWalls = extractFullWalls(meshes);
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
          if (trim.copingLower !== null) pushColoredTrimBox(darkSteelGeoms, trim.copingLower, WALL_TRIM_SPECS.copingColor);
          if (trim.copingUpper !== null) pushColoredTrimBox(darkSteelGeoms, trim.copingUpper, WALL_TRIM_SPECS.copingColor);
          if (trim.baseboard !== null) pushColoredTrimBox(darkMatteGeoms, trim.baseboard, WALL_TRIM_SPECS.baseboardColor);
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
      emissiveIntensity = 0,
      vertexColors = false
    ) => {
      if (geometries.length === 0) return;
      const material = new THREE.MeshStandardMaterial({
        color: vertexColors ? 0xffffff : color,
        vertexColors,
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
    for (const box of computeWallPilasterBoxes(meshes, undefined, fullWalls)) {
      pushColoredTrimBox(darkSteelGeoms, box, WALL_PILASTER_SPECS.color);
    }
    for (const box of computeCeilingTrussBoxes(meshes, undefined, undefined, fullWalls)) {
      pushColoredTrimBox(darkSteelGeoms, box, CEILING_TRUSS_SPECS.color);
    }
    for (const box of computeWallPipeBoxes(meshes, undefined, undefined, undefined, fullWalls)) {
      pushColoredTrimBox(darkSteelGeoms, box, WALL_PIPE_SPECS.color);
    }
    const bridgeGeomData = computeOverheadCableBridgeBoxes(meshes, undefined, undefined, fullWalls);
    for (const box of bridgeGeomData.steelBoxes) {
      pushColoredTrimBox(darkSteelGeoms, box, OVERHEAD_CABLE_BRIDGE_SPECS.steelColor);
    }
    for (const box of bridgeGeomData.cableBoxes) {
      pushColoredTrimBox(darkNonmetalGeoms, box, OVERHEAD_CABLE_BRIDGE_SPECS.cableColor);
    }
    const conduitGeomData = computeFloorConduitGeometry(meshes);
    if (conduitGeomData.trayBoxes.length > 0) {
      for (const box of conduitGeomData.trayBoxes) {
        pushColoredTrimBox(darkMatteGeoms, box, FLOOR_CONDUIT_SPECS.trayColor);
      }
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
    for (const box of grateGeomData.recessBoxes) {
      pushColoredTrimBox(darkNonmetalGeoms, box, FLOOR_GRATE_SPECS.recessColor);
    }
    for (const box of grateGeomData.steelBoxes) {
      pushColoredTrimBox(darkSteelGeoms, box, FLOOR_GRATE_SPECS.steelColor);
    }
    // 3 vertex-colored PBR buckets replace 10 separate static trim draw calls (-7 draws/view).
    addMergedTrim('room-dark-steel-trim', darkSteelGeoms, 0xffffff, 0.47, 0.63, 0x000000, 0, true);
    addMergedTrim('room-dark-matte-trim', darkMatteGeoms, 0xffffff, 0.56, 0.55, 0x000000, 0, true);
    addMergedTrim('room-dark-nonmetal-trim', darkNonmetalGeoms, 0xffffff, 0.85, 0.145, 0x000000, 0, true);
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
    this.mountWallGaugeClusters(meshes, fullWalls);
    this.mountWallValveStations(meshes, fullWalls);
    this.updateDoorBeacons(meshes);
    const doorStates = resolveDoorBeaconStates(meshes);
    this.v3OpenDoorsMask =
      (doorStates.get('door/branch-a') === true ? WORLD_SECTOR_GALLERY : 0) |
      (doorStates.get('door/branch-b') === true ? WORLD_SECTOR_WORKS : 0) |
      (doorStates.get('door/branch-c') === true ? WORLD_SECTOR_CRUCIBLE : 0);
    this.worldOpenDoorsMask = this.v3OpenDoorsMask | this.v4OpenDoorsMask;
    this.updateRegulatorCore(meshes);
    this.markShadowDirty(true);
    this.shaderPrewarmed = false;
    this.prewarmShaders();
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
    // Re-prewarm shaders so the newly mounted SkinnedMesh PBR material compiles asynchronously.
    this.shaderPrewarmed = false;
    this.prewarmShaders();
    return true;
  }

  /**
   * Swap procedural carryable, weapon, and Regulator geometries for Sculta-generated `.glb`
   * models loaded lazily in the background. Any failed load leaves its procedural fallback
   * untouched.
   */
  async upgradePropModels(urls: PropModelUrls): Promise<number> {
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

    const syncIdleCarryableGeom = (key: IdleCarryableKey, g: THREE.BufferGeometry): void => {
      const im = this.idleCarryableMeshes.get(key);
      if (im !== undefined) {
        im.geometry = g;
        im.computeBoundingSphere();
      }
    };

    await Promise.all([
      trySwap(urls.gear, (g) => {
        this.gearGeometry = g;
        syncIdleCarryableGeom('gear', g);
      }),
      trySwap(urls.gearSmall, (g) => {
        this.gearSmallGeometry = g;
        syncIdleCarryableGeom('gear-small', g);
      }),
      trySwap(urls.gearLarge, (g) => {
        this.gearLargeGeometry = g;
        syncIdleCarryableGeom('gear-large', g);
      }),
      trySwap(urls.gearIdler, (g) => {
        this.gearIdlerGeometry = g;
        syncIdleCarryableGeom('gear-idler', g);
      }),
      trySwap(urls.valve, (g) => {
        this.valveGeometry = g;
        syncIdleCarryableGeom('valve', g);
      }),
      trySwap(urls.valveShutoff, (g) => {
        this.valveShutoffGeometry = g;
        syncIdleCarryableGeom('valve-shutoff', g);
      }),
      trySwap(urls.pipe, (g) => {
        this.pipeGeometry = g;
        syncIdleCarryableGeom('pipe', g);
      }),
      trySwap(urls.plate, (g) => {
        this.plateGeometry = g;
        syncIdleCarryableGeom('plate', g);
      }),
      trySwap(urls.crate, (g) => {
        this.crateGeometry = g;
        syncIdleCarryableGeom('crate', g);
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
            if (mesh instanceof THREE.InstancedMesh) {
              mesh.computeBoundingSphere();
            }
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
    if (loaded > 0) {
      this.markShadowDirty(true);
      this.shaderPrewarmed = false;
      this.prewarmShaders();
    }
    return loaded;
  }

  /**
   * Drive the player's body for this frame. The character animates itself from the state it is
   * handed here plus the held part bounds/grip captured from `setCarryables`.
   */
  syncPlayerMarker(state: PlayerMarkerState): void {
    const now = performance.now();
    const fallbackDt = this.lastMarkerAt > 0 ? Math.min(Math.max(now - this.lastMarkerAt, 0) / 1000, 0.25) : 0;
    this.lastMarkerAt = now;
    const dt =
      state.frameDelta !== undefined && Number.isFinite(state.frameDelta) && state.frameDelta > 0
        ? Math.min(state.frameDelta, 0.25)
        : fallbackDt;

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
    // v5.0.0 optional locomotion/upper-body contract fields (forwarded zero-alloc).
    if (state.horizontalSpeed !== undefined) update.horizontalSpeed = state.horizontalSpeed;
    else delete update.horizontalSpeed;
    if (state.moveLocalX !== undefined) update.moveLocalX = state.moveLocalX;
    else delete update.moveLocalX;
    if (state.moveLocalZ !== undefined) update.moveLocalZ = state.moveLocalZ;
    else delete update.moveLocalZ;
    if (state.verticalVelocity !== undefined) update.verticalVelocity = state.verticalVelocity;
    else delete update.verticalVelocity;
    if (state.airTime !== undefined) update.airTime = state.airTime;
    else delete update.airTime;
    if (state.stance !== undefined) update.stance = state.stance;
    else delete update.stance;
    if (state.stanceBlend !== undefined) update.stanceBlend = state.stanceBlend;
    else delete update.stanceBlend;
    if (state.freeLookYaw !== undefined) update.freeLookYaw = state.freeLookYaw;
    else delete update.freeLookYaw;
    if (state.freeLookPitch !== undefined) update.freeLookPitch = state.freeLookPitch;
    else delete update.freeLookPitch;
    if (state.turnRate !== undefined) update.turnRate = state.turnRate;
    else delete update.turnRate;
    if (state.accelBankX !== undefined) update.accelBankX = state.accelBankX;
    else delete update.accelBankX;
    if (state.accelBankZ !== undefined) update.accelBankZ = state.accelBankZ;
    else delete update.accelBankZ;
    if (state.reloading !== undefined) update.reloading = state.reloading;
    else delete update.reloading;
    if (state.reloadProgress !== undefined) update.reloadProgress = state.reloadProgress;
    else delete update.reloadProgress;
    if (state.firing !== undefined) update.firing = state.firing;
    else delete update.firing;
    if (state.adsBlend !== undefined) update.adsBlend = state.adsBlend;
    else delete update.adsBlend;
    if (state.frameDelta !== undefined) update.frameDelta = state.frameDelta;
    else delete update.frameDelta;
    const isScoped = state.scoped === true || this.cameraScoped;
    if (isScoped) update.scoped = true;
    else delete update.scoped;
    if (state.meleeProgress !== undefined && state.meleeProgress > 0) {
      update.meleeProgress = state.meleeProgress;
    } else {
      delete update.meleeProgress;
    }
    // v5.4.0 optional hand coordination & held-part geometry fields (zero-alloc).
    if (state.handAction !== undefined) update.handAction = state.handAction;
    else delete update.handAction;
    if (state.handActionProgress !== undefined) update.handActionProgress = state.handActionProgress;
    else delete update.handActionProgress;
    if (state.triggerPull !== undefined) update.triggerPull = state.triggerPull;
    else delete update.triggerPull;
    if (state.weaponId !== undefined) update.weaponId = state.weaponId;
    else delete update.weaponId;
    if (state.heldHalfExtents !== undefined) {
      update.heldHalfExtents = state.heldHalfExtents;
    } else if (this.holding && this.hasHeldPartHalfExtents) {
      update.heldHalfExtents = this.heldPartHalfExtents;
    } else {
      delete update.heldHalfExtents;
    }
    if (state.heldYaw !== undefined) update.heldYaw = state.heldYaw;
    else if (this.holding) update.heldYaw = this.heldPartYaw;
    else delete update.heldYaw;
    if (state.heldShape !== undefined) update.heldShape = state.heldShape;
    else if (this.holding && this.heldPartShape !== undefined) update.heldShape = this.heldPartShape;
    else delete update.heldShape;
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
    // Keep legacy held weapon synced with body visibility so prone/close camera never leaves it floating.
    this.bodyHiddenByCamera = !this.body.object.visible;
    if (this.bodyHiddenByCamera || !this.legacyWeaponVisible) {
      this.weaponGroup.visible = false;
    }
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

  private resolveCarryableGeometryKey(visual: CarryableRenderState['visual']): IdleCarryableKey {
    return visual === 'gear-small'
      ? 'gear-small'
      : visual === 'gear-large'
        ? 'gear-large'
        : visual === 'gear-idler'
          ? 'gear-idler'
          : visual === 'gear'
            ? 'gear'
            : visual === 'valve-shutoff'
              ? 'valve-shutoff'
              : visual === 'valve'
                ? 'valve'
                : visual === 'pipe'
                  ? 'pipe'
                  : visual === 'plate' || visual === 'blanking-plate'
                    ? 'plate'
                    : 'crate';
  }

  private resolveCarryableGeometry(key: IdleCarryableKey): THREE.BufferGeometry {
    switch (key) {
      case 'gear-small':
        return this.gearSmallGeometry;
      case 'gear-large':
        return this.gearLargeGeometry;
      case 'gear-idler':
        return this.gearIdlerGeometry;
      case 'gear':
        return this.gearGeometry;
      case 'valve-shutoff':
        return this.valveShutoffGeometry;
      case 'valve':
        return this.valveGeometry;
      case 'pipe':
        return this.pipeGeometry;
      case 'plate':
        return this.plateGeometry;
      case 'crate':
      default:
        return this.crateGeometry;
    }
  }

  private ensureIdleCarryableMesh(
    key: IdleCarryableKey
  ): THREE.InstancedMesh<THREE.BufferGeometry, THREE.MeshStandardMaterial> {
    const existing = this.idleCarryableMeshes.get(key);
    if (existing !== undefined) return existing;
    const mat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.4,
      metalness: 0.55,
      emissive: 0x1f3f39,
      emissiveIntensity: 0.3
    });
    const im = new THREE.InstancedMesh(
      this.resolveCarryableGeometry(key),
      mat,
      MAX_IDLE_CARRYABLES_PER_KIND
    );
    im.name = `carryables-idle-${key}`;
    im.count = 0;
    im.visible = false;
    im.castShadow = false;
    im.receiveShadow = true;
    im.frustumCulled = false;
    im.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.scene?.add(im);
    this.disposables.push(mat, im);
    this.idleCarryableMeshes.set(key, im);
    return im;
  }

  setCarryables(states: ReadonlyArray<CarryableRenderState>): void {
    if (!this.scene) return;
    const seen = this.seenCarryables;
    seen.clear();
    let anyHeld = false;
    let shadowChanged = false;
    const idleMap = this.idleCarryables;
    let idleChanged = false;
    const shadowHalf = KEY_SHADOW_HALF_EXTENT;
    const hasShadowCenter = Number.isFinite(this.keyShadowCenterX) && Number.isFinite(this.keyShadowCenterZ);
    const activeMask = this.lastWorldSectorMask;

    for (const state of states) {
      const { center, halfExtents } = state;
      if (!isFinitePoint(center) || !isFinitePoint(halfExtents)) continue;
      seen.add(state.id);
      const key = this.resolveCarryableGeometryKey(state.visual);
      const overpressured = state.overpressured === true && state.attached;
      const isOverride = state.held || state.blocked || overpressured || state.attached;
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
      const sx = Math.max(0.001, halfExtents.x * 2);
      const sy = Math.max(0.001, halfExtents.y * 2);
      const sz = Math.max(0.001, halfExtents.z * 2);
      const yaw = Number.isFinite(state.yaw) ? state.yaw : 0;
      const spin = Number.isFinite(state.spinAngle) ? state.spinAngle : 0;
      const finalYaw = yaw + spin;

      if (!isOverride) {
        const existingOverride = this.carryableVisuals.get(state.id);
        if (existingOverride !== undefined) {
          existingOverride.active = false;
          if (existingOverride.mesh.visible) {
            existingOverride.mesh.visible = false;
            shadowChanged = true;
          }
        }
        const sector = classifyWorldSector(center.x, center.z);
        const r = Math.hypot(sx, sy, sz) * 0.55;
        const hr = Math.hypot(sx, sz) * 0.52;
        const prev = idleMap.get(state.id);
        if (prev === undefined) {
          idleMap.set(state.id, {
            key,
            x: center.x,
            y: center.y,
            z: center.z,
            sx,
            sy,
            sz,
            yaw: finalYaw,
            color: idleColor,
            sector,
            r,
            hr
          });
          idleChanged = true;
        } else if (
          prev.key !== key ||
          prev.x !== center.x ||
          prev.y !== center.y ||
          prev.z !== center.z ||
          prev.sx !== sx ||
          prev.sy !== sy ||
          prev.sz !== sz ||
          prev.yaw !== finalYaw ||
          prev.color !== idleColor
        ) {
          if (
            Math.abs(center.x - prev.x) > KEY_SHADOW_MOVE_EPS ||
            Math.abs(center.y - prev.y) > KEY_SHADOW_MOVE_EPS ||
            Math.abs(center.z - prev.z) > KEY_SHADOW_MOVE_EPS
          ) {
            shadowChanged = true;
          }
          prev.key = key;
          prev.x = center.x;
          prev.y = center.y;
          prev.z = center.z;
          prev.sx = sx;
          prev.sy = sy;
          prev.sz = sz;
          prev.yaw = finalYaw;
          prev.color = idleColor;
          prev.sector = sector;
          prev.r = r;
          prev.hr = hr;
          idleChanged = true;
        }
        continue;
      }

      if (idleMap.delete(state.id)) {
        idleChanged = true;
      }
      const visual = this.carryableVisual(state.id);
      const geometry = this.resolveCarryableGeometry(key);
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
      visual.mesh.scale.set(sx, sy, sz);
      visual.mesh.rotation.y = finalYaw;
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

      const sector = classifyWorldSector(center.x, center.z);
      const inShadow =
        !hasShadowCenter ||
        (Math.abs(center.x - this.keyShadowCenterX) <= shadowHalf &&
          Math.abs(center.z - this.keyShadowCenterZ) <= shadowHalf);
      const inActiveSector = activeMask < 0 || (activeMask & sector) !== 0;
      visual.active = true;
      visual.sector = sector;
      visual.held = state.held;
      visual.x = center.x;
      visual.z = center.z;
      visual.mesh.castShadow = this.shadowsEnabled && (state.held || (inShadow && inActiveSector));
      visual.mesh.visible = state.held || inActiveSector;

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
        if (state.heldHalfExtents !== undefined && isFinitePoint(state.heldHalfExtents)) {
          this.heldPartHalfExtents.x = state.heldHalfExtents.x;
          this.heldPartHalfExtents.y = state.heldHalfExtents.y;
          this.heldPartHalfExtents.z = state.heldHalfExtents.z;
          this.hasHeldPartHalfExtents = true;
        } else {
          this.hasHeldPartHalfExtents = false;
        }
        this.heldPartYaw =
          state.heldYaw !== undefined && Number.isFinite(state.heldYaw) ? state.heldYaw : 0;
        this.heldPartShape = state.heldShape;
      }
    }
    this.holding = anyHeld;
    if (!anyHeld) {
      this.hasHeldPartHalfExtents = false;
      this.heldPartShape = undefined;
    }
    for (const [id, visual] of this.carryableVisuals) {
      if (!seen.has(id)) {
        visual.active = false;
        if (visual.mesh.visible) {
          visual.mesh.visible = false;
          shadowChanged = true;
        }
      }
    }
    for (const id of idleMap.keys()) {
      if (!seen.has(id)) {
        idleMap.delete(id);
        idleChanged = true;
      }
    }
    if (idleChanged) {
      this.idleCarryablesDirty = true;
      this.flushIdleCarryables(this.camera);
    }
    if (shadowChanged) this.markShadowDirty(false);
  }

  private flushIdleCarryables(camera: THREE.Camera | null): void {
    const counts = this.idleCarryableCounts;
    for (const key of Object.keys(counts) as IdleCarryableKey[]) {
      counts[key] = 0;
    }
    const useCull = camera !== null && this.lastWorldSectorMask >= 0;
    const mask = this.lastWorldSectorMask;
    const camX = camera?.position.x ?? 0;
    const camY = camera?.position.y ?? 0;
    const camZ = camera?.position.z ?? 0;
    const pos = this.scratchPos;
    const quat = this.scratchQuat;
    const scale = this.scratchScale;
    const mat4 = this.scratchMatrix;
    const yAxis = this.scratchYAxis;
    const color = this.scratchColor;

    for (const entry of this.idleCarryables.values()) {
      if (useCull) {
        if ((mask & entry.sector) === 0) continue;
        if (isSphereOccludedByDoorways(camX, camY, camZ, entry.x, entry.y, entry.z, entry.r, entry.hr)) {
          continue;
        }
      }
      const im = this.ensureIdleCarryableMesh(entry.key);
      const idx = counts[entry.key];
      if (idx >= MAX_IDLE_CARRYABLES_PER_KIND) continue;
      pos.set(entry.x, entry.y, entry.z);
      quat.setFromAxisAngle(yAxis, entry.yaw);
      scale.set(entry.sx, entry.sy, entry.sz);
      mat4.compose(pos, quat, scale);
      im.setMatrixAt(idx, mat4);
      im.setColorAt(idx, color.setHex(entry.color));
      counts[entry.key] = idx + 1;
    }

    for (const [key, im] of this.idleCarryableMeshes) {
      const count = counts[key];
      im.count = count;
      im.visible = count > 0;
      if (count > 0) {
        im.instanceMatrix.clearUpdateRanges();
        im.instanceMatrix.addUpdateRange(0, count * 16);
        im.instanceMatrix.needsUpdate = true;
        if (im.instanceColor !== null) {
          im.instanceColor.clearUpdateRanges();
          im.instanceColor.addUpdateRange(0, count * 3);
          im.instanceColor.needsUpdate = true;
        }
      }
    }
    this.idleCarryablesDirty = false;
  }

  setReduceMotion(enabled: boolean): void {
    this.reduceMotion = enabled;
  }

  setSnapMarkers(states: ReadonlyArray<SnapMarkerState>): void {
    if (!this.scene) return;
    const seen = this.seenMarkers;
    seen.clear();
    const pulse = this.reduceMotion ? 1 : 1 + 0.05 * Math.sin(performance.now() * 0.008);
    const availMap = this.availableMarkers;
    let availChanged = false;

    for (const state of states) {
      if (!isFinitePoint(state.center) || !isFinitePoint(state.halfExtents)) continue;
      seen.add(state.socketId);
      if (state.state === 'occupied') {
        const existing = this.markerVisuals.get(state.socketId);
        if (existing !== undefined) existing.mesh.visible = false;
        if (availMap.delete(state.socketId)) availChanged = true;
        continue;
      }

      if (state.state === 'available') {
        const existing = this.markerVisuals.get(state.socketId);
        if (existing !== undefined) existing.mesh.visible = false;
        const key: AvailableMarkerKey =
          state.shape === 'gear' ? 'gear' : state.shape === 'pipe' ? 'pipe' : 'box';
        const sx = Math.max(0.001, state.halfExtents.x * 2);
        const sy = Math.max(0.001, state.halfExtents.y * 2);
        const sz = Math.max(0.001, state.halfExtents.z * 2);
        const sector = classifyWorldSector(state.center.x, state.center.z);
        const r = Math.hypot(sx, sy, sz) * 0.55;
        const hr = Math.hypot(sx, sz) * 0.52;
        const prev = availMap.get(state.socketId);
        if (prev === undefined) {
          availMap.set(state.socketId, {
            key,
            x: state.center.x,
            y: state.center.y,
            z: state.center.z,
            sx,
            sy,
            sz,
            sector,
            r,
            hr
          });
          availChanged = true;
        } else if (
          prev.key !== key ||
          prev.x !== state.center.x ||
          prev.y !== state.center.y ||
          prev.z !== state.center.z ||
          prev.sx !== sx ||
          prev.sy !== sy ||
          prev.sz !== sz
        ) {
          prev.key = key;
          prev.x = state.center.x;
          prev.y = state.center.y;
          prev.z = state.center.z;
          prev.sx = sx;
          prev.sy = sy;
          prev.sz = sz;
          prev.sector = sector;
          prev.r = r;
          prev.hr = hr;
          availChanged = true;
        }
        continue;
      }

      // `state === 'preview'`: keep full high-poly GLB silhouette for clear placement feedback.
      if (availMap.delete(state.socketId)) availChanged = true;
      const visual = this.markerVisual(state.socketId);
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
      visual.mesh.scale.set(
        Math.max(0.001, state.halfExtents.x * 2 * pulse),
        Math.max(0.001, state.halfExtents.y * 2 * pulse),
        Math.max(0.001, state.halfExtents.z * 2 * pulse)
      );
      visual.material.color.setHex(0xe8b23a);
      visual.material.opacity = 0.55;
      visual.mesh.visible = true;
    }

    for (const [id, visual] of this.markerVisuals) {
      if (!seen.has(id)) visual.mesh.visible = false;
    }
    for (const id of availMap.keys()) {
      if (!seen.has(id)) {
        availMap.delete(id);
        availChanged = true;
      }
    }
    if (availChanged) {
      this.availableMarkersDirty = true;
      this.flushAvailableMarkers(this.camera);
    }
  }

  private flushAvailableMarkers(camera: THREE.Camera | null): void {
    const counts = this.availableMarkerCounts;
    counts.gear = 0;
    counts.pipe = 0;
    counts.box = 0;
    const useCull = camera !== null && this.lastWorldSectorMask >= 0;
    const mask = this.lastWorldSectorMask;
    const camX = camera?.position.x ?? 0;
    const camY = camera?.position.y ?? 0;
    const camZ = camera?.position.z ?? 0;
    const pos = this.scratchPos;
    const quat = this.scratchQuat;
    const scale = this.scratchScale;
    const mat4 = this.scratchMatrix;
    quat.identity();

    for (const entry of this.availableMarkers.values()) {
      if (useCull) {
        if ((mask & entry.sector) === 0) continue;
        if (isSphereOccludedByDoorways(camX, camY, camZ, entry.x, entry.y, entry.z, entry.r, entry.hr)) {
          continue;
        }
      }
      const im = this.availableMarkerMeshes[entry.key];
      const idx = counts[entry.key];
      if (idx >= MAX_AVAILABLE_MARKERS_PER_KIND) continue;
      pos.set(entry.x, entry.y, entry.z);
      scale.set(entry.sx, entry.sy, entry.sz);
      mat4.compose(pos, quat, scale);
      im.setMatrixAt(idx, mat4);
      counts[entry.key] = idx + 1;
    }

    for (const key of ['gear', 'pipe', 'box'] as const) {
      const im = this.availableMarkerMeshes[key];
      const count = counts[key];
      im.count = count;
      im.visible = count > 0;
      if (count > 0) {
        im.instanceMatrix.clearUpdateRanges();
        im.instanceMatrix.addUpdateRange(0, count * 16);
        im.instanceMatrix.needsUpdate = true;
      }
    }
    this.availableMarkersDirty = false;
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
    const texSize = 16;
    const texData = new Uint8Array(texSize * texSize * 4);
    const half = (texSize - 1) / 2;
    for (let y = 0; y < texSize; y += 1) {
      for (let x = 0; x < texSize; x += 1) {
        const dist = Math.hypot((x - half) / half, (y - half) / half);
        const alpha = dist >= 1 ? 0 : Math.pow(1 - dist, 2);
        const o = (y * texSize + x) * 4;
        texData[o] = 255;
        texData[o + 1] = 255;
        texData[o + 2] = 255;
        texData[o + 3] = Math.round(alpha * 255);
      }
    }
    const dustMap = new THREE.DataTexture(texData, texSize, texSize, THREE.RGBAFormat);
    dustMap.magFilter = THREE.LinearFilter;
    dustMap.minFilter = THREE.LinearFilter;
    dustMap.needsUpdate = true;
    const mat = new THREE.PointsMaterial({
      color: 0xd8cdb8,
      map: dustMap,
      size: 0.065,
      transparent: true,
      alphaTest: 0.01,
      opacity: 0.28,
      depthWrite: false
    });
    const points = new THREE.Points(geom, mat);
    scene.add(points);
    this.disposables.push(geom, dustMap, mat);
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
    if (written > 0) {
      attribute.clearUpdateRanges();
      attribute.addUpdateRange(0, written * 3);
      attribute.needsUpdate = true;
    }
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
    const visual: CarryableVisual = {
      mesh,
      material,
      active: false,
      sector: WORLD_SECTOR_HUB,
      held: false,
      x: 0,
      z: 0
    };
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
    if (Number.isFinite(pixelRatio)) {
      this.lastRequestedPixelRatio = Math.max(0.5, pixelRatio);
    }
    if (this.qualityMode === 'low') {
      this.pixelRatio = 1;
    } else if (this.qualityMode === 'high') {
      this.pixelRatio = Math.min(Math.max(this.lastRequestedPixelRatio, 1), Math.max(this.options.maxPixelRatio, 1.5));
    } else if (this.degraded) {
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

  /** Configure rendering quality mode (`'auto'` adaptive DPR, `'low'` DPR 1 + no shadows, `'high'` full DPR + shadows). */
  setGraphicsQuality(quality: GraphicsQualityMode): void {
    this.qualityMode = quality;
    this.fastFrameStreak = 0;
    if (quality === 'low') {
      this.degraded = false;
      this.dprSteppedDown = false;
      this.pixelRatio = 1;
      this.shadowsEnabled = false;
    } else if (quality === 'high') {
      this.degraded = false;
      this.dprSteppedDown = false;
      this.pixelRatio = Math.min(
        Math.max(this.lastRequestedPixelRatio, 1),
        Math.max(this.options.maxPixelRatio, 1.5)
      );
      this.shadowsEnabled = true;
    } else {
      this.degraded = false;
      this.dprSteppedDown = false;
      this.pixelRatio = Math.min(this.lastRequestedPixelRatio, this.options.maxPixelRatio);
      this.shadowsEnabled = true;
    }
    if (this.renderer) {
      this.renderer.shadowMap.enabled = this.shadowsEnabled;
      this.renderer.shadowMap.needsUpdate = this.shadowsEnabled;
    }
    if (this.keyLight) {
      this.keyLight.castShadow = this.shadowsEnabled;
    }
    if (this.shadowsEnabled) {
      this.markShadowDirty(true);
    }
    this.applyViewport();
  }

  render(_alpha: number): void {
    const renderer = this.renderer;
    const scene = this.scene;
    const camera = this.camera;
    if (!renderer || !scene || !camera) return;

    const now = performance.now();
    let frameDtMs = 0;
    let frameMs = 0;
    if (this.lastRenderAt > 0) {
      frameMs = now - this.lastRenderAt;
      if (Number.isFinite(frameMs) && frameMs > 0) {
        frameDtMs = Math.min(frameMs, 250);
      }
    }
    this.lastRenderAt = now;
    this.renderedFrames += 1;

    // Discard the first DPR_WARMUP_FRAMES and clamp outlier spikes so concurrent GLB
    // loads/shader compiles during cold boot cannot permanently lock DPR to 1.0.
    if (this.renderedFrames > DPR_WARMUP_FRAMES && frameMs > 0 && frameMs < 250) {
      const sampleMs = Math.min(frameMs, DPR_MAX_SAMPLE_MS);
      this.frameEmaMs = this.frameEmaMs * 0.95 + sampleMs * 0.05;
      if (this.qualityMode === 'auto' && (this.degraded || this.dprSteppedDown)) {
        if (sampleMs < DPR_RECOVERY_THRESHOLD_MS) {
          this.fastFrameStreak += 1;
          if (this.fastFrameStreak >= DPR_RECOVERY_FRAMES) {
            this.fastFrameStreak = 0;
            const targetCap = Math.min(this.lastRequestedPixelRatio, this.options.maxPixelRatio);
            if (this.degraded) {
              this.degraded = false;
              this.pixelRatio = Math.min(1.25, targetCap);
            } else {
              this.dprSteppedDown = false;
              this.pixelRatio = targetCap;
            }
            this.applyViewport();
          }
        } else {
          this.fastFrameStreak = 0;
        }
      }
    }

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

    // Two-stage adaptive DPR in 'auto' mode after warmup settles.
    if (this.qualityMode === 'auto') {
      if (
        !this.dprSteppedDown &&
        !this.degraded &&
        this.renderedFrames > DPR_WARMUP_FRAMES + 45 &&
        this.frameEmaMs > 19.5 &&
        this.pixelRatio > 1.25
      ) {
        this.dprSteppedDown = true;
        this.fastFrameStreak = 0;
        this.pixelRatio = 1.25;
        this.applyViewport();
      }
      if (!this.degraded && this.renderedFrames > DPR_WARMUP_FRAMES + 90 && this.frameEmaMs > 24) {
        this.degraded = true;
        this.dprSteppedDown = true;
        this.fastFrameStreak = 0;
        this.pixelRatio = 1;
        this.applyViewport();
        console.info(`[render] sustained ${this.frameEmaMs.toFixed(1)} ms frames — pixel ratio 1, shadow map 1024`);
      }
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

    if (this.shadowsEnabled && this.keyLight !== null && this.keyShadowDirty) {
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

    this.updateWorldSectorVisibility(camera);
    this.updateDynamicVisibility(camera);
    this.destructibleFx.updateVisibility(camera);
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
    const ads = clamp01Finite(state.adsBlend);
    const gripSpec = weaponGripSpecOf(state.weaponId);
    this.weaponGroup.position.y += (gripSpec !== null ? gripSpec.adsHeightOffset : 0.05) * ads;
    this.weaponGroup.visible = this.legacyWeaponVisible && !this.bodyHiddenByCamera && !this.cameraScoped;
    // The body's two-handed grip, read off the same mount the mesh draws: shipped weapon IDs
    // use measured per-weapon grip geometry (buttstock seated in right shoulder pocket, left
    // hand forward on the handguard/pump, compact cup-grip on pistol). Unknown IDs fall back
    // to the legacy offsets so existing harness/unit assertions stay invariant.
    this.weaponAimDir.x = this.aimScratch.x;
    this.weaponAimDir.y = this.aimScratch.y;
    this.weaponAimDir.z = this.aimScratch.z;
    if (gripSpec !== null) {
      const rearBack = WEAPON_MUZZLE_LEAD - gripSpec.rearForward;
      const frontSpan = gripSpec.frontForward - gripSpec.rearForward;
      let rx = -this.aimScratch.z;
      let rz = this.aimScratch.x;
      const rlen = Math.hypot(rx, rz);
      if (rlen > 1e-4) {
        rx /= rlen;
        rz /= rlen;
      } else {
        rx = 1;
        rz = 0;
      }
      const rearYOffset = gripSpec.heightOffset + gripSpec.adsHeightOffset * ads;
      this.weaponGripRear.x = muzzle.x - this.aimScratch.x * rearBack;
      this.weaponGripRear.y = muzzle.y - this.aimScratch.y * rearBack + rearYOffset;
      this.weaponGripRear.z = muzzle.z - this.aimScratch.z * rearBack;
      this.weaponGripFront.x =
        this.weaponGripRear.x + this.aimScratch.x * frontSpan + rx * gripSpec.frontSideOffset;
      this.weaponGripFront.y =
        this.weaponGripRear.y + this.aimScratch.y * frontSpan + gripSpec.frontYOffset;
      this.weaponGripFront.z =
        this.weaponGripRear.z + this.aimScratch.z * frontSpan + rz * gripSpec.frontSideOffset;
      this.weaponGripPair.bladeYaw = gripSpec.bladeYawRad;
      this.weaponGripPair.isPistol = gripSpec.isPistol;
    } else {
      this.weaponGripRear.x = muzzle.x - this.aimScratch.x * WEAPON_REAR_GRIP_OFFSET;
      this.weaponGripRear.y = muzzle.y - this.aimScratch.y * WEAPON_REAR_GRIP_OFFSET;
      this.weaponGripRear.z = muzzle.z - this.aimScratch.z * WEAPON_REAR_GRIP_OFFSET;
      this.weaponGripFront.x = muzzle.x - this.aimScratch.x * WEAPON_FRONT_GRIP_OFFSET;
      this.weaponGripFront.y = muzzle.y - this.aimScratch.y * WEAPON_FRONT_GRIP_OFFSET;
      this.weaponGripFront.z = muzzle.z - this.aimScratch.z * WEAPON_FRONT_GRIP_OFFSET;
      delete this.weaponGripPair.bladeYaw;
      delete this.weaponGripPair.isPistol;
    }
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
    if (drawn > 0) {
      attribute.clearUpdateRanges();
      attribute.addUpdateRange(0, drawn * 6);
      attribute.needsUpdate = true;
    }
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
    if (marks > 0) {
      this.impactMesh.instanceMatrix.clearUpdateRanges();
      this.impactMesh.instanceMatrix.addUpdateRange(0, marks * 16);
      this.impactMesh.instanceMatrix.needsUpdate = true;
    }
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

  /**
   * Three.js r186 WebGL context-loss recovery (`webglcontextrestored`):
   * re-uploads all CPU-backed textures, full `InstancedMesh` buffers (clearing any
   * stale partial update ranges), and forces shadow map regeneration.
   */
  restoreContextResources(): void {
    const scene = this.scene;
    const renderer = this.renderer;
    if (this.disposed || !scene) return;
    const seenTextures = new Set<THREE.Texture>();
    const markTex = (tex: unknown): void => {
      if (tex instanceof THREE.Texture && !seenTextures.has(tex)) {
        seenTextures.add(tex);
        tex.needsUpdate = true;
      }
    };
    const markMat = (mat: THREE.Material): void => {
      const m = mat as THREE.MeshStandardMaterial & Record<string, unknown>;
      for (const key of ['map', 'normalMap', 'roughnessMap', 'metalnessMap', 'emissiveMap', 'bumpMap', 'aoMap', 'alphaMap', 'envMap']) {
        markTex(m[key]);
      }
    };
    markTex(this.environment);
    scene.traverse((obj) => {
      if (obj instanceof THREE.InstancedMesh) {
        obj.instanceMatrix.clearUpdateRanges();
        obj.instanceMatrix.needsUpdate = true;
        if (obj.instanceColor) {
          obj.instanceColor.clearUpdateRanges();
          obj.instanceColor.needsUpdate = true;
        }
      }
      if (obj instanceof THREE.Mesh || obj instanceof THREE.Points || obj instanceof THREE.Line) {
        const mat = obj.material;
        if (Array.isArray(mat)) {
          for (const item of mat) markMat(item);
        } else if (mat) {
          markMat(mat);
        }
      }
    });
    if (renderer) renderer.shadowMap.needsUpdate = true;
    this.keyShadowDirty = true;
    this.keyShadowForceImmediate = true;
  }

  /** Merge doors opened externally (e.g. v4 mission controller) into sector visibility masking. */
  setWorldOpenDoors(doorIds: ReadonlyArray<string>): void {
    let nextV4 = 0;
    for (let i = 0; i < doorIds.length; i += 1) {
      const id = doorIds[i]!;
      if (id === 'door/branch-a') nextV4 |= WORLD_SECTOR_GALLERY;
      else if (id === 'door/branch-b') nextV4 |= WORLD_SECTOR_WORKS;
      else if (id === 'door/branch-c') nextV4 |= WORLD_SECTOR_CRUCIBLE;
    }
    if (nextV4 === this.v4OpenDoorsMask) return;
    this.v4OpenDoorsMask = nextV4;
    this.worldOpenDoorsMask = this.v3OpenDoorsMask | this.v4OpenDoorsMask;
    this.lastWorldSectorMask = -1;
    if (this.camera !== null) this.updateWorldSectorVisibility(this.camera);
  }

  /** Toggle legacy 4-box held weapon visibility (hidden while v4 GLB weapon sits in `hand_r`). */
  setLegacyWeaponVisible(visible: boolean): void {
    this.legacyWeaponVisible = visible;
    if (!visible) this.weaponGroup.visible = false;
  }

  /** Attach a dynamic scene group (e.g. v4 world pickups, doors, threats) to the active scene. */
  attachSceneGroup(group: THREE.Object3D): boolean {
    if (this.disposed || this.scene === null) return false;
    this.scene.add(group);
    return true;
  }

  /** Return the active GLTF player body when it exposes bone gear sockets (lazy-chunk-safe). */
  getGearMountTarget(): {
    setBackpackObject(obj: THREE.Object3D | null): boolean;
    setHolsteredWeapon(slot: 'primary1' | 'primary2' | 'sidearm', obj: THREE.Object3D | null): boolean;
    setActiveWeaponObject(obj: THREE.Object3D | null): boolean;
  } | null {
    const candidate = this.body as Partial<{
      setBackpackObject(obj: THREE.Object3D | null): boolean;
      setHolsteredWeapon(slot: 'primary1' | 'primary2' | 'sidearm', obj: THREE.Object3D | null): boolean;
      setActiveWeaponObject(obj: THREE.Object3D | null): boolean;
    }>;
    if (
      typeof candidate.setBackpackObject === 'function' &&
      typeof candidate.setHolsteredWeapon === 'function' &&
      typeof candidate.setActiveWeaponObject === 'function'
    ) {
      return candidate as {
        setBackpackObject(obj: THREE.Object3D | null): boolean;
        setHolsteredWeapon(slot: 'primary1' | 'primary2' | 'sidearm', obj: THREE.Object3D | null): boolean;
        setActiveWeaponObject(obj: THREE.Object3D | null): boolean;
      };
    }
    return null;
  }

  /** v5.3.0: Update intact destructible prop batches. */
  setDestructibles(states: ReadonlyArray<DestructibleRenderState>): void {
    this.destructibleFx.setDestructibles(states);
  }

  /** v5.3.0: Update blast/shatter VFX (fireball, smoke, sparks, shockwaves, scorch, flash light). */
  setExplosions(states: ReadonlyArray<ExplosionRenderState>): void {
    this.destructibleFx.setExplosions(states);
  }

  /** v5.3.0: Update tumbling debris shard pools. */
  setDebris(states: ReadonlyArray<DebrisRenderState>): void {
    this.destructibleFx.setDebris(states);
  }

  dispose(): void {
    this.disposed = true;
    this.destructibleFx.dispose();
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
    this.idleCarryables.clear();
    this.idleCarryableMeshes.clear();
    this.availableMarkers.clear();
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
    this.sectorInstanced = [];
    this.sectorStaticMeshes = [];
    this.lastWorldSectorMask = -1;
    this.lastDynamicSectorMask = -1;
    this.lastDynamicCamX = Number.NaN;
    this.lastDynamicCamY = Number.NaN;
    this.lastDynamicCamZ = Number.NaN;
    this.idleCarryablesDirty = false;
    this.availableMarkersDirty = false;
    this.v3OpenDoorsMask = 0;
    this.v4OpenDoorsMask = 0;
    this.worldOpenDoorsMask = 0;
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
    this.dprSteppedDown = false;
    this.degraded = false;
    this.qualityMode = 'auto';
    this.shadowsEnabled = true;
    this.fastFrameStreak = 0;
    this.shaderPrewarmed = false;
    this.shaderPrewarmDirty = false;
    this.shaderPrewarmInFlight = null;
    this.renderedFrames = 0;
    this.lastRenderAt = 0;
    this.frameEmaMs = 16.7;
    this.lastMarkerAt = 0;
  }

  private addPendingWorldEntry(
    modelId: WorldModelId,
    castShadow: boolean,
    color: number,
    glow: WorldModelEmissiveState,
    px: number,
    py: number,
    pz: number,
    rotationY: number,
    sx: number,
    sy: number,
    sz: number
  ): void {
    const sector = classifyWorldSector(px, pz);
    const key = `${sector}:${modelId}:${castShadow ? 1 : 0}:${glow.emissive}:${glow.emissiveIntensity}`;
    let batch = this.pendingWorldModelBatches.get(key);
    if (batch === undefined) {
      batch = { modelId, sector, castShadow, glow, entries: [] };
      this.pendingWorldModelBatches.set(key, batch);
    }
    batch.entries.push({
      position: new THREE.Vector3(px, py, pz),
      rotationY,
      scale: new THREE.Vector3(sx, sy, sz),
      color
    });
  }

  private placeWorldModel(mesh: LabWorldMesh, modelId: WorldModelId): void {
    const spec = WORLD_MODEL_SPECS[modelId];
    const glow = resolveWorldModelEmissive(modelId, mesh.color);
    const castShadow = !NO_SHADOW_WORLD_MODELS.has(modelId);
    if (spec.tiled !== undefined) {
      for (const transform of computeTiledBayTransforms(mesh.min, mesh.max, spec.tiled)) {
        this.addPendingWorldEntry(
          modelId,
          castShadow,
          mesh.color,
          glow,
          transform.position.x,
          transform.position.y,
          transform.position.z,
          transform.rotationY,
          transform.scale.x,
          transform.scale.y,
          transform.scale.z
        );
      }
      return;
    }
    const sizeX = Math.max(0.001, mesh.max.x - mesh.min.x);
    const sizeY = Math.max(0.001, mesh.max.y - mesh.min.y);
    const rawSizeZ = Math.max(0.001, mesh.max.z - mesh.min.z);
    // Keep sealed v3 `door-slab` visually thinner than v4's `security_door_leaf` (±0.07 m Z,
    // recessed panels ~±0.05 m) so hub boundary doors render as clean yellow-striped blast
    // doors without red z-fighting while preserving slot/beacon/collider semantics.
    const sizeZ = modelId === 'door-slab' ? Math.min(rawSizeZ, 0.02) : rawSizeZ;
    this.addPendingWorldEntry(
      modelId,
      castShadow,
      mesh.color,
      glow,
      mesh.min.x + sizeX / 2,
      mesh.min.y + sizeY / 2,
      mesh.min.z + rawSizeZ / 2,
      0,
      sizeX,
      sizeY,
      sizeZ
    );
  }

  private flushWorldModelBatches(batches: Map<string, PendingWorldModelBatch>): void {
    const fallbackByModel = new Map<WorldModelId, THREE.BufferGeometry>();
    const quat = this.scratchQuat;
    const yAxis = this.scratchYAxis;
    const matrix = this.scratchMatrix;
    const tmpColor = this.scratchColor;
    for (const { modelId, sector, castShadow, glow, entries } of batches.values()) {
      const spec = WORLD_MODEL_SPECS[modelId];
      const slot = this.worldModelSlots[modelId];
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

      if (entries.length === 1) {
        const entry = entries[0]!;
        const material = new THREE.MeshStandardMaterial({
          color: entry.color,
          roughness: spec.roughness,
          metalness: spec.metalness,
          emissive: glow.emissive,
          emissiveIntensity: glow.emissiveIntensity
        });
        this.worldDisposables.push(material);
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
        if (!castShadow) {
          this.sectorStaticMeshes.push({ mesh: propMesh, sector });
        }
        continue;
      }

      const firstColor = entries[0]!.color;
      let multiColor = false;
      for (let i = 1; i < entries.length; i += 1) {
        if (entries[i]!.color !== firstColor) {
          multiColor = true;
          break;
        }
      }
      const material = new THREE.MeshStandardMaterial({
        color: multiColor ? 0xffffff : firstColor,
        roughness: spec.roughness,
        metalness: spec.metalness,
        emissive: glow.emissive,
        emissiveIntensity: glow.emissiveIntensity
      });
      this.worldDisposables.push(material);

      const instanced = new THREE.InstancedMesh(geometry, material, entries.length);
      for (let i = 0; i < entries.length; i += 1) {
        const entry = entries[i]!;
        quat.setFromAxisAngle(yAxis, entry.rotationY);
        matrix.compose(entry.position, quat, entry.scale);
        instanced.setMatrixAt(i, matrix);
        if (multiColor) {
          instanced.setColorAt(i, tmpColor.setHex(entry.color));
        }
      }
      instanced.instanceMatrix.needsUpdate = true;
      if (instanced.instanceColor !== null) instanced.instanceColor.needsUpdate = true;
      instanced.computeBoundingSphere();
      instanced.castShadow = castShadow;
      instanced.receiveShadow = true;
      instanced.matrixAutoUpdate = false;
      instanced.updateMatrix();
      this.worldDisposables.push(instanced);
      this.labGroup.add(instanced);
      slot.meshes.push(instanced);
      if (!castShadow) {
        this.sectorStaticMeshes.push({ mesh: instanced, sector });
      }
    }
  }

  /** Asynchronously compile active scene shaders off the critical draw path (safe no-op on non-WebGL2/jsdom). */
  prewarmShadersAsync(): Promise<void> {
    const renderer = this.renderer;
    const scene = this.scene;
    const camera = this.camera;
    if (this.disposed || !renderer || !scene || !camera) return Promise.resolve();
    const compileAsync = (renderer as Partial<{ compileAsync(s: THREE.Scene, c: THREE.Camera): Promise<unknown> }>).compileAsync;
    if (typeof compileAsync !== 'function') return Promise.resolve();
    if (this.shaderPrewarmInFlight !== null) {
      this.shaderPrewarmDirty = true;
      return this.shaderPrewarmInFlight;
    }
    this.shaderPrewarmed = true;
    this.shaderPrewarmDirty = false;
    const settle = (): void => {
      if (this.shaderPrewarmInFlight === pending) this.shaderPrewarmInFlight = null;
      if (this.shaderPrewarmDirty && !this.disposed) {
        this.shaderPrewarmDirty = false;
        void this.prewarmShadersAsync();
      }
    };
    const pending = compileAsync.call(renderer, scene, camera).then(settle, settle);
    this.shaderPrewarmInFlight = pending;
    return pending;
  }

  private prewarmShaders(): void {
    if (this.disposed || !this.renderer || !this.scene || !this.camera) return;
    if (this.shaderPrewarmInFlight !== null) {
      this.shaderPrewarmDirty = true;
      return;
    }
    if (!this.shaderPrewarmed) {
      void this.prewarmShadersAsync();
    }
  }

  private markShadowDirty(immediate: boolean): void {
    this.keyShadowDirty = true;
    if (immediate) {
      this.keyShadowForceImmediate = true;
    }
  }

  private updateKeyLightShadow(x: number, z: number, _yaw = 0, stanceMask = 0): void {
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

      // Snap the cell center in light-view space to exact texel increments to prevent shimmer.
      const texelSize = (KEY_SHADOW_HALF_EXTENT * 2) / KEY_SHADOW_MAP_SIZE;
      const forward = this.shadowLightForward.set(-KEY_LIGHT_OFFSET.x, -KEY_LIGHT_OFFSET.y, -KEY_LIGHT_OFFSET.z).normalize();
      const right = this.shadowLightRight.crossVectors(forward, this.scratchYAxis).normalize();
      const lightUp = this.shadowLightUp.crossVectors(right, forward).normalize();
      const rawU = snapX * right.x + snapZ * right.z;
      const rawV = snapX * lightUp.x + snapZ * lightUp.z;
      const du = Math.round(rawU / texelSize) * texelSize - rawU;
      const dv = Math.round(rawV / texelSize) * texelSize - rawV;
      const targetX = snapX + right.x * du + lightUp.x * dv;
      const targetY = right.y * du + lightUp.y * dv;
      const targetZ = snapZ + right.z * du + lightUp.z * dv;

      key.target.position.set(targetX, targetY, targetZ);
      key.position.set(
        targetX + KEY_LIGHT_OFFSET.x,
        targetY + KEY_LIGHT_OFFSET.y,
        targetZ + KEY_LIGHT_OFFSET.z
      );
      key.target.updateMatrixWorld();
      this.keyShadowPlayerX = x;
      this.keyShadowPlayerZ = z;
      this.keyShadowPlayerStance = stanceMask;
      this.markShadowDirty(true);
      return;
    }

    const playerChanged =
      !Number.isFinite(this.keyShadowPlayerX) ||
      !Number.isFinite(this.keyShadowPlayerZ) ||
      Math.abs(x - this.keyShadowPlayerX) > KEY_SHADOW_MOVE_EPS ||
      Math.abs(z - this.keyShadowPlayerZ) > KEY_SHADOW_MOVE_EPS ||
      stanceMask !== this.keyShadowPlayerStance;
    if (playerChanged) {
      this.keyShadowPlayerX = x;
      this.keyShadowPlayerZ = z;
      this.keyShadowPlayerStance = stanceMask;
      this.markShadowDirty(false);
    }
  }

  private getTargetAnisotropy(): number {
    const caps = this.renderer?.capabilities as Partial<{ getMaxAnisotropy(): number }> | undefined;
    const maxAniso = typeof caps?.getMaxAnisotropy === 'function' ? caps.getMaxAnisotropy() : 1;
    return Math.max(1, Math.min(4, maxAniso));
  }

  private ensureSurfaceTextures(): { floor: SurfaceTextureSet; wall: SurfaceTextureSet } {
    if (this.surfaceTextures === null) {
      const aniso = this.getTargetAnisotropy();
      const floor = createSurfaceTextureSet('floor');
      const wall = createSurfaceTextureSet('wall');
      for (const tex of [floor.map, floor.roughnessMap, floor.bumpMap, wall.map, wall.roughnessMap, wall.bumpMap]) {
        tex.anisotropy = aniso;
      }
      this.surfaceTextures = { floor, wall };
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
    key.castShadow = this.shadowsEnabled;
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
    key.shadow.radius = 2;
    key.shadow.needsUpdate = this.shadowsEnabled;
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
    scene.environmentIntensity = 0.65;
    room.dispose();
    pmrem.dispose();
  }

  private computeVisibleWorldSectorMask(camera: THREE.Camera): number {
    let mask = classifyWorldSector(camera.position.x, camera.position.z);
    if (Number.isFinite(this.keyShadowPlayerX) && Number.isFinite(this.keyShadowPlayerZ)) {
      mask |= classifyWorldSector(this.keyShadowPlayerX, this.keyShadowPlayerZ);
    }
    const open = this.worldOpenDoorsMask;
    if ((open & WORLD_SECTOR_GALLERY) !== 0) {
      if ((mask & WORLD_SECTOR_HUB) !== 0) mask |= WORLD_SECTOR_GALLERY;
      if ((mask & WORLD_SECTOR_GALLERY) !== 0) mask |= WORLD_SECTOR_HUB;
    }
    if ((open & WORLD_SECTOR_WORKS) !== 0) {
      if ((mask & WORLD_SECTOR_HUB) !== 0) mask |= WORLD_SECTOR_WORKS;
      if ((mask & WORLD_SECTOR_WORKS) !== 0) mask |= WORLD_SECTOR_HUB;
    }
    if ((open & WORLD_SECTOR_CRUCIBLE) !== 0) {
      if ((mask & WORLD_SECTOR_HUB) !== 0) mask |= WORLD_SECTOR_CRUCIBLE;
      if ((mask & WORLD_SECTOR_CRUCIBLE) !== 0) mask |= WORLD_SECTOR_HUB;
    }
    return mask;
  }

  private updateWorldSectorVisibility(camera: THREE.Camera): void {
    const records = this.sectorInstanced;
    const statics = this.sectorStaticMeshes;
    if (records.length === 0 && statics.length === 0) return;
    const mask = this.computeVisibleWorldSectorMask(camera);
    if (mask === this.lastWorldSectorMask) return;
    this.lastWorldSectorMask = mask;
    for (let s = 0; s < statics.length; s += 1) {
      const entry = statics[s]!;
      entry.mesh.visible = (mask & entry.sector) !== 0;
    }
    // Keep override carryables (`held`/`attached`/`blocked`/`overpressured`) synced on sector transitions.
    if (this.carryableVisuals.size > 0) {
      const hasShadowCenter =
        Number.isFinite(this.keyShadowCenterX) && Number.isFinite(this.keyShadowCenterZ);
      const shadowHalf = KEY_SHADOW_HALF_EXTENT;
      for (const visual of this.carryableVisuals.values()) {
        if (!visual.active) continue;
        const inActiveSector = (mask & visual.sector) !== 0;
        const inShadow =
          !hasShadowCenter ||
          (Math.abs(visual.x - this.keyShadowCenterX) <= shadowHalf &&
            Math.abs(visual.z - this.keyShadowCenterZ) <= shadowHalf);
        visual.mesh.visible = visual.held || inActiveSector;
        visual.mesh.castShadow = this.shadowsEnabled && (visual.held || (inShadow && inActiveSector));
      }
    }
    for (let r = 0; r < records.length; r += 1) {
      const rec = records[r]!;
      const arr = rec.mesh.instanceMatrix.array as Float32Array;
      const src = rec.matrices;
      let written = 0;
      for (let i = 0; i < rec.total; i += 1) {
        if ((mask & rec.sectors[i]!) === 0) continue;
        const srcOff = i * 16;
        const dstOff = written * 16;
        for (let k = 0; k < 16; k += 1) {
          arr[dstOff + k] = src[srcOff + k]!;
        }
        written += 1;
      }
      rec.mesh.count = written;
      rec.mesh.visible = written > 0;
      if (written > 0) {
        rec.mesh.instanceMatrix.clearUpdateRanges();
        rec.mesh.instanceMatrix.addUpdateRange(0, written * 16);
        rec.mesh.instanceMatrix.needsUpdate = true;
      }
    }
  }

  private updateDynamicVisibility(camera: THREE.Camera): void {
    if (this.idleCarryables.size === 0 && this.availableMarkers.size === 0) return;
    const mask = this.lastWorldSectorMask;
    const cx = camera.position.x;
    const cy = camera.position.y;
    const cz = camera.position.z;
    const moved =
      !Number.isFinite(this.lastDynamicCamX) ||
      Math.abs(cx - this.lastDynamicCamX) > 0.35 ||
      Math.abs(cy - this.lastDynamicCamY) > 0.35 ||
      Math.abs(cz - this.lastDynamicCamZ) > 0.35;
    const maskChanged = mask !== this.lastDynamicSectorMask;
    if (!moved && !maskChanged && !this.idleCarryablesDirty && !this.availableMarkersDirty) {
      return;
    }
    this.lastDynamicCamX = cx;
    this.lastDynamicCamY = cy;
    this.lastDynamicCamZ = cz;
    this.lastDynamicSectorMask = mask;
    if (this.idleCarryables.size > 0) {
      this.flushIdleCarryables(camera);
    }
    if (this.availableMarkers.size > 0) {
      this.flushAvailableMarkers(camera);
    }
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
    const sectors = new Uint8Array(placements.length);
    const matrices = new Float32Array(placements.length * 16);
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
      sectors[i] = classifyWorldSector(spec.x, spec.z);
      matrices.set(this.scratchMatrix.elements, i * 16);
    }
    instanced.instanceMatrix.needsUpdate = true;
    instanced.computeBoundingSphere();
    instanced.castShadow = false;
    instanced.receiveShadow = true;
    instanced.matrixAutoUpdate = false;
    instanced.updateMatrix();
    this.worldDisposables.push(instanced);
    this.labGroup.add(instanced);
    this.sectorInstanced.push({ mesh: instanced, sectors, matrices, total: placements.length });
    return instanced;
  }

  private mountWallGaugeClusters(
    meshes: ReadonlyArray<LabWorldMesh>,
    prefilteredWalls?: ReadonlyArray<LabWorldMesh>
  ): void {
    this.wallGaugeClusterMeshes = [];
    const placements = computeWallGaugeClusterPlacements(meshes, undefined, prefilteredWalls);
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

  private mountWallValveStations(
    meshes: ReadonlyArray<LabWorldMesh>,
    prefilteredWalls?: ReadonlyArray<LabWorldMesh>
  ): void {
    this.wallValveStationMeshes = [];
    const placements = computeWallValveStationPlacements(meshes, undefined, prefilteredWalls);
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
    const count = SHIPPED_PRACTICAL_LIGHTS.length;
    if (count === 0) return;

    const fallbackGeom = new THREE.ConeGeometry(0.3, 0.42, 16);
    fallbackGeom.translate(0, 0.21, 0);
    const housingMat = new THREE.MeshStandardMaterial({
      color: 0x3a3f46,
      roughness: 0.48,
      metalness: 0.62
    });
    const bulbGeom = new THREE.SphereGeometry(0.095, 12, 10);
    const bulbMat = new THREE.MeshBasicMaterial({ color: 0xffffff });
    this.disposables.push(fallbackGeom, housingMat, bulbGeom, bulbMat);

    const up = new THREE.Vector3(0, 1, 0);
    const fwd = new THREE.Vector3(0, 0, 1);
    const dir = new THREE.Vector3();
    const negDir = new THREE.Vector3();
    const pos = this.scratchPos;
    const quat = this.scratchQuat;
    const scale = this.scratchScale;
    const mat4 = this.scratchMatrix;
    const color = new THREE.Color();
    const flangeThickness = 0.04;
    const lampHeight = 0.42;

    // 1 InstancedMesh for all pendant lamp housings (still supports GLB swap via pendantLampMeshes).
    const geom = this.pendantLampGeometry ?? fallbackGeom;
    const housings = new THREE.InstancedMesh(geom, housingMat, count);
    housings.name = 'practical-lamp-housings';
    housings.castShadow = false;
    housings.receiveShadow = false;
    housings.matrixAutoUpdate = false;
    housings.updateMatrix();
    this.disposables.push(housings);
    this.pendantLampMeshes.push(housings);

    // 1 InstancedMesh for all emissive bulbs with per-instance color.
    const bulbs = new THREE.InstancedMesh(bulbGeom, bulbMat, count);
    bulbs.name = 'practical-lamp-bulbs';
    bulbs.castShadow = false;
    bulbs.receiveShadow = false;
    bulbs.matrixAutoUpdate = false;
    bulbs.updateMatrix();
    this.disposables.push(bulbs);

    // Merge all static riser/elbow/arm/flange hardware across all lamps into 1 mesh.
    const hardwareParts: THREE.BufferGeometry[] = [];
    const pushPart = (g: THREE.BufferGeometry): void => {
      g.applyMatrix4(mat4);
      hardwareParts.push(g.index !== null ? g.toNonIndexed() : g);
      if (g.index !== null) g.dispose();
    };

    for (let i = 0; i < count; i += 1) {
      const spec = SHIPPED_PRACTICAL_LIGHTS[i]!;
      const housingY = spec.position.y + 0.02;

      pos.set(spec.position.x, housingY, spec.position.z);
      quat.identity();
      scale.set(1, 1, 1);
      mat4.compose(pos, quat, scale);
      housings.setMatrixAt(i, mat4);

      pos.set(spec.position.x, spec.position.y, spec.position.z);
      mat4.compose(pos, quat, scale);
      bulbs.setMatrixAt(i, mat4);
      bulbs.setColorAt(i, color.setHex(spec.color));

      const { anchor, armY } = spec.mount;
      const canopyTopY = housingY + lampHeight;
      const dropLen = Math.max(0.01, armY - canopyTopY);
      pos.set(spec.position.x, canopyTopY + dropLen / 2, spec.position.z);
      quat.identity();
      scale.set(1, dropLen, 1);
      mat4.compose(pos, quat, scale);
      pushPart(new THREE.CylinderGeometry(0.022, 0.022, 1, 10));

      pos.set(spec.position.x, armY, spec.position.z);
      quat.identity();
      scale.set(1, 1, 1);
      mat4.compose(pos, quat, scale);
      pushPart(new THREE.BoxGeometry(0.09, 0.09, 0.09));

      const dx = anchor.x - spec.position.x;
      const dz = anchor.z - spec.position.z;
      const armLen = Math.hypot(dx, dz);
      if (armLen > 0.04) {
        const ux = dx / armLen;
        const uz = dz / armLen;
        dir.set(ux, 0, uz);
        negDir.set(-ux, 0, -uz);

        const tubeLen = Math.max(0.01, armLen - flangeThickness);
        pos.set(
          spec.position.x + ux * (tubeLen / 2),
          armY,
          spec.position.z + uz * (tubeLen / 2)
        );
        quat.setFromUnitVectors(up, dir);
        scale.set(1, tubeLen, 1);
        mat4.compose(pos, quat, scale);
        pushPart(new THREE.CylinderGeometry(0.028, 0.028, 1, 10));

        pos.set(
          anchor.x - ux * (flangeThickness / 2),
          armY,
          anchor.z - uz * (flangeThickness / 2)
        );
        quat.setFromUnitVectors(fwd, negDir);
        scale.set(1, 1, 1);
        mat4.compose(pos, quat, scale);
        pushPart(new THREE.BoxGeometry(0.24, 0.24, 0.04));
      }
    }

    housings.instanceMatrix.needsUpdate = true;
    housings.computeBoundingSphere();
    bulbs.instanceMatrix.needsUpdate = true;
    if (bulbs.instanceColor !== null) bulbs.instanceColor.needsUpdate = true;
    bulbs.computeBoundingSphere();
    scene.add(housings);
    scene.add(bulbs);

    if (hardwareParts.length > 0) {
      const mergedHardware = mergeGeometries(hardwareParts, false);
      for (const p of hardwareParts) p.dispose();
      if (mergedHardware !== null) {
        mergedHardware.deleteAttribute('uv');
        this.disposables.push(mergedHardware);
        const hardwareMesh = new THREE.Mesh(mergedHardware, housingMat);
        hardwareMesh.name = 'practical-lamp-hardware';
        hardwareMesh.castShadow = false;
        hardwareMesh.receiveShadow = false;
        hardwareMesh.matrixAutoUpdate = false;
        hardwareMesh.updateMatrix();
        scene.add(hardwareMesh);
      }
    }
  }

  private mountDoorSignage(): void {
    if (!this.scene || this.disposed) return;
    const scene = this.scene;
    const housingDepth = 0.09;
    const housingMat = new THREE.MeshStandardMaterial({
      color: 0x353b42,
      roughness: 0.54,
      metalness: 0.58
    });
    const faceGeom = new THREE.PlaneGeometry(1, 1);
    const hazardTex = createHazardStripeTexture(128);
    hazardTex.anisotropy = this.getTargetAnisotropy();
    const thresholdMat = new THREE.MeshStandardMaterial({
      map: hazardTex,
      roughness: 0.86,
      metalness: 0.08,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -1
    });
    this.disposables.push(housingMat, faceGeom, hazardTex, thresholdMat);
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

    const steelParts: THREE.BufferGeometry[] = [];
    const thresholdParts: THREE.BufferGeometry[] = [];
    const parentMat = new THREE.Matrix4();
    const localMat = new THREE.Matrix4();
    const combinedMat = new THREE.Matrix4();
    const xAxis = new THREE.Vector3(1, 0, 0);
    const pos = this.scratchPos;
    const quat = this.scratchQuat;
    const scale = this.scratchScale;

    const pushNonIndexed = (target: THREE.BufferGeometry[], g: THREE.BufferGeometry, m: THREE.Matrix4): void => {
      g.applyMatrix4(m);
      target.push(g.index !== null ? g.toNonIndexed() : g);
      if (g.index !== null) g.dispose();
    };

    for (const spec of entries) {
      pos.set(spec.position.x, spec.position.y, spec.position.z);
      quat.setFromAxisAngle(this.scratchYAxis, spec.rotationY);
      scale.set(1, 1, 1);
      parentMat.compose(pos, quat, scale);

      // Sign housing merged into shared static steel mesh.
      pos.set(0, 0, housingDepth / 2);
      quat.identity();
      scale.set(spec.width, spec.height, 1);
      localMat.compose(pos, quat, scale);
      combinedMat.multiplyMatrices(parentMat, localMat);
      pushNonIndexed(steelParts, new THREE.BoxGeometry(1, 1, housingDepth), combinedMat);

      // Unique stencil signboard face (requires its own DataTexture).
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

      const group = new THREE.Group();
      group.name = `${spec.id}-sign`;
      group.position.set(spec.position.x, spec.position.y, spec.position.z);
      group.rotation.y = spec.rotationY;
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

        const lensParts: THREE.BufferGeometry[] = [];
        for (const side of [-1, 1] as const) {
          const bx = side * DOOR_BEACON_OFFSET_X;

          pos.set(bx, 0, DOOR_BEACON_BEZEL_DEPTH / 2);
          quat.identity();
          scale.set(1, 1, 1);
          localMat.compose(pos, quat, scale);
          combinedMat.multiplyMatrices(parentMat, localMat);
          pushNonIndexed(
            steelParts,
            new THREE.BoxGeometry(DOOR_BEACON_BEZEL_SIZE, DOOR_BEACON_BEZEL_SIZE, DOOR_BEACON_BEZEL_DEPTH),
            combinedMat
          );

          pos.set(bx, 0, 0.055);
          quat.identity();
          localMat.compose(pos, quat, scale);
          combinedMat.multiplyMatrices(parentMat, localMat);
          const collarGeom = new THREE.CylinderGeometry(0.082, 0.088, 0.04, 16);
          collarGeom.rotateX(Math.PI / 2);
          pushNonIndexed(steelParts, collarGeom, combinedMat);

          pos.set(bx, 0, 0.056);
          localMat.compose(pos, quat, scale);
          pushNonIndexed(lensParts, new THREE.SphereGeometry(DOOR_BEACON_LENS_RADIUS, 14, 10), localMat);
        }

        const mergedLens = mergeGeometries(lensParts, false);
        for (const lp of lensParts) lp.dispose();
        if (mergedLens !== null) {
          this.disposables.push(mergedLens);
          const lensMesh = new THREE.Mesh(mergedLens, lensMat);
          lensMesh.name = `${spec.id}-beacon-lenses`;
          lensMesh.castShadow = false;
          lensMesh.receiveShadow = false;
          lensMesh.matrixAutoUpdate = false;
          lensMesh.updateMatrix();
          group.add(lensMesh);
        }
      }

      group.matrixAutoUpdate = false;
      group.updateMatrix();
      scene.add(group);

      // Floor hazard threshold merged into 1 draw call sharing hazardTex.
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
      pos.set(fm.x, 0.006, fm.z);
      quat.setFromAxisAngle(xAxis, -Math.PI / 2);
      scale.set(1, 1, 1);
      localMat.compose(pos, quat, scale);
      pushNonIndexed(thresholdParts, thresholdGeom, localMat);
    }

    if (steelParts.length > 0) {
      const mergedSteel = mergeGeometries(steelParts, false);
      for (const p of steelParts) p.dispose();
      if (mergedSteel !== null) {
        mergedSteel.deleteAttribute('uv');
        this.disposables.push(mergedSteel);
        const steelMesh = new THREE.Mesh(mergedSteel, housingMat);
        steelMesh.name = 'sign-hardware-merged';
        steelMesh.castShadow = false;
        steelMesh.receiveShadow = false;
        steelMesh.matrixAutoUpdate = false;
        steelMesh.updateMatrix();
        scene.add(steelMesh);
      }
    }

    if (thresholdParts.length > 0) {
      const mergedThresholds = mergeGeometries(thresholdParts, false);
      for (const p of thresholdParts) p.dispose();
      if (mergedThresholds !== null) {
        this.disposables.push(mergedThresholds);
        const thresholdsMesh = new THREE.Mesh(mergedThresholds, thresholdMat);
        thresholdsMesh.name = 'sign-thresholds-merged';
        thresholdsMesh.castShadow = false;
        thresholdsMesh.receiveShadow = true;
        thresholdsMesh.matrixAutoUpdate = false;
        thresholdsMesh.updateMatrix();
        scene.add(thresholdsMesh);
      }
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