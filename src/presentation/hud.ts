/**
 * L4 — HUD (ARCH §33.1 surfaces, ADR-010: DOM overlay + CSS, no framework).
 *
 * The HUD is a *read-model consumer*: `render()` is handed a snapshot, `toast()`
 * is handed an event's text, and the only thing that ever leaves the HUD is an
 * intent (`onHintRequest` / `onScannerRequest`). It owns no game state and cannot
 * reach back into the world (§33.2 rule 2) — the composition root wires the
 * intents to the systems that own them, and they validate.
 *
 * Two production constraints shaped this file:
 *
 *   1. **Cheap per frame** (§33.2 rule 5, HUD < 0.5 ms/frame at p95). `render()`
 *      is safe to call every frame: every write goes through `setText` /
 *      `setClass` / `setAttr`, which no-op when the value is unchanged, and list
 *      rows (materials, blueprints, toasts) are *pooled* — a steady-state frame
 *      allocates no DOM structure and mutates no text.
 *   2. **No injected markup.** The static skeleton is built once from a literal
 *      template with **zero interpolation**; every data-derived value — names,
 *      key labels, requirement text, hint text, notices — travels through
 *      `textContent`, so a hostile string such as `<img src=x onerror=1>` can
 *      only ever be read as text, never parsed as markup.
 *
 * Wireframe of the surfaces (§33.1, MVP):
 *
 *   ┌ objective ───────────────┐              ┌ toasts (aria-live) ─┐
 *   │ title · state            │              └─────────────────────┘
 *   │ ⚠ failed requirement     │      ⦿ reticle
 *   │                          │   target · VERB · [key] · ✓ compatible
 *   │                          │
 *   │                          │   held name · socket ▣ occupied (while carrying)
 *   │                          │   [Q][F] rotate   [E] confirm   [R] drop   [Esc] cancel
 *   │                          │
 *   │ log ─────────────────────┤              save note
 *   │ FIELD LOG — 1 entry      │
 *   │ ▏Clue title              │
 *   │ ▏“the plate's words…”    │
 *   └                          ┘
 *   resources ───────────────┐
 *   parts / materials / bp   │   hint ───────────────────────────┐
 *   └─────────────────────────┘    L1 · Environmental cue  [H] Hint │
 *                                  hint text…                       │
 *                                  scan: <failed requirement>        │
 *                                  [ Scanner ready / recharging ]    │
 */

/**
 * Visible heading of the log surface. The count is appended by `renderLog` from the
 * entries themselves, so the label and the list can never disagree (§33.2 rule 1).
 */
const LOG_HEADING = 'Field log';

/** Socket validity vocabulary of the manipulation strip (§33.1). */
export type HudSocketState = 'none' | 'preview' | 'reward' | 'punish' | 'occupied' | 'invalid' | 'blocked';

/**
 * Scanner affordance vocabulary (M10): locked without the blueprint, then the reveal's
 * own three states. One union, so the button's words, class and disabled flag all come
 * from one place (§33.2 rule 1).
 */
export type HudScannerState = 'locked' | 'ready' | 'scanning' | 'cooling';

/** Toast severity; each kind is also spelled out as text, never colour alone. */
export type HudToastKind = 'info' | 'warn' | 'error';

/** Focus/reticle line: what the player is looking at, and whether it would work. */
export interface HudFocusView {
  readonly targetName: string | null;
  /** Prompt verb from `InteractionSystem` ('Grab' | 'Remove' | 'Read' | …). */
  readonly verb: string | null;
  /** Key label from the binding map — a key name is never authored in markup (§33.2 rule 1). */
  readonly keyLabel: string | null;
  /** `null` = no candidate to judge (nothing focused, or nothing carryable in range). */
  readonly valid: boolean | null;
}

/** Manipulation strip: what is held, how to act on it, and how the socket reads. */
export interface HudManipulationView {
  readonly heldName: string | null;
  readonly rotateKey: string;
  /** Second rotate key (the other direction). Absent hides its chip. */
  readonly rotateRightKey?: string | undefined;
  /** Drop key. Absent hides the drop chip. */
  readonly dropKey?: string | undefined;
  readonly confirmKey: string;
  readonly cancelKey: string;
  readonly socketState: HudSocketState;
}

/**
 * The machine's live output against its declared ceiling (Branch C's teaching: a feed can be
 * too much). The numbers are the graph's own derived values, not a HUD calculation.
 */
export interface HudMachineMeter {
  /** The carrier in the machine's vocabulary ('Pressure', 'Rotation', 'Torque'). */
  readonly label: string;
  /** The machine's highest derived output right now (0 before anything is connected). */
  readonly value: number;
  /** The machine's declared ceiling, or null when it declares none. */
  readonly ceiling: number | null;
  /** True when the machine's derived state reports `overpressure`. */
  readonly over: boolean;
  /** Exact target required by the active puzzle's `output` requirement, if any. */
  readonly target?: number | undefined;
  /** Current derived spin direction, if any. */
  readonly spin?: 'cw' | 'ccw' | undefined;
  /** Required spin direction from the active puzzle, if any. */
  readonly wantedSpin?: 'cw' | 'ccw' | undefined;
}

/** Objective line: which puzzle, where it stands, and the outstanding requirement. */
export interface HudObjectiveView {
  readonly puzzleTitle: string | null;
  /** 'InProgress' | 'Assembled' | 'Validated' | 'Complete' | … (owner's vocabulary). */
  readonly state: string | null;
  /** Plain language, authored per requirement id in the puzzle data (never re-worded here). */
  readonly failedText: string | null;
  /**
   * The active machine's live meter, or null when no machine stands behind the puzzle. A
   * ceiling the player can read before failing is what makes an over-feed a lesson rather
   * than a surprise; the words never substitute for the failure line, they sit beside it.
   */
  readonly meter: HudMachineMeter | null;
}

/** Resource panel (§27.3: compact, no grid inventory in the MVP). */
export interface HudResourceView {
  readonly partsHeld: number;
  readonly partsRequired: number;
  readonly materials: ReadonlyArray<{ readonly kind: string; readonly count: number }>;
  readonly blueprints: ReadonlyArray<string>;
  /**
   * ARCH §28 forged upgrades (`title` + `level/maxLevel`). Empty until the first forge, so a
   * fresh save shows no row at all — the panel grows when the player has something to see.
   * The HUD formats levels and never decides whether an upgrade is affordable.
   */
  readonly upgrades: ReadonlyArray<{
    readonly id: string;
    readonly title: string;
    readonly level: number;
    readonly maxLevel: number;
  }>;
}

/** Hint affordance + the one MVP scanner blueprint (§29, §27.3). */
export interface HudHintView {
  /** Escalation ladder level, 0…4 (§29.1). */
  readonly level: number;
  readonly levelName: string;
  /** Hint text for that level, or null at L0 — the HUD never invents an escalation. */
  readonly text: string | null;
  /** Hint key from the binding map. The API carries one key, so the scanner is pointer-only. */
  readonly keyLabel: string;
  /**
   * §27.3/§29.3: the scanner unlock is the single MVP blueprint, so `locked` until it is
   * owned; afterwards the state is the reveal's own (ready → scanning → cooling), which
   * is what makes the cooldown visible instead of a button that sometimes does nothing.
   */
  readonly scannerState: HudScannerState;
  /** While a reveal is on screen: the failed requirement in plain language (§33.1). */
  readonly scannerText: string | null;
}

/**
 * One discovered log entry (§12.2 "Discovered clues / log entries", consumers
 * "Story UI, HUD"). The text is authored content, so it arrives already resolved:
 * the HUD speaks data's words and never looks content up itself (§33.2 rule 1).
 */
export interface HudLogEntryView {
  readonly id: string;
  readonly title: string;
  /** The plate/record's own words. Empty = resolve to the title line alone. */
  readonly text: string;
}

/** One-shot platform guidance line: what the pointer/keyboard surface needs *right now*. */
export interface HudCaptureView {
  /**
   * When true the mouse is captured and the cursor hidden: look with the mouse,
   * click to interact, Esc to release.
   */
  readonly pointerLocked: boolean;
  /** When true the browser refused mouse capture but raw look still works. */
  readonly pointerLockUnavailable: boolean;
}

/** Static entry line of the HUD: how to pick up the mouse and keyboard (§33.1). */

/**
 * The field log: what the player has actually discovered, in the order the owner
 * reports it. Empty means nothing has been found, and the surface hides — an empty
 * box would read as "there is nothing to find", which is the opposite of the truth.
 */
export interface HudLogView {
  readonly entries: ReadonlyArray<HudLogEntryView>;
}

/**
 * One frame's worth of HUD state. Read-only by construction: the HUD stores the
 * reference it was handed, so producers must treat it as immutable.
 */
/**
 * The weapon surface (weapons pass, 16/10/2026). Absent = no weapon system composed (the
 * `?guns=0` escape hatch), and the whole block is hidden so the pre-pass HUD is untouched.
 * Numbers come from `WeaponSystem`'s own read model — the HUD never derives an ammo count.
 */
export type HudScopeZoom = '1x' | '2x' | '3x' | '4x';
export type HudMagMod = 'stock' | 'extended' | 'quickdraw' | 'ext-quickdraw';

export interface HudWeaponView {
  readonly name: string;
  readonly classLabel: string;
  readonly magazine: number;
  readonly magazineSize: number;
  readonly reserve: number;
  /** `AUTO` / `SINGLE` / `BURST`, from the weapon's own vocabulary (`FIRE_MODE_LABEL`). */
  readonly fireModeLabel: string;
  /** True when the held weapon has more than one mode to cycle to (`B`). */
  readonly canCycleFireMode: boolean;
  readonly activeSlot: number;
  readonly slotNames: ReadonlyArray<string>;
  readonly reloading: boolean;
  /** 0…1 while reloading, 0 otherwise. */
  readonly reloadProgress: number;
  /** 0…1 aim blend: the sights are up. */
  readonly adsBlend: number;
  /** Cone radius in radians right now — the crosshair's own gap. */
  readonly spread: number;
  readonly canFire: boolean;
  /**
   * Why the trigger did nothing this step, in words, or null when it worked. A trigger that
   * silently does nothing is indistinguishable from a broken one, so this is spoken (§33.2).
   */
  readonly notice: string | null;
  /** v5.3.0 optical scope magnification (`1x` hides the optical reticle overlay). */
  readonly scope?: HudScopeZoom | undefined;
  /** True while ADS with a magnified optic active. */
  readonly scopeActive?: boolean | undefined;
  /** True while holding breath to steady scoped sway. */
  readonly holdingBreath?: boolean | undefined;
  /** Magazine attachment tier. */
  readonly magMod?: HudMagMod | undefined;
  /** True while a knife melee slash is active. */
  readonly meleeActive?: boolean | undefined;
  /** 0…1 brief center-screen X hitmarker flash intensity. */
  readonly hitMarker?: number | undefined;
}

export interface HudSnapshot {
  readonly focus: HudFocusView;
  readonly manipulation: HudManipulationView;
  /** Weapon block (weapons pass); null hides it entirely. */
  readonly weapon: HudWeaponView | null;
  readonly objective: HudObjectiveView;
  readonly resources: HudResourceView;
  /** §12.2's canonical seen-id set, resolved to words by the composition root. */
  readonly log: HudLogView;
  readonly hint: HudHintView;
  /** Recovery/save notice (§31.6) — null while the last load was clean. */
  readonly saveNote: string | null;
  /** Pointer/keyboard entry guidance (§33.1) — null once the capture is settled. */
  readonly entry: HudCaptureView | null;
}


/**
 * Toast lifetimes in seconds. Exported so the composition root and the tests read
 * the same number: a `warn`/`error` notice is worth more reading time than an
 * `info` one, and that policy must not be duplicated as a magic number elsewhere.
 */
export const HUD_TOAST_LIFETIME_SECONDS: Readonly<Record<HudToastKind, number>> = {
  info: 4,
  warn: 6,
  error: 6
};

/** Bounded toast buffer: notices are transient, so losing the oldest is correct. */
const MAX_VISIBLE_TOASTS = 4;

/** Socket vocabulary in render order — also the CSS class suffixes of the strip. */
const SOCKET_STATES: ReadonlyArray<HudSocketState> = [
  'none',
  'preview',
  'reward',
  'punish',
  'occupied',
  'invalid',
  'blocked'
];

/** Icon + written label per socket state, so validity never rides on colour alone. */
const SOCKET_STATE_ICON: Readonly<Record<HudSocketState, string>> = {
  none: '—',
  preview: '◇',
  reward: '◆',
  punish: '!',
  occupied: '▣',
  invalid: '✕',
  blocked: '▨'
};

const SOCKET_STATE_TEXT: Readonly<Record<HudSocketState, string>> = {
  none: 'No socket in range',
  preview: 'Socket compatible — confirm to dock',
  reward: 'Aligned — confirm to dock',
  punish: 'Seat it square — rotate to align',
  occupied: 'Socket occupied',
  invalid: 'Socket incompatible with the held part',
  blocked: 'Socket blocked by geometry'
};

/** Scanner states in render order — also the CSS class suffixes of the button. */
const SCANNER_STATES: ReadonlyArray<HudScannerState> = ['locked', 'ready', 'scanning', 'cooling'];

/**
 * Scanner button words per state. One table for the visible label *and* the aria-label:
 * a locked scanner names its missing blueprint (§27.3), and a recharging one says so,
 * so a refusal is never silent (§29.2's "always responds immediately").
 */
const SCANNER_STATE_TEXT: Readonly<Record<HudScannerState, string>> = {
  locked: 'Scanner locked — blueprint required',
  ready: 'Scanner ready',
  scanning: 'Scanning…',
  cooling: 'Scanner recharging'
};

const TOAST_KIND_ICON: Readonly<Record<HudToastKind, string>> = {
  info: 'i',
  warn: '!',
  error: '×'
};

const TOAST_KIND_LABEL: Readonly<Record<HudToastKind, string>> = {
  info: 'Info',
  warn: 'Warning',
  error: 'Error'
};

/**
 * Static skeleton — built once at construction and never rebuilt, so it contains
 * no data and needs no sanitising. Everything variable is written later through
 * `textContent` (see the file header).
 */
const HUD_MARKUP = `
<div class="gw-hud-reticle" aria-hidden="true">
  <span class="gw-hud-reticle-tick gw-hud-reticle-tick--n"></span>
  <span class="gw-hud-reticle-tick gw-hud-reticle-tick--s"></span>
  <span class="gw-hud-reticle-tick gw-hud-reticle-tick--e"></span>
  <span class="gw-hud-reticle-tick gw-hud-reticle-tick--w"></span>
</div>
<div class="gw-hud-hitmarker gw-hud-hidden" aria-hidden="true">
  <svg viewBox="0 0 32 32" width="32" height="32" focusable="false">
    <line x1="6" y1="6" x2="12" y2="12" stroke="#0c0e10" stroke-width="3.6" stroke-linecap="round"/>
    <line x1="26" y1="6" x2="20" y2="12" stroke="#0c0e10" stroke-width="3.6" stroke-linecap="round"/>
    <line x1="6" y1="26" x2="12" y2="20" stroke="#0c0e10" stroke-width="3.6" stroke-linecap="round"/>
    <line x1="26" y1="26" x2="20" y2="20" stroke="#0c0e10" stroke-width="3.6" stroke-linecap="round"/>
    <line x1="6" y1="6" x2="12" y2="12" stroke="#f4f7fa" stroke-width="1.8" stroke-linecap="round"/>
    <line x1="26" y1="6" x2="20" y2="12" stroke="#f4f7fa" stroke-width="1.8" stroke-linecap="round"/>
    <line x1="6" y1="26" x2="12" y2="20" stroke="#f4f7fa" stroke-width="1.8" stroke-linecap="round"/>
    <line x1="26" y1="26" x2="20" y2="20" stroke="#f4f7fa" stroke-width="1.8" stroke-linecap="round"/>
  </svg>
</div>
<div class="gw-hud-scope gw-hud-hidden" aria-hidden="true">
  <div class="gw-hud-scope-vignette"></div>
  <svg class="gw-hud-scope-svg gw-hud-scope-svg--2x gw-hud-hidden" viewBox="0 0 240 240" width="240" height="240" focusable="false">
    <circle cx="120" cy="120" r="96" fill="none" stroke="rgba(12,14,16,0.9)" stroke-width="4"/>
    <circle cx="120" cy="120" r="94" fill="none" stroke="rgba(216,222,230,0.45)" stroke-width="1.2"/>
    <circle cx="120" cy="120" r="24" fill="none" stroke="rgba(232,178,58,0.88)" stroke-width="1.5"/>
    <line x1="68" y1="120" x2="96" y2="120" stroke="rgba(216,222,230,0.8)" stroke-width="1.3"/>
    <line x1="144" y1="120" x2="172" y2="120" stroke="rgba(216,222,230,0.8)" stroke-width="1.3"/>
    <line x1="120" y1="68" x2="120" y2="96" stroke="rgba(216,222,230,0.8)" stroke-width="1.3"/>
    <line x1="120" y1="144" x2="120" y2="172" stroke="rgba(216,222,230,0.8)" stroke-width="1.3"/>
    <polyline points="114,126 120,119 126,126" fill="none" stroke="rgba(232,178,58,0.96)" stroke-width="1.8" stroke-linejoin="round"/>
    <circle cx="120" cy="120" r="1.6" fill="#e8b23a"/>
  </svg>
  <svg class="gw-hud-scope-svg gw-hud-scope-svg--3x gw-hud-hidden" viewBox="0 0 260 260" width="260" height="260" focusable="false">
    <circle cx="130" cy="130" r="108" fill="none" stroke="rgba(12,14,16,0.92)" stroke-width="5"/>
    <circle cx="130" cy="130" r="105" fill="none" stroke="rgba(216,222,230,0.42)" stroke-width="1.2"/>
    <line x1="25" y1="130" x2="112" y2="130" stroke="rgba(216,222,230,0.78)" stroke-width="1.1"/>
    <line x1="148" y1="130" x2="235" y2="130" stroke="rgba(216,222,230,0.78)" stroke-width="1.1"/>
    <line x1="130" y1="25" x2="130" y2="112" stroke="rgba(216,222,230,0.78)" stroke-width="1.1"/>
    <line x1="130" y1="148" x2="130" y2="235" stroke="rgba(216,222,230,0.78)" stroke-width="1.1"/>
    <line x1="112" y1="130" x2="148" y2="130" stroke="rgba(232,178,58,0.92)" stroke-width="1.2"/>
    <line x1="130" y1="112" x2="130" y2="148" stroke="rgba(232,178,58,0.92)" stroke-width="1.2"/>
    <line x1="123" y1="148" x2="137" y2="148" stroke="rgba(216,222,230,0.88)" stroke-width="1.2"/>
    <line x1="121" y1="166" x2="139" y2="166" stroke="rgba(216,222,230,0.88)" stroke-width="1.2"/>
    <line x1="119" y1="184" x2="141" y2="184" stroke="rgba(216,222,230,0.88)" stroke-width="1.2"/>
    <line x1="117" y1="202" x2="143" y2="202" stroke="rgba(216,222,230,0.88)" stroke-width="1.2"/>
    <line x1="94" y1="126" x2="94" y2="134" stroke="rgba(216,222,230,0.7)" stroke-width="1.1"/>
    <line x1="166" y1="126" x2="166" y2="134" stroke="rgba(216,222,230,0.7)" stroke-width="1.1"/>
    <circle cx="130" cy="130" r="1.8" fill="#e8b23a"/>
  </svg>
  <svg class="gw-hud-scope-svg gw-hud-scope-svg--4x gw-hud-hidden" viewBox="0 0 280 280" width="280" height="280" focusable="false">
    <circle cx="140" cy="140" r="118" fill="none" stroke="rgba(12,14,16,0.94)" stroke-width="6"/>
    <circle cx="140" cy="140" r="114" fill="none" stroke="rgba(216,222,230,0.4)" stroke-width="1.2"/>
    <line x1="26" y1="140" x2="112" y2="140" stroke="rgba(216,222,230,0.72)" stroke-width="1.2"/>
    <line x1="168" y1="140" x2="254" y2="140" stroke="rgba(216,222,230,0.72)" stroke-width="1.2"/>
    <line x1="140" y1="152" x2="140" y2="252" stroke="rgba(216,222,230,0.85)" stroke-width="1.3"/>
    <polyline points="131,148 140,138 149,148" fill="none" stroke="#e07b2f" stroke-width="2.1" stroke-linejoin="round"/>
    <line x1="129" y1="162" x2="151" y2="162" stroke="rgba(216,222,230,0.9)" stroke-width="1.3"/>
    <line x1="126" y1="178" x2="154" y2="178" stroke="rgba(216,222,230,0.9)" stroke-width="1.3"/>
    <line x1="123" y1="196" x2="157" y2="196" stroke="rgba(216,222,230,0.9)" stroke-width="1.3"/>
    <line x1="120" y1="216" x2="160" y2="216" stroke="rgba(216,222,230,0.9)" stroke-width="1.3"/>
    <line x1="106" y1="135" x2="106" y2="145" stroke="rgba(216,222,230,0.75)" stroke-width="1.1"/>
    <line x1="88" y1="136" x2="88" y2="144" stroke="rgba(216,222,230,0.65)" stroke-width="1.1"/>
    <line x1="174" y1="135" x2="174" y2="145" stroke="rgba(216,222,230,0.75)" stroke-width="1.1"/>
    <line x1="192" y1="136" x2="192" y2="144" stroke="rgba(216,222,230,0.65)" stroke-width="1.1"/>
    <circle cx="140" cy="140" r="1.4" fill="#e07b2f"/>
  </svg>
  <div class="gw-hud-scope-meta">
    <span class="gw-hud-scope-zoom"></span>
    <span class="gw-hud-scope-breath gw-hud-hidden">● STEADY</span>
  </div>
</div>
<div class="gw-hud-entry" role="status"></div>
<div class="gw-hud-surface gw-hud-focus">
  <span class="gw-hud-focus-line">
    <span class="gw-hud-focus-name"></span>
    <span class="gw-hud-focus-verb"></span>
    <kbd class="gw-hud-key gw-hud-focus-key"></kbd>
    <span class="gw-hud-focus-validity"></span>
  </span>
</div>
<div class="gw-hud-left">
  <div class="gw-hud-surface gw-hud-objective">
    <span class="gw-hud-objective-title"></span>
    <span class="gw-hud-objective-state"></span>
    <span class="gw-hud-objective-failure">
      <span class="gw-hud-objective-failure-tag" aria-hidden="true">⚠</span>
      <span class="gw-hud-objective-failure-text"></span>
    </span>
    <span class="gw-hud-objective-meter"></span>
  </div>
  <div class="gw-hud-surface gw-hud-log">
    <span class="gw-hud-log-heading"></span>
    <ul class="gw-hud-log-list"></ul>
  </div>
</div>
<div class="gw-hud-surface gw-hud-resources">
  <span class="gw-hud-parts"></span>
  <span class="gw-hud-resources-label">Materials</span>
  <ul class="gw-hud-materials"></ul>
  <span class="gw-hud-resources-label">Blueprints</span>
  <ul class="gw-hud-blueprints"></ul>
  <span class="gw-hud-resources-label gw-hud-upgrades-label">Upgrades</span>
  <ul class="gw-hud-upgrades"></ul>
</div>
<div class="gw-hud-surface gw-hud-weapon">
  <span class="gw-hud-weapon-name"></span>
  <span class="gw-hud-weapon-class"></span>
  <span class="gw-hud-weapon-ammo"></span>
  <span class="gw-hud-weapon-mode"></span>
  <span class="gw-hud-weapon-state"></span>
  <div class="gw-hud-weapon-mods">
    <span class="gw-hud-weapon-chip gw-hud-weapon-scope"></span>
    <span class="gw-hud-weapon-chip gw-hud-weapon-mag"></span>
    <span class="gw-hud-weapon-hints">[T] Scope · [M] Mag · [K] Knife</span>
  </div>
  <ul class="gw-hud-weapon-slots"></ul>
</div>
<div class="gw-hud-surface gw-hud-manipulation">
  <span class="gw-hud-held"></span>
  <span class="gw-hud-socket">
    <span class="gw-hud-socket-icon" aria-hidden="true"></span>
    <span class="gw-hud-socket-text"></span>
  </span>
  <span class="gw-hud-bindings">
    <span class="gw-hud-binding"><kbd class="gw-hud-key gw-hud-rotate-key"></kbd><kbd class="gw-hud-key gw-hud-rotate-right-key"></kbd> rotate</span>
    <span class="gw-hud-binding"><kbd class="gw-hud-key gw-hud-confirm-key"></kbd> confirm</span>
    <span class="gw-hud-binding gw-hud-drop-binding"><kbd class="gw-hud-key gw-hud-drop-key"></kbd> drop</span>
    <span class="gw-hud-binding"><kbd class="gw-hud-key gw-hud-cancel-key"></kbd> cancel</span>
  </span>
</div>
<div class="gw-hud-surface gw-hud-hint">
  <span class="gw-hud-hint-level"></span>
  <button type="button" class="gw-hud-hint-button">
    <kbd class="gw-hud-key gw-hud-hint-key"></kbd><span class="gw-hud-hint-button-label">Hint</span>
  </button>
  <button type="button" class="gw-hud-scanner-button">
    <span class="gw-hud-scanner-label">Scanner</span>
  </button>
  <p class="gw-hud-hint-text"></p>
  <p class="gw-hud-scanner-text"></p>
</div>
<div class="gw-hud-toasts" aria-live="polite" aria-relevant="additions">
  <ul class="gw-hud-toast-list"></ul>
</div>
<p class="gw-hud-save-note" role="status"></p>
`;
const MAG_MOD_LABEL: Readonly<Record<HudMagMod, string>> = {
  stock: 'MAG STOCK',
  extended: 'MAG EXT',
  quickdraw: 'MAG QD',
  'ext-quickdraw': 'MAG EXT+QD'
};

/**
 * How many screen pixels one radian of cone becomes in the drawn crosshair. 0.004 rad (the
 * rifle's first-shot cone) is about 7 px of gap, and the widest authored ceiling (0.12 rad)
 * lands near 210 px — the crosshair is genuinely open, never a decorative wobble.
 */
const RETICLE_PIXELS_PER_RADIAN = 1750;

/** A derived magnitude as words: 1, 1.5, 2.5 — never `1.0000000000000002`. */
function formatMeterValue(value: number): string {
  const finite = Number.isFinite(value) ? value : 0;
  return String(Math.round(finite * 100) / 100);
}

/**
 * Change-only text write (§33.2 rule 5). `textContent` is *not* a layout-flushing
 * property, so the read is cheap; the write is what must be avoided.
 */
function setText(element: Element, value: string): void {
  if (element.textContent !== value) element.textContent = value;
}

function setClass(element: Element, className: string, on: boolean): void {
  if (element.classList.contains(className) !== on) element.classList.toggle(className, on);
}

function setHidden(element: Element, hidden: boolean): void {
  setClass(element, 'gw-hud-hidden', hidden);
}

function setAttr(element: Element, name: string, value: string): void {
  if (element.getAttribute(name) !== value) element.setAttribute(name, value);
}

/** The skeleton is authored here, so a missing node is a bug in this file — fail loudly. */
function requireChild<T extends Element>(host: HTMLElement, selector: string): T {
  const found = host.querySelector<T>(selector);
  if (found === null) throw new Error(`ERR-HUD-01: HUD skeleton is missing "${selector}"`);
  return found;
}

/** One live toast: its element plus the seconds it still has to live. */
interface ToastEntry {
  readonly element: HTMLLIElement;
  remaining: number;
}

/** Pooled upgrade row (§28), same reuse rule as the material row below. */
interface UpgradeRow {
  readonly element: HTMLLIElement;
  readonly title: HTMLSpanElement;
  readonly level: HTMLSpanElement;
}

/** Pooled material row, reused across renders instead of rebuilt (§33.2 rule 5). */
interface MaterialRow {
  readonly element: HTMLLIElement;
  readonly kind: HTMLElement;
  readonly count: HTMLElement;
}

/** Pooled blueprint row. */
interface BlueprintRow {
  readonly element: HTMLLIElement;
}

/** Pooled field-log row: one discovered entry's title + words. */
interface LogRow {
  readonly element: HTMLLIElement;
  readonly title: HTMLElement;
  readonly text: HTMLElement;
}

/**
 * §33.1 HUD — renders snapshots, emits intents, mutates nothing else.
 *
 * The caller constructs it once with the `#hud-root` element and then:
 *
 * ```ts
 * hud.render(snapshot);   // every frame, or on change — both are cheap
 * hud.update(dt);         // once per rendered frame, seconds
 * hud.toast('Blueprint unlocked: scanner');
 * ```
 */
export class Hud {
  private readonly root: HTMLElement;
  private readonly host: HTMLDivElement;

  // Focus line
  private readonly focusSurface: HTMLElement;
  private readonly focusLine: HTMLElement;
  private readonly focusName: HTMLElement;
  private readonly focusVerb: HTMLElement;
  private readonly focusKey: HTMLElement;
  private readonly focusValidity: HTMLElement;

  // Objective line
  private readonly objectiveTitle: HTMLElement;
  private readonly objectiveState: HTMLElement;
  private readonly objectiveFailureRow: HTMLElement;
  private readonly objectiveFailure: HTMLElement;
  private readonly objectiveMeter: HTMLElement;

  // Resources
  private readonly parts: HTMLElement;
  private readonly materialsList: HTMLUListElement;
  private readonly blueprintsList: HTMLUListElement;
  private readonly upgradesLabel: HTMLElement;
  private readonly upgradesList: HTMLUListElement;
  private readonly materialRows: MaterialRow[] = [];
  private readonly blueprintRows: BlueprintRow[] = [];
  private readonly upgradeRows: UpgradeRow[] = [];
  /** Last reconciled list contents: equal signature ⇒ the DOM is already correct. */
  private materialSignature = '\u0000';
  private blueprintSignature = '\u0000';
  private upgradeSignature = '\u0000';

  // Field log (§12.2 log entries)
  private readonly logSurface: HTMLElement;
  private readonly logHeading: HTMLElement;
  private readonly logList: HTMLUListElement;
  private readonly logRows: LogRow[] = [];
  private logSignature = '\u0000';

  // Weapon block (weapons pass)
  private readonly weaponSurface: HTMLElement;
  private readonly weaponName: HTMLElement;
  private readonly weaponClass: HTMLElement;
  private readonly weaponAmmo: HTMLElement;
  private readonly weaponMode: HTMLElement;
  private readonly weaponState: HTMLElement;
  private readonly weaponScopeChip: HTMLElement;
  private readonly weaponMagChip: HTMLElement;
  private readonly weaponSlots: HTMLUListElement;
  private readonly weaponSlotRows: HTMLLIElement[] = [];
  private weaponSlotSignature = '\u0000';
  private readonly reticle: HTMLElement;
  private readonly hitmarker: HTMLElement;
  private readonly scopeOverlay: HTMLElement;
  private readonly scopeSvg2x: HTMLElement;
  private readonly scopeSvg3x: HTMLElement;
  private readonly scopeSvg4x: HTMLElement;
  private readonly scopeZoomLabel: HTMLElement;
  private readonly scopeBreath: HTMLElement;
  private reducedMotion: boolean;
  private lastSocketState: HudSocketState | null = null;
  private lastScannerState: HudScannerState | null = null;
  private lastScope: HudScopeZoom | null = null;
  private lastMagMod: HudMagMod | null = null;
  private lastScopeSvg: HudScopeZoom | '' | null = null;

  // Manipulation strip
  private readonly manipulationSurface: HTMLElement;
  private readonly held: HTMLElement;
  private readonly bindings: HTMLElement;
  private readonly socket: HTMLElement;
  private readonly socketIcon: HTMLElement;
  private readonly socketText: HTMLElement;
  private readonly rotateKey: HTMLElement;
  private readonly rotateRightKey: HTMLElement;
  private readonly dropBinding: HTMLElement;
  private readonly dropKey: HTMLElement;
  private readonly confirmKey: HTMLElement;
  private readonly cancelKey: HTMLElement;

  // Hint + scanner
  private readonly hintLevel: HTMLElement;
  private readonly hintText: HTMLElement;
  private readonly hintKey: HTMLElement;
  private readonly hintButton: HTMLButtonElement;
  private readonly scannerButton: HTMLButtonElement;
  private readonly scannerLabel: HTMLElement;
  private readonly scannerText: HTMLElement;

  // Notices
  private readonly entryLine: HTMLElement;
  private readonly saveNote: HTMLElement;
  private readonly toastList: HTMLUListElement;
  private readonly toasts: ToastEntry[] = [];

  private hintHandler: (() => void) | null = null;
  private scannerHandler: (() => void) | null = null;
  private lastRendered: HudSnapshot | null = null;
  private disposed = false;

  private readonly handleHintClick = (): void => {
    if (this.disposed) return;
    this.hintHandler?.();
  };

  private readonly handleScannerClick = (): void => {
    if (this.disposed) return;
    this.scannerHandler?.();
  };

  constructor(root: HTMLElement) {
    this.root = root;
    const doc = root.ownerDocument;

    this.host = doc.createElement('div');
    this.host.className = 'gw-hud';
    // Static markup, zero interpolation: nothing data-derived is ever parsed as
    // HTML, so `textContent` is the only writer of dynamic values (see header).
    this.host.innerHTML = HUD_MARKUP;
    root.appendChild(this.host);

    this.focusSurface = requireChild(this.host, '.gw-hud-focus');
    this.focusLine = requireChild(this.host, '.gw-hud-focus-line');
    this.focusName = requireChild(this.host, '.gw-hud-focus-name');
    this.focusVerb = requireChild(this.host, '.gw-hud-focus-verb');
    this.focusKey = requireChild(this.host, '.gw-hud-focus-key');
    this.focusValidity = requireChild(this.host, '.gw-hud-focus-validity');

    this.objectiveTitle = requireChild(this.host, '.gw-hud-objective-title');
    this.objectiveState = requireChild(this.host, '.gw-hud-objective-state');
    this.objectiveFailureRow = requireChild(this.host, '.gw-hud-objective-failure');
    this.objectiveFailure = requireChild(this.host, '.gw-hud-objective-failure-text');
    this.objectiveMeter = requireChild(this.host, '.gw-hud-objective-meter');

    this.parts = requireChild(this.host, '.gw-hud-parts');
    this.materialsList = requireChild<HTMLUListElement>(this.host, '.gw-hud-materials');
    this.blueprintsList = requireChild<HTMLUListElement>(this.host, '.gw-hud-blueprints');
    this.upgradesLabel = requireChild(this.host, '.gw-hud-upgrades-label');
    this.upgradesList = requireChild<HTMLUListElement>(this.host, '.gw-hud-upgrades');

    this.reticle = requireChild(this.host, '.gw-hud-reticle');
    this.hitmarker = requireChild(this.host, '.gw-hud-hitmarker');
    this.scopeOverlay = requireChild(this.host, '.gw-hud-scope');
    this.scopeSvg2x = requireChild(this.host, '.gw-hud-scope-svg--2x');
    this.scopeSvg3x = requireChild(this.host, '.gw-hud-scope-svg--3x');
    this.scopeSvg4x = requireChild(this.host, '.gw-hud-scope-svg--4x');
    this.scopeZoomLabel = requireChild(this.host, '.gw-hud-scope-zoom');
    this.scopeBreath = requireChild(this.host, '.gw-hud-scope-breath');
    this.weaponSurface = requireChild(this.host, '.gw-hud-weapon');
    this.weaponName = requireChild(this.host, '.gw-hud-weapon-name');
    this.weaponClass = requireChild(this.host, '.gw-hud-weapon-class');
    this.weaponAmmo = requireChild(this.host, '.gw-hud-weapon-ammo');
    this.weaponMode = requireChild(this.host, '.gw-hud-weapon-mode');
    this.weaponState = requireChild(this.host, '.gw-hud-weapon-state');
    this.weaponScopeChip = requireChild(this.host, '.gw-hud-weapon-scope');
    this.weaponMagChip = requireChild(this.host, '.gw-hud-weapon-mag');
    this.weaponSlots = requireChild<HTMLUListElement>(this.host, '.gw-hud-weapon-slots');
    this.reducedMotion =
      typeof doc.defaultView?.matchMedia === 'function' &&
      doc.defaultView.matchMedia('(prefers-reduced-motion: reduce)').matches;
    setClass(this.host, 'gw-hud-reduced-motion', this.reducedMotion);
    setClass(this.root, 'gw-reduced-motion', this.reducedMotion);

    this.manipulationSurface = requireChild(this.host, '.gw-hud-manipulation');
    this.held = requireChild(this.host, '.gw-hud-held');
    this.bindings = requireChild(this.host, '.gw-hud-bindings');
    this.socket = requireChild(this.host, '.gw-hud-socket');
    this.socketIcon = requireChild(this.host, '.gw-hud-socket-icon');
    this.socketText = requireChild(this.host, '.gw-hud-socket-text');
    this.rotateKey = requireChild(this.host, '.gw-hud-rotate-key');
    this.rotateRightKey = requireChild(this.host, '.gw-hud-rotate-right-key');
    this.dropBinding = requireChild(this.host, '.gw-hud-drop-binding');
    this.dropKey = requireChild(this.host, '.gw-hud-drop-key');
    this.confirmKey = requireChild(this.host, '.gw-hud-confirm-key');
    this.cancelKey = requireChild(this.host, '.gw-hud-cancel-key');

    this.hintLevel = requireChild(this.host, '.gw-hud-hint-level');
    this.hintText = requireChild(this.host, '.gw-hud-hint-text');
    this.hintKey = requireChild(this.host, '.gw-hud-hint-key');
    this.hintButton = requireChild<HTMLButtonElement>(this.host, '.gw-hud-hint-button');
    this.scannerButton = requireChild<HTMLButtonElement>(this.host, '.gw-hud-scanner-button');
    this.scannerLabel = requireChild(this.host, '.gw-hud-scanner-label');
    this.scannerText = requireChild(this.host, '.gw-hud-scanner-text');

    this.logSurface = requireChild(this.host, '.gw-hud-log');
    this.logHeading = requireChild(this.host, '.gw-hud-log-heading');
    this.logList = requireChild<HTMLUListElement>(this.host, '.gw-hud-log-list');

    this.saveNote = requireChild(this.host, '.gw-hud-save-note');
    this.toastList = requireChild<HTMLUListElement>(this.host, '.gw-hud-toast-list');
    this.entryLine = requireChild(this.host, '.gw-hud-entry');

    // Buttons are real <button>s: the HUD only *reports* the intent — the owning
    // system decides whether the ladder escalates or the scanner may run (§29).
    this.hintButton.addEventListener('click', this.handleHintClick);
    this.scannerButton.addEventListener('click', this.handleScannerClick);

    // Nothing is known yet: conditional lines start hidden so an empty box can
    // never read as "no requirement outstanding".
    setHidden(this.focusSurface, true);
    setHidden(this.focusLine, true);
    setHidden(this.objectiveFailureRow, true);
    setHidden(this.objectiveMeter, true);
    // Nothing has been discovered yet, so the log starts hidden: an empty log would
    // claim the world holds nothing, which is not the same as "you have found nothing"
    // — and only the second is true at boot.
    setHidden(this.logSurface, true);
    setHidden(this.hintText, true);
    setHidden(this.scannerText, true);
    setHidden(this.saveNote, true);
    // No weapon system composed (`?guns=0`): the block stays hidden and the reticle keeps
    // its authored size, so the pre-pass HUD is exactly what it was.
    setHidden(this.weaponSurface, true);
  }

  /**
   * Batched render. Safe to call every frame; text is written only when the value
   * actually changed, so a steady state costs a handful of string comparisons.
   */
  render(snapshot: HudSnapshot): void {
    if (this.disposed) return;
    this.lastRendered = snapshot;
    this.renderFocus(snapshot.focus);
    this.renderManipulation(snapshot.manipulation);
    this.renderObjective(snapshot.objective);
    this.renderResources(snapshot.resources);
    this.renderLog(snapshot.log);
    this.renderHint(snapshot.hint);
    this.renderWeapon(snapshot.weapon, snapshot.manipulation.heldName !== null);
    this.renderSaveNote(snapshot.saveNote);
    this.renderEntry(snapshot.entry);
  }

  /** Test/debug visibility of the last rendered snapshot (the caller's own object). */
  get lastSnapshot(): HudSnapshot | null {
    return this.lastRendered;
  }

  /**
   * Updates reduced-motion state live (for Settings changes after construction).
   * Mirrors `gw-reduced-motion` onto the root element so sibling overlays (e.g.
   * v4 HUD meters) also pause transitions/animations immediately.
   */
  setReducedMotion(on: boolean): void {
    if (this.disposed) return;
    const next = on === true;
    if (this.reducedMotion === next) return;
    this.reducedMotion = next;
    setClass(this.host, 'gw-hud-reduced-motion', next);
    setClass(this.root, 'gw-reduced-motion', next);
    const activeWeapon = this.lastRendered?.weapon;
    if (activeWeapon !== null && activeWeapon !== undefined) {
      this.setHitMarker(activeWeapon.hitMarker ?? 0);
    }
  }

  private renderFocus(view: HudFocusView): void {
    const hasTarget = view.targetName !== null;
    const hasContent =
      (view.targetName !== null && view.targetName.length > 0) ||
      (view.verb !== null && view.verb.length > 0);

    // The reticle always stays (it is the aim point, not a prompt); hide both
    // the parent pill surface and inner prompt line directly (no CSS :has(:empty)).
    setHidden(this.focusSurface, !hasContent);
    setHidden(this.focusLine, !hasTarget);
    setText(this.focusName, view.targetName ?? '');

    // Verb and key are one label each (§33.2 rule 1): a verb with no binding, or a
    // binding with no verb, must not produce an orphan chip.
    setHidden(this.focusVerb, view.verb === null);
    setText(this.focusVerb, view.verb ?? '');
    setHidden(this.focusKey, view.keyLabel === null);
    setText(this.focusKey, view.keyLabel ?? '');

    setHidden(this.focusValidity, view.valid === null);
    const validityText =
      view.valid === null ? '' : view.valid ? '✓ compatible' : '✕ not compatible';
    setText(this.focusValidity, validityText);
    setClass(this.focusValidity, 'gw-hud-focus-validity--valid', view.valid === true);
    setClass(this.focusValidity, 'gw-hud-focus-validity--invalid', view.valid === false);
  }

  private renderManipulation(view: HudManipulationView): void {
    setText(this.held, view.heldName ?? 'Empty-handed');
    setClass(this.held, 'gw-hud-held--empty', view.heldName === null);

    // Keys always come from the caller's binding map — never authored here.
    setText(this.rotateKey, view.rotateKey);
    setText(this.confirmKey, view.confirmKey);
    setText(this.cancelKey, view.cancelKey);
    setText(this.rotateRightKey, view.rotateRightKey ?? '');
    setHidden(this.rotateRightKey, view.rotateRightKey === undefined);
    setText(this.dropKey, view.dropKey ?? '');
    setHidden(this.dropBinding, view.dropKey === undefined);

    // Icon + text + colour: any one of the five states reads without colour (§33.2 rule 4).
    if (view.socketState !== this.lastSocketState) {
      this.lastSocketState = view.socketState;
      setText(this.socketIcon, SOCKET_STATE_ICON[view.socketState]);
      setText(this.socketText, SOCKET_STATE_TEXT[view.socketState]);
      for (const state of SOCKET_STATES) {
        setClass(this.socket, `gw-hud-socket--${state}`, state === view.socketState);
      }
    }

    // An empty hand is a real state, but rotate/confirm/cancel and "socket in range"
    // are not: while nothing is held those keys belong to the *focus* line (grab),
    // so leaving them here told the player that E both grabs and confirms, and
    // advertised a socket verdict for a part that does not exist. The strip keeps
    // the status line and shows the rest only while something is actually carried.
    const carrying = view.heldName !== null;
    setHidden(this.manipulationSurface, !carrying && view.socketState === 'none');
    setHidden(this.bindings, !carrying);
    setHidden(this.socket, !carrying);
  }

  private renderObjective(view: HudObjectiveView): void {
    setText(this.objectiveTitle, view.puzzleTitle ?? 'No active puzzle');
    setClass(this.objectiveTitle, 'gw-hud-objective-title--none', view.puzzleTitle === null);

    setHidden(this.objectiveState, view.state === null);
    setText(this.objectiveState, view.state ?? '');

    // The failure line is the whole point of the surface (§33.1 row 3): text comes
    // from the validator's reason, authored in the puzzle data — never re-worded here.
    setHidden(this.objectiveFailureRow, view.failedText === null);
    setText(this.objectiveFailure, view.failedText ?? '');

    // The ceiling, before it is hit: the highest output the machine derives, against the
    // ceiling its own data declares. `over` is the graph's warning, so the words and the
    // redline always agree with the validator — the HUD computes no threshold of its own.
    const meter = view.meter;
    setHidden(this.objectiveMeter, meter === null);
    setClass(this.objectiveMeter, 'gw-hud-objective-meter--over', meter?.over === true);
    if (meter === null) {
      setText(this.objectiveMeter, '');
      return;
    }
    const value = formatMeterValue(meter.value);
    const spinText = (s: 'cw' | 'ccw'): string => (s === 'cw' ? '↻ clockwise' : '↺ anticlockwise');
    let reading =
      meter.target !== undefined
        ? `${meter.label} ${value} of ${formatMeterValue(meter.target)}`
        : meter.ceiling === null
          ? `${meter.label} ${value}`
          : `${meter.label} ${value} / ${formatMeterValue(meter.ceiling)}`;
    if (meter.target !== undefined && (meter.spin !== undefined || meter.wantedSpin !== undefined)) {
      const parts: string[] = [];
      if (meter.spin !== undefined) parts.push(`now ${spinText(meter.spin)}`);
      if (meter.wantedSpin !== undefined) parts.push(`want ${spinText(meter.wantedSpin)}`);
      reading = `${reading} · ${parts.join(', ')}`;
    }
    setText(this.objectiveMeter, meter.over && meter.ceiling !== null ? `${reading} — over ceiling` : reading);
  }

  private renderResources(view: HudResourceView): void {
    setText(this.parts, `Parts ${view.partsHeld} / ${view.partsRequired}`);

    // Signature gate: when the lists are unchanged the rows are not even visited,
    // which is what keeps a per-frame render allocation- and write-free (§33.2 rule 5).
    let materialSignature = '';
    for (let i = 0; i < view.materials.length; i += 1) {
      const entry = view.materials[i]!;
      materialSignature += `${i === 0 ? '' : '|'}${entry.kind}:${entry.count}`;
    }
    if (materialSignature !== this.materialSignature) {
      this.materialSignature = materialSignature;
      this.syncMaterials(view.materials);
    }

    let blueprintSignature = '';
    for (let i = 0; i < view.blueprints.length; i += 1) {
      blueprintSignature += `${i === 0 ? '' : '|'}${view.blueprints[i]}`;
    }
    if (blueprintSignature !== this.blueprintSignature) {
      this.blueprintSignature = blueprintSignature;
      this.syncBlueprints(view.blueprints);
    }

    // Forged upgrades (§28): same pooling and signature gate as the two lists above. The
    // whole block hides at level zero, so the panel does not advertise a system the player
    // has not met yet.
    let upgradeSignature = '';
    for (let i = 0; i < view.upgrades.length; i += 1) {
      const entry = view.upgrades[i]!;
      upgradeSignature += `${i === 0 ? '' : '|'}${entry.id}:${entry.level}/${entry.maxLevel}`;
    }
    if (upgradeSignature !== this.upgradeSignature) {
      this.upgradeSignature = upgradeSignature;
      this.syncUpgrades(view.upgrades);
    }
    setHidden(this.upgradesLabel, view.upgrades.length === 0);
    setHidden(this.upgradesList, view.upgrades.length === 0);
  }

  /** Reconciles upgrade rows against their pool, exactly as the material rows do. */
  private syncUpgrades(
    upgrades: ReadonlyArray<{
      readonly id: string;
      readonly title: string;
      readonly level: number;
      readonly maxLevel: number;
    }>
  ): void {
    for (let index = 0; index < upgrades.length; index += 1) {
      const entry = upgrades[index];
      if (entry === undefined) continue;

      let row = this.upgradeRows[index];
      if (row === undefined) {
        row = this.createUpgradeRow();
        this.upgradeRows[index] = row;
        this.upgradesList.appendChild(row.element);
      }
      setText(row.title, entry.title);
      setText(row.level, `${entry.level}/${entry.maxLevel}`);
      setHidden(row.element, false);
    }

    for (let index = upgrades.length; index < this.upgradeRows.length; index += 1) {
      const row = this.upgradeRows[index];
      if (row !== undefined) setHidden(row.element, true);
    }
  }

  private createUpgradeRow(): UpgradeRow {
    const doc = this.root.ownerDocument;
    const element = doc.createElement('li');
    element.className = 'gw-hud-upgrade';
    const title = doc.createElement('span');
    title.className = 'gw-hud-upgrade-title';
    const level = doc.createElement('span');
    level.className = 'gw-hud-upgrade-level';
    element.append(title, level);
    return { element, title, level };
  }

  /**
   * Reconciles material rows against their pool: existing rows are reused, extra
   * rows are hidden (not removed), so nothing is allocated for a returning entry.
   */
  private syncMaterials(
    materials: ReadonlyArray<{ readonly kind: string; readonly count: number }>
  ): void {
    for (let index = 0; index < materials.length; index += 1) {
      const entry = materials[index];
      if (entry === undefined) continue;

      let row = this.materialRows[index];
      if (row === undefined) {
        row = this.createMaterialRow();
        this.materialRows[index] = row;
        this.materialsList.appendChild(row.element);
      }
      setText(row.kind, entry.kind);
      setText(row.count, String(entry.count));
      setHidden(row.element, false);
    }

    for (let index = materials.length; index < this.materialRows.length; index += 1) {
      const row = this.materialRows[index];
      if (row !== undefined) setHidden(row.element, true);
    }
  }

  private createMaterialRow(): MaterialRow {
    const doc = this.root.ownerDocument;
    const element = doc.createElement('li');
    element.className = 'gw-hud-material';
    const kind = doc.createElement('span');
    kind.className = 'gw-hud-material-kind';
    const count = doc.createElement('span');
    count.className = 'gw-hud-material-count';
    element.append(kind, count);
    return { element, kind, count };
  }

  private syncBlueprints(blueprints: ReadonlyArray<string>): void {
    for (let index = 0; index < blueprints.length; index += 1) {
      const blueprintId = blueprints[index];
      if (blueprintId === undefined) continue;

      let row = this.blueprintRows[index];
      if (row === undefined) {
        const element = this.root.ownerDocument.createElement('li');
        element.className = 'gw-hud-blueprint';
        row = { element };
        this.blueprintRows[index] = row;
        this.blueprintsList.appendChild(element);
      }
      setText(row.element, blueprintId);
      setHidden(row.element, false);
    }

    for (let index = blueprints.length; index < this.blueprintRows.length; index += 1) {
      const row = this.blueprintRows[index];
      if (row !== undefined) setHidden(row.element, true);
    }
  }

  /**
   * §12.2's log surface: the discovered set, resolved to words by the caller. Hidden
   * until something is discovered, and change-only below — the set only ever grows, so
   * ids are a sufficient signature (§33.2 rule 5).
   */
  private renderLog(view: HudLogView): void {
    const entries = view.entries;
    setHidden(this.logSurface, entries.length === 0);
    const count = entries.length;
    setText(this.logHeading, `${LOG_HEADING} — ${count} ${count === 1 ? 'entry' : 'entries'}`);

    let signature = '';
    for (let i = 0; i < entries.length; i += 1) {
      signature += `${i === 0 ? '' : '|'}${entries[i]!.id}`;
    }
    if (signature === this.logSignature) return;
    this.logSignature = signature;
    this.syncLog(entries);
  }

  /** Reconciles log rows against their pool, exactly as the material rows do. */
  private syncLog(entries: ReadonlyArray<HudLogEntryView>): void {
    for (let index = 0; index < entries.length; index += 1) {
      const entry = entries[index];
      if (entry === undefined) continue;

      let row = this.logRows[index];
      if (row === undefined) {
        row = this.createLogRow();
        this.logRows[index] = row;
        this.logList.appendChild(row.element);
      }
      setText(row.title, entry.title);
      // An entry whose content could not be resolved has no words: hide the line
      // rather than render an empty paragraph under the title.
      setHidden(row.text, entry.text === '');
      setText(row.text, entry.text);
      setHidden(row.element, false);
    }

    for (let index = entries.length; index < this.logRows.length; index += 1) {
      const row = this.logRows[index];
      if (row !== undefined) setHidden(row.element, true);
    }
  }

  private createLogRow(): LogRow {
    const doc = this.root.ownerDocument;
    const element = doc.createElement('li');
    element.className = 'gw-hud-log-entry';
    const title = doc.createElement('span');
    title.className = 'gw-hud-log-title';
    const text = doc.createElement('span');
    text.className = 'gw-hud-log-text';
    element.append(title, text);
    return { element, title, text };
  }

  private renderHint(view: HudHintView): void {
    // "L1 · Environmental cue" — the level is spelled out, never implied by colour,
    // and it is the ladder the player is on, not the puzzle's answer (§29.1).
    setText(this.hintLevel, `L${view.level} · ${view.levelName}`);

    setHidden(this.hintText, view.text === null);
    setText(this.hintText, view.text ?? '');

    setText(this.hintKey, view.keyLabel);
    setAttr(this.hintButton, 'aria-label', `Show a hint (${view.keyLabel})`);

    // §29.3 + §27.3: the scanner is the payoff of the one MVP blueprint, so until the
    // blueprint is known it reads as locked — dashed border, written reason and a truly
    // disabled button (a click could only be refused anyway). Afterwards the state is the
    // reveal's own, and all four readings come from one table (§33.2 rule 1).
    if (view.scannerState !== this.lastScannerState) {
      this.lastScannerState = view.scannerState;
      const scannerLabel = SCANNER_STATE_TEXT[view.scannerState];
      setText(this.scannerLabel, scannerLabel);
      setAttr(this.scannerButton, 'aria-label', scannerLabel);
      for (const state of SCANNER_STATES) {
        setClass(this.scannerButton, `gw-hud-scanner--${state}`, state === view.scannerState);
      }
      const locked = view.scannerState === 'locked';
      if (this.scannerButton.disabled !== locked) this.scannerButton.disabled = locked;
    }

    // The reveal's own line: what the scanner is highlighting, in the objective line's
    // words (§33.1 row 3's "plain language"), never a second vocabulary.
    setHidden(this.scannerText, view.scannerText === null);
    setText(this.scannerText, view.scannerText ?? '');
  }

  /**
   * The weapon surface (weapons pass). Every number is the weapon system's own; the HUD
   * adds words and shapes. The crosshair is driven by *shape and size* — its gap is the
   * cone radius, in steps — never by colour alone (§33.2 rule 4), and a reload or a dead
   * trigger is written out, because a trigger that silently does nothing reads as broken.
   */
  private renderWeapon(view: HudWeaponView | null, carrying: boolean): void {
    setHidden(this.weaponSurface, view === null);
    if (view === null) {
      // No weapon: the reticle returns to its authored size rather than freezing at the
      // last spread it was drawn with.
      this.setReticleSpread(0);
      this.reticle.classList.remove('gw-hud-reticle--ads');
      setHidden(this.reticle, false);
      setHidden(this.scopeOverlay, true);
      setHidden(this.scopeBreath, true);
      this.setHitMarker(0);
      return;
    }

    setText(this.weaponName, view.name);
    setText(this.weaponClass, view.classLabel);
    setText(this.weaponAmmo, `${view.magazine} / ${view.reserve}`);
    setText(
      this.weaponMode,
      view.canCycleFireMode ? `${view.fireModeLabel} · B` : view.fireModeLabel
    );

    const scope: HudScopeZoom = view.scope ?? '1x';
    const magMod: HudMagMod = view.magMod ?? 'stock';
    if (scope !== this.lastScope) {
      this.lastScope = scope;
      setText(this.weaponScopeChip, `OPTIC ${scope}`);
      setClass(this.weaponScopeChip, 'gw-hud-weapon-chip--active', scope !== '1x');
    }
    if (magMod !== this.lastMagMod) {
      this.lastMagMod = magMod;
      setText(this.weaponMagChip, MAG_MOD_LABEL[magMod]);
      setClass(this.weaponMagChip, 'gw-hud-weapon-chip--active', magMod !== 'stock');
    }

    // One written state line: RELOADING (with the bar's own number), KNIFE SLASH, the refusal
    // that just happened, or the ready state. The player never has to guess which one is true.
    const reloadProgress = Number.isFinite(view.reloadProgress)
      ? Math.min(Math.max(view.reloadProgress, 0), 1)
      : 0;
    const meleeActive = view.meleeActive === true;
    const stateText = view.reloading
      ? `RELOADING ${Math.round(reloadProgress * 100)}%`
      : meleeActive
        ? 'KNIFE SLASH'
        : view.notice !== null
          ? view.notice
          : 'READY';
    setText(this.weaponState, stateText);
    setClass(this.weaponState, 'gw-hud-weapon-state--notice', view.notice !== null);
    setClass(this.weaponState, 'gw-hud-weapon-state--reloading', view.reloading);
    setClass(this.weaponState, 'gw-hud-weapon-state--melee', meleeActive && !view.reloading);

    // Slot chips: the held one is marked by *weight*, not colour alone.
    const signature = `${view.activeSlot}:${view.slotNames.join('|')}`;
    if (signature !== this.weaponSlotSignature) {
      this.weaponSlotSignature = signature;
      while (this.weaponSlotRows.length < view.slotNames.length) {
        const row = this.root.ownerDocument.createElement('li');
        this.weaponSlotRows.push(row);
        this.weaponSlots.appendChild(row);
      }
      this.weaponSlotRows.forEach((row, index) => {
        const name = view.slotNames[index];
        setHidden(row, name === undefined);
        setText(row, name === undefined ? '' : `${index + 1} ${name}`);
        setClass(row, 'gw-hud-weapon-slot--active', index === view.activeSlot);
      });
    }

    const showScope = !carrying && view.scopeActive === true && scope !== '1x';
    setHidden(this.scopeOverlay, !showScope);
    setHidden(this.reticle, showScope);
    const nextScopeSvg: HudScopeZoom | '' = showScope ? scope : '';
    if (nextScopeSvg !== this.lastScopeSvg) {
      this.lastScopeSvg = nextScopeSvg;
      setAttr(this.scopeOverlay, 'data-scope', nextScopeSvg);
      if (showScope) {
        setHidden(this.scopeSvg2x, scope !== '2x');
        setHidden(this.scopeSvg3x, scope !== '3x');
        setHidden(this.scopeSvg4x, scope !== '4x');
        setText(this.scopeZoomLabel, scope);
      }
    }
    setHidden(this.scopeBreath, !showScope || view.holdingBreath !== true);

    this.setHitMarker(view.hitMarker ?? 0);
    this.setReticleSpread(view.spread);
    setClass(this.reticle, 'gw-hud-reticle--ads', view.adsBlend > 0.5);
  }

  private setHitMarker(raw: number): void {
    const intensity = Number.isFinite(raw) ? Math.min(Math.max(raw, 0), 1) : 0;
    const active = intensity > 0;
    setHidden(this.hitmarker, !active);
    if (!active) return;
    const opacity = String(Math.round(intensity * 1000) / 1000);
    if (this.hitmarker.style.opacity !== opacity) this.hitmarker.style.opacity = opacity;
    const scale = this.reducedMotion ? '1' : (0.94 + intensity * 0.22).toFixed(3);
    const transform = `translate(-50%, -50%) scale(${scale})`;
    if (this.hitmarker.style.transform !== transform) this.hitmarker.style.transform = transform;
  }

  /**
   * The crosshair's gap is a CSS length the reticle reads, so the cone shape is data rather
   * than a charm; the write is change-only like every other value in this file.
   */
  private setReticleSpread(spread: number): void {
    const safeSpread = Number.isFinite(spread) ? spread : 0;
    const gap = Math.round(Math.min(Math.max(safeSpread, 0), 0.12) * RETICLE_PIXELS_PER_RADIAN);
    const value = `${gap}px`;
    if (this.reticle.style.getPropertyValue('--gw-reticle-gap') !== value) {
      this.reticle.style.setProperty('--gw-reticle-gap', value);
    }
  }

  private renderSaveNote(note: string | null): void {
    setHidden(this.saveNote, note === null);
    setText(this.saveNote, note ?? '');
  }

  /**
   * One-shot entry guidance (§33.1): static words only, so the markup carries the
   * sentence and the snapshot only chooses which one. A settled capture clears it —
   * a line that stays up after the mouse works is noise, and noise teaches the
   * player to ignore the HUD. Refusals keep a short fallback line instead.
   */
  private renderEntry(entry: HudCaptureView | null): void {
    if (entry === null || (entry.pointerLocked && !entry.pointerLockUnavailable)) {
      setHidden(this.entryLine, true);
      return;
    }
    setHidden(this.entryLine, false);
    // The one moment a new player is certain to be reading: before the first click.
    // The full table lives behind Esc → Controls (and on the title screen), so the
    // line carries the short form of it and points at the long one.
    // The stance pass added jump + crouch to this line: it is the one moment a new player is
    // certainly reading, and both controls existed without ever being named.
    setText(
      this.entryLine,
      entry.pointerLockUnavailable
        ? 'Look without mouse capture · WASD/Arrows walk · 2×/Shift run · C/Z crouch/prone · E grab · Q/F rotate · R drop · H hint'
        : 'Click to capture the mouse · WASD/Arrows walk · 2×/Shift run · C/Z crouch/prone · E grab · Q/F rotate · R drop · H hint'
    );
  }

  /**
   * Non-modal, auto-expiring notice (§33.1 toasts, §31.6 recovery notices). Never
   * blocks the sim, never steals focus, and is safe to call before the first render.
   */
  toast(text: string, kind: HudToastKind = 'info'): void {
    if (this.disposed) return;
    const doc = this.root.ownerDocument;
    const isPointerLockNote = /^Mouse capture unavailable\b/i.test(text);
    const displayText = isPointerLockNote ? 'Pointer lock off — move mouse to look' : text;
    const displayKind: HudToastKind = isPointerLockNote ? 'info' : kind;
    const element = doc.createElement('li');
    element.className = `gw-hud-toast gw-hud-toast--${displayKind}`;
    // The kind is also an attribute *and* written text below, so the severity is
    // readable without relying on colour (§33.2 rule 4).
    element.dataset['kind'] = displayKind;
    if (isPointerLockNote) {
      element.dataset['compact'] = 'true';
      element.title = text;
    }

    const icon = doc.createElement('span');
    icon.className = 'gw-hud-toast-icon';
    icon.setAttribute('aria-hidden', 'true');
    icon.textContent = TOAST_KIND_ICON[displayKind];

    const kindLabel = doc.createElement('span');
    kindLabel.className = 'gw-hud-toast-kind';
    kindLabel.textContent = isPointerLockNote ? 'Mouse' : TOAST_KIND_LABEL[displayKind];

    const body = doc.createElement('span');
    body.className = 'gw-hud-toast-text';
    // `textContent`, never `innerHTML`: notice text can carry author data.
    body.textContent = displayText;

    element.append(icon, kindLabel, body);
    this.toastList.appendChild(element);

    this.toasts.push({ element, remaining: HUD_TOAST_LIFETIME_SECONDS[displayKind] });

    // Bounded buffer: the oldest notice goes, so a burst can never grow the DOM
    // without limit (and can never throw).
    while (this.toasts.length > MAX_VISIBLE_TOASTS) {
      const oldest = this.toasts.shift();
      oldest?.element.remove();
    }
  }

  /**
   * Advances toast lifetimes. Call once per rendered frame with the frame's
   * seconds; a non-finite or negative delta must not extend or rewind a lifetime
   * (a bad frame delta is a platform problem, not a gameplay one).
   */
  update(dt: number): void {
    if (this.disposed || this.toasts.length === 0) return;
    const step = Number.isFinite(dt) && dt > 0 ? dt : 0;

    for (let index = this.toasts.length - 1; index >= 0; index -= 1) {
      const entry = this.toasts[index];
      if (entry === undefined) continue;
      entry.remaining -= step;
      if (entry.remaining <= 0) {
        entry.element.remove();
        this.toasts.splice(index, 1);
      }
    }
  }

  /** Intent out (§33.2 rule 2): the HUD reports the request and never applies it. */
  onHintRequest(handler: () => void): void {
    if (this.disposed) return;
    this.hintHandler = handler;
  }

  /** Intent out: the caller checks the blueprint and the scanner's cooldown (§29.3). */
  onScannerRequest(handler: () => void): void {
    if (this.disposed) return;
    this.scannerHandler = handler;
  }

  /** Removes button listeners, clears handlers/toasts, and detaches the HUD root. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.hintButton.removeEventListener('click', this.handleHintClick);
    this.scannerButton.removeEventListener('click', this.handleScannerClick);
    this.hintHandler = null;
    this.scannerHandler = null;
    this.lastRendered = null;
    for (const entry of this.toasts) {
      entry.element.remove();
    }
    this.toasts.length = 0;
    this.host.remove();
  }
}

