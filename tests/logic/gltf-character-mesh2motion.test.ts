import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';

import { GltfCharacterBody } from '../../src/adapters/gltf-character.ts';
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

function createMesh2MotionRig(clipNames: readonly string[]) {
  const scene = new THREE.Group();
  const makeBone = (name: string, parent: THREE.Object3D | null, x = 0, y = 0, z = 0) => {
    const b = new THREE.Bone();
    b.name = name;
    b.position.set(x, y, z);
    parent?.add(b);
    return b;
  };

  const root = makeBone('root', null, 0, 0, 0);
  const pelvis = makeBone('pelvis', root, 0, 0.9, 0);
  const spine1 = makeBone('spine_01', pelvis, 0, 0.12, 0);
  const spine2 = makeBone('spine_02', spine1, 0, 0.14, 0);
  const spine3 = makeBone('spine_03', spine2, 0, 0.16, 0);
  const neck = makeBone('neck_01', spine3, 0, 0.16, 0);
  const head = makeBone('head', neck, 0, 0.14, 0);

  const clavL = makeBone('clavicle_l', spine3, -0.06, 0.12, 0);
  const upperL = makeBone('upperarm_l', clavL, -0.14, 0, 0);
  const lowerL = makeBone('lowerarm_l', upperL, 0, -0.26, 0);
  const handL = makeBone('hand_l', lowerL, 0, -0.24, 0);
  const midL = makeBone('middle_01_l', handL, 0, -0.09, 0);

  const clavR = makeBone('clavicle_r', spine3, 0.06, 0.12, 0);
  const upperR = makeBone('upperarm_r', clavR, 0.14, 0, 0);
  const lowerR = makeBone('lowerarm_r', upperR, 0, -0.26, 0);
  const handR = makeBone('hand_r', lowerR, 0, -0.24, 0);
  const midR = makeBone('middle_01_r', handR, 0, -0.09, 0);

  const thighL = makeBone('thigh_l', pelvis, -0.1, -0.05, 0);
  const calfL = makeBone('calf_l', thighL, 0, -0.42, 0);
  const footL = makeBone('foot_l', calfL, 0, -0.43, 0);
  const ballL = makeBone('ball_l', footL, 0, 0, -0.16);

  const thighR = makeBone('thigh_r', pelvis, 0.1, -0.05, 0);
  const calfR = makeBone('calf_r', thighR, 0, -0.42, 0);
  const footR = makeBone('foot_r', calfR, 0, -0.43, 0);
  const ballR = makeBone('ball_r', footR, 0, 0, -0.16);

  const bones = [
    root, pelvis, spine1, spine2, spine3, neck, head,
    clavL, upperL, lowerL, handL, midL,
    clavR, upperR, lowerR, handR, midR,
    thighL, calfL, footL, ballL,
    thighR, calfR, footR, ballR
  ];
  const skeleton = new THREE.Skeleton(bones);
  const geometry = new THREE.BoxGeometry(0.4, 1.8, 0.3);
  geometry.translate(0, 0.9, 0);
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

  const clips = clipNames.map(
    (name) =>
      new THREE.AnimationClip(name, 1, [
        new THREE.VectorKeyframeTrack('pelvis.position', [0, 1], [0, 0.9, 0, 0, 0.9, 0])
      ])
  );

  const body = new GltfCharacterBody(scene, clips, 1.8);
  return { body, hips: pelvis, spine1, spine2, spine3, head, calfL, footL };
}

describe('GltfCharacterBody — Mesh2Motion CC0 rig, clip matching & updateMatrixWorld cache', () => {
  it('recognises all 7 Mesh2Motion clips and enables full arm IK + finger facts', () => {
    const { body } = createMesh2MotionRig([
      'Crouch_Idle',
      'Crouch_Walk',
      'Crawl',
      'Walk_Carry',
      'Idle_Subtle',
      'Walk',
      'Sprint'
    ]);
    try {
      expect(body.usable).toBe(true);
      expect(body.clipNames).toEqual([
        'idle',
        'walk',
        'run',
        'crouch-idle',
        'crouch-walk',
        'crawl',
        'walk-carry'
      ]);

      body.update(
        makeUpdate({
          carrying: true,
          holdTarget: { x: 0, y: 1.32, z: -0.46 },
          dt: 0.1
        })
      );
      const facts = body.facts();
      expect(facts.handL).toBeDefined();
      expect(facts.handR).toBeDefined();
      expect(facts.handLForward).toBeDefined();
      expect(facts.handRForward).toBeDefined();
      expect(facts.handL!.x).toBeLessThan(facts.handR!.x);
    } finally {
      body.dispose();
    }
  });

  it('calls object.updateMatrixWorld(true) at most once per update() frame even while carrying & articulating', () => {
    const { body } = createMesh2MotionRig(['Idle_Subtle', 'Walk', 'Sprint']);
    try {
      const spy = vi.spyOn(body.object, 'updateMatrixWorld');
      for (let i = 0; i < 10; i += 1) {
        spy.mockClear();
        body.update(
          makeUpdate({
            speed: 2.1,
            carrying: true,
            holdTarget: { x: 0.12, y: 1.3, z: -0.45 },
            crouched: true,
            lean: 0.6,
            dt: 1 / 60
          })
        );
        expect(spy.mock.calls.length).toBeLessThanOrEqual(1);
      }
    } finally {
      body.dispose();
    }
  });

  it('keeps root Y grounded when real crouch/crawl clips drive pelvis height', () => {
    const { body } = createMesh2MotionRig([
      'Idle_Subtle',
      'Walk',
      'Sprint',
      'Crouch_Idle',
      'Crouch_Walk',
      'Crawl'
    ]);
    try {
      for (let i = 0; i < 20; i += 1) {
        body.update(makeUpdate({ position: { x: 0, y: 0.5, z: 0 }, crouched: true, dt: 0.05 }));
      }
      expect(body.object.position.y).toBeCloseTo(0.5, 4);

      for (let i = 0; i < 20; i += 1) {
        body.update(makeUpdate({ position: { x: 0, y: 0.5, z: 0 }, prone: true, dt: 0.05 }));
      }
      expect(body.object.position.y).toBeCloseTo(0.5, 4);
    } finally {
      body.dispose();
    }
  });

  it('accumulates parent→child world rotations cleanly for crouch (flat foot), prone, and lean', () => {
    const { body, hips, spine1, spine2, spine3, head, calfL, footL } = createMesh2MotionRig([
      'Idle',
      'Walk',
      'Run'
    ]);
    const worldEuler = (bone: THREE.Object3D) =>
      new THREE.Euler().setFromQuaternion(bone.getWorldQuaternion(new THREE.Quaternion()), 'XYZ');
    try {
      // Crouch: thigh +0.92, calf -1.58 (world -0.66), foot +0.66 => sole stays flat (~0 rad world X).
      for (let i = 0; i < 40; i += 1) {
        body.update(makeUpdate({ crouched: true, dt: 0.05 }));
      }
      body.object.updateMatrixWorld(true);
      expect(worldEuler(calfL).x).toBeCloseTo(-0.66, 2);
      expect(worldEuler(footL).x).toBeCloseTo(0, 2);

      // Tactical lean (+1 = right): rotation around -Z rolls spine_01 -> spine_02 -> spine_03 monotonically toward +X (negative world Z).
      for (let i = 0; i < 40; i += 1) {
        body.update(makeUpdate({ crouched: false, lean: 1, dt: 0.05 }));
      }
      body.object.updateMatrixWorld(true);
      const r1 = worldEuler(spine1).z;
      const r2 = worldEuler(spine2).z;
      const r3 = worldEuler(spine3).z;
      expect(r1).toBeCloseTo(-0.14, 2);
      expect(r2).toBeCloseTo(-0.31, 2);
      expect(r3).toBeCloseTo(-0.42, 2);
      expect(head.getWorldPosition(new THREE.Vector3()).x).toBeGreaterThan(0.12);

      // Prone: pelvis pitches horizontal (-1.46) and spine arches up progressively instead of cancelling.
      for (let i = 0; i < 40; i += 1) {
        body.update(makeUpdate({ lean: 0, prone: true, dt: 0.05 }));
      }
      body.object.updateMatrixWorld(true);
      const pHips = worldEuler(hips).x;
      const pSpine = worldEuler(spine1).x;
      const pHead = worldEuler(head).x;
      expect(pHips).toBeCloseTo(-1.46, 2);
      expect(pSpine).toBeGreaterThan(pHips + 0.1);
      expect(pHead).toBeGreaterThan(pSpine + 0.5);
    } finally {
      body.dispose();
    }
  });

  it('tilts torso in the right direction for tactical lean (+1 right, -1 left) on fallback rigs', () => {
    const { body, head } = createMesh2MotionRig(['Idle', 'Walk', 'Run']);
    try {
      for (let i = 0; i < 30; i += 1) {
        body.update(makeUpdate({ lean: 1, dt: 0.05 }));
      }
      body.object.updateMatrixWorld(true);
      const rightLeanX = head.getWorldPosition(new THREE.Vector3()).x;
      expect(rightLeanX).toBeGreaterThan(0.05);

      for (let i = 0; i < 60; i += 1) {
        body.update(makeUpdate({ lean: -1, dt: 0.05 }));
      }
      body.object.updateMatrixWorld(true);
      const leftLeanX = head.getWorldPosition(new THREE.Vector3()).x;
      expect(leftLeanX).toBeLessThan(-0.05);
    } finally {
      body.dispose();
    }
  });
});
