import { describe, expect, it } from 'vitest';

import { ComponentRegistry } from '../../src/game-state/component-registry.ts';
import { MachineGraph } from '../../src/game-state/machine-graph.ts';
import { COMPONENT_DEFINITIONS } from '../../src/data/components.ts';

function buildGatedMachine() {
  const registry = new ComponentRegistry(COMPONENT_DEFINITIONS, [
    { id: 'b1', defId: 'def/boiler', kind: 'fixed', spawnAnchorId: 'a', flags: {} },
    { id: 'b2', defId: 'def/boiler', kind: 'fixed', spawnAnchorId: 'a', flags: {} },
    { id: 'manifold', defId: 'def/manifold', kind: 'fixed', spawnAnchorId: 'a', flags: {} },
    { id: 'p1', defId: 'def/valve', kind: 'carryable', spawnAnchorId: 'a', flags: {} },
    { id: 'p2', defId: 'def/valve', kind: 'carryable', spawnAnchorId: 'a', flags: {} }
  ]);
  const socketDefinitions = [
    {
      id: 'def/s1',
      machineId: 'M-gate',
      ownerComponentId: 'manifold',
      socketKind: 'pipe-port' as const,
      accepts: ['pipe' as const],
      portDirection: 'in' as const,
      carrier: 'pressure' as const,
      snapYaw: 0
    },
    {
      id: 'def/s2',
      machineId: 'M-gate',
      ownerComponentId: 'manifold',
      socketKind: 'pipe-port' as const,
      accepts: ['pipe' as const],
      portDirection: 'in' as const,
      carrier: 'pressure' as const,
      snapYaw: 0
    }
  ];
  const sockets = [
    { id: 's1', defId: 'def/s1', pose: { center: { x: 0, y: 1, z: 0 }, yaw: 0 }, halfExtents: { x: 0.4, y: 0.4, z: 0.4 } },
    { id: 's2', defId: 'def/s2', pose: { center: { x: 2, y: 1, z: 0 }, yaw: 0 }, halfExtents: { x: 0.4, y: 0.4, z: 0.4 } }
  ];
  const machines = [
    {
      id: 'M-gate',
      title: 'Gate test',
      rootNodes: [
        { kind: 'component' as const, id: 'b1' },
        { kind: 'component' as const, id: 'b2' },
        { kind: 'component' as const, id: 'manifold' }
      ],
      links: [
        {
          id: 'l1',
          viaSocketId: 's1',
          viaTags: ['pipe' as const],
          carrier: 'pressure' as const,
          from: { kind: 'component' as const, id: 'b1' },
          to: { kind: 'component' as const, id: 'manifold' }
        },
        {
          id: 'l2',
          viaSocketId: 's2',
          viaTags: ['pipe' as const],
          carrier: 'pressure' as const,
          from: { kind: 'component' as const, id: 'b2' },
          to: { kind: 'component' as const, id: 'manifold' },
          gate: 'gate/line-2'
        }
      ],
      outputs: [{ node: { kind: 'component' as const, id: 'manifold' }, kind: 'pressure' as const }]
    }
  ];
  const graph = new MachineGraph();
  graph.configure({ registry, sockets, socketDefinitions, machines });
  graph.reset([
    { componentId: 'p1', socketId: 's1' },
    { componentId: 'p2', socketId: 's2' }
  ]);
  return graph;
}

describe('gated machine links', () => {
  it('excludes closed gated links without jamming, sums when open, and reports changes only when toggled', () => {
    const graph = buildGatedMachine();
    graph.recomputeIfDirty();

    const closed = graph.machineState('M-gate');
    expect(closed?.state).not.toBe('jammed');
    expect(closed?.outputs[0]).toMatchObject({ kind: 'pressure', value: 1 });

    graph.setOpenGates(['gate/line-2']);
    const changed = graph.recomputeIfDirty();
    expect(changed?.machines.some((m) => m.machineId === 'M-gate')).toBe(true);
    expect(graph.machineState('M-gate')?.outputs[0]).toMatchObject({ kind: 'pressure', value: 2 });

    // Setting the same gate list again reports no change.
    graph.setOpenGates(['gate/line-2']);
    expect(graph.recomputeIfDirty()).toBeNull();
  });
});
