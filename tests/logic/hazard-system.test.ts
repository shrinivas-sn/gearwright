import { describe, expect, it } from 'vitest';

import { HazardSystem, type HazardDefinition } from '../../src/gameplay/hazard-system.ts';
import { DEFAULT_PLAYER_TUNING } from '../../src/gameplay/player-controller.ts';

const STEAM_JET: HazardDefinition = {
  id: 'hazard/test-steam',
  kind: 'steam-jet',
  label: 'Test Steam Jet',
  min: { x: 4, y: 0, z: 4 },
  max: { x: 6, y: 2, z: 6 },
  pushDirection: { x: -1, y: 0, z: 0 },
  pushSpeed: 8,
  cycleSeconds: 4,
  warningSeconds: 1,
  activeSeconds: 1
};

describe('HazardSystem — steam jet & moving press cycles', () => {
  it('progresses deterministically through dormant -> warning -> active', () => {
    const system = new HazardSystem([STEAM_JET]);
    const outside = { x: 0, y: 0, z: 0 };

    const s1 = system.step(1.0, outside);
    expect(s1.states[0]?.phase).toBe('dormant');
    expect(s1.hit).toBeNull();

    const s2 = system.step(1.2, outside); // t = 2.2 -> warning [2, 3)
    expect(s2.states[0]?.phase).toBe('warning');
    expect(s2.hit).toBeNull();

    const s3 = system.step(1.0, outside); // t = 3.2 -> active [3, 4)
    expect(s3.states[0]?.phase).toBe('active');
    expect(s3.hit).toBeNull();
  });

  it('pushes the player clear when active and overlapping, with cooldown', () => {
    const system = new HazardSystem([STEAM_JET]);
    const inside = { x: 5, y: 0, z: 5 };

    // Advance to active window (t = 3.2)
    system.step(3.2, { x: 0, y: 0, z: 0 });
    const hit1 = system.step(0.05, inside);
    expect(hit1.hit).not.toBeNull();
    expect(hit1.hit?.pushVelocity.x).toBeCloseTo(-8, 6);

    // Immediate next step is on cooldown
    const hit2 = system.step(0.05, inside);
    expect(hit2.hit).toBeNull();

    // After cooldown expires, active hazard can push again
    system.step(0.7, { x: 0, y: 0, z: 0 }); // wraps back to dormant/active; step to next active
    system.step(3.2, { x: 0, y: 0, z: 0 });
    const hit3 = system.step(0.05, inside);
    expect(hit3.hit).not.toBeNull();
  });

  it('uses canonical DEFAULT_PLAYER_TUNING.capsule by default and respects live crouched capsule height', () => {
    const overhead: HazardDefinition = {
      id: 'hazard/test-overhead',
      kind: 'steam-jet',
      label: 'Overhead Steam Jet',
      min: { x: 4, y: 1.3, z: 4 },
      max: { x: 6, y: 2.5, z: 6 },
      pushDirection: { x: -1, y: 0, z: 0 },
      pushSpeed: 6,
      cycleSeconds: 4,
      warningSeconds: 1,
      activeSeconds: 1
    };

    const crouchedSystem = new HazardSystem([overhead]);
    crouchedSystem.step(3.2, { x: 0, y: 0, z: 0 });
    const crouched = crouchedSystem.step(
      0.05,
      { x: 5, y: 0, z: 5 },
      DEFAULT_PLAYER_TUNING.crouchCapsule
    );
    expect(crouched.hit).toBeNull();

    const standingSystem = new HazardSystem([overhead]);
    standingSystem.step(3.2, { x: 0, y: 0, z: 0 });
    const standing = standingSystem.step(0.05, { x: 5, y: 0, z: 5 });
    expect(standing.hit).not.toBeNull();
    expect(standing.hit?.hazardId).toBe('hazard/test-overhead');

    // Edge radius check against DEFAULT_PLAYER_TUNING.capsule.radius.
    const edgeSystem = new HazardSystem([STEAM_JET]);
    edgeSystem.step(3.2, { x: 0, y: 0, z: 0 });
    const miss = edgeSystem.step(0.05, {
      x: 4 - DEFAULT_PLAYER_TUNING.capsule.radius - 0.01,
      y: 0,
      z: 5
    });
    expect(miss.hit).toBeNull();

    const graze = edgeSystem.step(0.05, {
      x: 4 - DEFAULT_PLAYER_TUNING.capsule.radius + 0.01,
      y: 0,
      z: 5
    });
    expect(graze.hit).not.toBeNull();
  });

  it('picks the nearest active overlapping hazard and blocks back-to-back hits during global knockback immunity', () => {
    const farther: HazardDefinition = {
      ...STEAM_JET,
      id: 'hazard/far',
      label: 'Far Jet',
      min: { x: 2, y: 0, z: 4 },
      max: { x: 6, y: 2, z: 6 }, // center x = 4
      pushDirection: { x: 1, y: 0, z: 0 },
      pushSpeed: 6
    };
    const nearer: HazardDefinition = {
      ...STEAM_JET,
      id: 'hazard/near',
      label: 'Near Jet',
      min: { x: 4.5, y: 0, z: 4 },
      max: { x: 6.5, y: 2, z: 6 }, // center x = 5.5
      pushDirection: { x: -1, y: 0, z: 0 },
      pushSpeed: 8
    };
    const playerAt = { x: 5.3, y: 0, z: 5 }; // |5.3 - 5.5| = 0.2 < |5.3 - 4.0| = 1.3

    const system = new HazardSystem([farther, nearer]);
    system.step(3.2, { x: 0, y: 0, z: 0 }); // enter active window [3, 4)

    // Tick 1: nearer hazard wins despite appearing second in definition order.
    const first = system.step(0.05, playerAt);
    expect(first.hit?.hazardId).toBe('hazard/near');
    expect(first.hit?.pushVelocity.x).toBeCloseTo(-8, 6);

    // Tick 2 (0.05s later): global knockback immunity prevents the farther overlapping hazard
    // from cutting off the active knockback and firing a back-to-back hit.
    const immediateSecond = system.step(0.05, playerAt);
    expect(immediateSecond.hit).toBeNull();

    // After global knockback immunity expires (0.25s total) while hazard/near is still on its
    // 0.65s per-hazard cooldown, hazard/far can hit if the player is still inside both.
    const afterGlobal = system.step(0.25, playerAt);
    expect(afterGlobal.hit?.hazardId).toBe('hazard/far');
    expect(afterGlobal.hit?.pushVelocity.x).toBeCloseTo(6, 6);

    // reset() clears both per-hazard and global cooldowns cleanly.
    system.reset();
    system.step(3.2, { x: 0, y: 0, z: 0 });
    const afterReset = system.step(0.05, playerAt);
    expect(afterReset.hit?.hazardId).toBe('hazard/near');
  });

  it('breaks exact center-distance ties deterministically by definition order', () => {
    const firstDef: HazardDefinition = {
      ...STEAM_JET,
      id: 'hazard/first',
      pushDirection: { x: 1, y: 0, z: 0 }
    };
    const secondDef: HazardDefinition = {
      ...STEAM_JET,
      id: 'hazard/second',
      pushDirection: { x: -1, y: 0, z: 0 }
    };

    const system = new HazardSystem([firstDef, secondDef]);
    system.step(3.2, { x: 0, y: 0, z: 0 });
    const hit = system.step(0.05, { x: 5, y: 0, z: 5 });
    expect(hit.hit?.hazardId).toBe('hazard/first');
  });

  it('avoids squared-distance overflow/underflow in overlap and nearest-hazard checks', () => {
    // Huge finite center coordinates (1e200): squared dx/dz overflows to Infinity.
    const hugeFar: HazardDefinition = {
      ...STEAM_JET,
      id: 'hazard/huge-far',
      min: { x: 0, y: 0, z: 0 },
      max: { x: 4e200, y: 2, z: 2 } // center x = 2e200
    };
    const hugeNear: HazardDefinition = {
      ...STEAM_JET,
      id: 'hazard/huge-near',
      min: { x: 0, y: 0, z: 0 },
      max: { x: 2e200, y: 2, z: 2 } // center x = 1e200
    };
    const hugeSystem = new HazardSystem([hugeFar, hugeNear]);
    hugeSystem.step(3.2, { x: -10, y: 0, z: -10 });
    const hugeHit = hugeSystem.step(
      0.05,
      { x: 1.1e200, y: 0, z: 1 },
      { radius: 0.35, height: 1.8 }
    );
    expect(hugeHit.hit?.hazardId).toBe('hazard/huge-near');

    // Huge finite non-touching distance (dx = 3e200, radius = 2e200) must not collide.
    const hugeMissSystem = new HazardSystem([
      {
        ...STEAM_JET,
        id: 'hazard/huge-miss',
        min: { x: 0, y: 0, z: 0 },
        max: { x: 1e200, y: 2, z: 2 }
      }
    ]);
    hugeMissSystem.step(3.2, { x: -10, y: 0, z: -10 });
    const hugeMiss = hugeMissSystem.step(
      0.05,
      { x: 4e200, y: 0, z: 1 },
      { radius: 2e200, height: 1.8 }
    );
    expect(hugeMiss.hit).toBeNull();

    // Sub-square tiny non-touching gap (dx = 1e-200, radius = 0.5e-200) must not collide.
    const tinySystem = new HazardSystem([
      {
        ...STEAM_JET,
        id: 'hazard/tiny',
        min: { x: 0, y: 0, z: 0 },
        max: { x: 0, y: 2, z: 2 }
      }
    ]);
    tinySystem.step(3.2, { x: -10, y: 0, z: -10 });
    const tinyMiss = tinySystem.step(
      0.05,
      { x: 1e-200, y: 0, z: 1 },
      { radius: 0.5e-200, height: 1.8 }
    );
    expect(tinyMiss.hit).toBeNull();

    // Negative or NaN capsule radius must never report an overlap.
    const invalidRadiusSystem = new HazardSystem([STEAM_JET]);
    invalidRadiusSystem.step(3.2, { x: 0, y: 0, z: 0 });
    expect(invalidRadiusSystem.step(0.05, { x: 5, y: 0, z: 5 }, { radius: -1, height: 1.8 }).hit).toBeNull();
    expect(invalidRadiusSystem.step(0.05, { x: 5, y: 0, z: 5 }, { radius: Number.NaN, height: 1.8 }).hit).toBeNull();
  });

  it('sanitises non-finite cycle timings, pushSpeed, and capsule/bound inputs', () => {
    // Non-finite cycleSeconds stays safely dormant with intensity 0 and never hits.
    for (const badCycle of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      const sys = new HazardSystem([{ ...STEAM_JET, cycleSeconds: badCycle }]);
      const res = sys.step(3.2, { x: 5, y: 0, z: 5 });
      expect(res.states[0]?.phase).toBe('dormant');
      expect(res.states[0]?.intensity).toBe(0);
      expect(res.hit).toBeNull();
    }

    // Non-finite activeSeconds, warningSeconds, and phaseOffset stay finite and progress cleanly.
    const badTimingsSys = new HazardSystem([
      {
        ...STEAM_JET,
        id: 'hazard/bad-timings',
        cycleSeconds: 4,
        warningSeconds: Number.NaN,
        activeSeconds: Number.NaN,
        phaseOffset: Number.POSITIVE_INFINITY
      }
    ]);
    const tDormant = badTimingsSys.step(1.0, { x: 0, y: 0, z: 0 });
    expect(tDormant.states[0]?.phase).toBe('dormant');
    expect(Number.isFinite(tDormant.states[0]?.intensity)).toBe(true);
    const tActive = badTimingsSys.step(2.95, { x: 5, y: 0, z: 5 }); // elapsed = 3.95 -> active [3.9, 4.0)
    expect(tActive.states[0]?.phase).toBe('active');
    expect(Number.isFinite(tActive.states[0]?.intensity)).toBe(true);
    expect(tActive.hit?.hazardId).toBe('hazard/bad-timings');

    // Non-finite or negative pushSpeed yields finite zero pushVelocity.
    for (const badSpeed of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, -5]) {
      const sys = new HazardSystem([{ ...STEAM_JET, pushSpeed: badSpeed }]);
      sys.step(3.2, { x: 0, y: 0, z: 0 });
      const res = sys.step(0.05, { x: 5, y: 0, z: 5 });
      expect(res.hit).not.toBeNull();
      expect(res.hit?.pushVelocity).toEqual({ x: 0, y: 0, z: 0 });
    }

    // NaN / Infinity / negative capsule height, non-finite radius, or non-finite pos/bounds never hit.
    const badHeightSys = new HazardSystem([STEAM_JET]);
    badHeightSys.step(3.2, { x: 0, y: 0, z: 0 });
    expect(
      badHeightSys.step(0.05, { x: 5, y: 0, z: 5 }, { radius: 0.35, height: Number.NaN }).hit
    ).toBeNull();
    expect(
      badHeightSys.step(0.05, { x: 5, y: 0, z: 5 }, { radius: 0.35, height: -1 }).hit
    ).toBeNull();
    expect(
      badHeightSys.step(0.05, { x: 5, y: 0, z: 5 }, { radius: 0.35, height: Number.POSITIVE_INFINITY }).hit
    ).toBeNull();
    expect(
      badHeightSys.step(0.05, { x: 5, y: 0, z: 5 }, { radius: Number.POSITIVE_INFINITY, height: 1.8 }).hit
    ).toBeNull();
    expect(
      badHeightSys.step(0.05, { x: 5, y: Number.NaN, z: 5 }).hit
    ).toBeNull();
    const badBoundsSys = new HazardSystem([
      { ...STEAM_JET, min: { x: Number.NaN, y: 0, z: 4 } }
    ]);
    badBoundsSys.step(3.2, { x: 0, y: 0, z: 0 });
    expect(badBoundsSys.step(0.05, { x: 5, y: 0, z: 5 }).hit).toBeNull();
  });

  it('misses overhead hazards when prone and checks prone OBB footprint when facingYaw is supplied', () => {
    const waistJet: HazardDefinition = {
      ...STEAM_JET,
      id: 'hazard/waist',
      min: { x: 4, y: 0.6, z: 4 },
      max: { x: 6, y: 1.8, z: 6 }
    };
    const overheadSys = new HazardSystem([waistJet]);
    overheadSys.step(3.2, { x: 0, y: 0, z: 0 });
    expect(
      overheadSys.step(0.05, { x: 5, y: 0, z: 5 }, DEFAULT_PLAYER_TUNING.proneCapsule, 0).hit
    ).toBeNull();

    // Floor-level steam jet at z in [-1.2, -0.5]: capsule center at z = 0 (r = 0.3) misses,
    // but facing north (yaw = 0) extends the prone head/torso to z = -0.705, overlapping the jet.
    const lowJet: HazardDefinition = {
      ...STEAM_JET,
      id: 'hazard/low-jet',
      min: { x: -0.5, y: 0, z: -1.2 },
      max: { x: 0.5, y: 0.8, z: -0.5 }
    };
    const proneSys = new HazardSystem([lowJet]);
    proneSys.step(3.2, { x: 0, y: 0, z: 0 });
    expect(
      proneSys.step(0.05, { x: 0, y: 0, z: 0 }, DEFAULT_PLAYER_TUNING.proneCapsule, 0).hit?.hazardId
    ).toBe('hazard/low-jet');
    // Turning sideways (yaw = PI/2) swings head/legs clear of the jet.
    proneSys.reset();
    proneSys.step(3.2, { x: 0, y: 0, z: 0 });
    expect(
      proneSys.step(0.05, { x: 0, y: 0, z: 0 }, DEFAULT_PLAYER_TUNING.proneCapsule, Math.PI / 2).hit
    ).toBeNull();
  });
});
