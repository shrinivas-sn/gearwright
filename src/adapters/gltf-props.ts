/**
 * L4 ADAPTER — lazy GLTF prop/weapon loader (ARCH §10 L4).
 *
 * Loads Sculta-generated `.glb` models in the background:
 * - `loadNormalizedPropGeometry()` keeps the legacy merged single-geometry path for pooled static
 *   rendering and procedural fallbacks.
 * - `loadMultiPartProp()` preserves multi-material PBR (`metalness`, `roughness`, `emissive`),
 *   `COLOR_0` vertex AO, UVs, tangents, and named sub-nodes (emissive LEDs/screens, camera swivel
 *   heads, weapon/backpack parts) with uniform aspect-preserving scaling.
 *
 * `GLTFLoader` and `MeshoptDecoder` are dynamically imported on first use so the initial bundle
 * stays lean while supporting `EXT_meshopt_compression` GLBs. Any fetch or parse failure resolves
 * to `null`.
 */

import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

export interface NormalizePropOptions {
  /** Scale each axis independently so the mesh fits `[-0.5, 0.5]^3` (for carryables). */
  readonly unitFit?: boolean;
  /** Scale all axes uniformly so the longest axis fits `1.0` and center at origin (for rings/turbines). */
  readonly uniformFit?: boolean;
  /** Uniformly scale to target Z length and shift `max.z` to `0` (for the drawn weapon). */
  readonly alignMuzzleLength?: number;
  /** Uniformly scale to target height with `min.y = 0` and XZ centered (for standing props). */
  readonly baseFitHeight?: number;
}

export interface MultiPartPropOptions {
  /** Uniformly scale so the longest axis equals this size (preserves aspect ratio). */
  readonly targetSize?: number;
  /** Uniformly scale so height (Y) equals this size (preserves aspect ratio). */
  readonly targetHeight?: number;
  /**
   * Origin adjustment after scaling:
   * - `'none'`: keep authored pivot (e.g. weapon grip, door jamb hinge, backplate plane).
   * - `'origin'`: center bounding box at `(0, 0, 0)`.
   * - `'base'`: center XZ and seat `min.y` on `0`.
   * Defaults to `'base'` when `targetHeight` is set, otherwise `'none'`.
   */
  readonly center?: 'none' | 'origin' | 'base';
  /** Uniformly scale longest horizontal axis onto +Z with `max.z = 0` and X/Y centered. */
  readonly alignMuzzleLength?: number;
  /** Enable shadow casting on loaded meshes (default `true`). */
  readonly castShadow?: boolean;
  /** Enable shadow receiving on loaded meshes (default `true`). */
  readonly receiveShadow?: boolean;
  /** Enable `material.vertexColors` when a mesh carries a `color` (`COLOR_0`) attribute (default `true`). */
  readonly preserveVertexColors?: boolean;
  /** Clone materials per loaded instance so callers can animate emissives independently (default `false`). */
  readonly cloneMaterials?: boolean;
}

export interface MultiPartProp {
  /** Root container group (unit scale, identity rotation) suitable for parenting onto sockets or scenes. */
  readonly root: THREE.Group;
  /** Every named node inside the loaded GLTF hierarchy (first occurrence wins on duplicate names). */
  readonly nodes: ReadonlyMap<string, THREE.Object3D>;
  /** All mesh descendants in traversal order. */
  readonly meshes: readonly THREE.Mesh[];
  /** Scaled bounding-box dimensions of the prepared prop. */
  readonly size: THREE.Vector3;
}

interface MinimalGltfLoader {
  loadAsync(url: string): Promise<{ scene: THREE.Group }>;
}

let loaderPromise: Promise<MinimalGltfLoader> | null = null;
let meshoptLoaderPromise: Promise<MinimalGltfLoader> | null = null;

/** Lazily load `GLTFLoader` without blocking cold boot on `MeshoptDecoder` WASM init. */
function getGltfLoader(): Promise<MinimalGltfLoader> {
  if (loaderPromise === null) {
    loaderPromise = import('three/addons/loaders/GLTFLoader.js')
      .then(({ GLTFLoader }) => new GLTFLoader() as MinimalGltfLoader)
      .catch((error: unknown) => {
        loaderPromise = null;
        throw error;
      });
  }
  return loaderPromise;
}

/** Lazily attach `MeshoptDecoder` only when a GLB actually requires `EXT_meshopt_compression`. */
function getMeshoptGltfLoader(): Promise<MinimalGltfLoader> {
  if (meshoptLoaderPromise === null) {
    meshoptLoaderPromise = Promise.all([
      import('three/addons/loaders/GLTFLoader.js'),
      import('three/addons/libs/meshopt_decoder.module.js')
    ])
      .then(async ([{ GLTFLoader }, { MeshoptDecoder }]) => {
        await MeshoptDecoder.ready;
        const loader = new GLTFLoader();
        loader.setMeshoptDecoder(MeshoptDecoder);
        return loader as MinimalGltfLoader;
      })
      .catch((error: unknown) => {
        meshoptLoaderPromise = null;
        throw error;
      });
  }
  return meshoptLoaderPromise;
}

function isMeshoptRequiredError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error ?? '');
  return /meshopt|EXT_meshopt_compression/i.test(message);
}

async function loadGltfScene(url: string): Promise<{ scene: THREE.Group }> {
  const loader = await getGltfLoader();
  try {
    return await loader.loadAsync(url);
  } catch (error: unknown) {
    if (!isMeshoptRequiredError(error)) throw error;
    const meshoptLoader = await getMeshoptGltfLoader();
    return await meshoptLoader.loadAsync(url);
  }
}

export function extractMergedGeometry(root: THREE.Object3D): THREE.BufferGeometry | null {
  root.updateMatrixWorld(true);
  const rawMeshes: THREE.Mesh[] = [];
  let hasIndexed = false;
  let hasNonIndexed = false;

  root.traverse((child) => {
    if (!(child instanceof THREE.Mesh) || !(child.geometry instanceof THREE.BufferGeometry)) return;
    const rawPos = child.geometry.getAttribute('position');
    if (rawPos === undefined || rawPos.count === 0 || rawPos.itemSize !== 3) return;
    if (child.geometry.index !== null && child.geometry.index.count === 0) return;
    rawMeshes.push(child);
    if (child.geometry.index !== null) hasIndexed = true;
    else hasNonIndexed = true;
  });
  if (rawMeshes.length === 0) return null;

  // Preserve index buffers whenever all parts are indexed (~3x fewer vertices uploaded to GPU).
  // Only expand to non-indexed when mixing indexed and non-indexed sub-meshes.
  const keepIndexed = hasIndexed && !hasNonIndexed;
  const parts: THREE.BufferGeometry[] = [];
  for (const child of rawMeshes) {
    const geom = !keepIndexed && child.geometry.index !== null
      ? child.geometry.toNonIndexed()
      : child.geometry.clone();
    const pos = geom.getAttribute('position');
    if (pos === undefined || pos.count === 0 || pos.itemSize !== 3) {
      geom.dispose();
      continue;
    }

    geom.applyMatrix4(child.matrixWorld);
    // Keep only position + normal so multi-mesh merges never fail on mismatched UV/tangent attrs.
    for (const key of Object.keys(geom.attributes)) {
      if (key !== 'position' && key !== 'normal') geom.deleteAttribute(key);
    }
    if (geom.getAttribute('normal') === undefined) geom.computeVertexNormals();
    const normal = geom.getAttribute('normal');
    if (normal === undefined || normal.count !== pos.count || normal.itemSize !== 3) {
      geom.dispose();
      continue;
    }
    parts.push(geom);
  }
  if (parts.length === 0) return null;
  const merged = parts.length === 1 ? parts[0]! : mergeGeometries(parts, false);
  if (parts.length > 1) {
    for (const part of parts) part.dispose();
  }
  return merged;
}

export function normalizePropGeometry(
  geometry: THREE.BufferGeometry,
  options: NormalizePropOptions = {}
): THREE.BufferGeometry {
  geometry.computeBoundingBox();
  const box = geometry.boundingBox;
  if (box === null || box.isEmpty()) return geometry;

  const size = new THREE.Vector3();
  const center = new THREE.Vector3();
  box.getSize(size);
  box.getCenter(center);

  if (options.alignMuzzleLength !== undefined) {
    // Weapon model: rotate +Y/+Z if needed so longest horizontal axis is Z, then align max.z = 0.
    const maxAxis = Math.max(size.x, size.y, size.z, 1e-4);
    const scale = options.alignMuzzleLength / maxAxis;
    if (size.x > size.z && size.x >= size.y) {
      geometry.rotateY(Math.PI / 2);
    } else if (size.y > size.z && size.y > size.x) {
      geometry.rotateX(Math.PI / 2);
    }
    geometry.computeBoundingBox();
    const rotatedBox = geometry.boundingBox!;
    rotatedBox.getCenter(center);
    geometry.translate(-center.x, -center.y, -rotatedBox.max.z);
    geometry.scale(scale, scale, scale);
  } else if (options.baseFitHeight !== undefined) {
    const scale = options.baseFitHeight / Math.max(size.y, 1e-4);
    geometry.translate(-center.x, -box.min.y, -center.z);
    geometry.scale(scale, scale, scale);
  } else if (options.uniformFit === true) {
    const maxAxis = Math.max(size.x, size.y, size.z, 1e-4);
    const scale = 1 / maxAxis;
    geometry.translate(-center.x, -center.y, -center.z);
    geometry.scale(scale, scale, scale);
  } else if (options.unitFit !== false) {
    geometry.translate(-center.x, -center.y, -center.z);
    geometry.scale(
      1 / Math.max(size.x, 1e-4),
      1 / Math.max(size.y, 1e-4),
      1 / Math.max(size.z, 1e-4)
    );
  }

  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();
  return geometry;
}

export async function loadNormalizedPropGeometry(
  url: string,
  options: NormalizePropOptions = {}
): Promise<THREE.BufferGeometry | null> {
  try {
    const gltf = await loadGltfScene(url);
    const geometry = extractMergedGeometry(gltf.scene);
    if (geometry === null) return null;
    return normalizePropGeometry(geometry, options);
  } catch {
    return null;
  }
}

/**
 * Prepare a loaded multi-part GLTF scene for runtime use without stripping PBR materials,
 * `COLOR_0` vertex AO, UVs, tangents, or named sub-node hierarchy.
 * Scaling is strictly uniform (never distorts aspect ratios).
 */
export function prepareMultiPartProp(
  scene: THREE.Object3D,
  options: MultiPartPropOptions = {}
): MultiPartProp {
  const root = new THREE.Group();
  const inner = new THREE.Group();
  inner.add(scene);
  root.add(inner);

  const castShadow = options.castShadow ?? true;
  const receiveShadow = options.receiveShadow ?? true;
  const preserveVertexColors = options.preserveVertexColors ?? true;
  const cloneMaterials = options.cloneMaterials ?? false;

  const nodes = new Map<string, THREE.Object3D>();
  const meshes: THREE.Mesh[] = [];
  const clonedMaterials = new Map<THREE.Material, THREE.Material>();

  const maybeCloneMaterial = (mat: THREE.Material): THREE.Material => {
    if (!cloneMaterials) return mat;
    const cached = clonedMaterials.get(mat);
    if (cached !== undefined) return cached;
    const copy = mat.clone();
    clonedMaterials.set(mat, copy);
    return copy;
  };

  scene.traverse((node) => {
    if (node.name.length > 0 && !nodes.has(node.name)) {
      nodes.set(node.name, node);
    }
    if (!(node instanceof THREE.Mesh)) return;
    node.castShadow = castShadow;
    node.receiveShadow = receiveShadow;
    meshes.push(node);

    const hasVertexColors =
      preserveVertexColors &&
      node.geometry instanceof THREE.BufferGeometry &&
      node.geometry.getAttribute('color') !== undefined;

    const handleMaterial = (mat: THREE.Material): THREE.Material => {
      const target = maybeCloneMaterial(mat);
      if (hasVertexColors && target instanceof THREE.MeshStandardMaterial && !target.vertexColors) {
        target.vertexColors = true;
        target.needsUpdate = true;
      }
      return target;
    };

    if (Array.isArray(node.material)) {
      node.material = node.material.map((m) => (m instanceof THREE.Material ? handleMaterial(m) : m));
    } else if (node.material instanceof THREE.Material) {
      node.material = handleMaterial(node.material);
    }
  });

  root.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(inner);
  const size = new THREE.Vector3();
  const center = new THREE.Vector3();
  if (box.isEmpty()) {
    return { root, nodes, meshes, size };
  }
  box.getSize(size);

  if (options.alignMuzzleLength !== undefined) {
    if (size.x > size.z && size.x >= size.y) {
      inner.rotation.y = Math.PI / 2;
    } else if (size.y > size.z && size.y > size.x) {
      inner.rotation.x = Math.PI / 2;
    }
    const maxAxis = Math.max(size.x, size.y, size.z, 1e-4);
    const scale = options.alignMuzzleLength / maxAxis;
    inner.scale.setScalar(scale);
    inner.updateMatrixWorld(true);
    box.setFromObject(inner);
    box.getCenter(center);
    inner.position.set(-center.x, -center.y, -box.max.z);
  } else {
    let scale = 1;
    if (options.targetHeight !== undefined) {
      scale = options.targetHeight / Math.max(size.y, 1e-4);
    } else if (options.targetSize !== undefined) {
      const maxAxis = Math.max(size.x, size.y, size.z, 1e-4);
      scale = options.targetSize / maxAxis;
    }
    if (scale !== 1) inner.scale.setScalar(scale);
    inner.updateMatrixWorld(true);
    box.setFromObject(inner);
    box.getCenter(center);

    const centerMode = options.center ?? (options.targetHeight !== undefined ? 'base' : 'none');
    if (centerMode === 'base') {
      inner.position.set(-center.x, -box.min.y, -center.z);
    } else if (centerMode === 'origin') {
      inner.position.set(-center.x, -center.y, -center.z);
    }
  }

  root.updateMatrixWorld(true);
  box.setFromObject(inner);
  box.getSize(size);
  return { root, nodes, meshes, size };
}

/**
 * Lazily fetch and prepare a multi-part PBR GLB prop/weapon/gear asset.
 * Never throws; resolves to `null` on fetch, decode, or parse failure.
 */
export async function loadMultiPartProp(
  url: string,
  options: MultiPartPropOptions = {}
): Promise<MultiPartProp | null> {
  try {
    const gltf = await loadGltfScene(url);
    return prepareMultiPartProp(gltf.scene, options);
  } catch {
    return null;
  }
}

/**
 * Thoroughly dispose all unique geometries, materials, textures, and skeletons under `root`
 * and clear its children so unloaded rooms/pickups never leak GPU memory.
 */
export function disposePropObject(root: THREE.Object3D): void {
  const geometries = new Set<THREE.BufferGeometry>();
  const materials = new Set<THREE.Material>();
  const textures = new Set<THREE.Texture>();
  const skeletons = new Set<THREE.Skeleton>();

  root.traverse((node) => {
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
      const mat: unknown = node.material;
      if (Array.isArray(mat)) {
        for (const entry of mat) {
          if (entry instanceof THREE.Material) materials.add(entry);
        }
      } else if (mat instanceof THREE.Material) {
        materials.add(mat);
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
  root.clear();
}
