import { describe, expect, it } from 'vitest';

import { ComponentRegistry } from '../../src/game-state/component-registry.ts';
import { MachineGraph } from '../../src/game-state/machine-graph.ts';
import {
  COMPONENT_DEFINITIONS,
  LARGE_GEAR_DEF,
  SMALL_GEAR_DEF
} from '../../src/data/components.ts';

function buildTrain() {
  const registry = new ComponentRegistry(COMPONENT_DEFINITIONS, [
    { id: 'shaft', defId: 'def/shaft', kind: 'fixed', spawnAnchorId: 'a', flags: {} },
    { id: 'lay', defId: 'def/driven-shaft', kind: 'fixed', spawnAnchorId: 'a', flags: {} },
    { id: 'wheel', defId: 'def/driven-shaft', kind: 'fixed', spawnAnchorId: 'a', flags: {} },
    { id: 'g-small', defId: SMALL_GEAR_DEF.id, kind: 'carryable', spawnAnchorId: 'a', flags: {} },
    { id: 'g-large', defId: LARGE_GEAR_DEF.id, kind: 'carryable', spawnAnchorId: 'a', flags: {} },
    { id: 'g-std-1', defId: 'def/gear', kind: 'carryable', spawnAnchorId: 'a', flags: {} },
    { id: 'g-std-2', defId: 'def/gear', kind: 'carryable', spawnAnchorId: 'a', flags: {} },
    { id: 'g-idler', defId: 'def/idler-gear', kind: 'carryable', spawnAnchorId: 'a', flags: {} }
  ]);
  const socketDefinitions = [
    {
      id: 'def/sock-1',
      machineId: 'M-ratio',
      ownerComponentId: 'lay',
      socketKind: 'gear-mount' as const,
      accepts: ['gear' as const],
      portDirection: 'in' as const,
      carrier: 'rotation' as const,
      snapYaw: 0
    },
    {
      id: 'def/sock-2',
      machineId: 'M-ratio',
      ownerComponentId: 'wheel',
      socketKind: 'gear-mount' as const,
      accepts: ['gear' as const],
      portDirection: 'in' as const,
      carrier: 'rotation' as const,
      snapYaw: 0
    }
  ];
  const sockets = [
    { id: 'sock-1', defId: 'def/sock-1', pose: { center: { x: 0, y: 1, z: 0 }, yaw: 0 }, halfExtents: { x: 0.4, y: 0.4, z: 0.4 } },
    { id: 'sock-2', defId: 'def/sock-2', pose: { center: { x: 2, y: 1, z: 0 }, yaw: 0 }, halfExtents: { x: 0.4, y: 0.4, z: 0.4 } }
  ];
  const machines = [
    {
      id: 'M-ratio',
      title: 'Ratio test',
      rootNodes: [
        { kind: 'component' as const, id: 'shaft' },
        { kind: 'component' as const, id: 'lay' },
        { kind: 'component' as const, id: 'wheel' }
      ],
      links: [
        {
          id: 'l1',
          viaSocketId: 'sock-1',
          viaTags: ['gear' as const],
          carrier: 'rotation' as const,
          from: { kind: 'component' as const, id: 'shaft' },
          to: { kind: 'component' as const, id: 'lay' }
        },
        {
          id: 'l2',
          viaSocketId: 'sock-2',
          viaTags: ['gear' as const],
          carrier: 'rotation' as const,
          from: { kind: 'component' as const, id: 'lay' },
          to: { kind: 'component' as const, id: 'wheel' }
        }
      ],
      outputs: [{ node: { kind: 'component' as const, id: 'wheel' }, kind: 'rotation' as const }]
    }
  ];
  const graph = new MachineGraph();
  graph.configure({ registry, sockets, socketDefinitions, machines });
  return graph;
}

describe('gear ratios', () => {
  it('small gear then idler gives value 2 and spin ccw', () => {
    const graph = buildTrain();
    graph.reset([
      { componentId: 'g-small', socketId: 'sock-1' },
      { componentId: 'g-idler', socketId: 'sock-2' }
    ]);
    graph.recomputeIfDirty();
    const out = graph.machineState('M-ratio')?.outputs[0];
    expect(out).toMatchObject({ kind: 'rotation', value: 2, spin: 'ccw' });
  });

  it('large gear then standard gear gives value 0.5 and spin cw', () => {
    const graph = buildTrain();
    graph.reset([
      { componentId: 'g-large', socketId: 'sock-1' },
      { componentId: 'g-std-1', socketId: 'sock-2' }
    ]);
    graph.recomputeIfDirty();
    const out = graph.machineState('M-ratio')?.outputs[0];
    expect(out).toMatchObject({ kind: 'rotation', value: 0.5, spin: 'cw' });
  });

  it('standard gear twice gives value 1 and spin cw', () => {
    const graph = buildTrain();
    graph.reset([
      { componentId: 'g-std-1', socketId: 'sock-1' },
      { componentId: 'g-std-2', socketId: 'sock-2' }
    ]);
    graph.recomputeIfDirty();
    const out = graph.machineState('M-ratio')?.outputs[0];
    expect(out).toMatchObject({ kind: 'rotation', value: 1, spin: 'cw' });
  });
});
