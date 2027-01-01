import { describe, expect, it } from 'vitest';

import {
  AIM_CONVERGENCE_M,
  PALM_TO_WRIST_DISTANCE,
  PALM_TO_WRIST_OFFSET,
  WEAPON_MUZZLE_LEAD,
  WEAPON_SHOULDER_HEIGHT,
  WEAPON_SHOULDER_HEIGHT_CROUCHED,
  WEAPON_SHOULDER_HEIGHT_PRONE,
  WEAPON_SIDE_OFFSET,
  createLowReadyGripOut,
  createWeaponMount,
  resolveSprintLowReadyGrip,
  resolveVisualMuzzle,
  resolveWeaponMount,
  weaponGripSpecOf,
  weaponHeightForStance
} from '../../src/core/weapon-mount.ts';
import { STANCE_TORSO_CLEARANCE } from '../../src/core/stance.ts';

const STANDING = { position: { x: 0, y: 0, z: 0 }, facingYaw: 0, crouched: false };

/** A camera a metre behind the player, looking level along -Z. */
const LEVEL_AIM = { eye: { x: 0, y: 1.62, z: 2.5 }, target: { x: 0, y: 1.62, z: -12 } };

describe('resolveWeaponMount — the gun is a function of stance and aim, never of the renderer', () => {
  it('rides at shoulder height, right of the aim line, with the muzzle a lead ahead', () => {
    const out = resolveWeaponMount(LEVEL_AIM, STANDING, createWeaponMount());
    expect(out.muzzle.x).toBeCloseTo(WEAPON_SIDE_OFFSET, 6);
    expect(out.muzzle.y).toBeCloseTo(WEAPON_SHOULDER_HEIGHT, 6);
    expect(out.muzzle.z).toBeCloseTo(-WEAPON_MUZZLE_LEAD, 6);
  });

  it('is deterministic, and independent of where the body is facing', () => {
    const a = resolveWeaponMount(LEVEL_AIM, STANDING, createWeaponMount());
    const b = resolveWeaponMount(LEVEL_AIM, STANDING, createWeaponMount());
    expect(a.muzzle).toEqual(b.muzzle);
    expect(a.aimDirection).toEqual(b.aimDirection);

    // The character can be mid-turn while the camera holds still: the mount does not move, so the
    // grip targets do not swim under the hands.
    const turned = resolveWeaponMount(
      LEVEL_AIM,
      { ...STANDING, facingYaw: 1.1 },
      createWeaponMount()
    );
    expect(turned.muzzle).toEqual(a.muzzle);
  });

  it('drops with a crouch, by exactly the stance’s height difference', () => {
    const standing = resolveWeaponMount(LEVEL_AIM, STANDING, createWeaponMount());
    const crouched = resolveWeaponMount(
      LEVEL_AIM,
      { ...STANDING, crouched: true },
      createWeaponMount()
    );
    expect(standing.muzzle.y - crouched.muzzle.y).toBeCloseTo(
      WEAPON_SHOULDER_HEIGHT - WEAPON_SHOULDER_HEIGHT_CROUCHED,
      6
    );
  });

  it('converges the shot onto the camera’s line from the muzzle', () => {
    const aim = { eye: { x: 0.4, y: 1.7, z: 1.2 }, target: { x: -3, y: 1.2, z: -9 } };
    const out = resolveWeaponMount(aim, STANDING, createWeaponMount());

    let dx = aim.target.x - aim.eye.x;
    let dy = aim.target.y - aim.eye.y;
    let dz = aim.target.z - aim.eye.z;
    const length = Math.hypot(dx, dy, dz);
    dx /= length;
    dy /= length;
    dz /= length;
    const wantedX = aim.eye.x + dx * AIM_CONVERGENCE_M - out.muzzle.x;
    const wantedY = aim.eye.y + dy * AIM_CONVERGENCE_M - out.muzzle.y;
    const wantedZ = aim.eye.z + dz * AIM_CONVERGENCE_M - out.muzzle.z;
    const wantedLength = Math.hypot(wantedX, wantedY, wantedZ);
    const dot =
      (out.aimDirection.x * wantedX +
        out.aimDirection.y * wantedY +
        out.aimDirection.z * wantedZ) /
      wantedLength;
    expect(dot).toBeCloseTo(1, 6);
  });

  it('keeps both grip points inside each body’s arm reach (the bug this mount replaced)', () => {
    const out = resolveWeaponMount(LEVEL_AIM, STANDING, createWeaponMount());

    // The same derivation the renderer uses for the two-handed grip: back along the shot line.
    const rear = {
      x: out.muzzle.x - out.aimDirection.x * 0.3,
      y: out.muzzle.y - out.aimDirection.y * 0.3,
      z: out.muzzle.z - out.aimDirection.z * 0.3
    };
    const front = {
      x: out.muzzle.x - out.aimDirection.x * 0.12,
      y: out.muzzle.y - out.aimDirection.y * 0.12,
      z: out.muzzle.z - out.aimDirection.z * 0.12
    };
    const gap = (point: { x: number; y: number; z: number }, sx: number, sy: number) =>
      Math.hypot(point.x - sx, point.y - sy, point.z);

    // 1. The imported body, measured from `assets/characters/vanguard.glb`'s own bind pose:
    //    shoulders at ±0.205 m and 1.454 m up, upper arm 0.227 m + forearm 0.237 m = 0.464 m.
    //    The old mount (lead 0.55, side 0.12) put the fore-end 0.48 m from the left shoulder, so
    //    the supporting arm sat clamped at full extension and was dragged by the chest clip.
    const gltfReach = ((23.16 + 24.07) / 183.18) * 1.8;
    expect(gltfReach).toBeCloseTo(0.464, 3);
    expect(gap(rear, 0.205, 1.454)).toBeGreaterThan(0.18);
    expect(gap(rear, 0.205, 1.454)).toBeLessThan(gltfReach);
    expect(gap(front, -0.205, 1.454)).toBeLessThan(gltfReach - 0.02);
    // The live `arms` harness scenario confirms this end to end: both hands sit exactly on their
    // grips (0.000 m error) standing and walking, instead of the left hand being clamped.

    // 2. The procedural fallback: wider shoulders (±0.23) and a longer arm (0.56), so it reaches
    //    the same grip with even more margin.
    const rigReach = 0.3 + 0.26;
    expect(gap(rear, 0.23, 1.46)).toBeLessThan(rigReach);
    expect(gap(front, -0.23, 1.46)).toBeLessThan(rigReach - 0.02);
  });

  it('falls back to the body’s facing for a degenerate camera line, without NaN', () => {
    const out = resolveWeaponMount(
      { eye: { x: 0, y: 1.6, z: 0 }, target: { x: 0, y: 1.6, z: 0 } },
      { ...STANDING, facingYaw: Math.PI / 2 },
      createWeaponMount()
    );
    expect(Number.isFinite(out.muzzle.x)).toBe(true);
    expect(Number.isFinite(out.aimDirection.z)).toBe(true);
    // Facing +X (yaw π/2): the fallback aim is (-sin(yaw), 0, -cos(yaw)) = left of the body.
    expect(out.aimDirection.x).toBeLessThan(-0.9999);
  });

  it('handles huge finite aim lines and overflowing spans without NaN or zero vectors', () => {
    const huge = resolveWeaponMount(
      { eye: { x: 0, y: 1.6, z: 0 }, target: { x: 1e200, y: 1.6, z: 0 } },
      STANDING,
      createWeaponMount()
    );
    expect(huge.muzzle.x).toBeCloseTo(WEAPON_MUZZLE_LEAD, 6);
    const wantedX = AIM_CONVERGENCE_M - WEAPON_MUZZLE_LEAD;
    const wantedY = 1.6 - WEAPON_SHOULDER_HEIGHT;
    const wantedZ = -WEAPON_SIDE_OFFSET;
    const wantedLength = Math.hypot(wantedX, wantedY, wantedZ);
    expect(huge.aimDirection.x).toBeCloseTo(wantedX / wantedLength, 6);
    expect(huge.aimDirection.y).toBeCloseTo(wantedY / wantedLength, 6);
    expect(huge.aimDirection.z).toBeCloseTo(wantedZ / wantedLength, 6);

    const overflow = resolveWeaponMount(
      { eye: { x: -1.5e308, y: 1.6, z: 0 }, target: { x: 1.5e308, y: 1.6, z: 0 } },
      { ...STANDING, facingYaw: Math.PI / 2 },
      createWeaponMount()
    );
    expect(Number.isFinite(overflow.muzzle.x)).toBe(true);
    expect(Number.isFinite(overflow.aimDirection.x)).toBe(true);
    expect(overflow.aimDirection.x).toBeLessThan(-0.9999);

    const hugeConvergence = resolveWeaponMount(
      { eye: { x: 1e200, y: 1.6, z: 0 }, target: { x: 1e200, y: 1.6, z: -1e200 } },
      STANDING,
      createWeaponMount()
    );
    expect(Number.isFinite(hugeConvergence.aimDirection.x)).toBe(true);
    expect(Number.isFinite(hugeConvergence.aimDirection.y)).toBe(true);
    expect(Number.isFinite(hugeConvergence.aimDirection.z)).toBe(true);
    expect(Math.hypot(
      hugeConvergence.aimDirection.x,
      hugeConvergence.aimDirection.y,
      hugeConvergence.aimDirection.z
    )).toBeCloseTo(1, 6);
  });

  it('provides per-weapon ergonomic grip geometry with forward handguard reach and right-shoulder pocket offset', () => {
    const ar = weaponGripSpecOf('weapon/ar-vanguard')!;
    const smg = weaponGripSpecOf('weapon/smg-rumble')!;
    const shotgun = weaponGripSpecOf('weapon/shotgun-yardboss')!;
    const dmr = weaponGripSpecOf('weapon/dmr-longline')!;
    const sniper = weaponGripSpecOf('weapon/sniper-tallpine')!;
    const pistol = weaponGripSpecOf('weapon/pistol-fitter')!;

    expect(weaponGripSpecOf('weapon/unknown')).toBeNull();
    // Long guns seat in the right shoulder pocket (~0.10–0.12 m) with left hand far forward on handguard/pump.
    for (const spec of [smg, ar, shotgun, dmr, sniper]) {
      expect(spec.sideOffset).toBeGreaterThanOrEqual(0.1);
      expect(spec.frontForward - spec.rearForward).toBeGreaterThanOrEqual(0.18);
      expect(spec.bladeYawRad).toBeLessThan(0);
      expect(spec.isPistol).toBe(false);
    }
    expect(sniper.frontForward - sniper.rearForward).toBeGreaterThan(ar.frontForward - ar.rearForward);
    // Pistol uses a compact forward cup-grip with zero torso blade.
    expect(pistol.isPistol).toBe(true);
    expect(pistol.bladeYawRad).toBe(0);
    expect(pistol.frontForward).toBeLessThanOrEqual(pistol.rearForward);

    // Optional stance.sideOffset shifts muzzle cleanly onto the weapon's shoulder pocket.
    const out = resolveWeaponMount(LEVEL_AIM, { ...STANDING, sideOffset: ar.sideOffset }, createWeaponMount());
    expect(out.muzzle.x).toBeCloseTo(ar.sideOffset, 6);

    // Optional rearBackOffset shifts resolveVisualMuzzle to the exact grip pivot offset.
    const vis = { x: 0, y: 0, z: 0 };
    resolveVisualMuzzle(
      { x: 0, y: 1.4, z: -0.48 },
      { x: 0, y: 0, z: -1 },
      'weapon/ar-vanguard',
      vis,
      WEAPON_MUZZLE_LEAD - ar.rearForward
    );
    expect(vis.z).toBeCloseTo(-ar.rearForward - 0.585, 4);
  });

  it('exports PALM_TO_WRIST_OFFSET parity constants and weaponHeightForStance helper', () => {
    expect(PALM_TO_WRIST_OFFSET).toEqual({ x: 0, y: 0.06, z: 0.02 });
    expect(PALM_TO_WRIST_DISTANCE).toBeCloseTo(Math.hypot(0, 0.06, 0.02), 6);
    expect(weaponHeightForStance(false, false)).toBe(WEAPON_SHOULDER_HEIGHT);
    expect(weaponHeightForStance(true, false)).toBe(WEAPON_SHOULDER_HEIGHT_CROUCHED);
    expect(weaponHeightForStance(false, true)).toBe(WEAPON_SHOULDER_HEIGHT_PRONE);
    expect(weaponHeightForStance(true, false, 1.12)).toBe(1.12);
    expect(weaponHeightForStance(true, false, Number.NaN)).toBe(WEAPON_SHOULDER_HEIGHT_CROUCHED);
  });
});

describe('resolveSprintLowReadyGrip — crisp diagonal chest carry while sprinting', () => {
  const readyAr = {
    rear: { x: 0.11, y: 1.4, z: -0.29 },
    front: { x: 0.095, y: 1.38, z: -0.52 },
    aimDir: { x: 0, y: 0, z: -1 },
    bodyRightX: 1,
    bodyRightZ: 0,
    isPistol: false
  };

  it('returns the exact combat-ready grip and zero roll/bladeDelta at blend = 0', () => {
    const out = resolveSprintLowReadyGrip({ ...readyAr, blend: 0 }, createLowReadyGripOut());
    expect(out.rear).toEqual(readyAr.rear);
    expect(out.front).toEqual(readyAr.front);
    expect(out.aimDir).toEqual(readyAr.aimDir);
    expect(out.rollRad).toBe(0);
    expect(out.bladeDelta).toBe(0);
  });

  it('lowers and cants long guns diagonally left across chest while preserving exact grip span and torso clearance', () => {
    const out = resolveSprintLowReadyGrip({ ...readyAr, blend: 1 }, createLowReadyGripOut());
    // Lowered, angled left (-X) and downward (-Y), with outward cant roll and positive bladeDelta.
    expect(out.rear.y).toBeLessThan(readyAr.rear.y - 0.15);
    expect(out.aimDir.x).toBeLessThan(-0.5);
    expect(out.aimDir.y).toBeLessThan(-0.3);
    expect(out.aimDir.z).toBeLessThan(-0.5);
    expect(Math.hypot(out.aimDir.x, out.aimDir.y, out.aimDir.z)).toBeCloseTo(1, 6);
    expect(out.rollRad).toBeLessThan(-0.2);
    expect(out.bladeDelta).toBeGreaterThan(0);

    // Exact rigid grip distance preserved so both hands remain cleanly grounded on weapon grip specs.
    const readySpan = Math.hypot(
      readyAr.front.x - readyAr.rear.x,
      readyAr.front.y - readyAr.rear.y,
      readyAr.front.z - readyAr.rear.z
    );
    const lowSpan = Math.hypot(
      out.front.x - out.rear.x,
      out.front.y - out.rear.y,
      out.front.z - out.rear.z
    );
    expect(lowSpan).toBeCloseTo(readySpan, 6);

    // Both hands remain strictly in front of the standing torso clearance box (zero chest clipping).
    const box = STANCE_TORSO_CLEARANCE.stand;
    expect(-out.rear.z).toBeGreaterThan(box.halfDepth + 0.05);
    expect(-out.front.z).toBeGreaterThan(box.halfDepth + 0.15);
  });

  it('tucks pistols compactly downward in front of chest and survives degenerate inputs without NaN', () => {
    const pistol = resolveSprintLowReadyGrip(
      {
        rear: { x: 0.075, y: 1.4, z: -0.34 },
        front: { x: 0.049, y: 1.376, z: -0.325 },
        aimDir: { x: 0, y: 0, z: -1 },
        bodyRightX: 1,
        bodyRightZ: 0,
        blend: 1,
        isPistol: true
      },
      createLowReadyGripOut()
    );
    expect(pistol.aimDir.y).toBeLessThan(-0.5);
    expect(pistol.rear.y).toBeLessThan(1.2);
    expect(-pistol.rear.z).toBeGreaterThan(STANCE_TORSO_CLEARANCE.stand.halfDepth + 0.05);

    const safe = resolveSprintLowReadyGrip(
      {
        rear: { x: Number.NaN, y: 1.4, z: -0.29 },
        front: { x: 0, y: 1.4, z: -0.29 },
        aimDir: { x: 0, y: 0, z: 0 },
        bodyRightX: 0,
        bodyRightZ: 0,
        blend: Number.POSITIVE_INFINITY
      },
      createLowReadyGripOut()
    );
    expect(Number.isFinite(safe.rear.x)).toBe(true);
    expect(Number.isFinite(safe.front.x)).toBe(true);
    expect(Math.hypot(safe.aimDir.x, safe.aimDir.y, safe.aimDir.z)).toBeCloseTo(1, 6);
  });
});
