import { describe, expect, it } from 'vitest';

import {
  CARRY_HAND_SPREAD,
  CARRY_MAX_HAND_SPREAD,
  CARRY_MIN_HAND_SPREAD,
  DEFAULT_TORSO_CLEARANCE,
  ElbowPole,
  FOREARM_PRONATION_LIMIT,
  FOREARM_SUPINATION_LIMIT,
  aimYawOf,
  clampGripTarget,
  clampOutsideTorso,
  clampOutsideTorsoForStance,
  clampTurnDirection,
  clampTwist,
  clampTwistAngle,
  createSpringState,
  dampSpringAngle,
  dampSpringScalar,
  decomposeSwingTwist,
  splitGrip,
  splitGripForPart,
  wrapAngle,
  type GripPoint,
  type QuatLike
} from '../../src/core/arm-ik.ts';

function point(x: number, y: number, z: number): GripPoint {
  return { x, y, z };
}

function angleBetween(a: GripPoint, b: GripPoint): number {
  const dot = a.x * b.x + a.y * b.y + a.z * b.z;
  return Math.acos(Math.min(Math.max(dot, -1), 1));
}

describe('clampGripTarget — a hand never goes past the arm', () => {
  it('leaves a target inside reach exactly where it is', () => {
    const out = point(0, 0, 0);
    const reach = clampGripTarget(point(0, 1.46, 0), point(0.1, 1.3, -0.3), 0.04, 0.56, out);
    expect(reach).toBeCloseTo(Math.hypot(0.1, -0.16, -0.3), 6);
    expect(out.x).toBeCloseTo(0.1, 6);
    expect(out.y).toBeCloseTo(1.3, 6);
    expect(out.z).toBeCloseTo(-0.3, 6);
  });

  it('clamps a far target along its own direction instead of dropping it', () => {
    const root = point(0, 1.46, 0);
    const target = point(0.2, 1.5, -3);
    const out = point(0, 0, 0);
    const reach = clampGripTarget(root, target, 0.04, 0.56, out);

    // At full reach, a hair inside it (an exactly straight arm reads as locked).
    expect(reach).toBeCloseTo(0.56 - 1e-3, 6);
    const length = Math.hypot(out.x - root.x, out.y - root.y, out.z - root.z);
    expect(length).toBeCloseTo(reach, 6);
    // Still aiming at the target: the direction is what a reaching arm keeps.
    const wanted = point(target.x - root.x, target.y - root.y, target.z - root.z);
    const solved = point(out.x - root.x, out.y - root.y, out.z - root.z);
    const dot =
      (wanted.x * solved.x + wanted.y * solved.y + wanted.z * solved.z) /
      (Math.hypot(wanted.x, wanted.y, wanted.z) * length);
    expect(dot).toBeCloseTo(1, 6);
  });

  it('pushes a too-close target out to the minimum the elbow can fold', () => {
    const root = point(0, 1.46, 0);
    const out = point(0, 0, 0);
    const reach = clampGripTarget(root, point(0, 1.46, -0.01), 0.04, 0.56, out);
    expect(reach).toBeCloseTo(0.04, 6);
    expect(Math.hypot(out.x, out.y - 1.46, out.z)).toBeCloseTo(0.04, 6);
  });

  it('survives a non-finite target without writing a NaN', () => {
    const out = point(0, 0, 0);
    const reach = clampGripTarget(point(0, 1, 0), point(Number.NaN, 1, 0), 0.04, 0.56, out);
    expect(reach).toBe(0);
    expect(Number.isFinite(out.x) && Number.isFinite(out.y) && Number.isFinite(out.z)).toBe(true);
  });

  it('preserves direction for huge coordinates and rejects hypot overflow', () => {
    const root = point(0, 1.46, 0);
    const out = point(0, 0, 0);
    const reach = clampGripTarget(root, point(1e200, 1.46, 0), 0.04, 0.56, out);
    expect(reach).toBeCloseTo(0.56 - 1e-3, 6);
    expect(out.x).toBeCloseTo(0.56 - 1e-3, 6);
    expect(out.y).toBeCloseTo(1.46, 6);
    expect(out.z).toBeCloseTo(0, 6);

    // 1.5e308 along two axes overflows Math.hypot to Infinity; degrade safely to root.
    const overflowReach = clampGripTarget(root, point(1.5e308, 1.5e308, 0), 0.04, 0.56, out);
    expect(overflowReach).toBe(0);
    expect(out).toEqual(root);
  });
});

describe('splitGrip — two hands bracket a part', () => {
  it('places the hands either side of the centre, on the body’s lateral axis', () => {
    const left = point(0, 0, 0);
    const right = point(0, 0, 0);
    splitGrip(point(0, 1.1, -0.7), 1, 0, CARRY_HAND_SPREAD, left, right);
    expect(left.x).toBeCloseTo(-CARRY_HAND_SPREAD, 6);
    expect(right.x).toBeCloseTo(CARRY_HAND_SPREAD, 6);
    expect(left.y).toBeCloseTo(1.1, 6);
    expect(right.z).toBeCloseTo(-0.7, 6);
    // Both hands on the centre is the old behaviour; a carry has to have width.
    expect(right.x - left.x).toBeGreaterThan(0.2);
  });

  it('normalises the axis and keeps the centre when the axis is degenerate', () => {
    const left = point(0, 0, 0);
    const right = point(0, 0, 0);
    splitGrip(point(1, 2, 3), 0, 0, CARRY_HAND_SPREAD, left, right);
    expect(left.x).toBe(1);
    expect(right.x).toBe(1);

    // A +Z lateral axis: the left hand is offset toward -Z, the right toward +Z.
    splitGrip(point(1, 2, 3), 0, 4, 0.2, left, right);
    expect(left.z).toBeCloseTo(3 - 0.2, 6);
    expect(right.z).toBeCloseTo(3 + 0.2, 6);
  });
});

describe('clampOutsideTorso — a reach never passes through the body', () => {
  // Facing -Z (yaw 0): right is +X, forward is -Z.
  const FEET = point(0, 0, 0);
  const CLEARANCE = DEFAULT_TORSO_CLEARANCE;

  it('leaves a grip in front of the chest exactly where it is', () => {
    const out = point(0, 0, 0);
    const moved = clampOutsideTorso(FEET, 1, 0, point(0.04, 1.42, -0.18), CLEARANCE, out);
    expect(moved).toBe(false);
    expect(out.x).toBeCloseTo(0.04, 6);
    expect(out.z).toBeCloseTo(-0.18, 6);
  });

  it('pushes a hand that has ended up in the chest out through the front face', () => {
    const out = point(0, 0, 0);
    // Barely inside the front face and left of centre: the shortest exit is forward.
    const moved = clampOutsideTorso(FEET, 1, 0, point(0.02, 1.3, -0.12), CLEARANCE, out);
    expect(moved).toBe(true);
    expect(out.z).toBeCloseTo(-CLEARANCE.halfDepth, 6);
    expect(out.x).toBeCloseTo(0.02, 6);
    expect(out.y).toBeCloseTo(1.3, 6);
  });

  it('exits through the nearest face for a point deep on one side', () => {
    const out = point(0, 0, 0);
    const moved = clampOutsideTorso(FEET, 1, 0, point(0.18, 1.2, -0.02), CLEARANCE, out);
    expect(moved).toBe(true);
    expect(out.x).toBeCloseTo(CLEARANCE.halfWidth, 6);
    expect(out.z).toBeCloseTo(-0.02, 6);
  });

  it('follows the character’s facing, not the world axes', () => {
    // Facing +X: right is +Z, forward is +X. A point 0.10 m along +X is inside the 0.14 m deep
    // torso and must exit through the front (+X), not through a world-axis side face.
    const pushed = point(0, 0, 0);
    expect(clampOutsideTorso(FEET, 0, 1, point(0.1, 1.2, 0), CLEARANCE, pushed)).toBe(true);
    expect(pushed.x).toBeCloseTo(CLEARANCE.halfDepth, 6);
    expect(pushed.z).toBeCloseTo(0, 6);

    // The same offset in world +Z is the body's *right*, and 0.10 m is inside its 0.20 m width:
    // it must move, which a world-axis test would have got wrong.
    const lateral = point(0, 0, 0);
    expect(clampOutsideTorso(FEET, 0, 1, point(0, 1.2, 0.1), CLEARANCE, lateral)).toBe(true);
    expect(lateral.z).toBeCloseTo(CLEARANCE.halfWidth, 6);
  });

  it('ignores hands below and above the torso, and a degenerate body axis', () => {
    const low = point(0, 0, 0);
    expect(clampOutsideTorso(FEET, 1, 0, point(0, 0.3, 0), CLEARANCE, low)).toBe(false);
    expect(low.y).toBeCloseTo(0.3, 6);

    const noAxis = point(0, 0, 0);
    expect(clampOutsideTorso(FEET, 0, 0, point(0, 1.2, -0.05), CLEARANCE, noAxis)).toBe(false);
    expect(noAxis.z).toBeCloseTo(-0.05, 6);
  });

  it('keeps prone rear weapon grip (+0.18 m forward, y=0.26 m) untouched while protecting prone torso/pack', () => {
    // Facing -Z (right = +X, forward = -Z): rear grip sits at z = -0.18, y = 0.26.
    const rearGrip = point(0.04, 0.26, -0.18);
    const rearOut = point(0, 0, 0);
    expect(clampOutsideTorsoForStance(FEET, 1, 0, rearGrip, 'prone', rearOut)).toBe(false);
    expect(rearOut).toEqual(rearGrip);

    // Front grip (+0.36 m forward) also stays untouched.
    const frontGrip = point(0.04, 0.26, -0.36);
    const frontOut = point(0, 0, 0);
    expect(clampOutsideTorsoForStance(FEET, 1, 0, frontGrip, 'prone', frontOut)).toBe(false);
    expect(frontOut).toEqual(frontGrip);

    // A hand inside the prone torso/pack behind the elbows (z = +0.35 -> forward = -0.35) is pushed out.
    const torsoOut = point(0, 0, 0);
    expect(clampOutsideTorsoForStance(FEET, 1, 0, point(0, 0.2, 0.35), 'prone', torsoOut)).toBe(true);
    expect(Math.abs(torsoOut.x) >= 0.22 - 1e-6 || torsoOut.z >= 0.58 - 1e-6).toBe(true);
  });
});

describe('clampTurnDirection — the wrist settles onto the arm in bounded steps', () => {
  it('takes the target outright when it is inside the step', () => {
    const out = point(0, 0, 0);
    const ok = clampTurnDirection({ x: 0, y: 0, z: -1 }, { x: 0, y: 0, z: -1 }, 0.5, out);
    expect(ok).toBe(true);
    expect(out.z).toBeCloseTo(-1, 6);
  });

  it('turns by exactly the rate limit, no more', () => {
    const out = point(0, 0, 0);
    // 90° away, allowed 0.5 rad this step: the result stays 0.5 rad from the current direction.
    const ok = clampTurnDirection({ x: 0, y: 0, z: -1 }, { x: 1, y: 0, z: 0 }, 0.5, out);
    expect(ok).toBe(true);
    expect(Math.acos(-out.z)).toBeCloseTo(0.5, 6);
    expect(Math.hypot(out.x, out.y, out.z)).toBeCloseTo(1, 6);
  });

  it('holds the current direction for a target exactly behind (no shortest arc)', () => {
    const out = point(0, 0, 0);
    const ok = clampTurnDirection({ x: 0, y: 0, z: -1 }, { x: 0, y: 0, z: 1 }, 0.9, out);
    expect(ok).toBe(true);
    expect(out.z).toBeCloseTo(-1, 6);
  });

  it('refuses a degenerate direction without writing a NaN', () => {
    const out = point(0, 0, 0);
    expect(clampTurnDirection({ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: -1 }, 0.9, out)).toBe(false);
    expect(clampTurnDirection({ x: 0, y: 0, z: -1 }, { x: 0, y: 0, z: 0 }, 0.9, out)).toBe(false);
    expect(Number.isFinite(out.x) && Number.isFinite(out.y) && Number.isFinite(out.z)).toBe(true);
  });

  it('normalises huge directions without overflowing and rejects hypot overflow', () => {
    const out = point(0, 0, 0);
    expect(clampTurnDirection({ x: 0, y: 0, z: -1e200 }, { x: 1e200, y: 0, z: 0 }, 0.5, out)).toBe(true);
    expect(Math.hypot(out.x, out.y, out.z)).toBeCloseTo(1, 6);
    expect(Math.acos(-out.z)).toBeCloseTo(0.5, 6);

    expect(clampTurnDirection({ x: 1.5e308, y: 1.5e308, z: 0 }, { x: 0, y: 0, z: -1 }, 0.5, out)).toBe(false);
    expect(out).toEqual({ x: 0, y: 0, z: 0 });
  });
});

describe('torso twist — the chest squares up to the aim', () => {
  it('maps a forward direction to a body-relative yaw', () => {
    expect(aimYawOf(0, -1)).toBeCloseTo(0, 6); // dead ahead
    expect(aimYawOf(-1, 0)).toBeCloseTo(Math.PI / 2, 6); // the character’s left
    expect(aimYawOf(1, 0)).toBeCloseTo(-Math.PI / 2, 6); // the character’s right
    expect(aimYawOf(0, Number.NaN)).toBe(0);
  });

  it('takes the short way round and clamps at the torso limit', () => {
    expect(wrapAngle((3 * Math.PI) / 2)).toBeCloseTo(-Math.PI / 2, 6);
    expect(wrapAngle(-(3 * Math.PI) / 2)).toBeCloseTo(Math.PI / 2, 6);
    // Directly behind is the boundary case: either extreme is a valid "as far as the torso goes".
    expect(Math.abs(clampTwist(Math.PI, 0.9))).toBeCloseTo(0.9, 6);
    expect(Math.abs(clampTwist(-Math.PI, 0.9))).toBeCloseTo(0.9, 6);
    // An aim behind the character resolves to a small twist, never a 2π spin.
    expect(Math.abs(clampTwist(Math.PI * 1.98, 0.9))).toBeLessThan(0.9);
    expect(clampTwist(Number.NaN, 0.9)).toBe(0);
  });
});

describe('ElbowPole — one bending plane, turned at a bounded rate', () => {
  const DOWN = { x: 0, y: -1, z: 0 };
  const UP = { x: 0, y: 1, z: 0 };

  function poleOf(pole: ElbowPole, out: GripPoint): GripPoint {
    return pole.current(out);
  }

  it('starts from the preferred bend direction, projected off the aim', () => {
    const pole = new ElbowPole();
    const out = point(0, 0, 0);
    pole.update({ x: 0, y: 0, z: -1 }, DOWN, 1 / 60, 8, out);
    expect(out.x).toBeCloseTo(0, 6);
    expect(out.y).toBeCloseTo(-1, 6);
    expect(out.z).toBeCloseTo(0, 6);
  });

  it('sets the elbow down and out when the preferred direction is off-axis', () => {
    const pole = new ElbowPole();
    const out = point(0, 0, 0);
    pole.update({ x: 0, y: 0, z: -1 }, { x: 0.4, y: -1, z: 0 }, 1 / 60, 8, out);
    // Perpendicular to the aim (z = 0), pointing down and to the right.
    expect(out.z).toBeCloseTo(0, 6);
    expect(out.y).toBeLessThan(-0.8);
    expect(out.x).toBeGreaterThan(0.2);
    expect(Math.hypot(out.x, out.y, out.z)).toBeCloseTo(1, 6);
  });

  it('turns the bending plane at a bounded rate as the preferred side changes', () => {
    const pole = new ElbowPole();
    const out = point(0, 0, 0);
    const previous = point(0, 0, 0);
    const dt = 1 / 60;
    const turnRate = 6;
    let worst = 0;

    // The aim holds dead ahead; the preferred bend direction walks a full circle (a character
    // turning and leaning through a combat cycle).
    for (let i = 0; i <= 120; i += 1) {
      const angle = (i / 120) * Math.PI * 2;
      const preferred = { x: Math.sin(angle), y: -Math.cos(angle), z: 0 };
      pole.update({ x: 0, y: 0, z: -1 }, preferred, dt, turnRate, out);
      if (i > 0) worst = Math.max(worst, angleBetween(previous, out));
      // Perpendicular to the aim every frame, and unit length.
      expect(out.z).toBeCloseTo(0, 6);
      expect(Math.hypot(out.x, out.y, out.z)).toBeCloseTo(1, 6);
      previous.x = out.x;
      previous.y = out.y;
      previous.z = out.z;
    }

    // No frame moved the plane further than the rate limit allows (plus one rounding hair), so a
    // fast aim change can never flip the elbow from one side to the other in a single frame.
    expect(worst).toBeLessThanOrEqual(turnRate * dt + 1e-6);
    expect(worst).toBeGreaterThan(0.05);
  });

  it('survives an aim swept through vertical without a NaN pole', () => {
    const pole = new ElbowPole();
    const out = point(0, 0, 0);
    for (let i = 0; i <= 60; i += 1) {
      const pitch = (i / 60) * Math.PI - Math.PI / 2;
      const dir = { x: 0, y: Math.sin(pitch), z: -Math.cos(pitch) };
      pole.update(dir, DOWN, 1 / 60, 6, out);
      const length = Math.hypot(out.x, out.y, out.z);
      expect(Number.isFinite(length)).toBe(true);
      expect(length).toBeCloseTo(1, 6);
      expect(out.x * dir.x + out.y * dir.y + out.z * dir.z).toBeCloseTo(0, 6);
    }
  });

  it('holds its plane when dt is zero, and keeps a unit pole for an invented fallback', () => {
    const pole = new ElbowPole();
    const out = point(0, 0, 0);
    pole.update({ x: 0, y: 0, z: -1 }, { x: 0.4, y: -1, z: 0 }, 1 / 60, 8, out);
    const held = poleOf(pole, point(0, 0, 0));
    pole.update({ x: 0, y: 0, z: -1 }, { x: -1, y: 0, z: 0 }, 0, 8, out);
    expect(angleBetween(held, out)).toBeCloseTo(0, 6);

    // Aiming straight up with a preferred direction parallel to it: the fallback must still be a
    // unit vector perpendicular to the aim (never NaN, never zero).
    const fresh = new ElbowPole();
    fresh.update(UP, UP, 1 / 60, 8, out);
    expect(Math.hypot(out.x, out.y, out.z)).toBeCloseTo(1, 6);
    expect(out.y).toBeCloseTo(0, 6);
  });

  it('resets back to a first solve', () => {
    const pole = new ElbowPole();
    const out = point(0, 0, 0);
    pole.update({ x: 0, y: 0, z: -1 }, { x: 1, y: 0, z: 0 }, 1 / 60, 8, out);
    const before = point(out.x, out.y, out.z);
    pole.reset();
    pole.update({ x: 0, y: 0, z: -1 }, DOWN, 1 / 60, 8, out);
    expect(out.y).toBeCloseTo(-1, 6);
    expect(angleBetween(before, out)).toBeGreaterThan(0.5);
  });

  it('handles huge dir/preferred vectors without overflowing or poisoning the pole', () => {
    const pole = new ElbowPole();
    const out = point(0, 0, 0);
    pole.update({ x: 0, y: 0, z: -1e200 }, { x: 1e200, y: 0, z: 0 }, 1 / 60, 8, out);
    expect(out.x).toBeCloseTo(1, 6);
    expect(out.y).toBeCloseTo(0, 6);
    expect(out.z).toBeCloseTo(0, 6);

    // Preferred overflowing Math.hypot must fall back cleanly to a unit perpendicular pole.
    const overflowPole = new ElbowPole();
    overflowPole.update({ x: 0, y: 0, z: -1 }, { x: 1.5e308, y: 1.5e308, z: 0 }, 1 / 60, 8, out);
    expect(Math.hypot(out.x, out.y, out.z)).toBeCloseTo(1, 6);
    expect(out.z).toBeCloseTo(0, 6);
  });

  it('rotates the held pole synchronously with body yaw via rotateYaw (no 0.4 s lag)', () => {
    const pole = new ElbowPole();
    const out = point(0, 0, 0);
    // Start facing -Z with pole pointing outward to the right (+X) and down (-Y).
    pole.update({ x: 0, y: 0, z: -1 }, { x: 1, y: 0, z: 0 }, 1 / 60, 8, out);
    expect(out.x).toBeCloseTo(1, 6);
    expect(out.z).toBeCloseTo(0, 6);

    // Body pivots +90° (CCW about +Y): (+1, 0, 0) rotates to (0, 0, -1), matching chestRightFromTwist.
    pole.rotateYaw(Math.PI / 2);
    pole.current(out);
    expect(out.x).toBeCloseTo(0, 6);
    expect(out.z).toBeCloseTo(-1, 6);
    expect(Math.hypot(out.x, out.y, out.z)).toBeCloseTo(1, 6);

    // setLocalDirection seeds an explicit normalised direction cleanly.
    pole.setLocalDirection(0, -3, 4);
    pole.current(out);
    expect(out.y).toBeCloseTo(-0.6, 6);
    expect(out.z).toBeCloseTo(0.8, 6);
  });
});

describe('critically damped springs — Holden exact closed-form', () => {
  it('converges monotonically from rest to goal and stays unconditionally stable for huge dt', () => {
    const s = createSpringState(0, 0);
    let prev = s.value;
    for (let i = 0; i < 60; i += 1) {
      const next = dampSpringScalar(s, 10, 0.08, 1 / 60);
      expect(next).toBeGreaterThanOrEqual(prev - 1e-9);
      expect(next).toBeLessThanOrEqual(10 + 1e-6);
      prev = next;
    }
    expect(s.value).toBeCloseTo(10, 2);

    // Huge dt converges straight to goal with zero overshoot or NaN.
    const big = createSpringState(-5, 20);
    expect(dampSpringScalar(big, 3, 0.1, 100)).toBeCloseTo(3, 6);
    expect(Number.isFinite(big.velocity)).toBe(true);

    // Non-finite inputs never poison state.
    const bad = createSpringState(Number.NaN, Number.POSITIVE_INFINITY);
    expect(bad.value).toBe(0);
    expect(bad.velocity).toBe(0);
    const recovered = dampSpringScalar(bad, 2, 0.05, 1 / 60);
    expect(recovered).toBeGreaterThan(0);
    expect(recovered).toBeLessThan(2);
    expect(Number.isFinite(bad.value) && Number.isFinite(bad.velocity)).toBe(true);

    // Also guard state mutated to NaN after creation.
    bad.value = Number.NaN;
    bad.velocity = Number.NEGATIVE_INFINITY;
    const recovered2 = dampSpringScalar(bad, 2, 0.05, 1 / 60);
    expect(recovered2).toBeGreaterThan(0);
    expect(recovered2).toBeLessThan(2);
    expect(Number.isFinite(bad.value) && Number.isFinite(bad.velocity)).toBe(true);
  });

  it('dampSpringAngle takes the shortest arc across the ±π seam', () => {
    const s = createSpringState(Math.PI - 0.1, 0);
    const next = dampSpringAngle(s, -Math.PI + 0.1, 0.08, 1 / 60);
    // Moving across +π toward -π+0.1 means increasing past π (wrapping near -π), never diving through 0.
    expect(Math.abs(next)).toBeGreaterThan(Math.PI - 0.15);
    expect(Math.abs(wrapAngle(next - (-Math.PI + 0.1)))).toBeLessThan(0.2);

    for (let i = 0; i < 60; i += 1) dampSpringAngle(s, -Math.PI + 0.1, 0.08, 1 / 60);
    expect(wrapAngle(s.value - (-Math.PI + 0.1))).toBeCloseTo(0, 3);
  });
});

describe('decomposeSwingTwist & clampTwistAngle — Chou decomposition', () => {
  function quatFromAxisAngle(ax: number, ay: number, az: number, angle: number): QuatLike {
    const len = Math.hypot(ax, ay, az);
    const s = Math.sin(angle * 0.5) / len;
    return { x: ax * s, y: ay * s, z: az * s, w: Math.cos(angle * 0.5) };
  }

  function quatMul(a: QuatLike, b: QuatLike): QuatLike {
    return {
      w: a.w * b.w - a.x * b.x - a.y * b.y - a.z * b.z,
      x: a.w * b.x + a.x * b.w + a.y * b.z - a.z * b.y,
      y: a.w * b.y - a.x * b.z + a.y * b.w + a.z * b.x,
      z: a.w * b.z + a.x * b.y - a.y * b.x + a.z * b.w
    };
  }

  it('reconstructs q = qSwing * qTwist and extracts exact signed twist angle', () => {
    const axis = { x: 0, y: 1, z: 0 };
    const swingIn = quatFromAxisAngle(1, 0, 0.5, 0.65);
    const twistIn = quatFromAxisAngle(0, 1, 0, -0.9);
    const combined = quatMul(swingIn, twistIn);
    const outSwing: QuatLike = { x: 0, y: 0, z: 0, w: 1 };
    const outTwist: QuatLike = { x: 0, y: 0, z: 0, w: 1 };

    const angle = decomposeSwingTwist(combined, axis, outSwing, outTwist);
    expect(angle).toBeCloseTo(-0.9, 5);
    expect(outTwist.w).toBeGreaterThanOrEqual(0);

    const recon = quatMul(outSwing, outTwist);
    const dot = Math.abs(
      recon.x * combined.x + recon.y * combined.y + recon.z * combined.z + recon.w * combined.w
    );
    expect(dot).toBeCloseTo(1, 6);
  });

  it('guards the 180° perpendicular singularity and clamps asymmetric pronation/supination limits', () => {
    // 180° around X decomposed around perpendicular Y yields identity twist cleanly.
    const perp180 = quatFromAxisAngle(1, 0, 0, Math.PI);
    const outSwing: QuatLike = { x: 0, y: 0, z: 0, w: 1 };
    const outTwist: QuatLike = { x: 0, y: 0, z: 0, w: 1 };
    expect(decomposeSwingTwist(perp180, { x: 0, y: 1, z: 0 }, outSwing, outTwist)).toBeCloseTo(0, 6);
    expect(outTwist.w).toBeCloseTo(1, 6);
    expect(Math.abs(outSwing.x)).toBeCloseTo(1, 6);

    expect(clampTwistAngle(-2.2)).toBeCloseTo(FOREARM_PRONATION_LIMIT, 6);
    expect(clampTwistAngle(2.4)).toBeCloseTo(FOREARM_SUPINATION_LIMIT, 6);
    expect(clampTwistAngle(0.4)).toBeCloseTo(0.4, 6);
    expect(clampTwistAngle(Number.NaN)).toBe(0);
  });
});

describe('splitGripForPart — bracket actual rotated side faces/rims', () => {
  it('projects box half-extents onto the body lateral axis across rotations', () => {
    const left = point(0, 0, 0);
    const right = point(0, 0, 0);

    // Unrotated wide crate: hx = 0.26, hz = 0.12 -> hands sit at ±0.26 m.
    const s0 = splitGripForPart(point(0, 1.1, -0.5), 1, 0, { x: 0.26, y: 0.15, z: 0.12 }, 0, left, right);
    expect(s0).toBeCloseTo(0.26, 6);
    expect(left.x).toBeCloseTo(-0.26, 6);
    expect(right.x).toBeCloseTo(0.26, 6);

    // Turned 90°: narrow face now spans laterally -> hands sit at ±0.12 m.
    const s90 = splitGripForPart(
      point(0, 1.1, -0.5),
      1,
      0,
      { x: 0.26, y: 0.15, z: 0.12 },
      Math.PI / 2,
      left,
      right
    );
    expect(s90).toBeCloseTo(0.12, 6);
    expect(right.x - left.x).toBeCloseTo(0.24, 6);

    // Very thin part clamps to minSpread; huge boiler clamps to maxSpread.
    expect(
      splitGripForPart(point(0, 1, 0), 1, 0, { x: 0.02, z: 0.02 }, 0, left, right)
    ).toBeCloseTo(CARRY_MIN_HAND_SPREAD, 6);
    expect(
      splitGripForPart(point(0, 1, 0), 1, 0, { x: 0.8, z: 0.4 }, 0, left, right)
    ).toBeCloseTo(CARRY_MAX_HAND_SPREAD, 6);
  });
});
