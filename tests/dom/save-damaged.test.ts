import { beforeEach, describe, expect, it } from 'vitest';

import { LocalStorageAdapter } from '../../src/adapters/storage-local.ts';

/**
 * PLAN-foundation Task 1.3: an unreadable save must be copied to
 * `<prefix>:damaged:<slot>` before returning null, and valid saves leave no
 * damaged copy behind.
 */

beforeEach(() => {
  localStorage.clear();
});

describe('LocalStorageAdapter — damaged save preservation', () => {
  it('copies unreadable JSON to the damaged key before returning null', () => {
    localStorage.setItem('gearwright:autosave', '{broken');
    const adapter = new LocalStorageAdapter();

    expect(adapter.read('autosave')).toBeNull();
    expect(localStorage.getItem('gearwright:damaged:autosave')).toBe('{broken');
    expect(adapter.hasDamaged()).toBe(true);
  });

  it('leaves no damaged key for a valid envelope', () => {
    const adapter = new LocalStorageAdapter();
    expect(adapter.writePending('autosave', '{"version":2}', 1000).ok).toBe(true);
    expect(adapter.promote('autosave').ok).toBe(true);

    expect(adapter.read('autosave')).toEqual({ payload: '{"version":2}', savedAt: 1000 });
    expect(localStorage.getItem('gearwright:damaged:autosave')).toBeNull();
    expect(adapter.hasDamaged()).toBe(false);
  });

  it('preserve() copies the raw string for a slot that failed codec decode', () => {
    const adapter = new LocalStorageAdapter();
    expect(adapter.writePending('checkpoint', '{"bad":true}', 1000).ok).toBe(true);
    expect(adapter.promote('checkpoint').ok).toBe(true);
    const raw = localStorage.getItem('gearwright:checkpoint');

    adapter.preserve('checkpoint');

    expect(localStorage.getItem('gearwright:damaged:checkpoint')).toBe(raw);
    expect(adapter.hasDamaged()).toBe(true);
  });
});
