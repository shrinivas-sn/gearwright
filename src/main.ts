/**
 * BROWSER ENTRY (ARCH §40). Does environment wiring only:
 * locate DOM roots, construct the real ports, bind platform events, drive rAF.
 * All decision-making lives in `app.ts` so it stays testable.
 */

import './style.css';
import './v4.css';

import { V4Runtime } from './v4-runtime.ts';
import {
  shouldRouteWeaponKeyToLegacy,
  shouldSuppressHandWeapon,
  syncLegacyWeaponToV4Slot
} from './adapters/v4-assets.ts';

import { createApp, type App } from './app.ts';
import { MAX_AIM_TWIST } from './core/arm-ik.ts';
import { strideLengthForSpeed } from './core/character-pose.ts';
import { clamp01, lerp, lerpAngle } from './core/interp.ts';
import { DEFAULT_LOOP_CONFIG } from './core/loop.ts';
import { ThreeRenderer } from './adapters/three-renderer.ts';
import { KinematicPhysics } from './adapters/kinematic-physics.ts';
import { DomInputSource } from './adapters/dom-input-source.ts';
import {
  bindBrowserEvents,
  bindFirstGesture,
  detectWebGL2,
  requireElement
} from './adapters/browser-events.ts';
import { WebAudioBus } from './adapters/web-audio-bus.ts';
import { PerfOverlay } from './debug/overlay.ts';
import { debugFlagState, isDevBuild } from './debug/flags.ts';
import { gameLog } from './debug/log.ts';
import { DEFAULT_BINDINGS, InputSystem } from './gameplay/input-system.ts';
import { diffBindings, rebind } from './gameplay/rebind.ts';
import { FootGrounding } from './gameplay/foot-grounding.ts';
import { DEFAULT_PLAYER_TUNING, PlayerController } from './gameplay/player-controller.ts';
import { CameraRig } from './gameplay/camera-rig.ts';
import {
  CARRY_RUN_SCALE,
  CARRY_WALK_SCALE,
  PhaseWorld,
  type WeaponMount,
  type WeaponMountRequest
} from './gameplay/phase-world.ts';
import { WeaponSystem } from './gameplay/weapon-system.ts';
import { SHIPPED_DESTRUCTIBLES } from './data/destructibles.ts';
import { BULLET_DAMAGE_BY_CLASS, DestructibleSystem } from './gameplay/destructible-system.ts';
import { KNIFE_SPEC, LOADOUT, MAG_MOD_SPECS, SCOPE_SPECS, WEAPON_DEFINITIONS } from './data/weapons.ts';
import { WeaponEffects } from './presentation/weapon-fx.ts';
import { DEFAULT_INTERACTION_TUNING, InteractionSystem, type Interactable } from './gameplay/interaction-system.ts';
import { ManipulationSystem } from './gameplay/manipulation-system.ts';
import { SnapSystem, type ResolvedSocket } from './gameplay/snap-system.ts';
import { FeedbackModel } from './gameplay/feedback-model.ts';
import { MachineGraph } from './game-state/machine-graph.ts';
import { ActionHistory } from './game-state/action-history.ts';
import { ComponentRegistry, type MachineContent } from './game-state/component-registry.ts';
import { PuzzleSystem, type PuzzleEvent } from './game-state/puzzle-system.ts';
import { RewardLedger } from './game-state/reward-ledger.ts';
import { InventorySystem } from './game-state/inventory-system.ts';
import { CheckpointSystem, type CheckpointDefinition } from './game-state/checkpoint-system.ts';
import { ProgressionSystem, type BranchState } from './game-state/progression-system.ts';
import { RewardSystem } from './gameplay/reward-system.ts';
import { version as APP_VERSION } from '../package.json';
import { SaveSystem, type SaveWorldView } from './gameplay/save-system.ts';
import { LocalStorageAdapter } from './adapters/storage-local.ts';
import { REWARD_DEFINITIONS, SCANNER_BLUEPRINT } from './data/rewards.ts';
import { BRANCH_DEFINITIONS } from './data/branches.ts';
import { storyFor } from './data/story.ts';
import { CLUE_DEFINITIONS, clueDefinitionOf } from './data/clues.ts';
import { HUB_STAGE_DEFINITIONS } from './data/hub-stages.ts';
import type { Pose } from './game-state/component-model.ts';
import type { LabWorldMesh, ScannerOverlayTargetState } from './ports/render-port.ts';
import { FORGE_INTERACTABLE_ID, HUB_DOORS, cluePlateActive, forgeInteractable, forgeMeshes, hubColliders, hubInteractables, hubMeshes, hubVisualKey } from './levels/hub.ts';
import { FeedbackComposer, type FeedbackView } from './presentation/feedback-composer.ts';
import { COMPONENT_DEFINITIONS, acceptedFootprint, componentDefinitionOf } from './data/components.ts';
import { isStagedAction } from './data/actions.ts';
import { MACHINE_DEFINITIONS } from './data/machines.ts';
import { PUZZLE_DEFINITIONS } from './data/puzzles/index.ts';
import { SOCKET_DEFINITIONS, socketDefinitionOf } from './data/sockets.ts';
import { HintSystem, MAX_HINT_LEVEL, type HintEngagement } from './game-state/hint-system.ts';
import { indexRequirements, scannerRevealFor, type ScannerReveal } from './game-state/scanner-reveal.ts';
import { ScannerOverlay, type ScannerSpec, type ScannerState } from './presentation/scanner-overlay.ts';
import { Hud, type HudSnapshot, type HudObjectiveView, type HudMachineMeter, type HudResourceView, type HudLogView, type HudHintView, type HudCaptureView, type HudScannerState, type HudSocketState, type HudWeaponView } from './presentation/hud.ts';
import { PauseOverlay, type PauseCause } from './presentation/pause-overlay.ts';
import { TitleScreen } from './presentation/title-screen.ts';
import type { EndingScreen } from './presentation/ending-screen.ts';
import { nextStep, promptFor, type Step as OnboardingStep } from './presentation/onboarding.ts';
import { showFatalScreen } from './presentation/fatal-screen.ts';
import { resolveFocusedPuzzle, type FocusIdentity } from './presentation/focus-puzzle.ts';
import { buildControlsTable, type ControlRow } from './presentation/controls-table.ts';
import { buildSettingsPanel } from './presentation/settings-panel.ts';
import type { KeyBindAction } from './presentation/key-bindings-panel.ts';
import { CompassBar, type CompassWaypoint } from './presentation/compass.ts';
import { HintCard } from './presentation/hint-card.ts';
import { ActBanner } from './presentation/banner.ts';
import { MissionTracker, type ActProgress } from './presentation/mission-tracker.ts';
import { StancePill } from './presentation/stance-pill.ts';
import { bindPreloadRecovery } from './adapters/preload-recovery.ts';
import { defaultReduceMotion, defaultUiScale, hasStoredSettings, loadSettings, saveSettings } from './adapters/settings-store.ts';
import { HINT_LEVEL_DEFINITIONS, conceptualHintFor, resolveRequirementText } from './data/hints.ts';
import { MATERIAL_KINDS } from './game-state/inventory-system.ts';
import { UpgradeSystem } from './game-state/upgrade-system.ts';
import { SwitchBoard } from './game-state/switch-board.ts';
import { UPGRADE_DEFINITIONS } from './data/upgrades.ts';
import { HazardSystem, type HazardState } from './gameplay/hazard-system.ts';
import { RangeSystem, type RangeTargetState } from './gameplay/range-system.ts';
import { SHIPPED_HAZARDS } from './data/hazards.ts';
import { SHIPPED_RANGE_HIT_VOLUMES, SHIPPED_RANGE_TARGETS } from './data/targets.ts';
import { isCompatible } from './game-state/snap-rules.ts';
import type { SocketDefinition } from './game-state/component-model.ts';
import type { Vec3 } from './core/vec3.ts';
import { pickObjective } from './presentation/objective-picker.ts';
import { buildPowerSegments } from './presentation/power-view.ts';
import { lampMeshes } from './levels/lamps.ts';
import { leverColliders, leverInteractables, leverMeshes } from './levels/levers.ts';
import { WORKS_LEVERS, w3CageBoxes } from './levels/works.ts';
import { F1_LEVERS, f1PropInteractables, f1PropMeshes } from './levels/finale.ts';
import { LATCH_W3, SHIPPED_LATCHES, latchInteractables } from './data/latches.ts';
import { latchesHit } from './gameplay/latch.ts';
import { lostPartIds, recallIds } from './gameplay/recovery.ts';
import {
  WEAPON_SIDE_OFFSET,
  createWeaponMount,
  resolveWeaponMount as resolveWeaponMountCore,
  weaponGripSpecOf
} from './core/weapon-mount.ts';
import {
  P1_INTERACTABLES,
  P1_CARRYABLES,
  P1_SOCKETS,
  P2_CARRYABLES,
  P2_SOCKETS,
  P3_CARRYABLES,
  P3_SOCKETS,
  BM1_CARRYABLES,
  BM1_SOCKETS,
  BM1_PROPS,
  bm1PropInteractables,
  bm1PropMeshes
} from './levels/branch-a.ts';
import {
  B1_CARRYABLES,
  B1_SOCKETS,
  B2_CARRYABLES,
  B2_SOCKETS,
  B3_CARRYABLES,
  B3_SOCKETS,
  BM2_CARRYABLES,
  BM2_SOCKETS,
  BM2_PROPS,
  bm2PropInteractables,
  bm2PropMeshes
} from './levels/branch-b.ts';
import {
  C1_CARRYABLES,
  C1_SOCKETS,
  C2_CARRYABLES,
  C2_SOCKETS,
  C3_CARRYABLES,
  C3_SOCKETS,
  CM3_CARRYABLES,
  CM3_SOCKETS,
  CM3_PROPS,
  cm3PropInteractables,
  cm3PropMeshes
} from './levels/branch-c.ts';
import {
  SHIPPED_CARRYABLES,
  SHIPPED_COMPONENTS,
  SHIPPED_INITIAL_ATTACHMENTS,
  SHIPPED_INTERACTABLES,
  SHIPPED_SOCKETS,
  SHIPPED_WORLD
} from './levels/shipped-content.ts';
import type { SocketInstance } from './game-state/component-model.ts';

/** Pair each placed socket with its definition (data + level placement). */
function resolveSockets(instances: ReadonlyArray<SocketInstance>): ResolvedSocket[] {
  const resolved: ResolvedSocket[] = [];
  for (const instance of instances) {
    const definition = socketDefinitionOf(instance.defId);
    if (definition) resolved.push({ instance, definition });
  }
  return resolved;
}

/**
 * §31.2 checkpoint data (M7): the bootstrap checkpoint every game starts from
 * and every load falls back to. Puzzle/hazard checkpoints arrive with the
 * content that triggers them (§31.4's pre-risk triggers) — the system rejects
 * undefined ids, so a future trigger cannot silently move the respawn.
 */
const CHECKPOINT_DEFINITIONS: ReadonlyArray<CheckpointDefinition> = [
  { id: 'CP-00', anchorId: 'spawn/lab' }
];

/** Assemble the shipped level's L1 content: definitions from `data/`, placement from `levels/`. */
function buildMachineContent(): MachineContent {
  return {
    registry: new ComponentRegistry(COMPONENT_DEFINITIONS, [...SHIPPED_COMPONENTS]),
    sockets: [...SHIPPED_SOCKETS],
    socketDefinitions: SOCKET_DEFINITIONS,
    machines: MACHINE_DEFINITIONS
  };
}

/**
 * Every shipped requirement, by id (§29.3): the scanner resolves the validator's
 * `reasonCodes` through this index, so a nested requirement reported by a `sequence`
 * is addressable exactly like a top-level one. Static content, so it is built once.
 */
const REQUIREMENT_BY_ID = indexRequirements(
  PUZZLE_DEFINITIONS.flatMap((definition) => [...definition.requirements])
);

/** Static lookup indexes for shipped definitions (built once at boot). */
const PUZZLE_BY_ID = new Map(PUZZLE_DEFINITIONS.map((definition) => [definition.id, definition]));
const MACHINE_BY_ID = new Map(MACHINE_DEFINITIONS.map((definition) => [definition.id, definition]));

/** Authored plain-language text per puzzle id (§33.1: requirement text is data). */
const OBJECTIVE_TEXT_BY_PUZZLE: ReadonlyMap<string, Readonly<Record<string, string>>> = new Map(
  PUZZLE_DEFINITIONS.map((definition) => [definition.id, definition.objectiveText ?? {}])
);

/**
 * The words for one failed requirement (§33.2 rule 1): the puzzle's authored
 * `objectiveText` first, the validator's plain-language vocabulary second. One function,
 * so the objective line, the scanner's line and the debug overlay can never disagree.
 */
function requirementText(puzzleId: string, requirementId: string): string {
  return resolveRequirementText(OBJECTIVE_TEXT_BY_PUZZLE.get(puzzleId), requirementId);
}

/**
 * Machine output kinds in the HUD's words. The kinds are data (`component-model.ts`), so the
 * table is a translation of the authored vocabulary, never a second source of it.
 */
const OUTPUT_KIND_LABEL: Readonly<Record<string, string>> = {
  pressure: 'Pressure',
  rotation: 'Rotation',
  torque: 'Torque'
};

/**
 * §27.3 then §29.3: without the blueprint the HUD's scanner is locked; with it, the
 * presenter's own state is the truth. `idle` answers as `ready` because "nothing is
 * happening" is exactly when the scanner button is waiting to be pressed.
 */
function composeHudScannerState(hasBlueprint: boolean, scanner: ScannerState): HudScannerState {
  if (!hasBlueprint) return 'locked';
  return scanner === 'idle' ? 'ready' : scanner;
}

/**
 * The read-only view the L4 feedback composer reads (ARCH §32.1). It is built here
 * because the composition root is the only place that knows all three of the level's
 * sockets (which machine each belongs to), the L1 graph (attachment edges, derived
 * machine state) and the L2 snap/manipulation views. The composer gets lookups, not
 * systems, so nothing it does can reach back into logic.
 */
function buildFeedbackView(
  manipulation: ManipulationSystem,
  snap: SnapSystem,
  graph: MachineGraph,
  content: MachineContent,
  /** Where the body stands — the direction a held part's grip face is measured from. */
  playerPosition: () => Vec3 | null
): FeedbackView {
  const machineOfSocket = new Map<string, string>();
  for (const socket of content.sockets) {
    const definition = socketDefinitionOf(socket.defId);
    if (definition) machineOfSocket.set(socket.id, definition.machineId);
  }

  const poseOf = (componentId: string): Pose | null => {
    const attached = snap.attachedPose(componentId);
    if (attached) return attached;
    return manipulation.poseOf(componentId);
  };

  /**
   * A machine's anchor: the live pose of its first root node. Read from derived state
   * rather than authored in data, so both the completion pulse and a machine's §32.2
   * positional cue land where the machine actually is — and can never disagree.
   */
  const machineAnchorOf = (machineId: string): Vec3 | null => {
    const machine = MACHINE_BY_ID.get(machineId);
    const root = machine?.rootNodes[0];
    if (!root || root.kind !== 'component') return null;
    return poseOf(root.id)?.center ?? null;
  };

  return {
    carryables: () => manipulation.snapshots(),
    playerPosition,
    poseOf,
    attachedPoseOf: (componentId) => snap.attachedPose(componentId),
    machineOf: (componentId) => {
      const socketId = graph.attachmentOf(componentId);
      return socketId === null ? null : machineOfSocket.get(socketId) ?? null;
    },
    machineStateOf: (machineId) => graph.machineState(machineId),
    // A puzzle's completion feedback belongs where its machine stands.
    puzzleAnchorOf: (puzzleId) => {
      const puzzle = PUZZLE_BY_ID.get(puzzleId);
      const activation = puzzle?.activation;
      if (!activation || activation.kind !== 'machineRunning') return null;
      return machineAnchorOf(activation.machineId);
    },
    machineAnchorOf,
    // PLAN T5.2 / v2.0.0: distinct silhouettes derived from component definition / tags.
    visualOf: (componentId) => {
      const def = content.registry.definitionFor(componentId);
      const defId = def?.id ?? '';
      const tags = def?.tags ?? [];
      if (defId.includes('small-gear')) return 'gear-small';
      if (defId.includes('large-gear')) return 'gear-large';
      if (defId.includes('idler')) return 'gear-idler';
      if (defId.includes('shutoff')) return 'valve-shutoff';
      if (defId.includes('blanking')) return 'blanking-plate';
      if (tags.includes('gear')) return 'gear';
      if (tags.includes('valve')) return 'valve';
      if (tags.includes('pipe')) return 'pipe';
      if (tags.includes('plate')) return 'plate';
      return 'box';
    }
  };
}

/**
 * M10 (ARCH §33): the per-frame HUD read-model, composed once. Returns the render
 * closure `present` calls — every value is read through a lookup, so the HUD can
 * reach nothing (§33.2 rule 2).
 */
function buildHudRenderer(deps: {
  hud: Hud;
  hints: HintSystem;
  interaction: InteractionSystem;
  manipulation: ManipulationSystem;
  snap: SnapSystem;
  graph: MachineGraph;
  content: MachineContent;
  input: InputSystem;
  puzzleSystems: ReadonlyArray<PuzzleSystem>;
  inventory: InventorySystem;
  playerPosition: () => Vec3;
  /** Completion per puzzle id — progression's derived answer (§26). */
  isPuzzleComplete: (puzzleId: string) => boolean;
  /**
   * §12.2's canonical seen-id set (the only field progression persists). The HUD is
   * handed ids and words — never the owner — so it can read nothing back (§33.2 rule 2).
   */
  discoveredClueIds: () => ReadonlyArray<string>;
  hasScannerBlueprint: () => boolean;
  /** §29.3 reveal state, read from the L4 presenter ('locked' is composed on top). */
  scannerState: () => ScannerState;
  /** The revealed requirement in plain language, or null while no reveal is up. */
  scannerText: () => string | null;
  /**
   * The scanner intent (§33.2 rule 2): the HUD reports the click and *which puzzle* the
   * player is looking at; the composition decides whether that is a legal scan, and the
   * presenter decides whether it is a legal *moment*.
   */
  scannerRequest: (puzzle: PuzzleSystem | null) => void;
  /**
   * Entry-pointer guidance (§33.1): the composition owns whether the mouse is
   * captured or was refused, so the read-model reads it through this dep instead of
   * importing platform state (§33.2 rule 2).
   */
  entryPointer: () => HudCaptureView | null;
  /**
   * The weapon block's read model, or null when no weapon system is composed
   * (`?guns=0`) — the composition reads the weapon system, the HUD only gets values.
   */
  weaponView: () => HudWeaponView | null;
  /**
   * ARCH §28 forged upgrades as [title, level, maxLevel] rows — one per upgrade the player
   * has actually forged (level 0 rows are omitted, so an untouched save shows no block).
   */
  forgedUpgrades: () => ReadonlyArray<{
    readonly id: string;
    readonly title: string;
    readonly level: number;
    readonly maxLevel: number;
  }>;
}): { render: () => void; puzzleOfFocus: (focus: FocusIdentity | null) => PuzzleSystem | null } {
  const {
    hud,
    hints,
    interaction,
    manipulation,
    snap,
    graph,
    content,
    input,
    puzzleSystems,
    inventory,
    playerPosition,
    forgedUpgrades,
    isPuzzleComplete,
    discoveredClueIds,
    hasScannerBlueprint,
    scannerState,
    scannerText,
    scannerRequest,
    entryPointer,
    weaponView
  } = deps;

  /** Socket definition lookup for the compatibility verdict (§21.1 language). */
  const socketDefById = new Map(content.sockets.map((socket) => [socket.id, socket.defId]));
  const socketDefinitionOfInstance = (socketId: string): SocketDefinition | null => {
    const defId = socketDefById.get(socketId);
    return defId === undefined ? null : socketDefinitionOf(defId);
  };
  /** Display-name lookups: definitions are data, and the HUD speaks data's words. */
  const nameOfComponent = (instanceId: string): string | null => {
    const instance = content.registry.get(instanceId);
    if (!instance) return null;
    return componentDefinitionOf(instance.defId)?.title ?? instance.id;
  };
  /** The machine each socket belongs to, and the puzzle that owns each machine. */
  const machineOfSocket = new Map<string, string>();
  for (const socket of content.sockets) {
    const definition = socketDefinitionOf(socket.defId);
    if (definition) machineOfSocket.set(socket.id, definition.machineId);
  }
  const machineOfComponent = (componentId: string): string | null => {
    const socketId = graph.attachmentOf(componentId);
    return socketId === null ? null : machineOfSocket.get(socketId) ?? null;
  };
  /** activation per puzzle id, read from the shipped definitions (data, not the SM). */
  const activationOf = new Map(
    PUZZLE_DEFINITIONS.map((definition) => [definition.id, definition.activation])
  );
  /** Mean socket position of each puzzle's activation machine (for nearest objective + lamps). */
  const puzzleMachineCenters: ReadonlyArray<{ readonly puzzleId: string; readonly x: number; readonly z: number }> = (() => {
    const sums = new Map<string, { x: number; z: number; count: number }>();
    for (const socket of content.sockets) {
      const machineId = machineOfSocket.get(socket.id);
      if (machineId === undefined) continue;
      const entry = sums.get(machineId) ?? { x: 0, z: 0, count: 0 };
      entry.x += socket.pose.center.x;
      entry.z += socket.pose.center.z;
      entry.count += 1;
      sums.set(machineId, entry);
    }
    const result: Array<{ readonly puzzleId: string; readonly x: number; readonly z: number }> = [];
    for (const definition of PUZZLE_DEFINITIONS) {
      if (definition.activation.kind !== 'machineRunning') continue;
      const entry = sums.get(definition.activation.machineId);
      if (entry === undefined || entry.count === 0) continue;
      result.push({ puzzleId: definition.id, x: entry.x / entry.count, z: entry.z / entry.count });
    }
    return result;
  })();
  const puzzleCenterById = new Map(puzzleMachineCenters.map((entry) => [entry.puzzleId, entry]));
  const puzzleSystemById = new Map(puzzleSystems.map((system) => [system.puzzleId, system]));
  const puzzleByMachineId = new Map<string, PuzzleSystem>();
  for (const system of puzzleSystems) {
    const activation = activationOf.get(system.puzzleId);
    if (activation?.kind === 'machineRunning') {
      puzzleByMachineId.set(activation.machineId, system);
    }
  }
  const puzzleOfMachine = (machineId: string): PuzzleSystem | null => puzzleByMachineId.get(machineId) ?? null;
  const puzzleOfComponent = (componentId: string): PuzzleSystem | null => {
    const attached = machineOfComponent(componentId);
    if (attached !== null) return puzzleOfMachine(attached);
    // A loose part carries the puzzle that requires it (§22 `required`), so the
    // objective line names the puzzle its part belongs to even before assembly.
    const required = content.registry.get(componentId)?.flags.required;
    return required === undefined ? null : puzzleSystemById.get(required) ?? null;
  };

  const puzzleOfFocus = (focus: FocusIdentity | null): PuzzleSystem | null =>
    resolveFocusedPuzzle(focus, puzzleOfComponent, puzzleOfMachineFromFocus);

  // Intent out (§33.2 rule 2): the HUD reports the request; the ladder escalates.
  hud.onHintRequest(() => {
    const puzzle = puzzleOfFocus(interaction.focus);
    if (puzzle === null) {
      hud.toast('No puzzle in view — stand at a machine to ask for a hint.', 'info');
      return;
    }
    const level = hints.request(puzzle.puzzleId);
    const text = hintToastText(puzzle.puzzleId, level);
    if (text !== null) hud.toast(text, 'info');
  });
  hud.onScannerRequest(() => {
    // §29.3: the reveal answers for the puzzle the player is looking at — the same
    // derivation the hint key uses — and it stays visual-only: the composition hands the
    // world an overlay and nothing else, so a scan can never bypass interaction.
    scannerRequest(puzzleOfFocus(interaction.focus));
  });

  const render = (): void => {
    // --- focus line (§33.1 row 1) ---
    const focus = interaction.focus;
    const heldId = manipulation.heldId;
    const heldName = heldId === null ? null : nameOfComponent(heldId) ?? 'Held part';
    let focusValid: boolean | null = null;
    if (heldId !== null && focus?.kind === 'socket') {
      const socketDef = socketDefinitionOfInstance(focus.socketId ?? focus.id);
      const heldDef = content.registry.definitionFor(heldId);
      focusValid = heldDef !== null && socketDef !== null && isCompatible(heldDef, socketDef);
    }

    // --- manipulation strip (§33.1 row 2) ---
    const candidate = snap.candidate;
    let socketState: HudSocketState = 'none';
    if (candidate !== null) {
      const socketDef = socketDefinitionOfInstance(candidate.socketId);
      const heldDef = content.registry.definitionFor(candidate.componentId);
      const compatible = heldDef !== null && socketDef !== null && isCompatible(heldDef, socketDef);
      if (!compatible) socketState = 'invalid';
      else if (snap.isSocketOccupied(candidate.socketId)) socketState = 'blocked';
      else if (candidate.band === 'reward') socketState = 'reward';
      else if (candidate.band === 'punish') socketState = 'punish';
      else socketState = 'preview';
    } else if (manipulation.isHolding) {
      socketState = 'invalid'; // carrying, but nothing in reach accepts the part
    }
    const keyLabel = (code: string): string =>
      code.startsWith('Key') ? code.slice(3) : code.startsWith('Digit') ? code.slice(5) : code;
    const bindings = input.bindingSnapshot;

    // --- objective line (§33.1 row 3) ---
    // The puzzle whose machine (or a required part of it) is under the reticle —
    // the same derivation the hint key and the stall clock read, so every surface
    // names the same puzzle (§33.2 rule 1).
    const focusedPuzzle = puzzleOfFocus(focus);
    const inProgressPuzzle = puzzleSystems.find((system) => system.state === 'InProgress') ?? null;
    const activePuzzle = pickObjective(
      focusedPuzzle,
      playerPosition(),
      puzzleSystems.flatMap((system) => {
        const center = puzzleCenterById.get(system.puzzleId);
        return center === undefined ? [] : [{ puzzle: system, state: system.state, x: center.x, z: center.z }];
      })
    );

    // The machine's live meter: its highest derived output against the ceiling its own data
    // declares. Branch C teaches that a feed can be *too much*, and until now the ceiling was
    // only discoverable by failing — the graph's number is the lesson, so show it.
    const meter: HudMachineMeter | null = (() => {
      if (activePuzzle === null || activePuzzle.state === 'Complete') return null;
      const activation = activationOf.get(activePuzzle.puzzleId);
      if (activation?.kind !== 'machineRunning') return null;
      const machine = MACHINE_BY_ID.get(activation.machineId);
      if (machine === undefined) return null;
      const derived = graph.machineState(activation.machineId);
      const puzzleDef = PUZZLE_BY_ID.get(activePuzzle.puzzleId);
      const targetReq = puzzleDef?.requirements.find(
        (req) => req.kind === 'output' && req.machineId === activation.machineId && req.equals !== undefined
      );
      if (targetReq !== undefined && targetReq.kind === 'output' && targetReq.equals !== undefined) {
        const matched = (derived?.outputs ?? []).find((out) => out.kind === targetReq.output);
        return {
          label: Object.hasOwn(OUTPUT_KIND_LABEL, targetReq.output)
            ? OUTPUT_KIND_LABEL[targetReq.output] ?? targetReq.output
            : targetReq.output,
          value: matched?.value ?? 0,
          ceiling: machine.maxOutput ?? null,
          over: (derived?.warnings ?? []).includes('overpressure'),
          target: targetReq.equals,
          spin: matched?.spin ?? undefined,
          wantedSpin: targetReq.direction
        };
      }
      // Outputs only exist once something is powered; before then the gauge reads 0 against
      // the ceiling, which is the truth and still teaches where the limit sits.
      let top: { readonly kind: string; readonly value: number } | null = null;
      for (const output of derived?.outputs ?? []) {
        if (top === null || output.value > top.value) top = { kind: output.kind, value: output.value };
      }
      const kind = top?.kind ?? machine.outputs[0]?.kind;
      if (kind === undefined) return null;
      return {
        label: Object.hasOwn(OUTPUT_KIND_LABEL, kind) ? OUTPUT_KIND_LABEL[kind] ?? kind : kind,
        value: top?.value ?? 0,
        ceiling: machine.maxOutput ?? null,
        over: (derived?.warnings ?? []).includes('overpressure')
      };
    })();
    const objective: HudObjectiveView = {
      puzzleTitle: activePuzzle === null ? null : activePuzzle.title,
      state: activePuzzle === null ? null : activePuzzle.state,
      failedText:
        activePuzzle === null || activePuzzle.state === 'Complete'
          ? null
          : (activePuzzle.reasonCodes[0] === undefined
              ? null
              : requirementText(activePuzzle.puzzleId, activePuzzle.reasonCodes[0])),
      meter
    };

    // --- resources (§33.1 row 4, §27.3) ---
    // "Parts required" counts the *missing* required parts of unfinished puzzles:
    // a mounted required part is progress, not something still to find (§27.3's
    // compact panel; no grid inventory in the MVP).
    const requiredParts = PUZZLE_DEFINITIONS.reduce((sum, definition) => {
      if (isPuzzleComplete(definition.id)) return sum;
      return sum + content.registry.requiredFor(definition.id).length;
    }, 0);
    const resources: HudResourceView = {
      partsHeld: inventory.partIds.length,
      partsRequired: requiredParts,
      materials: MATERIAL_KINDS.map((kind) => ({ kind, count: inventory.materialCounts[kind] ?? 0 })),
      blueprints: [...inventory.blueprintIds],
      upgrades: forgedUpgrades()
    };

    // --- hint affordance (§33.1 row 5, §29) ---
    const activeHintPuzzle = focusedPuzzle ?? inProgressPuzzle;
    const hintPuzzleId = activeHintPuzzle?.puzzleId ?? null;
    const level = hintPuzzleId === null ? 0 : hints.level(hintPuzzleId);
    const levelDefinition = HINT_LEVEL_DEFINITIONS[level] ?? HINT_LEVEL_DEFINITIONS[0];
    const hintView: HudHintView = {
      level,
      levelName: levelDefinition?.name ?? 'None',
      text: level >= 4 && hintPuzzleId !== null ? conceptualHintFor(hintPuzzleId) : null,
      keyLabel: keyLabel(bindings.hint),
      // §27.3 then §29.3: without the blueprint the affordance is locked; with it, the
      // *presenter's* state is the truth (ready / scanning / cooling) — the HUD never
      // guesses, and the cooldown is therefore visible instead of a dead button.
      scannerState: composeHudScannerState(hasScannerBlueprint(), scannerState()),
      scannerText: scannerText()
    };

    // --- log (§12.2: discovered clues / log entries, "Story UI, HUD") ---
    // The composition resolves ids to words because only it may read progression and
    // only it imports content (§26, §12.2). A clue id with no shipped definition — a
    // hand-edited save, or content removed after the fact — degrades to its id rather
    // than vanishing: the log reports what the save actually holds.
    const log: HudLogView = {
      entries: discoveredClueIds().map((clueId) => {
        const clue = clueDefinitionOf(clueId);
        return {
          id: clueId,
          title: clue?.title ?? clueId,
          text: clue?.text ?? ''
        };
      })
    };

    const snapshot: HudSnapshot = {
      focus: {
        targetName: focus === null
          ? null
          : nameOfComponent(focus.id) ?? (focus.kind === 'socket' ? 'Socket' : focus.id),
        // The remove prompt is a real state (§19 DetachPrompt): say what the next press does.
        verb:
          focus === null
            ? null
            : manipulation.state === 'DetachPrompt' && manipulation.focusedId === focus.id
              ? 'Press again to remove'
              : focus.verb,
        keyLabel: focus === null ? null : keyLabel(bindings.primary),
        valid: focusValid
      },
      manipulation: {
        heldName,
        rotateKey: keyLabel(bindings.rotateLeft),
        rotateRightKey: keyLabel(bindings.rotateRight),
        dropKey: keyLabel(bindings.secondary),
        confirmKey: keyLabel(bindings.primary),
        cancelKey: keyLabel(bindings.cancel),
        socketState
      },
      objective: objective,
      resources,
      log,
      hint: hintView,
      // Weapons pass (16/10/2026): the weapon block, or null when `?guns=0` — in which case
      // the HUD hides the block and the reticle keeps its authored size, so the pre-pass HUD
      // is exactly what it was.
      weapon: weaponView(),
      saveNote: null,
      // Entry guidance is sticky by design: once the player has captured the mouse it
      // never returns, so a mid-session refusal is the only thing worth naming.
      entry: entryPointer()
    };
    hud.render(snapshot);
  };

  return { render, puzzleOfFocus };

  /**
   * Fallback when the focus target is neither a component nor a puzzle part: a
   * socket's owner mounts into a machine, so a machine-focused socket answers with
   * the machine's puzzle (used by the objective line only — hints already have
   * their report from the step).
   */
  function puzzleOfMachineFromFocus(focusId: string): PuzzleSystem | null {
    const socketDef = socketDefinitionOfInstance(focusId);
    if (socketDef === null) return null;
    return puzzleOfMachine(socketDef.machineId);
  }
}

/**
 * §29.1 L4's log-style nudge, as a toast. L1–L3 are *world* layers (affordance,
 * emphasis, scanner overlay), so they answer in the ladder indicator, not with words;
 * L4 is the only rung whose payload is words.
 */
function hintToastText(puzzleId: string, level: number): string | null {
  if (level < MAX_HINT_LEVEL) return null;
  return conceptualHintFor(puzzleId) ?? 'No hint available for this puzzle.';
}

/**
 * The words for a trigger pull that did nothing (weapons pass). §33.2's rule: a control
 * that silently does nothing is indistinguishable from a broken one, so the refusal the
 * weapon system reports is spoken in the HUD's weapon block. `null` — a shot that fired,
 * or no press at all — says nothing, because nothing needs saying.
 */
function weaponRefusalText(refused: 'empty' | 'reloading' | 'swapping' | 'cooldown'): string | null {
  switch (refused) {
    case 'empty':
      return 'Empty — reload';
    case 'reloading':
      return 'Reloading';
    case 'swapping':
      return 'Weapon coming up';
    case 'cooldown':
      return 'Still cycling';
    default:
      return null;
  }
}

function boot(): void {
  const canvas = requireElement<HTMLCanvasElement>(document, '#game-canvas');
  const debugRoot = requireElement<HTMLElement>(document, '#debug-root');
  // §33.1: the HUD is a sibling surface of the debug overlay, so it gets its own root.
  const hudRoot = requireElement<HTMLElement>(document, '#hud-root');

  if (!detectWebGL2(window)) {
    // EC-BRN-10: clear unsupported screen, no crash.
    showFatalScreen(
      debugRoot,
      'WebGL2 is not available',
      'GEARWRIGHT needs WebGL2. Try a current version of Chrome, Edge, or Firefox with hardware acceleration enabled.'
    );
    return;
  }

  const overlay = debugFlagState.perfOverlay ? new PerfOverlay(debugRoot, { visible: true }) : null;

  // `?body=proc` keeps the procedural rig (the A/B switch for the two bodies, and the escape hatch
  // if an imported model ever reads wrong); anything else asks for the imported humanoid.
  const PLAYER_BODY_KIND =
    new URLSearchParams(window.location.search).get('body') === 'proc' ? 'proc' : 'gltf';
  // `new URL(..., import.meta.url)` is how Vite fingerprints, copies and base-path-resolves the
  // asset at build time — the file is served from `dist/assets/` without a public/ directory.
  const PLAYER_BODY_URL = new URL('../assets/characters/operator.glb', import.meta.url).href;
  const PLAYER_BODY_ANIMATION_URLS: ReadonlyArray<string> = [
    new URL('../assets/characters/animations/idle-subtle.glb', import.meta.url).href,
    new URL('../assets/characters/animations/idle-a.glb', import.meta.url).href,
    new URL('../assets/characters/animations/walk.glb', import.meta.url).href,
    new URL('../assets/characters/animations/walk-backwards.glb', import.meta.url).href,
    new URL('../assets/characters/animations/strafe-left.glb', import.meta.url).href,
    new URL('../assets/characters/animations/strafe-right.glb', import.meta.url).href,
    new URL('../assets/characters/animations/jog.glb', import.meta.url).href,
    new URL('../assets/characters/animations/sprint.glb', import.meta.url).href,
    new URL('../assets/characters/animations/walk-carry.glb', import.meta.url).href,
    new URL('../assets/characters/animations/crouch-idle.glb', import.meta.url).href,
    new URL('../assets/characters/animations/crouch-walk.glb', import.meta.url).href,
    new URL('../assets/characters/animations/crawl.glb', import.meta.url).href,
    new URL('../assets/characters/animations/pistol-prone.glb', import.meta.url).href,
    new URL('../assets/characters/animations/jump-start.glb', import.meta.url).href,
    new URL('../assets/characters/animations/jump-air.glb', import.meta.url).href,
    new URL('../assets/characters/animations/jump-land.glb', import.meta.url).href,
    new URL('../assets/characters/animations/turn-left-90.glb', import.meta.url).href,
    new URL('../assets/characters/animations/turn-right-90.glb', import.meta.url).href,
    new URL('../assets/characters/animations/rifle-idle.glb', import.meta.url).href,
    new URL('../assets/characters/animations/rifle-walk.glb', import.meta.url).href,
    new URL('../assets/characters/animations/rifle-run.glb', import.meta.url).href,
    new URL('../assets/characters/animations/rifle-fire.glb', import.meta.url).href,
    new URL('../assets/characters/animations/rifle-reload.glb', import.meta.url).href,
    new URL('../assets/characters/animations/pistol-idle.glb', import.meta.url).href,
    new URL('../assets/characters/animations/pistol-idle-aim.glb', import.meta.url).href,
    new URL('../assets/characters/animations/pistol-shoot.glb', import.meta.url).href,
    new URL('../assets/characters/animations/pistol-reload.glb', import.meta.url).href,
    new URL('../assets/characters/animations/pick-up.glb', import.meta.url).href
  ];
  // Kick off GLB + animation downloads while the world/renderer initialize so the preload gate
  // settles faster without duplicating fetches (upgradePlayerBody consumes this same promise).
  if (PLAYER_BODY_KIND === 'gltf') {
    void import('./adapters/gltf-character.ts')
      .then((module) =>
        module.preloadGltfCharacter({
          url: PLAYER_BODY_URL,
          animationUrls: PLAYER_BODY_ANIMATION_URLS
        })
      )
      .catch(() => {
        /* upgradePlayerBody handles fallback cleanly */
      });
  }

  // --- Level composition (ARCH §40: this file is a composition root) ---
  const physics = new KinematicPhysics();
  const GUNS_ENABLED = new URLSearchParams(window.location.search).get('guns') !== '0';
  const w3CageOpen = (): boolean => !GUNS_ENABLED || actions.has(LATCH_W3);
  physics.setStaticColliders([...SHIPPED_WORLD.colliders]);

  const player = new PlayerController(physics, { ...SHIPPED_WORLD.spawn });
  // Foot planting (presentation): where the ground is under each foot, so the legs can plant on
  // a crate top instead of sinking through it. Two rays per presented frame.
  const footGrounding = new FootGrounding(physics);
  // PLAN T2.4: over-the-shoulder by default; `?shoulder=0` centres it (the browser harness
  // aims through the player and uses this).
  const SHOULDER_OFFSET = new URLSearchParams(window.location.search).get('shoulder') === '0' ? 0 : 0.45;
  const camera = new CameraRig(physics, { shoulderOffset: SHOULDER_OFFSET });
  const input = new InputSystem();
  /** PLAN T6.1: the controls, spelled from the live binding map (never hard-coded keys). */
  const controlRows = (): ReadonlyArray<ControlRow> => {
    const b = input.bindingSnapshot;
    const k = (code: string): string => (code.startsWith('Key') ? code.slice(3) : code === 'ShiftLeft' ? 'Shift' : code);
    return [
      ['Move', `${k(b.forward)} ${k(b.left)} ${k(b.back)} ${k(b.right)} / Arrows`],
      ['Run', `2× tap · ${k(b.run)}`],
      ['Look', 'Mouse'],
      // The 16/10 stance pass: jump and crouch were both real and both invisible — the
      // hop has existed since ADR-019 and was simply never listed, which is why the
      // project owner reported "no controls for jump". Listed from the binding map like
      // every other row, so this cannot drift again.
      ['Jump / Vault', k(b.jump)],
      ['Crouch · Prone', `${k(b.crouch)} · Z`],
      ['Shoulder · Free look', 'V · Alt'],
      ['Grab · use · confirm', k(b.primary)],
      ['Rotate held part', `${k(b.rotateLeft)} / ${k(b.rotateRight)}`],
      ['Drop held part', k(b.secondary)],
      ['Remove a mounted part', `${k(b.primary)}, then ${k(b.primary)} again`],
      ['Fire weapon', 'Left click'],
      ['Aim down sights', 'Right click (hold)'],
      ['Reload', k(b.reload)],
      ['Switch weapon', `${k(b.weaponNext)} · 1–5`],
      ['Scope · Mag · Knife', `${k(b.scopeCycle ?? 'KeyT')} · ${k(b.magCycle ?? 'KeyM')} · ${k(b.melee ?? 'KeyK')}`],
      ['Hold breath (ADS)', k(b.run)],
      ['Hint', k(b.hint)],
      ['Pause · release mouse', 'Esc · P']
    ];
  };
  const interaction = new InteractionSystem(physics, [...SHIPPED_INTERACTABLES]);

  // ARCH §28: the upgrade pipeline. Its modifiers are read through `valueOf` by the
  // consumers below and by nothing else; the levels are canonical save state.
  const upgrades = new UpgradeSystem(UPGRADE_DEFINITIONS);

  const nextForgeOption = () => {
    const options = upgrades.forgeOptions();
    // Prefer the first affordable upgrade so an unaffordable level 2 never blocks an affordable
    // level 1 on another track; fall back to the first option to report the shortfall.
    return (
      options.find((opt) => opt.costs.every((c) => inventory.materialCount(c.kind) >= c.amount)) ??
      options[0] ??
      null
    );
  };

  /**
   * The forge's verb, written from the live pipeline: which upgrade is next, how far it has
   * come, and what it costs — "the next thing", never a menu. A maxed upgrade leaves the list
   * and the remaining one takes its place; with everything forged the verb says so.
   */
  const forgeVerb = (): string => {
    const next = nextForgeOption();
    if (next === null) return 'Forge — all upgrades forged';
    const cost = next.costs.map((entry) => `${entry.amount} ${entry.kind}`).join(' + ');
    return `Forge ${next.title} (${next.level}/${next.maxLevel}) — ${cost}`;
  };

  let lastForgeVerb = '';
  const syncForgeVerb = (): void => {
    const nextVerb = forgeVerb();
    if (nextVerb === lastForgeVerb) return;
    lastForgeVerb = nextVerb;
    interaction.upsertInteractables([forgeInteractable(nextVerb)]);
  };

  const hazards = new HazardSystem(SHIPPED_HAZARDS);
  let latestHazardStates: ReadonlyArray<HazardState> = [];
  const range = new RangeSystem(SHIPPED_RANGE_TARGETS);
  const destructibles = new DestructibleSystem(SHIPPED_DESTRUCTIBLES);
  let lastDestructibleVersion = destructibles.destroyedVersion;
  let lastDestrRenderVersion = -1;
  let lastDestrExplosionsActive = false;
  let lastDestrDebrisActive = false;
  let rangeTargetRenderStates: ReadonlyArray<RangeTargetState> = [];
  let latestRangeTotalHits = 0;
  let hazardPushRemaining = 0;
  const hazardPushVel = { x: 0, y: 0, z: 0 };

  /**
   * §28's one indirection point, applied where the reach is consumed: the interaction system
   * gets the effective value, not the base. State-only, so raising the reach cannot drop the
   * player's focus or reset a socket's stability timer (see `InteractionSystem.setRange`).
   */
  const applyUpgrades = (): void => {
    interaction.setRange(upgrades.valueOf('interactRange', DEFAULT_INTERACTION_TUNING.range));
    manipulation.setRotateSpeedScale(upgrades.valueOf('rotateSpeedScale', 1));
  };

  // L1 truth (M4/M5): the level's components, sockets and machines, plus the puzzle
  // that reads them (§25). The graph starts at the level's canonical edge list, so
  // the shipped build opens with both shafts mounted and the mesh socket empty.
  const content = buildMachineContent();
  const graph = new MachineGraph();
  graph.configure(content);
  graph.reset([...SHIPPED_INITIAL_ATTACHMENTS]);
  graph.recomputeIfDirty();

  const integrityErrors = content.registry.checkIntegrity(
    content.registry.all
      .filter((instance) => instance.flags.required !== undefined)
      .map((instance) => instance.id)
  );
  if (integrityErrors.length > 0 && isDevBuild) {
    // Reported, never repaired (EC-GEN-01): a missing required part is a content bug.
    console.warn('[content] integrity problems:', integrityErrors);
  }

  // The level's carryables drive both layers: the SM owns their poses, the snap
  // layer owns their candidates (M6 generalised both to the authored set).
  const carryables = [...SHIPPED_CARRYABLES];
  const spawnById = new Map(carryables.map((entry) => [entry.instanceId, entry.spawn]));
  let recoveryTick = 0;
  const resolvedSockets = resolveSockets([...SHIPPED_SOCKETS]);
  const resolvedSocketById = new Map(resolvedSockets.map((entry) => [entry.instance.id, entry]));
  const normalizedSockets = resolvedSockets.map((socket) => ({
    socket,
    lowerId: socket.instance.id.toLowerCase()
  }));
  const puzzleKeyById = new Map(
    PUZZLE_DEFINITIONS.map((definition) => [definition.id, definition.id.toLowerCase().replace('-', '')])
  );
  const socketsByPuzzleKey = new Map<string, ReadonlyArray<(typeof resolvedSockets)[number]>>();
  for (const [puzzleId, key] of puzzleKeyById) {
    socketsByPuzzleKey.set(
      puzzleId,
      normalizedSockets.filter((entry) => entry.lowerId.includes(key)).map((entry) => entry.socket)
    );
  }
  const snap = new SnapSystem(
    physics,
    graph,
    carryables.map((binding) => ({ instanceId: binding.instanceId, definition: binding.definition })),
    resolvedSockets
  );
  const manipulation = new ManipulationSystem(physics, carryables, interaction, snap);
  // Progression (§26, M9) is constructed *before* the puzzles because it answers where
  // each one starts: a non-gated branch's puzzles open `InProgress`, a gated branch's
  // open `Locked`. It derives branch state and the hub stage, so it holds no copy of
  // puzzle state — the SMs stay the authority (§12.2/§25).
  const progression = new ProgressionSystem(BRANCH_DEFINITIONS, HUB_STAGE_DEFINITIONS);

  // One SM per puzzle (M8). Every instance reads the same authoritative graph, so a
  // structural change is seen by all of them in the same step — the §14 step-8 order
  // is unchanged; only the number of evaluators is.
  //
  // ADR-018: the staged puzzles read the live action log, so each SM is handed a
  // *provider* (never a snapshot — a snapshot would freeze frame one's history). The
  // world also watches the log's `version` to know when an action moved the staged
  // input without touching the graph.
  const actions = new ActionHistory();
  const puzzleSystems = PUZZLE_DEFINITIONS.map(
    (definition) =>
      new PuzzleSystem(definition, graph, content, {
        initialState: progression.initialPuzzleState(definition.id),
        readActions: () => actions.actions
      })
  );
  const puzzleSystemById = new Map(puzzleSystems.map((system) => [system.puzzleId, system]));

  // §29 hint ladder (M10): one row per composed puzzle, tracked independently of
  // puzzle state (§29.2) — the ladder never evaluates a requirement and never writes
  // a PuzzleState; completion is reported *to* it, and the immunity rule answers the
  // rest. The scanner cap (L3/L4 need the blueprint) is composed below, in the step.
  const hints = new HintSystem({
    puzzleIds: PUZZLE_DEFINITIONS.map((definition) => definition.id)
  });

  /** Re-derive progression from the puzzle SMs (event-driven, never per frame). */
  const syncProgression = (): void => {
    progression.update(
      puzzleSystems.filter((system) => system.state === 'Complete').map((system) => system.puzzleId)
    );
  };
  syncProgression();

  /**
   * §6/§25 branch access: when a branch becomes enterable, its puzzles walk
   * `Locked → Available → InProgress` (`PuzzleSystem.unlock()`/`begin()`). The game ships
   * one scene, so "the player entered the area" is simply "the branch is open" — a gated
   * puzzle that is never unlocked would stay `Locked` forever and never evaluate (§25).
   * Idempotent: every call is a no-op once the puzzles have started.
   */
  const syncBranchAccess = (): void => {
    for (const system of puzzleSystems) {
      const branch = progression.branchOf(system.puzzleId);
      if (branch === null || !progression.canEnter(branch.id)) continue;
      // `unlock()` is true only on the Locked → Available edge, so this reports a branch
      // *opening* during play (never a list of every already-open puzzle).
      if (system.unlock()) gameLog(`[branch] ${branch.id} open — ${system.puzzleId} available`);
      system.begin();
    }
  };
  syncBranchAccess();

  // §28: the interaction reach the player actually uses. A restored save reaches the same
  // call through `saveTargets`' upgrade restore; this pass is the fresh-boot case, where
  // there is nothing forged and the base value is the answer.
  applyUpgrades();

  // --- M7 canonical owners (ARCH §26/§27/§31) ----------------------------------
  // The ledger, inventory and checkpoint are NEW state owners, not extensions:
  // rewards only ever flow through RewardLedger → RewardSystem → InventorySystem
  // (§27.2 rule 1), and the save layer reads all of them through the codec only.
  const ledger = new RewardLedger();
  const inventory = new InventorySystem();
  const checkpoint = new CheckpointSystem(CHECKPOINT_DEFINITIONS);
  const rewards = new RewardSystem(ledger, inventory, REWARD_DEFINITIONS);
  const switches = new SwitchBoard();
  const storage = new LocalStorageAdapter();
  const save = new SaveSystem(storage, {
    ledger,
    inventory,
    checkpoint,
    graph,
    progression,
    // §28.3 rule 3: forged levels save and restore with everything else.
    upgrades: {
      snapshot: () => upgrades.snapshot(),
      restore: (levels) => {
        upgrades.restore(levels);
        // A restored save must reach the same reach the session would have had: the effects
        // are derived, so the level restore plus this one call is the whole write-back.
        applyUpgrades();
      }
    },
    switches: {
      snapshot: () => switches.onIds,
      restore: (ids) => {
        switches.restore(ids);
        graph.setOpenGates(switches.onIds);
      }
    },
    // ADR-018: the staged log is canonical, so it saves with everything else and
    // restores with everything else — a save taken mid-stage keeps its priming.
    actions: {
      snapshot: () => actions.actions,
      restore: (ids) => actions.restore({ actions: ids })
    },
    // M10: the ladder is §12.2/§29.2 HintState — canonical, restored on load,
    // cleared on New Game. Levels only; the request counter restarts (see the
    // HintSystem for why that is the honest count after a load).
    hints: {
      snapshot: () => Object.fromEntries(hints.snapshot().map((row) => [row.puzzleId, row.level])),
      restore: (levels) => hints.restore(levels)
    },
    puzzles: puzzleSystems.map((system) => ({
      puzzleId: system.puzzleId,
      state: () => system.state,
      restore: (state: string) => system.restore(state as Parameters<PuzzleSystem['restore']>[0]),
      // §25 start state for a New Game: gated content must not re-open playable.
      initialState: () => progression.initialPuzzleState(system.puzzleId)
    })),
    puzzleDefinitions: PUZZLE_DEFINITIONS.map((definition) => ({
      id: definition.id,
      milestoneId: definition.milestoneId
    })),
    // The EC-SAVE-06 reference set covers both halves of an attachment edge:
    // component instances AND the sockets they mount into.
    knownComponentIds: [
      ...content.registry.all.map((instance) => instance.id),
      ...content.sockets.map((socket) => socket.id)
    ],
    // M9 (§31.5, "Known Problems" closed): the *pose* owner is the L2 manipulation SM,
    // so the save layer hands the saved poses over instead of reaching into it. It runs
    // after `apply()` so the graph is already the restored one.
    restorePoses: (poses) => {
      let placed = 0;
      let skipped = 0;
      for (const entry of poses) {
        if (entry.inInventory) {
          skipped += 1;
          continue;
        }
        // A mounted part's pose is its socket's (ARCH §21.3), and the SM keeps that
        // record either way — it owns the part's box for physics — so the part adopts
        // the canonical mount pose rather than the loose one the save happened to
        // hold. Loose parts go back exactly where they lay.
        const pose = entry.attached
          ? snap.attachedPose(entry.componentId) ?? entry.pose
          : entry.pose;
        if (manipulation.restorePose(entry.componentId, pose)) placed += 1;
        else skipped += 1;
      }
      if (placed > 0 || skipped > 0) {
        gameLog(
          `[save] placed ${placed} part pose(s)` +
            (skipped > 0 ? `; ${skipped} in the inventory or not a carryable` : '')
        );
      }
    }
  });

  // §31.4's save view: poses from the L2 SM (a held part is saved at its
  // lastValidPose, never "in hand" — EC-SAVE-02), socket→machine from data.
  const machineOfSocket = new Map<string, string>();
  for (const socket of content.sockets) {
    const definition = socketDefinitionOf(socket.defId);
    if (definition) machineOfSocket.set(socket.id, definition.machineId);
  }
  const saveWorldView: SaveWorldView = {
    playtimeSec: () => save.playtimeSec,
    componentRecordOf: (componentId) => {
      const attachedPose = snap.attachedPose(componentId);
      if (attachedPose) {
        return { canonicalPose: attachedPose, lastValidPose: attachedPose, inInventory: false };
      }
      const lastValid = manipulation.lastValidPoseOf(componentId);
      return lastValid ? { canonicalPose: lastValid, lastValidPose: lastValid, inInventory: false } : null;
    },
    machineOfSocket: (socketId) => machineOfSocket.get(socketId) ?? null,
    defIdOf: (componentId) => content.registry.get(componentId)?.defId ?? null
  };

  // §31.5 load protocol, now wired on boot (M9 — M7 shipped the protocol and its
  // tests but the composition never read a save, so "persists" was unreachable in
  // the running game). Newest valid slot wins; every repair is reported, and a
  // refused save simply leaves a fresh game running (EC-SAVE-05).
  const loaded = save.load();
  if (loaded.ok) {
    gameLog(`[save] loaded ${loaded.slot} (${loaded.notes.length} repair note(s))`);
    for (const note of loaded.notes) gameLog(`[save] ${note.code}: ${note.detail}`);
    // The restored puzzle states are the authority again (§12.2).
    graph.setOpenGates(switches.onIds);
    syncProgression();
    syncBranchAccess();
  } else {
    gameLog(`[save] starting fresh (${loaded.reason}: ${loaded.detail})`);
  }

  // --- Hub (ARCH §6, §26) -------------------------------------------------------
  // The AccessGate rule is read from progression, never from geometry: a door blocks
  // exactly while its branch is `Locked`. Colliders are evaluated *after* the load so
  // a restored save decides the hub's state, not the other way round.
  const branchStateOf = (branchId: string): BranchState => progression.branchState(branchId);
  physics.setStaticColliders([
    ...SHIPPED_WORLD.colliders,
    ...hubColliders(branchStateOf),
    ...leverColliders([...WORKS_LEVERS, ...F1_LEVERS]),
    ...w3CageBoxes(w3CageOpen()).colliders,
    ...destructibles.activeColliders()
  ]);

  // --- Clue plates (ARCH §6 beats 5/8) -----------------------------------------
  // A plate is an interaction target whose `enabled` state is read from progression,
  // so the target list is installed *after* the load and after `hubColliders`, for the
  // same reason: a restored save must decide what the hall looks like and what can be
  // read in it. Only the edge is announced — a reload is quiet about state it already
  // had (the boot `[clue]` line reports what is already known).
  const announcedPlates = new Set<string>();
  /**
   * The hub's targets at this instant: the clue plates the branches have woken, plus the
   * §28 forge. Its verb is rebuilt from the live pipeline on every install, so the prompt
   * can never disagree with what a press would actually do. `InteractionSystem` keys the set
   * by id, so re-installing is how the prompt updates rather than a second code path.
   */
  const hubTargets = (): ReadonlyArray<Interactable> => [
    ...hubInteractables(branchStateOf),
    forgeInteractable(forgeVerb())
  ];

  const syncCluePlates = (announce: boolean): void => {
    for (const clue of CLUE_DEFINITIONS) {
      const awake = cluePlateActive(branchStateOf, clue.id);
      interaction.setEnabled(clue.id, awake);
      if (!awake || announcedPlates.has(clue.id)) continue;
      // Remembered on the boot pass too, so a restored save does not re-announce a
      // plate it already woke — the `[clue]` boot line reports what is already known.
      announcedPlates.add(clue.id);
      if (announce) gameLog(`[clue] plate awake: ${clue.id} — ${clue.title} (inspect the Great Regulator)`);
    }
  };
  // Replace once at boot with the authored level + hub targets; later updates use upsert.
  const allLevers = [...WORKS_LEVERS, ...F1_LEVERS];
  interaction.setInteractables([
    ...SHIPPED_INTERACTABLES,
    ...leverInteractables(allLevers),
    ...hubTargets()
  ]);
  lastForgeVerb = forgeVerb();
  // --- ADR-018: the staged props (BM-1's priming lines + engage lever) ------------
  // Their `enabled` state is a function of the machine's *derived* state, installed
  // after the load for the same reason the hub plates are: a restored save that ends
  // mid-stage must find the props in the state the log says they are in.
  //
  // "Assembly first": the priming stage only exists on a built machine. Both of BM-1's
  // outputs present means a gear is turning the dynamo and pressure is reaching the
  // gauge — that is the structural stage, read from the graph rather than invented in
  // the puzzle (the validator cannot observe "when").
  //
  // Generalised (Branch B): the rigs are data — a machine id, its prop §18 targets and
  // its prop meshes — so adding a staged machine is one entry here, never a code path
  // (ADR-018, second instance).
  const STAGED_RIGS: ReadonlyArray<{
    readonly machineId: string;
    readonly interactables: (enabled: boolean) => ReadonlyArray<Interactable>;
    readonly meshes: (performed: (actionId: string) => boolean) => ReadonlyArray<LabWorldMesh>;
  }> = [
    { machineId: 'BM-1', interactables: bm1PropInteractables, meshes: bm1PropMeshes },
    { machineId: 'BM-2', interactables: bm2PropInteractables, meshes: bm2PropMeshes },
    // Branch C's capstone — the third instance of the same rig shape (ADR-018, no code path).
    { machineId: 'CM-3', interactables: cm3PropInteractables, meshes: cm3PropMeshes },
    // Finale — the Regulator Drive (same staged rig shape).
    { machineId: 'F1-drive', interactables: f1PropInteractables, meshes: f1PropMeshes }
  ];
  /**
   * "Assembled" is structural: every declared output is present (a gear turns it, a pipe
   * feeds it). Read from the graph's derived state, never invented in the puzzle — the
   * validator cannot observe "when".
   */
  const structureComplete = (machineId: string): boolean => {
    const machine = graph.machineState(machineId);
    const definition = MACHINE_BY_ID.get(machineId);
    return (
      machine !== null &&
      definition !== undefined &&
      machine.outputs.length === definition.outputs.length
    );
  };
  /** One-way latch per machine: the props install once and stay usable for the session. */
  const installedRigs = new Set<string>();
  const syncStagedProps = (): void => {
    const newlyInstalled: Interactable[] = [];
    let installed = false;
    for (const rig of STAGED_RIGS) {
      if (installedRigs.has(rig.machineId) || !structureComplete(rig.machineId)) continue;
      installedRigs.add(rig.machineId);
      installed = true;
      newlyInstalled.push(...rig.interactables(true));
      gameLog(`[staged] ${rig.machineId} structure complete — priming lines are live`);
    }
    if (!installed) return;
    interaction.upsertInteractables([...hubTargets(), ...newlyInstalled]);
  };
  syncStagedProps();

  /**
   * The §28 forge press: one upgrade level, paid from the materials the branches granted.
   *
   * The order is the load-bearing part. `purchase` spends only when every kind is covered,
   * so a refusal must leave the world exactly as it was — no save, no prompt change, and a
   * toast that names the shortfall rather than a silent no-op. On success the level, the
   * derived effect, the prompt and the autosave all move together, which is what keeps
   * "materials are gone" and "the upgrade works" from ever disagreeing.
   */
  const forgeOnce = (savedAt: number): void => {
    const before = nextForgeOption();
    if (before === null) return;
    const result = upgrades.purchase(before.id, (costs) => {
      // Atomic over kinds: check them all, then spend them all (a two-kind cost must never
      // half-charge). The inventory owns the counts, so the check goes through it too.
      for (const cost of costs) {
        if (inventory.materialCount(cost.kind) < cost.amount) return false;
      }
      for (const cost of costs) inventory.spendMaterial(cost.kind, cost.amount);
      return true;
    });
    if (result !== 'Ok') {
      const short = (before.costs ?? [])
        .filter((cost) => inventory.materialCount(cost.kind) < cost.amount)
        .map((cost) => `${cost.kind} ×${cost.amount}`);
      hud.toast(
        short.length === 0
          ? `${before.title} cannot be forged (${result}).`
          : `Needs ${short.join(', ')} for ${before.title}.`,
        'warn'
      );
      return;
    }
    const level = upgrades.levelOf(before.id);
    gameLog(`[upgrade] ${before.id} → level ${level} (${upgrades.forgeOptions().length} still on the bench)`);
    hud.toast(`${before.title} forged — ${level}/${before.maxLevel}`, 'info');
    applyUpgrades();
    // Refresh hub targets so the prompt names the next upgrade (or says the bench is empty)
    // without dropping installed staged-rig interactables or runtime target mutations.
    lastForgeVerb = forgeVerb();
    interaction.upsertInteractables(hubTargets());
    const write = save.save('autosave', savedAt, saveWorldView, knownComponentIds);
    if (!write.ok) console.warn('[save] autosave failed:', write.failure);
    else gameLog('[save] autosave written (forge trigger)');
  };

  /** Same edge rule as the clue plates: the wake is reported once, then it stays quiet. */
  const reportedStagedWake = new Set<string>();
  /**
   * ADR-018: a recorded staged action gets a log line with its *meaning*, not just its
   * id. A priming line reports the machine's priming coverage (`x/y lines open`), and
   * the full set reports the wake (`primed — engage to activate`). The engage press
   * stays a quiet record: whether it witnessed the sequence is written in the puzzle's
   * state, which the feedback layer already reports. A save reload is quiet about
   * actions it already had (the boot `[staged]` line reports what is already known).
   */
  const stagedNote = (action: string): void => {
    for (const machine of MACHINE_DEFINITIONS) {
      const priming = machine.primingActions ?? [];
      if (priming.length === 0 || !priming.includes(action)) continue;
      const done = priming.filter((entry) => actions.has(entry));
      gameLog(`[staged] ${action} recorded — ${machine.id} priming ${done.length}/${priming.length}`);
      if (done.length === priming.length && !reportedStagedWake.has(machine.id)) {
        reportedStagedWake.add(machine.id);
        gameLog(`[staged] ${machine.id} primed — engage to activate`);
      }
    }
  };

  // §31.4 triggers, evaluated OUTSIDE the sim loop (never per frame): puzzle
  // completion → reward grant → autosave. The step result's puzzle events are
  // consumed here, where the composition root can reach the save layer.
  const knownComponentIds = content.registry.all.map((instance) => instance.id);

  /** PLAN T1.4: save on leaving (tab hidden / page closed). New Game sets the suppress flag. */
  let suppressLeaveSave = false;
  let lastLeaveSaveAt = Number.NEGATIVE_INFINITY;
  const saveOnLeave = (why: string): void => {
    if (suppressLeaveSave) return;
    const now = performance.now();
    if (now - lastLeaveSaveAt < 2000) return; // hide + pagehide fire together
    lastLeaveSaveAt = now;
    const write = save.save('autosave', Date.now(), saveWorldView, knownComponentIds);
    if (!write.ok) console.warn(`[save] ${why} save failed:`, write.failure);
  };
  const handlePuzzleEvents = (events: ReadonlyArray<PuzzleEvent>): void => {
    for (const outcome of rewards.consumePuzzleEvents(events)) {
      if (!outcome.applied) continue;
      // R-9 is reported, never silent; blueprint unlocks (§27.3) ride the grant.
      gameLog(
        `[reward] ${outcome.grantId} applied` +
          (outcome.blueprints.length > 0 ? ` (blueprints: ${outcome.blueprints.join(', ')})` : '') +
          (outcome.skipped.length > 0 ? ` skipped: ${outcome.skipped.join(', ')}` : '')
      );
      const write = save.save('autosave', Date.now(), saveWorldView, knownComponentIds);
      if (!write.ok) console.warn('[save] autosave failed:', write.failure);
      else gameLog('[save] autosave written (puzzle-completed trigger)');
    }
    // Completion is the only thing that moves branch/hub state, so progression is
    // re-derived here — where the §26 flow says the event is consumed — and nowhere
    // else. Branch completion and the hub stage are logs, not state to keep in sync.
    const before = progression.hubStage.id;
    syncProgression();
    // A branch completion can open the *next* branch (§6 beat 5): its puzzles unlock
    // here, the same event that unlocks the door (whose collider `refreshHubVisuals`
    // re-derives on the next presented frame).
    syncBranchAccess();
    const after = progression.hubStage;
    if (after.id !== before) {
      gameLog(`[progression] hub stage -> ${after.id} (${after.title})`);
    }
    for (const branch of BRANCH_DEFINITIONS) {
      const state = progression.branchState(branch.id);
      if (state === 'Complete') {
        gameLog(`[progression] branch ${branch.id} complete (${branch.title})`);
        if (!announcedBranches.has(branch.id)) {
          announcedBranches.add(branch.id);
          const story = storyFor(branch.id);
          if (story !== null) hud.toast(story, 'info');
          audio.play({ cue: 'act-complete', emitter: null });
          actBanner.push({
            eyebrow: 'LINE RESTORED',
            headline: `${branch.title} Complete`,
            detail: story ?? 'Check the compass ★/◆ for your next open wing.',
            tone: 'complete',
            durationMs: 5600
          });
        }
      }
    }
    // A branch completion can *wake* a clue plate (§6 beat 5) with no level edit: the
    // plate's enabled state is the same derived branch state the door reads.
    syncCluePlates(true);
    if (events.some((event) => event.type === 'PuzzleCompleted')) {
      refreshHubVisuals();
    }
    if (events.some((event) => event.type === 'PuzzleCompleted' && event.puzzleId === 'F1')) {
      if (pendingEndingDelay === null && endingScreen?.visible !== true) {
        pendingEndingDelay = 3;
      }
    }
  };

  const feedback = new FeedbackModel();
  const renderPort = new ThreeRenderer();
  // M10 (§32.2, ADR-011): audio is an L4 adapter beside the renderer, and it is
  // **optional** — `init()` reporting false (no Web Audio, refused context, hostile
  // implementation) leaves a fully playable silent game (EC-BRN-08), which is exactly why
  // the composer is handed the port instead of reaching for audio itself (§32.4 rule 1).
  const audio = new WebAudioBus();
  if (audio.init()) {
    gameLog(`[audio] ready (${audio.state}); waiting for a gesture (EC-BRN-08)`);
  } else {
    console.warn('[audio] unavailable in this browser — running silent (EC-BRN-08)');
  }

  // PLAN T6.4: settings persisted in localStorage, applied to input, camera, audio and CSS
  let settings = loadSettings();
  if (!hasStoredSettings()) {
    settings = { ...settings, reduceMotion: defaultReduceMotion(), uiScale: defaultUiScale() };
  }
  let worldReduceMotionSink: ((enabled: boolean) => void) | null = null;
  let hudReduceMotionSink: ((enabled: boolean) => void) | null = null;
  let latchByHandSink: ((enabled: boolean) => void) | null = null;
  const applySettings = (): void => {
    input.setLookScale(settings.sensitivity, settings.invertY);
    input.setToggles({ crouch: settings.crouchToggle, run: settings.runToggle });
    if (settings.bindings !== undefined) input.setBindings(settings.bindings);
    audio.setBusVolume('master', settings.volume);
    audio.setBusVolume('sfx', settings.effectsVolume);
    audio.setBusVolume('ui', settings.effectsVolume);
    audio.setBusVolume('ambience', settings.ambienceVolume);
    camera.setFov(settings.fov);
    worldReduceMotionSink?.(settings.reduceMotion);
    hudReduceMotionSink?.(settings.reduceMotion);
    renderPort.setReduceMotion?.(settings.reduceMotion);
    renderPort.setGraphicsQuality?.(settings.graphicsQuality);
    latchByHandSink?.(settings.latchByHand);
    document.documentElement.style.setProperty('--gw-ui-scale', String(settings.uiScale));
  };
  applySettings();

  const composer = new FeedbackComposer(renderPort, {}, audio);
  const feedbackView = buildFeedbackView(manipulation, snap, graph, content, () => player.snapshot().position);
  // §29.3's reveal timing (duration + cooldown) is presentation, so it lives in an L4
  // presenter next to the feedback composer — the composition adds no state owner.
  const scanner = new ScannerOverlay(renderPort);

  // --- HUD (M10, ARCH §33) ------------------------------------------------------
  // Read-model consumer + intent emitter (§33.2 rule 2): it renders a snapshot and
  // reports intents; the systems below own every decision those intents name.
  const hud = new Hud(hudRoot);
  hudReduceMotionSink = (enabled) => hud.setReducedMotion(enabled);
  hud.setReducedMotion(settings.reduceMotion);
  // Start explicitly holstered so v4's default `pistol-fitter` sits cleanly on the thigh drop
  // holster until the player draws a weapon (`KeyX` / `Digit1–5` / v4 drawer), matching
  // `WeaponSystem`'s initial `holstered = true` state with zero un-IK'd pistol pose on boot.
  let explicitLegacyHolster = GUNS_ENABLED;
  let lastV4OpenDoorsSig = '';
  const v4Enabled = new URLSearchParams(window.location.search).get('v4') !== '0';
  let v4Runtime: V4Runtime | null = null;
  v4Runtime = v4Enabled
    ? new V4Runtime({
        container: hudRoot,
        physics,
        getGearMountTarget: () => renderPort.getGearMountTarget(),
        onPauseReleaseLock: () => {
          inputSource.clearAll();
          inputSource.releasePointerLock();
        },
        onLegacyWeaponVisible: (visible) => {
          (renderPort as Partial<{ setLegacyWeaponVisible(v: boolean): void }>).setLegacyWeaponVisible?.(visible);
        },
        onWeaponSlotSelect: (slot) => {
          if (weapons === null || v4Runtime === null) return;
          syncLegacyWeaponToV4Slot(weapons, slot, v4Runtime.controller.loadout, LOADOUT);
          // If the selected v4 slot is empty or non-LOADOUT (e.g. `pistol-fitter`), keep
          // `explicitLegacyHolster = true` so it stays cleanly seated in the drop-leg holster
          // instead of entering a dead un-fireable state in `hand_r`.
          explicitLegacyHolster = weapons.holstered;
          if (weapons.holstered && slot === 'sidearm') {
            hud.toast('Sidearm holstered — press X or 1–5 to draw a primary weapon.', 'info');
          }
        }
      })
    : null;
  if (v4Runtime !== null) {
    (window as unknown as { __v4?: () => ReturnType<V4Runtime['debugState']> }).__v4 = () =>
      v4Runtime.debugState();
  }
  const announcedBranches = new Set<string>(
    BRANCH_DEFINITIONS.filter((branch) => progression.branchState(branch.id) === 'Complete').map((branch) => branch.id)
  );
  const onboardingEl = document.createElement('div');
  onboardingEl.className = 'gw-onboarding';
  onboardingEl.hidden = true;
  hudRoot.appendChild(onboardingEl);
  const bindingKeyLabel = (code: string): string =>
    code.startsWith('Key') ? code.slice(3) : code === 'ShiftLeft' ? 'Shift' : code;
  const onboardingKeys = () => {
    const b = input.bindingSnapshot;
    return {
      move: `${bindingKeyLabel(b.forward)} ${bindingKeyLabel(b.left)} ${bindingKeyLabel(b.back)} ${bindingKeyLabel(b.right)}`,
      grab: bindingKeyLabel(b.primary)
    };
  };
  let onboardingMovedMetres = 0;
  let onboardingStep: OnboardingStep =
    settings.tutorialDone || puzzleSystems.some((system) => system.state === 'Complete') ? 'done' : 'move';
  const renderOnboarding = (): void => {
    const text = promptFor(onboardingStep, onboardingKeys());
    onboardingEl.hidden = text === null;
    if (text !== null) onboardingEl.textContent = text;
  };
  renderOnboarding();
  if (!storage.isAvailable()) {
    hud.toast('Saving is off in this browser window. Progress is lost when you close it.', 'warn');
  } else if (storage.hasDamaged()) {
    hud.toast('Your saved game could not be read. A copy was kept.', 'warn');
  }

  // PLAN T7.2: an unexpected error is told to the player once (progress lives in the last save).
  let errorAnnounced = false;
  const announceError = (detail: unknown): void => {
    console.error('[error]', detail);
    if (errorAnnounced) return;
    errorAnnounced = true;
    hud.toast('Something went wrong. Your progress up to the last autosave is safe — reload the page if the game misbehaves.', 'error');
  };
  const handleWindowError = (event: ErrorEvent): void => announceError(event.error ?? event.message);
  const handleUnhandledRejection = (event: PromiseRejectionEvent): void => announceError(event.reason);
  window.addEventListener('error', handleWindowError);
  window.addEventListener('unhandledrejection', handleUnhandledRejection);

  // PLAN T1.2: a paused game shows why it is paused and resumes on a click.
  const pauseOverlay = new PauseOverlay(document.body, APP_VERSION);
  // PLAN T6.2: title screen shown at boot; ?skipTitle bypasses it for tests and automation.
  const skipTitle = new URLSearchParams(window.location.search).has('skipTitle');
  const titleScreen = skipTitle
    ? null
    : new TitleScreen(document.body, {
        hasSave: loaded.ok,
        controlsTable: buildControlsTable(document, controlRows()),
        version: APP_VERSION
      });
  let endingScreen: EndingScreen | null = null;
  let endingScreenPromise: Promise<EndingScreen> | null = null;
  let endingDisposed = false;
  const ensureEndingScreen = (): Promise<EndingScreen> => {
    if (endingScreen !== null) return Promise.resolve(endingScreen);
    if (endingScreenPromise === null) {
      endingScreenPromise = import('./presentation/ending-screen.ts').then((module) => {
        const screen = new module.EndingScreen(document.body);
        screen.onContinue(() => {
          screen.hide();
          document.body.dataset.screen = 'play';
          camera.setOrbitMode(null);
          compassBar.setVisible(true);
          missionTracker.setVisible(true);
          stancePill.setVisible(true);
          if (app.snapshot().lifecycle === 'paused') {
            inputSource.clearAll();
            app.resume('user');
          }
          canvas.focus({ preventScroll: true });
          void inputSource.requestPointerLock();
        });
        screen.onNewGame(() => startNewGame());
        if (endingDisposed) {
          screen.dispose();
        } else {
          endingScreen = screen;
        }
        return screen;
      });
    }
    return endingScreenPromise;
  };
  const compassBar = new CompassBar(document.body);
  const hintCard = new HintCard(document.body);
  const actBanner = new ActBanner(document.body);
  const missionTracker = new MissionTracker(document.body);
  const stancePill = new StancePill(document.body);
  if (titleScreen !== null) {
    document.body.dataset.screen = 'title';
    compassBar.setVisible(false);
    missionTracker.setVisible(false);
    stancePill.setVisible(false);
    camera.setOrbitMode({
      center: { x: 0, y: 3.9, z: 15.5 },
      radius: 6.8,
      height: 1.4,
      speed: 0.1,
      fov: 60,
      startAngle: Math.PI + 0.55
    });
  } else {
    document.body.dataset.screen = 'play';
    actBanner.push({
      eyebrow: 'SHIFT STARTED',
      headline: 'Wake the Great Regulator',
      detail: 'Follow the compass ◆ to parts and ◇ to matching sockets. Press H anytime for a hint.',
      tone: 'info',
      durationMs: 5200
    });
  }
  const actOfPuzzle = (puzzleId: string): string => {
    if (['P1', 'P2', 'P3', 'BM-1'].includes(puzzleId)) return 'Act 1 · Pressure Gallery';
    if (['B1', 'B2', 'B3', 'BM-2'].includes(puzzleId)) return 'Act 2 · Thermal Line';
    if (['C1', 'C2', 'C3', 'CM-3'].includes(puzzleId)) return 'Act 2 · Great Crucible';
    if (['W1', 'W2', 'W3'].includes(puzzleId)) return 'Act 3 · Regulator Works';
    return 'Finale · Regulator Drive';
  };
  const showHintCardFor = (puzzleId: string, level: number): void => {
    const def = PUZZLE_BY_ID.get(puzzleId);
    const activePuzzle = puzzleSystemById.get(puzzleId);
    const goalText = def?.title ? `Restore ${def.title}` : 'Restore this machine';
    const tier = Math.max(1, Math.min(3, level));
    const reasonCode = activePuzzle?.reasonCodes[0];
    const hintText =
      tier === 1
        ? reasonCode !== undefined
          ? requirementText(puzzleId, reasonCode)
          : (HINT_LEVEL_DEFINITIONS[1]?.description ?? 'Look for loose parts and matching open sockets.')
        : tier === 2
          ? (HINT_LEVEL_DEFINITIONS[3]?.description ?? 'Use the scanner to inspect the failed requirement path.')
          : (conceptualHintFor(puzzleId) ??
            HINT_LEVEL_DEFINITIONS[4]?.description ??
            'Trace the drive from source to outlet.');
    hintCard.show({
      actLabel: actOfPuzzle(puzzleId),
      puzzleTitle: def?.title ?? puzzleId,
      tier,
      maxTier: 3,
      goalText,
      hintText,
      hintKey: input.bindingSnapshot.hint.replace(/^Key|^Digit/, ''),
      grabKey: input.bindingSnapshot.primary.replace(/^Key|^Digit/, '')
    });
  };
  let footstepDist = 0;
  let lastGroundedForAudio = true;
  let lastStanceKey = 'stand';
  let lastWaypointUpdateAt = 0;
  let lastPowerFlowDerived: typeof graph.derived | null = null;
  let lastAudioLoopDerived: typeof graph.derived | null = null;
  let pendingEndingDelay: number | null = null;
  const showEndingScreen = (): void => {
    const hintsAsked = hints.snapshot().reduce((sum, row) => sum + row.requests, 0);
    const machinesRestored = puzzleSystems.filter((system) => system.state === 'Complete').length;
    document.body.dataset.screen = 'ending';
    compassBar.setVisible(false);
    missionTracker.setVisible(false);
    stancePill.setVisible(false);
    hintCard.hide();
    camera.setOrbitMode({
      center: { x: 0, y: 3.9, z: 15.5 },
      radius: 7.0,
      height: 1.5,
      speed: 0.18,
      fov: 60,
      startAngle: Math.PI - 0.55
    });
    void ensureEndingScreen().then((screen) => {
      if (endingDisposed) return;
      screen.show({ playtimeSec: save.playtimeSec, hintsAsked, machinesRestored });
    });
  };

  const startNewGame = (): void => {
    suppressLeaveSave = true;
    save.newGame();
    window.location.reload();
  };
  /** Why the *next* pause happens (set just before requesting it); focus loss is read from the lifecycle reason. */
  let pendingPauseCause: PauseCause = 'user';
  /** When the last pause began (ms): an Esc arriving right after a capture-loss pause must not undo it. */
  let lastPauseAt = Number.NEGATIVE_INFINITY;

  /**
   * Resolve one reveal id to world space. Only the composition can do this (§29.3's
   * "labels from data" + §12.2's "placement is not here"): a socket's pose is level data,
   * a component's is the SM's live pose, and its extents are its authored definition.
   * An id with no placement resolves to null and is skipped — a reveal is presentation
   * and must degrade, never throw.
   */
  const scannerPointOf = (
    kind: 'component' | 'socket',
    id: string
  ): { readonly center: Vec3; readonly halfExtents: Vec3 } | null => {
    if (kind === 'socket') {
      const socket = resolvedSocketById.get(id);
      return socket === undefined
        ? null
        : { center: socket.instance.pose.center, halfExtents: socket.instance.halfExtents };
    }
    const pose = feedbackView.poseOf(id);
    const definition = content.registry.definitionFor(id);
    if (pose === null || definition === null) return null;
    return { center: pose.center, halfExtents: definition.halfExtents };
  };

  /** The reveal, resolved for the renderer: targets in world space plus the flow route. */
  const scannerSpecFor = (puzzle: PuzzleSystem, reveal: ScannerReveal): ScannerSpec => {
    const targets: ScannerOverlayTargetState[] = [];
    for (const target of reveal.targets) {
      const point = scannerPointOf(target.kind, target.id);
      if (point === null) continue;
      targets.push({
        id: target.id,
        kind: target.kind,
        role: target.role,
        center: point.center,
        halfExtents: point.halfExtents
      });
    }
    const route: Vec3[] = [];
    for (const nodeId of reveal.route) {
      const separator = nodeId.indexOf(':');
      if (separator < 0) continue;
      const prefix = nodeId.slice(0, separator);
      if (prefix !== 'component' && prefix !== 'socket') continue;
      const point = scannerPointOf(prefix, nodeId.slice(separator + 1));
      if (point !== null) route.push(point.center);
    }
    return { text: requirementText(puzzle.puzzleId, reveal.requirementId), targets, route };
  };

  /**
   * The scanner intent, answered here (§29.2: "explicit request … always responds
   * immediately"). Every refusal is spoken, because the alternative — a click that does
   * nothing — is indistinguishable from a broken button.
   */
  const scannerRequest = (puzzle: PuzzleSystem | null): void => {
    // §27.3: without the blueprint there is no capability. The HUD's button is disabled,
    // so this is the honest answer to a programmatic request, not a player-facing path.
    if (!inventory.hasBlueprint(SCANNER_BLUEPRINT)) return;
    if (puzzle === null) {
      hud.toast('No machine in view — stand at a puzzle to scan it.', 'info');
      return;
    }
    const reasonCode = puzzle.reasonCodes[0];
    const requirement = reasonCode === undefined ? undefined : REQUIREMENT_BY_ID.get(reasonCode);
    if (reasonCode === undefined || requirement === undefined) {
      // No failed requirement: the machine is either running or not yet evaluated. The
      // scanner reveals *failures* (§29.3), so there is nothing honest to highlight.
      hud.toast('Nothing to scan — this machine has no outstanding requirement.', 'info');
      return;
    }
    const reveal = scannerRevealFor(requirement, content, graph);
    if (!scanner.request(scannerSpecFor(puzzle, reveal))) {
      hud.toast('The scanner is still recharging.', 'warn');
      return;
    }
    // Reported like every other capability use (the HUD line carries the words, so this
    // is the log of *what* was revealed rather than a second copy of the label).
    gameLog(
      `[scanner] ${reveal.requirementId}: ${reveal.targets.length} target(s)` +
        (reveal.route.length > 1 ? `, route ${reveal.route.join(' -> ')}` : '')
    );
  };

  // --- Weapons (weapons pass, 16/10/2026) ---------------------------------------
  //
  // Weapons are **on by default** (the project owner asked for shooting); `?guns=0` restores
  // the pre-pass game exactly — no weapon system composed, no drawn weapon, no HUD block (the
  // block hides itself and the reticle keeps its authored size). One flag, read once, and
  // nothing downstream branches on it again.
  //
  // The weapon system is L2 *runtime* state: nothing it holds is saved, and nothing it does
  // can reach the machine graph (SHOOTING-MECHANIC §5.1 — a shot produces an impact event and
  // no progression).
  const weapons = GUNS_ENABLED
    ? new WeaponSystem(physics, WEAPON_DEFINITIONS, [...LOADOUT], {}, { canHolster: true })
    : null;
  const weaponEffects = weapons === null ? null : new WeaponEffects(renderPort);

  /**
   * Where the drawn weapon is and what it is aimed along, from the stance and the camera's aim
   * line **only** (`core/weapon-mount.ts`).
   *
   * This used to take its origin from `characterFacts().handR` — the rendered right hand — on
   * every fixed step, which closed a loop (muzzle → grip target → hand → next muzzle). The arm
   * chased its own output forward until the reach clamp locked it straight, and grip wobble
   * re-steered the gun. A simulated weapon must not read a rendered one; the drawn mesh is put
   * on this same muzzle by `setWeaponView`, so the picture still shares one point with the shot.
   *
   * Scratch object: this runs on the fixed step, so it must allocate nothing.
   */
  const weaponMountScratch = createWeaponMount();
  /** The presentation mount: same maths, the interpolated stance the body is drawn with. */
  const presentMountScratch = createWeaponMount();
  const presentStance = {
    position: { x: 0, y: 0, z: 0 },
    facingYaw: 0,
    crouched: false,
    prone: false,
    weaponHeight: DEFAULT_PLAYER_TUNING.capsule.height - 0.28,
    sideOffset: WEAPON_SIDE_OFFSET
  };
  const weaponSimStanceScratch = {
    position: { x: 0, y: 0, z: 0 },
    facingYaw: 0,
    crouched: false,
    prone: false,
    weaponHeight: DEFAULT_PLAYER_TUNING.capsule.height - 0.28,
    sideOffset: WEAPON_SIDE_OFFSET
  };
  const resolveWeaponMount = (request: WeaponMountRequest): WeaponMount => {
    const activeId = weapons !== null && !weapons.holstered ? weapons.snapshot().weaponId : null;
    const spec = weaponGripSpecOf(activeId);
    const stance = weaponSimStanceScratch;
    stance.position.x = request.player.position.x;
    stance.position.y = request.player.position.y;
    stance.position.z = request.player.position.z;
    stance.facingYaw = request.player.facingYaw;
    stance.crouched = request.player.crouched;
    stance.prone = request.player.prone === true;
    stance.weaponHeight =
      request.player.weaponHeight ?? DEFAULT_PLAYER_TUNING.capsule.height - 0.28;
    stance.sideOffset =
      spec !== null ? spec.sideOffset + spec.adsSideOffset * lastWeaponAdsBlend : WEAPON_SIDE_OFFSET;
    return resolveWeaponMountCore(request.camera, stance, weaponMountScratch);
  };

  /**
   * The weapon block's read model (§33.2 rule 2: the HUD is handed values, never systems).
   * `notice` is the last step's *refusal*, held for a beat so a dry trigger is said rather
   * than flashed past on the one frame it happened.
   */
  const weaponNotice: { text: string | null; remaining: number } = { text: null, remaining: 0 };
  const WEAPON_NOTICE_SECONDS = 1.4;
  const weaponReadModel = (): HudWeaponView | null => {
    if (weapons === null || weapons.holstered || manipulation.isHolding) return null;
    const view = weapons.snapshot();
    return {
      name: view.name,
      classLabel: view.classLabel,
      magazine: view.magazine,
      magazineSize: view.magazineSize,
      reserve: view.reserve,
      fireModeLabel: view.fireModeLabel,
      canCycleFireMode: view.canCycleFireMode,
      activeSlot: view.activeSlot,
      slotNames: view.slotNames,
      reloading: view.reloading,
      reloadProgress: view.reloadProgress,
      adsBlend: view.adsBlend,
      spread: view.spread,
      canFire: view.canFire,
      notice: weaponNotice.remaining > 0 ? weaponNotice.text : null,
      scope: view.scope,
      scopeActive: view.scopeActive,
      holdingBreath: view.holdingBreath,
      magMod: view.magMod,
      meleeActive: view.meleeActive,
      hitMarker: hitMarkerRemaining > 0 ? Math.min(1, hitMarkerRemaining / 0.22) : 0
    };
  };

  const hudRendered = buildHudRenderer({
    hud,
    hints,
    interaction,
    manipulation,
    snap,
    graph,
    content,
    input,
    puzzleSystems,
    inventory,
    playerPosition: () => player.snapshot().position,
    isPuzzleComplete: (puzzleId) => puzzleSystemById.get(puzzleId)?.state === 'Complete',
    discoveredClueIds: () => progression.discoveredClueIds,
    // Only upgrades the player has forged appear: the panel grows with the save, it never
    // advertises the system before the first forge (and the forge's own verb covers the rest).
    forgedUpgrades: () =>
      upgrades.all.flatMap((definition) => {
        const level = upgrades.levelOf(definition.id);
        return level > 0
          ? [{ id: definition.id, title: definition.title, level, maxLevel: definition.maxLevel }]
          : [];
      }),
    hasScannerBlueprint: () => inventory.hasBlueprint(SCANNER_BLUEPRINT),
    scannerState: () => scanner.state,
    scannerText: () => scanner.text,
    scannerRequest,
    // One-shot pointer/entry line (Bug 21): cleared on first capture, named on refusal.
    entryPointer: () => {
      if (lockState.captured) return null;
      // "Unavailable" wording only while the browser has never granted a capture.
      return { pointerLocked: false, pointerLockUnavailable: lockState.lastError !== null && !lockState.everCaptured };
    },
    weaponView: weaponReadModel
  });

  // The hub's static geometry is a pure function of progression (§26: hub visuals only
  // *read* it), so the whole world is one list that can be rebuilt when a stage lands.
  // ADR-018: BM-1's staged props join that list as a pure function of the action log —
  // a prop whose action is logged is drawn lit, so the render cannot disagree with
  // validation (both read the same log).
  /** Mean socket position of each puzzle's activation machine (shared by objective picker + lamps). */
  const lampSpots: ReadonlyArray<{ readonly puzzleId: string; readonly x: number; readonly z: number }> = (() => {
    const sums = new Map<string, { x: number; z: number; count: number }>();
    for (const socket of content.sockets) {
      const machineId = machineOfSocket.get(socket.id);
      if (machineId === undefined) continue;
      const entry = sums.get(machineId) ?? { x: 0, z: 0, count: 0 };
      entry.x += socket.pose.center.x;
      entry.z += socket.pose.center.z;
      entry.count += 1;
      sums.set(machineId, entry);
    }
    const result: Array<{ readonly puzzleId: string; readonly x: number; readonly z: number }> = [];
    for (const definition of PUZZLE_DEFINITIONS) {
      if (definition.activation.kind !== 'machineRunning') continue;
      const entry = sums.get(definition.activation.machineId);
      if (entry === undefined || entry.count === 0) continue;
      result.push({ puzzleId: definition.id, x: entry.x / entry.count, z: entry.z / entry.count });
    }
    return result;
  })();
  const isPuzzleDone = (puzzleId: string): boolean =>
    puzzleSystemById.get(puzzleId)?.state === 'Complete';
  const machineEmitterOf = new Map<string, Vec3>();
  for (const socket of content.sockets) {
    const machineId = machineOfSocket.get(socket.id);
    if (machineId !== undefined && !machineEmitterOf.has(machineId)) {
      machineEmitterOf.set(machineId, socket.pose.center);
    }
  }
  let lastLoopIds = '';
  const worldMeshes = (): ReadonlyArray<LabWorldMesh> => {
    const hub = hubMeshes(branchStateOf, progression.hubStageIndex, (clueId) => progression.hasClue(clueId));
    const hubFinal = isPuzzleDone('F1')
      ? hub.map((mesh) => (mesh.model === 'regulator-column' ? { ...mesh, color: 0xffe29a } : mesh))
      : hub;
    return [
      ...SHIPPED_WORLD.meshes,
      ...hubFinal,
      // §28: the forge is a fitting on the Regulator, not a separate prop — it draws with the
      // hub's own geometry so a stage change cannot leave the machine looking forge-less.
      ...forgeMeshes(),
      ...STAGED_RIGS.flatMap((rig) => rig.meshes((actionId) => actions.has(actionId))),
      ...leverMeshes(allLevers, (id) => switches.isOn(id)),
      ...w3CageBoxes(w3CageOpen()).meshes,
      ...lampMeshes(lampSpots, isPuzzleDone)
    ];
  };
  /**
   * The world is rebuilt when any of its inputs moves: the hub stage (§26), the staged
   * action log (ADR-018), door states, or discovered clues. One composite key keeps the
   * per-frame comparison free and `setLabWorld` idempotent (§35.3).
   */
  let renderedVisualKey = '';
  const refreshHubVisuals = (): void => {
    const completed = puzzleSystems
      .filter((system) => system.state === 'Complete')
      .map((system) => system.puzzleId)
      .join(',');
    const key = `${hubVisualKey(
      branchStateOf,
      progression.hubStageIndex,
      actions.version,
      (clueId) => progression.hasClue(clueId)
    )}|${completed}|sw:${switches.version}`;
    if (renderedVisualKey === key) return;
    renderedVisualKey = key;
    renderPort.setLabWorld(worldMeshes());
    v4Runtime?.setExternalOpenDoors(
      HUB_DOORS.filter((d) => progression.canEnter(d.branchId)).map((d) => d.id)
    );
    // Re-derive the blockers too: `hubColliders` is the AccessGate in collider form, and
    // a door that opened must stop blocking in the same breath it stops being drawn.
    physics.setStaticColliders([
      ...SHIPPED_WORLD.colliders,
      ...hubColliders(branchStateOf),
      ...leverColliders(allLevers),
      ...w3CageBoxes(w3CageOpen()).colliders,
      ...destructibles.activeColliders()
    ]);
  };

  const appRef: { current: App | null } = { current: null };
  const lockState = {
    captured: false,
    /** True once the browser granted a capture this session. */
    everCaptured: false,
    /** Last refusal reason, cleared by a later grant. */
    lastError: null as string | null,
    /** The refusal toast is shown once per session; requests continue on every click. */
    refusalAnnounced: false
  };
  const inputSource = new DomInputSource({
    keyTarget: window,
    mouseTarget: canvas,
    lockTarget: canvas,
    onPointerLockChange: (locked) => {
      if (locked) {
        lockState.captured = true;
        lockState.everCaptured = true;
        lockState.lastError = null;
        return;
      }
      lockState.captured = false;
      inputSource.clearAll();
      // Losing the capture mid-play (Esc, alt-tab) pauses, like every mouse-look game;
      // the overlay's click then resumes *and* re-captures (a click is a user gesture).
      if (appRef.current?.snapshot().lifecycle === 'running') {
        pendingPauseCause = 'pointer';
        appRef.current.requestPause('user');
      }
    },
    onPointerLockError: (reason) => {
      lockState.lastError = reason;
      if (lockState.refusalAnnounced) return;
      lockState.refusalAnnounced = true;
      hud.toast(`Mouse capture unavailable (${reason}) — look still works over the canvas.`, 'warn');
      gameLog(`[input] pointer lock refused (${reason}) — raw mouse deltas only`);
    }
  });
  inputSource.clearAll(); // Construction-time callbacks may have primed an edge.
  const syncLatchInteractables = (enabled: boolean): void => {
    const entries = SHIPPED_LATCHES.map((latch) => ({
      id: latch.id,
      kind: 'prop' as const,
      label: 'Cage latch',
      verb: 'Release',
      enabled: enabled && !actions.has(latch.id),
      contexts: ['Exploration'] as const,
      min: {
        x: latch.hitVolume.min.x,
        y: Math.min(latch.hitVolume.min.y, 1.2),
        z: latch.hitVolume.min.z
      },
      max: { ...latch.hitVolume.max }
    }));
    // Use latchInteractables for closed latches when enabled; disable any open/off ones.
    const active = new Set(latchInteractables(SHIPPED_LATCHES, (id) => !enabled || actions.has(id)).map((e) => e.id));
    interaction.upsertInteractables(entries.map((entry) => ({ ...entry, enabled: active.has(entry.id) })));
  };
  latchByHandSink = syncLatchInteractables;
  syncLatchInteractables(settings.latchByHand);
  const world = new PhaseWorld({
    input,
    player,
    camera,
    interaction,
    manipulation,
    snap,
    graph,
    puzzles: puzzleSystems,
    feedback,
    // ADR-018: the world watches the log's version, so a staged action evaluates the
    // puzzle SMs in the *same fixed step* it is recorded — never a frame late.
    stagedVersion: () => actions.version + switches.version,
    // Weapons (16/10/2026): `undefined` when `?guns=0`, which keeps the pre-pass step
    // result (`weapon: null`) and the pre-pass camera behaviour byte for byte.
    weapons: weapons ?? undefined,
    weaponMount: resolveWeaponMount,
    rangeTargets:
      weapons === null
        ? undefined
        : [...SHIPPED_RANGE_HIT_VOLUMES, ...SHIPPED_LATCHES.map((latch) => latch.hitVolume)],
    destructibleTargets: weapons === null ? undefined : () => destructibles.hitVolumes(),
    // §28: a carried part moves at the upgraded rate. Pass the base carry scale (0.6 / 0.85)
    // so `UpgradeSystem.valueOf` lifts it before clamping at 1.0 instead of clamping 1.12 -> 1.
    carrySpeedScale: (base) => upgrades.valueOf('carrySpeedScale', base)
  });
  worldReduceMotionSink = (enabled) => world.setReduceMotion(enabled);
  world.setReduceMotion(settings.reduceMotion);

  /**
   * PLAN T2.2 render interpolation memory (presentation only): the player pose and the
   * camera anchor as they were *before* the most recent fixed step. Zero-alloc scratch buffers.
   */
  const interp = {
    primed: false,
    player: { x: 0, y: 0, z: 0 },
    facingYaw: 0,
    weaponHeight: 1.42,
    horizontalSpeed: 0,
    moveLocalX: 0,
    moveLocalZ: 0,
    turnRate: 0,
    accelBankX: 0,
    accelBankZ: 0,
    landDip: 0,
    adsBlend: 0,
    anchor: { x: 0, y: 0, z: 0 }
  };
  const makePlayerScratch = () => ({
    position: { x: 0, y: 0, z: 0 },
    velocity: { x: 0, y: 0, z: 0 },
    facingYaw: 0,
    grounded: false,
    groundY: 0,
    speed: 0,
    horizontalSpeed: 0,
    moveLocalX: 0,
    moveLocalZ: 0,
    verticalVelocity: 0,
    airTime: 0,
    jumpPhase: 'none' as 'none' | 'takeoff' | 'apex' | 'fall' | 'land',
    stance: 'stand' as 'stand' | 'crouch' | 'prone',
    stanceBlend: 1,
    eyeHeight: 1.44,
    weaponHeight: 1.42,
    turnRate: 0,
    accelBankX: 0,
    accelBankZ: 0,
    crouched: false,
    prone: false,
    vaulting: false,
    landDip: 0,
    walkSpeed: DEFAULT_PLAYER_TUNING.walkSpeed
  });
  const playerBeforeScratch = makePlayerScratch();
  const playerNowScratch = makePlayerScratch();
  const cameraBeforeScratch = { eye: { x: 0, y: 0, z: 0 }, target: { x: 0, y: 0, z: 0 }, fov: 60, roll: 0 };
  const cameraNowScratch = { eye: { x: 0, y: 0, z: 0 }, target: { x: 0, y: 0, z: 0 }, fov: 60, roll: 0 };
  const previewPoseOut = { eye: { x: 0, y: 0, z: 0 }, target: { x: 0, y: 0, z: 0 }, fov: 60, roll: 0 };
  const presentAimScratch = { eye: { x: 0, y: 0, z: 0 }, target: { x: 0, y: 0, z: 0 } };
  const interpAnchorOut = { x: 0, y: 0, z: 0 };
  const interpMarkerOut = { x: 0, y: 0, z: 0 };
  const footGroundScratch: { left: number | null; right: number | null } = { left: null, right: null };
  const focusMarkerScratch = {
    id: '',
    kind: '',
    verb: '',
    point: { x: 0, y: 0, z: 0 }
  };
  const heldHalfExtentsScratch = { x: 0, y: 0, z: 0 };
  type HandAction =
    | 'none'
    | 'reach'
    | 'grab'
    | 'carry'
    | 'rotate'
    | 'snap-preview'
    | 'attach'
    | 'detach'
    | 'release'
    | 'interact';
  type HeldShape = 'box' | 'gear' | 'valve' | 'pipe' | 'cylinder' | 'plate' | 'generic';
  const heldShapeOfVisual = (visual: string): HeldShape => {
    if (visual.startsWith('gear')) return 'gear';
    if (visual.startsWith('valve')) return 'valve';
    if (visual === 'pipe') return 'pipe';
    if (visual.includes('plate')) return 'plate';
    return 'box';
  };
  let handAction: HandAction = 'none';
  let handActionElapsed = 0;
  let handActionDuration = 0.25;
  let handActionOneShot = false;
  let triggerPull = 0;
  let sprintingState = false;
  const triggerHandAction = (next: HandAction, duration: number, oneShot: boolean): void => {
    handAction = next;
    handActionElapsed = 0;
    handActionDuration = duration;
    handActionOneShot = oneShot;
  };
  const playerMarkerScratch: {
    position: Vec3;
    facingYaw: number;
    grounded: boolean;
    footGroundY: { left: number | null; right: number | null };
    speed: number;
    horizontalSpeed: number;
    moveLocalX: number;
    moveLocalZ: number;
    verticalVelocity: number;
    airTime: number;
    stance: 'stand' | 'crouch' | 'prone';
    stanceBlend: number;
    freeLookYaw: number;
    freeLookPitch: number;
    turnRate: number;
    accelBankX: number;
    accelBankZ: number;
    reloading: boolean;
    reloadProgress: number;
    firing: boolean;
    adsBlend: number;
    meleeProgress: number;
    scoped: boolean;
    frameDelta: number;
    walkSpeed: number;
    runSpeed: number;
    crouched: boolean;
    prone: boolean;
    sprinting: boolean;
    lean: number;
    vaulting: boolean;
    landDip: number;
    handAction: HandAction;
    handActionProgress: number;
    triggerPull: number;
    weaponId: string | undefined;
    heldHalfExtents: Vec3 | undefined;
    heldYaw: number | undefined;
    heldShape: HeldShape | undefined;
  } = {
    position: interpMarkerOut,
    facingYaw: 0,
    grounded: false,
    footGroundY: footGroundScratch,
    speed: 0,
    horizontalSpeed: 0,
    moveLocalX: 0,
    moveLocalZ: 0,
    verticalVelocity: 0,
    airTime: 0,
    stance: 'stand',
    stanceBlend: 1,
    freeLookYaw: 0,
    freeLookPitch: 0,
    turnRate: 0,
    accelBankX: 0,
    accelBankZ: 0,
    reloading: false,
    reloadProgress: 0,
    firing: false,
    adsBlend: 0,
    meleeProgress: 0,
    scoped: false,
    frameDelta: DEFAULT_LOOP_CONFIG.fixedDt,
    walkSpeed: DEFAULT_PLAYER_TUNING.walkSpeed,
    runSpeed: DEFAULT_PLAYER_TUNING.runSpeed,
    crouched: false,
    prone: false,
    sprinting: false,
    lean: 0,
    vaulting: false,
    landDip: 0,
    handAction: 'none',
    handActionProgress: 0,
    triggerPull: 0,
    weaponId: undefined,
    heldHalfExtents: undefined,
    heldYaw: undefined,
    heldShape: undefined
  };
  let lastHudRenderAt = 0;
  let hudDirty = true;
  let lastHudFocusId: string | null = null;
  let lastHudFocusVerb: string | null = null;
  let lastHudHeldId: string | null = null;
  let lastHudCandidateId: string | null = null;
  let lastHudManipState = manipulation.state;
  let lastHudHitMarkerActive = false;
  let lastHudScopeActive = false;
  let lastHudWeaponNotice = false;
  let lastWeaponFiring = false;
  let lastWeaponReloading = false;
  let lastWeaponReloadProgress = 0;
  let lastWeaponAdsBlend = 0;
  let lastMeleeProgress = 0;
  let lastScoped = false;
  let hitMarkerRemaining = 0;
  const lerpVecInto = (a: Vec3, b: Vec3, t: number, out: Vec3): Vec3 => {
    out.x = lerp(a.x, b.x, t);
    out.y = lerp(a.y, b.y, t);
    out.z = lerp(a.z, b.z, t);
    return out;
  };

  /**
   * Pooled socket-marker states (PLAN T3.3): rewritten in place every frame.
   *
   * The *drawn* slot is the footprint of the part its definition accepts (plus a small
   * clearance), not the level's generous trigger volume: a pipe port used to be drawn as an
   * 0.8 m cube regardless of the valve that goes in it. The trigger volume the snap query uses is
   * untouched — it lives on `socket.instance.halfExtents` and never reaches the renderer.
   */
  const markerShapeOf = (tags: ReadonlyArray<string>): 'gear' | 'pipe' | 'plate' | 'crate' => {
    const first = tags[0];
    if (first === 'gear' || first === 'pipe' || first === 'plate') return first;
    return 'crate';
  };
  const snapMarkerStates = resolvedSockets.map((socket) => ({
    socketId: socket.instance.id,
    center: socket.instance.pose.center,
    halfExtents: acceptedFootprint(socket.definition.accepts) ?? socket.instance.halfExtents,
    state: 'available' as 'available' | 'preview' | 'occupied',
    shape: markerShapeOf(socket.definition.accepts)
  }));

  let disarmPauseNewGame: () => void = () => {};
  const app: App = createApp({
    canvas,
    renderPort,
    initialViewport: {
      width: window.innerWidth || 1,
      height: window.innerHeight || 1,
      pixelRatio: window.devicePixelRatio || 1
    },
    overlay,
    world: {
      sample: () => inputSource.sample(),
      step: (dt, raw) => {
        const playerBefore = player.snapshotInto(playerBeforeScratch);
        const cameraBefore = camera.snapshotInto(cameraBeforeScratch);
        interp.player.x = playerBefore.position.x;
        interp.player.y = playerBefore.position.y;
        interp.player.z = playerBefore.position.z;
        interp.facingYaw = playerBefore.facingYaw;
        interp.weaponHeight = playerBefore.weaponHeight;
        interp.horizontalSpeed = playerBefore.horizontalSpeed;
        interp.moveLocalX = playerBefore.moveLocalX;
        interp.moveLocalZ = playerBefore.moveLocalZ;
        interp.turnRate = playerBefore.turnRate;
        interp.accelBankX = playerBefore.accelBankX;
        interp.accelBankZ = playerBefore.accelBankZ;
        interp.landDip = playerBefore.landDip;
        interp.adsBlend = lastWeaponAdsBlend;
        interp.anchor.x = cameraBefore.target.x;
        interp.anchor.y = cameraBefore.target.y;
        interp.anchor.z = cameraBefore.target.z;
        interp.primed = true;
        const wasLegacyHolstered = weapons !== null ? weapons.holstered : true;
        const result = world.step(dt, raw);
        // Hysteretic sprint state (enter > 5.0 m/s, exit < 4.2 m/s) prevents flicker at 4.5.
        if (!result.actions.run || result.player.crouched || result.player.prone) {
          sprintingState = false;
        } else if (sprintingState) {
          sprintingState = result.player.horizontalSpeed >= 4.2;
        } else {
          sprintingState = result.player.horizontalSpeed > 5.0;
        }
        // Drive articulated hand/finger prehension edges from ManipulationEvent.
        const manipEvents = result.manipulation?.events;
        if (manipEvents !== undefined) {
          for (let i = 0; i < manipEvents.length; i += 1) {
            const ev = manipEvents[i]!;
            switch (ev.type) {
              case 'FocusAcquired':
                if (!manipulation.isHolding) triggerHandAction('reach', 0.28, false);
                break;
              case 'FocusLost':
                if (!manipulation.isHolding && handAction === 'reach') {
                  handAction = 'none';
                  handActionElapsed = 0;
                  handActionOneShot = false;
                }
                break;
              case 'GrabArmed':
                triggerHandAction('grab', 0.22, true);
                break;
              case 'Grabbed':
                triggerHandAction('carry', 0.3, false);
                break;
              case 'RotationStarted':
                triggerHandAction('rotate', 0.25, false);
                break;
              case 'RotationConfirmed':
              case 'RotationRolledBack':
              case 'SnapCandidateCleared':
                if (manipulation.isHolding) triggerHandAction('carry', 0.2, false);
                break;
              case 'SnapCandidateChanged':
                triggerHandAction('snap-preview', 0.22, false);
                break;
              case 'Attached':
                triggerHandAction('attach', 0.32, true);
                break;
              case 'Detached':
                triggerHandAction('detach', 0.32, true);
                break;
              case 'Released':
              case 'Cancelled':
              case 'SoftDetached':
                triggerHandAction('release', 0.26, true);
                break;
            }
          }
        }
        handActionElapsed += dt;
        if (handActionOneShot && handActionElapsed >= handActionDuration) {
          handActionOneShot = false;
          if (manipulation.isHolding) {
            handAction = 'carry';
            handActionDuration = 0.25;
            handActionElapsed = handActionDuration;
          } else if (interaction.focus !== null) {
            handAction = 'reach';
            handActionDuration = 0.28;
            handActionElapsed = 0;
          } else {
            handAction = 'none';
            handActionElapsed = 0;
          }
        }
        if (weapons !== null) {
          if (!weapons.holstered) {
            explicitLegacyHolster = false;
          } else if (!wasLegacyHolstered && result.actions.weaponSlot !== null) {
            explicitLegacyHolster = true;
          }
        }
        if (result.weapon !== null) {
          lastWeaponFiring = result.weapon.shots.length > 0;
          lastWeaponReloading = result.weapon.view.reloading;
          lastWeaponReloadProgress = result.weapon.view.reloadProgress;
          lastWeaponAdsBlend = result.weapon.view.adsBlend;
          lastMeleeProgress = result.weapon.view.meleeProgress ?? 0;
          lastScoped = result.weapon.view.scopeActive === true;
          if (result.weapon.scopeChanged != null) {
            audio.play({ cue: 'scope-toggle', emitter: null });
            hud.toast(`Scope: ${SCOPE_SPECS[result.weapon.scopeChanged].label}`, 'info');
            hudDirty = true;
          }
          if (result.weapon.magModChanged != null) {
            hud.toast(`Magazine: ${MAG_MOD_SPECS[result.weapon.magModChanged].label}`, 'info');
            hudDirty = true;
          }
          if (result.weapon.meleeStarted === true) {
            audio.play({ cue: 'knife-slash', emitter: null });
            hudDirty = true;
          }
          if (result.weapon.shots.length > 0) {
            hudDirty = true;
          }
        } else {
          lastWeaponFiring = false;
          lastWeaponReloading = false;
          lastWeaponReloadProgress = 0;
          lastWeaponAdsBlend = 0;
          lastMeleeProgress = 0;
          lastScoped = false;
        }
        if (!manipulation.isHolding && result.weapon !== null && result.weapon.shots.length > 0) {
          triggerPull = 1;
        } else if (!manipulation.isHolding && result.actions.fireHeld && !lastWeaponReloading) {
          triggerPull = Math.min(1, triggerPull + dt * 10);
        } else {
          triggerPull *= Math.exp(-dt * 18);
          if (triggerPull < 0.01) triggerPull = 0;
        }
        if (hitMarkerRemaining > 0) hitMarkerRemaining = Math.max(0, hitMarkerRemaining - dt);
        save.addPlaytime(dt);
        if (onboardingStep !== 'done') {
          const moved = Math.hypot(
            result.player.position.x - playerBefore.position.x,
            result.player.position.z - playerBefore.position.z
          );
          if (Number.isFinite(moved) && moved < 2) onboardingMovedMetres += moved;
          const fittedCount = manipulation.snapshots().filter((entry) => graph.attachmentOf(entry.id) !== null).length;
          const next = nextStep(onboardingStep, {
            movedMetres: onboardingMovedMetres,
            holding: manipulation.isHolding,
            fittedCount
          });
          if (next !== onboardingStep) {
            onboardingStep = next;
            if (onboardingStep === 'done' && !settings.tutorialDone) {
              settings = { ...settings, tutorialDone: true };
              saveSettings(settings);
            }
          }
          renderOnboarding();
        }
        if (pendingEndingDelay !== null) {
          pendingEndingDelay -= dt;
          if (pendingEndingDelay <= 0) {
            pendingEndingDelay = null;
            appRef.current?.requestPause('menu');
            inputSource.releasePointerLock();
            showEndingScreen();
          }
        }
        if (result.actions.holster === true && weapons !== null) {
          weapons.selectSlot(weapons.activeSlotIndex);
          explicitLegacyHolster = weapons.holstered;
        }
        // v2.0.0 movement & stance audio feedback (stride-driven, zero idle spam).
        const horizMoved = Math.hypot(
          result.player.position.x - playerBefore.position.x,
          result.player.position.z - playerBefore.position.z
        );
        const stanceKey = result.player.vaulting
          ? 'vault'
          : result.player.prone
            ? 'prone'
            : result.player.crouched
              ? 'crouch'
              : 'stand';
        if (stanceKey !== lastStanceKey) {
          if (stanceKey === 'vault') audio.play({ cue: 'vault-climb', emitter: null });
          else if (lastStanceKey !== 'vault') audio.play({ cue: 'stance-shift', emitter: null });
          lastStanceKey = stanceKey;
        }
        if (!lastGroundedForAudio && result.player.grounded && result.player.landDip > 0.15) {
          audio.play({ cue: 'land-thud', emitter: null });
        }
        lastGroundedForAudio = result.player.grounded;
        if (result.player.grounded && !result.player.vaulting && Number.isFinite(horizMoved) && horizMoved < 1.5) {
          footstepDist += horizMoved;
          const stride = result.player.prone
            ? 0.95
            : result.player.crouched
              ? 1.15
              : strideLengthForSpeed(
                  result.player.horizontalSpeed,
                  DEFAULT_PLAYER_TUNING.walkSpeed,
                  DEFAULT_PLAYER_TUNING.runSpeed
                );
          if (footstepDist >= stride) {
            footstepDist -= stride;
            audio.play({
              cue:
                result.player.prone || result.player.crouched
                  ? 'footstep-crouch'
                  : sprintingState
                    ? 'footstep-sprint'
                    : 'footstep-walk',
              emitter: null
            });
          }
        }
        syncForgeVerb();
        const hazardStep = hazards.step(
          dt,
          result.player.position,
          result.player.prone
            ? DEFAULT_PLAYER_TUNING.proneCapsule
            : result.player.crouched
              ? DEFAULT_PLAYER_TUNING.crouchCapsule
              : DEFAULT_PLAYER_TUNING.capsule,
          result.player.facingYaw
        );
        latestHazardStates = hazardStep.states;
        if (hazardStep.hit !== null) {
          hazardPushVel.x = hazardStep.hit.pushVelocity.x;
          hazardPushVel.y = 0;
          hazardPushVel.z = hazardStep.hit.pushVelocity.z;
          hazardPushRemaining = 0.18;
          hud.toast(`${hazardStep.hit.label} — pushed back`, 'warn');
          audio?.play({ cue: 'attach-refused', emitter: result.player.position });
        }
        if (hazardPushRemaining > 0) {
          const pushDt = Math.min(dt, hazardPushRemaining);
          hazardPushRemaining = Math.max(0, hazardPushRemaining - dt);
          player.nudge({
            x: hazardPushVel.x * pushDt,
            y: 0,
            z: hazardPushVel.z * pushDt
          });
        }
        const rangeStep = range.step(dt, result.weapon?.impacts ?? []);
        if (result.weapon !== null && result.weapon.impacts.length > 0) {
          for (let i = 0; i < result.weapon.impacts.length; i += 1) {
            const imp = result.weapon.impacts[i]!;
            if (imp.hitKind === 'target' && imp.hitId !== null && destructibles.hasProp(imp.hitId)) {
              const dmg = BULLET_DAMAGE_BY_CLASS[imp.weaponClass] ?? 24;
              destructibles.damageProp(imp.hitId, dmg);
            }
          }
        }
        if (result.weapon?.meleeActive === true && weapons !== null) {
          const origin = {
            x: result.player.position.x,
            y: result.player.position.y + 1.0,
            z: result.player.position.z
          };
          const yaw = result.cameraYaw;
          const forward = { x: -Math.sin(yaw), y: 0, z: -Math.cos(yaw) };
          const knifeHits = destructibles.applyMeleeSweep(
            origin,
            forward,
            KNIFE_SPEC.reach,
            KNIFE_SPEC.damage,
            weapons.meleeHitSet
          );
          if (knifeHits > 0) audio.play({ cue: 'knife-hit', emitter: origin });
        }
        const destrStep = destructibles.step(dt, result.player.position);
        if (destrStep.hitConfirmed) hitMarkerRemaining = 0.22;
        if (destrStep.cameraShake > 0) camera.addShake(destrStep.cameraShake);
        if (Math.hypot(destrStep.playerImpulse.x, destrStep.playerImpulse.y, destrStep.playerImpulse.z) > 0.01) {
          player.applyBlastImpulse(destrStep.playerImpulse.x, destrStep.playerImpulse.y, destrStep.playerImpulse.z);
        }
        for (let i = 0; i < destrStep.cracked.length; i += 1) {
          audio.play({ cue: 'prop-crack', emitter: result.player.position });
        }
        for (let i = 0; i < destrStep.explosions.length; i += 1) {
          const ev = destrStep.explosions[i]!;
          const cue =
            ev.kind === 'blast'
              ? 'explosion'
              : ev.propKind === 'glass-panel'
                ? 'glass-shatter'
                : 'prop-shatter';
          audio.play({ cue, emitter: ev.origin });
        }
        if (destructibles.destroyedVersion !== lastDestructibleVersion) {
          lastDestructibleVersion = destructibles.destroyedVersion;
          physics.setStaticColliders([
            ...SHIPPED_WORLD.colliders,
            ...hubColliders(branchStateOf),
            ...leverColliders(allLevers),
            ...w3CageBoxes(w3CageOpen()).colliders,
            ...destructibles.activeColliders()
          ]);
        }
        if (v4Runtime !== null) {
          const v4Stance = result.player.prone
            ? 'prone'
            : result.player.crouched
              ? 'crouch'
              : 'stand';
          const v4CeilingBlocked =
            (result.player.crouched || result.player.prone) &&
            !physics.isPoseValid(result.player.position, DEFAULT_PLAYER_TUNING.capsule);
          const isCarrying = manipulation.isHolding;
          const legacyHolstered = weapons !== null && weapons.holstered;
          const activeLegacyWeaponId =
            weapons !== null && !legacyHolstered && !isCarrying
              ? weapons.snapshot().weaponId
              : null;
          const suppressHandWeapon = shouldSuppressHandWeapon(
            isCarrying,
            legacyHolstered,
            explicitLegacyHolster,
            v4Runtime.controller.loadout,
            LOADOUT
          );
          const v4Outcome = v4Runtime.step(
            dt,
            result.player.position,
            result.player.facingYaw,
            v4Stance,
            result.weapon?.impacts,
            v4CeilingBlocked,
            activeLegacyWeaponId,
            suppressHandWeapon
          );
          if (v4Outcome.resetTo !== undefined) {
            player.teleport(v4Outcome.resetTo);
            hud.toast('Integrity depleted — reset to checkpoint', 'warn');
          }
          const v4Doors = v4Runtime.controller.doors;
          const openList: string[] = [];
          for (const doorId of ['door/branch-a', 'door/branch-b', 'door/branch-c']) {
            if ((v4Doors[doorId]?.progress ?? 0) > 0.01) openList.push(doorId);
          }
          const openSig = openList.join(',');
          if (openSig !== lastV4OpenDoorsSig) {
            lastV4OpenDoorsSig = openSig;
            (renderPort as Partial<{ setWorldOpenDoors(doorIds: ReadonlyArray<string>): void }>).setWorldOpenDoors?.(openList);
          }
        }
        for (const latchId of latchesHit(
          result.weapon?.impacts ?? [],
          SHIPPED_LATCHES,
          (id) => actions.has(id)
        )) {
          if (actions.append(latchId)) {
            syncLatchInteractables(settings.latchByHand);
            refreshHubVisuals();
            hud.toast('Cage released.', 'info');
            gameLog(`[latch] ${latchId} released`);
          }
        }
        if (audio.state === 'running') {
          const derivedNow = graph.derived;
          if (derivedNow !== lastAudioLoopDerived) {
            lastAudioLoopDerived = derivedNow;
            const runningLoops: Array<{ id: string; kind: 'hum' | 'hiss'; emitter: Vec3 }> = [];
            for (const machine of derivedNow.machines) {
              if (machine.state !== 'running') continue;
              const emitter = machineEmitterOf.get(machine.machineId);
              if (emitter === undefined) continue;
              const kind = machine.outputs.some((out) => out.kind === 'pressure') ? 'hiss' : 'hum';
              runningLoops.push({ id: machine.machineId, kind, emitter });
            }
            const sig = runningLoops.map((loop) => `${loop.id}:${loop.kind}`).join(',');
            if (sig !== lastLoopIds) {
              lastLoopIds = sig;
              audio.setLoops?.(runningLoops);
            }
          }
        }
        recoveryTick += 1;
        if (recoveryTick >= 30) {
          recoveryTick = 0;
          const candidates = manipulation.snapshots().map((snapEntry) => ({
            id: snapEntry.id,
            center: snapEntry.center,
            held: snapEntry.held,
            attached: graph.attachmentOf(snapEntry.id) !== null
          }));
          for (const id of lostPartIds(candidates)) {
            const spawn = spawnById.get(id);
            if (spawn === undefined) continue;
            if (manipulation.restorePose(id, spawn)) {
              gameLog(`[recovery] returned lost part ${id} to spawn`);
            }
          }
        }
        rangeTargetRenderStates = rangeStep.states;
        latestRangeTotalHits = rangeStep.totalHits;
        if (rangeStep.hits.length > 0) {
          const lastHit = rangeStep.hits[rangeStep.hits.length - 1]!;
          hud.toast(`${lastHit.label} — hit #${lastHit.hitCount} (total ${rangeStep.totalHits})`, 'info');
          gameLog(`[range] ${lastHit.targetId} hit #${lastHit.hitCount} (total ${rangeStep.totalHits})`);
        }
        // §29.2 hint ladder (M10): one fixed step of the anti-annoyance rules, fed
        // by the engagement report the composition owes it — which puzzle the player
        // is inside and whether they are working its machine. Derived from the same
        // focus + carry state the rest of the world reads, never guessed.
        // Live focus, never the step's focus *edge* (Bug 20): `result.focus` only
        // fires on the step the target changes, so a KeyH request while steadily
        // looking at a puzzle would be dropped by the engagement report.
        const focusedNow = interaction.focus;
        const focusedPuzzle = hudRendered.puzzleOfFocus(focusedNow);
        const engagement: HintEngagement = {
          puzzleId: focusedPuzzle?.puzzleId ?? null,
          puzzleState: focusedPuzzle?.state ?? 'InProgress',
          engaged: focusedPuzzle !== null && (manipulation.isHolding || result.snap !== null)
        };
        hints.update(dt, engagement);
        hud.update(dt);
        // §29.2's explicit request (KeyH): at most one layer, answered immediately.
        // The HUD text is set below from the ladder itself, so nothing is duplicated.
        if (result.actions.hint === true) {
          const hintPuzzleId =
            engagement.puzzleId ??
            puzzleSystems.find((p) => p.state !== 'Complete')?.puzzleId ??
            null;
          if (hintPuzzleId !== null) {
            const level = hints.request(hintPuzzleId);
            const text = hintToastText(hintPuzzleId, level);
            if (text !== null) hud.toast(text, 'info');
            showHintCardFor(hintPuzzleId, level);
            hudDirty = true;
          }
        }
        // M10 (§31.4): a scanner-blueprint unlock is the MVP's "new capability" beat,
        // so it is announced like the other reward edges — exactly once, by the ledger.
        for (const update of result.puzzles) {
          if (update.events.length > 0) {
            handlePuzzleEvents(update.events);
            hudDirty = true;
          }
        }
        // ADR-018: the staged presses (§31.4 trigger), consumed where composition can
        // reach the history. `primary` in Exploration with a staged prop focused is an
        // intentional press: the manipulation SM only acts on carryables, and props
        // are `contexts: ['Exploration']` precisely so this, and only this, can grab
        // them. Recorded once per press; the log's witness rules decide what it
        // *means* (re-pressing is a legal recovery, never a duplicate to guard).
        const pressed = result.actions.primary === true;
        // Live focus, never the step's focus *edge* (Bug 20): reading the edge made
        // every press dead unless it landed on the exact acquisition step.
        const pressTarget = interaction.focus;
        // ARCH §28: the forge is the materials' only consumer. Its press is dispatched here,
        // beside the staged props, for the same reason — it is a `prop` in Exploration, so
        // nothing else can act on it. The refusal is separate from the price: a shortfall
        // never charges anything (`UpgradeSystem.purchase` only spends on success).
        if (pressed && pressTarget?.kind === 'prop') {
          triggerHandAction('interact', 0.28, true);
        }
        if (pressed && pressTarget?.id === FORGE_INTERACTABLE_ID) {
          forgeOnce(Date.now());
        }
        if (pressed && pressTarget?.kind === 'prop' && isStagedAction(pressTarget.id)) {
          if (actions.append(pressTarget.id)) {
            stagedNote(pressTarget.id);
          }
        }
        if (pressed && pressTarget?.kind === 'prop' && pressTarget.id.startsWith('latch/') && settings.latchByHand) {
          if (actions.append(pressTarget.id)) {
            syncLatchInteractables(settings.latchByHand);
            refreshHubVisuals();
            hud.toast('Cage released.', 'info');
            gameLog(`[latch] ${pressTarget.id} released by hand`);
          }
        }
        if (pressed && pressTarget?.kind === 'prop' && pressTarget.id.startsWith('gate/')) {
          const on = switches.toggle(pressTarget.id);
          graph.setOpenGates(switches.onIds);
          refreshHubVisuals();
          gameLog(`[lever] ${pressTarget.id} -> ${on ? 'open' : 'closed'}`);
        }
        // The staged gates are edge-triggered on derived state, like the hub: a newly
        // completed structure installs the props (and syncStagedProps's own latch makes
        // this a no-op in the steady state). The *actions* take effect earlier, in the
        // same fixed step they are appended, through the world's `stagedVersion`.
        syncStagedProps();
        // §6 beat 8's central-machine clue, consumed where §31.4 says events are: the
        // plate was only focusable because its branch completed, so reaching it *is*
        // the discovery (§4 "EXPLORE → DISCOVER"). Discovered once, then autosaved —
        // the clue set is progression's one canonical field (§12.2).
        // Live focus again (Bug 20): discovery coincided with acquisition today,
        // but only because walking up to the plate makes the two happen together.
        const focused = interaction.focus;
        if (focused !== null) {
          const clue = clueDefinitionOf(focused.id);
          if (clue !== null && cluePlateActive(branchStateOf, clue.id) && progression.discoverClue(clue.id)) {
            gameLog(`[clue] discovered ${clue.id} — ${clue.title}`);
            gameLog(`[clue] ${clue.text}`);
            // §33.1's event-stream toast: the log surface appearing is a quiet change, so
            // the discovery is announced too. The toast names it; the log carries the words.
            hud.toast(`Clue recorded: ${clue.title}`, 'info');
            const write = save.save('autosave', Date.now(), saveWorldView, knownComponentIds);
            if (!write.ok) console.warn('[save] autosave failed:', write.failure);
          }
        }
        // Weapons (weapons pass): the effects presenter ages on the *fixed* step so tracers,
        // flashes and impact marks are deterministic and replayable; the composer plays the
        // step's own cues (a shot, a magazine, a dry trigger). Both are presentation-only.
        weaponEffects?.step(dt, result.weapon, result.weapon?.view ?? null);
        composer.updateWeapon(result.weapon);
        // A press that could not fire is spoken (§33.2), held for a beat: the HUD reads
        // `weaponNotice`, and the words are the weapon system's own refusal reason.
        if (result.actions.fire === true && result.weapon?.refused != null) {
          weaponNotice.text = weaponRefusalText(result.weapon.refused);
          weaponNotice.remaining = WEAPON_NOTICE_SECONDS;
        }
        if (weaponNotice.remaining > 0) {
          weaponNotice.remaining = Math.max(0, weaponNotice.remaining - dt);
        }

        // L4 composition (ARCH §32.1): the model decided *what* is warranted; the
        // composer decides how it looks. Fixed-step, so feedback is deterministic.
        composer.update(dt, result.feedback ?? [], feedbackView);
        // §29.3's reveal is duration-limited and cools down; both clocks run in the fixed
        // step (like the pulse clock), so the same input script reveals for the same time.
        scanner.step(dt);
        if (debugFlagState.logFeedback) {
          for (const intent of result.feedback ?? []) gameLog('[feedback]', intent);
        }
        // M10: the HUD's render call sits in `present` (below); the *reasons* it
        // shows come from this step's evaluation, read back through the SMs.
      },
      present: (alpha) => {
        // A stage advance re-renders the hub (§26). Cheap and edge-triggered: the
        // comparison is free and `setLabWorld` is documented idempotent.
        refreshHubVisuals();

        // M10: HUD render runs at ~30 Hz (never 60/144 Hz DOM churn), plus immediately on discrete edges.
        const hudNow = performance.now();
        const loopSnap = app.snapshot().loop;
        const focusEdge = interaction.focus;
        const focusEdgeId = focusEdge?.id ?? null;
        const focusEdgeVerb = focusEdge?.verb ?? null;
        const heldEdgeId = manipulation.heldId;
        const candEdgeId = snap.candidate?.socketId ?? null;
        const manipEdgeState = manipulation.state;
        const hitMarkerEdge = hitMarkerRemaining > 0;
        const scopeEdge = lastScoped && !manipulation.isHolding;
        const noticeEdge = weaponNotice.remaining > 0;
        const discreteChanged =
          hudDirty ||
          focusEdgeId !== lastHudFocusId ||
          focusEdgeVerb !== lastHudFocusVerb ||
          heldEdgeId !== lastHudHeldId ||
          candEdgeId !== lastHudCandidateId ||
          manipEdgeState !== lastHudManipState ||
          hitMarkerEdge !== lastHudHitMarkerActive ||
          scopeEdge !== lastHudScopeActive ||
          noticeEdge !== lastHudWeaponNotice;
        if (discreteChanged || hudNow - lastHudRenderAt >= 33) {
          lastHudRenderAt = hudNow;
          hudDirty = false;
          lastHudFocusId = focusEdgeId;
          lastHudFocusVerb = focusEdgeVerb;
          lastHudHeldId = heldEdgeId;
          lastHudCandidateId = candEdgeId;
          lastHudManipState = manipEdgeState;
          lastHudHitMarkerActive = hitMarkerEdge;
          lastHudScopeActive = scopeEdge;
          lastHudWeaponNotice = noticeEdge;
          hudRendered.render();
        }
        const playerState = player.snapshotInto(playerNowScratch);
        const cameraNow = camera.snapshotInto(cameraNowScratch);
        // PLAN T2.2: blend between the last two fixed steps, unless the player teleported.
        const teleported =
          Math.hypot(
            playerState.position.x - interp.player.x,
            playerState.position.y - interp.player.y,
            playerState.position.z - interp.player.z
          ) > 2;
        const blend = interp.primed && !teleported ? clamp01(alpha) : 1;
        const lookCap = input.bindingSnapshot.maxLookDeltaPerStep;
        const pendingX = Math.min(Math.max(inputSource.pendingLookX * input.lookScale.x, -lookCap), lookCap);
        const pendingY = Math.min(Math.max(inputSource.pendingLookY * input.lookScale.y, -lookCap), lookCap);
        const frameDelta = loopSnap.lastFrameDelta > 0 ? loopSnap.lastFrameDelta : DEFAULT_LOOP_CONFIG.fixedDt;
        const cameraPose = camera.previewPoseInto(
          {
            anchor: lerpVecInto(interp.anchor, cameraNow.target, blend, interpAnchorOut),
            pendingLookX: pendingX,
            pendingLookY: pendingY,
            dt: DEFAULT_LOOP_CONFIG.fixedDt
          },
          previewPoseOut,
          blend
        );
        renderPort.setView(cameraPose);
        v4Runtime?.present(blend, cameraPose.eye);
        const derivedNow = graph.derived;
        if (derivedNow !== lastPowerFlowDerived) {
          lastPowerFlowDerived = derivedNow;
          renderPort.setPowerFlow?.(
            buildPowerSegments(derivedNow, (nodeId) => {
              if (nodeId.startsWith('component:')) {
                return scannerPointOf('component', nodeId.slice('component:'.length))?.center ?? null;
              }
              if (nodeId.startsWith('socket:')) {
                return scannerPointOf('socket', nodeId.slice('socket:'.length))?.center ?? null;
              }
              return null;
            })
          );
        }
        // §32.2's positional emitters need a listener, and the camera is it — handed over
        // in the shape `setView` already takes, so the adapter derives the facing vector
        // and the composition computes nothing audio-specific.
        audio.setListener(cameraPose);
        const markerPosition = lerpVecInto(interp.player, playerState.position, blend, interpMarkerOut);
        const markerYaw = lerpAngle(interp.facingYaw, playerState.facingYaw, blend);
        const smoothWeaponHeight = lerp(interp.weaponHeight, playerState.weaponHeight, blend);
        const smoothHSpeed = lerp(interp.horizontalSpeed, playerState.horizontalSpeed, blend);
        const smoothMoveLocalX = lerp(interp.moveLocalX, playerState.moveLocalX, blend);
        const smoothMoveLocalZ = lerp(interp.moveLocalZ, playerState.moveLocalZ, blend);
        const smoothTurnRate = lerp(interp.turnRate, playerState.turnRate, blend);
        const smoothAccelBankX = lerp(interp.accelBankX, playerState.accelBankX, blend);
        const smoothAccelBankZ = lerp(interp.accelBankZ, playerState.accelBankZ, blend);
        const smoothLandDip = lerp(interp.landDip, playerState.landDip, blend);
        const smoothAdsBlend = lerp(interp.adsBlend, lastWeaponAdsBlend, blend);

        // Weapons, *before* the body: use pendingLook-aware base aim line (excludes AltLeft freeLook)
        // and smoothly interpolated weapon height/ADS so fast turns have zero 30 Hz rotational shear.
        if (weaponEffects !== null) {
          if (weapons?.holstered) {
            renderPort.setWeaponView?.(null);
          } else {
            const activeWeaponId = weapons !== null ? weapons.snapshot().weaponId : null;
            const spec = weaponGripSpecOf(activeWeaponId);
            presentStance.position.x = markerPosition.x;
            presentStance.position.y = markerPosition.y;
            presentStance.position.z = markerPosition.z;
            presentStance.facingYaw = markerYaw;
            presentStance.crouched = playerState.crouched;
            presentStance.prone = playerState.prone;
            presentStance.weaponHeight = smoothWeaponHeight;
            presentStance.sideOffset =
              spec !== null
                ? spec.sideOffset + spec.adsSideOffset * smoothAdsBlend
                : WEAPON_SIDE_OFFSET;
            const aimLine = camera.previewAimPoseInto(
              {
                anchor: interpAnchorOut,
                pendingLookX: pendingX,
                pendingLookY: pendingY,
                dt: DEFAULT_LOOP_CONFIG.fixedDt,
                freeLook: input.actions.freeLook
              },
              presentAimScratch,
              blend
            );
            // Belt-and-suspenders visual guard: clamp the drawn weapon aim yaw within
            // markerYaw ± MAX_AIM_TWIST so rapid 180° flicks (while facingYaw is still
            // catching up) never twist the rifle behind the operator's spine. Shooting
            // raycasts still read the unclamped deterministic aim line in phase-world.ts.
            const aimDx = aimLine.target.x - aimLine.eye.x;
            const aimDz = aimLine.target.z - aimLine.eye.z;
            const aimHorizLen = Math.hypot(aimDx, aimDz);
            if (aimHorizLen > 1e-4) {
              const aimYaw = Math.atan2(-aimDx, -aimDz);
              let relYaw = aimYaw - markerYaw;
              while (relYaw > Math.PI) relYaw -= Math.PI * 2;
              while (relYaw < -Math.PI) relYaw += Math.PI * 2;
              if (Math.abs(relYaw) > MAX_AIM_TWIST) {
                const clampedYaw = markerYaw + (relYaw >= 0 ? MAX_AIM_TWIST : -MAX_AIM_TWIST);
                aimLine.eye.x = aimLine.target.x + Math.sin(clampedYaw) * aimHorizLen;
                aimLine.eye.z = aimLine.target.z + Math.cos(clampedYaw) * aimHorizLen;
              }
            }
            const mount = resolveWeaponMountCore(aimLine, presentStance, presentMountScratch);
            weaponEffects.aim(mount.muzzle, mount.aimDirection, manipulation.isHolding);
            weaponEffects.present();
          }
        }

        // Carryables and pulses (M6): run *before* syncPlayerMarker so the renderer's
        // cached holdTarget matches the body's interpolated pose on the same frame (0-frame lag).
        composer.present(blend);

        footGrounding.step(markerPosition, markerYaw, {
          cache: true,
          skip: playerState.prone || !playerState.grounded
        });
        const holdingNow = manipulation.isHolding;
        playerMarkerScratch.facingYaw = markerYaw;
        playerMarkerScratch.grounded = playerState.grounded;
        footGrounding.writeSnapshot(footGroundScratch);
        playerMarkerScratch.speed = smoothHSpeed;
        playerMarkerScratch.horizontalSpeed = smoothHSpeed;
        playerMarkerScratch.moveLocalX = smoothMoveLocalX;
        playerMarkerScratch.moveLocalZ = smoothMoveLocalZ;
        playerMarkerScratch.verticalVelocity = playerState.verticalVelocity;
        playerMarkerScratch.airTime = playerState.airTime;
        playerMarkerScratch.stance = playerState.stance;
        playerMarkerScratch.stanceBlend = playerState.stanceBlend;
        playerMarkerScratch.freeLookYaw = camera.currentFreeLookYaw;
        playerMarkerScratch.freeLookPitch = camera.currentFreeLookPitch;
        playerMarkerScratch.turnRate = smoothTurnRate;
        playerMarkerScratch.accelBankX = smoothAccelBankX;
        playerMarkerScratch.accelBankZ = smoothAccelBankZ;
        playerMarkerScratch.reloading = lastWeaponReloading && !holdingNow;
        playerMarkerScratch.reloadProgress = holdingNow ? 0 : lastWeaponReloadProgress;
        playerMarkerScratch.firing = lastWeaponFiring && !holdingNow;
        playerMarkerScratch.adsBlend = holdingNow ? 0 : smoothAdsBlend;
        playerMarkerScratch.meleeProgress = holdingNow ? 0 : lastMeleeProgress;
        playerMarkerScratch.scoped = lastScoped && !holdingNow;
        playerMarkerScratch.frameDelta = frameDelta;
        playerMarkerScratch.crouched = playerState.crouched;
        playerMarkerScratch.prone = playerState.prone;
        playerMarkerScratch.sprinting = sprintingState;
        playerMarkerScratch.lean = input.actions.lean;
        playerMarkerScratch.vaulting = playerState.vaulting;
        playerMarkerScratch.landDip = smoothLandDip;
        playerMarkerScratch.handAction = handAction;
        playerMarkerScratch.handActionProgress =
          handActionDuration > 0 ? clamp01(handActionElapsed / handActionDuration) : 1;
        playerMarkerScratch.triggerPull = holdingNow ? 0 : triggerPull;
        playerMarkerScratch.weaponId =
          !holdingNow && weapons !== null && !weapons.holstered
            ? weapons.snapshot().weaponId
            : undefined;
        if (holdingNow && manipulation.heldId !== null) {
          const heldDef = content.registry.definitionFor(manipulation.heldId);
          const heldPose = manipulation.poseOf(manipulation.heldId);
          if (heldDef !== null) {
            heldHalfExtentsScratch.x = heldDef.halfExtents.x;
            heldHalfExtentsScratch.y = heldDef.halfExtents.y;
            heldHalfExtentsScratch.z = heldDef.halfExtents.z;
            playerMarkerScratch.heldHalfExtents = heldHalfExtentsScratch;
          } else {
            playerMarkerScratch.heldHalfExtents = undefined;
          }
          playerMarkerScratch.heldYaw = heldPose?.yaw ?? 0;
          playerMarkerScratch.heldShape = heldShapeOfVisual(
            feedbackView.visualOf?.(manipulation.heldId) ?? 'box'
          );
        } else {
          playerMarkerScratch.heldHalfExtents = undefined;
          playerMarkerScratch.heldYaw = undefined;
          playerMarkerScratch.heldShape = undefined;
        }
        renderPort.syncPlayerMarker(playerMarkerScratch);
        stancePill.update({
          posture: playerState.vaulting
            ? 'VAULT'
            : playerState.prone
              ? 'PRONE'
              : playerState.crouched
                ? 'CROUCH'
                : 'STAND',
          sprinting: sprintingState,
          freeLook: input.actions.freeLook,
          shoulder: world.currentShoulderSide === -1 ? 'L' : 'R',
          lean: input.actions.lean < 0 ? -1 : input.actions.lean > 0 ? 1 : 0
        });
        // v2.0.0: update compass, 3D waypoint beacon, and mission tracker (~10 Hz to stay zero-cost).
        const uiNow = performance.now();
        if (uiNow - lastWaypointUpdateAt >= 90) {
          lastWaypointUpdateAt = uiNow;
          const countDone = (ids: ReadonlyArray<string>) => ids.filter(isPuzzleDone).length;
          const a1Done = countDone(['P1', 'P2', 'P3', 'BM-1']);
          const a2Done = countDone(['B1', 'B2', 'B3', 'BM-2', 'C1', 'C2', 'C3', 'CM-3']);
          const a3Done = countDone(['W1', 'W2', 'W3']);
          const f1Done = countDone(['F1']);
          const activePuzzle = puzzleSystems.find((p) => p.state !== 'Complete');
          const activeId = activePuzzle?.puzzleId ?? null;
          const acts: ActProgress[] = [
            { label: 'A1', done: a1Done, total: 4, active: a1Done < 4, unlocked: true },
            { label: 'A2', done: a2Done, total: 8, active: a1Done === 4 && a2Done < 8, unlocked: a1Done === 4 },
            { label: 'A3', done: a3Done, total: 3, active: a2Done === 8 && a3Done < 3, unlocked: a2Done === 8 },
            { label: 'F1', done: f1Done, total: 1, active: a3Done === 3 && f1Done < 1, unlocked: a3Done === 3 }
          ];
          missionTracker.update(a1Done + a2Done + a3Done + f1Done, 16, acts);

          let waypoint: CompassWaypoint | null = null;
          if (activeId === null) {
            waypoint = { x: 0, z: 15.5, kind: 'goal', label: 'Great Regulator' };
          } else if (manipulation.isHolding && manipulation.heldId !== null) {
            const heldDef = content.registry.definitionFor(manipulation.heldId);
            const puzzleSockets = socketsByPuzzleKey.get(activeId) ?? [];
            const openSocket = puzzleSockets.find(
              (s) =>
                !snap.isSocketOccupied(s.instance.id) &&
                (heldDef?.tags.some((t) => s.definition.accepts.includes(t)) ?? false)
            );
            if (openSocket !== undefined) {
              waypoint = {
                x: openSocket.instance.pose.center.x,
                z: openSocket.instance.pose.center.z,
                kind: 'socket',
                label: `Mount on ${activeId}`
              };
            }
          } else {
            const neededPart = SHIPPED_COMPONENTS.find(
              (inst) => inst.kind === 'carryable' && inst.flags.required === activeId && graph.attachmentOf(inst.id) === null
            );
            if (neededPart !== undefined) {
              const partPose = manipulation.poseOf(neededPart.id);
              if (partPose !== null) {
                const partDef = componentDefinitionOf(neededPart.defId);
                waypoint = {
                  x: partPose.center.x,
                  z: partPose.center.z,
                  kind: 'part',
                  label: `${activeId}: ${partDef?.title ?? neededPart.id}`
                };
              }
            }
            if (waypoint === null) {
              const socket = socketsByPuzzleKey.get(activeId)?.[0];
              if (socket !== undefined) {
                waypoint = {
                  x: socket.instance.pose.center.x,
                  z: socket.instance.pose.center.z,
                  kind: 'action',
                  label: `${activeId} Controls`
                };
              }
            }
          }
          compassBar.update(markerPosition, camera.currentYaw, waypoint);
          renderPort.setWaypointBeacon?.(
            waypoint === null
              ? null
              : { position: { x: waypoint.x, y: 0, z: waypoint.z }, kind: waypoint.kind, label: waypoint.label }
          );
        }

        // The §29.3 reveal (M10): the presenter hands over the fading overlay, or clears
        // it once — the renderer never decides when a scan ends.
        scanner.present();

        // Every socket the level authors gets a marker, derived from live occupancy.
        for (const marker of snapMarkerStates) {
          marker.state = snap.isSocketOccupied(marker.socketId)
            ? 'occupied'
            : snap.candidate?.socketId === marker.socketId
              ? 'preview'
              : 'available';
        }
        renderPort.setSnapMarkers(snapMarkerStates);
        renderPort.setHazards?.(latestHazardStates);
        if (weapons !== null) renderPort.setRangeTargets?.(rangeTargetRenderStates);
        const destrRenderVer = destructibles.renderVersion;
        if (destrRenderVer !== lastDestrRenderVersion) {
          lastDestrRenderVersion = destrRenderVer;
          renderPort.setDestructibles?.(destructibles.renderStates());
        }
        const hasExplosions = destructibles.activeExplosionCount > 0;
        if (hasExplosions || lastDestrExplosionsActive) {
          lastDestrExplosionsActive = hasExplosions;
          renderPort.setExplosions?.(destructibles.explosionRenderStates());
        }
        const hasDebris = destructibles.liveDebrisCount > 0;
        if (hasDebris || lastDestrDebrisActive) {
          lastDestrDebrisActive = hasDebris;
          renderPort.setDebris?.(destructibles.debrisRenderStates());
        }

        const focus = interaction.focus;
        if (focus !== null) {
          focusMarkerScratch.id = focus.id;
          focusMarkerScratch.kind = focus.kind;
          focusMarkerScratch.verb = focus.verb;
          focusMarkerScratch.point.x = focus.point.x;
          focusMarkerScratch.point.y = focus.point.y;
          focusMarkerScratch.point.z = focus.point.z;
          renderPort.setFocusMarker(focusMarkerScratch);
        } else {
          renderPort.setFocusMarker(null);
        }
        if (debugFlagState.interactionRay) {
          const dx = cameraPose.target.x - cameraPose.eye.x;
          const dy = cameraPose.target.y - cameraPose.eye.y;
          const dz = cameraPose.target.z - cameraPose.eye.z;
          const length = Math.hypot(dx, dy, dz) || 1;
          // The debug ray mirrors the real query span: the reach is measured from
          // the player, so the ray must be drawn past the camera arm (ARCH §18).
          const reach = DEFAULT_INTERACTION_TUNING.range + length + 1;
          const end = focus
            ? focus.point
            : {
                x: cameraPose.eye.x + (dx / length) * reach,
                y: cameraPose.eye.y + (dy / length) * reach,
                z: cameraPose.eye.z + (dz / length) * reach
              };
          renderPort.setDebugRay({ origin: cameraPose.eye, end, hit: focus !== null });
        } else {
          renderPort.setDebugRay(null);
        }
      },
      clearInput: () => inputSource.clearAll()
    },
    onLifecycleTransition: (transition) => {
      if (debugFlagState.logLifecycle) {
        gameLog(`[lifecycle] ${transition.from} -> ${transition.to} (${transition.reason})`);
      }
      if (transition.to === 'paused') {
        lastPauseAt = performance.now();
        // 'menu' pauses belong to the title screen (PLAN T6.2), which draws its own panel.
        if (transition.reason !== 'menu') {
          pauseRecall.disabled = manipulation.isHolding;
          pauseViewEnding.hidden = !isPuzzleDone('F1');
          pauseOverlay.show(transition.reason === 'focus-loss' ? 'focus-loss' : pendingPauseCause);
        }
        pendingPauseCause = 'user';
      } else if (transition.to === 'running') {
        pauseOverlay.hide();
        disarmPauseNewGame();
      }
    }
  });
  appRef.current = app;

  if (!app.start()) {
    const failedState = app.snapshot().lifecycle;
    showFatalScreen(
      debugRoot,
      'Renderer could not start',
      ['The render port failed to initialise. State: ', { code: failedState }, '. See the console for details.']
    );
    window.removeEventListener('error', handleWindowError);
    window.removeEventListener('unhandledrejection', handleUnhandledRejection);
    inputSource.dispose();
    audio.dispose();
    onboardingEl.remove();
    compassBar.dispose();
    hintCard.dispose();
    actBanner.dispose();
    missionTracker.dispose();
    stancePill.dispose();
    hud.dispose();
    v4Runtime?.dispose();
    endingDisposed = true;
    titleScreen?.dispose();
    pauseOverlay.dispose();
    app.dispose();
    return;
  }
  if (v4Runtime !== null) {
    renderPort.attachSceneGroup(v4Runtime.worldGroup);
  }

  pauseOverlay.onResume(() => {
    if (app.snapshot().lifecycle !== 'paused') return;
    inputSource.clearAll();
    app.resume('user');
    canvas.focus({ preventScroll: true });
    void inputSource.requestPointerLock();
  });

  titleScreen?.onStart(() => {
    titleScreen.hide();
    document.body.dataset.screen = 'play';
    camera.setOrbitMode(null);
    compassBar.setVisible(true);
    missionTracker.setVisible(true);
    stancePill.setVisible(true);
    actBanner.push({
      eyebrow: 'SHIFT STARTED',
      headline: 'Wake the Great Regulator',
      detail: 'Follow the compass ◆ to parts and ◇ to sockets. Press H for hints.',
      tone: 'info',
      durationMs: 5200
    });
    if (app.snapshot().lifecycle === 'paused') {
      inputSource.clearAll();
      app.resume('user');
    }
    canvas.focus({ preventScroll: true });
    void inputSource.requestPointerLock();
  });
  titleScreen?.onNewGame(() => startNewGame());

  // PLAN T6.3: controls table and New Game in pause panel
  const pauseExtras = document.createElement('div');
  const makePauseSection = (title: string, body: HTMLElement): HTMLDetailsElement => {
    const details = document.createElement('details');
    details.className = 'gw-pause-section gw-pause-noresume';
    const summary = document.createElement('summary');
    summary.textContent = title;
    details.append(summary, body);
    return details;
  };
  let pauseControlsTable = buildControlsTable(document, controlRows());
  pauseExtras.append(makePauseSection('Controls', pauseControlsTable));
  const currentKeyMap = (): Record<KeyBindAction, string> => {
    const b = input.bindingSnapshot;
    return {
      forward: b.forward,
      back: b.back,
      left: b.left,
      right: b.right,
      run: b.run,
      primary: b.primary,
      secondary: b.secondary,
      rotateLeft: b.rotateLeft,
      rotateRight: b.rotateRight,
      hint: b.hint,
      jump: b.jump,
      crouch: b.crouch,
      reload: b.reload,
      weaponNext: b.weaponNext,
      fireMode: b.fireMode
    };
  };
  let keyBindingsPanelRef: (HTMLElement & { dispose?(): void; syncBindings?(next: Readonly<Record<KeyBindAction, string>>): void }) | null = null;
  let keyBindingsLoaded = false;
  const keyBindingsPlaceholder = document.createElement('p');
  keyBindingsPlaceholder.textContent = 'Opening key bindings…';
  const keyBindingsDetails = makePauseSection('Change keys', keyBindingsPlaceholder);
  keyBindingsDetails.addEventListener('toggle', () => {
    if (!keyBindingsDetails.open || keyBindingsLoaded) return;
    keyBindingsLoaded = true;
    void import('./presentation/key-bindings-panel.ts').then((module) => {
      if (endingDisposed) return;
      const panel = module.buildKeyBindingsPanel(document, currentKeyMap(), (change) => {
        const nextBindings = 'reset' in change
          ? DEFAULT_BINDINGS
          : rebind(input.bindingSnapshot, change.action, change.code);
        input.setBindings(nextBindings);
        const diff = diffBindings(nextBindings, DEFAULT_BINDINGS);
        const { bindings: _old, ...rest } = settings;
        settings = Object.keys(diff).length > 0 ? { ...rest, bindings: diff } : rest;
        saveSettings(settings);
        panel.syncBindings?.(currentKeyMap());
        const rebuilt = buildControlsTable(document, controlRows());
        pauseControlsTable.replaceWith(rebuilt);
        pauseControlsTable = rebuilt;
        renderOnboarding();
      });
      keyBindingsPanelRef = panel;
      keyBindingsPlaceholder.replaceWith(panel);
    });
  });

  let saveCodeLoaded = false;
  const saveCodePlaceholder = document.createElement('p');
  saveCodePlaceholder.textContent = 'Opening save code…';
  const saveCodeDetails = makePauseSection('Save code', saveCodePlaceholder);
  saveCodeDetails.addEventListener('toggle', () => {
    if (!saveCodeDetails.open || saveCodeLoaded) return;
    saveCodeLoaded = true;
    void import('./presentation/save-code-panel.ts').then((module) => {
      if (endingDisposed) return;
      const panel = module.buildSaveCodePanel(document, {
        onExport: () => save.exportCode(saveWorldView, knownComponentIds, Date.now()),
        onImport: (code) => save.importCode(code),
        onImported: () => {
          suppressLeaveSave = true;
          window.location.reload();
        }
      });
      saveCodePlaceholder.replaceWith(panel);
    });
  });

  pauseExtras.append(keyBindingsDetails, saveCodeDetails);
  const pauseNewGame = document.createElement('button');
  pauseNewGame.type = 'button';
  pauseNewGame.className = 'gw-pause-resume gw-pause-noresume';
  pauseNewGame.textContent = 'New game';
  let pauseNewArmed = false;
  let pauseDisarmTimer: ReturnType<typeof setTimeout> | null = null;
  disarmPauseNewGame = (): void => {
    if (pauseDisarmTimer !== null) clearTimeout(pauseDisarmTimer);
    pauseDisarmTimer = null;
    pauseNewArmed = false;
    pauseNewGame.textContent = 'New game';
  };
  const handlePauseNewGameClick = (): void => {
    if (!pauseNewArmed) {
      pauseNewArmed = true;
      pauseNewGame.textContent = 'Click again to erase progress';
      pauseDisarmTimer = setTimeout(() => {
        pauseDisarmTimer = null;
        pauseNewArmed = false;
        pauseNewGame.textContent = 'New game';
      }, 4000);
      return;
    }
    disarmPauseNewGame();
    startNewGame();
  };
  pauseNewGame.addEventListener('click', handlePauseNewGameClick);
  const pauseRecall = document.createElement('button');
  pauseRecall.type = 'button';
  pauseRecall.className = 'gw-pause-resume gw-pause-noresume';
  pauseRecall.textContent = 'Recall loose parts';
  const handlePauseRecallClick = (): void => {
    if (manipulation.isHolding) return;
    const candidates = manipulation.snapshots().map((snapEntry) => ({
      id: snapEntry.id,
      center: snapEntry.center,
      held: snapEntry.held,
      attached: graph.attachmentOf(snapEntry.id) !== null
    }));
    let returned = 0;
    for (const id of recallIds(candidates)) {
      const spawn = spawnById.get(id);
      if (spawn !== undefined && manipulation.restorePose(id, spawn)) returned += 1;
    }
    hud.toast(`${returned} ${returned === 1 ? 'part' : 'parts'} returned.`, 'info');
  };
  pauseRecall.addEventListener('click', handlePauseRecallClick);
  const pauseViewEnding = document.createElement('button');
  pauseViewEnding.type = 'button';
  pauseViewEnding.className = 'gw-pause-resume gw-pause-noresume';
  pauseViewEnding.textContent = 'View ending';
  pauseViewEnding.hidden = !isPuzzleDone('F1');
  const handlePauseViewEndingClick = (): void => {
    pauseOverlay.hide();
    showEndingScreen();
  };
  pauseViewEnding.addEventListener('click', handlePauseViewEndingClick);
  pauseExtras.append(pauseViewEnding, pauseRecall, pauseNewGame);
  pauseExtras.prepend(
    makePauseSection(
      'Settings',
      buildSettingsPanel(document, settings, (next) => {
        settings = {
          ...settings,
          ...next,
          graphicsQuality: next.graphicsQuality ?? settings.graphicsQuality
        };
        applySettings();
        saveSettings(settings);
      })
    )
  );
  pauseOverlay.mountExtra(pauseExtras);

  // World data + first camera pose so frame one already looks correct.
  // Every machine's authored boxes are handed over too: M6 composed only the lab's
  // meshes, so P1's frame and shafts were colliders without visuals. This is the
  // level's complete static geometry, hub included.
  refreshHubVisuals();
  renderPort.setView(camera.snapshot());

  // M7 checkpoint logging (§31.5): persistence state is reported at boot, never
  // assumed silent — storage availability and the canonical checkpoint anchor.
  gameLog(
    `[save] storage ${save.storageAvailable ? 'available' : 'unavailable'}; ` +
      `checkpoint ${checkpoint.currentId} @ ${checkpoint.snapshot.anchorId}`
  );

  // M9: the hub's read-out. Branch state and the stage are derived, so logging them is
  // the only way to see them at a glance — and the doors are the AccessGate in action.
  gameLog(
    `[hub] stage ${progression.hubStageIndex} (${progression.hubStage.title}); ` +
      HUB_DOORS.map(
        (door) =>
          `${door.branchId}=${branchStateOf(door.branchId)}${progression.canEnter(door.branchId) ? ' (open)' : ' (sealed)'}`
      ).join(', ')
  );
  // A restored save's plate is already awake: report it without re-announcing the edge.
  syncCluePlates(false);
  gameLog(
    `[clue] ${progression.discoveredClueIds.length}/${CLUE_DEFINITIONS.length} clue(s) discovered` +
      (progression.discoveredClueIds.length > 0 ? `: ${progression.discoveredClueIds.join(', ')}` : '')
  );
  // ADR-018: the staged log is canonical, so a restored save reports what it holds —
  // priming progress included — and a fresh game reports an empty log, not silence.
  if (actions.size > 0) {
    gameLog(`[staged] ${actions.size} staged action(s) restored: ${actions.actions.join(', ')}`);
  } else {
    gameLog('[staged] log empty — no staged progress');
  }

  // M10: the HUD is up, and a restored ladder reports what the file held (§29.2:
  // HintState is canonical — "restored independently of puzzle state").
  gameLog(`[hud] online (${hudRoot.childElementCount} surface group(s))`);
  const restoredHintRows = hints.snapshot().filter((row) => row.level > 0 || row.requests > 0);
  if (restoredHintRows.length > 0) {
    gameLog(
      `[hint] ladder restored: ${restoredHintRows.map((row) => `${row.puzzleId}=L${row.level}`).join(', ')}`
    );
  }

  // Headless-verification signal (also read by the smoke check): present only
  // when the app really booted. Harmless in normal play.
  canvas.dataset.booted = 'true';

  // `?rig=1` rig preview (debug tooling, ARCH §37): a standalone body + slider panel in its
  // own scene, lazily imported so the shipped bundle never pays for it. The game behind it
  // runs untouched — this only adds a second canvas for animation iteration.
  if (new URLSearchParams(window.location.search).has('rig')) {
    void import('./adapters/rig-preview.ts').then((module) => {
      module.mountRigPreview();
    });
  }

  // The player's body (CHARACTER-3D.md §4/§5): a real rigged human, fetched in the background
  // while the title screen is up and swapped in behind the same seam the procedural rig
  // implements. Both the loader chunk and the model are lazy, `?body=proc` keeps the generated
  // rig, and a fetch that fails simply leaves it in place — the simulation never learns which
  // body it is wearing.
  const bodySettled = (kind: 'gltf' | 'proc'): void => {
    // The harness waits on this: the body swap is asynchronous, so boot must not race the download
    // (and "no model" is a legitimate end state, not a hang).
    canvas.dataset.body = kind;
  };
  if (PLAYER_BODY_KIND === 'gltf') {
    void renderPort
      .upgradePlayerBody(PLAYER_BODY_URL, PLAYER_BODY_ANIMATION_URLS)
      .then((swapped) => {
        bodySettled(swapped ? 'gltf' : 'proc');
        gameLog(swapped ? '[character] imported body ready (gltf)' : '[character] procedural rig');
      })
      .catch(() => {
        bodySettled('proc');
        gameLog('[character] procedural rig (imported body failed to load)');
      });
  } else {
    bodySettled('proc');
  }

  // Upgrade carryable props, weapon, and Great Regulator core with Sculta-built GLB models.
  // Procedural fallbacks stay active until each file resolves (and on any fetch failure).
  void renderPort.upgradePropModels({
    gear: new URL('../assets/models/gear.glb', import.meta.url).href,
    valve: new URL('../assets/models/valve.glb', import.meta.url).href,
    pipe: new URL('../assets/models/pipe.glb', import.meta.url).href,
    plate: new URL('../assets/models/plate.glb', import.meta.url).href,
    crate: new URL('../assets/models/crate.glb', import.meta.url).href,
    rifle: new URL('../assets/models/rifle.glb', import.meta.url).href,
    regulator: new URL('../assets/models/regulator_core.glb', import.meta.url).href,
    target: new URL('../assets/models/target.glb', import.meta.url).href,
    steamNozzle: new URL('../assets/models/steam_nozzle.glb', import.meta.url).href,
    pressHead: new URL('../assets/models/press_head.glb', import.meta.url).href,
    hazardBase: new URL('../assets/models/hazard_base.glb', import.meta.url).href,
    pressCrown: new URL('../assets/models/press_crown.glb', import.meta.url).href,
    pressPillar: new URL('../assets/models/press_pillar.glb', import.meta.url).href,
    forgeStation: new URL('../assets/models/forge_station.glb', import.meta.url).href,
    cluePlate: new URL('../assets/models/clue_plate.glb', import.meta.url).href,
    doorSlab: new URL('../assets/models/door_slab.glb', import.meta.url).href,
    doorPost: new URL('../assets/models/door_post.glb', import.meta.url).href,
    powerTrunk: new URL('../assets/models/power_trunk.glb', import.meta.url).href,
    regulatorColumn: new URL('../assets/models/regulator_column.glb', import.meta.url).href,
    regulatorCap: new URL('../assets/models/regulator_cap.glb', import.meta.url).href,
    regulatorPlinth: new URL('../assets/models/regulator_plinth.glb', import.meta.url).href,
    boilerVessel: new URL('../assets/models/boiler_vessel.glb', import.meta.url).href,
    pressureOutlet: new URL('../assets/models/pressure_outlet.glb', import.meta.url).href,
    valveManifold: new URL('../assets/models/valve_manifold.glb', import.meta.url).href,
    driveShaft: new URL('../assets/models/drive_shaft.glb', import.meta.url).href,
    crucibleVessel: new URL('../assets/models/crucible_vessel.glb', import.meta.url).href,
    bm1Dynamo: new URL('../assets/models/bm1_dynamo.glb', import.meta.url).href,
    governor: new URL('../assets/models/governor.glb', import.meta.url).href,
    machinePlinth: new URL('../assets/models/machine_plinth.glb', import.meta.url).href,
    controlPanel: new URL('../assets/models/control_panel.glb', import.meta.url).href,
    bearingBlock: new URL('../assets/models/bearing_block.glb', import.meta.url).href,
    stagedProp: new URL('../assets/models/staged_prop.glb', import.meta.url).href,
    frameRail: new URL('../assets/models/machine_frame_rail.glb', import.meta.url).href,
    frameBackPlate: new URL('../assets/models/frame_back_plate.glb', import.meta.url).href,
    frameTopCap: new URL('../assets/models/frame_top_cap.glb', import.meta.url).href,
    pendantLamp: new URL('../assets/models/pendant_lamp.glb', import.meta.url).href,
    wallGaugeCluster: new URL('../assets/models/wall_gauge_cluster.glb', import.meta.url).href,
    wallValveStation: new URL('../assets/models/wall_valve_station.glb', import.meta.url).href,
    turbine: new URL('../assets/models/turbine.glb', import.meta.url).href,
    gearSmall: new URL('../assets/models/gear_small.glb', import.meta.url).href,
    gearLarge: new URL('../assets/models/gear_large.glb', import.meta.url).href,
    gearIdler: new URL('../assets/models/gear_idler.glb', import.meta.url).href,
    valveShutoff: new URL('../assets/models/valve_shutoff.glb', import.meta.url).href,
    stopcockLever: new URL('../assets/models/stopcock_lever.glb', import.meta.url).href
  }).then((count) => {
    if (count > 0) gameLog(`[props] ${count} 3D model(s) loaded (glb)`);
  }).catch(() => {
    /* keep procedural fallback geometries */
  });

  const unbindEvents = bindBrowserEvents(window, canvas, {
    onResize: (width, height, pixelRatio) => app.resize({ width, height, pixelRatio }),
    onVisibilityChange: (hidden) => {
      if (hidden) saveOnLeave('tab-hidden');
      app.handleVisibilityChange(hidden);
      // Back from another tab with the capture gone: pause instead of running with a free cursor.
      if (!hidden && lockState.everCaptured && !lockState.captured && app.snapshot().lifecycle === 'running') {
        pendingPauseCause = 'pointer';
        app.requestPause('user');
      }
    },
    onFocusChange: (focused) => app.handleFocusChange(focused),
    onContextLost: () => {
      try {
        saveOnLeave('context-lost');
      } catch {
        /* still show the recovery screen */
      }
      app.handleContextLost();
      contextLostPanel?.remove();
      contextLostPanel = showFatalScreen(
        debugRoot,
        'The graphics stopped',
        'Your progress was saved. Reload to continue.',
        { label: 'Reload', run: () => window.location.reload() }
      );
    },
    onContextRestored: () => {
      contextLostPanel?.remove();
      contextLostPanel = null;
      app.handleContextRestored(() => renderPort.restoreContextResources());
    }
  });
  let contextLostPanel: HTMLDivElement | null = null;
  let unbindPreload: () => void = () => {};
  try {
    unbindPreload = bindPreloadRecovery(window, window.sessionStorage, () => window.location.reload());
  } catch {
    /* sessionStorage blocked */
  }
  inputSource.clearAll(); // Events during boot must not leak into frame one.

  // EC-BRN-08's unlock (ADR-011): the context starts suspended, so the first *real* user
  // gesture resumes it. The binding releases itself the moment the context reports
  // `running`; a refused resume keeps it watching for the next gesture, because a retry
  // has to be a gesture and never a timer.
  const releaseAudioGesture = bindFirstGesture(window, () => {
    if (!audio.unlock()) return false;
    // The state is read back rather than asserted: a resume settles on the engine's own
    // schedule, so the log reports what the bus actually says at this instant.
    gameLog(`[audio] unlock requested on first gesture (${audio.state})`);
    return true;
  });

  // Escape toggles pause/resume. This lives at the platform edge (not in the
  // fixed step) because a paused loop stops stepping — the resume key must still
  // be read while paused, otherwise a focus-loss pause locks the player out.
  const handlePauseKey = (event: KeyboardEvent): void => {
    if (event.code !== 'Escape' && event.code !== 'KeyP') return;
    if (titleScreen?.visible === true || endingScreen?.visible === true) return;
    const state = app.snapshot().lifecycle;
    if (state === 'running') {
      // While something is held, Escape belongs to the manipulation SM: it is the
      // documented cancel key (ARCH §15), and it must reach a fixed step to be
      // consumed. Swallowing it here is what makes cancel reachable at all, since
      // a paused loop would never step again to read it (EC-BRN-05, never stuck).
      if (event.code === 'Escape' && v4Runtime?.isDrawerOpen === true) return;
      if (event.code === 'Escape' && manipulation.isHolding) return;
      inputSource.clearAll();
      app.requestPause('user');
    } else if (state === 'paused') {
      if (performance.now() - lastPauseAt < 300) return; // the Esc that released the capture already paused — don't undo it
      // Clear on the way out too: the resume keypress must not leak into the first
      // stepped frame as a one-shot action.
      inputSource.clearAll();
      app.resume('user');
      // Esc is not a user activation (HTML spec), so the mouse is NOT re-captured here — the next click on the game view captures it.
    }
  };
  window.addEventListener('keydown', handlePauseKey);
  const handleV4Key = (event: KeyboardEvent): void => {
    if (v4Runtime === null || event.repeat) return;
    if (titleScreen?.visible === true || endingScreen?.visible === true) return;
    if (app.snapshot().lifecycle !== 'running') return;
    // While carrying a part and the v4 drawer is closed, never silently unholster/switch
    // weapons via v4 keys (prevents a newly selected weapon from popping out on drop).
    if (
      !v4Runtime.isDrawerOpen &&
      manipulation.isHolding &&
      (event.code === 'Digit1' || event.code === 'Digit2' || event.code === 'Digit3')
    ) {
      return;
    }
    // While the v4 drawer is closed, let Digit1–Digit3 fall through to legacy WeaponSystem
    // when the corresponding v4 slot is empty or holds a weapon absent from LOADOUT (notably
    // the default Fitter P9 sidearm on Digit3, so legacy slot 3 Longline DMR still switches);
    // V4Runtime.step passes the active legacy weapon id to syncCharacterGear so hand_r always
    // displays the same weapon the HUD names.
    if (
      weapons !== null &&
      shouldRouteWeaponKeyToLegacy(
        event.code,
        v4Runtime.isDrawerOpen,
        v4Runtime.controller.loadout,
        LOADOUT
      )
    ) {
      return;
    }
    // While carrying a part or aiming at an interactive world target (forge, loose parts,
    // sockets, levers, clues) with the drawer closed, let legacy KeyE handle that focused
    // target instead of letting v4's proximity pickup/objective swallow the press.
    if (!v4Runtime.isDrawerOpen && event.code === 'KeyE' && (manipulation.isHolding || interaction.focus !== null)) {
      return;
    }
    if (v4Runtime.handleKey(event.code)) {
      event.preventDefault();
      event.stopPropagation();
    }
  };
  window.addEventListener('keydown', handleV4Key, true);

  // First click into the canvas does two honest jobs in gesture order: it focuses
  // the surface so key edges land on the game (a click elsewhere leaves H "dead"
  // because the address bar or HUD owns it), then it asks for pointer lock so the
  // look can never stick to a screen edge. The same gesture feeds the sim's
  // primary edge — a press is a press, never a stolen capture handshake.
  //
  // A refusal is announced once; later clicks may still succeed (Chrome refuses re-capture for ~1 s after Esc).
  canvas.tabIndex = 0;
  const handleCanvasPointer = (event: PointerEvent): void => {
    if (titleScreen?.visible === true || endingScreen?.visible === true) return;
    canvas.focus({ preventScroll: true });
    if (!inputSource.isPointerLocked && event.button === 0) {
      void inputSource.requestPointerLock();
    }
  };
  canvas.addEventListener('pointerdown', handleCanvasPointer);

  // The right mouse button is aim-down-sights now, so the game view must stop the browser's
  // context menu from opening on top of it — otherwise every ADS press would interrupt play
  // with a menu (and the pointer capture with it). Scoped to the canvas: the pause panel,
  // the title screen and the settings panel are ordinary DOM and keep their native menu.
  const handleCanvasContextMenu = (event: Event): void => {
    if (titleScreen?.visible === true || endingScreen?.visible === true) return;
    event.preventDefault();
  };
  canvas.addEventListener('contextmenu', handleCanvasContextMenu);

  let rafId = 0;
  let firstFrameSeen = false;
  let bootEl = document.getElementById('boot-status');
  const dismissBootOverlay = (): void => {
    if (bootEl === null) return;
    bootEl.remove();
    bootEl = null;
  };
  // Watchdog: if no frame renders within 6 s, say so explicitly instead of
  // leaving a blank screen. Either the dev server is still transforming
  // modules (refresh fixes it) or there is a real error (console has it).
  const watchdogId = window.setTimeout(() => {
    if (firstFrameSeen || !bootEl) return;
    const state = app.snapshot().lifecycle;
    bootEl.textContent =
      state === 'running'
        ? 'still waiting for the first frame — press F12 and check the console for red errors'
        : `boot stalled in state "${state}" — press F12 and check the console`;
  }, 6000);

  let lastOrbitAt = 0;
  const tick = (): void => {
    rafId = window.requestAnimationFrame(tick);
    if (firstFrameSeen && (titleScreen?.visible === true || endingScreen?.visible === true)) {
      const now = performance.now();
      const orbitDt =
        lastOrbitAt > 0 ? Math.min(Math.max((now - lastOrbitAt) / 1000, 0), 0.05) : 1 / 60;
      lastOrbitAt = now;
      const orbitPose = camera.step(orbitDt, {
        lookDeltaX: 0,
        lookDeltaY: 0,
        player: { position: { x: 0, y: 0, z: 0 }, facingYaw: 0 },
        mode: 'follow',
        idleTime: 0
      });
      renderPort.setView(orbitPose);
      renderPort.render(1);
      return;
    }
    lastOrbitAt = 0;
    app.frame();
    if (!firstFrameSeen && app.snapshot().loop.frames > 0) {
      firstFrameSeen = true;
      window.clearTimeout(watchdogId);
      dismissBootOverlay();
      if (titleScreen?.visible === true) {
        app.requestPause('menu');
      }
    }
  };
  rafId = window.requestAnimationFrame(tick);

  const shutdown = (): void => {
    saveOnLeave('page-hide');
    window.clearTimeout(watchdogId);
    window.cancelAnimationFrame(rafId);
    window.removeEventListener('keydown', handlePauseKey);
    window.removeEventListener('keydown', handleV4Key, true);
    window.removeEventListener('error', handleWindowError);
    window.removeEventListener('unhandledrejection', handleUnhandledRejection);
    pauseNewGame.removeEventListener('click', handlePauseNewGameClick);
    pauseRecall.removeEventListener('click', handlePauseRecallClick);
    pauseViewEnding.removeEventListener('click', handlePauseViewEndingClick);
    keyBindingsPanelRef?.dispose?.();
    canvas.removeEventListener('pointerdown', handleCanvasPointer);
    canvas.removeEventListener('contextmenu', handleCanvasContextMenu);
    inputSource.dispose();
    unbindEvents();
    unbindPreload();
    releaseAudioGesture();
    audio.dispose();
    onboardingEl.remove();
    compassBar.dispose();
    hintCard.dispose();
    actBanner.dispose();
    missionTracker.dispose();
    stancePill.dispose();
    hud.dispose();
    v4Runtime?.dispose();
    disarmPauseNewGame();
    endingDisposed = true;
    titleScreen?.dispose();
    endingScreen?.dispose();
    pauseOverlay.dispose();
    app.dispose();
  };
  window.addEventListener('pagehide', shutdown, { once: true });

  const devEnabled =
    isDevBuild || (typeof window !== 'undefined' && new URLSearchParams(window.location.search).has('log'));
  if (devEnabled) {
    // Manual inspection hook for the debug overlay / console (dev builds or with ?log=1).
    (window as unknown as { __gearwright?: App }).__gearwright = app;
    // Dev-only inspection socket (ARCH §37: debug tooling is additive and all-off in
    // production without ?log=1). The headless suites can prove every system, but they cannot prove
    // the *composition* — which is exactly what the browser checks are for. This
    // exposes handles the harness can read (player pose, camera yaw, the focus target,
    // progression's derived state) and one action the tests already use, `teleport`,
    // so a walkthrough can be driven to a specific vantage instead of guessed at.
    // Nothing here changes ownership or a contract: production builds expose nothing without ?log=1.
    (window as unknown as { __gearwrightDev?: unknown }).__gearwrightDev = {
      player,
      camera,
      interaction,
      manipulation,
      progression,
      // The live machine graph (ADR-018 / §23): the Crucible's proof reads *derived machine
      // state*, which exists independently of a puzzle's §25 gating — so a check can prove a
      // machine's ceiling before the branch has been unlocked. Dev-only, like everything here.
      machineState: (machineId: string) => graph.machineState(machineId),
      // The §25 state machine's own read (failed requirement ids + state), so a browser check
      // can prove a *refusal* on an open puzzle — the graph says what the machine does, this
      // says what the game told the player about it. Dev-only, like everything here.
      puzzle: (puzzleId: string) => {
        const system = puzzleSystemById.get(puzzleId);
        return system === undefined
          ? null
          : { state: system.state, reasonCodes: [...system.reasonCodes] };
      },
      // §25 gating is honest: on a fresh save every branch puzzle is `Locked` and publishes no
      // reasons, so a browser check could prove a machine's refusal but never the *reason* the
      // player reads. This walks the SM through `unlock()`/`begin()` — the same two calls
      // `syncBranchAccess` makes when a branch opens — which is the only way a scenario can
      // put a puzzle in the state a player reaches after A + B. Dev-only, like everything here.
      puzzleOpen: (puzzleId: string) => {
        const system = puzzleSystemById.get(puzzleId);
        if (system === undefined) return null;
        system.unlock();
        system.begin();
        return { state: system.state };
      },
      // Dev-only: seed materials so a browser check can drive the §28 forge without
      // replaying all eleven milestones. It writes through the same InventorySystem API the
      // reward system uses, so it cannot produce a state the game could not reach — it only
      // skips the walk. Nothing else in the game can reach this object.
      grantMaterials: (counts: Readonly<Record<string, number>>) => {
        for (const [kind, amount] of Object.entries(counts)) {
          inventory.addMaterial(kind as (typeof MATERIAL_KINDS)[number], amount);
        }
        return inventory.materialCounts;
      },
      hazardStates: () => latestHazardStates,
      v4: () => v4Runtime?.debugState() ?? null,
      rangeState: () => ({
        totalHits: latestRangeTotalHits,
        targets: rangeTargetRenderStates
      }),
      destructibles: () => ({
        intact: destructibles.intactCount,
        total: destructibles.propCount,
        debris: destructibles.liveDebrisCount,
        states: destructibles.renderStates()
      }),
      readUpgrades: () => {
        const next = nextForgeOption();
        return {
          interactionRange: interaction.range,
          carrySpeedScale: upgrades.valueOf('carrySpeedScale', CARRY_WALK_SCALE),
          carryWalkScale: upgrades.valueOf('carrySpeedScale', CARRY_WALK_SCALE),
          carryRunScale: upgrades.valueOf('carrySpeedScale', CARRY_RUN_SCALE),
          rotateSpeedScale: upgrades.valueOf('rotateSpeedScale', 1),
          levels: upgrades.snapshot(),
          next:
            next === null
              ? null
              : { id: next.id, title: next.title, level: next.level, maxLevel: next.maxLevel }
        };
      },
      // Read live, not snapshot at boot: the harness proves the player's body is built,
      // drawn and standing on the simulated position.
      character: () => renderPort.characterFacts?.() ?? null,
      // The weapon mount is stance-derived (core/weapon-mount.ts), so a live run can prove the
      // hands are not chasing it: while the player stands still the muzzle must not move at all.
      weaponMount: () => ({
        muzzle: { ...weaponMountScratch.muzzle },
        aimDirection: { ...weaponMountScratch.aimDirection }
      }),
      // The mount the *picture* is drawn from (interpolated stance). The hands follow this one, so
      // a stability measurement has to compare them against it, not against the fixed step's.
      weaponMountPresent: () => ({
        muzzle: { ...presentMountScratch.muzzle },
        aimDirection: { ...presentMountScratch.aimDirection }
      }),
      // Weapons (16/10/2026): the `guns` scenario reads the live view + counters. `null`
      // when `?guns=0`, which is exactly how that escape hatch is verified.
      weapon: () =>
        weapons === null ? null : { view: weapons.snapshot(), stats: weapons.stats() },
      weaponEffects: () =>
        weaponEffects === null
          ? null
          : { tracers: weaponEffects.drawnTracers, impacts: weaponEffects.drawnImpacts },
      // The renderer's own budget counters (draw calls / triangles). The weapons pass claims
      // its pools are flat, and this is how that claim is measured rather than asserted.
      renderStats: () => renderPort.stats(),
      // The audio port reports its own state and last cue, so a browser check can tell
      // "silent because no context" from "silent because the unlock never happened".
      audio,
      level: {
        branch: {
          P1_INTERACTABLES,
          P1_CARRYABLES,
          P1_SOCKETS,
          P2_CARRYABLES,
          P2_SOCKETS,
          P3_CARRYABLES,
          P3_SOCKETS,
          BM1_CARRYABLES,
          BM1_SOCKETS,
          BM1_PROPS,
          B1_CARRYABLES,
          B1_SOCKETS,
          B2_CARRYABLES,
          B2_SOCKETS,
          B3_CARRYABLES,
          B3_SOCKETS,
          BM2_CARRYABLES,
          BM2_SOCKETS,
          BM2_PROPS,
          C1_CARRYABLES,
          C1_SOCKETS,
          C2_CARRYABLES,
          C2_SOCKETS,
          C3_CARRYABLES,
          C3_SOCKETS,
          CM3_CARRYABLES,
          CM3_SOCKETS,
          CM3_PROPS
        },
        hubInteractables
      }
    };
  }
}

/** PLAN T6.5: keyboard + mouse game — say so on touch-only devices instead of booting a dead game. */
function touchOnly(win: Window): boolean {
  try {
    return win.matchMedia('(pointer: coarse)').matches && !win.matchMedia('(any-pointer: fine)').matches;
  } catch {
    return false;
  }
}

if (touchOnly(window) && !new URLSearchParams(window.location.search).has('forceDesktop')) {
  const notice = document.createElement('div');
  notice.className = 'gw-title';
  const panel = document.createElement('div');
  panel.className = 'gw-title-panel';
  const heading = document.createElement('h1');
  heading.className = 'gw-title-name';
  heading.textContent = 'GEARWRIGHT';
  const text = document.createElement('p');
  text.className = 'gw-title-tagline';
  text.textContent = 'This game needs a keyboard and mouse. Open it on a desktop or laptop.';
  const tryAnyway = document.createElement('button');
  tryAnyway.type = 'button';
  tryAnyway.className = 'gw-pause-resume';
  tryAnyway.textContent = 'Try anyway';
  tryAnyway.addEventListener('click', () => {
    notice.remove();
    boot();
  });
  panel.append(heading, text, tryAnyway);
  notice.append(panel);
  document.body.append(notice);
  document.getElementById('boot-status')?.remove();
} else {
  boot();
}