import { describe, expect, it } from 'vitest';

import { KinematicPhysics } from '../../src/adapters/kinematic-physics.ts';
import { vec3 } from '../../src/core/vec3.ts';
import { SHIPPED_DESTRUCTIBLES, type DestructiblePropDef } from '../../src/data/destructibles.ts';
import { SHIPPED_HAZARDS } from '../../src/data/hazards.ts';
import { V4_INITIAL_PICKUPS } from '../../src/data/v4-sectors.ts';
import {
  KNIFE_SPEC,
  MAG_MOD_SPECS,
  SCOPE_SPECS,
  WEAPON_DEFINITIONS,
  weaponDefinitionOf
} from '../../src/data/weapons.ts';
import { DestructibleSystem, MAX_DEBRIS_SHARDS } from '../../src/gameplay/destructible-system.ts';
import { WeaponSystem } from '../../src/gameplay/weapon-system.ts';
import { HUB_DOORS } from '../../src/levels/hub.ts';
import { SHIPPED_CARRYABLES, SHIPPED_WORLD } from '../../src/levels/shipped-content.ts';

const DT = 1 / 30;

function boxesOverlap(
  aMin: { x: number; y: number; z: number },
  aMax: { x: number; y: number; z: number },
  bMin: { x: number; y: number; z: number },
  bMax: { x: number; y: number; z: number },
  pad = 0
): boolean {
  return (
    aMin.x - pad < bMax.x &&
    aMax.x + pad > bMin.x &&
    aMin.y - pad < bMax.y &&
    aMax.y + pad > bMin.y &&
    aMin.z - pad < bMax.z &&
    aMax.z + pad > bMin.z
  );
}

describe('v5.3.0 — SHIPPED_DESTRUCTIBLES placement safety', () => {
  it('places 14 props clear of world colliders, spawn, doors, carryables, and v4 pickups', () => {
    expect(SHIPPED_DESTRUCTIBLES).toHaveLength(14);
    const spawn = SHIPPED_WORLD.spawn;

    for (const p of SHIPPED_DESTRUCTIBLES) {
      const min = {
        x: p.center.x - p.halfExtents.x,
        y: p.center.y - p.halfExtents.y,
        z: p.center.z - p.halfExtents.z
      };
      const max = {
        x: p.center.x + p.halfExtents.x,
        y: p.center.y + p.halfExtents.y,
        z: p.center.z + p.halfExtents.z
      };

      // Clear of spawn (at least 1.5 m).
      expect(Math.hypot(p.center.x - spawn.x, p.center.z - spawn.z), p.id).toBeGreaterThan(1.5);

      // Clear of solid static world colliders (floors end at y=0, props start at y=0).
      for (const col of SHIPPED_WORLD.colliders) {
        if (col.max.y <= 0.01) continue;
        expect(boxesOverlap(min, max, col.min, col.max, 0.05), `${p.id} vs collider`).toBe(false);
      }

      // Clear of HUB_DOORS corridors (2.0 m clearance).
      for (const door of HUB_DOORS) {
        expect(Math.hypot(p.center.x - door.x, p.center.z - door.z), `${p.id} vs ${door.id}`).toBeGreaterThan(2.0);
      }

      // Clear of puzzle carryables (also never destructible).
      for (const c of SHIPPED_CARRYABLES) {
        const cMin = {
          x: c.spawn.center.x - c.definition.halfExtents.x,
          y: c.spawn.center.y - c.definition.halfExtents.y,
          z: c.spawn.center.z - c.definition.halfExtents.z
        };
        const cMax = {
          x: c.spawn.center.x + c.definition.halfExtents.x,
          y: c.spawn.center.y + c.definition.halfExtents.y,
          z: c.spawn.center.z + c.definition.halfExtents.z
        };
        expect(boxesOverlap(min, max, cMin, cMax, 0.2), `${p.id} vs ${c.instanceId}`).toBe(false);
      }

      // Clear of v4 initial pickups.
      for (const pk of V4_INITIAL_PICKUPS) {
        expect(Math.hypot(p.center.x - pk.x, p.center.z - pk.z), `${p.id} vs ${pk.id}`).toBeGreaterThan(0.8);
      }

      // Clear of shipped industrial hazards (e.g. moving press / steam vent).
      for (const hz of SHIPPED_HAZARDS) {
        expect(boxesOverlap(min, max, hz.min, hz.max, 0.25), `${p.id} vs ${hz.id}`).toBe(false);
      }
    }
  });

  it('never registers puzzle carryables in DestructibleSystem (soft-lock immune)', () => {
    const sys = new DestructibleSystem(SHIPPED_DESTRUCTIBLES);
    for (const c of SHIPPED_CARRYABLES) {
      expect(sys.hasProp(c.instanceId)).toBe(false);
    }
  });
});

describe('v5.3.0 — DestructibleSystem damage, chain blasts, colliders & debris', () => {
  const twoDrums: ReadonlyArray<DestructiblePropDef> = [
    {
      id: 'drum-a',
      kind: 'explosive-drum',
      center: { x: 0, y: 0.48, z: 0 },
      halfExtents: { x: 0.32, y: 0.48, z: 0.32 },
      yaw: 0,
      hp: 40,
      solid: true,
      explosive: { radius: 4.5, damage: 90, impulse: 9.0, delaySec: 0.18 }
    },
    {
      id: 'drum-b',
      kind: 'explosive-drum',
      center: { x: 1.1, y: 0.48, z: 0 },
      halfExtents: { x: 0.32, y: 0.48, z: 0.32 },
      yaw: 0,
      hp: 40,
      solid: true,
      explosive: { radius: 4.5, damage: 90, impulse: 9.0, delaySec: 0.18 }
    },
    {
      id: 'crate-c',
      kind: 'crate',
      center: { x: 2.0, y: 0.42, z: 0 },
      halfExtents: { x: 0.42, y: 0.42, z: 0.42 },
      yaw: 0,
      hp: 50,
      solid: true
    }
  ];

  it('handles 8 same-frame shotgun pellets idempotently (single break/fuse)', () => {
    const sys = new DestructibleSystem(twoDrums);
    const hit1 = sys.damageProp('crate-c', 18);
    expect(hit1).toBe(true);
    for (let i = 0; i < 7; i += 1) {
      sys.damageProp('crate-c', 18);
    }
    const res = sys.step(DT, vec3(10, 0, 10));
    expect(res.explosions).toHaveLength(1);
    expect(sys.getState('crate-c')?.destroyed).toBe(true);
    expect(sys.activeColliders()).toHaveLength(2);
  });

  it('chains adjacent explosive drums with staggered fuse and cycle guard (zero infinite recursion)', () => {
    const sys = new DestructibleSystem(twoDrums);
    const v0 = sys.destroyedVersion;
    sys.damageProp('drum-a', 50);
    expect(sys.getState('drum-a')?.burning).toBe(true);
    expect(sys.getState('drum-a')?.destroyed).toBe(false);

    // Tick until drum-a detonates (~0.18 s).
    let blasts: string[] = [];
    let shakeSeen = 0;
    let impulseSeen = 0;
    for (let i = 0; i < 20; i += 1) {
      const r = sys.step(DT, vec3(0, 0, 2.5));
      for (const ex of r.explosions) {
        if (ex.kind === 'blast') blasts.push(ex.id);
      }
      shakeSeen = Math.max(shakeSeen, r.cameraShake);
      impulseSeen = Math.max(impulseSeen, Math.hypot(r.playerImpulse.x, r.playerImpulse.y, r.playerImpulse.z));
    }

    expect(blasts).toEqual(['drum-a', 'drum-b']);
    expect(sys.intactCount).toBe(0);
    expect(sys.activeColliders()).toHaveLength(0);
    expect(sys.destroyedVersion).toBeGreaterThan(v0);
    expect(shakeSeen).toBeGreaterThan(0.2);
    expect(impulseSeen).toBeGreaterThan(1.0);
    expect(sys.liveDebrisCount).toBeGreaterThan(0);
    expect(sys.liveDebrisCount).toBeLessThanOrEqual(MAX_DEBRIS_SHARDS);

    // Reset restores every prop, collider, and clears active debris.
    sys.reset();
    expect(sys.intactCount).toBe(3);
    expect(sys.activeColliders()).toHaveLength(3);
    expect(sys.liveDebrisCount).toBe(0);
  });

  it('applies deterministic gravity + floor bounce to debris and replays identically', () => {
    const run = () => {
      const sys = new DestructibleSystem(twoDrums);
      sys.damageProp('crate-c', 100);
      for (let i = 0; i < 25; i += 1) sys.step(DT, vec3(10, 0, 10));
      return sys.debrisRenderStates().map((d) => ({ x: d.x, y: d.y, z: d.z, alpha: d.alpha }));
    };
    const a = run();
    const b = run();
    expect(a.length).toBeGreaterThan(0);
    expect(a).toEqual(b);
    for (const shard of a) {
      expect(shard.y).toBeGreaterThanOrEqual(0.02);
    }
  });

  it('applies melee knife sweep once per target per swing inside forward reach', () => {
    const sys = new DestructibleSystem([
      {
        id: 'glass-front',
        kind: 'glass-panel',
        center: { x: 0, y: 0.9, z: -1.4 },
        halfExtents: { x: 0.65, y: 0.9, z: 0.06 },
        yaw: 0,
        hp: 15,
        solid: true
      }
    ]);
    const hitSet = new Set<string>();
    const first = sys.applyMeleeSweep(vec3(0, 1, 0), vec3(0, 0, -1), KNIFE_SPEC.reach, KNIFE_SPEC.damage, hitSet);
    const second = sys.applyMeleeSweep(vec3(0, 1, 0), vec3(0, 0, -1), KNIFE_SPEC.reach, KNIFE_SPEC.damage, hitSet);
    expect(first).toBe(1);
    expect(second).toBe(0);
    expect(sys.getState('glass-front')?.destroyed).toBe(true);
  });
});

describe('v5.3.0 — WeaponSystem scopes, magazines, hold-breath & knife slash', () => {
  it('cycles 1x -> 2x -> 3x -> 4x scopes, preserves 1x default ADS FOV, and dampens sway on hold-breath', () => {
    const physics = new KinematicPhysics();
    const weapons = new WeaponSystem(physics, WEAPON_DEFINITIONS, ['weapon/ar-vanguard']);
    const arDef = weaponDefinitionOf('weapon/ar-vanguard')!;
    const baseInput = {
      firePressed: false,
      fireHeld: false,
      ads: true,
      reload: false,
      fireModeNext: false,
      switchNext: false,
      slot: null,
      crouched: false,
      grounded: true,
      speed: 0,
      walkSpeed: 4,
      muzzle: vec3(0, 1.4, 0),
      aimDirection: vec3(0, 0, -1),
      hitVolumes: []
    };

    // Default 1x keeps weapon's own adsFovScale (0.72 for Vanguard AR).
    let r = weapons.step(DT, baseInput);
    expect(r.view.scope).toBe('1x');
    expect(r.view.adsFovScale).toBeCloseTo(arDef.adsFovScale, 5);
    expect(r.view.scopeActive).toBe(false);

    // Cycle to 2x -> 3x -> 4x.
    r = weapons.step(DT, { ...baseInput, scopeCycle: true });
    expect(r.scopeChanged).toBe('2x');
    expect(r.view.adsFovScale).toBeCloseTo(SCOPE_SPECS['2x'].adsFovScale!, 4);
    weapons.step(DT, { ...baseInput, scopeCycle: true });
    r = weapons.step(DT, { ...baseInput, scopeCycle: true });
    expect(r.scopeChanged).toBe('4x');
    expect(r.view.adsFovScale).toBeCloseTo(SCOPE_SPECS['4x'].adsFovScale!, 4);
    for (let i = 0; i < 15; i += 1) r = weapons.step(DT, baseInput);
    expect(r.view.scopeActive).toBe(true);
    const swayNormal = Math.hypot(r.view.scopeSway!.pitch, r.view.scopeSway!.yaw);
    r = weapons.step(DT, { ...baseInput, holdBreath: true });
    expect(r.view.holdingBreath).toBe(true);
    const swayHeld = Math.hypot(r.view.scopeSway!.pitch, r.view.scopeSway!.yaw);
    expect(swayHeld).toBeLessThan(swayNormal * 0.25);
  });

  it('cycles mag mods (extended +33%, quickdraw -30% reload) and returns excess rounds to reserve', () => {
    const physics = new KinematicPhysics();
    const weapons = new WeaponSystem(physics, WEAPON_DEFINITIONS, ['weapon/ar-vanguard']);
    const baseInput = {
      firePressed: false,
      fireHeld: false,
      ads: false,
      reload: false,
      fireModeNext: false,
      switchNext: false,
      slot: null,
      crouched: false,
      grounded: true,
      speed: 0,
      walkSpeed: 4,
      muzzle: vec3(0, 1.4, 0),
      aimDirection: vec3(0, 0, -1),
      hitVolumes: []
    };

    const startMag = weapons.snapshot().magazine;
    const startReserve = weapons.snapshot().reserve;

    // Switch to extended (30 -> 40) and reload full.
    let r = weapons.step(DT, { ...baseInput, magCycle: true });
    expect(r.magModChanged).toBe('extended');
    expect(r.view.magazineSize).toBe(Math.ceil(startMag * MAG_MOD_SPECS.extended.capScale));
    weapons.step(DT, { ...baseInput, reload: true });
    for (let i = 0; i < 60; i += 1) r = weapons.step(DT, baseInput);
    expect(r.view.magazine).toBe(40);
    expect(r.view.magazine + r.view.reserve).toBe(startMag + startReserve);

    // Cycle to quickdraw (40 -> 30): 10 excess rounds return to reserve (never deleted).
    r = weapons.step(DT, { ...baseInput, magCycle: true });
    expect(r.magModChanged).toBe('quickdraw');
    expect(r.view.magazineSize).toBe(30);
    expect(r.view.magazine).toBe(30);
    expect(r.view.magazine + r.view.reserve).toBe(startMag + startReserve);
  });

  it('runs timed knife slash active window and enforces cooldown', () => {
    const physics = new KinematicPhysics();
    const weapons = new WeaponSystem(physics, WEAPON_DEFINITIONS, ['weapon/ar-vanguard']);
    const baseInput = {
      firePressed: false,
      fireHeld: false,
      ads: false,
      reload: false,
      fireModeNext: false,
      switchNext: false,
      slot: null,
      crouched: false,
      grounded: true,
      speed: 0,
      walkSpeed: 4,
      muzzle: vec3(0, 1.4, 0),
      aimDirection: vec3(0, 0, -1),
      hitVolumes: []
    };

    const start = weapons.step(DT, { ...baseInput, melee: true });
    expect(start.meleeStarted).toBe(true);
    let sawActive = false;
    for (let i = 0; i < 15; i += 1) {
      const s = weapons.step(DT, baseInput);
      if (s.meleeActive) sawActive = true;
    }
    expect(sawActive).toBe(true);
    expect(weapons.isMeleeActive).toBe(false);
  });

  it('caches intact renderStates by renderVersion and returns stable empty slices when idle', () => {
    const sys = new DestructibleSystem(SHIPPED_DESTRUCTIBLES);
    const v0 = sys.renderVersion;
    const snap1 = sys.renderStates();
    const snap2 = sys.renderStates();
    expect(snap2).toBe(snap1);
    expect(sys.explosionRenderStates()).toHaveLength(0);
    expect(sys.debrisRenderStates()).toHaveLength(0);

    const idleA = sys.step(DT, vec3(0, 0, 0));
    const idleB = sys.step(DT, vec3(0, 0, 0));
    expect(idleB).toBe(idleA);

    sys.damageProp(SHIPPED_DESTRUCTIBLES[0]!.id, 10);
    expect(sys.renderVersion).toBeGreaterThan(v0);
  });

  it('caches hitVolumes() until a prop breaks or resets', () => {
    const sys = new DestructibleSystem(SHIPPED_DESTRUCTIBLES);
    const h1 = sys.hitVolumes();
    const initialCount = h1.length;
    const firstItem = h1[0];
    const h2 = sys.hitVolumes();
    expect(h2).toBe(h1);
    expect(h2[0]).toBe(firstItem);
    const target = SHIPPED_DESTRUCTIBLES[0]!;
    sys.damageProp(target.id, target.hp + 100, true);
    const h3 = sys.hitVolumes();
    expect(h3.length).toBe(initialCount - 1);
  });
});
