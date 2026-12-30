import { describe, expect, it } from 'vitest';

import { ComponentRegistry } from '../../src/game-state/component-registry.ts';
import { MachineGraph } from '../../src/game-state/machine-graph.ts';
import type { ComponentDefinition } from '../../src/game-state/component-model.ts';
import {
  COMPONENT_DEFINITIONS,
  DRIVE_TURBINE_DEF,
  TURBINE_DEF
} from '../../src/data/components.ts';

function buildTurbineGraph() {
  const registry = new ComponentRegistry(COMPONENT_DEFINITIONS, [
    { id: 'boiler', defId: 'def/boiler', kind: 'fixed', spawnAnchorId: 'a', flags: {} },
    { id: 'pipe', defId: 'def/valve', kind: 'carryable', spawnAnchorId: 'a', flags: {} },
    { id: 'turbine', defId: TURBINE_DEF.id, kind: 'fixed', spawnAnchorId: 'a', flags: {} },
    { id: 'gear', defId: 'def/gear', kind: 'carryable', spawnAnchorId: 'a', flags: {} },
    { id: 'wheel', defId: 'def/driven-shaft', kind: 'fixed', spawnAnchorId: 'a', flags: {} }
  ]);
  const socketDefinitions = [
    {
      id: 'def/s-steam',
      machineId: 'M-turb',
      ownerComponentId: 'turbine',
      socketKind: 'pipe-port' as const,
      accepts: ['pipe' as const],
      portDirection: 'in' as const,
      carrier: 'pressure' as const,
      snapYaw: 0
    },
    {
      id: 'def/s-drive',
      machineId: 'M-turb',
      ownerComponentId: 'wheel',
      socketKind: 'gear-mount' as const,
      accepts: ['gear' as const],
      portDirection: 'in' as const,
      carrier: 'rotation' as const,
      snapYaw: 0
    }
  ];
  const sockets = [
    { id: 's-steam', defId: 'def/s-steam', pose: { center: { x: 1, y: 1, z: 0 }, yaw: 0 }, halfExtents: { x: 0.4, y: 0.4, z: 0.4 } },
    { id: 's-drive', defId: 'def/s-drive', pose: { center: { x: 3, y: 1, z: 0 }, yaw: 0 }, halfExtents: { x: 0.4, y: 0.4, z: 0.4 } }
  ];
  const machines = [
    {
      id: 'M-turb',
      title: 'Turbine test',
      rootNodes: [
        { kind: 'component' as const, id: 'boiler' },
        { kind: 'component' as const, id: 'turbine' },
        { kind: 'component' as const, id: 'wheel' }
      ],
      links: [
        {
          id: 'l-steam',
          viaSocketId: 's-steam',
          viaTags: ['pipe' as const],
          carrier: 'pressure' as const,
          from: { kind: 'component' as const, id: 'boiler' },
          to: { kind: 'component' as const, id: 'turbine' }
        },
        {
          id: 'l-drive',
          viaSocketId: 's-drive',
          viaTags: ['gear' as const],
          carrier: 'rotation' as const,
          from: { kind: 'component' as const, id: 'turbine' },
          to: { kind: 'component' as const, id: 'wheel' }
        }
      ],
      outputs: [
        { node: { kind: 'component' as const, id: 'turbine' }, kind: 'pressure' as const },
        { node: { kind: 'component' as const, id: 'wheel' }, kind: 'rotation' as const }
      ]
    }
  ];
  const graph = new MachineGraph();
  graph.configure({ registry, sockets, socketDefinitions, machines });
  return graph;
}

describe('turbine converter', () => {
  it('converts incoming pressure to rotation cw at wheel while turbine reads pressure', () => {
    const graph = buildTurbineGraph();
    graph.reset([
      { componentId: 'pipe', socketId: 's-steam' },
      { componentId: 'gear', socketId: 's-drive' }
    ]);
    graph.recomputeIfDirty();
    const outputs = graph.machineState('M-turb')?.outputs ?? [];
    expect(outputs).toContainEqual({
      nodeId: 'component:turbine',
      kind: 'pressure',
      value: 1,
      spin: null
    });
    expect(outputs).toContainEqual({
      nodeId: 'component:wheel',
      kind: 'rotation',
      value: 1,
      spin: 'cw'
    });
  });

  it('produces no wheel output without the steam pipe', () => {
    const graph = buildTurbineGraph();
    graph.reset([{ componentId: 'gear', socketId: 's-drive' }]);
    graph.recomputeIfDirty();
    const outputs = graph.machineState('M-turb')?.outputs ?? [];
    expect(outputs.find((o) => o.nodeId === 'component:wheel')).toBeUndefined();
  });

  it('drive turbine (factor 0.5) fed by sources 1 and 3 joined by a manifold drives wheel at 2', () => {
    const boiler3: ComponentDefinition = {
      id: 'def/test-boiler-3',
      kind: 'fixed',
      tags: [],
      massClass: 'heavy',
      allowedAxes: [],
      halfExtents: { x: 0.45, y: 0.6, z: 0.45 },
      grabbable: false,
      ports: [{ id: 'pressure-out', carrier: 'pressure', direction: 'out', role: 'source', value: 3 }]
    };
    const registry = new ComponentRegistry([...COMPONENT_DEFINITIONS, boiler3], [
      { id: 'b1', defId: 'def/boiler', kind: 'fixed', spawnAnchorId: 'a', flags: {} },
      { id: 'b3', defId: 'def/test-boiler-3', kind: 'fixed', spawnAnchorId: 'a', flags: {} },
      { id: 'm', defId: 'def/manifold', kind: 'fixed', spawnAnchorId: 'a', flags: {} },
      { id: 't', defId: DRIVE_TURBINE_DEF.id, kind: 'fixed', spawnAnchorId: 'a', flags: {} },
      { id: 'w', defId: 'def/driven-shaft', kind: 'fixed', spawnAnchorId: 'a', flags: {} },
      { id: 'p1', defId: 'def/valve', kind: 'carryable', spawnAnchorId: 'a', flags: {} },
      { id: 'p2', defId: 'def/valve', kind: 'carryable', spawnAnchorId: 'a', flags: {} },
      { id: 'p3', defId: 'def/valve', kind: 'carryable', spawnAnchorId: 'a', flags: {} },
      { id: 'g', defId: 'def/gear', kind: 'carryable', spawnAnchorId: 'a', flags: {} }
    ]);
    const socketDefinitions = [
      { id: 'ds1', machineId: 'M-dt', ownerComponentId: 'm', socketKind: 'pipe-port' as const, accepts: ['pipe' as const], portDirection: 'in' as const, carrier: 'pressure' as const, snapYaw: 0 },
      { id: 'ds2', machineId: 'M-dt', ownerComponentId: 'm', socketKind: 'pipe-port' as const, accepts: ['pipe' as const], portDirection: 'in' as const, carrier: 'pressure' as const, snapYaw: 0 },
      { id: 'ds3', machineId: 'M-dt', ownerComponentId: 't', socketKind: 'pipe-port' as const, accepts: ['pipe' as const], portDirection: 'in' as const, carrier: 'pressure' as const, snapYaw: 0 },
      { id: 'ds4', machineId: 'M-dt', ownerComponentId: 'w', socketKind: 'gear-mount' as const, accepts: ['gear' as const], portDirection: 'in' as const, carrier: 'rotation' as const, snapYaw: 0 }
    ];
    const sockets = [
      { id: 's1', defId: 'ds1', pose: { center: { x: 0, y: 1, z: 0 }, yaw: 0 }, halfExtents: { x: 0.4, y: 0.4, z: 0.4 } },
      { id: 's2', defId: 'ds2', pose: { center: { x: 1, y: 1, z: 0 }, yaw: 0 }, halfExtents: { x: 0.4, y: 0.4, z: 0.4 } },
      { id: 's3', defId: 'ds3', pose: { center: { x: 2, y: 1, z: 0 }, yaw: 0 }, halfExtents: { x: 0.4, y: 0.4, z: 0.4 } },
      { id: 's4', defId: 'ds4', pose: { center: { x: 3, y: 1, z: 0 }, yaw: 0 }, halfExtents: { x: 0.4, y: 0.4, z: 0.4 } }
    ];
    const machines = [
      {
        id: 'M-dt',
        title: 'Drive turbine test',
        rootNodes: [
          { kind: 'component' as const, id: 'b1' },
          { kind: 'component' as const, id: 'b3' },
          { kind: 'component' as const, id: 'm' },
          { kind: 'component' as const, id: 't' },
          { kind: 'component' as const, id: 'w' }
        ],
        links: [
          { id: 'l1', viaSocketId: 's1', viaTags: ['pipe' as const], carrier: 'pressure' as const, from: { kind: 'component' as const, id: 'b1' }, to: { kind: 'component' as const, id: 'm' } },
          { id: 'l2', viaSocketId: 's2', viaTags: ['pipe' as const], carrier: 'pressure' as const, from: { kind: 'component' as const, id: 'b3' }, to: { kind: 'component' as const, id: 'm' } },
          { id: 'l3', viaSocketId: 's3', viaTags: ['pipe' as const], carrier: 'pressure' as const, from: { kind: 'component' as const, id: 'm' }, to: { kind: 'component' as const, id: 't' } },
          { id: 'l4', viaSocketId: 's4', viaTags: ['gear' as const], carrier: 'rotation' as const, from: { kind: 'component' as const, id: 't' }, to: { kind: 'component' as const, id: 'w' } }
        ],
        outputs: [{ node: { kind: 'component' as const, id: 'w' }, kind: 'rotation' as const }]
      }
    ];
    const graph = new MachineGraph();
    graph.configure({ registry, sockets, socketDefinitions, machines });
    graph.reset([
      { componentId: 'p1', socketId: 's1' },
      { componentId: 'p2', socketId: 's2' },
      { componentId: 'p3', socketId: 's3' },
      { componentId: 'g', socketId: 's4' }
    ]);
    graph.recomputeIfDirty();
    expect(graph.machineState('M-dt')?.outputs[0]).toMatchObject({
      nodeId: 'component:w',
      kind: 'rotation',
      value: 2,
      spin: 'cw'
    });
  });

  it('converts incoming rotation to pressure regardless of alphabetical carrier order', () => {
    const pumpDef: ComponentDefinition = {
      id: 'def/test-pump',
      kind: 'fixed',
      tags: [],
      massClass: 'heavy',
      allowedAxes: [],
      halfExtents: { x: 0.45, y: 0.6, z: 0.45 },
      grabbable: false,
      ports: [
        { id: 'rot-in', carrier: 'rotation', direction: 'in', role: 'sink' },
        { id: 'press-out', carrier: 'pressure', direction: 'out', role: 'through' }
      ],
      converter: { from: 'rotation', to: 'pressure', factor: 2, spin: 'cw' }
    };
    const crankDef: ComponentDefinition = {
      id: 'def/test-crank',
      kind: 'fixed',
      tags: [],
      massClass: 'heavy',
      allowedAxes: [],
      halfExtents: { x: 0.4, y: 0.4, z: 0.4 },
      grabbable: false,
      ports: [{ id: 'rot-out', carrier: 'rotation', direction: 'out', role: 'source', value: 1.5, spin: 'cw' }]
    };
    const gaugeDef: ComponentDefinition = {
      id: 'def/test-gauge',
      kind: 'fixed',
      tags: [],
      massClass: 'standard',
      allowedAxes: [],
      halfExtents: { x: 0.3, y: 0.3, z: 0.3 },
      grabbable: false,
      ports: [{ id: 'press-in', carrier: 'pressure', direction: 'in', role: 'sink' }]
    };

    const registry = new ComponentRegistry([...COMPONENT_DEFINITIONS, pumpDef, crankDef, gaugeDef], [
      { id: 'crank', defId: crankDef.id, kind: 'fixed', spawnAnchorId: 'a', flags: {} },
      { id: 'gear', defId: 'def/gear', kind: 'carryable', spawnAnchorId: 'a', flags: {} },
      { id: 'pump', defId: pumpDef.id, kind: 'fixed', spawnAnchorId: 'a', flags: {} },
      { id: 'pipe', defId: 'def/valve', kind: 'carryable', spawnAnchorId: 'a', flags: {} },
      { id: 'gauge', defId: gaugeDef.id, kind: 'fixed', spawnAnchorId: 'a', flags: {} }
    ]);
    const socketDefinitions = [
      { id: 'ds-rot', machineId: 'M-pump', ownerComponentId: 'pump', socketKind: 'gear-mount' as const, accepts: ['gear' as const], portDirection: 'in' as const, carrier: 'rotation' as const, snapYaw: 0 },
      { id: 'ds-press', machineId: 'M-pump', ownerComponentId: 'gauge', socketKind: 'pipe-port' as const, accepts: ['pipe' as const], portDirection: 'in' as const, carrier: 'pressure' as const, snapYaw: 0 }
    ];
    const sockets = [
      { id: 's-rot', defId: 'ds-rot', pose: { center: { x: 1, y: 1, z: 0 }, yaw: 0 }, halfExtents: { x: 0.4, y: 0.4, z: 0.4 } },
      { id: 's-press', defId: 'ds-press', pose: { center: { x: 3, y: 1, z: 0 }, yaw: 0 }, halfExtents: { x: 0.4, y: 0.4, z: 0.4 } }
    ];
    const machines = [
      {
        id: 'M-pump',
        title: 'Pump converter test',
        rootNodes: [
          { kind: 'component' as const, id: 'crank' },
          { kind: 'component' as const, id: 'pump' },
          { kind: 'component' as const, id: 'gauge' }
        ],
        links: [
          { id: 'l-rot', viaSocketId: 's-rot', viaTags: ['gear' as const], carrier: 'rotation' as const, from: { kind: 'component' as const, id: 'crank' }, to: { kind: 'component' as const, id: 'pump' } },
          { id: 'l-press', viaSocketId: 's-press', viaTags: ['pipe' as const], carrier: 'pressure' as const, from: { kind: 'component' as const, id: 'pump' }, to: { kind: 'component' as const, id: 'gauge' } }
        ],
        outputs: [
          { node: { kind: 'component' as const, id: 'pump' }, kind: 'rotation' as const },
          { node: { kind: 'component' as const, id: 'gauge' }, kind: 'pressure' as const }
        ]
      }
    ];
    const graph = new MachineGraph();
    graph.configure({ registry, sockets, socketDefinitions, machines });
    graph.reset([
      { componentId: 'gear', socketId: 's-rot' },
      { componentId: 'pipe', socketId: 's-press' }
    ]);
    graph.recomputeIfDirty();

    const outputs = graph.machineState('M-pump')?.outputs ?? [];
    expect(outputs).toContainEqual({
      nodeId: 'component:pump',
      kind: 'rotation',
      value: 1.5,
      spin: 'cw'
    });
    expect(outputs).toContainEqual({
      nodeId: 'component:gauge',
      kind: 'pressure',
      value: 3,
      spin: 'cw'
    });
  });
});
