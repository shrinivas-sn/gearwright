/**
 * L4 presentation helper — derives animated power-flow line segments strictly
 * from the machine graph's derived topology (never guessed from geometry).
 */

import type { Vec3 } from '../core/vec3.ts';
import type { DerivedTopology } from '../game-state/machine-graph.ts';

export interface PowerSegment {
  readonly from: Vec3;
  readonly to: Vec3;
  readonly carrier: 'rotation' | 'pressure';
}

export function buildPowerSegments(
  derived: DerivedTopology,
  positionOf: (nodeId: string) => Vec3 | null
): ReadonlyArray<PowerSegment> {
  const poweredNodes = new Set<string>();
  for (const machine of derived.machines) {
    for (const entry of machine.nodeStates) {
      if (entry.phase === 'powered') poweredNodes.add(entry.nodeId);
    }
  }

  const seen = new Set<string>();
  const segments: PowerSegment[] = [];
  for (const edge of derived.edges) {
    if (edge.kind !== 'flow' || edge.carrier === null || !edge.conducts) continue;
    if (!poweredNodes.has(edge.from)) continue;
    const from = positionOf(edge.from);
    const to = positionOf(edge.to);
    if (from === null || to === null) continue;
    const key = `${edge.carrier}:${from.x},${from.y},${from.z}->${to.x},${to.y},${to.z}`;
    if (seen.has(key)) continue;
    seen.add(key);
    segments.push({ from, to, carrier: edge.carrier });
  }
  return segments;
}
