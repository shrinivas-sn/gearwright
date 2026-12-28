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
  MAX_AIM_TWIST,
  aimYawOf,
  clampGripTarget,
  clampTwist,
  splitGrip,
  type GripPoint
} from '../core/arm-ik.ts';
import type { Vec3 } from '../core/vec3.ts';
import type { CharacterFacts } from '../ports/render-port.ts';

/** Palette: a workshop worker who belongs in the level — cloth/skin/leather, brass only as accent. */
const SKIN_COLOR = 0xc68a5e;
const SKIN_SHADOW_COLOR = 0xa96f45;
const HAIR_COLOR = 0x2c2420;
const JACKET_COLOR = 0x4b5d6e;
const JACKET_DARK_COLOR = 0x3a4755;
const SHIRT_COLOR = 0x8d969f;
const PANTS_COLOR = 0x3a4149;
const PANTS_DARK_COLOR = 0x2e343b;
const BOOT_COLOR = 0x33291f;
const SOLE_COLOR = 0x191512;
const GLOVE_COLOR = 0x54483c;
const STRAP_COLOR = 0xb0863f;
const EYE_COLOR = 0x201914;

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
const GRIP_WRIST_CURL = -0.35;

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
  weaponGrip: { readonly rear: Vec3; readonly front: Vec3 } | null;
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
      bone.position.set(offset.x, offset.y, offset.z);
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
      roughness: 0.72,
      metalness: 0.08,
      emissive: 0x2a1f14,
      emissiveIntensity: 0.22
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

    // Feet first: they settle the hip height, which the shoulders (and therefore the grip)
    // ride on. Everything after the pose is presentation-only.
    this.stepFootPlant(state.footGroundY, state.grounded, dt);

    // Square the torso toward the aim *before* the arms are solved: the chest (and therefore the
    // shoulders) turning with the gun is what lets both arms sit on it instead of one crossing the
    // body, and it is why the solved hands stay where the solve put them.
    this.stepAimTwist(state, dt);

    // Carrying: blend the arms from the authored pose onto the solved grip. A carried part is held
    // at two points either side of its centre — both hands on one atom read as touching a prop,
    // not holding one. A drawn weapon aims each hand at its own end of the gun (rear + front).
    const holding = state.carrying && state.holdTarget !== null;
    const blendStep = dt * CARRY_BLEND_RATE;
    this.carryBlend = holding
      ? Math.min(1, this.carryBlend + blendStep)
      : Math.max(0, this.carryBlend - blendStep);
    if (this.carryBlend > 0 && state.holdTarget !== null) {
      const rightX = Math.cos(this.rootYaw);
      const rightZ = -Math.sin(this.rootYaw);
      splitGrip(state.holdTarget, rightX, rightZ, CARRY_HAND_SPREAD, this.carryLeft, this.carryRight);
      this.applyHandAim(this.carryLeft, this.carryRight, this.carryBlend);
    }
    const gripping = !holding && state.weaponGrip !== null;
    this.weaponBlend = gripping
      ? Math.min(1, this.weaponBlend + blendStep)
      : Math.max(0, this.weaponBlend - blendStep);
    if (this.weaponBlend > 0 && state.weaponGrip !== null) {
      this.applyHandAim(state.weaponGrip.front, state.weaponGrip.rear, this.weaponBlend);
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

    // Material feedback: the same "running" and "carrying" reads the marker used to have.
    const running = speed > walkSpeed + (runSpeed - walkSpeed) * 0.5;
    this.material.emissiveIntensity = state.carrying ? 0.55 : running ? 0.45 : 0.22;
    this.material.emissive.setHex(state.carrying ? 0x6b4d12 : 0x2a1f14);

    // A spring arm pulled inside the body would show the inside of the head.
    this.mesh.visible = !(Number.isFinite(state.cameraDistance) && state.cameraDistance < HIDE_BELOW_CAMERA_DISTANCE);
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
    const blendStep = dt * CARRY_BLEND_RATE;
    this.footPlant = grounded
      ? Math.min(1, this.footPlant + blendStep)
      : Math.max(0, this.footPlant - blendStep);
    const rate = Math.min(dt * FOOT_FOLLOW_RATE, 1);
    const phase = this.gait.phase;
    const gaitWeight = this.pose.gaitWeight;

    // 1. Follow the surface under each foot, and work out the plant weight for this frame.
    const weight: Record<'L' | 'R', number> = { L: 0, R: 0 };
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

  /**
   * Read one foot's posed position back into character space, so the plant can solve onto the
   * surface *where the stride put it*. The bones already hold this frame's pose (the root
   * transform and every joint rotation are set before the feet are attended to), so this is the
   * real stride position, not a cached guess. Cheap: four matrix compositions per foot.
   */
  private captureStrideFoot(side: 'L' | 'R'): void {
    const foot = this.bones.get(side === 'L' ? 'footL' : 'footR');
    if (foot === undefined) return;
    foot.updateWorldMatrix(true, false);
    foot.getWorldPosition(this.scratchFootWorld);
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
    const blendStep = dt * HEAD_FOLLOW_RATE;
    this.headBlend = target === null
      ? Math.max(0, this.headBlend - blendStep)
      : Math.min(1, this.headBlend + blendStep);
    if (target === null || this.headBlend <= 0) return;
    const neck = this.bones.get('neck');
    const head = this.bones.get('head');
    if (neck === undefined || head === undefined) return;

    this.scratchLook.set(target.x, target.y, target.z);
    this.scratchLook.sub(this.object.position);
    this.scratchLook.applyAxisAngle(UP, -this.object.rotation.y);
    const rest = HEAD_REST;
    const dx = this.scratchLook.x - rest.x;
    const dy = this.scratchLook.y - (rest.y + this.pose.hipsRise);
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
    this.aimTwist += (desired - this.aimTwist) * Math.min(dt * rate, 1);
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
  private applyHandAim(targetL: Vec3, targetR: Vec3, blend: number): void {
    // One subtree refresh for both arms: the shoulder bones above them are already posed.
    this.object.updateMatrixWorld(true);
    for (const side of ['L', 'R'] as const) {
      const targetWorld = side === 'L' ? targetL : targetR;
      const upperArm = this.bones.get(side === 'L' ? 'upperArmL' : 'upperArmR');
      const foreArm = this.bones.get(side === 'L' ? 'foreArmL' : 'foreArmR');
      const hand = this.bones.get(side === 'L' ? 'handL' : 'handR');
      if (upperArm === undefined || foreArm === undefined) continue;

      upperArm.getWorldPosition(this.scratchShoulder);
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

      // Bone basis: local -Y points along the aim, local +X is the shared bend axis.
      this.scratchY.set(-solved.upperX, -solved.upperY, -solved.upperZ);
      this.scratchX.set(solved.axisX, solved.axisY, solved.axisZ);
      this.scratchZ.crossVectors(this.scratchX, this.scratchY);
      this.scratchMatrix.makeBasis(this.scratchX, this.scratchY, this.scratchZ);
      this.worldQuaternion.setFromRotationMatrix(this.scratchMatrix);

      // Express the solved world orientation in the *actual* parent frame (shoulder bone, posed).
      const parent = upperArm.parent;
      if (parent !== null) {
        parent.getWorldQuaternion(this.parentQuaternion);
        this.worldQuaternion.premultiply(this.parentQuaternion.invert());
      }
      this.poseQuaternion.setFromEuler(upperArm.rotation);
      this.poseQuaternion.slerp(this.worldQuaternion, blend);
      upperArm.quaternion.copy(this.poseQuaternion);
      foreArm.rotation.x += (solved.bend - foreArm.rotation.x) * blend;
      // A gripping wrist curls onto the grip instead of continuing the forearm's line.
      if (hand !== undefined) hand.rotation.x += (GRIP_WRIST_CURL - hand.rotation.x) * blend;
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

    // Pelvis + trousers: seat, belt line and a brass buckle facing the camera (-Z is front).
    add('hips', tapered(0.155, 0.14, 0.17, 14), PANTS_DARK_COLOR, [0, -0.035, 0], [1.18, 1, 0.82]);
    add('hips', box(0.3, 0.045, 0.21), STRAP_COLOR, [0, 0.045, 0]);
    add('hips', box(0.06, 0.035, 0.02), EYE_COLOR, [0, 0.045, -0.105]);
    add('spine', tapered(0.15, 0.155, 0.16, 14), JACKET_DARK_COLOR, [0, -0.075, 0], [1.15, 1, 0.78]);
    // Jacket skirt flares over the hips so the waist never pinches when the legs swing.
    add('spine', tapered(0.155, 0.175, 0.09, 14), JACKET_DARK_COLOR, [0, -0.15, 0.01], [1.18, 1, 0.85]);
    // Chest: broad jacket shoulders tapering to the waist, open collar with shirt beneath.
    add('chest', tapered(0.185, 0.15, 0.22, 16), JACKET_COLOR, [0, -0.1, 0], [1.22, 1, 0.8]);
    add('chest', tapered(0.165, 0.145, 0.2, 14), JACKET_DARK_COLOR, [0, -0.1, 0.045], [1.18, 1, 0.72]);
    add('chest', tapered(0.105, 0.125, 0.17, 12), SHIRT_COLOR, [0, -0.1, -0.055], [1, 1, 0.55]);
    add('chest', box(0.055, 0.09, 0.025), SHIRT_COLOR, [0, -0.035, -0.115]);
    add('chest', tapered(0.035, 0.05, 0.1, 10), STRAP_COLOR, [0, -0.13, -0.115], [1.4, 1, 0.5]);
    // Collar rolls around the neck base; a brass badge catches the light on the back.
    add('chest', tapered(0.075, 0.095, 0.06, 12), JACKET_DARK_COLOR, [0, 0.02, 0.02], [1.25, 1, 1]);
    add('chest', box(0.05, 0.06, 0.015), STRAP_COLOR, [0, -0.06, 0.1]);
    // Backpack straps over the shoulders + waist strap: the TPP camera lives behind the
    // worker, so the back gets its own read — brass buckles, dark leather bands.
    add('chest', box(0.05, 0.2, 0.02), PANTS_DARK_COLOR, [-0.11, -0.1, 0.075]);
    add('chest', box(0.05, 0.2, 0.02), PANTS_DARK_COLOR, [0.11, -0.1, 0.075]);
    add('chest', box(0.055, 0.03, 0.025), STRAP_COLOR, [-0.11, -0.16, 0.075]);
    add('chest', box(0.055, 0.03, 0.025), STRAP_COLOR, [0.11, -0.16, 0.075]);
    add('spine', box(0.26, 0.035, 0.19), STRAP_COLOR, [0, -0.03, 0.01]);
    // Neck + trapezius wedge so the head never floats above the shoulders.
    add('neck', tapered(0.062, 0.085, 0.12, 12), SKIN_SHADOW_COLOR, [0, -0.09, 0.005], [1.35, 1, 0.95]);
    // Head: cranium, tapered jaw, nose, ears, hair cap + bun, brows/eyes/mouth on -Z face.
    add('head', ball(0.105, 16, 12), SKIN_COLOR, [0, -0.075, -0.005], [0.92, 1.08, 0.98]);
    add('head', tapered(0.085, 0.055, 0.1, 12), SKIN_COLOR, [0, -0.16, -0.035], [1, 1, 0.92]);
    add('head', box(0.035, 0.055, 0.04), SKIN_SHADOW_COLOR, [0, -0.135, -0.1]);
    add('head', ball(0.022, 8, 6), SKIN_SHADOW_COLOR, [-0.098, -0.085, 0.005], [0.55, 1, 0.8]);
    add('head', ball(0.022, 8, 6), SKIN_SHADOW_COLOR, [0.098, -0.085, 0.005], [0.55, 1, 0.8]);
    add('head', ball(0.108, 16, 10), HAIR_COLOR, [0, -0.045, 0.028], [0.96, 0.92, 1.0]);
    add('head', ball(0.045, 10, 8), HAIR_COLOR, [0, -0.02, 0.115], [1, 1, 1]);
    add('head', box(0.032, 0.012, 0.012), HAIR_COLOR, [-0.048, -0.085, -0.088]);
    add('head', box(0.032, 0.012, 0.012), HAIR_COLOR, [0.048, -0.085, -0.088]);
    add('head', ball(0.013, 8, 6), EYE_COLOR, [-0.042, -0.1, -0.093], [1, 1, 0.55]);
    add('head', ball(0.013, 8, 6), EYE_COLOR, [0.042, -0.1, -0.093], [1, 1, 0.55]);
    add('head', box(0.028, 0.008, 0.01), SKIN_SHADOW_COLOR, [0, -0.155, -0.095]);

    for (const side of ['L', 'R'] as const) {
      const sign = side === 'L' ? -1 : 1;
      const shoulder: CharacterJointId = side === 'L' ? 'shoulderL' : 'shoulderR';
      const upperArm: CharacterJointId = side === 'L' ? 'upperArmL' : 'upperArmR';
      const foreArm: CharacterJointId = side === 'L' ? 'foreArmL' : 'foreArmR';
      const hand: CharacterJointId = side === 'L' ? 'handL' : 'handR';
      const thigh: CharacterJointId = side === 'L' ? 'thighL' : 'thighR';
      const shin: CharacterJointId = side === 'L' ? 'shinL' : 'shinR';
      const foot: CharacterJointId = side === 'L' ? 'footL' : 'footR';

      // Shoulder cap + jacket sleeve, skin wrist, gloved hand with fingers + thumb.
      add(shoulder, ball(0.075, 12, 9), JACKET_COLOR, [sign * 0.02, -0.01, 0], [1, 1.05, 1]);
      add(
        upperArm,
        tapered(0.062, 0.052, CHARACTER_ARM.upper, 12),
        JACKET_COLOR,
        [0, -CHARACTER_ARM.upper / 2, 0],
        null,
        { from: 0.02, to: -0.06, second: shoulder },
      );
      add(upperArm, tapered(0.056, 0.047, 0.07, 10), JACKET_DARK_COLOR, [0, -CHARACTER_ARM.upper + 0.035, 0]);
      add(foreArm, ball(0.052, 10, 8), JACKET_COLOR, [0, -0.01, 0], [1, 1.1, 1]);
      add(
        foreArm,
        tapered(0.05, 0.038, CHARACTER_ARM.fore, 12),
        SKIN_COLOR,
        [0, -CHARACTER_ARM.fore / 2 - 0.01, 0],
        null,
        { from: 0.02, to: -0.05, second: upperArm },
      );
      add(hand, box(0.075, 0.1, 0.05), GLOVE_COLOR, [0, -0.045, -0.005]);
      add(hand, box(0.018, 0.055, 0.02), GLOVE_COLOR, [-0.028, -0.1, -0.005]);
      add(hand, box(0.018, 0.055, 0.02), GLOVE_COLOR, [-0.009, -0.103, -0.005]);
      add(hand, box(0.018, 0.055, 0.02), GLOVE_COLOR, [0.009, -0.103, -0.005]);
      add(hand, box(0.018, 0.055, 0.02), GLOVE_COLOR, [0.028, -0.1, -0.005]);
      add(hand, box(0.02, 0.05, 0.022), GLOVE_COLOR, [sign * -0.045, -0.05, -0.015], [1, 1, 1]);

      // Thigh + knee, shin + calf, cuffed boot. The sole still sits exactly one ankle-height
      // below the ankle — the height the leg IK plants.
      add(thigh, ball(0.088, 12, 9), PANTS_COLOR, [0, -0.01, 0], [1, 1.1, 1]);
      add(thigh, tapered(0.085, 0.062, 0.42, 12), PANTS_COLOR, [0, -0.23, 0]);
      add(shin, ball(0.06, 10, 8), PANTS_DARK_COLOR, [0, -0.01, 0], [1, 1, 1]);
      add(
        shin,
        tapered(0.06, 0.048, 0.3, 12),
        PANTS_COLOR,
        [0, -0.16, 0.005],
        null,
        { from: 0.02, to: -0.08, second: thigh },
      );
      add(shin, tapered(0.055, 0.062, 0.12, 12), PANTS_DARK_COLOR, [0, -0.36, 0.005]);
      // The foot reaches forward (-Z) so the character has a visible stance direction, and its
      // sole sits exactly `CHARACTER_ANKLE_HEIGHT` below the ankle — the height the leg IK plants.
      add(foot, box(0.11, FOOT_HEIGHT - 0.02, 0.25), BOOT_COLOR, [0, -(CHARACTER_ANKLE_HEIGHT - (FOOT_HEIGHT - 0.02) / 2) + 0.01, -0.05]);
      add(foot, box(0.115, 0.02, 0.255), SOLE_COLOR, [0, -(CHARACTER_ANKLE_HEIGHT - 0.01), -0.05]);
      add(foot, tapered(0.055, 0.058, 0.09, 10), BOOT_COLOR, [0, 0.045, 0.045], [1, 1, 1]);
    }

    const merged = mergeGeometries(parts, false);
    for (const part of parts) if (part !== merged) part.dispose();
    if (merged === null) throw new Error('ERR-RIG-02: body geometry merge failed');
    merged.computeBoundingSphere();
    return merged;
  }
}
