/**
 * L2 — lean IGI-style mission, pickup, door & tactical threat orchestrator.
 * Pure headless runtime (zero DOM, zero Three.js) built on L1 loadout + room-objectives.
 */

import type { Vec3 } from '../core/vec3.ts';
import { V4_INITIAL_PICKUPS, V4_ROOMS, V4_THREATS } from '../data/v4-sectors.ts';
import {
  createDefaultLoadout,
  dropItemOrWeapon,
  formatDefLabel,
  pickupWorldItem,
  switchSlot,
  type DropPose,
  type LoadoutState,
  type PickupFailure,
  type WeaponSlot,
  type WorldPickup
} from '../game-state/loadout.ts';
import {
  createSectorState,
  stepRoomState,
  type DoorState,
  type RoomObjectiveDef,
  type SectorState,
  type ThreatState
} from '../game-state/room-objectives.ts';
import type { SavedPlayerState, SavedRoomMap, SavedStance } from '../game-state/save-codec.ts';

export const STANCE_STEALTH_FACTOR: Readonly<Record<SavedStance, number>> = {
  stand: 1.0,
  crouch: 0.55,
  prone: 0.25
};

/** Grace delay out of damage/detection before passive suit integrity regeneration starts (s). */
export const INTEGRITY_REGEN_DELAY_SEC = 4.0;
/** Passive integrity regeneration rate once out of combat (HP/s). */
export const INTEGRITY_REGEN_PER_SEC = 12.0;

export interface V4WallBox {
  readonly min: Vec3;
  readonly max: Vec3;
}

export interface V4SpatialAnchors {
  readonly objectives: Readonly<Record<string, Vec3>>;
  readonly doors: Readonly<Record<string, Vec3>>;
  readonly threats: Readonly<Record<string, Vec3>>;
  readonly checkpoints: Readonly<Record<string, Vec3>>;
  readonly enclosureWalls?: ReadonlyArray<V4WallBox>;
}

/** Default laser beam half-width (m), shared between hit detection and `v4-runtime.ts` visuals. */
export const DEFAULT_LASER_HALF_WIDTH = 2.1;

/** Per-threat laser beam half-width (m), shared with `v4-runtime.ts` visuals (single source of truth). */
export const V4_LASER_HALF_WIDTHS: Readonly<Record<string, number>> = {
  'laser/s2-mid': DEFAULT_LASER_HALF_WIDTH,
  'laser/s4-core': 1.08
};

export function laserHalfWidthOf(threatId: string): number {
  return V4_LASER_HALF_WIDTHS[threatId] ?? DEFAULT_LASER_HALF_WIDTH;
}

/**
 * Solid eye-height vault enclosure piers (mirrors `S1_VAULT_ENCLOSURE` / `S3_VAULT_ENCLOSURE`
 * colliders with `min.y < 1.5`, skipping overhead lintels above eye height) so threat LOS and
 * reach checks match rendered bulkhead walls headlessly without adding a L2 -> levels import.
 */
export const DEFAULT_V4_ENCLOSURE_WALLS: ReadonlyArray<V4WallBox> = [
  // `door/s1-vault` west and east flanking piers.
  { min: { x: -12.2, y: 0, z: -3.24 }, max: { x: -11.3, y: 3.2, z: -2.76 } },
  { min: { x: -8.7, y: 0, z: -3.24 }, max: { x: -7.8, y: 3.2, z: -2.76 } },
  // `door/s3-vault` west pier, east wing, N-S return wall, and `door/extraction` east wing.
  { min: { x: 16.08, y: 0, z: 27.36 }, max: { x: 16.9, y: 3.2, z: 27.84 } },
  { min: { x: 19.5, y: 0, z: 27.62 }, max: { x: 20.7, y: 3.2, z: 27.88 } },
  { min: { x: 20.22, y: 0, z: 27.88 }, max: { x: 20.7, y: 3.2, z: 28.86 } },
  { min: { x: 23.3, y: 0, z: 28.42 }, max: { x: 24.0, y: 3.2, z: 28.86 } }
];

export const DEFAULT_V4_ANCHORS: V4SpatialAnchors = {
  objectives: {
    // Seated flush on PARTITION_Z_MAX (8.50 m); wall_breaker_panel.glb half-depth is 0.11 m.
    'room/hub-breaker': { x: -4.2, y: 1.1, z: 8.6 },
    'room/s1-valve': { x: -6.0, y: 1.0, z: 0.0 },
    'room/s1-keycard': { x: -1.4, y: 1.1, z: 7.8 },
    'room/s2-stealth': { x: -2.2, y: 2.2, z: 32.8 },
    'room/s3-terminal': { x: 13.6, y: 0.0, z: 21.8 },
    // Seated flush on the floor (supply_crate.glb min.y = 0), clear of cm3-shutoff (21.4, 30.0) and cm3-boiler plinth (z >= 31.5).
    'room/s4-core': { x: 22.8, y: 0.0, z: 30.6 }
  },
  doors: {
    'door/branch-a': { x: -6.0, y: 0, z: 8.25 },
    'door/s1-vault': { x: -10.0, y: 0, z: -3.0 },
    'door/branch-b': { x: 0.0, y: 0, z: 19.75 },
    'door/branch-c': { x: 12.0, y: 0, z: 19.75 },
    'door/s3-vault': { x: 18.2, y: 0, z: 27.6 },
    'door/extraction': { x: 22.0, y: 0, z: 28.6 }
  },
  threats: {
    'cam/s1-entry': { x: -6.0, y: 2.8, z: 6.2 },
    'fuse/s1-gate': { x: -2.0, y: 1.4, z: 7.6 },
    'cam/s2-north': { x: -2.2, y: 2.8, z: 32.8 },
    'laser/s2-mid': { x: 0.0, y: 1.0, z: 27.0 },
    'turret/s3-vault': { x: 15.8, y: 2.0, z: 26.8 },
    'laser/s4-core': { x: 22.0, y: 1.0, z: 29.0 }
  },
  checkpoints: {
    'room/hub-breaker': { x: -4.5, y: 0.02, z: 12.0 },
    'room/s1-valve': { x: -6.0, y: 0.02, z: 6.0 },
    'room/s1-keycard': { x: -6.0, y: 0.02, z: 6.0 },
    'room/s2-stealth': { x: 0.0, y: 0.02, z: 21.8 },
    'room/s3-terminal': { x: 12.0, y: 0.02, z: 21.8 },
    'room/s4-core': { x: 17.6, y: 0.02, z: 29.0 }
  },
  enclosureWalls: DEFAULT_V4_ENCLOSURE_WALLS
};

export interface V4StepInput {
  readonly dt: number;
  readonly playerPos: Vec3;
  readonly stance: SavedStance;
  readonly bulletHits?: ReadonlyArray<{ readonly threatId: string; readonly damage: number }>;
  readonly doorBlockedIds?: ReadonlyArray<string>;
}

export interface V4StepOutcome {
  readonly resetTo?: Vec3;
  readonly unlockedDoorId?: string;
  readonly roomCompleted?: string;
}

export interface V4HudSnapshot {
  readonly version: number;
  readonly activeRoomId: string;
  readonly title: string;
  readonly briefLine: string;
  readonly archetype: RoomObjectiveDef['archetype'] | null;
  readonly objectivePos: Vec3 | null;
  readonly integrity: number;
  readonly maxIntegrity: number;
  readonly maxDetection01: number;
  readonly stealthFactor: number;
  readonly nearbyPrompt: string | null;
  readonly doors: ReadonlyArray<{ readonly id: string; readonly status: DoorState['status']; readonly progress: number }>;
}

export interface V4MissionSave {
  readonly loadout: LoadoutState;
  readonly rooms: SavedRoomMap;
  readonly player?: SavedPlayerState;
}

function distSq(a: Vec3, b: Vec3): number {
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  const dz = a.z - b.z;
  return dx * dx + dy * dy + dz * dz;
}

type MissionSectorId = 'gallery' | 'hub' | 'works' | 'crucible';

const PARTITION_Z = 8.25;
const HUB_NORTH_Z = 20.0;
const WORKS_CRUCIBLE_DIVIDER_X = 8.5;
const DOOR_LEAF_HALF_WIDTH = 1.3;
const BOUNDARY_DOOR_HALF_WIDTH = 1.25;

function sectorOf(pos: Vec3): MissionSectorId {
  if (pos.z < PARTITION_Z) return 'gallery';
  if (pos.z <= HUB_NORTH_Z) return 'hub';
  return pos.x < WORKS_CRUCIBLE_DIVIDER_X ? 'works' : 'crucible';
}

function isFiniteVec3(v: Vec3): boolean {
  return Number.isFinite(v.x) && Number.isFinite(v.y) && Number.isFinite(v.z);
}

/** Returns the X coordinate where segment a->b crosses horizontal plane z = planeZ, or null. */
function segmentCrossXAtZ(a: Vec3, b: Vec3, planeZ: number): number | null {
  if (!Number.isFinite(planeZ) || !isFiniteVec3(a) || !isFiniteVec3(b)) return null;
  const da = a.z - planeZ;
  const db = b.z - planeZ;
  if ((da < 0 && db < 0) || (da > 0 && db > 0)) return null;
  const dz = b.z - a.z;
  if (Math.abs(dz) < 1e-6) return Math.abs(da) < 1e-6 ? (a.x + b.x) * 0.5 : null;
  const t = (planeZ - a.z) / dz;
  if (t < 0 || t > 1) return null;
  return a.x + (b.x - a.x) * t;
}

function segmentCrossesDoorLeaf(a: Vec3, b: Vec3, doorPos: Vec3, halfWidth = DOOR_LEAF_HALF_WIDTH): boolean {
  const x = segmentCrossXAtZ(a, b, doorPos.z);
  if (x === null) return false;
  return Math.abs(x - doorPos.x) <= halfWidth;
}

function isDoorOpen(doors: Readonly<Record<string, DoorState>>, doorId: string): boolean {
  const state = doors[doorId];
  return state !== undefined && state.status !== 'locked';
}

/** 2D XZ slab intersection for segment a->b against solid wall box [min, max]. */
function segmentIntersectsBoxXZ(a: Vec3, b: Vec3, box: V4WallBox): boolean {
  let tMin = 0;
  let tMax = 1;
  const dx = b.x - a.x;
  if (Math.abs(dx) < 1e-8) {
    if (a.x < box.min.x || a.x > box.max.x) return false;
  } else {
    const inv = 1 / dx;
    let t1 = (box.min.x - a.x) * inv;
    let t2 = (box.max.x - a.x) * inv;
    if (t1 > t2) { const tmp = t1; t1 = t2; t2 = tmp; }
    if (t1 > tMin) tMin = t1;
    if (t2 < tMax) tMax = t2;
    if (tMin > tMax) return false;
  }
  const dz = b.z - a.z;
  if (Math.abs(dz) < 1e-8) {
    if (a.z < box.min.z || a.z > box.max.z) return false;
  } else {
    const inv = 1 / dz;
    let t1 = (box.min.z - a.z) * inv;
    let t2 = (box.max.z - a.z) * inv;
    if (t1 > t2) { const tmp = t1; t1 = t2; t2 = tmp; }
    if (t1 > tMin) tMin = t1;
    if (t2 < tMax) tMax = t2;
    if (tMin > tMax) return false;
  }
  return true;
}

function isBlockedByWallOrClosedDoor(
  a: Vec3,
  b: Vec3,
  doors: Readonly<Record<string, DoorState>>,
  doorAnchors: Readonly<Record<string, Vec3>>,
  enclosureWalls: ReadonlyArray<V4WallBox>,
  ignoreDoorId?: string
): boolean {
  // Fail closed on non-finite coordinates so NaN/Infinity never bypasses walls or doors.
  if (!isFiniteVec3(a) || !isFiniteVec3(b)) return true;

  // Solid vault bulkhead enclosure piers (eye-height walls; lintels omitted).
  for (let i = 0; i < enclosureWalls.length; i += 1) {
    const wall = enclosureWalls[i]!;
    if (wall.max.y <= 0.01 || wall.min.y >= 1.5) continue;
    if (segmentIntersectsBoxXZ(a, b, wall)) return true;
  }

  // Any locked door leaf blocks sight, fire, and reach directly across its opening.
  for (const id in doors) {
    if (id === ignoreDoorId) continue;
    const door = doors[id]!;
    if (door.status !== 'locked') continue;
    const anchor = doorAnchors[id];
    if (anchor !== undefined && segmentCrossesDoorLeaf(a, b, anchor)) return true;
  }

  const secA = sectorOf(a);
  const secB = sectorOf(b);
  if (secA === secB) return false;

  // Solid north divider wall between Steam Works and Great Crucible.
  const crossesWorksCrucible =
    (secA === 'works' && secB === 'crucible') || (secA === 'crucible' && secB === 'works');
  if (crossesWorksCrucible) return true;

  // Partition wall between Pressure Gallery and Crucible Hall.
  const crossPartX = segmentCrossXAtZ(a, b, PARTITION_Z);
  if (crossPartX !== null) {
    const doorA = doorAnchors['door/branch-a'];
    const passesOpenA =
      doorA !== undefined &&
      Math.abs(crossPartX - doorA.x) <= BOUNDARY_DOOR_HALF_WIDTH &&
      isDoorOpen(doors, 'door/branch-a');
    if (!passesOpenA) return true;
  }

  // North hub wall separating Crucible Hall from Steam Works / Great Crucible.
  const crossNorthX = segmentCrossXAtZ(a, b, HUB_NORTH_Z);
  if (crossNorthX !== null) {
    const doorB = doorAnchors['door/branch-b'];
    const doorC = doorAnchors['door/branch-c'];
    const passesOpenB =
      doorB !== undefined &&
      Math.abs(crossNorthX - doorB.x) <= BOUNDARY_DOOR_HALF_WIDTH &&
      isDoorOpen(doors, 'door/branch-b');
    const passesOpenC =
      doorC !== undefined &&
      Math.abs(crossNorthX - doorC.x) <= BOUNDARY_DOOR_HALF_WIDTH &&
      isDoorOpen(doors, 'door/branch-c');
    if (!passesOpenB && !passesOpenC) return true;
  }

  return false;
}

function inCameraCone(player: Vec3, threatPos: Vec3, yaw: number, range = 9.0): boolean {
  const dx = player.x - threatPos.x;
  const dz = player.z - threatPos.z;
  const d = Math.hypot(dx, dz);
  if (!(d > 1e-4) || d > range) return false;
  const fx = -Math.sin(yaw);
  const fz = -Math.cos(yaw);
  const dot = (dx * fx + dz * fz) / d;
  return dot >= 0.75;
}

export class V4MissionController {
  private readonly defs: ReadonlyArray<RoomObjectiveDef>;
  private readonly anchors: V4SpatialAnchors;
  private sector: SectorState;
  private _loadout: LoadoutState;
  private _pickups: WorldPickup[];
  private dropSeq = 0;
  private _version = 1;
  private _inventoryVersion = 1;
  private damageCooldownSec = 0;
  private lastStance: SavedStance = 'stand';
  private readonly lastPlayerPos: { x: number; y: number; z: number } = { x: -4.5, y: 0.02, z: 12.0 };
  private readonly detectedScratch: string[] = [];
  private readonly laserHitsScratch: string[] = [];
  private readonly turretHitsScratch: string[] = [];
  private readonly blockedSetScratch = new Set<string>();
  private readonly initialThreatHp: ReadonlyMap<string, number>;

  constructor(options?: {
    defs?: ReadonlyArray<RoomObjectiveDef>;
    pickups?: ReadonlyArray<WorldPickup>;
    threats?: ReadonlyArray<ThreatState>;
    anchors?: V4SpatialAnchors;
    loadout?: LoadoutState;
  }) {
    this.defs = options?.defs ?? V4_ROOMS;
    this.anchors = options?.anchors ?? DEFAULT_V4_ANCHORS;
    const initialThreats = options?.threats ?? V4_THREATS;
    this.initialThreatHp = new Map(initialThreats.map((t) => [t.id, t.hp]));
    this.sector = createSectorState(this.defs, initialThreats, 100);
    this._loadout = options?.loadout ?? createDefaultLoadout();
    this._pickups = (options?.pickups ?? V4_INITIAL_PICKUPS).map((p) => ({ ...p }));
  }

  get version(): number { return this._version; }
  get inventoryVersion(): number { return this._inventoryVersion; }
  get loadout(): LoadoutState { return this._loadout; }
  get pickups(): ReadonlyArray<WorldPickup> { return this._pickups; }
  get activeRoomId(): string { return this.sector.activeRoomId; }
  get integrity(): number { return this.sector.integrity; }
  get doors(): Readonly<Record<string, DoorState>> { return this.sector.doors; }
  get threats(): ReadonlyArray<ThreatState> { return this.sector.threats; }
  get rooms(): SectorState['rooms'] { return this.sector.rooms; }

  step(input: V4StepInput): V4StepOutcome {
    if (isFiniteVec3(input.playerPos)) {
      this.lastPlayerPos.x = input.playerPos.x;
      this.lastPlayerPos.y = input.playerPos.y;
      this.lastPlayerPos.z = input.playerPos.z;
    }
    this.lastStance = input.stance;

    let sectorChanged = false;
    const bulletHits = input.bulletHits;
    if (bulletHits !== undefined && bulletHits.length > 0) {
      for (let i = 0; i < bulletHits.length; i += 1) {
        const hit = bulletHits[i]!;
        const res = stepRoomState(this.sector, this.defs, { type: 'threat_hit', threatId: hit.threatId, damage: hit.damage });
        if (res.state !== this.sector) {
          this.sector = res.state;
          sectorChanged = true;
        }
      }
    }

    const blockedSet = this.blockedSetScratch;
    blockedSet.clear();
    const blockedIds = input.doorBlockedIds;
    if (blockedIds !== undefined) {
      for (let i = 0; i < blockedIds.length; i += 1) blockedSet.add(blockedIds[i]!);
    }
    for (const id in this.sector.doors) {
      const door = this.sector.doors[id]!;
      if (door.status !== 'closing') continue;
      const doorPos = this.anchors.doors[door.id];
      const inside = doorPos !== undefined && Math.abs(input.playerPos.x - doorPos.x) < 1.25 && Math.abs(input.playerPos.z - doorPos.z) < 0.75;
      if (inside || blockedSet.has(door.id)) {
        const next = stepRoomState(this.sector, this.defs, { type: 'door_signal', doorId: door.id, signal: 'closeBlocked' }).state;
        if (next !== this.sector) {
          this.sector = next;
          sectorChanged = true;
        }
      }
    }

    const detected = this.detectedScratch;
    const laserHits = this.laserHitsScratch;
    const turretHits = this.turretHitsScratch;
    detected.length = 0;
    laserHits.length = 0;
    turretHits.length = 0;
    const threats = this.sector.threats;
    for (let i = 0; i < threats.length; i += 1) {
      const t = threats[i]!;
      if (t.disabled) continue;
      const pos = this.anchors.threats[t.id];
      if (pos === undefined) continue;
      if (isBlockedByWallOrClosedDoor(input.playerPos, pos, this.sector.doors, this.anchors.doors, this.anchors.enclosureWalls ?? DEFAULT_V4_ENCLOSURE_WALLS)) {
        continue;
      }
      if (t.kind === 'camera' && inCameraCone(input.playerPos, pos, t.angle)) detected.push(t.id);
      if (t.kind === 'laser' && Math.abs(input.playerPos.x - pos.x) <= laserHalfWidthOf(t.id) && Math.abs(input.playerPos.z - pos.z) < 0.5 && input.stance !== 'prone') {
        laserHits.push(t.id);
      }
      if (t.kind === 'turret' && distSq(input.playerPos, pos) < 8 * 8) turretHits.push(t.id);
    }

    const prevSector = this.sector;
    const prevIntegrity = prevSector.integrity;
    const ticked = stepRoomState(this.sector, this.defs, {
      type: 'tick',
      dt: input.dt,
      detectedThreatIds: detected,
      laserHitIds: laserHits,
      turretHitIds: turretHits,
      stealthFactor: STANCE_STEALTH_FACTOR[input.stance]
    });
    if (ticked.state !== prevSector) {
      this.sector = ticked.state;
      sectorChanged = true;
    }

    if (ticked.checkpointTriggered) {
      this.damageCooldownSec = 0;
      let restoredAnyHp = false;
      const restoredThreats = this.sector.threats.map((threat) => {
        if (threat.disabled || threat.hp > 0) return threat;
        const baseHp = this.initialThreatHp.get(threat.id);
        if (baseHp === undefined || baseHp <= 0) return threat;
        restoredAnyHp = true;
        return { ...threat, hp: baseHp };
      });
      if (restoredAnyHp) {
        this.sector = { ...this.sector, threats: restoredThreats };
        sectorChanged = true;
      }
      if (sectorChanged) this._version += 1;
      const resetTo = this.anchors.checkpoints[this.sector.activeRoomId] ?? { x: -4.5, y: 0.02, z: 12.0 };
      this.lastPlayerPos.x = resetTo.x;
      this.lastPlayerPos.y = resetTo.y;
      this.lastPlayerPos.z = resetTo.z;
      return { resetTo: { ...resetTo } };
    }

    // Lasers only count as active threat when they actually deal damage (integrity < prevIntegrity),
    // so standing safely in a pulsed-OFF laser gap does not stall integrity regeneration.
    const underThreat =
      this.sector.integrity < prevIntegrity ||
      detected.length > 0 ||
      turretHits.length > 0;
    const clampedDt = Number.isFinite(input.dt) && input.dt > 0 ? Math.min(input.dt, 0.25) : 0;
    if (underThreat) {
      this.damageCooldownSec = INTEGRITY_REGEN_DELAY_SEC;
    } else if (clampedDt > 0 && this.sector.integrity < this.sector.maxIntegrity) {
      if (this.damageCooldownSec > 0) {
        this.damageCooldownSec = Math.max(0, this.damageCooldownSec - clampedDt);
      } else {
        const rawNext = this.sector.integrity + INTEGRITY_REGEN_PER_SEC * clampedDt;
        const nextIntegrity =
          rawNext >= this.sector.maxIntegrity - 1e-6 ? this.sector.maxIntegrity : rawNext;
        if (nextIntegrity > this.sector.integrity) {
          this.sector = { ...this.sector, integrity: nextIntegrity };
          sectorChanged = true;
        }
      }
    } else if (this.sector.integrity >= this.sector.maxIntegrity) {
      this.damageCooldownSec = 0;
    }

    if (sectorChanged) this._version += 1;
    return {};
  }

  findNearbyPickups(pos: Vec3, radius = 2.4): ReadonlyArray<WorldPickup> {
    if (!isFiniteVec3(pos) || !Number.isFinite(radius) || radius <= 0) return [];
    const r2 = radius * radius;
    const candidates: Array<{ pickup: WorldPickup; d2: number }> = [];
    for (let i = 0; i < this._pickups.length; i += 1) {
      const p = this._pickups[i]!;
      const d2 = distSq(pos, p);
      if (!(d2 <= r2)) continue;
      const isCore = p.id === 'pk/s4-core';
      // Sealed vault core cannot be picked up while the vault door remains locked.
      if (
        isCore &&
        this.sector.activeRoomId !== 'room/s4-core' &&
        !isDoorOpen(this.sector.doors, 'door/s3-vault')
      ) {
        continue;
      }
      // door/extraction is the exit door unlocked BY extracting pk/s4-core, so it must
      // never block reaching the core from the south once room/s4-core is unlocked.
      const ignoreDoorId = isCore ? 'door/extraction' : undefined;
      if (isBlockedByWallOrClosedDoor(pos, p, this.sector.doors, this.anchors.doors, this.anchors.enclosureWalls ?? DEFAULT_V4_ENCLOSURE_WALLS, ignoreDoorId)) {
        continue;
      }
      candidates.push({ pickup: p, d2 });
    }
    candidates.sort((a, b) => (a.d2 !== b.d2 ? a.d2 - b.d2 : a.pickup.id < b.pickup.id ? -1 : a.pickup.id > b.pickup.id ? 1 : 0));
    return candidates.map((entry) => entry.pickup);
  }

  nearestObjective(pos: Vec3, radius = 2.6): RoomObjectiveDef | null {
    if (!isFiniteVec3(pos) || !Number.isFinite(radius) || radius <= 0) return null;
    const r2 = radius * radius;
    let best: RoomObjectiveDef | null = null;
    let bestD2 = r2;
    for (const def of this.defs) {
      if (def.id !== this.sector.activeRoomId) continue;
      if (this.sector.rooms[def.id]?.completed) continue;
      const anchor = this.anchors.objectives[def.id];
      if (anchor === undefined) continue;
      // An objective's own reward/exit door must not block interacting with that objective.
      if (isBlockedByWallOrClosedDoor(pos, anchor, this.sector.doors, this.anchors.doors, this.anchors.enclosureWalls ?? DEFAULT_V4_ENCLOSURE_WALLS, def.doorId)) continue;
      const d2 = distSq(pos, anchor);
      if (d2 <= bestD2) {
        bestD2 = d2;
        best = def;
      }
    }
    return best;
  }

  pickup(pickupId: string, dropFallbackPos: Vec3): { ok: boolean; reason?: PickupFailure | 'not-found' } {
    const idx = this._pickups.findIndex((p) => p.id === pickupId);
    if (idx < 0) return { ok: false, reason: 'not-found' };
    const target = this._pickups[idx]!;
    const res = pickupWorldItem(this._loadout, target);
    if (!res.ok) return { ok: false, ...(res.reason ? { reason: res.reason } : {}) };
    this._loadout = res.state;
    this._pickups.splice(idx, 1);
    if (res.replaced !== null) {
      this._pickups.push({ ...res.replaced, x: dropFallbackPos.x, y: dropFallbackPos.y, z: dropFallbackPos.z });
    }
    this._version += 1;
    this._inventoryVersion += 1;
    return { ok: true };
  }

  dropWeapon(slot: WeaponSlot, dropPos: DropPose): boolean {
    const res = dropItemOrWeapon(this._loadout, { kind: 'weapon', slot }, dropPos, `drop/${++this.dropSeq}`);
    if (!res.ok || res.dropped === null) return false;
    this._loadout = res.state;
    this._pickups.push(res.dropped);
    this._version += 1;
    this._inventoryVersion += 1;
    return true;
  }

  dropItem(defId: string, qty: number, dropPos: DropPose): boolean {
    const res = dropItemOrWeapon(this._loadout, { kind: 'item', defId, qty }, dropPos, `drop/${++this.dropSeq}`);
    if (!res.ok || res.dropped === null) return false;
    this._loadout = res.state;
    this._pickups.push(res.dropped);
    this._version += 1;
    this._inventoryVersion += 1;
    return true;
  }

  equipSlot(slot: WeaponSlot | null): void {
    const next = switchSlot(this._loadout, slot);
    if (next !== this._loadout) {
      this._loadout = next;
      this._version += 1;
      this._inventoryVersion += 1;
    }
  }

  interactObjective(pos: Vec3, opts?: { keycode?: string; pressure?: number }): V4StepOutcome {
    const def = this.nearestObjective(pos);
    if (def === null) return {};
    const itemIds = this._loadout.items.map((i) => i.defId);
    const res = stepRoomState(this.sector, this.defs, {
      type: 'complete_objective',
      objectiveId: def.id,
      ...(opts?.keycode !== undefined ? { keycode: opts.keycode } : {}),
      ...(opts?.pressure !== undefined ? { pressure: opts.pressure } : {}),
      itemIds
    });
    if (res.completedObjectiveId === null) return {};
    this.sector = res.state;
    if (def.unlockReward !== undefined) {
      const rewardPickup: WorldPickup = {
        id: `reward/${def.id}`,
        kind: def.unlockReward.startsWith('keycard/') ? 'keycard' : 'utility',
        defId: def.unlockReward,
        qty: 1,
        x: pos.x,
        y: pos.y,
        z: pos.z,
        yaw: 0
      };
      const granted = pickupWorldItem(this._loadout, rewardPickup);
      if (granted.ok) {
        this._loadout = granted.state;
        this._inventoryVersion += 1;
      }
    }
    this._version += 1;
    return {
      roomCompleted: res.completedObjectiveId,
      ...(res.unlockedDoorId !== null ? { unlockedDoorId: res.unlockedDoorId } : {})
    };
  }

  hudSnapshot(pos?: Vec3): V4HudSnapshot {
    const active = this.defs.find((d) => d.id === this.sector.activeRoomId) ?? null;
    const refPos = pos ?? this.lastPlayerPos;
    const nearObj = this.nearestObjective(refPos);
    const nearPk = this.findNearbyPickups(refPos)[0];
    const objNeedsNearbyItem =
      nearObj !== null &&
      nearObj.requiredItem !== undefined &&
      nearPk !== undefined &&
      nearPk.defId === nearObj.requiredItem &&
      !this._loadout.items.some((item) => item.defId === nearObj.requiredItem);
    const formatPickupPrompt = (pk: WorldPickup): string =>
      `[E] Pick ${pk.kind === 'backpack' ? `Backpack Lv${pk.qty}` : formatDefLabel(pk.defId)}`;
    const nearbyPrompt =
      nearObj !== null && !objNeedsNearbyItem
        ? `[E] ${nearObj.title}`
        : nearPk !== undefined
          ? formatPickupPrompt(nearPk)
          : null;
    let maxDetection01 = 0;
    for (const t of this.sector.threats) if (t.detection > maxDetection01) maxDetection01 = t.detection;
    return {
      version: this._version,
      activeRoomId: this.sector.activeRoomId,
      title: active?.title ?? 'Mission Complete',
      briefLine: active?.briefLine ?? 'All sector objectives cleared.',
      archetype: active?.archetype ?? null,
      objectivePos: active ? this.anchors.objectives[active.id] ?? null : null,
      integrity: this.sector.integrity,
      maxIntegrity: this.sector.maxIntegrity,
      maxDetection01,
      stealthFactor: STANCE_STEALTH_FACTOR[this.lastStance],
      nearbyPrompt,
      doors: Object.values(this.sector.doors).map((d) => ({ id: d.id, status: d.status, progress: d.progress }))
    };
  }

  exportSave(player?: SavedPlayerState): V4MissionSave {
    const rooms: Record<string, { readonly completed: boolean }> = {};
    for (const [id, r] of Object.entries(this.sector.rooms)) rooms[id] = { completed: r.completed };
    return { loadout: this._loadout, rooms, ...(player ? { player } : {}) };
  }

  importSave(save: V4MissionSave): void {
    this._loadout = save.loadout;
    const rooms: Record<string, { readonly id: string; readonly completed: boolean }> = {};
    const doors: Record<string, DoorState> = { ...this.sector.doors };
    let nextActive = '';
    for (const def of this.defs) {
      const done = save.rooms[def.id]?.completed === true;
      rooms[def.id] = { id: def.id, completed: done };
      if (!done && nextActive === '') {
        nextActive = def.id;
      }
      const existingDoor = doors[def.doorId];
      if (existingDoor !== undefined) {
        doors[def.doorId] = done
          ? { ...existingDoor, status: 'open', progress: 1, holdTimer: existingDoor.holdOpenSec }
          : { ...existingDoor, status: 'locked', progress: 0, holdTimer: 0 };
      }
    }
    const threats = this.sector.threats.map((threat) => {
      const done = rooms[threat.roomId]?.completed === true;
      const baseHp = this.initialThreatHp.get(threat.id) ?? threat.hp;
      return {
        ...threat,
        hp: done ? threat.hp : baseHp,
        detection: 0,
        active: false,
        // Deterministic policy across fresh-session and in-session imports: threats in completed rooms stand down.
        disabled: done
      };
    });
    this.damageCooldownSec = 0;
    this.sector = {
      ...this.sector,
      rooms,
      doors,
      threats,
      integrity: this.sector.maxIntegrity,
      activeRoomId: nextActive
    };
    this._version += 1;
    this._inventoryVersion += 1;
  }
}
