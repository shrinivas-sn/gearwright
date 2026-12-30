/**
 * L2 — deterministic destructible props, staggered chain-reaction explosions & fixed-pool debris.
 * Zero Three.js, zero DOM, zero Math.random(): replays identically at fixed dt.
 * Puzzle carryables are never registered here (100% soft-lock immune).
 */

import { rotatedHalfExtents } from '../core/geometry.ts';
import type { Vec3 } from '../core/vec3.ts';
import type { DestructibleKind, DestructiblePropDef } from '../data/destructibles.ts';
import type { StaticCollider } from '../ports/physics-port.ts';
import type {
  DebrisRenderState,
  DestructibleRenderState,
  ExplosionRenderState
} from '../ports/render-port.ts';
import type { HitVolume } from './weapon-system.ts';

export const MAX_DEBRIS_SHARDS = 128;
export const MAX_ACTIVE_EXPLOSIONS = 12;
const EXPLOSION_VISUAL_DURATION = 0.72;
const SHATTER_VISUAL_DURATION = 0.35;
const DEBRIS_GRAVITY = 18.0;
const DEBRIS_BOUNCE = 0.38;
const DEBRIS_FRICTION = 0.72;
const GOLDEN_ANGLE = 2.399963229728653;

export interface DestructibleState {
  readonly def: DestructiblePropDef;
  hp: number;
  maxHp: number;
  damaged01: number;
  destroyed: boolean;
  fuseRemaining: number;
  burning: boolean;
}

export interface ExplosionStepEvent {
  readonly id: string;
  readonly kind: 'blast' | 'shatter';
  readonly propKind: DestructibleKind;
  readonly origin: Vec3;
  readonly radius: number;
  readonly intensity: number;
}

export interface DestructibleStepResult {
  readonly explosions: ReadonlyArray<ExplosionStepEvent>;
  readonly cracked: ReadonlyArray<DestructibleKind>;
  readonly playerImpulse: Vec3;
  readonly cameraShake: number;
  readonly hitConfirmed: boolean;
}

interface ActiveExplosion {
  active: boolean;
  id: string;
  x: number;
  y: number;
  z: number;
  radius: number;
  age: number;
  duration: number;
  kind: 'blast' | 'shatter';
  intensity: number;
}

interface DebrisShard {
  active: boolean;
  kind: DestructibleKind;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  rx: number;
  ry: number;
  rz: number;
  vrx: number;
  vry: number;
  vrz: number;
  sx: number;
  sy: number;
  sz: number;
  age: number;
  maxLife: number;
}

const EMPTY_EXPLOSIONS_EVENT: ReadonlyArray<ExplosionStepEvent> = [];
const EMPTY_CRACKED: ReadonlyArray<DestructibleKind> = [];
const EMPTY_EXPLOSION_RENDERS: ReadonlyArray<ExplosionRenderState> = [];
const EMPTY_DEBRIS_RENDERS: ReadonlyArray<DebrisRenderState> = [];
const EMPTY_STEP_RESULT: DestructibleStepResult = {
  explosions: EMPTY_EXPLOSIONS_EVENT,
  cracked: EMPTY_CRACKED,
  playerImpulse: { x: 0, y: 0, z: 0 },
  cameraShake: 0,
  hitConfirmed: false
};

export const BULLET_DAMAGE_BY_CLASS: Readonly<Record<string, number>> = {
  ar: 26,
  smg: 19,
  dmr: 45,
  sniper: 95,
  shotgun: 18,
  pistol: 22
};

export class DestructibleSystem {
  private readonly states: DestructibleState[] = [];
  private readonly byId = new Map<string, DestructibleState>();
  private readonly detonatedIds = new Set<string>();
  private readonly debris: DebrisShard[] = [];
  private readonly explosions: ActiveExplosion[] = [];
  private readonly hitVolumeCache: HitVolume[] = [];
  private readonly colliderCache: StaticCollider[] = [];
  private readonly renderStateCache: DestructibleRenderState[] = [];
  private readonly explosionRenderCache: ExplosionRenderState[] = [];
  private readonly explosionRenderPool: Array<{
    id: string;
    x: number;
    y: number;
    z: number;
    radius: number;
    progress: number;
    kind: 'blast' | 'shatter';
    intensity: number;
  }> = [];
  private readonly debrisRenderCache: DebrisRenderState[] = [];
  private readonly debrisRenderPool: Array<{
    kind: DestructibleKind;
    x: number;
    y: number;
    z: number;
    rx: number;
    ry: number;
    rz: number;
    sx: number;
    sy: number;
    sz: number;
    alpha: number;
  }> = [];
  private readonly scratchRot = { x: 0, y: 0, z: 0 };
  private _destroyedVersion = 1;
  private cachedHitVolumeVersion = -1;
  private _renderVersion = 1;
  private cachedRenderVersion = -1;
  private _activeExplosionCount = 0;
  private _liveDebrisCount = 0;
  private _activeFuseCount = 0;
  private rngState = 0x51a7f3c9;
  private pendingHitConfirmed = false;
  private readonly pendingCracked: DestructibleKind[] = [];
  private readonly pendingExplosions: ExplosionStepEvent[] = [];
  private readonly pendingPlayerImpulse = { x: 0, y: 0, z: 0 };
  private pendingCameraShake = 0;

  constructor(defs: ReadonlyArray<DestructiblePropDef>) {
    for (let i = 0; i < defs.length; i += 1) {
      const def = defs[i]!;
      const st: DestructibleState = {
        def,
        hp: def.hp,
        maxHp: def.hp,
        damaged01: 0,
        destroyed: false,
        fuseRemaining: 0,
        burning: false
      };
      this.states.push(st);
      this.byId.set(def.id, st);
    }
    for (let i = 0; i < MAX_DEBRIS_SHARDS; i += 1) {
      this.debris.push({
        active: false,
        kind: 'crate',
        x: 0, y: 0, z: 0,
        vx: 0, vy: 0, vz: 0,
        rx: 0, ry: 0, rz: 0,
        vrx: 0, vry: 0, vrz: 0,
        sx: 0.1, sy: 0.1, sz: 0.1,
        age: 0,
        maxLife: 1
      });
    }
    for (let i = 0; i < MAX_ACTIVE_EXPLOSIONS; i += 1) {
      this.explosions.push({
        active: false,
        id: '',
        x: 0, y: 0, z: 0,
        radius: 1,
        age: 0,
        duration: 0.5,
        kind: 'shatter',
        intensity: 1
      });
    }
  }

  /** Monotonic version incremented only when a solid prop breaks (collider cache invalidation). */
  get destroyedVersion(): number {
    return this._destroyedVersion;
  }

  /** Monotonic version incremented only when intact prop visibility, damage, or burning changes. */
  get renderVersion(): number {
    return this._renderVersion;
  }

  get propCount(): number {
    return this.states.length;
  }

  get intactCount(): number {
    let count = 0;
    for (let i = 0; i < this.states.length; i += 1) {
      if (!this.states[i]!.destroyed) count += 1;
    }
    return count;
  }

  get liveDebrisCount(): number {
    return this._liveDebrisCount;
  }

  get activeExplosionCount(): number {
    return this._activeExplosionCount;
  }

  getState(id: string): DestructibleState | undefined {
    return this.byId.get(id);
  }

  hasProp(id: string): boolean {
    return this.byId.has(id);
  }

  /** Reset all props, timers, explosions, and debris back to initial boot state. */
  reset(): void {
    this.detonatedIds.clear();
    for (let i = 0; i < this.states.length; i += 1) {
      const st = this.states[i]!;
      st.hp = st.maxHp;
      st.damaged01 = 0;
      st.destroyed = false;
      st.fuseRemaining = 0;
      st.burning = false;
    }
    for (let i = 0; i < this.debris.length; i += 1) this.debris[i]!.active = false;
    for (let i = 0; i < this.explosions.length; i += 1) this.explosions[i]!.active = false;
    this.pendingCracked.length = 0;
    this.pendingExplosions.length = 0;
    this.pendingPlayerImpulse.x = 0;
    this.pendingPlayerImpulse.y = 0;
    this.pendingPlayerImpulse.z = 0;
    this.pendingCameraShake = 0;
    this.pendingHitConfirmed = false;
    this._activeExplosionCount = 0;
    this._liveDebrisCount = 0;
    this._activeFuseCount = 0;
    this.rngState = 0x51a7f3c9;
    this._destroyedVersion += 1;
    this.cachedHitVolumeVersion = -1;
    this._renderVersion += 1;
    this.cachedRenderVersion = -1;
  }

  /** Static colliders for all intact solid destructibles (rebuilt only on destroy/reset). */
  activeColliders(): ReadonlyArray<StaticCollider> {
    this.colliderCache.length = 0;
    const rot = this.scratchRot;
    for (let i = 0; i < this.states.length; i += 1) {
      const st = this.states[i]!;
      if (st.destroyed || !st.def.solid) continue;
      rotatedHalfExtents(st.def.halfExtents, st.def.yaw, rot);
      this.colliderCache.push({
        min: {
          x: st.def.center.x - rot.x,
          y: st.def.center.y - rot.y,
          z: st.def.center.z - rot.z
        },
        max: {
          x: st.def.center.x + rot.x,
          y: st.def.center.y + rot.y,
          z: st.def.center.z + rot.z
        },
        tag: `destructible:${st.def.id}`
      });
    }
    return this.colliderCache;
  }

  /** Bullet hit volumes for all intact destructibles (cached per `destroyedVersion`). */
  hitVolumes(): ReadonlyArray<HitVolume> {
    if (this.cachedHitVolumeVersion === this._destroyedVersion) {
      return this.hitVolumeCache;
    }
    this.cachedHitVolumeVersion = this._destroyedVersion;
    this.hitVolumeCache.length = 0;
    const rot = this.scratchRot;
    for (let i = 0; i < this.states.length; i += 1) {
      const st = this.states[i]!;
      if (st.destroyed) continue;
      rotatedHalfExtents(st.def.halfExtents, st.def.yaw, rot);
      this.hitVolumeCache.push({
        id: st.def.id,
        kind: 'target',
        min: {
          x: st.def.center.x - rot.x,
          y: st.def.center.y - rot.y,
          z: st.def.center.z - rot.z
        },
        max: {
          x: st.def.center.x + rot.x,
          y: st.def.center.y + rot.y,
          z: st.def.center.z + rot.z
        },
        obb: {
          center: st.def.center,
          halfExtents: st.def.halfExtents,
          yaw: st.def.yaw
        }
      });
    }
    return this.hitVolumeCache;
  }

  /**
   * Apply bullet/melee damage to a prop. Idempotent once destroyed or already fusing
   * (prevents 8 shotgun pellets on the same frame from double-spawning shards or blasts).
   */
  damageProp(id: string, damage: number, forceImmediateBlast = false): boolean {
    const st = this.byId.get(id);
    if (st === undefined || st.destroyed) return false;
    if (!(Number.isFinite(damage) && damage > 0)) return false;
    if (st.fuseRemaining > 0 && !forceImmediateBlast) return false;

    this.pendingHitConfirmed = true;
    st.hp = Math.max(0, st.hp - damage);
    st.damaged01 = Math.min(1, Math.max(0, 1 - st.hp / Math.max(st.maxHp, 1)));
    if (st.def.explosive !== undefined && st.damaged01 >= 0.45) {
      st.burning = true;
    }
    this._renderVersion += 1;

    if (st.hp > 0) {
      this.pendingCracked.push(st.def.kind);
      return true;
    }

    if (st.def.explosive !== undefined && !forceImmediateBlast && st.def.explosive.delaySec > 0) {
      if (st.fuseRemaining <= 0) this._activeFuseCount += 1;
      st.burning = true;
      st.fuseRemaining = st.def.explosive.delaySec;
      this.pendingCracked.push(st.def.kind);
      return true;
    }

    this.breakProp(st);
    return true;
  }

  /** Active melee knife sweep hitting intact destructibles in a forward cone (once per swing). */
  applyMeleeSweep(
    origin: Vec3,
    forwardDir: Vec3,
    reach: number,
    damage: number,
    hitIdsThisSwing: Set<string>
  ): number {
    const fLen = Math.hypot(forwardDir.x, forwardDir.z);
    if (!(fLen > 1e-6)) return 0;
    const fx = forwardDir.x / fLen;
    const fz = forwardDir.z / fLen;
    let hits = 0;

    for (let i = 0; i < this.states.length; i += 1) {
      const st = this.states[i]!;
      if (st.destroyed || hitIdsThisSwing.has(st.def.id)) continue;
      const dx = st.def.center.x - origin.x;
      const dy = Math.abs(st.def.center.y - origin.y);
      const dz = st.def.center.z - origin.z;
      const radius = Math.max(st.def.halfExtents.x, st.def.halfExtents.z);
      const dist = Math.hypot(dx, dz);
      if (dy > 1.8 || dist > reach + radius) continue;
      if (dist > 0.2) {
        const dot = (dx * fx + dz * fz) / dist;
        if (dot < 0.25) continue;
      }
      if (this.damageProp(st.def.id, damage)) {
        hitIdsThisSwing.add(st.def.id);
        hits += 1;
      }
    }
    return hits;
  }

  /** Advance fuses, staggered chain blasts, explosion visuals, and deterministic debris kinematics. */
  step(dt: number, playerPos: Vec3): DestructibleStepResult {
    // Fast zero-alloc idle return when no fuses, explosions, debris, or hits are active.
    if (
      this._activeFuseCount === 0 &&
      this._activeExplosionCount === 0 &&
      this._liveDebrisCount === 0 &&
      this.pendingExplosions.length === 0 &&
      this.pendingCracked.length === 0 &&
      !this.pendingHitConfirmed
    ) {
      return EMPTY_STEP_RESULT;
    }

    const clampedDt = Number.isFinite(dt) && dt > 0 && dt <= 0.25 ? dt : 1 / 30;

    // 1. Advance explosive fuses (staggered chain reactions).
    if (this._activeFuseCount > 0) {
      for (let i = 0; i < this.states.length; i += 1) {
        const st = this.states[i]!;
        if (st.destroyed || st.fuseRemaining <= 0) continue;
        st.fuseRemaining = Math.max(0, st.fuseRemaining - clampedDt);
        if (st.fuseRemaining === 0) {
          this._activeFuseCount = Math.max(0, this._activeFuseCount - 1);
          this.breakProp(st, playerPos);
        }
      }
    }

    // 2. Step active explosions.
    if (this._activeExplosionCount > 0) {
      for (let i = 0; i < this.explosions.length; i += 1) {
        const ex = this.explosions[i]!;
        if (!ex.active) continue;
        ex.age += clampedDt;
        if (ex.age >= ex.duration) {
          ex.active = false;
          this._activeExplosionCount = Math.max(0, this._activeExplosionCount - 1);
        }
      }
    }

    // 3. Step deterministic debris shards (gravity, floor bounce, spin, friction, fade).
    if (this._liveDebrisCount > 0) {
      for (let i = 0; i < this.debris.length; i += 1) {
        const sh = this.debris[i]!;
        if (!sh.active) continue;
        sh.age += clampedDt;
        if (sh.age >= sh.maxLife) {
          sh.active = false;
          this._liveDebrisCount = Math.max(0, this._liveDebrisCount - 1);
          continue;
        }
        sh.vy -= DEBRIS_GRAVITY * clampedDt;
        sh.x += sh.vx * clampedDt;
        sh.y += sh.vy * clampedDt;
        sh.z += sh.vz * clampedDt;
        sh.rx += sh.vrx * clampedDt;
        sh.ry += sh.vry * clampedDt;
        sh.rz += sh.vrz * clampedDt;

        const floorY = Math.max(0.025, sh.sy * 0.5);
        if (sh.y < floorY) {
          sh.y = floorY;
          if (Math.abs(sh.vy) > 0.6) {
            sh.vy = -sh.vy * DEBRIS_BOUNCE;
            sh.vx *= DEBRIS_FRICTION;
            sh.vz *= DEBRIS_FRICTION;
            sh.vrx *= DEBRIS_FRICTION;
            sh.vry *= DEBRIS_FRICTION;
            sh.vrz *= DEBRIS_FRICTION;
          } else {
            sh.vy = 0;
            sh.vx *= 0.85;
            sh.vz *= 0.85;
            sh.vrx *= 0.8;
            sh.vry *= 0.8;
            sh.vrz *= 0.8;
          }
        }
      }
    }

    // Compute radial player impulse from any blasts fired this step.
    for (let i = 0; i < this.pendingExplosions.length; i += 1) {
      const ev = this.pendingExplosions[i]!;
      if (ev.kind !== 'blast') continue;
      const dx = playerPos.x - ev.origin.x;
      const dy = playerPos.y + 0.9 - ev.origin.y;
      const dz = playerPos.z - ev.origin.z;
      const dist = Math.hypot(dx, dy, dz);
      if (dist < ev.radius * 1.4) {
        const falloff = Math.max(0, 1 - dist / (ev.radius * 1.4));
        const inv = dist > 1e-4 ? 1 / dist : 0;
        const speed = falloff * 7.5 * ev.intensity;
        this.pendingPlayerImpulse.x += dx * inv * speed;
        this.pendingPlayerImpulse.y += Math.max(0.25, dy * inv) * speed * 0.45;
        this.pendingPlayerImpulse.z += dz * inv * speed;
        this.pendingCameraShake = Math.min(1, Math.max(this.pendingCameraShake, falloff * 0.9));
      }
    }

    const result: DestructibleStepResult = {
      explosions: this.pendingExplosions.slice(),
      cracked: this.pendingCracked.slice(),
      playerImpulse: {
        x: this.pendingPlayerImpulse.x,
        y: this.pendingPlayerImpulse.y,
        z: this.pendingPlayerImpulse.z
      },
      cameraShake: this.pendingCameraShake,
      hitConfirmed: this.pendingHitConfirmed
    };
    this.pendingExplosions.length = 0;
    this.pendingCracked.length = 0;
    this.pendingPlayerImpulse.x = 0;
    this.pendingPlayerImpulse.y = 0;
    this.pendingPlayerImpulse.z = 0;
    this.pendingCameraShake = 0;
    this.pendingHitConfirmed = false;
    return result;
  }

  /** Intact prop render states for `RenderPort.setDestructibles` (cached per `renderVersion`). */
  renderStates(): ReadonlyArray<DestructibleRenderState> {
    if (this.cachedRenderVersion === this._renderVersion) {
      return this.renderStateCache;
    }
    this.cachedRenderVersion = this._renderVersion;
    this.renderStateCache.length = 0;
    for (let i = 0; i < this.states.length; i += 1) {
      const st = this.states[i]!;
      if (st.destroyed) continue;
      this.renderStateCache.push({
        id: st.def.id,
        kind: st.def.kind,
        x: st.def.center.x,
        y: st.def.center.y,
        z: st.def.center.z,
        sx: st.def.halfExtents.x * 2,
        sy: st.def.halfExtents.y * 2,
        sz: st.def.halfExtents.z * 2,
        yaw: st.def.yaw,
        damaged01: st.damaged01,
        burning: st.burning
      });
    }
    return this.renderStateCache;
  }

  /** Active explosion/shatter VFX states for `RenderPort.setExplosions` (zero-alloc). */
  explosionRenderStates(): ReadonlyArray<ExplosionRenderState> {
    if (this._activeExplosionCount === 0) return EMPTY_EXPLOSION_RENDERS;
    this.explosionRenderCache.length = 0;
    let count = 0;
    for (let i = 0; i < this.explosions.length; i += 1) {
      const ex = this.explosions[i]!;
      if (!ex.active) continue;
      let slot = this.explosionRenderPool[count];
      if (slot === undefined) {
        slot = { id: '', x: 0, y: 0, z: 0, radius: 0, progress: 0, kind: 'shatter', intensity: 1 };
        this.explosionRenderPool[count] = slot;
      }
      slot.id = ex.id;
      slot.x = ex.x;
      slot.y = ex.y;
      slot.z = ex.z;
      slot.radius = ex.radius;
      slot.progress = Math.min(1, Math.max(0, ex.age / ex.duration));
      slot.kind = ex.kind;
      slot.intensity = ex.intensity;
      this.explosionRenderCache.push(slot);
      count += 1;
    }
    return this.explosionRenderCache;
  }

  /** Active debris shard states for `RenderPort.setDebris` (zero-alloc). */
  debrisRenderStates(): ReadonlyArray<DebrisRenderState> {
    if (this._liveDebrisCount === 0) return EMPTY_DEBRIS_RENDERS;
    this.debrisRenderCache.length = 0;
    let count = 0;
    for (let i = 0; i < this.debris.length; i += 1) {
      const sh = this.debris[i]!;
      if (!sh.active) continue;
      const lifeT = sh.age / sh.maxLife;
      const alpha = lifeT < 0.7 ? 1 : Math.max(0, 1 - (lifeT - 0.7) / 0.3);
      let slot = this.debrisRenderPool[count];
      if (slot === undefined) {
        slot = {
          kind: 'crate',
          x: 0, y: 0, z: 0,
          rx: 0, ry: 0, rz: 0,
          sx: 0, sy: 0, sz: 0,
          alpha: 1
        };
        this.debrisRenderPool[count] = slot;
      }
      slot.kind = sh.kind;
      slot.x = sh.x;
      slot.y = sh.y;
      slot.z = sh.z;
      slot.rx = sh.rx;
      slot.ry = sh.ry;
      slot.rz = sh.rz;
      slot.sx = sh.sx;
      slot.sy = sh.sy;
      slot.sz = sh.sz;
      slot.alpha = alpha;
      this.debrisRenderCache.push(slot);
      count += 1;
    }
    return this.debrisRenderCache;
  }

  private breakProp(st: DestructibleState, _playerPos?: Vec3): void {
    if (st.destroyed) return;
    const hadFuse = st.fuseRemaining > 0;
    st.destroyed = true;
    st.hp = 0;
    st.damaged01 = 1;
    st.fuseRemaining = 0;
    if (hadFuse) this._activeFuseCount = Math.max(0, this._activeFuseCount - 1);
    st.burning = false;
    this._destroyedVersion += 1;
    this._renderVersion += 1;

    const explosive = st.def.explosive;
    if (explosive !== undefined) {
      if (this.detonatedIds.has(st.def.id)) return;
      this.detonatedIds.add(st.def.id);
      this.spawnExplosion(st.def.id, st.def.center, explosive.radius, 'blast', 1.0);
      this.spawnDebris(st.def.kind, st.def.center, 22, 7.5);
      this.pendingExplosions.push({
        id: st.def.id,
        kind: 'blast',
        propKind: st.def.kind,
        origin: { ...st.def.center },
        radius: explosive.radius,
        intensity: 1.0
      });

      // Chain-reaction damage to nearby intact props (staggered via fuseDelaySec + cycle guard).
      for (let i = 0; i < this.states.length; i += 1) {
        const other = this.states[i]!;
        if (other.destroyed || other.def.id === st.def.id) continue;
        if (this.detonatedIds.has(other.def.id)) continue;
        const d = Math.hypot(
          other.def.center.x - st.def.center.x,
          other.def.center.y - st.def.center.y,
          other.def.center.z - st.def.center.z
        );
        if (d > explosive.radius) continue;
        const falloff = Math.max(0.2, 1 - d / explosive.radius);
        const dmg = explosive.damage * falloff;
        if (other.def.explosive !== undefined && other.hp - dmg <= 0) {
          if (other.fuseRemaining <= 0) {
            this._activeFuseCount += 1;
            other.hp = 0;
            other.damaged01 = 1;
            other.burning = true;
            other.fuseRemaining = Math.max(0.08, other.def.explosive.delaySec);
            this._renderVersion += 1;
          }
        } else {
          this.damageProp(other.def.id, dmg, false);
        }
      }
      return;
    }

    // Non-explosive shatter
    const shardCount = st.def.kind === 'glass-panel' ? 18 : 12;
    const speed = st.def.kind === 'glass-panel' ? 4.8 : 4.2;
    this.spawnExplosion(st.def.id, st.def.center, 1.1, 'shatter', 0.65);
    this.spawnDebris(st.def.kind, st.def.center, shardCount, speed);
    this.pendingExplosions.push({
      id: st.def.id,
      kind: 'shatter',
      propKind: st.def.kind,
      origin: { ...st.def.center },
      radius: 1.1,
      intensity: 0.65
    });
  }

  private spawnExplosion(
    id: string,
    origin: Vec3,
    radius: number,
    kind: 'blast' | 'shatter',
    intensity: number
  ): void {
    let slot = this.explosions.find((e) => !e.active);
    if (slot === undefined) {
      // Reuse oldest slot so the pool stays bounded under chain blasts.
      slot = this.explosions[0]!;
      for (let i = 1; i < this.explosions.length; i += 1) {
        if (this.explosions[i]!.age > slot.age) slot = this.explosions[i]!;
      }
    }
    const wasActive = slot.active;
    slot.active = true;
    if (!wasActive) this._activeExplosionCount += 1;
    slot.id = id;
    slot.x = origin.x;
    slot.y = origin.y;
    slot.z = origin.z;
    slot.radius = radius;
    slot.age = 0;
    slot.duration = kind === 'blast' ? EXPLOSION_VISUAL_DURATION : SHATTER_VISUAL_DURATION;
    slot.kind = kind;
    slot.intensity = intensity;
  }

  private spawnDebris(kind: DestructibleKind, origin: Vec3, count: number, baseSpeed: number): void {
    let spawned = 0;
    let cursor = 0;
    for (let i = 0; i < count; i += 1) {
      while (cursor < this.debris.length && this.debris[cursor]!.active) cursor += 1;
      if (cursor >= this.debris.length) break;
      const sh = this.debris[cursor]!;
      cursor += 1;
      spawned += 1;

      const angle = i * GOLDEN_ANGLE + this.nextRand() * 0.45;
      const speed = baseSpeed * (0.45 + this.nextRand() * 0.75);
      const lift = baseSpeed * (0.45 + this.nextRand() * 0.75);
      sh.active = true;
      this._liveDebrisCount += 1;
      sh.kind = kind;
      sh.x = origin.x + (this.nextRand() - 0.5) * 0.25;
      sh.y = origin.y + (this.nextRand() - 0.2) * 0.35;
      sh.z = origin.z + (this.nextRand() - 0.5) * 0.25;
      sh.vx = Math.cos(angle) * speed;
      sh.vy = lift;
      sh.vz = Math.sin(angle) * speed;
      sh.rx = this.nextRand() * Math.PI * 2;
      sh.ry = this.nextRand() * Math.PI * 2;
      sh.rz = this.nextRand() * Math.PI * 2;
      sh.vrx = (this.nextRand() - 0.5) * 14;
      sh.vry = (this.nextRand() - 0.5) * 14;
      sh.vrz = (this.nextRand() - 0.5) * 14;
      if (kind === 'crate') {
        sh.sx = 0.08 + this.nextRand() * 0.14;
        sh.sy = 0.025 + this.nextRand() * 0.02;
        sh.sz = 0.16 + this.nextRand() * 0.22;
      } else if (kind === 'glass-panel') {
        sh.sx = 0.08 + this.nextRand() * 0.1;
        sh.sy = 0.015;
        sh.sz = 0.08 + this.nextRand() * 0.12;
      } else {
        sh.sx = 0.09 + this.nextRand() * 0.1;
        sh.sy = 0.03 + this.nextRand() * 0.03;
        sh.sz = 0.1 + this.nextRand() * 0.14;
      }
      sh.age = 0;
      sh.maxLife = 2.6 + this.nextRand() * 1.4;
    }
    void spawned;
  }

  /** Deterministic LCG in [0, 1) — zero Math.random(). */
  private nextRand(): number {
    this.rngState = (this.rngState * 1664525 + 1013904223) >>> 0;
    return this.rngState / 0x100000000;
  }
}
