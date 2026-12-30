import { describe, expect, it, vi } from 'vitest';
import { buildSettingsPanel } from '../../src/presentation/settings-panel.ts';

const BASE = {
  sensitivity: 1,
  invertY: false,
  volume: 0.8,
  fov: 60,
  reduceMotion: false,
  uiScale: 1 as const,
  graphicsQuality: 'auto' as const,
  effectsVolume: 1,
  ambienceVolume: 1,
  crouchToggle: false,
  runToggle: false,
  latchByHand: false
};

describe('buildSettingsPanel — PLAN T6.4', () => {
  it('renders initial values and fires onChange on sensitivity input', () => {
    const onChange = vi.fn();
    const panel = buildSettingsPanel(document, BASE, onChange);

    const inputs = panel.querySelectorAll('input');
    expect(inputs.length).toBe(10);

    const sensInput = inputs[0] as HTMLInputElement;
    expect(sensInput.type).toBe('range');
    expect(sensInput.value).toBe('1');

    sensInput.value = '1.75';
    sensInput.dispatchEvent(new Event('input', { bubbles: true }));

    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith({
      ...BASE,
      sensitivity: 1.75
    });
  });

  it('fires onChange on invert vertical look toggle', () => {
    const onChange = vi.fn();
    const panel = buildSettingsPanel(
      document,
      { ...BASE, sensitivity: 1.5, invertY: false, volume: 0.5 },
      onChange
    );

    const invertInput = panel.querySelectorAll('input')[1] as HTMLInputElement;
    expect(invertInput.type).toBe('checkbox');
    expect(invertInput.checked).toBe(false);

    invertInput.checked = true;
    invertInput.dispatchEvent(new Event('change', { bubbles: true }));

    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith({
      ...BASE,
      sensitivity: 1.5,
      invertY: true,
      volume: 0.5
    });
  });

  it('fires onChange on volume input', () => {
    const onChange = vi.fn();
    const panel = buildSettingsPanel(
      document,
      { ...BASE, sensitivity: 1, invertY: true, volume: 0.8 },
      onChange
    );

    const volInput = panel.querySelectorAll('input')[2] as HTMLInputElement;
    expect(volInput.type).toBe('range');
    expect(volInput.value).toBe('0.8');

    volInput.value = '0.2';
    volInput.dispatchEvent(new Event('input', { bubbles: true }));

    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith({
      ...BASE,
      sensitivity: 1,
      invertY: true,
      volume: 0.2
    });
  });

  it('emits fov, effectsVolume, ambienceVolume, reduceMotion, and uiScale changes', () => {
    const onChange = vi.fn();
    const panel = buildSettingsPanel(document, BASE, onChange);

    const inputs = panel.querySelectorAll('input');
    const fovInput = inputs[3] as HTMLInputElement;
    const sfxInput = inputs[4] as HTMLInputElement;
    const ambInput = inputs[5] as HTMLInputElement;
    const motionInput = inputs[6] as HTMLInputElement;
    const scaleSelect = panel.querySelector('select') as HTMLSelectElement;

    fovInput.value = '75';
    fovInput.dispatchEvent(new Event('input', { bubbles: true }));
    expect(onChange).toHaveBeenLastCalledWith({ ...BASE, fov: 75 });

    sfxInput.value = '0.4';
    sfxInput.dispatchEvent(new Event('input', { bubbles: true }));
    expect(onChange).toHaveBeenLastCalledWith({ ...BASE, fov: 75, effectsVolume: 0.4 });

    ambInput.value = '0.3';
    ambInput.dispatchEvent(new Event('input', { bubbles: true }));
    expect(onChange).toHaveBeenLastCalledWith({ ...BASE, fov: 75, effectsVolume: 0.4, ambienceVolume: 0.3 });

    motionInput.checked = true;
    motionInput.dispatchEvent(new Event('change', { bubbles: true }));
    expect(onChange).toHaveBeenLastCalledWith({ ...BASE, fov: 75, effectsVolume: 0.4, ambienceVolume: 0.3, reduceMotion: true });

    scaleSelect.value = '1.5';
    scaleSelect.dispatchEvent(new Event('change', { bubbles: true }));
    expect(onChange).toHaveBeenLastCalledWith({ ...BASE, fov: 75, effectsVolume: 0.4, ambienceVolume: 0.3, reduceMotion: true, uiScale: 1.5 });
  });

  it('defaults graphicsQuality to auto for legacy settings and emits low/high selections', () => {
    const onChange = vi.fn();
    const { graphicsQuality: _omitted, ...legacy } = BASE;
    void _omitted;
    const panel = buildSettingsPanel(document, legacy, onChange);

    const selects = panel.querySelectorAll('select');
    expect(selects.length).toBe(2);
    const qualitySelect = selects[1] as HTMLSelectElement;
    expect(qualitySelect.value).toBe('auto');

    qualitySelect.value = 'low';
    qualitySelect.dispatchEvent(new Event('change', { bubbles: true }));
    expect(onChange).toHaveBeenLastCalledWith({ ...BASE, graphicsQuality: 'low' });

    qualitySelect.value = 'high';
    qualitySelect.dispatchEvent(new Event('change', { bubbles: true }));
    expect(onChange).toHaveBeenLastCalledWith({ ...BASE, graphicsQuality: 'high' });

    // Invalid initial value falls back safely to 'auto'.
    const fallbackPanel = buildSettingsPanel(
      document,
      { ...BASE, graphicsQuality: 'ultra' as unknown as 'auto' },
      vi.fn()
    );
    expect((fallbackPanel.querySelectorAll('select')[1] as HTMLSelectElement).value).toBe('auto');
  });

  it('sanitises non-finite and out-of-range initial values and clamps/ignores invalid input events', () => {
    const onChange = vi.fn();
    const panel = buildSettingsPanel(
      document,
      { ...BASE, sensitivity: Number.NaN, invertY: false, volume: 2.5 },
      onChange
    );

    const sensInput = panel.querySelectorAll('input')[0] as HTMLInputElement;
    const invertInput = panel.querySelectorAll('input')[1] as HTMLInputElement;
    const volInput = panel.querySelectorAll('input')[2] as HTMLInputElement;

    expect(sensInput.value).toBe('1');
    expect(volInput.value).toBe('1');

    invertInput.checked = true;
    invertInput.dispatchEvent(new Event('change', { bubbles: true }));
    expect(onChange).toHaveBeenLastCalledWith({
      ...BASE,
      sensitivity: 1,
      invertY: true,
      volume: 1
    });

    Object.defineProperty(sensInput, 'value', { configurable: true, value: '' });
    sensInput.dispatchEvent(new Event('input', { bubbles: true }));
    expect(onChange).toHaveBeenCalledTimes(1);

    Object.defineProperty(sensInput, 'value', { configurable: true, value: '99' });
    sensInput.dispatchEvent(new Event('input', { bubbles: true }));
    expect(onChange).toHaveBeenLastCalledWith({
      ...BASE,
      sensitivity: 3,
      invertY: true,
      volume: 1
    });

    Object.defineProperty(volInput, 'value', { configurable: true, value: '-0.5' });
    volInput.dispatchEvent(new Event('input', { bubbles: true }));
    expect(onChange).toHaveBeenLastCalledWith({
      ...BASE,
      sensitivity: 3,
      invertY: true,
      volume: 0
    });
  });
});
