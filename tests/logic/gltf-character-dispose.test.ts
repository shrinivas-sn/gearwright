import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';

import { GltfCharacterBody } from '../../src/adapters/gltf-character.ts';

function createRigFixture() {
  const scene = new THREE.Group();

  const rootBone = new THREE.Bone();
  rootBone.name = 'mixamorigHips';
  const childBone = new THREE.Bone();
  childBone.name = 'mixamorigSpine';
  rootBone.add(childBone);
  const skeleton = new THREE.Skeleton([rootBone, childBone]);

  const skinnedGeometry = new THREE.BoxGeometry(0.5, 1.8, 0.5);
  const vertexCount = skinnedGeometry.getAttribute('position').count;
  const skinIndices = new Uint16Array(vertexCount * 4);
  const skinWeights = new Float32Array(vertexCount * 4);
  for (let i = 0; i < vertexCount; i += 1) {
    skinWeights[i * 4] = 1;
  }
  skinnedGeometry.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(skinIndices, 4));
  skinnedGeometry.setAttribute('skinWeight', new THREE.Float32BufferAttribute(skinWeights, 4));
  const sharedTexture = new THREE.Texture();
  const normalTexture = new THREE.Texture();
  const skinnedMaterial = new THREE.MeshStandardMaterial({
    map: sharedTexture,
    normalMap: normalTexture
  });
  const skinnedMesh = new THREE.SkinnedMesh(skinnedGeometry, skinnedMaterial);
  skinnedMesh.add(rootBone);
  skinnedMesh.bind(skeleton);
  scene.add(skinnedMesh);

  // Also include a non-skinned child mesh with an array material sharing `sharedTexture`.
  const attachmentGeometry = new THREE.BoxGeometry(0.2, 0.2, 0.2);
  const attachmentMatA = new THREE.MeshStandardMaterial({ map: sharedTexture });
  const attachmentMatB = new THREE.MeshBasicMaterial();
  const attachmentMesh = new THREE.Mesh(attachmentGeometry, [attachmentMatA, attachmentMatB]);
  scene.add(attachmentMesh);

  // Minimal valid idle clip so `usable === true` and `AnimationMixer` is created.
  const idleTrack = new THREE.VectorKeyframeTrack(
    'mixamorigHips.position',
    [0, 1],
    [0, 0, 0, 0, 0.01, 0]
  );
  const idleClip = new THREE.AnimationClip('Idle', 1, [idleTrack]);

  return {
    scene,
    skeleton,
    skinnedGeometry,
    skinnedMaterial,
    sharedTexture,
    normalTexture,
    attachmentGeometry,
    attachmentMatA,
    attachmentMatB,
    idleClip
  };
}

describe('GltfCharacterBody.dispose()', () => {
  it('disposes geometries, materials, textures, skeletons, and uncaches AnimationMixer root exactly once', () => {
    const fixture = createRigFixture();
    const body = new GltfCharacterBody(fixture.scene, [fixture.idleClip], 1.8);
    expect(body.usable).toBe(true);

    const internal = body as unknown as { mixer: THREE.AnimationMixer | null };
    expect(internal.mixer).not.toBeNull();
    const mixer = internal.mixer as THREE.AnimationMixer;

    const callOrder: string[] = [];
    const stopSpy = vi.spyOn(mixer, 'stopAllAction').mockImplementation(function (this: THREE.AnimationMixer) {
      callOrder.push('stopAllAction');
      return THREE.AnimationMixer.prototype.stopAllAction.call(this);
    });
    const uncacheSpy = vi.spyOn(mixer, 'uncacheRoot').mockImplementation(function (
      this: THREE.AnimationMixer,
      root: THREE.Object3D | THREE.AnimationObjectGroup
    ) {
      callOrder.push('uncacheRoot');
      return THREE.AnimationMixer.prototype.uncacheRoot.call(this, root);
    });

    const skinnedGeomSpy = vi.spyOn(fixture.skinnedGeometry, 'dispose');
    const attachmentGeomSpy = vi.spyOn(fixture.attachmentGeometry, 'dispose');
    const skinnedMatSpy = vi.spyOn(fixture.skinnedMaterial, 'dispose');
    const attachmentMatASpy = vi.spyOn(fixture.attachmentMatA, 'dispose');
    const attachmentMatBSpy = vi.spyOn(fixture.attachmentMatB, 'dispose');
    const sharedTexSpy = vi.spyOn(fixture.sharedTexture, 'dispose');
    const normalTexSpy = vi.spyOn(fixture.normalTexture, 'dispose');
    const skeletonSpy = vi.spyOn(fixture.skeleton, 'dispose');

    body.dispose();
    // Second call must be a clean no-op (no double disposal or repeat uncache).
    body.dispose();

    expect(stopSpy).toHaveBeenCalledTimes(1);
    expect(uncacheSpy).toHaveBeenCalledTimes(1);
    expect(uncacheSpy).toHaveBeenCalledWith(fixture.scene);
    expect(callOrder).toEqual(['stopAllAction', 'uncacheRoot']);

    expect(skinnedGeomSpy).toHaveBeenCalledTimes(1);
    expect(attachmentGeomSpy).toHaveBeenCalledTimes(1);
    expect(skinnedMatSpy).toHaveBeenCalledTimes(1);
    expect(attachmentMatASpy).toHaveBeenCalledTimes(1);
    expect(attachmentMatBSpy).toHaveBeenCalledTimes(1);
    expect(sharedTexSpy).toHaveBeenCalledTimes(1);
    expect(normalTexSpy).toHaveBeenCalledTimes(1);
    expect(skeletonSpy).toHaveBeenCalledTimes(1);
    expect(body.object.children).toHaveLength(0);
  });

  it('disposes a shared geometry referenced by multiple meshes only once', () => {
    const fixture = createRigFixture();
    const extraMesh = new THREE.Mesh(fixture.skinnedGeometry, fixture.skinnedMaterial);
    fixture.scene.add(extraMesh);

    const body = new GltfCharacterBody(fixture.scene, [fixture.idleClip], 1.8);
    const skinnedGeomSpy = vi.spyOn(fixture.skinnedGeometry, 'dispose');
    const skinnedMatSpy = vi.spyOn(fixture.skinnedMaterial, 'dispose');
    const sharedTexSpy = vi.spyOn(fixture.sharedTexture, 'dispose');

    body.dispose();

    expect(skinnedGeomSpy).toHaveBeenCalledTimes(1);
    expect(skinnedMatSpy).toHaveBeenCalledTimes(1);
    expect(sharedTexSpy).toHaveBeenCalledTimes(1);
  });
});
