/**
 * CONTENT — the W2 "Stopcocks" puzzle (Act 3 Regulator Works).
 * Teaches pullable levers and exact pressure totals with an overpressure ceiling.
 */

import type { PuzzleDefinition } from '../../game-state/puzzle-system.ts';

export const W2_PUZZLE: PuzzleDefinition = {
  id: 'W2',
  title: 'Stopcocks',
  milestoneId: 'milestone/w2-stopcocks',
  activation: { kind: 'machineRunning', machineId: 'W2-stopcocks' },
  requirements: [
    {
      id: 'w2/output-line',
      kind: 'connected',
      from: { kind: 'component', id: 'w2-manifold' },
      to: { kind: 'component', id: 'w2-gauge' },
      through: 'pipe'
    },
    {
      id: 'w2/pressure',
      kind: 'output',
      machineId: 'W2-stopcocks',
      output: 'pressure',
      min: 4,
      equals: 4
    },
    {
      id: 'w2/no-overpressure',
      kind: 'safety',
      machineId: 'W2-stopcocks',
      condition: 'overpressure'
    },
    {
      id: 'w2/no-jam',
      kind: 'safety',
      machineId: 'W2-stopcocks',
      condition: 'unjammed'
    }
  ],
  objectiveText: {
    'w2/output-line': 'Pipe the manifold to the gauge.',
    'w2/pressure': 'The gauge must read exactly 4.',
    'w2/no-overpressure': 'Too much pressure is as wrong as too little.',
    'w2/no-jam': 'Nothing may jam the run.'
  }
};
