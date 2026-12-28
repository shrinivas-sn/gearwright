import { describe, expect, it } from 'vitest';

import { CompassBar, computeBearing } from '../../src/presentation/compass.ts';

describe('CompassBar & computeBearing', () => {
  it('computes ahead, right, left, and behind bearings accurately', () => {
    expect(computeBearing({ x: 0, z: 0 }, { x: 0, z: -10 }, 0).relDeg).toBeCloseTo(0, 3);
    expect(computeBearing({ x: 0, z: 0 }, { x: 10, z: 0 }, 0).relDeg).toBeCloseTo(90, 3);
    expect(computeBearing({ x: 0, z: 0 }, { x: -10, z: 0 }, 0).relDeg).toBeCloseTo(-90, 3);
    expect(Math.abs(computeBearing({ x: 0, z: 0 }, { x: 0, z: 10 }, 0).relDeg)).toBeCloseTo(180, 3);
    expect(computeBearing({ x: 0, z: 0 }, { x: 10, z: 0 }, -Math.PI / 2).relDeg).toBeCloseTo(0, 3);
  });

  it('shows waypoint icon, label, and rounded distance when given a target', () => {
    const root = document.createElement('div');
    const bar = new CompassBar(root);
    bar.update({ x: 0, z: 0 }, 0, { x: 0, z: -14.2, kind: 'part', label: 'Small Gear' });
    const label = root.querySelector('.gw-compass-label');
    expect(label?.classList.contains('gw-compass--hidden')).toBe(false);
    expect(label?.textContent).toContain('Small Gear');
    expect(label?.textContent).toContain('14 m');

    bar.update({ x: 0, z: 0 }, 0, null);
    expect(label?.classList.contains('gw-compass--hidden')).toBe(true);
    bar.dispose();
  });

  it('skips redundant DOM style/text writes on unchanged frames', () => {
    const root = document.createElement('div');
    const bar = new CompassBar(root);
    const waypoint = { x: 0, z: -12, kind: 'part' as const, label: 'P1: Gear' };
    bar.update({ x: 0, z: 0 }, 0, waypoint);

    const marker = root.querySelector<HTMLElement>('.gw-compass-waypoint')!;
    const label = root.querySelector<HTMLElement>('.gw-compass-label')!;
    let textWrites = 0;
    let leftWrites = 0;
    const origLabelText = label.textContent;
    const origMarkerLeft = marker.style.left;
    Object.defineProperty(label, 'textContent', {
      configurable: true,
      get() {
        return origLabelText;
      },
      set() {
        textWrites += 1;
      }
    });
    Object.defineProperty(marker.style, 'left', {
      configurable: true,
      get() {
        return origMarkerLeft;
      },
      set() {
        leftWrites += 1;
      }
    });

    bar.update({ x: 0, z: 0 }, 0, waypoint);
    expect(textWrites).toBe(0);
    expect(leftWrites).toBe(0);
    expect(marker.style.left).toBe(origMarkerLeft);
    bar.dispose();
  });
});
