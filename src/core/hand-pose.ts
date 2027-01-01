/**
 * L0 PLATFORM CORE — 30-bone anatomical finger poses & Jeannerod prehension coordinator.
 *
 * Pure numbers, zero `three`, zero per-frame allocations inside `update()` (every entry point
 * writes into caller-owned buffers, matching `arm-ik.ts`, `character-pose.ts`, and `vec3.ts`).
 *
 * Grounded in:
 *  - Feix et al. (2016) *The GRASP Taxonomy of Human Grasp Types*
 *  - Lee & Jung (2014) *Flexion and extension angles of resting fingers and wrist*
 *  - Jeannerod (1981, 1984) prehension kinematics (MGA peaking ~65–70% of reach, thumb lag ~40 ms,
 *    post-contact load-settle wrist micro-dip 0–120 ms, release splay 0–180 ms)
 *  - Holden *Spring-It-On* exact critically damped springs (reused from `arm-ik.ts`).
 *
 * Joint mapping per hand (15 deforming phalanx bones = 30 total across both hands):
 *  - `thumb`:  `mcp` = CMC flexion, `pip` = MCP flexion, `dip` = IP flexion (+ `thumbAbduction` = CMC opp/abd)
 *  - `index`:  `mcp`, `pip`, `dip`
 *  - `middle`: `mcp`, `pip`, `dip`
 *  - `ring`:   `mcp`, `pip`, `dip`
 *  - `pinky`:  `mcp`, `pip`, `dip`
 *  - `wristPitch` / `wristRoll`: optional adapter hints (micro-dip & pronation/supination).
 *
 * Sign convention: `0` = straight, `+` = flexion curling into the palm, negative = slight
 * extension splay (e.g. MGA / release open).
 */

import {
  FOREARM_PRONATION_LIMIT,
  FOREARM_SUPINATION_LIMIT,
  createSpringState,
  dampSpringScalar,
  type SpringState
} from './arm-ik.ts';
import { clamp01, lerp } from './interp.ts';

export type HandActionKind =
  | 'none'
  | 'reach'
  | 'grab'
  | 'carry'
  | 'rotate'
  | 'snap-preview'
  | 'attach'
  | 'detach'
  | 'release'
  | 'interact';

export type HeldPartShape = 'box' | 'gear' | 'valve' | 'pipe' | 'cylinder' | 'plate' | 'generic';

export type HandGraspPreset =
  | 'relaxed'
  | 'power-wrap'
  | 'rim-pinch'
  | 'pistol-grip'
  | 'rifle-grip'
  | 'c-clamp'
  | 'foregrip'
  | 'splay-open';

export const FINGER_NAMES = ['thumb', 'index', 'middle', 'ring', 'pinky'] as const;
export type FingerName = (typeof FINGER_NAMES)[number];

/** Finger Flexion Cascade (index → pinky): pinky curls furthest toward scaphoid/thumb base. */
export const FINGER_FLEXION_CASCADE = [0.75, 0.9, 1.0, 1.15] as const;

/** Anatomical flexion/extension limits (radians). */
export const FINGER_LIMITS = {
  /** Slight hyperextension allowed during MGA / release splay. */
  minFlex: -0.35,
  mcpMax: 1.7,
  pipMax: 1.85,
  dipMax: 1.5,
  thumbCmcFlexMax: 1.1,
  thumbMcpMax: 1.05,
  thumbIpMax: 1.25,
  thumbAbdMin: 0.0,
  thumbAbdMax: 1.25,
  wristPitchMin: -0.45,
  wristPitchMax: 0.45
} as const;

/** Jeannerod prehension timing constants (seconds). */
export const PREHENSION_TIMING = {
  /** Reach Maximum Grip Aperture (MGA) peak fraction (65–70% of reach). */
  mgaPeakProgress: 0.67,
  /** Thumb contact curl lag behind fingers on grab/carry entry (40 ms). */
  thumbLagSec: 0.04,
  /** Load-settle wrist micro-dip window post-contact (120 ms). */
  loadSettleSec: 0.12,
  /** Release/mount splay window before relaxing back to idle (180 ms). */
  releaseSplaySec: 0.18,
  /** Peak time of release splay inside the 180 ms release window. */
  releaseSplayPeakSec: 0.065
} as const;

/** Critically damped spring half-lives (seconds). */
export const HAND_SPRING_HALF_LIFE = {
  relaxed: 0.11,
  graspClose: 0.042,
  presetBlend: 0.06,
  trigger: 0.022,
  releaseSplay: 0.048,
  wrist: 0.06
} as const;

/** Three sequential flexion joints for one digit (radians; 0 = straight, + = curl into palm). */
export interface DigitPose {
  mcp: number;
  pip: number;
  dip: number;
}

/** Complete single-hand anatomical pose (15 flexion DOFs + thumb abduction + wrist hint). */
export interface HandFingerPose {
  thumb: DigitPose;
  index: DigitPose;
  middle: DigitPose;
  ring: DigitPose;
  pinky: DigitPose;
  /** Thumb CMC abduction/opposition angle (radians, 0 = tucked alongside palm, + = opposed). */
  thumbAbduction: number;
  /** Subtle wrist pitch hint (radians; negative = dip downward on load settle). */
  wristPitch: number;
  /** Forearm/wrist pronation-supination hint (radians; − = pronated, + = supinated). */
  wristRoll: number;
}

/** Paired left/right pose buffer (zero-alloc target for `HandPoseDriver.update`). */
export interface DualHandPose {
  left: HandFingerPose;
  right: HandFingerPose;
}

/** Per-frame input to `HandPoseDriver.update`. */
export interface HandPoseInput {
  readonly action: HandActionKind;
  /** 0..1 progress through active action (e.g. reach transport or interact progress). */
  readonly actionProgress?: number | undefined;
  /** Shape of the focused or carried part (selects `power-wrap` vs `rim-pinch`). */
  readonly partShape?: HeldPartShape | undefined;
  /** Effective grip radius in metres for inverse-scaled power wrap (small pipes curl tighter). */
  readonly gripRadius?: number | undefined;
  /** True when a weapon is drawn (ignored while carrying/grabbing a part). */
  readonly weaponEquipped?: boolean | undefined;
  /** Weapon ID (e.g. `weapon/pistol-fitter`, `weapon/ar-vanguard`, `weapon/smg-rumble`). */
  readonly weaponId?: string | null | undefined;
  /** 0..1 trigger squeeze; 0 = indexed off-trigger safety discipline. */
  readonly triggerPull?: number | undefined;
  /** True during sprint low-ready (forces off-trigger discipline unless firing). */
  readonly lowReady?: boolean | undefined;
  /** True while firing (keeps trigger index curled even at low-ready transition edge). */
  readonly firing?: boolean | undefined;
  /** True while reloading (opens support hand slightly to swap magazines). */
  readonly reloading?: boolean | undefined;
  /** Relative part mass/size scale (0..2, default 1) scaling load-settle wrist micro-dip. */
  readonly loadFactor?: number | undefined;
}

/** Prehension curve readout (pure, zero-alloc). */
export interface PrehensionSample {
  /** 0..1 aperture opening toward `splay-open` during reach MGA or release splay. */
  splayWeight: number;
  /** 0..1 finger closure weight onto the target grasp preset. */
  fingerClose: number;
  /** 0..1 thumb closure weight (lags fingers by `PREHENSION_TIMING.thumbLagSec` on grab). */
  thumbClose: number;
  /** Wrist micro-dip pitch impulse (radians; <= 0). */
  wristMicroDip: number;
}

function finite(value: number, fallback = 0): number {
  return Number.isFinite(value) ? value : fallback;
}

function clamp(value: number, min: number, max: number): number {
  const v = finite(value, min);
  return Math.min(Math.max(v, min), max);
}

function cascadeDigit(mcp: number, pip: number, dip: number, factor: number): DigitPose {
  return {
    mcp: clamp(mcp * factor, FINGER_LIMITS.minFlex, FINGER_LIMITS.mcpMax),
    pip: clamp(pip * factor, FINGER_LIMITS.minFlex, FINGER_LIMITS.pipMax),
    dip: clamp(dip * factor, FINGER_LIMITS.minFlex, FINGER_LIMITS.dipMax)
  };
}

function makePreset(
  thumb: readonly [number, number, number],
  thumbAbduction: number,
  index: DigitPose,
  middle: DigitPose,
  ring: DigitPose,
  pinky: DigitPose,
  wristPitch = 0,
  wristRoll = 0
): Readonly<HandFingerPose> {
  return Object.freeze({
    thumb: Object.freeze({ mcp: thumb[0], pip: thumb[1], dip: thumb[2] }),
    index: Object.freeze(index),
    middle: Object.freeze(middle),
    ring: Object.freeze(ring),
    pinky: Object.freeze(pinky),
    thumbAbduction,
    wristPitch,
    wristRoll
  });
}

/** Off-trigger straight index discipline (safe low-ready / carry finger placement). */
export const TRIGGER_INDEX_OFF: Readonly<DigitPose> = Object.freeze({
  mcp: 0.24,
  pip: 0.15,
  dip: 0.08
});

/** Engaged firing index curl pulling through the trigger shoe. */
export const TRIGGER_INDEX_FIRE: Readonly<DigitPose> = Object.freeze({
  mcp: 0.75,
  pip: 0.85,
  dip: 0.5
});

/** Anatomical grasp presets grounded in Feix et al. (2016) & Lee & Jung (2014). */
export const HAND_PRESETS: Readonly<Record<HandGraspPreset, Readonly<HandFingerPose>>> = Object.freeze({
  relaxed: makePreset(
    [0.26, 0.17, 0.17],
    0.35,
    cascadeDigit(0.42, 0.56, 0.34, FINGER_FLEXION_CASCADE[0]),
    cascadeDigit(0.42, 0.56, 0.34, FINGER_FLEXION_CASCADE[1]),
    cascadeDigit(0.42, 0.56, 0.34, FINGER_FLEXION_CASCADE[2]),
    cascadeDigit(0.42, 0.56, 0.34, FINGER_FLEXION_CASCADE[3]),
    0,
    0
  ),
  'power-wrap': makePreset(
    [0.6, 0.45, 0.5],
    0.85,
    cascadeDigit(1.06, 1.24, 0.88, FINGER_FLEXION_CASCADE[0]),
    cascadeDigit(1.06, 1.24, 0.88, FINGER_FLEXION_CASCADE[1]),
    cascadeDigit(1.06, 1.24, 0.88, FINGER_FLEXION_CASCADE[2]),
    cascadeDigit(1.06, 1.24, 0.88, FINGER_FLEXION_CASCADE[3]),
    -0.02,
    -0.15
  ),
  'rim-pinch': makePreset(
    [0.55, 0.35, 0.45],
    0.95,
    { mcp: 0.66, pip: 0.74, dip: 0.48 },
    { mcp: 0.72, pip: 0.8, dip: 0.52 },
    { mcp: 0.96, pip: 1.08, dip: 0.64 },
    { mcp: 1.06, pip: 1.18, dip: 0.72 },
    -0.03,
    -0.25
  ),
  'pistol-grip': makePreset(
    [0.5, 0.35, 0.4],
    0.8,
    { mcp: TRIGGER_INDEX_OFF.mcp, pip: TRIGGER_INDEX_OFF.pip, dip: TRIGGER_INDEX_OFF.dip },
    { mcp: 1.22, pip: 1.38, dip: 0.9 },
    { mcp: 1.28, pip: 1.44, dip: 0.95 },
    { mcp: 1.34, pip: 1.5, dip: 1.0 },
    -0.05,
    0
  ),
  'rifle-grip': makePreset(
    [0.5, 0.35, 0.4],
    0.8,
    { mcp: TRIGGER_INDEX_OFF.mcp, pip: TRIGGER_INDEX_OFF.pip, dip: TRIGGER_INDEX_OFF.dip },
    { mcp: 1.2, pip: 1.36, dip: 0.88 },
    { mcp: 1.26, pip: 1.42, dip: 0.94 },
    { mcp: 1.32, pip: 1.48, dip: 0.98 },
    -0.04,
    0
  ),
  'c-clamp': makePreset(
    [0.35, 0.25, 0.3],
    0.75,
    { mcp: 0.95, pip: 0.92, dip: 0.56 },
    { mcp: 1.06, pip: 1.06, dip: 0.66 },
    { mcp: 1.14, pip: 1.14, dip: 0.72 },
    { mcp: 1.22, pip: 1.2, dip: 0.78 },
    0.04,
    -1.0
  ),
  foregrip: makePreset(
    [0.52, 0.38, 0.42],
    0.8,
    cascadeDigit(1.08, 1.2, 0.8, FINGER_FLEXION_CASCADE[0]),
    cascadeDigit(1.08, 1.2, 0.8, FINGER_FLEXION_CASCADE[1]),
    cascadeDigit(1.08, 1.2, 0.8, FINGER_FLEXION_CASCADE[2]),
    cascadeDigit(1.08, 1.2, 0.8, FINGER_FLEXION_CASCADE[3]),
    -0.02,
    -0.45
  ),
  'splay-open': makePreset(
    [-0.1, -0.06, -0.04],
    0.18,
    { mcp: -0.18, pip: -0.14, dip: -0.06 },
    { mcp: -0.2, pip: -0.15, dip: -0.06 },
    { mcp: -0.21, pip: -0.15, dip: -0.06 },
    { mcp: -0.22, pip: -0.16, dip: -0.06 },
    0.05,
    0
  )
});

function createDigitPose(): DigitPose {
  return { mcp: 0, pip: 0, dip: 0 };
}

export function createHandFingerPose(preset: HandGraspPreset = 'relaxed'): HandFingerPose {
  const pose: HandFingerPose = {
    thumb: createDigitPose(),
    index: createDigitPose(),
    middle: createDigitPose(),
    ring: createDigitPose(),
    pinky: createDigitPose(),
    thumbAbduction: 0,
    wristPitch: 0,
    wristRoll: 0
  };
  return copyHandPose(pose, HAND_PRESETS[preset]);
}

export function createDualHandPose(preset: HandGraspPreset = 'relaxed'): DualHandPose {
  return {
    left: createHandFingerPose(preset),
    right: createHandFingerPose(preset)
  };
}

export function createPrehensionSample(): PrehensionSample {
  return { splayWeight: 0, fingerClose: 0, thumbClose: 0, wristMicroDip: 0 };
}

export function copyHandPose(out: HandFingerPose, src: Readonly<HandFingerPose>): HandFingerPose {
  out.thumb.mcp = src.thumb.mcp;
  out.thumb.pip = src.thumb.pip;
  out.thumb.dip = src.thumb.dip;
  out.index.mcp = src.index.mcp;
  out.index.pip = src.index.pip;
  out.index.dip = src.index.dip;
  out.middle.mcp = src.middle.mcp;
  out.middle.pip = src.middle.pip;
  out.middle.dip = src.middle.dip;
  out.ring.mcp = src.ring.mcp;
  out.ring.pip = src.ring.pip;
  out.ring.dip = src.ring.dip;
  out.pinky.mcp = src.pinky.mcp;
  out.pinky.pip = src.pinky.pip;
  out.pinky.dip = src.pinky.dip;
  out.thumbAbduction = src.thumbAbduction;
  out.wristPitch = src.wristPitch;
  out.wristRoll = src.wristRoll;
  return out;
}

export function clampHandPose(pose: HandFingerPose): HandFingerPose {
  pose.thumb.mcp = clamp(pose.thumb.mcp, FINGER_LIMITS.minFlex, FINGER_LIMITS.thumbCmcFlexMax);
  pose.thumb.pip = clamp(pose.thumb.pip, FINGER_LIMITS.minFlex, FINGER_LIMITS.thumbMcpMax);
  pose.thumb.dip = clamp(pose.thumb.dip, FINGER_LIMITS.minFlex, FINGER_LIMITS.thumbIpMax);
  for (const digit of [pose.index, pose.middle, pose.ring, pose.pinky]) {
    digit.mcp = clamp(digit.mcp, FINGER_LIMITS.minFlex, FINGER_LIMITS.mcpMax);
    digit.pip = clamp(digit.pip, FINGER_LIMITS.minFlex, FINGER_LIMITS.pipMax);
    digit.dip = clamp(digit.dip, FINGER_LIMITS.minFlex, FINGER_LIMITS.dipMax);
  }
  pose.thumbAbduction = clamp(pose.thumbAbduction, FINGER_LIMITS.thumbAbdMin, FINGER_LIMITS.thumbAbdMax);
  pose.wristPitch = clamp(pose.wristPitch, FINGER_LIMITS.wristPitchMin, FINGER_LIMITS.wristPitchMax);
  pose.wristRoll = clamp(pose.wristRoll, FOREARM_PRONATION_LIMIT, FOREARM_SUPINATION_LIMIT);
  return pose;
}

export function blendHandPose(
  out: HandFingerPose,
  a: Readonly<HandFingerPose>,
  b: Readonly<HandFingerPose>,
  t: number
): HandFingerPose {
  const k = clamp01(finite(t, 0));
  out.thumb.mcp = lerp(a.thumb.mcp, b.thumb.mcp, k);
  out.thumb.pip = lerp(a.thumb.pip, b.thumb.pip, k);
  out.thumb.dip = lerp(a.thumb.dip, b.thumb.dip, k);
  out.index.mcp = lerp(a.index.mcp, b.index.mcp, k);
  out.index.pip = lerp(a.index.pip, b.index.pip, k);
  out.index.dip = lerp(a.index.dip, b.index.dip, k);
  out.middle.mcp = lerp(a.middle.mcp, b.middle.mcp, k);
  out.middle.pip = lerp(a.middle.pip, b.middle.pip, k);
  out.middle.dip = lerp(a.middle.dip, b.middle.dip, k);
  out.ring.mcp = lerp(a.ring.mcp, b.ring.mcp, k);
  out.ring.pip = lerp(a.ring.pip, b.ring.pip, k);
  out.ring.dip = lerp(a.ring.dip, b.ring.dip, k);
  out.pinky.mcp = lerp(a.pinky.mcp, b.pinky.mcp, k);
  out.pinky.pip = lerp(a.pinky.pip, b.pinky.pip, k);
  out.pinky.dip = lerp(a.pinky.dip, b.pinky.dip, k);
  out.thumbAbduction = lerp(a.thumbAbduction, b.thumbAbduction, k);
  out.wristPitch = lerp(a.wristPitch, b.wristPitch, k);
  out.wristRoll = lerp(a.wristRoll, b.wristRoll, k);
  return clampHandPose(out);
}

/** Map a held part's shape to its primary grasp preset (`rim-pinch` vs `power-wrap`). */
export function presetForPartShape(shape: HeldPartShape | undefined): HandGraspPreset {
  if (shape === 'gear' || shape === 'valve' || shape === 'plate') return 'rim-pinch';
  return 'power-wrap';
}

/**
 * Inversely scale a `power-wrap` hand pose by grip radius (metres): thin pipes (`~0.025 m`) curl
 * tight, while wide crates (`~0.14 m+`) open smoothly so fingers wrap without folding through wood.
 */
export function scalePowerWrapForRadius(
  out: HandFingerPose,
  base: Readonly<HandFingerPose>,
  gripRadius: number | undefined
): HandFingerPose {
  copyHandPose(out, base);
  if (gripRadius === undefined || !Number.isFinite(gripRadius) || gripRadius <= 0) {
    return clampHandPose(out);
  }
  // 0.025 m -> ~1.12x tighter wrap; 0.06 m -> 1.0x nominal; >= 0.16 m -> ~0.68x wider wrap.
  const norm = clamp((gripRadius - 0.025) / 0.135, 0, 1);
  const scale = lerp(1.12, 0.68, norm);
  for (const digit of [out.index, out.middle, out.ring, out.pinky]) {
    digit.mcp *= scale;
    digit.pip *= scale;
    digit.dip *= scale;
  }
  out.thumb.mcp *= lerp(1.06, 0.78, norm);
  out.thumb.pip *= lerp(1.06, 0.78, norm);
  out.thumb.dip *= lerp(1.04, 0.8, norm);
  return clampHandPose(out);
}

/** Blend the firing index finger between off-trigger discipline (`0`) and trigger pull (`1`). */
export function applyTriggerPull(pose: HandFingerPose, triggerPull: number): HandFingerPose {
  const pull = clamp01(finite(triggerPull, 0));
  pose.index.mcp = lerp(TRIGGER_INDEX_OFF.mcp, TRIGGER_INDEX_FIRE.mcp, pull);
  pose.index.pip = lerp(TRIGGER_INDEX_OFF.pip, TRIGGER_INDEX_FIRE.pip, pull);
  pose.index.dip = lerp(TRIGGER_INDEX_OFF.dip, TRIGGER_INDEX_FIRE.dip, pull);
  return clampHandPose(pose);
}

function smoothstep01(t: number): number {
  const x = clamp01(t);
  return x * x * (3 - 2 * x);
}

/**
 * Evaluate Jeannerod's prehension phase curves for a given action, normalized `progress` (0..1),
 * and `elapsedSec` since entering that action. Zero allocations.
 */
export function evaluatePrehensionSample(
  action: HandActionKind,
  progress: number,
  elapsedSec: number,
  loadFactor: number,
  out: PrehensionSample
): PrehensionSample {
  const p = clamp01(finite(progress, 0));
  const t = Math.max(finite(elapsedSec, 0), 0);
  const load = clamp(loadFactor, 0, 2);

  out.splayWeight = 0;
  out.fingerClose = 0;
  out.thumbClose = 0;
  out.wristMicroDip = 0;

  if (action === 'reach' || action === 'snap-preview') {
    const peak = PREHENSION_TIMING.mgaPeakProgress;
    // Open smoothly toward Maximum Grip Aperture peaking at ~67% of reach, then begin pre-closing.
    const rise = p <= peak ? smoothstep01(p / peak) : 1 - 0.55 * smoothstep01((p - peak) / (1 - peak));
    out.splayWeight = action === 'reach' ? rise : rise * 0.45;
    out.fingerClose = p > peak ? smoothstep01((p - peak) / (1 - peak)) * 0.55 : 0;
    out.thumbClose = p > peak + 0.06 ? smoothstep01((p - (peak + 0.06)) / (1 - peak)) * 0.45 : 0;
    return out;
  }

  if (action === 'grab' || action === 'attach') {
    const closeWindow = 0.06;
    out.fingerClose = Math.max(p, smoothstep01(t / closeWindow));
    // Thumb lags fingers by ~40 ms during contact curl.
    const thumbT = Math.max(0, t - PREHENSION_TIMING.thumbLagSec);
    out.thumbClose = smoothstep01(thumbT / closeWindow);
    // Load-settle wrist micro-dip (0–120 ms post-contact).
    if (t < PREHENSION_TIMING.loadSettleSec) {
      const u = t / PREHENSION_TIMING.loadSettleSec;
      out.wristMicroDip = -0.07 * load * Math.sin(u * Math.PI) * (1 - u * 0.35);
    }
    return out;
  }

  if (action === 'carry' || action === 'rotate' || action === 'interact') {
    out.fingerClose = 1;
    out.thumbClose = 1;
    return out;
  }

  if (action === 'release' || action === 'detach') {
    const total = PREHENSION_TIMING.releaseSplaySec;
    const peakT = PREHENSION_TIMING.releaseSplayPeakSec;
    if (t < total) {
      out.splayWeight =
        t <= peakT
          ? smoothstep01(t / peakT)
          : 1 - smoothstep01((t - peakT) / (total - peakT));
    } else {
      out.splayWeight = 0;
    }
    return out;
  }

  return out;
}

function isPistolWeapon(weaponId: string | null | undefined): boolean {
  if (typeof weaponId !== 'string') return false;
  return weaponId.includes('pistol');
}

function isVerticalForegripWeapon(weaponId: string | null | undefined): boolean {
  if (typeof weaponId !== 'string') return false;
  return weaponId.includes('smg');
}

function resolveDesiredHandTargets(
  input: HandPoseInput,
  elapsedSec: number,
  sample: PrehensionSample,
  outLeft: HandFingerPose,
  outRight: HandFingerPose,
  scratchA: HandFingerPose,
  scratchB: HandFingerPose
): void {
  const relaxed = HAND_PRESETS.relaxed;
  const splay = HAND_PRESETS['splay-open'];
  const partAction =
    input.action !== 'none' &&
    (input.action === 'reach' ||
      input.action === 'grab' ||
      input.action === 'carry' ||
      input.action === 'rotate' ||
      input.action === 'snap-preview' ||
      input.action === 'attach' ||
      input.action === 'detach' ||
      input.action === 'release' ||
      input.action === 'interact');

  if (partAction) {
    evaluatePrehensionSample(
      input.action,
      input.actionProgress ?? 0,
      elapsedSec,
      input.loadFactor ?? 1,
      sample
    );
    const presetName = presetForPartShape(input.partShape);
    const basePreset = HAND_PRESETS[presetName];
    if (presetName === 'power-wrap') {
      scalePowerWrapForRadius(scratchA, basePreset, input.gripRadius);
    } else {
      copyHandPose(scratchA, basePreset);
    }

    if (input.action === 'reach' || input.action === 'snap-preview') {
      blendHandPose(scratchB, relaxed, splay, sample.splayWeight);
      blendHandPose(outLeft, scratchB, scratchA, sample.fingerClose);
      // Slight thumb lag during pre-contact close.
      outLeft.thumb.mcp = lerp(scratchB.thumb.mcp, scratchA.thumb.mcp, sample.thumbClose);
      outLeft.thumb.pip = lerp(scratchB.thumb.pip, scratchA.thumb.pip, sample.thumbClose);
      outLeft.thumb.dip = lerp(scratchB.thumb.dip, scratchA.thumb.dip, sample.thumbClose);
      outLeft.thumbAbduction = lerp(scratchB.thumbAbduction, scratchA.thumbAbduction, sample.thumbClose);
      copyHandPose(outRight, outLeft);
      return;
    }

    if (input.action === 'release' || input.action === 'detach') {
      blendHandPose(outLeft, relaxed, splay, sample.splayWeight);
      copyHandPose(outRight, outLeft);
      return;
    }

    // grab / carry / rotate / attach / interact
    blendHandPose(outLeft, relaxed, scratchA, sample.fingerClose);
    outLeft.thumb.mcp = lerp(relaxed.thumb.mcp, scratchA.thumb.mcp, sample.thumbClose);
    outLeft.thumb.pip = lerp(relaxed.thumb.pip, scratchA.thumb.pip, sample.thumbClose);
    outLeft.thumb.dip = lerp(relaxed.thumb.dip, scratchA.thumb.dip, sample.thumbClose);
    outLeft.thumbAbduction = lerp(relaxed.thumbAbduction, scratchA.thumbAbduction, sample.thumbClose);
    outLeft.wristPitch += sample.wristMicroDip;
    copyHandPose(outRight, outLeft);
    // Keep slight outward symmetry on bilateral wrist roll hint (right hand mirrors roll sign).
    outRight.wristRoll = -outLeft.wristRoll;
    return;
  }

  if (input.weaponEquipped === true) {
    const pistol = isPistolWeapon(input.weaponId);
    copyHandPose(outRight, pistol ? HAND_PRESETS['pistol-grip'] : HAND_PRESETS['rifle-grip']);
    // Respect low-ready trigger safety discipline unless actively firing.
    const pull = input.lowReady && !input.firing ? 0 : input.firing ? Math.max(input.triggerPull ?? 1, 0.85) : input.triggerPull ?? 0;
    applyTriggerPull(outRight, pull);

    if (input.reloading) {
      blendHandPose(outLeft, HAND_PRESETS['rim-pinch'], HAND_PRESETS['splay-open'], 0.35);
    } else if (pistol) {
      // Cup-grip support hand wraps around firing hand knuckles.
      blendHandPose(outLeft, HAND_PRESETS['power-wrap'], HAND_PRESETS['relaxed'], 0.15);
      outLeft.wristRoll = 0.2;
    } else if (isVerticalForegripWeapon(input.weaponId)) {
      copyHandPose(outLeft, HAND_PRESETS.foregrip);
    } else {
      copyHandPose(outLeft, HAND_PRESETS['c-clamp']);
    }
    return;
  }

  copyHandPose(outLeft, relaxed);
  copyHandPose(outRight, relaxed);
}

interface HandSpringBank {
  thumbMcp: SpringState;
  thumbPip: SpringState;
  thumbDip: SpringState;
  indexMcp: SpringState;
  indexPip: SpringState;
  indexDip: SpringState;
  middleMcp: SpringState;
  middlePip: SpringState;
  middleDip: SpringState;
  ringMcp: SpringState;
  ringPip: SpringState;
  ringDip: SpringState;
  pinkyMcp: SpringState;
  pinkyPip: SpringState;
  pinkyDip: SpringState;
  thumbAbduction: SpringState;
  wristPitch: SpringState;
  wristRoll: SpringState;
}

function createSpringBank(pose: Readonly<HandFingerPose>): HandSpringBank {
  return {
    thumbMcp: createSpringState(pose.thumb.mcp),
    thumbPip: createSpringState(pose.thumb.pip),
    thumbDip: createSpringState(pose.thumb.dip),
    indexMcp: createSpringState(pose.index.mcp),
    indexPip: createSpringState(pose.index.pip),
    indexDip: createSpringState(pose.index.dip),
    middleMcp: createSpringState(pose.middle.mcp),
    middlePip: createSpringState(pose.middle.pip),
    middleDip: createSpringState(pose.middle.dip),
    ringMcp: createSpringState(pose.ring.mcp),
    ringPip: createSpringState(pose.ring.pip),
    ringDip: createSpringState(pose.ring.dip),
    pinkyMcp: createSpringState(pose.pinky.mcp),
    pinkyPip: createSpringState(pose.pinky.pip),
    pinkyDip: createSpringState(pose.pinky.dip),
    thumbAbduction: createSpringState(pose.thumbAbduction),
    wristPitch: createSpringState(pose.wristPitch),
    wristRoll: createSpringState(pose.wristRoll)
  };
}

function snapSpringBank(bank: HandSpringBank, pose: Readonly<HandFingerPose>): void {
  bank.thumbMcp.value = pose.thumb.mcp;
  bank.thumbMcp.velocity = 0;
  bank.thumbPip.value = pose.thumb.pip;
  bank.thumbPip.velocity = 0;
  bank.thumbDip.value = pose.thumb.dip;
  bank.thumbDip.velocity = 0;
  bank.indexMcp.value = pose.index.mcp;
  bank.indexMcp.velocity = 0;
  bank.indexPip.value = pose.index.pip;
  bank.indexPip.velocity = 0;
  bank.indexDip.value = pose.index.dip;
  bank.indexDip.velocity = 0;
  bank.middleMcp.value = pose.middle.mcp;
  bank.middleMcp.velocity = 0;
  bank.middlePip.value = pose.middle.pip;
  bank.middlePip.velocity = 0;
  bank.middleDip.value = pose.middle.dip;
  bank.middleDip.velocity = 0;
  bank.ringMcp.value = pose.ring.mcp;
  bank.ringMcp.velocity = 0;
  bank.ringPip.value = pose.ring.pip;
  bank.ringPip.velocity = 0;
  bank.ringDip.value = pose.ring.dip;
  bank.ringDip.velocity = 0;
  bank.pinkyMcp.value = pose.pinky.mcp;
  bank.pinkyMcp.velocity = 0;
  bank.pinkyPip.value = pose.pinky.pip;
  bank.pinkyPip.velocity = 0;
  bank.pinkyDip.value = pose.pinky.dip;
  bank.pinkyDip.velocity = 0;
  bank.thumbAbduction.value = pose.thumbAbduction;
  bank.thumbAbduction.velocity = 0;
  bank.wristPitch.value = pose.wristPitch;
  bank.wristPitch.velocity = 0;
  bank.wristRoll.value = pose.wristRoll;
  bank.wristRoll.velocity = 0;
}

function stepSpringBank(
  bank: HandSpringBank,
  target: Readonly<HandFingerPose>,
  fingerHalfLife: number,
  indexHalfLife: number,
  wristHalfLife: number,
  dt: number,
  out: HandFingerPose
): void {
  out.thumb.mcp = dampSpringScalar(bank.thumbMcp, target.thumb.mcp, fingerHalfLife, dt);
  out.thumb.pip = dampSpringScalar(bank.thumbPip, target.thumb.pip, fingerHalfLife, dt);
  out.thumb.dip = dampSpringScalar(bank.thumbDip, target.thumb.dip, fingerHalfLife, dt);
  out.index.mcp = dampSpringScalar(bank.indexMcp, target.index.mcp, indexHalfLife, dt);
  out.index.pip = dampSpringScalar(bank.indexPip, target.index.pip, indexHalfLife, dt);
  out.index.dip = dampSpringScalar(bank.indexDip, target.index.dip, indexHalfLife, dt);
  out.middle.mcp = dampSpringScalar(bank.middleMcp, target.middle.mcp, fingerHalfLife, dt);
  out.middle.pip = dampSpringScalar(bank.middlePip, target.middle.pip, fingerHalfLife, dt);
  out.middle.dip = dampSpringScalar(bank.middleDip, target.middle.dip, fingerHalfLife, dt);
  out.ring.mcp = dampSpringScalar(bank.ringMcp, target.ring.mcp, fingerHalfLife, dt);
  out.ring.pip = dampSpringScalar(bank.ringPip, target.ring.pip, fingerHalfLife, dt);
  out.ring.dip = dampSpringScalar(bank.ringDip, target.ring.dip, fingerHalfLife, dt);
  out.pinky.mcp = dampSpringScalar(bank.pinkyMcp, target.pinky.mcp, fingerHalfLife, dt);
  out.pinky.pip = dampSpringScalar(bank.pinkyPip, target.pinky.pip, fingerHalfLife, dt);
  out.pinky.dip = dampSpringScalar(bank.pinkyDip, target.pinky.dip, fingerHalfLife, dt);
  out.thumbAbduction = dampSpringScalar(bank.thumbAbduction, target.thumbAbduction, fingerHalfLife, dt);
  out.wristPitch = dampSpringScalar(bank.wristPitch, target.wristPitch, wristHalfLife, dt);
  out.wristRoll = dampSpringScalar(bank.wristRoll, target.wristRoll, wristHalfLife, dt);
  clampHandPose(out);
}

/**
 * Stateful, zero-allocation dual-hand pose coordinator.
 *
 * Smooths all 30 finger flexion DOFs + thumb opposition + wrist pitch/roll hints through
 * Holden's critically damped springs, automatically running Jeannerod's reach→grab→settle→release
 * timing curves on `action` edge changes.
 */
export class HandPoseDriver {
  private readonly leftBank: HandSpringBank;
  private readonly rightBank: HandSpringBank;
  private readonly targetLeft: HandFingerPose;
  private readonly targetRight: HandFingerPose;
  private readonly scratchA: HandFingerPose;
  private readonly scratchB: HandFingerPose;
  private readonly prehension = createPrehensionSample();
  private lastAction: HandActionKind = 'none';
  private actionElapsed = 0;

  constructor(initialPreset: HandGraspPreset = 'relaxed') {
    const seed = HAND_PRESETS[initialPreset];
    this.leftBank = createSpringBank(seed);
    this.rightBank = createSpringBank(seed);
    this.targetLeft = createHandFingerPose(initialPreset);
    this.targetRight = createHandFingerPose(initialPreset);
    this.scratchA = createHandFingerPose(initialPreset);
    this.scratchB = createHandFingerPose(initialPreset);
  }

  /** Reset springs and prehension timer cleanly (e.g. body swap / respawn). */
  reset(preset: HandGraspPreset = 'relaxed'): void {
    const seed = HAND_PRESETS[preset];
    snapSpringBank(this.leftBank, seed);
    snapSpringBank(this.rightBank, seed);
    this.lastAction = 'none';
    this.actionElapsed = 0;
  }

  /** Current elapsed seconds inside the active `HandActionKind`. */
  get elapsed(): number {
    return this.actionElapsed;
  }

  /** Active `HandActionKind` tracked on the last update. */
  get action(): HandActionKind {
    return this.lastAction;
  }

  /**
   * Advance the dual-hand springs by `dt` seconds and write the smoothed anatomical poses into
   * `out`. Zero heap allocations.
   */
  update(input: HandPoseInput, dt: number, out: DualHandPose): DualHandPose {
    const safeDt = Math.max(finite(dt, 0), 0);
    if (input.action !== this.lastAction) {
      this.lastAction = input.action;
      this.actionElapsed = 0;
    } else {
      this.actionElapsed += safeDt;
    }

    resolveDesiredHandTargets(
      input,
      this.actionElapsed,
      this.prehension,
      this.targetLeft,
      this.targetRight,
      this.scratchA,
      this.scratchB
    );

    const fingerHl =
      input.action === 'grab' || input.action === 'attach'
        ? HAND_SPRING_HALF_LIFE.graspClose
        : input.action === 'release' || input.action === 'detach'
          ? HAND_SPRING_HALF_LIFE.releaseSplay
          : input.action === 'none' && !input.weaponEquipped
            ? HAND_SPRING_HALF_LIFE.relaxed
            : HAND_SPRING_HALF_LIFE.presetBlend;

    const rightIndexHl =
      input.action === 'none' && input.weaponEquipped
        ? HAND_SPRING_HALF_LIFE.trigger
        : fingerHl;

    stepSpringBank(
      this.leftBank,
      this.targetLeft,
      fingerHl,
      fingerHl,
      HAND_SPRING_HALF_LIFE.wrist,
      safeDt,
      out.left
    );
    stepSpringBank(
      this.rightBank,
      this.targetRight,
      fingerHl,
      rightIndexHl,
      HAND_SPRING_HALF_LIFE.wrist,
      safeDt,
      out.right
    );
    return out;
  }
}
