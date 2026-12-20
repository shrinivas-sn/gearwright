import { describe, expect, it } from 'vitest';

import {
  computeMovingPressHeadY,
  MOVING_PRESS_GEOMETRY
} from '../../src/adapters/three-renderer.ts';
import { SHIPPED_HAZARDS } from '../../src/data/hazards.ts';

describe('moving-press visual geometry', () => {
  const press = SHIPPED_HAZARDS.find((h) => h.kind === 'moving-press')!;
  const pressHeight = press.max.y - press.min.y;
  const headHalfH = (MOVING_PRESS_GEOMETRY.headBaseHeight * MOVING_PRESS_GEOMETRY.headScaleY) / 2;

  it('seats the press head bottom flush on the base plate top when active', () => {
    const centerY = computeMovingPressHeadY(pressHeight, 'active', 1);
    const headBottom = centerY - headHalfH;
    expect(headBottom).toBeCloseTo(MOVING_PRESS_GEOMETRY.baseHeight, 5);
  });

  it('keeps the press head clear below the crown beam when dormant', () => {
    const centerY = computeMovingPressHeadY(pressHeight, 'dormant', 0);
    const crownBottom = pressHeight * (1 - MOVING_PRESS_GEOMETRY.crownHeightRatio / 2);
    expect(centerY + headHalfH).toBeLessThan(crownBottom);
    expect(centerY - headHalfH).toBeGreaterThan(MOVING_PRESS_GEOMETRY.baseHeight + 1.0);
  });

  it('lowers during warning without penetrating the base plate or crown beam', () => {
    const activeY = computeMovingPressHeadY(pressHeight, 'active', 1);
    const dormantY = computeMovingPressHeadY(pressHeight, 'dormant', 0);
    const warnStart = computeMovingPressHeadY(pressHeight, 'warning', 0);
    const warnEnd = computeMovingPressHeadY(pressHeight, 'warning', 1);
    const crownBottom = pressHeight * (1 - MOVING_PRESS_GEOMETRY.crownHeightRatio / 2);

    expect(warnStart).toBeLessThan(dormantY);
    expect(warnEnd).toBeLessThan(warnStart);
    expect(warnEnd).toBeGreaterThan(activeY);
    expect(warnStart + headHalfH).toBeLessThan(crownBottom);
  });

  it('clamps warning head height cleanly for short presses', () => {
    const shortHeight = 0.6;
    const warnEnd = computeMovingPressHeadY(shortHeight, 'warning', 1);
    expect(warnEnd - headHalfH).toBeGreaterThanOrEqual(MOVING_PRESS_GEOMETRY.baseHeight);
  });

  it('sanitises non-finite height and intensity values', () => {
    const warnNan = computeMovingPressHeadY(pressHeight, 'warning', Number.NaN);
    expect(Number.isFinite(warnNan)).toBe(true);
    expect(warnNan).toBeCloseTo(computeMovingPressHeadY(pressHeight, 'warning', 0), 5);

    const nanHeight = computeMovingPressHeadY(Number.NaN, 'dormant', 0);
    expect(Number.isFinite(nanHeight)).toBe(true);
    expect(nanHeight - headHalfH).toBeGreaterThanOrEqual(MOVING_PRESS_GEOMETRY.baseHeight);

    const infHeight = computeMovingPressHeadY(Number.POSITIVE_INFINITY, 'warning', 0.5);
    expect(Number.isFinite(infHeight)).toBe(true);
    expect(infHeight - headHalfH).toBeGreaterThanOrEqual(MOVING_PRESS_GEOMETRY.baseHeight);
  });
});
