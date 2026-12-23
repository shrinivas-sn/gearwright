/**
 * CONTENT — staged action ids (ARCH §24.1, §12.2; ADR-018).
 *
 * A staged puzzle's order is made of *player actions*, not of geometry: priming a
 * machine is something the player does at a prop, and the machine definition declares
 * which actions prime it (`MachineDefinition.primingActions`). The ids therefore live
 * in content, next to the puzzle that uses them.
 *
 * The composition never hard-codes a puzzle: it logs a prop press only when the prop's
 * id appears in `STAGED_ACTIONS`. Adding a staged machine is therefore one entry here
 * plus its machine/puzzle data — never a new branch in `main.ts`.
 */

/**
 * BM-1's three priming lines. **Order-flexible** (§7: "1 structure, order-flexible
 * priming"): the priming stage is complete once all three have been performed, in
 * whatever order the player finds them.
 */
export const BM1_PRIMING_ACTIONS: ReadonlyArray<string> = [
  'bm1/prime-feed',
  'bm1/prime-return',
  'bm1/prime-bleed'
];

/**
 * BM-1's activation: the engage lever. It must be thrown *after* priming, which is
 * what the puzzle's ordered-sequence requirement witnesses (ADR-018).
 */
export const BM1_ENGAGE_ACTION = 'bm1/engage';

/**
 * BM-2's three priming lines (Branch B's staged final machine). Same shape as BM-1's:
 * **order-flexible** coverage, so the stage is a small open problem rather than a lock.
 */
export const BM2_PRIMING_ACTIONS: ReadonlyArray<string> = [
  'bm2/prime-inlet',
  'bm2/prime-outlet',
  'bm2/prime-drain'
];

/** BM-2's activation: the throttle lever, thrown *after* priming (ADR-018). */
export const BM2_ENGAGE_ACTION = 'bm2/engage';

/**
 * CM-3's three priming lines (Branch C's staged capstone). Same shape as BM-1's and BM-2's:
 * **order-flexible** coverage, so the stage is a small open problem rather than a lock. The
 * Crucible names its own lines — blast, quench and slag — because a branch's content should
 * read as its own machine, not as a relabelled copy of the last one.
 */
export const CM3_PRIMING_ACTIONS: ReadonlyArray<string> = [
  'cm3/prime-blast',
  'cm3/prime-quench',
  'cm3/prime-slag'
];

/** CM-3's activation: the pour lever, thrown *after* priming (ADR-018). */
export const CM3_ENGAGE_ACTION = 'cm3/engage';

/** F1 "Regulator Drive" priming lines (Finale). */
export const F1_PRIMING_ACTIONS: ReadonlyArray<string> = [
  'f1/prime-1',
  'f1/prime-2',
  'f1/prime-3'
];

/** F1's activation: the engage lever, thrown *after* priming. */
export const F1_ENGAGE_ACTION = 'f1/engage';

/** Every staged action the game ships — the composition's allow-list. */
export const STAGED_ACTIONS: ReadonlyArray<string> = [
  ...BM1_PRIMING_ACTIONS,
  BM1_ENGAGE_ACTION,
  ...BM2_PRIMING_ACTIONS,
  BM2_ENGAGE_ACTION,
  ...CM3_PRIMING_ACTIONS,
  CM3_ENGAGE_ACTION,
  ...F1_PRIMING_ACTIONS,
  F1_ENGAGE_ACTION
];

/** True when an interaction target is a staged action the history must record. */
export function isStagedAction(id: string): boolean {
  return STAGED_ACTIONS.includes(id);
}
