import { describe, expect, it } from 'vitest';

import { MachineGraph } from '../../src/game-state/machine-graph.ts';
import { buildPowerSegments } from '../../src/presentation/power-view.ts';
import { p1Content } from './support/p1-mesh.ts';
import { vec3, type Vec3 } from '../../src/core/vec3.ts';

const POSITIONS = new Map<string, Vec3>([
  ['component:shaft-a', vec3(-1, 1, 0)],
  ['component:gear-a', vec3(0, 1, 0)],
  ['component:shaft-b', vec3(1, 1, 0)]
]);

describe('buildPowerSegments', () => {
  it('returns no segments when nothing is mounted, and two segments once gear-a bridges shaft-a to shaft-b', () => {
    const graph = new MachineGraph();
    graph.configure(p1Content());
    graph.reset([
      { componentId: 'shaft-a', socketId: 'socket-shaft-a' },
      { componentId: 'shaft-b', socketId: 'socket-shaft-b' }
    ]);
    graph.recomputeIfDirty();

    const before = buildPowerSegments(graph.derived, (id) => POSITIONS.get(id) ?? null);
    expect(before).toHaveLength(0);

    graph.attach('gear-a', 'socket-mesh');
    graph.recomputeIfDirty();

    const after = buildPowerSegments(graph.derived, (id) => POSITIONS.get(id) ?? null);
    expect(after).toHaveLength(2);
    expect(after).toContainEqual({
      from: vec3(-1, 1, 0),
      to: vec3(0, 1, 0),
      carrier: 'rotation'
    });
    expect(after).toContainEqual({
      from: vec3(0, 1, 0),
      to: vec3(1, 1, 0),
      carrier: 'rotation'
    });
  });

  it('skips segments with null endpoints and deduplicates identical segments', () => {
    const graph = new MachineGraph();
    graph.configure(p1Content());
    graph.reset([
      { componentId: 'shaft-a', socketId: 'socket-shaft-a' },
      { componentId: 'shaft-b', socketId: 'socket-shaft-b' },
      { componentId: 'gear-a', socketId: 'socket-mesh' }
    ]);
    graph.recomputeIfDirty();

    const missing = buildPowerSegments(graph.derived, (id) =>
      id === 'component:shaft-b' ? null : POSITIONS.get(id) ?? null
    );
    expect(missing).toHaveLength(1);
    expect(missing[0]).toEqual({
      from: vec3(-1, 1, 0),
      to: vec3(0, 1, 0),
      carrier: 'rotation'
    });
  });
});
