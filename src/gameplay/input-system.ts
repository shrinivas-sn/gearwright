/**
 * L2 — input: snapshot + action map + explicit context routing (ARCH §15).
 *
 * Raw device events (L4, `DomInputSource`) are normalised into a per-step
 * `InputSnapshot`; the action map turns that into the small `ActionState` set
 * systems consume. Contexts are explicit and exclusive (ARCH §19): an action is
 * only visible inside the context that owns it.
 */

export type InputContext = 'Exploration' | 'Manipulation' | 'UIMenu' | 'Paused';

// The raw sample crosses the L4 boundary, so its contract lives in ports;
// re-exported here so gameplay consumers keep a single import path.
import { type RawInputSample } from '../ports/input-port.ts';

export type { RawInputSample } from '../ports/input-port.ts';

/** The gameplay-facing action set (ARCH §15 table; more actions arrive later). */
export interface ActionState {
  /**
   * Hint request (M10, ARCH §29.2's "explicit request always responds immediately").
   * Exploration-only: the ladder answers with at most one new layer, and the
   * manipulation context has no spare binding for it (Q/E rotate there).
   */
  readonly hint: boolean;
  /** Space hop pressed edge this step (ADR-019). */
  readonly jump: boolean;
  /**
   * Crouch held (stance pass, 16/10/2026). Exploration-only, and deliberately a *hold*:
   * there is no latch to desynchronise from the physical key, and the controller decides
   * whether releasing it may actually stand the player up.
   */
  readonly crouch: boolean;
  /** v2.0.0 PUBG-style controls (default false/0 for backward compatibility). */
  readonly prone: boolean;
  readonly freeLook: boolean;
  readonly shoulderSwap: boolean;
  readonly lean: number;
  readonly holster: boolean;
  /**
   * Weapons pass: the left mouse button. `fire` is the *edge* (one shot per press for
   * semi-auto weapons) and `fireHeld` the level (an automatic weapon keeps cycling while
   * it stays down) — the weapon system needs both and deriving one from the other would
   * make the first frame of a hold ambiguous.
   */
  readonly fire: boolean;
  readonly fireHeld: boolean;
  /** Right mouse button held: aim down sights. */
  readonly ads: boolean;
  /** `R` edge: start a reload. */
  readonly reload: boolean;
  /** `Q` edge: cycle to the next weapon in the loadout. */
  readonly weaponNext: boolean;
  /** `B` edge: cycle the current weapon's fire mode (single ⇄ auto ⇄ burst). */
  readonly fireModeNext: boolean;
  /** v5.3.0: scope cycle (`KeyT`), mag mod cycle (`KeyM`), melee knife (`KeyK`), hold breath (`ShiftLeft` while ADS). */
  readonly scopeCycle?: boolean;
  readonly magCycle?: boolean;
  readonly melee?: boolean;
  readonly holdBreath?: boolean;
  /** Digit key this step as a 0-based slot, or null when none was pressed. */
  readonly weaponSlot: number | null;
  /** Camera-relative move intent, components in [-1, 1]. Zero when inapplicable. */
  readonly moveX: number;
  readonly moveZ: number;
  /** Run modifier held. */
  readonly run: boolean;
  /** Mouse look delta for this step, pixels. */
  readonly lookDeltaX: number;
  readonly lookDeltaY: number;
  /** Generic one-shot actions. */
  readonly primary: boolean;
  readonly secondary: boolean;
  readonly cancel: boolean;
  readonly pause: boolean;
  /** Rotate-held intent, −1 / 0 / +1 (M3; Q/E in the Manipulation context). */
  readonly rotate: number;
}

export const EMPTY_ACTIONS: ActionState = {
  hint: false,
  jump: false,
  crouch: false,
  prone: false,
  freeLook: false,
  shoulderSwap: false,
  lean: 0,
  holster: false,
  fire: false,
  fireHeld: false,
  ads: false,
  reload: false,
  weaponNext: false,
  fireModeNext: false,
  scopeCycle: false,
  magCycle: false,
  melee: false,
  holdBreath: false,
  weaponSlot: null,
  moveX: 0,
  moveZ: 0,
  run: false,
  lookDeltaX: 0,
  lookDeltaY: 0,
  primary: false,
  secondary: false,
  cancel: false,
  pause: false,
  rotate: 0
};

export interface InputBindings {
  readonly forward: string;
  readonly back: string;
  readonly left: string;
  readonly right: string;
  readonly run: string;
  readonly primary: string;
  readonly secondary: string;
  readonly cancel: string;
  readonly pause: string;
  /** Rotate the held object (Manipulation context): Q left, F right — E is grab/confirm. */
  readonly rotateLeft: string;
  readonly rotateRight: string;
  /** Request a hint for the puzzle the player is standing in (M10; §29.2). */
  readonly hint: string;
  /** Space hop / utility jump (ADR-019). */
  readonly jump: string;
  /** Crouch hold (stance pass). `KeyC`, the convention PC shooters use. */
  readonly crouch: string;
  /** v2.0.0 PUBG-style controls: prone toggle (`Z`), free-look (`Alt`), shoulder swap (`V`), holster (`X`). */
  readonly prone: string;
  readonly freeLook: string;
  readonly shoulderSwap: string;
  readonly holster: string;
  /**
   * Weapons pass (16/10/2026). The trigger and the sights are the two mouse buttons, so
   * they have no entry here — they arrive through `RawInputSample`'s button fields. These
   * three are the keyboard side, and `R` is free in Exploration because the secondary
   * binding it shares is only *read* in the Manipulation context (contexts are exclusive,
   * ARCH §15) where the same key means "drop the held part".
   */
  readonly reload: string;
  /** Cycle to the next weapon. `Q` — free in Exploration for the same reason. */
  readonly weaponNext: string;
  /** Cycle the held weapon's fire mode. `B`, the key the class of game uses for it. */
  readonly fireMode: string;
  /** v5.3.0 tactical combat bindings (optional for backwards compatibility). */
  readonly scopeCycle?: string;
  readonly magCycle?: string;
  readonly melee?: string;
  /** Slot keys, index 0 first. Authored data, so the HUD can print them (§15 rule). */
  readonly weaponSlots: ReadonlyArray<string>;
  /** Screen pixels of mouse travel mapped to one look unit. */
  readonly lookSensitivity: number;
  /** Maximum look delta applied in a single step (EC-BRN-06). */
  readonly maxLookDeltaPerStep: number;
}

export const DEFAULT_BINDINGS: InputBindings = {
  forward: 'KeyW',
  back: 'KeyS',
  left: 'KeyA',
  right: 'KeyD',
  run: 'ShiftLeft',
  primary: 'KeyE',
  secondary: 'KeyR',
  cancel: 'Escape',
  pause: 'Escape',
  rotateLeft: 'KeyQ',
  rotateRight: 'KeyF',
  hint: 'KeyH',
  jump: 'Space',
  crouch: 'KeyC',
  prone: 'KeyZ',
  freeLook: 'AltLeft',
  shoulderSwap: 'KeyV',
  holster: 'KeyX',
  reload: 'KeyR',
  weaponNext: 'KeyQ',
  fireMode: 'KeyB',
  scopeCycle: 'KeyT',
  magCycle: 'KeyM',
  melee: 'KeyK',
  weaponSlots: ['Digit1', 'Digit2', 'Digit3', 'Digit4', 'Digit5'],
  lookSensitivity: 300,
  // Guards pointer-lock spike events only; real flicks reach ~600 px per step.
  maxLookDeltaPerStep: 1000
};

/** Maximum elapsed ms between two fresh presses of the same direction key to latch sprint. */
export const DOUBLE_TAP_WINDOW_MS = 280;
/** Default fixed-step clock advance when callers omit `nowMs` (matches loop.ts 1/30 s). */
const DEFAULT_STEP_MS = 1000 / 30;

const ARROW_FOR_DIRECTION = {
  forward: 'ArrowUp',
  back: 'ArrowDown',
  left: 'ArrowLeft',
  right: 'ArrowRight'
} as const;

export interface InputOptions {
  bindings?: Partial<InputBindings>;
  context?: InputContext;
}
const clampAxis = (value: number): number => Math.min(Math.max(value, -1), 1);

export class InputSystem {
  private bindings: InputBindings;
  private context: InputContext;
  private current: ActionState = EMPTY_ACTIONS;
  private lookScaleX = 1;
  private lookScaleY = 1;
  private crouchToggle = false;
  private runToggle = false;
  private crouchLatched = false;
  private runLatched = false;
  private proneLatched = false;
  /** Deterministic step clock (ms) used when `sample(raw)` omits `nowMs`. */
  private clockMs = 0;
  /** Timestamp (ms) of the last fresh tap per direction key code. */
  private readonly lastTapMs = new Map<string, number>();
  /** Direction key codes currently latched into double-tap sprint. */
  private readonly doubleTapLatched = new Set<string>();
  /** Preallocated direction key list (rebuilt only on construct/rebind — zero per-step allocs). */
  private cachedDirectionCodes: string[] = [];
  /** Preallocated look scratch (zero per-step allocs). */
  private readonly lookScratch = { x: 0, y: 0 };
  /** Preallocated fresh-keys buffer for double-tap evaluation. */
  private readonly freshKeysScratch: string[] = [];

  constructor(options: InputOptions = {}) {
    const merged = { ...DEFAULT_BINDINGS, ...options.bindings };
    const maxLookDeltaPerStep =
      Number.isFinite(merged.maxLookDeltaPerStep) && merged.maxLookDeltaPerStep > 0
        ? merged.maxLookDeltaPerStep
        : DEFAULT_BINDINGS.maxLookDeltaPerStep;
    this.bindings = { ...merged, maxLookDeltaPerStep };
    this.context = options.context ?? 'Exploration';
    this.rebuildDirectionCodes();
  }

  /** Player settings (PLAN T6.4): sensitivity multiplier and invert-Y, applied before the cap. */
  setLookScale(sensitivity: number, invertY: boolean): void {
    const scale = Number.isFinite(sensitivity) ? Math.min(Math.max(sensitivity, 0.25), 3) : 1;
    this.lookScaleX = scale;
    this.lookScaleY = invertY ? -scale : scale;
  }

  setToggles(options: { readonly crouch: boolean; readonly run: boolean }): void {
    this.crouchToggle = options.crouch;
    this.runToggle = options.run;
    if (!this.crouchToggle) this.crouchLatched = false;
    if (!this.runToggle) this.runLatched = false;
  }

  get lookScale(): { readonly x: number; readonly y: number } {
    return { x: this.lookScaleX, y: this.lookScaleY };
  }

  get activeContext(): InputContext {
    return this.context;
  }

  setContext(context: InputContext): void {
    // Set context without clearing `proneLatched` when entering Manipulation (preserves stance if caller keeps it).
    // Clear `current` & other latches so stale edges never leak (EC-BRN-05).
    this.context = context;
    this.current = EMPTY_ACTIONS;
    this.crouchLatched = false;
    this.runLatched = false;
    if (context !== 'Manipulation') {
      this.proneLatched = false;
    }
    this.lastTapMs.clear();
    this.doubleTapLatched.clear();
  }

  get actions(): ActionState {
    return this.current;
  }

  setBindings(partial: Partial<InputBindings>): void {
    const merged = { ...DEFAULT_BINDINGS, ...this.bindings, ...partial };
    const maxLookDeltaPerStep =
      Number.isFinite(merged.maxLookDeltaPerStep) && merged.maxLookDeltaPerStep > 0
        ? merged.maxLookDeltaPerStep
        : DEFAULT_BINDINGS.maxLookDeltaPerStep;
    this.bindings = { ...merged, maxLookDeltaPerStep };
    this.lastTapMs.clear();
    this.doubleTapLatched.clear();
    this.rebuildDirectionCodes();
  }

  get bindingSnapshot(): InputBindings {
    return this.bindings;
  }

  /**
   * Build this step's action state from a raw sample. Call once per fixed step;
   * call `clearSnapshot()` instead when input is unavailable (blur, hidden tab).
   *
   * `nowMs` is optional for backward compatibility: tests or callers with an
   * explicit step clock may pass milliseconds; when omitted, an internal
   * deterministic fixed-step clock advances by `1000 / 30` ms per call.
   */
  sample(raw: RawInputSample, nowMs?: number): ActionState {
    const stepMs =
      nowMs !== undefined && Number.isFinite(nowMs) ? nowMs : this.clockMs + DEFAULT_STEP_MS;
    this.clockMs = stepMs;
    const look = this.clampedLook(raw);

    if (this.context === 'Paused' || this.context === 'UIMenu') {
      // No gameplay: only the pause key is visible (unpause affordance).
      this.current = {
        ...EMPTY_ACTIONS,
        lookDeltaX: look.x,
        lookDeltaY: look.y,
        pause: raw.pressed.has(this.bindings.pause)
      };
      return this.current;
    }

    if (this.context === 'Manipulation') {
      // M3 routing (ARCH §15): movement continues as a slow strafe, look stays
      // live, and the action set changes meaning — `Q`/`F` rotate the held object
      // (grab is an Exploration action, so those keys are free here), drop is the
      // secondary key, and confirm is `E` or the mouse button. Pause is not
      // routed: `Esc` is handled at the platform edge so it never leaks as cancel.
      const held = raw.held;
      const moveX = clampAxis(
        (this.hasDirection(held, this.bindings.right, ARROW_FOR_DIRECTION.right) ? 1 : 0) -
          (this.hasDirection(held, this.bindings.left, ARROW_FOR_DIRECTION.left) ? 1 : 0)
      );
      const moveZ = clampAxis(
        (this.hasDirection(held, this.bindings.forward, ARROW_FOR_DIRECTION.forward) ? 1 : 0) -
          (this.hasDirection(held, this.bindings.back, ARROW_FOR_DIRECTION.back) ? 1 : 0)
      );
      if (this.runToggle && raw.pressed.has(this.bindings.run)) {
        this.runLatched = !this.runLatched;
      }
      const doubleTapRun = this.updateDoubleTap(raw, stepMs);
      const shiftRun = this.runToggle ? this.runLatched : held.has(this.bindings.run);
      this.current = {
        hint: false, // no hint request mid-carry: Q/E are the carry's keys (§15)
        jump: false,
        crouch: false,
        prone: this.proneLatched,
        freeLook: held.has(this.bindings.freeLook) || held.has('AltRight'),
        shoulderSwap: raw.pressed.has(this.bindings.shoulderSwap),
        lean: 0,
        holster: false,
        fire: false,
        fireHeld: false,
        ads: false,
        reload: false,
        weaponNext: false,
        fireModeNext: false,
        scopeCycle: false,
        magCycle: false,
        melee: false,
        holdBreath: false,
        weaponSlot: null,
        moveX,
        moveZ,
        run: shiftRun || doubleTapRun,
        lookDeltaX: look.x,
        lookDeltaY: look.y,
        primary: raw.primaryPressed || raw.pressed.has(this.bindings.primary),
        secondary: raw.pressed.has(this.bindings.secondary),
        cancel: raw.pressed.has(this.bindings.cancel),
        pause: false,
        rotate: clampAxis(
          (held.has(this.bindings.rotateRight) ? 1 : 0) - (held.has(this.bindings.rotateLeft) ? 1 : 0)
        )
      };
      return this.current;
    }

    // Exploration.
    const held = raw.held;

    // M10: the hint request is an Exploration action — the ladder is read while
    // looking at the world, not while carrying a part (Q/E belong to the carry).
    const hint = raw.pressed.has(this.bindings.hint);
    const jump = raw.pressed.has(this.bindings.jump);
    const moveX = clampAxis(
      (this.hasDirection(held, this.bindings.right, ARROW_FOR_DIRECTION.right) ? 1 : 0) -
        (this.hasDirection(held, this.bindings.left, ARROW_FOR_DIRECTION.left) ? 1 : 0)
    );
    const moveZ = clampAxis(
      (this.hasDirection(held, this.bindings.forward, ARROW_FOR_DIRECTION.forward) ? 1 : 0) -
        (this.hasDirection(held, this.bindings.back, ARROW_FOR_DIRECTION.back) ? 1 : 0)
    );

    if (this.crouchToggle && raw.pressed.has(this.bindings.crouch)) {
      this.crouchLatched = !this.crouchLatched;
    }
    if (this.runToggle && raw.pressed.has(this.bindings.run)) {
      this.runLatched = !this.runLatched;
    }
    if (raw.pressed.has(this.bindings.prone)) {
      this.proneLatched = !this.proneLatched;
      if (this.proneLatched) this.crouchLatched = false;
    }
    const crouchHeld = this.crouchToggle ? this.crouchLatched : held.has(this.bindings.crouch);
    const doubleTapRun = this.updateDoubleTap(raw, stepMs);
    if (crouchHeld) this.doubleTapLatched.clear();
    const shiftRun = this.runToggle ? this.runLatched : held.has(this.bindings.run);
    const runHeld = shiftRun || (doubleTapRun && !crouchHeld);
    if (crouchHeld || runHeld || jump) this.proneLatched = false;
    const adsHeld = raw.secondaryHeld;
    const holdBreath = adsHeld && held.has(this.bindings.run);
    const scopeCycle = raw.pressed.has(this.bindings.scopeCycle ?? 'KeyT');
    const magCycle = raw.pressed.has(this.bindings.magCycle ?? 'KeyM');
    const melee = raw.pressed.has(this.bindings.melee ?? 'KeyK');
    // Tactical lean: Q/E while ADS (zero conflict with E grab or Q/F carry rotate).
    const lean = adsHeld
      ? (held.has('KeyE') ? 1 : 0) - (held.has('KeyQ') ? 1 : 0)
      : 0;
    this.current = {
      hint,
      jump,
      crouch: crouchHeld,
      prone: this.proneLatched,
      freeLook: held.has(this.bindings.freeLook) || held.has('AltRight'),
      shoulderSwap: raw.pressed.has(this.bindings.shoulderSwap),
      lean,
      holster: raw.pressed.has(this.bindings.holster),
      fire: raw.primaryPressed,
      fireHeld: raw.primaryHeld,
      ads: adsHeld,
      reload: raw.pressed.has(this.bindings.reload),
      weaponNext: adsHeld ? false : raw.pressed.has(this.bindings.weaponNext),
      fireModeNext: raw.pressed.has(this.bindings.fireMode),
      scopeCycle,
      magCycle,
      melee,
      holdBreath,
      weaponSlot: this.slotFrom(raw),
      moveX,
      moveZ,
      run: runHeld,
      lookDeltaX: look.x,
      lookDeltaY: look.y,
      primary: adsHeld ? false : raw.pressed.has(this.bindings.primary),
      secondary: raw.pressed.has(this.bindings.secondary),
      cancel: raw.pressed.has(this.bindings.cancel),
      pause: raw.pressed.has(this.bindings.pause),
      rotate: 0
    };
    return this.current;
  }

  /** Digit key -> 0-based weapon slot for this step, or null (last slot key wins). */
  private slotFrom(raw: RawInputSample): number | null {
    let slot: number | null = null;
    for (let index = 0; index < this.bindings.weaponSlots.length; index += 1) {
      const code = this.bindings.weaponSlots[index];
      if (code !== undefined && raw.pressed.has(code)) slot = index;
    }
    return slot;
  }

  /** Clear the visible snapshot (blur / visibilitychange — EC-BRN-05). */
  clearSnapshot(): void {
    this.current = EMPTY_ACTIONS;
    this.lastTapMs.clear();
    this.doubleTapLatched.clear();
  }

  private rebuildDirectionCodes(): void {
    const b = this.bindings;
    const codes: string[] = [b.forward, b.back, b.left, b.right];
    const arrows = [
      ARROW_FOR_DIRECTION.forward,
      ARROW_FOR_DIRECTION.back,
      ARROW_FOR_DIRECTION.left,
      ARROW_FOR_DIRECTION.right
    ];
    for (const arrow of arrows) {
      if (!codes.includes(arrow)) codes.push(arrow);
    }
    this.cachedDirectionCodes = codes;
  }

  private directionCodes(): ReadonlyArray<string> {
    return this.cachedDirectionCodes;
  }

  private hasDirection(set: ReadonlySet<string>, primary: string, arrowAlias: string): boolean {
    if (set.has(primary)) return true;
    const b = this.bindings;
    return (
      arrowAlias !== b.forward &&
      arrowAlias !== b.back &&
      arrowAlias !== b.left &&
      arrowAlias !== b.right &&
      set.has(arrowAlias)
    );
  }

  private updateDoubleTap(raw: RawInputSample, nowMs: number): boolean {
    const held = raw.held;
    const released = raw.released;
    const pressed = raw.pressed;

    // Drop any latch whose key was released this step or is no longer held.
    for (const key of this.doubleTapLatched) {
      if (!held.has(key) || released.has(key)) {
        this.doubleTapLatched.delete(key);
      }
    }

    const dirs = this.directionCodes();
    let triggeredThisStep = false;
    let freshDirectionPressed = false;
    const freshKeys = this.freshKeysScratch;
    freshKeys.length = 0;
    for (const code of dirs) {
      if (!pressed.has(code)) continue;
      freshDirectionPressed = true;
      freshKeys.push(code);
      const prev = this.lastTapMs.get(code);
      if (prev !== undefined && nowMs >= prev && nowMs - prev <= DOUBLE_TAP_WINDOW_MS) {
        triggeredThisStep = true;
        if (held.has(code)) {
          this.doubleTapLatched.add(code);
        }
      }
    }

    if (triggeredThisStep) {
      // Consume the tap pair so a later single tap starts fresh.
      this.lastTapMs.clear();
    } else if (freshDirectionPressed) {
      // Switching to another direction key cancels the prior pending tap.
      this.lastTapMs.clear();
      for (const code of freshKeys) {
        this.lastTapMs.set(code, nowMs);
      }
    }

    return triggeredThisStep || this.doubleTapLatched.size > 0;
  }

  private clampedLook(raw: RawInputSample): { x: number; y: number } {
    const cap = this.bindings.maxLookDeltaPerStep;
    const clampDelta = (value: number): number =>
      Number.isFinite(value) ? Math.min(Math.max(value, -cap), cap) : 0;
    this.lookScratch.x = clampDelta(raw.lookDeltaX * this.lookScaleX);
    this.lookScratch.y = clampDelta(raw.lookDeltaY * this.lookScaleY);
    return this.lookScratch;
  }
}

/** Convenience factory for tests: a neutral sample with optional overrides. */
export function neutralSample(overrides: Partial<RawInputSample> = {}): RawInputSample {
  return {
    held: new Set<string>(),
    pressed: new Set<string>(),
    released: new Set<string>(),
    lookDeltaX: 0,
    lookDeltaY: 0,
    primaryHeld: false,
    primaryPressed: false,
    primaryReleased: false,
    secondaryHeld: false,
    secondaryPressed: false,
    secondaryReleased: false,
    ...overrides
  };
}