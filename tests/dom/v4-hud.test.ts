import { describe, expect, it, vi } from 'vitest';

import { V4Hud, type V4HudSnapshot } from '../../src/presentation/v4-hud.ts';

function baseSnap(over: Partial<V4HudSnapshot> = {}): V4HudSnapshot {
  return {
    roomId: 'room-1',
    roomTitle: 'Airlock Entry',
    roomBrief: 'Restore wall breaker to unlock bay door.',
    archetype: 'breaker_power',
    roomComplete: false,
    stance: 'stand',
    inThreatRoom: false,
    detection01: 0,
    integrity: 100,
    nearbyPrompt: '',
    ceilingBlocked: false,
    ...over
  };
}

describe('V4Hud', () => {
  it('shows 3-second room briefing on room change and auto-hides after step(3.0)', () => {
    const host = document.createElement('div');
    const hud = new V4Hud(host);
    hud.update(baseSnap());

    const brief = hud.root.querySelector<HTMLElement>('.gw-v4-brief')!;
    expect(brief.hidden).toBe(false);
    expect(brief.textContent).toContain('Airlock Entry');
    expect(brief.textContent).toContain('POWER');

    hud.step(1.5);
    expect(brief.hidden).toBe(false);
    hud.step(1.6);
    expect(brief.hidden).toBe(true);

    // Changing room re-triggers the briefing banner.
    hud.update(baseSnap({ roomId: 'room-2', roomTitle: 'Camera Hall', archetype: 'stealth_sweep' }));
    expect(brief.hidden).toBe(false);
    expect(brief.textContent).toContain('Camera Hall');
    expect(brief.textContent).toContain('STEALTH');

    hud.dispose();
  });

  it('diff-throttles DOM writes on unchanged snapshots and prevents HTML injection', () => {
    const host = document.createElement('div');
    const hud = new V4Hud(host);
    const hostile = '<img src=x onerror=alert(1)>';
    hud.update(baseSnap({ nearbyPrompt: hostile }));

    const prompt = hud.root.querySelector<HTMLElement>('.gw-v4-prompt')!;
    expect(prompt.hidden).toBe(false);
    expect(prompt.textContent).toBe(hostile);
    expect(prompt.querySelector('img')).toBeNull();

    const setSpy = vi.spyOn(prompt, 'textContent', 'set');
    hud.update(baseSnap({ nearbyPrompt: hostile }));
    expect(setSpy).not.toHaveBeenCalled();

    hud.dispose();
  });

  it('toggles stealth pill, integrity bar, ceiling chip, objective done state, and disposes cleanly', () => {
    const host = document.createElement('div');
    const hud = new V4Hud(host);
    hud.update(baseSnap());

    const stealth = hud.root.querySelector<HTMLElement>('.gw-v4-stealth')!;
    const integrity = hud.root.querySelector<HTMLElement>('.gw-v4-integrity')!;
    const ceiling = hud.root.querySelector<HTMLElement>('.gw-v4-ceiling')!;
    const obj = hud.root.querySelector<HTMLElement>('.gw-v4-obj')!;
    expect(stealth.hidden).toBe(true);
    expect(integrity.hidden).toBe(true);
    expect(ceiling.hidden).toBe(true);
    expect(obj.dataset.done).toBe('0');

    hud.update(
      baseSnap({
        roomComplete: true,
        stance: 'prone',
        inThreatRoom: true,
        detection01: 0.78,
        integrity: 30,
        ceilingBlocked: true
      })
    );
    expect(obj.dataset.done).toBe('1');
    expect(stealth.hidden).toBe(false);
    expect(stealth.dataset.alert).toBe('high');
    expect(stealth.textContent).toContain('PRONE · 78%');
    expect(integrity.hidden).toBe(false);
    expect(integrity.dataset.low).toBe('1');
    expect(integrity.textContent).toContain('30');
    expect(ceiling.hidden).toBe(false);

    hud.update(baseSnap({ nearbyPrompt: '[E] Pick weapon/ar-vanguard' }));
    expect(hud.root.querySelector('.gw-v4-prompt')!.textContent).toBe('[E] Pick Vanguard AR');
    hud.update(baseSnap({ nearbyPrompt: '[E] Pick ammo/762' }));
    expect(hud.root.querySelector('.gw-v4-prompt')!.textContent).toBe('[E] Pick 7.62mm Ammo');
    hud.update(baseSnap({ nearbyPrompt: '[E] Pick keycard/sector-b' }));
    expect(hud.root.querySelector('.gw-v4-prompt')!.textContent).toBe('[E] Pick Sector B Keycard');

    hud.dispose();
    expect(host.children).toHaveLength(0);
  });
});
