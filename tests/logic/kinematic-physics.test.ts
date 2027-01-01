import { describe, expect, it } from 'vitest';

import { KinematicPhysics } from '../../src/adapters/kinematic-physics.ts';
import { vec3, type Vec3 } from '../../src/core/vec3.ts';
import type { CapsuleSpec, PhysicsPort, StaticCollider } from '../../src/ports/physics-port.ts';

const CAPSULE: CapsuleSpec = { radius: 0.32, height: 1.7, stepHeight: 0.35 };
const SKIN = 0.002;

function box(min: readonly [number, number, number], max: readonly [number, number, number]): StaticCollider {
  return { min: vec3(min[0], min[1], min[2]), max: vec3(max[0], max[1], max[2]) };
}

function floorOnly(): KinematicPhysics {
  const physics = new KinematicPhysics();
  physics.setStaticColliders([box([-10, -1, -10], [10, 0, 10])]);
  return physics;
}

function move(
  physics: PhysicsPort,
  from: readonly [number, number, number],
  displacement: readonly [number, number, number]
) {
  const out = vec3();
  const result = physics.moveAndSlide(
    vec3(from[0], from[1], from[2]),
    vec3(displacement[0], displacement[1], displacement[2]),
    CAPSULE,
    out
  );
  return { result, out };
}

describe('KinematicPhysics — identity and world data', () => {
  it('reports its kind and starts empty', () => {
    const physics = new KinematicPhysics();
    expect(physics.kind).toBe('kinematic');
    expect(physics.isPoseValid(vec3(0, 0, 0), CAPSULE)).toBe(true);
  });

  it('deep-copies collider definitions so external mutation cannot move the world', () => {
    const physics = new KinematicPhysics();
    const floor = box([-10, -1, -10], [10, 0, 10]);
    physics.setStaticColliders([floor]);

    floor.max.y = 100;

    const hit = physics.castRay(vec3(0, 5, 0), vec3(0, -1, 0), 10);
    expect(hit?.distance).toBeCloseTo(5, 6);
    expect(physics.isPoseValid(vec3(0, 5, 0), CAPSULE)).toBe(true);
  });
});

describe('KinematicPhysics — moveAndSlide on ground', () => {
  it('walks along a flat floor and stays supported', () => {
    const physics = floorOnly();
    const { result, out } = move(physics, [0, SKIN, 0], [1, 0, 0]);

    expect(out.x).toBeCloseTo(1, 6);
    expect(out.y).toBeCloseTo(SKIN, 6);
    expect(result.supported).toBe(true);
    expect(result.groundY).toBe(0);
    expect(result.hitWall).toBe(false);
  });

  it('reports the authored support surface and omits it for untagged floors (v5.6.0)', () => {
    const physics = new KinematicPhysics();
    physics.setStaticColliders([
      { min: vec3(-10, -1, -10), max: vec3(10, 0, 10), surface: 'slick' }
    ]);
    const slick = move(physics, [0, SKIN, 0], [0, 0, 0]);
    expect(slick.result.supported).toBe(true);
    expect(slick.result.groundSurface).toBe('slick');

    const plain = move(floorOnly(), [0, SKIN, 0], [0, 0, 0]);
    expect(plain.result.supported).toBe(true);
    expect(plain.result.groundSurface).toBeUndefined();
  });

  it('lands from a fall exactly on the surface (never embedded)', () => {
    const physics = floorOnly();
    const { result, out } = move(physics, [0, 3, 0], [0, -5, 0]);

    expect(out.y).toBeCloseTo(SKIN, 6);
    expect(result.supported).toBe(true);
    expect(result.groundY).toBe(0);
    expect(physics.isPoseValid(out, CAPSULE)).toBe(true);
  });
});

describe('KinematicPhysics — walls and sliding', () => {
  it('reports a wall hit and stops at the surface minus the capsule radius', () => {
    const physics = floorOnly();
    physics.setStaticColliders([box([-10, -1, -10], [10, 0, 10]), box([20, 0, -20], [21, 4, 20])]);

    const { result, out } = move(physics, [19, SKIN, 0], [1, 0, 0]);

    expect(result.hitWall).toBe(true);
    expect(out.x).toBeLessThan(20 - CAPSULE.radius + 1e-6);
    expect(out.x).toBeGreaterThan(19.5);
  });

  it('slides along a wall, preserving the tangential component', () => {
    const physics = floorOnly();
    physics.setStaticColliders([box([-10, -1, -10], [10, 0, 10]), box([20, 0, -20], [21, 4, 20])]);

    const { result, out } = move(physics, [19, SKIN, 0], [1, 0, 1]);

    expect(result.hitWall).toBe(true);
    expect(out.x).toBeLessThan(20 - CAPSULE.radius + 1e-6);
    expect(out.z).toBeCloseTo(1, 5);
  });
});

describe('KinematicPhysics — step-up', () => {
  const withStep = (topY: number): KinematicPhysics => {
    const physics = new KinematicPhysics();
    physics.setStaticColliders([box([-10, -1, -10], [10, 0, 10]), box([3, 0, -5], [5, topY, 5])]);
    return physics;
  };

  it('climbs a low ledge within the step height', () => {
    const { result, out } = move(withStep(0.2), [2.5, SKIN, 0], [1, 0, 0]);

    expect(result.hitWall).toBe(false);
    expect(out.y).toBeCloseTo(0.2 + SKIN, 3);
    expect(out.x).toBeGreaterThan(3);
  });

  it('climbs a ledge exactly at the step-height limit', () => {
    const { result, out } = move(withStep(CAPSULE.stepHeight), [2.5, SKIN, 0], [1, 0, 0]);

    expect(result.hitWall).toBe(false);
    expect(out.y).toBeCloseTo(CAPSULE.stepHeight + SKIN, 3);
  });

  it('treats a ledge taller than the step height as a wall', () => {
    const { result, out } = move(withStep(0.5), [2.5, SKIN, 0], [1, 0, 0]);

    expect(result.hitWall).toBe(true);
    expect(out.y).toBeCloseTo(SKIN, 3);
    expect(out.x).toBeLessThan(3);
  });
});

describe('KinematicPhysics — supports and ledges', () => {
  /** A raised platform (top 1.0) over a floor at 0 — the workshop's machines all sit like this. */
  function platform(): KinematicPhysics {
    const physics = new KinematicPhysics();
    physics.setStaticColliders([box([-10, -1, -10], [10, 0, 10]), box([-1, 0, -1], [1, 1, 1])]);
    return physics;
  }

  it('stays supported while walking on a platform', () => {
    const { result, out } = move(platform(), [0, 1 + SKIN, 0], [0.2, -1 / 30, 0]);

    expect(result.supported).toBe(true);
    expect(result.groundY).toBeCloseTo(1, 6);
    expect(out.y).toBeCloseTo(1 + SKIN, 6);
  });

  it('reports NOT supported the step after walking off a ledge', () => {
    // The capsule leaves the platform in the same call that carries it forward and down
    // (a 2 m sweep, so the sub-stepper crosses the edge mid-call). Once there is nothing
    // under the footprint, claiming "supported" tells the controller it is standing on
    // thin air: gravity is skipped and the player can jump from mid-air.
    const { result, out } = move(platform(), [0, 1 + SKIN, 0], [2, -1 / 30, 0]);

    expect(out.x).toBeGreaterThan(1);
    expect(out.y).toBeLessThan(1 + SKIN - 1e-6);
    expect(result.supported).toBe(false);
  });

  it('never reports support in open air', () => {
    const { result } = move(platform(), [20, 5, 20], [0, -0.5, 0]);

    expect(result.supported).toBe(false);
  });
});

describe('KinematicPhysics — step-up only onto what is underfoot', () => {
  it('does not lift the player onto a steppable collider elsewhere in the room', () => {
    const physics = new KinematicPhysics();
    physics.setStaticColliders([
      box([-10, -1, -10], [10, 0, 10]),
      // A wall whose capsule contact lands exactly at the radius boundary, so the
      // raised-footprint probe is clear — the old code then stepped onto the *first*
      // steppable collider it found anywhere, which is this box 6 m away in Z.
      box([2.68, 0, -5], [4, 4, 5]),
      box([3, 0, 6], [4, 0.2, 8])
    ]);

    const { result, out } = move(physics, [2.36, SKIN, 0], [0.32, 0, 0]);

    expect(out.y).toBeCloseTo(SKIN, 6);
    expect(result.hitWall).toBe(true);
  });

  it('steps onto the highest steppable top under the footprint', () => {
    const physics = new KinematicPhysics();
    physics.setStaticColliders([
      box([-10, -1, -10], [10, 0, 10]),
      box([3, 0, -5], [5, 0.1, 5]),
      box([3, 0, -0.4], [5, 0.3, 0.4])
    ]);

    const { result, out } = move(physics, [2.5, SKIN, 0], [1, 0, 0]);

    expect(result.hitWall).toBe(false);
    expect(out.y).toBeCloseTo(0.3 + SKIN, 3);
  });
});

describe('KinematicPhysics — ceilings', () => {
  it('reports a head hit and clamps the climb under a low ceiling', () => {
    const physics = new KinematicPhysics();
    physics.setStaticColliders([box([-10, -1, -10], [10, 0, 10]), box([-5, 2, -5], [5, 3, 5])]);

    const { result, out } = move(physics, [0, SKIN, 0], [0, 1, 0]);

    expect(result.hitHead).toBe(true);
    // Sub-stepping stops at the last non-overlapping pose, so the capsule halts
    // at or below the ceiling limit and never embeds in it.
    expect(out.y).toBeLessThanOrEqual(2 - CAPSULE.height - SKIN + 1e-9);
    expect(out.y).toBeGreaterThan(0.2);
    expect(physics.isPoseValid(out, CAPSULE)).toBe(true);
  });
});

describe('KinematicPhysics — queries', () => {
  it('casts a ray against the nearest surface', () => {
    const physics = floorOnly();
    const hit = physics.castRay(vec3(0, 5, 0), vec3(0, -1, 0), 10);

    expect(hit).not.toBeNull();
    expect(hit?.distance).toBeCloseTo(5, 6);
    expect(hit?.normal.y).toBeCloseTo(1, 6);
    expect(hit?.point.y).toBeCloseTo(0, 6);
  });

  it('normalises the ray direction and honours maxDistance', () => {
    const physics = floorOnly();
    expect(physics.castRay(vec3(0, 5, 0), vec3(0, -2, 0), 10)?.distance).toBeCloseTo(5, 6);
    expect(physics.castRay(vec3(0, 5, 0), vec3(0, -1, 0), 3)).toBeNull();
    expect(physics.castRay(vec3(0, 5, 0), vec3(0, 1, 0), 10)).toBeNull();
  });

  it('returns null for degenerate or non-finite queries instead of throwing', () => {
    const physics = floorOnly();
    expect(physics.castRay(vec3(0, 5, 0), vec3(0, 0, 0), 10)).toBeNull();
    expect(physics.castRay(vec3(Number.NaN, 5, 0), vec3(0, -1, 0), 10)).toBeNull();
    expect(physics.castSphere(vec3(0, 5, 0), Number.NaN, vec3(0, -1, 0), 10)?.distance).toBeCloseTo(5, 6);
  });

  it('sweeps a sphere against radius-grown boxes', () => {
    const physics = floorOnly();
    expect(physics.castSphere(vec3(0, 5, 0), 0.5, vec3(0, -1, 0), 10)?.distance).toBeCloseTo(4.5, 6);
  });

  it('validates poses against embedding', () => {
    const physics = new KinematicPhysics();
    physics.setStaticColliders([box([-10, -1, -10], [10, 0, 10]), box([3, 0, -5], [5, 0.2, 5])]);

    expect(physics.isPoseValid(vec3(0, SKIN, 0), CAPSULE)).toBe(true);
    expect(physics.isPoseValid(vec3(4, 0.1, 0), CAPSULE)).toBe(false);
    expect(physics.isPoseValid(vec3(Number.NaN, 0, 0), CAPSULE)).toBe(false);
  });
});

describe('KinematicPhysics — robustness and determinism', () => {
  it('clamps absurd displacements to the per-axis limit', () => {
    const physics = new KinematicPhysics();
    const positive = move(physics, [0, 0, 0], [1000, 0, 0]);
    const negative = move(physics, [0, 0, 0], [-1000, 0, 0]);

    expect(positive.out.x).toBeCloseTo(60, 5);
    expect(negative.out.x).toBeCloseTo(-60, 5);
  });

  it('sanitises non-finite feet positions to a finite pose', () => {
    const physics = new KinematicPhysics();
    const { out } = move(physics, [Number.NaN, Number.NaN, 0], [0, 0, 0]);

    expect(Number.isFinite(out.x)).toBe(true);
    expect(Number.isFinite(out.y)).toBe(true);
    expect(Number.isFinite(out.z)).toBe(true);
  });

  it('treats non-finite displacement components as zero instead of launching -60 m', () => {
    const physics = new KinematicPhysics();
    const nanMove = move(physics, [2, 1, -3], [Number.NaN, Number.NaN, Number.NaN]);
    expect(nanMove.out.x).toBeCloseTo(2, 6);
    expect(nanMove.out.y).toBeCloseTo(1, 6);
    expect(nanMove.out.z).toBeCloseTo(-3, 6);

    const infMove = move(
      physics,
      [2, 1, -3],
      [Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, 0.5]
    );
    expect(infMove.out.x).toBeCloseTo(2, 6);
    expect(infMove.out.y).toBeCloseTo(1, 6);
    expect(infMove.out.z).toBeCloseTo(-2.5, 6);
  });

  it('normalises huge finite ray directions without overflowing to NaN and rejects subnormal ones', () => {
    const physics = new KinematicPhysics();
    physics.setStaticColliders([box([5, 0, -2], [6, 3, 2])]);

    const hugeHit = physics.castRay(vec3(0, 1, 0), vec3(1e200, 0, 0), 10);
    expect(hugeHit).not.toBeNull();
    expect(hugeHit?.distance).toBeCloseTo(5, 6);
    expect(hugeHit?.point.x).toBeCloseTo(5, 6);
    expect(hugeHit?.normal.x).toBeCloseTo(-1, 6);

    expect(physics.castRay(vec3(0, 1, 0), vec3(1e-320, 0, 0), 10)).toBeNull();
  });

  it('drops non-finite AABB colliders and normalises inverted min/max bounds', () => {
    const physics = new KinematicPhysics();
    physics.setStaticColliders([
      box([Number.NaN, 0, 0], [1, 1, 1]),
      box([0, 0, Number.POSITIVE_INFINITY], [1, 1, 1]),
      box([4, 2, 1], [2, 0, -1]) // inverted on all three axes
    ]);

    expect(physics.isPoseValid(vec3(3, 0.5, 0), CAPSULE)).toBe(false);
    const hit = physics.castRay(vec3(0, 1, 0), vec3(1, 0, 0), 10);
    expect(hit).not.toBeNull();
    expect(hit?.distance).toBeCloseTo(2, 6);
    expect(hit?.normal.x).toBeCloseTo(-1, 6);
  });

  it('is deterministic for identical inputs', () => {
    const build = (): KinematicPhysics => {
      const physics = new KinematicPhysics();
      physics.setStaticColliders([box([-10, -1, -10], [10, 0, 10]), box([3, 0, -5], [5, 0.2, 5])]);
      return physics;
    };

    const first = move(build(), [2.5, SKIN, 0], [2, 0.5, 0.5]);
    const second = move(build(), [2.5, SKIN, 0], [2, 0.5, 0.5]);

    expect(first.out).toEqual(second.out);
    expect(first.result).toEqual(second.result);
  });

  it('clears colliders on dispose', () => {
    const physics = floorOnly();
    physics.dispose();
    expect(physics.castRay(vec3(0, 5, 0), vec3(0, -1, 0), 10)).toBeNull();
  });
});

describe('KinematicPhysics — round capsule footprint (17/12/2026)', () => {
  it('clears a box corner with its circle footprint where a square would catch', () => {
    const physics = floorOnly();
    physics.setStaticColliders([box([-10, -1, -10], [10, 0, 10]), box([0.1, 0, 0.1], [1, 2, 1])]);
    // Distance from (−0.15, −0.15) to the corner (0.1, 0.1) is 0.3536 > radius 0.32.
    // The old square footprint (x ± 0.32, z ± 0.32) overlapped the box at this pose.
    expect(physics.isPoseValid(vec3(-0.15, SKIN, -0.15), CAPSULE)).toBe(true);
    // A pose that really overlaps the face is still refused.
    expect(physics.isPoseValid(vec3(0.0, SKIN, 0.0), CAPSULE)).toBe(false);
  });

  it('supports a capsule standing near a corner only when the circle overlaps', () => {
    const physics = new KinematicPhysics();
    physics.setStaticColliders([box([0, 0, 0], [1, 0.2, 1])]);
    // Circle at (−0.25, −0.25): distance to corner (0, 0) is 0.3536 > 0.32 → no support.
    const off = move(physics, [-0.25, 0.202, -0.25], [0, -0.01, 0]);
    expect(off.result.supported).toBe(false);
    // Circle at (−0.1, −0.1): distance 0.1414 < 0.32 → lands on the eave.
    const on = move(physics, [-0.1, 0.202, -0.1], [0, -0.01, 0]);
    expect(on.result.supported).toBe(true);
    expect(on.result.groundY).toBeCloseTo(0.2, 6);
  });
});

describe('KinematicPhysics — de-penetration pushes out (17/12/2026)', () => {
  it('pushes an embedded capsule out the nearest X face, not deeper in', () => {
    const physics = new KinematicPhysics();
    physics.setStaticColliders([box([-10, -1, -10], [10, 0, 10]), box([0.1, 0, -1], [1, 2, 1])]);
    const { out } = move(physics, [0, SKIN, 0], [0, 0, 0]);
    // Nearest exit is −X: x = 0.1 − 0.32 − skin ≈ −0.222. The old code moved +X.
    expect(out.x).toBeLessThan(-0.2);
    expect(physics.isPoseValid(out, CAPSULE)).toBe(true);
  });

  it('pushes an embedded-in-floor capsule up to the surface', () => {
    const physics = floorOnly();
    const { out } = move(physics, [0, -0.3, 0], [0, 0, 0]);
    expect(out.y).toBeCloseTo(SKIN, 3);
    expect(physics.isPoseValid(out, CAPSULE)).toBe(true);
  });
});

describe('KinematicPhysics — oriented carryables and queries (17/12/2026)', () => {
  const VALVE = { x: 0.3, y: 0.12, z: 0.12 };

  it('lets the capsule pass a yawed part where its inflated AABB would block', () => {
    const physics = floorOnly();
    // A long thin valve: 1.2 × 0.2 m, so its 45° inflated AABB is 0.99 × 0.99 m.
    const long = { x: 0.6, y: 0.12, z: 0.1 };
    physics.setCarryableBoxes([
      { center: vec3(0, 0.6, 0), halfExtents: vec3(long.x, long.y, long.z), yaw: Math.PI / 4 }
    ]);
    // (0.45, 0.45) is inside the inflated AABB corner (half 0.495) but its local z is
    // 0.636, so the closest point on the real valve is 0.536 m away (> 0.32).
    expect(physics.isPoseValid(vec3(0.45, SKIN, 0.45), CAPSULE)).toBe(true);
    // The old AABB carryable path reports the same pose blocked.
    const aabb = rotatedHalfExtentsForTest(long, Math.PI / 4);
    physics.setCarryableColliders([
      {
        min: vec3(-aabb.x, 0.6 - long.y, -aabb.z),
        max: vec3(aabb.x, 0.6 + long.y, aabb.z)
      }
    ]);
    expect(physics.isPoseValid(vec3(0.45, SKIN, 0.45), CAPSULE)).toBe(false);
  });

  it('judges a yawed box against static geometry by its true footprint', () => {
    const physics = new KinematicPhysics();
    physics.setStaticColliders([box([0.27, 0, 0.27], [0.29, 1, 0.29])]);
    const center = vec3(0, 0.5, 0);
    const half = vec3(VALVE.x, VALVE.y, VALVE.z);
    // At 45° the corner (0.28, 0.28) sits inside the inflated AABB but outside the valve.
    expect(physics.isOrientedBoxBlocked(center, half, Math.PI / 4)).toBe(false);
    physics.setStaticColliders([box([0.19, 0, -0.21], [0.21, 1, -0.19])]);
    expect(physics.isOrientedBoxBlocked(center, half, Math.PI / 4)).toBe(true);
  });
});

/** Same formula as core/geometry rotatedHalfExtents, kept local to the test. */
function rotatedHalfExtentsForTest(half: { x: number; y: number; z: number }, yaw: number) {
  const cos = Math.abs(Math.cos(yaw));
  const sin = Math.abs(Math.sin(yaw));
  return { x: half.x * cos + half.z * sin, y: half.y, z: half.x * sin + half.z * cos };
}

describe('KinematicPhysics — Vec3 output identity', () => {
  it('writes the resolved feet into the provided out vector', () => {
    const physics = floorOnly();
    const out: Vec3 = vec3(123, 456, 789);
    const result = physics.moveAndSlide(vec3(0, SKIN, 0), vec3(1, 0, 0), CAPSULE, out);

    expect(result.position).toBe(out);
    expect(out.x).toBeCloseTo(1, 6);
  });
});
