import { describe, expect, it } from 'vitest';

import { vec3 } from '../../src/core/vec3.ts';
import {
  circleOverlapsBox,
  circleOverlapsOrientedBox,
  obbOverlapsAabb,
  obbOverlapsObb,
  obbOverlapsXZ,
  rotatedHalfExtents,
  writeObbFootprintPoints
} from '../../src/core/geometry.ts';

/**
 * The yaw-aware geometry the physics and manipulation passes depend on.
 *
 * These tests state the defect the old rotated-AABB test had: a 0.6 × 0.24 m valve at
 * 45° has an AABB of 0.594 × 0.594 m, 2.45× its real area. A point in the empty corner
 * of that AABB must NOT count as a collision, while a point on the real rotated face
 * must. The circle tests state the player-capsule footprint: a circle clears a corner
 * that the same-radius square would catch.
 */

const VALVE_HALF = vec3(0.3, 0.12, 0.12);
const ROTATED_HALF = vec3();

describe('geometry — rotated AABB helper still exists for the UI', () => {
  it('returns the conservative AABB of a yawed box', () => {
    rotatedHalfExtents(VALVE_HALF, Math.PI / 4, ROTATED_HALF);
    expect(ROTATED_HALF.x).toBeCloseTo(0.29698, 4);
    expect(ROTATED_HALF.z).toBeCloseTo(0.29698, 4);
    // The inflated square is ~2.45× the box's real area.
    const real = 4 * VALVE_HALF.x * VALVE_HALF.z;
    const aabb = 4 * ROTATED_HALF.x * ROTATED_HALF.z;
    expect(aabb / real).toBeGreaterThan(2.4);
  });
});

describe('geometry — OBB vs AABB (SAT, yaw-only)', () => {
  const center = vec3(0, 0, 0);
  const yaw = Math.PI / 4;

  it('does not overlap an empty corner its inflated AABB would cover', () => {
    // (0.28, 0, 0.28) is inside the 0.297 half-extent AABB but outside the true
    // rotated valve: project onto the valve's local axes → local ≈ (0, 0.396) > 0.12.
    const corner = { min: vec3(0.27, -0.5, 0.27), max: vec3(0.29, 0.5, 0.29) };
    expect(obbOverlapsAabb(center, VALVE_HALF, yaw, corner.min, corner.max)).toBe(false);
  });

  it('does overlap a point on the real rotated face', () => {
    // Along the valve's long axis at 45°: world (0.2, 0, -0.2) is inside (local x ≈ 0.283).
    const face = { min: vec3(0.19, -0.05, -0.21), max: vec3(0.21, 0.05, -0.19) };
    expect(obbOverlapsAabb(center, VALVE_HALF, yaw, face.min, face.max)).toBe(true);
  });

  it('respects the vertical interval', () => {
    const above = { min: vec3(-1, 0.2, -1), max: vec3(1, 1, 1) };
    expect(obbOverlapsAabb(center, VALVE_HALF, yaw, above.min, above.max)).toBe(false);
  });
});

describe('geometry — OBB vs OBB', () => {
  it('matches an AABB when both boxes are unrotated', () => {
    const a = vec3(0, 0, 0);
    const b = vec3(0.5, 0, 0);
    expect(obbOverlapsObb(a, vec3(0.3, 0.1, 0.3), 0, b, vec3(0.3, 0.1, 0.3), 0)).toBe(true);
    expect(obbOverlapsObb(a, vec3(0.3, 0.1, 0.3), 0, vec3(0.7, 0, 0), vec3(0.3, 0.1, 0.3), 0)).toBe(false);
  });

  it('uses the true footprint for two rotated parts', () => {
    // A small bar at (0.28, 0.28) sits inside the 45° valve's inflated AABB corner
    // (0.297 half-extent) but does not touch the real rotated valve.
    const small = vec3(0.02, 0.02, 0.02);
    expect(
      obbOverlapsXZ(vec3(0, 0, 0), VALVE_HALF, Math.PI / 4, vec3(0.28, 0, 0.28), small, 0)
    ).toBe(false);
    expect(
      obbOverlapsObb(vec3(0, 0, 0), VALVE_HALF, Math.PI / 4, vec3(0.28, 0, 0.28), small, 0)
    ).toBe(false);
    // A small bar that actually touches the long face does overlap.
    expect(
      obbOverlapsObb(vec3(0, 0, 0), VALVE_HALF, Math.PI / 4, vec3(0.2, 0, -0.2), small, 0)
    ).toBe(true);
  });
});

describe('geometry — circle footprint', () => {
  it('clears a box corner at radius distance', () => {
    // Box [0, 1] × [0, 1]; circle centre at (-0.2, -0.2), radius 0.32 → distance to
    // the corner (0, 0) is 0.2828 < 0.32 → overlap; a square footprint would report
    // overlap even at centre (-0.25, -0.25) where distance is 0.3536 > 0.32.
    expect(circleOverlapsBox(-0.2, -0.2, 0.32, 0, 0, 1, 1)).toBe(true);
    expect(circleOverlapsBox(-0.25, -0.25, 0.32, 0, 0, 1, 1)).toBe(false);
  });

  it('matches the yawed-box local transform', () => {
    // A point beside the long side of a 45°-yawed valve: world (0, 0, 0.15) is local
    // (≈ -0.106, 0.106) — outside the 0.12 half-thickness? It is inside. Push to 0.2.
    expect(circleOverlapsOrientedBox(0, 0, 0.05, 0, 0, VALVE_HALF.x, VALVE_HALF.z, Math.PI / 4)).toBe(true);
    expect(circleOverlapsOrientedBox(0, 0.26, 0.05, 0, 0, VALVE_HALF.x, VALVE_HALF.z, Math.PI / 4)).toBe(false);
  });

  it('avoids squared-distance overflow/underflow and rejects negative radius', () => {
    // Huge finite scales: dx² overflows to Infinity.
    expect(circleOverlapsBox(1e200, 0, 2e200, 0, 0, 0, 0)).toBe(true);
    expect(circleOverlapsBox(3e200, 0, 2e200, 0, 0, 0, 0)).toBe(false);
    expect(circleOverlapsOrientedBox(1e200, 0, 2e200, 0, 0, 0, 0, Math.PI / 4)).toBe(true);
    expect(circleOverlapsOrientedBox(3e200, 0, 2e200, 0, 0, 0, 0, Math.PI / 4)).toBe(false);

    // Tiny finite scales: dx² underflows to 0.
    expect(circleOverlapsBox(1e-200, 0, 2e-200, 0, 0, 0, 0)).toBe(true);
    expect(circleOverlapsBox(2e-200, 0, 1e-200, 0, 0, 0, 0)).toBe(false);
    expect(circleOverlapsOrientedBox(1e-200, 0, 2e-200, 0, 0, 0, 0, 0)).toBe(true);
    expect(circleOverlapsOrientedBox(2e-200, 0, 1e-200, 0, 0, 0, 0, 0)).toBe(false);

    // Negative radius must never square to a positive overlap threshold.
    expect(circleOverlapsBox(0, 0, -1, -1, -1, 1, 1)).toBe(false);
    expect(circleOverlapsOrientedBox(0, 0, -1, 0, 0, 1, 1, Math.PI / 4)).toBe(false);
  });
});

describe('geometry — footprint points', () => {
  it('writes four inset corners and the centre of the yawed footprint', () => {
    const out = [vec3(), vec3(), vec3(), vec3(), vec3()];
    writeObbFootprintPoints(vec3(1, 2, 3), vec3(0.3, 0.1, 0.2), Math.PI / 2, 0.02, out);
    // At yaw 90°: local X maps to (0, 0, -1), local Z maps to (1, 0, 0).
    // Corner (+x, +z) → world (1 + 0.18, 2, 3 - 0.28).
    expect(out[0]!.x).toBeCloseTo(1.18, 6);
    expect(out[0]!.z).toBeCloseTo(2.72, 6);
    expect(out[4]!.x).toBe(1);
    expect(out[4]!.z).toBe(3);
    expect(out[4]!.y).toBe(2);
  });
});
