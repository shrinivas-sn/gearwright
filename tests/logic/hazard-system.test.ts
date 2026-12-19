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
});
