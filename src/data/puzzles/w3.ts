/**
 * CONTENT — the W3 "Turbine" puzzle (Act 3 Regulator Works).
 * Teaches steam-to-rotation conversion and the game's one shot-released latch.
 */

import type { PuzzleDefinition } from '../../game-state/puzzle-system.ts';

export const W3_PUZZLE: PuzzleDefinition = {
  id: 'W3',
  title: 'Turbine',
  milestoneId: 'milestone/w3-turbine',
  activation: { kind: 'machineRunning', machineId: 'W3-turbine' },
  requirements: [
    {
      id: 'w3/steam',
      kind: 'connected',
      from: { kind: 'component', id: 'w3-boiler' },
      to: { kind: 'component', id: 'w3-turbine' },
      through: 'pipe'
    },
    {
      id: 'w3/drive',
      kind: 'connected',
      from: { kind: 'component', id: 'w3-turbine' },
      to: { kind: 'component', id: 'w3-wheel' },
      through: 'gear'
    },
    {
      id: 'w3/speed',
      kind: 'output',
      machineId: 'W3-turbine',
      output: 'rotation',
      min: 2,
      equals: 2
    },
    {
      id: 'w3/no-jam',
      kind: 'safety',
      machineId: 'W3-turbine',
      condition: 'unjammed'
    }
  ],
  objectiveText: {
    'w3/steam': 'Feed the turbine with steam.',
    'w3/drive': 'Couple the turbine to the wheel.',
    'w3/speed': 'The wheel needs double speed.',
    'w3/no-jam': 'Nothing may jam the drive.'
  }
};
