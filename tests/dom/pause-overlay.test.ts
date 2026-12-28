import { describe, expect, it, vi } from 'vitest';

import { PauseOverlay } from '../../src/presentation/pause-overlay.ts';

describe('PauseOverlay (PLAN T1.2)', () => {
  it('starts hidden, shows the cause, hides again', () => {
    const root = document.createElement('div');
    const overlay = new PauseOverlay(root);
    expect(overlay.visible).toBe(false);
    overlay.show('focus-loss');
    expect(overlay.visible).toBe(true);
    expect(root.querySelector('.gw-pause-detail')?.textContent).toBe('Paused because the window lost focus.');
    overlay.hide();
    expect(overlay.visible).toBe(false);
  });

  it('resumes on a click anywhere, but not on panel controls', () => {
    const root = document.createElement('div');
    const overlay = new PauseOverlay(root);
    const onResume = vi.fn();
    overlay.onResume(onResume);
    overlay.show('user');
    (root.querySelector('.gw-pause-resume') as HTMLButtonElement).click();
    expect(onResume).toHaveBeenCalledTimes(1);
    const slider = document.createElement('input');
    overlay.mountExtra(slider);
    slider.click();
    expect(onResume).toHaveBeenCalledTimes(1);
    (root.querySelector('.gw-pause') as HTMLElement).click();
    expect(onResume).toHaveBeenCalledTimes(2);

    const noResumeBtn = document.createElement('button');
    noResumeBtn.className = 'gw-pause-resume gw-pause-noresume';
    overlay.mountExtra(noResumeBtn);
    noResumeBtn.click();
    expect(onResume).toHaveBeenCalledTimes(2);
  });

  it('ignores clicks while hidden or after dispose, tolerates non-Element targets, and removes listeners cleanly', () => {
    const root = document.createElement('div');
    const overlay = new PauseOverlay(root);
    const onResume = vi.fn();
    overlay.onResume(onResume);

    const el = root.querySelector('.gw-pause') as HTMLElement;
    const removeSpy = vi.spyOn(el, 'removeEventListener');

    // Hidden clicks must not trigger resume.
    el.click();
    expect(onResume).not.toHaveBeenCalled();

    // Non-Element targets without closest() must not throw when visible.
    overlay.show('user');
    const textNode = document.createTextNode('label');
    el.appendChild(textNode);
    expect(() => textNode.dispatchEvent(new MouseEvent('click', { bubbles: true }))).not.toThrow();
    expect(onResume).toHaveBeenCalledTimes(1);

    // Double dispose is idempotent, removes the click listener once, and blocks post-dispose clicks/show.
    overlay.dispose();
    overlay.dispose();
    expect(overlay.visible).toBe(false);
    expect(removeSpy).toHaveBeenCalledTimes(1);

    el.click();
    expect(onResume).toHaveBeenCalledTimes(1);

    overlay.show('pointer');
    expect(overlay.visible).toBe(false);
  });

  it('shows the given version text at the foot of the pause panel', () => {
    const root = document.createElement('div');
    const overlay = new PauseOverlay(root, '1.0.0');
    const footer = root.querySelector('.gw-pause-version');
    expect(footer?.textContent).toBe('Version 1.0.0');
    overlay.dispose();
  });
});
