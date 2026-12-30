/**
 * L4 — presentation settings panel (PLAN T6.4, extended for 1.0.0 accessibility).
 * Pure presentation; structural typing to avoid adapter dependency.
 */

export type SettingsUiScale = 1 | 1.25 | 1.5 | 2;
export type SettingsGraphicsQuality = 'auto' | 'low' | 'high';

export interface SettingsViewData {
  readonly sensitivity: number;
  readonly invertY: boolean;
  readonly volume: number;
  readonly fov: number;
  readonly reduceMotion: boolean;
  readonly uiScale: SettingsUiScale;
  readonly graphicsQuality?: SettingsGraphicsQuality | undefined;
  readonly effectsVolume: number;
  readonly ambienceVolume: number;
  readonly crouchToggle: boolean;
  readonly runToggle: boolean;
  readonly latchByHand: boolean;
}

const SENSITIVITY_MIN = 0.25;
const SENSITIVITY_MAX = 3;
const DEFAULT_SENSITIVITY = 1;
const VOLUME_MIN = 0;
const VOLUME_MAX = 1;
const DEFAULT_VOLUME = 0.8;
const FOV_MIN = 50;
const FOV_MAX = 90;
const DEFAULT_FOV = 60;
const SCALE_OPTIONS: ReadonlyArray<SettingsUiScale> = [1, 1.25, 1.5, 2];
const GRAPHICS_QUALITY_OPTIONS: ReadonlyArray<{
  readonly value: SettingsGraphicsQuality;
  readonly label: string;
}> = [
  { value: 'auto', label: 'Auto' },
  { value: 'low', label: 'Low (faster)' },
  { value: 'high', label: 'High' }
];

function clampRange(value: number, min: number, max: number, fallback: number): number {
  return Number.isFinite(value) ? Math.min(Math.max(value, min), max) : fallback;
}

function parseRangeInput(raw: string, min: number, max: number): number | null {
  if (raw.trim() === '') return null;
  const parsed = Number(raw);
  return Number.isFinite(parsed) ? Math.min(Math.max(parsed, min), max) : null;
}

function parseUiScale(value: unknown): SettingsUiScale {
  return value === 1 || value === 1.25 || value === 1.5 || value === 2 ? value : 1;
}

function parseGraphicsQuality(value: unknown): SettingsGraphicsQuality {
  return value === 'low' || value === 'high' ? value : 'auto';
}

function makeRangeRow(
  doc: Document,
  label: string,
  min: number,
  max: number,
  step: string,
  value: number,
  onInput: (val: number) => void
): HTMLLabelElement {
  const row = doc.createElement('label');
  row.className = 'gw-settings-row';
  const span = doc.createElement('span');
  span.textContent = label;
  const input = doc.createElement('input');
  input.type = 'range';
  input.min = String(min);
  input.max = String(max);
  input.step = step;
  input.value = String(value);
  input.addEventListener('input', () => {
    const val = parseRangeInput(input.value, min, max);
    if (val !== null) onInput(val);
  });
  row.append(span, input);
  return row;
}

function makeCheckboxRow(
  doc: Document,
  label: string,
  checked: boolean,
  onChange: (val: boolean) => void
): HTMLLabelElement {
  const row = doc.createElement('label');
  row.className = 'gw-settings-row';
  const span = doc.createElement('span');
  span.textContent = label;
  const input = doc.createElement('input');
  input.type = 'checkbox';
  input.checked = checked;
  input.addEventListener('change', () => onChange(input.checked));
  row.append(span, input);
  return row;
}

export function buildSettingsPanel(
  doc: Document,
  initial: SettingsViewData,
  onChange: (next: SettingsViewData) => void
): HTMLElement {
  const panel = doc.createElement('div');
  panel.className = 'gw-settings';

  const current: {
    sensitivity: number;
    invertY: boolean;
    volume: number;
    fov: number;
    reduceMotion: boolean;
    uiScale: SettingsUiScale;
    graphicsQuality: SettingsGraphicsQuality;
    effectsVolume: number;
    ambienceVolume: number;
    crouchToggle: boolean;
    runToggle: boolean;
    latchByHand: boolean;
  } = {
    sensitivity: clampRange(initial.sensitivity, SENSITIVITY_MIN, SENSITIVITY_MAX, DEFAULT_SENSITIVITY),
    invertY: initial.invertY === true,
    volume: clampRange(initial.volume, VOLUME_MIN, VOLUME_MAX, DEFAULT_VOLUME),
    fov: clampRange(initial.fov, FOV_MIN, FOV_MAX, DEFAULT_FOV),
    reduceMotion: initial.reduceMotion === true,
    uiScale: parseUiScale(initial.uiScale),
    graphicsQuality: parseGraphicsQuality(initial.graphicsQuality),
    effectsVolume: clampRange(initial.effectsVolume, VOLUME_MIN, VOLUME_MAX, 1),
    ambienceVolume: clampRange(initial.ambienceVolume, VOLUME_MIN, VOLUME_MAX, 1),
    crouchToggle: initial.crouchToggle === true,
    runToggle: initial.runToggle === true,
    latchByHand: initial.latchByHand === true
  };

  const emit = (): void => {
    onChange({
      sensitivity: current.sensitivity,
      invertY: current.invertY,
      volume: current.volume,
      fov: current.fov,
      reduceMotion: current.reduceMotion,
      uiScale: current.uiScale,
      graphicsQuality: current.graphicsQuality,
      effectsVolume: current.effectsVolume,
      ambienceVolume: current.ambienceVolume,
      crouchToggle: current.crouchToggle,
      runToggle: current.runToggle,
      latchByHand: current.latchByHand
    });
  };

  const sensRow = makeRangeRow(doc, 'Mouse sensitivity', SENSITIVITY_MIN, SENSITIVITY_MAX, '0.05', current.sensitivity, (v) => {
    current.sensitivity = v;
    emit();
  });
  const invertRow = makeCheckboxRow(doc, 'Invert vertical look', current.invertY, (v) => {
    current.invertY = v;
    emit();
  });
  const volRow = makeRangeRow(doc, 'Volume', VOLUME_MIN, VOLUME_MAX, '0.05', current.volume, (v) => {
    current.volume = v;
    emit();
  });
  const fovRow = makeRangeRow(doc, 'Field of view', FOV_MIN, FOV_MAX, '1', current.fov, (v) => {
    current.fov = v;
    emit();
  });
  const sfxRow = makeRangeRow(doc, 'Effects volume', VOLUME_MIN, VOLUME_MAX, '0.05', current.effectsVolume, (v) => {
    current.effectsVolume = v;
    emit();
  });
  const ambRow = makeRangeRow(doc, 'Ambience volume', VOLUME_MIN, VOLUME_MAX, '0.05', current.ambienceVolume, (v) => {
    current.ambienceVolume = v;
    emit();
  });
  const motionRow = makeCheckboxRow(doc, 'Reduced motion', current.reduceMotion, (v) => {
    current.reduceMotion = v;
    emit();
  });
  const crouchToggleRow = makeCheckboxRow(doc, 'Crouch: press to switch', current.crouchToggle, (v) => {
    current.crouchToggle = v;
    emit();
  });
  const runToggleRow = makeCheckboxRow(doc, 'Run: press to switch', current.runToggle, (v) => {
    current.runToggle = v;
    emit();
  });
  const latchHandRow = makeCheckboxRow(doc, 'Release latches by hand', current.latchByHand, (v) => {
    current.latchByHand = v;
    emit();
  });

  const scaleRow = doc.createElement('label');
  scaleRow.className = 'gw-settings-row';
  const scaleLabel = doc.createElement('span');
  scaleLabel.textContent = 'Interface size';
  const scaleSelect = doc.createElement('select');
  for (const option of SCALE_OPTIONS) {
    const el = doc.createElement('option');
    el.value = String(option);
    el.textContent = `${Math.round(option * 100)}%`;
    if (option === current.uiScale) el.selected = true;
    scaleSelect.appendChild(el);
  }
  scaleSelect.addEventListener('change', () => {
    const parsed = Number(scaleSelect.value);
    current.uiScale = parseUiScale(parsed);
    emit();
  });
  scaleRow.append(scaleLabel, scaleSelect);

  const qualityRow = doc.createElement('label');
  qualityRow.className = 'gw-settings-row';
  const qualityLabel = doc.createElement('span');
  qualityLabel.textContent = 'Graphics quality';
  const qualitySelect = doc.createElement('select');
  for (const option of GRAPHICS_QUALITY_OPTIONS) {
    const el = doc.createElement('option');
    el.value = option.value;
    el.textContent = option.label;
    if (option.value === current.graphicsQuality) el.selected = true;
    qualitySelect.appendChild(el);
  }
  qualitySelect.addEventListener('change', () => {
    current.graphicsQuality = parseGraphicsQuality(qualitySelect.value);
    emit();
  });
  qualityRow.append(qualityLabel, qualitySelect);

  panel.append(
    sensRow,
    invertRow,
    volRow,
    fovRow,
    sfxRow,
    ambRow,
    motionRow,
    crouchToggleRow,
    runToggleRow,
    latchHandRow,
    scaleRow,
    qualityRow
  );
  return panel;
}
