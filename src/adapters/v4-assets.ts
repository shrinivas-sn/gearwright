/**
 * L3/L4 ADAPTER — v4.0.0 multi-part PBR asset registry, cache & visual sync helpers.
 *
 * Bridges headless `LoadoutState` / door / threat / objective state to authored Sculta 3D GLBs
 * loaded via `loadMultiPartProp()` (`gltf-props.ts`) and mounted on `GltfCharacterBody` bone
 * sockets (`gltf-character.ts`). Keeps Three.js strictly inside `src/adapters/` with zero
 * per-frame allocations on unchanged state.
 */

import * as THREE from 'three';

import {
  WEAPON_MUZZLE_LOCAL_Z,
  resolveVisualMuzzle,
  weaponMuzzleLocalZ
} from '../core/weapon-mount.ts';
import {
  disposePropObject,
  loadMultiPartProp,
  type MultiPartProp,
  type MultiPartPropOptions
} from './gltf-props.ts';

export { WEAPON_MUZZLE_LOCAL_Z as V4_WEAPON_MUZZLE_Z, resolveVisualMuzzle, weaponMuzzleLocalZ };
export { WEAPON_MUZZLE_LEAD, weaponGripSpecOf } from '../core/weapon-mount.ts';

/** Structural mirror of L1 `WeaponSlot` / `LoadoutState` (keeps L4 free of `/game-state/` imports). */
export type GearSlot = 'primary1' | 'primary2' | 'sidearm';

export interface GearLoadoutView {
  readonly backpackTier: 0 | 1 | 2 | 3;
  readonly activeSlot: GearSlot | null;
  readonly slots: Readonly<Record<GearSlot, { readonly defId: string; readonly mag: number } | null>>;
}

export const V4_ASSET_URLS = {
  // Backpacks (rear pad flush at glTF max.z = 0, pack extends along -Z)
  backpack_lv1: new URL('../../assets/models/backpack_lv1.glb', import.meta.url).href,
  backpack_lv2: new URL('../../assets/models/backpack_lv2.glb', import.meta.url).href,
  backpack_lv3: new URL('../../assets/models/backpack_lv3.glb', import.meta.url).href,
  // Weapons (pivot at rear grip origin, muzzle +Z)
  weapon_ar_vanguard: new URL('../../assets/models/weapon_ar_vanguard.glb', import.meta.url).href,
  weapon_smg_rumble: new URL('../../assets/models/weapon_smg_rumble.glb', import.meta.url).href,
  weapon_dmr_longline: new URL('../../assets/models/weapon_dmr_longline.glb', import.meta.url).href,
  weapon_sniper_tallpine: new URL('../../assets/models/weapon_sniper_tallpine.glb', import.meta.url).href,
  weapon_shotgun_yardboss: new URL('../../assets/models/weapon_shotgun_yardboss.glb', import.meta.url).href,
  weapon_pistol_fitter: new URL('../../assets/models/weapon_pistol_fitter.glb', import.meta.url).href,
  // World pickups (base pivot min.y = 0)
  ammo_box: new URL('../../assets/models/ammo_box.glb', import.meta.url).href,
  fuse_cell: new URL('../../assets/models/fuse_cell.glb', import.meta.url).href,
  med_injector: new URL('../../assets/models/med_injector.glb', import.meta.url).href,
  keycard_pickup: new URL('../../assets/models/keycard_pickup.glb', import.meta.url).href,
  // Room objectives, security doors & ADR-020 Option B threats
  security_door_frame: new URL('../../assets/models/security_door_frame.glb', import.meta.url).href,
  security_door_leaf: new URL('../../assets/models/security_door_leaf.glb', import.meta.url).href,
  keycard_panel: new URL('../../assets/models/keycard_panel.glb', import.meta.url).href,
  terminal_console: new URL('../../assets/models/terminal_console.glb', import.meta.url).href,
  supply_crate: new URL('../../assets/models/supply_crate.glb', import.meta.url).href,
  security_camera: new URL('../../assets/models/security_camera.glb', import.meta.url).href,
  wall_breaker_panel: new URL('../../assets/models/wall_breaker_panel.glb', import.meta.url).href,
  wall_turret: new URL('../../assets/models/wall_turret.glb', import.meta.url).href,
  laser_emitter: new URL('../../assets/models/laser_emitter.glb', import.meta.url).href
} as const;

export type V4AssetKey = keyof typeof V4_ASSET_URLS;

export const V4_WEAPON_ASSET_KEYS: Readonly<Record<string, V4AssetKey>> = {
  'weapon/ar-vanguard': 'weapon_ar_vanguard',
  'weapon/smg-rumble': 'weapon_smg_rumble',
  'weapon/dmr-longline': 'weapon_dmr_longline',
  'weapon/sniper-tallpine': 'weapon_sniper_tallpine',
  'weapon/shotgun-yardboss': 'weapon_shotgun_yardboss',
  'weapon/pistol-fitter': 'weapon_pistol_fitter'
};

export const V4_BACKPACK_ASSET_KEYS: readonly [null, V4AssetKey, V4AssetKey, V4AssetKey] = [
  null,
  'backpack_lv1',
  'backpack_lv2',
  'backpack_lv3'
];

export const DOOR_LEAF_SLIDE_SPAN = 1.06;

const DEFAULT_EMISSIVE_NODES = [
  'status_light',
  'status_led',
  'screen_display',
  'camera_led',
  'turret_optic',
  'laser_lens',
  'fuse_amber_glow'
] as const;

const DEFAULT_EMISSIVE_NODE_SET: ReadonlySet<string> = new Set(DEFAULT_EMISSIVE_NODES);
const EMISSIVE_NAME_SET_CACHE = new Map<string, ReadonlySet<string>>();

function getNodeNameSet(names: readonly string[]): ReadonlySet<string> {
  const key = names.join('\0');
  const cached = EMISSIVE_NAME_SET_CACHE.get(key);
  if (cached !== undefined) return cached;
  const set = new Set<string>(names);
  EMISSIVE_NAME_SET_CACHE.set(key, set);
  return set;
}

const STATUS_COLORS = {
  locked: 0xff3322,
  active: 0xffaa18,
  done: 0x22ee77,
  off: 0x000000
} as const;

export type ObjectiveVisualStatus = 'locked' | 'active' | 'done';
export type ThreatAlertBand = 'off' | 'low' | 'warn' | 'high';

export interface CachedObjectiveNodes {
  readonly emissiveMaterials: readonly THREE.MeshStandardMaterial[];
  lastStatus: ObjectiveVisualStatus | null;
}

export interface CachedThreatNodes {
  readonly head: THREE.Object3D | null;
  readonly ledMaterials: readonly THREE.MeshStandardMaterial[];
  lastAlert: ThreatAlertBand | null;
}

function collectStandardMaterials(root: THREE.Object3D, out: Set<THREE.MeshStandardMaterial>): void {
  root.traverse((node) => {
    if (!(node instanceof THREE.Mesh)) return;
    if (Array.isArray(node.material)) {
      for (const m of node.material) {
        if (m instanceof THREE.MeshStandardMaterial) out.add(m);
      }
    } else if (node.material instanceof THREE.MeshStandardMaterial) {
      out.add(node.material);
    }
  });
}

/** Cache emissive indicator materials once at spawn time so per-frame updates avoid traverse/getObjectByName. */
export function cacheObjectiveNodes(obj: THREE.Object3D | null): CachedObjectiveNodes {
  if (obj === null) return { emissiveMaterials: [], lastStatus: null };
  const mats = new Set<THREE.MeshStandardMaterial>();
  obj.traverse((node) => {
    if (DEFAULT_EMISSIVE_NODE_SET.has(node.name)) collectStandardMaterials(node, mats);
  });
  return { emissiveMaterials: Array.from(mats), lastStatus: null };
}

/** Apply objective status using cached materials; no-op when status is unchanged. */
export function applyCachedObjectiveStatus(
  nodes: CachedObjectiveNodes,
  status: ObjectiveVisualStatus
): void {
  if (nodes.lastStatus === status) return;
  nodes.lastStatus = status;
  if (nodes.emissiveMaterials.length === 0) return;
  const color = STATUS_COLORS[status];
  const intensity = status === 'done' ? 1.6 : status === 'active' ? 1.4 : 1.2;
  for (let i = 0; i < nodes.emissiveMaterials.length; i += 1) {
    const mat = nodes.emissiveMaterials[i]!;
    mat.emissive.setHex(color);
    mat.emissiveIntensity = intensity;
  }
}

/** Cache swivel head + LED materials once at spawn time so per-frame updates avoid traverse/getObjectByName. */
export function cacheThreatNodes(obj: THREE.Object3D | null): CachedThreatNodes {
  if (obj === null) return { head: null, ledMaterials: [], lastAlert: null };
  let head: THREE.Object3D | null = null;
  let ledNode: THREE.Object3D | null = null;
  obj.traverse((node) => {
    if (head === null && (node.name === 'camera_head' || node.name === 'turret_head')) {
      head = node;
    }
    if (
      ledNode === null &&
      (node.name === 'camera_led' || node.name === 'turret_optic' || node.name === 'laser_lens')
    ) {
      ledNode = node;
    }
  });
  const mats = new Set<THREE.MeshStandardMaterial>();
  if (ledNode !== null) collectStandardMaterials(ledNode, mats);
  return { head, ledMaterials: Array.from(mats), lastAlert: null };
}

export function resolveThreatAlertBand(detected01: number, disabled: boolean): ThreatAlertBand {
  if (disabled) return 'off';
  if (detected01 >= 0.7) return 'high';
  if (detected01 >= 0.25) return 'warn';
  return 'low';
}

/** Apply camera/turret swivel & LED tint using cached refs; zero scene traversal or redundant rotation writes. */
export function applyCachedCameraThreat(
  nodes: CachedThreatNodes,
  yawRad: number,
  detected01: number,
  disabled: boolean
): void {
  if (nodes.head !== null && Number.isFinite(yawRad) && Math.abs(nodes.head.rotation.y - yawRad) > 1e-6) {
    nodes.head.rotation.y = yawRad;
  }
  const band = resolveThreatAlertBand(detected01, disabled);
  if (nodes.lastAlert === band) return;
  nodes.lastAlert = band;
  if (nodes.ledMaterials.length === 0) return;
  const color =
    band === 'off'
      ? STATUS_COLORS.off
      : band === 'high'
        ? STATUS_COLORS.locked
        : band === 'warn'
          ? STATUS_COLORS.active
          : STATUS_COLORS.done;
  const intensity = band === 'off' ? 0 : band === 'high' ? 2.0 : band === 'warn' ? 1.5 : 1.0;
  for (let i = 0; i < nodes.ledMaterials.length; i += 1) {
    const mat = nodes.ledMaterials[i]!;
    mat.emissive.setHex(color);
    mat.emissiveIntensity = intensity;
  }
}

export type V4PropLoader = (
  url: string,
  options?: MultiPartPropOptions
) => Promise<MultiPartProp | null>;

function tuneWeaponVisualMaterials(root: THREE.Object3D): void {
  const seen = new Set<THREE.Material>();
  root.traverse((node) => {
    if (!(node instanceof THREE.Mesh)) return;
    const name = node.name.toLowerCase();
    const apply = (mat: THREE.Material): void => {
      if (!(mat instanceof THREE.MeshStandardMaterial) || seen.has(mat)) return;
      seen.add(mat);
      if (name.includes('optic_lens') || name.includes('lens')) {
        // Dark anti-reflective tactical optic glass instead of flat bright cyan disc.
        mat.color.setHex(0x0d1b24);
        mat.roughness = 0.08;
        mat.metalness = 0.9;
        mat.envMapIntensity = 1.6;
        mat.emissive.setHex(0x0c3a4a);
        mat.emissiveIntensity = 0.35;
      } else if (name.includes('accent')) {
        // Muted tactical bronze/titanium instead of chunky bright gold blocks.
        mat.color.multiplyScalar(0.68);
        mat.roughness = Math.min(Math.max(mat.roughness, 0.36), 0.52);
        mat.metalness = Math.max(mat.metalness, 0.65);
        mat.envMapIntensity = 1.15;
      } else if (name.includes('polymer')) {
        // Deep matte tactical polymer grip/handguard contrast.
        mat.color.multiplyScalar(0.72);
        mat.roughness = Math.max(mat.roughness, 0.72);
        mat.metalness = Math.min(mat.metalness, 0.14);
        mat.envMapIntensity = 0.85;
      } else {
        // Crisp brushed gunmetal receiver & barrel steel.
        mat.color.multiplyScalar(0.78);
        mat.roughness = Math.min(Math.max(mat.roughness, 0.32), 0.5);
        mat.metalness = Math.max(mat.metalness, 0.68);
        mat.envMapIntensity = 1.3;
      }
      mat.needsUpdate = true;
    };
    if (Array.isArray(node.material)) {
      for (const m of node.material) apply(m);
    } else if (node.material instanceof THREE.Material) {
      apply(node.material);
    }
  });
}

/**
 * Lazy-loading prototype cache for v4.0.0 GLBs.
 * Each asset fetches once (failures are cached as `null` so retries never spam the network).
 * Spawned instances share prototype geometries/materials and may clone only emissive nodes.
 */
export class V4AssetCache {
  private readonly loaded = new Map<V4AssetKey, MultiPartProp | null>();
  private readonly inflight = new Map<V4AssetKey, Promise<MultiPartProp | null>>();
  private readonly loader: V4PropLoader;
  private disposed = false;

  constructor(loader: V4PropLoader = loadMultiPartProp) {
    this.loader = loader;
  }

  /** Synchronously return a cached prototype (`null` if failed or not loaded yet). */
  peek(key: V4AssetKey): MultiPartProp | null {
    return this.loaded.get(key) ?? null;
  }

  /** True when `key` has settled (either loaded successfully or recorded as failed). */
  isSettled(key: V4AssetKey): boolean {
    return this.loaded.has(key);
  }

  /** Fetch and cache a prototype once. Deduplicates concurrent calls. */
  load(key: V4AssetKey): Promise<MultiPartProp | null> {
    if (this.disposed) return Promise.resolve(null);
    if (this.loaded.has(key)) return Promise.resolve(this.loaded.get(key) ?? null);
    const existing = this.inflight.get(key);
    if (existing !== undefined) return existing;

    // Disable shadow casting on world-prop prototypes (keeps receiveShadow: true for grounding)
    // so small pickups, panels, threats, and doors don't double draw calls across shadow passes.
    const promise = this.loader(V4_ASSET_URLS[key], { center: 'none', castShadow: false })
      .catch(() => null)
      .then((prop) => {
        this.inflight.delete(key);
        if (this.disposed) {
          if (prop !== null) disposePropObject(prop.root);
          return null;
        }
        if (prop !== null && key.startsWith('weapon_')) {
          tuneWeaponVisualMaterials(prop.root);
        }
        this.loaded.set(key, prop);
        return prop;
      });
    this.inflight.set(key, promise);
    return promise;
  }

  /** Clone a cached prototype sharing geometry/base materials; clones emissive node materials when requested. */
  spawnInstance(
    key: V4AssetKey,
    options?: {
      readonly cloneEmissiveNodes?: readonly string[];
      readonly clonedMaterialsOut?: THREE.Material[];
    }
  ): THREE.Object3D | null {
    const proto = this.loaded.get(key);
    if (proto === undefined || proto === null) return null;
    const instance = proto.root.clone(true);
    const names = options?.cloneEmissiveNodes;
    const clonedOut = options?.clonedMaterialsOut;
    if (names !== undefined && names.length > 0) {
      if (names.length === 1) {
        const target = names[0]!;
        instance.traverse((node) => {
          if (node.name === target) cloneEmissiveMaterials(node, clonedOut);
        });
      } else {
        const targetSet = getNodeNameSet(names);
        instance.traverse((node) => {
          if (!targetSet.has(node.name)) return;
          cloneEmissiveMaterials(node, clonedOut);
        });
      }
    }
    return instance;
  }

  async loadAndSpawn(
    key: V4AssetKey,
    options?: {
      readonly cloneEmissiveNodes?: readonly string[];
      readonly clonedMaterialsOut?: THREE.Material[];
    }
  ): Promise<THREE.Object3D | null> {
    const prop = await this.load(key);
    if (prop === null || this.disposed) return null;
    return this.spawnInstance(key, options);
  }

  /** Dispose all cached prototype GPU resources and reset cache state. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const prop of this.loaded.values()) {
      if (prop !== null) disposePropObject(prop.root);
    }
    this.loaded.clear();
    this.inflight.clear();
  }
}

export interface GearMountTarget {
  setBackpackObject(obj: THREE.Object3D | null): boolean;
  setHolsteredWeapon(slot: GearSlot, obj: THREE.Object3D | null): boolean;
  setActiveWeaponObject(obj: THREE.Object3D | null): boolean;
}

export interface CharacterGearSyncState {
  signature: string;
  /** True once every asset referenced by `signature` has settled in `cache`. */
  settled: boolean;
}

export function createCharacterGearSyncState(): CharacterGearSyncState {
  return { signature: '', settled: false };
}

export interface LegacyWeaponSlotTarget {
  readonly holstered: boolean;
  readonly activeSlotIndex: number;
  selectSlot(index: number): boolean;
}

export function weaponSlotForKey(code: string): GearSlot | null {
  if (code === 'Digit1') return 'primary1';
  if (code === 'Digit2') return 'primary2';
  if (code === 'Digit3') return 'sidearm';
  return null;
}

/**
 * Determine whether `hand_r` should be cleared (`suppressHandWeapon = true`):
 * - Always cleared while carrying a part (`carrying === true`).
 * - Cleared when the player explicitly holstered (`KeyX` / double-tap `Digit1`) while legacy
 *   `WeaponSystem` is holstered — preventing `syncCharacterGear` from silently re-mounting v4's
 *   default `Fitter P9` sidearm when the weapon HUD block is hidden.
 * - Leaves `hand_r` alone on initial boot or when a non-`LOADOUT` v4 weapon is deliberately active.
 */
export function shouldSuppressHandWeapon(
  carrying: boolean,
  legacyHolstered: boolean,
  explicitHolster: boolean,
  loadout: GearLoadoutView,
  legacyLoadout: ReadonlyArray<string>
): boolean {
  if (carrying) return true;
  if (!legacyHolstered) return false;
  if (explicitHolster) return true;
  const active = loadout.activeSlot;
  if (active === null) return true;
  const entry = loadout.slots[active];
  return entry === null || legacyLoadout.includes(entry.defId);
}

/**
 * Decide whether Digit1–Digit3 should fall through to legacy `WeaponSystem` while the v4
 * drawer is closed. Falling through preserves legacy slot switching (including default
 * sidearm Fitter P9 on Digit3 -> Longline DMR) when the v4 slot is empty or absent from
 * the legacy `LOADOUT`; `syncCharacterGear`'s active-weapon override ensures the visible
 * weapon model always matches the active HUD name.
 */
export function shouldRouteWeaponKeyToLegacy(
  code: string,
  drawerOpen: boolean,
  loadout: GearLoadoutView,
  legacyLoadout: ReadonlyArray<string>
): boolean {
  if (drawerOpen) return false;
  const slot = weaponSlotForKey(code);
  if (slot === null) return false;
  const entry = loadout.slots[slot];
  return entry === null || !legacyLoadout.includes(entry.defId);
}

/**
 * Synchronize legacy `WeaponSystem` to an explicitly selected v4 slot without triggering
 * `canHolster`'s same-slot toggle. If the v4 slot is empty or holds a weapon absent from
 * `legacyLoadout` (e.g. `weapon/pistol-fitter`), holster the legacy weapon so the HUD
 * never shows a stale weapon name that disagrees with `hand_r`.
 */
export function syncLegacyWeaponToV4Slot(
  target: LegacyWeaponSlotTarget,
  slot: GearSlot | null,
  loadout: GearLoadoutView,
  legacyLoadout: ReadonlyArray<string>
): void {
  const entry = slot === null ? null : loadout.slots[slot];
  const idx = entry === null ? -1 : legacyLoadout.indexOf(entry.defId);
  if (idx >= 0) {
    if (target.holstered || target.activeSlotIndex !== idx) {
      target.selectSlot(idx);
    }
  } else if (!target.holstered) {
    target.selectSlot(target.activeSlotIndex);
  }
}

/**
 * Diff-checked sync between headless `LoadoutState` and character bone sockets.
 * Returns `true` only when sockets were actually updated; zero work on unchanged frames.
 * Any not-yet-loaded asset triggers a background fetch and leaves `state.settled = false`
 * so the next frame mounts it automatically once ready.
 *
 * When `activeWeaponDefIdOverride` is provided (e.g. legacy `WeaponSystem` is drawn with a
 * weapon that differs from v4's `loadout.activeSlot`), `hand_r` displays that override weapon
 * so the visible model always matches the HUD name, while v4 weapons remain holstered on
 * sling/hip without duplicating the weapon already in hand.
 *
 * When `suppressHandWeapon` is `true` (e.g. player is carrying a part in both hands via
 * `manipulation.isHolding`), `hand_r` is cleared and all occupied v4 slots stay holstered
 * on sling/hip instead of falling back to `loadout.activeSlot`.
 */
export function syncCharacterGear(
  body: GearMountTarget,
  loadout: GearLoadoutView,
  cache: V4AssetCache,
  state: CharacterGearSyncState,
  activeWeaponDefIdOverride: string | null = null,
  suppressHandWeapon = false
): boolean {
  const p1 = loadout.slots.primary1?.defId ?? '';
  const p2 = loadout.slots.primary2?.defId ?? '';
  const sa = loadout.slots.sidearm?.defId ?? '';
  const active = loadout.activeSlot ?? '';
  const override = activeWeaponDefIdOverride ?? '';
  const signature = `${loadout.backpackTier}|${p1}|${p2}|${sa}|${active}|${override}|${suppressHandWeapon ? '1' : '0'}`;

  if (state.signature === signature && state.settled) return false;

  let allSettled = true;
  const resolveInstance = (key: V4AssetKey | undefined | null): THREE.Object3D | null => {
    if (key === undefined || key === null) return null;
    if (!cache.isSettled(key)) {
      allSettled = false;
      void cache.load(key);
      return null;
    }
    return cache.spawnInstance(key);
  };

  // Backpack socket (tier 0 = none).
  const packKey = V4_BACKPACK_ASSET_KEYS[loadout.backpackTier];
  body.setBackpackObject(resolveInstance(packKey));

  // Weapon sockets: active weapon sits in hand_r; non-active weapons sit on sling/hip holster.
  const slots: readonly GearSlot[] = ['primary1', 'primary2', 'sidearm'];
  let activeObj: THREE.Object3D | null = null;
  if (suppressHandWeapon) {
    for (const slot of slots) {
      const entry = loadout.slots[slot];
      body.setHolsteredWeapon(
        slot,
        resolveInstance(entry !== null ? V4_WEAPON_ASSET_KEYS[entry.defId] : undefined)
      );
    }
  } else if (override.length > 0) {
    const activeV4DefId = loadout.activeSlot !== null ? loadout.slots[loadout.activeSlot]?.defId : undefined;
    const handSlot: GearSlot | null =
      activeV4DefId === override
        ? loadout.activeSlot
        : (slots.find((slot) => loadout.slots[slot]?.defId === override) ?? null);
    activeObj = resolveInstance(V4_WEAPON_ASSET_KEYS[override]);
    for (const slot of slots) {
      if (slot === handSlot) {
        body.setHolsteredWeapon(slot, null);
      } else {
        const entry = loadout.slots[slot];
        body.setHolsteredWeapon(
          slot,
          resolveInstance(entry !== null ? V4_WEAPON_ASSET_KEYS[entry.defId] : undefined)
        );
      }
    }
  } else {
    for (const slot of slots) {
      const entry = loadout.slots[slot];
      const key = entry !== null ? V4_WEAPON_ASSET_KEYS[entry.defId] : undefined;
      if (loadout.activeSlot === slot) {
        body.setHolsteredWeapon(slot, null);
        activeObj = resolveInstance(key);
      } else {
        body.setHolsteredWeapon(slot, resolveInstance(key));
      }
    }
  }
  body.setActiveWeaponObject(activeObj);

  state.signature = signature;
  state.settled = allSettled;
  return true;
}

/** Slide split security door leaves symmetrically (`-X` / `+X`) across `DOOR_LEAF_SLIDE_SPAN`. */
export function applyDoorProgress(
  leftLeaf: THREE.Object3D | null,
  rightLeaf: THREE.Object3D | null,
  open01: number
): void {
  const t = Number.isFinite(open01) ? Math.min(Math.max(open01, 0), 1) : 0;
  const shift = t * DOOR_LEAF_SLIDE_SPAN;
  if (leftLeaf !== null) leftLeaf.position.x = -shift;
  if (rightLeaf !== null) rightLeaf.position.x = shift;
}

/** Rotate a camera/turret swivel head (`camera_head` / `turret_head`) and tint `camera_led` / `turret_optic` / `laser_lens`. */
export function applyCameraThreat(
  cameraObj: THREE.Object3D | null,
  yawRad: number,
  detected01: number,
  disabled: boolean
): void {
  if (cameraObj === null) return;
  const head = cameraObj.getObjectByName('camera_head') ?? cameraObj.getObjectByName('turret_head');
  if (head !== undefined && Number.isFinite(yawRad)) {
    head.rotation.y = yawRad;
  }
  const led =
    cameraObj.getObjectByName('camera_led') ??
    cameraObj.getObjectByName('turret_optic') ??
    cameraObj.getObjectByName('laser_lens');
  if (led === undefined) return;
  if (disabled) {
    setSubtreeEmissive(led, STATUS_COLORS.off, 0);
  } else if (detected01 >= 0.7) {
    setSubtreeEmissive(led, STATUS_COLORS.locked, 2.0);
  } else if (detected01 >= 0.25) {
    setSubtreeEmissive(led, STATUS_COLORS.active, 1.5);
  } else {
    setSubtreeEmissive(led, STATUS_COLORS.done, 1.0);
  }
}

/** Update emissive tint across objective/door indicator nodes (`status_light`, `status_led`, `screen_display`, etc.). */
export function applyObjectiveStatus(
  obj: THREE.Object3D | null,
  status: ObjectiveVisualStatus
): void {
  if (obj === null) return;
  const color = STATUS_COLORS[status];
  const intensity = status === 'done' ? 1.6 : status === 'active' ? 1.4 : 1.2;
  for (const name of DEFAULT_EMISSIVE_NODES) {
    const node = obj.getObjectByName(name);
    if (node !== undefined) setSubtreeEmissive(node, color, intensity);
  }
}

function cloneEmissiveMaterials(root: THREE.Object3D, clonedOut?: THREE.Material[]): void {
  root.traverse((node) => {
    if (!(node instanceof THREE.Mesh)) return;
    if (Array.isArray(node.material)) {
      node.material = node.material.map((m) => {
        if (!(m instanceof THREE.Material)) return m;
        const cloned = m.clone();
        clonedOut?.push(cloned);
        return cloned;
      });
    } else if (node.material instanceof THREE.Material) {
      const cloned = node.material.clone();
      clonedOut?.push(cloned);
      node.material = cloned;
    }
  });
}

function setSubtreeEmissive(root: THREE.Object3D, hex: number, intensity: number): void {
  root.traverse((node) => {
    if (!(node instanceof THREE.Mesh)) return;
    const apply = (mat: unknown): void => {
      if (!(mat instanceof THREE.MeshStandardMaterial)) return;
      mat.emissive.setHex(hex);
      mat.emissiveIntensity = intensity;
    };
    if (Array.isArray(node.material)) {
      for (const m of node.material) apply(m);
    } else {
      apply(node.material);
    }
  });
}
