import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';

import { CharacterRig, type CharacterUpdate } from '../../src/adapters/character-rig.ts';
import { CHARACTER_ANKLE_HEIGHT } from '../../src/core/character-pose.ts';

const WALK = 1.8;
const RUN = 4.6;

function makeUpdate(overrides: Partial<CharacterUpdate> = {}): CharacterUpdate {
  return {
    position: { x: 0, y: 0, z: 0 },
    facingYaw: 0,
    speed: 0,
    walkSpeed: WALK,
    runSpeed: RUN,
    grounded: true,
    carrying: false,
    dt: 0.033,
    holdTarget: null,
    weaponGrip: null,
    footGroundY: null,
    lookTarget: null,
    cameraDistance: 4.2,
    ...overrides
  };
}

/** World position of a named bone, with the rig's matrices refreshed first. */
function boneWorld(rig: CharacterRig, name: string): THREE.Vector3 {
  const bone = rig.object.getObjectByName(name);
  if (bone === undefined) throw new Error(`no bone named ${name}`);
  rig.object.updateMatrixWorld(true);
  return bone.getWorldPosition(new THREE.Vector3());
}

describe('CharacterRig — the player’s body (procedural skinned humanoid)', () => {
  it('builds the full skeleton, hidden until the game first puts it somewhere', () => {
    const rig = new CharacterRig();
    try {
      expect(rig.boneCount).toBe(19);
      expect(rig.visible).toBe(false);
      expect(rig.triangleEstimate).toBeGreaterThan(500);
      expect(rig.triangleEstimate).toBeLessThan(20_000);

      rig.update(makeUpdate());
      expect(rig.visible).toBe(true);
    } finally {
      rig.dispose();
    }
  });

  it('stands on the floor with a human footprint and height', () => {
    const rig = new CharacterRig();
    try {
      rig.update(makeUpdate());
      const ankle = boneWorld(rig, 'footL');
      const head = boneWorld(rig, 'head');
      expect(ankle.y).toBeGreaterThan(-0.05);
      expect(ankle.y).toBeLessThan(0.15);
      expect(head.y).toBeGreaterThan(1.5);
      expect(head.y).toBeLessThan(1.75);
      // The player's left is -X, so the left ankle sits to the camera's left from behind.
      expect(ankle.x).toBeLessThan(0);
      expect(boneWorld(rig, 'footR').x).toBeGreaterThan(0);
    } finally {
      rig.dispose();
    }
  });

  it('strides its legs when the player walks — the gait follows distance, not the clock', () => {
    const rig = new CharacterRig();
    try {
      // A quarter of the walk stride puts the cycle at π/2: left leg forward, right leg back.
      rig.update(makeUpdate({ position: { x: 0, y: 0, z: 0 }, speed: WALK }));
      rig.update(makeUpdate({ position: { x: 0, y: 0, z: -0.3875 }, speed: WALK }));
      const kneeL = boneWorld(rig, 'shinL');
      const kneeR = boneWorld(rig, 'shinR');
      expect(kneeL.z).toBeLessThan(kneeR.z - 0.3);

      // Standing still afterwards freezes the stride: only breathing moves the body, by
      // millimetres (a stride left mid-step would jump by decimetres, not millimetres).
      rig.update(makeUpdate({ position: { x: 0, y: 0, z: -0.3875 }, speed: 0, dt: 0.2 }));
      const stillL = boneWorld(rig, 'shinL');
      rig.update(makeUpdate({ position: { x: 0, y: 0, z: -0.3875 }, speed: 0, dt: 0.2 }));
      const stillL2 = boneWorld(rig, 'shinL');
      expect(stillL2.distanceTo(stillL)).toBeLessThan(0.01);
    } finally {
      rig.dispose();
    }
  });

  it('grips a held part: two hands bracket it, not both on the same atom', () => {
    const rig = new CharacterRig();
    try {
      const target = { x: 0, y: 1.3, z: -0.42 }; // in front of the chest, inside arm reach
      const rest = boneWorld(rig, 'handL').distanceTo(boneWorld(rig, 'handR'));

      for (let i = 0; i < 3; i += 1) {
        rig.update(makeUpdate({ carrying: true, holdTarget: target, dt: 0.1 }));
      }
      const left = boneWorld(rig, 'handL');
      const right = boneWorld(rig, 'handR');
      // The hands sit either side of the part's centre (the player's left is -X), so a carry has
      // the width of the thing being carried instead of two hands on one point.
      expect(left.x).toBeLessThan(target.x - 0.1);
      expect(right.x).toBeGreaterThan(target.x + 0.1);
      expect(Math.abs(left.y - target.y)).toBeLessThan(0.08);
      expect(Math.abs(right.z - target.z)).toBeLessThan(0.08);
      expect(left.distanceTo(right)).toBeGreaterThan(0.25);
      expect(left.distanceTo(right)).toBeLessThan(rest);

      // Releasing lets the arms return to the authored pose, which hangs them slightly out.
      for (let i = 0; i < 3; i += 1) {
        rig.update(makeUpdate({ carrying: false, holdTarget: null, dt: 0.1 }));
      }
      expect(boneWorld(rig, 'handL').distanceTo(boneWorld(rig, 'handR'))).toBeGreaterThan(rest * 0.9);
    } finally {
      rig.dispose();
    }
  });

  it('grips a drawn weapon: left hand forward on the barrel, right hand back on the stock', () => {
    const rig = new CharacterRig();
    try {
      // The two grips sit on one line down the shot (as the renderer derives them from the
      // muzzle), so the torso has nothing to twist away from.
      const grip = {
        rear: { x: 0, y: 1.32, z: -0.36 },
        front: { x: 0, y: 1.32, z: -0.48 }
      };
      for (let i = 0; i < 4; i += 1) {
        rig.update(makeUpdate({ weaponGrip: grip, dt: 0.1 }));
      }
      const left = boneWorld(rig, 'handL');
      const right = boneWorld(rig, 'handR');
      expect(Math.hypot(left.x - grip.front.x, left.y - grip.front.y, left.z - grip.front.z)).toBeLessThan(0.12);
      expect(Math.hypot(right.x - grip.rear.x, right.y - grip.rear.y, right.z - grip.rear.z)).toBeLessThan(0.12);
      // Two ends of one gun: the hands stay apart instead of converging on one point.
      expect(left.distanceTo(right)).toBeGreaterThan(0.1);

      // A held part wins over the weapon: the hands leave the gun for the part.
      const part = { x: 0, y: 1.3, z: -0.42 };
      for (let i = 0; i < 4; i += 1) {
        rig.update(makeUpdate({ carrying: true, holdTarget: part, weaponGrip: grip, dt: 0.1 }));
      }
      const carriedL = boneWorld(rig, 'handL');
      expect(carriedL.x).toBeLessThan(part.x - 0.1);
      expect(Math.abs(carriedL.y - part.y)).toBeLessThan(0.08);
    } finally {
      rig.dispose();
    }
  });

  it('keeps a settled grip still — no drift, no per-frame chatter', () => {
    const rig = new CharacterRig();
    try {
      // Two hands on one gun, held still in the world. The old solve read the *rest* shoulder
      // and ignored the hips/spine the gait rotates, so the hand orbited the target as the body
      // breathed and walked. A settled solve must be still to within a millimetre.
      const grip = { rear: { x: 0, y: 1.3, z: -0.4 }, front: { x: 0, y: 1.32, z: -0.5 } };
      for (let i = 0; i < 60; i += 1) {
        rig.update(makeUpdate({ weaponGrip: grip, dt: 1 / 60 }));
      }
      let previousL = boneWorld(rig, 'handL');
      let previousR = boneWorld(rig, 'handR');
      let worst = 0;
      for (let i = 0; i < 60; i += 1) {
        rig.update(makeUpdate({ weaponGrip: grip, dt: 1 / 60 }));
        const left = boneWorld(rig, 'handL');
        const right = boneWorld(rig, 'handR');
        worst = Math.max(worst, left.distanceTo(previousL), right.distanceTo(previousR));
        previousL = left;
        previousR = right;
      }
      expect(worst).toBeLessThan(0.002);
    } finally {
      rig.dispose();
    }
  });

  it('aims at a grip it cannot reach instead of inventing a pose', () => {
    const rig = new CharacterRig();
    try {
      // A part held 2 m out: the hand reaches its own length along the line to it, and keeps
      // pointing at the part. Locking the elbow straight while the hand sits wherever is worse.
      const grip = { rear: { x: 0, y: 1.3, z: -2.2 }, front: { x: 0, y: 1.3, z: -2.4 } };
      for (let i = 0; i < 30; i += 1) {
        rig.update(makeUpdate({ weaponGrip: grip, dt: 1 / 60 }));
      }
      const shoulder = boneWorld(rig, 'upperArmL');
      const hand = boneWorld(rig, 'handL');
      const length = hand.distanceTo(shoulder);
      expect(length).toBeGreaterThan(0.5);
      expect(length).toBeLessThan(0.56);
      const direction = hand.clone().sub(shoulder).normalize();
      const wanted = new THREE.Vector3(
        grip.front.x - shoulder.x,
        grip.front.y - shoulder.y,
        grip.front.z - shoulder.z
      ).normalize();
      expect(direction.dot(wanted)).toBeGreaterThan(0.999);
    } finally {
      rig.dispose();
    }
  });

  it('squares the chest toward the aim, leaving the feet where the walk put them', () => {
    const rig = new CharacterRig();
    try {
      // A grip angled to the player's right (+X): the upper body turns that way, the legs do not.
      const grip = { rear: { x: 0, y: 1.3, z: -0.45 }, front: { x: 0.4, y: 1.3, z: -0.45 } };
      for (let i = 0; i < 60; i += 1) {
        rig.update(makeUpdate({ weaponGrip: grip, dt: 1 / 30 }));
      }
      const chest = rig.object.getObjectByName('chest');
      const foot = rig.object.getObjectByName('footL');
      if (chest === undefined || foot === undefined) throw new Error('rig is missing a bone');
      rig.object.updateMatrixWorld(true);
      const chestForward = new THREE.Vector3(0, 0, -1).applyQuaternion(
        chest.getWorldQuaternion(new THREE.Quaternion())
      );
      expect(chestForward.x).toBeGreaterThan(0.3);

      // The hips were never twisted, so the foot still points where the character faces (-Z).
      const footForward = new THREE.Vector3(0, 0, -1).applyQuaternion(
        foot.getWorldQuaternion(new THREE.Quaternion())
      );
      expect(Math.abs(footForward.x)).toBeLessThan(0.2);

      // The head looks at what the player is looking at, not where the chest happens to point:
      // with the body squared 0.9 rad toward the gun and the look target dead ahead, the face
      // must still be near -Z. Without the twist correction the head overshoots by the twist.
      const head = rig.object.getObjectByName('head');
      if (head === undefined) throw new Error('rig is missing a bone');
      const look = { x: 0, y: 1.6, z: -6 };
      for (let i = 0; i < 30; i += 1) {
        rig.update(makeUpdate({ weaponGrip: grip, lookTarget: look, dt: 1 / 30 }));
      }
      rig.object.updateMatrixWorld(true);
      const headForward = new THREE.Vector3(0, 0, -1)
        .applyQuaternion(head.getWorldQuaternion(new THREE.Quaternion()))
        .setY(0)
        .normalize();
      const wanted = new THREE.Vector3(look.x, 0, look.z).normalize();
      expect(headForward.dot(wanted)).toBeGreaterThan(0.93);
    } finally {
      rig.dispose();
    }
  });

  it('plants each foot on its own surface, knee forward, pelvis dropping to reach', () => {
    const rig = new CharacterRig();
    try {
      // Standing still, a crate top under the left foot only (enough frames for exponential
      // plant damping to settle, exactly as the game's own frame loop would).
      for (let i = 0; i < 6; i += 1) {
        rig.update(makeUpdate({ footGroundY: { left: 0.4, right: 0 }, dt: 0.1 }));
      }
      const ankleL = boneWorld(rig, 'footL');
      const ankleR = boneWorld(rig, 'footR');
      expect(ankleL.y).toBeCloseTo(0.4 + CHARACTER_ANKLE_HEIGHT, 2);
      expect(ankleR.y).toBeCloseTo(CHARACTER_ANKLE_HEIGHT, 2);
      // The raised leg's knee folds forward (the facing direction), never sideways.
      const knee = boneWorld(rig, 'shinL');
      const hip = boneWorld(rig, 'thighL');
      expect(knee.z).toBeLessThan(hip.z - 0.05);
      expect(Math.abs(knee.x - hip.x)).toBeLessThan(0.1);

      // Flat ground: both feet on the floor, nothing floating (update clamps dt to 0.25 s).
      for (let i = 0; i < 2; i += 1) {
        rig.update(makeUpdate({ footGroundY: { left: 0, right: 0 }, dt: 0.25 }));
      }
      expect(boneWorld(rig, 'footL').y).toBeCloseTo(CHARACTER_ANKLE_HEIGHT, 2);
      expect(boneWorld(rig, 'footR').y).toBeCloseTo(CHARACTER_ANKLE_HEIGHT, 2);

      // Nothing under the feet: the legs keep their authored gait, no planting.
      rig.update(makeUpdate({ footGroundY: null, dt: 0.5 }));
      expect(rig.visible).toBe(true);
    } finally {
      rig.dispose();
    }
  });

  it('keeps the foot that carries the body planted, and lets the other one lift', () => {
    const rig = new CharacterRig();
    try {
      const WALK_SPEED = 2.2;
      const STEP = 1 / 30;
      let z = 0;
      const samples: Array<{
        bodyZ: number;
        Lz: number;
        Rz: number;
        Ly: number;
        Ry: number;
        wL: number;
        wR: number;
      }> = [];
      // Two full strides (STRIDE_WALK = 1.55 m) of ordinary walking on flat ground.
      for (let i = 0; i < Math.ceil((3.1 / WALK_SPEED) / STEP); i += 1) {
        z -= WALK_SPEED * STEP;
        rig.update(
          makeUpdate({
            position: { x: 0, y: 0, z },
            speed: WALK_SPEED,
            footGroundY: { left: 0, right: 0 }
          })
        );
        const left = boneWorld(rig, 'footL');
        const right = boneWorld(rig, 'footR');
        const weights = rig.footPlantWeights;
        // Character-space fore/aft (the body faces -Z): what the foot does *relative* to the
        // body. World motion is this plus the body's own travel.
        samples.push({
          bodyZ: z,
          Lz: left.z - z,
          Rz: right.z - z,
          Ly: left.y,
          Ry: right.y,
          wL: weights.left,
          wR: weights.right
        });
      }

      // Split the walk by plant weight. A foot the game says is carrying the body must be slow
      // in the world (it may creep — no rig is exact — but it must not skate along with the
      // body); a foot it says is free is the fast one, because that foot is swinging. Putting
      // the weight on the wrong half of the gait fails both halves of this: the "planted" foot
      // then moves at swing speed, and the free one is the one dragging on the floor.
      let carryingSpeed = 0;
      let carryingFrames = 0;
      let freeSpeed = 0;
      let freeFrames = 0;
      for (const side of ['L', 'R'] as const) {
        for (let i = 1; i < samples.length; i += 1) {
          const cur = samples[i]!;
          const prev = samples[i - 1]!;
          const bodyStep = Math.abs(cur.bodyZ - prev.bodyZ);
          if (bodyStep < 1e-6) continue;
          const footStep = Math.abs(
            (side === 'L' ? cur.Lz : cur.Rz) + cur.bodyZ - ((side === 'L' ? prev.Lz : prev.Rz) + prev.bodyZ)
          );
          const speed = footStep / bodyStep; // 1 = skating with the body, 0 = pinned to the ground
          const weight = side === 'L' ? cur.wL : cur.wR;
          if (weight >= 0.7) {
            carryingSpeed += speed;
            carryingFrames += 1;
          } else if (weight <= 0.2) {
            freeSpeed += speed;
            freeFrames += 1;
          }
        }
      }
      expect(carryingFrames).toBeGreaterThan(5);
      expect(freeFrames).toBeGreaterThan(5);
      expect(carryingSpeed / carryingFrames).toBeLessThan(0.6);
      expect(freeSpeed / freeFrames).toBeGreaterThan(1.2);

      // The swinging foot clears the floor instead of being held down on it.
      const highest = Math.max(...samples.map((s) => Math.max(s.Ly, s.Ry)));
      expect(highest).toBeGreaterThan(CHARACTER_ANKLE_HEIGHT + 0.15);
    } finally {
      rig.dispose();
    }
  });

  it('turns the head toward what the player is aiming at, and back again', () => {
    const rig = new CharacterRig();
    try {
      const face = (): THREE.Vector3 => {
        const head = rig.object.getObjectByName('head');
        if (head === undefined) throw new Error('no head bone');
        rig.object.updateMatrixWorld(true);
        const quaternion = head.getWorldQuaternion(new THREE.Quaternion());
        return new THREE.Vector3(0, 0, -1).applyQuaternion(quaternion);
      };
      const target = { x: 0.5, y: 1.7, z: -1.2 };
      for (let i = 0; i < 6; i += 1) rig.update(makeUpdate({ lookTarget: target, dt: 0.1 }));
      const aimed = new THREE.Vector3(target.x, target.y - 1.6, target.z).normalize();
      expect(face().dot(aimed)).toBeGreaterThan(0.9);

      // With no target the head returns to the posed direction (dead ahead, -Z).
      for (let i = 0; i < 8; i += 1) rig.update(makeUpdate({ lookTarget: null, dt: 0.1 }));
      expect(face().dot(new THREE.Vector3(0, 0, -1))).toBeGreaterThan(0.99);
    } finally {
      rig.dispose();
    }
  });

  it('reports live hands and the grip target for tooling', () => {
    const rig = new CharacterRig();
    try {
      // Free hands: no grip target, but both hand positions are still reported.
      rig.update(makeUpdate());
      const free = rig.facts();
      expect(free.holding).toBe(false);
      expect(free.hold).toBeNull();
      expect(free.handL).toBeDefined();
      expect(free.handR).toBeDefined();

      // Gripping: hands ease onto the target, and facts report both ends of the grip.
      const target = { x: 0, y: 1.3, z: -0.42 };
      for (let i = 0; i < 3; i += 1) {
        rig.update(makeUpdate({ carrying: true, holdTarget: target, dt: 0.1 }));
      }
      const grip = rig.facts();
      expect(grip.holding).toBe(true);
      expect(grip.hold).toEqual({ x: target.x, y: target.y, z: target.z });
      expect(grip.handL).toBeDefined();
      expect(grip.handR).toBeDefined();
      if (grip.handL === undefined || grip.handR === undefined || grip.hold === null) return;
      // Each hand is on its own side of the part's centre (a two-handed carry has width).
      expect(grip.handL.x).toBeLessThan(target.x - 0.1);
      expect(grip.handR.x).toBeGreaterThan(target.x + 0.1);
      expect(Math.abs(grip.handL.y - target.y)).toBeLessThan(0.08);
    } finally {
      rig.dispose();
    }
  });

  it('hides the body when the camera arm is pulled inside it', () => {
    const rig = new CharacterRig();
    try {
      rig.update(makeUpdate({ cameraDistance: 4.2 }));
      expect(rig.visible).toBe(true);
      rig.update(makeUpdate({ cameraDistance: 0.5 }));
      expect(rig.visible).toBe(false);
      rig.update(makeUpdate({ cameraDistance: 0.8 }));
      expect(rig.visible).toBe(false);
      rig.update(makeUpdate({ cameraDistance: 1.2 }));
      expect(rig.visible).toBe(true);
    } finally {
      rig.dispose();
    }
  });

  it('survives non-finite state without corrupting a bone, and disposes cleanly', () => {
    const rig = new CharacterRig();
    rig.update(
      makeUpdate({
        position: { x: Number.NaN, y: 0, z: Number.POSITIVE_INFINITY },
        facingYaw: Number.NaN,
        speed: Number.NaN,
        walkSpeed: 0,
        runSpeed: Number.NaN,
        dt: Number.NaN,
        cameraDistance: Number.NaN
      })
    );
    const hand = boneWorld(rig, 'handL');
    expect(Number.isFinite(hand.x)).toBe(true);
    expect(Number.isFinite(hand.y)).toBe(true);
    expect(Number.isFinite(hand.z)).toBe(true);
    // A non-finite camera distance cannot be "too close", so the body stays drawn.
    expect(rig.visible).toBe(true);

    rig.dispose();
    expect(rig.object.children.length).toBe(0);
  });

  it('makes dispose() idempotent so geometry, material, and skeleton are freed exactly once', () => {
    const rig = new CharacterRig();
    const internal = rig as unknown as {
      geometry: THREE.BufferGeometry;
      material: THREE.Material;
      skeleton: THREE.Skeleton;
      bones: Map<string, THREE.Bone>;
    };
    const geomSpy = vi.spyOn(internal.geometry, 'dispose');
    const matSpy = vi.spyOn(internal.material, 'dispose');
    const skeletonSpy = vi.spyOn(internal.skeleton, 'dispose');

    rig.dispose();
    rig.dispose();

    expect(geomSpy).toHaveBeenCalledTimes(1);
    expect(matSpy).toHaveBeenCalledTimes(1);
    expect(skeletonSpy).toHaveBeenCalledTimes(1);
    expect(rig.object.children).toHaveLength(0);
    expect(internal.bones.size).toBe(0);
  });

  it('guards emissive material writes on state change and gates weaponBlend during meleeProgress', () => {
    const rig = new CharacterRig();
    const internal = rig as unknown as {
      material: THREE.MeshStandardMaterial;
      weaponBlend: number;
    };
    try {
      const hexSpy = vi.spyOn(internal.material.emissive, 'setHex');
      rig.update(makeUpdate({ speed: 0 }));
      rig.update(makeUpdate({ speed: 0 }));
      rig.update(makeUpdate({ speed: 0 }));
      expect(hexSpy).toHaveBeenCalledTimes(1);

      rig.update(makeUpdate({ carrying: true, holdTarget: { x: 0, y: 1.3, z: -0.4 } }));
      expect(hexSpy).toHaveBeenCalledTimes(2);

      // weaponBlend must not ramp up while a melee slash is active.
      const grip = { rear: { x: 0, y: 1.32, z: -0.36 }, front: { x: 0, y: 1.32, z: -0.48 } };
      rig.update(makeUpdate({ carrying: false, weaponGrip: grip, meleeProgress: 0.4, dt: 0.1 }));
      expect(internal.weaponBlend).toBe(0);
    } finally {
      rig.dispose();
    }
  });
});
