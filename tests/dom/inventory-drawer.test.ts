import { describe, expect, it, vi } from 'vitest';
import { createDefaultLoadout, type WorldPickup } from '../../src/game-state/loadout.ts';
import { InventoryDrawer } from '../../src/presentation/inventory-drawer.ts';

const PICKUPS: ReadonlyArray<WorldPickup> = [
  { id: 'pk-1', kind: 'weapon', defId: 'weapon/ar-vanguard', qty: 30, x: 0, y: 0, z: 0, yaw: 0 },
  { id: 'pk-2', kind: 'backpack', defId: 'backpack/lv2', qty: 2, x: 1, y: 0, z: 0, yaw: 0 }
];

describe('InventoryDrawer — drag-free 3-column DOM overlay', () => {
  it('opens/closes, renders 3 columns, fires pickup/equip/drop callbacks, and blocks HTML injection', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const onPickup = vi.fn();
    const onEquipSlot = vi.fn();
    const onDropWeapon = vi.fn();
    const onDropItem = vi.fn();
    const onClose = vi.fn();

    const drawer = new InventoryDrawer(host, { onPickup, onEquipSlot, onDropWeapon, onDropItem, onClose });
    expect(drawer.root.hidden).toBe(true);

    const loadout = {
      ...createDefaultLoadout(),
      items: [{ defId: '<img src=x onerror=alert(1)>', kind: 'keycard' as const, qty: 1 }]
    };
    drawer.update({ open: true, loadout, nearby: PICKUPS });
    expect(drawer.root.hidden).toBe(false);
    expect(drawer.root.querySelectorAll('.gw-inv-col')).toHaveLength(3);
    expect(drawer.root.querySelector('img')).toBeNull();
    expect(drawer.root.textContent).toContain('<img src=x onerror=alert(1)>');
    expect(drawer.root.textContent).toContain('Lv0 · 13 / 80 kg');

    // Click Pick on first nearby item
    const pickBtn = drawer.root.querySelector('.gw-inv-col .gw-inv-btn') as HTMLButtonElement;
    pickBtn.click();
    expect(onPickup).toHaveBeenCalledWith('pk-1');

    // Click Drop on sidearm weapon slot
    const dropBtns = drawer.root.querySelectorAll('.gw-inv-btn--drop');
    (dropBtns[0] as HTMLButtonElement).click();
    expect(onDropItem).toHaveBeenCalledWith('<img src=x onerror=alert(1)>', 1);
    (dropBtns[1] as HTMLButtonElement).click();
    expect(onDropWeapon).toHaveBeenCalledWith('sidearm');

    // Keyboard shortcuts: Esc closes, 3 equips sidearm, G drops active slot
    window.dispatchEvent(new KeyboardEvent('keydown', { key: '3' }));
    expect(onEquipSlot).toHaveBeenCalledWith('sidearm');
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'g' }));
    expect(onDropWeapon).toHaveBeenCalledTimes(2);
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    expect(onClose).toHaveBeenCalledTimes(1);

    drawer.update({ open: false, loadout, nearby: [] });
    expect(drawer.root.hidden).toBe(true);
    drawer.dispose();
    host.remove();
  });
});
