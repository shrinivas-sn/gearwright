/**
 * L4 — drag-free 3-column Tab inventory drawer (Ground | Backpack | Weapon Slots).
 * Zero innerHTML, diff-updated only when snapshot changes, callback-only intents.
 */

import {
  WEAPON_SLOTS,
  backpackCapacity,
  backpackWeight,
  formatDefLabel,
  type LoadoutState,
  type WeaponSlot,
  type WorldPickup
} from '../game-state/loadout.ts';

export interface InventoryDrawerCallbacks {
  readonly onPickup: (pickupId: string) => void;
  readonly onEquipSlot: (slot: WeaponSlot) => void;
  readonly onDropWeapon: (slot: WeaponSlot) => void;
  readonly onDropItem: (defId: string, qty: number) => void;
  readonly onClose: () => void;
  /** Disable when a host composition owns global key routing (prevents double-toggle). */
  readonly bindGlobalKeys?: boolean;
}

export interface InventoryDrawerState {
  readonly open: boolean;
  readonly loadout: LoadoutState;
  readonly nearby: ReadonlyArray<WorldPickup>;
  readonly weaponNameOf?: (defId: string) => string;
}

const SLOT_LABEL: Readonly<Record<WeaponSlot, string>> = {
  primary1: '1 · Primary A',
  primary2: '2 · Primary B',
  sidearm: '3 · Sidearm'
};

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className: string,
  text?: string
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

const defaultLabel = formatDefLabel;

export class InventoryDrawer {
  readonly root: HTMLDivElement;
  private readonly groundList: HTMLDivElement;
  private readonly bagMeta: HTMLDivElement;
  private readonly bagFill: HTMLDivElement;
  private readonly bagList: HTMLDivElement;
  private readonly slotList: HTMLDivElement;
  private readonly onKey: (e: KeyboardEvent) => void;
  private lastSignature = '';
  private isOpen = false;
  private latestNearby: ReadonlyArray<WorldPickup> = [];

  constructor(container: HTMLElement, private readonly callbacks: InventoryDrawerCallbacks) {
    this.root = el('div', 'gw-inv-overlay');
    this.root.hidden = true;
    this.root.setAttribute('role', 'dialog');
    this.root.setAttribute('aria-label', 'Inventory');

    const panel = el('div', 'gw-inv-panel');
    const header = el('div', 'gw-inv-header');
    header.appendChild(el('span', 'gw-inv-title', 'TACTICAL LOADOUT'));
    header.appendChild(el('span', 'gw-inv-hint', '1/2/3 equip · E loot · G drop · Tab/Esc close'));
    const closeBtn = el('button', 'gw-inv-close', '×');
    closeBtn.type = 'button';
    closeBtn.setAttribute('aria-label', 'Close inventory');
    closeBtn.addEventListener('click', () => this.callbacks.onClose());
    header.appendChild(closeBtn);
    panel.appendChild(header);

    const grid = el('div', 'gw-inv-grid');
    const colGround = el('section', 'gw-inv-col');
    colGround.appendChild(el('h3', 'gw-inv-col-title', 'Ground Nearby'));
    this.groundList = el('div', 'gw-inv-list');
    colGround.appendChild(this.groundList);

    const colBag = el('section', 'gw-inv-col');
    colBag.appendChild(el('h3', 'gw-inv-col-title', 'Backpack'));
    this.bagMeta = el('div', 'gw-inv-meta', 'Lv0 · 0 / 80');
    const bar = el('div', 'gw-inv-bar');
    this.bagFill = el('div', 'gw-inv-bar-fill');
    bar.appendChild(this.bagFill);
    this.bagList = el('div', 'gw-inv-list');
    colBag.append(this.bagMeta, bar, this.bagList);

    const colSlots = el('section', 'gw-inv-col');
    colSlots.appendChild(el('h3', 'gw-inv-col-title', 'Weapons'));
    this.slotList = el('div', 'gw-inv-list');
    colSlots.appendChild(this.slotList);

    grid.append(colGround, colBag, colSlots);
    panel.appendChild(grid);
    this.root.appendChild(panel);
    container.appendChild(this.root);

    this.onKey = (e: KeyboardEvent) => {
      if (!this.isOpen) return;
      if (e.key === 'Escape' || e.key === 'Tab' || e.key === 'i' || e.key === 'I') {
        e.preventDefault();
        this.callbacks.onClose();
      } else if (e.key === '1') {
        this.callbacks.onEquipSlot('primary1');
      } else if (e.key === '2') {
        this.callbacks.onEquipSlot('primary2');
      } else if (e.key === '3') {
        this.callbacks.onEquipSlot('sidearm');
      } else if ((e.key === 'e' || e.key === 'E') && this.latestNearby[0] !== undefined) {
        this.callbacks.onPickup(this.latestNearby[0].id);
      } else if (e.key === 'g' || e.key === 'G') {
        const active = this.lastActiveSlot;
        if (active !== null) this.callbacks.onDropWeapon(active);
      }
    };
    if (callbacks.bindGlobalKeys !== false) {
      window.addEventListener('keydown', this.onKey);
    }
  }

  private lastActiveSlot: WeaponSlot | null = null;

  update(state: InventoryDrawerState): void {
    this.isOpen = state.open;
    this.latestNearby = state.nearby;
    this.lastActiveSlot = state.loadout.activeSlot;
    this.root.hidden = !state.open;
    if (!state.open) return;

    const sig = JSON.stringify([state.loadout, state.nearby.map((p) => [p.id, p.defId, p.qty])]);
    if (sig === this.lastSignature) return;
    this.lastSignature = sig;

    const nameOf = state.weaponNameOf ?? defaultLabel;
    this.renderGround(state.nearby, nameOf);
    this.renderBackpack(state.loadout, nameOf);
    this.renderSlots(state.loadout, nameOf);
  }

  dispose(): void {
    window.removeEventListener('keydown', this.onKey);
    this.root.remove();
  }

  private renderGround(nearby: ReadonlyArray<WorldPickup>, nameOf: (id: string) => string): void {
    this.groundList.replaceChildren();
    if (nearby.length === 0) {
      this.groundList.appendChild(el('div', 'gw-inv-empty', 'Nothing in reach'));
      return;
    }
    for (const pickup of nearby) {
      const row = el('div', 'gw-inv-row');
      const label = pickup.kind === 'backpack' ? `Backpack Lv${pickup.qty}` : `${nameOf(pickup.defId)} ×${pickup.qty}`;
      row.appendChild(el('span', 'gw-inv-name', label));
      const btn = el('button', 'gw-inv-btn', 'Pick');
      btn.type = 'button';
      btn.addEventListener('click', () => this.callbacks.onPickup(pickup.id));
      row.appendChild(btn);
      this.groundList.appendChild(row);
    }
  }

  private renderBackpack(loadout: LoadoutState, nameOf: (id: string) => string): void {
    const used = backpackWeight(loadout);
    const cap = backpackCapacity(loadout.backpackTier);
    const pct = cap > 0 ? Math.min(100, Math.round((used / cap) * 100)) : 0;
    this.bagMeta.textContent = `Lv${loadout.backpackTier} · ${used} / ${cap} kg`;
    this.bagFill.style.width = `${pct}%`;

    this.bagList.replaceChildren();
    const ammoEntries = Object.entries(loadout.reserveAmmo).filter(([, qty]) => qty > 0);
    if (loadout.items.length === 0 && ammoEntries.length === 0) {
      this.bagList.appendChild(el('div', 'gw-inv-empty', 'Pack empty'));
      return;
    }
    for (const item of loadout.items) {
      const row = el('div', 'gw-inv-row');
      row.appendChild(el('span', 'gw-inv-name', `${nameOf(item.defId)} ×${item.qty}`));
      const btn = el('button', 'gw-inv-btn gw-inv-btn--drop', 'Drop');
      btn.type = 'button';
      btn.addEventListener('click', () => this.callbacks.onDropItem(item.defId, 1));
      row.appendChild(btn);
      this.bagList.appendChild(row);
    }
    for (const [defId, qty] of ammoEntries) {
      const row = el('div', 'gw-inv-row');
      row.appendChild(el('span', 'gw-inv-name', `${nameOf(defId)} ×${qty}`));
      this.bagList.appendChild(row);
    }
  }

  private renderSlots(loadout: LoadoutState, nameOf: (id: string) => string): void {
    this.slotList.replaceChildren();
    for (const slot of WEAPON_SLOTS) {
      const entry = loadout.slots[slot];
      const active = loadout.activeSlot === slot;
      const card = el('div', `gw-inv-slot${active ? ' gw-inv-slot--active' : ''}`);
      card.appendChild(el('div', 'gw-inv-slot-tag', SLOT_LABEL[slot]));
      card.appendChild(el('div', 'gw-inv-name', entry ? `${nameOf(entry.defId)} (${entry.mag})` : 'Empty'));
      if (entry !== null) {
        const actions = el('div', 'gw-inv-actions');
        const equip = el('button', 'gw-inv-btn', active ? 'Equipped' : 'Equip');
        equip.type = 'button';
        equip.disabled = active;
        equip.addEventListener('click', () => this.callbacks.onEquipSlot(slot));
        const drop = el('button', 'gw-inv-btn gw-inv-btn--drop', 'Drop');
        drop.type = 'button';
        drop.addEventListener('click', () => this.callbacks.onDropWeapon(slot));
        actions.append(equip, drop);
        card.appendChild(actions);
      }
      this.slotList.appendChild(card);
    }
  }
}
