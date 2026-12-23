import { describe, expect, it } from 'vitest';

import {
  F1_ENGAGE_ACTION,
  F1_PRIMING_ACTIONS,
  STAGED_ACTIONS
} from '../../src/data/actions.ts';
import {
  F1_CARRYABLES,
  F1_FIXED,
  F1_LEVERS,
  F1_PROPS,
  F1_SOCKETS,
  f1AnchorPose
} from '../../src/levels/finale.ts';

function inBounds(x: number, z: number): boolean {
  return x >= -19 && x <= -10 && z >= -18 && z <= -4;
}

describe('F1 Regulator Drive layout', () => {
  it('places every fixed part, socket, lever, and loose part inside x [-19,-10], z [-18,-4]', () => {
    for (const part of F1_FIXED) {
      const p = f1AnchorPose(part.spawnAnchorId).center;
      expect(inBounds(p.x, p.z), part.id).toBe(true);
    }
    for (const socket of F1_SOCKETS) {
      expect(inBounds(socket.pose.center.x, socket.pose.center.z), socket.id).toBe(true);
    }
    for (const lever of F1_LEVERS) {
      expect(inBounds(lever.x, lever.z), lever.id).toBe(true);
    }
    for (const prop of F1_PROPS) {
      expect(inBounds(prop.x, prop.z), prop.id).toBe(true);
    }
    for (const loose of F1_CARRYABLES) {
      const p = loose.spawn.center;
      expect(inBounds(p.x, p.z), loose.instanceId).toBe(true);
    }
  });

  it('has no overlapping loose parts', () => {
    for (let i = 0; i < F1_CARRYABLES.length; i += 1) {
      const a = F1_CARRYABLES[i]!;
      const ah = a.definition.halfExtents;
      for (let j = i + 1; j < F1_CARRYABLES.length; j += 1) {
        const b = F1_CARRYABLES[j]!;
        const bh = b.definition.halfExtents;
        const overlapX = Math.abs(a.spawn.center.x - b.spawn.center.x) < ah.x + bh.x;
        const overlapZ = Math.abs(a.spawn.center.z - b.spawn.center.z) < ah.z + bh.z;
        expect(overlapX && overlapZ, `${a.instanceId} vs ${b.instanceId}`).toBe(false);
      }
    }
  });

  it('registers all four F1 staged action ids in STAGED_ACTIONS and prop specs', () => {
    const expected = [...F1_PRIMING_ACTIONS, F1_ENGAGE_ACTION];
    expect(expected).toHaveLength(4);
    for (const id of expected) {
      expect(STAGED_ACTIONS).toContain(id);
    }
    expect(F1_PROPS.map((p) => p.id)).toEqual(expected);
  });
});
