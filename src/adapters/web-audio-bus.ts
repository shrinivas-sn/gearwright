/**
 * L4 ADAPTER — the Web Audio bus (ARCH §32.2/§8.6, ADR-011, §40
 * `adapters/web-audio-bus.ts`).
 *
 * ADR-011 chose "Web Audio API with a thin `AudioBus` wrapper" over a library because
 * precise mechanical timing and bus control are the point, and accepted the cost:
 * "must handle unlock/suspension ourselves". This file is that cost.
 *
 * Three decisions worth stating, because each one is a rule in §32 rather than taste:
 *
 *  1. **Cues are synthesised, not loaded.** §32.4 rule 4 wants recipes, not per-machine
 *     code, and ADR-011 budgets audio at ~0 KB: a cue is a handful of oscillators with
 *     authored envelopes, so there is no file to fetch, decode, or fail to load — and
 *     nothing here can put a loading state into the boot path. The recipes are data in
 *     one table below (the `AUDIO_CUE_RECIPES` map), and adding a cue is an edit to it.
 *  2. **Voices are pooled** (§32.2: "audio node pooling to avoid GC churn"). A voice is
 *     one oscillator started once at silence plus its own gain and panner, wired
 *     `osc → gain → panner → bus`, and playback is an *envelope on an existing node* —
 *     so a cue in a steady state allocates nothing. Voices are created per bus on first
 *     use, capped, and reused forever; a saturated bus steals its longest-idle voice
 *     with a few milliseconds of fade, so the steal cannot itself click.
 *  3. **Global is positional-at-the-listener.** §32.2 gives machinery positional
 *     emitters and UI none; rather than a bypass branch, a global cue is placed at the
 *     listener, so both cases run the same one code path and the panner's distance model
 *     is the only thing that differs.
 *
 * EC-BRN-08 governs every failure mode here: playable silently, unlock on gesture, no
 * error spam. So an unsupported browser, a refused context, a hostile `createGain` or a
 * disposed bus all end in silence and a `false`/no-op — never a throw, and each warning
 * is latched so a per-frame caller cannot turn it into a log flood.
 *
 * The state is *transient presentation*: nothing here is canonical, and nothing it
 * reports may be read back into logic (§32.4 rule 1).
 */

import type {
  AudioBusId,
  AudioCueId,
  AudioCueRequest,
  AudioListener,
  AudioPoint,
  AudioPort,
  AudioState
} from '../ports/audio-port.ts';

// --- the engine surface this adapter needs, structurally ------------------------
//
// Declared as the minimal shape used instead of the full DOM interfaces so a test can
// inject a fake context (TEST_SUITE_PLAN §3: ports and adapters are testable without a
// browser) and so the adapter cannot accidentally grow a dependency on a wider API.

interface AudioParamLike {
  /** Current value — read only by the steal fade, which needs where a ramp got to. */
  value: number;
  setValueAtTime(value: number, startTime: number): AudioParamLike;
  linearRampToValueAtTime(value: number, endTime: number): AudioParamLike;
  exponentialRampToValueAtTime(value: number, endTime: number): AudioParamLike;
  cancelScheduledValues(startTime: number): AudioParamLike;
}

interface AudioNodeLike {
  connect(destination: AudioNodeLike): AudioNodeLike;
  disconnect(): void;
}

interface GainNodeLike extends AudioNodeLike {
  readonly gain: AudioParamLike;
}

interface OscillatorNodeLike extends AudioNodeLike {
  type: string;
  readonly frequency: AudioParamLike;
  onended?: ((ev: Event) => unknown) | null;
  start(when?: number): void;
  stop(when?: number): void;
}

interface PannerNodeLike extends AudioNodeLike {
  panningModel: string;
  distanceModel: string;
  refDistance: number;
  maxDistance: number;
  rolloffFactor: number;
  readonly positionX: AudioParamLike;
  readonly positionY: AudioParamLike;
  readonly positionZ: AudioParamLike;
}

interface AudioListenerLike {
  readonly positionX: AudioParamLike;
  readonly positionY: AudioParamLike;
  readonly positionZ: AudioParamLike;
  readonly forwardX: AudioParamLike;
  readonly forwardY: AudioParamLike;
  readonly forwardZ: AudioParamLike;
}

interface BiquadFilterNodeLike extends AudioNodeLike {
  type: string;
  readonly frequency: AudioParamLike;
  readonly Q?: AudioParamLike;
}

interface DynamicsCompressorNodeLike extends AudioNodeLike {
  readonly threshold?: AudioParamLike;
  readonly knee?: AudioParamLike;
  readonly ratio?: AudioParamLike;
  readonly attack?: AudioParamLike;
  readonly release?: AudioParamLike;
}

interface AudioBufferLike {
  getChannelData(channel: number): Float32Array;
}

interface AudioBufferSourceNodeLike extends AudioNodeLike {
  buffer: AudioBufferLike | null;
  loop: boolean;
  onended?: ((ev: Event) => unknown) | null;
  start(when?: number): void;
  stop(when?: number): void;
}

interface AudioContextLike {
  readonly currentTime: number;
  readonly sampleRate?: number | undefined;
  readonly state: string;
  readonly destination: AudioNodeLike;
  readonly listener: AudioListenerLike;
  createGain(): GainNodeLike;
  createOscillator(): OscillatorNodeLike;
  createPanner(): PannerNodeLike;
  createBiquadFilter?(): BiquadFilterNodeLike;
  createDynamicsCompressor?(): DynamicsCompressorNodeLike;
  createBuffer?(channels: number, length: number, sampleRate: number): AudioBufferLike;
  createBufferSource?(): AudioBufferSourceNodeLike;
  resume(): Promise<void>;
  close(): Promise<void>;
}

interface ActiveLoop {
  readonly id: string;
  readonly kind: 'hum' | 'hiss';
  readonly gain: GainNodeLike;
  readonly panner: PannerNodeLike;
  readonly filter: BiquadFilterNodeLike;
  readonly sources: Array<OscillatorNodeLike | AudioBufferSourceNodeLike>;
}

const MAX_LOOPS = 8;
const LOOP_FADE_SECONDS = 0.5;

/** How a context is obtained. Injected by tests; the boot path uses the browser's. */
export type AudioContextFactory = () => AudioContextLike | null;

export interface WebAudioBusOptions {
  readonly contextFactory?: AudioContextFactory | undefined;
}

// --- authored data (§32.2 buses, §32.3 recipes) ----------------------------------

/** §32.2's five buses, in graph order. `master` is the only one a user volume drives. */
const AUDIO_BUSES: ReadonlyArray<AudioBusId> = ['master', 'music', 'sfx', 'ui', 'ambience'];

/**
 * Authored bus levels. `sfx` carries §32.3's core mechanical layer at unity; `ui` sits
 * under it (a prompt must never outrank the machine); `music`/`ambience` are authored
 * (§32.2's table) but have no cues in the MVP — §32.2 allows music to be "minimal or
 * none", and machine hum as a loop is not this slice.
 */
const AUDIO_BUS_LEVELS: Readonly<Record<AudioBusId, number>> = {
  master: 1,
  music: 0.7,
  sfx: 1,
  ui: 0.8,
  ambience: 0.6
};

/**
 * A voice's maximum count per bus: enough for a recipe's tones plus one in flight. The cap
 * is what makes the pool bounded, so it is exported like the scanner's tuning — the suite
 * pins it rather than restating it (TEST §9's "documented tuning" rule).
 */
export const MAX_VOICES_PER_BUS = 3;

/** Fade applied when a saturated bus steals a voice — shorter than any authored attack. */
export const STEAL_FADE_SECONDS = 0.008;

/** Positions closer than this are unattenuated; the lab is a few metres across. */
const PANNER_REF_DISTANCE = 3;
const PANNER_MAX_DISTANCE = 40;

/** Exponential ramps require a strictly positive target, so a glide is floored here. */
const MIN_FREQUENCY_HZ = 1;

type ToneWaveform = 'sine' | 'triangle' | 'square' | 'sawtooth';

/** One oscillator's worth of a recipe: a frequency envelope and a gain envelope. */
interface AudioTone {
  readonly waveform: ToneWaveform;
  readonly frequency: number;
  /** Glide target across the tone's whole length. Authored as a slide, never a jump. */
  readonly endFrequency?: number | undefined;
  /** Seconds after the cue starts before this tone begins. */
  readonly startSeconds: number;
  readonly attackSeconds: number;
  readonly holdSeconds: number;
  readonly releaseSeconds: number;
  readonly gain: number;
}

/** One filtered noise burst layered alongside a recipe's oscillators (gated on Web Audio filter/buffer support). */
interface AudioNoiseBurst {
  readonly filterType: 'bandpass' | 'lowpass' | 'highpass';
  readonly frequency: number;
  /** Glide target for the filter cutoff across the burst's length. */
  readonly endFrequency?: number | undefined;
  readonly q?: number | undefined;
  readonly startSeconds: number;
  readonly attackSeconds: number;
  readonly holdSeconds: number;
  readonly releaseSeconds: number;
  readonly gain: number;
}

interface AudioCueRecipe {
  readonly bus: AudioBusId;
  readonly tones: ReadonlyArray<AudioTone>;
  /** Optional physical noise transients (skipped automatically on oscillator-only fakes). */
  readonly noise?: ReadonlyArray<AudioNoiseBurst> | undefined;
  /**
   * How long the cue occupies its voices. Also §32.3's budget check: the completion
   * recipe is the longest allowed (≤1.5 s) and nothing here may exceed it silently.
   */
  readonly seconds: number;
}

/**
 * §32.3's recipes as data. Every cue pairs a click/body pair rather than one bare tone,
 * because §32.4 rule 2 forbids audio being the only signal *and* expects it to read as a
 * mechanical event, not a beep. Envelopes are authored in seconds and envelope gains are
 * deliberately low: the master bus is the only amplifier, so nothing here can clip.
 */
export const AUDIO_CUE_RECIPES: Readonly<Record<AudioCueId, AudioCueRecipe>> = {
  /** §32.3 layer 2: dry mechanical click, 60–120 ms, with a small body under it. */
  'attach-click': {
    bus: 'sfx',
    seconds: 0.12,
    tones: [
      {
        waveform: 'square',
        frequency: 1900,
        endFrequency: 1100,
        startSeconds: 0,
        attackSeconds: 0.002,
        holdSeconds: 0.008,
        releaseSeconds: 0.06,
        gain: 0.14
      },
      {
        waveform: 'sine',
        frequency: 124,
        endFrequency: 82,
        startSeconds: 0.004,
        attackSeconds: 0.003,
        holdSeconds: 0.02,
        releaseSeconds: 0.08,
        gain: 0.16
      }
    ]
  },
  /** A refusal is two low buzzes: the same shape as a click, deliberately unsatisfying. */
  'attach-refused': {
    bus: 'sfx',
    seconds: 0.22,
    tones: [
      {
        waveform: 'square',
        frequency: 168,
        endFrequency: 150,
        startSeconds: 0,
        attackSeconds: 0.004,
        holdSeconds: 0.06,
        releaseSeconds: 0.02,
        gain: 0.12
      },
      {
        waveform: 'square',
        frequency: 150,
        endFrequency: 132,
        startSeconds: 0.11,
        attackSeconds: 0.004,
        holdSeconds: 0.06,
        releaseSeconds: 0.03,
        gain: 0.12
      }
    ]
  },
  /** The click heard from the other side: same grain, lower, ending on a short fall. */
  detach: {
    bus: 'sfx',
    seconds: 0.17,
    tones: [
      {
        waveform: 'triangle',
        frequency: 1200,
        endFrequency: 700,
        startSeconds: 0,
        attackSeconds: 0.002,
        holdSeconds: 0.006,
        releaseSeconds: 0.05,
        gain: 0.12
      },
      {
        waveform: 'sine',
        frequency: 300,
        endFrequency: 180,
        startSeconds: 0.005,
        attackSeconds: 0.004,
        holdSeconds: 0.02,
        releaseSeconds: 0.12,
        gain: 0.11
      }
    ]
  },
  /** §32.3 layer 5: a servo spinning up under a low confirm tone, only on a real edge. */
  'machine-start': {
    bus: 'sfx',
    seconds: 0.5,
    tones: [
      {
        waveform: 'sawtooth',
        frequency: 88,
        endFrequency: 208,
        startSeconds: 0,
        attackSeconds: 0.04,
        holdSeconds: 0.18,
        releaseSeconds: 0.22,
        gain: 0.06
      },
      {
        waveform: 'sine',
        frequency: 110,
        startSeconds: 0.01,
        attackSeconds: 0.01,
        holdSeconds: 0.14,
        releaseSeconds: 0.3,
        gain: 0.13
      }
    ]
  },
  /** The same voice stopping: pitch falls and the tone does not resolve upward. */
  'machine-stop': {
    bus: 'sfx',
    seconds: 0.44,
    tones: [
      {
        waveform: 'sawtooth',
        frequency: 210,
        endFrequency: 74,
        startSeconds: 0,
        attackSeconds: 0.01,
        holdSeconds: 0.08,
        releaseSeconds: 0.3,
        gain: 0.05
      },
      {
        waveform: 'sine',
        frequency: 104,
        endFrequency: 92,
        startSeconds: 0,
        attackSeconds: 0.01,
        holdSeconds: 0.1,
        releaseSeconds: 0.26,
        gain: 0.11
      }
    ]
  },
  /**
   * §32.3's completion: "the same layers with more weight" — a low bed plus two rising
   * notes, 1.05 s, inside the 1.5 s budget and never blocking input (§32.3).
   */
  completion: {
    bus: 'sfx',
    seconds: 1.05,
    tones: [
      {
        waveform: 'sine',
        frequency: 70,
        startSeconds: 0,
        attackSeconds: 0.02,
        holdSeconds: 0.5,
        releaseSeconds: 0.5,
        gain: 0.15
      },
      {
        waveform: 'triangle',
        frequency: 330,
        startSeconds: 0.02,
        attackSeconds: 0.01,
        holdSeconds: 0.12,
        releaseSeconds: 0.3,
        gain: 0.17
      },
      {
        waveform: 'triangle',
        frequency: 494,
        startSeconds: 0.2,
        attackSeconds: 0.01,
        holdSeconds: 0.16,
        releaseSeconds: 0.48,
        gain: 0.15
      }
    ]
  },

  // --- weapons pass (16/10/2026) --------------------------------------------------
  //
  // A gunshot is three authored layers, and that shape is what makes it read as a shot
  // rather than a beep: a **crack** (fast, bright, gone in ~50 ms), a **body** (the
  // pressure wave, low and square) and a **tail** (the room answering). The classes differ
  // in where those three sit, so an SMG and a sniper are recognisably different events.
  'gunshot-ar': gunshotRecipe({
    crackHz: 2600,
    crackEndHz: 1150,
    bodyHz: 152,
    bodyEndHz: 104,
    tailHz: 88,
    tailEndHz: 58,
    seconds: 0.34,
    noiseCrackHz: 2800,
    noiseCrackEndHz: 1200,
    noiseBodyHz: 420,
    noiseBodyEndHz: 160,
    tailNoiseSeconds: 0.2,
    tinkHz: 4650,
    tinkDelaySeconds: 0.17
  }),
  'gunshot-smg': gunshotRecipe({
    crackHz: 3100,
    crackEndHz: 1650,
    bodyHz: 196,
    bodyEndHz: 148,
    tailHz: 124,
    tailEndHz: 92,
    seconds: 0.24,
    noiseCrackHz: 3400,
    noiseCrackEndHz: 1600,
    noiseBodyHz: 520,
    noiseBodyEndHz: 220,
    tailNoiseSeconds: 0.12,
    tinkHz: 5250,
    tinkDelaySeconds: 0.14
  }),
  'gunshot-dmr': gunshotRecipe({
    crackHz: 2150,
    crackEndHz: 900,
    bodyHz: 124,
    bodyEndHz: 82,
    tailHz: 72,
    tailEndHz: 48,
    seconds: 0.44,
    noiseCrackHz: 2300,
    noiseCrackEndHz: 900,
    noiseBodyHz: 340,
    noiseBodyEndHz: 130,
    tailNoiseSeconds: 0.3,
    tinkHz: 4450,
    tinkDelaySeconds: 0.19
  }),
  'gunshot-sniper': gunshotRecipe({
    crackHz: 1820,
    crackEndHz: 700,
    bodyHz: 96,
    bodyEndHz: 60,
    tailHz: 56,
    tailEndHz: 36,
    seconds: 0.68,
    noiseCrackHz: 1950,
    noiseCrackEndHz: 700,
    noiseBodyHz: 280,
    noiseBodyEndHz: 95,
    tailNoiseSeconds: 0.56,
    tinkHz: 4200,
    tinkDelaySeconds: 0.22
  }),
  /**
   * Pellets, not a round: the lowest crack of the six over the broadest body, so it reads as
   * one heavy event. Three tones like every other recipe — the voice pool books three per bus
   * (`MAX_VOICES_PER_BUS`), so a fourth layer would make a blast steal from itself.
   */
  'gunshot-shotgun': gunshotRecipe({
    crackHz: 1450,
    crackEndHz: 620,
    bodyHz: 118,
    bodyEndHz: 74,
    tailHz: 70,
    tailEndHz: 44,
    seconds: 0.52,
    noiseCrackHz: 1650,
    noiseCrackEndHz: 580,
    noiseBodyHz: 380,
    noiseBodyEndHz: 120,
    tailNoiseSeconds: 0.4,
    tinkHz: 4350,
    tinkDelaySeconds: 0.21
  }),
  'gunshot-pistol': gunshotRecipe({
    crackHz: 2350,
    crackEndHz: 1080,
    bodyHz: 172,
    bodyEndHz: 126,
    tailHz: 104,
    tailEndHz: 76,
    seconds: 0.26,
    noiseCrackHz: 2600,
    noiseCrackEndHz: 1150,
    noiseBodyHz: 480,
    noiseBodyEndHz: 190,
    tailNoiseSeconds: 0.14,
    tinkHz: 5400,
    tinkDelaySeconds: 0.15
  }),
  /** Magazine out: a catch release, then the slide of a box leaving the well. */
  'mag-out': {
    bus: 'sfx',
    seconds: 0.26,
    tones: [
      {
        waveform: 'square',
        frequency: 980,
        endFrequency: 620,
        startSeconds: 0,
        attackSeconds: 0.002,
        holdSeconds: 0.008,
        releaseSeconds: 0.05,
        gain: 0.13
      },
      {
        waveform: 'triangle',
        frequency: 340,
        endFrequency: 210,
        startSeconds: 0.03,
        attackSeconds: 0.004,
        holdSeconds: 0.05,
        releaseSeconds: 0.17,
        gain: 0.1
      }
    ],
    noise: [
      {
        filterType: 'bandpass',
        frequency: 1750,
        endFrequency: 920,
        q: 2.2,
        startSeconds: 0.015,
        attackSeconds: 0.004,
        holdSeconds: 0.04,
        releaseSeconds: 0.085,
        gain: 0.075
      }
    ]
  },
  /** Magazine in: the click of the catch, with the thunk that *is* "it is seated". */
  'mag-in': {
    bus: 'sfx',
    seconds: 0.3,
    tones: [
      {
        waveform: 'square',
        frequency: 1250,
        endFrequency: 800,
        startSeconds: 0,
        attackSeconds: 0.002,
        holdSeconds: 0.006,
        releaseSeconds: 0.04,
        gain: 0.13
      },
      {
        waveform: 'sine',
        frequency: 196,
        endFrequency: 132,
        startSeconds: 0.012,
        attackSeconds: 0.003,
        holdSeconds: 0.06,
        releaseSeconds: 0.2,
        gain: 0.18
      }
    ],
    noise: [
      {
        filterType: 'bandpass',
        frequency: 2100,
        endFrequency: 1150,
        q: 2.5,
        startSeconds: 0,
        attackSeconds: 0.002,
        holdSeconds: 0.025,
        releaseSeconds: 0.045,
        gain: 0.08
      },
      {
        filterType: 'lowpass',
        frequency: 520,
        endFrequency: 240,
        q: 1.1,
        startSeconds: 0.012,
        attackSeconds: 0.002,
        holdSeconds: 0.018,
        releaseSeconds: 0.07,
        gain: 0.095
      }
    ]
  },
  /** Two clicks a beat apart: pull, then release — the audible "ready". */
  'bolt-cycle': {
    bus: 'sfx',
    seconds: 0.3,
    tones: [
      {
        waveform: 'square',
        frequency: 1650,
        endFrequency: 1180,
        startSeconds: 0,
        attackSeconds: 0.002,
        holdSeconds: 0.006,
        releaseSeconds: 0.045,
        gain: 0.12
      },
      {
        waveform: 'square',
        frequency: 1120,
        endFrequency: 780,
        startSeconds: 0.14,
        attackSeconds: 0.002,
        holdSeconds: 0.006,
        releaseSeconds: 0.05,
        gain: 0.12
      }
    ],
    noise: [
      {
        filterType: 'bandpass',
        frequency: 2800,
        endFrequency: 1900,
        q: 3.2,
        startSeconds: 0.002,
        attackSeconds: 0.002,
        holdSeconds: 0.028,
        releaseSeconds: 0.045,
        gain: 0.09
      },
      {
        filterType: 'bandpass',
        frequency: 2200,
        endFrequency: 1350,
        q: 2.8,
        startSeconds: 0.138,
        attackSeconds: 0.002,
        holdSeconds: 0.032,
        releaseSeconds: 0.05,
        gain: 0.095
      }
    ]
  },
  /**
   * An empty pull: one dull click, no body, no tail, over almost instantly. It must not be
   * mistakable for a quiet shot — the whole point is that the weapon did nothing.
   */
  'dry-fire': {
    bus: 'sfx',
    seconds: 0.09,
    tones: [
      {
        waveform: 'square',
        frequency: 620,
        endFrequency: 430,
        startSeconds: 0,
        attackSeconds: 0.002,
        holdSeconds: 0.006,
        releaseSeconds: 0.06,
        gain: 0.09
      }
    ]
  },
  /** Weapon coming up: cloth and mech, short, no pitch claim of its own. */
  'weapon-switch': {
    bus: 'sfx',
    seconds: 0.28,
    tones: [
      {
        waveform: 'triangle',
        frequency: 520,
        endFrequency: 380,
        startSeconds: 0,
        attackSeconds: 0.008,
        holdSeconds: 0.03,
        releaseSeconds: 0.1,
        gain: 0.08
      },
      {
        waveform: 'square',
        frequency: 860,
        endFrequency: 640,
        startSeconds: 0.08,
        attackSeconds: 0.003,
        holdSeconds: 0.008,
        releaseSeconds: 0.06,
        gain: 0.1
      }
    ]
  },
  /** A bullet stopping: a metal ring with a short thud underneath it. */
  'bullet-impact': {
    bus: 'sfx',
    seconds: 0.24,
    tones: [
      {
        waveform: 'triangle',
        frequency: 2400,
        endFrequency: 1400,
        startSeconds: 0,
        attackSeconds: 0.001,
        holdSeconds: 0.01,
        releaseSeconds: 0.11,
        gain: 0.1
      },
      {
        waveform: 'sine',
        frequency: 150,
        endFrequency: 96,
        startSeconds: 0.002,
        attackSeconds: 0.002,
        holdSeconds: 0.02,
        releaseSeconds: 0.09,
        gain: 0.14
      }
    ]
  },
  'footstep-walk': {
    bus: 'sfx',
    seconds: 0.09,
    tones: [
      { waveform: 'triangle', frequency: 120, endFrequency: 62, startSeconds: 0, attackSeconds: 0.004, holdSeconds: 0.015, releaseSeconds: 0.06, gain: 0.06 }
    ]
  },
  'footstep-sprint': {
    bus: 'sfx',
    seconds: 0.11,
    tones: [
      { waveform: 'triangle', frequency: 155, endFrequency: 58, startSeconds: 0, attackSeconds: 0.003, holdSeconds: 0.02, releaseSeconds: 0.07, gain: 0.1 }
    ]
  },
  'footstep-crouch': {
    bus: 'sfx',
    seconds: 0.08,
    tones: [
      { waveform: 'sine', frequency: 95, endFrequency: 52, startSeconds: 0, attackSeconds: 0.006, holdSeconds: 0.01, releaseSeconds: 0.05, gain: 0.032 }
    ]
  },
  'land-thud': {
    bus: 'sfx',
    seconds: 0.18,
    tones: [
      { waveform: 'sine', frequency: 110, endFrequency: 38, startSeconds: 0, attackSeconds: 0.003, holdSeconds: 0.03, releaseSeconds: 0.13, gain: 0.18 },
      { waveform: 'triangle', frequency: 240, endFrequency: 90, startSeconds: 0, attackSeconds: 0.002, holdSeconds: 0.01, releaseSeconds: 0.06, gain: 0.07 }
    ]
  },
  'vault-climb': {
    bus: 'sfx',
    seconds: 0.22,
    tones: [
      { waveform: 'triangle', frequency: 140, endFrequency: 210, startSeconds: 0, attackSeconds: 0.01, holdSeconds: 0.04, releaseSeconds: 0.12, gain: 0.09 },
      { waveform: 'sine', frequency: 92, endFrequency: 55, startSeconds: 0.09, attackSeconds: 0.004, holdSeconds: 0.02, releaseSeconds: 0.09, gain: 0.08 }
    ]
  },
  'stance-shift': {
    bus: 'sfx',
    seconds: 0.12,
    tones: [
      { waveform: 'sine', frequency: 220, endFrequency: 130, startSeconds: 0, attackSeconds: 0.008, holdSeconds: 0.015, releaseSeconds: 0.08, gain: 0.045 }
    ]
  },
  'act-complete': {
    bus: 'music',
    seconds: 1.15,
    tones: [
      { waveform: 'triangle', frequency: 330, endFrequency: 330, startSeconds: 0, attackSeconds: 0.02, holdSeconds: 0.18, releaseSeconds: 0.45, gain: 0.12 },
      { waveform: 'triangle', frequency: 440, endFrequency: 440, startSeconds: 0.14, attackSeconds: 0.02, holdSeconds: 0.2, releaseSeconds: 0.55, gain: 0.13 },
      { waveform: 'sine', frequency: 660, endFrequency: 660, startSeconds: 0.3, attackSeconds: 0.02, holdSeconds: 0.28, releaseSeconds: 0.55, gain: 0.14 }
    ]
  },
  // --- v5.3.0 melee, destructibles & optical scope cues -------------------------
  'knife-slash': {
    bus: 'sfx',
    seconds: 0.24,
    tones: [
      { waveform: 'triangle', frequency: 520, endFrequency: 180, startSeconds: 0, attackSeconds: 0.015, holdSeconds: 0.03, releaseSeconds: 0.14, gain: 0.06 }
    ],
    noise: [
      {
        filterType: 'bandpass',
        frequency: 1800,
        endFrequency: 520,
        q: 1.8,
        startSeconds: 0,
        attackSeconds: 0.02,
        holdSeconds: 0.045,
        releaseSeconds: 0.16,
        gain: 0.19
      }
    ]
  },
  'knife-hit': {
    bus: 'sfx',
    seconds: 0.22,
    tones: [
      { waveform: 'sine', frequency: 190, endFrequency: 68, startSeconds: 0, attackSeconds: 0.002, holdSeconds: 0.02, releaseSeconds: 0.12, gain: 0.2 },
      { waveform: 'triangle', frequency: 2250, endFrequency: 1350, startSeconds: 0.004, attackSeconds: 0.001, holdSeconds: 0.012, releaseSeconds: 0.13, gain: 0.09 }
    ],
    noise: [
      {
        filterType: 'bandpass',
        frequency: 1450,
        endFrequency: 620,
        q: 2.4,
        startSeconds: 0,
        attackSeconds: 0.001,
        holdSeconds: 0.014,
        releaseSeconds: 0.075,
        gain: 0.18
      }
    ]
  },
  'prop-crack': {
    bus: 'sfx',
    seconds: 0.18,
    tones: [
      { waveform: 'square', frequency: 420, endFrequency: 165, startSeconds: 0, attackSeconds: 0.001, holdSeconds: 0.01, releaseSeconds: 0.07, gain: 0.11 },
      { waveform: 'triangle', frequency: 980, endFrequency: 460, startSeconds: 0.018, attackSeconds: 0.001, holdSeconds: 0.008, releaseSeconds: 0.06, gain: 0.09 }
    ],
    noise: [
      {
        filterType: 'bandpass',
        frequency: 1900,
        endFrequency: 780,
        q: 2.6,
        startSeconds: 0,
        attackSeconds: 0.001,
        holdSeconds: 0.016,
        releaseSeconds: 0.08,
        gain: 0.17
      }
    ]
  },
  'prop-shatter': {
    bus: 'sfx',
    seconds: 0.48,
    tones: [
      { waveform: 'sine', frequency: 135, endFrequency: 44, startSeconds: 0, attackSeconds: 0.002, holdSeconds: 0.04, releaseSeconds: 0.24, gain: 0.22 },
      { waveform: 'square', frequency: 310, endFrequency: 140, startSeconds: 0.04, attackSeconds: 0.002, holdSeconds: 0.015, releaseSeconds: 0.12, gain: 0.08 },
      { waveform: 'triangle', frequency: 640, endFrequency: 280, startSeconds: 0.14, attackSeconds: 0.002, holdSeconds: 0.012, releaseSeconds: 0.11, gain: 0.07 }
    ],
    noise: [
      {
        filterType: 'lowpass',
        frequency: 980,
        endFrequency: 240,
        q: 1.0,
        startSeconds: 0,
        attackSeconds: 0.002,
        holdSeconds: 0.055,
        releaseSeconds: 0.28,
        gain: 0.22
      },
      {
        filterType: 'bandpass',
        frequency: 1650,
        endFrequency: 640,
        q: 1.8,
        startSeconds: 0.09,
        attackSeconds: 0.004,
        holdSeconds: 0.06,
        releaseSeconds: 0.24,
        gain: 0.13
      }
    ]
  },
  'glass-shatter': {
    bus: 'sfx',
    seconds: 0.52,
    tones: [
      { waveform: 'sine', frequency: 3420, endFrequency: 2740, startSeconds: 0, attackSeconds: 0.001, holdSeconds: 0.02, releaseSeconds: 0.22, gain: 0.11 },
      { waveform: 'triangle', frequency: 4860, endFrequency: 3980, startSeconds: 0.022, attackSeconds: 0.001, holdSeconds: 0.018, releaseSeconds: 0.26, gain: 0.09 },
      { waveform: 'sine', frequency: 6180, endFrequency: 4920, startSeconds: 0.075, attackSeconds: 0.001, holdSeconds: 0.015, releaseSeconds: 0.28, gain: 0.075 }
    ],
    noise: [
      {
        filterType: 'highpass',
        frequency: 3600,
        endFrequency: 2200,
        q: 1.2,
        startSeconds: 0,
        attackSeconds: 0.001,
        holdSeconds: 0.045,
        releaseSeconds: 0.34,
        gain: 0.19
      },
      {
        filterType: 'bandpass',
        frequency: 5400,
        endFrequency: 3100,
        q: 3.4,
        startSeconds: 0.11,
        attackSeconds: 0.002,
        holdSeconds: 0.03,
        releaseSeconds: 0.24,
        gain: 0.1
      }
    ]
  },
  explosion: {
    bus: 'sfx',
    seconds: 1.25,
    tones: [
      { waveform: 'sine', frequency: 110, endFrequency: 28, startSeconds: 0, attackSeconds: 0.004, holdSeconds: 0.14, releaseSeconds: 0.85, gain: 0.26 },
      { waveform: 'sawtooth', frequency: 165, endFrequency: 42, startSeconds: 0.008, attackSeconds: 0.003, holdSeconds: 0.07, releaseSeconds: 0.42, gain: 0.09 },
      { waveform: 'triangle', frequency: 74, endFrequency: 32, startSeconds: 0.08, attackSeconds: 0.02, holdSeconds: 0.22, releaseSeconds: 0.72, gain: 0.12 }
    ],
    noise: [
      {
        filterType: 'bandpass',
        frequency: 1200,
        endFrequency: 220,
        q: 0.9,
        startSeconds: 0,
        attackSeconds: 0.002,
        holdSeconds: 0.08,
        releaseSeconds: 0.44,
        gain: 0.24
      },
      {
        filterType: 'lowpass',
        frequency: 620,
        endFrequency: 110,
        q: 0.8,
        startSeconds: 0.02,
        attackSeconds: 0.015,
        holdSeconds: 0.22,
        releaseSeconds: 0.96,
        gain: 0.22
      },
      {
        filterType: 'bandpass',
        frequency: 2400,
        endFrequency: 980,
        q: 2.0,
        startSeconds: 0.22,
        attackSeconds: 0.004,
        holdSeconds: 0.05,
        releaseSeconds: 0.28,
        gain: 0.09
      },
      {
        filterType: 'bandpass',
        frequency: 1850,
        endFrequency: 720,
        q: 2.2,
        startSeconds: 0.56,
        attackSeconds: 0.004,
        holdSeconds: 0.035,
        releaseSeconds: 0.24,
        gain: 0.06
      }
    ]
  },
  'scope-toggle': {
    bus: 'ui',
    seconds: 0.08,
    tones: [
      { waveform: 'square', frequency: 2100, endFrequency: 1400, startSeconds: 0, attackSeconds: 0.001, holdSeconds: 0.004, releaseSeconds: 0.025, gain: 0.08 },
      { waveform: 'triangle', frequency: 1450, endFrequency: 980, startSeconds: 0.026, attackSeconds: 0.001, holdSeconds: 0.004, releaseSeconds: 0.03, gain: 0.07 }
    ],
    noise: [
      {
        filterType: 'bandpass',
        frequency: 3600,
        endFrequency: 2400,
        q: 4.5,
        startSeconds: 0,
        attackSeconds: 0.001,
        holdSeconds: 0.006,
        releaseSeconds: 0.022,
        gain: 0.06
      }
    ]
  }
};

/**
 * The one gunshot shape, with the class's numbers: crack → body → tail (§32.3's
 * "recipes, not per-machine code" — six classes, one code path). Authored so every tone
 * finishes inside `seconds`, which is what the voice pool books the voice for.
 */
function gunshotRecipe(spec: {
  readonly crackHz: number;
  readonly crackEndHz: number;
  readonly bodyHz: number;
  readonly bodyEndHz: number;
  readonly tailHz: number;
  readonly tailEndHz: number;
  readonly seconds: number;
  readonly noiseCrackHz: number;
  readonly noiseCrackEndHz: number;
  readonly noiseBodyHz: number;
  readonly noiseBodyEndHz: number;
  readonly tailNoiseSeconds: number;
  readonly tinkHz: number;
  readonly tinkDelaySeconds: number;
}): AudioCueRecipe {
  return {
    bus: 'sfx',
    seconds: spec.seconds,
    tones: [
      {
        waveform: 'sawtooth',
        frequency: spec.crackHz,
        endFrequency: spec.crackEndHz,
        startSeconds: 0,
        attackSeconds: 0.001,
        holdSeconds: 0.006,
        releaseSeconds: 0.05,
        gain: 0.115
      },
      {
        waveform: 'square',
        frequency: spec.bodyHz,
        endFrequency: spec.bodyEndHz,
        startSeconds: 0.002,
        attackSeconds: 0.002,
        holdSeconds: 0.02,
        releaseSeconds: Math.min(0.12, spec.seconds - 0.03),
        gain: 0.13
      },
      {
        waveform: 'sine',
        frequency: spec.tailHz,
        endFrequency: spec.tailEndHz,
        startSeconds: 0.01,
        attackSeconds: 0.008,
        holdSeconds: 0.04,
        releaseSeconds: Math.min(0.32, spec.seconds - 0.06),
        gain: 0.09
      }
    ],
    noise: [
      // Sharp muzzle crack transient.
      {
        filterType: 'bandpass',
        frequency: spec.noiseCrackHz,
        endFrequency: spec.noiseCrackEndHz,
        q: 1.6,
        startSeconds: 0,
        attackSeconds: 0.001,
        holdSeconds: 0.008,
        releaseSeconds: 0.065,
        gain: 0.2
      },
      // Pressure-wave body thump.
      {
        filterType: 'lowpass',
        frequency: spec.noiseBodyHz,
        endFrequency: spec.noiseBodyEndHz,
        q: 0.9,
        startSeconds: 0.002,
        attackSeconds: 0.002,
        holdSeconds: 0.022,
        releaseSeconds: Math.min(0.16, spec.seconds - 0.03),
        gain: 0.18
      },
      // Room tail echo.
      {
        filterType: 'lowpass',
        frequency: 620,
        endFrequency: 130,
        q: 0.7,
        startSeconds: 0.025,
        attackSeconds: 0.012,
        holdSeconds: 0.03,
        releaseSeconds: spec.tailNoiseSeconds,
        gain: 0.09
      },
      // Deterministic shell-casing tink (4.2-5.4 kHz, 0.14-0.22 s delay).
      {
        filterType: 'bandpass',
        frequency: spec.tinkHz,
        endFrequency: spec.tinkHz * 0.94,
        q: 14,
        startSeconds: spec.tinkDelaySeconds,
        attackSeconds: 0.001,
        holdSeconds: 0.003,
        releaseSeconds: 0.035,
        gain: 0.045
      }
    ]
  };
}

// --- the bus ---------------------------------------------------------------------

/** One pooled voice: an oscillator started once, plus its own gain and panner. */
interface BusVoice {
  readonly oscillator: OscillatorNodeLike;
  readonly gain: GainNodeLike;
  readonly panner: PannerNodeLike;
  /** Context time this voice is reusable; the steal victim is the smallest one. */
  freeAt: number;
  /** Deferred waveform swap timer scheduled when stealing mid-fade to avoid timbre clicks. */
  pendingTypeTimer: ReturnType<typeof setTimeout> | null;
}

interface BusChannel {
  readonly gain: GainNodeLike;
  /** The level last applied (authored default first, then whatever `setBusVolume` set). */
  level: number;
}

function clampUnit(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(Math.max(value, 0), 1);
}

/** Deterministic PRNG (xorshift32) for repeatable white noise with zero `Math.random()`. */
function fillDeterministicNoise(data: Float32Array): void {
  let state = 0x6d2b79f5;
  for (let i = 0; i < data.length; i += 1) {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    data[i] = ((state >>> 0) / 0xffffffff) * 2 - 1;
  }
}

/** The browser's constructor, or nothing. Never throws: absence is the silent path. */
function defaultContextFactory(): AudioContextLike | null {
  try {
    const Ctor = globalThis.AudioContext;
    if (typeof Ctor !== 'function') return null;
    return new Ctor();
  } catch {
    return null;
  }
}

export class WebAudioBus implements AudioPort {
  readonly kind = 'web-audio';

  private readonly factory: AudioContextFactory;
  private context: AudioContextLike | null = null;
  private master: GainNodeLike | null = null;
  private limiter: DynamicsCompressorNodeLike | null = null;
  private readonly channels = new Map<AudioBusId, BusChannel>();
  private readonly pools = new Map<AudioBusId, BusVoice[]>();
  private readonly activeLoops = new Map<string, ActiveLoop>();
  private readonly pendingLoopCleanups = new Map<ReturnType<typeof setTimeout>, () => void>();
  private readonly loopOrderScratch: Array<{ id: string; kind: 'hum' | 'hiss'; emitter: AudioPoint }> = [];
  private readonly loopWantedScratch = new Set<string>();
  private noiseBuffer: AudioBufferLike | null = null;
  private listenerEye: AudioPoint | null = null;
  private listenerTarget: AudioPoint | null = null;
  private lastPlayedCue: AudioCueId | null = null;
  private warned = false;

  constructor(options: WebAudioBusOptions = {}) {
    this.factory = options.contextFactory ?? defaultContextFactory;
  }

  get state(): AudioState {
    return this.readState();
  }

  /**
   * Always read from the context — never cached and never assumed. `AudioContext.state`
   * flips on its own schedule (`resume()` may settle on a later task), so a caller that
   * wants to know has to ask, which is why this is a read and not a stored field.
   */
  private readState(): AudioState {
    const context = this.context;
    if (context === null) return 'unavailable';
    try {
      const raw = context.state;
      if (raw === 'running') return 'running';
      if (raw === 'suspended') return 'suspended';
      return 'unavailable';
    } catch {
      return 'unavailable';
    }
  }

  /** The last cue that actually reached a voice — diagnostics only (§37). */
  get lastCue(): AudioCueId | null {
    return this.lastPlayedCue;
  }

  /**
   * Build the graph: every §32.2 bus as a gain into `master` into `destination`. Voices
   * are *not* created here — a bus that never plays allocates nothing (see `acquireVoice`).
   */
  init(): boolean {
    if (this.context !== null) return true;
    let context: AudioContextLike | null = null;
    try {
      context = this.factory();
    } catch {
      context = null;
    }
    if (context === null) return false;

    const createdGains: GainNodeLike[] = [];
    let createdLimiter: DynamicsCompressorNodeLike | null = null;
    try {
      const master = context.createGain();
      createdGains.push(master);
      master.gain.setValueAtTime(AUDIO_BUS_LEVELS.master, context.currentTime);
      let masterDest: AudioNodeLike = context.destination;
      if (typeof context.createDynamicsCompressor === 'function') {
        const limiter = context.createDynamicsCompressor();
        createdLimiter = limiter;
        limiter.threshold?.setValueAtTime(-3, context.currentTime);
        limiter.knee?.setValueAtTime(6, context.currentTime);
        limiter.ratio?.setValueAtTime(12, context.currentTime);
        limiter.attack?.setValueAtTime(0.002, context.currentTime);
        limiter.release?.setValueAtTime(0.12, context.currentTime);
        limiter.connect(context.destination);
        this.limiter = limiter;
        masterDest = limiter;
      }
      master.connect(masterDest);
      this.master = master;
      this.channels.clear();
      // Every bus — `master` included — is one uniform channel record, so the volume
      // path has a single shape and a disposed graph clears in one place.
      this.channels.set('master', { gain: master, level: AUDIO_BUS_LEVELS.master });
      for (const bus of AUDIO_BUSES) {
        if (bus === 'master') continue;
        const gain = context.createGain();
        createdGains.push(gain);
        const level = AUDIO_BUS_LEVELS[bus];
        gain.gain.setValueAtTime(level, context.currentTime);
        gain.connect(master);
        this.channels.set(bus, { gain, level });
      }
    } catch {
      // A hostile or broken implementation must degrade to silence, not throw into boot
      // (EC-BRN-08). Release any partially wired nodes and close the context so nothing
      // leaks, leaving the port as a null object.
      for (const gain of createdGains) {
        try {
          gain.disconnect();
        } catch {
          // Already disconnected or hostile node: keep cleaning up.
        }
      }
      if (createdLimiter !== null) {
        try {
          createdLimiter.disconnect();
        } catch {
          // Already disconnected or hostile node: keep cleaning up.
        }
      }
      try {
        void Promise.resolve(context.close()).catch(() => {});
      } catch {
        // Already closed (or refusing to close): still degrade to silence.
      }
      this.master = null;
      this.limiter = null;
      this.channels.clear();
      this.context = null;
      return false;
    }

    this.context = context;
    return true;
  }

  /**
   * EC-BRN-08: deliver the unlock request, once.
   *
   * `true` means the request was **delivered** — the context was already running, or
   * `resume()` accepted it — so the caller can stop watching for gestures after this one.
   * It deliberately does not promise the state has *settled*: Chrome flips `state` to
   * `running` on a later task, so a synchronous read here would report the old value and
   * make an unlocked context look unlocked-later (that is precisely what the first
   * browser check found). Read {@link state} for the engine's own answer.
   *
   * `false` means there was nothing to unlock: no context, or `resume()` refused
   * outright. A refusal is warned about once and then it is silence (EC-BRN-08's recovery
   * is "silent mode"); the caller may retry on the next gesture for free.
   */
  unlock(): boolean {
    const context = this.context;
    if (context === null) return false;
    if (this.readState() === 'running') return true;
    try {
      void Promise.resolve(context.resume()).catch(() =>
        this.warnOnce('[audio] resume refused — staying silent (EC-BRN-08)')
      );
    } catch {
      this.warnOnce('[audio] resume threw — staying silent (EC-BRN-08)');
      return false;
    }
    return true;
  }

  play(request: AudioCueRequest): void {
    const context = this.context;
    if (context === null || this.master === null) return;
    const recipe: AudioCueRecipe | undefined = AUDIO_CUE_RECIPES[request.cue];
    if (recipe === undefined) return; // unknown cue: skip, never throw

    const now = context.currentTime;
    const scale = clampUnit(request.gain ?? 1);
    // A global cue plays *at the listener* rather than on a bypass path (§32.2): one
    // code path, and an emitter that could not be resolved degrades to audible.
    const emitter = request.emitter ?? this.listenerEye ?? { x: 0, y: 0, z: 0 };
    for (const tone of recipe.tones) {
      this.playTone(recipe.bus, tone, emitter, now, scale);
    }
    if (recipe.noise !== undefined) {
      for (const burst of recipe.noise) {
        this.playNoiseBurst(recipe.bus, burst, emitter, now, scale);
      }
    }
    this.lastPlayedCue = request.cue;
  }

  setListener(listener: AudioListener): void {
    const context = this.context;
    if (context === null) return;

    const eye = listener.eye;
    const target = listener.target;
    if (
      this.listenerEye !== null &&
      this.listenerTarget !== null &&
      this.listenerEye.x === eye.x &&
      this.listenerEye.y === eye.y &&
      this.listenerEye.z === eye.z &&
      this.listenerTarget.x === target.x &&
      this.listenerTarget.y === target.y &&
      this.listenerTarget.z === target.z
    ) {
      return; // a steady camera writes nothing (the change-only rule, §33.2 rule 5's spirit)
    }
    this.listenerEye = { x: eye.x, y: eye.y, z: eye.z };
    this.listenerTarget = { x: target.x, y: target.y, z: target.z };

    const now = context.currentTime;
    const dx = target.x - eye.x;
    const dy = target.y - eye.y;
    const dz = target.z - eye.z;
    const length = Math.hypot(dx, dy, dz) || 1;
    try {
      const audioListener = context.listener;
      audioListener.positionX.setValueAtTime(eye.x, now);
      audioListener.positionY.setValueAtTime(eye.y, now);
      audioListener.positionZ.setValueAtTime(eye.z, now);
      audioListener.forwardX.setValueAtTime(dx / length, now);
      audioListener.forwardY.setValueAtTime(dy / length, now);
      audioListener.forwardZ.setValueAtTime(dz / length, now);
    } catch {
      // An engine without the AudioListener param API keeps the default listener; cues
      // still play, just centred. Never a throw on the frame path.
    }
  }

  setBusVolume(bus: AudioBusId, volume: number): void {
    const context = this.context;
    if (context === null) return;
    const channel = this.channels.get(bus);
    if (channel === undefined) return;
    // A non-finite request keeps the current level instead of muting the bus: the
    // settings seam must not be able to silence the game through a NaN.
    const next = clampUnit(
      Number.isFinite(volume) ? volume : channel.level
    );
    channel.level = next;
    try {
      channel.gain.gain.setValueAtTime(next, context.currentTime);
    } catch {
      // A refused automation write is not worth an exception on a settings path.
    }
  }

  setLoops(loops: ReadonlyArray<{ id: string; kind: 'hum' | 'hiss'; emitter: AudioPoint }>): void {
    const context = this.context;
    if (context === null || context.state !== 'running') return;
    const ambience = this.channels.get('ambience');
    if (ambience === undefined || !context.createBiquadFilter) return;

    const eye = this.listenerEye;
    const ordered = this.loopOrderScratch;
    ordered.length = 0;
    for (let i = 0; i < loops.length; i += 1) {
      ordered.push(loops[i]!);
    }
    if (eye !== null && ordered.length > 1) {
      ordered.sort((a, b) => {
        const da = (a.emitter.x - eye.x) ** 2 + (a.emitter.y - eye.y) ** 2 + (a.emitter.z - eye.z) ** 2;
        const db = (b.emitter.x - eye.x) ** 2 + (b.emitter.y - eye.y) ** 2 + (b.emitter.z - eye.z) ** 2;
        return da - db;
      });
    }
    const keptCount = Math.min(ordered.length, MAX_LOOPS);
    const wantedIds = this.loopWantedScratch;
    wantedIds.clear();
    for (let i = 0; i < keptCount; i += 1) {
      wantedIds.add(ordered[i]!.id);
    }
    const now = context.currentTime;

    for (const [id, loop] of this.activeLoops) {
      if (wantedIds.has(id)) continue;
      this.stopLoop(loop, now);
      this.activeLoops.delete(id);
    }

    for (let i = 0; i < keptCount; i += 1) {
      const entry = ordered[i]!;
      const existing = this.activeLoops.get(entry.id);
      if (existing !== undefined) {
        if (existing.kind === entry.kind) {
          try {
            existing.panner.positionX.setValueAtTime(entry.emitter.x, now);
            existing.panner.positionY.setValueAtTime(entry.emitter.y, now);
            existing.panner.positionZ.setValueAtTime(entry.emitter.z, now);
          } catch {
            /* ignore refused param writes */
          }
          continue;
        }
        this.stopLoop(existing, now);
        this.activeLoops.delete(entry.id);
      }
      const created = this.startLoop(context, ambience.gain, entry, now);
      if (created !== null) this.activeLoops.set(entry.id, created);
    }
    ordered.length = 0;
  }

  private startLoop(
    context: AudioContextLike,
    busGain: GainNodeLike,
    entry: { id: string; kind: 'hum' | 'hiss'; emitter: AudioPoint },
    now: number
  ): ActiveLoop | null {
    if (!context.createBiquadFilter) return null;
    try {
      const filter = context.createBiquadFilter();
      const gain = context.createGain();
      const panner = context.createPanner();
      panner.distanceModel = 'inverse';
      panner.refDistance = 2;
      panner.maxDistance = 30;
      panner.rolloffFactor = 1.2;
      panner.positionX.setValueAtTime(entry.emitter.x, now);
      panner.positionY.setValueAtTime(entry.emitter.y, now);
      panner.positionZ.setValueAtTime(entry.emitter.z, now);

      const sources: Array<OscillatorNodeLike | AudioBufferSourceNodeLike> = [];
      let targetGain = 0.05;
      if (entry.kind === 'hum') {
        filter.type = 'lowpass';
        filter.frequency.setValueAtTime(220, now);
        targetGain = 0.05;
        const osc1 = context.createOscillator();
        osc1.type = 'sawtooth';
        osc1.frequency.setValueAtTime(55, now);
        const osc2 = context.createOscillator();
        osc2.type = 'sine';
        osc2.frequency.setValueAtTime(110, now);
        osc1.connect(filter);
        osc2.connect(filter);
        osc1.start(now);
        osc2.start(now);
        sources.push(osc1, osc2);
      } else {
        if (!context.createBuffer || !context.createBufferSource) return null;
        filter.type = 'bandpass';
        filter.frequency.setValueAtTime(4000, now);
        targetGain = 0.025;
        const buffer = this.ensureNoiseBuffer(context);
        if (buffer === null) return null;
        const src = context.createBufferSource();
        src.buffer = buffer;
        src.loop = true;
        src.connect(filter);
        src.start(now);
        sources.push(src);
      }

      gain.gain.setValueAtTime(0, now);
      gain.gain.linearRampToValueAtTime(targetGain, now + LOOP_FADE_SECONDS);
      filter.connect(gain);
      gain.connect(panner);
      panner.connect(busGain);
      return { id: entry.id, kind: entry.kind, gain, panner, filter, sources };
    } catch {
      return null;
    }
  }

  private disconnectLoopNodes(loop: ActiveLoop): void {
    for (const src of loop.sources) {
      try {
        src.disconnect();
      } catch {
        /* ignore already-disconnected or hostile nodes */
      }
    }
    for (const node of [loop.filter, loop.gain, loop.panner] as const) {
      try {
        node.disconnect();
      } catch {
        /* ignore already-disconnected or hostile nodes */
      }
    }
  }

  private stopLoop(loop: ActiveLoop, now: number, immediate = false): void {
    try {
      if (immediate) {
        for (const src of loop.sources) {
          try {
            src.stop(now);
          } catch {
            /* ignore already-stopped or hostile nodes */
          }
        }
        this.disconnectLoopNodes(loop);
      } else {
        loop.gain.gain.cancelScheduledValues(now);
        loop.gain.gain.setValueAtTime(loop.gain.gain.value, now);
        loop.gain.gain.linearRampToValueAtTime(0, now + LOOP_FADE_SECONDS);
        for (const src of loop.sources) src.stop(now + LOOP_FADE_SECONDS);

        // Defer disconnect until fade-out finishes so audio never cuts off with a hard click.
        let cleaned = false;
        let timer: ReturnType<typeof setTimeout> | null = null;
        const cleanup = (): void => {
          if (cleaned) return;
          cleaned = true;
          if (timer !== null) {
            clearTimeout(timer);
            this.pendingLoopCleanups.delete(timer);
            timer = null;
          }
          this.disconnectLoopNodes(loop);
        };
        const primary = loop.sources[0];
        if (primary !== undefined) {
          try {
            primary.onended = cleanup;
          } catch {
            /* ignore fakes lacking writable onended */
          }
        }
        timer = setTimeout(cleanup, (LOOP_FADE_SECONDS + 0.05) * 1000);
        this.pendingLoopCleanups.set(timer, cleanup);
      }
    } catch {
      /* ignore already-stopped or hostile nodes */
    }
  }

  dispose(): void {
    const context = this.context;
    if (context === null) return;
    const now = context.currentTime;
    for (const [timer, cleanup] of this.pendingLoopCleanups) {
      clearTimeout(timer);
      this.pendingLoopCleanups.delete(timer);
      cleanup();
    }
    for (const loop of this.activeLoops.values()) this.stopLoop(loop, now, true);
    this.activeLoops.clear();
    for (const pool of this.pools.values()) {
      for (const voice of pool) {
        if (voice.pendingTypeTimer !== null) {
          clearTimeout(voice.pendingTypeTimer);
          voice.pendingTypeTimer = null;
        }
        try {
          voice.oscillator.stop(now);
        } catch {
          /* ignore already-stopped or hostile nodes */
        }
        for (const node of [voice.oscillator, voice.gain, voice.panner] as const) {
          try {
            node.disconnect();
          } catch {
            /* ignore already-disconnected or hostile nodes */
          }
        }
      }
    }
    for (const channel of this.channels.values()) {
      try {
        channel.gain.disconnect();
      } catch {
        /* ignore already-disconnected or hostile nodes */
      }
    }
    if (this.limiter !== null) {
      try {
        this.limiter.disconnect();
      } catch {
        /* ignore already-disconnected or hostile nodes */
      }
      this.limiter = null;
    }
    this.noiseBuffer = null;
    this.context = null;
    this.master = null;
    this.channels.clear();
    this.pools.clear();
    this.loopOrderScratch.length = 0;
    this.loopWantedScratch.clear();
    this.listenerEye = null;
    this.listenerTarget = null;
    try {
      void Promise.resolve(context.close()).catch(() => {});
    } catch {
      // Already closed (or never really open): nothing to release.
    }
  }

  // --- internals -----------------------------------------------------------------

  private ensureNoiseBuffer(context: AudioContextLike): AudioBufferLike | null {
    if (this.noiseBuffer !== null) return this.noiseBuffer;
    if (!context.createBuffer || !context.createBufferSource) return null;
    try {
      const sampleRate = context.sampleRate ?? 48000;
      const buffer = context.createBuffer(1, sampleRate, sampleRate);
      fillDeterministicNoise(buffer.getChannelData(0));
      this.noiseBuffer = buffer;
      return buffer;
    } catch {
      return null;
    }
  }

  /**
   * Optional physical noise transient layer (gunfire crack/body/tail/tink, reload scrape,
   * shatter, explosion). Gated on `createBuffer`/`createBufferSource`/`createBiquadFilter`
   * so oscillator-only test fakes never break and the pooled oscillator cap is untouched.
   */
  private playNoiseBurst(
    bus: AudioBusId,
    burst: AudioNoiseBurst,
    emitter: AudioPoint,
    now: number,
    scale: number
  ): void {
    const context = this.context;
    const channel = this.channels.get(bus);
    if (
      context === null ||
      channel === undefined ||
      !context.createBuffer ||
      !context.createBufferSource ||
      !context.createBiquadFilter
    ) {
      return;
    }
    const buffer = this.ensureNoiseBuffer(context);
    if (buffer === null) return;

    const createdNodes: AudioNodeLike[] = [];
    try {
      const src = context.createBufferSource();
      createdNodes.push(src);
      src.buffer = buffer;
      src.loop = true;

      const filter = context.createBiquadFilter();
      createdNodes.push(filter);
      filter.type = burst.filterType;

      const gain = context.createGain();
      createdNodes.push(gain);

      const panner = context.createPanner();
      createdNodes.push(panner);
      panner.panningModel = 'equalpower';
      panner.distanceModel = 'inverse';
      panner.refDistance = PANNER_REF_DISTANCE;
      panner.maxDistance = PANNER_MAX_DISTANCE;
      panner.rolloffFactor = 1;

      const start = now + Math.max(burst.startSeconds, 0);
      const attackEnd = start + Math.max(burst.attackSeconds, 0);
      const holdEnd = attackEnd + Math.max(burst.holdSeconds, 0);
      const end = holdEnd + Math.max(burst.releaseSeconds, 0);
      const peak = clampUnit(burst.gain * scale);

      filter.frequency.setValueAtTime(Math.max(burst.frequency, MIN_FREQUENCY_HZ), start);
      if (burst.endFrequency !== undefined) {
        filter.frequency.exponentialRampToValueAtTime(
          Math.max(burst.endFrequency, MIN_FREQUENCY_HZ),
          end
        );
      }
      if (burst.q !== undefined && filter.Q !== undefined) {
        filter.Q.setValueAtTime(Math.max(burst.q, 0.1), start);
      }

      gain.gain.setValueAtTime(0, start);
      gain.gain.linearRampToValueAtTime(peak, attackEnd);
      gain.gain.setValueAtTime(peak, holdEnd);
      gain.gain.linearRampToValueAtTime(0, end);

      this.placePanner(panner, emitter, start);
      src.connect(filter);
      filter.connect(gain);
      gain.connect(panner);
      panner.connect(channel.gain);
      let cleaned = false;
      const cleanup = (): void => {
        if (cleaned) return;
        cleaned = true;
        for (const node of createdNodes) {
          try {
            node.disconnect();
          } catch {
            // Ignore hostile or already-disconnected nodes.
          }
        }
      };
      try {
        src.onended = cleanup;
      } catch {
        // Ignore fakes lacking writable onended.
      }
      src.start(start);
      src.stop(end + 0.01);
    } catch {
      for (const node of createdNodes) {
        try {
          node.disconnect();
        } catch {
          // Ignore hostile or already-disconnected nodes.
        }
      }
    }
  }

  private playTone(
    bus: AudioBusId,
    tone: AudioTone,
    emitter: AudioPoint,
    now: number,
    scale: number
  ): void {
    const context = this.context;
    if (context === null) return;
    const acquired = this.acquireVoice(bus, context, now);
    if (acquired === null) return;
    const { voice, faded } = acquired;

    const requestedStart = now + Math.max(tone.startSeconds, 0);
    // When a voice was stolen with a fade-out ramp ending at `now + STEAL_FADE_SECONDS`,
    // start the replacement at or after that point so the fade completes click-free.
    const start = faded ? Math.max(requestedStart, now + STEAL_FADE_SECONDS) : requestedStart;
    const attackEnd = start + Math.max(tone.attackSeconds, 0);
    const holdEnd = attackEnd + Math.max(tone.holdSeconds, 0);
    const end = holdEnd + Math.max(tone.releaseSeconds, 0);

    // When stolen, the old envelope was cancelled and faded out — track *this* envelope's end
    // so a stolen long cue does not leave dead busy time behind.
    voice.freeAt = faded ? end : Math.max(voice.freeAt, end);

    if (voice.pendingTypeTimer !== null) {
      clearTimeout(voice.pendingTypeTimer);
      voice.pendingTypeTimer = null;
    }

    try {
      if (faded && voice.oscillator.type !== tone.waveform) {
        const targetType = tone.waveform;
        voice.pendingTypeTimer = setTimeout(() => {
          voice.pendingTypeTimer = null;
          if (this.context === null) return;
          try {
            voice.oscillator.type = targetType;
          } catch {
            // Ignore hostile or disposed oscillator.
          }
        }, STEAL_FADE_SECONDS * 1000);
      } else {
        voice.oscillator.type = tone.waveform;
      }

      const frequency = voice.oscillator.frequency;
      frequency.cancelScheduledValues(start);
      frequency.setValueAtTime(Math.max(tone.frequency, MIN_FREQUENCY_HZ), start);
      if (tone.endFrequency !== undefined) {
        // A glide, so a servo slides rather than stepping (exponential reads as pitch).
        frequency.exponentialRampToValueAtTime(
          Math.max(tone.endFrequency, MIN_FREQUENCY_HZ),
          end
        );
      }

      const gain = voice.gain.gain;
      const peak = clampUnit(tone.gain * scale);
      // `fadeOut()` already cleared events >= `now` and scheduled the ramp to 0 at
      // `now + STEAL_FADE_SECONDS`; calling `cancelScheduledValues(start)` when `start`
      // equals the fade end would cancel that ramp (W3C spec cancels >= startTime).
      if (!faded) {
        gain.cancelScheduledValues(start);
      }
      gain.setValueAtTime(0, start);
      gain.linearRampToValueAtTime(peak, attackEnd);
      gain.setValueAtTime(peak, holdEnd);
      gain.linearRampToValueAtTime(0, end);

      this.placePanner(voice.panner, emitter, start);
    } catch {
      // A hostile node degrades this cue to silence; the rest of the bus keeps working.
      voice.freeAt = now;
    }
  }

  /**
   * A free voice if one exists, else a new one up to the cap, else the longest-idle
   * voice stolen with a fade. Deterministic in every branch: the same input script
   * always picks the same voice (EC-MAN-12's determinism, applied to presentation).
   */
  private acquireVoice(
    bus: AudioBusId,
    context: AudioContextLike,
    now: number
  ): { readonly voice: BusVoice; readonly faded: boolean } | null {
    let pool = this.pools.get(bus);
    if (pool === undefined) {
      pool = [];
      this.pools.set(bus, pool);
    }

    for (const voice of pool) {
      if (voice.freeAt <= now) return { voice, faded: false };
    }

    if (pool.length < MAX_VOICES_PER_BUS) {
      const created = this.createVoice(bus, context);
      if (created === null) return null;
      pool.push(created);
      return { voice: created, faded: false };
    }

    let victim = pool[0];
    if (victim === undefined) return null; // unreachable while the cap is positive
    for (const voice of pool) {
      if (voice.freeAt < victim.freeAt) victim = voice;
    }
    return { voice: victim, faded: this.fadeOut(victim, now) };
  }

  private createVoice(bus: AudioBusId, context: AudioContextLike): BusVoice | null {
    const channel = this.channels.get(bus);
    if (channel === undefined) return null;
    const createdNodes: AudioNodeLike[] = [];
    try {
      const oscillator = context.createOscillator();
      createdNodes.push(oscillator);
      const gain = context.createGain();
      createdNodes.push(gain);
      const panner = context.createPanner();
      createdNodes.push(panner);
      panner.panningModel = 'equalpower';
      panner.distanceModel = 'inverse';
      panner.refDistance = PANNER_REF_DISTANCE;
      panner.maxDistance = PANNER_MAX_DISTANCE;
      panner.rolloffFactor = 1;
      gain.gain.setValueAtTime(0, context.currentTime);
      oscillator.connect(gain);
      gain.connect(panner);
      panner.connect(channel.gain);
      // Started once, at silence: from here on the voice is only ever re-enveloped, which
      // is what makes a steady state allocation-free (§32.2 node pooling).
      oscillator.start(context.currentTime);
      return { oscillator, gain, panner, freeAt: 0, pendingTypeTimer: null };
    } catch {
      for (const node of createdNodes) {
        try {
          node.disconnect();
        } catch {
          // Already disconnected or hostile node: keep cleaning up.
        }
      }
      return null;
    }
  }

  /** Fade a stolen voice to silence so the steal itself cannot produce a click. */
  private fadeOut(voice: BusVoice, now: number): boolean {
    try {
      const gain = voice.gain.gain;
      gain.cancelScheduledValues(now);
      gain.setValueAtTime(clampUnit(gain.value), now);
      gain.linearRampToValueAtTime(0, now + STEAL_FADE_SECONDS);
      return true;
    } catch {
      // If even the fade fails the voice is simply reused; the envelope rewrite follows.
      return false;
    }
  }

  private placePanner(panner: PannerNodeLike, point: AudioPoint, when: number): void {
    panner.positionX.setValueAtTime(point.x, when);
    panner.positionY.setValueAtTime(point.y, when);
    panner.positionZ.setValueAtTime(point.z, when);
  }

  /** One latched warning: EC-BRN-08's "no error spam" for a caller that retries. */
  private warnOnce(message: string): void {
    if (this.warned) return;
    this.warned = true;
    console.warn(message);
  }
}

/**
 * The null object EC-BRN-08 names. It reports `unavailable` and does nothing, which is
 * what makes audio genuinely optional: the composition can hand this to the feedback
 * composer when a browser has no Web Audio at all (or when a build wants silence), and
 * every caller stays identical — no branch at the call site, no error path to test.
 */
export class SilentAudioBus implements AudioPort {
  readonly kind = 'silent';

  get state(): AudioState {
    return 'unavailable';
  }

  init(): boolean {
    return false;
  }

  unlock(): boolean {
    return false;
  }

  play(_request: AudioCueRequest): void {}

  setListener(_listener: AudioListener): void {}

  setBusVolume(_bus: AudioBusId, _volume: number): void {}

  dispose(): void {}
}
