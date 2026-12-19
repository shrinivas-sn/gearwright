/**
 * L4 — presentation settings panel (PLAN T6.4).
 * Pure presentation; structural typing to avoid adapter dependency.
 */

export interface SettingsViewData {
  readonly sensitivity: number;
  readonly invertY: boolean;
  readonly volume: number;
}

const SENSITIVITY_MIN = 0.25;
const SENSITIVITY_MAX = 3;
const DEFAULT_SENSITIVITY = 1;
const VOLUME_MIN = 0;
const VOLUME_MAX = 1;
const DEFAULT_VOLUME = 0.8;

function clampRange(value: number, min: number, max: number, fallback: number): number {
  return Number.isFinite(value) ? Math.min(Math.max(value, min), max) : fallback;
}

function parseRangeInput(raw: string, min: number, max: number): number | null {
  if (raw.trim() === '') return null;
  const parsed = Number(raw);
  return Number.isFinite(parsed) ? Math.min(Math.max(parsed, min), max) : null;
}

export function buildSettingsPanel(
  doc: Document,
  initial: SettingsViewData,
  onChange: (next: SettingsViewData) => void
): HTMLElement {
  const panel = doc.createElement('div');
  panel.className = 'gw-settings';

  const current = {
    sensitivity: clampRange(initial.sensitivity, SENSITIVITY_MIN, SENSITIVITY_MAX, DEFAULT_SENSITIVITY),
    invertY: initial.invertY === true,
    volume: clampRange(initial.volume, VOLUME_MIN, VOLUME_MAX, DEFAULT_VOLUME)
  };

  const emit = (): void => {
    onChange({
      sensitivity: current.sensitivity,
      invertY: current.invertY,
      volume: current.volume
    });
  };

  // Row 1: Mouse sensitivity
  const sensRow = doc.createElement('label');
  sensRow.className = 'gw-settings-row';
  const sensLabel = doc.createElement('span');
  sensLabel.textContent = 'Mouse sensitivity';
  const sensInput = doc.createElement('input');
  sensInput.type = 'range';
  sensInput.min = String(SENSITIVITY_MIN);
  sensInput.max = String(SENSITIVITY_MAX);
  sensInput.step = '0.05';
  sensInput.value = String(current.sensitivity);
  sensInput.addEventListener('input', () => {
    const val = parseRangeInput(sensInput.value, SENSITIVITY_MIN, SENSITIVITY_MAX);
    if (val !== null) {
      current.sensitivity = val;
      emit();
    }
  });
  sensRow.append(sensLabel, sensInput);

  // Row 2: Invert vertical look
  const invertRow = doc.createElement('label');
  invertRow.className = 'gw-settings-row';
  const invertLabel = doc.createElement('span');
  invertLabel.textContent = 'Invert vertical look';
  const invertInput = doc.createElement('input');
  invertInput.type = 'checkbox';
  invertInput.checked = current.invertY;
  invertInput.addEventListener('change', () => {
    current.invertY = invertInput.checked;
    emit();
  });
  invertRow.append(invertLabel, invertInput);

  // Row 3: Volume
  const volRow = doc.createElement('label');
  volRow.className = 'gw-settings-row';
  const volLabel = doc.createElement('span');
  volLabel.textContent = 'Volume';
  const volInput = doc.createElement('input');
  volInput.type = 'range';
  volInput.min = String(VOLUME_MIN);
  volInput.max = String(VOLUME_MAX);
  volInput.step = '0.05';
  volInput.value = String(current.volume);
  volInput.addEventListener('input', () => {
    const val = parseRangeInput(volInput.value, VOLUME_MIN, VOLUME_MAX);
    if (val !== null) {
      current.volume = val;
      emit();
    }
  });
  volRow.append(volLabel, volInput);

  panel.append(sensRow, invertRow, volRow);
  return panel;
}
