import { describe, expect, it, vi } from 'vitest';

import { vec3, vec3Length, type Vec3 } from '../../src/core/vec3.ts';
import {
  WEAPON_DEFINITIONS,
  weaponDefinitionOf,
  type WeaponDefinition
} from '../../src/data/weapons.ts';
import {
  DEFAULT_WEAPON_TUNING,
  WeaponSystem,
  segmentBoxEntry,
  segmentOrientedBoxEntry,
  type HitVolume,
  type WeaponStepInput,
  type WeaponTuning
} from '../../src/gameplay/weapon-system.ts';
import type {
  CapsuleSpec,
  InteractionHit,
  InteractableVolume,
  MoveResult,
  PhysicsPort,
  RayHit,
  SocketVolume,
  StaticCollider
} from '../../src/ports/physics-port.ts';

/**
 * Bullets need a *world* hit to stop on, so the fake is a plane perpendicular to −Z at
 * `planeZ` (bullets leave `MUZZLE` aimed down −Z). Distances are metres along the swept
 * segment, matching the real port's contract: `direction` need not be normalized and
 * `maxDistance` is metres, so the weapon system's integration is exercised for real.
 */
class FakePhysics implements PhysicsPort {
  readonly kind = 'fake';
  /** World plane at this z, or null for open air. */
  planeZ: number | null = null;
  castCalls = 0;

  castRay(origin: Vec3, direction: Vec3, maxDistance: number): RayHit | null {
    this.castCalls += 1;
    if (this.planeZ === null) return null;
    const length = vec3Length(direction);
    if (!(length > 1e-9)) return null;
    // Unit direction, then metres to the plane.
    const unitZ = direction.z / length;
    if (Math.abs(unitZ) < 1e-9) return null;
    const distance = (this.planeZ - origin.z) / unitZ;
    if (!(distance >= 0) || distance > maxDistance) return null;
    return {
      distance,
      point: vec3(
        origin.x + (direction.x / length) * distance,
        origin.y + (direction.y / length) * distance,
        origin.z + (direction.z / length) * distance
      ),
      normal: vec3(0, 0, 1)
    };
  }

  castSphere(_origin: Vec3, _radius: number, _direction: Vec3, _maxDistance: number): RayHit | null {
    return null;
  }

  moveAndSlide(feet: Vec3, displacement: Vec3, _spec: CapsuleSpec, out: Vec3): MoveResult {
    out.x = feet.x + displacement.x;
    out.y = feet.y + displacement.y;
    out.z = feet.z + displacement.z;
    return { position: out, hitWall: false, hitHead: false, supported: true, groundY: out.y };
  }

  isPoseValid(_feet: Vec3, _spec: CapsuleSpec): boolean {
    return true;
  }

  setStaticColliders(_colliders: ReadonlyArray<StaticCollider>): void {}

  setCarryableColliders(_colliders: ReadonlyArray<StaticCollider>): void {}

  setInteractableVolumes(_volumes: ReadonlyArray<InteractableVolume>): void {}

  setSocketVolumes(_volumes: ReadonlyArray<SocketVolume>): void {}

  overlapSocketVolumes(_min: Vec3, _max: Vec3): ReadonlyArray<string> {
    return [];
  }

  queryInteractionRay(
    _origin: Vec3,
    _direction: Vec3,
    _maxDistance: number
  ): ReadonlyArray<InteractionHit> {
    return [];
  }

  isBoxBlocked(_min: Vec3, _max: Vec3): boolean {
    return false;
  }

  dispose(): void {}
}

const DT = 1 / 30;
/** Every bullet in this suite leaves here, aimed down −Z. */
const MUZZLE = vec3(0, 1.2, 0);
const AHEAD = vec3(0, 0, -1);

function definitionOf(id: string): WeaponDefinition {
  const definition = weaponDefinitionOf(id);
  if (definition === null) throw new Error(`test needs a definition for ${id}`);
  return definition;
}

const AR = definitionOf('weapon/ar-vanguard');
const DMR = definitionOf('weapon/dmr-longline');
const SHOTGUN = definitionOf('weapon/shotgun-yardboss');

function input(overrides: Partial<WeaponStepInput> = {}): WeaponStepInput {
  return {
    firePressed: false,
    fireHeld: false,
    ads: false,
    reload: false,
    fireModeNext: false,
    switchNext: false,
    slot: null,
    crouched: false,
    grounded: true,
    speed: 0,
    walkSpeed: 3.6,
    muzzle: MUZZLE,
    aimDirection: AHEAD,
    hitVolumes: [],
    ...overrides
  };
}

function makeSystem(options: {
  loadout?: ReadonlyArray<string>;
  tuning?: Partial<WeaponTuning>;
  physics?: FakePhysics;
} = {}): { system: WeaponSystem; physics: FakePhysics } {
  const physics = options.physics ?? new FakePhysics();
  const system = new WeaponSystem(
    physics,
    WEAPON_DEFINITIONS,
    options.loadout ?? ['weapon/ar-vanguard'],
    options.tuning
  );
  return { system, physics };
}

/** Steps the system and returns the per-step results, in order. */
function run(
  system: WeaponSystem,
  steps: number,
  overrides: Partial<WeaponStepInput> = {}
): ReturnType<WeaponSystem['step']>[] {
  const results: ReturnType<WeaponSystem['step']>[] = [];
  for (let index = 0; index < steps; index += 1) {
    results.push(system.step(DT, input(overrides)));
  }
  return results;
}

const shotCount = (results: ReadonlyArray<ReturnType<WeaponSystem['step']>>): number =>
  results.reduce((total, result) => total + result.shots.length, 0);

describe('segmentBoxEntry — the pure segment/box test', () => {
  const box = { min: vec3(-1, -1, -3), max: vec3(1, 1, -2) };

  it('reports the entry distance along a unit segment', () => {
    const hit = segmentBoxEntry(vec3(0, 0, 0), vec3(0, 0, -1), box, 10);
    expect(hit?.distance).toBeCloseTo(2, 6);
    expect(hit?.axis).toBe('z');
    // The bullet crosses the box's z = −2 face, whose outward normal is +Z.
    expect(hit?.sign).toBe(1);
  });

  it('returns null for a segment that misses the box', () => {
    expect(segmentBoxEntry(vec3(5, 0, 0), vec3(0, 0, -1), box, 10)).toBeNull();
  });

  it('returns null when the entry lies beyond maxDistance', () => {
    expect(segmentBoxEntry(vec3(0, 0, 0), vec3(0, 0, -1), box, 1.5)).toBeNull();
  });

  it('reports distance 0 for an origin already inside the box', () => {
    const hit = segmentBoxEntry(vec3(0, 0, -2.5), vec3(0, 0, -1), box, 10);
    expect(hit?.distance).toBe(0);
  });
});

describe('segmentOrientedBoxEntry — yaw-rotated segment/box test', () => {
  // Long bar: 2.0 m along local X, 1.0 m tall, 0.4 m thick along local Z.
  const bar = {
    center: vec3(0, 0, -3),
    halfExtents: vec3(1.0, 0.5, 0.2),
    yaw: Math.PI / 2
  };

  it('hits the true Z face of a 90-degree rotated bar and reports the outward world normal', () => {
    const hit = segmentOrientedBoxEntry(vec3(0, 0, 0), vec3(0, 0, -1), bar, 10);
    expect(hit).not.toBeNull();
    // At yaw = pi/2, local +X (half 1.0) aligns with world -Z, so the near face is z = -2.0.
    expect(hit!.distance).toBeCloseTo(2.0, 6);
    expect(hit!.normal.x).toBeCloseTo(0, 6);
    expect(hit!.normal.y).toBeCloseTo(0, 6);
    expect(hit!.normal.z).toBeCloseTo(1, 6);
  });

  it('misses empty air outside the narrow sides of a 90-degree rotated bar', () => {
    expect(segmentOrientedBoxEntry(vec3(0.6, 0, 0), vec3(0, 0, -1), bar, 10)).toBeNull();
    expect(segmentOrientedBoxEntry(vec3(-0.6, 0, 0), vec3(0, 0, -1), bar, 10)).toBeNull();
  });

  it('misses the inflated AABB corner of a 45-degree rotated bar and rotates the hit normal', () => {
    const diag = {
      center: vec3(0, 0, -3),
      halfExtents: vec3(1.0, 0.5, 0.15),
      yaw: Math.PI / 4
    };
    // Inflated AABB spans |x| <= 0.813 and z in [-3.813, -2.187]. At x = 0.78 the ray enters
    // the inflated AABB at z = -2.187 (distance 2.187), whereas the rotated bar is empty until
    // z = -3.568 (distance 3.568). With maxDistance = 3.0 it must miss cleanly.
    const inflatedAabb = { min: vec3(-0.813, -0.5, -3.813), max: vec3(0.813, 0.5, -2.187) };
    expect(segmentBoxEntry(vec3(0.78, 0, 0), vec3(0, 0, -1), inflatedAabb, 3.0)).not.toBeNull();
    expect(segmentOrientedBoxEntry(vec3(0.78, 0, 0), vec3(0, 0, -1), diag, 3.0)).toBeNull();
    // Longer ray does reach the diagonal +Z face near the far tip.
    const cornerHit = segmentOrientedBoxEntry(vec3(0.78, 0, 0), vec3(0, 0, -1), diag, 10);
    expect(cornerHit).not.toBeNull();
    expect(cornerHit!.distance).toBeGreaterThan(3.5);

    // Shooting the centre strikes the near +Z local face whose world normal is (sin pi/4, 0, cos pi/4).
    const hit = segmentOrientedBoxEntry(vec3(0, 0, 0), vec3(0, 0, -1), diag, 10);
    expect(hit).not.toBeNull();
    expect(hit!.normal.x).toBeCloseTo(Math.SQRT1_2, 6);
    expect(hit!.normal.y).toBeCloseTo(0, 6);
    expect(hit!.normal.z).toBeCloseTo(Math.SQRT1_2, 6);
    expect(Math.hypot(hit!.normal.x, hit!.normal.y, hit!.normal.z)).toBeCloseTo(1, 6);
  });

  it('stops a WeaponSystem bullet against HitVolume.obb instead of its unrotated AABB', () => {
    const { system, physics } = makeSystem({
      loadout: [AR.id],
      tuning: { poolSize: 8 }
    });
    const flatAr: WeaponDefinition = {
      ...AR,
      id: 'test/flat-obb',
      bulletDrop: 0,
      spread: { ...AR.spread, base: 0, perShot: 0, move: 0 }
    };
    const obbPhysics = new FakePhysics();
    obbPhysics.planeZ = -40;
    const obbSystem = new WeaponSystem(obbPhysics, [flatAr], [flatAr.id]);
    physics.planeZ = -40;

    // A narrow bar centred at z = -3, yawed 45° so its inflated AABB spans x in [-0.85, 0.85]
    // and z in [-3.85, -2.15]. At x = 0.75 the bar lies behind z = -3.45, so a wall at z = -3.0
    // intercepts the shot before the real bar (an AABB test would falsely hit the part at -2.15).
    const rotatedPart: HitVolume = {
      id: 'pipe-rotated',
      kind: 'part',
      min: vec3(-0.85, 0.5, -3.85),
      max: vec3(0.85, 1.5, -2.15),
      obb: {
        center: vec3(0, 1.0, -3.0),
        halfExtents: vec3(1.0, 0.5, 0.2),
        yaw: Math.PI / 4
      }
    };

    const wallPhysics = new FakePhysics();
    wallPhysics.planeZ = -3.0;
    const missSystem = new WeaponSystem(wallPhysics, [flatAr], [flatAr.id]);
    const miss = missSystem.step(
      DT,
      input({
        firePressed: true,
        muzzle: vec3(0.75, 1.0, 0),
        aimDirection: vec3(0, 0, -1),
        hitVolumes: [rotatedPart]
      })
    );
    expect(miss.impacts).toHaveLength(1);
    expect(miss.impacts[0]?.hitKind).toBe('world');
    expect(miss.impacts[0]?.point.z).toBeCloseTo(-3.0, 3);

    const hit = obbSystem.step(
      DT,
      input({
        firePressed: true,
        muzzle: vec3(0, 1.0, 0),
        aimDirection: vec3(0, 0, -1),
        hitVolumes: [rotatedPart]
      })
    );
    expect(hit.impacts).toHaveLength(1);
    expect(hit.impacts[0]?.hitId).toBe('pipe-rotated');
    expect(hit.impacts[0]?.normal.x).toBeCloseTo(Math.SQRT1_2, 5);
    expect(hit.impacts[0]?.normal.z).toBeCloseTo(Math.SQRT1_2, 5);
    // Keep unused variable referenced cleanly.
    expect(system.liveBullets).toBe(0);
  });
});

describe('WeaponSystem — construction', () => {
  it('opens on the first loadout slot with a full magazine', () => {
    const { system } = makeSystem({ loadout: ['weapon/ar-vanguard', 'weapon/dmr-longline'] });
    const view = system.snapshot();
    expect(view.weaponId).toBe(AR.id);
    expect(view.activeSlot).toBe(0);
    expect(view.slotCount).toBe(2);
    expect(view.magazine).toBe(AR.magazineSize);
    expect(view.reserve).toBe(AR.reserveAmmo);
    expect(view.classLabel).toBe('Assault rifle');
    expect(view.canFire).toBe(true);
  });

  it('skips a loadout entry the table does not hold, and warns', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const { system } = makeSystem({ loadout: ['weapon/nope', 'weapon/ar-vanguard'] });
      expect(system.snapshot().slotCount).toBe(1);
      expect(system.snapshot().weaponId).toBe(AR.id);
      expect(warn).toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });

  it('throws when the loadout resolves to nothing usable', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      expect(() => makeSystem({ loadout: ['weapon/nope'] })).toThrow(/no usable weapons/);
    } finally {
      warn.mockRestore();
    }
  });
});

describe('WeaponSystem — fire control and cadence', () => {
  it('gates full auto at the authored rpm rather than the step rate', () => {
    const { system } = makeSystem();
    // 630 rpm → 0.0952 s between rounds; at 1/30 s steps that is one round every 3rd step.
    const results = run(system, 10, { fireHeld: true });
    expect(shotCount(results)).toBe(4);
    expect(shotCount(results)).toBeLessThan(10);
    // The steps in between are honest about why nothing happened.
    expect(results[1]?.refused).toBe('cooldown');
    expect(results[1]?.shots).toHaveLength(0);
  });

  it('fires a semi-auto weapon once per press and never on a hold', () => {
    const { system } = makeSystem({ loadout: ['weapon/dmr-longline'] });
    const first = system.step(DT, input({ firePressed: true }));
    expect(first.shots).toHaveLength(1);

    const held = run(system, 12, { fireHeld: true });
    expect(shotCount(held)).toBe(0);

    const second = system.step(DT, input({ firePressed: true }));
    expect(second.shots).toHaveLength(1);
  });

  it('fires exactly a burst and stops, even with the trigger held', () => {
    const burst: WeaponDefinition = {
      ...AR,
      id: 'test/burst',
      name: 'Test Burst',
      fireModes: ['burst'],
      burstCount: 3,
      rpm: 600
    };
    const physics = new FakePhysics();
    const system = new WeaponSystem(physics, [burst, ...WEAPON_DEFINITIONS], ['test/burst']);
    // One press starts the burst; the held trigger must not start another.
    const start = system.step(DT, input({ firePressed: true, fireHeld: true }));
    const held = run(system, 20, { fireHeld: true });
    expect(shotCount([start, ...held])).toBe(3);
  });

  it('cycles fire modes on B and reports the change', () => {
    const { system } = makeSystem();
    expect(system.snapshot().fireMode).toBe('auto');

    const toSingle = system.step(DT, input({ fireModeNext: true }));
    expect(toSingle.fireModeChanged).toBe('single');
    expect(toSingle.view.fireModeLabel).toBe('SINGLE');

    const backToAuto = run(system, 1, {});
    expect(backToAuto[0]?.fireModeChanged).toBeNull();
    expect(system.step(DT, input({ fireModeNext: true })).fireModeChanged).toBe('auto');
  });

  it('will not cycle the mode of a single-mode weapon', () => {
    const { system } = makeSystem({ loadout: ['weapon/dmr-longline'] });
    const result = system.step(DT, input({ fireModeNext: true }));
    expect(result.fireModeChanged).toBeNull();
    expect(result.view.canCycleFireMode).toBe(false);
  });
});

describe('WeaponSystem — ammo', () => {
  it('refuses an empty trigger and says why', () => {
    const { system } = makeSystem();
    // 30 rounds on full auto, one every 3 steps.
    const results = run(system, 30 * 3, { fireHeld: true });
    expect(shotCount(results)).toBe(AR.magazineSize);
    const after = system.step(DT, input({ fireHeld: true }));
    expect(after.shots).toHaveLength(0);
    expect(after.refused).toBe('empty');
    expect(after.view.canFire).toBe(false);
  });

  it('reloads from reserve over the tactical duration when a round is chambered', () => {
    const { system } = makeSystem();
    system.step(DT, input({ firePressed: true }));
    const start = system.step(DT, input({ reload: true }));
    expect(start.reloadStarted).toBe(true);
    expect(start.view.reloading).toBe(true);

    const steps = Math.ceil(AR.reloadTime / DT);
    const finished = run(system, steps);
    expect(finished[steps - 1]?.reloadFinished).toBe(true);
    expect(system.snapshot().magazine).toBe(AR.magazineSize);
    // One round was fired before the reload, so exactly one came out of the reserve.
    expect(system.snapshot().reserve).toBe(AR.reserveAmmo - 1);
  });

  it('takes the longer, empty reload when the magazine is dry', () => {
    const { system } = makeSystem();
    run(system, 30 * 3, { fireHeld: true });
    expect(system.snapshot().magazine).toBe(0);

    const started = system.step(DT, input({ reload: true }));
    expect(started.reloadStarted).toBe(true);

    // Count the steps to completion: a dry reload must outlast the tactical duration.
    const ceiling = Math.ceil(AR.reloadEmptyTime / DT) + 5;
    let steps = 0;
    let finished = false;
    while (!finished && steps < ceiling) {
      finished = run(system, 1)[0]?.reloadFinished ?? false;
      steps += 1;
    }
    expect(finished).toBe(true);
    expect(steps).toBeGreaterThan(AR.reloadTime / DT);
    expect(steps).toBeLessThanOrEqual(AR.reloadEmptyTime / DT + 1);
    expect(system.snapshot().magazine).toBe(AR.magazineSize);
    expect(system.snapshot().reserve).toBe(AR.reserveAmmo - AR.magazineSize);
  });

  it('cancels a reload when the player switches weapon', () => {
    const { system } = makeSystem({ loadout: ['weapon/ar-vanguard', 'weapon/dmr-longline'] });
    system.step(DT, input({ firePressed: true }));
    system.step(DT, input({ reload: true }));
    expect(system.snapshot().reloading).toBe(true);

    const switched = system.step(DT, input({ slot: 1 }));
    expect(switched.switchedTo).toBe(1);
    expect(switched.view.reloading).toBe(false);

    // Back to the rifle: the cancelled reload never topped the magazine up.
    run(system, Math.ceil(DMR.swapTime / DT) + 1, {});
    const back = system.step(DT, input({ slot: 0 }));
    expect(back.view.reloading).toBe(false);
    run(system, Math.ceil(AR.swapTime / DT) + 1, {});
    expect(system.snapshot().magazine).toBe(AR.magazineSize - 1);
  });

  it('refuses a reload it cannot pay for, and refuses one while reloading', () => {
    const { system } = makeSystem();
    run(system, 30 * 3, { fireHeld: true });
    // Burn the reserve dry first (the tactical path tops up from it), then fail to reload.
    const dry = new WeaponSystem(new FakePhysics(), WEAPON_DEFINITIONS, ['weapon/ar-vanguard']);
    for (let cycle = 0; cycle < 8; cycle += 1) {
      run(dry, 30 * 3, { fireHeld: true });
      dry.step(DT, input({ reload: true }));
      run(dry, Math.ceil(AR.reloadEmptyTime / DT));
    }
    expect(dry.snapshot().reserve).toBe(0);
    const refused = dry.step(DT, input({ reload: true }));
    expect(refused.reloadStarted).toBe(false);

    system.step(DT, input({ reload: true }));
    expect(system.step(DT, input({ reload: true })).reloadStarted).toBe(false);
  });
});

describe('WeaponSystem — recoil', () => {
  it('walks the authored pattern in order, one entry per shot', () => {
    const { system } = makeSystem();
    const stepsForOnePattern = Math.ceil(((AR.recoilPattern.length - 1) * 60) / AR.rpm / DT) + 1;
    const kicks = run(system, stepsForOnePattern, { fireHeld: true })
      .map((result) => result.recoilKick)
      .filter((kick) => kick.pitch !== 0 || kick.yaw !== 0);

    expect(kicks).toHaveLength(AR.recoilPattern.length);
    kicks.forEach((kick, index) => {
      const expected = AR.recoilPattern[index];
      expect(kick.pitch).toBeCloseTo(expected?.pitch ?? 0, 10);
      expect(kick.yaw).toBeCloseTo(expected?.yaw ?? 0, 10);
    });
  });

  it('shrinks the kick while aiming and while crouched', () => {
    const standing = makeSystem();
    const standingKick = standing.system.step(DT, input({ firePressed: true })).recoilKick;

    const aiming = makeSystem();
    // Settle the ADS blend first, then fire: the stance is a property of the shot.
    run(aiming.system, 30, { ads: true });
    const aimedKick = aiming.system.step(DT, input({ ads: true, firePressed: true })).recoilKick;
    expect(Math.abs(aimedKick.pitch)).toBeLessThan(Math.abs(standingKick.pitch));
    expect(Math.abs(aimedKick.pitch)).toBeCloseTo(
      Math.abs(standingKick.pitch) * AR.adsRecoilScale,
      2
    );

    const crouched = makeSystem();
    const crouchKick = crouched.system.step(DT, input({ crouched: true, firePressed: true }))
      .recoilKick;
    expect(Math.abs(crouchKick.pitch)).toBeLessThan(Math.abs(standingKick.pitch));
  });

  it('reports no kick on a step that fired nothing', () => {
    const { system } = makeSystem();
    system.step(DT, input({ firePressed: true }));
    expect(system.step(DT, input({})).recoilKick).toEqual({ pitch: 0, yaw: 0 });
  });
});

describe('WeaponSystem — spread and bloom', () => {
  const AR_STEP = 3;

  it('opens the cone with each shot and closes it when the trigger is released', () => {
    const { system } = makeSystem();
    const spreads: number[] = [];
    for (let step = 0; step < AR_STEP * 3; step += 1) {
      const result = system.step(DT, input({ fireHeld: true }));
      for (const shot of result.shots) spreads.push(shot.spread);
    }
    expect(spreads[0]).toBeCloseTo(AR.spread.base, 6);
    expect(spreads[1]).toBeGreaterThan(spreads[0] ?? 0);
    expect(spreads[2]).toBeGreaterThan(spreads[1] ?? 0);

    const opened = system.snapshot().spread;
    const quiet = run(system, 20, {});
    expect(system.snapshot().spread).toBeLessThan(opened);
    expect(quiet.every((result) => result.shots.length === 0)).toBe(true);
  });

  it('starts the next spray precise again after a release', () => {
    const { system } = makeSystem();
    run(system, AR_STEP * 3, { fireHeld: true });
    const lateShot = system.step(DT, input({ fireHeld: true })).shots[0];
    expect(lateShot?.spread).toBeGreaterThan(AR.spread.base);

    run(system, 4, {}); // release long enough to clear the cooldown
    const fresh = system.step(DT, input({ firePressed: true }));
    expect(fresh.shots).toHaveLength(1);
    expect(fresh.shots[0]?.spread).toBeLessThan(lateShot?.spread ?? 0);

    // With the trigger quiet, the bloom bleeds all the way back to the base cone.
    run(system, 60, {});
    const rested = system.step(DT, input({ firePressed: true }));
    expect(rested.shots[0]?.spread).toBeCloseTo(AR.spread.base, 6);
  });

  it('blooms wider on the move and in the air, and tighter while aiming', () => {
    const firstShotCone = (system: WeaponSystem, overrides: Partial<WeaponStepInput>) =>
      system.step(DT, input(overrides)).shots[0]?.spread ?? -1;

    const still = makeSystem();
    const stillSpread = firstShotCone(still.system, { firePressed: true });
    expect(stillSpread).toBeCloseTo(AR.spread.base, 6);

    const moving = makeSystem();
    const movingSpread = firstShotCone(moving.system, { speed: 3.6, firePressed: true });
    expect(movingSpread).toBeGreaterThan(stillSpread);

    const airborne = makeSystem();
    const airSpread = firstShotCone(airborne.system, { grounded: false, firePressed: true });
    expect(airSpread).toBeGreaterThan(stillSpread);

    const crouched = makeSystem();
    const crouchSpread = firstShotCone(crouched.system, { crouched: true, firePressed: true });
    expect(crouchSpread).toBeLessThan(stillSpread);

    const aiming = makeSystem();
    run(aiming.system, 30, { ads: true });
    const adsSpread = firstShotCone(aiming.system, { ads: true, firePressed: true });
    expect(adsSpread).toBeLessThan(crouchSpread);
  });

  it('is deterministic: the same input sequence produces the same shot directions', () => {
    const sequence: Partial<WeaponStepInput>[] = [];
    for (let step = 0; step < 40; step += 1) {
      sequence.push({
        fireHeld: step % 9 !== 8,
        firePressed: step % 9 === 0,
        ads: step > 20,
        crouched: step % 7 === 0,
        speed: step % 3 === 0 ? 3.6 : 0
      });
    }

    const first = makeSystem();
    const second = makeSystem();
    const directions = (system: WeaponSystem) =>
      sequence.flatMap((overrides) =>
        system.step(DT, input(overrides)).shots.map((shot) => shot.direction)
      );
    const a = directions(first.system);
    const b = directions(second.system);
    expect(a.length).toBeGreaterThan(5);
    expect(b).toEqual(a);
  });
});

describe('WeaponSystem — bullets', () => {
  it('drops a bullet over a long flight', () => {
    const { system, physics } = makeSystem({
      loadout: ['weapon/sniper-tallpine'],
      tuning: { poolSize: 8 }
    });
    physics.planeZ = -150;
    const start = system.step(DT, input({ firePressed: true }));
    expect(start.shots).toHaveLength(1);

    let impact: ReturnType<WeaponSystem['step']>['impacts'][number] | null = null;
    let impactSteps = 0;
    for (let step = 0; step < 40 && impact === null; step += 1) {
      const result = system.step(DT, input({}));
      impactSteps += 1;
      if (result.impacts.length > 0) impact = result.impacts[0] ?? null;
    }
    expect(impact).not.toBeNull();
    expect(impact?.hitKind).toBe('world');
    // 150 m at 300 m/s (10 m a step): the plane is crossed on the 15th step of flight.
    expect(impactSteps).toBeGreaterThanOrEqual(14);
    expect(impactSteps).toBeLessThanOrEqual(15);
    expect(impact?.point.z).toBeCloseTo(-150, 3);
    // The bullet has fallen: the impact is metres below the muzzle line.
    expect(impact?.point.y).toBeLessThan(MUZZLE.y - 0.4);
  });

  it('spawns exactly one impact for a wall hit and recycles the bullet', () => {
    const { system, physics } = makeSystem({ tuning: { poolSize: 8 } });
    physics.planeZ = -3;
    // A 165 m/s round sweeps 5.5 m in one step, so the 3 m wall is crossed on the shot's own
    // step: the shot and its impact are reported together.
    const firing = system.step(DT, input({ firePressed: true }));
    expect(firing.shots).toHaveLength(1);
    expect(firing.impacts).toHaveLength(1);
    expect(firing.impacts[0]?.distance).toBeCloseTo(3, 4);
    expect(firing.impacts[0]?.origin).toEqual({ x: MUZZLE.x, y: MUZZLE.y, z: MUZZLE.z });
    expect(system.liveBullets).toBe(0);

    const after = run(system, 5, {});
    expect(shotCount(after)).toBe(0);
    expect(after.every((result) => result.impacts.length === 0)).toBe(true);
  });

  it('stops a bullet on a loose part the static ray cannot see, and names it', () => {
    const { system, physics } = makeSystem({ tuning: { poolSize: 8 } });
    // A wall far behind the part proves the nearer answer wins.
    physics.planeZ = -40;
    const part: HitVolume = {
      id: 'gear-a',
      kind: 'part',
      min: vec3(-0.5, 0.5, -2.6),
      max: vec3(0.5, 1.8, -1.4)
    };
    const firing = system.step(DT, input({ firePressed: true, hitVolumes: [part] }));

    expect(firing.impacts).toHaveLength(1);
    expect(firing.impacts[0]?.hitKind).toBe('part');
    expect(firing.impacts[0]?.hitId).toBe('gear-a');
    // The near face is 1.4 m ahead of the muzzle, reported in metres (not as a fraction of
    // the 5.5 m step the bullet swept).
    expect(firing.impacts[0]?.distance).toBeGreaterThan(1.3);
    expect(firing.impacts[0]?.distance).toBeLessThan(1.5);
    expect(firing.impacts[0]?.point.z).toBeCloseTo(-1.4, 3);
    expect(firing.impacts[0]?.normal.z).toBeCloseTo(1, 6);
    expect(system.liveBullets).toBe(0);
  });

  it('keeps the pool a fixed budget, reporting each refused spawn', () => {
    const { system } = makeSystem({
      loadout: ['weapon/shotgun-yardboss'],
      tuning: { poolSize: 4 }
    });
    const result = system.step(DT, input({ firePressed: true }));
    expect(result.shots).toHaveLength(1);
    // Eight pellets asked for, four slots: the pool refuses the rest rather than growing.
    expect(system.stats().poolDrops).toBe(SHOTGUN.pellets - 4);
    expect(system.liveBullets).toBe(4);
    expect(system.stats().poolPeak).toBe(4);
  });

  it('expires a bullet at the weapon range and returns it to the pool', () => {
    const { system } = makeSystem({
      loadout: ['weapon/shotgun-yardboss'],
      tuning: { poolSize: 8 }
    });
    system.step(DT, input({ firePressed: true }));
    expect(system.liveBullets).toBeGreaterThan(0);
    // 30 m at 95 m/s is ~9.5 steps of flight; 25 is comfortably past it.
    run(system, 25, {});
    expect(system.liveBullets).toBe(0);
    expect(system.stats().shotsFired).toBe(1);
  });

  it('never exceeds the pool, however much is fired', () => {
    const { system, physics } = makeSystem({
      loadout: ['weapon/shotgun-yardboss'],
      tuning: { poolSize: DEFAULT_WEAPON_TUNING.poolSize }
    });
    physics.planeZ = -20;
    // 20 shells, each waited out at the pump-action's own rpm and topped up from reserve.
    for (let shell = 0; shell < 20; shell += 1) {
      system.step(DT, input({ firePressed: true }));
      run(system, Math.ceil(60 / SHOTGUN.rpm / DT) + 1);
      system.step(DT, input({ reload: true }));
      run(system, Math.ceil(SHOTGUN.reloadTime / DT) + 1);
    }
    expect(system.stats().shotsFired).toBeGreaterThan(10);
    expect(system.stats().poolPeak).toBeLessThanOrEqual(DEFAULT_WEAPON_TUNING.poolSize);
    expect(system.stats().poolDrops).toBe(0);
    expect(system.liveBullets).toBeLessThanOrEqual(DEFAULT_WEAPON_TUNING.poolSize);
  });
});

describe('WeaponSystem — aim stance and switching', () => {
  it('eases the aim blend in and out and publishes a locomotion scale', () => {
    const { system } = makeSystem();
    expect(system.snapshot().adsBlend).toBe(0);
    expect(system.snapshot().moveScale).toBeCloseTo(1, 6);

    run(system, 30, { ads: true });
    expect(system.snapshot().adsBlend).toBeGreaterThan(0.9);
    expect(system.snapshot().moveScale).toBeCloseTo(AR.adsMoveScale, 2);

    run(system, 30, {});
    expect(system.snapshot().adsBlend).toBeLessThan(0.01);
    expect(system.snapshot().moveScale).toBeCloseTo(1, 3);
  });

  it('costs the swap time before the new weapon will fire', () => {
    const { system } = makeSystem({ loadout: ['weapon/ar-vanguard', 'weapon/dmr-longline'] });
    const switched = system.step(DT, input({ switchNext: true }));
    expect(switched.switchedTo).toBe(1);
    expect(switched.view.swapping).toBe(true);

    const early = system.step(DT, input({ firePressed: true }));
    expect(early.shots).toHaveLength(0);
    expect(early.refused).toBe('swapping');

    const steps = Math.ceil(DMR.swapTime / DT);
    run(system, steps, {});
    const ready = system.step(DT, input({ firePressed: true }));
    expect(ready.shots).toHaveLength(1);
    expect(ready.view.weaponId).toBe(DMR.id);
    expect(system.stats().switches).toBe(1);
  });

  it('ignores a slot key it has no weapon for, and a switch to the held slot', () => {
    const { system } = makeSystem({ loadout: ['weapon/ar-vanguard'] });
    expect(system.step(DT, input({ slot: 4 })).switchedTo).toBeNull();
    expect(system.step(DT, input({ slot: 0 })).switchedTo).toBeNull();
    expect(system.stats().switches).toBe(0);
  });

  it('drops in-flight bullets and timers on reset', () => {
    const { system } = makeSystem();
    system.step(DT, input({ firePressed: true }));
    expect(system.liveBullets).toBe(1);
    system.reset();
    expect(system.liveBullets).toBe(0);
    expect(system.snapshot().reloading).toBe(false);
    expect(system.snapshot().adsBlend).toBe(0);
  });
});

describe('WeaponSystem — the read model', () => {
  it('reports the magazine, reserve and slots the HUD prints', () => {
    const { system } = makeSystem({ loadout: ['weapon/ar-vanguard', 'weapon/smg-rumble'] });
    const view = system.snapshot();
    expect(view.slotNames).toEqual(['Vanguard AR', 'Rumble SMG']);
    expect(view.magazineSize).toBe(AR.magazineSize);
    expect(view.reloadProgress).toBe(0);
    expect(view.liveBullets).toBe(0);
  });

  it('progresses a reload from 0 to 1', () => {
    const { system } = makeSystem();
    system.step(DT, input({ firePressed: true }));
    system.step(DT, input({ reload: true }));
    run(system, Math.ceil(AR.reloadTime / DT / 2));
    const middle = system.snapshot().reloadProgress;
    expect(middle).toBeGreaterThan(0.2);
    expect(middle).toBeLessThan(0.9);
  });
});

describe('WeaponSystem — aim basis stability across pitch changes', () => {
  it('does not collapse or drift spread after firing up 45 deg then down 45 deg', () => {
    const { system } = makeSystem({ loadout: ['weapon/ar-vanguard'] });
    const fresh = makeSystem({ loadout: ['weapon/ar-vanguard'] }).system;
    const cooldownSteps = Math.ceil(60 / AR.rpm / DT) + 1;

    // Firing +45 deg then -45 deg previously left scratchUp collinear with the new aim,
    // zeroing scratchRight and scratchUp permanently for the rest of the session.
    const up45 = vec3(0, Math.SQRT1_2, -Math.SQRT1_2);
    const down45 = vec3(0, -Math.SQRT1_2, -Math.SQRT1_2);
    system.step(DT, input({ firePressed: true, aimDirection: up45 }));
    run(system, cooldownSteps, { fireHeld: false, aimDirection: up45 });
    system.step(DT, input({ firePressed: true, aimDirection: down45 }));
    run(system, cooldownSteps + 30, { fireHeld: false, aimDirection: AHEAD });

    // Hold trigger to advance to spray index 2 (SPREAD_PATTERN[1] = { x: 0, y: -1 }).
    system.step(DT, input({ firePressed: true, fireHeld: true, aimDirection: AHEAD }));
    fresh.step(DT, input({ firePressed: true, fireHeld: true, aimDirection: AHEAD }));
    run(system, cooldownSteps - 1, { fireHeld: true, aimDirection: AHEAD });
    run(fresh, cooldownSteps - 1, { fireHeld: true, aimDirection: AHEAD });

    let secondShot = system.step(DT, input({ fireHeld: true, aimDirection: AHEAD })).shots;
    let baselineSecondShot = fresh.step(DT, input({ fireHeld: true, aimDirection: AHEAD })).shots;
    for (let i = 0; i < 4 && secondShot.length === 0; i += 1) {
      secondShot = system.step(DT, input({ fireHeld: true, aimDirection: AHEAD })).shots;
      baselineSecondShot = fresh.step(DT, input({ fireHeld: true, aimDirection: AHEAD })).shots;
    }

    expect(secondShot).toHaveLength(1);
    expect(baselineSecondShot).toHaveLength(1);
    const shot = secondShot[0]!;
    const base = baselineSecondShot[0]!;
    expect(shot.direction.y).toBeCloseTo(base.direction.y, 6);
    expect(shot.direction.x).toBeCloseTo(base.direction.x, 6);
    expect(shot.direction.z).toBeCloseTo(base.direction.z, 6);
    expect(Math.abs(shot.direction.y)).toBeGreaterThan(0.001);
  });

  it('maintains a valid spread cone when aiming straight up and straight down', () => {
    const { system } = makeSystem({ loadout: ['weapon/ar-vanguard'] });
    const cooldownSteps = Math.ceil(60 / AR.rpm / DT) + 1;

    for (const verticalAim of [vec3(0, 1, 0), vec3(0, -1, 0)]) {
      system.step(DT, input({ firePressed: true, fireHeld: true, aimDirection: verticalAim }));
      run(system, cooldownSteps - 1, { fireHeld: true, aimDirection: verticalAim });
      let shot = system.step(DT, input({ fireHeld: true, aimDirection: verticalAim })).shots[0];
      for (let i = 0; i < 4 && shot === undefined; i += 1) {
        shot = system.step(DT, input({ fireHeld: true, aimDirection: verticalAim })).shots[0];
      }
      expect(shot).toBeDefined();
      expect(vec3Length(shot!.direction)).toBeCloseTo(1, 5);
      // With SPREAD_PATTERN[1] = { x: 0, y: -1 }, the second shot must deflect off the vertical axis.
      const lateral = Math.hypot(shot!.direction.x, shot!.direction.z);
      expect(lateral).toBeGreaterThan(0.001);
      // Wait for trigger release before testing the opposite pole.
      run(system, cooldownSteps + 5, { fireHeld: false, aimDirection: verticalAim });
    }
  });
});

describe('WeaponSystem — custom loadout ballistics', () => {
  it('uses authored bulletDrop and range for custom definitions missing from the global table', () => {
    const custom: WeaponDefinition = {
      ...AR,
      id: 'test/custom-ballistics',
      name: 'Custom Ballistics',
      bulletSpeed: 100,
      bulletDrop: 0,
      range: 15,
      spread: { ...AR.spread, base: 0, perShot: 0, move: 0 }
    };
    const physics = new FakePhysics();
    physics.planeZ = -12;
    const flatSystem = new WeaponSystem(physics, [custom], [custom.id]);

    const start = flatSystem.step(DT, input({ firePressed: true }));
    expect(start.shots).toHaveLength(1);

    let impact = start.impacts[0] ?? null;
    for (let step = 0; step < 10 && impact === null; step += 1) {
      impact = flatSystem.step(DT, input({})).impacts[0] ?? null;
    }
    expect(impact).not.toBeNull();
    // With bulletDrop = 0, a level shot stays exactly at muzzle height (fallback 9.8 drops ~0.06 m).
    expect(impact!.point.y).toBeCloseTo(MUZZLE.y, 6);

    // Open air: at 100 m/s with range = 15 m, bullet expires on step 5 (16.67 m > 15 m),
    // well before the global fallback range of 90 m.
    const rangePhysics = new FakePhysics();
    const rangeSystem = new WeaponSystem(rangePhysics, [custom], [custom.id]);
    rangeSystem.step(DT, input({ firePressed: true }));
    expect(rangeSystem.liveBullets).toBe(1);
    run(rangeSystem, 6, {});
    expect(rangeSystem.liveBullets).toBe(0);
  });

  it('uses the slot definition instead of the global table when ids collide', () => {
    const overrideAr: WeaponDefinition = {
      ...AR,
      bulletSpeed: 120,
      bulletDrop: 30,
      range: 12,
      spread: { ...AR.spread, base: 0, perShot: 0, move: 0 }
    };
    const physics = new FakePhysics();
    physics.planeZ = -10;
    const system = new WeaponSystem(physics, [overrideAr], [AR.id]);

    const start = system.step(DT, input({ firePressed: true }));
    let impact = start.impacts[0] ?? null;
    for (let step = 0; step < 10 && impact === null; step += 1) {
      impact = system.step(DT, input({})).impacts[0] ?? null;
    }
    expect(impact).not.toBeNull();
    // Global AR has bulletDrop = 9.8 (drops ~0.039 m over 10 m at 120 m/s); override has 30 (~0.12 m).
    const dropFromMuzzle = MUZZLE.y - impact!.point.y;
    expect(dropFromMuzzle).toBeGreaterThan(0.08);

    // Range 12 m at 120 m/s expires in <= 4 steps (global AR range is 90+ m).
    const openSystem = new WeaponSystem(new FakePhysics(), [overrideAr], [AR.id]);
    openSystem.step(DT, input({ firePressed: true }));
    run(openSystem, 5, {});
    expect(openSystem.liveBullets).toBe(0);
  });
});

describe('WeaponSystem — impact ordering and exact-distance ties', () => {
  const flatWeapon: WeaponDefinition = {
    ...AR,
    id: 'test/flat-ties',
    bulletSpeed: 120, // sweeps 4.0 m per 1/30 s step
    bulletDrop: 0,
    range: 40,
    spread: { ...AR.spread, base: 0, perShot: 0, move: 0 }
  };

  it('keeps static worldHit on an exact-distance tie with an AABB HitVolume', () => {
    const physics = new FakePhysics();
    physics.planeZ = -2.0;
    const system = new WeaponSystem(physics, [flatWeapon], [flatWeapon.id]);
    const flushPart: HitVolume = {
      id: 'part-flush',
      kind: 'part',
      min: vec3(-0.5, 0.5, -3.0),
      max: vec3(0.5, 2.0, -2.0)
    };

    const result = system.step(DT, input({ firePressed: true, hitVolumes: [flushPart] }));
    expect(result.impacts).toHaveLength(1);
    expect(result.impacts[0]?.hitKind).toBe('world');
    expect(result.impacts[0]?.hitId).toBeNull();
    expect(result.impacts[0]?.distance).toBeCloseTo(2.0, 6);
  });

  it('keeps static worldHit on an exact-distance tie with an OBB HitVolume', () => {
    const physics = new FakePhysics();
    physics.planeZ = -2.0;
    const system = new WeaponSystem(physics, [flatWeapon], [flatWeapon.id]);
    const flushObb: HitVolume = {
      id: 'obb-flush',
      kind: 'target',
      min: vec3(-0.5, 0.5, -3.0),
      max: vec3(0.5, 2.0, -2.0),
      obb: {
        center: vec3(0, 1.25, -2.5),
        halfExtents: vec3(0.5, 0.75, 0.5),
        yaw: 0
      }
    };

    const result = system.step(DT, input({ firePressed: true, hitVolumes: [flushObb] }));
    expect(result.impacts).toHaveLength(1);
    expect(result.impacts[0]?.hitKind).toBe('world');
    expect(result.impacts[0]?.hitId).toBeNull();
    expect(result.impacts[0]?.distance).toBeCloseTo(2.0, 6);
  });

  it('keeps the earlier HitVolume on an exact-distance tie between volumes', () => {
    const system = new WeaponSystem(new FakePhysics(), [flatWeapon], [flatWeapon.id]);
    const first: HitVolume = {
      id: 'vol-first',
      kind: 'target',
      min: vec3(-0.5, 0.5, -3.0),
      max: vec3(0.5, 2.0, -2.0)
    };
    const secondAabb: HitVolume = {
      id: 'vol-second-aabb',
      kind: 'part',
      min: vec3(-0.5, 0.5, -3.0),
      max: vec3(0.5, 2.0, -2.0)
    };
    const secondObb: HitVolume = {
      id: 'vol-second-obb',
      kind: 'part',
      min: vec3(-0.5, 0.5, -3.0),
      max: vec3(0.5, 2.0, -2.0),
      obb: {
        center: vec3(0, 1.25, -2.5),
        halfExtents: vec3(0.5, 0.75, 0.5),
        yaw: 0
      }
    };

    const aabbTie = system.step(DT, input({ firePressed: true, hitVolumes: [first, secondAabb] }));
    expect(aabbTie.impacts).toHaveLength(1);
    expect(aabbTie.impacts[0]?.hitId).toBe('vol-first');
    expect(aabbTie.impacts[0]?.hitKind).toBe('target');

    system.reset();
    const obbTie = system.step(DT, input({ firePressed: true, hitVolumes: [first, secondObb] }));
    expect(obbTie.impacts).toHaveLength(1);
    expect(obbTie.impacts[0]?.hitId).toBe('vol-first');
    expect(obbTie.impacts[0]?.hitKind).toBe('target');
  });

  it('still registers a HitVolume sitting at the exact end of the step segment when no world hit exists', () => {
    const system = new WeaponSystem(new FakePhysics(), [flatWeapon], [flatWeapon.id]);
    // 120 m/s * (1/30 s) = 4.0 m segment length; front face sits right at z = -4.0.
    const endTarget: HitVolume = {
      id: 'target-at-end',
      kind: 'target',
      min: vec3(-0.5, 0.5, -5.0),
      max: vec3(0.5, 2.0, -4.0)
    };

    const result = system.step(DT, input({ firePressed: true, hitVolumes: [endTarget] }));
    expect(result.impacts).toHaveLength(1);
    expect(result.impacts[0]?.hitId).toBe('target-at-end');
    expect(result.impacts[0]?.distance).toBeCloseTo(4.0, 6);
  });

  it('still picks a strictly nearer HitVolume over worldHit', () => {
    const physics = new FakePhysics();
    physics.planeZ = -2.0;
    const system = new WeaponSystem(physics, [flatWeapon], [flatWeapon.id]);
    const nearer: HitVolume = {
      id: 'part-nearer',
      kind: 'part',
      min: vec3(-0.5, 0.5, -3.0),
      max: vec3(0.5, 2.0, -1.5)
    };

    const result = system.step(DT, input({ firePressed: true, hitVolumes: [nearer] }));
    expect(result.impacts).toHaveLength(1);
    expect(result.impacts[0]?.hitKind).toBe('part');
    expect(result.impacts[0]?.hitId).toBe('part-nearer');
    expect(result.impacts[0]?.distance).toBeCloseTo(1.5, 6);
  });
});

describe('WeaponSystem — bullet range clipping', () => {
  const flatShort: WeaponDefinition = {
    ...AR,
    id: 'test/flat-short-range',
    bulletSpeed: 120, // sweeps 4.0 m per 1/30 s step
    bulletDrop: 0,
    range: 10, // step 1: 0..4, step 2: 4..8, step 3: 8..12 (remaining 2 m)
    spread: { ...AR.spread, base: 0, perShot: 0, move: 0 }
  };

  it('does not hit a static world wall beyond bullet.range on the final step', () => {
    const physics = new FakePhysics();
    physics.planeZ = -11.0; // beyond range 10 m, inside step 3's 8..12 m sweep
    const system = new WeaponSystem(physics, [flatShort], [flatShort.id]);

    const step1 = system.step(DT, input({ firePressed: true }));
    expect(step1.impacts).toHaveLength(0);
    const step2 = system.step(DT, input({}));
    expect(step2.impacts).toHaveLength(0);
    const step3 = system.step(DT, input({}));
    expect(step3.impacts).toHaveLength(0);
    expect(system.liveBullets).toBe(0);
  });

  it('does not hit an AABB or OBB HitVolume beyond bullet.range on the final step', () => {
    const aabbPastRange: HitVolume = {
      id: 'target-past-aabb',
      kind: 'target',
      min: vec3(-0.5, 0.5, -12.0),
      max: vec3(0.5, 2.0, -10.5)
    };
    const obbPastRange: HitVolume = {
      id: 'target-past-obb',
      kind: 'target',
      min: vec3(-0.5, 0.5, -12.0),
      max: vec3(0.5, 2.0, -10.5),
      obb: {
        center: vec3(0, 1.25, -11.25),
        halfExtents: vec3(0.5, 0.75, 0.75),
        yaw: 0
      }
    };

    for (const volume of [aabbPastRange, obbPastRange]) {
      const system = new WeaponSystem(new FakePhysics(), [flatShort], [flatShort.id]);
      const r1 = system.step(DT, input({ firePressed: true, hitVolumes: [volume] }));
      const r2 = system.step(DT, input({ hitVolumes: [volume] }));
      const r3 = system.step(DT, input({ hitVolumes: [volume] }));
      expect(r1.impacts).toHaveLength(0);
      expect(r2.impacts).toHaveLength(0);
      expect(r3.impacts).toHaveLength(0);
      expect(system.liveBullets).toBe(0);
    }
  });

  it('still hits a target or wall sitting at the exact bullet.range boundary', () => {
    const physics = new FakePhysics();
    physics.planeZ = -10.0;
    const worldSystem = new WeaponSystem(physics, [flatShort], [flatShort.id]);
    worldSystem.step(DT, input({ firePressed: true }));
    worldSystem.step(DT, input({}));
    const worldStep3 = worldSystem.step(DT, input({}));
    expect(worldStep3.impacts).toHaveLength(1);
    expect(worldStep3.impacts[0]?.hitKind).toBe('world');
    expect(worldStep3.impacts[0]?.point.z).toBeCloseTo(-10.0, 6);

    const exactTarget: HitVolume = {
      id: 'target-exact-range',
      kind: 'target',
      min: vec3(-0.5, 0.5, -11.0),
      max: vec3(0.5, 2.0, -10.0)
    };
    const volSystem = new WeaponSystem(new FakePhysics(), [flatShort], [flatShort.id]);
    volSystem.step(DT, input({ firePressed: true, hitVolumes: [exactTarget] }));
    volSystem.step(DT, input({ hitVolumes: [exactTarget] }));
    const volStep3 = volSystem.step(DT, input({ hitVolumes: [exactTarget] }));
    expect(volStep3.impacts).toHaveLength(1);
    expect(volStep3.impacts[0]?.hitId).toBe('target-exact-range');
    expect(volStep3.impacts[0]?.point.z).toBeCloseTo(-10.0, 6);
  });

  it('expires immediately without casting or hitting when range is 0', () => {
    const zeroRange: WeaponDefinition = { ...flatShort, id: 'test/zero-range', range: 0 };
    const physics = new FakePhysics();
    const system = new WeaponSystem(physics, [zeroRange], [zeroRange.id]);
    const overlapping: HitVolume = {
      id: 'at-muzzle',
      kind: 'target',
      min: vec3(-0.5, 0.5, -0.5),
      max: vec3(0.5, 2.0, 0.5)
    };

    const result = system.step(DT, input({ firePressed: true, hitVolumes: [overlapping] }));
    expect(result.shots).toHaveLength(1);
    expect(result.impacts).toHaveLength(0);
    expect(physics.castCalls).toBe(0);
    expect(system.liveBullets).toBe(0);
  });

  it('deactivates on the exact step where travelled reaches range', () => {
    const exactMultiple: WeaponDefinition = {
      ...flatShort,
      id: 'test/exact-multiple-range',
      range: 8 // 2 steps of 4.0 m
    };
    const system = new WeaponSystem(new FakePhysics(), [exactMultiple], [exactMultiple.id]);
    system.step(DT, input({ firePressed: true }));
    expect(system.liveBullets).toBe(1);
    system.step(DT, input({}));
    expect(system.liveBullets).toBe(0);
  });
});

describe('WeaponSystem — suspend clears input latches without dropping world state', () => {
  it('clears ADS blend, burst queue, trigger latch, and recoil kick while keeping live bullets and reloads', () => {
    const burstWeapon: WeaponDefinition = {
      ...AR,
      id: 'test/burst-suspend',
      fireModes: ['burst'],
      burstCount: 3,
      rpm: 900,
      reloadTime: 1.0,
      bulletSpeed: 60,
      range: 60,
      spread: { ...AR.spread, base: 0, perShot: 0, move: 0 }
    };
    const system = new WeaponSystem(new FakePhysics(), [burstWeapon], [burstWeapon.id]);

    // Build full ADS and fire the first round of a 3-round burst.
    run(system, 30, { ads: true });
    expect(system.snapshot().adsBlend).toBeGreaterThan(0.95);
    expect(system.snapshot().moveScale).toBeLessThan(1);

    const first = system.step(DT, input({ ads: true, firePressed: true, fireHeld: true }));
    expect(first.shots).toHaveLength(1);
    expect(system.liveBullets).toBe(1);

    // Suspend (blur / visibility loss): clears ADS/burst/trigger/kick immediately.
    system.suspend();
    const afterSuspend = system.snapshot();
    expect(afterSuspend.adsBlend).toBe(0);
    expect(afterSuspend.moveScale).toBe(1);
    expect(system.liveBullets).toBe(1);

    // Next steps with neutral input must NOT continue firing the queued burst rounds.
    const postSuspend = run(system, 10, {});
    expect(postSuspend.flatMap((step) => step.shots)).toHaveLength(0);
    expect(system.snapshot().magazine).toBe(burstWeapon.magazineSize - 1);

    // A fresh trigger pull after suspend starts spray index back at 1.
    const nextPull = system.step(DT, input({ firePressed: true, fireHeld: true }));
    expect(nextPull.shots).toHaveLength(1);
    expect(nextPull.shots[0]?.index).toBe(1);

    // An in-progress reload survives suspend cleanly.
    system.step(DT, input({ reload: true, ads: true }));
    expect(system.isReloading).toBe(true);
    system.suspend();
    expect(system.isReloading).toBe(true);
    expect(system.snapshot().adsBlend).toBe(0);
  });
});

describe('WeaponSystem — extreme and non-finite bullet segments', () => {
  it('normalises huge finite bullet segments via Math.hypot and deactivates non-finite segments', () => {
    const hugeWeapon: WeaponDefinition = {
      ...AR,
      id: 'test/huge-speed',
      bulletSpeed: 1e200,
      bulletDrop: 0,
      range: 10,
      spread: { ...AR.spread, base: 0, perShot: 0, move: 0 }
    };
    const target: HitVolume = {
      id: 'target-huge',
      kind: 'target',
      min: vec3(-0.5, 0.5, -3.0),
      max: vec3(0.5, 2.0, -2.0)
    };
    const hugeSystem = new WeaponSystem(new FakePhysics(), [hugeWeapon], [hugeWeapon.id]);
    const hugeResult = hugeSystem.step(DT, input({ firePressed: true, hitVolumes: [target] }));
    expect(hugeResult.impacts).toHaveLength(1);
    expect(hugeResult.impacts[0]?.hitId).toBe('target-huge');
    expect(hugeResult.impacts[0]?.distance).toBeCloseTo(2.0, 6);

    const infiniteWeapon: WeaponDefinition = {
      ...hugeWeapon,
      id: 'test/infinite-speed',
      bulletSpeed: Number.POSITIVE_INFINITY
    };
    const physics = new FakePhysics();
    let castRayCalls = 0;
    const origCastRay = physics.castRay.bind(physics);
    physics.castRay = (origin, direction, maxDistance) => {
      castRayCalls += 1;
      return origCastRay(origin, direction, maxDistance);
    };
    const infiniteSystem = new WeaponSystem(physics, [infiniteWeapon], [infiniteWeapon.id]);
    const infiniteResult = infiniteSystem.step(DT, input({ firePressed: true, hitVolumes: [target] }));
    expect(infiniteResult.impacts).toHaveLength(0);
    expect(infiniteSystem.liveBullets).toBe(0);
    expect(castRayCalls).toBe(0);
  });

  it('preserves fractional fire cooldown overshoot for accurate RPM at 30 Hz', () => {
    const hugeMagAr: WeaponDefinition = {
      ...AR,
      id: 'test/ar-630rpm',
      magazineSize: 200,
      reserveAmmo: 200,
      rpm: 630,
      fireModes: ['auto']
    };
    const system = new WeaponSystem(new FakePhysics(), [hugeMagAr], [hugeMagAr.id]);
    // 10 seconds at 30 Hz = 300 steps; 630 RPM => 105 intervals => 105 or 106 rounds (never 100).
    const results = run(system, 300, { fireHeld: true });
    const fired = shotCount(results);
    expect(fired).toBeGreaterThanOrEqual(105);
    expect(fired).toBeLessThanOrEqual(106);

    // Sitting idle must never store negative cooldown credit before the first shot.
    const idleSystem = new WeaponSystem(new FakePhysics(), [hugeMagAr], [hugeMagAr.id]);
    run(idleSystem, 30, { fireHeld: false });
    const burst = run(idleSystem, 3, { fireHeld: true });
    // Step 0 fires, steps 1 and 2 must be cooldown (period = 0.0952 s > 2 * 1/30 s).
    expect(shotCount(burst)).toBe(1);
    expect(burst[1]?.refused).toBe('cooldown');
    expect(burst[2]?.refused).toBe('cooldown');
  });
});
