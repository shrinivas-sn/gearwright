import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import { CheckpointSystem } from '../../src/game-state/checkpoint-system.ts';
import { InventorySystem } from '../../src/game-state/inventory-system.ts';
import { MachineGraph } from '../../src/game-state/machine-graph.ts';
import { ProgressionSystem } from '../../src/game-state/progression-system.ts';
import { RewardLedger } from '../../src/game-state/reward-ledger.ts';
import { SaveCodec } from '../../src/game-state/save-codec.ts';
import { BRANCH_DEFINITIONS } from '../../src/data/branches.ts';
import { HUB_STAGE_DEFINITIONS } from '../../src/data/hub-stages.ts';
import {
  MILESTONE_P1_FIRST_MESH,
  MILESTONE_P2_RIGHT_TURN,
  SCANNER_BLUEPRINT
} from '../../src/data/rewards.ts';

/**
 * PLAN-foundation Task 1.4: pinned save document from 0.1.x. Every later
 * release must continue to decode and restore it without losing progress.
 */

const KNOWN_IDS = [
  'gear-a',
  'plate-a',
  'shaft-a',
  'shaft-b',
  'p2-crank',
  'p2-output',
  'socket-mesh',
  'socket-shaft-a',
  'socket-shaft-b'
];

describe('save fixtures — 0.1.x backwards compatibility', () => {
  it('decodes and applies tests/fixtures/save-v2-0.1.json with P1 and P2 complete', () => {
    const raw = readFileSync(join(process.cwd(), 'tests/fixtures/save-v2-0.1.json'), 'utf8');
    const codec = new SaveCodec(
      [
        { id: 'P1', milestoneId: MILESTONE_P1_FIRST_MESH },
        { id: 'P2', milestoneId: MILESTONE_P2_RIGHT_TURN }
      ],
      KNOWN_IDS
    );

    const decoded = codec.decode(raw);
    expect(decoded.ok).toBe(true);
    if (!decoded.ok) return;

    const ledger = new RewardLedger();
    const inventory = new InventorySystem();
    const checkpoint = new CheckpointSystem([{ id: 'CP-00', anchorId: 'spawn/lab' }]);
    const graph = new MachineGraph();
    const progression = new ProgressionSystem(BRANCH_DEFINITIONS, HUB_STAGE_DEFINITIONS);
    const states = new Map<string, string>();

    codec.apply(decoded.save, {
      ledger,
      inventory,
      checkpoint,
      graph,
      progression: { restore: (snap) => progression.restoreClues(snap.clues) },
      puzzles: [
        { puzzleId: 'P1', restore: (s) => states.set('P1', s) },
        { puzzleId: 'P2', restore: (s) => states.set('P2', s) }
      ]
    });

    expect(decoded.save.progression.completedPuzzles).toEqual(['P1', 'P2']);
    expect(states.get('P1')).toBe('Complete');
    expect(states.get('P2')).toBe('Complete');
    expect(inventory.hasBlueprint(SCANNER_BLUEPRINT)).toBe(true);
  });
});
