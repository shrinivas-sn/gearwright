import { describe, expect, it } from 'vitest';

import { KinematicPhysics } from '../../src/adapters/kinematic-physics.ts';
import { vec3 } from '../../src/core/vec3.ts';
import { WEAPON_DEFINITIONS } from '../../src/data/weapons.ts';
import { WeaponSystem, type WeaponStepInput } from '../../src/gameplay/weapon-system.ts';

const LOADOUT = ['weapon/ar-vanguard', 'weapon/dmr-longline'];

function baseInput(overrides: Partial<WeaponStepInput> = {}): WeaponStepInput {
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
    walkSpeed: 4,
    muzzle: vec3(0, 1.2, 0),
    aimDirection: vec3(0, 0, -1),
    hitVolumes: [],
    ...overrides
  };
}

describe('WeaponSystem — holster support', () => {
  it('starts holstered when canHolster is true and ignores fire/ads/reload/fireMode', () => {
    const physics = new KinematicPhysics();
    const weapons = new WeaponSystem(physics, WEAPON_DEFINITIONS, LOADOUT, {}, { canHolster: true });
    expect(weapons.holstered).toBe(true);

    const before = weapons.snapshot().magazine;
    const result = weapons.step(1 / 30, baseInput({ firePressed: true, fireHeld: true, ads: true, reload: true, fireModeNext: true }));
    expect(result.shots).toHaveLength(0);
    expect(result.reloadStarted).toBe(false);
    expect(result.fireModeChanged).toBeNull();
    expect(weapons.snapshot().magazine).toBe(before);
    expect(weapons.snapshot().adsBlend).toBe(0);
  });

  it('draws on selectSlot, toggles holstered on same slot, cancels reload, and keeps bullets flying', () => {
    const physics = new KinematicPhysics();
    physics.setStaticColliders([{ min: { x: -5, y: 0, z: -20 }, max: { x: 5, y: 5, z: -19 } }]);
    const weapons = new WeaponSystem(physics, WEAPON_DEFINITIONS, LOADOUT, {}, { canHolster: true });

    expect(weapons.selectSlot(0)).toBe(true);
    expect(weapons.holstered).toBe(false);

    // Wait out swap timer and fire one round so a bullet is in flight.
    for (let i = 0; i < 30; i += 1) weapons.step(1 / 30, baseInput());
    const shot = weapons.step(1 / 30, baseInput({ firePressed: true }));
    expect(shot.shots).toHaveLength(1);

    // Start a reload, then press the same slot to holster (must cancel reload).
    const reload = weapons.step(1 / 30, baseInput({ reload: true }));
    expect(reload.reloadStarted).toBe(true);
    expect(weapons.selectSlot(0)).toBe(true);
    expect(weapons.holstered).toBe(true);
    expect(weapons.snapshot().reloading).toBe(false);

    // The already-fired bullet continues advancing and hits the wall while holstered.
    let sawImpact = false;
    for (let i = 0; i < 60; i += 1) {
      const step = weapons.step(1 / 30, baseInput({ firePressed: true }));
      if (step.impacts.length > 0) sawImpact = true;
    }
    expect(sawImpact).toBe(true);
  });

  it('draws current slot when switchNext is pressed while holstered', () => {
    const physics = new KinematicPhysics();
    const weapons = new WeaponSystem(physics, WEAPON_DEFINITIONS, LOADOUT, {}, { canHolster: true });
    expect(weapons.holstered).toBe(true);
    const step = weapons.step(1 / 30, baseInput({ switchNext: true }));
    expect(weapons.holstered).toBe(false);
    expect(step.switchedTo).toBe(0);
  });

  it('preserves default behaviour when canHolster is omitted', () => {
    const physics = new KinematicPhysics();
    const weapons = new WeaponSystem(physics, WEAPON_DEFINITIONS, LOADOUT);
    expect(weapons.holstered).toBe(false);
    expect(weapons.selectSlot(0)).toBe(false);
  });

  it('clears meleeTimer, meleeHitSet, and holdingBreath when holstering mid-swing', () => {
    const physics = new KinematicPhysics();
    const weapons = new WeaponSystem(physics, WEAPON_DEFINITIONS, LOADOUT, {}, { canHolster: true });
    weapons.selectSlot(0);
    // Clear swap timer and aim with breath held.
    for (let i = 0; i < 30; i += 1) weapons.step(1 / 30, baseInput({ ads: true, holdBreath: true }));
    expect(weapons.snapshot().holdingBreath).toBe(true);

    // Start knife swing and advance into active window.
    weapons.step(1 / 30, baseInput({ melee: true }));
    weapons.meleeHitSet.add('prop-1');
    for (let i = 0; i < 3; i += 1) weapons.step(1 / 30, baseInput());
    expect(weapons.isMeleeActive).toBe(true);

    // Holster mid-swing -> must clear melee timer, hit set, and holdingBreath.
    expect(weapons.selectSlot(0)).toBe(true);
    expect(weapons.holstered).toBe(true);
    expect(weapons.isMeleeActive).toBe(false);
    expect(weapons.meleeHitSet.size).toBe(0);
    expect(weapons.snapshot().holdingBreath).toBe(false);

    // Unholster -> swing must NOT resume mid-slash.
    expect(weapons.selectSlot(0)).toBe(true);
    const after = weapons.step(1 / 30, baseInput());
    expect(after.meleeActive).toBe(false);
    expect(weapons.isMeleeActive).toBe(false);
  });

  it('clears swapping and reports canFire=false while holstered, and retains residual bloom on quick-switch', () => {
    const physics = new KinematicPhysics();
    const weapons = new WeaponSystem(physics, WEAPON_DEFINITIONS, LOADOUT, {}, { canHolster: true });
    expect(weapons.snapshot().canFire).toBe(false);

    // Draw slot 0 -> immediately swapping (cannot fire yet).
    expect(weapons.selectSlot(0)).toBe(true);
    expect(weapons.snapshot().swapping).toBe(true);
    // Holster mid-swap -> swapping clears and canFire stays false.
    expect(weapons.selectSlot(0)).toBe(true);
    expect(weapons.snapshot().swapping).toBe(false);
    expect(weapons.snapshot().canFire).toBe(false);

    // Draw again, settle, fire a burst to build bloom, then switch to slot 1.
    weapons.selectSlot(0);
    for (let i = 0; i < 30; i += 1) weapons.step(1 / 30, baseInput());
    for (let i = 0; i < 5; i += 1) {
      weapons.step(1 / 30, baseInput({ firePressed: i === 0, fireHeld: true }));
      for (let j = 0; j < 3; j += 1) weapons.step(1 / 30, baseInput({ fireHeld: true }));
    }
    const baseDmr = WEAPON_DEFINITIONS.find((w) => w.id === 'weapon/dmr-longline')!.spread.base;
    const switched = weapons.step(1 / 30, baseInput({ slot: 1 }));
    expect(switched.switchedTo).toBe(1);
    expect(switched.view.spread).toBeGreaterThan(baseDmr);
  });
});
