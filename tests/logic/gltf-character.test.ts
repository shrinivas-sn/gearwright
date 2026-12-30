import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';

import {
  CHARACTER_SOCKET_SPECS,
  GltfCharacterBody
} from '../../src/adapters/gltf-character.ts';
import {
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
