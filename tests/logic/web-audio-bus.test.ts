import { describe, expect, it, vi } from 'vitest';

import {
  AUDIO_CUE_RECIPES,
  MAX_VOICES_PER_BUS,
  SilentAudioBus,
  STEAL_FADE_SECONDS,
  WebAudioBus
} from '../../src/adapters/web-audio-bus.ts';

/**
 * TEST §16.8 / §9 — the L4 Web Audio bus (ADR-011, ARCH §32.2). The adapter's engine
 * surface is injected, so its whole contract is testable headlessly: what it builds, what
 * it refuses, and that a failure is silence rather than an exception (EC-BRN-08).
 *
 * The fake below is deliberately *hostile-capable* (its factory can throw, its resume can
 * reject) because the interesting half of this adapter is what it does when the engine
 * says no.
 */

type ParamEvent = {
  readonly kind: 'set' | 'linear' | 'exponential' | 'cancel';
  readonly value: number;
  readonly time: number;
};

/**
 * A stand-in `AudioParam`. Ramps record the value they ramp *to* and pretend the param
 * arrives there immediately — enough to assert what was scheduled, and deliberately not a
 * curve evaluator (the adapter's scheduling is what is under test, not Web Audio's).
 */
class FakeParam {
  value = 0;
  readonly events: ParamEvent[] = [];

  setValueAtTime(value: number, time: number): FakeParam {
    this.value = value;
    this.events.push({ kind: 'set', value, time });
    return this;
  }

  linearRampToValueAtTime(value: number, time: number): FakeParam {
    this.value = value;
    this.events.push({ kind: 'linear', value, time });
    return this;
  }

  exponentialRampToValueAtTime(value: number, time: number): FakeParam {
    this.value = value;
    this.events.push({ kind: 'exponential', value, time });
    return this;
  }

  cancelScheduledValues(time: number): FakeParam {
    // Match the W3C Web Audio spec: cancel scheduled changes with time >= startTime.
    for (let index = this.events.length - 1; index >= 0; index -= 1) {
      const event = this.events[index];
      if (event !== undefined && event.kind !== 'cancel' && event.time >= time) {
        this.events.splice(index, 1);
      }
    }
    this.events.push({ kind: 'cancel', value: 0, time });
    return this;
  }
}

class FakeNode {
  /** Outgoing connections, so the graph's shape can be asserted from the source side. */
  readonly connects: FakeNode[] = [];
  disconnectCalls = 0;
  disconnectThrows = false;

  connect(destination: FakeNode): FakeNode {
    this.connects.push(destination);
    return destination;
  }

  disconnect(): void {
    this.disconnectCalls += 1;
    if (this.disconnectThrows) throw new Error('disconnect failed');
  }
}

class FakeGain extends FakeNode {
  readonly gain = new FakeParam();
}

class FakeOscillator extends FakeNode {
  type = 'sine';
  readonly frequency = new FakeParam();
  startCalls = 0;
  stopCalls = 0;
  startThrows = false;

  start(): void {
    this.startCalls += 1;
    if (this.startThrows) throw new Error('start failed');
  }

  stop(): void {
    this.stopCalls += 1;
  }
}

class FakePanner extends FakeNode {
  panningModel = 'equalpower';
  distanceModel = 'inverse';
  refDistance = 1;
  maxDistance = 10000;
  rolloffFactor = 1;
  readonly positionX = new FakeParam();
  readonly positionY = new FakeParam();
  readonly positionZ = new FakeParam();
}

class FakeFilter extends FakeNode {
  type = 'lowpass';
  readonly frequency = new FakeParam();
}

class FakeBufferSource extends FakeNode {
  buffer: { getChannelData(channel: number): Float32Array } | null = null;
  loop = false;
  onended: (() => void) | null = null;
  startCalls = 0;
  stopCalls = 0;

  start(): void {
    this.startCalls += 1;
  }

  stop(): void {
    this.stopCalls += 1;
  }
}

class FakeCompressor extends FakeNode {
  readonly threshold = new FakeParam();
  readonly knee = new FakeParam();
  readonly ratio = new FakeParam();
  readonly attack = new FakeParam();
  readonly release = new FakeParam();
}

interface ContextOptions {
  readonly state?: string;
  readonly resume?: 'resolve' | 'reject';
  readonly gainThrows?: boolean;
  readonly gainFailAfter?: number;
  readonly closeThrows?: boolean;
  readonly pannerFailCount?: number;
  readonly oscStartFailCount?: number;
  readonly oscDisconnectThrows?: boolean;
  readonly withCompressor?: boolean;
}

class FakeAudioContext {
  currentTime = 0;
  sampleRate = 48000;
  state: string;
  readonly destination = new FakeNode();
  readonly listener: {
    readonly positionX: FakeParam;
    readonly positionY: FakeParam;
    readonly positionZ: FakeParam;
    readonly forwardX: FakeParam;
    readonly forwardY: FakeParam;
    readonly forwardZ: FakeParam;
  };
  readonly listenerParams: FakeParam[];
  readonly gains: FakeGain[] = [];
  readonly oscillators: FakeOscillator[] = [];
  readonly panners: FakePanner[] = [];
  readonly filters: FakeFilter[] = [];
  readonly bufferSources: FakeBufferSource[] = [];
  readonly compressors: FakeCompressor[] = [];
  resumeCalls = 0;
  closeCalls = 0;
  private remainingPannerFails: number;
  private remainingOscStartFails: number;
  private readonly options: ContextOptions;
  createDynamicsCompressor?: () => FakeCompressor;

  constructor(options: ContextOptions = {}) {
    this.options = options;
    this.remainingPannerFails = options.pannerFailCount ?? 0;
    this.remainingOscStartFails = options.oscStartFailCount ?? 0;
    this.state = options.state ?? 'suspended';
    if (options.withCompressor === true) {
      this.createDynamicsCompressor = () => {
        const compressor = new FakeCompressor();
        this.compressors.push(compressor);
        return compressor;
      };
    }
    const positionX = new FakeParam();
    const positionY = new FakeParam();
    const positionZ = new FakeParam();
    const forwardX = new FakeParam();
    const forwardY = new FakeParam();
    const forwardZ = new FakeParam();
    this.listener = { positionX, positionY, positionZ, forwardX, forwardY, forwardZ };
    this.listenerParams = [positionX, positionY, positionZ, forwardX, forwardY, forwardZ];
  }

  createGain(): FakeGain {
    if (
      this.options.gainThrows === true ||
      (this.options.gainFailAfter !== undefined && this.gains.length >= this.options.gainFailAfter)
    ) {
      throw new Error('no gain for you');
    }
    const gain = new FakeGain();
    this.gains.push(gain);
    return gain;
  }

  createOscillator(): FakeOscillator {
    const oscillator = new FakeOscillator();
    if (this.remainingOscStartFails > 0) {
      this.remainingOscStartFails -= 1;
      oscillator.startThrows = true;
    }
    if (this.options.oscDisconnectThrows === true) {
      oscillator.disconnectThrows = true;
    }
    this.oscillators.push(oscillator);
    return oscillator;
  }

  createPanner(): FakePanner {
    if (this.remainingPannerFails > 0) {
      this.remainingPannerFails -= 1;
      throw new Error('no panner for you');
    }
    const panner = new FakePanner();
    this.panners.push(panner);
    return panner;
  }

  createBiquadFilter(): FakeFilter {
    const filter = new FakeFilter();
    this.filters.push(filter);
    return filter;
  }

  createBuffer(_channels: number, length: number, _sampleRate: number): { getChannelData: () => Float32Array } {
    const data = new Float32Array(length);
    return { getChannelData: () => data };
  }

  createBufferSource(): FakeBufferSource {
    const source = new FakeBufferSource();
    this.bufferSources.push(source);
    return source;
  }

  resume(): Promise<void> {
    this.resumeCalls += 1;
    if (this.options.resume === 'reject') return Promise.reject(new Error('NotAllowedError'));
    return Promise.resolve();
  }

  close(): Promise<void> {
    this.closeCalls += 1;
    if (this.options.closeThrows === true) throw new Error('close failed');
    this.state = 'closed';
    return Promise.resolve();
  }
}

function busOver(context: FakeAudioContext): WebAudioBus {
  return new WebAudioBus({ contextFactory: () => context });
}

function gainAt(context: FakeAudioContext, index: number): FakeGain {
  const gain = context.gains[index];
  if (gain === undefined) throw new Error(`no gain node ${index}`);
  return gain;
}

function lastPanner(context: FakeAudioContext): FakePanner {
  const panner = context.panners.at(-1);
  if (panner === undefined) throw new Error('no panner was created');
  return panner;
}

/** Automation events scheduled across every listener param. */
function listenerWrites(context: FakeAudioContext): number {
  return context.listenerParams.reduce((total, param) => total + param.events.length, 0);
}

/** Gains that were faded to zero over exactly the steal fade — i.e. a voice was stolen. */
function stealFades(context: FakeAudioContext): number {
  return context.gains.filter((gain) =>
    gain.gain.events.some(
      (event) => event.kind === 'linear' && event.value === 0 && event.time === STEAL_FADE_SECONDS
    )
  ).length;
}

describe('WebAudioBus — the §32.2 graph', () => {
  it('builds every authored bus into master into the destination, once', () => {
    const context = new FakeAudioContext();
    const bus = busOver(context);

    expect(bus.kind).toBe('web-audio');
    expect(bus.state).toBe('unavailable'); // no context until init (lazy by construction)
    expect(bus.init()).toBe(true);

    // Five buses (§32.2's table) — master plus the four submixes.
    expect(context.gains.length).toBe(5);
    expect(gainAt(context, 0).connects).toEqual([context.destination]);
    for (const index of [1, 2, 3, 4]) {
      expect(gainAt(context, index).connects).toEqual([gainAt(context, 0)]);
    }

    // Idempotent: a second boot neither rebuilds the graph nor leaks nodes.
    expect(bus.init()).toBe(true);
    expect(context.gains.length).toBe(5);
  });

  it('clamps bus volumes and keeps the current level for a non-finite request', () => {
    const context = new FakeAudioContext();
    const bus = busOver(context);
    bus.init();

    bus.setBusVolume('sfx', 2);
    expect(gainAt(context, 2).gain.value).toBe(1); // sfx is the third bus built (master, music, sfx)
    bus.setBusVolume('sfx', -3);
    expect(gainAt(context, 2).gain.value).toBe(0);
    bus.setBusVolume('sfx', Number.NaN);
    expect(gainAt(context, 2).gain.value).toBe(0); // unchanged, not muted to something new
    bus.setBusVolume('master', 0.25);
    expect(gainAt(context, 0).gain.value).toBe(0.25);

    // Before init nothing has a graph to write to; that must not throw.
    const cold = busOver(new FakeAudioContext());
    expect(() => cold.setBusVolume('ui', 0.5)).not.toThrow();
  });

  it('creates no voices until a cue plays, then reuses them forever (§32.2 pooling)', () => {
    const context = new FakeAudioContext();
    const bus = busOver(context);
    bus.init();
    expect(context.oscillators.length).toBe(0); // a bus that never plays allocates nothing

    bus.play({ cue: 'attach-click', emitter: null });
    expect(context.oscillators.length).toBe(2); // the recipe's click + body
    expect(context.oscillators.every((oscillator) => oscillator.startCalls === 1)).toBe(true);
    expect(bus.lastCue).toBe('attach-click');

    // Past the envelope the voices are free again, so the same cue allocates nothing new.
    context.currentTime = 1;
    bus.play({ cue: 'attach-click', emitter: null });
    expect(context.oscillators.length).toBe(2);
    expect(context.oscillators.every((oscillator) => oscillator.startCalls === 1)).toBe(true);
  });

  it('caps a bus and steals its longest-idle voice with a fade, never unbounded', () => {
    const context = new FakeAudioContext();
    const bus = busOver(context);
    bus.init();

    // Each play of the two-tone click wants two voices; four plays at the same instant
    // exhaust the cap, so the pool stops growing and starts stealing.
    for (let play = 0; play < 4; play += 1) bus.play({ cue: 'attach-click', emitter: null });

    expect(context.oscillators.length).toBe(MAX_VOICES_PER_BUS);
    expect(context.oscillators.every((oscillator) => oscillator.startCalls === 1)).toBe(true);
    expect(stealFades(context)).toBeGreaterThan(0);
  });

  it('preserves the steal fade and starts the replacement tone after STEAL_FADE_SECONDS', () => {
    const context = new FakeAudioContext();
    const bus = busOver(context);
    bus.init();

    context.currentTime = 0.5;
    // Two plays of `attach-click` (2 tones each) fill 3 voices and steal voice 0 on tone 1.
    // Then a third play steals at `now = 0.5` with `startSeconds = 0` on tone 0.
    bus.play({ cue: 'attach-click', emitter: null });
    bus.play({ cue: 'attach-click', emitter: null });
    bus.play({ cue: 'attach-click', emitter: null });

    const fadeEnd = 0.5 + STEAL_FADE_SECONDS;
    const fadedGains = context.gains.filter((gain) =>
      gain.gain.events.some(
        (event) => event.kind === 'linear' && event.value === 0 && event.time === fadeEnd
      )
    );
    expect(fadedGains.length).toBeGreaterThan(0);

    for (const gain of fadedGains) {
      const fadeIndex = gain.gain.events.findIndex(
        (event) => event.kind === 'linear' && event.value === 0 && event.time === fadeEnd
      );
      expect(fadeIndex).toBeGreaterThanOrEqual(0);
      const nextSet = gain.gain.events
        .slice(fadeIndex + 1)
        .find((event) => event.kind === 'set' && event.value === 0);
      expect(nextSet).toBeDefined();
      expect(nextSet!.time).toBeGreaterThanOrEqual(fadeEnd);

      // Every parameter-change event after the steal fade must stay monotonic in time.
      const scheduled = gain.gain.events.filter((event) => event.kind !== 'cancel');
      for (let index = 1; index < scheduled.length; index += 1) {
        expect(scheduled[index]!.time).toBeGreaterThanOrEqual(scheduled[index - 1]!.time);
      }
    }
  });

  it('exponential-ramps a glide so a servo slides rather than steps', () => {
    const context = new FakeAudioContext();
    const bus = busOver(context);
    bus.init();
    bus.play({ cue: 'machine-start', emitter: null });

    const gliding = context.oscillators.filter((oscillator) =>
      oscillator.frequency.events.some((event) => event.kind === 'exponential')
    );
    expect(gliding.length).toBe(1); // only the authored slide, not the steady confirm tone
    for (const oscillator of gliding) {
      for (const event of oscillator.frequency.events) {
        const value = event.kind === 'cancel' ? 1 : event.value;
        expect(value).toBeGreaterThan(0); // exponential ramps require a positive target
      }
    }
  });
});

describe('WebAudioBus — placement (§32.2 positional emitters)', () => {
  it('tracks the listener from the camera pose and only writes when it moves', () => {
    const context = new FakeAudioContext();
    const bus = busOver(context);
    bus.init();

    bus.setListener({ eye: { x: 10, y: 2, z: 3 }, target: { x: 10, y: 2, z: 2 } });
    expect(context.listener.positionX.value).toBe(10);
    expect(context.listener.positionZ.value).toBe(3);
    expect(context.listener.forwardZ.value).toBeCloseTo(-1, 6);
    expect(context.listener.forwardY.value).toBeCloseTo(0, 6);

    const writes = listenerWrites(context);
    expect(writes).toBeGreaterThan(0);
    bus.setListener({ eye: { x: 10, y: 2, z: 3 }, target: { x: 10, y: 2, z: 2 } });
    expect(listenerWrites(context)).toBe(writes); // a steady camera writes nothing

    bus.setListener({ eye: { x: 11, y: 2, z: 3 }, target: { x: 11, y: 2, z: 3.5 } });
    expect(context.listener.positionX.value).toBe(11);
    expect(context.listener.forwardZ.value).toBeCloseTo(1, 6);

    // Before init there is no listener to move; that must not throw.
    const cold = busOver(new FakeAudioContext());
    expect(() =>
      cold.setListener({ eye: { x: 0, y: 0, z: 0 }, target: { x: 0, y: 0, z: 1 } })
    ).not.toThrow();
  });

  it('places a positional cue at its emitter and a global cue at the listener', () => {
    const context = new FakeAudioContext();
    const bus = busOver(context);
    bus.init();
    bus.setListener({ eye: { x: 11, y: 2, z: 3 }, target: { x: 11, y: 2, z: 2 } });

    bus.play({ cue: 'detach', emitter: { x: 1, y: 2, z: 3 } });
    const positional = lastPanner(context);
    expect(positional.positionX.value).toBe(1);
    expect(positional.positionZ.value).toBe(3);
    expect(positional.distanceModel).toBe('inverse'); // machinery falls off with distance
    expect(positional.refDistance).toBeGreaterThan(0);

    bus.play({ cue: 'attach-click', emitter: null });
    const global = lastPanner(context);
    expect(global.positionX.value).toBe(11); // global == at the listener, one code path
    expect(global.positionZ.value).toBe(3);
  });
});

describe('WebAudioBus — unlock and failure (EC-BRN-08)', () => {
  it('delivers the unlock on the first request, and reads the state live', () => {
    const context = new FakeAudioContext({ state: 'suspended' });
    const bus = busOver(context);
    bus.init();
    expect(bus.state).toBe('suspended');

    // Delivered on the first gesture — the caller must not need a second one just because
    // Chrome settles `state` on a later task (the first browser check caught exactly that).
    expect(bus.unlock()).toBe(true);
    expect(context.resumeCalls).toBe(1);
    expect(bus.state).toBe('suspended'); // the engine has not settled yet

    context.state = 'running';
    expect(bus.state).toBe('running'); // live read, not a cached guess
    expect(bus.unlock()).toBe(true);
    expect(context.resumeCalls).toBe(1); // already running: never a redundant resume
  });

  it('warns at most once when a resume is refused, so a retry cannot spam the console', async () => {
    const context = new FakeAudioContext({ resume: 'reject' });
    const bus = busOver(context);
    bus.init();

    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      // The call is accepted (so the gesture is not wasted) and refused asynchronously: the
      // bus says so exactly once and then stays quiet — EC-BRN-08's silent mode, no flood.
      expect(bus.unlock()).toBe(true);
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(bus.state).toBe('suspended');
      expect(bus.unlock()).toBe(true);
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(warn).toHaveBeenCalledTimes(1);
    } finally {
      warn.mockRestore();
    }
  });

  it('degrades a hostile context to silence instead of throwing into boot', () => {
    const hostile = new FakeAudioContext({ gainThrows: true });
    const bus = busOver(hostile);
    expect(bus.init()).toBe(false);
    expect(hostile.closeCalls).toBe(1);
    expect(bus.state).toBe('unavailable');
    expect(() => {
      bus.play({ cue: 'completion', emitter: null });
      bus.setListener({ eye: { x: 0, y: 0, z: 0 }, target: { x: 0, y: 0, z: 1 } });
      bus.setBusVolume('sfx', 1);
      bus.unlock();
      bus.dispose();
    }).not.toThrow();
    expect(bus.lastCue).toBeNull();
  });

  it('disconnects created bus gains and closes the context when init fails partway', () => {
    const partial = new FakeAudioContext({ gainFailAfter: 2 });
    const healthy = new FakeAudioContext();
    const contexts = [partial, healthy];
    const bus = new WebAudioBus({ contextFactory: () => contexts.shift() ?? null });

    expect(bus.init()).toBe(false);
    expect(bus.state).toBe('unavailable');
    expect(partial.gains.length).toBe(2);
    expect(partial.gains.every((gain) => gain.disconnectCalls === 1)).toBe(true);
    expect(partial.closeCalls).toBe(1);

    // Failed init does not poison later retry against a healthy context.
    expect(bus.init()).toBe(true);
    expect(bus.state).toBe('suspended');
    expect(healthy.gains.length).toBe(5);

    // A synchronous throw from close() during partial-init rollback still degrades cleanly.
    const unclosable = new FakeAudioContext({ gainFailAfter: 1, closeThrows: true });
    const fallback = busOver(unclosable);
    expect(fallback.init()).toBe(false);
    expect(unclosable.gains.length).toBe(1);
    expect(unclosable.gains[0]!.disconnectCalls).toBe(1);
    expect(unclosable.closeCalls).toBe(1);
    expect(fallback.state).toBe('unavailable');
  });

  it('disconnects partial voice nodes when createVoice fails during creation or start', () => {
    const pannerFail = new FakeAudioContext({ pannerFailCount: 1 });
    const pannerBus = busOver(pannerFail);
    expect(pannerBus.init()).toBe(true);

    expect(() => pannerBus.play({ cue: 'dry-fire', emitter: null })).not.toThrow();
    expect(pannerFail.oscillators.length).toBe(1);
    expect(pannerFail.oscillators[0]!.disconnectCalls).toBe(1);
    // 5 bus gains (untouched) + 1 voice gain (disconnected on rollback).
    expect(pannerFail.gains.length).toBe(6);
    expect(pannerFail.gains.slice(0, 5).every((gain) => gain.disconnectCalls === 0)).toBe(true);
    expect(pannerFail.gains[5]!.disconnectCalls).toBe(1);
    expect(pannerFail.panners.length).toBe(0);

    // Failed voice is not pooled, so the next play creates and starts a clean voice.
    pannerBus.play({ cue: 'dry-fire', emitter: null });
    expect(pannerFail.oscillators.length).toBe(2);
    expect(pannerFail.oscillators[1]!.startCalls).toBe(1);
    expect(pannerFail.panners.length).toBe(1);
    expect(pannerFail.panners[0]!.disconnectCalls).toBe(0);

    // Even if oscillator.start() throws AND oscillator.disconnect() throws, gain and panner
    // still get disconnected without leaking or throwing out of play().
    const startFail = new FakeAudioContext({
      oscStartFailCount: 1,
      oscDisconnectThrows: true
    });
    const startBus = busOver(startFail);
    expect(startBus.init()).toBe(true);

    expect(() => startBus.play({ cue: 'dry-fire', emitter: null })).not.toThrow();
    expect(startFail.oscillators.length).toBe(1);
    expect(startFail.oscillators[0]!.disconnectCalls).toBe(1);
    expect(startFail.gains.length).toBe(6);
    expect(startFail.gains[5]!.disconnectCalls).toBe(1);
    expect(startFail.panners.length).toBe(1);
    expect(startFail.panners[0]!.disconnectCalls).toBe(1);

    startBus.play({ cue: 'dry-fire', emitter: null });
    expect(startFail.oscillators.length).toBe(2);
    expect(startFail.oscillators[1]!.startCalls).toBe(1);
  });

  it('is a silent null object when the browser has no Web Audio at all', () => {
    const bus = new WebAudioBus({ contextFactory: () => null });
    expect(bus.init()).toBe(false);
    expect(bus.state).toBe('unavailable');
    expect(bus.unlock()).toBe(false);
    expect(() => {
      bus.play({ cue: 'attach-click', emitter: { x: 1, y: 2, z: 3 } });
      bus.setBusVolume('master', 0.5);
      bus.dispose();
    }).not.toThrow();
    expect(bus.lastCue).toBeNull();
  });

  it('closes the context on dispose, silences itself, and tolerates a second dispose', () => {
    const context = new FakeAudioContext();
    const bus = busOver(context);
    bus.init();
    context.state = 'running';

    bus.dispose();
    expect(context.closeCalls).toBe(1);
    expect(bus.state).toBe('unavailable');

    const oscillators = context.oscillators.length;
    bus.play({ cue: 'attach-click', emitter: null });
    expect(context.oscillators.length).toBe(oscillators); // disposed means silent

    bus.dispose();
    expect(context.closeCalls).toBe(1);
  });

  it('satisfies the port as the null object the composition can inject (EC-BRN-08)', () => {
    const silent = new SilentAudioBus();
    expect(silent.kind).toBe('silent');
    expect(silent.state).toBe('unavailable');
    expect(silent.init()).toBe(false);
    expect(silent.unlock()).toBe(false);
    expect(() => {
      silent.play({ cue: 'detach', emitter: null });
      silent.setListener({ eye: { x: 0, y: 0, z: 0 }, target: { x: 0, y: 0, z: 1 } });
      silent.setBusVolume('ui', 0.4);
      silent.dispose();
    }).not.toThrow();
  });
});

describe('WebAudioBus — the authored recipes (§32.3)', () => {
  it('keeps every cue inside the budget, with envelopes the pool accounting can trust', () => {
    const entries = Object.entries(AUDIO_CUE_RECIPES);
    expect(entries.length).toBeGreaterThan(0);

    for (const [id, recipe] of entries) {
      expect(recipe.tones.length, id).toBeGreaterThan(0);
      expect(recipe.seconds, id).toBeGreaterThan(0);
      // §32.3: completion feedback is ≤1.5 s and never blocks input; no cue may exceed it.
      expect(recipe.seconds, id).toBeLessThanOrEqual(1.5);
      // `master` is the user volume, never a cue's target.
      expect(recipe.bus, id).not.toBe('master');

      for (const tone of recipe.tones) {
        expect(Number.isFinite(tone.frequency), id).toBe(true);
        expect(tone.frequency, id).toBeGreaterThan(0);
        expect(tone.gain, id).toBeGreaterThan(0);
        expect(tone.gain, id).toBeLessThanOrEqual(1);
        if (tone.endFrequency !== undefined) expect(tone.endFrequency, id).toBeGreaterThan(0);
        // A tone must finish inside the cue's declared length: `seconds` is what the voice
        // pool books the voice for, so an overrun would let a voice be reused mid-sound.
        const ends =
          tone.startSeconds + tone.attackSeconds + tone.holdSeconds + tone.releaseSeconds;
        expect(ends, id).toBeLessThanOrEqual(recipe.seconds + 1e-9);
      }
    }
  });
});

describe('WebAudioBus — machine ambience loops (PLAN-readability Task 3.2)', () => {
  it('starts oscillators for a hum, stops them on empty list, and stops all on dispose', () => {
    const context = new FakeAudioContext({ state: 'running' });
    const bus = new WebAudioBus({ contextFactory: () => context });
    expect(bus.init()).toBe(true);

    bus.setLoops([{ id: 'M1', kind: 'hum', emitter: { x: 2, y: 1, z: 3 } }]);
    expect(context.oscillators.length).toBeGreaterThanOrEqual(2);
    expect(context.oscillators.every((osc) => osc.startCalls === 1)).toBe(true);

    bus.setLoops([]);
    expect(context.oscillators.every((osc) => osc.stopCalls >= 1)).toBe(true);

    bus.setLoops([{ id: 'M2', kind: 'hiss', emitter: { x: 0, y: 1, z: 0 } }]);
    expect(context.bufferSources.length).toBe(1);
    expect(context.bufferSources[0]?.startCalls).toBe(1);

    bus.dispose();
    expect(context.bufferSources[0]?.stopCalls).toBeGreaterThanOrEqual(1);
  });
});

describe('WebAudioBus — v5.3.0 realism & new cue recipes', () => {
  const NEW_CUES = [
    'knife-slash',
    'knife-hit',
    'prop-crack',
    'prop-shatter',
    'glass-shatter',
    'explosion',
    'scope-toggle'
  ] as const;

  it('defines all 7 new cues with noise bursts finishing inside recipe.seconds (<= 1.5s)', () => {
    for (const cue of NEW_CUES) {
      const recipe = AUDIO_CUE_RECIPES[cue];
      expect(recipe, cue).toBeDefined();
      expect(recipe.seconds, cue).toBeGreaterThan(0);
      expect(recipe.seconds, cue).toBeLessThanOrEqual(1.5);
      expect(recipe.tones.length, cue).toBeGreaterThan(0);
      for (const burst of recipe.noise ?? []) {
        expect(burst.frequency, cue).toBeGreaterThan(0);
        if (burst.endFrequency !== undefined) {
          expect(burst.endFrequency, cue).toBeGreaterThan(0);
        }
        const ends =
          burst.startSeconds + burst.attackSeconds + burst.holdSeconds + burst.releaseSeconds;
        expect(ends, cue).toBeLessThanOrEqual(recipe.seconds + 1e-9);
      }
    }
    expect(AUDIO_CUE_RECIPES['scope-toggle'].bus).toBe('ui');
    expect(AUDIO_CUE_RECIPES['explosion'].bus).toBe('sfx');

    // Verify all gunfire noise layers (crack/body/tail/tink) stay inside budget & tink range.
    const gunshots = [
      'gunshot-ar',
      'gunshot-smg',
      'gunshot-dmr',
      'gunshot-sniper',
      'gunshot-shotgun',
      'gunshot-pistol'
    ] as const;
    for (const id of gunshots) {
      const recipe = AUDIO_CUE_RECIPES[id];
      expect(recipe.noise?.length, id).toBe(4);
      const tink = recipe.noise![3]!;
      expect(tink.frequency, id).toBeGreaterThanOrEqual(4200);
      expect(tink.frequency, id).toBeLessThanOrEqual(5400);
      expect(tink.startSeconds, id).toBeGreaterThanOrEqual(0.14);
      expect(tink.startSeconds, id).toBeLessThanOrEqual(0.22);
      for (const burst of recipe.noise ?? []) {
        const ends =
          burst.startSeconds + burst.attackSeconds + burst.holdSeconds + burst.releaseSeconds;
        expect(ends, id).toBeLessThanOrEqual(recipe.seconds + 1e-9);
      }
    }
  });

  it('layers gunfire noise + deterministic shell tink without exceeding MAX_VOICES_PER_BUS', () => {
    const context = new FakeAudioContext({ state: 'running' });
    const bus = busOver(context);
    expect(bus.init()).toBe(true);

    bus.play({ cue: 'gunshot-ar', emitter: { x: 1, y: 1.5, z: 2 } });
    expect(context.oscillators.length).toBe(MAX_VOICES_PER_BUS);
    expect(context.bufferSources.length).toBe(4);
    expect(context.filters.length).toBe(4);
    expect(context.bufferSources.every((src) => src.startCalls === 1 && src.stopCalls === 1)).toBe(
      true
    );

    // Reload foley adds slide-scrape noise bursts.
    const beforeReload = context.bufferSources.length;
    bus.play({ cue: 'mag-out', emitter: null });
    bus.play({ cue: 'mag-in', emitter: null });
    bus.play({ cue: 'bolt-cycle', emitter: null });
    expect(context.bufferSources.length - beforeReload).toBe(5);
    expect(context.oscillators.length).toBe(MAX_VOICES_PER_BUS);
  });

  it('produces identical deterministic noise buffers across fresh buses without Math.random()', () => {
    const randomSpy = vi.spyOn(Math, 'random').mockImplementation(() => {
      throw new Error('Math.random must not be called for deterministic audio noise');
    });
    try {
      const ctxA = new FakeAudioContext({ state: 'running' });
      const ctxB = new FakeAudioContext({ state: 'running' });
      const busA = busOver(ctxA);
      const busB = busOver(ctxB);
      busA.init();
      busB.init();

      busA.play({ cue: 'explosion', emitter: null });
      busB.play({ cue: 'explosion', emitter: null });

      const sampleA = ctxA.bufferSources[0]?.buffer?.getChannelData(0);
      const sampleB = ctxB.bufferSources[0]?.buffer?.getChannelData(0);
      expect(sampleA).toBeDefined();
      expect(sampleB).toBeDefined();
      expect(sampleA!.slice(0, 64)).toEqual(sampleB!.slice(0, 64));
      expect(randomSpy).not.toHaveBeenCalled();
    } finally {
      randomSpy.mockRestore();
    }
  });

  it('plays gunfire, reload, and all 7 new cues cleanly on an oscillator-only fake context', () => {
    const oscOnly = {
      currentTime: 0,
      state: 'running',
      destination: new FakeNode(),
      listener: {
        positionX: new FakeParam(),
        positionY: new FakeParam(),
        positionZ: new FakeParam(),
        forwardX: new FakeParam(),
        forwardY: new FakeParam(),
        forwardZ: new FakeParam()
      },
      createGain: () => new FakeGain(),
      createOscillator: () => new FakeOscillator(),
      createPanner: () => new FakePanner(),
      resume: () => Promise.resolve(),
      close: () => Promise.resolve()
    };

    const bus = new WebAudioBus({ contextFactory: () => oscOnly });
    expect(bus.init()).toBe(true);
    for (const cue of [
      'gunshot-ar',
      'gunshot-sniper',
      'mag-out',
      'mag-in',
      'bolt-cycle',
      ...NEW_CUES
    ] as const) {
      expect(() => bus.play({ cue, emitter: { x: 0, y: 1, z: 0 } }), cue).not.toThrow();
      expect(bus.lastCue).toBe(cue);
    }
  });
});

describe('WebAudioBus — leak, click, limiter & voice-steal fixes', () => {
  it('disconnects playNoiseBurst nodes once src.onended fires', () => {
    const context = new FakeAudioContext({ state: 'running' });
    const bus = busOver(context);
    expect(bus.init()).toBe(true);

    bus.play({ cue: 'knife-slash', emitter: null });
    expect(context.bufferSources.length).toBe(1);
    const src = context.bufferSources[0]!;
    const filter = context.filters[0]!;
    const panner = context.panners.at(-1)!;
    // 5 bus gains + 1 tone gain + 1 noise gain
    const noiseGain = context.gains.at(-1)!;

    expect(src.disconnectCalls).toBe(0);
    expect(filter.disconnectCalls).toBe(0);
    expect(noiseGain.disconnectCalls).toBe(0);
    expect(panner.disconnectCalls).toBe(0);

    expect(typeof src.onended).toBe('function');
    src.onended!();
    src.onended!(); // idempotent

    expect(src.disconnectCalls).toBe(1);
    expect(filter.disconnectCalls).toBe(1);
    expect(noiseGain.disconnectCalls).toBe(1);
    expect(panner.disconnectCalls).toBe(1);
    bus.dispose();
  });

  it('defers stopLoop disconnect until onended when immediate=false and cancels timers on dispose', () => {
    vi.useFakeTimers();
    try {
      const context = new FakeAudioContext({ state: 'running' });
      const bus = busOver(context);
      expect(bus.init()).toBe(true);

      bus.setLoops([{ id: 'L1', kind: 'hiss', emitter: { x: 1, y: 1, z: 1 } }]);
      const src = context.bufferSources[0]!;
      const filter = context.filters[0]!;
      const loopGain = context.gains.at(-1)!;
      const panner = context.panners[0]!;

      // Non-immediate stop must NOT cut the panner off synchronously.
      bus.setLoops([]);
      expect(panner.disconnectCalls).toBe(0);
      expect(filter.disconnectCalls).toBe(0);
      expect(loopGain.disconnectCalls).toBe(0);
      expect(src.disconnectCalls).toBe(0);
      expect(typeof src.onended).toBe('function');

      src.onended!();
      expect(panner.disconnectCalls).toBe(1);
      expect(filter.disconnectCalls).toBe(1);
      expect(loopGain.disconnectCalls).toBe(1);
      expect(src.disconnectCalls).toBe(1);

      // Start another fading loop, then dispose before onended fires: timer cancelled & nodes cleaned.
      bus.setLoops([{ id: 'L2', kind: 'hiss', emitter: { x: 2, y: 1, z: 2 } }]);
      const src2 = context.bufferSources[1]!;
      const panner2 = context.panners[1]!;
      bus.setLoops([]);
      expect(panner2.disconnectCalls).toBe(0);
      bus.dispose();
      expect(panner2.disconnectCalls).toBe(1);
      expect(src2.disconnectCalls).toBe(1);
      vi.advanceTimersByTime(1000);
      expect(panner2.disconnectCalls).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('inserts a DynamicsCompressorNode limiter between master and destination and trims blast peaks', () => {
    const context = new FakeAudioContext({ state: 'running', withCompressor: true });
    const bus = busOver(context);
    expect(bus.init()).toBe(true);

    expect(context.compressors.length).toBe(1);
    const limiter = context.compressors[0]!;
    expect(gainAt(context, 0).connects).toEqual([limiter]);
    expect(limiter.connects).toEqual([context.destination]);
    expect(limiter.threshold.value).toBe(-3);
    expect(limiter.knee.value).toBe(6);
    expect(limiter.ratio.value).toBe(12);
    expect(limiter.attack.value).toBe(0.002);
    expect(limiter.release.value).toBe(0.12);

    const explosionPeak =
      AUDIO_CUE_RECIPES.explosion.tones.reduce((s, t) => s + t.gain, 0) +
      (AUDIO_CUE_RECIPES.explosion.noise ?? []).reduce((s, n) => s + n.gain, 0);
    const arPeak =
      AUDIO_CUE_RECIPES['gunshot-ar'].tones.reduce((s, t) => s + t.gain, 0) +
      (AUDIO_CUE_RECIPES['gunshot-ar'].noise ?? []).reduce((s, n) => s + n.gain, 0);
    expect(explosionPeak).toBeLessThan(1.15);
    expect(arPeak).toBeLessThan(0.9);

    bus.dispose();
    expect(limiter.disconnectCalls).toBe(1);
  });

  it('avoids mid-fade waveform mutation and dead busy time on stolen voices, and cleans pools on dispose', () => {
    vi.useFakeTimers();
    try {
      const context = new FakeAudioContext({ state: 'running' });
      const bus = busOver(context);
      expect(bus.init()).toBe(true);

      // Fill all 3 sfx voices with a long sine/sawtooth/triangle explosion (up to 1.25 s).
      bus.play({ cue: 'explosion', emitter: null });
      expect(context.oscillators.length).toBe(MAX_VOICES_PER_BUS);
      const stolenCandidate = context.oscillators[1]!; // sawtooth, ends at ~0.50 s (shortest)
      const originalType = stolenCandidate.type;
      expect(originalType).toBe('sawtooth');

      // Steal with dry-fire (square, 0.076 s): type must NOT mutate synchronously during fade.
      context.currentTime = 0.05;
      bus.play({ cue: 'dry-fire', emitter: null });
      expect(stolenCandidate.type).toBe(originalType);

      vi.advanceTimersByTime(STEAL_FADE_SECONDS * 1000 + 2);
      expect(stolenCandidate.type).toBe('square');

      // dispose() stops & disconnects pooled oscillators, gains, panners, and all 5 bus gains.
      const pooledOscs = [...context.oscillators];
      const pooledPanners = context.panners.slice(0, MAX_VOICES_PER_BUS);
      const allGains = [...context.gains];
      bus.dispose();
      expect(pooledOscs.every((osc) => osc.stopCalls >= 1 && osc.disconnectCalls >= 1)).toBe(true);
      expect(pooledPanners.every((p) => p.disconnectCalls >= 1)).toBe(true);
      expect(allGains.slice(0, 5).every((g) => g.disconnectCalls === 1)).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });
});
