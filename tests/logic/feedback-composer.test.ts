import { describe, expect, it } from 'vitest';

import { FeedbackComposer, type FeedbackView } from '../../src/presentation/feedback-composer.ts';
import type { CarryableSnapshot } from '../../src/gameplay/manipulation-system.ts';
import type { Pose, SpinDirection } from '../../src/game-state/component-model.ts';
import type { MachineDerivedState } from '../../src/game-state/machine-graph.ts';
import type { Vec3 } from '../../src/core/vec3.ts';
import type { CarryableRenderState } from '../../src/ports/render-port.ts';
import type { AudioCueId } from '../../src/ports/audio-port.ts';
import type { FeedbackIntent } from '../../src/gameplay/feedback-model.ts';
import type {
  WeaponImpact,
  WeaponShot,
  WeaponStepResult
} from '../../src/gameplay/weapon-system.ts';
import type { WeaponClass } from '../../src/data/weapons.ts';
import { SilentAudioBus } from '../../src/adapters/web-audio-bus.ts';
import { RecordingAudioPort } from './support/recording-audio-port.ts';
import { RecordingRenderPort } from './support/recording-render-port.ts';

/**
 * TEST §9/§6 — the L4 feedback composer (ARCH §32.1). It is engine-free by design,
 * so its whole contract is testable headlessly: what pulses appear, where, and when
 * mounted parts are allowed to move (only while the machine propagates).
 */

const DT = 1 / 30;


interface FakeWorld {
  readonly snapshots: CarryableSnapshot[];
  readonly attached: Map<string, Pose>;
  readonly machineState: MachineDerivedState['state'];
  readonly spin: SpinDirection | null;
  readonly anchors: Map<string, Vec3>;
  readonly machineAnchors: Map<string, Vec3>;
  readonly warnings: MachineDerivedState['warnings'];
}

function makeWorld(
  options: {
    machineState?: MachineDerivedState['state'];
    spin?: SpinDirection | null;
    attached?: boolean;
    warnings?: MachineDerivedState['warnings'];
  } = {}
): FakeWorld {
  const attached = options.attached ?? true;
  return {
    snapshots: [
      {
        id: 'gear-a',
        center: { x: -6.2, y: 0.07, z: 1.5 },
        yaw: 0,
        halfExtents: { x: 0.3, y: 0.07, z: 0.3 },
        held: !attached,
        blocked: false
      }
    ],
    attached: attached ? new Map([['gear-a', { center: { x: -8, y: 1.2, z: 0 }, yaw: 0 }]]) : new Map(),
    machineState: options.machineState ?? 'running',
    spin: options.spin === undefined ? 'cw' : options.spin,
    anchors: new Map([['P1', { x: -8, y: 1.2, z: 0 }]]),
    machineAnchors: new Map([['P1-mesh', { x: -8, y: 1.2, z: 0 }]]),
    warnings: options.warnings ?? []
  };
}

function viewOf(world: FakeWorld): FeedbackView {
  return {
    carryables: () => world.snapshots,
    poseOf: (componentId) =>
      world.attached.get(componentId) ?? world.snapshots.find((s) => s.id === componentId) ?? null,
    attachedPoseOf: (componentId) => world.attached.get(componentId) ?? null,
    machineOf: (componentId) => (componentId === 'gear-a' ? 'P1-mesh' : null),
    machineStateOf: (machineId) => ({
      machineId,
      state: world.machineState,
      outputs: [{ nodeId: 'component:shaft-b', kind: 'rotation', value: 1, spin: world.spin }],
      nodeStates: [],
      warnings: world.warnings
    }),
    puzzleAnchorOf: (puzzleId) => world.anchors.get(puzzleId) ?? null,
    machineAnchorOf: (machineId) => world.machineAnchors.get(machineId) ?? null
  };
}

function stateOf(render: RecordingRenderPort, id: string): CarryableRenderState {
  const state = render.carryables.find((entry) => entry.id === id);
  if (!state) throw new Error(`no carryable presented for ${id}`);
  return state;
}

describe('FeedbackComposer — pulses (§32.3) and machine motion (§32.3 layer 4)', () => {
  it('pulses at the part when an attach is confirmed, then fades out', () => {
    const render = new RecordingRenderPort();
    const composer = new FeedbackComposer(render, { pulseSeconds: 1, spinRate: 4 });
    const view = viewOf(makeWorld());

    composer.update(DT, [{ kind: 'attach-confirmed', componentId: 'gear-a' }], view);
    composer.present();
    const first = render.pulses.at(-1);
    expect(first?.kind).toBe('attach');
    expect(first?.point).toEqual({ x: -8, y: 1.2, z: 0 });
    expect(first?.strength).toBeGreaterThan(0.9);

    composer.update(0.5, [], view);
    composer.present();
    const mid = render.pulses.at(-1);
    expect(mid?.strength).toBeGreaterThan(0);
    expect(mid?.strength).toBeLessThan(first?.strength ?? 0);

    composer.update(0.6, [], view);
    composer.present();
    expect(render.pulses.at(-1)).toBeNull();
  });

  it('pulses detach and completion where they belong, and skips an unknown anchor', () => {
    const render = new RecordingRenderPort();
    const composer = new FeedbackComposer(render, { pulseSeconds: 1 });

    composer.update(DT, [{ kind: 'detach-confirmed', componentId: 'gear-a' }], viewOf(makeWorld()));
    composer.present();
    expect(render.pulses.at(-1)).toMatchObject({ kind: 'detach' });

    composer.update(
      DT,
      [{ kind: 'puzzle-completed', puzzleId: 'P1', milestoneId: 'milestone/p1-first-mesh' }],
      viewOf(makeWorld())
    );
    composer.present();
    expect(render.pulses.at(-1)).toMatchObject({
      kind: 'complete',
      point: { x: -8, y: 1.2, z: 0 }
    });

    // A puzzle with no resolvable anchor produces no pulse at all — never a crash.
    const orphanRender = new RecordingRenderPort();
    const orphan = new FeedbackComposer(orphanRender, { pulseSeconds: 1 });
    orphan.update(
      DT,
      [{ kind: 'puzzle-completed', puzzleId: 'P9', milestoneId: 'milestone/unknown' }],
      viewOf(makeWorld())
    );
    orphan.present();
    expect(orphanRender.pulses.at(-1)).toBeNull();
  });

  it('presents an attached part at its canonical socket pose', () => {
    const render = new RecordingRenderPort();
    const composer = new FeedbackComposer(render);
    const view = viewOf(makeWorld());

    composer.update(DT, [], view);
    composer.present();

    const gear = stateOf(render, 'gear-a');
    expect(gear.center).toEqual({ x: -8, y: 1.2, z: 0 });
    expect(gear.halfExtents).toEqual({ x: 0.3, y: 0.07, z: 0.3 });
    expect(gear.attached).toBe(true);
    expect(gear.held).toBe(false);

    // A loose part is presented where the SM has it, with no spin at all.
    const loose = new FeedbackComposer(render);
    loose.update(DT, [], viewOf(makeWorld({ attached: false })));
    loose.present();
    const held = stateOf(render, 'gear-a');
    expect(held.center).toEqual({ x: -6.2, y: 0.07, z: 1.5 });
    expect(held.attached).toBe(false);
    expect(held.spinAngle).toBe(0);
  });

  it('advances mounted parts only while the machine actually propagates', () => {
    const render = new RecordingRenderPort();
    const composer = new FeedbackComposer(render, { spinRate: 4 });
    const running = makeWorld({ machineState: 'running' });

    composer.update(0.1, [], viewOf(running));
    composer.present();
    expect(stateOf(render, 'gear-a').spinAngle).toBeCloseTo(0.4, 6);

    composer.update(0.1, [], viewOf(running));
    composer.present();
    expect(stateOf(render, 'gear-a').spinAngle).toBeCloseTo(0.8, 6);

    // A reversed output turns the other way.
    composer.update(0.1, [], viewOf(makeWorld({ machineState: 'running', spin: 'ccw' })));
    composer.present();
    expect(stateOf(render, 'gear-a').spinAngle).toBeCloseTo(0.4, 6);

    // A machine that is not running does not move a mounted part at all…
    const idleRender = new RecordingRenderPort();
    const idle = new FeedbackComposer(idleRender, { spinRate: 4 });
    idle.update(0.1, [], viewOf(makeWorld({ machineState: 'powered' })));
    idle.present();
    expect(stateOf(idleRender, 'gear-a').spinAngle).toBe(0);

    // …and one that stops holds its phase instead of rewinding to zero.
    const frozenRender = new RecordingRenderPort();
    const frozen = new FeedbackComposer(frozenRender, { spinRate: 4 });
    frozen.update(0.1, [], viewOf(makeWorld({ machineState: 'running' })));
    frozen.update(0.1, [], viewOf(makeWorld({ machineState: 'idle' })));
    frozen.present();
    expect(stateOf(frozenRender, 'gear-a').spinAngle).toBeCloseTo(0.4, 6);
  });

  it('marks a machine that is running but over its ceiling, so it cannot read as healthy', () => {
    // Branch C's teaching: an over-fed machine still `running`, and `overpressure` is the
    // derived warning that says the run is unsafe. The renderer redlines on this flag, and
    // the flag must come from the graph — never be inferred on the presentation side.
    const overRender = new RecordingRenderPort();
    const over = new FeedbackComposer(overRender, { spinRate: 4 });
    over.update(
      0.1,
      [],
      viewOf(makeWorld({ machineState: 'running', warnings: ['overpressure'] }))
    );
    over.present();
    expect(stateOf(overRender, 'gear-a').overpressured).toBe(true);
    // Over-feed does not stop the machine: the motion is real, only the read is wrong.
    expect(stateOf(overRender, 'gear-a').spinAngle).toBeCloseTo(0.4, 6);

    // A healthy run, and a warning that is not this one, both leave the flag off.
    const healthyRender = new RecordingRenderPort();
    const healthy = new FeedbackComposer(healthyRender, { spinRate: 4 });
    healthy.update(0.1, [], viewOf(makeWorld({ machineState: 'running', warnings: ['no-source'] })));
    healthy.present();
    expect(stateOf(healthyRender, 'gear-a').overpressured).toBe(false);

    // A loose part belongs to no machine, so it is never marked.
    const looseRender = new RecordingRenderPort();
    const loose = new FeedbackComposer(looseRender, { spinRate: 4 });
    loose.update(0.1, [], viewOf(makeWorld({ attached: false, warnings: ['overpressure'] })));
    loose.present();
    expect(stateOf(looseRender, 'gear-a').overpressured).toBe(false);
  });
});

describe('FeedbackComposer — §32.3 cues on the §32.2 buses', () => {
  /** The §32.3 recipe each intent warrants, and where the pulse and cue must land. */
  const CASES: ReadonlyArray<{
    readonly label: string;
    readonly intent: FeedbackIntent;
    readonly cue: AudioCueId;
    readonly emitter: Vec3;
  }> = [
    {
      label: 'attach-confirmed → click',
      intent: { kind: 'attach-confirmed', componentId: 'gear-a' },
      cue: 'attach-click',
      emitter: { x: -8, y: 1.2, z: 0 }
    },
    {
      label: 'attach-refused → refusal',
      intent: { kind: 'attach-refused', componentId: 'gear-a', reason: 'blocked' },
      cue: 'attach-refused',
      emitter: { x: -8, y: 1.2, z: 0 }
    },
    {
      label: 'detach-confirmed → detach',
      intent: { kind: 'detach-confirmed', componentId: 'gear-a' },
      cue: 'detach',
      emitter: { x: -8, y: 1.2, z: 0 }
    },
    {
      label: 'puzzle-completed → completion',
      intent: { kind: 'puzzle-completed', puzzleId: 'P1', milestoneId: 'milestone/p1-first-mesh' },
      cue: 'completion',
      emitter: { x: -8, y: 1.2, z: 0 }
    },
    {
      label: 'machine-running → spin-up',
      intent: { kind: 'machine-running', machineId: 'P1-mesh', spin: 'cw' },
      cue: 'machine-start',
      emitter: { x: -8, y: 1.2, z: 0 }
    },
    {
      label: 'machine-idle → spin-down',
      intent: { kind: 'machine-idle', machineId: 'P1-mesh' },
      cue: 'machine-stop',
      emitter: { x: -8, y: 1.2, z: 0 }
    }
  ];

  it('plays the cue an intent warrants, at the same point as its pulse', () => {
    for (const testCase of CASES) {
      const audio = new RecordingAudioPort();
      const composer = new FeedbackComposer(new RecordingRenderPort(), {}, audio);

      composer.update(DT, [testCase.intent], viewOf(makeWorld()));

      expect(audio.cues, testCase.label).toEqual([testCase.cue]);
      expect(audio.lastRequest?.emitter, testCase.label).toEqual(testCase.emitter);
      expect(composer.lastCue, testCase.label).toBe(testCase.cue);
    }
  });

  it('stays silent for state changes that are read, not staging', () => {
    // §32.3 stages the player's actions and the machine's own edges; a puzzle stage or a
    // changed failure reason is §33's objective line, so it must not beep at the player.
    const audio = new RecordingAudioPort();
    const composer = new FeedbackComposer(new RecordingRenderPort(), {}, audio);

    composer.update(
      DT,
      [
        { kind: 'puzzle-stage', puzzleId: 'P1', state: 'InProgress' },
        { kind: 'objective-changed', puzzleId: 'P1', reasonCode: 'p1/output-spin' }
      ],
      viewOf(makeWorld())
    );

    expect(audio.requests).toEqual([]);
    expect(composer.lastCue).toBeNull();
  });

  it('is audio-optional: the same intents still render with no port, or a silent one', () => {
    // EC-BRN-08's "fully playable silent": absent audio is not a branch at the call site.
    const render = new RecordingRenderPort();
    const without = new FeedbackComposer(render);
    without.update(DT, [{ kind: 'attach-confirmed', componentId: 'gear-a' }], viewOf(makeWorld()));
    without.present();
    expect(render.pulses.at(-1)).toMatchObject({ kind: 'attach' });
    expect(without.lastCue).toBeNull();

    // …and the null object satisfies the same contract without changing the caller.
    const silent = new SilentAudioBus();
    expect(silent.init()).toBe(false);
    expect(silent.state).toBe('unavailable');
    const nulled = new FeedbackComposer(new RecordingRenderPort(), {}, silent);
    nulled.update(
      DT,
      [{ kind: 'puzzle-completed', puzzleId: 'P1', milestoneId: 'milestone/p1-first-mesh' }],
      viewOf(makeWorld())
    );
    // The composer still *chose* the cue; the silent bus simply did nothing with it.
    expect(nulled.lastCue).toBe('completion');
  });

  it('suppresses a repeat of one cue inside the retrigger window (§32.1)', () => {
    const audio = new RecordingAudioPort();
    const composer = new FeedbackComposer(new RecordingRenderPort(), { retriggerSeconds: 0.5 }, audio);
    const view = viewOf(makeWorld());
    const attach: FeedbackIntent = { kind: 'attach-confirmed', componentId: 'gear-a' };

    // A flurry inside one step is one click, not two…
    composer.update(DT, [attach, attach], view);
    expect(audio.cues).toEqual(['attach-click']);

    // …while a *different* cue is unaffected by it (the guard is per cue)…
    composer.update(DT, [attach, { kind: 'detach-confirmed', componentId: 'gear-a' }], view);
    expect(audio.cues).toEqual(['attach-click', 'detach']);

    // …and it stays suppressed while the window is open, then plays again after it.
    composer.update(0.2, [attach], view);
    expect(audio.cues).toEqual(['attach-click', 'detach']);
    composer.update(0.4, [attach], view);
    expect(audio.cues).toEqual(['attach-click', 'detach', 'attach-click']);
  });

  it('degrades an unresolvable emitter to global rather than going unsounded', () => {
    const audio = new RecordingAudioPort();
    const composer = new FeedbackComposer(new RecordingRenderPort(), {}, audio);
    const base = viewOf(makeWorld());
    const orphan: FeedbackView = {
      ...base,
      poseOf: () => null,
      puzzleAnchorOf: () => null,
      machineAnchorOf: () => null
    };

    composer.update(
      DT,
      [
        { kind: 'attach-confirmed', componentId: 'gear-ghost' },
        { kind: 'machine-running', machineId: 'machine-ghost', spin: null },
        { kind: 'puzzle-completed', puzzleId: 'puzzle-ghost', milestoneId: 'milestone/ghost' }
      ],
      orphan
    );

    expect(audio.cues).toEqual(['attach-click', 'machine-start', 'completion']);
    for (const request of audio.requests) expect(request.emitter).toBeNull();
  });
});

describe('FeedbackComposer — interpolation (PLAN T2.2)', () => {
  it('blends between the last two steps and never smears a jump', () => {
    const render = new RecordingRenderPort();
    const composer = new FeedbackComposer(render);
    const world = makeWorld({ attached: false });
    const view = viewOf(world);
    const start = world.snapshots[0]!;
    composer.update(DT, [], view);
    world.snapshots[0] = { ...start, center: { x: start.center.x + 0.2, y: start.center.y, z: start.center.z } };
    composer.update(DT, [], view);
    composer.present(0.5);
    expect(stateOf(render, 'gear-a').center.x).toBeCloseTo(start.center.x + 0.1, 9);
    composer.present(1);
    expect(stateOf(render, 'gear-a').center.x).toBe(start.center.x + 0.2);
    world.snapshots[0] = { ...start, center: { x: start.center.x + 5, y: start.center.y, z: start.center.z } };
    composer.update(DT, [], view);
    composer.present(0.5);
    expect(stateOf(render, 'gear-a').center.x).toBe(start.center.x + 5);
  });
});

describe('FeedbackComposer — visual shapes (PLAN T5.2)', () => {
  it('reports the shape from the view, box by default', () => {
    const world = makeWorld();
    const render = new RecordingRenderPort();
    const composer = new FeedbackComposer(render);
    composer.update(DT, [], { ...viewOf(world), visualOf: () => 'gear' });
    composer.present();
    expect(stateOf(render, 'gear-a').visual).toBe('gear');
    const plainRender = new RecordingRenderPort();
    const plain = new FeedbackComposer(plainRender);
    plain.update(DT, [], viewOf(world));
    plain.present();
    expect(stateOf(plainRender, 'gear-a').visual).toBe('box');
  });
});

describe('FeedbackComposer — weapon cues (weapons pass)', () => {
  /** A weapon step result with only the fields a cue depends on. */
  function weaponResult(overrides: Partial<WeaponStepResult> = {}): WeaponStepResult {
    return {
      shots: [],
      impacts: [],
      reloadStarted: false,
      reloadFinished: false,
      switchedTo: null,
      fireModeChanged: null,
      refused: null,
      recoilKick: { pitch: 0, yaw: 0 },
      view: null as unknown as WeaponStepResult['view'],
      ...overrides
    };
  }

  function shotOf(weaponClass: WeaponClass, index = 1): WeaponShot {
    return {
      weaponId: `weapon/${weaponClass}`,
      weaponClass,
      index,
      origin: { x: 1, y: 1.5, z: 2 },
      direction: { x: 0, y: 0, z: -1 },
      spread: 0.01
    };
  }

  function impactOf(point: Vec3): WeaponImpact {
    return {
      weaponId: 'weapon/ar',
      weaponClass: 'ar',
      origin: { x: 1, y: 1.5, z: 2 },
      point,
      normal: { x: 0, y: 0, z: 1 },
      hitId: null,
      hitKind: 'world',
      distance: 5
    };
  }

  it('plays the class’s own gunshot, once per trigger pull and from the muzzle', () => {
    const audio = new RecordingAudioPort();
    const composer = new FeedbackComposer(new RecordingRenderPort(), {}, audio);

    composer.updateWeapon(weaponResult({ shots: [shotOf('smg'), shotOf('smg', 2)] }));

    expect(audio.cues).toEqual(['gunshot-smg', 'gunshot-smg']);
    // Positional: the emitter is the muzzle the round actually left (§32.2).
    expect(audio.requests[0]?.emitter).toEqual({ x: 1, y: 1.5, z: 2 });
  });

  it('gives every class its own voice', () => {
    const expected: ReadonlyArray<[WeaponClass, AudioCueId]> = [
      ['ar', 'gunshot-ar'],
      ['smg', 'gunshot-smg'],
      ['dmr', 'gunshot-dmr'],
      ['sniper', 'gunshot-sniper'],
      ['shotgun', 'gunshot-shotgun'],
      ['pistol', 'gunshot-pistol']
    ];
    for (const [weaponClass, cue] of expected) {
      const audio = new RecordingAudioPort();
      const composer = new FeedbackComposer(new RecordingRenderPort(), {}, audio);
      composer.updateWeapon(weaponResult({ shots: [shotOf(weaponClass)] }));
      expect(audio.cues, weaponClass).toEqual([cue]);
    }
  });

  it('sounds a bullet strike where it landed', () => {
    const audio = new RecordingAudioPort();
    const composer = new FeedbackComposer(new RecordingRenderPort(), {}, audio);
    composer.updateWeapon(
      weaponResult({ shots: [shotOf('ar')], impacts: [impactOf({ x: 3, y: 0.2, z: -4 })] })
    );
    expect(audio.cues).toEqual(['gunshot-ar', 'bullet-impact']);
    expect(audio.requests.at(-1)?.emitter).toEqual({ x: 3, y: 0.2, z: -4 });
  });

  it('tells a reload apart from a dry trigger, and a switch apart from both', () => {
    const audio = new RecordingAudioPort();
    const composer = new FeedbackComposer(new RecordingRenderPort(), {}, audio);

    composer.updateWeapon(weaponResult({ reloadStarted: true }));
    composer.updateWeapon(weaponResult({ reloadFinished: true }));
    composer.updateWeapon(weaponResult({ switchedTo: 2 }));
    composer.updateWeapon(weaponResult({ refused: 'empty' }));

    // The dry trigger is its own sound, not a quiet gunshot: the player must be able to
    // hear "nothing happened" without reading the ammo counter.
    expect(audio.cues).toEqual(['mag-out', 'mag-in', 'bolt-cycle', 'weapon-switch', 'dry-fire']);
  });

  it('stays silent for a reloading or cooling refusal (the HUD says those in words)', () => {
    const audio = new RecordingAudioPort();
    const composer = new FeedbackComposer(new RecordingRenderPort(), {}, audio);
    composer.updateWeapon(weaponResult({ refused: 'reloading' }));
    composer.updateWeapon(weaponResult({ refused: 'cooldown' }));
    composer.updateWeapon(weaponResult({ refused: 'swapping' }));
    expect(audio.cues).toEqual([]);
  });

  it('is silent and harmless with no weapon composed at all', () => {
    const audio = new RecordingAudioPort();
    const composer = new FeedbackComposer(new RecordingRenderPort(), {}, audio);
    composer.updateWeapon(null);
    expect(audio.cues).toEqual([]);
  });
});

describe('FeedbackComposer — the carried grip (19/10/2026)', () => {
  const PLAYER = { x: -6.2, y: 0.07, z: -1.5 };

  it('hands the renderer the near face of a held part, not its centre', () => {
    const render = new RecordingRenderPort();
    const composer = new FeedbackComposer(render);
    // `attached: false` is a held snapshot: the gear is loose and in the player's hands.
    const view: FeedbackView = { ...viewOf(makeWorld({ attached: false })), playerPosition: () => PLAYER };
    composer.update(DT, [], view);
    composer.present();

    // The gear is 0.3 m thick and 2 m in front of the player, so the face they can touch is
    // 0.3 m from its centre — the centre would ask the arm to reach through the part.
    expect(stateOf(render, 'gear-a').grip).toEqual({ x: -6.2, y: 0.07, z: 1.2 });
  });

  it('falls back to the centre when no player position is available', () => {
    const render = new RecordingRenderPort();
    const composer = new FeedbackComposer(render);
    composer.update(DT, [], viewOf(makeWorld({ attached: false })));
    composer.present();
    expect(stateOf(render, 'gear-a').grip).toEqual({ x: -6.2, y: 0.07, z: 1.5 });
  });

  it('leaves a docked part gripped at its own centre (nobody is holding it)', () => {
    const render = new RecordingRenderPort();
    const composer = new FeedbackComposer(render);
    const view: FeedbackView = { ...viewOf(makeWorld({ attached: true })), playerPosition: () => PLAYER };
    composer.update(DT, [], view);
    composer.present();
    expect(stateOf(render, 'gear-a').grip).toEqual({ x: -8, y: 1.2, z: 0 });
  });
});

describe('FeedbackComposer — boundary hardening', () => {
  it('treats non-finite or negative dt as zero for pulses and machine spin, and sanitises invalid tuning', () => {
    const render = new RecordingRenderPort();
    const audio = new RecordingAudioPort();
    const composer = new FeedbackComposer(
      render,
      { pulseSeconds: Number.NaN, spinRate: Number.POSITIVE_INFINITY, retriggerSeconds: -1 },
      audio
    );
    const view = viewOf(makeWorld({ machineState: 'running', spin: 'cw' }));

    composer.update(DT, [{ kind: 'attach-confirmed', componentId: 'gear-a' }], view);
    composer.present();
    const initialPulse = render.pulses.at(-1);
    const initialSpin = stateOf(render, 'gear-a').spinAngle;
    expect(Number.isFinite(initialPulse?.strength)).toBe(true);
    expect(initialPulse?.strength).toBeGreaterThan(0);
    expect(Number.isFinite(initialSpin)).toBe(true);
    expect(initialSpin).toBeGreaterThan(0);

    // Non-finite and negative deltas must neither poison nor rewind pulse remaining or spinAngle.
    composer.update(Number.NaN, [], view);
    composer.update(-5, [], view);
    composer.present();
    expect(render.pulses.at(-1)?.strength).toBeCloseTo(initialPulse?.strength ?? 0, 9);
    expect(stateOf(render, 'gear-a').spinAngle).toBeCloseTo(initialSpin, 9);

    // Non-finite player position must fall back cleanly to the held part's centre.
    const looseView: FeedbackView = {
      ...viewOf(makeWorld({ attached: false })),
      playerPosition: () => ({ x: Number.NaN, y: 0, z: Number.POSITIVE_INFINITY })
    };
    composer.update(DT, [], looseView);
    composer.present();
    expect(stateOf(render, 'gear-a').grip).toEqual({ x: -6.2, y: 0.07, z: 1.5 });
  });

  it('looks up puzzleAnchorOf once on completion and caches overpressure checks per machine per step', () => {
    const render = new RecordingRenderPort();
    const audio = new RecordingAudioPort();
    const composer = new FeedbackComposer(render, {}, audio);

    let anchorCalls = 0;
    let includesCalls = 0;
    const warnings = ['overpressure'] as MachineDerivedState['warnings'];
    const origIncludes = warnings.includes.bind(warnings);
    Object.defineProperty(warnings, 'includes', {
      configurable: true,
      value: (item: MachineDerivedState['warnings'][number]) => {
        includesCalls += 1;
        return origIncludes(item);
      }
    });

    const view: FeedbackView = {
      carryables: () => [
        { id: 'gear-a', center: { x: 0, y: 1, z: 0 }, yaw: 0, halfExtents: { x: 0.3, y: 0.1, z: 0.3 }, held: false, blocked: false },
        { id: 'gear-b', center: { x: 1, y: 1, z: 0 }, yaw: 0, halfExtents: { x: 0.3, y: 0.1, z: 0.3 }, held: false, blocked: false }
      ],
      poseOf: () => ({ center: { x: 0, y: 1, z: 0 }, yaw: 0 }),
      attachedPoseOf: (id) => ({ center: { x: id === 'gear-a' ? 0 : 1, y: 1, z: 0 }, yaw: 0 }),
      machineOf: () => 'M1',
      machineStateOf: (machineId) => ({
        machineId,
        state: 'running',
        outputs: [{ nodeId: 'out', kind: 'pressure', value: 2, spin: 'cw' }],
        nodeStates: [],
        warnings
      }),
      puzzleAnchorOf: () => {
        anchorCalls += 1;
        return { x: 2, y: 1, z: 0 };
      },
      machineAnchorOf: () => ({ x: 0, y: 1, z: 0 })
    };

    composer.update(DT, [{ kind: 'puzzle-completed', puzzleId: 'P1', milestoneId: 'm1' }], view);
    composer.present();

    expect(anchorCalls).toBe(1);
    expect(includesCalls).toBe(1);
    expect(stateOf(render, 'gear-a').overpressured).toBe(true);
    expect(stateOf(render, 'gear-b').overpressured).toBe(true);
  });
});
