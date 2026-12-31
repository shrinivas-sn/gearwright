import { describe, expect, it } from 'vitest';

import { KinematicPhysics } from '../../src/adapters/kinematic-physics.ts';
import { vec3, type Vec3 } from '../../src/core/vec3.ts';
import {
  DEFAULT_INTERACTION_TUNING,
  InteractionSystem,
  type FocusChanged,
  type InteractionCamera,
  type Interactable
} from '../../src/gameplay/interaction-system.ts';
import type { StaticCollider } from '../../src/ports/physics-port.ts';

function box(min: readonly [number, number, number], max: readonly [number, number, number]): StaticCollider {
  return { min: vec3(min[0], min[1], min[2]), max: vec3(max[0], max[1], max[2]) };
}

function target(
  id: string,
  kind: Interactable['kind'],
  min: readonly [number, number, number],
  max: readonly [number, number, number],
  extra: Partial<Interactable> = {}
): Interactable {
  return {
    id,
    kind,
    min: vec3(min[0], min[1], min[2]),
    max: vec3(max[0], max[1], max[2]),
    enabled: true,
    verb: 'Inspect',
    ...extra
  };
}

/**
 * Camera at the origin looking down -Z at chest height, with the player a short
 * arm ahead of it. The arm is deliberately short so the `interactRange` reach is
 * exercised on its own — the real 4.2 m rig is covered by the camera tests and by
 * the PhaseWorld integration tests.
 */
const PLAYER: Vec3 = vec3(0, 0.8, -0.2);
const LOOK_FORWARD: InteractionCamera = { eye: vec3(0, 0.8, 0), target: vec3(0, 0.8, -5), anchor: PLAYER };
const LOOK_BACK: InteractionCamera = { eye: vec3(0, 0.8, 0), target: vec3(0, 0.8, 5), anchor: PLAYER };

function makeSystem(
  interactables: ReadonlyArray<Interactable>,
  colliders: ReadonlyArray<StaticCollider> = []
) {
  const physics = new KinematicPhysics();
  physics.setStaticColliders(colliders);
  return { physics, system: new InteractionSystem(physics, interactables) };
}

function updateN(system: InteractionSystem, camera: InteractionCamera, n: number): FocusChanged | null {
  let last: FocusChanged | null = null;
  for (let i = 0; i < n; i += 1) {
    last = system.update(camera);
  }
  return last;
}

describe('InteractionSystem — acquisition and stability', () => {
  it('has no focus when there is nothing to select', () => {
    const { system } = makeSystem([]);
    expect(updateN(system, LOOK_FORWARD, 5)).toBeNull();
    expect(system.focus).toBeNull();
  });

  it('requires the candidate to be stable before focusing (anti-flicker)', () => {
    const { system } = makeSystem([target('crate', 'loose', [-0.3, 0.5, -2.5], [0.3, 1.1, -1.5])]);

    for (let step = 1; step < DEFAULT_INTERACTION_TUNING.stableSteps; step += 1) {
      expect(system.update(LOOK_FORWARD)).toBeNull();
      expect(system.focus).toBeNull();
    }

    const change = system.update(LOOK_FORWARD);
    expect(change?.previous).toBeNull();
    expect(change?.current?.id).toBe('crate');
    expect(system.focus?.id).toBe('crate');
  });

  it('reports the hit point and distance on the focused target', () => {
    const { system } = makeSystem([target('crate', 'loose', [-0.3, 0.5, -2.5], [0.3, 1.1, -1.5])]);
    updateN(system, LOOK_FORWARD, DEFAULT_INTERACTION_TUNING.stableSteps);

    const focus = system.focus;
    // Reach is measured from the player anchor, not from the camera eye.
    expect(focus?.distance).toBeCloseTo(1.3, 6);
    expect(focus?.point.z).toBeCloseTo(-1.5, 6);
    expect(focus?.socketId).toBeNull();
  });

  it('emits no change while the same target stays focused', () => {
    const { system } = makeSystem([target('crate', 'loose', [-0.3, 0.5, -2.5], [0.3, 1.1, -1.5])]);
    updateN(system, LOOK_FORWARD, DEFAULT_INTERACTION_TUNING.stableSteps);

    expect(system.update(LOOK_FORWARD)).toBeNull();
  });

  it('clears focus (with an event) when the target leaves the ray', () => {
    const { system } = makeSystem([target('crate', 'loose', [-0.3, 0.5, -2.5], [0.3, 1.1, -1.5])]);
    updateN(system, LOOK_FORWARD, DEFAULT_INTERACTION_TUNING.stableSteps);

    const change = system.update(LOOK_BACK);
    expect(change?.previous?.id).toBe('crate');
    expect(change?.current).toBeNull();
    expect(system.focus).toBeNull();
  });
});

describe('InteractionSystem — validity filters', () => {
  it('never focuses a target out of range (ARCH §18)', () => {
    // 3.6 m from the eye => 3.4 m of reach from the player: past `interactRange`.
    const { system } = makeSystem([target('far', 'loose', [-0.3, 0.5, -4], [0.3, 1.1, -3.6])]);
    expect(updateN(system, LOOK_FORWARD, 10)).toBeNull();
    expect(system.focus).toBeNull();

    // The same target inside the reach is focused: the limit is the reach, and it
    // does not change when the camera arm changes.
    const near = makeSystem([target('near', 'loose', [-0.3, 0.5, -2.5], [0.3, 1.1, -1.5])]);
    expect(updateN(near.system, LOOK_FORWARD, DEFAULT_INTERACTION_TUNING.stableSteps)?.current?.id).toBe('near');
    const pulledIn: InteractionCamera = { ...LOOK_FORWARD, eye: vec3(0, 0.8, -0.9) };
    expect(updateN(near.system, pulledIn, 1)).toBeNull(); // unchanged focus, no event
    expect(near.system.focus?.id).toBe('near');
  });

  it('never selects through a static wall (LOS, EC-MAN-02)', () => {
    const wall = box([-2, 0, -1.8], [2, 2, -1.6]);
    const hidden = target('hidden', 'loose', [-0.3, 0.5, -2.5], [0.3, 1.1, -2.2]);

    const blocked = makeSystem([hidden], [wall]);
    expect(updateN(blocked.system, LOOK_FORWARD, 10)).toBeNull();

    const clear = makeSystem([hidden]);
    updateN(clear.system, LOOK_FORWARD, 10);
    expect(clear.system.focus?.id).toBe('hidden');
  });

  it('never focuses a disabled target', () => {
    const { system } = makeSystem([
      target('locked', 'loose', [-0.3, 0.5, -2.5], [0.3, 1.1, -1.5], { enabled: false })
    ]);

    expect(updateN(system, LOOK_FORWARD, 10)).toBeNull();

    system.setEnabled('locked', true);
    expect(updateN(system, LOOK_FORWARD, DEFAULT_INTERACTION_TUNING.stableSteps)?.current?.id).toBe('locked');
  });

  it('never focuses a target embedded in static geometry', () => {
    const solid = box([-0.5, 0, -2], [0.5, 1, -1]);
    const embedded = target('stuck', 'loose', [-0.3, 0.2, -1.8], [0.3, 0.8, -1.2]);

    const { system } = makeSystem([embedded], [solid]);
    expect(updateN(system, LOOK_FORWARD, 10)).toBeNull();
  });

  it('filters by interaction context', () => {
    const scannerOnly = target('scan', 'scanner', [-0.3, 0.5, -2.5], [0.3, 1.1, -1.5], {
      contexts: ['ScannerMode']
    });
    const { system } = makeSystem([scannerOnly]);

    expect(updateN(system, LOOK_FORWARD, 10)).toBeNull();

    system.setContext('ScannerMode');
    expect(updateN(system, LOOK_FORWARD, DEFAULT_INTERACTION_TUNING.stableSteps)?.current?.id).toBe('scan');
  });
});

describe('InteractionSystem — priority and switching', () => {
  it('prefers a socket over a nearer loose component', () => {
    const { system } = makeSystem([
      target('loose', 'loose', [-0.3, 0.5, -1.6], [0.3, 1.1, -1]),
      target('socket', 'socket', [-0.3, 0.5, -2.6], [0.3, 1.1, -2])
    ]);

    const change = updateN(system, LOOK_FORWARD, DEFAULT_INTERACTION_TUNING.stableSteps);
    expect(change?.current?.id).toBe('socket');
  });

  it('holds the current focus until a higher-priority rival wins for switchSteps', () => {
    const { system } = makeSystem([
      target('loose', 'loose', [-0.3, 0.5, -1.6], [0.3, 1.1, -1]),
      target('socket', 'socket', [-0.3, 0.5, -2.6], [0.3, 1.1, -2], { enabled: false })
    ]);

    updateN(system, LOOK_FORWARD, DEFAULT_INTERACTION_TUNING.stableSteps);
    expect(system.focus?.id).toBe('loose');

    system.setEnabled('socket', true);

    const beforeSwitch = DEFAULT_INTERACTION_TUNING.switchSteps - 1;
    updateN(system, LOOK_FORWARD, beforeSwitch);
    expect(system.focus?.id).toBe('loose');

    const change = system.update(LOOK_FORWARD);
    expect(change?.previous?.id).toBe('loose');
    expect(change?.current?.id).toBe('socket');
  });
});

describe('InteractionSystem — state hygiene', () => {
  it('resets focus when the interactable set is replaced', () => {
    const { system } = makeSystem([target('crate', 'loose', [-0.3, 0.5, -2.5], [0.3, 1.1, -1.5])]);
    updateN(system, LOOK_FORWARD, DEFAULT_INTERACTION_TUNING.stableSteps);
    expect(system.focus?.id).toBe('crate');

    system.setInteractables([]);
    expect(system.focus).toBeNull();
  });

  it('does not mutate static physics when targeting', () => {
    const { physics, system } = makeSystem([target('crate', 'loose', [-0.3, 0.5, -2.5], [0.3, 1.1, -1.5])]);
    updateN(system, LOOK_FORWARD, DEFAULT_INTERACTION_TUNING.stableSteps);

    // The floor probe is unchanged: targeting is a pure read of the world.
    expect(physics.castRay(vec3(0, 5, 0), vec3(0, -1, 0), 10)).toBeNull();
  });

  it('upserts targets without dropping installed props, moved volumes, kinds, or enabled flags', () => {
    const { system } = makeSystem([
      target('forge', 'prop', [-0.3, 0.5, -2.5], [0.3, 1.1, -1.5], { verb: 'Forge v1' }),
      target('part', 'loose', [-3.3, 0.5, -4], [-2.7, 1.1, -3.5]),
      target('socket-a', 'socket', [1.5, 0.5, -2.5], [2.1, 1.1, -1.9]),
      target('staged-valve', 'prop', [-2.1, 0.5, -2.5], [-1.5, 1.1, -1.9], { verb: 'Open line' })
    ]);

    // Simulate runtime mutations made by PhaseWorld / ManipulationSystem before forging.
    system.setKind('part', 'attached', 'Remove');
    system.moveVolume('part', vec3(-3.3, 0.5, -2.2), vec3(-2.7, 1.1, -1.6));
    system.setEnabled('socket-a', false);

    // Focus the forge before the prompt update.
    updateN(system, LOOK_FORWARD, DEFAULT_INTERACTION_TUNING.stableSteps);
    expect(system.focus?.id).toBe('forge');
    expect(system.focus?.verb).toBe('Forge v1');

    // Update forge verb and add a newly unlocked staged prop.
    system.upsertInteractables([
      target('forge', 'prop', [-0.3, 0.5, -2.5], [0.3, 1.1, -1.5], { verb: 'Forge v2' }),
      target('staged-lever', 'prop', [0.7, 0.5, -2.5], [1.3, 1.1, -1.9], { verb: 'Engage' })
    ]);

    // Focus stays on the forge and picks up the new verb on the next step.
    expect(system.focus?.id).toBe('forge');
    system.update(LOOK_FORWARD);
    expect(system.focus?.verb).toBe('Forge v2');

    // Previously installed staged prop is still queryable.
    const lookLeft: InteractionCamera = { eye: vec3(-1.8, 0.8, 0), target: vec3(-1.8, 0.8, -5), anchor: vec3(-1.8, 0.8, -0.2) };
    system.reset();
    updateN(system, lookLeft, DEFAULT_INTERACTION_TUNING.stableSteps);
    expect(system.focus?.id).toBe('staged-valve');

    // Newly upserted staged prop is mirrored to physics and immediately queryable.
    const lookRight: InteractionCamera = { eye: vec3(1.0, 0.8, 0), target: vec3(1.0, 0.8, -5), anchor: vec3(1.0, 0.8, -0.2) };
    system.reset();
    updateN(system, lookRight, DEFAULT_INTERACTION_TUNING.stableSteps);
    expect(system.focus?.id).toBe('staged-lever');

    // Moved part volume and mutated attached kind/verb survive the upsert.
    const lookPart: InteractionCamera = { eye: vec3(-3.0, 0.8, 0), target: vec3(-3.0, 0.8, -5), anchor: vec3(-3.0, 0.8, -0.2) };
    system.reset();
    updateN(system, lookPart, DEFAULT_INTERACTION_TUNING.stableSteps);
    expect(system.focus?.id).toBe('part');
    expect(system.focus?.kind).toBe('attached');
    expect(system.focus?.verb).toBe('Remove');

    // Occupied socket stays disabled.
    const lookSocket: InteractionCamera = { eye: vec3(1.8, 0.8, 0), target: vec3(1.8, 0.8, -5), anchor: vec3(1.8, 0.8, -0.2) };
    system.reset();
    expect(updateN(system, lookSocket, DEFAULT_INTERACTION_TUNING.stableSteps)).toBeNull();
    expect(system.focus).toBeNull();
  });

  it('normalises extreme finite aim spans without NaN and rejects non-finite aims', () => {
    const physics = new KinematicPhysics();
    const calls: Array<{ direction: Vec3; maxDistance: number }> = [];
    const origQuery = physics.queryInteractionRay.bind(physics);
    physics.queryInteractionRay = (origin, direction, maxDistance) => {
      calls.push({ direction: { ...direction }, maxDistance });
      return origQuery(origin, direction, maxDistance);
    };
    const system = new InteractionSystem(physics, []);

    // Huge finite aim span overflows dx^2+dy^2+dz^2 under Math.sqrt, collapsing direction to zero.
    system.update({ eye: vec3(0, 0.8, 0), target: vec3(0, 0.8, -1e200), anchor: vec3(0, 0.8, -0.2) });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.direction).toEqual({ x: 0, y: 0, z: -1 });

    // Tiny finite aim span underflows lengthSq to 0 under Math.sqrt.
    calls.length = 0;
    system.update({ eye: vec3(0, 0.8, 0), target: vec3(0, 0.8, -1e-200), anchor: vec3(0, 0.8, -0.2) });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.direction).toEqual({ x: 0, y: 0, z: -1 });

    // Overflowing Math.hypot span (1.5e308 on two axes) and Infinity must be rejected without calling physics.
    calls.length = 0;
    expect(
      system.update({ eye: vec3(0, 0.8, 0), target: vec3(1.5e308, 0.8, -1.5e308), anchor: vec3(0, 0.8, -0.2) })
    ).toBeNull();
    expect(
      system.update({ eye: vec3(0, 0.8, 0), target: vec3(0, 0.8, Number.NEGATIVE_INFINITY), anchor: vec3(0, 0.8, -0.2) })
    ).toBeNull();
    expect(calls).toHaveLength(0);

    // Huge finite camera arm allowance must stay finite instead of overflowing to Infinity.
    calls.length = 0;
    system.update({ eye: vec3(0, 0.8, 0), target: vec3(0, 0.8, -1), anchor: vec3(1e200, 0.8, 0) });
    expect(calls).toHaveLength(1);
    expect(Number.isFinite(calls[0]!.maxDistance)).toBe(true);
  });

  it('sanitises non-finite or non-positive tuning values in the constructor', () => {
    const physics = new KinematicPhysics();
    const crate = target('crate', 'loose', [-0.3, 0.5, -2.5], [0.3, 1.1, -1.5]);
    const system = new InteractionSystem(physics, [crate], {
      range: Number.NaN,
      stableSteps: 0,
      switchSteps: Number.POSITIVE_INFINITY
    });

    expect(system.range).toBe(DEFAULT_INTERACTION_TUNING.range);
    // With sanitised stableSteps (3), the first two steps must not acquire focus yet.
    expect(system.update(LOOK_FORWARD)).toBeNull();
    expect(system.update(LOOK_FORWARD)).toBeNull();
    expect(system.focus).toBeNull();
    expect(system.update(LOOK_FORWARD)?.current?.id).toBe('crate');

    // A second system with Infinity range and NaN stableSteps falls back cleanly as well.
    const system2 = new InteractionSystem(physics, [crate], {
      range: Number.POSITIVE_INFINITY,
      stableSteps: Number.NaN,
      switchSteps: -2
    });
    expect(system2.range).toBe(DEFAULT_INTERACTION_TUNING.range);
    expect(system2.update(LOOK_FORWARD)).toBeNull();
    expect(system2.update(LOOK_FORWARD)).toBeNull();
    expect(system2.update(LOOK_FORWARD)?.current?.id).toBe('crate');
  });

  it('clears stale focus in setInteractables() when the replacement is disabled, hidden, or changed', () => {
    const crate = target('crate', 'loose', [-0.3, 0.5, -2.5], [0.3, 1.1, -1.5], { verb: 'Grab' });
    const { system } = makeSystem([crate]);
    updateN(system, LOOK_FORWARD, DEFAULT_INTERACTION_TUNING.stableSteps);
    expect(system.focus?.id).toBe('crate');

    // Disabled replacement with same id clears focus immediately.
    system.setInteractables([{ ...crate, enabled: false }]);
    expect(system.focus).toBeNull();

    // Re-focus, then replace with context-hidden item.
    system.setInteractables([crate]);
    updateN(system, LOOK_FORWARD, DEFAULT_INTERACTION_TUNING.stableSteps);
    expect(system.focus?.id).toBe('crate');
    system.setInteractables([{ ...crate, contexts: ['ScannerMode'] }]);
    expect(system.focus).toBeNull();

    // Re-focus, then replace with changed verb/kind/socketId.
    system.setInteractables([crate]);
    updateN(system, LOOK_FORWARD, DEFAULT_INTERACTION_TUNING.stableSteps);
    expect(system.focus?.verb).toBe('Grab');
    system.setInteractables([{ ...crate, kind: 'attached', verb: 'Remove' }]);
    expect(system.focus).toBeNull();
  });

  it('ignores non-finite hit points/distances and skips overflowing camera arm rays', () => {
    const physics = new KinematicPhysics();
    const crate = target('crate', 'loose', [-0.3, 0.5, -2.5], [0.3, 1.1, -1.5]);
    const valid = target('valid', 'loose', [-0.3, 0.5, -2.6], [0.3, 1.1, -1.6]);
    let rayCalls = 0;
    let castCalls = 0;
    physics.queryInteractionRay = () => {
      rayCalls += 1;
      return [
        { id: 'crate', distance: Number.NaN, point: vec3(0, 0.8, -1.5), normal: vec3(0, 0, 1) },
        { id: 'crate', distance: 1.5, point: vec3(Number.NaN, 0.8, -1.5), normal: vec3(0, 0, 1) },
        { id: 'valid', distance: 1.6, point: vec3(0, 0.8, -1.6), normal: vec3(0, 0, 1) }
      ];
    };
    const origCast = physics.castRay.bind(physics);
    physics.castRay = (origin, direction, maxDistance) => {
      castCalls += 1;
      expect(Number.isFinite(maxDistance)).toBe(true);
      return origCast(origin, direction, maxDistance);
    };

    const system = new InteractionSystem(physics, [crate, valid]);
    updateN(system, LOOK_FORWARD, DEFAULT_INTERACTION_TUNING.stableSteps);
    expect(system.focus?.id).toBe('valid');
    expect(Number.isFinite(system.focus!.distance)).toBe(true);
    expect(castCalls).toBeGreaterThan(0);

    // Overflowing camera arm (1.5e308 on two axes) must skip physics query instead of passing Infinity.
    rayCalls = 0;
    expect(
      system.update({
        eye: vec3(0, 0.8, 0),
        target: vec3(0, 0.8, -1),
        anchor: vec3(1.5e308, 0.8, 1.5e308)
      })?.current
    ).toBeNull();
    expect(rayCalls).toBe(0);
  });
});

describe('InteractionSystem — steep-pitch floor carryable assist', () => {
  it('acquires flat floor carryables like gear-a when pitching steeply down slightly beside the edge', () => {
    const floor = box([-10, -1, -10], [10, 0, 10]);
    const gearA = target('gear-a', 'loose', [-6.5, 0, 1.2], [-5.9, 0.14, 1.8], { verb: 'Grab' });
    const { system } = makeSystem([gearA], [floor]);

    // Player stands slightly south of gear-a; steep downward ray hits floor ~0.10 m short of edge (z = 1.8).
    const steepNearMiss: InteractionCamera = {
      eye: vec3(-6.2, 2.5, 3.8),
      target: vec3(-6.2, 0.0, 1.9),
      anchor: vec3(-6.2, 0, 2.4)
    };
    const change = updateN(system, steepNearMiss, DEFAULT_INTERACTION_TUNING.stableSteps);
    expect(change?.current?.id).toBe('gear-a');
    expect(system.focus?.verb).toBe('Grab');
    expect(system.focus?.distance).toBeLessThanOrEqual(DEFAULT_INTERACTION_TUNING.range);
  });

  it('does not trigger floor assist when looking horizontally, behind a wall, or out of reach', () => {
    const floor = box([-10, -1, -10], [10, 0, 10]);
    const wall = box([-7, 0, 1.95], [-5, 2, 2.05]);
    const gearA = target('gear-a', 'loose', [-6.5, 0, 1.2], [-5.9, 0.14, 1.8], { verb: 'Grab' });

    // Blocked by wall between player/camera and gear-a.
    const blocked = makeSystem([gearA], [floor, wall]);
    const behindWallCam: InteractionCamera = {
      eye: vec3(-6.2, 2.2, 3.8),
      target: vec3(-6.2, 0.0, 1.9),
      anchor: vec3(-6.2, 0, 2.4)
    };
    expect(updateN(blocked.system, behindWallCam, 6)).toBeNull();
    expect(blocked.system.focus).toBeNull();

    // Horizontal ray 0.10 m above/beside floor part must not magnetize.
    const flat = makeSystem([gearA], [floor]);
    const horizontalMiss: InteractionCamera = {
      eye: vec3(-6.2, 0.24, 3.2),
      target: vec3(-6.2, 0.24, 0.0),
      anchor: vec3(-6.2, 0, 2.4)
    };
    expect(updateN(flat.system, horizontalMiss, 6)).toBeNull();

    // Out of player reach (> 3.0 m) must not acquire.
    const farCam: InteractionCamera = {
      eye: vec3(-6.2, 3.0, 6.2),
      target: vec3(-6.2, 0.0, 1.9),
      anchor: vec3(-6.2, 0, 5.2)
    };
    expect(updateN(flat.system, farCam, 6)).toBeNull();

    // Direct ray hit on another target takes strict precedence over floor assist.
    const propHit = target('panel', 'prop', [-6.4, 0.4, 2.1], [-6.0, 1.2, 2.3], { verb: 'Inspect' });
    const priority = makeSystem([gearA, propHit], [floor]);
    const hittingProp: InteractionCamera = {
      eye: vec3(-6.2, 2.5, 3.8),
      target: vec3(-6.2, 0.0, 1.9),
      anchor: vec3(-6.2, 0, 2.4)
    };
    const acquired = updateN(priority.system, hittingProp, DEFAULT_INTERACTION_TUNING.stableSteps);
    expect(acquired?.current?.id).toBe('panel');
  });
});
