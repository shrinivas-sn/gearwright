import { describe, expect, it, vi } from 'vitest';

import { ActBanner } from '../../src/presentation/banner.ts';

describe('ActBanner', () => {
  it('queues messages sequentially and hides after duration', () => {
    vi.useFakeTimers();
    const root = document.createElement('div');
    const banner = new ActBanner(root);
    banner.push({ eyebrow: 'SHIFT STARTED', headline: 'Wake the Regulator', detail: '0 / 16 machines', durationMs: 1000 });
    banner.push({ eyebrow: 'UNLOCKED', headline: 'Thermal Line', detail: 'North door open', durationMs: 1000 });

    expect(banner.visible).toBe(true);
    expect(root.querySelector('.gw-banner-headline')?.textContent).toBe('Wake the Regulator');

    vi.advanceTimersByTime(1050);
    expect(banner.visible).toBe(true);
    expect(root.querySelector('.gw-banner-headline')?.textContent).toBe('Thermal Line');

    vi.advanceTimersByTime(1050);
    expect(banner.visible).toBe(false);
    banner.dispose();
    vi.useRealTimers();
  });
});
