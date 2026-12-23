/**
 * CONTENT — the W1 "Gear Train" puzzle (Act 3 Regulator Works).
 * Teaches gear speed ratios and direction together: the output wheel must turn
 * at speed 2, anticlockwise.
 */

import type { PuzzleDefinition } from '../../game-state/puzzle-system.ts';

export const W1_PUZZLE: PuzzleDefinition = {
  id: 'W1',
  title: 'Gear Train',
  milestoneId: 'milestone/w1-gear-train',
  activation: { kind: 'machineRunning', machineId: 'W1-train' },
  requirements: [
    {
      id: 'w1/first-coupled',
      kind: 'connected',
      from: { kind: 'component', id: 'w1-shaft' },
      to: { kind: 'component', id: 'w1-lay' },
      through: 'gear'
    },
    {
      id: 'w1/second-coupled',
      kind: 'connected',
      from: { kind: 'component', id: 'w1-lay' },
      to: { kind: 'component', id: 'w1-wheel' },
      through: 'gear'
    },
    {
      id: 'w1/speed',
      kind: 'output',
      machineId: 'W1-train',
      output: 'rotation',
      min: 2,
      equals: 2,
      direction: 'ccw'
    },
    {
      id: 'w1/no-jam',
      kind: 'safety',
      machineId: 'W1-train',
      condition: 'unjammed'
    }
  ],
  objectiveText: {
    'w1/first-coupled': 'Bridge the drive to the middle shaft with a gear.',
    'w1/second-coupled': 'Bridge the middle shaft to the wheel.',
    'w1/speed': 'The wheel must turn twice as fast as the drive, anticlockwise.',
    'w1/no-jam': 'Nothing may jam the train.'
  }
};
