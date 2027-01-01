/**
 * L4 ADAPTER — procedurally-built humanoid rig (ARCH §10 L4, ADR-003).
 *
 * The player character is generated, not imported: one `SkinnedMesh`, one material, nineteen
 * bones, and no texture or glTF download. That keeps the whole body at **one draw call** (plus
 * its shadow pass) and well under the 250 k triangle ceiling in `core/perf.ts`, while reading
 * as a real workshop worker — head and face, jacket, gloved hands, boots — who walks, runs,
 * jumps and carries a part in their hands.
 *
 * All motion maths lives in `core/character-pose.ts` (headless, tested). This file only maps
 * those numbers onto bones: euler angles for the body, and a basis built from the solved
 * two-bone aim for the arms while something is held. It never reads game logic and never
 * writes to it — presentation only.
 *
 * Vertex colours carry the material variation (skin, cloth, leather, brass accent) so the
 * detail costs no extra draw call.
 */

import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

import {
  CHARACTER_ANKLE_HEIGHT,
  CHARACTER_ARM,
  CHARACTER_JOINTS,
  CHARACTER_LEG,
  CHARACTER_PARENTS,
  CHARACTER_REST_OFFSETS,
  GaitDriver,
  createCharacterPose,
  sampleCharacterPose,
  solveArmAim,
  solveLegAim,
  type LimbAim,
  type CharacterJointId,
  type CharacterPose,
  type CharacterPoseInput
} from '../core/character-pose.ts';
import {
  CARRY_HAND_SPREAD,
  ElbowPole,
  MAX_AIM_TWIST,
  aimYawOf,
  chestRightFromTwist,
  clampGripTarget,
  clampTwist,
  createSpringState,
  dampSpringScalar,
  splitGrip,
  splitGripForPart,
  wrapAngle,
  type GripPoint
} from '../core/arm-ik.ts';
import type { HandActionKind, HeldPartShape } from '../core/hand-pose.ts';
import {
  createLowReadyGripOut,
  resolveSprintLowReadyGrip
} from '../core/weapon-mount.ts';
import type { Stance } from '../core/stance.ts';
import type { Vec3 } from '../core/vec3.ts';
import type { CharacterFacts } from '../ports/render-port.ts';

/** Palette: a grounded human workshop worker — warm skin, olive canvas vest, rolled cream shirt, leather & brass. */
const SKIN_COLOR = 0xd1976b;
const SKIN_SHADOW_COLOR = 0xb5794f;
const HAIR_COLOR = 0x2d2118;
const HAIR_HIGHLIGHT_COLOR = 0x453224;
const VEST_COLOR = 0x4e5f4d;
const VEST_DARK_COLOR = 0x3b493a;
const SHIRT_COLOR = 0xc9c0af;
const SHIRT_SHADOW_COLOR = 0xa99f8e;
const PANTS_COLOR = 0x383e45;
const PANTS_DARK_COLOR = 0x2b3036;
const KNEEPAD_COLOR = 0x4a3c30;
const BOOT_COLOR = 0x3d2b1e;
const SOLE_COLOR = 0x1a1613;
const GLOVE_COLOR = 0x62442d;
const GLOVE_CUFF_COLOR = 0x8b6743;
const BELT_COLOR = 0x5c3c24;
const STRAP_COLOR = 0xc19344;
const EYE_COLOR = 0x1e1713;
const EYE_WHITE_COLOR = 0xe8e2d8;
const BAND_COLOR = 0x2a241f;

/** Below this camera distance the body would fill the view (spring arm pulled in by a wall). */
const HIDE_BELOW_CAMERA_DISTANCE = 1.1;
/** A jump larger than this is a teleport (respawn / level load), never a stride. */
const MAX_STRIDE_DELTA = 2;
/** How fast the arms give way to (or leave) the hand IK, per second. */
const CARRY_BLEND_RATE = 12;
/**
 * The arm's own reach, metres, and the elbow's minimum fold (|upper − fore|), from the joint
 * lengths the rig is built with — a grip point is clamped into this shell before it is solved.
 */
const ARM_MIN_REACH = Math.abs(CHARACTER_ARM.upper - CHARACTER_ARM.fore) + 1e-3;
const ARM_MAX_REACH = CHARACTER_ARM.upper + CHARACTER_ARM.fore - 1e-3;
/** How fast the chest turns toward the aim (1/s), and how fast it returns to the walk pose. */
const AIM_TWIST_RATE = 10;
const AIM_TWIST_RELEASE_RATE = 6;
/** Share of the twist carried by each torso joint; the hips are left alone so the feet do not turn. */
const TWIST_SPINE_SHARE = 0.4;
const TWIST_CHEST_SHARE = 0.6;
/** Wrist curl while gripping, radians — a hand wrapped around a grip, not a hand aimed at it. */
const GRIP_WRIST_CURL = -0.22;

/** Shared up axis (never mutated): used for the world → character-space rotation. */
const UP = new THREE.Vector3(0, 1, 0);

/**
 * Per-frame input for `CharacterRig.update`. The renderer owns **one** of these and mutates it
 * each frame (same `out`-buffer discipline as the rest of the hot path), so a running game
 * allocates nothing to animate the character.
 */
export interface CharacterUpdate {
  position: Vec3;
  facingYaw: number;
  speed: number;
  walkSpeed: number;
  runSpeed: number;
  grounded: boolean;
  carrying: boolean;
  /** Frame time in seconds; drives the carry blend and breathing. */
  dt: number;
  /** World-space grip target (the held part), or null when the hands are free. */
  holdTarget: Vec3 | null;
  /**
   * World-space two-handed weapon grip, or null when no weapon is drawn. Carrying wins:
   * a held part is a two-handed job, so the grip is only solved when `carrying` is false.
   * Presentation only — never read back into logic.
   */
  weaponGrip: {
    readonly rear: Vec3;
    readonly front: Vec3;
    readonly aimDir?: Vec3;
    readonly bladeYaw?: number;
    readonly isPistol?: boolean;
  } | null;
  /**
   * Ground height under each foot (from `gameplay/foot-grounding.ts`), or null for a foot with
   * nothing under it. Null disables planting; a missing value behaves the same way.
   */
  footGroundY: { left: number | null; right: number | null } | null;
  /** What the character looks at: the focused object, or the camera's own look point. */
  lookTarget: Vec3 | null;
  /** Distance from the camera to the player; the body hides when the arm is pulled in. */
  cameraDistance: number;
  /** v2.0.0 PUBG-style pose overlays (optional). */
  crouched?: boolean;
  prone?: boolean;
  sprinting?: boolean;
  lean?: number;
  vaulting?: boolean;
  landDip?: number;
  /** v5.0.0 locomotion & animation-state signals (all optional for backward compatibility). */
  /** Horizontal speed excluding vertical velocity / grounded stick (m/s). */
  horizontalSpeed?: number;
  /** Character-space horizontal velocity normalized (-1..1; +X = right, +Z = forward). */
  moveLocalX?: number;
  moveLocalZ?: number;
  /** Vertical velocity (m/s) for jump takeoff / apex / fall loop selection. */
  verticalVelocity?: number;
  /** Seconds spent continuously airborne (0 while grounded). */
  airTime?: number;
  /** Authoritative stance and 0..1 transition progress. */
  stance?: Stance;
  stanceBlend?: number;
  /** Free-look offset (radians) applied to camera/head only, never weapon/torso. */
  freeLookYaw?: number;
  freeLookPitch?: number;
  /** Character yaw angular velocity (rad/s) for turn-in-place & banking. */
  turnRate?: number;
  /** Smoothed character-space horizontal acceleration bank (-1..1; +X = right, +Z = forward). */
  accelBankX?: number;
  accelBankZ?: number;
  /** Upper-body weapon state overlays. */
  reloading?: boolean;
  reloadProgress?: number;
  firing?: boolean;
  adsBlend?: number;
  /** Exact render frame delta (seconds) from FixedStepLoop. */
  frameDelta?: number;
  /** v5.3.0: true while looking through an optical scope (`2x`/`3x`/`4x`). */
  scoped?: boolean;
  /** v5.3.0: melee knife slash progress in (0..1], 0/absent when idle. */
  meleeProgress?: number;
  /** v5.4.0: carried part bounds/orientation/shape & articulated hand coordination (all optional). */
  heldHalfExtents?: Vec3;
  heldYaw?: number;
  heldShape?: HeldPartShape;
  handAction?: HandActionKind;
  handActionProgress?: number;
  triggerPull?: number;
  weaponId?: string;
}

/** How fast a foot's ground height is followed (1/s), so a step onto a crate is not a snap. */
const FOOT_FOLLOW_RATE = 14;
/** Most the pelvis may drop to keep a planted foot on its surface, metres. */
const MAX_PLANT_DROP = 0.12;

/** How fast the head eases onto (and off) its look target, per second. */
const HEAD_FOLLOW_RATE = 8;
/** Neck/head split of the look pitch, and the limit each of them may add on top of the pose. */
const LOOK_PITCH_SHARE = 0.45;
const LOOK_PITCH_LIMIT = 0.4;
const LOOK_YAW_LIMIT = 0.6;

/**
 * The body seam (CHARACTER-3D.md §5): whatever L4 draws as the player. The procedural rig below is
 * the default and the fallback; `gltf-character.ts` implements the same three members from an
 * imported humanoid, so the port, the composition and the simulation never learn which is on screen.
 */
export interface PlayerBody {
  readonly object: THREE.Object3D;
  update(state: CharacterUpdate): void;
  facts(): CharacterFacts;
  /** Optional: what the body can free when the renderer is torn down. */
  dispose?(): void;
}

/** Strips `readonly` so the rig can keep one input buffer and rewrite it every frame. */
type Mutable<T> = { -readonly [K in keyof T]: T[K] };

/** Rest position of a joint in character-root space (sum of the parent-relative offsets). */
function restPositionOf(joint: CharacterJointId): Vec3 {
  let x = 0;
  let y = 0;
  let z = 0;
  let cursor: CharacterJointId | null = joint;
  while (cursor !== null) {
    const offset = CHARACTER_REST_OFFSETS[cursor];
    x += offset.x;
    y += offset.y;
    z += offset.z;
    cursor = CHARACTER_PARENTS[cursor];
  }
  return { x, y, z };
}

/** Foot box height, metres: keeps the sole exactly `CHARACTER_ANKLE_HEIGHT` below the ankle. */
const FOOT_HEIGHT = 0.07;

/** Head position in character space, resolved once — the look-at target is measured from it. */
const HEAD_REST: Vec3 = restPositionOf('head');

/** Clamp a signed value to ±limit (a non-finite value becomes 0, never a NaN bone). */
function clampSigned(value: number, limit: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(Math.max(value, -limit), limit);
}

/** One body segment: a primitive with a single-bone skin binding and a flat vertex colour. */
function segmentGeometry(
  geometry: THREE.BufferGeometry,
  boneIndex: number,
  color: number,
  blend: { readonly from: number; readonly to: number; readonly second: number } | null = null
): THREE.BufferGeometry {
  const count = geometry.getAttribute('position').count;
  const colors = new Float32Array(count * 3);
  const red = ((color >> 16) & 0xff) / 255;
  const green = ((color >> 8) & 0xff) / 255;
  const blue = (color & 0xff) / 255;
  const skinIndex = new Uint16Array(count * 4);
  const skinWeight = new Float32Array(count * 4);
  const positions = geometry.getAttribute('position');
  const span = blend === null || blend.to === blend.from ? 1 : blend.to - blend.from;
  for (let i = 0; i < count; i += 1) {
    colors[i * 3] = red;
    colors[i * 3 + 1] = green;
    colors[i * 3 + 2] = blue;
    if (blend === null) {
      // Rigid skinning for the parts that never bend (head, torso panels, hands, boots).
      skinIndex[i * 4] = boneIndex;
      skinWeight[i * 4] = 1;
    } else {
      // Two-bone linear ramp along local Y: keeps elbows/knees/shoulders watertight.
      const t = Math.min(Math.max((positions.getY(i) - blend.from) / span, 0), 1);
      skinIndex[i * 4] = t < 0.5 ? boneIndex : blend.second;
      skinIndex[i * 4 + 1] = t < 0.5 ? blend.second : boneIndex;
      skinWeight[i * 4] = 1 - t;
      skinWeight[i * 4 + 1] = t;
    }
  }
  geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geometry.setAttribute('skinIndex', new THREE.BufferAttribute(skinIndex, 4));
  geometry.setAttribute('skinWeight', new THREE.BufferAttribute(skinWeight, 4));
  return geometry;
}

export class CharacterRig implements PlayerBody {
  /** Root transform: position = the player's feet, rotation.y = facing yaw. */
  readonly object = new THREE.Group();

  private readonly mesh: THREE.SkinnedMesh;
  private readonly geometry: THREE.BufferGeometry;
  private readonly material: THREE.MeshStandardMaterial;
  private readonly skeleton: THREE.Skeleton;
  private readonly bones = new Map<CharacterJointId, THREE.Bone>();
  private disposed = false;
  private readonly pose: CharacterPose = createCharacterPose();
  private readonly poseInput: Mutable<CharacterPoseInput> = {
    speed: 0,
    walkSpeed: 1.8,
    runSpeed: 4.2,
    grounded: true,
    carrying: false,
    aiming: false,
    gaitPhase: 0,
    breathPhase: 0
  };
  private readonly gait = new GaitDriver();
  private readonly aim: LimbAim = {
    upperX: 0,
    upperY: 0,
    upperZ: 0,
    axisX: 0,
    axisY: 0,
    axisZ: 0,
    bend: 0
  };
  private readonly hipRest: Readonly<Record<'L' | 'R', Vec3>> = {
    L: restPositionOf('thighL'),
    R: restPositionOf('thighR')
  };
  private readonly ankleRest: Readonly<Record<'L' | 'R', Vec3>> = {
    L: restPositionOf('footL'),
    R: restPositionOf('footR')
  };
  private readonly legAim: LimbAim = {
    upperX: 0,
    upperY: 0,
    upperZ: 0,
    axisX: 1,
    axisY: 0,
    axisZ: 0,
    bend: 0
  };
  private readonly scratchAnkle = new THREE.Vector3();
  private readonly scratchHip = new THREE.Vector3();
  private readonly scratchLook = new THREE.Vector3();
  private readonly smoothedGround = { left: null as number | null, right: null as number | null };
  /**
   * Character-space fore/aft of each foot as the *stride* left it this frame (read off the
   * posed bones before the plant touches them). The plant owns the contact — the ankle's
   * height above its surface, the sole's level, the pelvis drop — while the distance-driven
   * stride owns the fore/aft. Pinning the ankle at its rest offset instead made a planted
   * foot skate forward with the body for the whole stance.
   */
  private readonly strideFoot = { L: { x: 0, z: 0 }, R: { x: 0, z: 0 } };
  private readonly scratchFootWorld = new THREE.Vector3();
  /** The root the bones are posed in; the stride read needs it to undo the root transform. */
  private readonly rootPosition = new THREE.Vector3();
  private rootYaw = 0;
  /**
   * How much of this frame's leg pose came from the plant, per foot (0 = pure stride).
   * Read-only tooling fact — the harness and the rig tests ask "is this foot planted?".
   */
  private readonly plantWeight = { L: 0, R: 0 };
  /** Reusable scratch buffer for `stepFootPlant` (zero per-frame allocations). */
  private readonly plantWeightTarget = { L: 0, R: 0 };
  /** Tracks whether `this.object.updateMatrixWorld(true)` already ran this frame. */
  private matricesUpdatedThisFrame = false;
  private readonly scratchDecompPos = new THREE.Vector3();
  private readonly scratchDecompScale = new THREE.Vector3();
  private headBlend = 0;
  private footPlant = 0;
  /** Hip height actually used this frame (pose bob minus whatever the foot plant needs). */
  private effectiveRise = 0;
  private readonly scratchTarget = new THREE.Vector3();
  private readonly scratchShoulder = new THREE.Vector3();
  private readonly scratchMatrix = new THREE.Matrix4();
  private readonly scratchX = new THREE.Vector3();
  private readonly scratchY = new THREE.Vector3();
  private readonly scratchZ = new THREE.Vector3();
  private readonly worldQuaternion = new THREE.Quaternion();
  private readonly parentQuaternion = new THREE.Quaternion();
  private readonly poseQuaternion = new THREE.Quaternion();
  private readonly euler = new THREE.Euler();
  private readonly previousPosition = new THREE.Vector3();
  private carryBlend = 0;
  private weaponBlend = 0;
  private lowReadyBlend = 0;
  private readonly carrySpring = createSpringState(0);
  private readonly weaponSpring = createSpringState(0);
  private readonly lowReadySpring = createSpringState(0);
  private readonly wristCurlSpringL = createSpringState(0);
  private readonly wristCurlSpringR = createSpringState(0);
  private readonly lowReadyOut = createLowReadyGripOut();
  private readonly lowReadyAimScratch = { x: 0, y: 0, z: -1 };
  private readonly fwdRearScratch = { x: 0, y: 0, z: 0 };
  private readonly fwdFrontScratch = { x: 0, y: 0, z: 0 };
  private readonly fwdCarryScratch = { x: 0, y: 0, z: 0 };
  private readonly elbowPoleLeft = new ElbowPole();
  private readonly elbowPoleRight = new ElbowPole();
  private prevChestYaw = 0;
  private hasPrevChestYaw = false;
  private readonly chestRightOut = { x: 1, z: 0 };
  private readonly scratchPoleAxis = new THREE.Vector3();
  private readonly scratchPolePref = new THREE.Vector3();
  private readonly scratchPoleOut = new THREE.Vector3();
  private readonly scratchCurDir = new THREE.Vector3();
  private readonly scratchDesiredDir = new THREE.Vector3();
  private lastEmissiveMode: 'idle' | 'run' | 'carry' | null = null;
  /** Smoothed torso twist toward the aim, radians (character-space yaw). */
  private aimTwist = 0;
  /** The two hands' points on a carried part, world space (split across the body's lateral axis). */
  private readonly carryLeft: GripPoint = { x: 0, y: 0, z: 0 };
  private readonly carryRight: GripPoint = { x: 0, y: 0, z: 0 };
  private first = true;
  /** Last grip state, for tooling facts only (never read back into the pose). */
  private lastHolding = false;
  private readonly lastHold = new THREE.Vector3();
  private hasLastHold = false;
  private readonly scratchHandL = new THREE.Vector3();
  private readonly scratchHandR = new THREE.Vector3();

  constructor() {
    const bones: THREE.Bone[] = [];
    for (const id of CHARACTER_JOINTS) {
      const bone = new THREE.Bone();
      // Named by joint id: the debug view and the rig tests find bones by their real names.
      bone.name = id;
      const offset = CHARACTER_REST_OFFSETS[id];
      // Seat the visual shoulder/upper-arm pivot at anatomical chest-top height (world ~1.37 m,
      // below the chin at 1.40 m) so the arm rotates around the exact centre of its shoulder cap
      // with zero tearing/seams during carry, swing, or aim (keeps core/character-pose untouched).
      if (id === 'shoulderL' || id === 'shoulderR') {
        bone.position.set(offset.x, 0.012, offset.z);
      } else {
        bone.position.set(offset.x, offset.y, offset.z);
      }
      const parentId = CHARACTER_PARENTS[id];
      const parent = parentId === null ? this.object : this.bones.get(parentId);
      if (parent === undefined) throw new Error(`ERR-RIG-01: joint "${id}" has no parent bone`);
      parent.add(bone);
      this.bones.set(id, bone);
      bones.push(bone);
    }
    this.skeleton = new THREE.Skeleton(bones);

    this.geometry = this.buildBodyGeometry();
    this.material = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.8,
      metalness: 0.04,
      emissive: 0x261c12,
      emissiveIntensity: 0.14
    });
    this.mesh = new THREE.SkinnedMesh(this.geometry, this.material);
    this.mesh.castShadow = true;
    this.mesh.receiveShadow = true;
    this.object.add(this.mesh);
    // Bones and mesh share the root, so the bind pose is the identity at the root: the rest
    // offsets above are the whole skeleton↔geometry contract.
    this.mesh.bind(this.skeleton);
    // Standing at the world origin before the first frame would be a lie; show it when it moves.
    this.object.visible = false;
  }

  /**
   * Advance the character by one frame. Pose maths first, then bones, then the hand IK on top of
   * it while a part is held — nothing here reads back into the simulation.
   */
  update(state: CharacterUpdate): void {
    // Sanitise at the boundary: a non-finite pose would poison every bone matrix below.
    const position = state.position;
    const px = Number.isFinite(position.x) ? position.x : 0;
    const py = Number.isFinite(position.y) ? position.y : 0;
    const pz = Number.isFinite(position.z) ? position.z : 0;
    let moved = 0;
    let teleported = false;
    if (!this.first) {
      const distance = Math.hypot(
        px - this.previousPosition.x,
        py - this.previousPosition.y,
        pz - this.previousPosition.z
      );
      // A teleport must not spin the legs; only an honest stride advances the gait.
      if (Number.isFinite(distance) && distance < MAX_STRIDE_DELTA) moved = distance;
      else teleported = true;
    }
    this.previousPosition.set(px, py, pz);
    this.first = false;
    if (teleported) {
      this.elbowPoleLeft.reset();
      this.elbowPoleRight.reset();
      this.hasPrevChestYaw = false;
    }

    const dt = Number.isFinite(state.dt) ? Math.min(Math.max(state.dt, 0), 0.25) : 0;
    const speed = Number.isFinite(state.speed) ? state.speed : 0;
    const runSpeed = Number.isFinite(state.runSpeed) && state.runSpeed > 0 ? state.runSpeed : 4.2;
    const walkSpeed = Number.isFinite(state.walkSpeed) && state.walkSpeed > 0 ? state.walkSpeed : 1.8;
    const speedFactor = Math.min(Math.max(speed, 0), runSpeed) / runSpeed;

    this.gait.advance(moved, dt, speedFactor);
    this.poseInput.speed = speed;
    this.poseInput.walkSpeed = walkSpeed;
    this.poseInput.runSpeed = runSpeed;
    this.poseInput.grounded = state.grounded;
    this.poseInput.carrying = state.carrying;
    this.poseInput.aiming = state.weaponGrip !== null && !state.carrying;
    this.poseInput.gaitPhase = this.gait.phase;
    this.poseInput.breathPhase = this.gait.breathPhase;
    sampleCharacterPose(this.poseInput, this.pose);

    // The root carries the player's feet and facing; every joint below is bone-local.
    this.object.position.set(px, py, pz);
    this.object.rotation.y = Number.isFinite(state.facingYaw) ? state.facingYaw : 0;
    this.object.visible = true;
    this.rootPosition.set(px, py, pz);
    this.rootYaw = Number.isFinite(state.facingYaw) ? state.facingYaw : 0;

    for (const id of CHARACTER_JOINTS) {
      const bone = this.bones.get(id);
      if (bone === undefined) continue;
      const angles = this.pose.joints[id];
      if (id === 'hips') {
        bone.position.y = CHARACTER_REST_OFFSETS.hips.y + this.pose.hipsRise;
        bone.rotation.set(angles.x, angles.y, angles.z);
        continue;
      }
      bone.rotation.set(angles.x, angles.y, angles.z);
    }

    // Reset the per-frame matrix refresh guard so `updateMatrixWorld(true)` runs at most once.
    this.matricesUpdatedThisFrame = false;

    // Feet first: they settle the hip height, which the shoulders (and therefore the grip)
    // ride on. Everything after the pose is presentation-only.
    this.stepFootPlant(state.footGroundY, state.grounded, dt);

    // Square the torso toward the aim *before* the arms are solved: the chest (and therefore the
    // shoulders) turning with the gun is what lets both arms sit on it instead of one crossing the
    // body, and it is why the solved hands stay where the solve put them.
    this.stepAimTwist(state, dt);

    // Carrying: blend the arms from the authored pose onto the solved grip using critically
    // damped springs (zero velocity pop). A carried part brackets its actual side faces via
    // `splitGripForPart` when dimensions are provided, else falls back to `CARRY_HAND_SPREAD`.
    const holding = state.carrying && state.holdTarget !== null;
    const meleeOn =
      !holding &&
      state.meleeProgress !== undefined &&
      Number.isFinite(state.meleeProgress) &&
      state.meleeProgress > 0 &&
      state.meleeProgress <= 1;
    const gripping = !holding && !meleeOn && state.weaponGrip !== null;
    this.carryBlend = dampSpringScalar(this.carrySpring, holding ? 1 : 0, 0.06, dt);
    if (this.carryBlend > 0.999 && holding) this.carryBlend = 1;
    else if (this.carryBlend < 0.001 && !holding) this.carryBlend = 0;
    else this.carryBlend = Math.min(Math.max(this.carryBlend, 0), 1);

    this.weaponBlend = dampSpringScalar(this.weaponSpring, gripping ? 1 : 0, 0.06, dt);
    if (this.weaponBlend > 0.999 && gripping) this.weaponBlend = 1;
    else if (this.weaponBlend < 0.001 && !gripping) this.weaponBlend = 0;
    else this.weaponBlend = Math.min(Math.max(this.weaponBlend, 0), 1);

    // Smooth sprint low-ready transition (fast exit on fire/ADS/reload without a 1-frame snap).
    const wantLowReady =
      gripping &&
      state.sprinting === true &&
      state.firing !== true &&
      state.reloading !== true &&
      (state.adsBlend ?? 0) < 0.08 &&
      state.crouched !== true &&
      state.prone !== true
        ? 1
        : 0;
    const lrHalfLife = wantLowReady > this.lowReadyBlend ? 0.07 : 0.032;
    this.lowReadyBlend = Math.min(
      Math.max(dampSpringScalar(this.lowReadySpring, wantLowReady, lrHalfLife, dt), 0),
      1
    );
    if (wantLowReady === 1 && this.lowReadyBlend > 0.999) this.lowReadyBlend = 1;
    else if (wantLowReady === 0 && this.lowReadyBlend < 0.001) this.lowReadyBlend = 0;

    // Carry both elbow poles synchronously through ΔchestYaw so rapid 90–180° turns never lag.
    const chestYaw = this.rootYaw + this.aimTwist;
    const dChestYaw =
      this.hasPrevChestYaw && !teleported ? wrapAngle(chestYaw - this.prevChestYaw) : 0;
    this.prevChestYaw = chestYaw;
    this.hasPrevChestYaw = true;
    if (Math.abs(dChestYaw) > 1e-6) {
      this.elbowPoleLeft.rotateYaw(dChestYaw);
      this.elbowPoleRight.rotateYaw(dChestYaw);
    }
    if (this.carryBlend === 0 && this.weaponBlend === 0) {
      this.elbowPoleLeft.reset();
      this.elbowPoleRight.reset();
    }

    const rightX = Math.cos(this.rootYaw);
    const rightZ = -Math.sin(this.rootYaw);
    chestRightFromTwist(rightX, rightZ, this.aimTwist, this.chestRightOut);
    const chestFwdX = this.chestRightOut.z;
    const chestFwdZ = -this.chestRightOut.x;
    if (this.carryBlend > 0 && state.holdTarget !== null) {
      let safeHold: Vec3 = state.holdTarget;
      const hx = safeHold.x - this.rootPosition.x;
      const hz = safeHold.z - this.rootPosition.z;
      if (Math.hypot(hx, hz) > 1e-4) {
        const lFwd = hx * chestFwdX + hz * chestFwdZ;
        const lRight = hx * this.chestRightOut.x + hz * this.chestRightOut.z;
        const relYaw = Math.atan2(-lRight, lFwd);
        if (Math.abs(relYaw) > 1.15) {
          const sign = lRight >= 0 ? -1 : 1;
          const dYaw = sign * 1.15 - relYaw;
          const cos = Math.cos(dYaw);
          const sin = Math.sin(dYaw);
          this.fwdCarryScratch.x = this.rootPosition.x + hx * cos + hz * sin;
          this.fwdCarryScratch.y = safeHold.y;
          this.fwdCarryScratch.z = this.rootPosition.z - hx * sin + hz * cos;
          safeHold = this.fwdCarryScratch;
        }
      }
      if (state.heldHalfExtents !== undefined) {
        splitGripForPart(
          safeHold,
          rightX,
          rightZ,
          state.heldHalfExtents,
          state.heldYaw ?? this.rootYaw,
          this.carryLeft,
          this.carryRight
        );
      } else {
        splitGrip(safeHold, rightX, rightZ, CARRY_HAND_SPREAD, this.carryLeft, this.carryRight);
      }
      this.applyHandAim(this.carryLeft, this.carryRight, this.carryBlend, dt, true);
    }
    if (this.weaponBlend > 0 && state.weaponGrip !== null) {
      let targetFront: Vec3 = state.weaponGrip.front;
      let targetRear: Vec3 = state.weaponGrip.rear;
      if (this.lowReadyBlend > 0.001) {
        const g = state.weaponGrip;
        if (g.aimDir !== undefined) {
          this.lowReadyAimScratch.x = g.aimDir.x;
          this.lowReadyAimScratch.y = g.aimDir.y;
          this.lowReadyAimScratch.z = g.aimDir.z;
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
            bodyRightX: rightX,
            bodyRightZ: rightZ,
            blend: this.lowReadyBlend,
            isPistol: g.isPistol === true
          },
          this.lowReadyOut
        );
        targetRear = this.lowReadyOut.rear;
        targetFront = this.lowReadyOut.front;
      }
      // Forward-hemisphere invariant: clamp behind-the-back grips into the chest's forward cone.
      const midX = (targetRear.x + targetFront.x) * 0.5 - this.rootPosition.x;
      const midZ = (targetRear.z + targetFront.z) * 0.5 - this.rootPosition.z;
      if (Math.hypot(midX, midZ) > 0.05) {
        const lFwd = midX * chestFwdX + midZ * chestFwdZ;
        const lRight = midX * this.chestRightOut.x + midZ * this.chestRightOut.z;
        const relYaw = Math.atan2(-lRight, lFwd);
        if (Math.abs(relYaw) > 1.05) {
          const sign = lRight >= 0 ? -1 : 1;
          const dYaw = sign * 1.05 - relYaw;
          const cos = Math.cos(dYaw);
          const sin = Math.sin(dYaw);
          const rdx = targetRear.x - this.rootPosition.x;
          const rdz = targetRear.z - this.rootPosition.z;
          this.fwdRearScratch.x = this.rootPosition.x + rdx * cos + rdz * sin;
          this.fwdRearScratch.y = targetRear.y;
          this.fwdRearScratch.z = this.rootPosition.z - rdx * sin + rdz * cos;
          const fdx = targetFront.x - this.rootPosition.x;
          const fdz = targetFront.z - this.rootPosition.z;
          this.fwdFrontScratch.x = this.rootPosition.x + fdx * cos + fdz * sin;
          this.fwdFrontScratch.y = targetFront.y;
          this.fwdFrontScratch.z = this.rootPosition.z - fdx * sin + fdz * cos;
          targetRear = this.fwdRearScratch;
          targetFront = this.fwdFrontScratch;
        }
      }
      this.applyHandAim(targetFront, targetRear, this.weaponBlend, dt, false);
    }
    // Smooth wrist curl back toward neutral when unarmed so release/holster never pops.
    const handL = this.bones.get('handL');
    const handR = this.bones.get('handR');
    const targetCurl = this.carryBlend > 0.05 || this.weaponBlend > 0.05 ? GRIP_WRIST_CURL : 0;
    const curlL = dampSpringScalar(this.wristCurlSpringL, targetCurl, 0.055, dt);
    const curlR = dampSpringScalar(this.wristCurlSpringR, targetCurl, 0.055, dt);
    if (handL !== undefined && (this.carryBlend > 0 || this.weaponBlend > 0 || Math.abs(curlL) > 1e-3)) {
      handL.rotation.x += (curlL - handL.rotation.x) * Math.max(this.carryBlend, this.weaponBlend, 0.15);
    }
    if (handR !== undefined && (this.carryBlend > 0 || this.weaponBlend > 0 || Math.abs(curlR) > 1e-3)) {
      handR.rotation.x += (curlR - handR.rotation.x) * Math.max(this.carryBlend, this.weaponBlend, 0.15);
    }
    // Facts-only snapshot of the grip (never read back into the pose): the harness compares
    // the hands against this target, so `facts()` must report what this frame actually used.
    this.lastHolding = holding;
    if (state.holdTarget !== null) {
      this.lastHold.set(state.holdTarget.x, state.holdTarget.y, state.holdTarget.z);
      this.hasLastHold = true;
    } else {
      this.hasLastHold = false;
    }

    this.stepHeadLook(state.lookTarget, dt);

    // Subtle material feedback without making the worker glow like plastic metal.
    const running = speed > walkSpeed + (runSpeed - walkSpeed) * 0.5;
    const emissiveMode = state.carrying ? 'carry' : running ? 'run' : 'idle';
    if (emissiveMode !== this.lastEmissiveMode) {
      this.lastEmissiveMode = emissiveMode;
      this.material.emissiveIntensity =
        emissiveMode === 'carry' ? 0.34 : emissiveMode === 'run' ? 0.24 : 0.14;
      this.material.emissive.setHex(emissiveMode === 'carry' ? 0x5c4212 : 0x261c12);
    }

    // A spring arm pulled inside the body would show the inside of the head.
    this.mesh.visible =
      state.scoped !== true &&
      !(Number.isFinite(state.cameraDistance) && state.cameraDistance < HIDE_BELOW_CAMERA_DISTANCE);
  }

  /** True while the body is drawn (the rig tests read this instead of poking at three). */
  get visible(): boolean {
    return this.object.visible && this.mesh.visible;
  }

  /** Plant weight per foot, 0…1: 1 means that foot's pose is fully the plant's (contact). */
  get footPlantWeights(): { readonly left: number; readonly right: number } {
    return { left: this.plantWeight.L, right: this.plantWeight.R };
  }

  /** Bone count, exposed for the diagnostics overlay and the rig tests. */
  get boneCount(): number {
    return this.skeleton.bones.length;
  }

  get triangleEstimate(): number {
    const index = this.geometry.getIndex();
    return index === null ? this.geometry.getAttribute('position').count / 3 : index.count / 3;
  }

  /** Plain, three-free facts about the body, for the harness and the debug overlay. */
  facts(): CharacterFacts {
    const handL = this.bones.get('handL');
    const handR = this.bones.get('handR');
    // Refresh world matrices: the harness reads facts without rendering a frame first.
    this.object.updateMatrixWorld(true);
    const worldL = handL === undefined ? null : handL.getWorldPosition(this.scratchHandL);
    const worldR = handR === undefined ? null : handR.getWorldPosition(this.scratchHandR);
    return {
      body: 'procedural',
      bones: this.skeleton.bones.length,
      triangles: this.triangleEstimate,
      visible: this.visible,
      x: this.object.position.x,
      y: this.object.position.y,
      z: this.object.position.z,
      holding: this.lastHolding,
      hold:
        this.lastHolding && this.hasLastHold
          ? { x: this.lastHold.x, y: this.lastHold.y, z: this.lastHold.z }
          : null,
      handL:
        worldL === null ? undefined : { x: worldL.x, y: worldL.y, z: worldL.z },
      handR:
        worldR === null ? undefined : { x: worldR.x, y: worldR.y, z: worldR.z }
    };
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.geometry.dispose();
    this.material.dispose();
    this.skeleton.dispose();
    this.object.clear();
    this.bones.clear();
  }

  /**
   * Follow each foot's ground height and plant the leg on it. Only the **stance** foot is
   * planted while walking (the swing foot keeps the gait's own lift), and both are planted when
   * the character is standing — otherwise a foot would be nailed to a crate top mid-stride.
   */
  private stepFootPlant(ground: CharacterUpdate['footGroundY'], grounded: boolean, dt: number): void {
    const plantAlpha = dt > 0 ? 1 - Math.exp(-CARRY_BLEND_RATE * dt) : 0;
    this.footPlant += ((grounded ? 1 : 0) - this.footPlant) * plantAlpha;
    if (grounded && this.footPlant > 0.999) this.footPlant = 1;
    else if (!grounded && this.footPlant < 0.001) this.footPlant = 0;
    const rate = dt > 0 ? 1 - Math.exp(-FOOT_FOLLOW_RATE * dt) : 0;
    const phase = this.gait.phase;
    const gaitWeight = this.pose.gaitWeight;

    // 1. Follow the surface under each foot, and work out the plant weight for this frame.
    const weight = this.plantWeightTarget;
    weight.L = 0;
    weight.R = 0;
    for (const side of ['L', 'R'] as const) {
      const target = ground === null ? null : side === 'L' ? ground.left : ground.right;
      const current = side === 'L' ? this.smoothedGround.left : this.smoothedGround.right;
      const next =
        !grounded || target === null ? null : current === null ? target : current + (target - current) * rate;
      if (side === 'L') this.smoothedGround.left = next;
      else this.smoothedGround.right = next;
      if (next === null || this.footPlant <= 0) continue;
      // Where the stride has put this foot, captured before the plant moves it below.
      this.captureStrideFoot(side);
      // Stance weight: 1 when standing, otherwise 1 at mid-stance and 0 at mid-swing.
      //
      // The phase convention matters and is not what it looks like: `sampleCharacterPose`
      // drives `thighL` with `+sin(phase)`, so the left leg is at its *frontmost* (contact) at
      // phase = +π/2 and at its rearmost (toe-off) at phase = 3π/2 — the stance therefore spans
      // π/2…3π/2 and peaks at π, where cos is −1. Getting this backwards (peaking at phase 0)
      // plants the *swinging* foot instead: the IK then drags it along the surface for the whole
      // swing, which is exactly how the walking foot came to skate.
      const stance =
        gaitWeight < 0.05 ? 1 : 0.5 - 0.5 * Math.cos(side === 'L' ? phase : phase + Math.PI);
      weight[side] = this.footPlant * stance;
    }

    // 2. A planted foot always reaches its surface: the pelvis drops to meet it (up to a limit,
    //    past which the foot simply dangles — walking off a ledge must not yank the body down).
    let drop = 0;
    for (const side of ['L', 'R'] as const) {
      const surface = side === 'L' ? this.smoothedGround.left : this.smoothedGround.right;
      if (weight[side] <= 0 || surface === null) continue;
      const hip = this.hipRest[side];
      const ankle = this.ankleRest[side];
      const span = Math.hypot(
        hip.x - ankle.x,
        hip.y + this.pose.hipsRise - drop - (surface + CHARACTER_ANKLE_HEIGHT),
        hip.z - ankle.z
      );
      const slack = span - (CHARACTER_LEG.thigh + CHARACTER_LEG.shin - 1e-3);
      // Half-planted (swinging) feet ask for proportionally less drop, so the pelvis does not
      // dip for a foot that is not really carrying the body.
      drop = Math.max(drop, Math.min(Math.max(slack, 0) * weight[side], MAX_PLANT_DROP));
    }
    this.effectiveRise = this.pose.hipsRise - drop;
    const hips = this.bones.get('hips');
    if (hips !== undefined) hips.position.y = CHARACTER_REST_OFFSETS.hips.y + this.effectiveRise;

    // 3. Plant each leg on its own surface.
    for (const side of ['L', 'R'] as const) {
      const surface = side === 'L' ? this.smoothedGround.left : this.smoothedGround.right;
      if (weight[side] <= 0 || surface === null) {
        this.plantWeight[side] = 0;
        continue;
      }
      this.plantWeight[side] = weight[side];
      this.applyFootPlant(side, surface, weight[side]);
    }
  }

  /** Refresh the full rig matrix hierarchy at most once per `update()` frame. */
  private syncMatricesOnce(): void {
    if (this.matricesUpdatedThisFrame) return;
    this.object.updateMatrixWorld(true);
    this.matricesUpdatedThisFrame = true;
  }

  /** Recompute one bone's `matrixWorld` from its already-fresh parent (O(1), zero subtree walk). */
  private updateBoneMatrixWorld(bone: THREE.Object3D): void {
    bone.updateMatrix();
    if (bone.parent === null) bone.matrixWorld.copy(bone.matrix);
    else bone.matrixWorld.multiplyMatrices(bone.parent.matrixWorld, bone.matrix);
  }

  /**
   * Read one foot's posed position back into character space, so the plant can solve onto the
   * surface *where the stride put it*. Uses the single cached full-tree refresh per frame.
   */
  private captureStrideFoot(side: 'L' | 'R'): void {
    const foot = this.bones.get(side === 'L' ? 'footL' : 'footR');
    if (foot === undefined) return;
    this.syncMatricesOnce();
    this.scratchFootWorld.setFromMatrixPosition(foot.matrixWorld);
    const cos = Math.cos(this.rootYaw);
    const sin = Math.sin(this.rootYaw);
    const dx = this.scratchFootWorld.x - this.rootPosition.x;
    const dz = this.scratchFootWorld.z - this.rootPosition.z;
    const slot = side === 'L' ? this.strideFoot.L : this.strideFoot.R;
    // Inverse of the root's yaw about Y: world -> character (facing -Z at yaw 0).
    slot.x = dx * cos - dz * sin;
    slot.z = dx * sin + dz * cos;
  }

  /** Plant one leg so its ankle sits one ankle-height above `groundY`, knee folding forward. */
  private applyFootPlant(side: 'L' | 'R', groundY: number, blend: number): void {
    const thigh = this.bones.get(side === 'L' ? 'thighL' : 'thighR');
    const shin = this.bones.get(side === 'L' ? 'shinL' : 'shinR');
    const foot = this.bones.get(side === 'L' ? 'footL' : 'footR');
    if (thigh === undefined || shin === undefined || foot === undefined) return;

    const hipRest = this.hipRest[side];
    this.scratchHip.set(hipRest.x, hipRest.y + this.effectiveRise, hipRest.z);
    // The stride's own fore/aft, the surface's height: a planted foot is re-solved onto the
    // ground wherever the stride put it, so it keeps moving *with* the stride (which advances
    // by distance travelled) instead of sliding along the surface with the body.
    const stride = side === 'L' ? this.strideFoot.L : this.strideFoot.R;
    this.scratchAnkle.set(stride.x, groundY + CHARACTER_ANKLE_HEIGHT, stride.z);
    const solved = solveLegAim(this.scratchHip, this.scratchAnkle, CHARACTER_LEG.thigh, CHARACTER_LEG.shin, this.legAim);
    if (solved === null) return;

    // Bone basis: local -Y along the thigh, local +X the shared knee axis.
    this.scratchY.set(-solved.upperX, -solved.upperY, -solved.upperZ);
    this.scratchX.set(solved.axisX, solved.axisY, solved.axisZ);
    this.scratchZ.crossVectors(this.scratchX, this.scratchY);
    this.scratchMatrix.makeBasis(this.scratchX, this.scratchY, this.scratchZ);
    this.worldQuaternion.setFromRotationMatrix(this.scratchMatrix);

    // The hips twist and roll with the gait, so the solved rotation goes into their frame.
    const hips = this.pose.joints.hips;
    this.euler.set(hips.x, hips.y, hips.z);
    this.parentQuaternion.setFromEuler(this.euler).invert();
    this.worldQuaternion.premultiply(this.parentQuaternion);

    this.poseQuaternion.setFromEuler(thigh.rotation);
    this.poseQuaternion.slerp(this.worldQuaternion, blend);
    thigh.quaternion.copy(this.poseQuaternion);
    shin.rotation.x += (solved.bend - shin.rotation.x) * blend;

    // Keep the sole parallel to the surface: cancel the shin's own pitch (the knee axis is the
    // character's lateral axis, so the shin direction is the thigh direction rotated about X).
    const cosBend = Math.cos(solved.bend);
    const sinBend = Math.sin(solved.bend);
    const shinY = solved.upperY * cosBend - solved.upperZ * sinBend;
    const shinZ = solved.upperY * sinBend + solved.upperZ * cosBend;
    const shinPitch = Math.atan2(-shinZ, -shinY);
    foot.rotation.x += (-shinPitch - foot.rotation.x) * blend;
  }

  /**
   * Look at the target (the focused object, else the camera's aim): the head turns first and the
   * neck carries the rest, both clamped, both scaling back to the posed pose as the target goes.
   */
  private stepHeadLook(target: Vec3 | null, dt: number): void {
    const headAlpha = dt > 0 ? 1 - Math.exp(-HEAD_FOLLOW_RATE * dt) : 0;
    this.headBlend += ((target !== null ? 1 : 0) - this.headBlend) * headAlpha;
    if (target !== null && this.headBlend > 0.999) this.headBlend = 1;
    else if (target === null && this.headBlend < 0.001) this.headBlend = 0;
    if (target === null || this.headBlend <= 0) return;
    const neck = this.bones.get('neck');
    const head = this.bones.get('head');
    if (neck === undefined || head === undefined) return;

    this.scratchLook.set(target.x, target.y, target.z);
    this.scratchLook.sub(this.object.position);
    this.scratchLook.applyAxisAngle(UP, -this.object.rotation.y);
    const rest = HEAD_REST;
    const dx = this.scratchLook.x - rest.x;
    const dy = this.scratchLook.y - (rest.y + this.effectiveRise);
    const dz = this.scratchLook.z - rest.z;
    const length = Math.hypot(dx, dy, dz);
    if (!(length > 0.05)) return;

    // Character space faces -Z, so the yaw that points the face at the target is atan2(-x, -z);
    // the pitch is the target's elevation, positive looking up.
    const wantedYaw = clampSigned(Math.atan2(-dx, -dz), LOOK_YAW_LIMIT);
    const wantedPitch = clampSigned(Math.asin(Math.min(Math.max(dy / length, -1), 1)), LOOK_PITCH_LIMIT);
    const poseNeck = this.pose.joints.neck;
    const poseHead = this.pose.joints.head;
    neck.rotation.x += (poseNeck.x + wantedPitch * LOOK_PITCH_SHARE - neck.rotation.x) * this.headBlend;
    head.rotation.x += (poseHead.x + wantedPitch * (1 - LOOK_PITCH_SHARE) - head.rotation.x) * this.headBlend;
    // The head inherits the chest's aim twist, and `wantedYaw` is the yaw *from the body's own
    // facing* — so the twist has to come back out or a squared-up torso aims the face past the
    // target (up to 31° with a full-clamp twist).
    head.rotation.y +=
      (poseHead.y + wantedYaw - this.aimTwist * TWIST_CHEST_SHARE - head.rotation.y) * this.headBlend;
  }

  /**
   * Square the torso toward the aim. The legs keep the walk's direction (the hips are untouched),
   * while the spine and chest carry the twist, clamped so a target behind the character turns the
   * body as far as it can and no further. The rate limit is what stops a mouse flick from snapping
   * the whole upper body in one frame.
   */
  private stepAimTwist(state: CharacterUpdate, dt: number): void {
    let forwardX = 0;
    let forwardZ = 0;
    if (state.weaponGrip !== null) {
      forwardX = state.weaponGrip.front.x - state.weaponGrip.rear.x;
      forwardZ = state.weaponGrip.front.z - state.weaponGrip.rear.z;
    } else if (state.carrying && state.holdTarget !== null) {
      forwardX = state.holdTarget.x - this.rootPosition.x;
      forwardZ = state.holdTarget.z - this.rootPosition.z;
    }

    let desired = 0;
    if (Math.abs(forwardX) + Math.abs(forwardZ) > 1e-4) {
      // World → character yaw (the inverse of the root's own rotation about Y).
      const cos = Math.cos(this.rootYaw);
      const sin = Math.sin(this.rootYaw);
      const localX = forwardX * cos - forwardZ * sin;
      const localZ = forwardX * sin + forwardZ * cos;
      desired = clampTwist(aimYawOf(localX, localZ), MAX_AIM_TWIST);
    }
    const rate = Math.abs(desired) > Math.abs(this.aimTwist) ? AIM_TWIST_RATE : AIM_TWIST_RELEASE_RATE;
    const twistAlpha = dt > 0 ? 1 - Math.exp(-rate * dt) : 0;
    this.aimTwist += (desired - this.aimTwist) * twistAlpha;
    if (!Number.isFinite(this.aimTwist)) this.aimTwist = 0;

    const spine = this.bones.get('spine');
    const chest = this.bones.get('chest');
    if (spine !== undefined) spine.rotation.y += this.aimTwist * TWIST_SPINE_SHARE;
    if (chest !== undefined) chest.rotation.y += this.aimTwist * TWIST_CHEST_SHARE;
  }

  /**
   * Place one arm with the solved two-bone aim, in **world space from the posed shoulder**.
   *
   * The old version solved from the rig's *rest* shoulder offset and inverted only the chest ×
   * shoulder eulers. The gait rotates the hips and spine every frame, so the shoulder it aimed
   * from was several centimetres from the real one and the frame it aimed *in* was wrong by the
   * same amount — the hand orbited its target with the walk cycle. Reading the bone's own world
   * position and its parent's world rotation removes both errors and needs no bookkeeping: the
   * pose (including the aim twist) is already in the matrices.
   *
   * The target is clamped into the arm's reach shell first, so an unreachable part/target is
   * *aimed at* with the arm at its length instead of the solve inventing a pose.
   */
  private applyHandAim(
    targetL: Vec3,
    targetR: Vec3,
    blend: number,
    dt: number,
    carrying: boolean
  ): void {
    // At most one full-tree refresh per frame; then update only the small torso→shoulder chains.
    this.syncMatricesOnce();
    const hips = this.bones.get('hips');
    const spine = this.bones.get('spine');
    const chest = this.bones.get('chest');
    if (hips !== undefined) this.updateBoneMatrixWorld(hips);
    if (spine !== undefined) this.updateBoneMatrixWorld(spine);
    if (chest !== undefined) this.updateBoneMatrixWorld(chest);
    const rightX = Math.cos(this.rootYaw);
    const rightZ = -Math.sin(this.rootYaw);
    chestRightFromTwist(rightX, rightZ, this.aimTwist, this.chestRightOut);
    for (const side of ['L', 'R'] as const) {
      const targetWorld = side === 'L' ? targetL : targetR;
      const shoulder = this.bones.get(side === 'L' ? 'shoulderL' : 'shoulderR');
      const upperArm = this.bones.get(side === 'L' ? 'upperArmL' : 'upperArmR');
      const foreArm = this.bones.get(side === 'L' ? 'foreArmL' : 'foreArmR');
      if (upperArm === undefined || foreArm === undefined) continue;
      if (shoulder !== undefined) this.updateBoneMatrixWorld(shoulder);
      this.updateBoneMatrixWorld(upperArm);

      this.scratchShoulder.setFromMatrixPosition(upperArm.matrixWorld);
      const reach = clampGripTarget(
        this.scratchShoulder,
        targetWorld,
        ARM_MIN_REACH,
        ARM_MAX_REACH,
        this.scratchTarget
      );
      if (!(reach > 0)) continue;
      // Vector3 is structurally a Vec3, so the solve reads the scratch vectors directly —
      // animating the character allocates no objects at all.
      const solved = solveArmAim(
        this.scratchShoulder,
        this.scratchTarget,
        CHARACTER_ARM.upper,
        CHARACTER_ARM.fore,
        this.aim
      );
      if (solved === null) continue;

      // Update chest-local ElbowPole (carried by ΔchestYaw before applyHandAim) so rapid turns
      // never snap or whip the elbow across the ribcage.
      const spread = carrying ? 0.52 : side === 'R' ? 0.3 : 0.22;
      const outward = side === 'L' ? -spread : spread;
      this.scratchPoleAxis.subVectors(this.scratchTarget, this.scratchShoulder);
      const dist = this.scratchPoleAxis.length();
      if (!(dist > 1e-4)) continue;
      this.scratchPoleAxis.multiplyScalar(1 / dist);
      this.scratchPolePref.set(
        this.chestRightOut.x * outward,
        -1,
        this.chestRightOut.z * outward
      );
      const pole = side === 'L' ? this.elbowPoleLeft : this.elbowPoleRight;
      pole.update(this.scratchPoleAxis, this.scratchPolePref, dt, 10, this.scratchPoleOut);

      // Re-solve upper-arm direction & bend axis directly in the ElbowPole's plane so the hand
      // lands EXACTLY on `scratchTarget` (never swinging inward across the torso!) while the
      // elbow sweeps smoothly with the chest during rapid 90–180° turns.
      const uLen = CHARACTER_ARM.upper;
      const fLen = CHARACTER_ARM.fore;
      const cosAlpha = Math.min(Math.max((uLen * uLen + dist * dist - fLen * fLen) / (2 * uLen * dist), -1), 1);
      const sinAlpha = Math.sqrt(Math.max(0, 1 - cosAlpha * cosAlpha));
      const cosBeta = Math.min(Math.max((uLen * uLen + fLen * fLen - dist * dist) / (2 * uLen * fLen), -1), 1);
      const elbowBend = Math.PI - Math.acos(cosBeta);
      this.scratchCurDir
        .copy(this.scratchPoleAxis)
        .multiplyScalar(cosAlpha)
        .addScaledVector(this.scratchPoleOut, sinAlpha)
        .normalize();
      // Right-hand basis: local -Y along upper arm, local +X = pole × aim (matches solveArmAim
      // where +elbowBend around local +X bends the forearm back onto the target).
      this.scratchDesiredDir.crossVectors(this.scratchPoleOut, this.scratchPoleAxis);
      if (this.scratchDesiredDir.lengthSq() > 1e-6) {
        this.scratchX.copy(this.scratchDesiredDir).normalize();
      } else {
        this.scratchX.set(solved.axisX, solved.axisY, solved.axisZ);
      }
      this.scratchY.copy(this.scratchCurDir).negate();
      this.scratchZ.crossVectors(this.scratchX, this.scratchY).normalize();
      this.scratchMatrix.makeBasis(this.scratchX, this.scratchY, this.scratchZ);
      this.worldQuaternion.setFromRotationMatrix(this.scratchMatrix);

      // Express the solved world orientation in the *actual* parent frame (shoulder bone, posed).
      const parent = upperArm.parent;
      if (parent !== null) {
        parent.matrixWorld.decompose(this.scratchDecompPos, this.parentQuaternion, this.scratchDecompScale);
        this.worldQuaternion.premultiply(this.parentQuaternion.invert());
      }
      this.poseQuaternion.setFromEuler(upperArm.rotation);
      this.poseQuaternion.slerp(this.worldQuaternion, blend);
      upperArm.quaternion.copy(this.poseQuaternion);
      foreArm.rotation.x += (elbowBend - foreArm.rotation.x) * blend;
    }
  }

  /**
   * One merged skinned geometry for the whole body: a workshop worker with a real head/face,
   * jacket torso, gloved hands and boots. Still one mesh + one material, still 19 bones —
   * only the silhouette and the vertex colours change, never the skeleton or the ports.
   */
  private buildBodyGeometry(): THREE.BufferGeometry {
    const parts: THREE.BufferGeometry[] = [];
    const index = (id: CharacterJointId): number => CHARACTER_JOINTS.indexOf(id);
    const add = (
      id: CharacterJointId,
      geometry: THREE.BufferGeometry,
      color: number,
      center: readonly [number, number, number],
      scale: readonly [number, number, number] | null = null,
      blend: { readonly from: number; readonly to: number; readonly second: CharacterJointId } | null = null,
    ): void => {
      if (scale !== null) geometry.scale(scale[0], scale[1], scale[2]);
      geometry.translate(center[0], center[1], center[2]);
      parts.push(
        segmentGeometry(
          geometry,
          index(id),
          color,
          blend === null ? null : { from: blend.from, to: blend.to, second: index(blend.second) },
        ),
      );
    };
    const tapered = (
      topRadius: number,
      bottomRadius: number,
      length: number,
      segments = 12,
    ): THREE.BufferGeometry =>
      new THREE.CylinderGeometry(topRadius, bottomRadius, length, segments, 1);
    const ball = (radius: number, width = 12, height = 9): THREE.BufferGeometry =>
      new THREE.SphereGeometry(radius, width, height);
    const box = (width: number, height: number, depth: number): THREE.BufferGeometry =>
      new THREE.BoxGeometry(width, height, depth);

    // Pelvis + tailored work trousers + leather tool belt + brass buckle + hip tool pouch.
    add('hips', tapered(0.148, 0.136, 0.165, 16), PANTS_DARK_COLOR, [0, -0.032, 0], [1.14, 1, 0.8]);
    add('hips', tapered(0.152, 0.152, 0.042, 16), BELT_COLOR, [0, 0.046, 0], [1.15, 1, 0.83]);
    add('hips', box(0.052, 0.038, 0.018), STRAP_COLOR, [0, 0.046, -0.125]);
    add('hips', ball(0.052, 10, 8), BELT_COLOR, [0.165, -0.01, 0.015], [0.65, 1.15, 1.05]);
    add('hips', box(0.034, 0.014, 0.055), STRAP_COLOR, [0.185, 0.025, 0.015]);

    // Natural waist & ribcage: rolled cream work shirt beneath a contoured olive canvas utility vest.
    add('spine', tapered(0.146, 0.148, 0.19, 16), VEST_DARK_COLOR, [0, -0.06, 0], [1.13, 1, 0.77]);
    add('spine', tapered(0.148, 0.156, 0.065, 16), VEST_DARK_COLOR, [0, -0.145, 0.006], [1.14, 1, 0.8]);
    // Back utility belt strip & subtle brass rivet snaps.
    add('spine', tapered(0.148, 0.148, 0.028, 14), BELT_COLOR, [0, -0.11, 0.008], [1.13, 1, 0.8]);

    // Chest: athletic V-taper shirt torso meeting the anatomical shoulder pivot (chest +0.045 = world 1.375)
    // with a sloped shoulder yoke and compact collar cleanly below the chin (world 1.40).
    add('chest', tapered(0.184, 0.146, 0.245, 16), SHIRT_COLOR, [0, -0.078, 0], [1.14, 1, 0.74]);
    // Left & right sculpted vest fronts leaving a natural open shirt V-neck down the center (-Z).
    add('chest', tapered(0.094, 0.08, 0.235, 12), VEST_COLOR, [-0.095, -0.08, -0.018], [1.05, 1, 1.12]);
    add('chest', tapered(0.094, 0.08, 0.235, 12), VEST_COLOR, [0.095, -0.08, -0.018], [1.05, 1, 1.12]);
    // Fitted vest back panel curving over the shoulder blades.
    add('chest', tapered(0.186, 0.15, 0.24, 16), VEST_COLOR, [0, -0.078, 0.022], [1.13, 1, 0.68]);
    // Sloped trapezius/shoulder yoke bridging top of chest into collar and lateral shoulder sockets.
    add('chest', tapered(0.088, 0.186, 0.056, 16), SHIRT_COLOR, [0, 0.05, 0.004], [1.14, 1, 0.72]);
    // Low-profile chest pockets & brass snap dots.
    add('chest', box(0.068, 0.062, 0.018), VEST_DARK_COLOR, [-0.092, -0.058, -0.106]);
    add('chest', box(0.068, 0.062, 0.018), VEST_DARK_COLOR, [0.092, -0.058, -0.106]);
    add('chest', ball(0.007, 6, 5), STRAP_COLOR, [-0.092, -0.037, -0.116]);
    add('chest', ball(0.007, 6, 5), STRAP_COLOR, [0.092, -0.037, -0.116]);
    // Soft folded shirt collar around the neck base, staying cleanly below the chin (world 1.38..1.41).
    add('chest', tapered(0.068, 0.088, 0.034, 14), SHIRT_SHADOW_COLOR, [0, 0.06, 0.006], [1.16, 1, 0.92]);
    // Cross-harness leather straps on the back for rich third-person silhouette behind the worker.
    add('chest', tapered(0.022, 0.022, 0.225, 8), BELT_COLOR, [-0.098, -0.082, 0.11], [1.4, 1, 0.45]);
    add('chest', tapered(0.022, 0.022, 0.225, 8), BELT_COLOR, [0.098, -0.082, 0.11], [1.4, 1, 0.45]);
    add('chest', ball(0.018, 8, 6), STRAP_COLOR, [-0.098, -0.14, 0.116], [1, 0.85, 0.5]);
    add('chest', ball(0.018, 8, 6), STRAP_COLOR, [0.098, -0.14, 0.116], [1, 0.85, 0.5]);
    // Subtle rolled brass-rimmed tool tube tucked along the upper back.
    add('chest', tapered(0.026, 0.026, 0.16, 10), VEST_DARK_COLOR, [0, -0.04, 0.122], [1.2, 1, 0.72]);

    // Neck + natural trapezius slope connecting collar (chest +0.06) to skull base (world 1.41..1.46).
    add('neck', tapered(0.054, 0.076, 0.095, 14), SKIN_SHADOW_COLOR, [0, -0.1, 0.002], [1.18, 1, 0.92]);

    // Head: sculpted human oval cranium, jaw/chin, nose, ears, layered swept hair, expressive eyes & brows.
    add('head', ball(0.102, 18, 14), SKIN_COLOR, [0, -0.072, -0.004], [0.9, 1.08, 0.97]);
    add('head', tapered(0.078, 0.048, 0.095, 14), SKIN_COLOR, [0, -0.154, -0.03], [0.96, 1, 0.88]);
    add('head', ball(0.022, 10, 8), SKIN_SHADOW_COLOR, [0, -0.128, -0.098], [0.72, 1.15, 0.88]);
    add('head', ball(0.02, 8, 6), SKIN_SHADOW_COLOR, [-0.092, -0.082, 0.004], [0.5, 1, 0.75]);
    add('head', ball(0.02, 8, 6), SKIN_SHADOW_COLOR, [0.092, -0.082, 0.004], [0.5, 1, 0.75]);
    // Layered swept dark brown hair (crown, back taper, swept front fringe & sideburns).
    add('head', ball(0.106, 18, 12), HAIR_COLOR, [0, -0.036, 0.022], [0.94, 0.88, 0.99]);
    add('head', ball(0.088, 14, 10), HAIR_HIGHLIGHT_COLOR, [-0.015, 0.01, -0.015], [0.98, 0.56, 0.92]);
    add('head', ball(0.068, 12, 9), HAIR_COLOR, [0, -0.078, 0.078], [1.1, 1.15, 0.58]);
    add('head', ball(0.038, 10, 7), HAIR_COLOR, [-0.08, -0.062, -0.02], [0.4, 1.05, 0.7]);
    add('head', ball(0.038, 10, 7), HAIR_COLOR, [0.08, -0.062, -0.02], [0.4, 1.05, 0.7]);
    // Brows, eyes with sclera highlight, and subtle mouth.
    add('head', box(0.03, 0.009, 0.01), HAIR_COLOR, [-0.04, -0.078, -0.088]);
    add('head', box(0.03, 0.009, 0.01), HAIR_COLOR, [0.04, -0.078, -0.088]);
    add('head', ball(0.014, 8, 6), EYE_WHITE_COLOR, [-0.038, -0.098, -0.089], [1.15, 0.82, 0.45]);
    add('head', ball(0.014, 8, 6), EYE_WHITE_COLOR, [0.038, -0.098, -0.089], [1.15, 0.82, 0.45]);
    add('head', ball(0.008, 8, 6), EYE_COLOR, [-0.038, -0.098, -0.095], [1, 1, 0.55]);
    add('head', ball(0.008, 8, 6), EYE_COLOR, [0.038, -0.098, -0.095], [1, 1, 0.55]);
    add('head', box(0.026, 0.006, 0.008), SKIN_SHADOW_COLOR, [0, -0.152, -0.088]);

    for (const side of ['L', 'R'] as const) {
      const sign = side === 'L' ? -1 : 1;
      const shoulder: CharacterJointId = side === 'L' ? 'shoulderL' : 'shoulderR';
      const upperArm: CharacterJointId = side === 'L' ? 'upperArmL' : 'upperArmR';
      const foreArm: CharacterJointId = side === 'L' ? 'foreArmL' : 'foreArmR';
      const hand: CharacterJointId = side === 'L' ? 'handL' : 'handR';
      const thigh: CharacterJointId = side === 'L' ? 'thighL' : 'thighR';
      const shin: CharacterJointId = side === 'L' ? 'shinL' : 'shinR';
      const foot: CharacterJointId = side === 'L' ? 'footL' : 'footR';

      // Shoulder bridge, armhole and upper-arm cap share the exact anatomical bone pivot (y = 0,
      // world 1.342 m) nestled beneath the sloped vest/shirt yoke (top ~1.38 m) so shoulders slope
      // naturally in idle and arms stay watertight through walk swing, aim, and 90° carry.
      add(shoulder, ball(0.056, 14, 10), VEST_COLOR, [sign * -0.008, 0, 0.002], [1.1, 0.84, 0.98]);
      add(shoulder, ball(0.052, 14, 10), SHIRT_COLOR, [sign * 0.032, 0, 0], [1.06, 0.84, 0.95]);
      add(
        upperArm,
        ball(0.052, 14, 10),
        SHIRT_COLOR,
        [0, 0, 0],
        [0.98, 0.88, 0.96],
        { from: 0.04, to: -0.05, second: shoulder },
      );
      add(
        upperArm,
        tapered(0.054, 0.047, CHARACTER_ARM.upper * 0.56, 14),
        SHIRT_COLOR,
        [0, -CHARACTER_ARM.upper * 0.28, 0],
        null,
        { from: 0.03, to: -0.06, second: shoulder },
      );
      // Rolled-up sleeve cuff ring + bare warm skin bicep connecting cleanly into the elbow.
      add(upperArm, tapered(0.054, 0.052, 0.038, 14), SHIRT_SHADOW_COLOR, [0, -CHARACTER_ARM.upper * 0.56, 0]);
      add(upperArm, tapered(0.047, 0.042, CHARACTER_ARM.upper * 0.44, 12), SKIN_COLOR, [0, -CHARACTER_ARM.upper * 0.78, 0]);
      // Rounded bare elbow + tapered human forearm.
      add(foreArm, ball(0.043, 12, 9), SKIN_SHADOW_COLOR, [0, -0.006, 0.004], [0.96, 1.05, 0.96]);
      add(
        foreArm,
        tapered(0.044, 0.032, CHARACTER_ARM.fore - 0.02, 14),
        SKIN_COLOR,
        [0, -CHARACTER_ARM.fore / 2, 0],
        null,
        { from: 0.02, to: -0.05, second: upperArm },
      );
      // Leather watch strap on the left wrist for subtle craft detail.
      if (side === 'L') {
        add(foreArm, tapered(0.036, 0.035, 0.02, 12), BAND_COLOR, [0, -CHARACTER_ARM.fore + 0.035, 0]);
        add(foreArm, ball(0.011, 8, 6), STRAP_COLOR, [0, -CHARACTER_ARM.fore + 0.035, -0.034], [1, 1, 0.45]);
      }
      // Contoured leather work glove: wrist cuff, rounded palm, tapered fingers, opposable thumb.
      add(hand, tapered(0.037, 0.035, 0.032, 12), GLOVE_CUFF_COLOR, [0, -0.008, 0]);
      add(hand, ball(0.042, 12, 10), GLOVE_COLOR, [0, -0.048, -0.004], [0.95, 1.05, 0.56]);
      add(hand, tapered(0.009, 0.007, 0.052, 8), GLOVE_COLOR, [-0.026, -0.095, -0.006]);
      add(hand, tapered(0.0095, 0.007, 0.058, 8), GLOVE_COLOR, [-0.009, -0.098, -0.007]);
      add(hand, tapered(0.0095, 0.007, 0.056, 8), GLOVE_COLOR, [0.009, -0.097, -0.007]);
      add(hand, tapered(0.0085, 0.0065, 0.048, 8), GLOVE_COLOR, [0.026, -0.093, -0.005]);
      add(hand, tapered(0.01, 0.008, 0.044, 8), GLOVE_COLOR, [sign * -0.041, -0.054, -0.018]);

      // Tailored work trousers: natural thigh taper, subtle leather knee pad, cuff & lace-up boot.
      add(thigh, ball(0.08, 12, 9), PANTS_COLOR, [0, -0.01, 0], [0.98, 1.05, 0.96]);
      add(thigh, tapered(0.082, 0.059, 0.42, 14), PANTS_COLOR, [0, -0.23, 0]);
      add(shin, ball(0.058, 12, 9), PANTS_DARK_COLOR, [0, -0.01, 0], [0.96, 1.02, 0.98]);
      // Subtle contoured knee pad on front of shin joint.
      add(shin, ball(0.042, 10, 8), KNEEPAD_COLOR, [0, -0.015, -0.044], [0.92, 1.08, 0.42]);
      add(
        shin,
        tapered(0.058, 0.046, 0.3, 14),
        PANTS_COLOR,
        [0, -0.16, 0.005],
        null,
        { from: 0.02, to: -0.08, second: thigh },
      );
      add(shin, tapered(0.051, 0.057, 0.11, 14), PANTS_DARK_COLOR, [0, -0.36, 0.005]);
      // Contoured lace-up work boot: rounded toe box + flat lugged sole at exact `CHARACTER_ANKLE_HEIGHT`.
      add(foot, box(0.102, FOOT_HEIGHT - 0.02, 0.21), BOOT_COLOR, [0, -(CHARACTER_ANKLE_HEIGHT - (FOOT_HEIGHT - 0.02) / 2) + 0.01, -0.032]);
      add(foot, ball(0.05, 10, 8), BOOT_COLOR, [0, -(CHARACTER_ANKLE_HEIGHT - 0.036), -0.132], [1.02, 0.68, 0.92]);
      add(foot, box(0.108, 0.02, 0.248), SOLE_COLOR, [0, -(CHARACTER_ANKLE_HEIGHT - 0.01), -0.05]);
      add(foot, tapered(0.052, 0.056, 0.095, 12), BOOT_COLOR, [0, 0.045, 0.038], [0.98, 1, 0.98]);
    }

    const merged = mergeGeometries(parts, false);
    for (const part of parts) if (part !== merged) part.dispose();
    if (merged === null) throw new Error('ERR-RIG-02: body geometry merge failed');
    merged.computeBoundingSphere();
    return merged;
  }
}
