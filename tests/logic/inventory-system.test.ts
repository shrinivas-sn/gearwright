import { describe, expect, it } from 'vitest';

import { InventorySystem, type InventorySnapshot } from '../../src/game-state/inventory-system.ts';

describe('InventorySystem — boundary & restore hardening', () => {
  it('rejects negative, fractional, non-finite, and non-integer material counts on restore', () => {
    const inventory = new InventorySystem();
    inventory.addMaterial('scrap', 5);

    const corrupt = {
      parts: ['gear-a', 123, null, 'valve-b'],
      blueprints: ['blueprint/scanner', undefined, 42],
      materials: {
        scrap: -3,
        brass: 1.5,
        sealant: Number.NaN,
        alloy: Number.POSITIVE_INFINITY,
        unknown: 99
      }
    } as unknown as InventorySnapshot;

    inventory.restore(corrupt);

    expect(inventory.materialCounts).toEqual({
      scrap: 0,
      brass: 0,
      sealant: 0,
      alloy: 0
    });
    expect(inventory.partIds).toEqual(['gear-a', 'valve-b']);
    expect(inventory.blueprintIds).toEqual(['blueprint/scanner']);
  });

  it('keeps valid non-negative integer material counts on restore', () => {
    const inventory = new InventorySystem();
    inventory.restore({
      parts: ['gear-a'],
      blueprints: ['blueprint/scanner'],
      materials: { scrap: 0, brass: 4, sealant: 2, alloy: 1 }
    });

    expect(inventory.materialCounts).toEqual({
      scrap: 0,
      brass: 4,
      sealant: 2,
      alloy: 1
    });
  });

  it('rejects non-safe-integer overflow in addMaterial without corrupting state', () => {
    const inventory = new InventorySystem();
    expect(inventory.addMaterial('scrap', Number.MAX_SAFE_INTEGER)).toBe('Ok');
    expect(inventory.addMaterial('scrap', 1)).toBe('InvalidAmount');
    expect(inventory.materialCount('scrap')).toBe(Number.MAX_SAFE_INTEGER);
    expect(inventory.spendMaterial('scrap', 1)).toBe('Ok');
    expect(inventory.materialCount('scrap')).toBe(Number.MAX_SAFE_INTEGER - 1);
  });
});
