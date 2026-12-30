import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';

const loadAsyncMock = vi.fn();
const setMeshoptDecoderMock = vi.fn();

vi.mock('three/addons/loaders/GLTFLoader.js', () => ({
  GLTFLoader: class {
    setMeshoptDecoder = setMeshoptDecoderMock;
    loadAsync = loadAsyncMock;
  }
}));

vi.mock('three/addons/libs/meshopt_decoder.module.js', () => ({
  MeshoptDecoder: {
    ready: Promise.resolve()
  }
}));

import {
  disposePropObject,
  loadMultiPartProp,
  prepareMultiPartProp
} from '../../src/adapters/gltf-props.ts';

function makeMultiPartSample(): THREE.Group {
  const scene = new THREE.Group();
  scene.name = 'root_prop';

  const bodyGeo = new THREE.BoxGeometry(2, 1, 0.5);
  bodyGeo.setAttribute(
    'color',
    new THREE.Float32BufferAttribute(new Array(bodyGeo.getAttribute('position').count * 3).fill(0.8), 3)
  );
  bodyGeo.setAttribute(
    'tangent',
    new THREE.Float32BufferAttribute(new Array(bodyGeo.getAttribute('position').count * 4).fill(1), 4)
  );
  const bodyMat = new THREE.MeshStandardMaterial({
    color: 0x334455,
    metalness: 0.85,
    roughness: 0.32
  });
  const bodyMesh = new THREE.Mesh(bodyGeo, bodyMat);
  bodyMesh.name = 'receiver';

  const ledGroup = new THREE.Group();
  ledGroup.name = 'swivel_head';
  const ledGeo = new THREE.BoxGeometry(0.2, 0.2, 0.2);
  const ledMat = new THREE.MeshStandardMaterial({
    color: 0x00ff88,
    metalness: 0.0,
    roughness: 0.4,
    emissive: new THREE.Color(0x00ff88),
    emissiveIntensity: 1.5
  });
  const ledMesh = new THREE.Mesh(ledGeo, ledMat);
  ledMesh.name = 'status_led';
  ledMesh.position.set(0, 0.6, 0);
  ledGroup.add(ledMesh);

  scene.add(bodyMesh, ledGroup);
  return scene;
}

describe('gltf-props multi-part PBR loader & disposal', () => {
  it('preserves multi-material PBR, COLOR_0 vertex AO, UVs, tangents, and named sub-nodes', () => {
    const sample = makeMultiPartSample();
    const prop = prepareMultiPartProp(sample);

    expect(prop.meshes).toHaveLength(2);
    expect(prop.nodes.get('receiver')).toBeDefined();
    expect(prop.nodes.get('swivel_head')).toBeDefined();
    expect(prop.nodes.get('status_led')).toBeDefined();

    const receiver = prop.nodes.get('receiver') as THREE.Mesh;
    expect(receiver.geometry.getAttribute('uv')).toBeDefined();
    expect(receiver.geometry.getAttribute('color')).toBeDefined();
    expect(receiver.geometry.getAttribute('tangent')).toBeDefined();
    expect(receiver.castShadow).toBe(true);
    expect(receiver.receiveShadow).toBe(true);

    const recMat = receiver.material as THREE.MeshStandardMaterial;
    expect(recMat.metalness).toBeCloseTo(0.85, 5);
    expect(recMat.roughness).toBeCloseTo(0.32, 5);
    expect(recMat.vertexColors).toBe(true);

    const led = prop.nodes.get('status_led') as THREE.Mesh;
    const ledMat = led.material as THREE.MeshStandardMaterial;
    expect(ledMat.emissiveIntensity).toBeCloseTo(1.5, 5);
    expect(ledMat.emissive.getHex()).toBe(0x00ff88);
    expect(ledMat.vertexColors).toBe(false);

    disposePropObject(prop.root);
  });

  it('scales uniformly with targetSize and preserves authored pivot when center is none', () => {
    const sample = new THREE.Group();
    const box = new THREE.Mesh(
      new THREE.BoxGeometry(4, 2, 1),
      new THREE.MeshStandardMaterial()
    );
    // Offset away from origin to prove center: 'none' keeps authored pivot intact.
    box.position.set(2, 0, 0);
    sample.add(box);

    const prop = prepareMultiPartProp(sample, { targetSize: 1.0, center: 'none' });
    expect(prop.size.x).toBeCloseTo(1.0, 5);
    expect(prop.size.y).toBeCloseTo(0.5, 5);
    expect(prop.size.z).toBeCloseTo(0.25, 5);

    const bounds = new THREE.Box3().setFromObject(prop.root);
    // X spans [0, 1] because authored left edge sat at 0 (not shifted to [-0.5, 0.5]).
    expect(bounds.min.x).toBeCloseTo(0, 5);
    expect(bounds.max.x).toBeCloseTo(1, 5);

    disposePropObject(prop.root);
  });

  it('targetHeight seats base at y = 0 with XZ centered and uniform aspect ratio', () => {
    const sample = new THREE.Group();
    const box = new THREE.Mesh(
      new THREE.BoxGeometry(1, 2, 0.5),
      new THREE.MeshStandardMaterial()
    );
    box.position.set(3, 5, -2);
    sample.add(box);

    const prop = prepareMultiPartProp(sample, { targetHeight: 1.0 });
    const bounds = new THREE.Box3().setFromObject(prop.root);
    const center = new THREE.Vector3();
    bounds.getCenter(center);

    expect(bounds.min.y).toBeCloseTo(0, 5);
    expect(bounds.max.y).toBeCloseTo(1.0, 5);
    expect(center.x).toBeCloseTo(0, 5);
    expect(center.z).toBeCloseTo(0, 5);
    expect(prop.size.x).toBeCloseTo(0.5, 5);
    expect(prop.size.z).toBeCloseTo(0.25, 5);

    disposePropObject(prop.root);
  });

  it('alignMuzzleLength rotates longest axis onto +Z with max.z = 0', () => {
    const sample = new THREE.Group();
    const rifle = new THREE.Mesh(
      new THREE.BoxGeometry(2.0, 0.4, 0.2),
      new THREE.MeshStandardMaterial()
    );
    sample.add(rifle);

    const prop = prepareMultiPartProp(sample, { alignMuzzleLength: 0.8 });
    const bounds = new THREE.Box3().setFromObject(prop.root);
    expect(prop.size.z).toBeCloseTo(0.8, 5);
    expect(bounds.max.z).toBeCloseTo(0, 5);
    expect(bounds.min.z).toBeCloseTo(-0.8, 5);

    disposePropObject(prop.root);
  });

  it('cloneMaterials isolates per-instance materials when requested', () => {
    const sample = makeMultiPartSample();
    const origLed = sample.getObjectByName('status_led') as THREE.Mesh;
    const origMat = origLed.material as THREE.MeshStandardMaterial;

    const prop = prepareMultiPartProp(sample, { cloneMaterials: true });
    const clonedLed = prop.nodes.get('status_led') as THREE.Mesh;
    expect(clonedLed.material).not.toBe(origMat);

    disposePropObject(prop.root);
    origMat.dispose();
  });

  it('loadMultiPartProp skips MeshoptDecoder for plain GLBs, attaches lazily on meshopt error, and resolves null otherwise', async () => {
    setMeshoptDecoderMock.mockClear();
    loadAsyncMock.mockResolvedValueOnce({ scene: makeMultiPartSample() });
    const loaded = await loadMultiPartProp('/fake/weapon.glb', { targetSize: 0.75 });
    expect(loaded).not.toBeNull();
    expect(setMeshoptDecoderMock).toHaveBeenCalledTimes(0);
    expect(loadAsyncMock).toHaveBeenCalledWith('/fake/weapon.glb');
    expect(loaded!.size.x).toBeCloseTo(0.75, 5);
    disposePropObject(loaded!.root);

    // A GLB requiring EXT_meshopt_compression lazily attaches MeshoptDecoder and retries once.
    loadAsyncMock
      .mockRejectedValueOnce(new Error('THREE.GLTFLoader: setMeshoptDecoder must be called before loading compressed files (EXT_meshopt_compression)'))
      .mockResolvedValueOnce({ scene: makeMultiPartSample() });
    const compressed = await loadMultiPartProp('/fake/compressed.glb', { targetSize: 0.5 });
    expect(compressed).not.toBeNull();
    expect(setMeshoptDecoderMock).toHaveBeenCalledTimes(1);
    expect(compressed!.size.x).toBeCloseTo(0.5, 5);
    disposePropObject(compressed!.root);

    loadAsyncMock.mockRejectedValueOnce(new Error('network down'));
    const failed = await loadMultiPartProp('/fake/missing.glb');
    expect(failed).toBeNull();
  });

  it('disposePropObject disposes unique geometries, materials, and textures once and clears root', () => {
    const root = new THREE.Group();
    const sharedGeo = new THREE.BoxGeometry(1, 1, 1);
    const sharedTex = new THREE.Texture();
    const sharedMat = new THREE.MeshStandardMaterial({ map: sharedTex });

    const geoSpy = vi.spyOn(sharedGeo, 'dispose');
    const texSpy = vi.spyOn(sharedTex, 'dispose');
    const matSpy = vi.spyOn(sharedMat, 'dispose');

    const m1 = new THREE.Mesh(sharedGeo, sharedMat);
    const m2 = new THREE.Mesh(sharedGeo, sharedMat);
    root.add(m1, m2);

    disposePropObject(root);

    expect(geoSpy).toHaveBeenCalledTimes(1);
    expect(matSpy).toHaveBeenCalledTimes(1);
    expect(texSpy).toHaveBeenCalledTimes(1);
    expect(root.children).toHaveLength(0);
  });
});
