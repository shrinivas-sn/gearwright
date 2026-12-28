import { describe, expect, it } from 'vitest';

import {
  leverColliders,
  leverInteractables,
  leverMeshes
} from '../../src/levels/levers.ts';

describe('levers', () => {
  const specs = [
    { id: 'gate/w2-1', title: 'Line 1 valve', x: 14.8, z: 11.2 },
    { id: 'gate/w2-2', title: 'Line 2 valve', x: 16.4, z: 11.2 }
  ];

  it('creates prop interactables matching spec ids, verbs, and 0.5x0.4x0.4 boxes at y=1.25', () => {
    const targets = leverInteractables(specs);
    expect(targets).toHaveLength(2);
    expect(targets[0]).toMatchObject({
      id: 'gate/w2-1',
      kind: 'prop',
      verb: 'Pull',
      enabled: true,
      contexts: ['Exploration']
    });
    expect(targets[0]!.min.x).toBeCloseTo(14.55, 5);
    expect(targets[0]!.max.x).toBeCloseTo(15.05, 5);
    expect(targets[0]!.min.y).toBeCloseTo(1.05, 5);
    expect(targets[0]!.max.y).toBeCloseTo(1.45, 5);
  });

  it('renders stopcock-lever meshes coloured by on/off state and posts underneath', () => {
    const meshes = leverMeshes(specs, (id) => id === 'gate/w2-1');
    expect(meshes).toHaveLength(2);
    expect(meshes[0]).toMatchObject({ model: 'stopcock-lever', color: 0xc06a4a });
    expect(meshes[1]).toMatchObject({ model: 'stopcock-lever', color: 0x2f3439 });

    const colliders = leverColliders(specs);
    expect(colliders).toHaveLength(2);
    expect(colliders[0]!.min.y).toBe(0);
    expect(colliders[0]!.max.y).toBeCloseTo(1.05, 5);
    expect((colliders[0]!.min.x + colliders[0]!.max.x) / 2).toBeCloseTo(14.8, 5);
  });
});
