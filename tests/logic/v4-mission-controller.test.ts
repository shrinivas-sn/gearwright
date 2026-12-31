import { describe, expect, it } from 'vitest';
import { S1_VAULT_ENCLOSURE } from '../../src/levels/branch-a.ts';
import { S3_VAULT_ENCLOSURE } from '../../src/levels/branch-c.ts';
import {
  DEFAULT_LASER_HALF_WIDTH,
  DEFAULT_V4_ANCHORS,
  DEFAULT_V4_ENCLOSURE_WALLS,
  INTEGRITY_REGEN_DELAY_SEC,
  INTEGRITY_REGEN_PER_SEC,
  laserHalfWidthOf,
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

  it('sorts findNearbyPickups nearest-first so pk/hub-pistol beats nearby ammo/AR when standing beside it', () => {
    const mc = new V4MissionController();
    const nearPistol = { x: -1.85, y: 0.05, z: 12.6 };
    const listPistol = mc.findNearbyPickups(nearPistol);
    expect(listPistol[0]?.id).toBe('pk/hub-pistol');
    expect(mc.hudSnapshot(nearPistol).nearbyPrompt).toContain('Fitter P9');

    const nearAmmo = { x: -2.8, y: 0.05, z: 12.2 };
    expect(mc.findNearbyPickups(nearAmmo)[0]?.id).toBe('pk/hub-ammo-762');

    const nearAr = { x: -3.45, y: 0.05, z: 11.15 };
    expect(mc.findNearbyPickups(nearAr)[0]?.id).toBe('pk/hub-ar');

    // Non-finite radius fails closed.
    expect(mc.findNearbyPickups(nearPistol, Number.NaN)).toHaveLength(0);
    expect(mc.findNearbyPickups(nearPistol, -1)).toHaveLength(0);
  });

  it('regenerates integrity only after the out-of-combat grace delay and caps cleanly at maxIntegrity', () => {
    const mc = new V4MissionController({
      threats: [
        {
          id: 'turret/s3-vault',
          kind: 'turret',
          roomId: 'room/s3-terminal',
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
          dps: 160
        }
      ]
    });
    const tPos = DEFAULT_V4_ANCHORS.threats['turret/s3-vault']!;
    // Take 40 damage (0.25 s * 160 dps).
    mc.step({ dt: 0.25, playerPos: { x: tPos.x, y: 0, z: tPos.z }, stance: 'stand' });
    expect(mc.integrity).toBeCloseTo(60, 4);

    // Move to safety in hub; during grace delay integrity must not regenerate yet.
    const safePos = { x: -4.5, y: 0.02, z: 12.0 };
    const delaySteps = Math.floor((INTEGRITY_REGEN_DELAY_SEC - 0.1) / 0.25);
    for (let i = 0; i < delaySteps; i += 1) {
      mc.step({ dt: 0.25, playerPos: safePos, stance: 'stand' });
    }
    expect(mc.integrity).toBeCloseTo(60, 4);

    // Once grace delay expires, integrity regenerates at INTEGRITY_REGEN_PER_SEC.
    for (let i = 0; i < 4; i += 1) mc.step({ dt: 0.25, playerPos: safePos, stance: 'stand' });
    expect(mc.integrity).toBeGreaterThan(60);
    expect(mc.integrity).toBeLessThanOrEqual(60 + INTEGRITY_REGEN_PER_SEC * 1.25);

    // Continue until capped at 100, then verify version stops churning.
    for (let i = 0; i < 25; i += 1) mc.step({ dt: 0.25, playerPos: safePos, stance: 'stand' });
    expect(mc.integrity).toBe(100);
    const vFull = mc.version;
    mc.step({ dt: 0.25, playerPos: safePos, stance: 'stand' });
    expect(mc.version).toBe(vFull);
  });

  it('restores integrity, clears threat detection, and opens completed doors on importSave', () => {
    const mc = new V4MissionController();
    const camPos = DEFAULT_V4_ANCHORS.threats['cam/s2-north']!;
    mc.step({ dt: 0.25, playerPos: { x: camPos.x, y: 0, z: camPos.z - 4.0 }, stance: 'stand' });
    expect(mc.threats.find((t) => t.id === 'cam/s2-north')!.detection).toBeGreaterThan(0);

    // Damage the player near turret/s3-vault.
    mc.step({ dt: 0.25, playerPos: { x: 16.2, y: 0.01, z: 26.4 }, stance: 'stand' });
    expect(mc.integrity).toBeLessThan(100);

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
    expect(mc.integrity).toBe(100);
    expect(mc.threats.find((t) => t.id === 'cam/s2-north')!.detection).toBe(0);
    expect(mc.threats.find((t) => t.id === 'turret/s3-vault')!.disabled).toBe(true);
    expect(mc.doors['door/branch-a']?.status).toBe('open');
    expect(mc.doors['door/s3-vault']?.status).toBe('open');
    expect(mc.doors['door/extraction']?.status).toBe('locked');

    // Fresh controller importing the same save must agree identically on completed-room threat disabled state.
    const freshMc = new V4MissionController();
    freshMc.importSave(mc.exportSave());
    expect(freshMc.threats.find((t) => t.id === 'turret/s3-vault')!.disabled).toBe(true);

    // Checkpoint for room/s4-core must take ZERO turret damage even when turret/s3-vault is live
    // (shielded behind S3_VAULT_ENCLOSURE's solid west pier).
    const cp = DEFAULT_V4_ANCHORS.checkpoints['room/s4-core']!;
    const liveTurretMc = new V4MissionController();
    liveTurretMc.step({ dt: 1.0, playerPos: cp, stance: 'stand' });
    expect(liveTurretMc.integrity).toBe(100);

    // laser/s4-core hitbox must match its rendered 2.16 m beam centered at x = 22.0 ([20.92, 23.08]).
    const laserMc = new V4MissionController({
      threats: [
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
          periodSec: 2.0,
          phaseSec: 0.0,
          active: true,
          detection: 0,
          dps: 50
        }
      ]
    });
    const laserPos = DEFAULT_V4_ANCHORS.threats['laser/s4-core']!;
    expect(laserPos.x).toBe(22.0);
    expect(laserHalfWidthOf('laser/s4-core')).toBeCloseTo(1.08, 4);
    // Standing outside the 2.16 m beam (west at x = 20.5 or east at x = 23.4) takes ZERO damage.
    laserMc.step({ dt: 0.25, playerPos: { x: 20.5, y: 0.02, z: 29.0 }, stance: 'stand' });
    laserMc.step({ dt: 0.25, playerPos: { x: 23.4, y: 0.02, z: 29.0 }, stance: 'stand' });
    expect(laserMc.integrity).toBe(100);
    // Standing inside the beam hits cleanly.
    laserMc.step({ dt: 0.25, playerPos: { x: 22.0, y: 0.02, z: 29.0 }, stance: 'stand' });
    expect(laserMc.integrity).toBeLessThan(100);

    // DEFAULT_V4_ENCLOSURE_WALLS must match S1_VAULT_ENCLOSURE / S3_VAULT_ENCLOSURE solid ground piers.
    const expectedPiers = [...S1_VAULT_ENCLOSURE.colliders, ...S3_VAULT_ENCLOSURE.colliders].filter(
      (c) => c.max.y > 0.01 && c.min.y < 1.5
    );
    expect(DEFAULT_V4_ENCLOSURE_WALLS).toEqual(expectedPiers);
  });

  it('frames freestanding v4 doors with non-overlapping solid enclosures matching frame bounds', () => {
    const eps = 1e-4;
    const overlap = (
      a: { min: { x: number; y: number; z: number }; max: { x: number; y: number; z: number } },
      b: { min: { x: number; y: number; z: number }; max: { x: number; y: number; z: number } }
    ) =>
      a.min.x < b.max.x - eps &&
      a.max.x > b.min.x + eps &&
      a.min.y < b.max.y - eps &&
      a.max.y > b.min.y + eps &&
      a.min.z < b.max.z - eps &&
      a.max.z > b.min.z + eps;

    for (const [label, world] of [
      ['S1_VAULT_ENCLOSURE', S1_VAULT_ENCLOSURE],
      ['S3_VAULT_ENCLOSURE', S3_VAULT_ENCLOSURE]
    ] as const) {
      expect(world.colliders.length, `${label} colliders`).toBeGreaterThanOrEqual(3);
      for (let i = 0; i < world.meshes.length; i += 1) {
        expect(world.meshes[i]!.max.y, `${label} mesh ${i} clears 3.74m cable bridge`).toBeLessThan(3.74);
        for (let j = i + 1; j < world.meshes.length; j += 1) {
          expect(overlap(world.meshes[i]!, world.meshes[j]!), `${label} self-overlap ${i}/${j}`).toBe(false);
        }
      }
    }

    // No enclosure collider intrudes into the walkable interior of any v4 door leaf (±1.10 m, y < 2.92 m).
    const allEnclosureColliders = [...S1_VAULT_ENCLOSURE.colliders, ...S3_VAULT_ENCLOSURE.colliders];
    for (const id of ['door/s1-vault', 'door/s3-vault', 'door/extraction'] as const) {
      const p = DEFAULT_V4_ANCHORS.doors[id]!;
      const opening = {
        min: { x: p.x - 1.1, y: 0, z: p.z - 0.2 },
        max: { x: p.x + 1.1, y: 2.9, z: p.z + 0.2 }
      };
      for (const c of allEnclosureColliders) {
        expect(overlap(opening, c), `${id} opening blocked`).toBe(false);
      }
    }

    // Crucible extraction east wing meets the room east wall (x = 24.0) flush.
    expect(S3_VAULT_ENCLOSURE.colliders.some((c) => Math.abs(c.max.x - 24.0) < 1e-4)).toBe(true);
  });

  it('does not reset integrity regen cooldown inside an inactive pulsed laser gate', () => {
    const mc = new V4MissionController({
      threats: [
        {
          id: 'turret/s3-vault',
          kind: 'turret',
          roomId: 'room/s3-terminal',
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
          dps: 160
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
          periodSec: 20.0,
          phaseSec: 10.0,
          active: false,
          detection: 0,
          dps: 50
        }
      ]
    });
    const tPos = DEFAULT_V4_ANCHORS.threats['turret/s3-vault']!;
    mc.step({ dt: 0.25, playerPos: { x: tPos.x, y: 0, z: tPos.z }, stance: 'stand' });
    expect(mc.integrity).toBeCloseTo(60, 4);

    // Stand inside laser/s2-mid footprint while its beam is OFF (phase 10..20 s of 20 s period).
    const offLaserPos = DEFAULT_V4_ANCHORS.threats['laser/s2-mid']!;
    const stepsPastDelay = Math.ceil((INTEGRITY_REGEN_DELAY_SEC + 1.0) / 0.25);
    for (let i = 0; i < stepsPastDelay; i += 1) {
      mc.step({ dt: 0.25, playerPos: { x: offLaserPos.x, y: 0, z: offLaserPos.z }, stance: 'stand' });
    }
    expect(mc.threats.find((t) => t.id === 'laser/s2-mid')!.active).toBe(false);
    expect(mc.integrity).toBeGreaterThan(60);
  });

  it('fails closed on negative/NaN radius, preserves lastPlayerPos on NaN step, restores threat hp on importSave/checkpoint, and aligns s4-core prompt', () => {
    expect(laserHalfWidthOf('laser/unknown-id')).toBe(DEFAULT_LASER_HALF_WIDTH);

    const mc = new V4MissionController();
    const breakerPos = DEFAULT_V4_ANCHORS.objectives['room/hub-breaker']!;
    expect(mc.nearestObjective(breakerPos, -1)).toBeNull();
    expect(mc.nearestObjective(breakerPos, 0)).toBeNull();
    expect(mc.nearestObjective(breakerPos, Number.NaN)).toBeNull();

    // Seed valid lastPlayerPos at breaker, then pass a NaN step; no-arg hudSnapshot must not lose prompt.
    mc.step({ dt: 0.05, playerPos: breakerPos, stance: 'stand' });
    expect(mc.hudSnapshot().nearbyPrompt).toContain('Restore Gallery Power');
    mc.step({ dt: 0.05, playerPos: { x: Number.NaN, y: 0, z: 0 }, stance: 'stand' });
    expect(mc.hudSnapshot().nearbyPrompt).toContain('Restore Gallery Power');

    // Disable turret/s3-vault (hp -> 0), then importSave with room/s3-terminal uncompleted; hp must restore.
    const tPos = DEFAULT_V4_ANCHORS.threats['turret/s3-vault']!;
    mc.step({
      dt: 0.1,
      playerPos: { x: -4.5, y: 0.02, z: 12.0 },
      stance: 'stand',
      bulletHits: [{ threatId: 'turret/s3-vault', damage: 200 }]
    });
    expect(mc.threats.find((t) => t.id === 'turret/s3-vault')!.disabled).toBe(true);
    expect(mc.threats.find((t) => t.id === 'turret/s3-vault')!.hp).toBe(0);

    const save = mc.exportSave();
    mc.importSave(save);
    const revivedTurret = mc.threats.find((t) => t.id === 'turret/s3-vault')!;
    expect(revivedTurret.disabled).toBe(false);
    expect(revivedTurret.hp).toBe(60);

    // Checkpoint reset must also restore hp of revived threats in uncompleted rooms.
    mc.step({
      dt: 0.05,
      playerPos: { x: -4.5, y: 0.02, z: 12.0 },
      stance: 'stand',
      bulletHits: [{ threatId: 'cam/s2-north', damage: 100 }]
    });
    expect(mc.threats.find((t) => t.id === 'cam/s2-north')!.hp).toBe(0);
    // Kill player with live turret to trigger checkpoint reset.
    for (let i = 0; i < 16; i += 1) {
      const out = mc.step({ dt: 0.25, playerPos: { x: tPos.x, y: 0, z: tPos.z }, stance: 'stand' });
      if (out.resetTo !== undefined) break;
    }
    expect(mc.threats.find((t) => t.id === 'cam/s2-north')!.disabled).toBe(false);
    expect(mc.threats.find((t) => t.id === 'cam/s2-north')!.hp).toBe(30);

    // At room/s4-core before picking up pk/s4-core, prompt must say Pick Core Cell; after pickup, Extract Regulator Core.
    mc.importSave({
      ...mc.exportSave(),
      rooms: {
        ...mc.exportSave().rooms,
        'room/hub-breaker': { completed: true },
        'room/s1-valve': { completed: true },
        'room/s1-keycard': { completed: true },
        'room/s2-stealth': { completed: true },
        'room/s3-terminal': { completed: true }
      }
    });
    const corePos = { x: 22.8, y: 0.05, z: 29.85 };
    expect(mc.hudSnapshot(corePos).nearbyPrompt).toContain('Pick Core Cell');
    expect(mc.pickup('pk/s4-core', corePos).ok).toBe(true);
    expect(mc.hudSnapshot(corePos).nearbyPrompt).toContain('Extract Regulator Core');
    // Verify anchor placements clear S1_VAULT_ENCLOSURE west pier and cm3-shutoff/floor.
    const bp2 = mc.pickups.find((p) => p.id === 'pk/s1-bp2')!;
    expect(bp2.z - 0.32).toBeGreaterThan(-2.76);
    const s4Crate = DEFAULT_V4_ANCHORS.objectives['room/s4-core']!;
    expect(s4Crate.y).toBe(0);
    expect(Math.hypot(s4Crate.x - 21.4, s4Crate.z - 30.0)).toBeGreaterThan(1.0);
    expect(DEFAULT_V4_ANCHORS.objectives['room/hub-breaker']!.z).toBeCloseTo(8.6, 2);
  });
});
