import { describe, expect, it, vi } from 'vitest';
import { buildSettingsPanel } from '../../src/presentation/settings-panel.ts';

describe('buildSettingsPanel — PLAN T6.4', () => {
  it('renders initial values and fires onChange on sensitivity input', () => {
    const onChange = vi.fn();
    const panel = buildSettingsPanel(
      document,
      { sensitivity: 1, invertY: false, volume: 0.8 },
      onChange
    );

    const inputs = panel.querySelectorAll('input');
    expect(inputs.length).toBe(3);

    const sensInput = inputs[0] as HTMLInputElement;
    expect(sensInput.type).toBe('range');
    expect(sensInput.value).toBe('1');

    sensInput.value = '1.75';
    sensInput.dispatchEvent(new Event('input', { bubbles: true }));

    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith({
      sensitivity: 1.75,
      invertY: false,
      volume: 0.8
    });
  });

  it('fires onChange on invert vertical look toggle', () => {
    const onChange = vi.fn();
    const panel = buildSettingsPanel(
      document,
      { sensitivity: 1.5, invertY: false, volume: 0.5 },
      onChange
    );

    const invertInput = panel.querySelectorAll('input')[1] as HTMLInputElement;
    expect(invertInput.type).toBe('checkbox');
    expect(invertInput.checked).toBe(false);

    invertInput.checked = true;
    invertInput.dispatchEvent(new Event('change', { bubbles: true }));

    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith({
      sensitivity: 1.5,
      invertY: true,
      volume: 0.5
    });
  });

  it('fires onChange on volume input', () => {
    const onChange = vi.fn();
    const panel = buildSettingsPanel(
      document,
      { sensitivity: 1, invertY: true, volume: 0.8 },
      onChange
    );

    const volInput = panel.querySelectorAll('input')[2] as HTMLInputElement;
    expect(volInput.type).toBe('range');
    expect(volInput.value).toBe('0.8');

    volInput.value = '0.2';
    volInput.dispatchEvent(new Event('input', { bubbles: true }));

    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith({
      sensitivity: 1,
      invertY: true,
      volume: 0.2
    });
  });

  it('sanitises non-finite and out-of-range initial values and clamps/ignores invalid input events', () => {
    const onChange = vi.fn();
    const panel = buildSettingsPanel(
      document,
      { sensitivity: Number.NaN, invertY: false, volume: 2.5 },
      onChange
    );

    const sensInput = panel.querySelectorAll('input')[0] as HTMLInputElement;
    const invertInput = panel.querySelectorAll('input')[1] as HTMLInputElement;
    const volInput = panel.querySelectorAll('input')[2] as HTMLInputElement;

    expect(sensInput.value).toBe('1');
    expect(volInput.value).toBe('1');

    // Toggling invertY must emit the sanitised sensitivity/volume rather than NaN or 2.5.
    invertInput.checked = true;
    invertInput.dispatchEvent(new Event('change', { bubbles: true }));
    expect(onChange).toHaveBeenLastCalledWith({
      sensitivity: 1,
      invertY: true,
      volume: 1
    });

    // Blank input string must be ignored instead of coercing to 0.
    Object.defineProperty(sensInput, 'value', { configurable: true, value: '' });
    sensInput.dispatchEvent(new Event('input', { bubbles: true }));
    expect(onChange).toHaveBeenCalledTimes(1);

    // Out-of-range values must be clamped to each control's declared bounds.
    Object.defineProperty(sensInput, 'value', { configurable: true, value: '99' });
    sensInput.dispatchEvent(new Event('input', { bubbles: true }));
    expect(onChange).toHaveBeenLastCalledWith({
      sensitivity: 3,
      invertY: true,
      volume: 1
    });

    Object.defineProperty(volInput, 'value', { configurable: true, value: '-0.5' });
    volInput.dispatchEvent(new Event('input', { bubbles: true }));
    expect(onChange).toHaveBeenLastCalledWith({
      sensitivity: 3,
      invertY: true,
      volume: 0
    });
  });
});
