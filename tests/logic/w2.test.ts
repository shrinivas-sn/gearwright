import { describe, expect, it } from 'vitest';

import { MachineGraph } from '../../src/game-state/machine-graph.ts';
import { evaluateRequirements } from '../../src/game-state/validator.ts';
import { W2_PUZZLE } from '../../src/data/puzzles/w2.ts';
import { MACHINE_DEFINITIONS } from '../../src/data/machines.ts';
import { SOCKET_DEFINITIONS } from '../../src/data/sockets.ts';
import { COMPONENT_DEFINITIONS } from '../../src/data/components.ts';
import { ComponentRegistry } from '../../src/game-state/component-registry.ts';
import { SHIPPED_COMPONENTS, SHIPPED_SOCKETS } from '../../src/levels/shipped-content.ts';

function buildW2Graph() {
  const registry = new ComponentRegistry(COMPONENT_DEFINITIONS, [...SHIPPED_COMPONENTS]);
  const content = {
    registry,
    sockets: [...SHIPPED_SOCKETS],
    socketDefinitions: [...SOCKET_DEFINITIONS],
    machines: [...MACHINE_DEFINITIONS]
  };
  const graph = new MachineGraph();
  graph.configure(content);
  graph.reset([
    { componentId: 'valve-w2-1', socketId: 'socket-w2-feed-1' },
    { componentId: 'valve-w2-2', socketId: 'socket-w2-feed-2' },
    { componentId: 'valve-w2-3', socketId: 'socket-w2-feed-3' },
    { componentId: 'valve-w2-4', socketId: 'socket-w2-out' }
  ]);
  return { graph, content };
}

describe('W2 Stopcocks', () => {
  it('gates 1 and 3 open total 4 and satisfy all requirements', () => {
    const { graph, content } = buildW2Graph();
    graph.setOpenGates(['gate/w2-1', 'gate/w2-3']);
    graph.recomputeIfDirty();
    const verdict = evaluateRequirements(W2_PUZZLE.requirements, { graph, content });
    expect(verdict.satisfied).toBe(true);
    expect(verdict.reasonCodes).toEqual([]);
  });

  it('gates 2 and 3 open total 5 and fail output/not-equal and safety/overpressure', () => {
    const { graph, content } = buildW2Graph();
    graph.setOpenGates(['gate/w2-2', 'gate/w2-3']);
    graph.recomputeIfDirty();
    const verdict = evaluateRequirements(W2_PUZZLE.requirements, { graph, content });
    expect(verdict.satisfied).toBe(false);
    const reasons = verdict.requirements.map((r) => r.reason);
    expect(reasons).toContain('output/not-equal');
    expect(reasons).toContain('safety/overpressure');
  });

  it('no gate open gives output/unreached', () => {
    const { graph, content } = buildW2Graph();
    graph.setOpenGates([]);
    graph.recomputeIfDirty();
    const verdict = evaluateRequirements(W2_PUZZLE.requirements, { graph, content });
    expect(verdict.satisfied).toBe(false);
    expect(verdict.requirements.map((r) => r.reason)).toContain('output/unreached');
  });
});
