/**
 * CONTENT — the F1 "Regulator Drive" finale puzzle.
 * Combines levers, exact pressure, drive turbine, gear ratios, direction,
 * order-flexible priming, and ordered engage.
 */

import type { PuzzleDefinition } from '../../game-state/puzzle-system.ts';
import { F1_ENGAGE_ACTION, F1_PRIMING_ACTIONS } from '../actions.ts';

export const F1_PUZZLE: PuzzleDefinition = {
  id: 'F1',
  title: 'Regulator Drive',
  milestoneId: 'milestone/f1-regulator',
  activation: { kind: 'machineRunning', machineId: 'F1-drive' },
  requirements: [
    {
      id: 'f1/steam',
      kind: 'connected',
      from: { kind: 'component', id: 'f1-manifold' },
      to: { kind: 'component', id: 'f1-turbine' },
      through: 'pipe'
    },
    {
      id: 'f1/pressure',
      kind: 'output',
      machineId: 'F1-drive',
      output: 'pressure',
      min: 4,
      equals: 4
    },
    {
      id: 'f1/speed',
      kind: 'output',
      machineId: 'F1-drive',
      output: 'rotation',
      min: 4,
      equals: 4,
      direction: 'ccw'
    },
    {
      id: 'f1/primed',
      kind: 'state',
      machineId: 'F1-drive',
      state: 'primed'
    },
    {
      id: 'f1/start',
      kind: 'sequence',
      ordered: true,
      steps: [
        [{ id: 'f1/start-primed', kind: 'state', machineId: 'F1-drive', state: 'primed' }],
        [{ id: 'f1/start-running', kind: 'state', machineId: 'F1-drive', state: 'running' }]
      ],
      witnesses: [[...F1_PRIMING_ACTIONS], [F1_ENGAGE_ACTION]]
    },
    {
      id: 'f1/no-overpressure',
      kind: 'safety',
      machineId: 'F1-drive',
      condition: 'overpressure'
    },
    {
      id: 'f1/no-jam',
      kind: 'safety',
      machineId: 'F1-drive',
      condition: 'unjammed'
    }
  ],
  objectiveText: {
    'f1/steam': 'Bring steam from the manifold to the drive turbine.',
    'f1/pressure': 'The turbine line must carry exactly 4.',
    'f1/speed': 'The Regulator wheel must turn at 4, anticlockwise.',
    'f1/primed': 'Prime all three lines.',
    'f1/start': 'Throw the engage lever.',
    'f1/no-overpressure': 'No line may carry too much.',
    'f1/no-jam': 'Nothing may jam the drive.'
  }
};
