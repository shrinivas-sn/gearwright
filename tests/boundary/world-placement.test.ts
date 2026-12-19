import { describe, expect, it } from 'vitest';

import { SHIPPED_HAZARDS } from '../../src/data/hazards.ts';
import { SHIPPED_RANGE_TARGETS } from '../../src/data/targets.ts';
import { PARTITION_Z_MAX } from '../../src/levels/game-room.ts';
import { hubColliders } from '../../src/levels/hub.ts';
import {
  SHIPPED_CARRYABLES,
  SHIPPED_SOCKETS,
  SHIPPED_WORLD
} from '../../src/levels/shipped-content.ts';

interface Aabb {
  readonly min: { readonly x: number; readonly y: number; readonly z: number };
  readonly max: { readonly x: number; readonly y: number; readonly z: number };
}

function overlaps(a: Aabb, b: Aabb, margin = 0): boolean {
  return (
    a.min.x - margin < b.max.x &&
    a.max.x + margin > b.min.x &&
    a.min.y - margin < b.max.y &&
    a.max.y + margin > b.min.y &&
    a.min.z - margin < b.max.z &&
    a.max.z + margin > b.min.z
  );
}

function carryableBox(binding: (typeof SHIPPED_CARRYABLES)[number]): Aabb {
  const { center } = binding.spawn;
  const h = binding.definition.halfExtents;
  return {
    min: { x: center.x - h.x, y: center.y - h.y, z: center.z - h.z },
    max: { x: center.x + h.x, y: center.y + h.y, z: center.z + h.z }
  };
}

function socketBox(socket: (typeof SHIPPED_SOCKETS)[number]): Aabb {
  const { center } = socket.pose;
  const h = socket.halfExtents;
  return {
    min: { x: center.x - h.x, y: center.y - h.y, z: center.z - h.z },
    max: { x: center.x + h.x, y: center.y + h.y, z: center.z + h.z }
  };
}

// Above-floor colliders only (floor slabs stop at y = 0).
const aboveFloorColliders = [
  ...SHIPPED_WORLD.colliders,
  ...hubColliders(() => 'Available')
].filter((c) => c.max.y > 0.01);

const PUSH_DURATION_SECONDS = 0.18;

describe('world placement — range targets and industrial hazards', () => {
  it('places every shipped range target inside Crucible Hall, north of the partition wall', () => {
    expect(SHIPPED_RANGE_TARGETS.length).toBeGreaterThan(0);

    for (const target of SHIPPED_RANGE_TARGETS) {
      const { baseCenter, hitVolume } = target;
      // Crucible Hall lies between the partition wall (z = 8.5) and north wall (z = 20),
      // and between outer walls (x = -20..20).
      expect(baseCenter.x, `${target.id} x inside hall`).toBeGreaterThan(-19.5);
      expect(baseCenter.x, `${target.id} x inside hall`).toBeLessThan(19.5);
      expect(baseCenter.z, `${target.id} z north of partition`).toBeGreaterThan(PARTITION_Z_MAX + 0.5);
      expect(baseCenter.z, `${target.id} z south of north wall`).toBeLessThan(19.5);

      for (const collider of aboveFloorColliders) {
        expect(
          overlaps(hitVolume, collider, 0.05),
          `${target.id} overlaps collider ${JSON.stringify(collider)}`
        ).toBe(false);
      }
      for (const part of SHIPPED_CARRYABLES) {
        expect(
          overlaps(hitVolume, carryableBox(part), 0.25),
          `${target.id} crowds carryable ${part.instanceId}`
        ).toBe(false);
      }
      for (const socket of SHIPPED_SOCKETS) {
        expect(
          overlaps(hitVolume, socketBox(socket), 0.25),
          `${target.id} crowds socket ${socket.id}`
        ).toBe(false);
      }
    }
  });

  it('places every shipped hazard in clear branch floor space without overlapping machinery or parts', () => {
    expect(SHIPPED_HAZARDS.length).toBeGreaterThan(0);

    const roomBounds: Readonly<Record<string, { minX: number; maxX: number; minZ: number; maxZ: number }>> = {
      'hazard/steam-jet-b': { minX: -8, maxX: 8, minZ: 20, maxZ: 33 },
      'hazard/moving-press-c': { minX: 9, maxX: 24, minZ: 20, maxZ: 33 }
    };

    for (const hazard of SHIPPED_HAZARDS) {
      const bounds = roomBounds[hazard.id];
      expect(bounds, `missing room bounds entry for ${hazard.id}`).toBeDefined();
      if (bounds === undefined) continue;

      expect(hazard.min.x, `${hazard.id} min.x`).toBeGreaterThan(bounds.minX + 0.2);
      expect(hazard.max.x, `${hazard.id} max.x`).toBeLessThan(bounds.maxX - 0.2);
      expect(hazard.min.z, `${hazard.id} min.z`).toBeGreaterThan(bounds.minZ + 0.2);
      expect(hazard.max.z, `${hazard.id} max.z`).toBeLessThan(bounds.maxZ - 0.2);

      for (const collider of aboveFloorColliders) {
        expect(
          overlaps(hazard, collider, 0.05),
          `${hazard.id} overlaps collider ${JSON.stringify(collider)}`
        ).toBe(false);
      }
      for (const part of SHIPPED_CARRYABLES) {
        expect(
          overlaps(hazard, carryableBox(part), 0.35),
          `${hazard.id} crowds carryable ${part.instanceId}`
        ).toBe(false);
      }
      for (const socket of SHIPPED_SOCKETS) {
        expect(
          overlaps(hazard, socketBox(socket), 0.35),
          `${hazard.id} crowds socket ${socket.id}`
        ).toBe(false);
      }

      // Knockback destination must remain inside the room and clear of walls/plinths.
      const pushDist = hazard.pushSpeed * PUSH_DURATION_SECONDS;
      const len = Math.hypot(hazard.pushDirection.x, hazard.pushDirection.z) || 1;
      const dx = (hazard.pushDirection.x / len) * pushDist;
      const dz = (hazard.pushDirection.z / len) * pushDist;
      const cx = (hazard.min.x + hazard.max.x) / 2 + dx;
      const cz = (hazard.min.z + hazard.max.z) / 2 + dz;
      expect(cx, `${hazard.id} push target x inside room`).toBeGreaterThan(bounds.minX + 0.35);
      expect(cx, `${hazard.id} push target x inside room`).toBeLessThan(bounds.maxX - 0.35);
      expect(cz, `${hazard.id} push target z inside room`).toBeGreaterThan(bounds.minZ + 0.35);
      expect(cz, `${hazard.id} push target z inside room`).toBeLessThan(bounds.maxZ - 0.35);
      const playerAtDest: Aabb = {
        min: { x: cx - 0.32, y: 0.05, z: cz - 0.32 },
        max: { x: cx + 0.32, y: 1.7, z: cz + 0.32 }
      };
      for (const collider of aboveFloorColliders) {
        expect(
          overlaps(playerAtDest, collider),
          `${hazard.id} knocks player into collider ${JSON.stringify(collider)}`
        ).toBe(false);
      }
    }
  });
});
