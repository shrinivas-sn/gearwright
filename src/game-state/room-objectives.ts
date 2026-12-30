/**
 * L1 — declarative IGI-style room progression, doors & ADR-020 Option B threats.
 * Pure headless reducer: zero DOM, zero Three.js, zero permadeath (checkpoint integrity reset).
 */

export type TaskArchetype =
  | 'breaker_power'
  | 'terminal_hack'
  | 'stealth_sweep'
  | 'valve_pressure'
  | 'keycard_lock'
  | 'gear_retrieval';

export interface RoomObjectiveDef {
  readonly id: string;
  readonly sectorId: string;
  readonly title: string;
  readonly briefLine: string;
  readonly archetype: TaskArchetype;
  readonly targetId: string;
  readonly doorId: string;
  readonly nextRoomId?: string | undefined;
  readonly unlockReward?: string | undefined;
  readonly keycode?: string | undefined;
  readonly pressureBand?: readonly [number, number] | undefined;
  readonly requiredItem?: string | undefined;
}

export type DoorStatus = 'locked' | 'opening' | 'open' | 'closing';
export type DoorSignal = 'unlock' | 'open' | 'close' | 'lock' | 'arrivedOpen' | 'arrivedClosed' | 'closeBlocked';

export const DOOR_TRANSITIONS: Readonly<Record<DoorStatus, Readonly<Partial<Record<DoorSignal, DoorStatus>>>>> = {
  locked: { unlock: 'opening', open: 'opening' },
  opening: { arrivedOpen: 'open', close: 'closing', lock: 'closing' },
  open: { close: 'closing', lock: 'closing' },
  // Crush-abort: blocked door reverses straight back to opening, never crushes player/loot.
  closing: { arrivedClosed: 'locked', closeBlocked: 'opening', open: 'opening', unlock: 'opening' }
};

export interface DoorState {
  readonly id: string;
  readonly status: DoorStatus;
  /** 0 = fully closed, 1 = fully open. */
  readonly progress: number;
  readonly openSpeed: number;
  readonly holdOpenSec: number;
  readonly holdTimer: number;
}

export type ThreatKind = 'camera' | 'laser' | 'fuse_latch' | 'turret';

export interface ThreatState {
  readonly id: string;
  readonly kind: ThreatKind;
  readonly roomId: string;
  readonly disabled: boolean;
  readonly hp: number;
  readonly angle: number;
  readonly sweepMin: number;
  readonly sweepMax: number;
  readonly sweepSpeed: number;
  readonly sweepDir: 1 | -1;
  readonly periodSec: number;
  readonly phaseSec: number;
  readonly active: boolean;
  /** 0..1 camera detection meter. */
  readonly detection: number;
  readonly dps: number;
}

export interface RoomRuntimeState {
  readonly id: string;
  readonly completed: boolean;
}

export interface SectorState {
  readonly activeRoomId: string;
  readonly integrity: number;
  readonly maxIntegrity: number;
  readonly checkpointResets: number;
  readonly rooms: Readonly<Record<string, RoomRuntimeState>>;
  readonly doors: Readonly<Record<string, DoorState>>;
  readonly threats: ReadonlyArray<ThreatState>;
}

export type RoomEvent =
  | {
      readonly type: 'tick';
      readonly dt: number;
      readonly detectedThreatIds?: ReadonlyArray<string>;
      readonly laserHitIds?: ReadonlyArray<string>;
      readonly turretHitIds?: ReadonlyArray<string>;
      readonly stealthFactor?: number | undefined;
    }
  | {
      readonly type: 'complete_objective';
      readonly objectiveId: string;
      readonly keycode?: string;
      readonly pressure?: number;
      readonly itemIds?: ReadonlyArray<string>;
    }
  | { readonly type: 'door_signal'; readonly doorId: string; readonly signal: DoorSignal }
  | { readonly type: 'threat_hit'; readonly threatId: string; readonly damage: number }
  | { readonly type: 'player_damage'; readonly amount: number }
  | { readonly type: 'reset_checkpoint' };

export interface RoomStepResult {
  readonly state: SectorState;
  readonly completedObjectiveId: string | null;
  readonly checkpointTriggered: boolean;
  readonly unlockedDoorId: string | null;
}

export function createDoorState(
  id: string,
  status: DoorStatus = 'locked',
  openSpeed = 1.6,
  holdOpenSec = 0
): DoorState {
  return {
    id,
    status,
    progress: status === 'open' ? 1 : 0,
    openSpeed: Math.max(0.1, openSpeed),
    holdOpenSec: Math.max(0, holdOpenSec),
    holdTimer: 0
  };
}

export function createSectorState(
  defs: ReadonlyArray<RoomObjectiveDef>,
  threats: ReadonlyArray<ThreatState> = [],
  maxIntegrity = 100
): SectorState {
  const rooms: Record<string, RoomRuntimeState> = {};
  const doors: Record<string, DoorState> = {};
  for (const def of defs) {
    rooms[def.id] = { id: def.id, completed: false };
    if (doors[def.doorId] === undefined) doors[def.doorId] = createDoorState(def.doorId, 'locked');
  }
  return {
    activeRoomId: defs[0]?.id ?? '',
    integrity: maxIntegrity,
    maxIntegrity,
    checkpointResets: 0,
    rooms,
    doors,
    threats
  };
}

export function transitionDoor(door: DoorState, signal: DoorSignal): DoorState {
  const next = DOOR_TRANSITIONS[door.status][signal];
  if (next === undefined) return door;
  return {
    ...door,
    status: next,
    holdTimer: next === 'open' ? door.holdOpenSec : 0
  };
}

function stepDoor(door: DoorState, dt: number): DoorState {
  if (door.status === 'opening') {
    const progress = Math.min(1, door.progress + door.openSpeed * dt);
    return progress >= 1 ? transitionDoor({ ...door, progress }, 'arrivedOpen') : { ...door, progress };
  }
  if (door.status === 'closing') {
    const progress = Math.max(0, door.progress - door.openSpeed * dt);
    return progress <= 0 ? transitionDoor({ ...door, progress }, 'arrivedClosed') : { ...door, progress };
  }
  if (door.status === 'open' && door.holdOpenSec > 0) {
    const holdTimer = Math.max(0, door.holdTimer - dt);
    return holdTimer <= 0 ? transitionDoor({ ...door, holdTimer: 0 }, 'close') : { ...door, holdTimer };
  }
  return door;
}

function includesId(ids: ReadonlyArray<string> | undefined, id: string): boolean {
  if (ids === undefined || ids.length === 0) return false;
  for (let i = 0; i < ids.length; i += 1) {
    if (ids[i] === id) return true;
  }
  return false;
}

function stepThreat(
  threat: ThreatState,
  dt: number,
  seen: boolean,
  laserHit: boolean,
  turretHit: boolean,
  stealthFactor = 1
): { threat: ThreatState; damage: number } {
  if (threat.disabled) return { threat, damage: 0 };

  if (threat.kind === 'camera') {
    let angle = threat.angle + threat.sweepDir * threat.sweepSpeed * dt;
    let sweepDir = threat.sweepDir;
    if (angle >= threat.sweepMax) {
      angle = threat.sweepMax;
      sweepDir = -1;
    } else if (angle <= threat.sweepMin) {
      angle = threat.sweepMin;
      sweepDir = 1;
    }
    const delta = seen ? dt * 0.9 * stealthFactor : -dt * 0.5;
    const detection = Math.min(1, Math.max(0, threat.detection + delta));
    const active = detection >= 1;
    const nextThreat =
      angle === threat.angle &&
      sweepDir === threat.sweepDir &&
      detection === threat.detection &&
      active === threat.active
        ? threat
        : { ...threat, angle, sweepDir, detection, active };
    return {
      threat: nextThreat,
      damage: active ? threat.dps * dt : 0
    };
  }

  if (threat.kind === 'laser') {
    const period = Math.max(0.2, threat.periodSec);
    const phaseSec = (threat.phaseSec + dt) % period;
    const active = phaseSec < period * 0.5;
    const nextThreat =
      phaseSec === threat.phaseSec && active === threat.active
        ? threat
        : { ...threat, phaseSec, active };
    return {
      threat: nextThreat,
      damage: active && laserHit ? threat.dps * dt : 0
    };
  }

  if (threat.kind === 'turret') {
    return { threat, damage: turretHit ? threat.dps * dt : 0 };
  }

  return { threat, damage: 0 };
}

function resetToCheckpoint(state: SectorState): SectorState {
  const threats = state.threats.map((threat) => {
    const room = state.rooms[threat.roomId];
    const restoreThreat = room === undefined || !room.completed;
    return {
      ...threat,
      detection: 0,
      active: false,
      disabled: restoreThreat ? false : threat.disabled
    };
  });
  return {
    ...state,
    integrity: state.maxIntegrity,
    checkpointResets: state.checkpointResets + 1,
    threats
  };
}

function meetsObjectiveCondition(
  def: RoomObjectiveDef,
  event: Extract<RoomEvent, { type: 'complete_objective' }>
): boolean {
  if (def.keycode !== undefined && event.keycode !== def.keycode) return false;
  if (def.pressureBand !== undefined) {
    const p = event.pressure;
    if (p === undefined || !Number.isFinite(p) || p < def.pressureBand[0] || p > def.pressureBand[1]) {
      return false;
    }
  }
  if (def.requiredItem !== undefined) {
    if (!event.itemIds?.includes(def.requiredItem)) return false;
  }
  return true;
}

export function stepRoomState(
  state: SectorState,
  defs: ReadonlyArray<RoomObjectiveDef>,
  event: RoomEvent
): RoomStepResult {
  if (event.type === 'reset_checkpoint') {
    return { state: resetToCheckpoint(state), completedObjectiveId: null, checkpointTriggered: true, unlockedDoorId: null };
  }

  if (event.type === 'door_signal') {
    const door = state.doors[event.doorId];
    if (door === undefined) return { state, completedObjectiveId: null, checkpointTriggered: false, unlockedDoorId: null };
    const nextDoor = transitionDoor(door, event.signal);
    return {
      state: { ...state, doors: { ...state.doors, [door.id]: nextDoor } },
      completedObjectiveId: null,
      checkpointTriggered: false,
      unlockedDoorId: nextDoor.status === 'opening' && door.status === 'locked' ? door.id : null
    };
  }

  if (event.type === 'threat_hit') {
    if (!Number.isFinite(event.damage) || event.damage <= 0) {
      return { state, completedObjectiveId: null, checkpointTriggered: false, unlockedDoorId: null };
    }
    let changed = false;
    const threats = state.threats.map((threat) => {
      if (threat.id !== event.threatId || threat.disabled) return threat;
      changed = true;
      const hp = Math.max(0, threat.hp - event.damage);
      return { ...threat, hp, disabled: hp <= 0, active: hp > 0 ? threat.active : false, detection: hp > 0 ? threat.detection : 0 };
    });
    return {
      state: changed ? { ...state, threats } : state,
      completedObjectiveId: null,
      checkpointTriggered: false,
      unlockedDoorId: null
    };
  }

  if (event.type === 'player_damage') {
    const amount = Number.isFinite(event.amount) && event.amount > 0 ? event.amount : 0;
    const integrity = Math.max(0, state.integrity - amount);
    if (integrity <= 0) {
      return { state: resetToCheckpoint(state), completedObjectiveId: null, checkpointTriggered: true, unlockedDoorId: null };
    }
    return { state: { ...state, integrity }, completedObjectiveId: null, checkpointTriggered: false, unlockedDoorId: null };
  }

  if (event.type === 'complete_objective') {
    const def = defs.find((d) => d.id === event.objectiveId);
    const room = def !== undefined ? state.rooms[def.id] : undefined;
    if (def === undefined || room === undefined || room.completed || !meetsObjectiveCondition(def, event)) {
      return { state, completedObjectiveId: null, checkpointTriggered: false, unlockedDoorId: null };
    }
    const existingDoor = state.doors[def.doorId] ?? createDoorState(def.doorId, 'locked');
    const nextDoor = transitionDoor(existingDoor, 'unlock');
    return {
      state: {
        ...state,
        activeRoomId: def.nextRoomId ?? state.activeRoomId,
        rooms: { ...state.rooms, [def.id]: { ...room, completed: true } },
        doors: { ...state.doors, [def.doorId]: nextDoor }
      },
      completedObjectiveId: def.id,
      checkpointTriggered: false,
      unlockedDoorId: def.doorId
    };
  }

  // event.type === 'tick'
  const dt = Number.isFinite(event.dt) && event.dt > 0 ? Math.min(event.dt, 0.25) : 0;
  if (dt === 0) return { state, completedObjectiveId: null, checkpointTriggered: false, unlockedDoorId: null };

  const stealthFactor =
    event.stealthFactor !== undefined && Number.isFinite(event.stealthFactor) && event.stealthFactor >= 0
      ? event.stealthFactor
      : 1;

  let nextDoors: Record<string, DoorState> | null = null;
  for (const id in state.doors) {
    const door = state.doors[id]!;
    const stepped = stepDoor(door, dt);
    if (stepped !== door) {
      if (nextDoors === null) nextDoors = { ...state.doors };
      nextDoors[id] = stepped;
    }
  }

  let totalDamage = 0;
  let nextThreats: ThreatState[] | null = null;
  for (let i = 0; i < state.threats.length; i += 1) {
    const threat = state.threats[i]!;
    const stepped = stepThreat(
      threat,
      dt,
      includesId(event.detectedThreatIds, threat.id),
      includesId(event.laserHitIds, threat.id),
      includesId(event.turretHitIds, threat.id),
      stealthFactor
    );
    totalDamage += stepped.damage;
    if (stepped.threat !== threat) {
      if (nextThreats === null) nextThreats = state.threats.slice();
      nextThreats[i] = stepped.threat;
    }
  }

  if (nextDoors === null && nextThreats === null && totalDamage === 0) {
    return { state, completedObjectiveId: null, checkpointTriggered: false, unlockedDoorId: null };
  }

  const nextIntegrity = totalDamage === 0 ? state.integrity : Math.max(0, state.integrity - totalDamage);
  const nextState: SectorState = {
    ...state,
    doors: nextDoors ?? state.doors,
    threats: nextThreats ?? state.threats,
    integrity: nextIntegrity
  };
  if (nextIntegrity <= 0) {
    return { state: resetToCheckpoint(nextState), completedObjectiveId: null, checkpointTriggered: true, unlockedDoorId: null };
  }
  return { state: nextState, completedObjectiveId: null, checkpointTriggered: false, unlockedDoorId: null };
}
