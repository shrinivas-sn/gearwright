import { describe, expect, it } from 'vitest';

import { MachineGraph } from '../../src/game-state/machine-graph.ts';
import { evaluateRequirements } from '../../src/game-state/validator.ts';
import { W1_PUZZLE } from '../../src/data/puzzles/w1.ts';
import { MACHINE_DEFINITIONS } from '../../src/data/machines.ts';
import { SOCKET_DEFINITIONS } from '../../src/data/sockets.ts';
import { COMPONENT_DEFINITIONS } from '../../src/data/components.ts';
import { ComponentRegistry } from '../../src/game-state/component-registry.ts';
import { SHIPPED_COMPONENTS, SHIPPED_SOCKETS } from '../../src/levels/shipped-content.ts';

function buildShippedGraph() {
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

describe('W1 Gear Train', () => {
  it('small gear then idler satisfies all four requirements', () => {
    const { graph, content } = buildShippedGraph();
    graph.reset([
      { componentId: 'gear-w1-small', socketId: 'socket-w1-first' },
      { componentId: 'idler-w1', socketId: 'socket-w1-second' }
    ]);
    graph.recomputeIfDirty();
    const verdict = evaluateRequirements(W1_PUZZLE.requirements, { graph, content });
    expect(verdict.satisfied).toBe(true);
    expect(verdict.reasonCodes).toEqual([]);
  });

  it('idler then small gear also satisfies all four requirements', () => {
    const { graph, content } = buildShippedGraph();
    graph.reset([
      { componentId: 'idler-w1', socketId: 'socket-w1-first' },
      { componentId: 'gear-w1-small', socketId: 'socket-w1-second' }
    ]);
    graph.recomputeIfDirty();
    const verdict = evaluateRequirements(W1_PUZZLE.requirements, { graph, content });
    expect(verdict.satisfied).toBe(true);
  });

  it('small gear then standard gear fails with output/wrong-direction', () => {
    const { graph, content } = buildShippedGraph();
    graph.reset([
      { componentId: 'gear-w1-small', socketId: 'socket-w1-first' },
      { componentId: 'gear-w1-std', socketId: 'socket-w1-second' }
    ]);
    graph.recomputeIfDirty();
    const verdict = evaluateRequirements(W1_PUZZLE.requirements, { graph, content });
    expect(verdict.satisfied).toBe(false);
    expect(verdict.requirements.map((r) => r.reason)).toContain('output/wrong-direction');
  });

  it('idler then standard gear fails with output/not-equal', () => {
    const { graph, content } = buildShippedGraph();
    graph.reset([
      { componentId: 'idler-w1', socketId: 'socket-w1-first' },
      { componentId: 'gear-w1-std', socketId: 'socket-w1-second' }
    ]);
    graph.recomputeIfDirty();
    const verdict = evaluateRequirements(W1_PUZZLE.requirements, { graph, content });
    expect(verdict.satisfied).toBe(false);
    expect(verdict.requirements.map((r) => r.reason)).toContain('output/not-equal');
  });
});
