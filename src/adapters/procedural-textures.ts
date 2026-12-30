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

const FONT_5X7: Readonly<Record<string, ReadonlyArray<string>>> = {
  A: ['01110', '10001', '10001', '11111', '10001', '10001', '10001'],
  B: ['11110', '10001', '10001', '11110', '10001', '10001', '11110'],
  C: ['01111', '10000', '10000', '10000', '10000', '10000', '01111'],
  D: ['11110', '10001', '10001', '10001', '10001', '10001', '11110'],
  E: ['11111', '10000', '10000', '11110', '10000', '10000', '11111'],
  F: ['11111', '10000', '10000', '11110', '10000', '10000', '10000'],
  G: ['01111', '10000', '10000', '10111', '10001', '10001', '01110'],
  H: ['10001', '10001', '10001', '11111', '10001', '10001', '10001'],
  I: ['11111', '00100', '00100', '00100', '00100', '00100', '11111'],
  J: ['00111', '00010', '00010', '00010', '10010', '10010', '01100'],
  K: ['10001', '10010', '10100', '11000', '10100', '10010', '10001'],
  L: ['10000', '10000', '10000', '10000', '10000', '10000', '11111'],
  M: ['10001', '11011', '10101', '10101', '10001', '10001', '10001'],
  N: ['10001', '11001', '10101', '10011', '10001', '10001', '10001'],
  O: ['01110', '10001', '10001', '10001', '10001', '10001', '01110'],
  P: ['11110', '10001', '10001', '11110', '10000', '10000', '10000'],
  Q: ['01110', '10001', '10001', '10001', '10101', '10010', '01101'],
  R: ['11110', '10001', '10001', '11110', '10100', '10010', '10001'],
  S: ['01111', '10000', '10000', '01110', '00001', '00001', '11110'],
  T: ['11111', '00100', '00100', '00100', '00100', '00100', '00100'],
  U: ['10001', '10001', '10001', '10001', '10001', '10001', '01110'],
  V: ['10001', '10001', '10001', '10001', '10001', '01010', '00100'],
  W: ['10001', '10001', '10001', '10101', '10101', '11011', '10001'],
  X: ['10001', '10001', '01010', '00100', '01010', '10001', '10001'],
  Y: ['10001', '10001', '01010', '00100', '00100', '00100', '00100'],
  Z: ['11111', '00001', '00010', '00100', '01000', '10000', '11111'],
  '0': ['01110', '10011', '10101', '10101', '11001', '10001', '01110'],
  '1': ['00100', '01100', '00100', '00100', '00100', '00100', '01110'],
  '2': ['01110', '10001', '00001', '00110', '01000', '10000', '11111'],
  '3': ['11110', '00001', '00001', '01110', '00001', '00001', '11110'],
  '4': ['00010', '00110', '01010', '10010', '11111', '00010', '00010'],
  '5': ['11111', '10000', '10000', '11110', '00001', '00001', '11110'],
  '6': ['01110', '10000', '10000', '11110', '10001', '10001', '01110'],
  '7': ['11111', '00001', '00010', '00100', '01000', '01000', '01000'],
  '8': ['01110', '10001', '10001', '01110', '10001', '10001', '01110'],
  '9': ['01110', '10001', '10001', '01111', '00001', '00001', '01110'],
  ':': ['00', '00', '11', '00', '00', '11', '00'],
  '-': ['00000', '00000', '00000', '11111', '00000', '00000', '00000'],
  '.': ['00', '00', '00', '00', '00', '11', '11'],
  '/': ['00001', '00010', '00010', '00100', '01000', '01000', '10000'],
  ' ': ['000', '000', '000', '000', '000', '000', '000']
};

function glyphWidth(ch: string): number {
  const rows = FONT_5X7[ch] ?? FONT_5X7[' '];
  return rows?.[0]?.length ?? 3;
}

/**
 * Generates a crisp deterministic 512×128 enameled industrial steel wing signboard texture
 * using a built-in 5×7 stencil bitmap font (pure `THREE.DataTexture`, no DOM/canvas needed).
 */
export function createSignboardTexture(label: string, accentHex: number): THREE.DataTexture {
  const width = 512;
  const height = 128;
  const data = new Uint8Array(width * height * 4);

  const ar = ((accentHex >> 16) & 0xff) / 255;
  const ag = ((accentHex >> 8) & 0xff) / 255;
  const ab = (accentHex & 0xff) / 255;

  // Brushed dark enameled plate background, beveled steel rim, top/bottom accent stripes, corner rivets.
  const border = 6;
  const rivetPositions: ReadonlyArray<readonly [number, number]> = [
    [16, 16],
    [width - 17, 16],
    [16, height - 17],
    [width - 17, height - 17]
  ];

  for (let y = 0; y < height; y += 1) {
    const brush = (hash2(0, y, 701) - 0.5) * 0.025;
    for (let x = 0; x < width; x += 1) {
      const idx = (y * width + x) * 4;
      const inBorder = x < border || x >= width - border || y < border || y >= height - border;
      if (inBorder) {
        const edge = Math.min(x, width - 1 - x, y, height - 1 - y);
        const shade = edge < 2 ? 0.36 : 0.24;
        writePixel(data, idx, shade * 0.96, shade, shade * 1.04);
        continue;
      }

      const inAccentBand = (y >= 11 && y <= 15) || (y >= height - 16 && y <= height - 12);
      if (inAccentBand && x >= 14 && x < width - 14) {
        writePixel(data, idx, ar * 0.92, ag * 0.92, ab * 0.92);
        continue;
      }

      const micro = (hash2(x, y, 709) - 0.5) * 0.015;
      const vGrad = (y / height - 0.5) * 0.03;
      const base = 0.12 + brush + micro + vGrad;
      writePixel(data, idx, base * 0.96, base * 1.0, base * 1.07);
    }
  }

  // Stamp the 4 corner rivets in small 9×9 patches instead of inside the 512×128 loop.
  for (const [rx, ry] of rivetPositions) {
    for (let dy = -4; dy <= 4; dy += 1) {
      const y = ry + dy;
      if (y < border || y >= height - border) continue;
      const inAccentBandY = (y >= 11 && y <= 15) || (y >= height - 16 && y <= height - 12);
      for (let dx = -4; dx <= 4; dx += 1) {
        const x = rx + dx;
        if (x < border || x >= width - border) continue;
        if (inAccentBandY && x >= 14 && x < width - 14) continue;
        const d = Math.hypot(dx, dy);
        if (d < 4.5) {
          const rShade = d < 2.5 ? 0.44 : 0.22;
          writePixel(data, (y * width + x) * 4, rShade * 0.95, rShade, rShade * 1.05);
        }
      }
    }
  }

  const text = label.toUpperCase();
  const scaleX = 4;
  const scaleY = 6;
  const gap = 4;
  let totalCols = 0;
  for (let i = 0; i < text.length; i += 1) {
    totalCols += glyphWidth(text[i] ?? ' ') * scaleX;
    if (i < text.length - 1) totalCols += gap;
  }

  const maxInnerW = width - 40;
  const effectiveScaleX = totalCols > maxInnerW ? Math.max(1, Math.floor((scaleX * maxInnerW) / totalCols)) : scaleX;
  const effectiveGap = totalCols > maxInnerW ? Math.max(1, Math.floor((gap * maxInnerW) / totalCols)) : gap;
  let finalW = 0;
  for (let i = 0; i < text.length; i += 1) {
    finalW += glyphWidth(text[i] ?? ' ') * effectiveScaleX;
    if (i < text.length - 1) finalW += effectiveGap;
  }

  let cursorX = Math.floor((width - finalW) / 2);
  const baseY = Math.floor((height - 7 * scaleY) / 2);

  // Draw crisp shadow pass then bright ivory-steel stencil lettering pass.
  // Because Three.js `DataTexture` defaults to `flipY = false`, bitmap row 0 (top) maps to higher y.
  const drawPass = (offsetX: number, offsetY: number, r: number, g: number, b: number): void => {
    let px = cursorX;
    for (let i = 0; i < text.length; i += 1) {
      const ch = text[i] ?? ' ';
      const rows = FONT_5X7[ch] ?? FONT_5X7[' '];
      const gw = glyphWidth(ch);
      if (rows) {
        for (let row = 0; row < 7; row += 1) {
          const line = rows[row] ?? '';
          for (let col = 0; col < gw; col += 1) {
            if (line[col] !== '1') continue;
            const y0 = baseY + (6 - row) * scaleY + offsetY;
            const x0 = px + col * effectiveScaleX + offsetX;
            for (let dy = 0; dy < scaleY; dy += 1) {
              const py = y0 + dy;
              if (py < 0 || py >= height) continue;
              for (let dx = 0; dx < effectiveScaleX; dx += 1) {
                const xx = x0 + dx;
                if (xx < 0 || xx >= width) continue;
                writePixel(data, (py * width + xx) * 4, r, g, b);
              }
            }
          }
        }
      }
      px += gw * effectiveScaleX + effectiveGap;
    }
  };

  drawPass(2, -2, 0.03, 0.035, 0.045);
  drawPass(0, 0, 0.94, 0.93, 0.89);

  const tex = new THREE.DataTexture(data, width, height, THREE.RGBAFormat, THREE.UnsignedByteType);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Generates a tileable diagonal amber/slate industrial floor hazard chevron stripe texture.
 */
export function createHazardStripeTexture(size = 128): THREE.DataTexture {
  const dim = Number.isInteger(size) && size > 0 ? size : 128;
  const data = new Uint8Array(dim * dim * 4);
  const stripeCount = 4;

  for (let y = 0; y < dim; y += 1) {
    const v = (y + 0.5) / dim;
    for (let x = 0; x < dim; x += 1) {
      const u = (x + 0.5) / dim;
      const phase = ((u + v) * stripeCount) % 1;
      // Crisp slight anti-aliased edge transition between yellow and worn charcoal bands.
      const yellowMask =
        smoothstep(0.0, 0.035, phase) * (1 - smoothstep(0.465, 0.5, phase));
      const wear = (periodicFbm(u, v, 4, 809) - 0.5) * 0.16;
      const micro = (periodicNoise(u, v, 32, 32, 821) - 0.5) * 0.05;

      const yr = clamp01(0.83 + wear + micro);
      const yg = clamp01(0.65 + wear * 0.85 + micro);
      const yb = clamp01(0.22 + wear * 0.4 + micro);

      const sr = clamp01(0.15 + wear * 0.35 + micro);
      const sg = clamp01(0.165 + wear * 0.35 + micro);
      const sb = clamp01(0.19 + wear * 0.35 + micro);

      const r = sr + (yr - sr) * yellowMask;
      const g = sg + (yg - sg) * yellowMask;
      const b = sb + (yb - sb) * yellowMask;
      writePixel(data, (y * dim + x) * 4, r, g, b);
    }
  }

  return configureTexture(data, dim, THREE.SRGBColorSpace);
}
