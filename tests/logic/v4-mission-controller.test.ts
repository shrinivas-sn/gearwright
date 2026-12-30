import { describe, expect, it } from 'vitest';
import {
  DEFAULT_V4_ANCHORS,
  STANCE_STEALTH_FACTOR,
  V4MissionController
} from '../../src/gameplay/v4-mission-controller.ts';

describe('V4MissionController — lean mission, pickup, stealth & save orchestrator', () => {
  it('picks up, swaps, and drops weapons/backpacks cleanly without orphans', () => {
    const mc = new V4MissionController();
    const spawn = { x: -4.5, y: 0.05, z: 12.0 };
    expect(mc.findNearbyPickups(spawn, 2.5).length).toBeGreaterThanOrEqual(2);

    const ar = mc.pickup('pk/hub-ar', spawn);
    expect(ar.ok).toBe(true);
    expect(mc.loadout.slots.primary1?.defId).toBe('weapon/ar-vanguard');

    const bp1 = mc.pickup('pk/hub-bp1', spawn);
    expect(bp1.ok).toBe(true);
    expect(mc.loadout.backpackTier).toBe(1);

    // Drop weapon puts it back into world pickups list
    const beforeCount = mc.pickups.length;
    expect(mc.dropWeapon('primary1', { ...spawn, yaw: 0 })).toBe(true);
    expect(mc.loadout.slots.primary1).toBeNull();
    expect(mc.pickups.length).toBe(beforeCount + 1);
  });

  it('scales camera detection by stance (stand > crouch > prone) and resets on checkpoint', () => {
    const camPos = DEFAULT_V4_ANCHORS.threats['cam/s2-north']!;
    const inFront = { x: camPos.x, y: 0, z: camPos.z - 4.0 };

    const standMc = new V4MissionController();
    const proneMc = new V4MissionController();
    standMc.step({ dt: 0.25, playerPos: inFront, stance: 'stand' });
    proneMc.step({ dt: 0.25, playerPos: inFront, stance: 'prone' });

    const sDet = standMc.threats.find((t) => t.id === 'cam/s2-north')!.detection;
    const pDet = proneMc.threats.find((t) => t.id === 'cam/s2-north')!.detection;
    expect(sDet).toBeGreaterThan(0);
    expect(pDet).toBeCloseTo(sDet * STANCE_STEALTH_FACTOR.prone, 4);

    // Shooting disables fuse latch cleanly
    const shotRes = standMc.step({
      dt: 0.1,
      playerPos: inFront,
      stance: 'stand',
      bulletHits: [{ threatId: 'fuse/s1-gate', damage: 25 }]
    });
    expect(shotRes.resetTo).toBeUndefined();
    expect(standMc.threats.find((t) => t.id === 'fuse/s1-gate')?.disabled).toBe(true);
  });

  it('completes objectives, grants reward keycard, unlocks door & round-trips save', () => {
    const mc = new V4MissionController();
    const breakerPos = DEFAULT_V4_ANCHORS.objectives['room/hub-breaker']!;
    expect(mc.hudSnapshot(breakerPos).nearbyPrompt).toContain('Restore Gallery Power');

    const res = mc.interactObjective(breakerPos);
    expect(res.roomCompleted).toBe('room/hub-breaker');
    expect(res.unlockedDoorId).toBe('door/branch-a');
    expect(mc.doors['door/branch-a']?.status).toBe('opening');
    expect(mc.loadout.items.some((i) => i.defId === 'keycard/sector-b')).toBe(true);

    // Round-trip save/import into fresh controller
    const saved = mc.exportSave({ pose: { center: { x: 1, y: 0, z: 2 }, yaw: 0.5 }, stance: 'crouch' });
    const restored = new V4MissionController();
    restored.importSave(saved);
    expect(restored.rooms['room/hub-breaker']?.completed).toBe(true);
    expect(restored.loadout.items.some((i) => i.defId === 'keycard/sector-b')).toBe(true);
    expect(restored.activeRoomId).toBe('room/s1-valve');
  });

  it('triggers checkpoint reset when laser/turret integrity hits 0', () => {
    const mc = new V4MissionController({
      threats: [
        {
          id: 'turret/s3-vault',
          kind: 'turret',
          roomId: 'room/hub-breaker',
          disabled: false,
          hp: 60,
          angle: 0,
          sweepMin: 0,
          sweepMax: 0,
          sweepSpeed: 0,
          sweepDir: 1,
          periodSec: 0,
          phaseSec: 0,
          active: false,
          detection: 0,
          dps: 500
        }
      ]
    });
    const tPos = DEFAULT_V4_ANCHORS.threats['turret/s3-vault']!;
    const out = mc.step({ dt: 0.25, playerPos: { x: tPos.x, y: 0, z: tPos.z }, stance: 'stand' });
    expect(out.resetTo).toBeDefined();
    expect(mc.integrity).toBe(100);
  });

  it('aligns boundary door anchors with hub walls and clears branch-c plinths/headers', () => {
    expect(DEFAULT_V4_ANCHORS.doors['door/branch-a']!.z).toBeCloseTo(8.25, 4);
    expect(DEFAULT_V4_ANCHORS.doors['door/branch-b']!.z).toBeCloseTo(19.75, 4);
    expect(DEFAULT_V4_ANCHORS.doors['door/branch-c']!.z).toBeCloseTo(19.75, 4);

    // Frame footprint: 2.60 m wide (±1.30) x 0.48 m deep (±0.24)
    const solids: ReadonlyArray<readonly [number, number, number, number, string]> = [
      [9.5, 23.0, 10.5, 24.0, 'c1-boiler-plinth'],
      [14.55, 23.0, 15.4, 24.0, 'c1-tuyere-post'],
      [19.3, 24.3, 20.3, 25.3, 'c3-boiler-plinth'],
      [15.2, 24.3, 18.4, 25.3, 'c3-header'],
      [14.7, 25.5, 15.3, 26.1, 'c2-gauge-post'],
      [14.5, 28.5, 15.5, 29.5, 'c2-furnace-plinth'],
      [15.9, 31.4, 16.9, 32.6, 'cm3-vessel-plinth'],
      [19.6, 31.6, 20.4, 32.4, 'cm3-outlet-post'],
      [21.5, 31.5, 22.5, 32.5, 'cm3-furnace-plinth'],
      [12.4, 30.4, 19.2, 30.8, 'cm3-panel']
    ];
    for (const id of ['door/s3-vault', 'door/extraction'] as const) {
      const p = DEFAULT_V4_ANCHORS.doors[id]!;
      const minX = p.x - 1.3;
      const maxX = p.x + 1.3;
      const minZ = p.z - 0.24;
      const maxZ = p.z + 0.24;
      for (const [sMinX, sMinZ, sMaxX, sMaxZ, label] of solids) {
        const overlaps = minX < sMaxX && maxX > sMinX && minZ < sMaxZ && maxZ > sMinZ;
        expect(overlaps, `${id} overlaps ${label}`).toBe(false);
      }
    }

    // room/s3-terminal sits flush on the clear floor (y = 0) beside C1, not floating above c1-header.
    const term = DEFAULT_V4_ANCHORS.objectives['room/s3-terminal']!;
    expect(term.y).toBe(0);
    const termMinX = term.x - 0.4;
    const termMaxX = term.x + 0.4;
    const termMinZ = term.z - 0.43;
    const termMaxZ = term.z + 0.35;
    const c1Header: readonly [number, number, number, number, string] = [10.7, 23.1, 13.9, 23.9, 'c1-header'];
    for (const [sMinX, sMinZ, sMaxX, sMaxZ, label] of [...solids, c1Header]) {
      const overlaps = termMinX < sMaxX && termMaxX > sMinX && termMinZ < sMaxZ && termMaxZ > sMinZ;
      expect(overlaps, `room/s3-terminal overlaps ${label}`).toBe(false);
    }

    // cam/s2-north and room/s2-stealth clear bm2-flywheel (x = -1..1, z = 31.3..32.5) and mount on the north wall.
    for (const [label, pos] of [
      ['room/s2-stealth', DEFAULT_V4_ANCHORS.objectives['room/s2-stealth']!],
      ['cam/s2-north', DEFAULT_V4_ANCHORS.threats['cam/s2-north']!]
    ] as const) {
      const overFlywheel = pos.x > -1.0 && pos.x < 1.0 && pos.z > 31.3 && pos.z < 32.5;
      expect(overFlywheel, `${label} sits over bm2-flywheel`).toBe(false);
      expect(pos.z, `${label} mounts near north wall z = 33`).toBeGreaterThanOrEqual(32.7);
    }
  });

  it('does not apply camera damage to crouched player while scaled detection stays below 1', () => {
    const camPos = DEFAULT_V4_ANCHORS.threats['cam/s2-north']!;
    const inFront = { x: camPos.x, y: 0, z: camPos.z - 4.0 };
    const mc = new V4MissionController({
      threats: [
        {
          id: 'cam/s2-north',
          kind: 'camera',
          roomId: 'room/s2-stealth',
          disabled: false,
          hp: 30,
          angle: 0,
          sweepMin: 0,
          sweepMax: 0,
          sweepSpeed: 0,
          sweepDir: 1,
          periodSec: 0,
          phaseSec: 0,
          active: false,
          detection: 0.95,
          dps: 100
        }
      ]
    });
    // dt = 0.06: raw delta = 0.054 (0.95 + 0.054 = 1.004 >= 1), crouched delta = 0.0297 (0.9797 < 1).
    mc.step({ dt: 0.06, playerPos: inFront, stance: 'crouch' });
    const cam = mc.threats.find((t) => t.id === 'cam/s2-north')!;
    expect(cam.detection).toBeLessThan(1);
    expect(cam.active).toBe(false);
    expect(mc.integrity).toBe(100);
  });

  it('clears activeRoomId on importSave when all rooms are completed and avoids bumping version when idle', () => {
    const mc = new V4MissionController({ threats: [] });
    const allDoneRooms: Record<string, { readonly completed: boolean }> = {};
    for (const key of Object.keys(mc.rooms)) allDoneRooms[key] = { completed: true };
    const save = mc.exportSave();
    mc.importSave({ ...save, rooms: allDoneRooms });
    expect(mc.activeRoomId).toBe('');
    expect(mc.hudSnapshot().title).toBe('Mission Complete');

    const vBefore = mc.version;
    mc.step({ dt: 1 / 30, playerPos: { x: 0, y: 0, z: 0 }, stance: 'stand' });
    expect(mc.version).toBe(vBefore);
  });

  it('blocks turret/laser/camera threats across closed vault doors and sector walls', () => {
    const mc = new V4MissionController();
    // Crucible vault spot (22, 0.01, 30) is within 8 m of turret/s3-vault (15.8, 2.0, 26.8),
    // but door/s3-vault is locked in between — player must take zero damage.
    mc.step({ dt: 2.0, playerPos: { x: 22, y: 0.01, z: 30 }, stance: 'stand' });
    expect(mc.integrity).toBe(100);

    // Hub spot near north wall must never be hit by Branch B/C threats through the wall.
    mc.step({ dt: 2.0, playerPos: { x: 12, y: 0.01, z: 19.0 }, stance: 'stand' });
    expect(mc.integrity).toBe(100);
    mc.step({ dt: 2.0, playerPos: { x: 0, y: 0.01, z: 19.0 }, stance: 'stand' });
    expect(mc.integrity).toBe(100);

    // Same-side unlocked proximity in front of door/s3-vault still fires.
    mc.step({ dt: 0.5, playerPos: { x: 16.2, y: 0.01, z: 26.4 }, stance: 'stand' });
    expect(mc.integrity).toBeLessThan(100);
  });

  it('does not leak inactive or vault-gated objectives/pickups through closed doors', () => {
    const mc = new V4MissionController();
    // Fresh save: activeRoomId is room/hub-breaker; standing at crucible (22, 0.01, 30)
    // must NOT prompt or interact with room/s4-core or pick up pk/s4-core.
    const cruciblePos = { x: 22, y: 0.01, z: 30 };
    expect(mc.nearestObjective(cruciblePos)).toBeNull();
    expect(mc.hudSnapshot(cruciblePos).nearbyPrompt).toBeNull();
    expect(mc.interactObjective(cruciblePos)).toEqual({});
    expect(mc.findNearbyPickups(cruciblePos).some((p) => p.id === 'pk/s4-core')).toBe(false);

    // Standing right outside door/extraction (z < 28.6) must also block core pickup and prompt while locked.
    const outsideVault = { x: 21.5, y: 0.01, z: 28.5 };
    expect(mc.nearestObjective(outsideVault)).toBeNull();
    expect(mc.findNearbyPickups(outsideVault).some((p) => p.id === 'pk/s4-core')).toBe(false);

    // Once activeRoomId reaches room/s4-core (post room/s3-terminal), approaching from the south
    // (past locked door/extraction, whose unlock depends on extracting the core) must SUCCEED.
    const save = mc.exportSave();
    mc.importSave({
      ...save,
      rooms: {
        ...save.rooms,
        'room/hub-breaker': { completed: true },
        'room/s1-valve': { completed: true },
        'room/s1-keycard': { completed: true },
        'room/s2-stealth': { completed: true },
        'room/s3-terminal': { completed: true }
      }
    });
    expect(mc.activeRoomId).toBe('room/s4-core');
    expect(mc.doors['door/extraction']?.status).toBe('locked');
    expect(mc.findNearbyPickups(outsideVault).some((p) => p.id === 'pk/s4-core')).toBe(true);
    expect(mc.nearestObjective(outsideVault)?.id).toBe('room/s4-core');

    // Non-finite coordinates must fail closed (never match objectives, pickups, or trigger threats).
    const nanPos = { x: Number.NaN, y: 0, z: 30 };
    const infPos = { x: Number.POSITIVE_INFINITY, y: 0, z: 30 };
    expect(mc.nearestObjective(nanPos)).toBeNull();
    expect(mc.nearestObjective(infPos)).toBeNull();
    expect(mc.findNearbyPickups(nanPos)).toHaveLength(0);
    expect(mc.findNearbyPickups(infPos)).toHaveLength(0);
    mc.step({ dt: 1.0, playerPos: nanPos, stance: 'stand' });
    expect(mc.integrity).toBe(100);
  });
});
