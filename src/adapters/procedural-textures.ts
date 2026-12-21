/**
 * L4 ADAPTER — Deterministic procedural PBR textures and world-space box UVs
 * for untagged room-shell floors, outer walls, doorway lintels, and partitions.
 *
 * Uses `THREE.DataTexture` so generation is pure, deterministic, download-free,
 * and identical in browsers and headless Node/Vitest environments.
 */

import * as THREE from 'three';

export type SurfaceKind = 'floor' | 'wall';

export interface SurfaceTextureSet {
  readonly map: THREE.DataTexture;
  readonly roughnessMap: THREE.DataTexture;
  readonly bumpMap: THREE.DataTexture;
  dispose(): void;
}

interface Point3 {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

const DEFAULT_TEXTURE_SIZE = 256;
const DEFAULT_TILE_METERS = 2.0;

function clamp01(value: number): number {
  return value < 0 ? 0 : value > 1 ? 1 : value;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp01((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

/** Deterministic integer hash mapped to [0, 1]. */
function hash2(ix: number, iy: number, seed: number): number {
  let n = Math.imul(ix, 374761393) + Math.imul(iy, 668265263) + Math.imul(seed, 1442695041);
  n = Math.imul(n ^ (n >>> 13), 1274126177);
  n ^= n >>> 16;
  return (n >>> 0) / 4294967295;
}

/** Seamlessly tileable 2D value noise with integer lattice periods `px`, `py`. */
function periodicNoise(u: number, v: number, px: number, py: number, seed: number): number {
  const fx = u * px;
  const fy = v * py;
  const x0 = Math.floor(fx);
  const y0 = Math.floor(fy);
  const tx = fx - x0;
  const ty = fy - y0;
  const sx = tx * tx * (3 - 2 * tx);
  const sy = ty * ty * (3 - 2 * ty);

  const ix0 = ((x0 % px) + px) % px;
  const iy0 = ((y0 % py) + py) % py;
  const ix1 = (ix0 + 1) % px;
  const iy1 = (iy0 + 1) % py;

  const n00 = hash2(ix0, iy0, seed);
  const n10 = hash2(ix1, iy0, seed);
  const n01 = hash2(ix0, iy1, seed);
  const n11 = hash2(ix1, iy1, seed);

  const nx0 = n00 + (n10 - n00) * sx;
  const nx1 = n01 + (n11 - n01) * sx;
  return nx0 + (nx1 - nx0) * sy;
}

function periodicFbm(u: number, v: number, basePeriod: number, seed: number): number {
  const n1 = periodicNoise(u, v, basePeriod, basePeriod, seed);
  const n2 = periodicNoise(u, v, basePeriod * 2, basePeriod * 2, seed + 17);
  const n3 = periodicNoise(u, v, basePeriod * 4, basePeriod * 4, seed + 43);
  const n4 = periodicNoise(u, v, basePeriod * 8, basePeriod * 8, seed + 97);
  return n1 * 0.48 + n2 * 0.28 + n3 * 0.15 + n4 * 0.09;
}

function toByte(value: number): number {
  return Math.round(clamp01(value) * 255);
}

function configureTexture(data: Uint8Array, size: number, colorSpace: THREE.ColorSpace): THREE.DataTexture {
  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat, THREE.UnsignedByteType);
  tex.colorSpace = colorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.needsUpdate = true;
  return tex;
}

function writePixel(data: Uint8Array, idx: number, r: number, g: number, b: number): void {
  data[idx] = toByte(r);
  data[idx + 1] = toByte(g);
  data[idx + 2] = toByte(b);
  data[idx + 3] = 255;
}

/**
 * Generates a tileable 2×2 industrial concrete/deck slab set (1.0×1.0 m slabs inside a 2×2 m tile).
 * Neutral-bright albedo preserves the authored `material.color` hue and luminance when multiplied.
 */
function sampleFloor(u: number, v: number): { albedo: number; rough: number; height: number } {
  const grid = 2;
  const gx = u * grid;
  const gy = v * grid;
  const cellX = Math.floor(gx);
  const cellY = Math.floor(gy);
  const lx = gx - cellX;
  const ly = gy - cellY;

  const edgeX = Math.min(lx, 1 - lx);
  const edgeY = Math.min(ly, 1 - ly);
  const edgeDist = Math.min(edgeX, edgeY);

  const slabTone = (hash2(cellX % grid, cellY % grid, 11) - 0.5) * 0.08;
  const fbm = periodicFbm(u, v, 4, 29);
  const micro = periodicNoise(u, v, 32, 32, 71);
  const scuff = periodicNoise(u, v, 4, 16, 103) * 0.5 + periodicNoise(u, v, 16, 4, 131) * 0.5;

  // Recessed expansion joint seam + chamfered lip.
  const seam = 1 - smoothstep(0.014, 0.032, edgeDist);
  const bevel = (1 - smoothstep(0.028, 0.062, edgeDist)) * (1 - seam);

  // Subtle corner anchor dimples inside each slab.
  const cornerDist = Math.hypot(Math.min(lx, 1 - lx) - 0.1, Math.min(ly, 1 - ly) - 0.1);
  const anchorDimple = 1 - smoothstep(0.014, 0.028, cornerDist);

  // Faint diagonal cast-iron deck grip ribs inside the inner slab band.
  const inPlate = smoothstep(0.06, 0.085, edgeDist);
  const grain = (fbm - 0.5) * 0.11 + (micro - 0.5) * 0.05 + (scuff - 0.5) * 0.04;

  let albedo = 0.94 + slabTone + grain;
  albedo += bevel * 0.045;
  albedo = albedo * (1 - seam * 0.42) * (1 - anchorDimple * 0.25);

  // Worn slab interiors read slightly satin; joints and anchors stay rough matte.
  let rough = 0.84 + (fbm - 0.5) * 0.14 - inPlate * 0.04;
  rough = rough * (1 - seam) + 0.97 * seam;
  rough = rough * (1 - anchorDimple * 0.5) + 0.62 * (anchorDimple * 0.5);

  let height = 0.82 + (fbm - 0.5) * 0.12 + (micro - 0.5) * 0.05;
  height += bevel * 0.06;
  height = height * (1 - seam) + 0.12 * seam;
  height = height * (1 - anchorDimple) + 0.32 * anchorDimple;

  return { albedo: clamp01(albedo), rough: clamp01(rough), height: clamp01(height) };
}

/**
 * Generates a tileable staggered bulkhead wall panel set (4 courses × 2 running-bond panels per 2×2 m tile).
 */
function sampleWall(u: number, v: number): { albedo: number; rough: number; height: number } {
  const rows = 4;
  const cols = 2;
  const gy = v * rows;
  const row = Math.floor(gy);
  const ly = gy - row;

  const stagger = (row & 1) === 1 ? 0.5 : 0;
  const gx = (u + stagger) * cols;
  const col = Math.floor(gx);
  const lx = gx - col;

  const edgeX = Math.min(lx, 1 - lx);
  const edgeY = Math.min(ly, 1 - ly);
  // Horizontal seams visually match vertical seam thickness in metres (rows = 2 * cols).
  const seamDistX = edgeX / cols;
  const seamDistY = edgeY / rows;
  const seamDist = Math.min(seamDistX, seamDistY);

  const panelTone = (hash2(((col % cols) + cols) % cols, row % rows, 211) - 0.5) * 0.09;
  const fbm = periodicFbm(u, v, 4, 307);
  const micro = periodicNoise(u, v, 32, 32, 353);
  const streak = periodicNoise(u, v, 16, 4, 401);

  const seam = 1 - smoothstep(0.008, 0.017, seamDist);
  const bevel = (1 - smoothstep(0.015, 0.032, seamDist)) * (1 - seam);

  // Subtle vertical grime darkening toward the bottom of each panel.
  const courseShade = (ly - 0.5) * 0.05;

  // Paired rivets / tie-bolt bosses near the left and right ends of each panel.
  const rx = Math.min(lx, 1 - lx) - 0.085;
  const ry = Math.min(ly, 1 - ly) - 0.22;
  const rivetDist = Math.hypot(rx * 2.0, ry);
  const rivet = 1 - smoothstep(0.045, 0.085, rivetDist);
  const rivetHalo = (1 - smoothstep(0.075, 0.125, rivetDist)) * (1 - rivet);

  let albedo = 0.94 + panelTone + courseShade + (fbm - 0.5) * 0.1 + (streak - 0.5) * 0.05 + (micro - 0.5) * 0.04;
  albedo += bevel * 0.05 + rivet * 0.1;
  albedo = albedo * (1 - seam * 0.44) * (1 - rivetHalo * 0.16);

  let rough = 0.82 + (fbm - 0.5) * 0.14 + (streak - 0.5) * 0.06;
  rough = rough * (1 - seam) + 0.97 * seam;
  rough = rough * (1 - rivet) + 0.56 * rivet;

  let height = 0.78 + (fbm - 0.5) * 0.1 + (micro - 0.5) * 0.04;
  height += bevel * 0.08;
  height = height * (1 - seam) + 0.10 * seam;
  height = height * (1 - rivetHalo * 0.22);
  height = height * (1 - rivet) + 1.0 * rivet;

  return { albedo: clamp01(albedo), rough: clamp01(rough), height: clamp01(height) };
}

/**
 * Create a deterministic procedural PBR texture set (`map`, `roughnessMap`, `bumpMap`).
 * All maps use `RGBAFormat` so `roughnessMap` populates the green channel sampled by
 * `MeshStandardMaterial` without requiring shader patching.
 */
export function createSurfaceTextureSet(
  kind: SurfaceKind,
  size = DEFAULT_TEXTURE_SIZE
): SurfaceTextureSet {
  const dim = Number.isInteger(size) && size > 0 ? size : DEFAULT_TEXTURE_SIZE;
  const pixelCount = dim * dim;
  const albedoData = new Uint8Array(pixelCount * 4);
  const roughData = new Uint8Array(pixelCount * 4);
  const bumpData = new Uint8Array(pixelCount * 4);

  const sample = kind === 'floor' ? sampleFloor : sampleWall;

  for (let y = 0; y < dim; y += 1) {
    const v = (y + 0.5) / dim;
    for (let x = 0; x < dim; x += 1) {
      const u = (x + 0.5) / dim;
      const { albedo, rough, height } = sample(u, v);
      const idx = (y * dim + x) * 4;
      // Slight cool slate tint variance stays neutral so authored room tints dominate cleanly.
      writePixel(albedoData, idx, albedo * 0.99, albedo, albedo * 1.01);
      writePixel(roughData, idx, rough, rough, rough);
      writePixel(bumpData, idx, height, height, height);
    }
  }

  const map = configureTexture(albedoData, dim, THREE.SRGBColorSpace);
  const roughnessMap = configureTexture(roughData, dim, THREE.NoColorSpace);
  const bumpMap = configureTexture(bumpData, dim, THREE.NoColorSpace);

  let disposed = false;
  return {
    map,
    roughnessMap,
    bumpMap,
    dispose(): void {
      if (disposed) return;
      disposed = true;
      map.dispose();
      roughnessMap.dispose();
      bumpMap.dispose();
    }
  };
}

/**
 * Overwrite a translated box geometry's UVs with continuous world-space planar projections
 * so adjacent rooms, walls, and lintels share aligned tile seams with zero stretching.
 */
export function applyWorldBoxUVs(
  geometry: THREE.BufferGeometry,
  tileMeters = DEFAULT_TILE_METERS
): void {
  const pos = geometry.getAttribute('position');
  const norm = geometry.getAttribute('normal');
  const uv = geometry.getAttribute('uv');
  if (!pos || !norm || !uv) return;
  const invTile = Number.isFinite(tileMeters) && tileMeters > 0 ? 1 / tileMeters : 1 / DEFAULT_TILE_METERS;

  for (let i = 0; i < pos.count; i += 1) {
    const px = pos.getX(i);
    const py = pos.getY(i);
    const pz = pos.getZ(i);
    const nx = Math.abs(norm.getX(i));
    const ny = Math.abs(norm.getY(i));
    if (!Number.isFinite(px) || !Number.isFinite(py) || !Number.isFinite(pz)) continue;
    if (ny > 0.5) {
      uv.setXY(i, px * invTile, pz * invTile);
    } else if (nx > 0.5) {
      uv.setXY(i, pz * invTile, py * invTile);
    } else {
      uv.setXY(i, px * invTile, py * invTile);
    }
  }
  uv.needsUpdate = true;
}

/** Classify an untagged room-shell AABB as a horizontal floor slab rather than a wall or lintel. */
export function isFloorSurfaceBox(min: Point3, max: Point3): boolean {
  const sx = max.x - min.x;
  const sy = max.y - min.y;
  const sz = max.z - min.z;
  return max.y <= 0.01 && sy > 0 && sy < sx && sy < sz;
}
