/**
 * CONTENT — machine definitions (ARCH §23.1, §40 `data/`).
 *
 * A machine is data: the nodes it is scoped to, the **declared adjacencies** that
 * only the machine knows, and the outputs validation may read. Nothing here is a
 * transform, so a machine's meaning cannot drift with the visuals (§24.3).
 *
 * M5 authors the machine P1 assembles. Its placement (which sockets exist where,
 * and that both shafts start mounted) is level data — `levels/branch-a.ts` — so the
 * same machine definition can be placed more than once, exactly like a socket.
 */

import type { MachineDefinition } from '../game-state/component-model.ts';
import { BM1_PRIMING_ACTIONS, BM2_PRIMING_ACTIONS, CM3_PRIMING_ACTIONS, F1_PRIMING_ACTIONS } from './actions.ts';

/**
 * P1 "First Mesh" — carry a gear into the mesh socket and the two shafts become one
 * drive. The link exists *only while* a component carrying `gear` and a rotation
 * `through` port occupies `socket-mesh`, so a blanking plate that physically fits
 * cannot complete it (ARCH §21.4: snapping never decides completion).
 */
export const P1_MESH_MACHINE: MachineDefinition = {
  id: 'P1-mesh',
  title: 'First Mesh',
  rootNodes: [
    { kind: 'component', id: 'shaft-a' },
    { kind: 'component', id: 'shaft-b' }
  ],
  links: [
    {
      id: 'link-mesh',
      viaSocketId: 'socket-mesh',
      viaTags: ['gear'],
      carrier: 'rotation',
      from: { kind: 'component', id: 'shaft-a' },
      to: { kind: 'component', id: 'shaft-b' }
      // The sense comes from the shaft's `drive` port and is flipped by whichever
      // part declares `reverses` (an idler gear turns the driven shaft the other
      // way) — direction stays a property of the parts, not of the wiring.
    }
  ],
  outputs: [{ node: { kind: 'component', id: 'shaft-b' }, kind: 'rotation' }],
  // Declared ceiling: above it the machine reports `overpressure` (§24.1 safety).
  maxOutput: 1.5
};

/**
 * P2 "Right Turn" (M8). One declared adjacency: a gear in the mesh socket bridges
 * the crank to the output.
 *
 * The **sense is not declared here** — it comes from the crank's `drive` port and is
 * flipped by whichever gear declares `reverses`. So a plain gear leaves the output
 * `cw` and an idler flips it to `ccw`, purely from capability data: the
 * rotation-direction predicate (§7) is a consequence of the parts, never of wiring,
 * and no code knows what an "idler" is.
 */
export const P2_RIGHT_TURN_MACHINE: MachineDefinition = {
  id: 'P2-right-turn',
  title: 'Right Turn',
  rootNodes: [
    { kind: 'component', id: 'p2-crank' },
    { kind: 'component', id: 'p2-output' }
  ],
  links: [
    {
      id: 'link-p2-mesh',
      viaSocketId: 'socket-p2-mesh',
      viaTags: ['gear'],
      carrier: 'rotation',
      from: { kind: 'component', id: 'p2-crank' },
      to: { kind: 'component', id: 'p2-output' }
    }
  ],
  outputs: [{ node: { kind: 'component', id: 'p2-output' }, kind: 'rotation' }],
  maxOutput: 1.5
};

/**
 * P3 "Three Valves" (M8). One boiler, two outlets, three declared runs:
 *
 *   - `link-p3-valve-a`  boiler → main      (valve A)
 *   - `link-p3-valve-b`  boiler → aux       (valve B)
 *   - `link-p3-valve-c-main` / `-c-aux`  boiler → both  (valve C is a cross-run)
 *
 * Two links deliberately share `socket-p3-valve-c`, which is how a *single* placed
 * part can satisfy both outlets — a multi-solution puzzle expressed entirely as
 * declared adjacency (§24.3), with no bespoke routing code. `maxOutput` sits above
 * every reachable sum so a correctly routed machine never reports `overpressure`;
 * the shut-off valve's declared block is what jams it instead.
 */
export const P3_THREE_VALVES_MACHINE: MachineDefinition = {
  id: 'P3-three-valves',
  title: 'Three Valves',
  rootNodes: [
    { kind: 'component', id: 'p3-boiler' },
    { kind: 'component', id: 'p3-out-main' },
    { kind: 'component', id: 'p3-out-aux' }
  ],
  links: [
    {
      id: 'link-p3-valve-a',
      viaSocketId: 'socket-p3-valve-a',
      viaTags: ['pipe'],
      carrier: 'pressure',
      from: { kind: 'component', id: 'p3-boiler' },
      to: { kind: 'component', id: 'p3-out-main' }
    },
    {
      id: 'link-p3-valve-b',
      viaSocketId: 'socket-p3-valve-b',
      viaTags: ['pipe'],
      carrier: 'pressure',
      from: { kind: 'component', id: 'p3-boiler' },
      to: { kind: 'component', id: 'p3-out-aux' }
    },
    {
      id: 'link-p3-valve-c-main',
      viaSocketId: 'socket-p3-valve-c',
      viaTags: ['pipe'],
      carrier: 'pressure',
      from: { kind: 'component', id: 'p3-boiler' },
      to: { kind: 'component', id: 'p3-out-main' }
    },
    {
      id: 'link-p3-valve-c-aux',
      viaSocketId: 'socket-p3-valve-c',
      viaTags: ['pipe'],
      carrier: 'pressure',
      from: { kind: 'component', id: 'p3-boiler' },
      to: { kind: 'component', id: 'p3-out-aux' }
    }
  ],
  outputs: [
    { node: { kind: 'component', id: 'p3-out-main' }, kind: 'pressure' },
    { node: { kind: 'component', id: 'p3-out-aux' }, kind: 'pressure' }
  ],
  maxOutput: 3
};

/**
 * BM-1 "Pressure Dynamo" (ADR-018, ARCH §7) — the branch machine, and the MVP's one
 * **staged** puzzle: assembly → priming → activation.
 *
 * Four fixed nodes and two declared runs:
 *
 *   - `link-bm1-drive`  bm1-crank → bm1-dynamo  (a gear in `socket-bm1-drive`)
 *   - `link-bm1-line`   bm1-boiler → bm1-gauge  (a pipe in `socket-bm1-line`)
 *
 * The two carriers are deliberately kept on **separate output nodes**: `MachineGraph`
 * records one node state per node (the alphabetically-first carrier that reaches it
 * wins), so hanging a rotation output and a pressure output on the same component
 * would report one carrier's value under the other's kind. Two nodes is also the
 * physically honest reading — the dynamo turns, the gauge reads.
 *
 * `primingActions` is the *only* thing here that is not graph data: §24.1's `primed`
 * state is a question about what the player did, answered from the §12.2 action
 * history (ADR-018). It is declared per machine so the validator never hard-codes a
 * puzzle id.
 */
export const BM1_PRESSURE_DYNAMO: MachineDefinition = {
  id: 'BM-1',
  title: 'Pressure Dynamo',
  rootNodes: [
    { kind: 'component', id: 'bm1-crank' },
    { kind: 'component', id: 'bm1-dynamo' },
    { kind: 'component', id: 'bm1-boiler' },
    { kind: 'component', id: 'bm1-gauge' }
  ],
  links: [
    {
      id: 'link-bm1-drive',
      viaSocketId: 'socket-bm1-drive',
      viaTags: ['gear'],
      carrier: 'rotation',
      from: { kind: 'component', id: 'bm1-crank' },
      to: { kind: 'component', id: 'bm1-dynamo' }
    },
    {
      id: 'link-bm1-line',
      viaSocketId: 'socket-bm1-line',
      viaTags: ['pipe'],
      carrier: 'pressure',
      from: { kind: 'component', id: 'bm1-boiler' },
      to: { kind: 'component', id: 'bm1-gauge' }
    }
  ],
  outputs: [
    { node: { kind: 'component', id: 'bm1-dynamo' }, kind: 'rotation' },
    { node: { kind: 'component', id: 'bm1-gauge' }, kind: 'pressure' }
  ],
  // Above every reachable value (each output is 1), so a correctly built dynamo never
  // reports `overpressure`; the shut-off valve's declared block is what jams it.
  maxOutput: 1.5,
  primingActions: BM1_PRIMING_ACTIONS
};

/**
 * B1 "Feedwater" (Branch B) — the branch's entry/teaching machine, and the first
 * shipped puzzle to use the `componentAt` requirement kind.
 *
 * A boiler feeds an outlet through two parallel ports on a header:
 *
 *   - `link-b1-flow-a`  boiler → outlet  (a pipe in `socket-b1-flow-a`)
 *   - `link-b1-flow-b`  boiler → outlet  (a pipe in `socket-b1-flow-b`)
 *
 * Both links reach the same output node, so a single correctly seated valve already
 * powers the outlet — which is exactly why the puzzle *also* asks that both ports are
 * occupied (`componentAt`). The two predicates catch different failures: `connected`
 * and `output` catch a shut-off valve (it fits and conducts nothing), `componentAt`
 * catches the half-done circuit. No new mechanic, no new code.
 */
export const B1_FEEDWATER_MACHINE: MachineDefinition = {
  id: 'B1-feedwater',
  title: 'Feedwater',
  rootNodes: [
    { kind: 'component', id: 'b1-boiler' },
    { kind: 'component', id: 'b1-header' },
    { kind: 'component', id: 'b1-outlet' }
  ],
  links: [
    {
      id: 'link-b1-flow-a',
      viaSocketId: 'socket-b1-flow-a',
      viaTags: ['pipe'],
      carrier: 'pressure',
      from: { kind: 'component', id: 'b1-boiler' },
      to: { kind: 'component', id: 'b1-outlet' }
    },
    {
      id: 'link-b1-flow-b',
      viaSocketId: 'socket-b1-flow-b',
      viaTags: ['pipe'],
      carrier: 'pressure',
      from: { kind: 'component', id: 'b1-boiler' },
      to: { kind: 'component', id: 'b1-outlet' }
    }
  ],
  outputs: [{ node: { kind: 'component', id: 'b1-outlet' }, kind: 'pressure' }],
  // Above both parallel runs (1 each), so a correctly plumbed header never reports
  // `overpressure`.
  maxOutput: 3
};

/**
 * BM-2 "Steam Engine" (Branch B) — the thermal branch's staged final machine, and
 * the second instance of ADR-018's assembly → priming → activation pattern. It is
 * deliberately the same *shape* as BM-1 (two carriers, two output nodes, three
 * priming lines, one ordered activation) because the point of a second branch is
 * that the machinery generalises, not that every branch invents a mechanic.
 *
 *   - `link-bm2-drive`  bm2-crank → bm2-flywheel  (a gear in `socket-bm2-drive`)
 *   - `link-bm2-steam`  bm2-boiler → bm2-condenser  (a pipe in `socket-bm2-steam`)
 */
export const BM2_STEAM_ENGINE: MachineDefinition = {
  id: 'BM-2',
  title: 'Steam Engine',
  rootNodes: [
    { kind: 'component', id: 'bm2-crank' },
    { kind: 'component', id: 'bm2-flywheel' },
    { kind: 'component', id: 'bm2-boiler' },
    { kind: 'component', id: 'bm2-condenser' }
  ],
  links: [
    {
      id: 'link-bm2-drive',
      viaSocketId: 'socket-bm2-drive',
      viaTags: ['gear'],
      carrier: 'rotation',
      from: { kind: 'component', id: 'bm2-crank' },
      to: { kind: 'component', id: 'bm2-flywheel' }
    },
    {
      id: 'link-bm2-steam',
      viaSocketId: 'socket-bm2-steam',
      viaTags: ['pipe'],
      carrier: 'pressure',
      from: { kind: 'component', id: 'bm2-boiler' },
      to: { kind: 'component', id: 'bm2-condenser' }
    }
  ],
  outputs: [
    { node: { kind: 'component', id: 'bm2-flywheel' }, kind: 'rotation' },
    { node: { kind: 'component', id: 'bm2-condenser' }, kind: 'pressure' }
  ],
  maxOutput: 1.5,
  primingActions: BM2_PRIMING_ACTIONS
};

/**
 * B2 "Governor" (Branch B) — the thermal branch's **combining machine** (§6 beat 3).
 *
 * Branch A's combining machine (P2) teaches that a drive has a *sense*; Branch B's
 * combines that lesson with the branch's own two-carrier machinery, on one frame:
 *
 *   - `link-b2-drive`  b2-crank → b2-governor  (a gear in `socket-b2-drive`)
 *   - `link-b2-steam`  b2-boiler → b2-gauge    (a pipe in `socket-b2-steam`)
 *
 * Neither link declares a sense: the crank's `drive` port seeds `cw` and whichever part
 * bridges the link flips it if it declares `reverses` — so the direction predicate
 * (§7) stays a property of the *parts*, exactly as it is for P2, and the same content
 * (a plain gear vs an idler) decides it here too. Nothing in code knows what a
 * "governor" is.
 *
 * The two carriers are kept on separate output nodes, the rule BM-1 records:
 * `MachineGraph` keeps one node state per node (the alphabetically-first carrier wins),
 * so a rotation output and a pressure output on one component would report one
 * carrier's value under the other's kind. Two nodes is also the honest reading — the
 * governor turns, the gauge reads.
 */
export const B2_GOVERNOR_MACHINE: MachineDefinition = {
  id: 'B2-governor',
  title: 'Governor',
  rootNodes: [
    { kind: 'component', id: 'b2-crank' },
    { kind: 'component', id: 'b2-governor' },
    { kind: 'component', id: 'b2-boiler' },
    { kind: 'component', id: 'b2-gauge' }
  ],
  links: [
    {
      id: 'link-b2-drive',
      viaSocketId: 'socket-b2-drive',
      viaTags: ['gear'],
      carrier: 'rotation',
      from: { kind: 'component', id: 'b2-crank' },
      to: { kind: 'component', id: 'b2-governor' }
    },
    {
      id: 'link-b2-steam',
      viaSocketId: 'socket-b2-steam',
      viaTags: ['pipe'],
      carrier: 'pressure',
      from: { kind: 'component', id: 'b2-boiler' },
      to: { kind: 'component', id: 'b2-gauge' }
    }
  ],
  outputs: [
    { node: { kind: 'component', id: 'b2-governor' }, kind: 'rotation' },
    { node: { kind: 'component', id: 'b2-gauge' }, kind: 'pressure' }
  ],
  // Above every reachable value (each output is 1), so a correctly built governor never
  // reports `overpressure`; the shut-off valve's declared block is what jams it.
  maxOutput: 1.5
};

/**
 * B3 "Bypass" (Branch B) — the Thermal Line's **open-ended problem** (§7 template beat 4),
 * the beat Branch A ships as P3 "Three Valves".
 *
 * One boiler feeds two consumers through a three-port header:
 *
 *   - `link-b3-route-a`  boiler → heating coil   (a pipe in `socket-b3-route-a`)
 *   - `link-b3-route-b`  boiler → drawoff        (a pipe in `socket-b3-route-b`)
 *   - `link-b3-route-c-heat` / `-drain`  boiler → **both** (a pipe in `socket-b3-route-c`)
 *
 * The cross-run is the whole design: because route C declares two links, A+B, A+C and B+C
 * all satisfy the machine, and no socket is "the answer". That is what §7 means by an
 * open-ended problem — the requirements are output conditions, and the arrangement is the
 * player's.
 *
 * `maxOutput` sits above the largest reachable value (route A and route C can both reach
 * the heating coil, i.e. 2), so a correctly built bypass never reports `overpressure`; the
 * shut-off valve's declared block is what jams a run.
 */
export const B3_BYPASS_MACHINE: MachineDefinition = {
  id: 'B3-bypass',
  title: 'Bypass',
  rootNodes: [
    { kind: 'component', id: 'b3-boiler' },
    { kind: 'component', id: 'b3-header' },
    { kind: 'component', id: 'b3-out-heat' },
    { kind: 'component', id: 'b3-out-drain' }
  ],
  links: [
    {
      id: 'link-b3-route-a',
      viaSocketId: 'socket-b3-route-a',
      viaTags: ['pipe'],
      carrier: 'pressure',
      from: { kind: 'component', id: 'b3-boiler' },
      to: { kind: 'component', id: 'b3-out-heat' }
    },
    {
      id: 'link-b3-route-b',
      viaSocketId: 'socket-b3-route-b',
      viaTags: ['pipe'],
      carrier: 'pressure',
      from: { kind: 'component', id: 'b3-boiler' },
      to: { kind: 'component', id: 'b3-out-drain' }
    },
    {
      id: 'link-b3-route-c-heat',
      viaSocketId: 'socket-b3-route-c',
      viaTags: ['pipe'],
      carrier: 'pressure',
      from: { kind: 'component', id: 'b3-boiler' },
      to: { kind: 'component', id: 'b3-out-heat' }
    },
    {
      id: 'link-b3-route-c-drain',
      viaSocketId: 'socket-b3-route-c',
      viaTags: ['pipe'],
      carrier: 'pressure',
      from: { kind: 'component', id: 'b3-boiler' },
      to: { kind: 'component', id: 'b3-out-drain' }
    }
  ],
  outputs: [
    { node: { kind: 'component', id: 'b3-out-heat' }, kind: 'pressure' },
    { node: { kind: 'component', id: 'b3-out-drain' }, kind: 'pressure' }
  ],
  maxOutput: 2.5
};

/* --- Branch C "Great Crucible" --------------------------------------------- */

/**
 * C1 "Tuyere" (Branch C) — the Crucible's **entry machine**, and the first shipped puzzle
 * whose lesson is a *ceiling* rather than a connection.
 *
 *   - `link-c1-flow-a`  boiler → tuyere  (a valve in `socket-c1-flow-a`)
 *   - `link-c1-flow-b`  boiler → tuyere  (a valve in `socket-c1-flow-b`)
 *
 * Both links reach the same output, so two open valves sum to 2 and trip `maxOutput` — the
 * machine reports `overpressure`. One open valve gives exactly 1: enough to light the
 * tuyere (`min: 1`) and under the ceiling. This is the branch's teaching beat: a machine can
 * be **too** fed, and the safe answer is a counted one. A shut-off valve in either port is
 * the branch's other near-miss, caught by `unjammed` and the connection predicate instead of
 * by the ceiling, so the two failure modes have two different reasons.
 */
export const C1_TUYERE_MACHINE: MachineDefinition = {
  id: 'C1-tuyere',
  title: 'Tuyere',
  rootNodes: [
    { kind: 'component', id: 'c1-boiler' },
    { kind: 'component', id: 'c1-header' },
    { kind: 'component', id: 'c1-tuyere' }
  ],
  links: [
    {
      id: 'link-c1-flow-a',
      viaSocketId: 'socket-c1-flow-a',
      viaTags: ['pipe'],
      carrier: 'pressure',
      from: { kind: 'component', id: 'c1-boiler' },
      to: { kind: 'component', id: 'c1-tuyere' }
    },
    {
      id: 'link-c1-flow-b',
      viaSocketId: 'socket-c1-flow-b',
      viaTags: ['pipe'],
      carrier: 'pressure',
      from: { kind: 'component', id: 'c1-boiler' },
      to: { kind: 'component', id: 'c1-tuyere' }
    }
  ],
  outputs: [{ node: { kind: 'component', id: 'c1-tuyere' }, kind: 'pressure' }],
  // One run is 1; both is 2. The ceiling between them is the whole entry lesson.
  maxOutput: 1.5
};

/**
 * C2 "Quench" (Branch C) — the Crucible's **combining machine** (§6 beat 3).
 *
 * It puts Branch A's direction lesson (a drive has a *sense*) and Branch C's own ceiling
 * (a machine can be over-fed) on one frame:
 *
 *   - `link-c2-drive`  crank → vessel  (a gear in `socket-c2-drive`)
 *   - `link-c2-feed-a` / `-b`  boiler → gauge  (a valve in each quench feed)
 *
 * The sense is not declared here: the crank's `drive` port seeds `cw`, a plain gear preserves
 * it and an idler flips it — the same part-data rule P2 and B2 use, restated on the
 * Crucible. The two feeds are parallel, so seating both trips the ceiling exactly as C1 does.
 * The combination is the point: **right-handed drive, single feed.**
 */
export const C2_QUENCH_MACHINE: MachineDefinition = {
  id: 'C2-quench',
  title: 'Quench',
  rootNodes: [
    { kind: 'component', id: 'c2-crank' },
    { kind: 'component', id: 'c2-vessel' },
    { kind: 'component', id: 'c2-boiler' },
    { kind: 'component', id: 'c2-gauge' }
  ],
  links: [
    {
      id: 'link-c2-drive',
      viaSocketId: 'socket-c2-drive',
      viaTags: ['gear'],
      carrier: 'rotation',
      from: { kind: 'component', id: 'c2-crank' },
      to: { kind: 'component', id: 'c2-vessel' }
    },
    {
      id: 'link-c2-feed-a',
      viaSocketId: 'socket-c2-feed-a',
      viaTags: ['pipe'],
      carrier: 'pressure',
      from: { kind: 'component', id: 'c2-boiler' },
      to: { kind: 'component', id: 'c2-gauge' }
    },
    {
      id: 'link-c2-feed-b',
      viaSocketId: 'socket-c2-feed-b',
      viaTags: ['pipe'],
      carrier: 'pressure',
      from: { kind: 'component', id: 'c2-boiler' },
      to: { kind: 'component', id: 'c2-gauge' }
    }
  ],
  outputs: [
    { node: { kind: 'component', id: 'c2-vessel' }, kind: 'rotation' },
    { node: { kind: 'component', id: 'c2-gauge' }, kind: 'pressure' }
  ],
  maxOutput: 1.5
};

/**
 * C3 "Slag Run" (Branch C) — the Crucible's **open-ended problem** (§7 template beat 4).
 *
 * One furnace feeds two consumers (the casting floor and the quench tank) through a three-port
 * header:
 *
 *   - `link-c3-route-a`  boiler → casting floor
 *   - `link-c3-route-b`  boiler → quench tank
 *   - `link-c3-route-c-cast` / `-quench`  boiler → **both**
 *
 * Route C is the branch's cross-run: one part satisfies both connections. The carrier enters
 * that one part **once** and is routed to both consumers, so each reads **1** — the graph
 * deduplicates the shared bridge's inflow per source/part (17/12/2026; the old per-link
 * inflow summed the same feed twice and read 2). The ceiling is what makes the beat *open*
 * instead of a lock:
 *
 *   - `A+B`  → each consumer reads 1     (under the ceiling)
 *   - `C`    → each consumer reads 1     (the cross-run's own value, under the ceiling)
 *   - `A+C`  → one consumer reads 2      (over the ceiling)
 *   - `B+C`  → one consumer reads 2      (over the ceiling)
 *
 * `maxOutput: 1.5` sits between those two groups on purpose: it accepts the cross-run as a
 * complete answer and refuses stacking another run on top of it. Two genuinely different
 * accepted builds, and the trap is the same one C1 taught — the player has to count the feeds,
 * not just make the connections.
 */
export const C3_SLAG_MACHINE: MachineDefinition = {
  id: 'C3-slag',
  title: 'Slag Run',
  rootNodes: [
    { kind: 'component', id: 'c3-boiler' },
    { kind: 'component', id: 'c3-header' },
    { kind: 'component', id: 'c3-out-cast' },
    { kind: 'component', id: 'c3-out-quench' }
  ],
  links: [
    {
      id: 'link-c3-route-a',
      viaSocketId: 'socket-c3-route-a',
      viaTags: ['pipe'],
      carrier: 'pressure',
      from: { kind: 'component', id: 'c3-boiler' },
      to: { kind: 'component', id: 'c3-out-cast' }
    },
    {
      id: 'link-c3-route-b',
      viaSocketId: 'socket-c3-route-b',
      viaTags: ['pipe'],
      carrier: 'pressure',
      from: { kind: 'component', id: 'c3-boiler' },
      to: { kind: 'component', id: 'c3-out-quench' }
    },
    {
      id: 'link-c3-route-c-cast',
      viaSocketId: 'socket-c3-route-c',
      viaTags: ['pipe'],
      carrier: 'pressure',
      from: { kind: 'component', id: 'c3-boiler' },
      to: { kind: 'component', id: 'c3-out-cast' }
    },
    {
      id: 'link-c3-route-c-quench',
      viaSocketId: 'socket-c3-route-c',
      viaTags: ['pipe'],
      carrier: 'pressure',
      from: { kind: 'component', id: 'c3-boiler' },
      to: { kind: 'component', id: 'c3-out-quench' }
    }
  ],
  outputs: [
    { node: { kind: 'component', id: 'c3-out-cast' }, kind: 'pressure' },
    { node: { kind: 'component', id: 'c3-out-quench' }, kind: 'pressure' }
  ],
  maxOutput: 1.5
};

/**
 * CM-3 "Great Crucible" (Branch C) — the Crucible's staged final machine, and the third
 * instance of ADR-018's assembly → priming → activation pattern. Deliberately the same
 * *shape* as BM-1 and BM-2 (two carriers on two separate output nodes, three priming lines,
 * one ordered activation) because a third branch proves the machinery generalises.
 *
 *   - `link-cm3-drive`  cm3-crank → cm3-vessel  (a gear in `socket-cm3-drive`)
 *   - `link-cm3-feed`   cm3-boiler → cm3-outlet  (a pipe in `socket-cm3-feed`)
 *
 * The capstone adds the branch's two earlier lessons to the staged pattern: the drive must
 * turn **clockwise** (so the plain gear is the answer and the idler is the near-miss), and
 * the feed must stay unjammed (the shut-off valve fits the port and conducts nothing).
 */
export const CM3_GREAT_CRUCIBLE: MachineDefinition = {
  id: 'CM-3',
  title: 'Great Crucible',
  rootNodes: [
    { kind: 'component', id: 'cm3-crank' },
    { kind: 'component', id: 'cm3-vessel' },
    { kind: 'component', id: 'cm3-boiler' },
    { kind: 'component', id: 'cm3-outlet' }
  ],
  links: [
    {
      id: 'link-cm3-drive',
      viaSocketId: 'socket-cm3-drive',
      viaTags: ['gear'],
      carrier: 'rotation',
      from: { kind: 'component', id: 'cm3-crank' },
      to: { kind: 'component', id: 'cm3-vessel' }
    },
    {
      id: 'link-cm3-feed',
      viaSocketId: 'socket-cm3-feed',
      viaTags: ['pipe'],
      carrier: 'pressure',
      from: { kind: 'component', id: 'cm3-boiler' },
      to: { kind: 'component', id: 'cm3-outlet' }
    }
  ],
  outputs: [
    { node: { kind: 'component', id: 'cm3-vessel' }, kind: 'rotation' },
    { node: { kind: 'component', id: 'cm3-outlet' }, kind: 'pressure' }
  ],
  maxOutput: 1.5,
  primingActions: CM3_PRIMING_ACTIONS
};

export const W1_TRAIN_MACHINE: MachineDefinition = {
  id: 'W1-train',
  title: 'Gear Train',
  rootNodes: [
    { kind: 'component', id: 'w1-shaft' },
    { kind: 'component', id: 'w1-lay' },
    { kind: 'component', id: 'w1-wheel' }
  ],
  links: [
    {
      id: 'link-w1-first',
      viaSocketId: 'socket-w1-first',
      viaTags: ['gear'],
      carrier: 'rotation',
      from: { kind: 'component', id: 'w1-shaft' },
      to: { kind: 'component', id: 'w1-lay' }
    },
    {
      id: 'link-w1-second',
      viaSocketId: 'socket-w1-second',
      viaTags: ['gear'],
      carrier: 'rotation',
      from: { kind: 'component', id: 'w1-lay' },
      to: { kind: 'component', id: 'w1-wheel' }
    }
  ],
  outputs: [{ node: { kind: 'component', id: 'w1-wheel' }, kind: 'rotation' }],
  maxOutput: 4
};

export const W2_STOPCOCKS_MACHINE: MachineDefinition = {
  id: 'W2-stopcocks',
  title: 'Stopcocks',
  rootNodes: [
    { kind: 'component', id: 'w2-boiler-1' },
    { kind: 'component', id: 'w2-boiler-2' },
    { kind: 'component', id: 'w2-boiler-3' },
    { kind: 'component', id: 'w2-manifold' },
    { kind: 'component', id: 'w2-gauge' }
  ],
  links: [
    {
      id: 'link-w2-feed-1',
      viaSocketId: 'socket-w2-feed-1',
      viaTags: ['pipe'],
      carrier: 'pressure',
      from: { kind: 'component', id: 'w2-boiler-1' },
      to: { kind: 'component', id: 'w2-manifold' },
      gate: 'gate/w2-1'
    },
    {
      id: 'link-w2-feed-2',
      viaSocketId: 'socket-w2-feed-2',
      viaTags: ['pipe'],
      carrier: 'pressure',
      from: { kind: 'component', id: 'w2-boiler-2' },
      to: { kind: 'component', id: 'w2-manifold' },
      gate: 'gate/w2-2'
    },
    {
      id: 'link-w2-feed-3',
      viaSocketId: 'socket-w2-feed-3',
      viaTags: ['pipe'],
      carrier: 'pressure',
      from: { kind: 'component', id: 'w2-boiler-3' },
      to: { kind: 'component', id: 'w2-manifold' },
      gate: 'gate/w2-3'
    },
    {
      id: 'link-w2-out',
      viaSocketId: 'socket-w2-out',
      viaTags: ['pipe'],
      carrier: 'pressure',
      from: { kind: 'component', id: 'w2-manifold' },
      to: { kind: 'component', id: 'w2-gauge' }
    }
  ],
  outputs: [{ node: { kind: 'component', id: 'w2-gauge' }, kind: 'pressure' }],
  maxOutput: 4
};

export const W3_TURBINE_MACHINE: MachineDefinition = {
  id: 'W3-turbine',
  title: 'Turbine',
  rootNodes: [
    { kind: 'component', id: 'w3-boiler' },
    { kind: 'component', id: 'w3-turbine' },
    { kind: 'component', id: 'w3-wheel' }
  ],
  links: [
    {
      id: 'link-w3-steam',
      viaSocketId: 'socket-w3-steam',
      viaTags: ['pipe'],
      carrier: 'pressure',
      from: { kind: 'component', id: 'w3-boiler' },
      to: { kind: 'component', id: 'w3-turbine' }
    },
    {
      id: 'link-w3-drive',
      viaSocketId: 'socket-w3-drive',
      viaTags: ['gear'],
      carrier: 'rotation',
      from: { kind: 'component', id: 'w3-turbine' },
      to: { kind: 'component', id: 'w3-wheel' }
    }
  ],
  outputs: [
    { node: { kind: 'component', id: 'w3-turbine' }, kind: 'pressure' },
    { node: { kind: 'component', id: 'w3-wheel' }, kind: 'rotation' }
  ],
  maxOutput: 4
};

export const F1_DRIVE_MACHINE: MachineDefinition = {
  id: 'F1-drive',
  title: 'Regulator Drive',
  rootNodes: [
    { kind: 'component', id: 'f1-boiler-1' },
    { kind: 'component', id: 'f1-boiler-2' },
    { kind: 'component', id: 'f1-boiler-3' },
    { kind: 'component', id: 'f1-manifold' },
    { kind: 'component', id: 'f1-turbine' },
    { kind: 'component', id: 'f1-lay' },
    { kind: 'component', id: 'f1-wheel' }
  ],
  links: [
    { id: 'link-f1-feed-1', viaSocketId: 'socket-f1-feed-1', viaTags: ['pipe'], carrier: 'pressure', from: { kind: 'component', id: 'f1-boiler-1' }, to: { kind: 'component', id: 'f1-manifold' }, gate: 'gate/f1-1' },
    { id: 'link-f1-feed-2', viaSocketId: 'socket-f1-feed-2', viaTags: ['pipe'], carrier: 'pressure', from: { kind: 'component', id: 'f1-boiler-2' }, to: { kind: 'component', id: 'f1-manifold' }, gate: 'gate/f1-2' },
    { id: 'link-f1-feed-3', viaSocketId: 'socket-f1-feed-3', viaTags: ['pipe'], carrier: 'pressure', from: { kind: 'component', id: 'f1-boiler-3' }, to: { kind: 'component', id: 'f1-manifold' }, gate: 'gate/f1-3' },
    { id: 'link-f1-steam', viaSocketId: 'socket-f1-steam', viaTags: ['pipe'], carrier: 'pressure', from: { kind: 'component', id: 'f1-manifold' }, to: { kind: 'component', id: 'f1-turbine' } },
    { id: 'link-f1-first', viaSocketId: 'socket-f1-first', viaTags: ['gear'], carrier: 'rotation', from: { kind: 'component', id: 'f1-turbine' }, to: { kind: 'component', id: 'f1-lay' } },
    { id: 'link-f1-second', viaSocketId: 'socket-f1-second', viaTags: ['gear'], carrier: 'rotation', from: { kind: 'component', id: 'f1-lay' }, to: { kind: 'component', id: 'f1-wheel' } }
  ],
  outputs: [
    { node: { kind: 'component', id: 'f1-turbine' }, kind: 'pressure' },
    { node: { kind: 'component', id: 'f1-wheel' }, kind: 'rotation' }
  ],
  maxOutput: 4,
  primingActions: F1_PRIMING_ACTIONS
};

export const MACHINE_DEFINITIONS: ReadonlyArray<MachineDefinition> = [
  P1_MESH_MACHINE,
  // M8 — Branch A's second and third machines.
  P2_RIGHT_TURN_MACHINE,
  P3_THREE_VALVES_MACHINE,
  // ADR-018 / M9 remainder — the branch machine, staged.
  BM1_PRESSURE_DYNAMO,
  // Branch B — B1's feedwater circuit and BM-2's staged steam engine.
  B1_FEEDWATER_MACHINE,
  BM2_STEAM_ENGINE,
  // Branch B — B2's governor (the combining machine) and B3's bypass (the open-ended one).
  B2_GOVERNOR_MACHINE,
  B3_BYPASS_MACHINE,
  // Branch C — the Crucible's entry, combining and open-ended machines, then its capstone.
  C1_TUYERE_MACHINE,
  C2_QUENCH_MACHINE,
  C3_SLAG_MACHINE,
  CM3_GREAT_CRUCIBLE,
  // Act 3 — Regulator Works.
  W1_TRAIN_MACHINE,
  W2_STOPCOCKS_MACHINE,
  W3_TURBINE_MACHINE,
  // Finale — Regulator Drive.
  F1_DRIVE_MACHINE
];

export function machineDefinitionOf(machineId: string): MachineDefinition | null {
  return MACHINE_DEFINITIONS.find((machine) => machine.id === machineId) ?? null;
}
