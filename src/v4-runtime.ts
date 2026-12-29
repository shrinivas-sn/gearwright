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
  DEFAULT_V4_ANCHORS,
  V4MissionController,
  type V4SpatialAnchors
} from './gameplay/v4-mission-controller.ts';
import {
  applyCameraThreat,
  applyDoorProgress,
  applyObjectiveStatus,
  createCharacterGearSyncState,
  syncCharacterGear,
  V4_BACKPACK_ASSET_KEYS,
  V4_WEAPON_ASSET_KEYS,
  V4AssetCache,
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
  readonly onWeaponSlotSelect?: (slot: WeaponSlot) => void;
  readonly onLegacyWeaponVisible?: (visible: boolean) => void;
  readonly anchors?: V4SpatialAnchors;
}

interface PickupVisual {
  readonly group: THREE.Group;
  readonly ring: THREE.Mesh;
  readonly key: V4AssetKey;
  readonly baseY: number;
  readonly bob: boolean;
  placeholder: THREE.Mesh | null;
  modelLoaded: boolean;
}

interface DoorVisual {
  readonly group: THREE.Group;
  frame: THREE.Object3D | null;
  left: THREE.Object3D | null;
  right: THREE.Object3D | null;
  frameRequested: boolean;
  leafRequested: boolean;
}

interface ObjectiveVisual {
  readonly group: THREE.Group;
  readonly key: V4AssetKey | null;
  loaded: boolean;
  model: THREE.Object3D | null;
}

interface ThreatVisual {
  readonly group: THREE.Group;
  readonly key: V4AssetKey;
  loaded: boolean;
  model: THREE.Object3D | null;
  readonly cone: THREE.Mesh | null;
  readonly beam: THREE.Mesh | null;
}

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
  private readonly ringGeo: THREE.RingGeometry;
  private readonly placeholderGeo: THREE.BoxGeometry;
  private readonly ringMats = new Map<PickupKind, THREE.MeshBasicMaterial>();
  private readonly coneGeo: THREE.ConeGeometry;
  private readonly beamGeo: THREE.BoxGeometry;
  private readonly beamMat: THREE.MeshBasicMaterial;
  private readonly placeholderMat: THREE.MeshStandardMaterial;

  private drawerOpen = false;
  private elapsed = 0;
  private lastPos: Vec3 = { x: -4.5, y: 0.02, z: 12.0 };
  private lastYaw = 0;
  private disposed = false;

  constructor(options: V4RuntimeOptions) {
    this.options = options;
    this.anchors = options.anchors ?? DEFAULT_V4_ANCHORS;
    this.worldGroup.name = 'v4_world';
    this.controller = new V4MissionController({ anchors: this.anchors });

    this.ringGeo = new THREE.RingGeometry(0.24, 0.32, 16);
    this.ringGeo.rotateX(-Math.PI / 2);
    this.placeholderGeo = new THREE.BoxGeometry(0.22, 0.14, 0.22);
    this.coneGeo = new THREE.ConeGeometry(2.2, 6.2, 16, 1, true);
    this.coneGeo.rotateX(Math.PI / 2);
    this.coneGeo.translate(0, 0, -3.1);
    this.beamGeo = new THREE.BoxGeometry(4.2, 0.045, 0.045);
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
    this.sharedMats.push(this.beamMat, this.placeholderMat);

    this.hud = new V4Hud(options.container);
    this.drawer = new InventoryDrawer(options.container, {
      bindGlobalKeys: false,
      onPickup: (id) => {
        this.controller.pickup(id, this.dropAtSafePose());
        this.syncDrawer();
      },
      onEquipSlot: (slot) => {
        this.controller.equipSlot(slot);
        this.options.onWeaponSlotSelect?.(slot);
        this.syncDrawer();
      },
      onDropWeapon: (slot) => {
        this.controller.dropWeapon(slot, this.dropAtSafePose());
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

  /** Step simulation, GLTF mounts, doors, threats, sockets, HUD & drawer. */
  step(
    dt: number,
    playerPos: Vec3,
    playerYaw: number,
    stance: Stance,
    impacts?: ReadonlyArray<V4ImpactPoint>,
    ceilingBlocked = false
  ): { resetTo?: Vec3 } {
    if (this.disposed) return {};
    this.elapsed += Math.min(Math.max(dt, 0), 0.25);
    this.lastPos = { x: playerPos.x, y: playerPos.y, z: playerPos.z };
    this.lastYaw = playerYaw;

    // Map live bullet impacts to shootable threats (cameras, fuse latches, turrets).
    const bulletHits: Array<{ threatId: string; damage: number }> = [];
    if (impacts !== undefined && impacts.length > 0) {
      for (const hit of impacts) {
        for (const threat of this.controller.threats) {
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

    this.syncPickups();
    this.syncDoors();
    this.syncObjectives();
    this.syncThreats();

    const gearTarget = this.options.getGearMountTarget();
    if (gearTarget !== null) {
      syncCharacterGear(gearTarget, this.controller.loadout, this.cache, this.gearSync);
    }
    const active = this.controller.loadout.activeSlot;
    const hasV4Weapon = active !== null && this.controller.loadout.slots[active] !== null;
    this.options.onLegacyWeaponVisible?.(!hasV4Weapon);

    const snap = this.controller.hudSnapshot(playerPos);
    const activeDef = V4_ROOMS.find((r) => r.id === snap.activeRoomId) ?? V4_ROOMS[0]!;
    const roomDone = this.controller.rooms[activeDef.id]?.completed === true;
    const inThreatRoom = this.controller.threats.some((t) => t.roomId === activeDef.id && !t.disabled);

    this.hud.step(dt);
    this.hud.update({
      roomId: activeDef.id,
      roomTitle: activeDef.title,
      roomBrief: activeDef.briefLine,
      archetype: activeDef.archetype,
      roomComplete: roomDone,
      stance,
      inThreatRoom,
      detection01: snap.maxDetection01,
      integrity: snap.integrity,
      nearbyPrompt: snap.nearbyPrompt ?? '',
      ceilingBlocked
    });
    if (this.drawerOpen) this.syncDrawer();

    return outcome.resetTo ? { resetTo: outcome.resetTo } : {};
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
        this.options.onWeaponSlotSelect?.(slot);
        this.syncDrawer();
        return true;
      }
      if (code === 'KeyG' && this.controller.loadout.activeSlot !== null) {
        this.controller.dropWeapon(this.controller.loadout.activeSlot, this.dropAtSafePose());
        this.syncDrawer();
        return true;
      }
      if (code === 'KeyE') {
        const near = this.controller.findNearbyPickups(this.lastPos, 2.4)[0];
        if (near !== undefined) {
          this.controller.pickup(near.id, this.dropAtSafePose());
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
      const near = this.controller.findNearbyPickups(this.lastPos, 2.4)[0];
      if (near !== undefined) {
        this.controller.pickup(near.id, this.dropAtSafePose());
        return true;
      }
      const res = this.controller.interactObjective(this.lastPos);
      if (res.roomCompleted !== undefined) return true;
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
    this.hud.dispose();
    this.drawer.dispose();
    this.worldGroup.removeFromParent();
    this.worldGroup.clear();
    for (const g of this.sharedGeoms) g.dispose();
    for (const m of this.sharedMats) m.dispose();
    for (const m of this.ringMats.values()) m.dispose();
    this.ringMats.clear();
    this.pickupVisuals.clear();
    this.doorVisuals.clear();
    this.objectiveVisuals.clear();
    this.threatVisuals.clear();
    this.cache.dispose();
  }

  private syncDrawer(): void {
    this.drawer.update({
      open: this.drawerOpen,
      loadout: this.controller.loadout,
      nearby: this.controller.findNearbyPickups(this.lastPos, 2.4),
      weaponNameOf: (id) => WEAPON_NAME_MAP.get(id) ?? formatDefLabel(id)
    });
  }

  private seedWorldVisuals(): void {
    for (const [doorId, pos] of Object.entries(this.anchors.doors)) {
      const group = new THREE.Group();
      group.name = `v4_door_${doorId}`;
      group.position.set(pos.x, pos.y, pos.z);
      this.worldGroup.add(group);
      this.doorVisuals.set(doorId, { group, frame: null, left: null, right: null, frameRequested: false, leafRequested: false });
      void this.cache.load('security_door_frame');
      void this.cache.load('security_door_leaf');
    }
    for (const def of V4_ROOMS) {
      const pos = this.anchors.objectives[def.id];
      if (pos === undefined) continue;
      const key = objectiveAssetKey(def.archetype);
      const group = new THREE.Group();
      group.name = `v4_obj_${def.id}`;
      group.position.set(pos.x, pos.y, pos.z);
      this.worldGroup.add(group);
      this.objectiveVisuals.set(def.id, { group, key, loaded: false, model: null });
      if (key !== null) void this.cache.load(key);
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
      if (threat.kind === 'camera') {
        const mat = new THREE.MeshBasicMaterial({
          color: 0x22ee77,
          transparent: true,
          opacity: 0.14,
          depthWrite: false,
          side: THREE.DoubleSide
        });
        this.sharedMats.push(mat);
        cone = new THREE.Mesh(this.coneGeo, mat);
        cone.castShadow = false;
        cone.receiveShadow = false;
        cone.rotation.x = 0.28;
        group.add(cone);
      }
      let beam: THREE.Mesh | null = null;
      if (threat.kind === 'laser') {
        beam = new THREE.Mesh(this.beamGeo, this.beamMat);
        beam.castShadow = false;
        beam.receiveShadow = false;
        group.add(beam);
      }
      this.worldGroup.add(group);
      this.threatVisuals.set(threat.id, { group, key, loaded: false, model: null, cone, beam });
      void this.cache.load(key);
    }
    this.syncPickups();
  }

  private ringMaterialOf(kind: PickupKind): THREE.MeshBasicMaterial {
    let mat = this.ringMats.get(kind);
    if (mat === undefined) {
      mat = new THREE.MeshBasicMaterial({
        color: PICKUP_RING_COLORS[kind],
        transparent: true,
        opacity: 0.72,
        side: THREE.DoubleSide
      });
      this.ringMats.set(kind, mat);
    }
    return mat;
  }

  private syncPickups(): void {
    const alive = new Set<string>();
    for (const p of this.controller.pickups) {
      alive.add(p.id);
      let vis = this.pickupVisuals.get(p.id);
      if (vis === undefined) {
        const group = new THREE.Group();
        group.name = `v4_pk_${p.id}`;
        group.position.set(p.x, p.y, p.z);
        group.rotation.y = p.yaw;
        const ring = new THREE.Mesh(this.ringGeo, this.ringMaterialOf(p.kind));
        ring.position.y = 0.015;
        ring.castShadow = false;
        ring.receiveShadow = false;
        const placeholder = new THREE.Mesh(this.placeholderGeo, this.placeholderMat);
        placeholder.position.y = 0.09;
        placeholder.castShadow = false;
        placeholder.receiveShadow = false;
        group.add(ring, placeholder);
        this.worldGroup.add(group);
        const key = resolvePickupAssetKey(p);
        vis = {
          group,
          ring,
          key,
          baseY: p.y,
          bob: p.kind === 'keycard' || p.kind === 'utility',
          placeholder,
          modelLoaded: false
        };
        this.pickupVisuals.set(p.id, vis);
        void this.cache.load(key);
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
      if (vis.bob) {
        vis.group.rotation.y = p.yaw + this.elapsed * 0.9;
        vis.group.position.y = vis.baseY + Math.sin(this.elapsed * 2.4) * 0.05;
      }
    }
    for (const [id, vis] of this.pickupVisuals) {
      if (alive.has(id)) continue;
      vis.group.removeFromParent();
      vis.group.clear();
      this.pickupVisuals.delete(id);
    }
  }

  private syncDoors(): void {
    for (const [id, vis] of this.doorVisuals) {
      const state = this.controller.doors[id];
      if (state === undefined) continue;
      if (!vis.frameRequested && this.cache.isSettled('security_door_frame')) {
        vis.frameRequested = true;
        vis.frame = this.cache.spawnInstance('security_door_frame', { cloneEmissiveNodes: EMISSIVE_CLONE_NODES });
        if (vis.frame !== null) vis.group.add(vis.frame);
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
      }
      applyDoorProgress(vis.left, vis.right, state.progress);
      applyObjectiveStatus(vis.frame, state.status === 'locked' ? 'locked' : state.status === 'open' ? 'done' : 'active');
    }
  }

  private syncObjectives(): void {
    for (const [id, vis] of this.objectiveVisuals) {
      if (vis.key !== null && !vis.loaded && this.cache.isSettled(vis.key)) {
        vis.loaded = true;
        vis.model = this.cache.spawnInstance(vis.key, { cloneEmissiveNodes: EMISSIVE_CLONE_NODES });
        if (vis.model !== null) vis.group.add(vis.model);
      }
      const done = this.controller.rooms[id]?.completed === true;
      const active = this.controller.activeRoomId === id;
      applyObjectiveStatus(vis.model, done ? 'done' : active ? 'active' : 'locked');
    }
  }

  private syncThreats(): void {
    for (const threat of this.controller.threats) {
      const vis = this.threatVisuals.get(threat.id);
      if (vis === undefined) continue;
      if (!vis.loaded && this.cache.isSettled(vis.key)) {
        vis.loaded = true;
        vis.model = this.cache.spawnInstance(vis.key, { cloneEmissiveNodes: EMISSIVE_CLONE_NODES });
        if (vis.model !== null) vis.group.add(vis.model);
      }
      applyCameraThreat(vis.model, threat.angle, threat.detection, threat.disabled);
      if (vis.cone !== null) {
        vis.cone.visible = !threat.disabled;
        vis.cone.rotation.y = threat.angle;
        const mat = vis.cone.material as THREE.MeshBasicMaterial;
        mat.color.setHex(threat.detection >= 0.7 ? 0xff3322 : threat.detection >= 0.25 ? 0xffaa18 : 0x22ee77);
      }
      if (vis.beam !== null) {
        vis.beam.visible = !threat.disabled && threat.active;
      }
    }
  }
}
