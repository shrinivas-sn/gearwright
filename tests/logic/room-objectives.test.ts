import { describe, expect, it } from 'vitest';
import {
  createDoorState,
  createSectorState,
  stepRoomState,
  transitionDoor,
  type RoomObjectiveDef,
  type ThreatState
} from '../../src/game-state/room-objectives.ts';

const DEFS: ReadonlyArray<RoomObjectiveDef> = [
  {
    id: 'r1',
    sectorId: 'hub',
    title: 'Restore Breaker',
    briefLine: 'Flip the wall breaker to power Door 1.',
    archetype: 'breaker_power',
    targetId: 'breaker-1',
    doorId: 'door-1',
    nextRoomId: 'r2'
  },
  {
    id: 'r2',
    sectorId: 'hub',
    title: 'Hack Terminal',
    briefLine: 'Enter code 4092.',
    archetype: 'terminal_hack',
    targetId: 'term-2',
    doorId: 'door-2',
    keycode: '4092',
    nextRoomId: 'r3'
  },
  {
    id: 'r3',
    sectorId: 'hub',
    title: 'Calibrate Valve',
    briefLine: 'Hold pressure 40–60 bar.',
    archetype: 'valve_pressure',
    targetId: 'valve-3',
    doorId: 'door-3',
    pressureBand: [40, 60],
    nextRoomId: 'r4'
  },
  {
    id: 'r4',
    sectorId: 'hub',
    title: 'Unlock Keycard Door',
    briefLine: 'Use Sector B keycard.',
    archetype: 'keycard_lock',
    targetId: 'reader-4',
    doorId: 'door-4',
    requiredItem: 'keycard/sector-b'
  }
];

const CAMERA: ThreatState = {
  id: 'cam-1',
  kind: 'camera',
  roomId: 'r1',
  disabled: false,
  hp: 20,
  angle: 0,
  sweepMin: -0.5,
  sweepMax: 0.5,
  sweepSpeed: 1,
  sweepDir: 1,
  periodSec: 0,
  phaseSec: 0,
  active: false,
  detection: 0,
  dps: 50
};

const LASER: ThreatState = {
  id: 'laser-1',
  kind: 'laser',
  roomId: 'r2',
  disabled: false,
  hp: 100,
  angle: 0,
  sweepMin: 0,
  sweepMax: 0,
  sweepSpeed: 0,
  sweepDir: 1,
  periodSec: 2,
  phaseSec: 0,
  active: true,
  detection: 0,
  dps: 40
};

const FUSE: ThreatState = {
  id: 'fuse-1',
  kind: 'fuse_latch',
  roomId: 'r2',
  disabled: false,
  hp: 10,
  angle: 0,
  sweepMin: 0,
  sweepMax: 0,
  sweepSpeed: 0,
  sweepDir: 1,
  periodSec: 0,
  phaseSec: 0,
  active: false,
  detection: 0,
  dps: 0
};

describe('room-objectives — declarative rooms, crush-safe doors & ADR-020 Option B threats', () => {
  it('completes objectives, validates conditions, unlocks doors & advances activeRoomId', () => {
    let state = createSectorState(DEFS);

    const r1 = stepRoomState(state, DEFS, { type: 'complete_objective', objectiveId: 'r1' });
    expect(r1.completedObjectiveId).toBe('r1');
    expect(r1.unlockedDoorId).toBe('door-1');
    expect(r1.state.doors['door-1']?.status).toBe('opening');
    expect(r1.state.activeRoomId).toBe('r2');
    state = r1.state;

    // Wrong keycode rejected
    expect(stepRoomState(state, DEFS, { type: 'complete_objective', objectiveId: 'r2', keycode: '0000' }).completedObjectiveId).toBeNull();
    // Correct keycode unlocks
    state = stepRoomState(state, DEFS, { type: 'complete_objective', objectiveId: 'r2', keycode: '4092' }).state;
    expect(state.rooms['r2']?.completed).toBe(true);

    // Out-of-band pressure rejected; in-band accepted
    expect(stepRoomState(state, DEFS, { type: 'complete_objective', objectiveId: 'r3', pressure: 80 }).completedObjectiveId).toBeNull();
    state = stepRoomState(state, DEFS, { type: 'complete_objective', objectiveId: 'r3', pressure: 50 }).state;
    expect(state.rooms['r3']?.completed).toBe(true);

    // Missing keycard rejected; present accepted
    expect(stepRoomState(state, DEFS, { type: 'complete_objective', objectiveId: 'r4', itemIds: [] }).completedObjectiveId).toBeNull();
    state = stepRoomState(state, DEFS, { type: 'complete_objective', objectiveId: 'r4', itemIds: ['keycard/sector-b'] }).state;
    expect(state.rooms['r4']?.completed).toBe(true);
  });

  it('aborts door close on player/loot obstruction (never crushes)', () => {
    let door = createDoorState('door-1', 'open', 2, 0.5);
    door = transitionDoor(door, 'close');
    expect(door.status).toBe('closing');
    door = transitionDoor(door, 'closeBlocked');
    expect(door.status).toBe('opening');
  });

  it('opens door progress to open, holds, closes, and reverses on closeBlocked tick signal', () => {
    let state = createSectorState(DEFS);
    state = { ...state, doors: { ...state.doors, 'door-1': createDoorState('door-1', 'opening', 4, 0.2) } };
    state = stepRoomState(state, DEFS, { type: 'tick', dt: 0.25 }).state;
    expect(state.doors['door-1']?.status).toBe('open');
    expect(state.doors['door-1']?.progress).toBe(1);

    state = stepRoomState(state, DEFS, { type: 'tick', dt: 0.25 }).state;
    expect(state.doors['door-1']?.status).toBe('closing');

    state = stepRoomState(state, DEFS, { type: 'door_signal', doorId: 'door-1', signal: 'closeBlocked' }).state;
    expect(state.doors['door-1']?.status).toBe('opening');
  });

  it('sweeps cameras, toggles lasers, disables shootable fuses, and resets checkpoint on 0 integrity', () => {
    let state = createSectorState(DEFS, [CAMERA, LASER, FUSE], 100);

    // Shoot fuse latch -> disabled
    state = stepRoomState(state, DEFS, { type: 'threat_hit', threatId: 'fuse-1', damage: 15 }).state;
    expect(state.threats.find((t) => t.id === 'fuse-1')?.disabled).toBe(true);

    // Camera sweep + detection ramp -> active
    for (let i = 0; i < 6; i += 1) {
      state = stepRoomState(state, DEFS, { type: 'tick', dt: 0.2, detectedThreatIds: ['cam-1'] }).state;
    }
    const cam = state.threats.find((t) => t.id === 'cam-1')!;
    expect(cam.detection).toBe(1);
    expect(cam.active).toBe(true);
    expect(state.integrity).toBeLessThan(100);

    // Laser duty cycle toggles off in second half of 2s period
    const laser = state.threats.find((t) => t.id === 'laser-1')!;
    expect(laser.active).toBe(false);

    // Lethal damage resets integrity to checkpoint instead of permadeath
    const reset = stepRoomState(state, DEFS, { type: 'player_damage', amount: 200 });
    expect(reset.checkpointTriggered).toBe(true);
    expect(reset.state.integrity).toBe(100);
    expect(reset.state.checkpointResets).toBe(1);
    expect(reset.state.threats.find((t) => t.id === 'cam-1')?.detection).toBe(0);
    expect(reset.state.threats.find((t) => t.id === 'fuse-1')?.disabled).toBe(false);
  });

  it('scales camera detection delta and damage gating by stealthFactor and returns same state ref when idle', () => {
    const idleState = createSectorState(DEFS, [], 100);
    const idleRes = stepRoomState(idleState, DEFS, { type: 'tick', dt: 1 / 30 });
    expect(idleRes.state).toBe(idleState);

    const nearFullCam: ThreatState = { ...CAMERA, sweepSpeed: 0, detection: 0.95, dps: 100 };
    const state = createSectorState(DEFS, [nearFullCam], 100);
    const res = stepRoomState(state, DEFS, {
      type: 'tick',
      dt: 0.06,
      detectedThreatIds: ['cam-1'],
      stealthFactor: 0.55
    });
    const cam = res.state.threats.find((t) => t.id === 'cam-1')!;
    expect(cam.detection).toBeCloseTo(0.95 + 0.06 * 0.9 * 0.55, 5);
    expect(cam.active).toBe(false);
    expect(res.state.integrity).toBe(100);
  });
});
