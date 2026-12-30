/**
 * L4 — player settings persisted in localStorage (PLAN T6.4), separate from save slots.
 */

export type UiScaleOption = 1 | 1.25 | 1.5 | 2;
export type GraphicsQualityOption = 'auto' | 'low' | 'high';

export const UI_SCALE_OPTIONS: ReadonlyArray<UiScaleOption> = [1, 1.25, 1.5, 2];

export interface PlayerSettings {
  readonly sensitivity: number;
  readonly invertY: boolean;
  readonly volume: number;
  readonly tutorialDone: boolean;
  readonly fov: number;
  readonly reduceMotion: boolean;
  readonly uiScale: UiScaleOption;
  readonly graphicsQuality: GraphicsQualityOption;
  readonly effectsVolume: number;
  readonly ambienceVolume: number;
  readonly crouchToggle: boolean;
  readonly runToggle: boolean;
  readonly latchByHand: boolean;
  readonly bindings?: Readonly<Record<string, string>>;
}

export const DEFAULT_SETTINGS: PlayerSettings = {
  sensitivity: 1,
  invertY: false,
  volume: 0.8,
  tutorialDone: false,
  fov: 60,
  reduceMotion: false,
  uiScale: 1,
  graphicsQuality: 'auto',
  effectsVolume: 1,
  ambienceVolume: 1,
  crouchToggle: false,
  runToggle: false,
  latchByHand: false
};

const KEY = 'gearwright:settings';

export function hasStoredSettings(): boolean {
  try {
    return globalThis.localStorage?.getItem(KEY) != null;
  } catch {
    return false;
  }
}

export function defaultReduceMotion(): boolean {
  try {
    return globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true;
  } catch {
    return false;
  }
}

export function defaultUiScale(): UiScaleOption {
  try {
    return typeof globalThis.innerHeight === 'number' && globalThis.innerHeight >= 1000 ? 1.25 : 1;
  } catch {
    return 1;
  }
}

function clampNumber(value: unknown, min: number, max: number, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? Math.min(Math.max(value, min), max) : fallback;
}

function parseUiScale(value: unknown, fallback: UiScaleOption): UiScaleOption {
  return value === 1 || value === 1.25 || value === 1.5 || value === 2 ? value : fallback;
}

function parseGraphicsQuality(value: unknown, fallback: GraphicsQualityOption): GraphicsQualityOption {
  return value === 'low' || value === 'high' || value === 'auto' ? value : fallback;
}

function parseBindings(value: unknown): Readonly<Record<string, string>> | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined;
  const out: Record<string, string> = {};
  let count = 0;
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (typeof v === 'string' && v.length > 0) {
      out[k] = v;
      count += 1;
    }
  }
  return count > 0 ? out : undefined;
}

export function loadSettings(): PlayerSettings {
  try {
    const raw = globalThis.localStorage?.getItem(KEY);
    if (!raw) return DEFAULT_SETTINGS;
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      return DEFAULT_SETTINGS;
    }
    const record = parsed as Partial<Record<keyof PlayerSettings, unknown>>;
    const bindings = parseBindings(record.bindings);
    return {
      sensitivity: clampNumber(record.sensitivity, 0.25, 3, DEFAULT_SETTINGS.sensitivity),
      invertY: record.invertY === true,
      volume: clampNumber(record.volume, 0, 1, DEFAULT_SETTINGS.volume),
      tutorialDone: record.tutorialDone === true,
      fov: clampNumber(record.fov, 50, 90, DEFAULT_SETTINGS.fov),
      reduceMotion: record.reduceMotion === true,
      uiScale: parseUiScale(record.uiScale, DEFAULT_SETTINGS.uiScale),
      graphicsQuality: parseGraphicsQuality(record.graphicsQuality, DEFAULT_SETTINGS.graphicsQuality),
      effectsVolume: clampNumber(record.effectsVolume, 0, 1, DEFAULT_SETTINGS.effectsVolume),
      ambienceVolume: clampNumber(record.ambienceVolume, 0, 1, DEFAULT_SETTINGS.ambienceVolume),
      crouchToggle: record.crouchToggle === true,
      runToggle: record.runToggle === true,
      latchByHand: record.latchByHand === true,
      ...(bindings !== undefined ? { bindings } : {})
    };
  } catch {
    return DEFAULT_SETTINGS;
  }
}

export function saveSettings(settings: PlayerSettings): void {
  try {
    globalThis.localStorage?.setItem(KEY, JSON.stringify(settings));
  } catch {
    /* storage unavailable: settings last for this session only */
  }
}
