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
    expect(DEFAULT_V4_ANCHORS.doors['door/branch-b']!.z).toBeCloseTo(19.55, 4);
    expect(DEFAULT_V4_ANCHORS.doors['door/branch-c']!.z).toBeCloseTo(19.55, 4);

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
  });
});
