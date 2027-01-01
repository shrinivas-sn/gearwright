/**
 * L3/L4 RUNTIME BRIDGE — live v4.0.0 end-to-end integration.
 *
 * Connects headless `V4MissionController` (`v4-mission-controller.ts`), PBR GLB cache & socket
 * sync (`v4-assets.ts`), `InventoryDrawer` (`inventory-drawer.ts`), and `V4Hud` (`v4-hud.ts`)
 * with minimal wiring inside `src/main.ts`.
 */

import * as THREE from 'three';

import type { Stance } from './core/stance.ts';
import type { Vec3 } from './core/vec3.ts';
import { WEAPON_DEFINITIONS } from './data/weapons.ts';
import { V4_ROOMS } from './data/v4-sectors.ts';
import { formatDefLabel, type DropPose, type PickupKind, type WeaponSlot, type WorldPickup } from './game-state/loadout.ts';
import type { PhysicsPort } from './ports/physics-port.ts';
import {
  DEFAULT_LASER_HALF_WIDTH,
  DEFAULT_V4_ANCHORS,
  laserHalfWidthOf,
  V4MissionController,
  type V4SpatialAnchors
} from './gameplay/v4-mission-controller.ts';
import {
  applyCachedCameraThreat,
  applyCachedObjectiveStatus,
  applyDoorProgress,
  cacheObjectiveNodes,
  cacheThreatNodes,
  createCharacterGearSyncState,
  syncCharacterGear,
  V4_BACKPACK_ASSET_KEYS,
  V4_WEAPON_ASSET_KEYS,
  V4AssetCache,
  type CachedObjectiveNodes,
  type CachedThreatNodes,
  type GearMountTarget,
  type V4AssetKey
} from './adapters/v4-assets.ts';
import { InventoryDrawer } from './presentation/inventory-drawer.ts';
import { V4Hud } from './presentation/v4-hud.ts';

export interface V4ImpactPoint {
  readonly point: Vec3;
}

export interface V4RuntimeOptions {
  readonly container: HTMLElement;
  readonly physics: PhysicsPort;
  readonly getGearMountTarget: () => GearMountTarget | null;
  readonly onPauseReleaseLock?: () => void;
  readonly onWeaponSlotSelect?: (slot: WeaponSlot | null) => void;
  readonly onLegacyWeaponVisible?: (visible: boolean) => void;
  readonly anchors?: V4SpatialAnchors;
}

type V4Sector = 'gallery' | 'hub' | 'works' | 'crucible';

const SECTOR_BITS: Readonly<Record<V4Sector, number>> = {
  gallery: 1,
  hub: 2,
  works: 4,
  crucible: 8
};

const MAX_PICKUP_RINGS = 64;
const DOORWAY_PEEK_MARGIN = 2.0;
/** Start prefetching the next sector's GLBs when the player is this close to its boundary door. */
const PROXIMITY_PREFETCH_MARGIN = 3.5;
/** Wait this long after boot before idle-prefetching remaining sector assets. */
const IDLE_PREFETCH_DELAY_MS = 4000;

const BOUNDARY_DOOR_SECTORS: Readonly<Record<string, readonly [V4Sector, V4Sector]>> = {
  'door/branch-a': ['hub', 'gallery'],
  'door/branch-b': ['hub', 'works'],
  'door/branch-c': ['hub', 'crucible']
};
const BOUNDARY_DOOR_ENTRIES = Object.entries(BOUNDARY_DOOR_SECTORS) as ReadonlyArray<
  readonly [string, readonly [V4Sector, V4Sector]]
>;

function classifyV4Sector(pos: Vec3): V4Sector {
  if (pos.z < 8.25) return 'gallery';
  if (pos.z <= 20.5) return 'hub';
  if (pos.x < 8.5) return 'works';
  return 'crucible';
}

interface PickupVisual {
  readonly group: THREE.Group;
  readonly kind: PickupKind;
  readonly key: V4AssetKey;
  readonly sector: V4Sector;
  readonly baseY: number;
  readonly baseYaw: number;
  readonly bob: boolean;
  placeholder: THREE.Mesh | null;
  modelLoaded: boolean;
}

interface DoorVisual {
  readonly group: THREE.Group;
  readonly sector: V4Sector;
  frame: THREE.Object3D | null;
  frameNodes: CachedObjectiveNodes | null;
  left: THREE.Object3D | null;
  right: THREE.Object3D | null;
  frameRequested: boolean;
  leafRequested: boolean;
  prevProgress: number;
  currProgress: number;
  lastRenderedProgress: number;
}

interface ObjectiveVisual {
  readonly group: THREE.Group;
  readonly key: V4AssetKey | null;
  readonly sector: V4Sector;
  loaded: boolean;
  model: THREE.Object3D | null;
  nodes: CachedObjectiveNodes | null;
}

interface ThreatVisual {
  readonly group: THREE.Group;
  readonly key: V4AssetKey;
  readonly sector: V4Sector;
  loaded: boolean;
  model: THREE.Object3D | null;
  nodes: CachedThreatNodes | null;
  readonly cone: THREE.Mesh | null;
  readonly coneMat: THREE.MeshBasicMaterial | null;
  readonly beam: THREE.Mesh | null;
  prevAngle: number;
  currAngle: number;
  detection: number;
  disabled: boolean;
  active: boolean;
  lastConeBand: -1 | 0 | 1 | 2;
  lastRenderedAngle: number;
  lastRenderedDetection: number;
  lastRenderedDisabled: boolean;
}

const V4_ROOM_MAP = new Map<string, (typeof V4_ROOMS)[number]>(
  V4_ROOMS.map((room) => [room.id, room])
);

const PICKUP_RING_COLORS: Readonly<Record<PickupKind, number>> = {
  weapon: 0xf59e0b,
  backpack: 0x38bdf8,
  ammo: 0xa3e635,
  keycard: 0x22d3ee,
  utility: 0xf97316
};

const WEAPON_NAME_MAP = new Map<string, string>(
  WEAPON_DEFINITIONS.map((def) => [def.id, def.name])
);

const EMISSIVE_CLONE_NODES = [
  'status_light',
  'status_led',
  'screen_display',
  'camera_led',
  'turret_optic',
  'laser_lens',
  'fuse_amber_glow'
] as const;

function resolvePickupAssetKey(pickup: WorldPickup): V4AssetKey {
  if (pickup.kind === 'weapon') return V4_WEAPON_ASSET_KEYS[pickup.defId] ?? 'weapon_ar_vanguard';
  if (pickup.kind === 'backpack') {
    const tier = Math.min(3, Math.max(1, Math.round(pickup.qty))) as 1 | 2 | 3;
    return V4_BACKPACK_ASSET_KEYS[tier];
  }
  if (pickup.kind === 'ammo') return 'ammo_box';
  if (pickup.kind === 'keycard') return 'keycard_pickup';
  return pickup.defId.includes('fuse') || pickup.defId.includes('core') ? 'fuse_cell' : 'med_injector';
}

function objectiveAssetKey(archetype: (typeof V4_ROOMS)[number]['archetype']): V4AssetKey | null {
  if (archetype === 'breaker_power') return 'wall_breaker_panel';
  if (archetype === 'terminal_hack') return 'terminal_console';
  if (archetype === 'keycard_lock') return 'keycard_panel';
  if (archetype === 'gear_retrieval') return 'supply_crate';
  return null;
}

export class V4Runtime {
  readonly worldGroup = new THREE.Group();
  readonly controller: V4MissionController;
  readonly cache = new V4AssetCache();
  private readonly gearSync = createCharacterGearSyncState();
  private readonly hud: V4Hud;
  private readonly drawer: InventoryDrawer;
  private readonly options: V4RuntimeOptions;
  private readonly anchors: V4SpatialAnchors;

  private readonly pickupVisuals = new Map<string, PickupVisual>();
  private readonly doorVisuals = new Map<string, DoorVisual>();
  private readonly objectiveVisuals = new Map<string, ObjectiveVisual>();
  private readonly threatVisuals = new Map<string, ThreatVisual>();
  private readonly sharedGeoms: THREE.BufferGeometry[] = [];
  private readonly sharedMats: THREE.Material[] = [];
  private readonly clonedMats: THREE.Material[] = [];
  private readonly ringGeo: THREE.RingGeometry;
  private readonly ringMat: THREE.MeshBasicMaterial;
  private readonly ringInstanced: THREE.InstancedMesh<THREE.RingGeometry, THREE.MeshBasicMaterial>;
  private readonly placeholderGeo: THREE.BoxGeometry;
  private readonly coneGeo: THREE.ConeGeometry;
  private readonly beamGeo: THREE.BoxGeometry;
  private readonly beamMat: THREE.MeshBasicMaterial;
  private readonly placeholderMat: THREE.MeshStandardMaterial;

  private readonly ringColorScratch = new THREE.Color();
  private readonly ringMatrixScratch = new THREE.Matrix4();
  private readonly ringQuatScratch = new THREE.Quaternion();
  private readonly ringPosScratch = new THREE.Vector3();
  private readonly ringScaleScratch = new THREE.Vector3(1, 1, 1);
  private readonly aliveScratch = new Set<string>();
  private readonly bulletHitsScratch: Array<{ threatId: string; damage: number }> = [];
  private readonly externalOpenDoors = new Set<string>();
  private readonly emptyOutcome: { resetTo?: Vec3 } = {};
  private readonly resetOutcome: { resetTo: Vec3 } = { resetTo: { x: 0, y: 0, z: 0 } };
  private readonly hudSnapScratch = {
    roomId: '',
    roomTitle: '',
    roomBrief: '',
    archetype: V4_ROOMS[0]!.archetype,
    roomComplete: false,
    stance: 'stand' as Stance,
    inThreatRoom: false,
    detection01: 0,
    integrity: 100,
    nearbyPrompt: '',
    ceilingBlocked: false
  };
  private visibleSectorMask = 0;
  private ringDirty = true;
  private readonly requestedAssets = new Set<V4AssetKey>();
  private readonly assetSectorKeys = new Map<V4Sector, Set<V4AssetKey>>();
  private idlePrefetchHandle: number | null = null;
  private idlePrefetchTimer: ReturnType<typeof setTimeout> | null = null;
  private idlePrefetchStarted = false;

  private drawerOpen = false;
  private lastDrawerOpen: boolean | null = null;
  private lastDrawerVersion = -1;
  private lastDrawerPosX = Number.NaN;
  private lastDrawerPosZ = Number.NaN;
  private prevElapsed = 0;
  private elapsed = 0;
  private lastPos = { x: -4.5, y: 0.02, z: 12.0 };
  private hasLastCameraEye = false;
  private readonly lastCameraEyeScratch = { x: 0, y: 0, z: 0 };
  private lastYaw = 0;
  private disposed = false;
  private readonly weaponNameOf = (id: string): string => WEAPON_NAME_MAP.get(id) ?? formatDefLabel(id);

  constructor(options: V4RuntimeOptions) {
    this.options = options;
    this.anchors = options.anchors ?? DEFAULT_V4_ANCHORS;
    this.worldGroup.name = 'v4_world';
    this.controller = new V4MissionController({ anchors: this.anchors });

    this.ringGeo = new THREE.RingGeometry(0.24, 0.32, 16);
    this.ringGeo.rotateX(-Math.PI / 2);
    this.ringMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.72,
      side: THREE.DoubleSide
    });
    this.ringInstanced = new THREE.InstancedMesh(this.ringGeo, this.ringMat, MAX_PICKUP_RINGS);
    this.ringInstanced.name = 'v4_pickup_rings';
    this.ringInstanced.count = 0;
    this.ringInstanced.visible = false;
    this.ringInstanced.castShadow = false;
    this.ringInstanced.receiveShadow = false;
    this.ringInstanced.frustumCulled = false;
    this.ringInstanced.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.worldGroup.add(this.ringInstanced);
    this.placeholderGeo = new THREE.BoxGeometry(0.22, 0.14, 0.22);
    this.coneGeo = new THREE.ConeGeometry(2.2, 6.2, 16, 1, true);
    this.coneGeo.rotateX(Math.PI / 2);
    this.coneGeo.translate(0, 0, -3.1);
    this.beamGeo = new THREE.BoxGeometry(DEFAULT_LASER_HALF_WIDTH * 2, 0.045, 0.045);
    this.beamMat = new THREE.MeshBasicMaterial({
      color: 0xff2b1f,
      transparent: true,
      opacity: 0.78
    });
    this.placeholderMat = new THREE.MeshStandardMaterial({
      color: 0x9aa4b0,
      roughness: 0.55,
      metalness: 0.35
    });
    this.sharedGeoms.push(this.ringGeo, this.placeholderGeo, this.coneGeo, this.beamGeo);
    this.sharedMats.push(this.ringMat, this.beamMat, this.placeholderMat);

    this.hud = new V4Hud(options.container);
    this.drawer = new InventoryDrawer(options.container, {
      bindGlobalKeys: false,
      onPickup: (id) => {
        const prevDefId = this.activeWeaponDefId();
        this.controller.pickup(id, this.dropAtSafePose());
        this.notifyIfActiveWeaponChanged(prevDefId);
        this.syncDrawer();
      },
      onEquipSlot: (slot) => {
        this.controller.equipSlot(slot);
        if (this.controller.loadout.slots[slot] !== null) {
          this.options.onWeaponSlotSelect?.(slot);
        }
        this.syncDrawer();
      },
      onDropWeapon: (slot) => {
        const prevDefId = this.activeWeaponDefId();
        this.controller.dropWeapon(slot, this.dropAtSafePose());
        this.notifyIfActiveWeaponChanged(prevDefId);
        this.syncDrawer();
      },
      onDropItem: (defId, qty) => {
        this.controller.dropItem(defId, qty, this.dropAtSafePose());
        this.syncDrawer();
      },
      onClose: () => {
        this.drawerOpen = false;
        this.syncDrawer();
      }
    });

    this.seedWorldVisuals();
  }

  get isDrawerOpen(): boolean {
    return this.drawerOpen;
  }

  /** Register doors opened externally (e.g. v3 hub progression) so sector culling and visuals stay open. */
  setExternalOpenDoors(doorIds: ReadonlyArray<string>): void {
    this.externalOpenDoors.clear();
    for (let i = 0; i < doorIds.length; i += 1) {
      this.externalOpenDoors.add(doorIds[i]!);
    }
    for (const [id, vis] of this.doorVisuals) {
      if (!this.externalOpenDoors.has(id)) continue;
      vis.prevProgress = 1;
      vis.currProgress = 1;
      if (vis.left !== null) {
        vis.lastRenderedProgress = 1;
        applyDoorProgress(vis.left, vis.right, 1);
      } else {
        vis.lastRenderedProgress = -1;
      }
      if (vis.frameNodes !== null) {
        applyCachedObjectiveStatus(vis.frameNodes, 'done');
      }
    }
    if (!this.disposed) {
      this.updateVisibleSectors(this.lastPos, this.hasLastCameraEye ? this.lastCameraEyeScratch : null);
      this.syncPickups();
    }
  }

  /** Step simulation, GLTF mounts, doors, threats, sockets, HUD & drawer. */
  step(
    dt: number,
    playerPos: Vec3,
    playerYaw: number,
    stance: Stance,
    impacts?: ReadonlyArray<V4ImpactPoint>,
    ceilingBlocked = false,
    activeWeaponOverrideId: string | null = null,
    suppressHandWeapon = false
  ): { resetTo?: Vec3 } {
    if (this.disposed) return this.emptyOutcome;
    this.prevElapsed = this.elapsed;
    this.elapsed += Math.min(Math.max(dt, 0), 0.25);
    this.lastPos.x = playerPos.x;
    this.lastPos.y = playerPos.y;
    this.lastPos.z = playerPos.z;
    this.lastYaw = playerYaw;

    // Map live bullet impacts to shootable threats (cameras, fuse latches, turrets).
    const bulletHits = this.bulletHitsScratch;
    bulletHits.length = 0;
    if (impacts !== undefined && impacts.length > 0) {
      for (let i = 0; i < impacts.length; i += 1) {
        const hit = impacts[i]!;
        for (let j = 0; j < this.controller.threats.length; j += 1) {
          const threat = this.controller.threats[j]!;
          if (threat.disabled) continue;
          const pos = this.anchors.threats[threat.id];
          if (pos === undefined) continue;
          const d = Math.hypot(hit.point.x - pos.x, hit.point.y - pos.y, hit.point.z - pos.z);
          if (d <= 0.95) bulletHits.push({ threatId: threat.id, damage: 35 });
        }
      }
    }

    const outcome = this.controller.step({
      dt,
      playerPos,
      stance,
      ...(bulletHits.length > 0 ? { bulletHits } : {})
    });

    this.updateVisibleSectors(this.lastPos, this.hasLastCameraEye ? this.lastCameraEyeScratch : null);
    this.syncPickups();
    this.syncDoors();
    this.syncObjectives();
    this.syncThreats();

    const gearTarget = this.options.getGearMountTarget();
    if (gearTarget !== null) {
      syncCharacterGear(
        gearTarget,
        this.controller.loadout,
        this.cache,
        this.gearSync,
        activeWeaponOverrideId,
        suppressHandWeapon
      );
    }
    const active = this.controller.loadout.activeSlot;
    const hasV4Weapon = active !== null && this.controller.loadout.slots[active] !== null;
    const hasHandModel = suppressHandWeapon
      ? false
      : activeWeaponOverrideId !== null && activeWeaponOverrideId.length > 0
        ? V4_WEAPON_ASSET_KEYS[activeWeaponOverrideId] !== undefined
        : hasV4Weapon;
    this.options.onLegacyWeaponVisible?.(!suppressHandWeapon && !hasHandModel);

    const snap = this.controller.hudSnapshot(this.lastPos);
    const activeDef = V4_ROOM_MAP.get(snap.activeRoomId) ?? V4_ROOMS[0]!;
    const roomDone = this.controller.rooms[activeDef.id]?.completed === true;
    let inThreatRoom = false;
    const threats = this.controller.threats;
    for (let i = 0; i < threats.length; i += 1) {
      const t = threats[i]!;
      if (t.roomId === activeDef.id && !t.disabled) {
        inThreatRoom = true;
        break;
      }
    }

    this.hud.step(dt);
    const hudSnap = this.hudSnapScratch;
    hudSnap.roomId = activeDef.id;
    hudSnap.roomTitle = activeDef.title;
    hudSnap.roomBrief = activeDef.briefLine;
    hudSnap.archetype = activeDef.archetype;
    hudSnap.roomComplete = roomDone;
    hudSnap.stance = stance;
    hudSnap.inThreatRoom = inThreatRoom;
    hudSnap.detection01 = snap.maxDetection01;
    hudSnap.integrity = snap.integrity;
    hudSnap.nearbyPrompt = snap.nearbyPrompt ?? '';
    hudSnap.ceilingBlocked = ceilingBlocked;
    this.hud.update(hudSnap);
    if (this.drawerOpen) this.syncDrawerIfDirty();

    if (outcome.resetTo !== undefined) {
      this.resetOutcome.resetTo.x = outcome.resetTo.x;
      this.resetOutcome.resetTo.y = outcome.resetTo.y;
      this.resetOutcome.resetTo.z = outcome.resetTo.z;
      return this.resetOutcome;
    }
    return this.emptyOutcome;
  }

  /**
   * Presentation-rate (60/120/144 Hz) interpolation for sliding doors, sweeping camera cones,
   * and bobbing pickups so motion stays silky smooth instead of stepping at 30 Hz.
   */
  present(alpha: number, cameraEye?: Vec3): void {
    if (this.disposed) return;
    const t = Number.isFinite(alpha) ? Math.min(Math.max(alpha, 0), 1) : 1;
    if (cameraEye !== undefined) {
      this.lastCameraEyeScratch.x = cameraEye.x;
      this.lastCameraEyeScratch.y = cameraEye.y;
      this.lastCameraEyeScratch.z = cameraEye.z;
      this.hasLastCameraEye = true;
      this.updateVisibleSectors(this.lastPos, this.lastCameraEyeScratch);
      if (this.ringDirty) this.syncPickupRings();
    }

    const renderTime = this.prevElapsed + (this.elapsed - this.prevElapsed) * t;

    for (const vis of this.pickupVisuals.values()) {
      const visible = this.isSectorVisible(vis.sector);
      vis.group.visible = visible;
      if (visible && vis.bob) {
        vis.group.rotation.y = vis.baseYaw + renderTime * 0.9;
        vis.group.position.y = vis.baseY + Math.sin(renderTime * 2.4) * 0.05;
      }
    }

    for (const [id, vis] of this.doorVisuals) {
      const boundary = BOUNDARY_DOOR_SECTORS[id];
      vis.group.visible =
        boundary !== undefined
          ? this.isSectorVisible(boundary[0]) || this.isSectorVisible(boundary[1])
          : this.isSectorVisible(vis.sector);
      if (!vis.group.visible) continue;
      const p = vis.prevProgress + (vis.currProgress - vis.prevProgress) * t;
      if (Math.abs(p - vis.lastRenderedProgress) > 1e-4) {
        vis.lastRenderedProgress = p;
        applyDoorProgress(vis.left, vis.right, p);
      }
    }

    for (const vis of this.threatVisuals.values()) {
      vis.group.visible = this.isSectorVisible(vis.sector);
      if (!vis.group.visible) continue;
      const angle = vis.prevAngle + (vis.currAngle - vis.prevAngle) * t;
      if (vis.nodes !== null) {
        if (
          Math.abs(angle - vis.lastRenderedAngle) > 1e-5 ||
          vis.detection !== vis.lastRenderedDetection ||
          vis.disabled !== vis.lastRenderedDisabled
        ) {
          applyCachedCameraThreat(vis.nodes, angle, vis.detection, vis.disabled);
          vis.lastRenderedAngle = angle;
          vis.lastRenderedDetection = vis.detection;
          vis.lastRenderedDisabled = vis.disabled;
        }
      }
      if (vis.cone !== null) {
        vis.cone.visible = !vis.disabled;
        if (Math.abs(vis.cone.rotation.y - angle) > 1e-5) {
          vis.cone.rotation.y = angle;
        }
      }
    }
  }

  /** Handle v4 keys as the single owner; returns `true` when consumed so legacy input never double-fires. */
  handleKey(code: string): boolean {
    if (this.disposed) return false;
    if (this.drawerOpen) {
      if (code === 'Tab' || code === 'KeyI' || code === 'Escape') {
        this.drawerOpen = false;
        this.syncDrawer();
        return true;
      }
      if (code === 'Digit1' || code === 'Digit2' || code === 'Digit3') {
        const slot: WeaponSlot = code === 'Digit1' ? 'primary1' : code === 'Digit2' ? 'primary2' : 'sidearm';
        this.controller.equipSlot(slot);
        if (this.controller.loadout.slots[slot] !== null) {
          this.options.onWeaponSlotSelect?.(slot);
        }
        this.syncDrawer();
        return true;
      }
      if (code === 'KeyG' && this.controller.loadout.activeSlot !== null) {
        const prevDefId = this.activeWeaponDefId();
        this.controller.dropWeapon(this.controller.loadout.activeSlot, this.dropAtSafePose());
        this.notifyIfActiveWeaponChanged(prevDefId);
        this.syncDrawer();
        return true;
      }
      if (code === 'KeyE') {
        const near = this.controller.findNearbyPickups(this.lastPos, 2.4)[0];
        if (near !== undefined) {
          const prevDefId = this.activeWeaponDefId();
          this.controller.pickup(near.id, this.dropAtSafePose());
          this.notifyIfActiveWeaponChanged(prevDefId);
          this.syncDrawer();
        }
        return true;
      }
      // Block Z (prone), crouch, movement, and other gameplay keys while drawer is open.
      return true;
    }
    if (code === 'Tab' || code === 'KeyI') {
      this.drawerOpen = true;
      this.options.onPauseReleaseLock?.();
      this.syncDrawer();
      return true;
    }
    if (code === 'Digit1' || code === 'Digit2' || code === 'Digit3') {
      const slot: WeaponSlot = code === 'Digit1' ? 'primary1' : code === 'Digit2' ? 'primary2' : 'sidearm';
      if (this.controller.loadout.slots[slot] === null) return false;
      this.controller.equipSlot(slot);
      this.options.onWeaponSlotSelect?.(slot);
      return true;
    }
    if (code === 'KeyE') {
      const res = this.controller.interactObjective(this.lastPos);
      if (res.roomCompleted !== undefined) return true;
      const near = this.controller.findNearbyPickups(this.lastPos, 2.4)[0];
      if (near !== undefined) {
        const prevDefId = this.activeWeaponDefId();
        this.controller.pickup(near.id, this.dropAtSafePose());
        this.notifyIfActiveWeaponChanged(prevDefId);
        return true;
      }
    }
    return false;
  }

  /** Safe forward drop pose via dynamic raycast + downward floor snap (never embeds in walls). */
  dropAtSafePose(): DropPose {
    const fx = -Math.sin(this.lastYaw);
    const fz = -Math.cos(this.lastYaw);
    const origin: Vec3 = { x: this.lastPos.x, y: this.lastPos.y + 0.9, z: this.lastPos.z };
    const dir: Vec3 = { x: fx, y: 0, z: fz };
    const rayFn = this.options.physics.castRayDynamic?.bind(this.options.physics) ??
      this.options.physics.castRay.bind(this.options.physics);
    const wallHit = rayFn(origin, dir, 0.9);
    const forwardDist = wallHit !== null ? Math.max(0, wallHit.distance - 0.35) : 0.85;
    const probeX = this.lastPos.x + fx * forwardDist;
    const probeZ = this.lastPos.z + fz * forwardDist;
    const floorHit = this.options.physics.castRay({ x: probeX, y: this.lastPos.y + 1.0, z: probeZ }, { x: 0, y: -1, z: 0 }, 3.0);
    const y = floorHit !== null ? floorHit.point.y + 0.02 : this.lastPos.y + 0.02;
    return { x: probeX, y, z: probeZ, yaw: this.lastYaw };
  }

  /** Read-only snapshot for browser verification (`window.__v4`). */
  debugState() {
    const gear = this.options.getGearMountTarget();
    const withSockets = gear as Partial<{ getSocketNames(): readonly string[] }> | null;
    return {
      roomId: this.controller.activeRoomId,
      loadout: this.controller.loadout,
      nearbyPickups: this.controller.findNearbyPickups(this.lastPos, 2.4),
      pickupCount: this.controller.pickups.length,
      integrity: this.controller.integrity,
      maxDetection01: this.controller.hudSnapshot(this.lastPos).maxDetection01,
      doorStates: Object.fromEntries(
        Object.entries(this.controller.doors).map(([id, d]) => [id, { status: d.status, progress: d.progress }])
      ),
      drawerOpen: this.drawerOpen,
      socketsMounted: withSockets?.getSocketNames?.() ?? []
    };
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.idlePrefetchTimer !== null) {
      clearTimeout(this.idlePrefetchTimer);
      this.idlePrefetchTimer = null;
    }
    if (
      this.idlePrefetchHandle !== null &&
      typeof window !== 'undefined' &&
      typeof window.cancelIdleCallback === 'function'
    ) {
      window.cancelIdleCallback(this.idlePrefetchHandle);
      this.idlePrefetchHandle = null;
    }
    this.requestedAssets.clear();
    this.assetSectorKeys.clear();
    this.hud.dispose();
    this.drawer.dispose();
    for (let i = 0; i < this.clonedMats.length; i += 1) {
      this.clonedMats[i]!.dispose();
    }
    this.clonedMats.length = 0;
    this.worldGroup.removeFromParent();
    this.worldGroup.clear();
    this.ringInstanced.dispose();
    for (const g of this.sharedGeoms) g.dispose();
    for (const m of this.sharedMats) m.dispose();
    this.pickupVisuals.clear();
    this.doorVisuals.clear();
    this.objectiveVisuals.clear();
    this.threatVisuals.clear();
    this.cache.dispose();
  }

  private activeWeaponDefId(): string | null {
    const slot = this.controller.loadout.activeSlot;
    return slot === null ? null : (this.controller.loadout.slots[slot]?.defId ?? null);
  }

  private notifyIfActiveWeaponChanged(prevDefId: string | null): void {
    if (this.activeWeaponDefId() === prevDefId) return;
    this.options.onWeaponSlotSelect?.(this.controller.loadout.activeSlot);
  }

  private syncDrawerIfDirty(): void {
    const version = this.controller.inventoryVersion;
    const moved =
      Number.isNaN(this.lastDrawerPosX) ||
      Math.abs(this.lastPos.x - this.lastDrawerPosX) > 0.15 ||
      Math.abs(this.lastPos.z - this.lastDrawerPosZ) > 0.15;
    if (
      this.drawerOpen === this.lastDrawerOpen &&
      version === this.lastDrawerVersion &&
      !moved
    ) {
      return;
    }
    this.syncDrawer();
  }

  private syncDrawer(): void {
    this.lastDrawerOpen = this.drawerOpen;
    this.lastDrawerVersion = this.controller.inventoryVersion;
    this.lastDrawerPosX = this.lastPos.x;
    this.lastDrawerPosZ = this.lastPos.z;
    this.drawer.update({
      open: this.drawerOpen,
      loadout: this.controller.loadout,
      nearby: this.controller.findNearbyPickups(this.lastPos, 2.4),
      weaponNameOf: this.weaponNameOf
    });
  }

  private updateVisibleSectors(playerPos: Vec3, cameraEye?: Vec3 | null): void {
    const current = classifyV4Sector(playerPos);
    let mask = SECTOR_BITS[current];
    if (cameraEye !== undefined && cameraEye !== null) {
      mask |= SECTOR_BITS[classifyV4Sector(cameraEye)];
    }
    for (let i = 0; i < BOUNDARY_DOOR_ENTRIES.length; i += 1) {
      const [doorId, [a, b]] = BOUNDARY_DOOR_ENTRIES[i]!;
      const doorOpen =
        this.externalOpenDoors.has(doorId) ||
        (this.controller.doors[doorId]?.progress ?? 0) > 0.01;
      const anchor = this.anchors.doors[doorId];
      const nearDoor =
        anchor !== undefined &&
        Math.hypot(playerPos.x - anchor.x, playerPos.z - anchor.z) <= DOORWAY_PEEK_MARGIN;
      if (!doorOpen && !nearDoor) continue;
      if ((mask & SECTOR_BITS[a]) !== 0) mask |= SECTOR_BITS[b];
      if ((mask & SECTOR_BITS[b]) !== 0) mask |= SECTOR_BITS[a];
    }
    // Sector proximity: fetch the neighbouring sector's GLBs before the player reaches the door.
    let prefetchMask = mask;
    for (let i = 0; i < BOUNDARY_DOOR_ENTRIES.length; i += 1) {
      const [doorId, [a, b]] = BOUNDARY_DOOR_ENTRIES[i]!;
      if ((mask & SECTOR_BITS[a]) === 0 && (mask & SECTOR_BITS[b]) === 0) continue;
      const anchor = this.anchors.doors[doorId];
      if (anchor === undefined) continue;
      if (Math.hypot(playerPos.x - anchor.x, playerPos.z - anchor.z) > PROXIMITY_PREFETCH_MARGIN) continue;
      prefetchMask |= SECTOR_BITS[a] | SECTOR_BITS[b];
    }
    if (mask !== this.visibleSectorMask) {
      this.visibleSectorMask = mask;
      this.ringDirty = true;
      this.requestMaskAssets(mask);
    }
    this.requestMaskAssets(prefetchMask);
  }

  private isSectorVisible(sector: V4Sector): boolean {
    return (this.visibleSectorMask & SECTOR_BITS[sector]) !== 0;
  }

  /** Record which sector needs an asset so off-sector GLBs can stream in later. */
  private registerSectorAsset(key: V4AssetKey, sector: V4Sector): void {
    let keys = this.assetSectorKeys.get(sector);
    if (keys === undefined) {
      keys = new Set<V4AssetKey>();
      this.assetSectorKeys.set(sector, keys);
    }
    keys.add(key);
  }

  /** Fetch every not-yet-requested asset belonging to `sector`. */
  private requestSectorAssets(sector: V4Sector): void {
    const keys = this.assetSectorKeys.get(sector);
    if (keys === undefined) return;
    for (const key of keys) {
      if (this.requestedAssets.has(key)) continue;
      this.requestedAssets.add(key);
      void this.cache.load(key);
    }
  }

  private requestMaskAssets(mask: number): void {
    for (const sector of Object.keys(SECTOR_BITS) as V4Sector[]) {
      if ((mask & SECTOR_BITS[sector]) !== 0) this.requestSectorAssets(sector);
    }
  }

  /** Nearest sector (by checkpoint) that still has unrequested assets. */
  private nearestPendingSector(): V4Sector | null {
    const nearestBySector = new Map<V4Sector, number>();
    for (const checkpoint of Object.values(this.anchors.checkpoints)) {
      const sector = classifyV4Sector(checkpoint);
      const dx = checkpoint.x - this.lastPos.x;
      const dz = checkpoint.z - this.lastPos.z;
      const distSq = dx * dx + dz * dz;
      const prev = nearestBySector.get(sector);
      if (prev === undefined || distSq < prev) nearestBySector.set(sector, distSq);
    }
    let pick: V4Sector | null = null;
    let pickDist = Number.POSITIVE_INFINITY;
    for (const sector of Object.keys(SECTOR_BITS) as V4Sector[]) {
      const keys = this.assetSectorKeys.get(sector);
      if (keys === undefined) continue;
      let pending = false;
      for (const key of keys) {
        if (!this.requestedAssets.has(key)) {
          pending = true;
          break;
        }
      }
      if (!pending) continue;
      const distSq = nearestBySector.get(sector) ?? Number.POSITIVE_INFINITY;
      if (distSq < pickDist) {
        pickDist = distSq;
        pick = sector;
      }
    }
    return pick;
  }

  /** Idle prefetch: after boot settles, stream remaining sectors one idle slice at a time. */
  private scheduleIdlePrefetch(): void {
    if (this.disposed || this.idlePrefetchStarted) return;
    if (this.nearestPendingSector() === null) return;
    this.idlePrefetchStarted = true;
    this.idlePrefetchTimer = setTimeout(() => {
      this.idlePrefetchTimer = null;
      this.runIdlePrefetchSlice();
    }, IDLE_PREFETCH_DELAY_MS);
  }

  private runIdlePrefetchSlice(): void {
    if (this.disposed) return;
    const sector = this.nearestPendingSector();
    if (sector === null) return;
    this.requestSectorAssets(sector);
    if (this.nearestPendingSector() === null) return;
    if (
      typeof window !== 'undefined' &&
      typeof window.requestIdleCallback === 'function'
    ) {
      this.idlePrefetchHandle = window.requestIdleCallback(
        () => {
          this.idlePrefetchHandle = null;
          this.runIdlePrefetchSlice();
        },
        { timeout: 1500 }
      );
    } else {
      this.idlePrefetchTimer = setTimeout(() => {
        this.idlePrefetchTimer = null;
        this.runIdlePrefetchSlice();
      }, 400);
    }
  }

  private seedWorldVisuals(): void {
    for (const [doorId, pos] of Object.entries(this.anchors.doors)) {
      const group = new THREE.Group();
      group.name = `v4_door_${doorId}`;
      group.position.set(pos.x, pos.y, pos.z);
      // Boundary door frames (`security_door_frame.glb`) are authored 2.92 m tall;
      // scale Y on hub/branch openings to seat flush against the 3.20 m wall lintels (0 extra draws).
      if (BOUNDARY_DOOR_SECTORS[doorId] !== undefined) {
        group.scale.y = 3.2 / 2.92;
      }
      this.worldGroup.add(group);
      const doorSector = classifyV4Sector(pos);
      const doorBoundary = BOUNDARY_DOOR_SECTORS[doorId];
      if (doorBoundary !== undefined) {
        this.registerSectorAsset('security_door_frame', doorBoundary[0]);
        this.registerSectorAsset('security_door_frame', doorBoundary[1]);
        this.registerSectorAsset('security_door_leaf', doorBoundary[0]);
        this.registerSectorAsset('security_door_leaf', doorBoundary[1]);
      } else {
        this.registerSectorAsset('security_door_frame', doorSector);
        this.registerSectorAsset('security_door_leaf', doorSector);
      }
      this.doorVisuals.set(doorId, {
        group,
        sector: doorSector,
        frame: null,
        frameNodes: null,
        left: null,
        right: null,
        frameRequested: false,
        leafRequested: false,
        prevProgress: 0,
        currProgress: 0,
        lastRenderedProgress: -1
      });
    }
    for (const def of V4_ROOMS) {
      const pos = this.anchors.objectives[def.id];
      if (pos === undefined) continue;
      const key = objectiveAssetKey(def.archetype);
      const group = new THREE.Group();
      group.name = `v4_obj_${def.id}`;
      group.position.set(pos.x, pos.y, pos.z);
      this.worldGroup.add(group);
      const objectiveSector = classifyV4Sector(pos);
      this.objectiveVisuals.set(def.id, {
        group,
        key,
        sector: objectiveSector,
        loaded: false,
        model: null,
        nodes: null
      });
      if (key !== null) this.registerSectorAsset(key, objectiveSector);
    }
    for (const threat of this.controller.threats) {
      const pos = this.anchors.threats[threat.id];
      if (pos === undefined) continue;
      const key: V4AssetKey =
        threat.kind === 'camera'
          ? 'security_camera'
          : threat.kind === 'turret'
            ? 'wall_turret'
            : threat.kind === 'laser'
              ? 'laser_emitter'
              : 'fuse_cell';
      const group = new THREE.Group();
      group.name = `v4_threat_${threat.id}`;
      group.position.set(pos.x, pos.y, pos.z);
      let cone: THREE.Mesh | null = null;
      let coneMat: THREE.MeshBasicMaterial | null = null;
      if (threat.kind === 'camera') {
        coneMat = new THREE.MeshBasicMaterial({
          color: 0x22ee77,
          transparent: true,
          opacity: 0.14,
          depthWrite: false,
          side: THREE.DoubleSide
        });
        this.sharedMats.push(coneMat);
        cone = new THREE.Mesh(this.coneGeo, coneMat);
        cone.castShadow = false;
        cone.receiveShadow = false;
        cone.rotation.x = 0.28;
        group.add(cone);
      }
      let beam: THREE.Mesh | null = null;
      if (threat.kind === 'laser') {
        beam = new THREE.Mesh(this.beamGeo, this.beamMat);
        // Share exact beam width with V4MissionController hit detection (single source of truth).
        beam.scale.x = laserHalfWidthOf(threat.id) / DEFAULT_LASER_HALF_WIDTH;
        beam.castShadow = false;
        beam.receiveShadow = false;
        group.add(beam);
      }
      this.worldGroup.add(group);
      const threatSector = classifyV4Sector(pos);
      this.registerSectorAsset(key, threatSector);
      this.threatVisuals.set(threat.id, {
        group,
        key,
        sector: threatSector,
        loaded: false,
        model: null,
        nodes: null,
        cone,
        coneMat,
        beam,
        prevAngle: threat.angle,
        currAngle: threat.angle,
        detection: threat.detection,
        disabled: threat.disabled,
        active: threat.active,
        lastConeBand: -1,
        lastRenderedAngle: Number.NaN,
        lastRenderedDetection: -1,
        lastRenderedDisabled: false
      });
    }
    this.updateVisibleSectors(this.lastPos, this.hasLastCameraEye ? this.lastCameraEyeScratch : null);
    this.syncPickups();
    this.scheduleIdlePrefetch();
  }

  private syncPickups(): void {
    const alive = this.aliveScratch;
    alive.clear();
    for (let i = 0; i < this.controller.pickups.length; i += 1) {
      const p = this.controller.pickups[i]!;
      alive.add(p.id);
      let vis = this.pickupVisuals.get(p.id);
      if (vis === undefined) {
        const group = new THREE.Group();
        group.name = `v4_pk_${p.id}`;
        group.position.set(p.x, p.y, p.z);
        group.rotation.y = p.yaw;
        const placeholder = new THREE.Mesh(this.placeholderGeo, this.placeholderMat);
        placeholder.position.y = 0.09;
        placeholder.castShadow = false;
        placeholder.receiveShadow = false;
        group.add(placeholder);
        this.worldGroup.add(group);
        const key = resolvePickupAssetKey(p);
        const pickupSector = classifyV4Sector(p);
        this.registerSectorAsset(key, pickupSector);
        vis = {
          group,
          kind: p.kind,
          key,
          sector: pickupSector,
          baseY: p.y,
          baseYaw: p.yaw,
          bob: p.kind === 'keycard' || p.kind === 'utility',
          placeholder,
          modelLoaded: false
        };
        this.pickupVisuals.set(p.id, vis);
        this.ringDirty = true;
      }
      if (!vis.modelLoaded && this.cache.isSettled(vis.key)) {
        const inst = this.cache.spawnInstance(vis.key);
        if (inst !== null) {
          if (vis.placeholder !== null) {
            vis.group.remove(vis.placeholder);
            vis.placeholder = null;
          }
          if (vis.bob) inst.position.y = 0.25;
          vis.group.add(inst);
        }
        vis.modelLoaded = true;
      }
      const visible = this.isSectorVisible(vis.sector);
      if (visible) this.requestSectorAssets(vis.sector);
      vis.group.visible = visible;
    }
    for (const [id, vis] of this.pickupVisuals) {
      if (alive.has(id)) continue;
      vis.group.removeFromParent();
      vis.group.clear();
      this.pickupVisuals.delete(id);
      this.ringDirty = true;
    }
    if (this.ringDirty) {
      this.syncPickupRings();
    }
  }

  private syncPickupRings(): void {
    let count = 0;
    for (const vis of this.pickupVisuals.values()) {
      if (!this.isSectorVisible(vis.sector) || count >= MAX_PICKUP_RINGS) continue;
      this.ringPosScratch.set(vis.group.position.x, vis.baseY + 0.015, vis.group.position.z);
      this.ringMatrixScratch.compose(this.ringPosScratch, this.ringQuatScratch, this.ringScaleScratch);
      this.ringInstanced.setMatrixAt(count, this.ringMatrixScratch);
      this.ringColorScratch.setHex(PICKUP_RING_COLORS[vis.kind]);
      this.ringInstanced.setColorAt(count, this.ringColorScratch);
      count += 1;
    }
    this.ringInstanced.count = count;
    this.ringInstanced.visible = count > 0;
    if (count > 0) {
      this.ringInstanced.instanceMatrix.clearUpdateRanges();
      this.ringInstanced.instanceMatrix.addUpdateRange(0, count * 16);
      this.ringInstanced.instanceMatrix.needsUpdate = true;
      if (this.ringInstanced.instanceColor !== null) {
        this.ringInstanced.instanceColor.clearUpdateRanges();
        this.ringInstanced.instanceColor.addUpdateRange(0, count * 3);
        this.ringInstanced.instanceColor.needsUpdate = true;
      }
    }
    this.ringDirty = false;
  }

  private syncDoors(): void {
    for (const [id, vis] of this.doorVisuals) {
      const state = this.controller.doors[id];
      if (state === undefined) continue;
      const boundary = BOUNDARY_DOOR_SECTORS[id];
      const visible =
        boundary !== undefined
          ? this.isSectorVisible(boundary[0]) || this.isSectorVisible(boundary[1])
          : this.isSectorVisible(vis.sector);
      vis.group.visible = visible;
      if (!visible) continue;
      this.requestSectorAssets(vis.sector);
      if (!vis.frameRequested && this.cache.isSettled('security_door_frame')) {
        vis.frameRequested = true;
        vis.frame = this.cache.spawnInstance('security_door_frame', {
          cloneEmissiveNodes: EMISSIVE_CLONE_NODES,
          clonedMaterialsOut: this.clonedMats
        });
        if (vis.frame !== null) {
          vis.group.add(vis.frame);
          vis.frameNodes = cacheObjectiveNodes(vis.frame);
        }
      }
      if (!vis.leafRequested && this.cache.isSettled('security_door_leaf')) {
        vis.leafRequested = true;
        vis.left = this.cache.spawnInstance('security_door_leaf');
        vis.right = this.cache.spawnInstance('security_door_leaf');
        if (vis.left !== null) {
          const leftAnchor = new THREE.Group();
          leftAnchor.position.x = -1.1;
          leftAnchor.add(vis.left);
          vis.group.add(leftAnchor);
        }
        if (vis.right !== null) {
          const rightAnchor = new THREE.Group();
          rightAnchor.position.x = 1.1;
          vis.right.rotation.y = Math.PI;
          rightAnchor.add(vis.right);
          vis.group.add(rightAnchor);
        }
        vis.lastRenderedProgress = -1;
      }
      const isExternallyOpen = this.externalOpenDoors.has(id);
      const effectiveProgress = isExternallyOpen ? 1 : state.progress;
      const effectiveStatus = isExternallyOpen ? 'open' : state.status;
      vis.prevProgress = isExternallyOpen ? 1 : vis.currProgress;
      vis.currProgress = effectiveProgress;
      if (
        vis.left !== null &&
        (vis.lastRenderedProgress < 0 || (Math.abs(effectiveProgress - vis.lastRenderedProgress) > 1e-4 && isExternallyOpen))
      ) {
        vis.lastRenderedProgress = effectiveProgress;
        applyDoorProgress(vis.left, vis.right, effectiveProgress);
      }
      if (vis.frameNodes !== null) {
        applyCachedObjectiveStatus(
          vis.frameNodes,
          effectiveStatus === 'locked' ? 'locked' : effectiveStatus === 'open' ? 'done' : 'active'
        );
      }
    }
  }

  private syncObjectives(): void {
    for (const [id, vis] of this.objectiveVisuals) {
      const visible = this.isSectorVisible(vis.sector);
      vis.group.visible = visible;
      if (visible) this.requestSectorAssets(vis.sector);
      if (vis.key !== null && !vis.loaded && this.cache.isSettled(vis.key)) {
        vis.loaded = true;
        vis.model = this.cache.spawnInstance(vis.key, {
          cloneEmissiveNodes: EMISSIVE_CLONE_NODES,
          clonedMaterialsOut: this.clonedMats
        });
        if (vis.model !== null) {
          vis.group.add(vis.model);
          vis.nodes = cacheObjectiveNodes(vis.model);
        }
      }
      if (!visible) continue;
      const done = this.controller.rooms[id]?.completed === true;
      const active = this.controller.activeRoomId === id;
      if (vis.nodes !== null) {
        applyCachedObjectiveStatus(vis.nodes, done ? 'done' : active ? 'active' : 'locked');
      }
    }
  }

  private syncThreats(): void {
    for (let i = 0; i < this.controller.threats.length; i += 1) {
      const threat = this.controller.threats[i]!;
      const vis = this.threatVisuals.get(threat.id);
      if (vis === undefined) continue;
      const visible = this.isSectorVisible(vis.sector);
      vis.group.visible = visible;
      if (visible) this.requestSectorAssets(vis.sector);
      if (!vis.loaded && this.cache.isSettled(vis.key)) {
        vis.loaded = true;
        vis.model = this.cache.spawnInstance(vis.key, {
          cloneEmissiveNodes: EMISSIVE_CLONE_NODES,
          clonedMaterialsOut: this.clonedMats
        });
        if (vis.model !== null) {
          vis.group.add(vis.model);
          vis.nodes = cacheThreatNodes(vis.model);
          vis.lastRenderedAngle = Number.NaN;
        }
      }
      vis.prevAngle = vis.currAngle;
      vis.currAngle = threat.angle;
      vis.detection = threat.detection;
      vis.disabled = threat.disabled;
      vis.active = threat.active;
      if (!visible) continue;
      if (vis.nodes !== null) {
        if (
          Math.abs(threat.angle - vis.lastRenderedAngle) > 1e-5 ||
          threat.detection !== vis.lastRenderedDetection ||
          threat.disabled !== vis.lastRenderedDisabled
        ) {
          applyCachedCameraThreat(vis.nodes, threat.angle, threat.detection, threat.disabled);
          vis.lastRenderedAngle = threat.angle;
          vis.lastRenderedDetection = threat.detection;
          vis.lastRenderedDisabled = threat.disabled;
        }
      }
      if (vis.cone !== null && vis.coneMat !== null) {
        vis.cone.visible = !threat.disabled;
        const band: 0 | 1 | 2 = threat.detection >= 0.7 ? 2 : threat.detection >= 0.25 ? 1 : 0;
        if (vis.lastConeBand !== band) {
          vis.lastConeBand = band;
          vis.coneMat.color.setHex(band === 2 ? 0xff3322 : band === 1 ? 0xffaa18 : 0x22ee77);
        }
      }
      if (vis.beam !== null) {
        vis.beam.visible = !threat.disabled && threat.active;
      }
    }
  }
}
