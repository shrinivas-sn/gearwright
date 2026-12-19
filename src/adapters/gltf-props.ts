/**
 * L4 ADAPTER — lazy GLTF prop/weapon geometry loader (ARCH §10 L4).
 *
 * Loads Sculta-generated `.glb` models in the background and normalizes them into
 * single `BufferGeometry` instances so `ThreeRenderer` keeps its pooled-material,
 * one-draw-call-per-part rendering and instant synchronous boot with procedural
 * fallbacks. Any fetch or parse failure resolves to `null`.
 */

import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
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

const loader = new GLTFLoader();

export function extractMergedGeometry(root: THREE.Object3D): THREE.BufferGeometry | null {
  root.updateMatrixWorld(true);
  const parts: THREE.BufferGeometry[] = [];
  root.traverse((child) => {
    if (!(child instanceof THREE.Mesh) || !(child.geometry instanceof THREE.BufferGeometry)) return;
    const rawPos = child.geometry.getAttribute('position');
    if (rawPos === undefined || rawPos.count === 0 || rawPos.itemSize !== 3) return;
    if (child.geometry.index !== null && child.geometry.index.count === 0) return;

    const geom = child.geometry.index !== null ? child.geometry.toNonIndexed() : child.geometry.clone();
    const pos = geom.getAttribute('position');
    if (pos === undefined || pos.count === 0 || pos.itemSize !== 3) {
      geom.dispose();
      return;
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
      return;
    }
    parts.push(geom);
  });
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
    const gltf = await loader.loadAsync(url);
    const geometry = extractMergedGeometry(gltf.scene);
    if (geometry === null) return null;
    return normalizePropGeometry(geometry, options);
  } catch {
    return null;
  }
}
