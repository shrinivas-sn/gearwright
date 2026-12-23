/**
 * CONTENT — component definitions (ARCH §40 `data/`).
 *
 * Definitions are data: identity, capability tags, mass class, allowed axes and
 * footprint. Everything mechanical about a component is declared here, so nothing
 * downstream needs a per-component branch.
 *
 * M4 ships the one carryable the snap milestone needs, plus a deliberately
 * incompatible definition (`PLATE_DEF`) so the rejection paths are exercised from
 * data rather than from test-only fixtures.
 */

import type { ComponentDefinition } from '../game-state/component-model.ts';

/** The M3 test object, now defined by data rather than by the level. */
export const CRATE_DEF: ComponentDefinition = {
  id: 'def/crate',
  title: 'Crate',
  kind: 'carryable',
  tags: ['crate'],
  massClass: 'light',
  // A crate on a floor turns about Y only; 'x'/'z' would need an oriented box
  // (ARCH §20.1 "impossible rotations are unrepresentable").
  allowedAxes: ['y'],
  halfExtents: { x: 0.4, y: 0.4, z: 0.4 },
  grabbable: true
};

/**
 * A flat plate: same handling class, different capability tags, and no allowed
 * rotation axis. It docks nowhere the crate docks, which is exactly what makes
 * `Incompatible` and `BadOrientation` reachable without new geometry.
 */
export const PLATE_DEF: ComponentDefinition = {
  id: 'def/plate',
  title: 'Plate',
  kind: 'carryable',
  tags: ['plate'],
  massClass: 'standard',
  allowedAxes: [],
  halfExtents: { x: 0.35, y: 0.05, z: 0.35 },
  grabbable: true
};

/**
 * Structural frame: a fixed part that provides sockets and passes nothing on.
 *
 * Its ports are deliberately `sink`s — the frame *accepts* a carrier from each part
 * mounted in it and conducts it nowhere. Interconnecting them would make every
 * socket of a frame mutually reachable, i.e. a machine would validate with nothing
 * installed in it (ARCH §24.3: connections come from declared relations, not from
 * whatever happens to share a structure).
 */
export const FRAME_DEF: ComponentDefinition = {
  id: 'def/frame',
  title: 'Machine frame',
  kind: 'fixed',
  tags: [],
  massClass: 'heavy',
  allowedAxes: [],
  halfExtents: { x: 1.2, y: 0.5, z: 0.35 },
  grabbable: false,
  ports: [
    { id: 'mount-a', carrier: 'rotation', direction: 'in', role: 'sink' },
    { id: 'mount-b', carrier: 'rotation', direction: 'in', role: 'sink' },
    { id: 'mesh', carrier: 'rotation', direction: 'in', role: 'sink' }
  ]
};

/**
 * Drive shaft: the machine's crank input. Fixed structural part; its `drive` port
 * is the `source` propagation seeds from (ARCH §23.2 "nodes with source
 * capability"). The `mesh` port is where a gear's transmission arrives.
 */
export const SHAFT_DEF: ComponentDefinition = {
  id: 'def/shaft',
  title: 'Drive shaft',
  kind: 'fixed',
  tags: ['shaft'],
  massClass: 'heavy',
  allowedAxes: [],
  halfExtents: { x: 0.16, y: 0.16, z: 0.5 },
  grabbable: false,
  ports: [
    { id: 'drive', carrier: 'rotation', direction: 'out', role: 'source', value: 1, spin: 'cw' },
    { id: 'mesh', carrier: 'rotation', direction: 'in', role: 'sink' }
  ]
};

/**
 * The P1 gear: a `through` part with an in and an out mesh face, so rotation
 * arrives on one side and leaves on the other (ARCH §23.1). It is grabbable and
 * Y-rotatable like the crate, which is what P1 has the player do with it.
 */
/**
 * The driven shaft: the output end. It has **no source port**, which is what makes
 * "the output is powered" a real statement about the graph — if both shafts could
 * source rotation, the machine would validate with nothing installed in it.
 */
export const DRIVEN_SHAFT_DEF: ComponentDefinition = {
  id: 'def/driven-shaft',
  title: 'Output shaft',
  kind: 'fixed',
  tags: ['shaft'],
  massClass: 'heavy',
  allowedAxes: [],
  halfExtents: { x: 0.16, y: 0.16, z: 0.5 },
  grabbable: false,
  ports: [{ id: 'mesh', carrier: 'rotation', direction: 'in', role: 'sink' }]
};

export const GEAR_DEF: ComponentDefinition = {
  id: 'def/gear',
  title: 'Gear',
  kind: 'carryable',
  tags: ['gear'],
  massClass: 'standard',
  allowedAxes: ['y'],
  halfExtents: { x: 0.3, y: 0.07, z: 0.3 },
  grabbable: true,
  ports: [
    { id: 'mesh-in', carrier: 'rotation', direction: 'in', role: 'through' },
    { id: 'mesh-out', carrier: 'rotation', direction: 'out', role: 'through' }
  ]
};

/**
 * An idler gear: same capability tags, but its mesh face *reverses* the sense, so
 * any machine it bridges turns the other way. This is the data case that makes
 * `output.direction` (P2's directionality predicate) expressible without code.
 */
export const IDLER_GEAR_DEF: ComponentDefinition = {
  id: 'def/idler-gear',
  title: 'Idler gear',
  kind: 'carryable',
  tags: ['gear'],
  massClass: 'standard',
  allowedAxes: ['y'],
  halfExtents: { x: 0.28, y: 0.07, z: 0.28 },
  grabbable: true,
  ports: [{ id: 'mesh', carrier: 'rotation', direction: 'bidir', role: 'through', reverses: true }]
};

/** Small gear (Act 3): doubles rotation speed passing through it (ratio 2). */
export const SMALL_GEAR_DEF: ComponentDefinition = {
  id: 'def/small-gear',
  title: 'Small gear',
  kind: 'carryable',
  tags: ['gear'],
  massClass: 'standard',
  allowedAxes: ['y'],
  halfExtents: { x: 0.2, y: 0.07, z: 0.2 },
  grabbable: true,
  ports: [
    { id: 'mesh-in', carrier: 'rotation', direction: 'in', role: 'through', ratio: 2 },
    { id: 'mesh-out', carrier: 'rotation', direction: 'out', role: 'through', ratio: 2 }
  ]
};

/** Large gear (Act 3): halves rotation speed passing through it (ratio 0.5). */
export const LARGE_GEAR_DEF: ComponentDefinition = {
  id: 'def/large-gear',
  title: 'Large gear',
  kind: 'carryable',
  tags: ['gear'],
  massClass: 'standard',
  allowedAxes: ['y'],
  halfExtents: { x: 0.42, y: 0.07, z: 0.42 },
  grabbable: true,
  ports: [
    { id: 'mesh-in', carrier: 'rotation', direction: 'in', role: 'through', ratio: 0.5 },
    { id: 'mesh-out', carrier: 'rotation', direction: 'out', role: 'through', ratio: 0.5 }
  ]
};

/**
 * A shut-off plate: the mesh socket accepts it (`plate`), so the player *can* fit
 * it, but it carries no rotation port and no `gear` tag — a part that physically
 * fits and cannot bridge. That is the "correct machine validates, incorrect does
 * not" case, authored in data rather than enforced in code.
 */
export const BLANKING_PLATE_DEF: ComponentDefinition = {
  id: 'def/blanking-plate',
  title: 'Blanking plate',
  kind: 'carryable',
  tags: ['plate'],
  massClass: 'light',
  allowedAxes: ['y'],
  halfExtents: { x: 0.3, y: 0.04, z: 0.3 },
  grabbable: true
};

/**
 * The P2 gearbox frame (M8). Same structural idea as `FRAME_DEF`: three sink ports,
 * so a socket definition names the owner *instance* and one of them, exactly as
 * P1's mounts do.
 */
export const GEARBOX_FRAME_DEF: ComponentDefinition = {
  id: 'def/gearbox-frame',
  title: 'Gearbox frame',
  kind: 'fixed',
  tags: [],
  massClass: 'heavy',
  allowedAxes: [],
  halfExtents: { x: 1.2, y: 0.5, z: 0.35 },
  grabbable: false,
  ports: [
    { id: 'crank-mount', carrier: 'rotation', direction: 'in', role: 'sink' },
    { id: 'output-mount', carrier: 'rotation', direction: 'in', role: 'sink' },
    { id: 'mesh', carrier: 'rotation', direction: 'in', role: 'sink' }
  ]
};

/**
 * P3's pressure source (M8). The `pressure` carrier was declared in the model from
 * M5; this is the first content that seeds it, so P3's outlets are powered purely
 * by the propagation rule (§23.2) and never by a per-puzzle branch.
 */
export const BOILER_DEF: ComponentDefinition = {
  id: 'def/boiler',
  title: 'Boiler',
  kind: 'fixed',
  tags: [],
  massClass: 'heavy',
  allowedAxes: [],
  halfExtents: { x: 0.45, y: 0.6, z: 0.45 },
  grabbable: false,
  ports: [{ id: 'pressure-out', carrier: 'pressure', direction: 'out', role: 'source', value: 1 }]
};

/** Boiler producing pressure 2 (Act 3 Stopcocks). */
export const BOILER_2_DEF: ComponentDefinition = {
  ...BOILER_DEF,
  id: 'def/boiler-2',
  title: 'Boiler, pressure 2',
  ports: [{ id: 'pressure-out', carrier: 'pressure', direction: 'out', role: 'source', value: 2 }]
};

/** Boiler producing pressure 3 (Act 3 Stopcocks). */
export const BOILER_3_DEF: ComponentDefinition = {
  ...BOILER_DEF,
  id: 'def/boiler-3',
  title: 'Boiler, pressure 3',
  ports: [{ id: 'pressure-out', carrier: 'pressure', direction: 'out', role: 'source', value: 3 }]
};

/**
 * A pressure outlet: a `sink` with no source port, so "this outlet is powered" is a
 * statement about the graph rather than about an empty machine being trivially on
 * (the same reason `DRIVEN_SHAFT_DEF` has none).
 */
export const OUTLET_DEF: ComponentDefinition = {
  id: 'def/outlet',
  title: 'Pressure outlet',
  kind: 'fixed',
  tags: [],
  massClass: 'standard',
  allowedAxes: [],
  halfExtents: { x: 0.28, y: 0.3, z: 0.28 },
  grabbable: false,
  ports: [{ id: 'pressure-in', carrier: 'pressure', direction: 'in', role: 'sink' }]
};

/**
 * An open valve / pipe run (P3): a `through` part conducting pressure either way,
 * carrying both the `pipe` and `valve` capability tags. The `valve` tag is what its
 * socket's `socketKind` (`pipe-port`) pairs with, so compatibility stays the closed,
 * testable vocabulary of §22.
 */
export const VALVE_DEF: ComponentDefinition = {
  id: 'def/valve',
  title: 'Pipe valve',
  kind: 'carryable',
  tags: ['pipe', 'valve'],
  massClass: 'standard',
  allowedAxes: ['y'],
  halfExtents: { x: 0.3, y: 0.12, z: 0.12 },
  grabbable: true,
  ports: [{ id: 'flow', carrier: 'pressure', direction: 'bidir', role: 'through' }]
};

/**
 * The P3 valve manifold: the fixed structure the three pipe ports are bolted to. It
 * declares **no ports on purpose** — P3's routing is declared by the machine's
 * links, so the manifold conducts nothing and a socket never has to name an owner
 * port (the socket definitions therefore omit `ownerPortId`).
 */
export const MANIFOLD_DEF: ComponentDefinition = {
  id: 'def/manifold',
  title: 'Manifold',
  kind: 'fixed',
  tags: [],
  massClass: 'heavy',
  allowedAxes: [],
  halfExtents: { x: 1.6, y: 0.3, z: 0.4 },
  grabbable: false
};

/**
 * A shut-off valve (P3's near-miss): *fits* a pipe port and carries the same tags,
 * but its port declares `conducts: false` — so the carrier is refused at it. It is
 * the pressure analogue of P1's blanking plate "fits and cannot bridge" (§21.4),
 * authored as one boolean rather than as a code path.
 */
export const SHUT_OFF_VALVE_DEF: ComponentDefinition = {
  id: 'def/shut-off-valve',
  title: 'Shut-off valve',
  kind: 'carryable',
  tags: ['pipe', 'valve'],
  massClass: 'standard',
  allowedAxes: ['y'],
  halfExtents: { x: 0.3, y: 0.12, z: 0.12 },
  grabbable: true,
  ports: [{ id: 'flow', carrier: 'pressure', direction: 'bidir', role: 'through', conducts: false }]
};

/**
 * BM-1's dynamo (ADR-018 content): the machine that **combines the branch's two
 * carriers** — rotation at `drive-in` from the gear train, pressure at `feed-in` from
 * the boiler line. §7 gives BM-1 "P1–P3 mechanics", so both halves are ordinary
 * propagation: nothing here knows it belongs to a staged puzzle.
 *
 * Both ports are `sink`s and the component declares no source, so "the dynamo is being
 * driven" is a statement about the graph — the same reason `DRIVEN_SHAFT_DEF` and
 * `OUTLET_DEF` have no source port of their own.
 */
export const BM1_DYNAMO_DEF: ComponentDefinition = {
  id: 'def/bm1-dynamo',
  title: 'Dynamo',
  kind: 'fixed',
  tags: [],
  massClass: 'heavy',
  allowedAxes: [],
  halfExtents: { x: 0.7, y: 0.65, z: 0.5 },
  grabbable: false,
  ports: [
    { id: 'drive-in', carrier: 'rotation', direction: 'in', role: 'sink' },
    { id: 'feed-in', carrier: 'pressure', direction: 'in', role: 'sink' }
  ]
};

/**
 * B2's governor (Branch B): the thermal branch's combining machine's output end.
 *
 * It declares **no ports on purpose** — both of B2's adjacencies are declared by the
 * machine's links (`data/machines.ts`), exactly as P3's manifold does, so the governor
 * is a real component the requirements and outputs can name without conducting anything
 * by itself. Its two carriers are deliberately on two nodes (the governor turns, the
 * gauge reads), the rule BM-1 records: `MachineGraph` keeps one node state per node, so
 * hanging a rotation and a pressure output on the same component would report one
 * carrier's value under the other's kind.
 */
export const GOVERNOR_DEF: ComponentDefinition = {
  id: 'def/governor',
  title: 'Governor',
  kind: 'fixed',
  tags: [],
  massClass: 'heavy',
  allowedAxes: [],
  halfExtents: { x: 0.5, y: 0.6, z: 0.5 },
  grabbable: false
};

/**
 * The Crucible's vessel (Branch C): the body a quench drive turns and the capstone's
 * casting vessel. Like `GOVERNOR_DEF` it declares **no ports on purpose** — every one of its
 * adjacencies is declared by its machine's links (`data/machines.ts`), so the vessel is a
 * real component the requirements and outputs can name without conducting anything by
 * itself, and the rule that the turning node and the pressure node stay separate is kept
 * by naming two different components for the two carriers.
 */
export const CRUCIBLE_VESSEL_DEF: ComponentDefinition = {
  id: 'def/crucible-vessel',
  title: 'Crucible vessel',
  kind: 'fixed',
  tags: [],
  massClass: 'heavy',
  allowedAxes: [],
  halfExtents: { x: 0.55, y: 0.7, z: 0.55 },
  grabbable: false
};

/** Turbine (Act 3): turns incoming pressure into clockwise rotation (factor 1). */
export const TURBINE_DEF: ComponentDefinition = {
  id: 'def/turbine',
  title: 'Turbine',
  kind: 'fixed',
  tags: [],
  massClass: 'heavy',
  allowedAxes: [],
  halfExtents: { x: 0.45, y: 0.45, z: 0.45 },
  grabbable: false,
  ports: [{ id: 'steam-in', carrier: 'pressure', direction: 'in', role: 'sink' }],
  converter: { from: 'pressure', to: 'rotation', factor: 1, spin: 'cw' }
};

/** Drive turbine (Finale): turns incoming pressure into clockwise rotation (factor 0.5). */
export const DRIVE_TURBINE_DEF: ComponentDefinition = {
  id: 'def/drive-turbine',
  title: 'Drive turbine',
  kind: 'fixed',
  tags: [],
  massClass: 'heavy',
  allowedAxes: [],
  halfExtents: { x: 0.45, y: 0.45, z: 0.45 },
  grabbable: false,
  ports: [{ id: 'steam-in', carrier: 'pressure', direction: 'in', role: 'sink' }],
  converter: { from: 'pressure', to: 'rotation', factor: 0.5, spin: 'cw' }
};

export const COMPONENT_DEFINITIONS: ReadonlyArray<ComponentDefinition> = [
  CRATE_DEF,
  PLATE_DEF,
  FRAME_DEF,
  SHAFT_DEF,
  DRIVEN_SHAFT_DEF,
  GEAR_DEF,
  IDLER_GEAR_DEF,
  SMALL_GEAR_DEF,
  LARGE_GEAR_DEF,
  BLANKING_PLATE_DEF,
  // M8 — P2 (directionality) and P3 (pressure routing) content.
  GEARBOX_FRAME_DEF,
  BOILER_DEF,
  BOILER_2_DEF,
  BOILER_3_DEF,
  OUTLET_DEF,
  VALVE_DEF,
  SHUT_OFF_VALVE_DEF,
  MANIFOLD_DEF,
  // ADR-018 / M9 remainder — BM-1's dynamo.
  BM1_DYNAMO_DEF,
  // Branch B — B2's governor (the thermal branch's combining machine).
  GOVERNOR_DEF,
  // Branch C — the Crucible's vessel.
  CRUCIBLE_VESSEL_DEF,
  // Act 3 / Finale — steam turbines.
  TURBINE_DEF,
  DRIVE_TURBINE_DEF
];

export function componentDefinitionOf(defId: string): ComponentDefinition | null {
  return COMPONENT_DEFINITIONS.find((definition) => definition.id === defId) ?? null;
}

/** Axis-aligned half extents, metres. */
export interface Footprint {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

/**
 * The box a socket has to hold, derived from the parts its definition accepts.
 *
 * Socket *placement* carries a generous trigger volume (level data, used by the snap query), but
 * that is not what the dock should look like: every marker used to be drawn at that volume, so a
 * thin pipe valve's port appeared as an 0.8 m cube and a crate dock looked no different. This
 * takes the largest footprint among the accepted definitions and pads it by `margin`, so the drawn
 * slot fits the thing that goes in it.
 *
 * Accepts capability **tags** (the socket's own vocabulary), not ids. A tag no definition carries
 * resolves to null and the caller keeps its authored size — a missing tag is a content gap, not a
 * reason to draw nothing.
 */
export function acceptedFootprint(
  tags: ReadonlyArray<string>,
  margin = 0.04
): Footprint | null {
  const wanted = new Set(tags);
  let footprint: Footprint | null = null;
  for (const definition of COMPONENT_DEFINITIONS) {
    if (!definition.tags.some((tag) => wanted.has(tag))) continue;
    const half = definition.halfExtents;
    footprint =
      footprint === null
        ? { x: half.x, y: half.y, z: half.z }
        : {
            x: Math.max(footprint.x, half.x),
            y: Math.max(footprint.y, half.y),
            z: Math.max(footprint.z, half.z)
          };
  }
  if (footprint === null) return null;
  const pad = Math.max(Number.isFinite(margin) ? margin : 0, 0);
  return { x: footprint.x + pad, y: footprint.y + pad, z: footprint.z + pad };
}
