import { describe, expect, it } from 'vitest';

import { F1_ENGAGE_ACTION, F1_PRIMING_ACTIONS } from '../../src/data/actions.ts';
import { F1_PUZZLE } from '../../src/data/puzzles/f1.ts';
import { MACHINE_DEFINITIONS } from '../../src/data/machines.ts';
import { SOCKET_DEFINITIONS } from '../../src/data/sockets.ts';
import { COMPONENT_DEFINITIONS } from '../../src/data/components.ts';
import { ActionHistory } from '../../src/game-state/action-history.ts';
import { ComponentRegistry } from '../../src/game-state/component-registry.ts';
import { MachineGraph } from '../../src/game-state/machine-graph.ts';
import { DEFAULT_STABLE_STEPS, evaluateRequirements } from '../../src/game-state/validator.ts';
import { SHIPPED_COMPONENTS, SHIPPED_SOCKETS } from '../../src/levels/shipped-content.ts';

function buildF1Graph() {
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

function evalF1(graph: MachineGraph, content: ReturnType<typeof buildF1Graph>['content'], history: ActionHistory) {
  return evaluateRequirements(F1_PUZZLE.requirements, {
    graph,
    content,
    actions: history.actions,
    previousStreak: 0,
    stableSteps: DEFAULT_STABLE_STEPS
  });
}

function fullAttachments(firstGear = 'gear-f1-small', secondGear = 'idler-f1') {
  return [
    { componentId: 'valve-f1-1', socketId: 'socket-f1-feed-1' },
    { componentId: 'valve-f1-2', socketId: 'socket-f1-feed-2' },
    { componentId: 'valve-f1-3', socketId: 'socket-f1-feed-3' },
    { componentId: 'valve-f1-4', socketId: 'socket-f1-steam' },
    { componentId: firstGear, socketId: 'socket-f1-first' },
    { componentId: secondGear, socketId: 'socket-f1-second' }
  ];
}

describe('F1 Regulator Drive', () => {
  it('completes with gates 1 & 3, small gear + idler, priming then engage', () => {
    const { graph, content } = buildF1Graph();
    graph.reset(fullAttachments('gear-f1-small', 'idler-f1'));
    graph.setOpenGates(['gate/f1-1', 'gate/f1-3']);
    graph.recomputeIfDirty();

    const history = new ActionHistory();
    for (const action of F1_PRIMING_ACTIONS) history.append(action);
    history.append(F1_ENGAGE_ACTION);

    const verdict = evalF1(graph, content, history);
    expect(verdict.satisfied).toBe(true);
    expect(verdict.reasonCodes).toEqual([]);
  });

  it('fails on pressure when gates 2 & 3 are open (total 5)', () => {
    const { graph, content } = buildF1Graph();
    graph.reset(fullAttachments('gear-f1-small', 'idler-f1'));
    graph.setOpenGates(['gate/f1-2', 'gate/f1-3']);
    graph.recomputeIfDirty();

    const history = new ActionHistory();
    for (const action of F1_PRIMING_ACTIONS) history.append(action);
    history.append(F1_ENGAGE_ACTION);

    const verdict = evalF1(graph, content, history);
    expect(verdict.satisfied).toBe(false);
    expect(verdict.reasonCodes).toContain('f1/pressure');
    expect(verdict.reasonCodes).toContain('f1/no-overpressure');
  });

  it('fails on direction with small gear + standard gear', () => {
    const { graph, content } = buildF1Graph();
    graph.reset(fullAttachments('gear-f1-small', 'gear-f1-std'));
    graph.setOpenGates(['gate/f1-1', 'gate/f1-3']);
    graph.recomputeIfDirty();

    const history = new ActionHistory();
    for (const action of F1_PRIMING_ACTIONS) history.append(action);
    history.append(F1_ENGAGE_ACTION);

    const verdict = evalF1(graph, content, history);
    expect(verdict.satisfied).toBe(false);
    expect(verdict.requirements.map((r) => r.reason)).toContain('output/wrong-direction');
  });

  it('fails on sequence when engage is thrown before priming', () => {
    const { graph, content } = buildF1Graph();
    graph.reset(fullAttachments('gear-f1-small', 'idler-f1'));
    graph.setOpenGates(['gate/f1-1', 'gate/f1-3']);
    graph.recomputeIfDirty();

    const history = new ActionHistory();
    history.append(F1_ENGAGE_ACTION);
    for (const action of F1_PRIMING_ACTIONS) history.append(action);

    const verdict = evalF1(graph, content, history);
    expect(verdict.satisfied).toBe(false);
    expect(verdict.reasonCodes).toContain('f1/start');
  });
});
