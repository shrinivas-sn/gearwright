/**
 * L4 — reload once after a redeploy removes a hashed lazy chunk (vite:preloadError).
 */

const RELOAD_FLAG = 'gearwright:reloaded';

export interface SimpleSessionStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export function bindPreloadRecovery(
  win: Pick<Window, 'addEventListener' | 'removeEventListener'>,
  storage: SimpleSessionStorage,
  reload: () => void
): () => void {
  const handler = (event: Event): void => {
    try {
      if (storage.getItem(RELOAD_FLAG) !== null) return;
      storage.setItem(RELOAD_FLAG, '1');
      event.preventDefault();
      reload();
    } catch {
      /* sessionStorage blocked: do not reload in a potential loop */
    }
  };
  win.addEventListener('vite:preloadError', handler);
  return () => win.removeEventListener('vite:preloadError', handler);
}
