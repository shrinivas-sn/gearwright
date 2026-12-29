import { describe, expect, it } from 'vitest';
import { V4_INITIAL_PICKUPS, V4_ROOMS, V4_THREATS } from '../../src/data/v4-sectors.ts';
import { WEAPON_DEFINITIONS } from '../../src/data/weapons.ts';
import type { TaskArchetype } from '../../src/game-state/room-objectives.ts';

const VALID_WEAPONS = new Set(WEAPON_DEFINITIONS.map((w) => w.id));
const ALL_ARCHETYPES: ReadonlyArray<TaskArchetype> = [
  'breaker_power',
  'terminal_hack',
  'stealth_sweep',
  'valve_pressure',
  'keycard_lock',
  'gear_retrieval'
];

describe('v4-sectors — declarative room progression, pickups & threats', () => {
  it('covers all 6 archetypes with unique IDs and connected nextRoomId links', () => {
    const ids = new Set(V4_ROOMS.map((r) => r.id));
    expect(ids.size).toBe(V4_ROOMS.length);

    const seen = new Set(V4_ROOMS.map((r) => r.archetype));
    for (const arch of ALL_ARCHETYPES) expect(seen.has(arch)).toBe(true);

    for (const room of V4_ROOMS) {
      if (room.nextRoomId !== undefined) expect(ids.has(room.nextRoomId)).toBe(true);
    }
  });

  it('places finite unique pickups referencing real weapons/items inside shipped room bounds', () => {
    const ids = new Set(V4_INITIAL_PICKUPS.map((p) => p.id));
    expect(ids.size).toBe(V4_INITIAL_PICKUPS.length);

    for (const p of V4_INITIAL_PICKUPS) {
      expect(Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.z) && Number.isFinite(p.yaw)).toBe(true);
      expect(p.x).toBeGreaterThanOrEqual(-20);
      expect(p.x).toBeLessThanOrEqual(24);
      expect(p.z).toBeGreaterThanOrEqual(-20);
      expect(p.z).toBeLessThanOrEqual(33);
      expect(p.y).toBeGreaterThanOrEqual(0);
      if (p.kind === 'weapon') expect(VALID_WEAPONS.has(p.defId)).toBe(true);
    }
  });

  it('defines finite unique ADR-020 Option B threats bound to real rooms', () => {
    const roomIds = new Set(V4_ROOMS.map((r) => r.id));
    const threatIds = new Set(V4_THREATS.map((t) => t.id));
    expect(threatIds.size).toBe(V4_THREATS.length);

    for (const t of V4_THREATS) {
      expect(roomIds.has(t.roomId)).toBe(true);
      expect(t.hp).toBeGreaterThan(0);
      expect(Number.isFinite(t.angle) && Number.isFinite(t.dps)).toBe(true);
      expect(t.sweepMin).toBeLessThanOrEqual(t.sweepMax);
    }
  });
});
