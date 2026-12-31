/**
 * CONTENT — v4.0.0 IGI-style sector progression, world pickups & ADR-020 Option B threats.
 * Coordinates are grounded in `src/levels/{game-room,hub,branch-a,branch-b,branch-c}.ts`:
 *   - Hub (Crucible Hall):      x -20..20, z  8.5..20   (spawn -4.5, 0, 12; Door A -6,8; Door B 0,19.3; Door C 12,19.3)
 *   - Sector 1 Pressure Gallery: x -20..20, z -20..8.0
 *   - Sector 2 Steam Works:      x  -8..8,  z  21..33
 *   - Sector 3 Great Crucible:   x   9..24, z  21..33
 */

import type { WorldPickup } from '../game-state/loadout.ts';
import type { RoomObjectiveDef, ThreatState } from '../game-state/room-objectives.ts';

export const V4_ROOMS: ReadonlyArray<RoomObjectiveDef> = [
  {
    id: 'room/hub-breaker',
    sectorId: 'hub',
    title: 'Restore Gallery Power',
    briefLine: 'Flip the wall breaker panel to restore gallery power and claim Sector B access.',
    archetype: 'breaker_power',
    targetId: 'prop/wall_breaker_panel',
    doorId: 'door/branch-a',
    nextRoomId: 'room/s1-valve',
    unlockReward: 'keycard/sector-b'
  },
  {
    id: 'room/s1-valve',
    sectorId: 'branch-a',
    title: 'Calibrate Pressure Line',
    briefLine: 'Hold gallery manifold pressure between 40 and 60 bar to release lock.',
    archetype: 'valve_pressure',
    targetId: 'p1-header',
    doorId: 'door/s1-vault',
    pressureBand: [40, 60],
    nextRoomId: 'room/s1-keycard'
  },
  {
    id: 'room/s1-keycard',
    sectorId: 'branch-a',
    title: 'Unseal Steam Works',
    briefLine: 'Retrieve the Sector B keycard and swipe the north reader.',
    archetype: 'keycard_lock',
    targetId: 'reader/branch-b',
    doorId: 'door/branch-b',
    requiredItem: 'keycard/sector-b',
    nextRoomId: 'room/s2-stealth'
  },
  {
    id: 'room/s2-stealth',
    sectorId: 'branch-b',
    title: 'Clear Security Sweep',
    briefLine: 'Slip past or disable the sweeping camera and pulsing laser gate.',
    archetype: 'stealth_sweep',
    targetId: 'cam/s2-north',
    doorId: 'door/branch-c',
    nextRoomId: 'room/s3-terminal'
  },
  {
    id: 'room/s3-terminal',
    sectorId: 'branch-c',
    title: 'Override Crucible Terminal',
    briefLine: 'Enter access code 4729 at the crucible console.',
    archetype: 'terminal_hack',
    targetId: 'terminal/s3-main',
    doorId: 'door/s3-vault',
    keycode: '4729',
    nextRoomId: 'room/s4-core'
  },
  {
    id: 'room/s4-core',
    sectorId: 'branch-e',
    title: 'Extract Regulator Core',
    briefLine: 'Retrieve the sealed core cell from the Crucible vault.',
    archetype: 'gear_retrieval',
    targetId: 'pickup/core-cell',
    doorId: 'door/extraction',
    requiredItem: 'utility/core-cell'
  }
];

export const V4_INITIAL_PICKUPS: ReadonlyArray<WorldPickup> = [
  // Hub — starter weapon & Lv1 pack right in front of spawn (-4.5, 0, 12)
  { id: 'pk/hub-ar', kind: 'weapon', defId: 'weapon/ar-vanguard', qty: 30, x: -3.45, y: 0.05, z: 11.15, yaw: 0.3 },
  { id: 'pk/hub-bp1', kind: 'backpack', defId: 'backpack/lv1', qty: 1, x: -5.6, y: 0.05, z: 11.8, yaw: -0.2 },
  { id: 'pk/hub-ammo-762', kind: 'ammo', defId: 'ammo/762', qty: 60, x: -2.8, y: 0.05, z: 12.2, yaw: 0 },
  { id: 'pk/hub-pistol', kind: 'weapon', defId: 'weapon/pistol-fitter', qty: 15, x: -1.8, y: 0.05, z: 12.6, yaw: 0.5 },

  // Sector 1 — Pressure Gallery (x -20..20, z -20..8.0)
  { id: 'pk/s1-smg', kind: 'weapon', defId: 'weapon/smg-rumble', qty: 25, x: -10.5, y: 0.05, z: 4.5, yaw: 0.8 },
  { id: 'pk/s1-shotgun', kind: 'weapon', defId: 'weapon/shotgun-yardboss', qty: 2, x: 4.2, y: 0.05, z: 3.6, yaw: -0.4 },
  { id: 'pk/s1-bp2', kind: 'backpack', defId: 'backpack/lv2', qty: 2, x: -12.0, y: 0.05, z: -2.0, yaw: 0.1 },
  { id: 'pk/s1-keycard-b', kind: 'keycard', defId: 'keycard/sector-b', qty: 1, x: 6.5, y: 0.05, z: -4.2, yaw: 0.2 },
  { id: 'pk/s1-ammo-9mm', kind: 'ammo', defId: 'ammo/9mm', qty: 50, x: 2.0, y: 0.05, z: 4.0, yaw: 0 },

  // Sector 2 — Steam Works (x -8..8, z 21..33)
  { id: 'pk/s2-dmr', kind: 'weapon', defId: 'weapon/dmr-longline', qty: 10, x: -4.5, y: 0.05, z: 23.8, yaw: 0.6 },
  { id: 'pk/s2-fuse', kind: 'utility', defId: 'utility/fuse-cell', qty: 1, x: 4.8, y: 0.05, z: 29.5, yaw: 0 },
  { id: 'pk/s2-ammo-762', kind: 'ammo', defId: 'ammo/762', qty: 40, x: -5.2, y: 0.05, z: 28.0, yaw: 0 },

  // Sector 3 / Vault — Great Crucible (x 9..24, z 21..33)
  { id: 'pk/s3-sniper', kind: 'weapon', defId: 'weapon/sniper-tallpine', qty: 5, x: 18.0, y: 0.05, z: 24.5, yaw: -0.5 },
  { id: 'pk/s3-bp3', kind: 'backpack', defId: 'backpack/lv3', qty: 3, x: 20.5, y: 0.05, z: 26.2, yaw: 0.4 },
  { id: 'pk/s3-ammo-shells', kind: 'ammo', defId: 'ammo/12g', qty: 16, x: 16.5, y: 0.05, z: 29.0, yaw: 0 },
  { id: 'pk/s4-core', kind: 'utility', defId: 'utility/core-cell', qty: 1, x: 22.8, y: 0.05, z: 29.85, yaw: 0 }
];

export const V4_THREATS: ReadonlyArray<ThreatState> = [
  {
    id: 'cam/s1-entry',
    kind: 'camera',
    roomId: 'room/s1-valve',
    disabled: false,
    hp: 25,
    angle: 0,
    sweepMin: -0.65,
    sweepMax: 0.65,
    sweepSpeed: 0.55,
    sweepDir: 1,
    periodSec: 0,
    phaseSec: 0,
    active: false,
    detection: 0,
    dps: 22
  },
  {
    id: 'fuse/s1-gate',
    kind: 'fuse_latch',
    roomId: 'room/s1-keycard',
    disabled: false,
    hp: 15,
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
  },
  {
    id: 'cam/s2-north',
    kind: 'camera',
    roomId: 'room/s2-stealth',
    disabled: false,
    hp: 30,
    angle: -0.2,
    sweepMin: -0.8,
    sweepMax: 0.8,
    sweepSpeed: 0.7,
    sweepDir: 1,
    periodSec: 0,
    phaseSec: 0,
    active: false,
    detection: 0,
    dps: 30
  },
  {
    id: 'laser/s2-mid',
    kind: 'laser',
    roomId: 'room/s2-stealth',
    disabled: false,
    hp: 100,
    angle: 0,
    sweepMin: 0,
    sweepMax: 0,
    sweepSpeed: 0,
    sweepDir: 1,
    periodSec: 3.0,
    phaseSec: 0,
    active: true,
    detection: 0,
    dps: 45
  },
  {
    id: 'turret/s3-vault',
    kind: 'turret',
    roomId: 'room/s3-terminal',
    disabled: false,
    hp: 60,
    angle: 0,
    sweepMin: -0.6,
    sweepMax: 0.6,
    sweepSpeed: 0.6,
    sweepDir: 1,
    periodSec: 0,
    phaseSec: 0,
    active: false,
    detection: 0,
    dps: 35
  },
  {
    id: 'laser/s4-core',
    kind: 'laser',
    roomId: 'room/s4-core',
    disabled: false,
    hp: 100,
    angle: 0,
    sweepMin: 0,
    sweepMax: 0,
    sweepSpeed: 0,
    sweepDir: 1,
    periodSec: 2.4,
    phaseSec: 1.2,
    active: false,
    detection: 0,
    dps: 50
  }
];
