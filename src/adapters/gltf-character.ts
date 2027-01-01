/**
 * L4 ADAPTER — imported humanoid body (ARCH §10 L4, ADR-003 · CHARACTER-3D.md §4/§5).
 *
 * The procedural rig (`character-rig.ts`) is generated from maths; this is the other side of the
 * same seam: a **real rigged human** committed as a GLB (`assets/characters/`, see its
 * `PROVENANCE.md`) with authored idle/walk/run clips, drawn by the same `CharacterUpdate` contract
 * and reporting the same `CharacterFacts`. Neither the port, the simulation, nor a test double
 * knows which body is on screen.
 *
 * Boundaries this file keeps, because they are the whole point of the route:
 * - The simulation owns position and facing; the clips are **in place** and never move the player.
 *   The gait phase comes from distance travelled (`GaitDriver`), so the feet still do not slide.
 * - `AnimationMixer` time is presentation only: nothing here is persisted or read back into logic
 *   (ARCH §31's derived-flag rule), and the mixer is advanced with the render delta.
 * - Everything about *this* model is measured at load — height, foot height, facing, bone names —
 *   so swapping the GLB is a file change, not an edit here.
 * - A failed fetch, a model with no skeleton, or a file with no usable clip degrades to the
 *   procedural rig instead of throwing (`loadGltfCharacter` resolves to null, and the caller keeps
 *   what it already has).
 *
 * Cost: one draw call per material the file ships (2 here) plus a shadow pass, 11 376 triangles
 * against the 250 k ceiling in `core/perf.ts`. The loader lives in its own lazy chunk, so a player
 * who never gets this body never downloads the loader either.
 */

import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

import {
  clipFraction,
  createClipWeights,
  createDirectionalWeights,
  createLocomotionBlendState,
  sampleClipWeights,
  sampleLocomotionBlend,
  smoothDirectionalWeights,
  type ClipWeights,
  type DirectionalWeights,
  type LocomotionBlendState
} from '../core/character-clips.ts';
import { GaitDriver } from '../core/character-pose.ts';
import {
  PALM_TO_WRIST_OFFSET,
  createLowReadyGripOut,
  resolveSprintLowReadyGrip
} from '../core/weapon-mount.ts';
import {
  CARRY_HAND_SPREAD,
  CARRY_MAX_HAND_SPREAD,
  CARRY_MIN_HAND_SPREAD,
  ElbowPole,
  FOREARM_PRONATION_LIMIT,
  FOREARM_SUPINATION_LIMIT,
  MAX_AIM_TWIST,
  aimYawOf,
  chestRightFromTwist,
  clampGripTarget,
  clampHeadLookAngles,
  clampOutsideTorsoForStance,
  clampTurnDirection,
  clampTwist,
  clampTwistAngle,
  createSpringState,
  dampSpringAngle,
  dampSpringScalar,
  decomposeSwingTwist,
  splitGrip,
  splitGripForPart,
  wrapAngle,
  type GripPoint
} from '../core/arm-ik.ts';
import {
  FINGER_NAMES,
  HandPoseDriver,
  createDualHandPose,
  type DualHandPose,
  type FingerName,
  type HandActionKind,
  type HandFingerPose,
  type HeldPartShape
} from '../core/hand-pose.ts';
import type { Stance } from '../core/stance.ts';
import type { Vec3 } from '../core/vec3.ts';
import type { CharacterFacts } from '../ports/render-port.ts';
import type { CharacterUpdate, PlayerBody } from './character-rig.ts';

export { WEAPON_MUZZLE_LEAD, weaponGripSpecOf } from '../core/weapon-mount.ts';

/**
 * Standing height the model is scaled to, metres — the procedural rig's own head-top height, so the
 * camera framing (a 1.4 m torso anchor), the carry lead and the harness's chest height are all
 * unchanged by which body is drawn.
 */
export const PLAYER_BODY_HEIGHT = 1.8;

/** Below this camera distance the body would fill the view (spring arm pulled in by a wall). */
const HIDE_BELOW_CAMERA_DISTANCE = 1.1;
/** A jump larger than this is a teleport (respawn / level load), never a stride. */
const MAX_STRIDE_DELTA = 2;
/** How fast the arms give way to (or leave) the carry IK, per second. */
const CARRY_BLEND_RATE = 12;
/** Below this a direction is degenerate: a pole has to be invented, and a bone must not be written. */
const MIN_AXIS = 1e-4;
/** How fast the elbow's bending plane may turn (rad/s), so a fast aim sweeps instead of flipping. */
const POLE_TURN_RATE = 8;
/**
 * How fast the wrist may swing toward its grip (rad/s). The forearm is aimed instantly (the hand
 * *position* is the target the harness measures), but the hand's orientation is rate-limited: a
 * fast camera sweep has to rotate a wrist, not snap it. 24 rad/s is a little over one full turn
 * per 0.26 s — fast enough to keep up with the aim, slow enough that no frame teleports.
 */
const WRIST_TURN_RATE = 24;
/** Share of the aim twist carried by each spine bone (Mixamo has Spine, Spine1, Spine2). */
const TWIST_SHARES = [0.35, 0.65] as const;
/** How fast the chest turns toward the aim (1/s), and how fast it returns. */
const AIM_TWIST_RATE = 10;
const AIM_TWIST_RELEASE_RATE = 6;
/** Exponential clip cross-fade & socket/recoil tuning (v5.2.0 PUBG-smooth feel). */
const LOWER_BLEND_RATE = 14;
const UPPER_BLEND_RATE = 12;
const UPPER_SWAP_RATE = 14;
const SOCKET_AIM_RATE = 28;
const LOW_READY_ENTER_RATE = 10;
const LOW_READY_EXIT_RATE = 14;
/** Fast smooth exit when ADS/fire/reload overrides sprint low-ready (no 1-frame snap!). */
const LOW_READY_SNAP_EXIT_RATE = 22;
/** Extra procedural forward lean on top of `sprint.glb`'s already-authored athletic lean. */
const SPRINT_EXTRA_LEAN = 0.05;
/** Soft horizontal protraction of the support clavicle when reaching a long gun's fore-end. */
const CLAVICLE_SOFT_REACH = 0.88;
/** Hard forward-hemisphere yaw limit (rad, relative to twisted chest) so arms never wrap behind the ribcage. */
const MAX_GRIP_FORWARD_YAW = 1.05;
const MAX_CARRY_FORWARD_YAW = 1.15;
const MAX_CLAVICLE_PROTRACT = 0.48;
const CLAVICLE_SLOPE_MIN = 0.02;
const CLAVICLE_SLOPE_MAX = 0.14;
const CLAVICLE_SPRING_HALF_LIFE = 0.055;
const WRIST_ROLL_SPRING_HALF_LIFE = 0.048;
const WRIST_ROLL_MAX_RATE = 14;
const PELVIS_BOB_SPRING_HALF_LIFE = 0.075;
const PICK_UP_MAX_WEIGHT = 0.85;
/** Minimum number of matched phalanx bones before procedural `HandPoseDriver` owns finger bones directly. */
const FULL_HAND_RIG_MIN_BONES = 20;
const RECOIL_DECAY_RATE = 16;
const RECOIL_KICK_PITCH = 0.042;
const RECOIL_KICK_YAW = 0.008;
const RECOIL_KICK_BACK = 0.018;

export type GearSocketSlot = 'primary1' | 'primary2' | 'sidearm';
export type CharacterSocketName = 'backpack' | GearSocketSlot | 'hand';

interface SocketSpec {
  readonly bones: readonly string[];
  /** Offset from parent bone in **world meters** (`hazmat.glb` frame: `+X` left, `+Y` up, `+Z` forward). */
  readonly offset: readonly [number, number, number];
  /** Local Euler rotation (radians, XYZ) orienting attached gear relative to the bone. */
  readonly rotation: readonly [number, number, number];
}

/**
 * Single source of truth for gear & weapon bone-socket mounts (zero per-frame JS matrix math).
 * Measured from `assets/characters/operator.glb` (19 462 tris, 2048² PBR tactical armor, 66 bones):
 * `spine_03` flat armored back plate sits at `localDeltaZ = -0.192 m` (`BACKPACK_MOUNT_Z = -0.185 m`
 * hugs the plate flush with zero floating gap or clipping); right hip belt pouch outer edge sits at
 * `localDeltaX = -0.231 m` on `pelvis` (`sidearm.offset.x = -0.235 m`, avoids `thigh_r` swing wobble).
 * Sockets apply `1 / modelScale` so attached packs/weapons render at exact real-world meter sizes.
 * Weapon GLBs have muzzle along `+Z`, top rail `+Y`, flat side `±X`, grip pivot `(0, 0, 0)`:
 * - `primary1` Euler `[-π/2, +0.42, +π/2]` -> muzzle `[+0.41, +0.91, 0]` (up-left), side `[0,0,-1]`.
 * - `primary2` Euler `[-π/2, -0.42, -π/2]` -> muzzle `[-0.41, +0.91, 0]` (up-right), side `[0,0,+1]`.
 */
const BACKPACK_MOUNT_Z = -0.185;
const SLING_CLEARANCE_Z = 0.04;
const SLING_STACK_GAP_Z = 0.025;
/** Vertical offsets lifting `operator.glb` chest/elbows/boots flush on `y = 0` during prone poses (measured from vertex minY). */
const PRONE_CRAWL_LIFT_Y = 0.025;
const PRONE_IDLE_LIFT_Y = 0.022;
/** Max pelvis drop to plant a standing foot onto lower terrain (metres). */
const MAX_FOOT_PLANT_DROP = 0.12;
const FOOT_FOLLOW_RATE = 14;
/** Head / neck look-at limits & follow rate. */
const LOOK_YAW_LIMIT = 0.6;
const LOOK_PITCH_LIMIT = 0.4;
const LOOK_FOLLOW_RATE = 8;
const NECK_LOOK_SHARE = 0.45;
const HEAD_LOOK_SHARE = 0.55;

/** Upper-body bones masked for weapon ready/aim/fire/reload/interact overlays (`spine_01` and up). */
const UPPER_BODY_BONE_KEYS = [
  'spine',
  'spine01',
  'spine02',
  'spine03',
  'spine1',
  'spine2',
  'neck',
  'neck01',
  'head',
  'clavicle',
  'shoulder',
  'upperarm',
  'lowerarm',
  'arm',
  'forearm',
  'hand',
  'thumb',
  'index',
  'middle',
  'ring',
  'pinky'
] as const;

function isUpperBodyTrack(trackName: string): boolean {
  const dot = trackName.indexOf('.');
  const boneName = normalizedName(dot >= 0 ? trackName.slice(0, dot) : trackName);
  if (boneName === 'root' || boneName === 'pelvis' || boneName === 'hips') return false;
  if (
    boneName.includes('thigh') ||
    boneName.includes('calf') ||
    boneName.includes('foot') ||
    boneName.includes('ball') ||
    boneName.includes('leg') ||
    boneName.includes('toe')
  ) {
    return false;
  }
  return UPPER_BODY_BONE_KEYS.some((key) => boneName.includes(key));
}

function makeUpperBodyClip(clip: THREE.AnimationClip): THREE.AnimationClip | null {
  const tracks = clip.tracks.filter((track) => isUpperBodyTrack(track.name));
  if (tracks.length === 0) return null;
  return new THREE.AnimationClip(`${clip.name}__upper`, clip.duration, tracks);
}

export const CHARACTER_SOCKET_SPECS: Readonly<Record<CharacterSocketName, SocketSpec>> = {
  backpack: {
    bones: ['spine_03', 'spine2', 'spine_02', 'spine1'],
    // Backpack GLBs (modeler-gear): flat rear pad at glTF max.z = 0, pack extends along -Z
    // (0.136 / 0.188 / 0.226 m for Lv1/2/3). Rotation [0,0,0] matches operator.glb's +Z forward frame.
    offset: [0, 0.02, BACKPACK_MOUNT_Z],
    rotation: [0, 0, 0]
  },
  primary1: {
    bones: ['spine_03', 'spine2', 'spine_02', 'spine1'],
    // Auto-shifted behind equipped backpack depth by `setBackpackObject()`.
    offset: [0.0, -0.04, BACKPACK_MOUNT_Z - SLING_CLEARANCE_Z],
    rotation: [-Math.PI / 2, 0.42, Math.PI / 2]
  },
  primary2: {
    bones: ['spine_03', 'spine2', 'spine_02', 'spine1'],
    // Symmetric diagonal sling; slightly behind primary1 so crossed rifles never z-fight.
    offset: [0.0, -0.04, BACKPACK_MOUNT_Z - SLING_CLEARANCE_Z - SLING_STACK_GAP_Z],
    rotation: [-Math.PI / 2, -0.42, -Math.PI / 2]
  },
  sidearm: {
    bones: ['pelvis', 'hips'],
    // Outer right thigh drop-leg holster tucked flush to the leg: muzzle (-0.99 Y stand), grip forward.
    offset: [-0.215, -0.075, 0.015],
    rotation: [Math.PI / 2 - 0.12, 0, 0]
  },
  hand: {
    bones: ['hand_r', 'righthand'],
    // Single source of truth shared with `weapon-mount.ts` (`PALM_TO_WRIST_OFFSET`: measured palm center
    // in `hand_r` space). [-PI/2, 0, PI] aims muzzle straight forward (+Z) and top rail straight up (+Y).
    offset: [PALM_TO_WRIST_OFFSET.x, PALM_TO_WRIST_OFFSET.y, PALM_TO_WRIST_OFFSET.z],
    rotation: [-Math.PI / 2, 0, Math.PI]
  }
};

function disableSubtreeFrustumCulling(root: THREE.Object3D): void {
  root.traverse((node) => {
    if (node instanceof THREE.Mesh) node.frustumCulled = false;
  });
}

interface ArmChain {
  /** Optional clavicle/shoulder parent bone for natural horizontal reach protraction (null if absent). */
  readonly clavicle: THREE.Object3D | null;
  /** Upper-arm bone: its origin is the shoulder joint. */
  readonly upper: THREE.Object3D;
  /** Forearm bone: its origin is the elbow. */
  readonly elbow: THREE.Object3D;
  /** Hand bone: its origin is the wrist. */
  readonly wrist: THREE.Object3D;
  /**
   * A finger bone whose position gives the hand's own forward axis (wrist → fingers). Null when
   * the rig has no finger bones, in which case the wrist is left to the clip rather than guessed.
   */
  readonly fingers: THREE.Object3D | null;
  /**
   * Measured bind-pose palm normal in the wrist bone's local space (unit vector pointing out of
   * the palm face). Measured from `(middle - wrist) × (index - pinky)` so every exporter's hand
   * axis convention works automatically; falls back to `(±1, 0, 0)` when finger spread is absent.
   */
  readonly palmLocal: THREE.Vector3;
  /** Bind-pose local quaternion of the wrist bone (baseline for swing-twist forearm clamping). */
  readonly restWristQuat: THREE.Quaternion;
  /** Unit forearm longitudinal axis in elbow local space (for swing-twist decomposition). */
  readonly forearmAxisLocal: THREE.Vector3;
}

interface FingerBoneEntry {
  readonly bone: THREE.Bone;
  readonly restQuat: THREE.Quaternion;
  /** Local flexion axis & sign (verified against palm normal at load; `+1` curls into palm). */
  readonly curlAxis: THREE.Vector3;
  /** Optional local thumb opposition/abduction axis (only populated for `thumb_01`). */
  readonly abdAxis: THREE.Vector3 | null;
}

type HandFingerRig = Record<FingerName, ReadonlyArray<FingerBoneEntry | null>>;

interface DualFingerRig {
  readonly left: HandFingerRig;
  readonly right: HandFingerRig;
}

const FINGER_BONE_ALIASES: Readonly<
  Record<'left' | 'right', Readonly<Record<FingerName, readonly [readonly string[], readonly string[], readonly string[]]>>>
> = {
  left: {
    thumb: [
      ['thumb_01_l', 'lefthandthumb1'],
      ['thumb_02_l', 'lefthandthumb2'],
      ['thumb_03_l', 'lefthandthumb3']
    ],
    index: [
      ['index_01_l', 'lefthandindex1'],
      ['index_02_l', 'lefthandindex2'],
      ['index_03_l', 'lefthandindex3']
    ],
    middle: [
      ['middle_01_l', 'lefthandmiddle1'],
      ['middle_02_l', 'lefthandmiddle2'],
      ['middle_03_l', 'lefthandmiddle3']
    ],
    ring: [
      ['ring_01_l', 'lefthandring1'],
      ['ring_02_l', 'lefthandring2'],
      ['ring_03_l', 'lefthandring3']
    ],
    pinky: [
      ['pinky_01_l', 'lefthandpinky1'],
      ['pinky_02_l', 'lefthandpinky2'],
      ['pinky_03_l', 'lefthandpinky3']
    ]
  },
  right: {
    thumb: [
      ['thumb_01_r', 'righthandthumb1'],
      ['thumb_02_r', 'righthandthumb2'],
      ['thumb_03_r', 'righthandthumb3']
    ],
    index: [
      ['index_01_r', 'righthandindex1'],
      ['index_02_r', 'righthandindex2'],
      ['index_03_r', 'righthandindex3']
    ],
    middle: [
      ['middle_01_r', 'righthandmiddle1'],
      ['middle_02_r', 'righthandmiddle2'],
      ['middle_03_r', 'righthandmiddle3']
    ],
    ring: [
      ['ring_01_r', 'righthandring1'],
      ['ring_02_r', 'righthandring2'],
      ['ring_03_r', 'righthandring3']
    ],
    pinky: [
      ['pinky_01_r', 'righthandpinky1'],
      ['pinky_02_r', 'righthandpinky2'],
      ['pinky_03_r', 'righthandpinky3']
    ]
  }
};

export interface GltfCharacterOptions {
  /** Where the base skinned-character GLB lives. */
  readonly url: string;
  /** Optional separate animation GLBs (e.g. Mesh2Motion CC0 clips) merged onto the skeleton. */
  readonly animationUrls?: readonly string[];
  /** Standing height to scale the model to; defaults to `PLAYER_BODY_HEIGHT`. */
  readonly height?: number;
}

/**
 * Compare names with every separator removed, and without the exporter's namespace: `LeftHand`,
 * `mixamorig:LeftHand` and the loader's own sanitised `mixamorigLeftHand` (three strips `:` and
 * other reserved characters from glTF node names) all reduce to `mixamoriglefthand`, which ends
 * with `lefthand`. Suffix matching keeps the finger bones (`...LeftHandIndex1`) out of it.
 */
function normalizedName(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]/g, '');
}

function findBone(bones: readonly THREE.Bone[], names: readonly string[]): THREE.Bone | null {
  for (const wanted of names) {
    const target = normalizedName(wanted);
    for (const bone of bones) {
      if (normalizedName(bone.name ?? '').endsWith(target)) return bone;
    }
  }
  return null;
}

/** Shared in-flight/resolved preload promise keyed by URL so loading screen & renderer share one fetch. */
const preloadedBodies = new Map<string, Promise<GltfCharacterBody | null>>();

/** Cache key combining base model URL and optional animation URL list. */
function optionsCacheKey(options: GltfCharacterOptions): string {
  const anims = options.animationUrls;
  return anims === undefined || anims.length === 0 ? options.url : `${options.url}|${anims.join(',')}`;
}

/**
 * Fetch and construct the imported player body once (with optional separate Meshopt-compressed
 * animation GLBs loaded in parallel). Never throws: resolves to null on error or unusable asset
 * so callers can keep the procedural rig.
 */
async function fetchGltfCharacter(options: GltfCharacterOptions): Promise<GltfCharacterBody | null> {
  try {
    // Lazy: loader + MeshoptDecoder stay in their own async chunk until a body is asked for.
    const [{ GLTFLoader }, { MeshoptDecoder }] = await Promise.all([
      import('three/addons/loaders/GLTFLoader.js'),
      import('three/addons/libs/meshopt_decoder.module.js')
    ]);
    await MeshoptDecoder.ready;
    const loader = new GLTFLoader();
    loader.setMeshoptDecoder(MeshoptDecoder);

    const animUrls = options.animationUrls ?? [];
    const [gltf, ...animGltfs] = await Promise.all([
      loader.loadAsync(options.url),
      ...animUrls.map((animUrl) =>
        loader.loadAsync(animUrl).catch((error: unknown) => {
          console.warn(`[character] animation clip unavailable (${animUrl}):`, error);
          return null;
        })
      )
    ]);

    const clips: THREE.AnimationClip[] = [...gltf.animations];
    for (const animGltf of animGltfs) {
      if (animGltf !== null && animGltf.animations.length > 0) {
        clips.push(...animGltf.animations);
      }
    }

    const body = new GltfCharacterBody(gltf.scene, clips, options.height ?? PLAYER_BODY_HEIGHT);
    if (!body.usable) {
      body.dispose();
      console.warn('[character] imported body has no usable skeleton/clips: keeping the procedural rig');
      return null;
    }
    return body;
  } catch (error) {
    console.warn('[character] imported body unavailable, keeping the procedural rig:', error);
    return null;
  }
}

/**
 * Preload the real GLTF body ahead of dismissing the loading screen so players never see a
 * fallback flash. Safe to call multiple times for the same URL set: the renderer's subsequent
 * `loadGltfCharacter` consumes the same in-flight promise with zero duplicate download.
 */
export function preloadGltfCharacter(options: GltfCharacterOptions): Promise<boolean> {
  const key = optionsCacheKey(options);
  let pending = preloadedBodies.get(key);
  if (pending === undefined) {
    pending = fetchGltfCharacter(options);
    preloadedBodies.set(key, pending);
  }
  return pending.then((body) => body !== null);
}

/**
 * Load the body (consuming a preloaded instance when available). Resolves to null (never throws)
 * when the asset, the loader or the model itself is unusable — the caller keeps the procedural
 * rig, which is always available.
 */
export async function loadGltfCharacter(
  options: GltfCharacterOptions
): Promise<GltfCharacterBody | null> {
  const key = optionsCacheKey(options);
  const pending = preloadedBodies.get(key);
  if (pending !== undefined) {
    preloadedBodies.delete(key);
    return pending;
  }
  return fetchGltfCharacter(options);
}

export class GltfCharacterBody implements PlayerBody {
  /** Root transform: position = the player's feet, rotation.y = facing + the model's own offset. */
  readonly object = new THREE.Group();

  private readonly sceneRoot: THREE.Object3D;
  private readonly baseSceneOffsetY: number;
  private readonly skinned: readonly THREE.SkinnedMesh[];
  private readonly mixer: THREE.AnimationMixer | null;
  private readonly upperMixer: THREE.AnimationMixer | null;
  private readonly idleAction: THREE.AnimationAction | null;
  private readonly idleAAction: THREE.AnimationAction | null;
  private readonly walkAction: THREE.AnimationAction | null;
  private readonly walkBackAction: THREE.AnimationAction | null;
  private readonly strafeLeftAction: THREE.AnimationAction | null;
  private readonly strafeRightAction: THREE.AnimationAction | null;
  private readonly jogAction: THREE.AnimationAction | null;
  private readonly runAction: THREE.AnimationAction | null;
  private readonly crouchIdleAction: THREE.AnimationAction | null;
  private readonly crouchWalkAction: THREE.AnimationAction | null;
  private readonly crawlAction: THREE.AnimationAction | null;
  private readonly pistolProneAction: THREE.AnimationAction | null;
  private readonly walkCarryAction: THREE.AnimationAction | null;
  private readonly jumpStartAction: THREE.AnimationAction | null;
  private readonly jumpAirAction: THREE.AnimationAction | null;
  private readonly jumpLandAction: THREE.AnimationAction | null;
  private readonly turnLeftAction: THREE.AnimationAction | null;
  private readonly turnRightAction: THREE.AnimationAction | null;
  // Upper-body masked weapon & interact actions (written after lower-body mixer onto spine_01+).
  private readonly rifleIdleUpper: THREE.AnimationAction | null;
  private readonly rifleWalkUpper: THREE.AnimationAction | null;
  private readonly rifleRunUpper: THREE.AnimationAction | null;
  private readonly rifleFireUpper: THREE.AnimationAction | null;
  private readonly rifleReloadUpper: THREE.AnimationAction | null;
  private readonly pistolIdleUpper: THREE.AnimationAction | null;
  private readonly pistolAimUpper: THREE.AnimationAction | null;
  private readonly pistolShootUpper: THREE.AnimationAction | null;
  private readonly pistolReloadUpper: THREE.AnimationAction | null;
  private readonly pickUpUpper: THREE.AnimationAction | null;
  private readonly walkDuration: number;
  private readonly walkBackDuration: number;
  private readonly strafeLeftDuration: number;
  private readonly strafeRightDuration: number;
  private readonly jogDuration: number;
  private readonly runDuration: number;
  private readonly crouchWalkDuration: number;
  private readonly crawlDuration: number;
  private readonly walkCarryDuration: number;
  private readonly jumpStartDuration: number;
  private readonly jumpLandDuration: number;
  private readonly rifleWalkDuration: number;
  private readonly rifleRunDuration: number;
  private readonly rifleReloadDuration: number;
  private readonly pistolReloadDuration: number;
  private readonly pickUpDuration: number;
  private readonly hasCrouchClips: boolean;
  private readonly hasProneClip: boolean;
  private readonly hasDirectionalClips: boolean;
  private readonly hasUpperClips: boolean;
  /** Model forward is not always the game's forward: measured from the feet at load. */
  private readonly yawOffset: number;
  private readonly arms: { readonly left: ArmChain; readonly right: ArmChain } | null;
  private readonly sockets: ReadonlyMap<CharacterSocketName, THREE.Group>;
  private readonly modelInvScale: number;
  private readonly facingFlip: number;
  private readonly boneCount: number;
  private readonly triangles: number;

  private readonly gait = new GaitDriver();
  private readonly weights: ClipWeights = createClipWeights();
  private readonly blendState: LocomotionBlendState = createLocomotionBlendState();
  private readonly smoothedLower: DirectionalWeights = createDirectionalWeights();
  private lowerWeightsPrimed = false;
  private readonly blendInput: {
    horizontalSpeed: number;
    walkSpeed: number;
    runSpeed: number;
    moveLocalX: number;
    moveLocalZ: number;
    stance: Stance;
    grounded: boolean;
    verticalVelocity: number;
    airTime: number;
    vaulting: boolean;
    landDip: number;
    turnRate: number;
    carrying: boolean;
    adsBlend: number;
    reloading: boolean;
    firing: boolean;
    freeLook: boolean;
    lean: number;
  } = {
    horizontalSpeed: 0,
    walkSpeed: 1.8,
    runSpeed: 4.2,
    moveLocalX: 0,
    moveLocalZ: 0,
    stance: 'stand',
    grounded: true,
    verticalVelocity: 0,
    airTime: 0,
    vaulting: false,
    landDip: 0,
    turnRate: 0,
    carrying: false,
    adsBlend: 0,
    reloading: false,
    firing: false,
    freeLook: false,
    lean: 0
  };
  private readonly previousPosition = new THREE.Vector3();
  private readonly lastHold = new THREE.Vector3();
  private first = true;
  private disposed = false;
  private hasLastHold = false;
  private lastHolding = false;
  private carryBlend = 0;
  private carryClipBlend = 0;
  private weaponBlend = 0;
  private reloadBlend = 0;
  private lowReadyBlend = 0;
  private readonly lowReadyOut = createLowReadyGripOut();
  private readonly lowReadyAimScratch = { x: 0, y: 0, z: -1 };
  private readonly stanceRearScratch = { x: 0, y: 0, z: 0 };
  private readonly stanceFrontScratch = { x: 0, y: 0, z: 0 };
  private readonly fwdRearScratch = { x: 0, y: 0, z: 0 };
  private readonly fwdFrontScratch = { x: 0, y: 0, z: 0 };
  private readonly fwdAimScratch = { x: 0, y: 0, z: -1 };
  private readonly fwdCarryScratch = { x: 0, y: 0, z: 0 };
  private readonly qRoll = new THREE.Quaternion();
  private readonly vLocalZ = new THREE.Vector3(0, 0, 1);
  private activeWeaponIsPistol = false;
  private activeWeaponObj: THREE.Object3D | null = null;
  private knifeMesh: THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial> | null = null;
  private knifeActive = false;
  private holsterCradleMesh: THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial> | null = null;
  private readonly sidearmSocketBaseQuat = new THREE.Quaternion();
  private readonly sidearmSocketBasePos = new THREE.Vector3();
  private readonly qSidearmProne = new THREE.Quaternion().setFromEuler(
    new THREE.Euler(Math.PI / 2 - 0.08, 0.12, 0, 'XYZ')
  );
  private readonly vHandPalmCur = new THREE.Vector3();
  private readonly vHandPalmTarget = new THREE.Vector3();
  private readonly vGripAxis = new THREE.Vector3();
  private readonly vRollProjCur = new THREE.Vector3();
  private readonly vRollProjDst = new THREE.Vector3();
  private readonly vRollCross = new THREE.Vector3();
  private upperBlend = 0;
  private currentUpperAction: THREE.AnimationAction | null = null;
  private prevUpperAction: THREE.AnimationAction | null = null;
  private upperSwapBlend = 1;
  private wasFiring = false;
  private wasUpperFiring = false;
  private recoilSign = 1;
  private recoilPitch = 0;
  private recoilYaw = 0;
  private recoilBack = 0;
  private handSocketEngaged = false;
  private readonly lastWeaponWorldQuat = new THREE.Quaternion();
  private hasLastWeaponWorldQuat = false;
  private prevWeaponAimYaw = 0;
  private hasPrevWeaponAimYaw = false;
  private prevChestYaw = 0;
  private hasPrevChestYaw = false;
  private readonly wristDirLeft = new THREE.Vector3(0, 0, -1);
  private readonly wristDirRight = new THREE.Vector3(0, 0, -1);
  private wristReadyLeft = false;
  private wristReadyRight = false;
  private readonly wristRollSpringLeft = createSpringState(0);
  private readonly wristRollSpringRight = createSpringState(0);
  private readonly clavicleProtractSpring = createSpringState(0);
  private readonly pelvisBobSpring = createSpringState(0);
  private pelvisBobPrimed = false;
  private turnLeftActive = false;
  private turnRightActive = false;
  private pickUpTimer = 0;
  private pickUpActive = false;
  private lastHandAction: HandActionKind = 'none';
  private readonly fingerRig: DualFingerRig;
  private readonly fingerBoneCount: number;
  private readonly handPoseDriver = new HandPoseDriver('relaxed');
  private readonly dualHandPose: DualHandPose = createDualHandPose('relaxed');
  private readonly fingerCurlOutL: [number, number, number, number] = [0, 0, 0, 0];
  private readonly fingerCurlOutR: [number, number, number, number] = [0, 0, 0, 0];
  private readonly handPoseInput: {
    action: HandActionKind;
    actionProgress: number;
    partShape: HeldPartShape | undefined;
    gripRadius: number | undefined;
    weaponEquipped: boolean;
    weaponId: string | null;
    triggerPull: number;
    lowReady: boolean;
    firing: boolean;
    reloading: boolean;
    loadFactor: number;
  } = {
    action: 'none',
    actionProgress: 0,
    partShape: undefined,
    gripRadius: undefined,
    weaponEquipped: false,
    weaponId: null,
    triggerPull: 0,
    lowReady: false,
    firing: false,
    reloading: false,
    loadFactor: 1
  };
  private readonly qYawDelta = new THREE.Quaternion();
  private readonly qFingerDelta = new THREE.Quaternion();
  private readonly qFingerAbd = new THREE.Quaternion();
  private readonly qForeRel = new THREE.Quaternion();
  private readonly qForeClamped = new THREE.Quaternion();
  private readonly qSwingOut = { x: 0, y: 0, z: 0, w: 1 };
  private readonly qTwistOut = { x: 0, y: 0, z: 0, w: 1 };
  private readonly qRestInv = new THREE.Quaternion();
  private readonly vSpineUp = new THREE.Vector3(0, 1, 0);
  private readonly vLocalPalmUp = new THREE.Vector3(0, 1, 0);
  private readonly vPalmCross = new THREE.Vector3();
  private overlaysDirty = false;
  private overlaysSavedThisFrame = false;
  /** The bones that carry the torso twist toward the aim (empty when the rig has no spine chain). */
  private readonly twistBones: ReadonlyArray<{ bone: THREE.Object3D; share: number }>;
  /** Real skeletal bones for crouch, prone, lean, sprint, look-at, and landing articulation (zero root tipping/squash). */
  private readonly rigBones: {
    readonly hips: THREE.Bone | null;
    readonly spine: THREE.Bone | null;
    readonly spine1: THREE.Bone | null;
    readonly spine2: THREE.Bone | null;
    readonly neck: THREE.Bone | null;
    readonly head: THREE.Bone | null;
    readonly leftUpLeg: THREE.Bone | null;
    readonly leftLeg: THREE.Bone | null;
    readonly leftFoot: THREE.Bone | null;
    readonly rightUpLeg: THREE.Bone | null;
    readonly rightLeg: THREE.Bone | null;
    readonly rightFoot: THREE.Bone | null;
    readonly leftArm: THREE.Bone | null;
    readonly leftForeArm: THREE.Bone | null;
    readonly leftHand: THREE.Bone | null;
    readonly rightArm: THREE.Bone | null;
    readonly rightForeArm: THREE.Bone | null;
    readonly rightHand: THREE.Bone | null;
  };
  /** Saved pre-overlay quaternions for bones modified by stance/twist/IK/look-at overlays. */
  private readonly overlayRestQuats: ReadonlyArray<{ bone: THREE.Bone; quat: THREE.Quaternion }>;
  /** Upper-body bone list saved between lower mixer and upper mixer for clean alpha blending. */
  private readonly upperBones: ReadonlyArray<{
    bone: THREE.Bone;
    normName: string;
    lowerQuat: THREE.Quaternion;
    upperQuat: THREE.Quaternion;
    hasUpperQuat: boolean;
    isArm: boolean;
    isFinger: boolean;
  }>;
  private readonly upperActionTrackBones: ReadonlyMap<THREE.AnimationAction, ReadonlySet<string>>;
  private upperQuatsPrimed = false;
  private readonly bodyHeight: number;
  private readonly vRightAxis = new THREE.Vector3(1, 0, 0);
  private readonly vForwardAxis = new THREE.Vector3(0, 0, -1);
  private matricesUpdatedThisFrame = false;
  /** Smoothed twist, radians in character-space yaw. */
  private aimTwist = 0;
  /** v5.0.0 smoothed stance, look-at, foot-plant & accel-bank state. */
  private activeStance: Stance = 'stand';
  private crouchBlend = 0;
  private proneBlend = 0;
  private proneIdleBlend = 0;
  private leanBlend = 0;
  private sprintBlend = 0;
  private landDipBlend = 0;
  private footPlantDrop = 0;
  private headLookYaw = 0;
  private headLookPitch = 0;
  private bankX = 0;
  private bankZ = 0;
  private jumpStartTimer = 0;
  private wasGrounded = true;
  /** The character's world right axis, from the *game* facing yaw (not the model's own offset). */
  private bodyRightX = 1;
  private bodyRightZ = 0;
  private readonly vChestRight = { x: 1, z: 0 };
  private readonly vHeadRight = { x: 1, z: 0 };
  private readonly vHeadPitchAxis = new THREE.Vector3(1, 0, 0);
  private readonly vLookOut = { yaw: 0, pitch: 0 };
  /** The two hands' points on a carried part, world space. */
  private readonly carryLeft: GripPoint = { x: 0, y: 0, z: 0 };
  private readonly carryRight: GripPoint = { x: 0, y: 0, z: 0 };
  /** One elbow plane per arm: they must not share state, or the arms trade sides. */
  private readonly elbowPoleLeft = new ElbowPole();
  private readonly elbowPoleRight = new ElbowPole();

  // Scratch: the hot path allocates nothing (ARCH §14).
  private readonly vShoulder = new THREE.Vector3();
  private readonly vElbow = new THREE.Vector3();
  private readonly vWrist = new THREE.Vector3();
  private readonly vAxis = new THREE.Vector3();
  private readonly vUpper = new THREE.Vector3();
  private readonly vFore = new THREE.Vector3();
  private readonly vDir = new THREE.Vector3();
  private readonly vTarget = new THREE.Vector3();
  private readonly vSafe = new THREE.Vector3();
  private readonly vWristDir = new THREE.Vector3();
  private readonly vHandTip = new THREE.Vector3();
  private readonly vFingerL = new THREE.Vector3();
  private readonly vFingerR = new THREE.Vector3();
  private readonly vHeadPos = new THREE.Vector3();
  private readonly vUp = new THREE.Vector3(0, 1, 0);
  private readonly qDelta = new THREE.Quaternion();
  private readonly qBlend = new THREE.Quaternion();
  private readonly qWorld = new THREE.Quaternion();
  private readonly qParent = new THREE.Quaternion();
  private readonly vDecompPos = new THREE.Vector3();
  private readonly vDecompScale = new THREE.Vector3();
  private readonly vInward = new THREE.Vector3();
  private readonly handSocketBaseQuat = new THREE.Quaternion();
  private readonly handSocketBasePos = new THREE.Vector3();
  private readonly qRecoil = new THREE.Quaternion();
  private readonly eRecoil = new THREE.Euler(0, 0, 0, 'XYZ');
  private readonly vWeaponFwd = new THREE.Vector3();
  private readonly vWeaponRight = new THREE.Vector3();
  private readonly vWeaponUp = new THREE.Vector3();
  private readonly mWeaponBasis = new THREE.Matrix4();
  /** Clamped grip point (a Vector3 is structurally a GripPoint). */
  private readonly vClamped = new THREE.Vector3();
  private readonly vPreferred = new THREE.Vector3();
  private readonly vPoleOut = new THREE.Vector3();

  constructor(scene: THREE.Object3D, animations: readonly THREE.AnimationClip[], height: number) {
    this.bodyHeight = Number.isFinite(height) && height > 0.1 ? height : PLAYER_BODY_HEIGHT;
    this.sceneRoot = scene;
    this.object.add(scene);

    // 1. Measure the model instead of trusting it: scale it to the project's body height and drop
    //    its feet onto the player's own position (glTF units are metres by spec, rarely by practice).
    const bounds = new THREE.Box3().setFromObject(scene);
    const rawHeight = bounds.max.y - bounds.min.y;
    const scale = Number.isFinite(rawHeight) && rawHeight > 0.1 ? height / rawHeight : 1;
    scene.scale.multiplyScalar(scale);
    scene.position.y -= bounds.min.y * scale;
    this.baseSceneOffsetY = scene.position.y;

    // 2. The skinned meshes: never culled (bind-pose bounds do not follow the animation) and part of
    //    the scene's shadows, like every other body in the level.
    const skinned: THREE.SkinnedMesh[] = [];
    const tunedMats = new Set<THREE.Material>();
    let triangles = 0;
    scene.traverse((node) => {
      const mesh = node as THREE.SkinnedMesh;
      if (mesh.isSkinnedMesh !== true) return;
      skinned.push(mesh);
      mesh.frustumCulled = false;
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      const geometry = mesh.geometry;
      const index = geometry.getIndex();
      triangles +=
        index === null ? geometry.getAttribute('position').count / 3 : index.count / 3;
      // Tune PBR armor response once at load so gunmetal/cloth separate crisply under RoomEnvironment.
      const matList = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      for (const m of matList) {
        if (!(m instanceof THREE.MeshStandardMaterial) || tunedMats.has(m)) continue;
        tunedMats.add(m);
        m.envMapIntensity = 0.95;
        // `rebuild-operator.py` already bakes 1.25× normal gain into `operator.glb`; keep scale 1.0
        // so normals are not double-amplified to 1.56×.
        m.normalScale.set(1.0, 1.0);
        // Only tune `aoMapIntensity` when glTF explicitly binds `occlusionTexture` (never alias
        // `roughnessMap` as `aoMap` or mutate its UV channel).
        if (m.aoMap !== null) {
          m.aoMapIntensity = Math.max(m.aoMapIntensity, 0.85);
        }
        m.needsUpdate = true;
      }
    });
    this.skinned = skinned;
    this.triangles = Math.round(triangles);
    const bones = skinned[0]?.skeleton.bones ?? [];
    this.boneCount = bones.length;

    // 3. Which way does it face? Mixamo and Mesh2Motion rigs disagree, so read the bind pose's
    //    toe-vs-ankle direction rather than assuming: toes point the way the model walks.
    this.object.updateMatrixWorld(true);
    let forward = 0;
    for (const [toe, foot] of [
      [findBone(bones, ['lefttoebase', 'lefttoe', 'ball_l']), findBone(bones, ['leftfoot', 'foot_l'])],
      [findBone(bones, ['righttoebase', 'righttoe', 'ball_r']), findBone(bones, ['rightfoot', 'foot_r'])]
    ] as const) {
      if (toe === null || foot === null) continue;
      toe.getWorldPosition(this.vTarget);
      foot.getWorldPosition(this.vFore);
      forward += this.vTarget.z - this.vFore.z;
    }
    // The game's yaw 0 faces -Z; a model whose toes point +Z needs half a turn.
    this.yawOffset = forward > 0 ? Math.PI : 0;

    // 4. The clips: match specialised clips (crouch/crawl/carry/strafe/jump/turn/weapon) before
    //    plain idle/walk/run so `Crouch_Idle` never shadows `Idle_Subtle` and `Rifle_Walk` never
    //    shadows `Walk`.
    const findClip = (predicate: (name: string) => boolean): THREE.AnimationClip | null =>
      animations.find((clip) => predicate(normalizedName(clip.name ?? ''))) ?? null;
    const isWeaponClip = (n: string) => n.includes('rifle') || n.includes('pistol');
    const crouchIdleClip = findClip((n) => n.includes('crouch') && n.includes('idle'));
    const crouchWalkClip = findClip((n) => n.includes('crouch') && n.includes('walk'));
    const crawlClip = findClip((n) => n.includes('crawl') || (n.includes('prone') && !isWeaponClip(n)));
    const pistolProneClip = findClip((n) => n.includes('pistol') && n.includes('prone'));
    const walkCarryClip = findClip((n) => n.includes('walk') && n.includes('carry'));
    const walkBackClip = findClip((n) => n.includes('walk') && n.includes('backward'));
    const strafeLeftClip = findClip((n) => n.includes('strafe') && n.includes('left'));
    const strafeRightClip = findClip((n) => n.includes('strafe') && n.includes('right'));
    const jogClip = findClip((n) => n === 'jog');
    const jumpStartClip = findClip((n) => n.includes('jump') && n.includes('start'));
    const jumpAirClip = findClip((n) => n.includes('jump') && n.includes('air'));
    const jumpLandClip = findClip((n) => n.includes('jump') && n.includes('land'));
    const turnLeftClip = findClip((n) => n.includes('turn') && n.includes('left'));
    const turnRightClip = findClip((n) => n.includes('turn') && n.includes('right'));
    const idleAClip = findClip((n) => n === 'idlea');
    const idleClip = findClip(
      (n) => n.includes('idle') && !n.includes('crouch') && !n.includes('prone') && !isWeaponClip(n) && n !== 'idlea'
    ) ?? idleAClip;
    const walkClip = findClip(
      (n) => n.includes('walk') && !n.includes('crouch') && !n.includes('carry') && !n.includes('backward') && !isWeaponClip(n)
    );
    const runClip = findClip((n) => (n.includes('sprint') || n.includes('run')) && !isWeaponClip(n));

    // Upper-body weapon & interact clips (filtered to spine_01+ tracks only).
    const rifleIdleClip = findClip((n) => n === 'rifleidle');
    const rifleWalkClip = findClip((n) => n === 'riflewalk');
    const rifleRunClip = findClip((n) => n === 'riflerun');
    const rifleFireClip = findClip((n) => n === 'riflefire');
    const rifleReloadClip = findClip((n) => n === 'riflereload');
    const pistolIdleClip = findClip((n) => n === 'pistolidle');
    const pistolAimClip = findClip((n) => n === 'pistolidleaim');
    const pistolShootClip = findClip((n) => n === 'pistolshoot');
    const pistolReloadClip = findClip((n) => n === 'pistolreload');
    const pickUpClip = findClip((n) => n === 'pickup');

    this.walkDuration = walkClip?.duration ?? 1;
    this.walkBackDuration = walkBackClip?.duration ?? 1;
    this.strafeLeftDuration = strafeLeftClip?.duration ?? 1;
    this.strafeRightDuration = strafeRightClip?.duration ?? 1;
    this.jogDuration = jogClip?.duration ?? 1;
    this.runDuration = runClip?.duration ?? 1;
    this.crouchWalkDuration = crouchWalkClip?.duration ?? 1;
    this.crawlDuration = crawlClip?.duration ?? 1;
    this.walkCarryDuration = walkCarryClip?.duration ?? 1;
    this.jumpStartDuration = jumpStartClip?.duration ?? 0.6;
    this.jumpLandDuration = jumpLandClip?.duration ?? 0.6;
    this.rifleWalkDuration = rifleWalkClip?.duration ?? 1.29;
    this.rifleRunDuration = rifleRunClip?.duration ?? 0.79;
    this.rifleReloadDuration = rifleReloadClip?.duration ?? 2.0;
    this.pistolReloadDuration = pistolReloadClip?.duration ?? 2.0;
    this.pickUpDuration = pickUpClip?.duration ?? 1.2;

    this.mixer = animations.length > 0 ? new THREE.AnimationMixer(scene) : null;
    if (this.mixer === null) {
      this.idleAction = null;
      this.idleAAction = null;
      this.walkAction = null;
      this.walkBackAction = null;
      this.strafeLeftAction = null;
      this.strafeRightAction = null;
      this.jogAction = null;
      this.runAction = null;
      this.crouchIdleAction = null;
      this.crouchWalkAction = null;
      this.crawlAction = null;
      this.pistolProneAction = null;
      this.walkCarryAction = null;
      this.jumpStartAction = null;
      this.jumpAirAction = null;
      this.jumpLandAction = null;
      this.turnLeftAction = null;
      this.turnRightAction = null;
    } else {
      // Stride clips are driven from the distance-based horizontal gait phase so feet never slide;
      // breathing/crouch-idle/jump-air keep their own time scale.
      this.idleAction = this.mount(this.mixer, idleClip, 1);
      this.idleAAction = idleAClip !== null && idleAClip !== idleClip ? this.mount(this.mixer, idleAClip, 1) : null;
      this.walkAction = this.mount(this.mixer, walkClip, 0);
      this.walkBackAction = this.mount(this.mixer, walkBackClip, 0);
      this.strafeLeftAction = this.mount(this.mixer, strafeLeftClip, 0);
      this.strafeRightAction = this.mount(this.mixer, strafeRightClip, 0);
      this.jogAction = this.mount(this.mixer, jogClip, 0);
      this.runAction = this.mount(this.mixer, runClip, 0);
      this.crouchIdleAction = this.mount(this.mixer, crouchIdleClip, 1);
      this.crouchWalkAction = this.mount(this.mixer, crouchWalkClip, 0);
      this.crawlAction = this.mount(this.mixer, crawlClip, 0);
      this.pistolProneAction = this.mount(this.mixer, pistolProneClip, 1);
      this.walkCarryAction = this.mount(this.mixer, walkCarryClip, 0);
      this.jumpStartAction = this.mount(this.mixer, jumpStartClip, 0);
      this.jumpAirAction = this.mount(this.mixer, jumpAirClip, 1);
      this.jumpLandAction = this.mount(this.mixer, jumpLandClip, 0);
      this.turnLeftAction = this.mount(this.mixer, turnLeftClip, 1);
      this.turnRightAction = this.mount(this.mixer, turnRightClip, 1);
      if (this.turnLeftAction !== null) {
        this.turnLeftAction.setLoop(THREE.LoopOnce, 1);
        this.turnLeftAction.clampWhenFinished = true;
      }
      if (this.turnRightAction !== null) {
        this.turnRightAction.setLoop(THREE.LoopOnce, 1);
        this.turnRightAction.clampWhenFinished = true;
      }
    }

    const rawUpper = [
      rifleIdleClip, rifleWalkClip, rifleRunClip, rifleFireClip, rifleReloadClip,
      pistolIdleClip, pistolAimClip, pistolShootClip, pistolReloadClip, pickUpClip
    ];
    const hasAnyUpper = rawUpper.some((c) => c !== null);
    this.upperMixer = hasAnyUpper ? new THREE.AnimationMixer(scene) : null;
    const upperActionTrackBones = new Map<THREE.AnimationAction, ReadonlySet<string>>();
    const mountUpper = (clip: THREE.AnimationClip | null, timeScale = 1): THREE.AnimationAction | null => {
      if (clip === null || this.upperMixer === null) return null;
      const masked = makeUpperBodyClip(clip);
      if (masked === null) return null;
      const action = this.mount(this.upperMixer, masked, timeScale);
      if (action !== null) {
        const names = new Set<string>();
        for (const track of masked.tracks) {
          if (!track.name.endsWith('.quaternion')) continue;
          const dot = track.name.indexOf('.');
          names.add(normalizedName(dot >= 0 ? track.name.slice(0, dot) : track.name));
        }
        upperActionTrackBones.set(action, names);
      }
      return action;
    };
    this.upperActionTrackBones = upperActionTrackBones;
    this.rifleIdleUpper = mountUpper(rifleIdleClip, 1);
    this.rifleWalkUpper = mountUpper(rifleWalkClip, 0);
    this.rifleRunUpper = mountUpper(rifleRunClip, 0);
    this.rifleFireUpper = mountUpper(rifleFireClip, 1);
    this.rifleReloadUpper = mountUpper(rifleReloadClip, 0);
    this.pistolIdleUpper = mountUpper(pistolIdleClip, 1);
    this.pistolAimUpper = mountUpper(pistolAimClip, 1);
    this.pistolShootUpper = mountUpper(pistolShootClip, 1);
    this.pistolReloadUpper = mountUpper(pistolReloadClip, 0);
    this.pickUpUpper = mountUpper(pickUpClip, 0);
    if (this.pickUpUpper !== null) {
      this.pickUpUpper.setLoop(THREE.LoopOnce, 1);
      this.pickUpUpper.clampWhenFinished = true;
    }

    this.hasCrouchClips = this.crouchIdleAction !== null || this.crouchWalkAction !== null;
    this.hasProneClip = this.crawlAction !== null;
    this.hasDirectionalClips =
      this.walkBackAction !== null || this.strafeLeftAction !== null || this.strafeRightAction !== null;
    this.hasUpperClips =
      this.rifleIdleUpper !== null ||
      this.rifleWalkUpper !== null ||
      this.rifleRunUpper !== null ||
      this.rifleFireUpper !== null ||
      this.rifleReloadUpper !== null ||
      this.pistolIdleUpper !== null ||
      this.pistolAimUpper !== null ||
      this.pistolShootUpper !== null ||
      this.pistolReloadUpper !== null ||
      this.pickUpUpper !== null;

    // 5. The carry IK chain (supports both Mixamo and Mesh2Motion UE-style bone names).
    const left = this.arm(
      bones,
      'left',
      ['leftarm', 'leftupperarm', 'upperarm_l'],
      ['leftforearm', 'leftlowerarm', 'lowerarm_l'],
      ['lefthand', 'hand_l'],
      ['lefthandmiddle1', 'lefthandindex1', 'middle_01_l', 'index_01_l'],
      ['lefthandindex1', 'index_01_l'],
      ['lefthandpinky1', 'pinky_01_l']
    );
    const right = this.arm(
      bones,
      'right',
      ['rightarm', 'rightupperarm', 'upperarm_r'],
      ['rightforearm', 'rightlowerarm', 'lowerarm_r'],
      ['righthand', 'hand_r'],
      ['righthandmiddle1', 'righthandindex1', 'middle_01_r', 'index_01_r'],
      ['righthandindex1', 'index_01_r'],
      ['righthandpinky1', 'pinky_01_r']
    );
    this.arms = left === null || right === null ? null : { left, right };
    const fingerBuild = this.buildFingerRig(bones, this.arms);
    this.fingerRig = fingerBuild.rig;
    this.fingerBoneCount = fingerBuild.count;

    // 6. The spine chain the aim twist writes to: the upper two spine bones, so the torso bends
    //    through the twist instead of hinging at one joint. A rig with none simply does not twist.
    const twistBones: Array<{ bone: THREE.Object3D; share: number }> = [];
    for (const [index, aliases] of ([
      ['spine1', 'spine_02'],
      ['spine2', 'spine_03']
    ] as const).entries()) {
      const bone = findBone(bones, aliases);
      if (bone !== null) twistBones.push({ bone, share: TWIST_SHARES[index] ?? 0.5 });
    }
    this.twistBones = twistBones;
    this.rigBones = {
      hips: findBone(bones, ['hips', 'pelvis']),
      spine: findBone(bones, ['spine', 'spine_01']),
      spine1: findBone(bones, ['spine1', 'spine_02']),
      spine2: findBone(bones, ['spine2', 'spine_03']),
      neck: findBone(bones, ['neck', 'neck_01']),
      head: findBone(bones, ['head']),
      leftUpLeg: findBone(bones, ['leftupleg', 'leftthigh', 'thigh_l']),
      leftLeg: findBone(bones, ['leftleg', 'leftcalf', 'leftshin', 'calf_l']),
      leftFoot: findBone(bones, ['leftfoot', 'foot_l']),
      rightUpLeg: findBone(bones, ['rightupleg', 'rightthigh', 'thigh_r']),
      rightLeg: findBone(bones, ['rightleg', 'rightcalf', 'rightshin', 'calf_r']),
      rightFoot: findBone(bones, ['rightfoot', 'foot_r']),
      leftArm: findBone(bones, ['leftarm', 'leftupperarm', 'upperarm_l']),
      leftForeArm: findBone(bones, ['leftforearm', 'leftlowerarm', 'lowerarm_l']),
      leftHand: findBone(bones, ['lefthand', 'hand_l']),
      rightArm: findBone(bones, ['rightarm', 'rightupperarm', 'upperarm_r']),
      rightForeArm: findBone(bones, ['rightforearm', 'rightlowerarm', 'lowerarm_r']),
      rightHand: findBone(bones, ['righthand', 'hand_r'])
    };
    const restMap = new Map<THREE.Bone, THREE.Quaternion>();
    for (const bone of Object.values(this.rigBones)) {
      if (bone !== null && !restMap.has(bone)) restMap.set(bone, bone.quaternion.clone());
    }
    this.upperBones = bones
      .filter((b) => isUpperBodyTrack(b.name ?? ''))
      .map((bone) => {
        const bn = normalizedName(bone.name ?? '');
        const isFinger =
          bn.includes('thumb') ||
          bn.includes('index') ||
          bn.includes('middle') ||
          bn.includes('ring') ||
          bn.includes('pinky');
        const isArm =
          !isFinger &&
          (bn.includes('clavicle') ||
            bn.includes('shoulder') ||
            bn.includes('upperarm') ||
            bn.includes('lowerarm') ||
            bn.includes('arm') ||
            bn.includes('forearm') ||
            bn.includes('hand'));
        return {
          bone,
          normName: bn,
          lowerQuat: bone.quaternion.clone(),
          upperQuat: bone.quaternion.clone(),
          hasUpperQuat: false,
          isArm,
          isFinger
        };
      });
    // Include clavicles & finger bones in overlay restore so upper-body clips never leave them
    // stuck when entering prone, holstering, or switching clips on stationary idle bones.
    for (const entry of this.upperBones) {
      if (!restMap.has(entry.bone)) restMap.set(entry.bone, entry.bone.quaternion.clone());
    }
    this.overlayRestQuats = Array.from(restMap, ([bone, quat]) => ({ bone, quat }));

    // 7. Static bone attachment sockets (backpack, slung weapons, hip holster, active hand).
    //    Created once at load so attached gear follows animation with zero per-frame JS math.
    const sockets = new Map<CharacterSocketName, THREE.Group>();
    const invScale = scale > 1e-4 ? 1 / scale : 1;
    const facingFlip = this.yawOffset === 0 ? -1 : 1;
    this.modelInvScale = invScale;
    this.facingFlip = facingFlip;
    for (const [socketName, spec] of Object.entries(CHARACTER_SOCKET_SPECS) as Array<
      [CharacterSocketName, SocketSpec]
    >) {
      const parentBone = findBone(bones, spec.bones);
      if (parentBone === null) continue;
      const socket = new THREE.Group();
      socket.name = `socket_${socketName}`;
      socket.position.set(
        spec.offset[0] * invScale * facingFlip,
        spec.offset[1] * invScale,
        spec.offset[2] * invScale * facingFlip
      );
      socket.rotation.set(spec.rotation[0], spec.rotation[1], spec.rotation[2]);
      socket.scale.setScalar(invScale);
      parentBone.add(socket);
      sockets.set(socketName, socket);
      if (socketName === 'hand') {
        this.handSocketBaseQuat.copy(socket.quaternion);
        this.handSocketBasePos.copy(socket.position);
      } else if (socketName === 'sidearm') {
        this.sidearmSocketBaseQuat.copy(socket.quaternion);
        this.sidearmSocketBasePos.copy(socket.position);
      }
    }
    this.sockets = sockets;

    this.object.visible = false;

    // One line of instrumented truth, so a run records what was *measured* about this model rather
    // than what was assumed: the scale it was fitted with, which way its bind pose faces, and which
    // clips are driving it.
    console.info(
      `[character] imported body: ${rawHeight.toFixed(2)} m scaled to ${height.toFixed(2)} m, ` +
        `facing ${this.yawOffset === 0 ? '-Z' : '+Z'} (yaw offset ${((this.yawOffset * 180) / Math.PI).toFixed(0)}°), ` +
        `${this.boneCount} bones, ${this.triangles} triangles, clips [${this.clipNames.join(', ')}]` +
        (this.arms === null ? ', no arm chain (carry IK off)' : '')
    );
  }

  /** True when there is something to draw; the loader discards a body that fails this. */
  get usable(): boolean {
    return (
      this.skinned.length > 0 &&
      this.boneCount > 0 &&
      (this.idleAction !== null || this.walkAction !== null || this.runAction !== null)
    );
  }

  /** True while the body is drawn (and not hidden because the camera arm is inside it). */
  get visible(): boolean {
    return this.object.visible;
  }

  /** Which clips the loaded asset carries, for the debug overlay and the harness. */
  get clipNames(): readonly string[] {
    const names: string[] = [];
    if (this.idleAction !== null) names.push('idle');
    if (this.walkAction !== null) names.push('walk');
    if (this.runAction !== null) names.push('run');
    if (this.crouchIdleAction !== null) names.push('crouch-idle');
    if (this.crouchWalkAction !== null) names.push('crouch-walk');
    if (this.crawlAction !== null) names.push('crawl');
    if (this.walkCarryAction !== null) names.push('walk-carry');
    if (this.idleAAction !== null) names.push('idle-a');
    if (this.walkBackAction !== null) names.push('walk-back');
    if (this.strafeLeftAction !== null) names.push('strafe-left');
    if (this.strafeRightAction !== null) names.push('strafe-right');
    if (this.jogAction !== null) names.push('jog');
    if (this.pistolProneAction !== null) names.push('pistol-prone');
    if (this.jumpStartAction !== null) names.push('jump-start');
    if (this.jumpAirAction !== null) names.push('jump-air');
    if (this.jumpLandAction !== null) names.push('jump-land');
    if (this.turnLeftAction !== null) names.push('turn-left');
    if (this.turnRightAction !== null) names.push('turn-right');
    if (this.rifleIdleUpper !== null) names.push('rifle-idle');
    if (this.rifleWalkUpper !== null) names.push('rifle-walk');
    if (this.rifleRunUpper !== null) names.push('rifle-run');
    if (this.rifleFireUpper !== null) names.push('rifle-fire');
    if (this.rifleReloadUpper !== null) names.push('rifle-reload');
    if (this.pistolIdleUpper !== null) names.push('pistol-idle');
    if (this.pistolAimUpper !== null) names.push('pistol-idle-aim');
    if (this.pistolShootUpper !== null) names.push('pistol-shoot');
    if (this.pistolReloadUpper !== null) names.push('pistol-reload');
    if (this.pickUpUpper !== null) names.push('pick-up');
    return names;
  }

  update(state: CharacterUpdate): void {
    const position = state.position;
    const px = Number.isFinite(position.x) ? position.x : 0;
    const py = Number.isFinite(position.y) ? position.y : 0;
    const pz = Number.isFinite(position.z) ? position.z : 0;
    let movedHoriz = 0;
    let teleported = false;
    if (!this.first) {
      // Horizontal stride only: falling or crouch-height shifts must never spin legs!
      const horizDist = Math.hypot(px - this.previousPosition.x, pz - this.previousPosition.z);
      if (Number.isFinite(horizDist) && horizDist < MAX_STRIDE_DELTA) movedHoriz = horizDist;
      else teleported = true;
    }
    this.previousPosition.set(px, py, pz);
    this.first = false;
    if (teleported) this.resetRotationState();

    const rawDt =
      state.frameDelta !== undefined && Number.isFinite(state.frameDelta) && state.frameDelta > 0
        ? state.frameDelta
        : state.dt;
    const dt = Number.isFinite(rawDt) ? Math.min(Math.max(rawDt, 0), 0.25) : 0;
    // Prefer true horizontalSpeed (excludes -1 m/s grounded stick & vertical fall velocity!).
    const speed =
      state.horizontalSpeed !== undefined && Number.isFinite(state.horizontalSpeed)
        ? Math.max(state.horizontalSpeed, 0)
        : Number.isFinite(state.speed)
          ? Math.max(state.speed, 0)
          : 0;
    const runSpeed = Number.isFinite(state.runSpeed) && state.runSpeed > 0 ? state.runSpeed : 4.2;
    const walkSpeed =
      Number.isFinite(state.walkSpeed) && state.walkSpeed > 0 ? state.walkSpeed : 1.8;
    const speedFactor = Math.min(Math.max(speed, 0), runSpeed) / runSpeed;
    const moveLocalX = state.moveLocalX !== undefined && Number.isFinite(state.moveLocalX) ? state.moveLocalX : 0;
    const moveLocalZ = state.moveLocalZ !== undefined && Number.isFinite(state.moveLocalZ) ? state.moveLocalZ : (speed > 0.05 ? 1 : 0);
    const directionSign = moveLocalZ < -0.25 && this.walkBackAction === null ? -1 : 1;

    // Real skeletal articulation — root stays strictly upright at unit scale (never squashed/tipped).
    const facingYaw = Number.isFinite(state.facingYaw) ? state.facingYaw : 0;
    const rate = dt > 0 ? 1 - Math.exp(-11 * dt) : 1;
    const stance: Stance = state.stance ?? (state.prone ? 'prone' : state.crouched ? 'crouch' : 'stand');
    this.activeStance = stance;
    this.crouchBlend += ((stance === 'crouch' ? 1 : 0) - this.crouchBlend) * rate;
    this.proneBlend += ((stance === 'prone' ? 1 : 0) - this.proneBlend) * rate;
    const leanGoal = state.lean !== undefined && Number.isFinite(state.lean) ? Math.max(-1, Math.min(1, state.lean)) : 0;
    this.leanBlend += (leanGoal - this.leanBlend) * rate;
    this.sprintBlend += ((state.sprinting ? 1 : 0) - this.sprintBlend) * rate;
    const dipGoal = state.landDip !== undefined && Number.isFinite(state.landDip) ? Math.max(0, Math.min(1, state.landDip)) : 0;
    this.landDipBlend += (dipGoal - this.landDipBlend) * (dt > 0 ? 1 - Math.exp(-18 * dt) : 1);
    const bankXGoal = state.accelBankX !== undefined && Number.isFinite(state.accelBankX) ? Math.max(-1, Math.min(1, state.accelBankX)) : 0;
    const bankZGoal = state.accelBankZ !== undefined && Number.isFinite(state.accelBankZ) ? Math.max(-1, Math.min(1, state.accelBankZ)) : 0;
    this.bankX += (bankXGoal - this.bankX) * (dt > 0 ? 1 - Math.exp(-9 * dt) : 1);
    this.bankZ += (bankZGoal - this.bankZ) * (dt > 0 ? 1 - Math.exp(-9 * dt) : 1);

    // Track takeoff edge for crisp jump-start playback.
    if (this.wasGrounded && !state.grounded) this.jumpStartTimer = 0;
    if (!state.grounded) this.jumpStartTimer += dt;
    this.wasGrounded = state.grounded;

    // Reset cached matrix flag: `this.object.updateMatrixWorld(true)` runs AT MOST ONCE per frame.
    this.matricesUpdatedThisFrame = false;

    const holding = state.carrying && state.holdTarget !== null;
    const hidden =
      state.scoped === true ||
      (Number.isFinite(state.cameraDistance) && state.cameraDistance < HIDE_BELOW_CAMERA_DISTANCE);
    this.object.visible = !hidden;
    if (hidden) {
      // Keep position, horizontal gait, edge trackers, and facts snapshot in sync while skipping
      // expensive AnimationMixer, stance, twist, look-at, world-matrix, and IK solves.
      this.object.position.set(px, py, pz);
      this.object.rotation.set(0, facingYaw + this.yawOffset, 0);
      this.object.scale.set(1, 1, 1);
      this.gait.advanceHorizontal(state.grounded ? movedHoriz : 0, dt, speedFactor, directionSign);
      this.resetRotationState();
      this.wasGrounded = state.grounded;
      this.wasFiring = !holding && state.firing === true;
      this.wasUpperFiring = false;
      this.lastHolding = holding;
      if (state.holdTarget !== null) {
        this.lastHold.set(state.holdTarget.x, state.holdTarget.y, state.holdTarget.z);
        this.hasLastHold = true;
      } else {
        this.hasLastHold = false;
      }
      return;
    }

    // Keep feet planted & belly grounded: authored crouch/crawl clips bake pelvis height on the floor.
    const heightScale = this.bodyHeight / 1.8;
    const crouchWeight = this.hasCrouchClips ? 0 : Math.min(1, this.crouchBlend) * (1 - this.proneBlend);
    const landWeight = Math.min(1, this.landDipBlend) * (1 - this.proneBlend) * (1 - this.crouchBlend * 0.6);
    const kneeBendDrop = (crouchWeight * 0.255 + landWeight * 0.12) * heightScale;
    const proneDrop = this.hasProneClip ? 0 : this.proneBlend * 0.84 * heightScale;
    this.object.position.set(px, py - Math.max(kneeBendDrop, proneDrop), pz);
    this.object.rotation.set(0, facingYaw + this.yawOffset, 0);
    this.object.scale.set(1, 1, 1);

    // Internal scene vertical trim: flush chest plate on `Crawl` + subtle foot-grounding pelvis drop.
    let targetFootDrop = 0;
    if (state.grounded && stance === 'stand' && state.footGroundY !== null) {
      const fl = state.footGroundY.left;
      const fr = state.footGroundY.right;
      const minFoot =
        fl !== null && fr !== null ? Math.min(fl, fr) : fl !== null ? fl : fr !== null ? fr : py;
      if (Number.isFinite(minFoot)) {
        targetFootDrop = Math.min(Math.max(py - minFoot, 0), MAX_FOOT_PLANT_DROP);
      }
    }
    this.footPlantDrop += (targetFootDrop - this.footPlantDrop) * (dt > 0 ? 1 - Math.exp(-FOOT_FOLLOW_RATE * dt) : 1);
    const proneLiftHeight =
      PRONE_CRAWL_LIFT_Y + (PRONE_IDLE_LIFT_Y - PRONE_CRAWL_LIFT_Y) * this.proneIdleBlend;
    const proneLift = this.hasProneClip
      ? Math.min(1, Math.max(this.proneBlend, 0)) * proneLiftHeight * heightScale
      : 0;
    this.sceneRoot.position.y = this.baseSceneOffsetY + proneLift - this.footPlantDrop;

    // The *game's* lateral and forward axes (independent of the model's authored facing).
    this.bodyRightX = Math.cos(facingYaw);
    this.bodyRightZ = -Math.sin(facingYaw);
    this.vRightAxis.set(this.bodyRightX, 0, this.bodyRightZ);
    this.vForwardAxis.set(-Math.sin(facingYaw), 0, -Math.cos(facingYaw));

    // Distance-driven horizontal gait keeps feet planted across stand, crouch-walk, carry-walk, and crawl.
    const groundMove = state.grounded ? movedHoriz : 0;
    this.gait.advanceHorizontal(groundMove, dt, speedFactor, directionSign);
    const fraction = clipFraction(this.gait.phase);
    sampleClipWeights(speed, walkSpeed, runSpeed, this.weights);

    // 2D directional + state-machine blend evaluator (zero allocations).
    const bi = this.blendInput;
    bi.horizontalSpeed = speed;
    bi.walkSpeed = walkSpeed;
    bi.runSpeed = runSpeed;
    bi.moveLocalX = moveLocalX;
    bi.moveLocalZ = moveLocalZ;
    bi.stance = stance;
    bi.grounded = state.grounded;
    bi.verticalVelocity = state.verticalVelocity ?? 0;
    bi.airTime = state.airTime ?? (state.grounded ? 0 : this.jumpStartTimer);
    bi.vaulting = state.vaulting === true;
    bi.landDip = this.landDipBlend;
    bi.turnRate = state.turnRate ?? 0;
    bi.carrying = state.carrying;
    bi.adsBlend = state.adsBlend ?? 0;
    bi.reloading = state.reloading === true;
    bi.firing = state.firing === true;
    bi.freeLook = Math.abs(state.freeLookYaw ?? 0) > 0.01 || Math.abs(state.freeLookPitch ?? 0) > 0.01;
    bi.lean = this.leanBlend;
    const blend = sampleLocomotionBlend(bi, this.blendState);
    const lowerAlpha = !this.lowerWeightsPrimed || dt <= 0 ? 1 : 1 - Math.exp(-LOWER_BLEND_RATE * dt);
    this.lowerWeightsPrimed = true;
    const lw = smoothDirectionalWeights(this.smoothedLower, blend.lower, lowerAlpha);

    const proneMask = this.hasProneClip ? Math.min(1, Math.max(this.proneBlend, 0)) : 0;
    const crouchMask = this.hasCrouchClips
      ? Math.min(1, Math.max(this.crouchBlend, 0)) * (1 - proneMask)
      : 0;
    const standMask = Math.max(0, 1 - crouchMask - proneMask);

    this.carryClipBlend += ((state.carrying ? 1 : 0) - this.carryClipBlend) * rate;
    const carryGait = this.walkCarryAction !== null ? this.carryClipBlend : 0;

    // Distribute lower-body clip weights cleanly (missing optional clips fold into walk/idle!).
    let idleWeight = lw.idle * standMask;
    let fwdWalkWeight = lw.fwd * standMask;
    let runWeight = lw.sprint * standMask;

    // Airborne clips (fall back cleanly to run/idle if missing).
    const airW = (lw.jumpStart + lw.fall) * standMask;
    if (this.jumpStartAction !== null) {
      this.jumpStartAction.setEffectiveWeight(lw.jumpStart * standMask);
      this.jumpStartAction.time = Math.min(this.jumpStartTimer, this.jumpStartDuration * 0.99);
    } else if (this.jumpAirAction === null) {
      idleWeight += lw.jumpStart * standMask;
    }
    if (this.jumpAirAction !== null) {
      const airShare = this.jumpStartAction !== null ? lw.fall * standMask : airW;
      this.jumpAirAction.setEffectiveWeight(airShare);
    } else if (this.jumpStartAction !== null) {
      idleWeight += lw.fall * standMask;
    }

    // Landing dip clip
    if (this.jumpLandAction !== null) {
      this.jumpLandAction.setEffectiveWeight(lw.land * standMask);
      this.jumpLandAction.time = Math.min((1 - this.landDipBlend) * 0.45, this.jumpLandDuration * 0.99);
    } else {
      idleWeight += lw.land * standMask;
    }

    // Turn-in-place clips (`LoopOnce`, reset `.time = 0` on enter so seam never flashes!)
    if (this.turnLeftAction !== null) {
      const active = lw.turnL * standMask > 0.05;
      if (active && !this.turnLeftActive) this.turnLeftAction.time = 0;
      this.turnLeftActive = active;
      this.turnLeftAction.setEffectiveWeight(lw.turnL * standMask);
    } else idleWeight += lw.turnL * standMask;
    if (this.turnRightAction !== null) {
      const active = lw.turnR * standMask > 0.05;
      if (active && !this.turnRightActive) this.turnRightAction.time = 0;
      this.turnRightActive = active;
      this.turnRightAction.setEffectiveWeight(lw.turnR * standMask);
    } else idleWeight += lw.turnR * standMask;

    // Directional walk clips (strafe L/R + walk-backwards)
    if (this.hasDirectionalClips) {
      if (this.walkBackAction !== null) {
        this.walkBackAction.setEffectiveWeight(lw.back * standMask);
        this.walkBackAction.time = fraction * this.walkBackDuration;
      } else {
        fwdWalkWeight += lw.back * standMask;
      }
      if (this.strafeLeftAction !== null) {
        this.strafeLeftAction.setEffectiveWeight(lw.left * standMask);
        this.strafeLeftAction.time = fraction * this.strafeLeftDuration;
      } else {
        fwdWalkWeight += lw.left * standMask;
      }
      if (this.strafeRightAction !== null) {
        this.strafeRightAction.setEffectiveWeight(lw.right * standMask);
        this.strafeRightAction.time = fraction * this.strafeRightDuration;
      } else {
        fwdWalkWeight += lw.right * standMask;
      }
    } else {
      fwdWalkWeight += (lw.back + lw.left + lw.right) * standMask;
    }

    // Jog (folds cleanly between walk & sprint when no dedicated jog clip is loaded)
    if (this.jogAction !== null) {
      this.jogAction.setEffectiveWeight(lw.jog * standMask);
      this.jogAction.time = fraction * this.jogDuration;
    } else {
      fwdWalkWeight += lw.jog * 0.45 * standMask;
      runWeight += lw.jog * 0.55 * standMask;
    }

    // Forward walk + carry-walk
    if (this.walkAction !== null) {
      this.walkAction.setEffectiveWeight(fwdWalkWeight * (1 - carryGait));
      this.walkAction.time = fraction * this.walkDuration;
    } else {
      idleWeight += fwdWalkWeight * (1 - carryGait);
    }
    if (this.walkCarryAction !== null) {
      this.walkCarryAction.setEffectiveWeight(fwdWalkWeight * carryGait);
      this.walkCarryAction.time = fraction * this.walkCarryDuration;
    }
    if (this.runAction !== null) {
      this.runAction.setEffectiveWeight(runWeight);
      this.runAction.time = fraction * this.runDuration;
    } else {
      idleWeight += runWeight;
    }
    this.idleAction?.setEffectiveWeight(idleWeight);

    // Crouch stance (4-way directional motion drives crouch-walk phase cleanly)
    if (this.hasCrouchClips) {
      const crouchMove = lw.crouchFwd + lw.crouchBack + lw.crouchLeft + lw.crouchRight;
      const moveFrac =
        stance === 'crouch'
          ? Math.min(Math.max(crouchMove, 0), 1)
          : Math.min(Math.max(speed / Math.max(walkSpeed * 0.55, 0.25), 0), 1);
      if (this.crouchIdleAction !== null && this.crouchWalkAction !== null) {
        this.crouchIdleAction.setEffectiveWeight(crouchMask * (1 - moveFrac));
        this.crouchWalkAction.setEffectiveWeight(crouchMask * moveFrac);
        this.crouchWalkAction.time = fraction * this.crouchWalkDuration;
      } else if (this.crouchIdleAction !== null) {
        this.crouchIdleAction.setEffectiveWeight(crouchMask);
      } else if (this.crouchWalkAction !== null) {
        this.crouchWalkAction.setEffectiveWeight(crouchMask);
        this.crouchWalkAction.time = fraction * this.crouchWalkDuration;
      }
    }

    // Prone stance: stationary prone smoothly settles into `pistol-prone` (both elbows braced
    // forward, head up, clear silhouette) and blends into `crawl` only while actively moving.
    const gripping = !holding && state.weaponGrip !== null;
    const wantProneIdle = this.pistolProneAction !== null && speed < 0.08;
    const proneIdleRate = dt > 0 ? 1 - Math.exp(-10 * dt) : 1;
    this.proneIdleBlend += ((wantProneIdle ? 1 : 0) - this.proneIdleBlend) * proneIdleRate;
    if (this.crawlAction !== null) {
      this.crawlAction.setEffectiveWeight(proneMask * (1 - this.proneIdleBlend));
      this.crawlAction.time = fraction * this.crawlDuration;
    }
    if (this.pistolProneAction !== null) {
      this.pistolProneAction.setEffectiveWeight(proneMask * this.proneIdleBlend);
    }

    // Restore bones dirtied by last frame's overlays to their exact pre-overlay animated
    // quaternions (not standing bind pose, since Three.js PropertyMixer skips writing tracks
    // whose time and weight are unchanged — e.g. stationary prone Crawl).
    this.overlaysSavedThisFrame = false;
    if (this.overlaysDirty) {
      for (const entry of this.overlayRestQuats) {
        entry.bone.quaternion.copy(entry.quat);
      }
      this.overlaysDirty = false;
    }

    this.mixer?.update(dt);

    // Smooth pelvis-Y vertical bob across walk↔jog↔sprint transitions (prevents turn bounce spikes
    // while leaving crouch/prone/airborne pelvis height untouched).
    if (this.rigBones.hips !== null) {
      const rawHipsY = this.rigBones.hips.position.y;
      if (Number.isFinite(rawHipsY) && standMask > 0.2 && state.grounded) {
        if (!this.pelvisBobPrimed || teleported) {
          this.pelvisBobSpring.value = rawHipsY;
          this.pelvisBobSpring.velocity = 0;
          this.pelvisBobPrimed = true;
        }
        const dampedY = dampSpringScalar(
          this.pelvisBobSpring,
          rawHipsY,
          PELVIS_BOB_SPRING_HALF_LIFE,
          dt
        );
        this.rigBones.hips.position.y = rawHipsY + (dampedY - rawHipsY) * standMask;
      } else {
        this.pelvisBobPrimed = false;
      }
    }

    // Optional upper-body weapon/reload/pickup overlay blended cleanly onto spine_01+ ONLY
    // (lower body stays 100% pure 2D locomotion, zero weight dilution!). Keeps ticking while
    // `upperBlend > 0` so entering prone or holstering fades out smoothly instead of popping.
    const meleeP =
      !holding &&
      state.meleeProgress !== undefined &&
      Number.isFinite(state.meleeProgress) &&
      state.meleeProgress > 0 &&
      state.meleeProgress <= 1
        ? state.meleeProgress
        : 0;
    const meleeOn = meleeP > 0;
    const ikGripping = gripping && !meleeOn;
    const handSocket = this.sockets.get('hand');
    const hasHandWeapon = !holding && handSocket !== undefined && handSocket.children.length > 0;
    const actionKind: HandActionKind = state.handAction ?? (holding ? 'carry' : 'none');
    const pickUpRising =
      !gripping &&
      !meleeOn &&
      actionKind !== this.lastHandAction &&
      (actionKind === 'grab' || actionKind === 'attach' || actionKind === 'detach');
    if (pickUpRising && this.pickUpUpper !== null) {
      this.pickUpUpper.time = 0;
      this.pickUpTimer = 0;
      this.pickUpActive = true;
    }
    this.lastHandAction = actionKind;
    if (this.pickUpActive) {
      this.pickUpTimer += dt;
      if (this.pickUpTimer >= this.pickUpDuration || gripping || meleeOn) {
        this.pickUpActive = false;
      }
    }
    if (
      this.upperMixer !== null &&
      this.hasUpperClips &&
      (proneMask < 0.5 || this.upperBlend > 0.001 || this.pickUpActive)
    ) {
      this.stepUpperBodyLayer(
        state,
        fraction,
        speed,
        walkSpeed,
        runSpeed,
        gripping,
        meleeOn,
        hasHandWeapon,
        proneMask,
        dt
      );
    }

    // Real skeletal stance articulation *after* mixer sampling (mixer resets poses each frame, zero drift).
    const armsOccupied = holding || gripping;
    this.applySkeletalStance(state.vaulting === true, speed, armsOccupied);

    // Sprint low-ready carry blend: smooth enter/exit on sprint start/stop, fast smooth exit
    // (`22/s`, no 1-frame snap!) whenever firing, ADS, reloading, meleeing, crouching, or prone.
    const snapReady =
      !ikGripping ||
      state.firing === true ||
      state.reloading === true ||
      (state.adsBlend ?? 0) >= 0.08 ||
      meleeOn ||
      this.proneBlend > 0.25 ||
      this.crouchBlend > 0.5;
    if (!ikGripping && this.lowReadyBlend < 0.001) {
      this.lowReadyBlend = 0;
    } else {
      const wantLowReady = snapReady || state.sprinting !== true ? 0 : 1;
      const lrRate = snapReady
        ? LOW_READY_SNAP_EXIT_RATE
        : wantLowReady > this.lowReadyBlend
          ? LOW_READY_ENTER_RATE
          : LOW_READY_EXIT_RATE;
      const lrAlpha = dt > 0 ? 1 - Math.exp(-lrRate * dt) : 1;
      this.lowReadyBlend += (wantLowReady - this.lowReadyBlend) * lrAlpha;
      if (wantLowReady === 1 && this.lowReadyBlend > 0.999) this.lowReadyBlend = 1;
      else if (wantLowReady === 0 && this.lowReadyBlend < 0.001) this.lowReadyBlend = 0;
    }

    let activeGripRear: Vec3 | null = null;
    let activeGripFront: Vec3 | null = null;
    let activeGripAim: Vec3 | undefined;
    let lowReadyRoll = 0;
    let lowReadyBladeDelta = 0;
    if (ikGripping && state.weaponGrip !== null) {
      const g = state.weaponGrip;
      if (this.lowReadyBlend > 0.001) {
        const dir = g.aimDir;
        if (dir !== undefined) {
          this.lowReadyAimScratch.x = dir.x;
          this.lowReadyAimScratch.y = dir.y;
          this.lowReadyAimScratch.z = dir.z;
        } else {
          this.lowReadyAimScratch.x = g.front.x - g.rear.x;
          this.lowReadyAimScratch.y = g.front.y - g.rear.y;
          this.lowReadyAimScratch.z = g.front.z - g.rear.z;
        }
        resolveSprintLowReadyGrip(
          {
            rear: g.rear,
            front: g.front,
            aimDir: this.lowReadyAimScratch,
            bodyRightX: this.bodyRightX,
            bodyRightZ: this.bodyRightZ,
            blend: this.lowReadyBlend,
            isPistol: g.isPistol ?? this.activeWeaponIsPistol
          },
          this.lowReadyOut
        );
        activeGripRear = this.lowReadyOut.rear;
        activeGripFront = this.lowReadyOut.front;
        activeGripAim = this.lowReadyOut.aimDir;
        lowReadyRoll = this.lowReadyOut.rollRad;
        lowReadyBladeDelta = this.lowReadyOut.bladeDelta;
      } else {
        activeGripRear = g.rear;
        activeGripFront = g.front;
        activeGripAim = g.aimDir;
      }

      // Stance-adaptive grip clearance (aligned with `weapon-mount.ts` palm-to-wrist lever arm):
      // - Crouch: crouch-idle hunches the torso/helmet forward ~12 cm, so push both hands slightly
      //   forward/right to eliminate helmet-receiver clipping (seen in 11b_crouch_side_closeup).
      // - Prone: pistol-prone/crawl shifts shoulders ~38 cm ahead of the player root (waist), so
      //   push the rifle out past the chest/elbows and compensate the lower standing shoulder-pocket
      //   heightOffset (+0.08 m) to prevent ribcage/back/floor clipping (seen in 12b_prone_side_closeup).
      const cB = Math.min(Math.max(this.crouchBlend, 0), 1) * (1 - Math.min(Math.max(this.proneBlend, 0), 1));
      const pB = Math.min(Math.max(this.proneBlend, 0), 1);
      if (cB > 0.01 || pB > 0.01) {
        const isPistol = g.isPistol ?? this.activeWeaponIsPistol;
        const shiftFwd = (isPistol ? 0.06 : 0.1) * cB + (isPistol ? 0.32 : 0.38) * pB;
        const shiftRight = 0.04 * (cB + pB);
        const shiftY = (isPistol ? 0.05 : 0.08) * pB;
        const dx = this.vForwardAxis.x * shiftFwd + this.bodyRightX * shiftRight;
        const dz = this.vForwardAxis.z * shiftFwd + this.bodyRightZ * shiftRight;
        this.stanceRearScratch.x = activeGripRear.x + dx;
        this.stanceRearScratch.y = activeGripRear.y + shiftY;
        this.stanceRearScratch.z = activeGripRear.z + dz;
        this.stanceFrontScratch.x = activeGripFront.x + dx;
        this.stanceFrontScratch.y = activeGripFront.y + shiftY;
        this.stanceFrontScratch.z = activeGripFront.z + dz;
        activeGripRear = this.stanceRearScratch;
        activeGripFront = this.stanceFrontScratch;
      }
    }
    // Square the torso toward the aim *after* the clips and *before* the arms: the mixer owns the
    // pose, so the twist is written on top of it (and overwritten by the next clip sample, which
    // is why nothing accumulates). The shoulders the IK reads then already face the target.
    this.stepAimTwist(state, dt, meleeOn, lowReadyBladeDelta);

    // Carry persistent world-space IK states (elbow poles & wrist directions) synchronously by
    // frame `ΔchestYaw`, eliminating 0.4 s ribcage lag and wrist whip during rapid 90–180° turns.
    const chestYaw = facingYaw + this.aimTwist;
    const dChestYaw =
      this.hasPrevChestYaw && !teleported ? wrapAngle(chestYaw - this.prevChestYaw) : 0;
    this.prevChestYaw = chestYaw;
    this.hasPrevChestYaw = true;
    if (Math.abs(dChestYaw) > 1e-6) {
      this.elbowPoleLeft.rotateYaw(dChestYaw);
      this.elbowPoleRight.rotateYaw(dChestYaw);
      this.qYawDelta.setFromAxisAngle(this.vUp, dChestYaw);
      if (this.wristReadyLeft) this.wristDirLeft.applyQuaternion(this.qYawDelta);
      if (this.wristReadyRight) this.wristDirRight.applyQuaternion(this.qYawDelta);
    }

    // Head/neck look-at & free-look (strictly head/neck ONLY — never drags weapon or torso!).
    this.stepHeadLook(state, dt);

    // Hard forward-hemisphere geometric invariant: clamp any weapon/carry target that falls
    // behind the twisted chest plane into the chest's forward cone so arms & rifle can
    // mathematically never wrap behind the spine under rapid 180° turns or free-look.
    chestRightFromTwist(this.bodyRightX, this.bodyRightZ, this.aimTwist, this.vChestRight);
    const chestFwdX = this.vChestRight.z;
    const chestFwdZ = -this.vChestRight.x;
    if (ikGripping && activeGripRear !== null && activeGripFront !== null) {
      const originX = this.object.position.x;
      const originZ = this.object.position.z;
      const dirSrc = activeGripAim;
      const ax = dirSrc !== undefined ? dirSrc.x : activeGripFront.x - activeGripRear.x;
      const az = dirSrc !== undefined ? dirSrc.z : activeGripFront.z - activeGripRear.z;
      const midX = (activeGripRear.x + activeGripFront.x) * 0.5 - originX;
      const midZ = (activeGripRear.z + activeGripFront.z) * 0.5 - originZ;
      const refX = Math.hypot(midX, midZ) > 0.05 ? midX : ax;
      const refZ = Math.hypot(midX, midZ) > 0.05 ? midZ : az;
      const refLen = Math.hypot(refX, refZ);
      if (refLen > 1e-4) {
        const localFwd = refX * chestFwdX + refZ * chestFwdZ;
        const localRight = refX * this.vChestRight.x + refZ * this.vChestRight.z;
        const relYaw = Math.atan2(-localRight, localFwd);
        if (Math.abs(relYaw) > MAX_GRIP_FORWARD_YAW) {
          const sign = localRight >= 0 ? -1 : 1;
          const dYaw = sign * MAX_GRIP_FORWARD_YAW - relYaw;
          const cos = Math.cos(dYaw);
          const sin = Math.sin(dYaw);
          const rdx = activeGripRear.x - originX;
          const rdz = activeGripRear.z - originZ;
          this.fwdRearScratch.x = originX + rdx * cos + rdz * sin;
          this.fwdRearScratch.y = activeGripRear.y;
          this.fwdRearScratch.z = originZ - rdx * sin + rdz * cos;
          const fdx = activeGripFront.x - originX;
          const fdz = activeGripFront.z - originZ;
          this.fwdFrontScratch.x = originX + fdx * cos + fdz * sin;
          this.fwdFrontScratch.y = activeGripFront.y;
          this.fwdFrontScratch.z = originZ - fdx * sin + fdz * cos;
          activeGripRear = this.fwdRearScratch;
          activeGripFront = this.fwdFrontScratch;
          if (dirSrc !== undefined) {
            this.fwdAimScratch.x = dirSrc.x * cos + dirSrc.z * sin;
            this.fwdAimScratch.y = dirSrc.y;
            this.fwdAimScratch.z = -dirSrc.x * sin + dirSrc.z * cos;
            activeGripAim = this.fwdAimScratch;
          }
        }
      }
      // Guarantee neither individual hand slips behind the chest plane (`dot < 0.08 * horiz`).
      for (const pt of [
        { src: activeGripRear, out: this.fwdRearScratch, isRear: true },
        { src: activeGripFront, out: this.fwdFrontScratch, isRear: false }
      ]) {
        const px = pt.src.x - originX;
        const pz = pt.src.z - originZ;
        const hLen = Math.hypot(px, pz);
        if (hLen < 1e-4) continue;
        const lFwd = px * chestFwdX + pz * chestFwdZ;
        if (lFwd < 0.08 * hLen) {
          const lRight = px * this.vChestRight.x + pz * this.vChestRight.z;
          const rSign = lRight >= 0 ? 1 : -1;
          const newFwd = Math.max(0.08 * hLen, 0.14);
          const newRight = rSign * Math.sqrt(Math.max(0, hLen * hLen - newFwd * newFwd));
          pt.out.x = originX + chestFwdX * newFwd + this.vChestRight.x * newRight;
          pt.out.y = pt.src.y;
          pt.out.z = originZ + chestFwdZ * newFwd + this.vChestRight.z * newRight;
          if (pt.isRear) activeGripRear = pt.out;
          else activeGripFront = pt.out;
        }
      }
    }

    // Drive 30-bone rest-relative procedural finger pose & Jeannerod prehension layer.
    this.stepHandPose(state, actionKind, holding, ikGripping, meleeOn, dt);

    // Carrying: the arms are solved onto the held part *after* the clips, so the authored pose
    // gives way to the grip instead of fighting it. The part is held at two points either side
    // of its centre, not both hands on one atom. Exponential damping keeps 30/60/120 Hz smooth.
    const ikAlpha = dt > 0 ? 1 - Math.exp(-CARRY_BLEND_RATE * dt) : 1;
    this.carryBlend += ((holding ? 1 : 0) - this.carryBlend) * ikAlpha;
    if (holding && this.carryBlend > 0.999) this.carryBlend = 1;
    else if (!holding && this.carryBlend < 0.001) this.carryBlend = 0;
    this.weaponBlend += ((ikGripping ? 1 : 0) - this.weaponBlend) * ikAlpha;
    if (ikGripping && this.weaponBlend > 0.999) this.weaponBlend = 1;
    else if (!ikGripping && this.weaponBlend < 0.001) this.weaponBlend = 0;
    const isReloadingNow = ikGripping && state.reloading === true;
    this.reloadBlend += ((isReloadingNow ? 1 : 0) - this.reloadBlend) * ikAlpha;
    if (isReloadingNow && this.reloadBlend > 0.999) this.reloadBlend = 1;
    else if (!isReloadingNow && this.reloadBlend < 0.001) this.reloadBlend = 0;

    // Visual damped recoil impulse on rising edge of `state.firing` (decays cleanly to exact 0).
    const isFiring = !holding && state.firing === true;
    if (isFiring && !this.wasFiring) {
      this.recoilSign = -this.recoilSign;
      this.recoilPitch = Math.min(this.recoilPitch + RECOIL_KICK_PITCH, 0.09);
      this.recoilYaw = this.recoilYaw * 0.35 + RECOIL_KICK_YAW * this.recoilSign;
      this.recoilBack = Math.min(this.recoilBack + RECOIL_KICK_BACK, 0.032);
    }
    this.wasFiring = isFiring;
    const recoilDecay = dt > 0 ? Math.exp(-RECOIL_DECAY_RATE * dt) : 0;
    this.recoilPitch *= recoilDecay;
    this.recoilYaw *= recoilDecay;
    this.recoilBack *= recoilDecay;
    if (this.recoilPitch < 1e-4) this.recoilPitch = 0;
    if (Math.abs(this.recoilYaw) < 1e-4) this.recoilYaw = 0;
    if (this.recoilBack < 1e-4) this.recoilBack = 0;
    // Reset elbow/wrist/clavicle/socket states when neither IK mode is active so re-engaging
    // after a spin never pops.
    if (this.carryBlend === 0 && this.weaponBlend === 0) {
      this.elbowPoleLeft.reset();
      this.elbowPoleRight.reset();
      this.wristReadyLeft = false;
      this.wristReadyRight = false;
      this.wristRollSpringLeft.value = 0;
      this.wristRollSpringLeft.velocity = 0;
      this.wristRollSpringRight.value = 0;
      this.wristRollSpringRight.velocity = 0;
      this.clavicleProtractSpring.value = 0;
      this.clavicleProtractSpring.velocity = 0;
      this.hasLastWeaponWorldQuat = false;
      this.hasPrevWeaponAimYaw = false;
    }
    if (this.carryBlend > 0 && state.holdTarget !== null && this.arms !== null) {
      this.saveOverlayBase();
      let safeHold: Vec3 = state.holdTarget;
      const hx = safeHold.x - this.object.position.x;
      const hz = safeHold.z - this.object.position.z;
      const hDist = Math.hypot(hx, hz);
      if (hDist > 1e-4) {
        const lFwd = hx * chestFwdX + hz * chestFwdZ;
        const lRight = hx * this.vChestRight.x + hz * this.vChestRight.z;
        const relYaw = Math.atan2(-lRight, lFwd);
        if (Math.abs(relYaw) > MAX_CARRY_FORWARD_YAW) {
          const sign = lRight >= 0 ? -1 : 1;
          const dYaw = sign * MAX_CARRY_FORWARD_YAW - relYaw;
          const cos = Math.cos(dYaw);
          const sin = Math.sin(dYaw);
          this.fwdCarryScratch.x = this.object.position.x + hx * cos + hz * sin;
          this.fwdCarryScratch.y = safeHold.y;
          this.fwdCarryScratch.z = this.object.position.z - hx * sin + hz * cos;
          safeHold = this.fwdCarryScratch;
        }
      }
      if (state.heldHalfExtents !== undefined) {
        splitGripForPart(
          safeHold,
          this.bodyRightX,
          this.bodyRightZ,
          state.heldHalfExtents,
          state.heldYaw ?? facingYaw,
          this.carryLeft,
          this.carryRight,
          CARRY_MIN_HAND_SPREAD,
          CARRY_MAX_HAND_SPREAD
        );
      } else {
        splitGrip(
          safeHold,
          this.bodyRightX,
          this.bodyRightZ,
          CARRY_HAND_SPREAD,
          this.carryLeft,
          this.carryRight
        );
      }
      this.syncMatricesOnce();
      this.aimArm(this.arms.left, this.carryLeft, 'left', this.carryBlend, dt, true);
      this.aimArm(this.arms.right, this.carryRight, 'right', this.carryBlend, dt, true);
    }
    // A drawn weapon aims each hand at its own end of the gun (rear + front) — the same
    // IK, one target per arm. Carrying wins: a held part keeps both hands. During reload,
    // smoothly yield IK so the reload upper-body clip visibly strips/inserts the magazine.
    // A drawn weapon aims the firing (right) hand first, orients `socket_hand` along the
    // true barrel axis, then aims the support (left) hand directly at `activeGripFront`.
    // Do NOT shift `leftTarget` by `socket_hand.worldPos - activeGripRear`: `socket_hand` sits
    // at a 0.063 m offset on rotating `hand_r`, so chaining `hand_l` to it double-shifts the
    // left wrist past the grip (> 0.05 m error) and couples `hand_l` to `hand_r`'s walk sway
    // (0.031 m chatter / 0.0485 m spread in the `arms` harness). Both palms naturally sit ~6 cm
    // ahead of their respective wrists along the forearms, keeping the left palm on the handguard.
    // During reload, left IK smoothly yields to exact 0 so the authored clip drives the mag path.
    const leftIk = this.weaponBlend * Math.max(0, 1 - 1.08 * this.reloadBlend);
    const rightIk = this.weaponBlend * (1 - 0.35 * this.reloadBlend);
    if (this.weaponBlend > 0 && activeGripRear !== null && activeGripFront !== null && this.arms !== null) {
      if (leftIk > 0.001 || rightIk > 0.001) {
        this.saveOverlayBase();
        this.syncMatricesOnce();
        if (rightIk > 0.001) {
          this.aimArm(this.arms.right, activeGripRear, 'right', rightIk, dt, false);
        }
      }
    }
    this.orientWeaponSocket(
      !holding && !meleeOn && activeGripRear !== null && activeGripFront !== null
        ? { rear: activeGripRear, front: activeGripFront, aimDir: activeGripAim }
        : null,
      !holding && !meleeOn ? this.weaponBlend : 0,
      dt,
      lowReadyRoll
    );
    if (
      this.weaponBlend > 0 &&
      leftIk > 0.001 &&
      activeGripRear !== null &&
      activeGripFront !== null &&
      this.arms !== null
    ) {
      this.aimArm(this.arms.left, activeGripFront, 'left', leftIk, dt, false);
    }
    // Keep holstered sidearm seated flush along the right thigh when lying prone.
    const sidearmSocket = this.sockets.get('sidearm');
    if (sidearmSocket !== undefined) {
      if (this.proneBlend > 0.02) {
        sidearmSocket.quaternion
          .copy(this.sidearmSocketBaseQuat)
          .slerp(this.qSidearmProne, Math.min(1, this.proneBlend));
      } else if (!sidearmSocket.quaternion.equals(this.sidearmSocketBaseQuat)) {
        sidearmSocket.quaternion.copy(this.sidearmSocketBaseQuat);
      }
    }
    this.stepMeleeSlash(meleeP);
    // Facts-only snapshot of the grip (never read back into the pose).
    this.lastHolding = holding;
    if (state.holdTarget !== null) {
      this.lastHold.set(state.holdTarget.x, state.holdTarget.y, state.holdTarget.z);
      this.hasLastHold = true;
    } else {
      this.hasLastHold = false;
    }

    // A spring arm pulled inside the body or an active optical scope hides the mesh cleanly
    // (handled early above before mixer/IK work).
  }

  /** Names of all resolved bone attachment sockets available on this body. */
  getSocketNames(): readonly CharacterSocketName[] {
    return Array.from(this.sockets.keys());
  }

  /**
   * Mount or detach a backpack object on the `spine_03` socket. Detaching does **not** dispose
   * the object (caller owns pooled/shared gear lifetime). Auto-seats `primary1`/`primary2`
   * slings flush behind the equipped pack's measured Z depth. Returns `true` when socket exists.
   */
  setBackpackObject(obj: THREE.Object3D | null): boolean {
    const ok = this.mountSocketObject('backpack', obj);
    if (!ok) return false;
    let depth = 0;
    if (obj !== null) {
      // Measure Z depth in the backpack's own local frame (independent of character yaw/stance).
      const localBox = new THREE.Box3();
      const childBox = new THREE.Box3();
      obj.traverse((node) => {
        if (!(node instanceof THREE.Mesh) || !(node.geometry instanceof THREE.BufferGeometry)) return;
        if (node.geometry.boundingBox === null) node.geometry.computeBoundingBox();
        if (node.geometry.boundingBox === null || node.geometry.boundingBox.isEmpty()) return;
        childBox.copy(node.geometry.boundingBox);
        if (node !== obj) {
          node.updateMatrix();
          childBox.applyMatrix4(node.matrix);
        }
        localBox.union(childBox);
      });
      if (!localBox.isEmpty()) {
        const dz = localBox.max.z - localBox.min.z;
        depth = Number.isFinite(dz) ? Math.min(Math.max(dz, 0), 0.35) : 0;
      }
    }
    const p1 = this.sockets.get('primary1');
    const p2 = this.sockets.get('primary2');
    const z1 = (BACKPACK_MOUNT_Z - depth - SLING_CLEARANCE_Z) * this.modelInvScale * this.facingFlip;
    const z2 = (BACKPACK_MOUNT_Z - depth - SLING_CLEARANCE_Z - SLING_STACK_GAP_Z) * this.modelInvScale * this.facingFlip;
    if (p1 !== undefined) p1.position.z = z1;
    if (p2 !== undefined) p2.position.z = z2;
    return true;
  }

  /**
   * Mount or detach a holstered/slung weapon on `primary1`, `primary2`, or `sidearm`.
   * Detaching does **not** dispose the object. Returns `true` when socket exists.
   */
  setHolsteredWeapon(slot: GearSocketSlot, obj: THREE.Object3D | null): boolean {
    if (slot === 'sidearm') {
      const socket = this.sockets.get('sidearm');
      if (socket === undefined) return false;
      const cradle = this.ensureHolsterCradleMesh();
      // Remove any previously mounted gun without detaching the drop-leg holster cradle.
      for (let i = socket.children.length - 1; i >= 0; i -= 1) {
        const child = socket.children[i]!;
        if (child !== cradle) socket.remove(child);
      }
      if (cradle.parent !== socket) socket.add(cradle);
      if (obj !== null) {
        obj.position.set(0, 0, 0);
        obj.rotation.set(0, 0, 0);
        obj.scale.set(1, 1, 1);
        disableSubtreeFrustumCulling(obj);
        socket.add(obj);
      }
      return true;
    }
    return this.mountSocketObject(slot, obj);
  }

  /**
   * Mount or detach the currently equipped weapon on the `hand_r` socket.
   * Detaching does **not** dispose the object. Returns `true` when socket exists.
   */
  setActiveWeaponObject(obj: THREE.Object3D | null): boolean {
    this.activeWeaponObj = obj;
    this.activeWeaponIsPistol = obj !== null && obj.name.toLowerCase().includes('pistol');
    const socket = this.sockets.get('hand');
    if (socket === undefined) return false;
    socket.clear();
    if (obj !== null) {
      obj.position.set(0, 0, 0);
      obj.rotation.set(0, 0, 0);
      obj.scale.set(1, 1, 1);
      obj.visible = !this.knifeActive;
      disableSubtreeFrustumCulling(obj);
      socket.add(obj);
    }
    if (this.knifeActive && this.knifeMesh !== null) {
      socket.add(this.knifeMesh);
    }
    return true;
  }

  private mountSocketObject(name: CharacterSocketName, obj: THREE.Object3D | null): boolean {
    const socket = this.sockets.get(name);
    if (socket === undefined) return false;
    socket.clear();
    if (obj !== null) {
      obj.position.set(0, 0, 0);
      obj.rotation.set(0, 0, 0);
      obj.scale.set(1, 1, 1);
      disableSubtreeFrustumCulling(obj);
      socket.add(obj);
    }
    return true;
  }

  facts(): CharacterFacts {
    // Reuse world matrices when `update()` already refreshed them this frame.
    this.syncMatricesOnce();
    const handL = this.arms?.left.wrist ?? null;
    const handR = this.arms?.right.wrist ?? null;
    const worldL = handL === null ? null : handL.getWorldPosition(this.vShoulder);
    const worldR = handR === null ? null : handR.getWorldPosition(this.vWrist);
    const fingerL = this.arms?.left.fingers ?? null;
    const fingerR = this.arms?.right.fingers ?? null;
    const tipL = fingerL === null ? null : fingerL.getWorldPosition(this.vFingerL);
    const tipR = fingerR === null ? null : fingerR.getWorldPosition(this.vFingerR);
    const forwardL = worldL === null || tipL === null ? undefined : directionBetween(worldL, tipL);
    const forwardR = worldR === null || tipR === null ? undefined : directionBetween(worldR, tipR);
    return {
      body: 'gltf',
      bones: this.boneCount,
      triangles: this.triangles,
      visible: this.visible,
      x: this.object.position.x,
      y: this.object.position.y,
      z: this.object.position.z,
      holding: this.lastHolding,
      hold:
        this.lastHolding && this.hasLastHold
          ? { x: this.lastHold.x, y: this.lastHold.y, z: this.lastHold.z }
          : null,
      handL: worldL === null ? undefined : { x: worldL.x, y: worldL.y, z: worldL.z },
      handR: worldR === null ? undefined : { x: worldR.x, y: worldR.y, z: worldR.z },
      handLForward: forwardL,
      handRForward: forwardR,
      fingerCurlL: [
        this.fingerCurlOutL[0],
        this.fingerCurlOutL[1],
        this.fingerCurlOutL[2],
        this.fingerCurlOutL[3]
      ],
      fingerCurlR: [
        this.fingerCurlOutR[0],
        this.fingerCurlOutR[1],
        this.fingerCurlOutR[2],
        this.fingerCurlOutR[3]
      ]
    };
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.mixer !== null) {
      this.mixer.stopAllAction();
      this.mixer.uncacheRoot(this.mixer.getRoot());
    }
    if (this.upperMixer !== null) {
      this.upperMixer.stopAllAction();
      this.upperMixer.uncacheRoot(this.upperMixer.getRoot());
    }
    const geometries = new Set<THREE.BufferGeometry>();
    const materials = new Set<THREE.Material>();
    const textures = new Set<THREE.Texture>();
    const skeletons = new Set<THREE.Skeleton>();
    for (const mesh of this.skinned) {
      skeletons.add(mesh.skeleton);
    }
    this.object.traverse((node) => {
      if (node instanceof THREE.SkinnedMesh) {
        skeletons.add(node.skeleton);
      }
      if (
        node instanceof THREE.Mesh ||
        node instanceof THREE.Line ||
        node instanceof THREE.LineSegments ||
        node instanceof THREE.Points
      ) {
        if (node.geometry instanceof THREE.BufferGeometry) {
          geometries.add(node.geometry);
        }
        const material: unknown = node.material;
        if (Array.isArray(material)) {
          for (const entry of material) {
            if (entry instanceof THREE.Material) materials.add(entry);
          }
        } else if (material instanceof THREE.Material) {
          materials.add(material);
        }
      }
    });
    for (const material of materials) {
      for (const value of Object.values(material)) {
        if (value instanceof THREE.Texture) textures.add(value);
      }
    }
    if (this.knifeMesh !== null) {
      this.knifeMesh.removeFromParent();
      geometries.add(this.knifeMesh.geometry);
      materials.add(this.knifeMesh.material);
      this.knifeMesh = null;
    }
    if (this.holsterCradleMesh !== null) {
      this.holsterCradleMesh.removeFromParent();
      geometries.add(this.holsterCradleMesh.geometry);
      materials.add(this.holsterCradleMesh.material);
      this.holsterCradleMesh = null;
    }
    this.activeWeaponObj = null;
    this.knifeActive = false;
    for (const skeleton of skeletons) skeleton.dispose();
    for (const geometry of geometries) geometry.dispose();
    for (const texture of textures) texture.dispose();
    for (const material of materials) material.dispose();
    this.object.clear();
  }

  /** Play a clip as a weight-0 participant, so a cross-fade is a weight write, not a rebuild. */
  private mount(
    mixer: THREE.AnimationMixer,
    clip: THREE.AnimationClip | null,
    timeScale: number
  ): THREE.AnimationAction | null {
    if (clip === null) return null;
    const action = mixer.clipAction(clip);
    action.setEffectiveWeight(0);
    action.setEffectiveTimeScale(timeScale);
    action.play();
    return action;
  }

  private arm(
    bones: readonly THREE.Bone[],
    side: 'left' | 'right',
    upper: readonly string[],
    elbow: readonly string[],
    wrist: readonly string[],
    fingers: readonly string[],
    indexNames: readonly string[],
    pinkyNames: readonly string[]
  ): ArmChain | null {
    const upperBone = findBone(bones, upper);
    const elbowBone = findBone(bones, elbow);
    const wristBone = findBone(bones, wrist);
    if (upperBone === null || elbowBone === null || wristBone === null) return null;
    // Middle finger first (its knuckle is closest to the hand's long axis), then the index.
    // Names are per side, so the right arm can never read the left hand's fingers.
    const middleBone = findBone(bones, fingers);
    const indexBone = findBone(bones, indexNames);
    const pinkyBone = findBone(bones, pinkyNames);
    // Measure bind-pose palm normal in wrist local space from (middle - wrist) and (index - pinky).
    // Verified on operator.glb: hand_l palm = +X, hand_r palm = -X (never local ±Z!).
    const palmLocal = new THREE.Vector3(side === 'right' ? -1 : 1, 0, 0);
    if (middleBone !== null && indexBone !== null && pinkyBone !== null) {
      this.object.updateMatrixWorld(true);
      const wPos = wristBone.getWorldPosition(this.vWrist);
      const mPos = middleBone.getWorldPosition(this.vHandTip);
      const iPos = indexBone.getWorldPosition(this.vFingerL);
      const pPos = pinkyBone.getWorldPosition(this.vFingerR);
      const fwd = this.vDir.subVectors(mPos, wPos);
      const thumbEdge = this.vFore.subVectors(iPos, pPos);
      const palmWorld = side === 'left'
        ? this.vUpper.crossVectors(fwd, thumbEdge)
        : this.vUpper.crossVectors(thumbEdge, fwd);
      const pLen = palmWorld.length();
      if (Number.isFinite(pLen) && pLen > MIN_AXIS) {
        wristBone.matrixWorld.decompose(this.vDecompPos, this.qWorld, this.vDecompScale);
        palmLocal.copy(palmWorld).multiplyScalar(1 / pLen).applyQuaternion(this.qWorld.invert()).normalize();
      }
    }
    const parentNorm = upperBone.parent === null ? '' : normalizedName(upperBone.parent.name ?? '');
    const clavicle =
      upperBone.parent !== null && (parentNorm.includes('clavicle') || parentNorm.includes('shoulder'))
        ? upperBone.parent
        : null;
    const restWristQuat = wristBone.quaternion.clone();
    const forearmAxisLocal = wristBone.position.clone();
    if (forearmAxisLocal.lengthSq() > MIN_AXIS * MIN_AXIS) forearmAxisLocal.normalize();
    else forearmAxisLocal.set(0, 1, 0);
    return {
      clavicle,
      upper: upperBone,
      elbow: elbowBone,
      wrist: wristBone,
      fingers: middleBone,
      palmLocal,
      restWristQuat,
      forearmAxisLocal
    };
  }

  /** Snapshot post-mixer bone quaternions once per frame before any overlay writes to them. */
  private saveOverlayBase(): void {
    if (this.overlaysSavedThisFrame) return;
    for (const entry of this.overlayRestQuats) {
      entry.quat.copy(entry.bone.quaternion);
    }
    this.overlaysSavedThisFrame = true;
    this.overlaysDirty = true;
  }

  /** Run `this.object.updateMatrixWorld(true)` at most once per `update()` call. */
  private syncMatricesOnce(): void {
    if (this.matricesUpdatedThisFrame) return;
    this.object.updateMatrixWorld(true);
    this.matricesUpdatedThisFrame = true;
  }

  /** Recompute one bone's world matrix from its fresh parent (O(1), zero subtree traversal). */
  private updateBoneMatrixWorld(bone: THREE.Object3D): void {
    bone.updateMatrix();
    if (bone.parent === null) bone.matrixWorld.copy(bone.matrix);
    else bone.matrixWorld.multiplyMatrices(bone.parent.matrixWorld, bone.matrix);
  }

  /** Recompute a small chain of modified bones up to the shoulder before arm IK reads it. */
  private syncArmAncestors(): void {
    const b = this.rigBones;
    if (b.hips !== null) this.updateBoneMatrixWorld(b.hips);
    if (b.spine !== null) this.updateBoneMatrixWorld(b.spine);
    if (b.spine1 !== null) this.updateBoneMatrixWorld(b.spine1);
    if (b.spine2 !== null) this.updateBoneMatrixWorld(b.spine2);
    for (const side of [this.arms?.left, this.arms?.right]) {
      if (side === undefined) continue;
      if (side.upper.parent !== null && side.upper.parent !== b.spine2) {
        this.updateBoneMatrixWorld(side.upper.parent);
      }
      this.updateBoneMatrixWorld(side.upper);
      this.updateBoneMatrixWorld(side.elbow);
      this.updateBoneMatrixWorld(side.wrist);
      if (side.fingers !== null) this.updateBoneMatrixWorld(side.fingers);
    }
  }

  /**
   * Two-bone IK onto a grip point, solved in **world** space so the model's own bone axes (which
   * differ between exporters) never enter the maths: point the upper arm so the shoulder→elbow line
   * sits at the interior angle the law of cosines demands, then bend the elbow onto the target.
   */
  private aimArm(
    chain: ArmChain,
    target: Vec3,
    side: 'left' | 'right',
    blend: number,
    dt: number,
    carrying = false
  ): void {
    // Refresh only this arm's small ancestor chain if called inside update(); safe if tests call directly.
    if (this.matricesUpdatedThisFrame) {
      if (chain.upper.parent !== null) this.updateBoneMatrixWorld(chain.upper.parent);
      this.updateBoneMatrixWorld(chain.upper);
      this.updateBoneMatrixWorld(chain.elbow);
      this.updateBoneMatrixWorld(chain.wrist);
      if (chain.fingers !== null) this.updateBoneMatrixWorld(chain.fingers);
    }
    this.vShoulder.setFromMatrixPosition(chain.upper.matrixWorld);
    this.vElbow.setFromMatrixPosition(chain.elbow.matrixWorld);
    this.vWrist.setFromMatrixPosition(chain.wrist.matrixWorld);
    const upperLength = Math.hypot(
      this.vElbow.x - this.vShoulder.x,
      this.vElbow.y - this.vShoulder.y,
      this.vElbow.z - this.vShoulder.z
    );
    const foreLength = Math.hypot(
      this.vWrist.x - this.vElbow.x,
      this.vWrist.y - this.vElbow.y,
      this.vWrist.z - this.vElbow.z
    );
    const reach = upperLength + foreLength;
    if (
      !Number.isFinite(upperLength) ||
      !Number.isFinite(foreLength) ||
      !Number.isFinite(reach) ||
      !(reach > 0) ||
      !(upperLength > 0) ||
      !(foreLength > 0)
    ) {
      return;
    }

    // Keep the grip out of the body first (stance-aware clearance volume!), then clamp into what
    // this arm can span (direction preserved).
    clampOutsideTorsoForStance(
      this.object.position,
      this.bodyRightX,
      this.bodyRightZ,
      target,
      this.activeStance,
      this.vSafe
    );

    // Soft anatomical forward-only horizontal protraction of the support clavicle when a long
    // gun's fore-end nears full arm extension. Fades smoothly across |slope| ∈ [0.02, 0.14],
    // clamps forward-only, smooths with a critically damped spring, and rotates about the
    // spine-local up axis (zero crouch/prone vertical shoulder pop, zero 55° sign-flip snap!).
    if (!carrying && side === 'left' && chain.clavicle !== null && chain.clavicle !== undefined) {
      const clav = chain.clavicle;
      if (clav.parent !== null) this.updateBoneMatrixWorld(clav);
      this.vDecompPos.setFromMatrixPosition(clav.matrixWorld);
      const sx = this.vShoulder.x - this.vDecompPos.x;
      const sz = this.vShoulder.z - this.vDecompPos.z;
      // Tangent of rotating (sx, sz) by +dθ around +Y is (sz, -sx).
      // Since bodyRight = (cos yaw, -sin yaw) and forward = (-sin yaw, -cos yaw),
      // chestFwd = (+chestRight.z, -chestRight.x).
      const chestFwdX = this.vChestRight.z;
      const chestFwdZ = -this.vChestRight.x;
      const forwardDot = sz * chestFwdX - sx * chestFwdZ;
      const forwardSign = forwardDot >= 0 ? 1 : -1;

      let targetProtract = 0;
      if (blend > 0.001) {
        const preDist = Math.hypot(
          this.vSafe.x - this.vShoulder.x,
          this.vSafe.y - this.vShoulder.y,
          this.vSafe.z - this.vShoulder.z
        );
        const softStart = reach * CLAVICLE_SOFT_REACH;
        if (Number.isFinite(preDist) && preDist > softStart) {
          const dx = (this.vSafe.x - this.vShoulder.x) / preDist;
          const dz = (this.vSafe.z - this.vShoulder.z) / preDist;
          const slope = sz * dx - sx * dz;
          const slopeMatch = slope * forwardSign;
          if (Number.isFinite(slopeMatch) && slopeMatch > CLAVICLE_SLOPE_MIN) {
            const t = Math.min(
              Math.max((slopeMatch - CLAVICLE_SLOPE_MIN) / (CLAVICLE_SLOPE_MAX - CLAVICLE_SLOPE_MIN), 0),
              1
            );
            const fade = t * t * (3 - 2 * t);
            const excess = preDist - softStart;
            const rawMag = excess / Math.max(slopeMatch, 0.1);
            targetProtract = Math.min(Math.max(rawMag, 0), MAX_CLAVICLE_PROTRACT) * fade * blend;
          }
        }
      }
      const protractMag = Math.min(
        Math.max(
          dampSpringScalar(this.clavicleProtractSpring, targetProtract, CLAVICLE_SPRING_HALF_LIFE, dt),
          0
        ),
        MAX_CLAVICLE_PROTRACT
      );
      if (protractMag > 1e-4) {
        // Rotate about spine-local up (falls back to world +Y only if parent is absent).
        const spineRef = this.rigBones.spine2 ?? clav.parent;
        if (spineRef !== null) {
          spineRef.matrixWorld.decompose(this.vDecompPos, this.qParent, this.vDecompScale);
          this.vSpineUp.set(0, 1, 0).applyQuaternion(this.qParent).normalize();
        } else {
          this.vSpineUp.set(0, 1, 0);
        }
        this.rotateBoneAboutAxis(clav, this.vSpineUp, forwardSign * protractMag);
        this.updateBoneMatrixWorld(chain.upper);
        this.updateBoneMatrixWorld(chain.elbow);
        this.updateBoneMatrixWorld(chain.wrist);
        if (chain.fingers !== null) this.updateBoneMatrixWorld(chain.fingers);
        this.vShoulder.setFromMatrixPosition(chain.upper.matrixWorld);
        this.vElbow.setFromMatrixPosition(chain.elbow.matrixWorld);
        this.vWrist.setFromMatrixPosition(chain.wrist.matrixWorld);
      }
    }

    const distance = clampGripTarget(
      this.vShoulder,
      this.vSafe,
      Math.abs(upperLength - foreLength) + 1e-3,
      reach - 1e-3,
      this.vClamped
    );
    if (!(distance > 0)) return;

    const axis = unitInto(
      this.vAxis.set(
        this.vClamped.x - this.vShoulder.x,
        this.vClamped.y - this.vShoulder.y,
        this.vClamped.z - this.vShoulder.z
      )
    );

    // Elbows hang down and slightly away from the twisted CHEST's own lateral axis (not the feet!),
    // preventing elbow twist/flip when torso aim-twists left or right. While holding a weapon,
    // tuck the firing (right) elbow close to the flank and cradle the support (left) elbow under
    // the handguard so neither arm flares wide or crashes across the ribcage.
    const spread = carrying ? 0.52 : side === 'right' ? 0.30 : 0.22;
    const outward = side === 'left' ? -spread : spread;
    chestRightFromTwist(this.bodyRightX, this.bodyRightZ, this.aimTwist, this.vChestRight);
    this.vPreferred.set(this.vChestRight.x * outward, -1, this.vChestRight.z * outward);
    const pole = this.vPoleOut;
    (side === 'left' ? this.elbowPoleLeft : this.elbowPoleRight).update(
      axis,
      this.vPreferred,
      dt,
      POLE_TURN_RATE,
      pole
    );

    const maxLen = Math.max(upperLength, foreLength, distance);
    const u = upperLength / maxLen;
    const f = foreLength / maxLen;
    const d = distance / maxLen;
    const rawCos = (u * u + d * d - f * f) / (2 * u * d);
    if (!Number.isFinite(rawCos)) return;
    const cos = Math.min(Math.max(rawCos, -1), 1);
    const bend = Math.acos(cos);
    const desiredUpper = unitInto(
      this.vDir
        .copy(axis)
        .multiplyScalar(Math.cos(bend))
        .addScaledVector(pole, Math.sin(bend))
    );
    const currentUpper = unitInto(this.vUpper.subVectors(this.vElbow, this.vShoulder));
    this.rotateBoneWorld(chain.upper, currentUpper, desiredUpper, blend);

    // Refresh only the 2 modified arm bones instead of re-traversing the entire 49-bone rig.
    this.updateBoneMatrixWorld(chain.upper);
    this.updateBoneMatrixWorld(chain.elbow);
    this.updateBoneMatrixWorld(chain.wrist);
    this.vElbow.setFromMatrixPosition(chain.elbow.matrixWorld);
    this.vWrist.setFromMatrixPosition(chain.wrist.matrixWorld);
    const currentFore = unitInto(this.vFore.subVectors(this.vWrist, this.vElbow));
    const desiredFore = unitInto(this.vDir.subVectors(this.vClamped, this.vElbow));
    this.rotateBoneWorld(chain.elbow, currentFore, desiredFore, blend);
    this.updateBoneMatrixWorld(chain.elbow);
    this.updateBoneMatrixWorld(chain.wrist);
    if (chain.fingers !== null) this.updateBoneMatrixWorld(chain.fingers);

    // Orient the hand cleanly along the forearm (with persistent state + continuous roll spring),
    // then clamp forearm pronation/supination twist via Chou swing-twist decomposition.
    this.orientWrist(chain, blend, dt, side, carrying);
    this.clampForearmTwist(chain);
  }

  /**
   * Turn the hand toward the forearm's line (or slightly inward toward the part when carrying)
   * using **persistent frame-to-frame solved wrist direction & roll angle** (never clamping
   * against the raw restored clip vector!), and continuous shortest-arc palm-roll smoothing
   * (eliminating the ±86° `sinSign` snap). Aligns the left palm to the full weapon basis incl.
   * low-ready cant roll.
   */
  private orientWrist(
    chain: ArmChain,
    blend: number,
    dt: number,
    side: 'left' | 'right' = 'left',
    carrying = false
  ): void {
    if (chain.fingers === null) return;
    this.vWrist.setFromMatrixPosition(chain.wrist.matrixWorld);
    this.vHandTip.setFromMatrixPosition(chain.fingers.matrixWorld);
    this.vElbow.setFromMatrixPosition(chain.elbow.matrixWorld);

    // A finger bone sitting on the wrist (or non-finite offset) gives no axis; do not invent one.
    const tipDistance = Math.hypot(
      this.vHandTip.x - this.vWrist.x,
      this.vHandTip.y - this.vWrist.y,
      this.vHandTip.z - this.vWrist.z
    );
    if (!Number.isFinite(tipDistance) || tipDistance < MIN_AXIS) return;
    const clipCurrent = unitInto(this.vUpper.subVectors(this.vHandTip, this.vWrist));
    const forearm = unitInto(this.vFore.subVectors(this.vWrist, this.vElbow));
    if (carrying) {
      // Gentle inward cup so left and right palms wrap around the sides of a held part.
      const cup = side === 'left' ? 0.24 : -0.24;
      this.vInward.set(this.bodyRightX * cup, 0.08, this.bodyRightZ * cup);
      unitInto(forearm.add(this.vInward));
    }

    // Apply subtle Jeannerod load-settle wrist micro-dip during grab/attach.
    const loadDip = side === 'left' ? this.dualHandPose.left.wristPitch : this.dualHandPose.right.wristPitch;
    if (carrying && Math.abs(loadDip) > 1e-4) {
      forearm.y += loadDip;
      unitInto(forearm);
    }

    // Track persistent world-space wrist direction (already rotated by ΔchestYaw in update()).
    const storedDir = side === 'left' ? this.wristDirLeft : this.wristDirRight;
    const isReady = side === 'left' ? this.wristReadyLeft : this.wristReadyRight;
    if (!isReady) {
      storedDir.copy(forearm);
      if (side === 'left') this.wristReadyLeft = true;
      else this.wristReadyRight = true;
    } else if (!clampTurnDirection(storedDir, forearm, WRIST_TURN_RATE * Math.max(dt, 0), this.vWristDir)) {
      return;
    } else {
      storedDir.copy(this.vWristDir);
    }

    const wristBlend = blend >= 0.99 ? 1 : blend;
    this.rotateBoneWorld(chain.wrist, clipCurrent, storedDir, wristBlend);
    this.updateBoneMatrixWorld(chain.wrist);
    this.updateBoneMatrixWorld(chain.fingers);

    // Continuous shortest-arc palm-roll alignment around the forearm axis when holding a weapon.
    const rollSpring = side === 'left' ? this.wristRollSpringLeft : this.wristRollSpringRight;
    if (!carrying && blend > 0.1) {
      this.vWrist.setFromMatrixPosition(chain.wrist.matrixWorld);
      this.vHandTip.setFromMatrixPosition(chain.fingers.matrixWorld);
      this.vGripAxis.subVectors(this.vHandTip, this.vWrist);
      const axisLen = Math.hypot(this.vGripAxis.x, this.vGripAxis.y, this.vGripAxis.z);
      if (axisLen > MIN_AXIS && Number.isFinite(axisLen)) {
        this.vGripAxis.multiplyScalar(1 / axisLen);
        chain.wrist.matrixWorld.decompose(this.vDecompPos, this.qWorld, this.vDecompScale);
        const palmLocal = chain.palmLocal;
        if (palmLocal !== undefined) {
          this.vHandPalmCur.copy(palmLocal).applyQuaternion(this.qWorld);
        } else {
          this.vHandPalmCur.set(side === 'right' ? -1 : 1, 0, 0).applyQuaternion(this.qWorld);
        }
        // Build palm target from the full weapon basis (including low-ready roll cant) so the
        // support palm cradles smoothly underneath the tilted rail/handguard during sprint low-ready.
        if (side === 'right') {
          this.vHandPalmTarget.set(-this.vChestRight.x, -0.15, -this.vChestRight.z);
        } else {
          const weaponFwd = this.vWeaponFwd;
          if (this.hasLastWeaponWorldQuat && weaponFwd.lengthSq() > MIN_AXIS) {
            // Left palm faces up along weapon up tilted by low-ready roll, plus gentle inward bias.
            this.vLocalPalmUp.set(0, 1, 0).applyQuaternion(this.lastWeaponWorldQuat);
            this.vPalmCross.set(1, 0, 0).applyQuaternion(this.lastWeaponWorldQuat);
            this.vHandPalmTarget
              .copy(this.vLocalPalmUp)
              .multiplyScalar(0.9)
              .addScaledVector(this.vPalmCross, 0.35);
          } else {
            const chestFwdX = this.vChestRight.z;
            const chestFwdZ = -this.vChestRight.x;
            this.vHandPalmTarget.set(
              this.vChestRight.x * 0.38 + chestFwdX * 0.16,
              0.9,
              this.vChestRight.z * 0.38 + chestFwdZ * 0.16
            );
          }
        }
        const dotCur = this.vHandPalmCur.dot(this.vGripAxis);
        this.vRollProjCur.copy(this.vHandPalmCur).addScaledVector(this.vGripAxis, -dotCur);
        const dotDst = this.vHandPalmTarget.dot(this.vGripAxis);
        this.vRollProjDst.copy(this.vHandPalmTarget).addScaledVector(this.vGripAxis, -dotDst);
        const lc = this.vRollProjCur.length();
        const ld = this.vRollProjDst.length();
        if (lc > MIN_AXIS && ld > MIN_AXIS) {
          this.vRollProjCur.multiplyScalar(1 / lc);
          this.vRollProjDst.multiplyScalar(1 / ld);
          const cosA = Math.min(Math.max(this.vRollProjCur.dot(this.vRollProjDst), -1), 1);
          const sinSign = this.vRollCross.crossVectors(this.vRollProjCur, this.vRollProjDst).dot(this.vGripAxis);
          const rawRoll = Math.acos(cosA) * (sinSign >= 0 ? 1 : -1);
          // Clamp raw target to anatomical range and smooth continuously via shortest-arc
          // critically damped spring + bounded angular rate (kills ±86° sign-flip discontinuities!).
          const targetRoll = Math.max(-1.1, Math.min(1.1, rawRoll)) * 0.68 * wristBlend;
          const prevRoll = rollSpring.value;
          const springRoll = dampSpringAngle(rollSpring, targetRoll, WRIST_ROLL_SPRING_HALF_LIFE, dt);
          const maxStep = WRIST_ROLL_MAX_RATE * Math.max(dt, 0);
          let appliedRoll = springRoll;
          if (dt > 0) {
            const delta = wrapAngle(springRoll - prevRoll);
            if (Math.abs(delta) > maxStep) {
              appliedRoll = prevRoll + Math.sign(delta) * maxStep;
              rollSpring.value = appliedRoll;
              rollSpring.velocity *= 0.35;
            }
          }
          if (Math.abs(appliedRoll) > 1e-3) {
            this.qDelta.setFromAxisAngle(this.vGripAxis, appliedRoll);
            this.qWorld.premultiply(this.qDelta);
            if (chain.wrist.parent !== null) {
              chain.wrist.parent.matrixWorld.decompose(this.vDecompPos, this.qParent, this.vDecompScale);
              chain.wrist.quaternion.copy(this.qParent.invert()).multiply(this.qWorld);
            } else {
              chain.wrist.quaternion.copy(this.qWorld);
            }
            this.updateBoneMatrixWorld(chain.wrist);
            this.updateBoneMatrixWorld(chain.fingers);
          }
        }
      }
    } else {
      dampSpringAngle(rollSpring, 0, WRIST_ROLL_SPRING_HALF_LIFE, dt);
    }
  }

  /**
   * Align `socket_hand` so an actively gripped weapon GLB points its muzzle (`+Z`) along the
   * true aim vector (`front - rear`) and its top rail (`+Y`) upright across stand, crouch, and
   * prone stances — instead of inheriting forearm tilt (which stood rifles vertically in prone
   * and tilted them ~45° across the chest while standing). Zero allocations; no full-tree sync.
   */
  /** Build once: compact dark tactical kydex drop-leg holster cradle (`48` tris, `castShadow = false`). */
  private ensureHolsterCradleMesh(): THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial> {
    if (this.holsterCradleMesh !== null) return this.holsterCradleMesh;
    const parts: THREE.BufferGeometry[] = [];
    const shell = new THREE.BoxGeometry(0.056, 0.14, 0.165);
    shell.translate(0, -0.005, 0.045);
    parts.push(shell);
    const strap = new THREE.BoxGeometry(0.064, 0.036, 0.185);
    strap.translate(-0.008, 0.045, 0.02);
    parts.push(strap);
    const lip = new THREE.BoxGeometry(0.062, 0.028, 0.03);
    lip.translate(0, 0.05, 0.125);
    parts.push(lip);
    const merged = mergeGeometries(parts, false) ?? shell.clone();
    for (const part of parts) part.dispose();
    const mat = new THREE.MeshStandardMaterial({
      color: 0x20242a,
      roughness: 0.78,
      metalness: 0.16
    });
    const mesh = new THREE.Mesh(merged, mat);
    mesh.name = 'tactical_sidearm_holster';
    mesh.castShadow = false;
    mesh.receiveShadow = false;
    mesh.frustumCulled = false;
    this.holsterCradleMesh = mesh;
    return mesh;
  }

  /** Build once: single merged vertex-colored tactical combat knife (`96` tris, `+Z` blade axis). */
  private ensureKnifeMesh(): THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial> {
    if (this.knifeMesh !== null) return this.knifeMesh;
    const parts: THREE.BufferGeometry[] = [];
    const paint = (geo: THREE.BufferGeometry, hex: number): THREE.BufferGeometry => {
      const col = new THREE.Color(hex);
      const count = geo.getAttribute('position').count;
      const arr = new Float32Array(count * 3);
      for (let i = 0; i < count; i += 1) {
        arr[i * 3] = col.r;
        arr[i * 3 + 1] = col.g;
        arr[i * 3 + 2] = col.b;
      }
      geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
      return geo;
    };
    // Ribbed matte charcoal polymer grip handle (-Z..0)
    const grip = paint(new THREE.BoxGeometry(0.024, 0.034, 0.118), 0x1a1e24);
    grip.translate(0, -0.002, -0.042);
    parts.push(grip);
    // Darker textured grip wrap band
    const gripBand = paint(new THREE.BoxGeometry(0.028, 0.038, 0.056), 0x2c323b);
    gripBand.translate(0, -0.002, -0.042);
    parts.push(gripBand);
    // Anodized gunmetal skull-crusher pommel cap
    const pommel = paint(new THREE.BoxGeometry(0.028, 0.038, 0.024), 0x454d57);
    pommel.translate(0, -0.002, -0.108);
    parts.push(pommel);
    // Matte dark titanium crossguard
    const guard = paint(new THREE.BoxGeometry(0.036, 0.072, 0.015), 0x3b424c);
    guard.translate(0, 0.002, 0.022);
    parts.push(guard);
    // Dark parkerized gunmetal drop-point blade core (+0.03..+0.255)
    const blade = paint(new THREE.BoxGeometry(0.009, 0.034, 0.225), 0x3e4650);
    blade.translate(0, 0.010, 0.142);
    parts.push(blade);
    // Recessed fuller / spine shadow line for crisp tactical contrast
    const fuller = paint(new THREE.BoxGeometry(0.012, 0.010, 0.145), 0x222830);
    fuller.translate(0, 0.020, 0.125);
    parts.push(fuller);
    // Brushed metallic bevel edge strip (restrained steel, never flat white plastic)
    const edge = paint(new THREE.BoxGeometry(0.004, 0.011, 0.228), 0x8d99a6);
    edge.translate(0, -0.010, 0.144);
    parts.push(edge);
    // Tapered drop-point tip wedge
    const tip = paint(new THREE.ConeGeometry(0.017, 0.075, 4), 0x525d69);
    tip.rotateX(Math.PI / 2);
    tip.scale(0.32, 1.0, 1.0);
    tip.translate(0, 0.008, 0.285);
    parts.push(tip);
    const merged = mergeGeometries(parts, false) ?? grip.clone();
    for (const part of parts) part.dispose();
    const mat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      vertexColors: true,
      roughness: 0.36,
      metalness: 0.72,
      envMapIntensity: 1.35
    });
    const mesh = new THREE.Mesh(merged, mat);
    mesh.name = 'tactical_combat_knife';
    mesh.castShadow = false;
    mesh.receiveShadow = false;
    mesh.frustumCulled = false;
    this.knifeMesh = mesh;
    return mesh;
  }

  /**
   * Drive a crisp 3-phase combat-knife slash on `socket_hand` + right arm + upper spine:
   * wind-up (0..0.22) -> cross-body sweep (0.22..0.58) -> recover (0.58..1.0).
   * Temporarily swaps the knife onto `socket_hand` and hides the equipped gun.
   */
  private stepMeleeSlash(progress: number): void {
    const socket = this.sockets.get('hand');
    if (progress <= 0 || socket === undefined) {
      if (this.knifeActive) {
        this.knifeActive = false;
        this.knifeMesh?.removeFromParent();
        if (this.activeWeaponObj !== null) this.activeWeaponObj.visible = true;
      }
      return;
    }

    if (!this.knifeActive) {
      const knife = this.ensureKnifeMesh();
      this.knifeActive = true;
      if (this.activeWeaponObj !== null) this.activeWeaponObj.visible = false;
      knife.position.set(0, 0, 0);
      knife.rotation.set(0, 0, 0);
      socket.add(knife);
    }

    // Smooth ease curve across wind-up, fast diagonal forward sweep, and recovery.
    // Right-hand rule about vRightAxis (+X at yaw 0): positive pitches hanging arm FORWARD (-Z)
    // and bends a forward forearm UPWARD. Yaw around +Y: negative = right (wind-up), positive = left (slash).
    let twist = 0;
    let armRaise = 0;
    let armSweep = 0;
    let elbowBend = 0;
    let bladeArc = 0;
    if (progress < 0.22) {
      const u = progress / 0.22;
      const e = u * u * (3 - 2 * u);
      twist = -0.35 * e;
      armRaise = 1.25 * e;
      armSweep = -0.58 * e;
      elbowBend = 0.85 * e;
      bladeArc = -0.55 * e;
    } else if (progress < 0.58) {
      const u = (progress - 0.22) / 0.36;
      const e = u * u * (3 - 2 * u);
      twist = -0.35 + 0.8 * e;
      armRaise = 1.25 - 0.35 * e;
      armSweep = -0.58 + 1.53 * e;
      elbowBend = 0.85 - 0.5 * e;
      bladeArc = -0.55 + 2.0 * e;
    } else {
      const u = (progress - 0.58) / 0.42;
      const e = 1 - u * u * (3 - 2 * u);
      twist = 0.45 * e;
      armRaise = 0.9 * e;
      armSweep = 0.95 * e;
      elbowBend = 0.35 * e;
      bladeArc = 1.45 * e;
    }

    this.saveOverlayBase();
    this.syncMatricesOnce();
    this.syncSpineChain();
    const b = this.rigBones;
    const lowerSpine = b.spine1 ?? b.spine;
    const upperSpine = b.spine2 ?? b.spine1;
    if (lowerSpine !== null) this.twistAboutUp(lowerSpine, twist * 0.4);
    if (upperSpine !== null) this.twistAboutUp(upperSpine, twist * 0.6);
    this.syncArmAncestors();
    this.rotateBoneAboutAxis(b.rightArm, this.vRightAxis, armRaise);
    this.rotateBoneAboutAxis(b.rightArm, this.vUp, armSweep);
    this.rotateBoneAboutAxis(b.rightForeArm, this.vRightAxis, elbowBend);
    // Bring left arm forward into a balanced low fighter's guard instead of swinging behind the back.
    const guardAmp = Math.min(1, Math.sin(progress * Math.PI) * 1.35);
    this.rotateBoneAboutAxis(b.leftArm, this.vRightAxis, 0.25 * guardAmp);
    this.rotateBoneAboutAxis(b.leftArm, this.vForwardAxis, 0.24 * guardAmp);
    this.rotateBoneAboutAxis(b.leftForeArm, this.vRightAxis, 0.45 * guardAmp);
    if (b.rightHand !== null) this.updateBoneMatrixWorld(b.rightHand);
    const fingersR = this.arms?.right.fingers ?? null;
    if (fingersR !== null) this.updateBoneMatrixWorld(fingersR);
    this.eRecoil.set(-0.25 * Math.abs(bladeArc), bladeArc, -0.35 * armRaise, 'XYZ');
    this.qRecoil.setFromEuler(this.eRecoil);
    socket.quaternion.copy(this.handSocketBaseQuat).multiply(this.qRecoil);
  }

  private orientWeaponSocket(
    grip: {
      readonly rear: Vec3;
      readonly front: Vec3;
      readonly aimDir?: Vec3 | undefined;
    } | null,
    blend: number,
    dt: number,
    rollRad = 0
  ): void {
    const socket = this.sockets.get('hand');
    if (socket === undefined) return;
    if (grip === null || !(blend > 0) || socket.parent === null || socket.children.length === 0) {
      if (!socket.quaternion.equals(this.handSocketBaseQuat)) {
        socket.quaternion.copy(this.handSocketBaseQuat);
      }
      if (!socket.position.equals(this.handSocketBasePos)) {
        socket.position.copy(this.handSocketBasePos);
      }
      this.handSocketEngaged = false;
      this.hasLastWeaponWorldQuat = false;
      this.hasPrevWeaponAimYaw = false;
      return;
    }
    const dirSrc = grip.aimDir;
    const fx = dirSrc !== undefined ? dirSrc.x : grip.front.x - grip.rear.x;
    const fy = dirSrc !== undefined ? dirSrc.y : grip.front.y - grip.rear.y;
    const fz = dirSrc !== undefined ? dirSrc.z : grip.front.z - grip.rear.z;
    const flen = Math.hypot(fx, fy, fz);
    if (!Number.isFinite(flen) || flen < MIN_AXIS) {
      socket.quaternion.copy(this.handSocketBaseQuat);
      socket.position.copy(this.handSocketBasePos);
      this.handSocketEngaged = false;
      this.hasLastWeaponWorldQuat = false;
      this.hasPrevWeaponAimYaw = false;
      return;
    }
    this.vWeaponFwd.set(fx / flen, fy / flen, fz / flen);
    if (Math.abs(this.vWeaponFwd.y) > 0.96) {
      this.vWeaponUp.set(this.bodyRightX, 0, this.bodyRightZ);
      this.vWeaponRight.crossVectors(this.vWeaponUp, this.vWeaponFwd);
    } else {
      this.vWeaponRight.crossVectors(this.vUp, this.vWeaponFwd);
    }
    unitInto(this.vWeaponRight);
    this.vWeaponUp.crossVectors(this.vWeaponFwd, this.vWeaponRight);
    unitInto(this.vWeaponUp);
    this.mWeaponBasis.makeBasis(this.vWeaponRight, this.vWeaponUp, this.vWeaponFwd);
    this.qWorld.setFromRotationMatrix(this.mWeaponBasis);

    // Apply diagonal low-ready / tactical reload barrel cant and physical damped recoil kick
    // in **world-anchored weapon space** BEFORE smoothing (eliminates double-rotation barrel whip
    // caused by slerping a stale parent-local quaternion across a rotating `hand_r`!).
    const totalRoll = rollRad + (this.reloadBlend > 0.001 ? -0.22 * this.reloadBlend : 0);
    if (Math.abs(totalRoll) > 1e-4) {
      this.qRoll.setFromAxisAngle(this.vLocalZ, totalRoll);
      this.qWorld.multiply(this.qRoll);
    }
    const reloadPitch = this.reloadBlend > 0.001 ? 0.12 * this.reloadBlend : 0;
    if (this.recoilPitch > 0 || this.recoilYaw !== 0 || reloadPitch > 0) {
      this.eRecoil.set(-this.recoilPitch - reloadPitch, this.recoilYaw, 0, 'XYZ');
      this.qRecoil.setFromEuler(this.eRecoil);
      this.qWorld.multiply(this.qRecoil);
    }

    if (this.recoilBack > 0) {
      const kickLocal = this.recoilBack * this.modelInvScale;
      socket.position.set(
        this.handSocketBasePos.x,
        this.handSocketBasePos.y,
        this.handSocketBasePos.z - kickLocal
      );
    } else if (!socket.position.equals(this.handSocketBasePos)) {
      socket.position.copy(this.handSocketBasePos);
    }

    // Carry `lastWeaponWorldQuat` synchronously by the frame's aim-yaw delta so rapid 90–180°
    // turns never whip the barrel while pitch/roll/recoil stay silky smooth in world space.
    const aimYaw = aimYawOf(this.vWeaponFwd.x, this.vWeaponFwd.z);
    if (this.hasLastWeaponWorldQuat && this.hasPrevWeaponAimYaw && this.handSocketEngaged) {
      const dAimYaw = wrapAngle(aimYaw - this.prevWeaponAimYaw);
      if (Math.abs(dAimYaw) > 1e-6) {
        this.qYawDelta.setFromAxisAngle(this.vUp, dAimYaw);
        this.lastWeaponWorldQuat.premultiply(this.qYawDelta);
      }
    }
    this.prevWeaponAimYaw = aimYaw;
    this.hasPrevWeaponAimYaw = true;

    this.updateBoneMatrixWorld(socket.parent);
    socket.parent.matrixWorld.decompose(this.vDecompPos, this.qParent, this.vDecompScale);
    if (blend >= 0.99) {
      if (!this.handSocketEngaged || !this.hasLastWeaponWorldQuat || dt <= 0) {
        this.lastWeaponWorldQuat.copy(this.qWorld);
      } else if (this.lastWeaponWorldQuat.angleTo(this.qWorld) < 1e-4) {
        this.lastWeaponWorldQuat.copy(this.qWorld);
      } else {
        const aimAlpha = 1 - Math.exp(-SOCKET_AIM_RATE * dt);
        this.lastWeaponWorldQuat.slerp(this.qWorld, aimAlpha);
      }
      socket.quaternion.copy(this.qParent).invert().multiply(this.lastWeaponWorldQuat);
      this.handSocketEngaged = true;
      this.hasLastWeaponWorldQuat = true;
    } else {
      this.qDelta.copy(this.qParent).invert().multiply(this.qWorld);
      socket.quaternion.copy(this.handSocketBaseQuat).slerp(this.qDelta, Math.max(blend, 0));
      this.lastWeaponWorldQuat.copy(this.qParent).multiply(socket.quaternion);
      this.handSocketEngaged = blend > 0.05;
      this.hasLastWeaponWorldQuat = blend > 0.05;
    }
  }

  /**
   * Apply upper-body weapon/interact clips onto `spine_01+` ONLY after lower-body mixer sampling.
   * Lower legs and pelvis stay 100% driven by the 2D directional locomotion blendspace.
   * Uses exponential engage/release (`upperBlend`) and cross-fading (`upperSwapBlend`) so
   * draw/holster/fire/reload/prone transitions never pop.
   */
  private stepUpperBodyLayer(
    state: CharacterUpdate,
    fraction: number,
    speed: number,
    walkSpeed: number,
    runSpeed: number,
    gripping: boolean,
    meleeOn: boolean,
    hasHandWeapon: boolean,
    proneMask: number,
    dt: number
  ): void {
    const um = this.upperMixer;
    if (um === null) return;
    const reload = state.reloading === true;
    const fire = state.firing === true;
    const fireRising = fire && !this.wasUpperFiring;
    this.wasUpperFiring = fire;
    const pickUpOn = this.pickUpActive && !gripping && !meleeOn && proneMask < 0.5;
    const active = proneMask < 0.5 && (gripping || reload || fire || meleeOn || pickUpOn);
    const targetWeight = active ? (reload || fire || meleeOn ? 0.95 : pickUpOn ? PICK_UP_MAX_WEIGHT : 0.85) : 0;
    const _hasHandWeapon = hasHandWeapon;
    void _hasHandWeapon;
    const blendRate = active ? UPPER_BLEND_RATE : UPPER_BLEND_RATE * 1.4;
    const blendAlpha = dt > 0 ? 1 - Math.exp(-blendRate * dt) : 1;
    this.upperBlend += (targetWeight - this.upperBlend) * blendAlpha;
    if (!active && this.upperBlend < 0.002) {
      this.upperBlend = 0;
      this.prevUpperAction = null;
      this.currentUpperAction = null;
      this.upperSwapBlend = 1;
      this.wasUpperFiring = false;
      this.upperQuatsPrimed = false;
      for (const entry of this.upperBones) entry.hasUpperQuat = false;
      return;
    }

    let chosen: THREE.AnimationAction | null = this.currentUpperAction;
    if (active) {
      const usePistol =
        this.activeWeaponIsPistol &&
        (this.pistolIdleUpper !== null || this.pistolAimUpper !== null || this.pistolReloadUpper !== null);
      if (pickUpOn && this.pickUpUpper !== null) {
        chosen = this.pickUpUpper;
        chosen.time = Math.min(this.pickUpTimer, this.pickUpDuration * 0.99);
      } else if (meleeOn) {
        chosen = this.rifleIdleUpper ?? this.pistolIdleUpper ?? this.pistolAimUpper;
      } else if (reload) {
        chosen = usePistol
          ? (this.pistolReloadUpper ?? this.rifleReloadUpper)
          : (this.rifleReloadUpper ?? this.pistolReloadUpper);
        if (chosen !== null) {
          const prog = Math.min(Math.max(state.reloadProgress ?? 0, 0), 1);
          const dur = chosen === this.rifleReloadUpper ? this.rifleReloadDuration : this.pistolReloadDuration;
          chosen.time = prog * dur;
        }
      } else if (fire) {
        chosen = usePistol
          ? (this.pistolShootUpper ?? this.rifleFireUpper)
          : (this.rifleFireUpper ?? this.pistolShootUpper);
        if (fireRising && chosen !== null) {
          chosen.time = 0;
        }
      } else if (usePistol) {
        chosen =
          (state.adsBlend ?? 0) > 0.25
            ? (this.pistolAimUpper ?? this.pistolIdleUpper)
            : (this.pistolIdleUpper ?? this.pistolAimUpper);
      } else if (speed > walkSpeed + (runSpeed - walkSpeed) * 0.4 && this.rifleRunUpper !== null) {
        chosen = this.rifleRunUpper;
        // Phase-lock upper-body run sway strictly to `gait.phase` (eliminates 2.48× desync!).
        chosen.time = fraction * this.rifleRunDuration;
      } else if (speed > 0.2 && this.rifleWalkUpper !== null) {
        chosen = this.rifleWalkUpper;
        // Phase-lock upper-body walk sway strictly to `gait.phase`!
        chosen.time = fraction * this.rifleWalkDuration;
      } else if ((state.adsBlend ?? 0) > 0.25 && this.rifleIdleUpper !== null) {
        chosen = this.rifleIdleUpper;
      } else {
        chosen = this.rifleIdleUpper ?? this.pistolIdleUpper ?? this.pistolAimUpper;
      }
    }
    if (chosen === null) return;

    if (chosen !== this.currentUpperAction) {
      if (chosen === this.prevUpperAction && this.upperSwapBlend < 1) {
        this.prevUpperAction = this.currentUpperAction;
        this.currentUpperAction = chosen;
        this.upperSwapBlend = 1 - this.upperSwapBlend;
      } else if (this.prevUpperAction !== null && this.upperSwapBlend < 0.35) {
        // Keep the dominant outgoing action so rapid (<50 ms) transient swaps never pop.
        this.currentUpperAction = chosen;
      } else {
        this.prevUpperAction = this.currentUpperAction;
        this.currentUpperAction = chosen;
        this.upperSwapBlend = this.prevUpperAction === null ? 1 : 0;
      }
    }
    if (this.upperSwapBlend < 1) {
      const swapAlpha = dt > 0 ? 1 - Math.exp(-UPPER_SWAP_RATE * dt) : 1;
      this.upperSwapBlend += (1 - this.upperSwapBlend) * swapAlpha;
      if (this.upperSwapBlend > 0.995) {
        this.upperSwapBlend = 1;
        this.prevUpperAction = null;
      }
    }

    // Reset all upper action weights, then blend prev -> chosen smoothly.
    this.rifleIdleUpper?.setEffectiveWeight(0);
    this.rifleWalkUpper?.setEffectiveWeight(0);
    this.rifleRunUpper?.setEffectiveWeight(0);
    this.rifleFireUpper?.setEffectiveWeight(0);
    this.rifleReloadUpper?.setEffectiveWeight(0);
    this.pistolIdleUpper?.setEffectiveWeight(0);
    this.pistolAimUpper?.setEffectiveWeight(0);
    this.pistolShootUpper?.setEffectiveWeight(0);
    this.pistolReloadUpper?.setEffectiveWeight(0);
    this.pickUpUpper?.setEffectiveWeight(0);
    if (this.pickUpActive && this.pickUpUpper !== null && chosen === this.pickUpUpper) {
      this.pickUpUpper.time = Math.min(this.pickUpTimer, this.pickUpDuration * 0.99);
    }

    // Save overlay base so clavicles & fingers restore cleanly when upper layer stops.
    // Three.js PropertyMixer skips writing tracks whose interpolated value matches its cache,
    // so seed ONLY bones targeted by the active/outgoing upper clip tracks with last frame's
    // pure upper-body quaternion before `um.update(dt)`, then blend `lowerQuat -> upperQuat`.
    // Keeps constant weapon-grip finger curls live without freezing un-animated lower-body bones.
    this.saveOverlayBase();
    const chosenSet = this.upperActionTrackBones.get(chosen);
    const prevSet =
      this.prevUpperAction !== null && this.upperSwapBlend < 1
        ? this.upperActionTrackBones.get(this.prevUpperAction)
        : undefined;
    for (const entry of this.upperBones) {
      entry.lowerQuat.copy(entry.bone.quaternion);
      const targeted =
        (chosenSet?.has(entry.normName) ?? false) || (prevSet?.has(entry.normName) ?? false);
      if (targeted && this.upperQuatsPrimed && entry.hasUpperQuat) {
        entry.bone.quaternion.copy(entry.upperQuat);
      }
    }
    if (this.prevUpperAction !== null && this.upperSwapBlend < 1) {
      this.prevUpperAction.setEffectiveWeight(1 - this.upperSwapBlend);
    }
    chosen.setEffectiveWeight(this.upperSwapBlend);
    um.update(dt);
    this.upperQuatsPrimed = true;
    const w = this.upperBlend;
    // Keep authored weapon-grip finger curls (and trigger discipline in rifle-run / pistol-aim)
    // active on finger bones while suppressing arm bones when two-bone IK or knife slash owns them.
    const armScale = meleeOn || (gripping && !reload && !fire) ? 0.0 : 1.0;
    const torsoScale = meleeOn ? 0.0 : gripping && !reload && !fire ? 0.35 : 1.0;
    const fingerScale = 1.0;
    for (const entry of this.upperBones) {
      const targeted =
        (chosenSet?.has(entry.normName) ?? false) || (prevSet?.has(entry.normName) ?? false);
      if (!targeted) continue;
      entry.upperQuat.copy(entry.bone.quaternion);
      entry.hasUpperQuat = true;
      const scale = entry.isFinger ? fingerScale : entry.isArm ? armScale : torsoScale;
      const boneW = w * scale;
      entry.bone.quaternion.copy(entry.lowerQuat).slerp(entry.upperQuat, boneW);
    }
  }

  /**
   * Apply clamped head/neck look-at + `AltLeft` free-look offset (strictly neck/head ONLY —
   * never drags weapons, shoulders, or prone torso!).
   */
  private stepHeadLook(state: CharacterUpdate, dt: number): void {
    const neck = this.rigBones.neck;
    const head = this.rigBones.head;
    if (neck === null && head === null) return;

    const freeYaw = state.freeLookYaw ?? 0;
    const freePitch = state.freeLookPitch ?? 0;
    let targetYaw = freeYaw;
    let targetPitch = freePitch;

    if (Math.abs(freeYaw) < 0.005 && Math.abs(freePitch) < 0.005 && state.lookTarget !== null && this.proneBlend < 0.5) {
      this.syncMatricesOnce();
      const headRef = head ?? neck!;
      headRef.getWorldPosition(this.vHeadPos);
      const dx = state.lookTarget.x - this.vHeadPos.x;
      const dy = state.lookTarget.y - this.vHeadPos.y;
      const dz = state.lookTarget.z - this.vHeadPos.z;
      const horiz = Math.hypot(dx, dz);
      if (horiz > 0.25 && Number.isFinite(horiz) && Number.isFinite(dy)) {
        const localX = dx * this.bodyRightX + dz * this.bodyRightZ;
        const localZ = -dx * this.bodyRightZ + dz * this.bodyRightX;
        targetYaw = aimYawOf(localX, localZ) - this.aimTwist;
        targetPitch = Math.atan2(dy, horiz);
      }
    }

    clampHeadLookAngles(targetYaw, targetPitch, LOOK_YAW_LIMIT, LOOK_PITCH_LIMIT, this.vLookOut);
    const follow = dt > 0 ? 1 - Math.exp(-LOOK_FOLLOW_RATE * dt) : 1;
    this.headLookYaw += (this.vLookOut.yaw - this.headLookYaw) * follow;
    this.headLookPitch += (this.vLookOut.pitch - this.headLookPitch) * follow;
    if (Math.abs(this.headLookYaw) < 0.005 && Math.abs(this.headLookPitch) < 0.005) return;

    this.saveOverlayBase();
    this.syncMatricesOnce();
    this.syncSpineChain();
    chestRightFromTwist(
      this.bodyRightX,
      this.bodyRightZ,
      this.aimTwist + this.headLookYaw,
      this.vHeadRight
    );
    this.vHeadPitchAxis.set(this.vHeadRight.x, 0, this.vHeadRight.z);
    if (neck !== null) {
      this.twistAboutUp(neck, this.headLookYaw * NECK_LOOK_SHARE);
      this.rotateBoneAboutAxis(neck, this.vHeadPitchAxis, this.headLookPitch * NECK_LOOK_SHARE);
    }
    if (head !== null) {
      this.twistAboutUp(head, this.headLookYaw * HEAD_LOOK_SHARE);
      this.rotateBoneAboutAxis(head, this.vHeadPitchAxis, this.headLookPitch * HEAD_LOOK_SHARE);
    }
  }

  /**
   * Square the torso toward the aim. The clip owns the pose, so this writes a world-space yaw onto
   * the upper spine bones *after* the mixer and *before* the arms — the next mixer sample replaces
   * it, so nothing accumulates.
   */
  private stepAimTwist(
    state: CharacterUpdate,
    dt: number,
    meleeOn = false,
    lowReadyBladeDelta = 0
  ): void {
    // Suppress most torso yaw twist while lying flat on belly, keeping a modest allowance so
    // prone side-aim turns the shoulders instead of forcing arm IK straight across the chest.
    const uprightFactor = Math.max(0.22, 1 - this.proneBlend);
    let forwardX = 0;
    let forwardZ = 0;
    let bladeOffset = 0;
    if (uprightFactor > 0.01) {
      if (state.weaponGrip !== null) {
        const dir = state.weaponGrip.aimDir;
        forwardX = dir !== undefined ? dir.x : state.weaponGrip.front.x - state.weaponGrip.rear.x;
        forwardZ = dir !== undefined ? dir.z : state.weaponGrip.front.z - state.weaponGrip.rear.z;
        bladeOffset = meleeOn
          ? 0
          : (state.weaponGrip.bladeYaw !== undefined && Number.isFinite(state.weaponGrip.bladeYaw)
              ? state.weaponGrip.bladeYaw
              : state.weaponGrip.isPistol || this.activeWeaponIsPistol
                ? 0
                : -0.32) + lowReadyBladeDelta;
      } else if (state.carrying && state.holdTarget !== null) {
        forwardX = state.holdTarget.x - this.object.position.x;
        forwardZ = state.holdTarget.z - this.object.position.z;
      }
    }

    let desired = 0;
    if (Math.abs(forwardX) + Math.abs(forwardZ) > 1e-4) {
      // World → character yaw without the model's own facing offset: the inverse of the game's
      // `facingYaw` rotation, which `bodyRight*` already encodes.
      const localX = forwardX * this.bodyRightX + forwardZ * this.bodyRightZ;
      const localZ = -forwardX * this.bodyRightZ + forwardZ * this.bodyRightX;
      desired = clampTwist(aimYawOf(localX, localZ) + bladeOffset, MAX_AIM_TWIST) * uprightFactor;
    }
    const rate = Math.abs(desired) > Math.abs(this.aimTwist) ? AIM_TWIST_RATE : AIM_TWIST_RELEASE_RATE;
    const twistAlpha = dt > 0 ? 1 - Math.exp(-rate * dt) : 1;
    this.aimTwist += (desired - this.aimTwist) * twistAlpha;
    if (!Number.isFinite(this.aimTwist)) this.aimTwist = 0;

    if (Math.abs(this.aimTwist) > 1e-4 && this.twistBones.length > 0) {
      this.saveOverlayBase();
      this.syncMatricesOnce();
      this.syncSpineChain();
      for (const { bone, share } of this.twistBones) {
        this.twistAboutUp(bone, this.aimTwist * share);
      }
      this.syncArmAncestors();
    }
  }

  /** Recompute the torso spine→neck→head chain in parent→child order (O(1), 6 matrix multiplies). */
  private syncSpineChain(): void {
    const b = this.rigBones;
    if (b.hips !== null) this.updateBoneMatrixWorld(b.hips);
    if (b.spine !== null) this.updateBoneMatrixWorld(b.spine);
    if (b.spine1 !== null) this.updateBoneMatrixWorld(b.spine1);
    if (b.spine2 !== null) this.updateBoneMatrixWorld(b.spine2);
    if (b.neck !== null) this.updateBoneMatrixWorld(b.neck);
    if (b.head !== null) this.updateBoneMatrixWorld(b.head);
  }

  /**
   * Rotate a bone by `angle` about an arbitrary world-space unit axis, expressed in its parent frame.
   * Refreshes `bone.matrixWorld` from its fresh parent BEFORE reading (so parent rotations accumulate
   * instead of being cancelled), and again AFTER writing (so child bones read the updated pose).
   */
  private rotateBoneAboutAxis(bone: THREE.Object3D | null, axis: THREE.Vector3, angle: number): void {
    if (bone === null || !Number.isFinite(angle) || Math.abs(angle) < 1e-4) return;
    if (bone.parent !== null) this.updateBoneMatrixWorld(bone);
    bone.matrixWorld.decompose(this.vDecompPos, this.qWorld, this.vDecompScale);
    this.qDelta.setFromAxisAngle(axis, angle);
    this.qWorld.premultiply(this.qDelta);
    if (bone.parent !== null) {
      bone.parent.matrixWorld.decompose(this.vDecompPos, this.qParent, this.vDecompScale);
      this.qParent.invert();
      this.qWorld.premultiply(this.qParent);
    }
    bone.quaternion.copy(this.qWorld);
    this.updateBoneMatrixWorld(bone);
  }

  /**
   * Articulated PUBG-style stances applied directly to skeleton bones in world-axis space:
   * - Crouch: balanced knee/hip flexion with soles flat on the floor + athletic forward torso + level head.
   * - Prone: body horizontal on belly + slight arch lifting chest + head up + braced elbows forward + flat legs/boots.
   * - Tactical lean: upper spine tilts laterally matching camera lean (`+1` = right, `-1` = left).
   * - Sprint / vault: subtle forward athletic lean.
   * Right-hand rule around `vRightAxis` (+X at yaw 0): positive pitches downward bones forward (-Z)
   * and upward bones backward (+Z); negative pitches downward bones back (+Z) and upward bones forward (-Z).
   */
  private applySkeletalStance(vaulting: boolean, speed: number, armsOccupied: boolean): void {
    const b = this.rigBones;
    const c = this.hasCrouchClips ? 0 : Math.min(1, this.crouchBlend) * (1 - this.proneBlend);
    const land = Math.min(1, this.landDipBlend) * (1 - this.proneBlend) * (1 - this.crouchBlend * 0.6);
    const prone = this.hasProneClip ? 0 : this.proneBlend;
    const sprint = this.sprintBlend * (1 - this.proneBlend);
    const lean = this.leanBlend * (1 - this.proneBlend);
    const hasArticulation =
      c > 0.005 ||
      land > 0.005 ||
      prone > 0.005 ||
      sprint > 0.005 ||
      Math.abs(lean) > 0.005 ||
      Math.abs(this.bankX) > 0.02 ||
      Math.abs(this.bankZ) > 0.02 ||
      vaulting;
    if (!hasArticulation) return;

    this.saveOverlayBase();
    this.syncMatricesOnce();

    // Balanced athletic crouch + landing knee bend (strictly matched to hip drop so boots stay planted flat).
    const knee = Math.min(1, c + land * 0.55);
    if (knee > 0.005) {
      const thighL = (0.92 * c + 0.52 * land);
      const thighR = (0.86 * c + 0.52 * land);
      const shinL = (-1.58 * c - 0.98 * land);
      const shinR = (-1.52 * c - 0.98 * land);
      this.rotateBoneAboutAxis(b.leftUpLeg, this.vRightAxis, thighL);
      this.rotateBoneAboutAxis(b.leftLeg, this.vRightAxis, shinL);
      this.rotateBoneAboutAxis(b.leftFoot, this.vRightAxis, -(thighL + shinL));
      this.rotateBoneAboutAxis(b.rightUpLeg, this.vRightAxis, thighR);
      this.rotateBoneAboutAxis(b.rightLeg, this.vRightAxis, shinR);
      this.rotateBoneAboutAxis(b.rightFoot, this.vRightAxis, -(thighR + shinR));
      this.rotateBoneAboutAxis(b.spine, this.vRightAxis, -0.24 * knee);
      this.rotateBoneAboutAxis(b.spine1, this.vRightAxis, -0.12 * knee);
      this.syncSpineChain();
      this.rotateBoneAboutAxis(b.neck, this.vRightAxis, 0.22 * knee);
      this.rotateBoneAboutAxis(b.head, this.vRightAxis, 0.14 * knee);
    }

    // Prone belly-crawl: horizontal hips, arched chest, head looking ahead, legs/boots flat on floor,
    // and elbows braced forward (suppressed on arms when carrying/aiming so IK owns them cleanly).
    if (prone > 0.005) {
      const moveWeight = Math.min(Math.max((speed - 0.08) / 0.8, 0), 1);
      const crawl = Math.sin(this.gait.phase * 2) * 0.1 * prone * moveWeight;
      this.rotateBoneAboutAxis(b.hips, this.vRightAxis, -1.46 * prone);
      // Legs trail straight behind along floor without dipping heels/toes underground.
      this.rotateBoneAboutAxis(b.leftUpLeg, this.vRightAxis, (0.04 + crawl) * prone);
      this.rotateBoneAboutAxis(b.leftLeg, this.vRightAxis, -0.12 * prone);
      this.rotateBoneAboutAxis(b.leftFoot, this.vRightAxis, 0.08 * prone);
      this.rotateBoneAboutAxis(b.rightUpLeg, this.vRightAxis, (0.04 - crawl) * prone);
      this.rotateBoneAboutAxis(b.rightLeg, this.vRightAxis, -0.12 * prone);
      this.rotateBoneAboutAxis(b.rightFoot, this.vRightAxis, 0.08 * prone);
      // Update spine chain in strict parent→child order so every segment sees the true rotated parent.
      this.rotateBoneAboutAxis(b.spine, this.vRightAxis, 0.16 * prone);
      this.rotateBoneAboutAxis(b.spine1, this.vRightAxis, 0.2 * prone);
      this.rotateBoneAboutAxis(b.spine2, this.vRightAxis, 0.16 * prone);
      this.rotateBoneAboutAxis(b.neck, this.vRightAxis, 0.4 * prone);
      this.rotateBoneAboutAxis(b.head, this.vRightAxis, 0.34 * prone);
      if (!armsOccupied) {
        // Refresh clavicle/shoulder parents so arms inherit the arched chest pitch before bracing.
        if (b.leftArm !== null && b.leftArm.parent !== null && b.leftArm.parent !== b.spine2) {
          this.updateBoneMatrixWorld(b.leftArm.parent);
        }
        if (b.rightArm !== null && b.rightArm.parent !== null && b.rightArm.parent !== b.spine2) {
          this.updateBoneMatrixWorld(b.rightArm.parent);
        }
        this.rotateBoneAboutAxis(b.leftArm, this.vRightAxis, 1.12 * prone);
        this.rotateBoneAboutAxis(b.leftArm, this.vForwardAxis, 0.28 * prone);
        this.rotateBoneAboutAxis(b.leftForeArm, this.vRightAxis, 0.52 * prone);
        this.rotateBoneAboutAxis(b.rightArm, this.vRightAxis, 1.12 * prone);
        this.rotateBoneAboutAxis(b.rightArm, this.vForwardAxis, -0.28 * prone);
        this.rotateBoneAboutAxis(b.rightForeArm, this.vRightAxis, 0.52 * prone);
      }
    }

    // Sprint / vault forward torso lean (modest `0.05` extra on top of `sprint.glb`'s authored lean)
    // + subtle velocity banking on acceleration / sharp cuts.
    const fwdLean = sprint * SPRINT_EXTRA_LEAN + (vaulting ? 0.32 : 0) + this.bankZ * 0.06 * (1 - this.proneBlend);
    if (Math.abs(fwdLean) > 0.005) {
      this.rotateBoneAboutAxis(b.spine, this.vRightAxis, -fwdLean * 0.55);
      this.rotateBoneAboutAxis(b.spine1, this.vRightAxis, -fwdLean * 0.45);
      this.syncSpineChain();
      this.rotateBoneAboutAxis(b.head, this.vRightAxis, fwdLean * 0.65);
    }

    // Tactical lean (Q = -1 left, E = +1 right) + subtle lateral acceleration bank.
    const totalLean = lean + this.bankX * 0.22 * (1 - this.proneBlend);
    if (Math.abs(totalLean) > 0.005) {
      this.rotateBoneAboutAxis(b.spine, this.vForwardAxis, totalLean * 0.14);
      this.rotateBoneAboutAxis(b.spine1, this.vForwardAxis, totalLean * 0.17);
      this.rotateBoneAboutAxis(b.spine2, this.vForwardAxis, totalLean * 0.11);
      this.syncSpineChain();
      this.rotateBoneAboutAxis(b.head, this.vForwardAxis, -totalLean * 0.18);
    }
  }

  /** Rotate a bone by `angle` about the world up axis, expressed back in its parent's frame. */
  private twistAboutUp(bone: THREE.Object3D, angle: number): void {
    if (!Number.isFinite(angle) || Math.abs(angle) < 1e-6) return;
    if (bone.parent !== null) this.updateBoneMatrixWorld(bone);
    bone.matrixWorld.decompose(this.vDecompPos, this.qWorld, this.vDecompScale);
    this.qDelta.setFromAxisAngle(this.vUp, angle);
    this.qWorld.premultiply(this.qDelta);
    const parent = bone.parent;
    if (parent === null) {
      bone.quaternion.copy(this.qWorld);
      this.updateBoneMatrixWorld(bone);
      return;
    }
    parent.matrixWorld.decompose(this.vDecompPos, this.qParent, this.vDecompScale);
    bone.quaternion.copy(this.qParent.invert()).multiply(this.qWorld);
    this.updateBoneMatrixWorld(bone);
  }

  /**
   * Rotate one bone so its current direction becomes `desired` (both unit, world space), blended
   * from the clip's own pose by `blend`. Convention-free: the shortest-arc rotation is applied to
   * the bone's world orientation and converted back into its parent's space, so no bone axis of the
   * imported rig has to be known.
   */
  private rotateBoneWorld(
    bone: THREE.Object3D,
    current: THREE.Vector3,
    desired: THREE.Vector3,
    blend: number
  ): void {
    const currentLen = Math.hypot(current.x, current.y, current.z);
    const desiredLen = Math.hypot(desired.x, desired.y, desired.z);
    if (
      !Number.isFinite(currentLen) || currentLen < MIN_AXIS ||
      !Number.isFinite(desiredLen) || desiredLen < MIN_AXIS
    ) return;
    this.qDelta.setFromUnitVectors(current, desired);
    if (blend >= 1) this.qBlend.copy(this.qDelta);
    else this.qBlend.identity().slerp(this.qDelta, Math.max(blend, 0));

    bone.matrixWorld.decompose(this.vDecompPos, this.qWorld, this.vDecompScale);
    this.qWorld.premultiply(this.qBlend);
    const parent = bone.parent;
    if (parent === null) {
      bone.quaternion.copy(this.qWorld);
      return;
    }
    parent.matrixWorld.decompose(this.vDecompPos, this.qParent, this.vDecompScale);
    bone.quaternion.copy(this.qParent.invert()).multiply(this.qWorld);
  }

  /** Reset frame-to-frame rotational carry state on hide/teleport. */
  private resetRotationState(): void {
    this.elbowPoleLeft.reset();
    this.elbowPoleRight.reset();
    this.wristReadyLeft = false;
    this.wristReadyRight = false;
    this.wristRollSpringLeft.value = 0;
    this.wristRollSpringLeft.velocity = 0;
    this.wristRollSpringRight.value = 0;
    this.wristRollSpringRight.velocity = 0;
    this.clavicleProtractSpring.value = 0;
    this.clavicleProtractSpring.velocity = 0;
    this.hasLastWeaponWorldQuat = false;
    this.hasPrevWeaponAimYaw = false;
    this.hasPrevChestYaw = false;
    this.pelvisBobPrimed = false;
    this.turnLeftActive = false;
    this.turnRightActive = false;
    this.pickUpActive = false;
    this.handPoseDriver.reset('relaxed');
  }

  /**
   * Detect up to 30 deforming finger bones (`thumb/index/middle/ring/pinky_01..03_l/r` or Mixamo
   * equivalents), capture each bone's measured rest quaternion, and self-verify local flexion
   * sign against the hand's measured palm normal so every digit curls INTO the palm on both L & R.
   */
  private buildFingerRig(
    bones: readonly THREE.Bone[],
    arms: { readonly left: ArmChain; readonly right: ArmChain } | null
  ): { rig: DualFingerRig; count: number } {
    this.object.updateMatrixWorld(true);
    let count = 0;
    const makeHand = (side: 'left' | 'right'): HandFingerRig => {
      const chain = arms === null ? null : side === 'left' ? arms.left : arms.right;
      let palmWorld: THREE.Vector3 | null = null;
      if (chain !== null) {
        chain.wrist.matrixWorld.decompose(this.vDecompPos, this.qWorld, this.vDecompScale);
        palmWorld = chain.palmLocal.clone().applyQuaternion(this.qWorld).normalize();
      }
      const handRig = {} as HandFingerRig;
      for (const finger of FINGER_NAMES) {
        const aliases = FINGER_BONE_ALIASES[side][finger];
        const found: Array<THREE.Bone | null> = [
          findBone(bones, aliases[0]),
          findBone(bones, aliases[1]),
          findBone(bones, aliases[2])
        ];
        const entries: Array<FingerBoneEntry | null> = [null, null, null];
        let prevCurlAxis: THREE.Vector3 | null = null;
        for (let i = 0; i < 3; i += 1) {
          const bone = found[i]!;
          if (bone === null) continue;
          count += 1;
          const restQuat = bone.quaternion.clone();
          // Default glTF/Mesh2Motion flexion curls into palm around local +X.
          // When palm normal and a child phalanx are present, project the exact world hinge axis
          // `(seg × palmWorld)` into the bone's local rest frame so ±90° rest Y-rolls on `*_01_*`
          // and angled thumb CMC axes always curl straight into the palm on BOTH hands.
          const curlAxis = new THREE.Vector3(1, 0, 0);
          const child = i < 2 ? (found[i + 1] ?? null) : null;
          if (palmWorld !== null && child !== null) {
            const p0 = bone.getWorldPosition(this.vWrist);
            const p1 = child.getWorldPosition(this.vHandTip);
            const seg = this.vDir.subVectors(p1, p0);
            if (seg.lengthSq() > MIN_AXIS * MIN_AXIS) {
              seg.normalize();
              const desiredAxisWorld = this.vFore.crossVectors(seg, palmWorld);
              if (desiredAxisWorld.lengthSq() > MIN_AXIS * MIN_AXIS) {
                desiredAxisWorld.normalize();
                bone.matrixWorld.decompose(this.vDecompPos, this.qWorld, this.vDecompScale);
                curlAxis
                  .copy(desiredAxisWorld)
                  .applyQuaternion(this.qWorld.invert())
                  .normalize();
                prevCurlAxis = curlAxis.clone();
              }
            }
          } else if (prevCurlAxis !== null) {
            curlAxis.copy(prevCurlAxis);
          }
          const abdAxis =
            finger === 'thumb' && i === 0
              ? new THREE.Vector3(0, 0, side === 'left' ? -1 : 1)
              : null;
          entries[i] = { bone, restQuat, curlAxis, abdAxis };
        }
        handRig[finger] = entries;
      }
      return handRig;
    };
    return { rig: { left: makeHand('left'), right: makeHand('right') }, count };
  }

  /**
   * Drive `HandPoseDriver` every visible frame and apply all 30 rest-relative finger curls when a
   * full articulated hand skeleton is loaded. Also records `fingerCurlL`/`fingerCurlR` facts
   * (index/middle/ring/pinky MCP flexion in rad) for live telemetry verification.
   */
  private stepHandPose(
    state: CharacterUpdate,
    action: HandActionKind,
    holding: boolean,
    ikGripping: boolean,
    meleeOn: boolean,
    dt: number
  ): void {
    const hi = this.handPoseInput;
    hi.action = holding && action === 'none' ? 'carry' : action;
    hi.actionProgress =
      state.handActionProgress !== undefined && Number.isFinite(state.handActionProgress)
        ? state.handActionProgress
        : 0;
    hi.partShape = state.heldShape;
    if (state.heldHalfExtents !== undefined) {
      const he = state.heldHalfExtents;
      hi.gripRadius = Math.max(0.02, Math.min(Math.max(he.x, 0), Math.max(he.z, 0)));
      hi.loadFactor = Math.min(2, Math.max(0.4, (he.x + he.y + he.z) * 2.5));
    } else {
      hi.gripRadius = undefined;
      hi.loadFactor = 1;
    }
    hi.weaponEquipped = !holding && (ikGripping || meleeOn);
    hi.weaponId =
      state.weaponId !== undefined
        ? state.weaponId
        : this.activeWeaponObj?.name || (this.activeWeaponIsPistol ? 'weapon/pistol' : 'weapon/rifle');
    hi.triggerPull =
      state.triggerPull !== undefined && Number.isFinite(state.triggerPull)
        ? state.triggerPull
        : state.firing === true
          ? 1
          : 0;
    hi.lowReady = this.lowReadyBlend > 0.35 && state.firing !== true;
    hi.firing = state.firing === true;
    hi.reloading = state.reloading === true;

    this.handPoseDriver.update(hi, dt, this.dualHandPose);

    // Record MCP flexion (index, middle, ring, pinky) in rad for `CharacterFacts`.
    const lp = this.dualHandPose.left;
    const rp = this.dualHandPose.right;
    this.fingerCurlOutL[0] = lp.index.mcp;
    this.fingerCurlOutL[1] = lp.middle.mcp;
    this.fingerCurlOutL[2] = lp.ring.mcp;
    this.fingerCurlOutL[3] = lp.pinky.mcp;
    this.fingerCurlOutR[0] = rp.index.mcp;
    this.fingerCurlOutR[1] = rp.middle.mcp;
    this.fingerCurlOutR[2] = rp.ring.mcp;
    this.fingerCurlOutR[3] = rp.pinky.mcp;

    // On minimal synthetic test rigs (< 20 matched phalanx bones), let explicit upper-body clip
    // tracks keep driving individual finger bones while still publishing `fingerCurlL/R` facts.
    if (this.fingerBoneCount < FULL_HAND_RIG_MIN_BONES) return;

    this.saveOverlayBase();
    this.applyHandFingerPose(this.fingerRig.left, lp);
    this.applyHandFingerPose(this.fingerRig.right, rp);
  }

  private applyHandFingerPose(rig: HandFingerRig, pose: Readonly<HandFingerPose>): void {
    for (const finger of FINGER_NAMES) {
      const entries = rig[finger];
      const digit = pose[finger];
      const angles = [digit.mcp, digit.pip, digit.dip] as const;
      for (let i = 0; i < 3; i += 1) {
        const entry = entries[i] ?? null;
        if (entry === null) continue;
        // Apply curl relative to the measured bind-pose rest quaternion so ±90° rest Y-rolls
        // on `*_01_*` never twist or invert finger curling.
        this.qFingerDelta.setFromAxisAngle(entry.curlAxis, angles[i]!);
        entry.bone.quaternion.copy(entry.restQuat).multiply(this.qFingerDelta);
        if (entry.abdAxis !== null && pose.thumbAbduction > 1e-4) {
          this.qFingerAbd.setFromAxisAngle(entry.abdAxis, pose.thumbAbduction);
          entry.bone.quaternion.multiply(this.qFingerAbd);
        }
      }
    }
  }

  /**
   * Apply Chou's swing-twist decomposition along the forearm longitudinal axis and clamp
   * wrist/forearm pronation-supination twist to `[-1.40, +1.57] rad` so extreme angles never
   * candy-wrapper the forearm cuff. Zero allocations.
   */
  private clampForearmTwist(chain: ArmChain): void {
    const restQuat = chain.restWristQuat;
    const axis = chain.forearmAxisLocal;
    if (restQuat === undefined || axis === undefined) return;
    this.qRestInv.copy(restQuat).invert();
    this.qForeRel.copy(chain.wrist.quaternion).multiply(this.qRestInv);
    const twistAngle = decomposeSwingTwist(
      this.qForeRel,
      axis,
      this.qSwingOut,
      this.qTwistOut
    );
    const clamped = clampTwistAngle(
      twistAngle,
      FOREARM_PRONATION_LIMIT,
      FOREARM_SUPINATION_LIMIT
    );
    if (Math.abs(twistAngle - clamped) <= 1e-4) return;
    this.qForeClamped.setFromAxisAngle(axis, clamped);
    chain.wrist.quaternion
      .set(this.qSwingOut.x, this.qSwingOut.y, this.qSwingOut.z, this.qSwingOut.w)
      .multiply(this.qForeClamped)
      .multiply(restQuat);
    this.updateBoneMatrixWorld(chain.wrist);
    if (chain.fingers !== null) this.updateBoneMatrixWorld(chain.fingers);
  }
}

/** Unit direction from `from` to `to`, or undefined when they coincide (no axis to report). */
function directionBetween(
  from: THREE.Vector3,
  to: THREE.Vector3
): { readonly x: number; readonly y: number; readonly z: number } | undefined {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const dz = to.z - from.z;
  const length = Math.hypot(dx, dy, dz);
  if (!(length > 1e-5)) return undefined;
  return { x: dx / length, y: dy / length, z: dz / length };
}

/** Normalise in place; a degenerate or non-finite vector becomes +Z so a solve can never write a NaN bone. */
function unitInto(vector: THREE.Vector3): THREE.Vector3 {
  const length = Math.hypot(vector.x, vector.y, vector.z);
  return Number.isFinite(length) && length > MIN_AXIS
    ? vector.set(vector.x / length, vector.y / length, vector.z / length)
    : vector.set(0, 0, 1);
}
