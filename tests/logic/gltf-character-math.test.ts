import * as THREE from 'three';
import { describe, expect, it } from 'vitest';

import { GltfCharacterBody } from '../../src/adapters/gltf-character.ts';

function createMinimalRig() {
  const scene = new THREE.Group();
  const rootBone = new THREE.Bone();
  rootBone.name = 'mixamorigHips';
  const elbowBone = new THREE.Bone();
  elbowBone.name = 'mixamorigLeftForeArm';
  const wristBone = new THREE.Bone();
  wristBone.name = 'mixamorigLeftHand';
  const fingerBone = new THREE.Bone();
  fingerBone.name = 'mixamorigLeftHandMiddle1';
  elbowBone.position.set(0, 0.3, 0);
  wristBone.position.set(0, 0.3, 0);
  fingerBone.position.set(0, 0.1, 0);
  elbowBone.add(wristBone);
  wristBone.add(fingerBone);
  rootBone.add(elbowBone);

  const skeleton = new THREE.Skeleton([rootBone, elbowBone, wristBone, fingerBone]);
  const geometry = new THREE.BoxGeometry(0.2, 0.2, 0.2);
  const count = geometry.getAttribute('position').count;
  const skinIndices = new Uint16Array(count * 4);
  const skinWeights = new Float32Array(count * 4);
  for (let i = 0; i < count; i += 1) skinWeights[i * 4] = 1;
  geometry.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(skinIndices, 4));
  geometry.setAttribute('skinWeight', new THREE.Float32BufferAttribute(skinWeights, 4));
  const mesh = new THREE.SkinnedMesh(geometry, new THREE.MeshBasicMaterial());
  mesh.add(rootBone);
  mesh.bind(skeleton);
  scene.add(mesh);

  const idleTrack = new THREE.VectorKeyframeTrack('mixamorigHips.position', [0, 1], [0, 0, 0, 0, 0.01, 0]);
  const idleClip = new THREE.AnimationClip('Idle', 1, [idleTrack]);
  const body = new GltfCharacterBody(scene, [idleClip], 1.8);
  return { body, wristBone, elbowBone, fingerBone };
}

describe('GltfCharacterBody — finite & overflow-safe vector guards', () => {
  it('ignores non-finite and overflow-prone vectors in rotateBoneWorld() without poisoning quaternion', () => {
    const { body, wristBone } = createMinimalRig();
    const internal = body as unknown as {
      rotateBoneWorld(
        bone: THREE.Object3D,
        current: THREE.Vector3,
        desired: THREE.Vector3,
        blend: number
      ): void;
    };

    const initialQuat = wristBone.quaternion.clone();
    internal.rotateBoneWorld(wristBone, new THREE.Vector3(Number.NaN, 0, 0), new THREE.Vector3(0, 1, 0), 1);
    internal.rotateBoneWorld(wristBone, new THREE.Vector3(1, 0, 0), new THREE.Vector3(Number.POSITIVE_INFINITY, 0, 0), 1);
    internal.rotateBoneWorld(wristBone, new THREE.Vector3(1.5e308, 1.5e308, 0), new THREE.Vector3(0, 1, 0), 1);

    expect(Number.isFinite(wristBone.quaternion.x)).toBe(true);
    expect(Number.isFinite(wristBone.quaternion.y)).toBe(true);
    expect(Number.isFinite(wristBone.quaternion.z)).toBe(true);
    expect(Number.isFinite(wristBone.quaternion.w)).toBe(true);
    expect(wristBone.quaternion.equals(initialQuat)).toBe(true);

    body.dispose();
  });

  it('ignores non-finite finger offsets in orientWrist() without poisoning wrist quaternion', () => {
    const { body, wristBone, elbowBone, fingerBone } = createMinimalRig();
    const internal = body as unknown as {
      orientWrist(
        chain: { upper: THREE.Object3D; elbow: THREE.Object3D; wrist: THREE.Object3D; fingers: THREE.Object3D | null },
        blend: number,
        dt: number
      ): void;
    };

    fingerBone.position.set(Number.NaN, 0, 0);
    fingerBone.updateMatrixWorld(true);
    const initialQuat = wristBone.quaternion.clone();

    internal.orientWrist(
      { upper: elbowBone, elbow: elbowBone, wrist: wristBone, fingers: fingerBone },
      1,
      1 / 60
    );

    expect(Number.isFinite(wristBone.quaternion.x)).toBe(true);
    expect(Number.isFinite(wristBone.quaternion.y)).toBe(true);
    expect(Number.isFinite(wristBone.quaternion.z)).toBe(true);
    expect(Number.isFinite(wristBone.quaternion.w)).toBe(true);
    expect(wristBone.quaternion.equals(initialQuat)).toBe(true);

    body.dispose();
  });
});
