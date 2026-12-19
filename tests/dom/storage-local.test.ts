import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { LocalStorageAdapter } from '../../src/adapters/storage-local.ts';

/**
 * STORAGE ADAPTER (ARCH 31.3, TEST 11 "interrupted write", EC-SAVE-12).
 * jsdom gives us a real localStorage, so the two-phase pending-promote
 * protocol is exercised against the actual envelope bytes — plus stubbed
 * throwing backends for quota/unavailable paths, which real browsers make
 * impossible to reproduce deterministically.
 */

const PREFIX = 'gearwright-test';

beforeEach(() => {
  localStorage.clear();
});

afterEach(() => {
  // Restore any stubbed backend (isolation for the rest of the suite).
  vi.unstubAllGlobals();
});

describe('LocalStorageAdapter — the two-phase write protocol', () => {
  it('a promoted write reads back byte-identical', () => {
    const adapter = new LocalStorageAdapter(PREFIX);
    const payload = '{"version":1,"meta":{"savedAt":1}}';

    expect(adapter.writePending('autosave', payload, 1000).ok).toBe(true);
    // Pending: nothing is loadable yet (no current save in a fresh slot).
    expect(adapter.read('autosave')).toBeNull();

    expect(adapter.promote('autosave').ok).toBe(true);
    expect(adapter.read('autosave')).toEqual({ payload, savedAt: 1000 });
    // The envelope really is in localStorage under the prefixed key, with the
    // payload nested (JSON-escaped) inside it.
    const envelope = JSON.parse(localStorage.getItem(`${PREFIX}:autosave`) ?? '{}') as {
      current?: { payload?: string };
    };
    expect(envelope.current?.payload).toBe(payload);
  });

  it('an interrupted write (never promoted) leaves the previous good save intact', () => {
    const adapter = new LocalStorageAdapter(PREFIX);
    adapter.writePending('checkpoint', '{"older":true}', 500);
    adapter.promote('checkpoint');

    // A later write staged as pending, then the process died: the staged copy
    // is ignored and the slot's current save (savedAt 500) still loads.
    adapter.writePending('checkpoint', '{"newer":true}', 900);
    expect(adapter.read('checkpoint')).toEqual({ payload: '{"older":true}', savedAt: 500 });
  });

  it('verifyPending byte-compares the staged copy', () => {
    const adapter = new LocalStorageAdapter(PREFIX);
    adapter.writePending('autosave', '{"a":1}', 10);
    expect(adapter.verifyPending('autosave', '{"a":1}')).toBe(true);
    expect(adapter.verifyPending('autosave', '{"a":2}')).toBe(false);
    expect(adapter.verifyPending('checkpoint', '{"a":1}')).toBe(false);
  });

  it('promote without a pending write fails typed, never throws', () => {
    const adapter = new LocalStorageAdapter(PREFIX);
    const result = adapter.promote('autosave');
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.failure.code).toBe('WriteFailed');
  });

  it('clear removes the slot entirely', () => {
    const adapter = new LocalStorageAdapter(PREFIX);
    adapter.writePending('autosave', '{}', 1);
    adapter.promote('autosave');
    expect(adapter.clear('autosave').ok).toBe(true);
    expect(adapter.read('autosave')).toBeNull();
  });

  it('a foreign key under the same storage is never touched', () => {
    const adapter = new LocalStorageAdapter(PREFIX);
    localStorage.setItem('something-else', 'keep me');
    adapter.clear('autosave');
    expect(localStorage.getItem('something-else')).toBe('keep me');
  });

  it('a corrupted pending entry does not discard a valid current save (EC-SAVE-01/04)', () => {
    const adapter = new LocalStorageAdapter(PREFIX);
    const current = { payload: '{"good":true}', savedAt: 500 };
    const corruptPendings: unknown[] = [
      'not-an-object',
      null,
      {},
      { payload: '{"bad":true}', savedAt: 'nope' },
      { payload: 123, savedAt: 900 },
      { payload: '{"bad":true}', savedAt: null },
      ['not-an-entry']
    ];

    for (const pending of corruptPendings) {
      localStorage.setItem(`${PREFIX}:autosave`, JSON.stringify({ current, pending }));
      expect(adapter.read('autosave')).toEqual(current);
      expect(adapter.verifyPending('autosave', '{"bad":true}')).toBe(false);
      const promoted = adapter.promote('autosave');
      expect(promoted.ok).toBe(false);
      if (!promoted.ok) expect(promoted.failure.code).toBe('WriteFailed');
      // Writing a new pending copy preserves the surviving current save.
      expect(adapter.writePending('autosave', '{"next":true}', 950).ok).toBe(true);
      expect(adapter.read('autosave')).toEqual(current);
      expect(adapter.verifyPending('autosave', '{"next":true}')).toBe(true);
    }
  });

  it('a corrupted current entry does not block promoting a valid pending save', () => {
    const adapter = new LocalStorageAdapter(PREFIX);
    const pending = { payload: '{"recovered":true}', savedAt: 700 };
    localStorage.setItem(`${PREFIX}:checkpoint`, JSON.stringify({ current: null, pending }));

    expect(adapter.read('checkpoint')).toBeNull();
    expect(adapter.verifyPending('checkpoint', pending.payload)).toBe(true);
    expect(adapter.promote('checkpoint').ok).toBe(true);
    expect(adapter.read('checkpoint')).toEqual(pending);
  });

  it('malformed envelopes return null and fail promote cleanly', () => {
    const adapter = new LocalStorageAdapter(PREFIX);
    const badRaw = ['[]', '"primitive"', '{}', '{"current":null,"pending":123}', '{not-json'];
    for (const raw of badRaw) {
      localStorage.setItem(`${PREFIX}:autosave`, raw);
      expect(adapter.read('autosave')).toBeNull();
      const promoted = adapter.promote('autosave');
      expect(promoted.ok).toBe(false);
      if (!promoted.ok) expect(promoted.failure.code).toBe('WriteFailed');
    }
  });
});

describe('LocalStorageAdapter — hostile backends (EC-SAVE-12)', () => {
  it('quota errors map to the typed QuotaExceeded code', () => {
    vi.stubGlobal(
      'localStorage',
      {
        getItem: () => null,
        setItem: () => {
          const error = new Error('quota reached');
          error.name = 'QuotaExceededError';
          throw error;
        },
        removeItem: () => undefined
      }
    );
    const adapter = new LocalStorageAdapter(PREFIX);
    expect(adapter.isAvailable()).toBe(true);
    const result = adapter.writePending('autosave', '{}', 1);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.failure.code).toBe('QuotaExceeded');
  });

  it('a throwing probe (security exception) degrades to Unavailable, not a crash', () => {
    vi.stubGlobal('localStorage', {
      getItem: () => {
        throw new Error('Access denied');
      }
    });
    const adapter = new LocalStorageAdapter(PREFIX);
    expect(adapter.isAvailable()).toBe(false);
    expect(adapter.read('autosave')).toBeNull();
    expect(adapter.writePending('autosave', '{}', 1).ok).toBe(false);
  });

  it('a missing backend entirely reads as null and writes fail typed', () => {
    vi.stubGlobal('localStorage', undefined);
    const adapter = new LocalStorageAdapter(PREFIX);
    expect(adapter.isAvailable()).toBe(false);
    expect(adapter.read('autosave')).toBeNull();
    expect(adapter.writePending('autosave', '{}', 1).ok).toBe(false);
    expect(adapter.promote('autosave').ok).toBe(false);
  });

  it('the real storage is back afterwards (isolation for the rest of the suite)', () => {
    expect(() => localStorage.setItem('probe', '1')).not.toThrow();
    localStorage.removeItem('probe');
  });
});
