import { describe, expect, it } from 'vitest';

import { SwitchBoard } from '../../src/game-state/switch-board.ts';
import { SaveCodec } from '../../src/game-state/save-codec.ts';
import { MILESTONE_P1_FIRST_MESH } from '../../src/data/rewards.ts';

describe('SwitchBoard', () => {
  it('toggles switches on/off, sorts onIds, bumps version, and ignores junk restores', () => {
    const board = new SwitchBoard();
    expect(board.onIds).toEqual([]);
    expect(board.version).toBe(0);

    expect(board.toggle('gate/b')).toBe(true);
    expect(board.isOn('gate/b')).toBe(true);
    expect(board.toggle('gate/a')).toBe(true);
    expect(board.onIds).toEqual(['gate/a', 'gate/b']);
    expect(board.version).toBe(2);

    expect(board.toggle('gate/b')).toBe(false);
    expect(board.isOn('gate/b')).toBe(false);
    expect(board.onIds).toEqual(['gate/a']);
    expect(board.version).toBe(3);

    board.restore('junk');
    expect(board.onIds).toEqual([]);

    board.restore(['gate/z', 42, 'gate/m', null]);
    expect(board.onIds).toEqual(['gate/m', 'gate/z']);

    board.resetAll();
    expect(board.onIds).toEqual([]);
  });

  it('omits switches from save when empty and round-trips when populated', () => {
    const codec = new SaveCodec([{ id: 'P1', milestoneId: MILESTONE_P1_FIRST_MESH }], ['gear-a']);
    const empty = codec.capture({
      savedAt: 1000,
      playtimeSec: 10,
      slot: 'autosave',
      ledger: { grantedIds: [] },
      inventory: { partIds: [], materialCounts: { scrap: 0, brass: 0, sealant: 0, alloy: 0 }, blueprintIds: [] },
      checkpoint: { id: 'CP-00', anchorId: 'spawn/lab' },
      puzzles: [{ puzzleId: 'P1', state: 'InProgress' }],
      machineEdges: [],
      components: []
    });
    expect(empty.switches).toBeUndefined();

    const populated = codec.capture({
      savedAt: 1000,
      playtimeSec: 10,
      slot: 'autosave',
      ledger: { grantedIds: [] },
      inventory: { partIds: [], materialCounts: { scrap: 0, brass: 0, sealant: 0, alloy: 0 }, blueprintIds: [] },
      checkpoint: { id: 'CP-00', anchorId: 'spawn/lab' },
      puzzles: [{ puzzleId: 'P1', state: 'InProgress' }],
      machineEdges: [],
      components: [],
      switches: ['gate/w2-1']
    });
    expect(populated.switches).toEqual({ on: ['gate/w2-1'] });
    const decoded = codec.decode(codec.encode(populated));
    expect(decoded.ok).toBe(true);
    if (!decoded.ok) return;
    expect(decoded.save.switches).toEqual({ on: ['gate/w2-1'] });
  });
});
