import { describe, expect, it, vi } from 'vitest';

import { bindPreloadRecovery } from '../../src/adapters/preload-recovery.ts';

function memoryStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => { map.set(k, v); }
  };
}

describe('bindPreloadRecovery', () => {
  it('reloads once on vite:preloadError and skips subsequent errors', () => {
    const storage = memoryStorage();
    const reload = vi.fn();
    const unbind = bindPreloadRecovery(window, storage, reload);

    const first = new Event('vite:preloadError', { cancelable: true });
    window.dispatchEvent(first);
    expect(first.defaultPrevented).toBe(true);
    expect(reload).toHaveBeenCalledTimes(1);

    const second = new Event('vite:preloadError', { cancelable: true });
    window.dispatchEvent(second);
    expect(reload).toHaveBeenCalledTimes(1);

    unbind();
  });

  it('does not reload if storage throws', () => {
    const throwingStorage = {
      getItem: () => { throw new Error('blocked'); },
      setItem: () => { throw new Error('blocked'); }
    };
    const reload = vi.fn();
    const unbind = bindPreloadRecovery(window, throwingStorage, reload);

    window.dispatchEvent(new Event('vite:preloadError', { cancelable: true }));
    expect(reload).toHaveBeenCalledTimes(0);

    unbind();
  });
});
