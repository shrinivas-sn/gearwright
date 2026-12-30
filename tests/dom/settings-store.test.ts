import { afterEach, describe, expect, it, vi } from 'vitest';

import { DEFAULT_SETTINGS, loadSettings, saveSettings } from '../../src/adapters/settings-store.ts';

const SETTINGS_KEY = 'gearwright:settings';

describe('settings-store', () => {
  afterEach(() => {
    window.localStorage.clear();
    vi.restoreAllMocks();
  });

  it('returns DEFAULT_SETTINGS when no value is stored or JSON is malformed', () => {
    expect(loadSettings()).toBe(DEFAULT_SETTINGS);

    window.localStorage.setItem(SETTINGS_KEY, '{not valid json');
    expect(loadSettings()).toBe(DEFAULT_SETTINGS);
  });

  it('rejects null, arrays, and JSON primitives by returning DEFAULT_SETTINGS', () => {
    for (const raw of ['null', '[]', '[1, 2, 3]', '42', '"hello"', 'true', 'false']) {
      window.localStorage.setItem(SETTINGS_KEY, raw);
      expect(loadSettings(), `raw=${raw}`).toBe(DEFAULT_SETTINGS);
    }
  });

  it('loads valid settings, clamps numeric bounds, and falls back on non-finite/wrong types', () => {
    window.localStorage.setItem(
      SETTINGS_KEY,
      JSON.stringify({ sensitivity: 1.75, invertY: true, volume: 0.35, fov: 75, reduceMotion: true, uiScale: 1.5, graphicsQuality: 'high', effectsVolume: 0.6, ambienceVolume: 0.4 })
    );
    expect(loadSettings()).toEqual({
      sensitivity: 1.75,
      invertY: true,
      volume: 0.35,
      tutorialDone: false,
      fov: 75,
      reduceMotion: true,
      uiScale: 1.5,
      graphicsQuality: 'high',
      effectsVolume: 0.6,
      ambienceVolume: 0.4,
      crouchToggle: false,
      runToggle: false,
      latchByHand: false
    });

    window.localStorage.setItem(
      SETTINGS_KEY,
      JSON.stringify({ sensitivity: 99, invertY: 'yes', volume: -2, fov: 120, reduceMotion: 'yes', uiScale: 1.7, graphicsQuality: 'ultra', effectsVolume: -1, ambienceVolume: 2 })
    );
    expect(loadSettings()).toEqual({
      sensitivity: 3,
      invertY: false,
      volume: 0,
      tutorialDone: false,
      fov: 90,
      reduceMotion: false,
      uiScale: 1,
      graphicsQuality: 'auto',
      effectsVolume: 0,
      ambienceVolume: 1,
      crouchToggle: false,
      runToggle: false,
      latchByHand: false
    });

    window.localStorage.setItem(
      SETTINGS_KEY,
      JSON.stringify({ sensitivity: 0.01, invertY: false, volume: 5, fov: 20 })
    );
    expect(loadSettings()).toEqual({
      sensitivity: 0.25,
      invertY: false,
      volume: 1,
      tutorialDone: false,
      fov: 50,
      reduceMotion: false,
      uiScale: 1,
      graphicsQuality: 'auto',
      effectsVolume: 1,
      ambienceVolume: 1,
      crouchToggle: false,
      runToggle: false,
      latchByHand: false
    });

    window.localStorage.setItem(
      SETTINGS_KEY,
      JSON.stringify({ sensitivity: 'fast', invertY: 1, volume: null, fov: 'wide', uiScale: 'big', graphicsQuality: 123, effectsVolume: null, ambienceVolume: 'loud' })
    );
    expect(loadSettings()).toEqual({
      sensitivity: DEFAULT_SETTINGS.sensitivity,
      invertY: false,
      volume: DEFAULT_SETTINGS.volume,
      tutorialDone: false,
      fov: DEFAULT_SETTINGS.fov,
      reduceMotion: false,
      uiScale: DEFAULT_SETTINGS.uiScale,
      graphicsQuality: DEFAULT_SETTINGS.graphicsQuality,
      effectsVolume: DEFAULT_SETTINGS.effectsVolume,
      ambienceVolume: DEFAULT_SETTINGS.ambienceVolume,
      crouchToggle: false,
      runToggle: false,
      latchByHand: false
    });
  });

  it('defaults graphicsQuality to auto and persists valid values with safe fallback', () => {
    expect(DEFAULT_SETTINGS.graphicsQuality).toBe('auto');
    for (const quality of ['auto', 'low', 'high'] as const) {
      saveSettings({ ...DEFAULT_SETTINGS, graphicsQuality: quality });
      expect(loadSettings().graphicsQuality).toBe(quality);
    }
    for (const invalid of ['medium', 'ultra', null, 42, true, {}]) {
      window.localStorage.setItem(SETTINGS_KEY, JSON.stringify({ graphicsQuality: invalid }));
      expect(loadSettings().graphicsQuality, `invalid=${String(invalid)}`).toBe('auto');
    }
  });

  it('persists settings via saveSettings and ignores storage errors gracefully', () => {
    const custom = {
      sensitivity: 2.25,
      invertY: true,
      volume: 0.5,
      tutorialDone: true,
      fov: 80,
      reduceMotion: true,
      uiScale: 2 as const,
      graphicsQuality: 'low' as const,
      effectsVolume: 0.7,
      ambienceVolume: 0.3,
      crouchToggle: true,
      runToggle: true,
      latchByHand: true
    };
    saveSettings(custom);
    expect(loadSettings()).toEqual(custom);

    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('QuotaExceededError');
    });
    expect(() => saveSettings(custom)).not.toThrow();

    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('SecurityError');
    });
    expect(loadSettings()).toBe(DEFAULT_SETTINGS);
  });
});
