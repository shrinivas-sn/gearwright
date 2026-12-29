/**
 * L1 — PUBG-style inventory, backpack tiers, weapon slots & world pickups.
 * Pure headless state owner: zero DOM, zero Three.js, zero allocation churn.
 */

export type WeaponSlot = 'primary1' | 'primary2' | 'sidearm';
export type BackpackTier = 0 | 1 | 2 | 3;
export type PickupKind = 'weapon' | 'ammo' | 'backpack' | 'keycard' | 'utility';

export const WEAPON_SLOTS: ReadonlyArray<WeaponSlot> = ['primary1', 'primary2', 'sidearm'];
export const BACKPACK_CAPACITY: readonly [number, number, number, number] = [80, 140, 200, 280];

export const ITEM_WEIGHT: Readonly<Record<'ammo' | 'keycard' | 'utility', number>> = {
  ammo: 0.4,
  keycard: 1,
  utility: 8
};

export interface LoadoutWeaponEntry {
  readonly defId: string;
  readonly mag: number;
}

export interface LoadoutItem {
  readonly defId: string;
  readonly kind: 'keycard' | 'utility';
  readonly qty: number;
}

export interface LoadoutState {
  readonly backpackTier: BackpackTier;
  readonly activeSlot: WeaponSlot | null;
  readonly slots: Readonly<Record<WeaponSlot, LoadoutWeaponEntry | null>>;
  readonly reserveAmmo: Readonly<Record<string, number>>;
  readonly items: ReadonlyArray<LoadoutItem>;
}

export interface WorldPickup {
  readonly id: string;
  readonly kind: PickupKind;
  readonly defId: string;
  readonly qty: number;
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly yaw: number;
}

export interface DropPose {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly yaw: number;
}

export type DropTarget =
  | { readonly kind: 'weapon'; readonly slot: WeaponSlot }
  | { readonly kind: 'item'; readonly defId: string; readonly qty: number }
  | { readonly kind: 'ammo'; readonly defId: string; readonly qty: number };

export type PickupFailure = 'invalid-qty' | 'bag-full' | 'not-better-tier';

export interface PickupResult {
  readonly ok: boolean;
  readonly state: LoadoutState;
  readonly replaced: WorldPickup | null;
  readonly reason?: PickupFailure;
}

export interface DropResult {
  readonly ok: boolean;
  readonly state: LoadoutState;
  readonly dropped: WorldPickup | null;
  readonly reason?: 'not-found' | 'invalid-qty';
}

export const DEFAULT_SIDEARM_ID = 'weapon/pistol-fitter';
export const DEFAULT_SIDEARM_MAG = 15;
export const DEFAULT_SIDEARM_RESERVE = 30;

const FRIENDLY_DEF_LABELS: Readonly<Record<string, string>> = {
  'weapon/ar-vanguard': 'Vanguard AR',
  'weapon/smg-rumble': 'Rumble SMG',
  'weapon/dmr-longline': 'Longline DMR',
  'weapon/sniper-tallpine': 'Tallpine Bolt',
  'weapon/shotgun-yardboss': 'Yardboss 12',
  'weapon/pistol-fitter': 'Fitter P9',
  'ammo/9mm': '9mm Ammo',
  'ammo/762': '7.62mm Ammo',
  'ammo/12g': '12g Shells',
  'backpack/lv1': 'Backpack Lv1',
  'backpack/lv2': 'Backpack Lv2',
  'backpack/lv3': 'Backpack Lv3',
  'keycard/sector-b': 'Sector B Keycard',
  'utility/fuse-cell': 'Fuse Cell',
  'utility/core-cell': 'Core Cell',
  'utility/med-injector': 'Med Injector'
};

/** Human-readable name for loot/weapon/ammo ids; preserves unknown/non-slug ids verbatim. */
export function formatDefLabel(defId: string): string {
  const mapped = FRIENDLY_DEF_LABELS[defId];
  if (mapped !== undefined) return mapped;
  const raw = defId.split('/').pop() ?? defId;
  return /^[a-z0-9-]+$/i.test(raw) ? raw.replace(/-/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()) : defId;
}

export function createDefaultLoadout(
  sidearmDefId: string | null = DEFAULT_SIDEARM_ID,
  sidearmMag = DEFAULT_SIDEARM_MAG,
  sidearmReserve = DEFAULT_SIDEARM_RESERVE
): LoadoutState {
  const hasSidearm = sidearmDefId !== null && sidearmDefId.length > 0;
  return {
    backpackTier: 0,
    activeSlot: hasSidearm ? 'sidearm' : null,
    slots: {
      primary1: null,
      primary2: null,
      sidearm: hasSidearm ? { defId: sidearmDefId, mag: Math.max(0, Math.floor(sidearmMag)) } : null
    },
    reserveAmmo: hasSidearm && sidearmReserve > 0 ? { 'ammo/9mm': Math.floor(sidearmReserve) } : {},
    items: []
  };
}

export function backpackCapacity(tier: BackpackTier): number {
  return BACKPACK_CAPACITY[tier];
}

export function backpackWeight(state: LoadoutState): number {
  let total = 0;
  for (const qty of Object.values(state.reserveAmmo)) {
    if (qty > 0) total += qty * ITEM_WEIGHT.ammo;
  }
  for (const item of state.items) {
    if (item.qty > 0) total += item.qty * ITEM_WEIGHT[item.kind];
  }
  return Math.round(total * 100) / 100;
}

export function canCarry(
  state: LoadoutState,
  kind: 'ammo' | 'keycard' | 'utility',
  qty: number
): boolean {
  if (!Number.isFinite(qty) || qty <= 0) return false;
  return backpackWeight(state) + qty * ITEM_WEIGHT[kind] <= backpackCapacity(state.backpackTier) + 1e-6;
}

export function isSidearmWeapon(defId: string): boolean {
  return defId.includes('pistol') || defId.includes('sidearm');
}

function chooseWeaponSlot(state: LoadoutState, defId: string): { slot: WeaponSlot; swap: boolean } {
  if (isSidearmWeapon(defId)) {
    return { slot: 'sidearm', swap: state.slots.sidearm !== null };
  }
  if (state.slots.primary1 === null) return { slot: 'primary1', swap: false };
  if (state.slots.primary2 === null) return { slot: 'primary2', swap: false };
  const target: WeaponSlot =
    state.activeSlot === 'primary1' || state.activeSlot === 'primary2' ? state.activeSlot : 'primary1';
  return { slot: target, swap: true };
}

function fittingQty(state: LoadoutState, kind: 'ammo' | 'keycard' | 'utility', qty: number): number {
  const remaining = Math.max(0, backpackCapacity(state.backpackTier) - backpackWeight(state) + 1e-6);
  const unit = ITEM_WEIGHT[kind];
  return Math.min(qty, Math.floor(remaining / unit));
}

export function pickupWorldItem(state: LoadoutState, pickup: WorldPickup): PickupResult {
  const qty = Math.floor(pickup.qty);
  if (!Number.isFinite(pickup.qty) || qty < 0) {
    return { ok: false, state, replaced: null, reason: 'invalid-qty' };
  }

  if (pickup.kind === 'backpack') {
    const nextTier = Math.min(3, Math.max(1, qty)) as BackpackTier;
    if (nextTier <= state.backpackTier) {
      return { ok: false, state, replaced: null, reason: 'not-better-tier' };
    }
    const replaced: WorldPickup | null =
      state.backpackTier > 0
        ? {
            id: `${pickup.id}:old`,
            kind: 'backpack',
            defId: `backpack/lv${state.backpackTier}`,
            qty: state.backpackTier,
            x: pickup.x,
            y: pickup.y,
            z: pickup.z,
            yaw: pickup.yaw
          }
        : null;
    return { ok: true, state: { ...state, backpackTier: nextTier }, replaced };
  }

  if (pickup.kind === 'weapon') {
    const { slot, swap } = chooseWeaponSlot(state, pickup.defId);
    const previous = state.slots[slot];
    const nextSlots = { ...state.slots, [slot]: { defId: pickup.defId, mag: qty } };
    const nextActive = state.activeSlot === null || swap || slot !== 'sidearm' ? slot : state.activeSlot;
    const replaced: WorldPickup | null =
      previous !== null
        ? {
            id: `${pickup.id}:swap`,
            kind: 'weapon',
            defId: previous.defId,
            qty: previous.mag,
            x: pickup.x,
            y: pickup.y,
            z: pickup.z,
            yaw: pickup.yaw
          }
        : null;
    return { ok: true, state: { ...state, slots: nextSlots, activeSlot: nextActive }, replaced };
  }

  if (qty === 0) return { ok: false, state, replaced: null, reason: 'invalid-qty' };

  const fit = fittingQty(state, pickup.kind, qty);
  if (fit <= 0) return { ok: false, state, replaced: null, reason: 'bag-full' };

  const leftover = qty - fit;
  const replaced: WorldPickup | null =
    leftover > 0 ? { ...pickup, qty: leftover } : null;

  if (pickup.kind === 'ammo') {
    const current = state.reserveAmmo[pickup.defId] ?? 0;
    return {
      ok: true,
      state: { ...state, reserveAmmo: { ...state.reserveAmmo, [pickup.defId]: current + fit } },
      replaced
    };
  }

  const idx = state.items.findIndex((i) => i.defId === pickup.defId && i.kind === pickup.kind);
  const items =
    idx >= 0
      ? state.items.map((item, i) => (i === idx ? { ...item, qty: item.qty + fit } : item))
      : [...state.items, { defId: pickup.defId, kind: pickup.kind, qty: fit }];
  return { ok: true, state: { ...state, items }, replaced };
}

function firstOccupiedSlot(slots: LoadoutState['slots']): WeaponSlot | null {
  for (const slot of WEAPON_SLOTS) {
    if (slots[slot] !== null) return slot;
  }
  return null;
}

export function dropItemOrWeapon(
  state: LoadoutState,
  target: DropTarget,
  pose: DropPose,
  pickupId: string
): DropResult {
  if (target.kind === 'weapon') {
    const existing = state.slots[target.slot];
    if (existing === null) return { ok: false, state, dropped: null, reason: 'not-found' };
    const nextSlots = { ...state.slots, [target.slot]: null };
    const nextActive =
      state.activeSlot === target.slot ? firstOccupiedSlot(nextSlots) : state.activeSlot;
    return {
      ok: true,
      state: { ...state, slots: nextSlots, activeSlot: nextActive },
      dropped: {
        id: pickupId,
        kind: 'weapon',
        defId: existing.defId,
        qty: existing.mag,
        x: pose.x,
        y: pose.y,
        z: pose.z,
        yaw: pose.yaw
      }
    };
  }

  const qty = Math.floor(target.qty);
  if (!Number.isFinite(target.qty) || qty <= 0) {
    return { ok: false, state, dropped: null, reason: 'invalid-qty' };
  }

  if (target.kind === 'ammo') {
    const owned = state.reserveAmmo[target.defId] ?? 0;
    if (owned <= 0) return { ok: false, state, dropped: null, reason: 'not-found' };
    const amount = Math.min(owned, qty);
    const nextAmmo = { ...state.reserveAmmo };
    if (owned - amount <= 0) delete nextAmmo[target.defId];
    else nextAmmo[target.defId] = owned - amount;
    return {
      ok: true,
      state: { ...state, reserveAmmo: nextAmmo },
      dropped: {
        id: pickupId,
        kind: 'ammo',
        defId: target.defId,
        qty: amount,
        x: pose.x,
        y: pose.y,
        z: pose.z,
        yaw: pose.yaw
      }
    };
  }

  const idx = state.items.findIndex((i) => i.defId === target.defId);
  if (idx < 0) return { ok: false, state, dropped: null, reason: 'not-found' };
  const entry = state.items[idx]!;
  const amount = Math.min(entry.qty, qty);
  const items =
    entry.qty - amount <= 0
      ? state.items.filter((_, i) => i !== idx)
      : state.items.map((item, i) => (i === idx ? { ...item, qty: item.qty - amount } : item));
  return {
    ok: true,
    state: { ...state, items },
    dropped: {
      id: pickupId,
      kind: entry.kind,
      defId: entry.defId,
      qty: amount,
      x: pose.x,
      y: pose.y,
      z: pose.z,
      yaw: pose.yaw
    }
  };
}

export function switchSlot(state: LoadoutState, slot: WeaponSlot | null): LoadoutState {
  if (slot === null) return state.activeSlot === null ? state : { ...state, activeSlot: null };
  if (state.slots[slot] === null || state.activeSlot === slot) return state;
  return { ...state, activeSlot: slot };
}

export function consumeAmmo(
  state: LoadoutState,
  slot: WeaponSlot,
  rounds: number
): { readonly ok: boolean; readonly state: LoadoutState } {
  const entry = state.slots[slot];
  const count = Math.floor(rounds);
  if (entry === null || !Number.isFinite(rounds) || count <= 0 || entry.mag < count) {
    return { ok: false, state };
  }
  return {
    ok: true,
    state: {
      ...state,
      slots: { ...state.slots, [slot]: { ...entry, mag: entry.mag - count } }
    }
  };
}
