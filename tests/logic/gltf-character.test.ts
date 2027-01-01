import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';

import {
  CHARACTER_SOCKET_SPECS,
  GltfCharacterBody
} from '../../src/adapters/gltf-character.ts';
import { CharacterRig } from '../../src/adapters/character-rig.ts';
import {
  FOREARM_PRONATION_LIMIT,
  FOREARM_SUPINATION_LIMIT
} from '../../src/core/arm-ik.ts';
import {
  clipFraction,
  createDirectionalWeights,
  smoothDirectionalWeights
} from '../../src/core/character-clips.ts';
import type { CharacterUpdate } from '../../src/adapters/character-rig.ts';

function makeUpdate(overrides: Partial<CharacterUpdate> = {}): CharacterUpdate {
  return {
    position: { x: 0, y: 0, z: 0 },
    facingYaw: 0,
    speed: 0,
    walkSpeed: 1.8,
    runSpeed: 4.2,
    grounded: true,
    carrying: false,
    dt: 1 / 60,
    holdTarget: null,
    weaponGrip: null,
    footGroundY: null,
    lookTarget: null,
    cameraDistance: 4.2,
    crouched: false,
    prone: false,
    sprinting: false,
    lean: 0,
    vaulting: false,
    landDip: 0,
    ...overrides
  };
}

function createHazmatLikeRig(rawHeight = 1.92) {
  const scene = new THREE.Group();
  const makeBone = (name: string, parent: THREE.Object3D | null, x = 0, y = 0, z = 0) => {
    const b = new THREE.Bone();
    b.name = name;
    b.position.set(x, y, z);
    parent?.add(b);
    return b;
  };

  const root = makeBone('root', null, 0, 0, 0);
  const pelvis = makeBone('pelvis', root, 0, 0.94, -0.05);
  const spine1 = makeBone('spine_01', pelvis, 0, 0.1, 0.02);
  const spine2 = makeBone('spine_02', spine1, 0, 0.13, 0.01);
  const spine3 = makeBone('spine_03', spine2, 0, 0.15, 0);
  const neck = makeBone('neck_01', spine3, 0, 0.19, -0.04);
  const head = makeBone('head', neck, 0, 0.11, 0.06);

  const clavL = makeBone('clavicle_l', spine3, 0.05, 0.16, 0);
  const upperL = makeBone('upperarm_l', clavL, 0.12, 0, -0.02);
  const lowerL = makeBone('lowerarm_l', upperL, 0.3, 0, 0);
  const handL = makeBone('hand_l', lowerL, 0.28, 0, 0);
  const midL = makeBone('middle_01_l', handL, 0.09, 0, 0);

  const clavR = makeBone('clavicle_r', spine3, -0.05, 0.16, 0);
  const upperR = makeBone('upperarm_r', clavR, -0.12, 0, -0.02);
  const lowerR = makeBone('lowerarm_r', upperR, -0.3, 0, 0);
  const handR = makeBone('hand_r', lowerR, -0.28, 0, 0);
  const midR = makeBone('middle_01_r', handR, -0.09, 0, 0);

  const thighL = makeBone('thigh_l', pelvis, 0.1, 0.01, 0.02);
  const calfL = makeBone('calf_l', thighL, 0, -0.43, 0);
  const footL = makeBone('foot_l', calfL, 0, -0.43, -0.05);
  // +Z toe simulates Mesh2Motion facing (+Z -> yawOffset = PI).
  const ballL = makeBone('ball_l', footL, 0, -0.08, 0.16);

  const thighR = makeBone('thigh_r', pelvis, -0.1, 0.01, 0.02);
  const calfR = makeBone('calf_r', thighR, 0, -0.43, 0);
  const footR = makeBone('foot_r', calfR, 0, -0.43, -0.05);
  const ballR = makeBone('ball_r', footR, 0, -0.08, 0.16);

  const bones = [
    root, pelvis, spine1, spine2, spine3, neck, head,
    clavL, upperL, lowerL, handL, midL,
    clavR, upperR, lowerR, handR, midR,
    thighL, calfL, footL, ballL,
    thighR, calfR, footR, ballR
  ];
  const skeleton = new THREE.Skeleton(bones);
  const geometry = new THREE.BoxGeometry(0.4, rawHeight, 0.3);
  geometry.translate(0, rawHeight / 2, 0);
  const count = geometry.getAttribute('position').count;
  const skinIndex = new Uint16Array(count * 4);
  const skinWeight = new Float32Array(count * 4);
  for (let i = 0; i < count; i += 1) skinWeight[i * 4] = 1;
  geometry.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(skinIndex, 4));
  geometry.setAttribute('skinWeight', new THREE.Float32BufferAttribute(skinWeight, 4));

  const mesh = new THREE.SkinnedMesh(geometry, new THREE.MeshBasicMaterial());
  mesh.add(root);
  mesh.bind(skeleton);
  scene.add(mesh);

  const clips = ['Idle_Subtle', 'Walk', 'Sprint', 'Crouch_Idle', 'Crouch_Walk', 'Crawl'].map(
    (name) =>
      new THREE.AnimationClip(name, 1, [
        new THREE.VectorKeyframeTrack('pelvis.position', [0, 1], [0, 0.94, -0.05, 0, 0.94, -0.05])
      ])
  );

  const body = new GltfCharacterBody(scene, clips, 1.8);
  return { body, spine3, pelvis, handR };
}

describe('GltfCharacterBody — bone sockets & perf cache', () => {
  it('creates all 5 static attachment sockets at real-world meter scale on the right bones', () => {
    const { body, spine3, pelvis, handR } = createHazmatLikeRig(1.92);
    try {
      expect([...body.getSocketNames()].sort()).toEqual([
        'backpack',
        'hand',
        'primary1',
        'primary2',
        'sidearm'
      ]);

      const bp = spine3.getObjectByName('socket_backpack')!;
      const p1 = spine3.getObjectByName('socket_primary1')!;
      const p2 = spine3.getObjectByName('socket_primary2')!;
      const sidearm = pelvis.getObjectByName('socket_sidearm')!;
      const hand = handR.getObjectByName('socket_hand')!;

      expect(bp).toBeDefined();
      expect(p1).toBeDefined();
      expect(p2).toBeDefined();
      expect(sidearm).toBeDefined();
      expect(hand).toBeDefined();

      // World scale of socket should cancel model height normalization (1.8 / 1.92).
      body.update(makeUpdate({ facingYaw: 0 }));
      body.object.updateMatrixWorld(true);
      const ws = new THREE.Vector3();
      bp.getWorldScale(ws);
      expect(ws.x).toBeCloseTo(1, 4);
      expect(ws.y).toBeCloseTo(1, 4);
      expect(ws.z).toBeCloseTo(1, 4);

      // Verify backpack sits behind torso (world +Z when facing -Z at yaw 0)
      // and right-hip sidearm sits on world +X (hazmat -X flipped by PI yawOffset).
      const spinePos = spine3.getWorldPosition(new THREE.Vector3());
      const bpPos = bp.getWorldPosition(new THREE.Vector3());
      expect(bpPos.z - spinePos.z).toBeCloseTo(-CHARACTER_SOCKET_SPECS.backpack.offset[2], 3);

      const pelvPos = pelvis.getWorldPosition(new THREE.Vector3());
      const hipPos = sidearm.getWorldPosition(new THREE.Vector3());
      expect(hipPos.x - pelvPos.x).toBeCloseTo(-CHARACTER_SOCKET_SPECS.sidearm.offset[0], 3);

      // Backpack rotation matches glTF max.z=0 / -Z exterior convention.
      expect(bp.rotation.x).toBeCloseTo(0, 5);
      expect(bp.rotation.y).toBeCloseTo(0, 5);
      expect(bp.rotation.z).toBeCloseTo(0, 5);

      // Slung rifles must point mostly UP (+Y > 0.85) and diagonally left/right with flat side flush to back.
      const q1 = new THREE.Quaternion().setFromEuler(p1.rotation);
      const q2 = new THREE.Quaternion().setFromEuler(p2.rotation);
      const muz1 = new THREE.Vector3(0, 0, 1).applyQuaternion(q1);
      const muz2 = new THREE.Vector3(0, 0, 1).applyQuaternion(q2);
      const side1 = new THREE.Vector3(1, 0, 0).applyQuaternion(q1);
      const side2 = new THREE.Vector3(1, 0, 0).applyQuaternion(q2);
      expect(muz1.y).toBeGreaterThan(0.85);
      expect(muz1.x).toBeGreaterThan(0.3);
      expect(Math.abs(muz1.z)).toBeLessThan(0.05);
      expect(Math.abs(side1.z)).toBeGreaterThan(0.99);
      expect(muz2.y).toBeGreaterThan(0.85);
      expect(muz2.x).toBeLessThan(-0.3);
      expect(Math.abs(muz2.z)).toBeLessThan(0.05);
      expect(Math.abs(side2.z)).toBeGreaterThan(0.99);

      // Sidearm holster hangs downward along outer thigh (never sticking backward horizontally).
      const qSide = new THREE.Quaternion().setFromEuler(sidearm.rotation);
      const sideMuz = new THREE.Vector3(0, 0, 1).applyQuaternion(qSide);
      expect(sideMuz.y).toBeLessThan(-0.9);
      expect(Math.abs(sideMuz.x)).toBeLessThan(0.05);

      // Hand socket maps weapon muzzle (+Z) along hand_r +Y (forward in pistol-idle/aim/prone)
      // and top rail (+Y) along hand_r +Z (upward).
      const qHand = new THREE.Quaternion().setFromEuler(hand.rotation);
      const handMuz = new THREE.Vector3(0, 0, 1).applyQuaternion(qHand);
      const handTop = new THREE.Vector3(0, 1, 0).applyQuaternion(qHand);
      expect(handMuz.y).toBeGreaterThan(0.99);
      expect(handTop.z).toBeGreaterThan(0.99);

      // Auto-seat slings flush behind equipped backpack depth (no floating gap on Lv1, no clipping on Lv3).
      const packLv1 = new THREE.Mesh(
        new THREE.BoxGeometry(0.28, 0.35, 0.136),
        new THREE.MeshBasicMaterial()
      );
      body.setBackpackObject(packLv1);
      body.object.updateMatrixWorld(true);
      const bpPosAfter = bp.getWorldPosition(new THREE.Vector3());
      const p1Pos = p1.getWorldPosition(new THREE.Vector3());
      const p2Pos = p2.getWorldPosition(new THREE.Vector3());
      expect(p1Pos.z - bpPosAfter.z).toBeCloseTo(0.136 + 0.04, 2);
      expect(p2Pos.z - bpPosAfter.z).toBeCloseTo(0.136 + 0.065, 2);
      body.setBackpackObject(null);
      packLv1.geometry.dispose();
      (packLv1.material as THREE.Material).dispose();
    } finally {
      body.dispose();
    }
  });

  it('mounts/swaps/detaches backpack, holstered weapons, and active weapon with frustumCulled disabled', () => {
    const { body } = createHazmatLikeRig();
    const bpGroup = new THREE.Group();
    const bpMesh = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.4, 0.15), new THREE.MeshBasicMaterial());
    bpGroup.add(bpMesh);

    const rifle = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.18, 0.7), new THREE.MeshBasicMaterial());
    const smg = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.16, 0.45), new THREE.MeshBasicMaterial());
    const pistol = new THREE.Mesh(new THREE.BoxGeometry(0.04, 0.12, 0.2), new THREE.MeshBasicMaterial());

    try {
      expect(body.setBackpackObject(bpGroup)).toBe(true);
      expect(bpMesh.frustumCulled).toBe(false);
      expect(bpGroup.parent?.name).toBe('socket_backpack');

      expect(body.setHolsteredWeapon('primary1', rifle)).toBe(true);
      expect(rifle.frustumCulled).toBe(false);
      expect(rifle.parent?.name).toBe('socket_primary1');

      expect(body.setHolsteredWeapon('primary2', smg)).toBe(true);
      expect(smg.parent?.name).toBe('socket_primary2');

      expect(body.setHolsteredWeapon('sidearm', pistol)).toBe(true);
      expect(pistol.parent?.name).toBe('socket_sidearm');

      // Moving active weapon from sling to hand cleanly reparents without disposing.
      expect(body.setHolsteredWeapon('primary1', null)).toBe(true);
      expect(rifle.parent).toBeNull();
      expect(body.setActiveWeaponObject(rifle)).toBe(true);
      expect(rifle.parent?.name).toBe('socket_hand');

      // Detach all before body.dispose() so caller retains ownership of pooled gear.
      expect(body.setBackpackObject(null)).toBe(true);
      expect(body.setHolsteredWeapon('primary2', null)).toBe(true);
      expect(body.setHolsteredWeapon('sidearm', null)).toBe(true);
      expect(body.setActiveWeaponObject(null)).toBe(true);
    } finally {
      body.dispose();
      bpMesh.geometry.dispose();
      (bpMesh.material as THREE.Material).dispose();
      rifle.geometry.dispose();
      (rifle.material as THREE.Material).dispose();
      smg.geometry.dispose();
      (smg.material as THREE.Material).dispose();
      pistol.geometry.dispose();
      (pistol.material as THREE.Material).dispose();
    }
  });

  it('reuses cached world matrices between update() and facts() and skips full traversal when prone empty-handed', () => {
    const { body } = createHazmatLikeRig();
    try {
      const spy = vi.spyOn(body.object, 'updateMatrixWorld');

      // Carrying triggers 1 sync in update(); subsequent facts() MUST NOT trigger a 2nd full traversal.
      body.update(
        makeUpdate({
          carrying: true,
          holdTarget: { x: 0, y: 1.25, z: -0.45 },
          dt: 0.05
        })
      );
      expect(spy).toHaveBeenCalledTimes(1);
      const facts = body.facts();
      expect(facts.handL).toBeDefined();
      expect(spy).toHaveBeenCalledTimes(1);

      // Empty-handed prone with authored Crawl clip: zero full-tree updateMatrixWorld(true) calls in update().
      spy.mockClear();
      for (let i = 0; i < 15; i += 1) {
        body.update(makeUpdate({ prone: true, speed: 1.2, dt: 0.05 }));
      }
      expect(spy).toHaveBeenCalledTimes(0);
    } finally {
      body.dispose();
    }
  });

  it('aligns socket_hand weapon muzzle (+Z) along weaponGrip in stand and prone, and restores base rotation on release', () => {
    const { body, handR } = createHazmatLikeRig();
    const rifle = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.16, 0.6), new THREE.MeshBasicMaterial());
    const handSocket = handR.getObjectByName('socket_hand')!;
    const baseQuat = handSocket.quaternion.clone();
    const worldQuat = new THREE.Quaternion();
    const muzzle = new THREE.Vector3();
    const top = new THREE.Vector3();
    try {
      body.setActiveWeaponObject(rifle);

      // Stand: grip forward along -Z
      for (let i = 0; i < 12; i += 1) {
        body.update(
          makeUpdate({
            stance: 'stand',
            weaponGrip: {
              rear: { x: 0.04, y: 1.42, z: -0.18 },
              front: { x: 0.04, y: 1.42, z: -0.36 }
            },
            dt: 0.05
          })
        );
      }
      body.object.updateMatrixWorld(true);
      handSocket.getWorldQuaternion(worldQuat);
      muzzle.set(0, 0, 1).applyQuaternion(worldQuat);
      top.set(0, 1, 0).applyQuaternion(worldQuat);
      expect(muzzle.z).toBeLessThan(-0.99);
      expect(Math.abs(muzzle.y)).toBeLessThan(0.02);
      expect(top.y).toBeGreaterThan(0.99);

      // Prone: grip flat forward along -Z at belly height (never vertical skyward!)
      for (let i = 0; i < 15; i += 1) {
        body.update(
          makeUpdate({
            stance: 'prone',
            prone: true,
            weaponGrip: {
              rear: { x: 0.04, y: 0.26, z: -0.18 },
              front: { x: 0.04, y: 0.26, z: -0.36 }
            },
            dt: 0.05
          })
        );
      }
      body.object.updateMatrixWorld(true);
      handSocket.getWorldQuaternion(worldQuat);
      muzzle.set(0, 0, 1).applyQuaternion(worldQuat);
      top.set(0, 1, 0).applyQuaternion(worldQuat);
      expect(muzzle.z).toBeLessThan(-0.99);
      expect(Math.abs(muzzle.y)).toBeLessThan(0.02);
      expect(top.y).toBeGreaterThan(0.99);

      // Release weapon grip (holster / carry) restores authored socket_hand base rotation.
      body.update(makeUpdate({ carrying: true, weaponGrip: null, holdTarget: { x: 0, y: 1.2, z: -0.5 }, dt: 0.05 }));
      expect(handSocket.quaternion.angleTo(baseQuat)).toBeLessThan(1e-4);

      body.setActiveWeaponObject(null);
    } finally {
      body.dispose();
      rifle.geometry.dispose();
      (rifle.material as THREE.Material).dispose();
    }
  });

  it('smoothDirectionalWeights exponentially cross-fades while keeping total weight normalized to 1.0', () => {
    const current = createDirectionalWeights();
    const target = createDirectionalWeights();
    target.idle = 0;
    target.sprint = 1;

    smoothDirectionalWeights(current, target, 0.25);
    expect(current.idle).toBeCloseTo(0.75, 4);
    expect(current.sprint).toBeCloseTo(0.25, 4);
    expect(current.idle + current.sprint).toBeCloseTo(1, 5);

    for (let i = 0; i < 40; i += 1) {
      smoothDirectionalWeights(current, target, 0.25);
      const sum = Object.values(current).reduce((a, b) => a + b, 0);
      expect(sum).toBeCloseTo(1, 4);
    }
    expect(current.idle).toBe(0);
    expect(current.sprint).toBeCloseTo(1, 4);
  });

  it('applies damped physical recoil kick on firing rising edge and decays cleanly back to zero drift', () => {
    const { body, handR } = createHazmatLikeRig();
    const rifle = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.16, 0.6), new THREE.MeshBasicMaterial());
    rifle.name = 'weapon_ar_vanguard';
    const handSocket = handR.getObjectByName('socket_hand')!;
    const grip = {
      rear: { x: 0.04, y: 1.42, z: -0.18 },
      front: { x: 0.04, y: 1.42, z: -0.36 }
    };
    try {
      body.setActiveWeaponObject(rifle);
      for (let i = 0; i < 15; i += 1) {
        body.update(makeUpdate({ weaponGrip: grip, firing: false, dt: 0.05 }));
      }
      const restQuat = handSocket.quaternion.clone();
      const restPos = handSocket.position.clone();

      // Rising edge of firing kicks socket_hand rotation & position backward.
      body.update(makeUpdate({ weaponGrip: grip, firing: true, dt: 1 / 60 }));
      expect(handSocket.quaternion.angleTo(restQuat)).toBeGreaterThan(0.005);
      expect(handSocket.position.distanceTo(restPos)).toBeGreaterThan(0.005);

      // Decay back to exact rest pose once firing stops (0 idle drift).
      for (let i = 0; i < 20; i += 1) {
        body.update(makeUpdate({ weaponGrip: grip, firing: false, dt: 0.05 }));
      }
      expect(handSocket.quaternion.angleTo(restQuat)).toBeLessThan(1e-4);
      expect(handSocket.position.distanceTo(restPos)).toBeLessThan(1e-4);

      body.setActiveWeaponObject(null);
    } finally {
      body.dispose();
      rifle.geometry.dispose();
      (rifle.material as THREE.Material).dispose();
    }
  });

  it('hides body cleanly while scoped and swaps gun for procedural combat knife during meleeProgress', () => {
    const { body, handR } = createHazmatLikeRig();
    const rifle = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.16, 0.6), new THREE.MeshBasicMaterial());
    rifle.name = 'weapon_ar_vanguard';
    const handSocket = handR.getObjectByName('socket_hand')!;
    const grip = {
      rear: { x: 0.04, y: 1.42, z: -0.18 },
      front: { x: 0.04, y: 1.42, z: -0.36 }
    };
    try {
      body.setActiveWeaponObject(rifle);

      // Scoped view hides body even at normal third-person camera distance.
      body.update(makeUpdate({ scoped: true, cameraDistance: 4.2, weaponGrip: grip }));
      expect(body.visible).toBe(false);

      // Unscoping restores visibility immediately.
      body.update(makeUpdate({ scoped: false, cameraDistance: 4.2, weaponGrip: grip }));
      expect(body.visible).toBe(true);

      // Active melee slash hides gun and mounts procedural combat knife on socket_hand.
      body.update(makeUpdate({ weaponGrip: grip, meleeProgress: 0.35, dt: 1 / 60 }));
      const knife = handSocket.getObjectByName('tactical_combat_knife') as THREE.Mesh | undefined;
      expect(knife).toBeDefined();
      expect(knife!.castShadow).toBe(false);
      expect(rifle.visible).toBe(false);
      const triCount = knife!.geometry.index
        ? knife!.geometry.index.count / 3
        : knife!.geometry.getAttribute('position').count / 3;
      expect(triCount).toBeLessThanOrEqual(120);

      // Ending melee removes knife and restores rifle visibility.
      body.update(makeUpdate({ weaponGrip: grip, meleeProgress: 0, dt: 1 / 60 }));
      expect(handSocket.getObjectByName('tactical_combat_knife')).toBeUndefined();
      expect(rifle.visible).toBe(true);

      // Disposing after knife was detached still disposes its GPU geometry & material once.
      const kGeoSpy = vi.spyOn(knife!.geometry, 'dispose');
      const kMatSpy = vi.spyOn(knife!.material as THREE.Material, 'dispose');
      body.dispose();
      expect(kGeoSpy).toHaveBeenCalledTimes(1);
      expect(kMatSpy).toHaveBeenCalledTimes(1);
    } finally {
      body.dispose();
      rifle.geometry.dispose();
      (rifle.material as THREE.Material).dispose();
    }
  });

  it('early-exits mixer, pose, matrix, and IK work while scoped or inside HIDE_BELOW_CAMERA_DISTANCE', () => {
    const { body } = createHazmatLikeRig();
    const internal = body as unknown as {
      mixer: THREE.AnimationMixer | null;
      elbowPoleLeft: { ready: boolean };
    };
    try {
      const grip = {
        rear: { x: 0.04, y: 1.42, z: -0.18 },
        front: { x: 0.04, y: 1.42, z: -0.36 }
      };
      body.update(makeUpdate({ scoped: false, cameraDistance: 4.2, weaponGrip: grip }));
      const mixerSpy = vi.spyOn(internal.mixer!, 'update');
      const matSpy = vi.spyOn(body.object, 'updateMatrixWorld');

      body.update(makeUpdate({ scoped: true, cameraDistance: 4.2, position: { x: 1, y: 0, z: -2 }, weaponGrip: grip }));
      expect(body.visible).toBe(false);
      expect(mixerSpy).not.toHaveBeenCalled();
      expect(matSpy).not.toHaveBeenCalled();
      expect(body.object.position.x).toBe(1);
      expect(body.object.position.z).toBe(-2);

      body.update(makeUpdate({ scoped: false, cameraDistance: 0.5, position: { x: 2, y: 0, z: -3 }, weaponGrip: grip }));
      expect(body.visible).toBe(false);
      expect(mixerSpy).not.toHaveBeenCalled();
      expect(matSpy).not.toHaveBeenCalled();

      // Returning to visible resumes normal updates.
      body.update(makeUpdate({ scoped: false, cameraDistance: 4.2, position: { x: 2, y: 0, z: -3 }, weaponGrip: grip }));
      expect(body.visible).toBe(true);
      expect(mixerSpy).toHaveBeenCalledTimes(1);
    } finally {
      body.dispose();
    }
  });

  it('keeps facts().handR fresh immediately after stepMeleeSlash updates rightArm/rightForeArm', () => {
    const { body, handR } = createHazmatLikeRig();
    try {
      const grip = {
        rear: { x: 0.04, y: 1.42, z: -0.18 },
        front: { x: 0.04, y: 1.42, z: -0.36 }
      };
      body.update(makeUpdate({ weaponGrip: grip, meleeProgress: 0.4, dt: 1 / 60 }));
      const f = body.facts();
      body.object.updateMatrixWorld(true);
      const actual = handR.getWorldPosition(new THREE.Vector3());
      expect(f.handR).toBeDefined();
      expect(f.handR!.x).toBeCloseTo(actual.x, 4);
      expect(f.handR!.y).toBeCloseTo(actual.y, 4);
      expect(f.handR!.z).toBeCloseTo(actual.z, 4);
    } finally {
      body.dispose();
    }
  });

  it('resets rifleFireUpper.time on rising edge of fire and prevents rapid swap pop', () => {
    const scene = new THREE.Group();
    const root = new THREE.Bone();
    root.name = 'root';
    const pelvis = new THREE.Bone();
    pelvis.name = 'pelvis';
    const spine1 = new THREE.Bone();
    spine1.name = 'spine_01';
    root.add(pelvis);
    pelvis.add(spine1);
    const skel = new THREE.Skeleton([root, pelvis, spine1]);
    const geo = new THREE.BoxGeometry(0.4, 1.8, 0.3);
    geo.translate(0, 0.9, 0);
    const c = geo.getAttribute('position').count;
    geo.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(new Uint16Array(c * 4), 4));
    geo.setAttribute('skinWeight', new THREE.Float32BufferAttribute(new Float32Array(c * 4).fill(0.25), 4));
    const mesh = new THREE.SkinnedMesh(geo, new THREE.MeshBasicMaterial());
    mesh.add(root);
    mesh.bind(skel);
    scene.add(mesh);

    const lowerIdle = new THREE.AnimationClip('Idle_Subtle', 1, [
      new THREE.VectorKeyframeTrack('pelvis.position', [0, 1], [0, 0.9, 0, 0, 0.9, 0])
    ]);
    const rifleIdle = new THREE.AnimationClip('Rifle_Idle', 1, [
      new THREE.QuaternionKeyframeTrack('spine_01.quaternion', [0, 1], [0, 0, 0, 1, 0, 0, 0, 1])
    ]);
    const rifleWalk = new THREE.AnimationClip('Rifle_Walk', 1, [
      new THREE.QuaternionKeyframeTrack('spine_01.quaternion', [0, 1], [0, 0, 0, 1, 0, 0.1, 0, 0.995])
    ]);
    const rifleFire = new THREE.AnimationClip('Rifle_Fire', 1, [
      new THREE.QuaternionKeyframeTrack('spine_01.quaternion', [0, 1], [0, 0, 0, 1, 0.1, 0, 0, 0.995])
    ]);
    const body = new GltfCharacterBody(scene, [lowerIdle, rifleIdle, rifleWalk, rifleFire], 1.8);
    const internal = body as unknown as {
      rifleFireUpper: THREE.AnimationAction;
      prevUpperAction: THREE.AnimationAction | null;
      currentUpperAction: THREE.AnimationAction | null;
      upperSwapBlend: number;
    };
    const grip = {
      rear: { x: 0.04, y: 1.42, z: -0.18 },
      front: { x: 0.04, y: 1.42, z: -0.36 }
    };
    try {
      // Prime rifle idle
      body.update(makeUpdate({ weaponGrip: grip, firing: false, dt: 1 / 60 }));
      // Advance rifleFire clip mid-way, then trigger rising edge of fire -> must reset to time ~ dt (from 0)
      internal.rifleFireUpper.time = 0.7;
      body.update(makeUpdate({ weaponGrip: grip, firing: true, dt: 1 / 60 }));
      expect(internal.rifleFireUpper.time).toBeLessThan(0.05);

      // Rapid bounce-back A -> B -> A preserves smooth inverted blend instead of snapping to 0.
      const prevBefore = internal.prevUpperAction;
      const midBlend = internal.upperSwapBlend;
      expect(prevBefore).not.toBeNull();
      expect(midBlend).toBeGreaterThan(0);
      expect(midBlend).toBeLessThan(0.35);
      // Bounce back to rifleIdle (which is prevUpperAction).
      body.update(makeUpdate({ weaponGrip: grip, firing: false, speed: 0, dt: 0.01 }));
      expect(internal.upperSwapBlend).toBeGreaterThan(0.65);
    } finally {
      body.dispose();
    }
  });

  it('never engages idle upper-body clip on an un-IK’d hand_r weapon, mounts dark holster cradle, and aligns sidearm in prone', () => {
    const { body, pelvis } = createHazmatLikeRig();
    const pistol = new THREE.Mesh(new THREE.BoxGeometry(0.04, 0.12, 0.2), new THREE.MeshBasicMaterial());
    pistol.name = 'weapon_pistol_fitter';
    const internal = body as unknown as {
      upperBlend: number;
      sidearmSocketBaseQuat: THREE.Quaternion;
    };
    try {
      // Un-IK'd pistol mounted on hand_r (weaponGrip === null) must NOT blend pistol-idle into the arms.
      body.setActiveWeaponObject(pistol);
      for (let i = 0; i < 10; i += 1) {
        body.update(makeUpdate({ weaponGrip: null, reloading: false, firing: false, dt: 0.05 }));
      }
      expect(internal.upperBlend).toBe(0);

      // Moving pistol to hip holster mounts the dark tactical kydex cradle and tracks prone pose.
      body.setActiveWeaponObject(null);
      body.setHolsteredWeapon('sidearm', pistol);
      const sidearmSocket = pelvis.getObjectByName('socket_sidearm')!;
      expect(sidearmSocket.getObjectByName('tactical_sidearm_holster')).toBeDefined();
      expect(sidearmSocket.quaternion.angleTo(internal.sidearmSocketBaseQuat)).toBeLessThan(1e-4);

      for (let i = 0; i < 20; i += 1) {
        body.update(makeUpdate({ stance: 'prone', prone: true, dt: 0.05 }));
      }
      expect(sidearmSocket.quaternion.angleTo(internal.sidearmSocketBaseQuat)).toBeGreaterThan(0.05);

      // Clearing sidearm removes the gun while keeping the drop-leg holster cradle mounted.
      body.setHolsteredWeapon('sidearm', null);
      expect(pistol.parent).toBeNull();
      expect(sidearmSocket.getObjectByName('tactical_sidearm_holster')).toBeDefined();

      // Reloading smoothly relaxes arm IK so the reload clip can animate the hands.
      const internalReload = body as unknown as { reloadBlend: number };
      const grip = {
        rear: { x: 0.11, y: 1.4, z: -0.29 },
        front: { x: 0.095, y: 1.38, z: -0.52 }
      };
      for (let i = 0; i < 15; i += 1) {
        body.update(makeUpdate({ weaponGrip: grip, reloading: true, reloadProgress: 0.5, dt: 0.05 }));
      }
      expect(internalReload.reloadBlend).toBeGreaterThan(0.95);
      for (let i = 0; i < 20; i += 1) {
        body.update(makeUpdate({ weaponGrip: grip, reloading: false, reloadProgress: 0, dt: 0.05 }));
      }
      expect(internalReload.reloadBlend).toBe(0);
    } finally {
      body.dispose();
      pistol.geometry.dispose();
      (pistol.material as THREE.Material).dispose();
    }
  });
});

describe('GltfCharacterBody — sprint low-ready, palm polarity, finger curls & knife arc', () => {
  it('blends smoothly into sprint low-ready and snaps immediately back to ready on fire/ADS/reload/holster', () => {
    const { body, handR } = createHazmatLikeRig();
    const rifle = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.16, 0.6), new THREE.MeshBasicMaterial());
    rifle.name = 'weapon_ar_vanguard';
    const handSocket = handR.getObjectByName('socket_hand')!;
    const grip = {
      rear: { x: 0.11, y: 1.4, z: -0.29 },
      front: { x: 0.095, y: 1.38, z: -0.52 },
      aimDir: { x: 0, y: 0, z: -1 },
      bladeYaw: -0.34,
      isPistol: false
    };
    const internal = body as unknown as { lowReadyBlend: number };
    const worldQuat = new THREE.Quaternion();
    const muzzle = new THREE.Vector3();
    try {
      body.setActiveWeaponObject(rifle);

      // Start sprinting: blend increases smoothly (not an instant 1.0 pop on frame 1).
      body.update(makeUpdate({ weaponGrip: grip, sprinting: true, speed: 6, dt: 1 / 60 }));
      expect(internal.lowReadyBlend).toBeGreaterThan(0);
      expect(internal.lowReadyBlend).toBeLessThan(0.5);

      for (let i = 0; i < 20; i += 1) {
        body.update(makeUpdate({ weaponGrip: grip, sprinting: true, speed: 6, dt: 0.05 }));
      }
      expect(internal.lowReadyBlend).toBeCloseTo(1, 3);
      body.object.updateMatrixWorld(true);
      handSocket.getWorldQuaternion(worldQuat);
      muzzle.set(0, 0, 1).applyQuaternion(worldQuat);
      // Diagonal low-ready sweeps weapon left (-X) and downward (-Y).
      expect(muzzle.x).toBeLessThan(-0.45);
      expect(muzzle.y).toBeLessThan(-0.3);

      // Firing triggers a fast smooth exit (`22/s`, zero 1-frame snap pop).
      body.update(makeUpdate({ weaponGrip: grip, sprinting: true, speed: 6, firing: true, dt: 1 / 60 }));
      expect(internal.lowReadyBlend).toBeGreaterThan(0.5);
      expect(internal.lowReadyBlend).toBeLessThan(0.8);
      for (let i = 0; i < 16; i += 1) {
        body.update(makeUpdate({ weaponGrip: grip, sprinting: true, speed: 6, firing: true, dt: 1 / 60 }));
      }
      expect(internal.lowReadyBlend).toBeLessThan(0.01);

      // Re-engage, then verify ADS, reload, and holster all exit smoothly and settle quickly to 0.
      for (let i = 0; i < 20; i += 1) {
        body.update(makeUpdate({ weaponGrip: grip, sprinting: true, speed: 6, dt: 0.05 }));
      }
      expect(internal.lowReadyBlend).toBe(1);
      body.update(makeUpdate({ weaponGrip: grip, sprinting: true, speed: 6, adsBlend: 0.25, dt: 1 / 60 }));
      expect(internal.lowReadyBlend).toBeGreaterThan(0.5);
      expect(internal.lowReadyBlend).toBeLessThan(0.8);
      for (let i = 0; i < 18; i += 1) {
        body.update(makeUpdate({ weaponGrip: grip, sprinting: true, speed: 6, adsBlend: 0.25, dt: 1 / 60 }));
      }
      expect(internal.lowReadyBlend).toBe(0);

      for (let i = 0; i < 20; i += 1) {
        body.update(makeUpdate({ weaponGrip: grip, sprinting: true, speed: 6, dt: 0.05 }));
      }
      body.update(makeUpdate({ weaponGrip: grip, sprinting: true, speed: 6, reloading: true, reloadProgress: 0.1, dt: 1 / 60 }));
      expect(internal.lowReadyBlend).toBeGreaterThan(0.5);
      for (let i = 0; i < 18; i += 1) {
        body.update(makeUpdate({ weaponGrip: grip, sprinting: true, speed: 6, reloading: true, reloadProgress: 0.5, dt: 1 / 60 }));
      }
      expect(internal.lowReadyBlend).toBe(0);

      for (let i = 0; i < 20; i += 1) {
        body.update(makeUpdate({ weaponGrip: grip, sprinting: true, speed: 6, dt: 0.05 }));
      }
      body.update(makeUpdate({ weaponGrip: null, sprinting: true, speed: 6, dt: 1 / 60 }));
      expect(internal.lowReadyBlend).toBeGreaterThan(0.5);
      for (let i = 0; i < 18; i += 1) {
        body.update(makeUpdate({ weaponGrip: null, sprinting: true, speed: 6, dt: 1 / 60 }));
      }
      expect(internal.lowReadyBlend).toBe(0);

      body.setActiveWeaponObject(null);
    } finally {
      body.dispose();
      rifle.geometry.dispose();
      (rifle.material as THREE.Material).dispose();
    }
  });

  it('measures true bind-pose palm normals from finger bones (operator.glb polarity: +X left, -X right)', () => {
    const scene = new THREE.Group();
    const makeBone = (name: string, parent: THREE.Object3D | null, x = 0, y = 0, z = 0) => {
      const b = new THREE.Bone();
      b.name = name;
      b.position.set(x, y, z);
      parent?.add(b);
      return b;
    };
    const root = makeBone('root', null);
    const pelvis = makeBone('pelvis', root, 0, 0.94, 0);
    const spine = makeBone('spine_03', pelvis, 0, 0.4, 0);
    const upperL = makeBone('upperarm_l', spine, 0.2, 0.1, 0);
    const lowerL = makeBone('lowerarm_l', upperL, 0.28, 0, 0);
    const handL = makeBone('hand_l', lowerL, 0.28, 0, 0);
    handL.quaternion.setFromRotationMatrix(
      new THREE.Matrix4().makeBasis(new THREE.Vector3(0, -1, 0), new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 0, 1))
    );
    const midL = makeBone('middle_01_l', handL, 0, 0.1, 0);
    const idxL = makeBone('index_01_l', handL, 0, 0.1, 0.03);
    const pnkL = makeBone('pinky_01_l', handL, 0, 0.1, -0.03);

    const upperR = makeBone('upperarm_r', spine, -0.2, 0.1, 0);
    const lowerR = makeBone('lowerarm_r', upperR, -0.28, 0, 0);
    const handR = makeBone('hand_r', lowerR, -0.28, 0, 0);
    handR.quaternion.setFromRotationMatrix(
      new THREE.Matrix4().makeBasis(new THREE.Vector3(0, 1, 0), new THREE.Vector3(-1, 0, 0), new THREE.Vector3(0, 0, 1))
    );
    const midR = makeBone('middle_01_r', handR, 0, 0.1, 0);
    const idxR = makeBone('index_01_r', handR, 0, 0.1, 0.03);
    const pnkR = makeBone('pinky_01_r', handR, 0, 0.1, -0.03);

    const skel = new THREE.Skeleton([root, pelvis, spine, upperL, lowerL, handL, midL, idxL, pnkL, upperR, lowerR, handR, midR, idxR, pnkR]);
    const geo = new THREE.BoxGeometry(0.4, 1.8, 0.3);
    const c = geo.getAttribute('position').count;
    geo.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(new Uint16Array(c * 4), 4));
    geo.setAttribute('skinWeight', new THREE.Float32BufferAttribute(new Float32Array(c * 4).fill(0.25), 4));
    const mesh = new THREE.SkinnedMesh(geo, new THREE.MeshBasicMaterial());
    mesh.add(root);
    mesh.bind(skel);
    scene.add(mesh);

    const idle = new THREE.AnimationClip('Idle_Subtle', 1, [
      new THREE.VectorKeyframeTrack('pelvis.position', [0, 1], [0, 0.94, 0, 0, 0.94, 0])
    ]);
    const body = new GltfCharacterBody(scene, [idle], 1.8);
    const internal = body as unknown as {
      arms: { left: { palmLocal: THREE.Vector3 }; right: { palmLocal: THREE.Vector3 } };
    };
    try {
      expect(internal.arms.left.palmLocal.x).toBeGreaterThan(0.99);
      expect(Math.abs(internal.arms.left.palmLocal.z)).toBeLessThan(0.01);
      expect(internal.arms.right.palmLocal.x).toBeLessThan(-0.99);
      expect(Math.abs(internal.arms.right.palmLocal.z)).toBeLessThan(0.01);
    } finally {
      body.dispose();
    }
  });

  it('preserves authored weapon-grip finger curls while keeping arm IK independent in stepUpperBodyLayer', () => {
    const scene = new THREE.Group();
    const makeBone = (name: string, parent: THREE.Object3D | null) => {
      const b = new THREE.Bone();
      b.name = name;
      parent?.add(b);
      return b;
    };
    const root = makeBone('root', null);
    const pelvis = makeBone('pelvis', root);
    const spine1 = makeBone('spine_01', pelvis);
    const handR = makeBone('hand_r', spine1);
    const idxR = makeBone('index_01_r', handR);
    const skel = new THREE.Skeleton([root, pelvis, spine1, handR, idxR]);
    const geo = new THREE.BoxGeometry(0.4, 1.8, 0.3);
    const c = geo.getAttribute('position').count;
    geo.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(new Uint16Array(c * 4), 4));
    geo.setAttribute('skinWeight', new THREE.Float32BufferAttribute(new Float32Array(c * 4).fill(0.25), 4));
    const mesh = new THREE.SkinnedMesh(geo, new THREE.MeshBasicMaterial());
    mesh.add(root);
    mesh.bind(skel);
    scene.add(mesh);

    const curledQ = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), 0.9);
    const armQ = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), 0.6);
    const spineLiveQ = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), 0.3);
    const lowerIdle = new THREE.AnimationClip('Idle_Subtle', 1, [
      new THREE.QuaternionKeyframeTrack('spine_01.quaternion', [0, 1], [0, 0, 0, 1, spineLiveQ.x, spineLiveQ.y, spineLiveQ.z, spineLiveQ.w]),
      new THREE.QuaternionKeyframeTrack('hand_r.quaternion', [0, 1], [0, 0, 0, 1, 0, 0, 0, 1]),
      new THREE.QuaternionKeyframeTrack('index_01_r.quaternion', [0, 1], [0, 0, 0, 1, 0, 0, 0, 1])
    ]);
    // Intentionally omit `spine_01` from rifleIdle to confirm un-animated bones stay live from lowerIdle.
    const rifleIdle = new THREE.AnimationClip('Rifle_Idle', 1, [
      new THREE.QuaternionKeyframeTrack('hand_r.quaternion', [0, 1], [armQ.x, armQ.y, armQ.z, armQ.w, armQ.x, armQ.y, armQ.z, armQ.w]),
      new THREE.QuaternionKeyframeTrack('index_01_r.quaternion', [0, 1], [curledQ.x, curledQ.y, curledQ.z, curledQ.w, curledQ.x, curledQ.y, curledQ.z, curledQ.w])
    ]);
    const body = new GltfCharacterBody(scene, [lowerIdle, rifleIdle], 1.8);
    const grip = {
      rear: { x: 0.11, y: 1.4, z: -0.29 },
      front: { x: 0.095, y: 1.38, z: -0.52 }
    };
    const internal = body as unknown as { upperQuatsPrimed: boolean; upperBlend: number };
    try {
      for (let i = 0; i < 15; i += 1) {
        body.update(makeUpdate({ weaponGrip: grip, dt: 0.05 }));
      }
      // Finger bone receives rifle-idle grip curl; arm/hand bone stays at 0% upper-body override so IK owns it.
      expect(idxR.quaternion.angleTo(curledQ)).toBeLessThan(0.2);
      expect(handR.quaternion.angleTo(new THREE.Quaternion())).toBeLessThan(0.01);
      // Un-animated spine_01 must keep advancing with lowerIdle (never frozen at frame 1!).
      expect(spine1.quaternion.angleTo(new THREE.Quaternion())).toBeGreaterThan(0.15);

      // Exiting inactive (holster) must clear upperQuatsPrimed cleanly.
      for (let i = 0; i < 20; i += 1) {
        body.update(makeUpdate({ weaponGrip: null, dt: 0.05 }));
      }
      expect(internal.upperBlend).toBe(0);
      expect(internal.upperQuatsPrimed).toBe(false);
    } finally {
      body.dispose();
    }
  });

  it('pushes weapon grip forward in crouch/prone and lifts prone grip off the floor to prevent torso/helmet clipping', () => {
    const { body } = createHazmatLikeRig();
    const internal = body as unknown as {
      stanceRearScratch: { x: number; y: number; z: number };
      stanceFrontScratch: { x: number; y: number; z: number };
    };
    const crouchGrip = {
      rear: { x: 0.11, y: 0.94, z: -0.29 },
      front: { x: 0.095, y: 0.955, z: -0.52 },
      aimDir: { x: 0, y: 0, z: -1 },
      isPistol: false
    };
    const proneGrip = {
      rear: { x: 0.11, y: 0.16, z: -0.29 },
      front: { x: 0.095, y: 0.175, z: -0.52 },
      aimDir: { x: 0, y: 0, z: -1 },
      isPistol: false
    };
    try {
      for (let i = 0; i < 20; i += 1) {
        body.update(makeUpdate({ stance: 'crouch', crouched: true, weaponGrip: crouchGrip, dt: 0.05 }));
      }
      expect(internal.stanceRearScratch.z).toBeLessThan(crouchGrip.rear.z - 0.08);
      expect(internal.stanceRearScratch.x).toBeGreaterThan(crouchGrip.rear.x + 0.03);

      for (let i = 0; i < 25; i += 1) {
        body.update(makeUpdate({ stance: 'prone', prone: true, weaponGrip: proneGrip, dt: 0.05 }));
      }
      expect(internal.stanceRearScratch.z).toBeLessThan(proneGrip.rear.z - 0.3);
      expect(internal.stanceFrontScratch.z).toBeLessThan(proneGrip.front.z - 0.3);
      expect(internal.stanceRearScratch.y).toBeGreaterThan(proneGrip.rear.y + 0.06);
    } finally {
      body.dispose();
    }
  });

  it('pins hand_l to weaponGrip.front without coupling to hand_r socket_hand offset or walk sway', () => {
    const { body } = createHazmatLikeRig();
    const rifle = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.16, 0.6), new THREE.MeshBasicMaterial());
    rifle.name = 'weapon_ar_vanguard';
    // Reachable two-handed grip on createHazmatLikeRig() (reach ≈ 0.544 m scaled to 1.8 m).
    const grip = {
      rear: { x: 0.11, y: 1.3, z: -0.29 },
      front: { x: 0.06, y: 1.315, z: -0.44 },
      aimDir: { x: 0, y: 0, z: -1 },
      bladeYaw: -0.34,
      isPistol: false
    };
    const clavR = body.object.getObjectByName('clavicle_r')!;
    const handR = body.object.getObjectByName('hand_r')!;
    const baseClavPos = clavR.position.clone();
    const prevHandRQuat = new THREE.Quaternion();
    let maxHandRRot = 0;
    try {
      body.setActiveWeaponObject(rifle);
      // Converge weaponBlend to 1.0 standing still.
      for (let i = 0; i < 20; i += 1) {
        body.update(makeUpdate({ weaponGrip: grip, dt: 0.05 }));
      }
      const still = body.facts();
      expect(still.handR).toBeDefined();
      expect(still.handL).toBeDefined();
      const stillRearErr = Math.hypot(
        still.handR!.x - grip.rear.x,
        still.handR!.y - grip.rear.y,
        still.handR!.z - grip.rear.z
      );
      const stillFrontErr = Math.hypot(
        still.handL!.x - grip.front.x,
        still.handL!.y - grip.front.y,
        still.handL!.z - grip.front.z
      );
      expect(stillRearErr).toBeLessThan(0.01);
      expect(stillFrontErr).toBeLessThan(0.01);

      // Simulate walk shoulder sway: right clavicle shifts sideways/fore-aft, rotating hand_r
      // (and its [0, 0.06, 0.02] socket_hand child) even though grip stays fixed relative to body.
      handR.getWorldQuaternion(prevHandRQuat);
      const curHandRQuat = new THREE.Quaternion();
      let prevL = still.handL!;
      let worstLeftStep = 0;
      let worstFrontErr = stillFrontErr;
      for (let i = 0; i < 16; i += 1) {
        const phase = (i / 16) * Math.PI * 2;
        clavR.position.set(
          baseClavPos.x + Math.sin(phase) * 0.04,
          baseClavPos.y + Math.cos(phase * 2) * 0.03,
          baseClavPos.z + Math.cos(phase) * 0.05
        );
        body.update(makeUpdate({ weaponGrip: grip, speed: 1.8, dt: 1 / 30 }));
        const f = body.facts();
        handR.getWorldQuaternion(curHandRQuat);
        maxHandRRot = Math.max(maxHandRRot, curHandRQuat.angleTo(prevHandRQuat));
        prevHandRQuat.copy(curHandRQuat);
        worstFrontErr = Math.max(
          worstFrontErr,
          Math.hypot(f.handL!.x - grip.front.x, f.handL!.y - grip.front.y, f.handL!.z - grip.front.z)
        );
        worstLeftStep = Math.max(
          worstLeftStep,
          Math.hypot(f.handL!.x - prevL.x, f.handL!.y - prevL.y, f.handL!.z - prevL.z)
        );
        prevL = f.handL!;
      }
      // Confirm the sway genuinely rotated hand_r (and thus swung socket_hand in world space).
      expect(maxHandRRot).toBeGreaterThan(0.05);
      expect(worstFrontErr).toBeLessThan(0.01);
      expect(worstLeftStep).toBeLessThan(0.005);

      body.setActiveWeaponObject(null);
    } finally {
      clavR.position.copy(baseClavPos);
      body.dispose();
      rifle.geometry.dispose();
      (rifle.material as THREE.Material).dispose();
    }
  });

  it('protracts left clavicle softly on long-gun reach so ar-vanguard stays pinned during walk shoulder sway', () => {
    const { body } = createHazmatLikeRig();
    const rifle = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.16, 0.6), new THREE.MeshBasicMaterial());
    rifle.name = 'weapon_ar_vanguard';
    // Exact weapon/ar-vanguard standing grip (exceeds createHazmatLikeRig bind-pose left arm reach
    // by ~2.55 cm before clavicle protraction, mirroring operator.glb's 3.1 cm walk sway clamp).
    const grip = {
      rear: { x: 0.11, y: 1.3, z: -0.29 },
      front: { x: 0.095, y: 1.315, z: -0.52 },
      aimDir: { x: 0, y: 0, z: -1 },
      bladeYaw: -0.34,
      isPistol: false
    };
    const clavL = body.object.getObjectByName('clavicle_l')!;
    const baseClavLPos = clavL.position.clone();
    const baseClavLQuat = clavL.quaternion.clone();
    try {
      body.setActiveWeaponObject(rifle);
      for (let i = 0; i < 20; i += 1) {
        body.update(makeUpdate({ weaponGrip: grip, dt: 0.05 }));
      }
      const still = body.facts();
      const stillFrontErr = Math.hypot(
        still.handL!.x - grip.front.x,
        still.handL!.y - grip.front.y,
        still.handL!.z - grip.front.z
      );
      expect(stillFrontErr).toBeLessThan(0.005);
      // Confirm clavicle_l actually rotated slightly (zero hard jump, bounded under 0.5 rad).
      expect(clavL.quaternion.angleTo(baseClavLQuat)).toBeGreaterThan(0.05);
      expect(clavL.quaternion.angleTo(baseClavLQuat)).toBeLessThanOrEqual(0.49);

      // Simulate walk back-sway pulling the left shoulder away from the handguard.
      let prevL = still.handL!;
      let worstErr = stillFrontErr;
      let worstStep = 0;
      let minZ = still.handL!.z;
      let maxZ = still.handL!.z;
      for (let i = 0; i < 16; i += 1) {
        const phase = (i / 16) * Math.PI * 2;
        clavL.position.set(
          baseClavLPos.x,
          baseClavLPos.y,
          baseClavLPos.z - Math.sin(phase) * 0.025
        );
        body.update(makeUpdate({ weaponGrip: grip, speed: 1.8, dt: 1 / 30 }));
        const f = body.facts();
        worstErr = Math.max(
          worstErr,
          Math.hypot(f.handL!.x - grip.front.x, f.handL!.y - grip.front.y, f.handL!.z - grip.front.z)
        );
        worstStep = Math.max(
          worstStep,
          Math.hypot(f.handL!.x - prevL.x, f.handL!.y - prevL.y, f.handL!.z - prevL.z)
        );
        minZ = Math.min(minZ, f.handL!.z);
        maxZ = Math.max(maxZ, f.handL!.z);
        prevL = f.handL!;
      }
      expect(worstErr).toBeLessThan(0.005);
      expect(worstStep).toBeLessThan(0.005);
      expect(maxZ - minZ).toBeLessThan(0.005);

      body.setActiveWeaponObject(null);
    } finally {
      clavL.position.copy(baseClavLPos);
      body.dispose();
      rifle.geometry.dispose();
      (rifle.material as THREE.Material).dispose();
    }
  });
});

function createFull30FingerRig() {
  const scene = new THREE.Group();
  const bones: THREE.Bone[] = [];
  const makeBone = (name: string, parent: THREE.Object3D | null, x = 0, y = 0, z = 0) => {
    const b = new THREE.Bone();
    b.name = name;
    b.position.set(x, y, z);
    parent?.add(b);
    bones.push(b);
    return b;
  };
  const root = makeBone('root', null, 0, 0, 0);
  const pelvis = makeBone('pelvis', root, 0, 0.94, 0);
  const spine1 = makeBone('spine_01', pelvis, 0, 0.1, 0);
  const spine2 = makeBone('spine_02', spine1, 0, 0.13, 0);
  const spine3 = makeBone('spine_03', spine2, 0, 0.15, 0);
  const neck = makeBone('neck_01', spine3, 0, 0.18, 0);
  makeBone('head', neck, 0, 0.12, 0);

  const addArm = (side: 'l' | 'r', sign: 1 | -1) => {
    const clav = makeBone(`clavicle_${side}`, spine3, sign * 0.05, 0.15, 0);
    const upper = makeBone(`upperarm_${side}`, clav, sign * 0.12, 0, -0.02);
    const lower = makeBone(`lowerarm_${side}`, upper, sign * 0.3, 0, 0);
    const hand = makeBone(`hand_${side}`, lower, sign * 0.28, 0, 0);
    // Simulate operator.glb ±90° rest Y-roll on *_01_* knuckles!
    const zOffsets = { thumb: 0.035, index: 0.03, middle: 0.008, ring: -0.015, pinky: -0.035 };
    for (const finger of ['thumb', 'index', 'middle', 'ring', 'pinky'] as const) {
      const p1 = makeBone(`${finger}_01_${side}`, hand, sign * 0.08, 0, zOffsets[finger]);
      p1.quaternion.setFromAxisAngle(new THREE.Vector3(0, 1, 0), sign * (Math.PI / 2));
      const p2 = makeBone(`${finger}_02_${side}`, p1, 0, 0, sign * 0.035);
      makeBone(`${finger}_03_${side}`, p2, 0, 0, sign * 0.025);
    }
    return { clav, upper, lower, hand };
  };
  const left = addArm('l', 1);
  const right = addArm('r', -1);

  const thighL = makeBone('thigh_l', pelvis, 0.1, 0, 0);
  const calfL = makeBone('calf_l', thighL, 0, -0.43, 0);
  const footL = makeBone('foot_l', calfL, 0, -0.43, 0);
  makeBone('ball_l', footL, 0, -0.08, 0.16);

  const thighR = makeBone('thigh_r', pelvis, -0.1, 0, 0);
  const calfR = makeBone('calf_r', thighR, 0, -0.43, 0);
  const footR = makeBone('foot_r', calfR, 0, -0.43, 0);
  makeBone('ball_r', footR, 0, -0.08, 0.16);

  const skeleton = new THREE.Skeleton(bones);
  const geo = new THREE.BoxGeometry(0.4, 1.85, 0.3);
  geo.translate(0, 0.925, 0);
  const count = geo.getAttribute('position').count;
  geo.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(new Uint16Array(count * 4), 4));
  geo.setAttribute('skinWeight', new THREE.Float32BufferAttribute(new Float32Array(count * 4).fill(0.25), 4));
  const mesh = new THREE.SkinnedMesh(geo, new THREE.MeshBasicMaterial());
  mesh.add(root);
  mesh.bind(skeleton);
  scene.add(mesh);

  const clips = [
    new THREE.AnimationClip('Idle_Subtle', 1, [
      new THREE.VectorKeyframeTrack('pelvis.position', [0, 1], [0, 0.94, 0, 0, 0.94, 0])
    ]),
    new THREE.AnimationClip('Walk', 1.6, [
      new THREE.VectorKeyframeTrack('pelvis.position', [0, 0.8, 1.6], [0, 0.94, 0, 0, 0.96, 0, 0, 0.94, 0])
    ]),
    new THREE.AnimationClip('Sprint', 0.8, [
      new THREE.VectorKeyframeTrack('pelvis.position', [0, 0.4, 0.8], [0, 0.9, 0, 0, 0.99, 0, 0, 0.9, 0])
    ]),
    new THREE.AnimationClip('Turn_Left_90', 0.7, [
      new THREE.QuaternionKeyframeTrack('pelvis.quaternion', [0, 0.7], [0, 0, 0, 1, 0, 0.707, 0, 0.707])
    ]),
    new THREE.AnimationClip('Turn_Right_90', 0.7, [
      new THREE.QuaternionKeyframeTrack('pelvis.quaternion', [0, 0.7], [0, 0, 0, 1, 0, -0.707, 0, 0.707])
    ]),
    new THREE.AnimationClip('Rifle_Walk', 1.29, [
      new THREE.QuaternionKeyframeTrack('spine_01.quaternion', [0, 1.29], [0, 0, 0, 1, 0, 0.1, 0, 0.995])
    ]),
    new THREE.AnimationClip('Rifle_Run', 0.79, [
      new THREE.QuaternionKeyframeTrack('spine_01.quaternion', [0, 0.79], [0, 0, 0, 1, 0, 0.15, 0, 0.989])
    ]),
    new THREE.AnimationClip('Pick_Up', 1.1, [
      new THREE.QuaternionKeyframeTrack('spine_01.quaternion', [0, 0.55, 1.1], [0, 0, 0, 1, 0.25, 0, 0, 0.968, 0, 0, 0, 1])
    ])
  ];
  const body = new GltfCharacterBody(scene, clips, 1.8);
  return { body, left, right, root };
}

describe('GltfCharacterBody — rotation stability, 30-bone fingers, phase sync & forearm twist clamp', () => {
  it('stays continuous (zero wrist snap, zero elbow flip, zero clavicle flip, zero socket whip) across rapid 90°/180°/360° yaw sweeps', () => {
    const { body, left, right } = createFull30FingerRig();
    const rifle = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.16, 0.6), new THREE.MeshBasicMaterial());
    rifle.name = 'weapon_ar_vanguard';
    const handSocket = right.hand.getObjectByName('socket_hand')!;
    const internal = body as unknown as {
      elbowPoleLeft: { current(out: { x: number; y: number; z: number }): void };
      elbowPoleRight: { current(out: { x: number; y: number; z: number }): void };
    };

    const gripForYaw = (yaw: number) => {
      const fwdX = -Math.sin(yaw);
      const fwdZ = -Math.cos(yaw);
      const rightX = Math.cos(yaw);
      const rightZ = -Math.sin(yaw);
      return {
        rear: {
          x: rightX * 0.11 + fwdX * 0.29,
          y: 1.32,
          z: rightZ * 0.11 + fwdZ * 0.29
        },
        front: {
          x: rightX * 0.08 + fwdX * 0.48,
          y: 1.33,
          z: rightZ * 0.08 + fwdZ * 0.48
        },
        aimDir: { x: fwdX, y: 0, z: fwdZ },
        bladeYaw: -0.32,
        isPistol: false
      };
    };

    try {
      body.setActiveWeaponObject(rifle);
      // Settle at yaw 0.
      for (let i = 0; i < 15; i += 1) {
        body.update(makeUpdate({ facingYaw: 0, weaponGrip: gripForYaw(0), dt: 1 / 60 }));
      }
      const prevMuzzle = new THREE.Vector3();
      const curMuzzle = new THREE.Vector3();
      const worldQ = new THREE.Quaternion();
      const prevPoleL = { x: 0, y: 0, z: 0 };
      const curPoleL = { x: 0, y: 0, z: 0 };
      let prevClavAngle = 0;
      let prevHandLQuat = new THREE.Quaternion();
      let prevHandRQuat = new THREE.Quaternion();
      const tmpQ = new THREE.Quaternion();

      body.object.updateMatrixWorld(true);
      handSocket.getWorldQuaternion(worldQ);
      prevMuzzle.set(0, 0, 1).applyQuaternion(worldQ);
      internal.elbowPoleLeft.current(prevPoleL);
      left.hand.getWorldQuaternion(prevHandLQuat);
      right.hand.getWorldQuaternion(prevHandRQuat);

      // Rapid yaw sweeps: +90°, -180°, and full +360° spin in crisp 60 Hz steps.
      const sweep = [
        ...Array.from({ length: 12 }, (_, i) => ((i + 1) / 12) * (Math.PI / 2)),
        ...Array.from({ length: 18 }, (_, i) => Math.PI / 2 - ((i + 1) / 18) * Math.PI),
        ...Array.from({ length: 30 }, (_, i) => -Math.PI / 2 + ((i + 1) / 30) * (Math.PI * 2))
      ];
      const dt = 1 / 60;
      let prevYaw = 0;
      for (const yaw of sweep) {
        const dYaw = Math.abs(yaw - prevYaw);
        prevYaw = yaw;
        const grip = gripForYaw(yaw);
        body.update(makeUpdate({ facingYaw: yaw, weaponGrip: grip, speed: 5.5, sprinting: true, dt }));
        body.object.updateMatrixWorld(true);

        // Muzzle tracks target yaw synchronously without double-rotation barrel whip!
        handSocket.getWorldQuaternion(worldQ);
        curMuzzle.set(0, 0, 1).applyQuaternion(worldQ);
        const horizAlign = Math.hypot(curMuzzle.x, curMuzzle.z) > 0.1
          ? (curMuzzle.x * grip.aimDir.x + curMuzzle.z * grip.aimDir.z) / Math.hypot(curMuzzle.x, curMuzzle.z)
          : 1;
        expect(horizAlign).toBeGreaterThan(0.5); // stays forward even through low-ready diagonal cant

        // Elbow pole stays continuous (never flips sign across the torso).
        internal.elbowPoleLeft.current(curPoleL);
        const poleDot = prevPoleL.x * curPoleL.x + prevPoleL.y * curPoleL.y + prevPoleL.z * curPoleL.z;
        expect(poleDot).toBeGreaterThan(0.85);
        prevPoleL.x = curPoleL.x;
        prevPoleL.y = curPoleL.y;
        prevPoleL.z = curPoleL.z;

        // Clavicle stays smooth (no ±55° step flip!).
        const clavAngle = left.clav.quaternion.angleTo(new THREE.Quaternion());
        expect(Math.abs(clavAngle - prevClavAngle)).toBeLessThan(0.2);
        prevClavAngle = clavAngle;

        // Wrists never instantaneously snap (±86° sign flip gone!).
        left.hand.getWorldQuaternion(tmpQ);
        expect(tmpQ.angleTo(prevHandLQuat)).toBeLessThan(dYaw + 0.35);
        prevHandLQuat.copy(tmpQ);

        right.hand.getWorldQuaternion(tmpQ);
        expect(tmpQ.angleTo(prevHandRQuat)).toBeLessThan(dYaw + 0.35);
        prevHandRQuat.copy(tmpQ);

        prevMuzzle.copy(curMuzzle);
      }
      body.setActiveWeaponObject(null);
    } finally {
      body.dispose();
      rifle.geometry.dispose();
      (rifle.material as THREE.Material).dispose();
    }
  });

  it('drives all 30 finger bones rest-relatively across idle, carry/extents, rotate, release, rifle, pistol, trigger & low-ready', () => {
    const { body, right } = createFull30FingerRig();
    const pistol = new THREE.Mesh(new THREE.BoxGeometry(0.04, 0.12, 0.2), new THREE.MeshBasicMaterial());
    pistol.name = 'weapon_pistol_fitter';
    const rifle = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.16, 0.6), new THREE.MeshBasicMaterial());
    rifle.name = 'weapon_ar_vanguard';
    const grip = {
      rear: { x: 0.11, y: 1.32, z: -0.29 },
      front: { x: 0.08, y: 1.33, z: -0.48 },
      aimDir: { x: 0, y: 0, z: -1 },
      isPistol: false
    };
    const settle = (overrides: Partial<CharacterUpdate>, frames = 20) => {
      for (let i = 0; i < frames; i += 1) body.update(makeUpdate({ dt: 0.03, ...overrides }));
    };

    try {
      // 1. Relaxed idle FFC cascade: pinky curls more than index.
      settle({ handAction: 'none' });
      const idleF = body.facts();
      expect(idleF.fingerCurlR).toHaveLength(4);
      expect(idleF.fingerCurlL).toHaveLength(4);
      expect(idleF.fingerCurlR![3]!).toBeGreaterThan(idleF.fingerCurlR![0]!);

      // Verify actual rest-relative bone rotation moved the ±90° rest-rolled knuckle bone cleanly.
      const idx1R = right.hand.getObjectByName('index_01_r')!;
      const restQ = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), -Math.PI / 2);
      expect(idx1R.quaternion.angleTo(restQ)).toBeGreaterThan(0.15);

      // 2. Carry wide box (power-wrap) vs narrow pipe vs gear (rim-pinch).
      settle({
        carrying: true,
        holdTarget: { x: 0, y: 1.25, z: -0.45 },
        heldShape: 'box',
        heldHalfExtents: { x: 0.25, y: 0.15, z: 0.2 },
        handAction: 'carry'
      });
      const boxF = body.facts();
      expect(boxF.fingerCurlR![2]!).toBeGreaterThan(idleF.fingerCurlR![2]!);
      // Wide box splits hands wider than narrow pipe.
      const boxSpread = Math.abs(boxF.handR!.x - boxF.handL!.x);

      settle({
        carrying: true,
        holdTarget: { x: 0, y: 1.25, z: -0.45 },
        heldShape: 'pipe',
        heldHalfExtents: { x: 0.03, y: 0.2, z: 0.03 },
        handAction: 'carry'
      });
      const pipeF = body.facts();
      const pipeSpread = Math.abs(pipeF.handR!.x - pipeF.handL!.x);
      expect(boxSpread).toBeGreaterThan(pipeSpread + 0.05);
      // Thinner pipe curls fingers tighter than wide box.
      expect(pipeF.fingerCurlR![1]!).toBeGreaterThan(boxF.fingerCurlR![1]!);

      // 3. Gear rim-pinch curls ring/pinky more loosely than power-wrap pipe, and rotate differs smoothly.
      settle({
        carrying: true,
        holdTarget: { x: 0, y: 1.25, z: -0.45 },
        heldShape: 'gear',
        heldHalfExtents: { x: 0.14, y: 0.04, z: 0.14 },
        handAction: 'rotate'
      });
      const rotF = body.facts();
      expect(rotF.fingerCurlR!.every(Number.isFinite)).toBe(true);

      // 4. Release splay opens fingers wide immediately (~65 ms into release).
      body.update(makeUpdate({ carrying: false, holdTarget: null, handAction: 'release', dt: 0.02 }));
      body.update(makeUpdate({ carrying: false, holdTarget: null, handAction: 'release', dt: 0.04 }));
      const releaseF = body.facts();
      expect(releaseF.fingerCurlR![1]!).toBeLessThan(pipeF.fingerCurlR![1]!);

      // 5. Rifle grip + off-trigger low-ready discipline vs live trigger pull squeeze.
      body.setActiveWeaponObject(rifle);
      settle({
        weaponGrip: grip,
        weaponId: 'weapon/ar-vanguard',
        sprinting: true,
        speed: 6,
        triggerPull: 0,
        firing: false
      });
      const lowReadyF = body.facts();
      expect(lowReadyF.fingerCurlR![0]!).toBeLessThan(0.35); // index straight off trigger
      expect(lowReadyF.fingerCurlR![2]!).toBeGreaterThan(1.0); // middle/ring/pinky wrapped tight

      settle({
        weaponGrip: grip,
        weaponId: 'weapon/ar-vanguard',
        sprinting: false,
        speed: 0,
        triggerPull: 1,
        firing: true
      });
      const fireF = body.facts();
      expect(fireF.fingerCurlR![0]!).toBeGreaterThan(lowReadyF.fingerCurlR![0]! + 0.35);

      // 6. Pistol grip keeps tight wrap and live trigger response.
      body.setActiveWeaponObject(pistol);
      settle({
        weaponGrip: { ...grip, isPistol: true },
        weaponId: 'weapon/pistol-fitter',
        triggerPull: 0,
        firing: false
      });
      const pistolOff = body.facts();
      settle({
        weaponGrip: { ...grip, isPistol: true },
        weaponId: 'weapon/pistol-fitter',
        triggerPull: 1,
        firing: true
      });
      const pistolFire = body.facts();
      expect(pistolFire.fingerCurlR![0]!).toBeGreaterThan(pistolOff.fingerCurlR![0]! + 0.35);
      body.setActiveWeaponObject(null);
    } finally {
      body.dispose();
      pistol.geometry.dispose();
      (pistol.material as THREE.Material).dispose();
      rifle.geometry.dispose();
      (rifle.material as THREE.Material).dispose();
    }
  });

  it('phase-locks rifleRunUpper/rifleWalkUpper to gait.phase, configures turn-90 as LoopOnce, and triggers pickUpUpper on grab', () => {
    const { body } = createFull30FingerRig();
    const internal = body as unknown as {
      gait: { phase: number };
      rifleWalkUpper: THREE.AnimationAction;
      rifleRunUpper: THREE.AnimationAction;
      turnLeftAction: THREE.AnimationAction;
      turnRightAction: THREE.AnimationAction;
      pickUpUpper: THREE.AnimationAction;
      pickUpActive: boolean;
      rifleRunDuration: number;
      rifleWalkDuration: number;
    };
    const grip = {
      rear: { x: 0.11, y: 1.32, z: -0.29 },
      front: { x: 0.08, y: 1.33, z: -0.48 },
      aimDir: { x: 0, y: 0, z: -1 },
      isPistol: false
    };
    try {
      // Upper run/walk clips are phase-locked (timeScale = 0) and turn-90 clips are LoopOnce.
      expect(internal.rifleWalkUpper.getEffectiveTimeScale()).toBe(0);
      expect(internal.rifleRunUpper.getEffectiveTimeScale()).toBe(0);
      expect(internal.turnLeftAction.loop).toBe(THREE.LoopOnce);
      expect(internal.turnRightAction.loop).toBe(THREE.LoopOnce);
      expect(internal.pickUpUpper.loop).toBe(THREE.LoopOnce);

      // Walk phase lock.
      body.update(makeUpdate({ weaponGrip: grip, speed: 2.0, walkSpeed: 1.8, runSpeed: 4.2, position: { x: 0, y: 0, z: -0.4 }, dt: 0.05 }));
      const expectedWalkT = clipFraction(internal.gait.phase) * internal.rifleWalkDuration;
      expect(internal.rifleWalkUpper.time).toBeCloseTo(expectedWalkT, 3);

      // Run phase lock (advances strictly with distance-driven gait.phase, zero wall-clock drift!).
      body.update(makeUpdate({ weaponGrip: grip, speed: 4.2, walkSpeed: 1.8, runSpeed: 4.2, position: { x: 0, y: 0, z: -1.1 }, dt: 0.05 }));
      const expectedRunT = clipFraction(internal.gait.phase) * internal.rifleRunDuration;
      expect(internal.rifleRunUpper.time).toBeCloseTo(expectedRunT, 3);

      // Trigger pickUpUpper on unarmed grab rising edge (resets to 0, then advances by this frame's dt).
      body.update(makeUpdate({ weaponGrip: null, handAction: 'grab', dt: 1 / 60 }));
      expect(internal.pickUpActive).toBe(true);
      expect(internal.pickUpUpper.time).toBeCloseTo(1 / 60, 4);
    } finally {
      body.dispose();
    }
  });

  it('clamps extreme forearm twist angles to anatomical pronation/supination limits via swing-twist', () => {
    const { body, right } = createFull30FingerRig();
    const internal = body as unknown as {
      arms: { right: unknown };
      clampForearmTwist(chain: unknown): void;
    };
    try {
      // Inject an extreme +2.6 rad twist around local +X (forearm axis in this rig).
      const extreme = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(-1, 0, 0), 2.6);
      right.hand.quaternion.copy(extreme);
      internal.clampForearmTwist(internal.arms.right);
      const q = right.hand.quaternion;
      const angle = 2 * Math.acos(Math.min(Math.max(Math.abs(q.w), 0), 1));
      expect(angle).toBeLessThanOrEqual(Math.max(Math.abs(FOREARM_PRONATION_LIMIT), FOREARM_SUPINATION_LIMIT) + 0.02);
    } finally {
      body.dispose();
    }
  });

  it('keeps CharacterRig fallback parity with chest-local ElbowPole yaw carry & splitGripForPart', () => {
    const rig = new CharacterRig();
    try {
      // Carry wide box: hands spread cleanly wider than a narrow pipe via splitGripForPart.
      for (let i = 0; i < 15; i += 1) {
        rig.update(
          makeUpdate({
            carrying: true,
            holdTarget: { x: 0, y: 1.15, z: -0.45 },
            heldHalfExtents: { x: 0.28, y: 0.14, z: 0.2 },
            heldYaw: 0,
            dt: 0.04
          })
        );
      }
      const boxF = rig.facts();
      const boxSpread = Math.abs(boxF.handR!.x - boxF.handL!.x);
      expect(boxSpread).toBeGreaterThan(0.28);

      // Carry narrow pipe: hands bracket much closer.
      for (let i = 0; i < 15; i += 1) {
        rig.update(
          makeUpdate({
            carrying: true,
            holdTarget: { x: 0, y: 1.15, z: -0.45 },
            heldHalfExtents: { x: 0.03, y: 0.2, z: 0.03 },
            heldYaw: 0,
            dt: 0.04
          })
        );
      }
      const pipeF = rig.facts();
      expect(Math.abs(pipeF.handR!.x - pipeF.handL!.x)).toBeLessThan(boxSpread - 0.05);

      // Rapid 180° yaw turn stays finite with zero NaN bones.
      rig.update(
        makeUpdate({
          facingYaw: Math.PI,
          carrying: true,
          holdTarget: { x: 0, y: 1.15, z: 0.45 },
          heldHalfExtents: { x: 0.18, y: 0.15, z: 0.18 },
          heldYaw: Math.PI,
          dt: 1 / 60
        })
      );
      const spun = rig.facts();
      expect(Number.isFinite(spun.handL!.x)).toBe(true);
      expect(Number.isFinite(spun.handR!.x)).toBe(true);
    } finally {
      rig.dispose();
    }
  });

  it('clamps weapon and carry grips into the chest forward hemisphere when camera aims 180° behind facingYaw', () => {
    const { body, right } = createFull30FingerRig();
    const rifle = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.16, 0.6), new THREE.MeshBasicMaterial());
    rifle.name = 'weapon_ar_vanguard';
    const handSocket = right.hand.getObjectByName('socket_hand')!;
    const worldQ = new THREE.Quaternion();
    const muzzle = new THREE.Vector3();
    try {
      body.setActiveWeaponObject(rifle);
      // facingYaw = 0 (chest faces -Z), camera/weapon grip placed straight behind at +Z!
      const behindGrip = {
        rear: { x: -0.11, y: 1.32, z: 0.29 },
        front: { x: -0.08, y: 1.33, z: 0.48 },
        aimDir: { x: 0, y: 0, z: 1 },
        bladeYaw: -0.32,
        isPistol: false
      };
      for (let i = 0; i < 20; i += 1) {
        body.update(makeUpdate({ facingYaw: 0, weaponGrip: behindGrip, speed: 4.5, sprinting: false, dt: 1 / 60 }));
      }
      const f = body.facts();
      const internal = body as unknown as { aimTwist: number };
      const chestYaw = internal.aimTwist;
      const chestFwdX = -Math.sin(chestYaw);
      const chestFwdZ = -Math.cos(chestYaw);
      const dotL = f.handL!.x * chestFwdX + f.handL!.z * chestFwdZ;
      const dotR = f.handR!.x * chestFwdX + f.handR!.z * chestFwdZ;
      // BOTH hands stay firmly in front of the chest (never twisted behind the spine!).
      expect(dotL).toBeGreaterThan(0.05);
      expect(dotR).toBeGreaterThan(0.05);
      // Weapon muzzle also points into the chest forward hemisphere.
      body.object.updateMatrixWorld(true);
      handSocket.getWorldQuaternion(worldQ);
      muzzle.set(0, 0, 1).applyQuaternion(worldQ);
      expect(muzzle.x * chestFwdX + muzzle.z * chestFwdZ).toBeGreaterThan(0.1);

      // Carry target placed straight behind at +Z also clamps cleanly to the forward hemisphere.
      for (let i = 0; i < 20; i += 1) {
        body.update(makeUpdate({ facingYaw: 0, carrying: true, weaponGrip: null, holdTarget: { x: 0, y: 1.25, z: 0.45 }, dt: 1 / 60 }));
      }
      const cf = body.facts();
      const cChestYaw = internal.aimTwist;
      const cFwdX = -Math.sin(cChestYaw);
      const cFwdZ = -Math.cos(cChestYaw);
      expect(cf.handL!.x * cFwdX + cf.handL!.z * cFwdZ).toBeGreaterThan(0.05);
      expect(cf.handR!.x * cFwdX + cf.handR!.z * cFwdZ).toBeGreaterThan(0.05);
      body.setActiveWeaponObject(null);
    } finally {
      body.dispose();
      rifle.geometry.dispose();
      (rifle.material as THREE.Material).dispose();
    }
  });
});
