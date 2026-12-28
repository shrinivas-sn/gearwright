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
});
