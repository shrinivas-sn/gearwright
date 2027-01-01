/**
 * L4 — feedback composer (ARCH §32.1, §40 `presentation/feedback-composer.ts`).
 *
 * The pipeline is: L1/L2 events → `FeedbackModel` (decides **what** feedback is
 * warranted) → `FeedbackIntent[]` → **this** composer (decides **how** it looks *and
 * sounds*, §40's `FeedbackComposer(VFX/SFX)` row) → `RenderPort` + `AudioPort`. It is
 * the only place that turns intent into presentation, and it owns no game state: it
 * reads, it never writes, and nothing it does can reach back into logic (§32.4 rule 1).
 *
 * Three deterministic responsibilities:
 *
 *   1. **Pulses** — a short, localised burst per attach / refuse / detach /
 *      completion intent. One pulse channel, newest wins: a second burst replaces
 *      the first instead of queueing, which keeps rapid attaches from turning into
 *      noise (§32.1 "suppresses noise during rapid events").
 *   2. **Machine motion** — the mounted parts of a machine that actually propagates
 *      spin, and stop when it stops. Recipe layer 4 of §32.3 is explicit: a
 *      connected mechanism reacts *only if* the machine now propagates ("no fake
 *      motion"), so the angle advances only while the **derived** machine state says
 *      `running` — never from an event alone.
 *   3. **Cues** — the §32.3 recipe per intent, positioned at the same point its pulse
 *      is (§32.2's positional emitters for machinery, global for UI). The audio port is
 *      *optional*: absent (or a null object) means the game is simply silent, which is
 *      EC-BRN-08's "fully playable silent" holding by construction rather than by a
 *      branch at every call site.
 *   4. **Weapon cues** (`updateWeapon`, weapons pass) — a shot, a magazine, a bolt, a dry
 *      trigger and a bullet strike are the same kind of thing as an attach: an event the
 *      player caused, which has to be audible without being looked at. They arrive as the
 *      weapon step's own result rather than as `FeedbackIntent`s, because a gunshot is not
 *      a *gameplay* verdict — nothing about it is a rule, so nothing about it belongs in
 *      the feedback model.
 *
 * Timing runs in the fixed step, so the same script produces the same feedback at
 * any frame rate (EC-MAN-12) and the composer is testable headlessly. The renderer
 * still draws only what `present()` hands it.
 *
 * Scope note: the HUD surfaces of §33 (objective line, toasts) are M10 work. The
 * `objective-changed` and `puzzle-stage` intents are consumed here as state — they
 * stage nothing visual yet, and are pinned by `feedback-model.test.ts` instead.
 */

import type { AudioCueId, AudioPort } from '../ports/audio-port.ts';
import type { Pose, SpinDirection } from '../game-state/component-model.ts';
import type { MachineDerivedState } from '../game-state/machine-graph.ts';
import type { FeedbackIntent } from '../gameplay/feedback-model.ts';
import type { WeaponStepResult } from '../gameplay/weapon-system.ts';
import type { WeaponClass } from '../data/weapons.ts';
import type { CarryableSnapshot } from '../gameplay/manipulation-system.ts';
import type { Vec3 } from '../core/vec3.ts';
import { carryGripPoint } from '../core/arm-ik.ts';
import { clamp01, lerp, lerpAngle } from '../core/interp.ts';
import type {
  CarryableRenderState,
  FeedbackPulseKind,
  FeedbackPulseState,
  RenderPort
} from '../ports/render-port.ts';

/**
 * Read-only lookups the composer needs from the live world. The composition root
 * builds it (it is the only place that knows the level, the graph and the snap
 * layer); the composer holds no reference to a system, so nothing it does can
 * accidentally become an input to one.
 */
export interface FeedbackView {
  /** Live read-only view of every authored carryable (L2 snapshot). */
  readonly carryables: () => ReadonlyArray<CarryableSnapshot>;
  /** Where a component is right now: attached pose, else its live pose. */
  readonly poseOf: (componentId: string) => Pose | null;
  /** The canonical socket pose of an attached component, or null when it is loose. */
  readonly attachedPoseOf: (componentId: string) => Pose | null;
  /** Machine a component belongs to, or null (derived from its socket). */
  readonly machineOf: (componentId: string) => string | null;
  /** Derived state of a machine, or null when the id is unknown. */
  readonly machineStateOf: (machineId: string) => MachineDerivedState | null;
  /** Where a puzzle's machine stands — the anchor for completion feedback. */
  readonly puzzleAnchorOf: (puzzleId: string) => Vec3 | null;
  /** Where a machine stands — its cue's emitter (§32.2 positional machinery). */
  readonly machineAnchorOf: (machineId: string) => Vec3 | null;
  /** Visual shape per component (PLAN T5.2 / v2.0.0 distinct silhouettes); absent = every part is a box. */
  readonly visualOf?:
    | ((
        componentId: string
      ) =>
        | 'box'
        | 'gear'
        | 'gear-small'
        | 'gear-large'
        | 'gear-idler'
        | 'pipe'
        | 'valve'
        | 'valve-shutoff'
        | 'plate'
        | 'blanking-plate')
    | undefined;
  /**
   * Where the player's body stands. Used only to find the near face of a held part — the point
   * the hands close on — so the render state carries a grip target rather than the part's
   * centre. Presentation only: nothing is read back into a system.
   */
  readonly playerPosition?: (() => Vec3 | null) | undefined;
}

export interface FeedbackTuning {
  /** Visual spin rate (rad/s) of a running machine's mounted parts. */
  readonly spinRate: number;
  /** Seconds a pulse takes to fade from strength 1 to 0. */
  readonly pulseSeconds: number;
  /**
   * Shortest gap between two plays of the *same* cue (§32.1's "suppresses noise during
   * rapid events"): a flurry of attaches must not become a click storm. Short by design —
   * it ducks repeats, not distinct events.
   */
  readonly retriggerSeconds: number;
}

export const DEFAULT_FEEDBACK_TUNING: FeedbackTuning = {
  spinRate: 5,
  pulseSeconds: 0.5,
  retriggerSeconds: 0.06
};

/** Mutable mirror of `CarryableRenderState` — reused per step (no allocation). */
interface MutableCarryableState {
  id: string;
  center: { x: number; y: number; z: number };
  halfExtents: { x: number; y: number; z: number };
  yaw: number;
  spinAngle: number;
  held: boolean;
  blocked: boolean;
  attached: boolean;
  visual:
    | 'box'
    | 'gear'
    | 'gear-small'
    | 'gear-large'
    | 'gear-idler'
    | 'pipe'
    | 'valve'
    | 'valve-shutoff'
    | 'plate'
    | 'blanking-plate';
  powered: boolean;
  /** The machine's derived state is over its declared ceiling (redline, §24.1). */
  overpressured: boolean;
  /** The point on this part's surface nearest the player (its grip); the centre when not held. */
  grip: { x: number; y: number; z: number };
  /** Optional held-part framing metadata for articulated two-hand carry posing (v6.0.0). */
  heldHalfExtents?: { x: number; y: number; z: number } | undefined;
  heldYaw?: number | undefined;
  heldShape?: 'box' | 'gear' | 'valve' | 'pipe' | 'cylinder' | 'plate' | 'generic' | undefined;
  prevX: number;
  prevY: number;
  prevZ: number;
  prevYaw: number;
  prevSpin: number;
  /** False until the first step wrote this state (then prev = current). */
  initialised: boolean;
}

/** §32.3's per-class gunshot: one cue id per class, so the class is audible. */
function gunshotCue(weaponClass: WeaponClass): AudioCueId {
  switch (weaponClass) {
    case 'ar':
      return 'gunshot-ar';
    case 'smg':
      return 'gunshot-smg';
    case 'dmr':
      return 'gunshot-dmr';
    case 'sniper':
      return 'gunshot-sniper';
    case 'shotgun':
      return 'gunshot-shotgun';
    case 'pistol':
      return 'gunshot-pistol';
  }
}

/** Map a component visual id to its coarse hand-grasp silhouette shape. */
function shapeOfVisual(
  visual: MutableCarryableState['visual']
): 'box' | 'gear' | 'valve' | 'pipe' | 'cylinder' | 'plate' | 'generic' {
  switch (visual) {
    case 'gear':
    case 'gear-small':
    case 'gear-large':
    case 'gear-idler':
      return 'gear';
    case 'valve':
    case 'valve-shutoff':
      return 'valve';
    case 'pipe':
      return 'pipe';
    case 'plate':
    case 'blanking-plate':
      return 'plate';
    case 'box':
      return 'box';
  }
}

/** Rotation sense of a machine's first output, as a sign (0 = unknown → no motion). */
function spinDirectionOf(machine: MachineDerivedState): number {
  const spin: SpinDirection | null = machine.outputs[0]?.spin ?? null;
  if (spin === 'cw') return 1;
  if (spin === 'ccw') return -1;
  return 0;
}


export class FeedbackComposer {
  private readonly render: RenderPort;
  private readonly tuning: FeedbackTuning;
  /** The §32 instance's SFX half (§40 `web-audio-bus.ts`); `null` = silent. */
  private readonly audio: AudioPort | null;
  /** Fixed-step clock, seconds: the retrigger guard's only time source. */
  private elapsed = 0;
  /** Last time each cue was played, in `elapsed` seconds (§32.1 noise suppression). */
  private readonly lastCueAt = new Map<AudioCueId, number>();
  private lastCueValue: AudioCueId | null = null;
  /** Visual spin phase per machine (radians): all its parts turn together. */
  private readonly spinAngles = new Map<string, number>();
  /** Per-step cache of machine overpressure checks to avoid scanning warnings per carryable. */
  private readonly overpressureByMachine = new Map<string, boolean>();
  private pulse: {
    readonly point: Vec3;
    readonly kind: FeedbackPulseKind;
    remaining: number;
  } | null = null;
  private readonly states: MutableCarryableState[] = [];
  private readonly stateById = new Map<string, MutableCarryableState>();
  private readonly presented: MutableCarryableState[] = [];
  private readonly presentedById = new Map<string, MutableCarryableState>();
  /** Last step's player position, read from the view (§32 catch-up: `present` gets no view). */
  private readonly playerScratch = { x: 0, y: 0, z: 0 };
  /** The same point at an arbitrary height — the hands' own level (no per-frame allocation). */
  private readonly playerLevel = { x: 0, y: 0, z: 0 };
  private hasPlayer = false;
  private readonly scratchPulse: { point: Vec3; kind: FeedbackPulseKind; strength: number } = {
    point: { x: 0, y: 0, z: 0 },
    kind: 'attach',
    strength: 0
  };

  constructor(
    render: RenderPort,
    tuning: Partial<FeedbackTuning> = {},
    audio: AudioPort | null = null
  ) {
    this.render = render;
    const rawSpin = tuning.spinRate;
    const rawPulse = tuning.pulseSeconds;
    const rawRetrigger = tuning.retriggerSeconds;
    this.tuning = {
      spinRate:
        rawSpin !== undefined && Number.isFinite(rawSpin) && rawSpin >= 0
          ? rawSpin
          : DEFAULT_FEEDBACK_TUNING.spinRate,
      pulseSeconds:
        rawPulse !== undefined && Number.isFinite(rawPulse) && rawPulse > 0
          ? rawPulse
          : DEFAULT_FEEDBACK_TUNING.pulseSeconds,
      retriggerSeconds:
        rawRetrigger !== undefined && Number.isFinite(rawRetrigger) && rawRetrigger >= 0
          ? rawRetrigger
          : DEFAULT_FEEDBACK_TUNING.retriggerSeconds
    };
    this.audio = audio;
  }

  /**
   * One fixed step: consume this step's intents, age the pulse, advance machine
   * motion and refresh the mirrors the next `present()` will push.
   */
  update(dt: number, intents: ReadonlyArray<FeedbackIntent>, view: FeedbackView): void {
    // A non-finite or negative delta is zero elapsed time, so a bad frame can neither
    // shorten the pulse, poison machine spin, nor open the retrigger window early.
    const stepDt = Number.isFinite(dt) && dt > 0 ? dt : 0;
    this.elapsed += stepDt;
    // The carry grip needs to know which way "toward the player" is; a view without a player
    // position (headless or a body-less composition) simply leaves the grip at each centre.
    const player = view.playerPosition?.() ?? null;
    const hasFinitePlayer =
      player !== null &&
      Number.isFinite(player.x) &&
      Number.isFinite(player.y) &&
      Number.isFinite(player.z);
    this.hasPlayer = hasFinitePlayer;
    if (hasFinitePlayer) {
      this.playerScratch.x = player.x;
      this.playerScratch.y = player.y;
      this.playerScratch.z = player.z;
    }
    for (const intent of intents) this.applyIntent(intent, view);

    if (this.pulse !== null) {
      this.pulse.remaining -= stepDt;
      if (this.pulse.remaining <= 0) this.pulse = null;
    }

    this.rebuildStates(stepDt, view);
  }

  /** Hand the current presentation to the renderer (called from the frame hook). */
  present(alpha = 1): void {
    const t = clamp01(alpha);
    this.presented.length = 0;
    for (const state of this.states) {
      const out = this.presentedFor(state.id);
      // A jump of more than a metre in one step is a relocation (attach, detach search),
      // never motion: draw it where it is instead of smearing it across the room.
      const jump =
        Math.hypot(state.center.x - state.prevX, state.center.y - state.prevY, state.center.z - state.prevZ) > 1;
      const k = jump ? 1 : t;
      out.center.x = lerp(state.prevX, state.center.x, k);
      out.center.y = lerp(state.prevY, state.center.y, k);
      out.center.z = lerp(state.prevZ, state.center.z, k);
      out.halfExtents.x = state.halfExtents.x;
      out.halfExtents.y = state.halfExtents.y;
      out.halfExtents.z = state.halfExtents.z;
      out.yaw = lerpAngle(state.prevYaw, state.yaw, k);
      out.spinAngle = lerp(state.prevSpin, state.spinAngle, k);
      out.held = state.held;
      out.blocked = state.blocked;
      out.attached = state.attached;
      out.visual = state.visual;
      out.powered = state.powered;
      out.overpressured = state.overpressured;
      // The hands grip the part's near face, not its centre: aiming a hand at the middle of a
      // part asks the arm to reach *through* it, so the carry read as holding a ghost 0.9 m out.
      if (state.held && this.hasPlayer) {
        // Measured at the part's own height, not from the player's feet: a ray from a standing
        // player's origin up to a chest-height part points mostly *down*, and the nearest face
        // of a flat gear is then its underside (the first version of this handed the hands the
        // gear's bottom edge, 0.07 m below its middle). The hands work level with what they hold.
        this.playerLevel.x = this.playerScratch.x;
        this.playerLevel.y = out.center.y;
        this.playerLevel.z = this.playerScratch.z;
        carryGripPoint(out.center, out.halfExtents, out.yaw, this.playerLevel, out.grip);
      } else {
        out.grip.x = out.center.x;
        out.grip.y = out.center.y;
        out.grip.z = out.center.z;
      }
      if (state.held) {
        out.heldHalfExtents = out.halfExtents;
        out.heldYaw = out.yaw;
        out.heldShape = shapeOfVisual(out.visual);
      } else {
        out.heldHalfExtents = undefined;
        out.heldYaw = undefined;
        out.heldShape = undefined;
      }
      this.presented.push(out);
    }
    this.render.setCarryables(this.presented as ReadonlyArray<CarryableRenderState>);
    if (this.pulse === null) {
      this.render.setFeedbackPulse(null);
      return;
    }
    this.scratchPulse.point.x = this.pulse.point.x;
    this.scratchPulse.point.y = this.pulse.point.y;
    this.scratchPulse.point.z = this.pulse.point.z;
    this.scratchPulse.kind = this.pulse.kind;
    this.scratchPulse.strength = Math.min(1, this.pulse.remaining / this.tuning.pulseSeconds);
    this.render.setFeedbackPulse(this.scratchPulse);
  }

  /** The pulse currently drawn, for tests and diagnostics. */
  get currentPulse(): FeedbackPulseState | null {
    return this.pulse === null ? null : this.scratchPulse;
  }

  /** The last cue actually handed to the audio port, for tests and diagnostics. */
  get lastCue(): AudioCueId | null {
    return this.lastCueValue;
  }

  /**
   * One fixed step of weapon sound (weapons pass). A shot is one cue per *pull* —
   * `result.shots` holds one entry per trigger pull, never one per pellet — so a shotgun
   * blast is a single report rather than nine overlapping ones.
   *
   * Audio stays presentation-only (§32.4 rule 1): nothing here can refuse a shot, move a
   * part or change a rule, and a silent bus changes nothing but the sound.
   */
  updateWeapon(result: WeaponStepResult | null): void {
    if (result === null) return;

    // Every round is a distinct event the player caused, so none of these take the
    // cadence guard: the weapon's own rate limits them, and dropping one would make the
    // gun sound like it jammed.
    for (const shot of result.shots) {
      this.playCue(gunshotCue(shot.weaponClass), shot.origin, false);
    }
    // A bullet only produces an impact when it struck a volume, so every one of these has
    // a real point to sound from (and is emitted positionally, §32.2). Impacts keep the
    // guard: a shotgun's pellets land together, and nine rings is noise, not information.
    for (const impact of result.impacts) {
      this.playCue('bullet-impact', impact.point);
    }
    if (result.reloadStarted) this.playCue('mag-out', null);
    if (result.reloadFinished) {
      this.playCue('mag-in', null);
      this.playCue('bolt-cycle', null);
    }
    if (result.switchedTo !== null) this.playCue('weapon-switch', null);
    // The honest answer to a dead trigger: an empty magazine clicks, a reloading weapon
    // does not (the player is already watching it).
    if (result.refused === 'empty') this.playCue('dry-fire', null);
  }

  /**
   * Play one cue through the §32.1 noise-suppression rule: a repeat of the *same* cue
   * inside `retriggerSeconds` is dropped rather than restarted, so holding a key or a
   * rapid attach/detach flurry cannot stack into a click storm. The clock is this
   * composer's own fixed-step elapsed time, so the guard is deterministic.
   *
   * `guard: false` is for *player-caused* events whose rate is already bounded by a rule
   * upstream — a gunshot is paced by the weapon's own rpm, so a cadence guard on top of it
   * would silently drop real rounds at high rates (and an impact at the end of a shotgun
   * blast would drown out the shot that caused it).
   */
  private playCue(cue: AudioCueId, point: Vec3 | null, guard = true): void {
    const audio = this.audio;
    if (audio === null) return;
    const last = this.lastCueAt.get(cue);
    if (guard && last !== undefined && this.elapsed - last <= this.tuning.retriggerSeconds) return;
    this.lastCueAt.set(cue, this.elapsed);
    this.lastCueValue = cue;
    // Copy the point: the request is handed to an adapter that may keep it (the pulse
    // does the same), and the caller's pose belongs to a live system still mutating it.
    audio.play({
      cue,
      emitter: point === null ? null : { x: point.x, y: point.y, z: point.z }
    });
  }

  private applyIntent(intent: FeedbackIntent, view: FeedbackView): void {
    switch (intent.kind) {
      case 'attach-confirmed': {
        const pose = view.poseOf(intent.componentId);
        this.pulseAt(pose, 'attach');
        this.playCue('attach-click', pose?.center ?? null);
        return;
      }
      case 'attach-refused': {
        const pose = view.poseOf(intent.componentId);
        this.pulseAt(pose, 'refuse');
        this.playCue('attach-refused', pose?.center ?? null);
        return;
      }
      case 'detach-confirmed': {
        const pose = view.poseOf(intent.componentId);
        this.pulseAt(pose, 'detach');
        this.playCue('detach', pose?.center ?? null);
        return;
      }
      case 'puzzle-completed': {
        const anchor = view.puzzleAnchorOf(intent.puzzleId);
        this.pulseAtVec(anchor, 'complete');
        this.playCue('completion', anchor);
        return;
      }
      case 'machine-running':
      case 'machine-idle': {
        // The visible motion *is* this feedback (§32.3 layer 4), and it comes from
        // the derived state in `rebuildStates` — the edge only seeds the phase. The
        // cue is warranted *because* the edge means the derived state changed.
        if (!this.spinAngles.has(intent.machineId)) this.spinAngles.set(intent.machineId, 0);
        const cue: AudioCueId =
          intent.kind === 'machine-running' ? 'machine-start' : 'machine-stop';
        this.playCue(cue, view.machineAnchorOf(intent.machineId));
        return;
      }
      case 'puzzle-stage':
      case 'objective-changed':
        // Stage/state, not staging: §33's objective line shows these, and sound is
        // reserved for the player's own actions and the machine's own edges.
        return;
    }
    // A new FeedbackIntent variant must be handled above: this assignment fails to
    // compile until it is, so the intent vocabulary stays closed.
    const unhandled: never = intent;
    void unhandled;
  }

  private rebuildStates(dt: number, view: FeedbackView): void {
    const snapshots = view.carryables();
    this.states.length = 0;
    this.overpressureByMachine.clear();

    for (const snapshot of snapshots) {
      const attachedPose = view.attachedPoseOf(snapshot.id);
      const machineId = attachedPose === null ? null : view.machineOf(snapshot.id);
      const machine = machineId === null ? null : view.machineStateOf(machineId);

      // Only a machine whose *derived* state says `running` advances its phase; the
      // angle is remembered per machine, so stopping freezes the parts in place.
      if (machineId !== null && machine !== null && machine.state === 'running') {
        const direction = spinDirectionOf(machine);
        if (direction !== 0) {
          const next = (this.spinAngles.get(machineId) ?? 0) + dt * this.tuning.spinRate * direction;
          this.spinAngles.set(machineId, next);
        }
      }

      const state = this.stateFor(snapshot.id);
      const center = attachedPose?.center ?? snapshot.center;
      const yaw = (attachedPose ?? snapshot).yaw;
      // A stopped machine *holds* its phase instead of rewinding: the motion stopping
      // is the read, and a visible snap back would be a lie about what the machine did.
      const spin = machineId === null ? 0 : this.spinAngles.get(machineId) ?? 0;
      // Interpolation memory (PLAN T2.2): the previous step's values, or the new ones on
      // the first step so nothing slides in from the origin.
      state.prevX = state.initialised ? state.center.x : center.x;
      state.prevY = state.initialised ? state.center.y : center.y;
      state.prevZ = state.initialised ? state.center.z : center.z;
      state.prevYaw = state.initialised ? state.yaw : yaw;
      state.prevSpin = state.initialised ? state.spinAngle : spin;
      state.initialised = true;
      state.center.x = center.x;
      state.center.y = center.y;
      state.center.z = center.z;
      state.halfExtents.x = snapshot.halfExtents.x;
      state.halfExtents.y = snapshot.halfExtents.y;
      state.halfExtents.z = snapshot.halfExtents.z;
      state.yaw = yaw;
      state.spinAngle = spin;
      state.held = snapshot.held;
      state.blocked = snapshot.blocked;
      state.attached = attachedPose !== null;
      state.visual = view.visualOf?.(snapshot.id) ?? 'box';
      state.powered = machine !== null && machine.state === 'running';
      // A running machine can still be an unsafe one: C1/C2/C3 teach that a feed can be too
      // much, and `overpressure` is the derived warning that says so. It is drawn, not
      // remembered here — the flag only carries the derived state to the renderer.
      let overpressured = false;
      if (machineId !== null && machine !== null) {
        const cached = this.overpressureByMachine.get(machineId);
        if (cached !== undefined) {
          overpressured = cached;
        } else {
          overpressured = machine.warnings.includes('overpressure');
          this.overpressureByMachine.set(machineId, overpressured);
        }
      }
      state.overpressured = overpressured;
      this.states.push(state);
    }
  }

  /** Reuse-or-create the mutable mirror for a component id. */
  private stateFor(componentId: string): MutableCarryableState {
    const existing = this.stateById.get(componentId);
    if (existing) return existing;
    const created: MutableCarryableState = {
      id: componentId,
      center: { x: 0, y: 0, z: 0 },
      halfExtents: { x: 0, y: 0, z: 0 },
      yaw: 0,
      spinAngle: 0,
      held: false,
      blocked: false,
      attached: false,
      visual: 'box',
      powered: false,
      overpressured: false,
      grip: { x: 0, y: 0, z: 0 },
      prevX: 0,
      prevY: 0,
      prevZ: 0,
      prevYaw: 0,
      prevSpin: 0,
      initialised: false
    };
    this.stateById.set(componentId, created);
    return created;
  }

  /** Reuse-or-create the presented (interpolated) mirror for a component id. */
  private presentedFor(componentId: string): MutableCarryableState {
    const existing = this.presentedById.get(componentId);
    if (existing) return existing;
    const created: MutableCarryableState = {
      id: componentId,
      center: { x: 0, y: 0, z: 0 },
      halfExtents: { x: 0, y: 0, z: 0 },
      yaw: 0,
      spinAngle: 0,
      held: false,
      blocked: false,
      attached: false,
      visual: 'box',
      powered: false,
      overpressured: false,
      grip: { x: 0, y: 0, z: 0 },
      prevX: 0,
      prevY: 0,
      prevZ: 0,
      prevYaw: 0,
      prevSpin: 0,
      initialised: true
    };
    this.presentedById.set(componentId, created);
    return created;
  }

  private pulseAt(pose: Pose | null, kind: FeedbackPulseKind): void {
    this.pulseAtVec(pose?.center ?? null, kind);
  }

  private pulseAtVec(point: Vec3 | null, kind: FeedbackPulseKind): void {
    if (point === null) return; // nothing to point at: skip, never crash
    this.pulse = {
      point: { x: point.x, y: point.y, z: point.z },
      kind,
      remaining: this.tuning.pulseSeconds
    };
  }
}
