import { describe, expect, it } from 'vitest';

import { ActionHistory } from '../../src/game-state/action-history.ts';
import { CheckpointSystem } from '../../src/game-state/checkpoint-system.ts';
import { InventorySystem } from '../../src/game-state/inventory-system.ts';
import { MachineGraph } from '../../src/game-state/machine-graph.ts';
import { ProgressionSystem } from '../../src/game-state/progression-system.ts';
import { RewardLedger } from '../../src/game-state/reward-ledger.ts';
import { SaveSystem } from '../../src/gameplay/save-system.ts';
import type { SaveSlotId, StorageEntry, StoragePort, StorageQuota, StorageResult } from '../../src/ports/storage-port.ts';
import { BRANCH_DEFINITIONS } from '../../src/data/branches.ts';
import { HUB_STAGE_DEFINITIONS } from '../../src/data/hub-stages.ts';
import { P1_PUZZLE } from '../../src/data/puzzles/p1.ts';

class MemoryStorage implements StoragePort {
  private readonly slots = new Map<SaveSlotId, { current: StorageEntry | null; pending: StorageEntry | null }>();
  isAvailable(): boolean { return true; }
  read(slot: SaveSlotId): StorageEntry | null { return this.slots.get(slot)?.current ?? null; }
  writePending(slot: SaveSlotId, payload: string, savedAt: number): StorageResult {
    const entry = this.slots.get(slot) ?? { current: null, pending: null };
    entry.pending = { payload, savedAt };
    this.slots.set(slot, entry);
    return { ok: true };
  }
  verifyPending(slot: SaveSlotId, expectedPayload: string): boolean {
    return this.slots.get(slot)?.pending?.payload === expectedPayload;
  }
  promote(slot: SaveSlotId): StorageResult {
    const entry = this.slots.get(slot);
    if (!entry?.pending) return { ok: false, failure: { code: 'WriteFailed', detail: 'no pending' } };
    entry.current = entry.pending;
    entry.pending = null;
    return { ok: true };
  }
  clear(slot: SaveSlotId): StorageResult {
    this.slots.delete(slot);
    return { ok: true };
  }
  quota(): StorageQuota { return { remaining: null }; }
}

function makeHarness() {
  const storage = new MemoryStorage();
  const ledger = new RewardLedger();
  const inventory = new InventorySystem();
  const checkpoint = new CheckpointSystem();
  const graph = new MachineGraph();
  const progression = new ProgressionSystem(BRANCH_DEFINITIONS, HUB_STAGE_DEFINITIONS);
  const actions = new ActionHistory();
  let p1State = 'Complete';
  const save = new SaveSystem(storage, {
    ledger,
    inventory,
    checkpoint,
    graph,
    progression,
    puzzles: [
      {
        puzzleId: 'P1',
        state: () => p1State,
        restore: (s) => { p1State = s; },
        initialState: () => 'InProgress'
      }
    ],
    puzzleDefinitions: [{ id: P1_PUZZLE.id, milestoneId: P1_PUZZLE.milestoneId }],
    knownComponentIds: ['gear-a'],
    actions: { snapshot: () => actions.snapshot().actions, restore: (ids) => actions.restore({ actions: ids }) }
  });
  return {
    storage,
    save,
    getP1: () => p1State,
    setP1: (s: string) => { p1State = s; }
  };
}

const worldView = {
  playtimeSec: () => 123,
  componentRecordOf: () => null,
  machineOfSocket: () => null,
  defIdOf: () => 'gear'
};

describe('SaveSystem exportCode / importCode', () => {
  it('round-trips completed puzzles through GW1. base64 code', () => {
    const h = makeHarness();
    const code = h.save.exportCode(worldView, ['gear-a'], 1000);
    expect(code.startsWith('GW1.')).toBe(true);

    h.setP1('InProgress');
    const imported = h.save.importCode(code);
    expect(imported).toEqual({ ok: true });

    const loaded = h.save.load();
    expect(loaded.ok).toBe(true);
    expect(h.getP1()).toBe('Complete');
  });

  it('refuses wrong prefix, truncated code, and random base64 without altering stored slots', () => {
    const h = makeHarness();
    h.save.save('autosave', 500, worldView, ['gear-a']);
    const before = h.storage.read('autosave')?.payload;

    for (const bad of ['GW2.abc', 'GW1.trunc', `GW1.${btoa('not-json-at-all')}`, '']) {
      const res = h.save.importCode(bad);
      expect(res.ok).toBe(false);
      if (!res.ok) expect(res.reason).toBe('That code is not a Gearwright save.');
      expect(h.storage.read('autosave')?.payload).toBe(before);
      expect(h.storage.read('checkpoint')).toBeNull();
    }
  });
});
