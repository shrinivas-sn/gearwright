import { describe, expect, it } from 'vitest';

import { KinematicPhysics } from '../../src/adapters/kinematic-physics.ts';
import { MachineGraph } from '../../src/game-state/machine-graph.ts';
import { evaluateRequirements } from '../../src/game-state/validator.ts';
import { W3_PUZZLE } from '../../src/data/puzzles/w3.ts';
import { MACHINE_DEFINITIONS } from '../../src/data/machines.ts';
import { SOCKET_DEFINITIONS } from '../../src/data/sockets.ts';
import { COMPONENT_DEFINITIONS } from '../../src/data/components.ts';
import { ComponentRegistry } from '../../src/game-state/component-registry.ts';
import { SHIPPED_COMPONENTS, SHIPPED_SOCKETS } from '../../src/levels/shipped-content.ts';
import { w3CageBoxes } from '../../src/levels/works.ts';

function buildW3Graph() {
  const registry = new ComponentRegistry(COMPONENT_DEFINITIONS, [...SHIPPED_COMPONENTS]);
  const content = {
    registry,
    sockets: [...SHIPPED_SOCKETS],
    socketDefinitions: [...SOCKET_DEFINITIONS],
    machines: [...MACHINE_DEFINITIONS]
  };
  const graph = new MachineGraph();
  graph.configure(content);
  return { graph, content };
}

describe('W3 Turbine and latched cage', () => {
  it('pipe and small gear satisfy all requirements', () => {
    const { graph, content } = buildW3Graph();
    graph.reset([
      { componentId: 'valve-w3', socketId: 'socket-w3-steam' },
      { componentId: 'gear-w3-small', socketId: 'socket-w3-drive' }
    ]);
    graph.recomputeIfDirty();
    const verdict = evaluateRequirements(W3_PUZZLE.requirements, { graph, content });
    expect(verdict.satisfied).toBe(true);
    expect(verdict.reasonCodes).toEqual([]);
  });

  it('pipe and standard gear fail with output/not-equal', () => {
    const { graph, content } = buildW3Graph();
    graph.reset([
      { componentId: 'valve-w3', socketId: 'socket-w3-steam' },
      { componentId: 'gear-w3-std', socketId: 'socket-w3-drive' }
    ]);
    graph.recomputeIfDirty();
    const verdict = evaluateRequirements(W3_PUZZLE.requirements, { graph, content });
    expect(verdict.satisfied).toBe(false);
    expect(verdict.requirements.map((r) => r.reason)).toContain('output/not-equal');
  });

  it('closed cage blocks a ray toward gear-w3-small; open cage does not', () => {
    const closedPhysics = new KinematicPhysics();
    closedPhysics.setStaticColliders(w3CageBoxes(false).colliders);
    expect(closedPhysics.castRay({ x: 16.5, y: 1, z: -3 }, { x: 0, y: 0, z: -1 }, 3)).not.toBeNull();

    const openPhysics = new KinematicPhysics();
    openPhysics.setStaticColliders(w3CageBoxes(true).colliders);
    expect(openPhysics.castRay({ x: 16.5, y: 1, z: -3 }, { x: 0, y: 0, z: -1 }, 3)).toBeNull();
  });

  it('builds layered cylindrical latch hardware on top of the closed cage', () => {
    const closed = w3CageBoxes(false);
    const cylinders = closed.meshes.filter((m) => m.kind === 'cylinder-y' || m.kind === 'cylinder-z');
    expect(cylinders.length).toBeGreaterThanOrEqual(5);
    expect(w3CageBoxes(true).meshes).toHaveLength(0);
  });
});
