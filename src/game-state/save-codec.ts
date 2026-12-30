/**
 * L1 â€” the save codec (ARCH Â§31, Â§40 `game-state/save-codec.ts`).
 *
 * The ONLY serialisation path in the game (R5: "persistence only through
 * DTOs"). It reads canonical DTOs from the L1 owners and writes a validated,
 * versioned JSON document; nothing here ever touches a live object graph, a
 * `THREE.Object3D`, a physics body or the DOM.
 *
 * The load path is a *typed pipeline*, never silent (Â§31.5):
 * decode â†’ schema validation â†’ version check â†’ integrity checks â†’ `apply()`
 * rebuilding the L1 owners with every repair reported. Every failure has a
 * reason code (EC-SAVE-05/06/07/09/10/11); the two P0 reconcile rules live
 * here because they are *cross-owner* decisions: the ledger is authoritative
 * for grants (EC-SAVE-09) and a completion milestone proves a lost grant
 * (EC-SAVE-10).
 */

import type { Pose } from './component-model.ts';
import { createDefaultLoadout, WEAPON_SLOTS, type BackpackTier, type LoadoutState, type WeaponSlot } from './loadout.ts';

/** The current schema version. Bump + add a migration step when it changes. */
export const SAVE_SCHEMA_VERSION = 3;

export type SavedStance = 'stand' | 'crouch' | 'prone';

export interface SavedPlayerState {
  readonly pose: SavedPose;
  readonly stance: SavedStance;
}

export type SavedRoomMap = Readonly<Record<string, { readonly completed: boolean }>>;

/**
 * Upper bound on the persisted action log. The owner already bounds it
 * (`DEFAULT_ACTION_LIMIT`); this is the *decode* guard, so a hostile or corrupted blob
 * cannot ask the game to rebuild an unbounded log (§38 "fail soft", never allocate
 * what a file demands).
 */
export const MAX_SAVED_ACTIONS = 512;

/** Game version stamped into every save (meta only; never load-bearing). */
export const SAVE_GAME_VERSION = '3.0.0';

/** Matches `MachineGraph.attachments` â€” the canonical edge DTO (Â§31.1). */
export interface Attachment { readonly componentId: string; readonly socketId: string }

/** Quantised canonical pose, JSON-safe by construction (Â§31.1 `canonicalPose`). */
export interface SavedPose {
  readonly center: { readonly x: number; readonly y: number; readonly z: number };
  readonly yaw: number;
}

/** The canonical document (v2: ADR-018 action history on top of ARCH section 31.1). */
export interface SaveFile {
  readonly version: number;
  readonly meta: {
    readonly savedAt: number;
    readonly gameVersion: string;
    readonly playtimeSec: number;
    readonly slot: 'autosave' | 'checkpoint';
  };
  readonly progression: { readonly completedPuzzles: ReadonlyArray<string>; readonly storyClues: ReadonlyArray<string> };
  readonly puzzles: Readonly<Record<string, { readonly state: string }>>;
  readonly machines: Readonly<Record<string, { readonly edges: ReadonlyArray<Attachment> }>>;
  readonly components: Readonly<Record<string, {
    readonly defId: string;
    readonly canonicalPose: SavedPose;
    readonly lastValidPose: SavedPose;
    readonly inInventory: boolean;
  }>>;
  readonly inventory: {
    readonly parts: ReadonlyArray<string>;
    readonly materials: Readonly<Record<string, number>>;
    readonly blueprints: ReadonlyArray<string>;
  };
  readonly rewards: { readonly granted: ReadonlyArray<string> };
  readonly checkpoint: { readonly id: string; readonly anchorId: string };
  /**
   * §12.2 action history (ADR-018, v2): the ordered ids of the player's staged actions
   * (`bm1/prime-*`, `bm1/engage`). It is canonical because staged validation reads it —
   * without it a reload would re-open a priming stage the player already finished —
   * and it is the *only* v2 field, which is why the migration from v1 is a pure
   * widening (a v1 save simply has no staged progress yet).
   */
  readonly actions: { readonly ids: ReadonlyArray<string> };
  /**
   * §12.2/§29.2 `HintState` (M10): one `hintLevel` per puzzle, canonical and restored
   * independently of puzzle state (§29.2: "stored per puzzle in a separate HintState").
   * Optional in the document so v2 files written before M10 decode cleanly — an absent
   * row is L0, which is exactly what those sessions' ladders held.
   */
  readonly hints?: { readonly levels: Readonly<Record<string, number>> } | undefined;
  /**
   * §28.3 rule 3 `UpgradeSystem` levels (M12): how far each forged upgrade has come. A
   * numeric modifier is canonical state only if the *level* is what is stored — the
   * effective value is derived by the pipeline at read time, never persisted. Optional
   * for the same reason as `hints`: a file written before the materials had a consumer
   * simply has nothing forged.
   */
  readonly upgrades?: { readonly levels: Readonly<Record<string, number>> } | undefined;
  /** Act 3 / Finale lever gate states. Omitted when no lever is on. */
  readonly switches?: { readonly on: ReadonlyArray<string> } | undefined;
  /** v3: PUBG-style backpack tier, weapon slots, reserve ammo & carried items. */
  readonly loadout: LoadoutState;
  /** v3: IGI-style room objective completion states. */
  readonly rooms: SavedRoomMap;
  /** v3: optional exact player pose + stance for mid-room resume. */
  readonly player?: SavedPlayerState | undefined;
}

/** What the codec reads when building a document â€” the L1 owners, nothing else. */
export interface SaveCaptureInput {
  readonly savedAt: number;
  readonly playtimeSec: number;
  readonly slot: 'autosave' | 'checkpoint';
  readonly ledger: { readonly grantedIds: ReadonlyArray<string> };
  readonly inventory: {
    readonly partIds: ReadonlyArray<string>;
    readonly materialCounts: Readonly<Record<string, number>>;
    readonly blueprintIds: ReadonlyArray<string>;
  };
  readonly checkpoint: { readonly id: string; readonly anchorId: string };
  readonly puzzles: ReadonlyArray<{ readonly puzzleId: string; readonly state: string }>;
  /** `MachineGraph.attachments`, grouped by the machine that owns the socket. */
  readonly machineEdges: ReadonlyArray<{ readonly machineId: string; readonly edges: ReadonlyArray<Attachment> }>;
  /** Component records: the pose owner is the caller (Â§31.4, EC-SAVE-02). */
  readonly components: ReadonlyArray<{
    readonly componentId: string;
    readonly defId: string;
    readonly canonicalPose: SavedPose;
    readonly lastValidPose: SavedPose;
    readonly inInventory: boolean;
  }>;
  readonly storyClues?: ReadonlyArray<string> | undefined;
  /** §12.2 action history (ADR-018). Absent = no staged progress yet. */
  readonly actions?: ReadonlyArray<string> | undefined;
  /** §12.2/§29.2 `HintState` (M10): per-puzzle ladder levels. Absent = every ladder L0. */
  readonly hintLevels?: Readonly<Record<string, number>> | undefined;
  /** §28.3 rule 3 upgrade levels. Absent = nothing forged yet. */
  readonly upgradeLevels?: Readonly<Record<string, number>> | undefined;
  /** Act 3 / Finale lever gate ids that are currently on. Absent = none on. */
  readonly switches?: ReadonlyArray<string> | undefined;
  /** v3: optional loadout snapshot (defaults to empty Lv0 pouch + sidearm). */
  readonly loadout?: LoadoutState | undefined;
  /** v3: optional room completion map (defaults to `{}`). */
  readonly rooms?: SavedRoomMap | undefined;
  /** v3: optional player pose + stance. */
  readonly player?: SavedPlayerState | undefined;
}

export type SaveFailureReason =
  | 'empty'
  | 'malformed'
  | 'schema'
  | 'checksum'
  | 'version-unsupported'
  | 'duplicate-id';

export type DecodeResult =
  | { readonly ok: true; readonly save: SaveFile }
  | { readonly ok: false; readonly reason: SaveFailureReason; readonly detail: string };

/** One load-time repair or warning, destined for the load log (Â§31.5/Â§31.6). */
export interface SaveLoadNote {
  readonly code:
    | 'ledger-reconciled-puzzle'        // EC-SAVE-09 (R-10 repair): reward recorded, puzzle state missing
    | 'ledger-confirmed-from-milestone' // EC-SAVE-10: puzzle Complete, reward missing
    | 'component-ref-missing'           // EC-SAVE-06: save references a removed id
    | 'duplicate-machine-edges-dropped';
  readonly detail: string;
}

/** What `apply()` writes back â€” every L1 canonical owner, behind tiny seams. */
export interface SaveTargets {
  readonly ledger: { restore(snapshot: { granted: ReadonlyArray<string> }): void; confirm(grantId: string): boolean };
  readonly inventory: {
    restore(snapshot: {
      parts: ReadonlyArray<string>;
      materials: Readonly<Record<string, number>>;
      blueprints: ReadonlyArray<string>;
    }): void;
  };
  readonly checkpoint: { restore(snapshot: { id: string; anchorId: string }): void };
  readonly graph: { reset(attachments: ReadonlyArray<Attachment>): void };
  readonly puzzles: ReadonlyArray<{ puzzleId: string; restore(state: string): void }>;
  /**
   * §12.2 progression: its only canonical *field* is the clue seen-id set. Branch
   * state and hub stage are derived from the restored puzzle states, so they need no
   * field of their own — and therefore no schema change (the `progression` object has
   * carried `storyClues` since v1).
   */
  readonly progression?: { restore(snapshot: { clues: ReadonlyArray<string> }): void } | undefined;
  /**
   * §12.2 action history (ADR-018). Restored *after* the graph and *before* the
   * puzzles, so the first stepped frame already validates staged requirements against
   * the restored log — a save taken mid-stage must not lose its priming.
   */
  readonly actions?: { restore(snapshot: { ids: ReadonlyArray<string> }): void } | undefined;
  /**
   * §12.2/§29.2 `HintState` (M10): the ladder's per-puzzle levels. Optional for the
   * same reason as `progression`/`actions` — a headless load (tests, tools) can skip it.
   */
  readonly hints?: { restore(levels: Readonly<Record<string, number>>): void } | undefined;
  /**
   * §28.3 rule 3: the upgrade pipeline's levels. Restored *before* the composition reads
   * any `valueOf` — the effects are derived, so nothing else has to be written back.
   */
  readonly upgrades?: { restore(levels: Readonly<Record<string, number>>): void } | undefined;
  readonly switches?: { restore(ids: ReadonlyArray<string>): void } | undefined;
  readonly loadout?: { restore(state: LoadoutState): void } | undefined;
  readonly rooms?: { restore(rooms: SavedRoomMap): void } | undefined;
  readonly player?: { restore(state: SavedPlayerState): void } | undefined;
}


/** ---------- capture ---------- */

export class SaveCodec {
  private readonly log: SaveLoadNote[] = [];

  constructor(
    /** Puzzle definitions, for the reconcile milestones (Â§31.5). */
    private readonly puzzleDefinitions: ReadonlyArray<{ readonly id: string; readonly milestoneId: string }>,
    /** All valid component ids for the level â€” the EC-SAVE-06 reference set. */
    private readonly knownComponentIds: ReadonlyArray<string> = []
  ) {}

  /** Repairs and warnings from the most recent load, in order. */
  get loadLog(): ReadonlyArray<SaveLoadNote> {
    return this.log;
  }

  capture(input: SaveCaptureInput): SaveFile {
    return {
      version: SAVE_SCHEMA_VERSION,
      meta: {
        savedAt: input.savedAt,
        gameVersion: SAVE_GAME_VERSION,
        playtimeSec: input.playtimeSec,
        slot: input.slot
      },
      progression: {
        completedPuzzles: [...input.puzzles].filter((p) => p.state === 'Complete').map((p) => p.puzzleId).sort(),
        storyClues: [...(input.storyClues ?? [])].sort()
      },
      puzzles: Object.fromEntries(input.puzzles.map((p) => [p.puzzleId, { state: p.state }])),
      machines: Object.fromEntries(
        [...input.machineEdges]
          .sort((a, b) => (a.machineId < b.machineId ? -1 : a.machineId > b.machineId ? 1 : 0))
          .map((m) => [m.machineId, { edges: [...m.edges].map((e) => ({ ...e })) }])
      ),
      components: Object.fromEntries(
        [...input.components]
          .sort((a, b) => (a.componentId < b.componentId ? -1 : a.componentId > b.componentId ? 1 : 0))
          .map((c) => [
            c.componentId,
            {
              defId: c.defId,
              canonicalPose: clonePose(c.canonicalPose),
              lastValidPose: clonePose(c.lastValidPose),
              inInventory: c.inInventory
            }
          ])
      ),
      inventory: {
        parts: [...input.inventory.partIds].sort(),
        materials: { ...input.inventory.materialCounts },
        blueprints: [...input.inventory.blueprintIds].sort()
      },
      rewards: { granted: [...input.ledger.grantedIds].sort() },
      checkpoint: { ...input.checkpoint },
      actions: { ids: [...(input.actions ?? [])] },
      // §29.2 HintState: levels only (the request counter restarts on load — see
      // `HintSystem.restore`). Rows with nothing to say are omitted, not zero-filled.
      ...(input.hintLevels !== undefined && Object.keys(input.hintLevels).length > 0
        ? { hints: { levels: { ...input.hintLevels } } }
        : {}),
      // §28.3 rule 3: same shape, same "nothing to say is omitted" rule.
      ...(input.upgradeLevels !== undefined && Object.keys(input.upgradeLevels).length > 0
        ? { upgrades: { levels: { ...input.upgradeLevels } } }
        : {}),
      ...(input.switches !== undefined && input.switches.length > 0
        ? { switches: { on: [...input.switches].sort() } }
        : {}),
      loadout: cloneLoadout(input.loadout ?? createDefaultLoadout()),
      rooms: cloneRooms(input.rooms ?? {}),
      ...(input.player !== undefined
        ? { player: { pose: clonePose(input.player.pose), stance: input.player.stance } }
        : {})
    };
  }

  /** Canonical JSON with FNV-1a integrity checksum. Throws only on non-finite numbers. */
  encode(save: SaveFile): string {
    const payload =
      'checksum' in save
        ? (({ checksum: _checksum, ...withoutChecksum }) => withoutChecksum)(
            save as SaveFile & { checksum?: unknown }
          )
        : save;
    const body = JSON.stringify(payload, rejectNonFinite);
    const checksum = fnv1aHex(body);
    if (body === '{}') return `{"checksum":"${checksum}"}`;
    return `${body.slice(0, -1)},"checksum":"${checksum}"}`;
  }


  /**
   * Parse + validate. Returns a typed failure instead of throwing: malformed
   * JSON, wrong shapes, non-finite poses and duplicate ids are *data problems*
   * with recovery paths (Â§31.5), not crashes.
   */
  decode(json: string): DecodeResult {
    if (json.trim().length === 0) return fail('empty', 'save payload is empty');
    let parsed: unknown;
    try {
      parsed = JSON.parse(json);
    } catch {
      return fail('malformed', 'payload is not valid JSON');
    }
    if (!isRecord(parsed)) return fail('schema', 'save root is not an object');

    // Extract optional checksum before schema/migration checks; verify it AFTER schema
    // validation so structurally corrupt payloads report `schema`, while valid-schema
    // tampering (e.g. edited ammo/flags) reports `checksum`.
    const hasChecksum = 'checksum' in parsed && parsed['checksum'] !== undefined;
    const expectedChecksum = hasChecksum ? parsed['checksum'] : undefined;
    if (hasChecksum) delete parsed['checksum'];

    const version = parsed['version'];
    if (typeof version !== 'number' || !Number.isInteger(version)) {
      return fail('schema', 'missing or non-integer version');
    }
    if (version > SAVE_SCHEMA_VERSION) {
      return fail('version-unsupported', `save version ${version} is newer than ${SAVE_SCHEMA_VERSION}`);
    }
    const migrated = SaveCodec.migrate(parsed);
    if (!migrated.ok) return migrated;

    const save = migrated.save;
    if (
      !isRecord(save.meta) ||
      typeof save.meta['savedAt'] !== 'number' ||
      !Number.isFinite(save.meta['savedAt'])
    ) {
      return fail('schema', 'meta.savedAt must be a finite number');
    }
    if (typeof save.meta['playtimeSec'] !== 'number' || !Number.isFinite(save.meta['playtimeSec'])) {
      return fail('schema', 'meta.playtimeSec must be a finite number');
    }
    if (save.meta['slot'] !== 'autosave' && save.meta['slot'] !== 'checkpoint') {
      return fail('schema', 'meta.slot must be "autosave" or "checkpoint"');
    }
    if (!isRecord(save.puzzles) || !isRecord(save.machines) || !isRecord(save.components)) {
      return fail('schema', 'puzzles/machines/components must be objects');
    }
    if (!isRecord(save.inventory) || !isRecord(save.checkpoint)) {
      return fail('schema', 'inventory/checkpoint must be objects');
    }
    if (!isRecord(save.rewards) || !Array.isArray(save.rewards['granted'])) {
      return fail('schema', 'rewards.granted must be an array');
    }
    if (!Array.isArray(save.inventory['parts']) || !Array.isArray(save.inventory['blueprints'])) {
      return fail('schema', 'inventory.parts/blueprints must be arrays');
    }
    if (!isRecord(save.inventory['materials'])) {
      return fail('schema', 'inventory.materials must be an object');
    }
    if (typeof save.checkpoint['id'] !== 'string' || typeof save.checkpoint['anchorId'] !== 'string') {
      return fail('schema', 'checkpoint id/anchorId must be strings');
    }
    if (!isRecord(save.progression)) {
      return fail('schema', 'progression must be an object');
    }
    if (
      !Array.isArray(save.progression['completedPuzzles']) ||
      !Array.isArray(save.progression['storyClues'])
    ) {
      return fail('schema', 'progression.completedPuzzles/storyClues must be arrays');
    }
    for (const clue of save.progression['storyClues']) {
      if (typeof clue !== 'string') return fail('schema', 'progression entries must be strings');
    }
    for (const clue of save.progression['completedPuzzles']) {
      if (typeof clue !== 'string') return fail('schema', 'progression entries must be strings');
    }
    // v2 (ADR-018): the action history is canonical, so it is validated like every
    // other owner's block — including a bound, because the log's length must never be
    // dictated by the file (§38).
    if (!isRecord(save.actions) || !Array.isArray(save.actions['ids'])) {
      return fail('schema', 'actions.ids must be an array');
    }
    if (save.actions['ids'].length > MAX_SAVED_ACTIONS) {
      return fail('schema', `actions.ids exceeds the ${MAX_SAVED_ACTIONS}-entry bound`);
    }
    for (const action of save.actions['ids']) {
      if (typeof action !== 'string') return fail('schema', 'actions.ids entries must be strings');
    }
    // v2 (M10): HintState is validated like every owner's block — present or absent
    // (older v2 files), never malformed. Levels are floored onto the ladder by
    // `HintSystem.restore`, so the file must promise only "number-valued rows".
    if (save['hints'] !== undefined) {
      if (!isRecord(save['hints']) || !isRecord(save['hints']['levels'])) {
        return fail('schema', 'hints.levels must be an object');
      }
      for (const [puzzleId, level] of Object.entries(save['hints']['levels'])) {
        if (typeof level !== 'number' || !Number.isFinite(level)) {
          return fail('schema', `hints.levels[${puzzleId}] must be a finite number`);
        }
      }
    }
    // §28.3 rule 3: the upgrade block is validated like the ladder's — present or absent,
    // never malformed. Ids unknown to this build are tolerated by `UpgradeSystem.restore`
    // (a save from a build that shipped one more upgrade must still load).
    if (save['upgrades'] !== undefined) {
      if (!isRecord(save['upgrades']) || !isRecord(save['upgrades']['levels'])) {
        return fail('schema', 'upgrades.levels must be an object');
      }
      for (const [upgradeId, level] of Object.entries(save['upgrades']['levels'])) {
        if (typeof level !== 'number' || !Number.isSafeInteger(level) || level < 1) {
          return fail('schema', `upgrades.levels[${upgradeId}] must be a positive safe integer`);
        }
      }
    }
    if (save['switches'] !== undefined) {
      if (!isRecord(save['switches']) || !Array.isArray(save['switches']['on'])) {
        return fail('schema', 'switches.on must be an array');
      }
      if (save['switches']['on'].length > 64) {
        return fail('schema', 'switches.on exceeds maximum size');
      }
      for (const entry of save['switches']['on']) {
        if (typeof entry !== 'string') {
          return fail('schema', 'switches.on entries must be strings');
        }
      }
    }
    for (const [puzzleId, entry] of Object.entries(save.puzzles)) {
      if (!isRecord(entry) || typeof entry['state'] !== 'string') {
        return fail('schema', `puzzles[${puzzleId}].state must be a string`);
      }
    }
    for (const machineId of Object.keys(save.machines)) {
      const entry = save.machines[machineId];
      if (!isRecord(entry) || !Array.isArray(entry['edges'])) {
        return fail('schema', `machines[${machineId}].edges must be an array`);
      }
      for (const edge of entry['edges']) {
        if (
          !isRecord(edge) ||
          typeof edge['componentId'] !== 'string' ||
          typeof edge['socketId'] !== 'string'
        ) {
          return fail('schema', `machines[${machineId}].edges entries must be {componentId, socketId} strings`);
        }
      }
    }
    for (const [componentId, entry] of Object.entries(save.components)) {
      if (
        !isRecord(entry) ||
        typeof entry['defId'] !== 'string' ||
        !isRecord(entry['canonicalPose']) ||
        !isRecord(entry['lastValidPose']) ||
        typeof entry['inInventory'] !== 'boolean'
      ) {
        return fail('schema', `components[${componentId}] is malformed`);
      }
      if (!isFinitePose(entry['canonicalPose']) || !isFinitePose(entry['lastValidPose'])) {
        return fail('schema', `components[${componentId}] poses must be finite (no NaN/Infinity)`);
      }
    }
    for (const value of Object.values(save.inventory['materials'])) {
      if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
        return fail('schema', 'material counts must be non-negative safe integers');
      }
    }
    const seenIds = new Set<string>();
    for (const grant of save.rewards['granted']) {
      if (typeof grant !== 'string') return fail('schema', 'rewards.granted entries must be strings');
      if (seenIds.has(grant)) return fail('duplicate-id', `duplicate id "${grant}" in reward/inventory sets`);
      seenIds.add(grant);
    }
    for (const id of save.inventory['parts']) {
      if (typeof id !== 'string') return fail('schema', 'id sets must contain only strings');
      if (seenIds.has(id)) return fail('duplicate-id', `duplicate id "${id}" in reward/inventory sets`);
      seenIds.add(id);
    }
    for (const id of save.inventory['blueprints']) {
      if (typeof id !== 'string') return fail('schema', 'id sets must contain only strings');
      if (seenIds.has(id)) return fail('duplicate-id', `duplicate id "${id}" in reward/inventory sets`);
      seenIds.add(id);
    }

    if (!isValidLoadout(save.loadout)) {
      return fail('schema', 'loadout block is malformed');
    }
    if (!isValidRooms(save.rooms)) {
      return fail('schema', 'rooms block is malformed');
    }
    if (save.player !== undefined && !isValidPlayerState(save.player)) {
      return fail('schema', 'player pose/stance block is malformed');
    }

    if (hasChecksum) {
      if (typeof expectedChecksum !== 'string') {
        return fail('checksum', 'checksum must be a string');
      }
      const actual = fnv1aHex(JSON.stringify(parsed));
      if (actual !== expectedChecksum) {
        return fail('checksum', `checksum mismatch (expected ${expectedChecksum}, got ${actual})`);
      }
    }

    return { ok: true, save };
  }


  /**
   * Rebuild the L1 owners from a validated document, applying Â§31.5's
   * integrity rules and Â§31.6's reconcile policy. Every repair is reported
   * through `loadLog` â€” never silent.
   */
  apply(save: SaveFile, targets: SaveTargets): ReadonlyArray<SaveLoadNote> {
    this.log.length = 0;

    // --- EC-SAVE-06: drop edges that reference unknown ids or duplicate bindings ---
    const known = new Set(this.knownComponentIds);
    const machineEdges = new Map<string, Attachment[]>();
    const seenComponents = new Set<string>();
    const seenSockets = new Set<string>();
    let droppedDuplicateEdges = 0;
    for (const machineId of [...Object.keys(save.machines)].sort()) {
      const entry = save.machines[machineId];
      if (!entry) continue;
      const edges: Attachment[] = [];
      for (const edge of entry.edges) {
        if (!known.has(edge.componentId) || !known.has(edge.socketId)) {
          this.log.push({
            code: 'component-ref-missing',
            detail: `${machineId}: edge ${edge.componentId}â†’${edge.socketId} references an unknown id; dropped`
          });
          continue;
        }
        if (seenComponents.has(edge.componentId) || seenSockets.has(edge.socketId)) {
          droppedDuplicateEdges += 1;
          continue;
        }
        seenComponents.add(edge.componentId);
        seenSockets.add(edge.socketId);
        edges.push({ ...edge });
      }
      machineEdges.set(machineId, edges);
    }
    if (droppedDuplicateEdges > 0) {
      this.log.push({
        code: 'duplicate-machine-edges-dropped',
        detail: `${droppedDuplicateEdges} duplicate attachment edge(s) dropped`
      });
    }

    // --- reconcile (P0, Â§31.6): ledger â†” puzzle-state --------------------------
    // One grant id per (puzzle, completion milestone) â€” the same derivation the
    // reward system uses (TEST Â§10: "grantId derived from (puzzleId, milestone)").
    // Reconciliation runs BEFORE `ledger.restore` wipes the set: `confirm`
    // writes into the ledger's own set, and the restore below is seeded from
    // the save's (reconciled) row list â€” see `restoredRows` below.
    const completionGrantIds = new Map<string, string>();
    const puzzleIdByGrantId = new Map<string, string>();
    for (const puzzle of this.puzzleDefinitions) {
      const grantId = `${puzzle.id}:${puzzle.milestoneId}`;
      completionGrantIds.set(puzzle.id, grantId);
      puzzleIdByGrantId.set(grantId, puzzle.id);
    }

    const puzzleStates: Record<string, string> = {};
    for (const [puzzleId, entry] of Object.entries(save.puzzles)) puzzleStates[puzzleId] = entry.state;

    // EC-SAVE-09 / R-10 (repair half): reward recorded, puzzle state missing â†’
    // the LEDGER is authoritative for grants; the puzzle state is repaired to
    // `Complete`. A grant recorded under a puzzle's completion milestone proves
    // that puzzle completed, even when its state block was lost or corrupted.
    const granted = new Set(save.rewards.granted);
    const restoredRows = [...save.rewards.granted];
    for (const grant of save.rewards.granted) {
      const puzzleId = puzzleIdByGrantId.get(grant);
      if (puzzleId === undefined) continue;
      if (puzzleStates[puzzleId] !== 'Complete') {
        this.log.push({
          code: 'ledger-reconciled-puzzle',
          detail: `${puzzleId}: reward "${grant}" recorded; puzzle state repaired to Complete (ledger authoritative)`
        });
        puzzleStates[puzzleId] = 'Complete';
      }
    }

    // EC-SAVE-10: puzzle state recorded, reward missing â†’ reconcile the grant
    // from the completion milestone; granted once, never applied twice.
    for (const [puzzleId, state] of Object.entries(puzzleStates)) {
      if (state !== 'Complete') continue;
      const grantId = completionGrantIds.get(puzzleId);
      if (grantId === undefined || granted.has(grantId)) continue;
      targets.ledger.confirm(grantId);
      restoredRows.push(grantId);
      this.log.push({
        code: 'ledger-confirmed-from-milestone',
        detail: `${puzzleId}: puzzle Complete; reward "${grantId}" reconciled from the completion milestone`
      });
    }

    // --- rebuild the owners (ledger â†’ inventory â†’ checkpoint â†’ graph â†’ puzzles)
    // The ledger restore is seeded with the RECONCILED row set: confirms above
    // survive it, and nothing is lost or duplicated.
    targets.ledger.restore({ granted: restoredRows });
    targets.inventory.restore({
      parts: save.inventory.parts,
      materials: save.inventory.materials,
      blueprints: save.inventory.blueprints
    });
    targets.checkpoint.restore({ ...save.checkpoint });

    const attachments: Attachment[] = [];
    for (const machineId of [...machineEdges.keys()].sort()) {
      attachments.push(...(machineEdges.get(machineId) ?? []));
    }
    targets.graph.reset(attachments);

    // §12.2 action history (ADR-018): restored between the graph and the puzzles, so
    // the first evaluation after a load already validates staged requirements against
    // the restored log (a save taken mid-stage keeps its priming).
    targets.actions?.restore({ ids: [...save.actions.ids] });

    for (const puzzle of targets.puzzles) {
      const state = puzzleStates[puzzle.puzzleId];
      if (state !== undefined) puzzle.restore(state);
    }

    // Progression last: it derives branch state and the hub stage from the puzzle
    // states just restored, and takes the saved clue set (§12.2).
    targets.progression?.restore({ clues: save.progression.storyClues });

    // §29.2 HintState, after the puzzles so the ladder's restore replaces whatever the
    // session had built up (HintSystem.restore is a full replacement, not a merge).
    // An absent block — a pre-M10 v2 file — simply restores nothing: every row the
    // ladder zeroed stays L0, which is the truth about that session.
    targets.hints?.restore(save.hints?.levels ?? {});

    // §28.3 rule 3 upgrade levels, last: the effective values are derived by the pipeline
    // when a consumer asks, so restoring the levels is the whole write-back. An absent
    // block — a file written before materials had a consumer — restores nothing, which is
    // the truth about that session.
    targets.upgrades?.restore(save.upgrades?.levels ?? {});
    targets.switches?.restore(save.switches?.on ?? []);
    targets.loadout?.restore(cloneLoadout(save.loadout));
    targets.rooms?.restore(cloneRooms(save.rooms));
    if (save.player !== undefined) {
      targets.player?.restore({ pose: clonePose(save.player.pose), stance: save.player.stance });
    }

    return this.log;
  }

  /**
   * Version migration chain (ARCH 31.5, EC-SAVE-12). Each step rewrites the document
   * one version forward, and the version band is checked before and after: a save
   * newer than this build is refused outright (`version-unsupported`), never partially
   * read. v1 -> v2 is the first live step (ADR-018 added the action history).
   */
  static migrate(parsed: unknown): DecodeResult {
    if (!isRecord(parsed)) return fail('schema', 'save root is not an object');
    const version = parsed['version'];
    if (typeof version !== 'number' || !Number.isInteger(version)) {
      return fail('schema', 'missing or non-integer version');
    }
    let document: Record<string, unknown> = parsed;
    if (version === 1) document = migrateV1ToV2(document);
    if (document['version'] === 2) document = migrateV2ToV3(document);
    if (document['version'] === SAVE_SCHEMA_VERSION) {
      return { ok: true, save: document as unknown as SaveFile };
    }
    return fail('version-unsupported', `no migration path from ${version} to ${SAVE_SCHEMA_VERSION}`);
  }
}


/** ---------- guards + small helpers (module-private) ---------- */

/**
 * v1 → v2 migration (ADR-018). The only difference is the added action history: a v1
 * save was written before staged validation existed, so it carries no staged progress
 * and the step is a pure widening — nothing is dropped, reinterpreted or guessed. A v1
 * save's machine states and edges are read exactly as before, so an in-flight restore
 * from the previous build keeps the whole branch.
 */
function migrateV1ToV2(document: Record<string, unknown>): Record<string, unknown> {
  return { ...document, version: 2, actions: { ids: [] } };
}

/** v2 → v3 migration: adds default loadout (Lv0 pouch + sidearm) and room map if absent. */
function migrateV2ToV3(document: Record<string, unknown>): Record<string, unknown> {
  return {
    ...document,
    version: 3,
    loadout: document['loadout'] ?? createDefaultLoadout(),
    rooms: document['rooms'] ?? {}
  };
}

/** 32-bit FNV-1a checksum encoded as 8 lowercase hex chars (zero deps, deterministic). */
export function fnv1aHex(input: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

function isValidLoadout(value: unknown): value is LoadoutState {
  if (!isRecord(value)) return false;
  const tier = value['backpackTier'];
  if (typeof tier !== 'number' || !Number.isInteger(tier) || tier < 0 || tier > 3) return false;
  const active = value['activeSlot'];
  if (
    active !== null &&
    (typeof active !== 'string' || !(WEAPON_SLOTS as ReadonlyArray<string>).includes(active))
  ) {
    return false;
  }
  const slots = value['slots'];
  if (!isRecord(slots)) return false;
  for (const slot of WEAPON_SLOTS) {
    const entry = slots[slot];
    if (entry === null) continue;
    if (!isRecord(entry) || typeof entry['defId'] !== 'string') return false;
    if (typeof entry['mag'] !== 'number' || !Number.isSafeInteger(entry['mag']) || entry['mag'] < 0) return false;
  }
  const reserve = value['reserveAmmo'];
  if (!isRecord(reserve)) return false;
  for (const count of Object.values(reserve)) {
    if (typeof count !== 'number' || !Number.isSafeInteger(count) || count < 0) return false;
  }
  const items = value['items'];
  if (!Array.isArray(items)) return false;
  for (const item of items) {
    if (!isRecord(item) || typeof item['defId'] !== 'string') return false;
    if (item['kind'] !== 'keycard' && item['kind'] !== 'utility') return false;
    if (typeof item['qty'] !== 'number' || !Number.isSafeInteger(item['qty']) || item['qty'] <= 0) return false;
  }
  return true;
}

function isValidRooms(value: unknown): value is SavedRoomMap {
  if (!isRecord(value)) return false;
  for (const entry of Object.values(value)) {
    if (!isRecord(entry) || typeof entry['completed'] !== 'boolean') return false;
  }
  return true;
}

function isValidPlayerState(value: unknown): value is SavedPlayerState {
  if (!isRecord(value)) return false;
  const stance = value['stance'];
  if (stance !== 'stand' && stance !== 'crouch' && stance !== 'prone') return false;
  return isFinitePose(value['pose']);
}

function cloneLoadout(loadout: LoadoutState): LoadoutState {
  return {
    backpackTier: loadout.backpackTier as BackpackTier,
    activeSlot: loadout.activeSlot as WeaponSlot | null,
    slots: {
      primary1: loadout.slots.primary1 ? { ...loadout.slots.primary1 } : null,
      primary2: loadout.slots.primary2 ? { ...loadout.slots.primary2 } : null,
      sidearm: loadout.slots.sidearm ? { ...loadout.slots.sidearm } : null
    },
    reserveAmmo: { ...loadout.reserveAmmo },
    items: loadout.items.map((item) => ({ ...item }))
  };
}

function cloneRooms(rooms: SavedRoomMap): SavedRoomMap {
  const out: Record<string, { readonly completed: boolean }> = {};
  for (const [id, entry] of Object.entries(rooms)) out[id] = { completed: entry.completed };
  return out;
}

function fail(reason: SaveFailureReason, detail: string): DecodeResult {
  return { ok: false, reason, detail };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isFinite(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function isFinitePose(value: unknown): value is SavedPose {
  return (
    isRecord(value) &&
    isFinite(value['yaw']) &&
    isRecord(value['center']) &&
    isFinite(value['center']['x']) &&
    isFinite(value['center']['y']) &&
    isFinite(value['center']['z'])
  );
}

function clonePose(pose: SavedPose): SavedPose {
  return { center: { x: pose.center.x, y: pose.center.y, z: pose.center.z }, yaw: pose.yaw };
}

/** JSON.stringify turns NaN/Infinity into `null` silently â€” refuse instead. */
function rejectNonFinite(key: string, value: unknown): unknown {
  if (typeof value === 'number' && !Number.isFinite(value)) {
    throw new Error(`save contains a non-finite number at ${key || '$'}`);
  }
  return value;
}
/** Canonical pose â†’ JSON-safe pose DTO (the owner already quantised it). */
export function savedPoseOf(pose: Pose): SavedPose {
  return { center: { x: pose.center.x, y: pose.center.y, z: pose.center.z }, yaw: pose.yaw };
}

/** Pose DTO â†’ canonical pose (fresh object; never aliases the save). */
export function poseOfSaved(saved: SavedPose): Pose {
  return { center: { x: saved.center.x, y: saved.center.y, z: saved.center.z }, yaw: saved.yaw };
}





