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

import {
  clipFraction,
  createClipWeights,
  sampleClipWeights,
  type ClipWeights
} from '../core/character-clips.ts';
import { GaitDriver } from '../core/character-pose.ts';
import {
  CARRY_HAND_SPREAD,
  DEFAULT_TORSO_CLEARANCE,
  ElbowPole,
  MAX_AIM_TWIST,
  aimYawOf,
  clampGripTarget,
  clampOutsideTorso,
  clampTurnDirection,
  clampTwist,
  splitGrip,
  type GripPoint
} from '../core/arm-ik.ts';
import type { Vec3 } from '../core/vec3.ts';
import type { CharacterFacts } from '../ports/render-port.ts';
import type { CharacterUpdate, PlayerBody } from './character-rig.ts';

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
 * Measured from `assets/characters/hazmat.glb`: `spine_03` back mount sits snug at `-0.115 m` `-Z`
 * (pulled in from `-0.155 m` so packs & slung ARs sit flush during prone crawl without clipping torso);
 * right hip sits at `-X` on `pelvis` (avoids `thigh_r` swing wobble).
 * Sockets apply `1 / modelScale` so attached packs/weapons render at exact real-world meter sizes.
 * Weapon GLBs have muzzle along `+Z`, top rail `+Y`, flat side `±X`, grip pivot `(0, 0, 0)`:
 * - `primary1` Euler `[-π/2, +0.42, +π/2]` -> muzzle `[+0.41, +0.91, 0]` (up-left), side `[0,0,-1]`.
 * - `primary2` Euler `[-π/2, -0.42, -π/2]` -> muzzle `[-0.41, +0.91, 0]` (up-right), side `[0,0,+1]`.
 */
const BACKPACK_MOUNT_Z = -0.115;
const SLING_CLEARANCE_Z = 0.04;
const SLING_STACK_GAP_Z = 0.025;

export const CHARACTER_SOCKET_SPECS: Readonly<Record<CharacterSocketName, SocketSpec>> = {
  backpack: {
    bones: ['spine_03', 'spine2', 'spine_02', 'spine1'],
    // Backpack GLBs (modeler-gear): flat rear pad at glTF max.z = 0, pack extends along -Z
    // (0.136 / 0.188 / 0.226 m for Lv1/2/3). Rotation [0,0,0] matches hazmat.glb's +Z forward frame.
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
    offset: [-0.22, -0.04, 0.02],
    rotation: [0.15, Math.PI, 0]
  },
  hand: {
    bones: ['hand_r', 'righthand'],
    offset: [0, 0.05, 0.03],
    rotation: [0, Math.PI / 2, -Math.PI / 2]
  }
};

function disableSubtreeFrustumCulling(root: THREE.Object3D): void {
  root.traverse((node) => {
    if (node instanceof THREE.Mesh) node.frustumCulled = false;
  });
}

interface ArmChain {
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
}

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

  private readonly skinned: readonly THREE.SkinnedMesh[];
  private readonly mixer: THREE.AnimationMixer | null;
  private readonly idleAction: THREE.AnimationAction | null;
  private readonly walkAction: THREE.AnimationAction | null;
  private readonly runAction: THREE.AnimationAction | null;
  private readonly crouchIdleAction: THREE.AnimationAction | null;
  private readonly crouchWalkAction: THREE.AnimationAction | null;
  private readonly crawlAction: THREE.AnimationAction | null;
  private readonly walkCarryAction: THREE.AnimationAction | null;
  private readonly walkDuration: number;
  private readonly runDuration: number;
  private readonly crouchWalkDuration: number;
  private readonly crawlDuration: number;
  private readonly walkCarryDuration: number;
  private readonly hasCrouchClips: boolean;
  private readonly hasProneClip: boolean;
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
  private readonly previousPosition = new THREE.Vector3();
  private readonly lastHold = new THREE.Vector3();
  private first = true;
  private disposed = false;
  private hasLastHold = false;
  private lastHolding = false;
  private carryBlend = 0;
  private carryClipBlend = 0;
  private weaponBlend = 0;
  private overlaysDirty = false;
  private overlaysSavedThisFrame = false;
  /** The bones that carry the torso twist toward the aim (empty when the rig has no spine chain). */
  private readonly twistBones: ReadonlyArray<{ bone: THREE.Object3D; share: number }>;
  /** Real skeletal bones for crouch, prone, lean, sprint, and landing articulation (zero root tipping/squash). */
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
  /** Saved pre-overlay quaternions for bones modified by stance/twist/IK overlays (avoids clobbering stationary clips back to bind pose when Three.js PropertyMixer skips unchanged tracks). */
  private readonly overlayRestQuats: ReadonlyArray<{ bone: THREE.Bone; quat: THREE.Quaternion }>;
  private readonly bodyHeight: number;
  private readonly vRightAxis = new THREE.Vector3(1, 0, 0);
  private readonly vForwardAxis = new THREE.Vector3(0, 0, -1);
  private matricesUpdatedThisFrame = false;
  /** Smoothed twist, radians in character-space yaw. */
  private aimTwist = 0;
  /** v2.0.0 PUBG-style smoothed stance overlays. */
  private crouchBlend = 0;
  private proneBlend = 0;
  private leanBlend = 0;
  private sprintBlend = 0;
  private landDipBlend = 0;
  /** The character's world right axis, from the *game* facing yaw (not the model's own offset). */
  private bodyRightX = 1;
  private bodyRightZ = 0;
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
  private readonly vUp = new THREE.Vector3(0, 1, 0);
  private readonly qDelta = new THREE.Quaternion();
  private readonly qBlend = new THREE.Quaternion();
  private readonly qWorld = new THREE.Quaternion();
  private readonly qParent = new THREE.Quaternion();
  private readonly vDecompPos = new THREE.Vector3();
  private readonly vDecompScale = new THREE.Vector3();
  private readonly vInward = new THREE.Vector3();
  /** Clamped grip point (a Vector3 is structurally a GripPoint). */
  private readonly vClamped = new THREE.Vector3();
  private readonly vPreferred = new THREE.Vector3();
  private readonly vPoleOut = new THREE.Vector3();

  constructor(scene: THREE.Object3D, animations: readonly THREE.AnimationClip[], height: number) {
    this.bodyHeight = Number.isFinite(height) && height > 0.1 ? height : PLAYER_BODY_HEIGHT;
    this.object.add(scene);

    // 1. Measure the model instead of trusting it: scale it to the project's body height and drop
    //    its feet onto the player's own position (glTF units are metres by spec, rarely by practice).
    const bounds = new THREE.Box3().setFromObject(scene);
    const rawHeight = bounds.max.y - bounds.min.y;
    const scale = Number.isFinite(rawHeight) && rawHeight > 0.1 ? height / rawHeight : 1;
    scene.scale.multiplyScalar(scale);
    scene.position.y -= bounds.min.y * scale;

    // 2. The skinned meshes: never culled (bind-pose bounds do not follow the animation) and part of
    //    the scene's shadows, like every other body in the level.
    const skinned: THREE.SkinnedMesh[] = [];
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

    // 4. The clips: match specialised clips (crouch/crawl/carry) before plain idle/walk/run so
    //    `Crouch_Idle` never shadows `Idle_Subtle` and `Walk_Carry` never shadows `Walk`.
    const findClip = (predicate: (name: string) => boolean): THREE.AnimationClip | null =>
      animations.find((clip) => predicate(normalizedName(clip.name ?? ''))) ?? null;
    const crouchIdleClip = findClip((n) => n.includes('crouch') && n.includes('idle'));
    const crouchWalkClip = findClip((n) => n.includes('crouch') && n.includes('walk'));
    const crawlClip = findClip((n) => n.includes('crawl') || n.includes('prone'));
    const walkCarryClip = findClip((n) => n.includes('walk') && n.includes('carry'));
    const idleClip = findClip((n) => n.includes('idle') && !n.includes('crouch') && !n.includes('prone'));
    const walkClip = findClip((n) => n.includes('walk') && !n.includes('crouch') && !n.includes('carry'));
    const runClip = findClip((n) => n.includes('sprint') || n.includes('run'));
    this.walkDuration = walkClip?.duration ?? 1;
    this.runDuration = runClip?.duration ?? 1;
    this.crouchWalkDuration = crouchWalkClip?.duration ?? 1;
    this.crawlDuration = crawlClip?.duration ?? 1;
    this.walkCarryDuration = walkCarryClip?.duration ?? 1;
    this.mixer = animations.length > 0 ? new THREE.AnimationMixer(scene) : null;
    if (this.mixer === null) {
      this.idleAction = null;
      this.walkAction = null;
      this.runAction = null;
      this.crouchIdleAction = null;
      this.crouchWalkAction = null;
      this.crawlAction = null;
      this.walkCarryAction = null;
    } else {
      // Stride clips are driven from the distance-based gait phase so feet never slide;
      // breathing/crouch-idle keep their own time scale.
      this.idleAction = this.mount(this.mixer, idleClip, 1);
      this.walkAction = this.mount(this.mixer, walkClip, 0);
      this.runAction = this.mount(this.mixer, runClip, 0);
      this.crouchIdleAction = this.mount(this.mixer, crouchIdleClip, 1);
      this.crouchWalkAction = this.mount(this.mixer, crouchWalkClip, 0);
      this.crawlAction = this.mount(this.mixer, crawlClip, 0);
      this.walkCarryAction = this.mount(this.mixer, walkCarryClip, 0);
    }
    this.hasCrouchClips = this.crouchIdleAction !== null || this.crouchWalkAction !== null;
    this.hasProneClip = this.crawlAction !== null;

    // 5. The carry IK chain (supports both Mixamo and Mesh2Motion UE-style bone names).
    const left = this.arm(
      bones,
      ['leftarm', 'leftupperarm', 'upperarm_l'],
      ['leftforearm', 'leftlowerarm', 'lowerarm_l'],
      ['lefthand', 'hand_l'],
      ['lefthandmiddle1', 'lefthandindex1', 'middle_01_l', 'index_01_l']
    );
    const right = this.arm(
      bones,
      ['rightarm', 'rightupperarm', 'upperarm_r'],
      ['rightforearm', 'rightlowerarm', 'lowerarm_r'],
      ['righthand', 'hand_r'],
      ['righthandmiddle1', 'righthandindex1', 'middle_01_r', 'index_01_r']
    );
    this.arms = left === null || right === null ? null : { left, right };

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
    return names;
  }

  update(state: CharacterUpdate): void {
    const position = state.position;
    const px = Number.isFinite(position.x) ? position.x : 0;
    const py = Number.isFinite(position.y) ? position.y : 0;
    const pz = Number.isFinite(position.z) ? position.z : 0;
    let moved = 0;
    if (!this.first) {
      const distance = Math.hypot(
        px - this.previousPosition.x,
        py - this.previousPosition.y,
        pz - this.previousPosition.z
      );
      // A teleport must not spin the legs; only an honest stride advances the gait.
      if (Number.isFinite(distance) && distance < MAX_STRIDE_DELTA) moved = distance;
    }
    this.previousPosition.set(px, py, pz);
    this.first = false;

    const dt = Number.isFinite(state.dt) ? Math.min(Math.max(state.dt, 0), 0.25) : 0;
    const speed = Number.isFinite(state.speed) ? state.speed : 0;
    const runSpeed = Number.isFinite(state.runSpeed) && state.runSpeed > 0 ? state.runSpeed : 4.2;
    const walkSpeed =
      Number.isFinite(state.walkSpeed) && state.walkSpeed > 0 ? state.walkSpeed : 1.8;
    const speedFactor = Math.min(Math.max(speed, 0), runSpeed) / runSpeed;

    // Real skeletal articulation — root stays strictly upright at unit scale (never squashed/tipped).
    const facingYaw = Number.isFinite(state.facingYaw) ? state.facingYaw : 0;
    const rate = dt > 0 ? 1 - Math.exp(-11 * dt) : 1;
    this.crouchBlend += ((state.crouched ? 1 : 0) - this.crouchBlend) * rate;
    this.proneBlend += ((state.prone ? 1 : 0) - this.proneBlend) * rate;
    const leanGoal = state.lean !== undefined && Number.isFinite(state.lean) ? Math.max(-1, Math.min(1, state.lean)) : 0;
    this.leanBlend += (leanGoal - this.leanBlend) * rate;
    this.sprintBlend += ((state.sprinting ? 1 : 0) - this.sprintBlend) * rate;
    const dipGoal = state.landDip !== undefined && Number.isFinite(state.landDip) ? Math.max(0, Math.min(1, state.landDip)) : 0;
    this.landDipBlend += (dipGoal - this.landDipBlend) * (dt > 0 ? 1 - Math.exp(-18 * dt) : 1);

    // Reset cached matrix flag: `this.object.updateMatrixWorld(true)` runs AT MOST ONCE per frame.
    this.matricesUpdatedThisFrame = false;

    // Keep feet planted & belly grounded: when real authored crouch/crawl clips are loaded, they
    // already bake exact pelvis height on the floor — only drop the root for legacy fallback rigs.
    const heightScale = this.bodyHeight / 1.8;
    const crouchWeight = this.hasCrouchClips ? 0 : Math.min(1, this.crouchBlend) * (1 - this.proneBlend);
    const landWeight = Math.min(1, this.landDipBlend) * (1 - this.proneBlend) * (1 - this.crouchBlend * 0.6);
    const kneeBendDrop = (crouchWeight * 0.255 + landWeight * 0.12) * heightScale;
    const proneDrop = this.hasProneClip ? 0 : this.proneBlend * 0.84 * heightScale;
    this.object.position.set(px, py - Math.max(kneeBendDrop, proneDrop), pz);
    this.object.rotation.set(0, facingYaw + this.yawOffset, 0);
    this.object.scale.set(1, 1, 1);
    // The *game's* lateral and forward axes (independent of the model's authored facing).
    this.bodyRightX = Math.cos(facingYaw);
    this.bodyRightZ = -Math.sin(facingYaw);
    this.vRightAxis.set(this.bodyRightX, 0, this.bodyRightZ);
    this.vForwardAxis.set(-Math.sin(facingYaw), 0, -Math.cos(facingYaw));

    // Distance-driven gait keeps feet planted across stand, crouch-walk, carry-walk, and crawl.
    this.gait.advance(moved, dt, speedFactor);
    const fraction = clipFraction(this.gait.phase);
    sampleClipWeights(speed, walkSpeed, runSpeed, this.weights);

    const proneMask = this.hasProneClip ? Math.min(1, Math.max(this.proneBlend, 0)) : 0;
    const crouchMask = this.hasCrouchClips
      ? Math.min(1, Math.max(this.crouchBlend, 0)) * (1 - proneMask)
      : 0;
    const standMask = Math.max(0, 1 - crouchMask - proneMask);

    this.carryClipBlend += ((state.carrying ? 1 : 0) - this.carryClipBlend) * rate;
    const carryGait = this.walkCarryAction !== null ? this.carryClipBlend : 0;

    // A clip the file does not carry hands its share to idle so the bind pose never leaks through.
    let idleWeight = this.weights.idle * standMask;
    if (this.walkAction !== null) {
      this.walkAction.setEffectiveWeight(this.weights.walk * standMask * (1 - carryGait));
      this.walkAction.time = fraction * this.walkDuration;
    } else {
      idleWeight += this.weights.walk * standMask * (1 - carryGait);
    }
    if (this.walkCarryAction !== null) {
      this.walkCarryAction.setEffectiveWeight(this.weights.walk * standMask * carryGait);
      this.walkCarryAction.time = fraction * this.walkCarryDuration;
    }
    if (this.runAction !== null) {
      this.runAction.setEffectiveWeight(this.weights.run * standMask);
      this.runAction.time = fraction * this.runDuration;
    } else {
      idleWeight += this.weights.run * standMask;
    }
    this.idleAction?.setEffectiveWeight(idleWeight);

    if (this.hasCrouchClips) {
      const moveFrac = Math.min(Math.max(speed / Math.max(walkSpeed * 0.55, 0.25), 0), 1);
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
    if (this.crawlAction !== null) {
      this.crawlAction.setEffectiveWeight(proneMask);
      // Only scrub crawl phase when actively moving (gait stays frozen when stationary).
      this.crawlAction.time = fraction * this.crawlDuration;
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

    // Real skeletal stance articulation *after* mixer sampling (mixer resets poses each frame, zero drift).
    const holding = state.carrying && state.holdTarget !== null;
    const gripping = !holding && state.weaponGrip !== null;
    const armsOccupied = holding || gripping;
    this.applySkeletalStance(state.vaulting === true, speed, armsOccupied);

    // Square the torso toward the aim *after* the clips and *before* the arms: the mixer owns the
    // pose, so the twist is written on top of it (and overwritten by the next clip sample, which
    // is why nothing accumulates). The shoulders the IK reads then already face the target.
    this.stepAimTwist(state, dt);

    // Carrying: the arms are solved onto the held part *after* the clips, so the authored pose
    // gives way to the grip instead of fighting it. The part is held at two points either side
    // of its centre, not both hands on one atom.
    const blendStep = dt * CARRY_BLEND_RATE;
    this.carryBlend = holding
      ? Math.min(1, this.carryBlend + blendStep)
      : Math.max(0, this.carryBlend - blendStep);
    this.weaponBlend = gripping
      ? Math.min(1, this.weaponBlend + blendStep)
      : Math.max(0, this.weaponBlend - blendStep);
    // Reset elbow planes when neither IK mode is active so re-engaging after a spin never pops.
    if (this.carryBlend === 0 && this.weaponBlend === 0) {
      this.elbowPoleLeft.reset();
      this.elbowPoleRight.reset();
    }
    if (this.carryBlend > 0 && state.holdTarget !== null && this.arms !== null) {
      this.saveOverlayBase();
      splitGrip(
        state.holdTarget,
        this.bodyRightX,
        this.bodyRightZ,
        CARRY_HAND_SPREAD,
        this.carryLeft,
        this.carryRight
      );
      this.syncMatricesOnce();
      this.aimArm(this.arms.left, this.carryLeft, 'left', this.carryBlend, dt, true);
      this.aimArm(this.arms.right, this.carryRight, 'right', this.carryBlend, dt, true);
    }
    // A drawn weapon aims each hand at its own end of the gun (rear + front) — the same
    // IK, one target per arm. Carrying wins: a held part keeps both hands.
    if (this.weaponBlend > 0 && state.weaponGrip !== null && this.arms !== null) {
      this.saveOverlayBase();
      this.syncMatricesOnce();
      this.aimArm(this.arms.left, state.weaponGrip.front, 'left', this.weaponBlend, dt, false);
      this.aimArm(this.arms.right, state.weaponGrip.rear, 'right', this.weaponBlend, dt, false);
    }
    // Facts-only snapshot of the grip (never read back into the pose).
    this.lastHolding = holding;
    if (state.holdTarget !== null) {
      this.lastHold.set(state.holdTarget.x, state.holdTarget.y, state.holdTarget.z);
      this.hasLastHold = true;
    } else {
      this.hasLastHold = false;
    }

    // A spring arm pulled inside the body would show the inside of the head.
    this.object.visible = !(
      Number.isFinite(state.cameraDistance) && state.cameraDistance < HIDE_BELOW_CAMERA_DISTANCE
    );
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
    return this.mountSocketObject(slot, obj);
  }

  /**
   * Mount or detach the currently equipped weapon on the `hand_r` socket.
   * Detaching does **not** dispose the object. Returns `true` when socket exists.
   */
  setActiveWeaponObject(obj: THREE.Object3D | null): boolean {
    return this.mountSocketObject('hand', obj);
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
      handRForward: forwardR
    };
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.mixer !== null) {
      this.mixer.stopAllAction();
      this.mixer.uncacheRoot(this.mixer.getRoot());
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
    upper: readonly string[],
    elbow: readonly string[],
    wrist: readonly string[],
    fingers: readonly string[]
  ): ArmChain | null {
    const upperBone = findBone(bones, upper);
    const elbowBone = findBone(bones, elbow);
    const wristBone = findBone(bones, wrist);
    if (upperBone === null || elbowBone === null || wristBone === null) return null;
    // Middle finger first (its knuckle is closest to the hand's long axis), then the index.
    // Names are per side, so the right arm can never read the left hand's fingers.
    return {
      upper: upperBone,
      elbow: elbowBone,
      wrist: wristBone,
      fingers: findBone(bones, fingers)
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

    // Keep the grip out of the body first, then clamp into what this arm can span (direction
    // preserved). Order matters: the torso is a fixed volume, so pushing a hand out of it and
    // *then* clamping to reach keeps the solve inside both constraints instead of trading one
    // for the other.
    clampOutsideTorso(
      this.object.position,
      this.bodyRightX,
      this.bodyRightZ,
      target,
      DEFAULT_TORSO_CLEARANCE,
      this.vSafe
    );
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

    // Elbows hang down and slightly away from the body on their own side. Carrying pulls elbows
    // slightly wider so forearms bracket the held part comfortably instead of pinching inward.
    const spread = carrying ? 0.52 : 0.4;
    const outward = side === 'left' ? -spread : spread;
    this.vPreferred.set(this.bodyRightX * outward, -1, this.bodyRightZ * outward);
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

    // Orient the hand cleanly along the forearm (angled slightly inward to cradle a carried part).
    this.orientWrist(chain, blend, dt, side, carrying);
  }

  /**
   * Turn the hand back toward the forearm's line (or slightly inward toward the part when carrying)
   * at a bounded angular rate so fingers wrap naturally instead of stabbing through or snapping.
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
    const current = unitInto(this.vUpper.subVectors(this.vHandTip, this.vWrist));
    const forearm = unitInto(this.vFore.subVectors(this.vWrist, this.vElbow));
    if (carrying) {
      // Gentle inward cup so left and right palms wrap around the sides of a held part.
      const cup = side === 'left' ? 0.24 : -0.24;
      this.vInward.set(this.bodyRightX * cup, 0.08, this.bodyRightZ * cup);
      unitInto(forearm.add(this.vInward));
    }
    if (!clampTurnDirection(current, forearm, WRIST_TURN_RATE * Math.max(dt, 0), this.vWristDir)) {
      return;
    }
    // `clampTurnDirection` already bounds the step; `blend` only eases the grip itself in.
    this.rotateBoneWorld(chain.wrist, current, this.vWristDir, blend);
    this.updateBoneMatrixWorld(chain.wrist);
    this.updateBoneMatrixWorld(chain.fingers);
  }

  /**
   * Square the torso toward the aim. The clip owns the pose, so this writes a world-space yaw onto
   * the upper spine bones *after* the mixer and *before* the arms — the next mixer sample replaces
   * it, so nothing accumulates.
   */
  private stepAimTwist(state: CharacterUpdate, dt: number): void {
    // Suppress torso yaw twist while lying flat on belly so spine stays aligned with floor.
    const uprightFactor = Math.max(0, 1 - this.proneBlend);
    let forwardX = 0;
    let forwardZ = 0;
    if (uprightFactor > 0.01) {
      if (state.weaponGrip !== null) {
        forwardX = state.weaponGrip.front.x - state.weaponGrip.rear.x;
        forwardZ = state.weaponGrip.front.z - state.weaponGrip.rear.z;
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
      desired = clampTwist(aimYawOf(localX, localZ), MAX_AIM_TWIST) * uprightFactor;
    }
    const rate = Math.abs(desired) > Math.abs(this.aimTwist) ? AIM_TWIST_RATE : AIM_TWIST_RELEASE_RATE;
    this.aimTwist += (desired - this.aimTwist) * Math.min(dt * rate, 1);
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
      c > 0.005 || land > 0.005 || prone > 0.005 || sprint > 0.005 || Math.abs(lean) > 0.005 || vaulting;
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

    // Sprint / vault forward torso lean.
    const fwdLean = sprint * 0.16 + (vaulting ? 0.32 : 0);
    if (fwdLean > 0.005) {
      this.rotateBoneAboutAxis(b.spine, this.vRightAxis, -fwdLean * 0.55);
      this.rotateBoneAboutAxis(b.spine1, this.vRightAxis, -fwdLean * 0.45);
      this.syncSpineChain();
      this.rotateBoneAboutAxis(b.head, this.vRightAxis, fwdLean * 0.65);
    }

    // Tactical lean (Q = -1 left, E = +1 right): right-hand rule around vForwardAxis (-Z at yaw 0)
    // means positive angle tilts +Y toward +X (right) and negative tilts +Y toward -X (left).
    if (Math.abs(lean) > 0.005) {
      this.rotateBoneAboutAxis(b.spine, this.vForwardAxis, lean * 0.14);
      this.rotateBoneAboutAxis(b.spine1, this.vForwardAxis, lean * 0.17);
      this.rotateBoneAboutAxis(b.spine2, this.vForwardAxis, lean * 0.11);
      this.syncSpineChain();
      this.rotateBoneAboutAxis(b.head, this.vForwardAxis, -lean * 0.18);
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
