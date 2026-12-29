import { describe, expect, it } from 'vitest';
import {
  BACKPACK_CAPACITY,
  backpackCapacity,
  backpackWeight,
  canCarry,
  consumeAmmo,
  createDefaultLoadout,
  dropItemOrWeapon,
  pickupWorldItem,
  switchSlot,
  type WorldPickup
} from '../../src/game-state/loadout.ts';

const pose = { x: 2, y: 0, z: -3, yaw: 0.5 };
const makePickup = (overrides: Partial<WorldPickup>): WorldPickup => ({
  id: 'pk-1',
  kind: 'weapon',
  defId: 'weapon/ar-vanguard',
  qty: 30,
  x: 1,
  y: 0,
  z: 1,
  yaw: 0,
  ...overrides
});

describe('loadout — backpack, slots, pickups & drops', () => {
  it('starts with Lv0 pouch and sidearm equipped', () => {
    const state = createDefaultLoadout();
    expect(state.backpackTier).toBe(0);
    expect(backpackCapacity(state.backpackTier)).toBe(BACKPACK_CAPACITY[0]);
    expect(state.activeSlot).toBe('sidearm');
    expect(state.slots.sidearm).toEqual({ defId: 'weapon/pistol-fitter', mag: 15 });
    expect(state.reserveAmmo['ammo/9mm']).toBe(30);
  });

  it('upgrades backpack tier only when pickup tier is higher and drops replaced pack', () => {
    let state = createDefaultLoadout();
    const lv2 = pickupWorldItem(state, makePickup({ id: 'bp-2', kind: 'backpack', defId: 'backpack/lv2', qty: 2 }));
    expect(lv2.ok).toBe(true);
    expect(lv2.state.backpackTier).toBe(2);
    expect(lv2.replaced).toBeNull();
    state = lv2.state;

    const lv1 = pickupWorldItem(state, makePickup({ id: 'bp-1', kind: 'backpack', defId: 'backpack/lv1', qty: 1 }));
    expect(lv1.ok).toBe(false);
    expect(lv1.reason).toBe('not-better-tier');

    const lv3 = pickupWorldItem(state, makePickup({ id: 'bp-3', kind: 'backpack', defId: 'backpack/lv3', qty: 3 }));
    expect(lv3.ok).toBe(true);
    expect(lv3.state.backpackTier).toBe(3);
    expect(lv3.replaced?.qty).toBe(2);
  });

  it('fills primary1 then primary2 then atomically swaps active primary without orphan/dupe', () => {
    let state = createDefaultLoadout();
    const ar = pickupWorldItem(state, makePickup({ id: 'w1', defId: 'weapon/ar-vanguard', qty: 30 }));
    expect(ar.state.slots.primary1?.defId).toBe('weapon/ar-vanguard');
    expect(ar.state.activeSlot).toBe('primary1');
    expect(ar.replaced).toBeNull();
    state = ar.state;

    const smg = pickupWorldItem(state, makePickup({ id: 'w2', defId: 'weapon/smg-rumble', qty: 25 }));
    expect(smg.state.slots.primary2?.defId).toBe('weapon/smg-rumble');
    expect(smg.state.activeSlot).toBe('primary2');
    state = smg.state;

    const dmr = pickupWorldItem(state, makePickup({ id: 'w3', defId: 'weapon/dmr-longline', qty: 10 }));
    expect(dmr.ok).toBe(true);
    expect(dmr.state.slots.primary2?.defId).toBe('weapon/dmr-longline');
    expect(dmr.state.slots.primary1?.defId).toBe('weapon/ar-vanguard');
    expect(dmr.replaced?.defId).toBe('weapon/smg-rumble');
    expect(dmr.replaced?.qty).toBe(25);
  });

  it('enforces backpack weight cap and returns leftover ammo instead of losing it', () => {
    const state = createDefaultLoadout(null, 0, 0);
    expect(canCarry(state, 'utility', 10)).toBe(true);
    expect(canCarry(state, 'utility', 11)).toBe(false);

    const util = pickupWorldItem(state, makePickup({ id: 'u1', kind: 'utility', defId: 'util/charge', qty: 9 }));
    expect(util.ok).toBe(true);
    expect(backpackWeight(util.state)).toBe(72);

    const ammo = pickupWorldItem(util.state, makePickup({ id: 'a1', kind: 'ammo', defId: 'ammo/762', qty: 30 }));
    expect(ammo.ok).toBe(true);
    // Remaining capacity = 80 - 72 = 8 -> 8 / 0.4 = 20 rounds fit, 10 left over.
    expect(ammo.state.reserveAmmo['ammo/762']).toBe(20);
    expect(ammo.replaced?.qty).toBe(10);

    const full = pickupWorldItem(ammo.state, makePickup({ id: 'a2', kind: 'ammo', defId: 'ammo/762', qty: 5 }));
    expect(full.ok).toBe(false);
    expect(full.reason).toBe('bag-full');
  });

  it('drops weapons cleanly, switches active slot, and consumes ammo safely', () => {
    let state = createDefaultLoadout();
    state = pickupWorldItem(state, makePickup({ id: 'w1', defId: 'weapon/ar-vanguard', qty: 30 })).state;
    const spent = consumeAmmo(state, 'primary1', 4);
    expect(spent.ok).toBe(true);
    expect(spent.state.slots.primary1?.mag).toBe(26);
    expect(consumeAmmo(spent.state, 'primary1', 99).ok).toBe(false);

    const dropped = dropItemOrWeapon(spent.state, { kind: 'weapon', slot: 'primary1' }, pose, 'drop-1');
    expect(dropped.ok).toBe(true);
    expect(dropped.dropped?.defId).toBe('weapon/ar-vanguard');
    expect(dropped.dropped?.qty).toBe(26);
    expect(dropped.state.slots.primary1).toBeNull();
    expect(dropped.state.activeSlot).toBe('sidearm');

    expect(switchSlot(dropped.state, 'primary1').activeSlot).toBe('sidearm');
    expect(switchSlot(dropped.state, null).activeSlot).toBeNull();
  });

  it('stacks and drops keycards without duplication', () => {
    let state = createDefaultLoadout();
    state = pickupWorldItem(state, makePickup({ id: 'k1', kind: 'keycard', defId: 'keycard/sector-b', qty: 1 })).state;
    state = pickupWorldItem(state, makePickup({ id: 'k2', kind: 'keycard', defId: 'keycard/sector-b', qty: 1 })).state;
    expect(state.items).toEqual([{ defId: 'keycard/sector-b', kind: 'keycard', qty: 2 }]);
    const drop = dropItemOrWeapon(state, { kind: 'item', defId: 'keycard/sector-b', qty: 1 }, pose, 'k-drop');
    expect(drop.ok).toBe(true);
    expect(drop.state.items).toEqual([{ defId: 'keycard/sector-b', kind: 'keycard', qty: 1 }]);
  });
});
