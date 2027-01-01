import { describe, expect, it } from 'vitest';

import {
  FINGER_FLEXION_CASCADE,
  FINGER_LIMITS,
  HAND_PRESETS,
  HandPoseDriver,
  PREHENSION_TIMING,
  TRIGGER_INDEX_FIRE,
  TRIGGER_INDEX_OFF,
  applyTriggerPull,
  blendHandPose,
  createDualHandPose,
  createHandFingerPose,
  createPrehensionSample,
  evaluatePrehensionSample,
  presetForPartShape,
  scalePowerWrapForRadius
} from '../../src/core/hand-pose.ts';

describe('hand-pose presets & anatomical Finger Flexion Cascade', () => {
  it('applies exact FFC [0.75, 0.90, 1.00, 1.15] on relaxed idle curl and power-wrap', () => {
    const relaxed = HAND_PRESETS.relaxed;
    expect(relaxed.index.mcp).toBeCloseTo(0.42 * FINGER_FLEXION_CASCADE[0], 5);
    expect(relaxed.middle.mcp).toBeCloseTo(0.42 * FINGER_FLEXION_CASCADE[1], 5);
    expect(relaxed.ring.mcp).toBeCloseTo(0.42 * FINGER_FLEXION_CASCADE[2], 5);
    expect(relaxed.pinky.mcp).toBeCloseTo(0.42 * FINGER_FLEXION_CASCADE[3], 5);
    expect(relaxed.pinky.pip).toBeGreaterThan(relaxed.index.pip);

    const wrap = HAND_PRESETS['power-wrap'];
    expect(wrap.pinky.mcp).toBeGreaterThan(wrap.ring.mcp);
    expect(wrap.ring.mcp).toBeGreaterThan(wrap.middle.mcp);
    expect(wrap.middle.mcp).toBeGreaterThan(wrap.index.mcp);
    expect(wrap.thumbAbduction).toBeGreaterThan(relaxed.thumbAbduction);
  });

  it('maps part shapes to rim-pinch vs power-wrap and inverse-scales wrap by grip radius', () => {
    expect(presetForPartShape('gear')).toBe('rim-pinch');
    expect(presetForPartShape('valve')).toBe('rim-pinch');
    expect(presetForPartShape('plate')).toBe('rim-pinch');
    expect(presetForPartShape('box')).toBe('power-wrap');
    expect(presetForPartShape('pipe')).toBe('power-wrap');
    expect(presetForPartShape('cylinder')).toBe('power-wrap');
    expect(presetForPartShape('generic')).toBe('power-wrap');

    const smallPipe = scalePowerWrapForRadius(createHandFingerPose(), HAND_PRESETS['power-wrap'], 0.025);
    const wideCrate = scalePowerWrapForRadius(createHandFingerPose(), HAND_PRESETS['power-wrap'], 0.16);
    expect(smallPipe.middle.mcp).toBeGreaterThan(wideCrate.middle.mcp);
    expect(smallPipe.middle.pip).toBeGreaterThan(wideCrate.middle.pip);
  });

  it('blends firing index cleanly between off-trigger discipline and full trigger pull', () => {
    const pose = createHandFingerPose('rifle-grip');
    expect(pose.index).toEqual(TRIGGER_INDEX_OFF);
    applyTriggerPull(pose, 1);
    expect(pose.index.mcp).toBeCloseTo(TRIGGER_INDEX_FIRE.mcp, 6);
    expect(pose.index.pip).toBeCloseTo(TRIGGER_INDEX_FIRE.pip, 6);
    expect(pose.index.dip).toBeCloseTo(TRIGGER_INDEX_FIRE.dip, 6);
    applyTriggerPull(pose, 0.5);
    expect(pose.index.pip).toBeCloseTo((TRIGGER_INDEX_OFF.pip + TRIGGER_INDEX_FIRE.pip) * 0.5, 6);
  });

  it('clamps blends strictly inside anatomical joint limits', () => {
    const out = createHandFingerPose();
    blendHandPose(out, HAND_PRESETS['splay-open'], HAND_PRESETS['rifle-grip'], 2.5);
    expect(out.pinky.mcp).toBeLessThanOrEqual(FINGER_LIMITS.mcpMax);
    expect(out.pinky.pip).toBeLessThanOrEqual(FINGER_LIMITS.pipMax);
    expect(out.pinky.dip).toBeLessThanOrEqual(FINGER_LIMITS.dipMax);
    expect(out.thumbAbduction).toBeLessThanOrEqual(FINGER_LIMITS.thumbAbdMax);
  });
});

describe('evaluatePrehensionSample — Jeannerod kinematics', () => {
  it('peaks Maximum Grip Aperture (MGA) around 65–70% of reach', () => {
    const s = createPrehensionSample();
    const sStart = evaluatePrehensionSample('reach', 0.1, 0.05, 1, createPrehensionSample()).splayWeight;
    const sPeak = evaluatePrehensionSample(
      'reach',
      PREHENSION_TIMING.mgaPeakProgress,
      0.2,
      1,
      s
    ).splayWeight;
    const sEnd = evaluatePrehensionSample('reach', 1.0, 0.35, 1, createPrehensionSample()).splayWeight;
    expect(sPeak).toBeCloseTo(1, 3);
    expect(sPeak).toBeGreaterThan(sStart);
    expect(sPeak).toBeGreaterThan(sEnd);
    expect(sEnd).toBeLessThan(0.6);
  });

  it('lags thumb close by ~40 ms on grab and emits wrist load-settle micro-dip in 0–120 ms', () => {
    const early = evaluatePrehensionSample('grab', 0, 0.03, 1, createPrehensionSample());
    expect(early.fingerClose).toBeGreaterThan(0.3);
    expect(early.thumbClose).toBe(0); // still inside 40 ms lag!
    expect(early.wristMicroDip).toBeLessThan(0);

    const late = evaluatePrehensionSample('grab', 0, 0.15, 1, createPrehensionSample());
    expect(late.fingerClose).toBeCloseTo(1, 6);
    expect(late.thumbClose).toBeCloseTo(1, 6);
    expect(late.wristMicroDip).toBe(0);
  });

  it('opens release splay over 0–180 ms and relaxes cleanly back to 0', () => {
    const peak = evaluatePrehensionSample(
      'release',
      0,
      PREHENSION_TIMING.releaseSplayPeakSec,
      1,
      createPrehensionSample()
    );
    const done = evaluatePrehensionSample('release', 0, 0.25, 1, createPrehensionSample());
    expect(peak.splayWeight).toBeCloseTo(1, 3);
    expect(done.splayWeight).toBe(0);
  });
});

describe('HandPoseDriver — critically damped zero-alloc smoothing', () => {
  it('reuses caller buffer, respects low-ready trigger discipline, and closes thumb after fingers on grab', () => {
    const driver = new HandPoseDriver('relaxed');
    const out = createDualHandPose();
    const dt = 1 / 60;

    // Grab a gear: rim-pinch, fingers lead thumb.
    let firstRef = driver.update({ action: 'grab', partShape: 'gear' }, dt, out);
    expect(firstRef).toBe(out);
    for (let i = 0; i < 2; i += 1) {
      driver.update({ action: 'grab', partShape: 'gear' }, dt, out);
    }
    const fingerDelta = out.left.index.mcp - HAND_PRESETS.relaxed.index.mcp;
    const thumbDelta = out.left.thumb.mcp - HAND_PRESETS.relaxed.thumb.mcp;
    expect(fingerDelta).toBeGreaterThan(thumbDelta);

    // Hold rifle in low-ready: right index straight off trigger, left hand pronated C-clamp.
    for (let i = 0; i < 45; i += 1) {
      driver.update(
        {
          action: 'none',
          weaponEquipped: true,
          weaponId: 'weapon/ar-vanguard',
          lowReady: true,
          firing: false
        },
        dt,
        out
      );
    }
    expect(out.right.index.mcp).toBeCloseTo(TRIGGER_INDEX_OFF.mcp, 2);
    expect(out.left.wristRoll).toBeLessThan(-0.85);

    // Pull trigger while firing: right index curls onto trigger shoe cleanly.
    for (let i = 0; i < 25; i += 1) {
      driver.update(
        {
          action: 'none',
          weaponEquipped: true,
          weaponId: 'weapon/ar-vanguard',
          lowReady: true,
          firing: true,
          triggerPull: 1
        },
        dt,
        out
      );
    }
    expect(out.right.index.pip).toBeCloseTo(TRIGGER_INDEX_FIRE.pip, 2);
  });

  it('survives non-finite inputs and resets cleanly', () => {
    const driver = new HandPoseDriver('relaxed');
    const out = createDualHandPose();
    driver.update(
      {
        action: 'carry',
        partShape: 'box',
        gripRadius: Number.NaN,
        actionProgress: Number.POSITIVE_INFINITY,
        loadFactor: Number.NaN
      },
      Number.NaN,
      out
    );
    expect(Number.isFinite(out.left.middle.mcp)).toBe(true);
    expect(Number.isFinite(out.right.thumbAbduction)).toBe(true);

    driver.reset('relaxed');
    expect(driver.action).toBe('none');
    expect(driver.elapsed).toBe(0);
  });
});
