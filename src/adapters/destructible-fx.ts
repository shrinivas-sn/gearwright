/**
 * L4 ADAPTER — v5.3.0 pooled destructible props, debris shards & layered blast VFX.
 *
 * Zero-allocation steady state, deterministic procedural sparks/puffs (zero `Math.random()`),
 * procedural canvas textures (safe jsdom fallback), per-instance frustum culling, and hard
 * draw-call caps:
 *   - Idle / offscreen overhead: **0 draws**, **0 active lights**, **0 GPU uploads**.
 *   - Intact props: up to 4 shared `InstancedMesh` batches (`crate`, `barrel`, `explosive-drum`,
 *     `glass-panel`), `castShadow = false`, individually frustum-culled so `finale-south` stays
 *     strictly `<= 237` draws.
 *   - Active blast overhead: up to **+6 draws** (2 debris + 1 fireball/smoke + 1 sparks +
 *     1 shockwave + 1 scorch) + 1 transient `PointLight` (`visible = false` when idle).
 */

import * as THREE from 'three';

import type {
  DebrisRenderState,
  DestructibleRenderState,
  DestructibleVisualKind,
  ExplosionRenderState
} from '../ports/render-port.ts';

export const MAX_DESTRUCTIBLE_PER_KIND = 24;
export const MAX_DEBRIS_SHARDS = 128;
export const MAX_PUFFS_PER_BLAST = 10;
export const MAX_PUFFS = 40;
export const MAX_SPARKS = 96;
export const MAX_SHOCKWAVES = 4;
export const MAX_SCORCH_DECALS = 16;

const PROP_KINDS: readonly DestructibleVisualKind[] = [
  'crate',
  'barrel',
  'explosive-drum',
  'glass-panel'
];

const PROP_BASE_COLORS: Readonly<Record<DestructibleVisualKind, number>> = {
  crate: 0xc2935e,
  barrel: 0x738291,
  'explosive-drum': 0xd83b2d,
  'glass-panel': 0x93ddff
};

const DEBRIS_COLORS: Readonly<Record<DestructibleVisualKind, number>> = {
  crate: 0xa67846,
  barrel: 0x62707d,
  'explosive-drum': 0x9c2a20,
  'glass-panel': 0xcceeff
};

const FIRE_YELLOW = 0xffe484;
const FIRE_ORANGE = 0xff7a1f;
const SMOKE_CHARCOAL = 0x26282c;

interface OccluderWall {
  readonly z: number;
  readonly gaps: ReadonlyArray<readonly [number, number]>;
  readonly gapHeight: number;
}

/**
 * Solid facility walls spanning the shipped world shell (`levels/game-room.ts`):
 * used for conservative ray-vs-doorway occlusion culling of destructibles and scorch decals.
 */
const OCCLUDER_WALLS: ReadonlyArray<OccluderWall> = [
  { z: 8.25, gaps: [[-7.2, -4.8]], gapHeight: 3.2 },
  {
    z: 20.5,
    gaps: [
      [-1.3, 1.3],
      [10.7, 13.3]
    ],
    gapHeight: 3.2
  }
];

function isSphereOccludedByWalls(
  camX: number,
  camY: number,
  camZ: number,
  sp: CachedSphere
): boolean {
  const dz = sp.z - camZ;
  if (Math.abs(dz) < 1e-4) return false;
  for (let i = 0; i < OCCLUDER_WALLS.length; i += 1) {
    const wall = OCCLUDER_WALLS[i]!;
    const sideCam = camZ - wall.z;
    const sideObj = sp.z - wall.z;
    // Both on the same side (or sphere straddles the wall plane): never occluded by this wall.
    if (sideCam * sideObj >= 0 || Math.abs(sideObj) <= sp.r || Math.abs(sideCam) <= 0.25) {
      continue;
    }
    const t = (wall.z - camZ) / dz;
    if (t <= 0 || t >= 1) continue;
    const xHit = camX + (sp.x - camX) * t;
    const yHit = camY + (sp.y - camY) * t;
    // Use true horizontal bounding radius (not height-inflated sphere radius) with slight margin.
    const pad = sp.hr * (1 + Math.min(0.5, Math.abs(1 - t) / Math.max(t, 0.25)) * 0.15);
    const xMin = xHit - pad;
    const xMax = xHit + pad;
    if (yHit - sp.r > wall.gapHeight) {
      return true;
    }
    let seesGap = false;
    for (let g = 0; g < wall.gaps.length; g += 1) {
      const gap = wall.gaps[g]!;
      if (xMax >= gap[0] && xMin <= gap[1]) {
        seesGap = true;
        break;
      }
    }
    if (!seesGap) return true;
  }
  return false;
}

interface CachedSphere {
  x: number;
  y: number;
  z: number;
  r: number;
  hr: number;
}

function finite(n: number, fallback = 0): number {
  return Number.isFinite(n) ? n : fallback;
}

function clamp01(n: number): number {
  return Number.isFinite(n) ? Math.min(Math.max(n, 0), 1) : 0;
}

/** Deterministic pseudo-random unit value in [0, 1) keyed by integer seed (zero Math.random). */
function detHash(seed: number): number {
  const s = Math.sin(seed * 127.1 + 311.7) * 43758.5453123;
  return s - Math.floor(s);
}

function makeCanvas(size = 128): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } | null {
  try {
    if (typeof document === 'undefined') return null;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d');
    if (ctx === null) return null;
    return { canvas, ctx };
  } catch {
    return null;
  }
}

function finalizeTexture(canvas: HTMLCanvasElement): THREE.CanvasTexture {
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.needsUpdate = true;
  return tex;
}

/** Procedural weathered wooden shipping crate with slats, cross-brace frame & corner nails. */
function createCrateTexture(): THREE.CanvasTexture | null {
  const c = makeCanvas(128);
  if (c === null) return null;
  const { canvas, ctx } = c;
  ctx.fillStyle = '#b48754';
  ctx.fillRect(0, 0, 128, 128);

  // Horizontal planks & grain streaks
  for (let i = 0; i < 4; i += 1) {
    const y = i * 32;
    ctx.fillStyle = i % 2 === 0 ? '#bd905b' : '#a87c4b';
    ctx.fillRect(0, y, 128, 30);
    ctx.fillStyle = 'rgba(70, 44, 20, 0.22)';
    for (let g = 0; g < 6; g += 1) {
      const gy = y + 4 + g * 4;
      ctx.fillRect(0, gy, 128, 1);
    }
    ctx.fillStyle = '#5c3c1e';
    ctx.fillRect(0, y + 30, 128, 2);
  }

  // Diagonal cross-brace
  ctx.strokeStyle = '#8b6036';
  ctx.lineWidth = 14;
  ctx.beginPath();
  ctx.moveTo(14, 14);
  ctx.lineTo(114, 114);
  ctx.stroke();
  ctx.strokeStyle = 'rgba(54, 34, 16, 0.45)';
  ctx.lineWidth = 2;
  ctx.strokeRect(12, 12, 104, 104);

  // Outer timber frame border
  ctx.strokeStyle = '#7f5630';
  ctx.lineWidth = 14;
  ctx.strokeRect(7, 7, 114, 114);
  ctx.strokeStyle = '#4e3117';
  ctx.lineWidth = 2;
  ctx.strokeRect(1, 1, 126, 126);

  // Corner nails
  ctx.fillStyle = '#2d2620';
  for (const [nx, ny] of [
    [10, 10],
    [118, 10],
    [10, 118],
    [118, 118],
    [64, 10],
    [64, 118],
    [10, 64],
    [118, 64]
  ] as const) {
    ctx.beginPath();
    ctx.arc(nx, ny, 2.2, 0, Math.PI * 2);
    ctx.fill();
  }
  return finalizeTexture(canvas);
}

/** Procedural ribbed industrial steel barrel with metallic highlights & subtle grime. */
function createBarrelTexture(): THREE.CanvasTexture | null {
  const c = makeCanvas(128);
  if (c === null) return null;
  const { canvas, ctx } = c;
  const grad = ctx.createLinearGradient(0, 0, 128, 0);
  grad.addColorStop(0.0, '#5a6672');
  grad.addColorStop(0.28, '#8796a4');
  grad.addColorStop(0.55, '#667482');
  grad.addColorStop(0.82, '#7d8c9a');
  grad.addColorStop(1.0, '#4f5b66');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 128, 128);

  // Structural crimp ribs
  for (const ry of [12, 42, 86, 116] as const) {
    ctx.fillStyle = 'rgba(230, 240, 250, 0.32)';
    ctx.fillRect(0, ry - 3, 128, 3);
    ctx.fillStyle = 'rgba(20, 26, 32, 0.55)';
    ctx.fillRect(0, ry, 128, 4);
  }

  // Painted mid stencil band
  ctx.fillStyle = 'rgba(220, 185, 95, 0.45)';
  ctx.fillRect(0, 56, 128, 16);

  // Deterministic rust / grime speckles near rims
  for (let i = 0; i < 42; i += 1) {
    const x = detHash(i * 11 + 3) * 124;
    const band = i % 2 === 0 ? detHash(i * 13 + 7) * 24 : 104 + detHash(i * 17 + 5) * 22;
    ctx.fillStyle = `rgba(92, 52, 28, ${(0.22 + 0.35 * detHash(i * 19)).toFixed(2)})`;
    ctx.fillRect(x, band, 3 + detHash(i) * 5, 2 + detHash(i + 9) * 3);
  }
  return finalizeTexture(canvas);
}

/** Procedural red explosive drum with yellow/black diagonal hazard band & flame diamond. */
function createExplosiveDrumTexture(): THREE.CanvasTexture | null {
  const c = makeCanvas(128);
  if (c === null) return null;
  const { canvas, ctx } = c;
  ctx.fillStyle = '#c42e24';
  ctx.fillRect(0, 0, 128, 128);

  // Subtle vertical cylinder shading
  const shade = ctx.createLinearGradient(0, 0, 128, 0);
  shade.addColorStop(0.0, 'rgba(0,0,0,0.28)');
  shade.addColorStop(0.35, 'rgba(255,210,180,0.16)');
  shade.addColorStop(0.7, 'rgba(0,0,0,0.10)');
  shade.addColorStop(1.0, 'rgba(0,0,0,0.32)');
  ctx.fillStyle = shade;
  ctx.fillRect(0, 0, 128, 128);

  // Ribs
  for (const ry of [12, 40, 88, 116] as const) {
    ctx.fillStyle = 'rgba(255, 220, 200, 0.25)';
    ctx.fillRect(0, ry - 3, 128, 3);
    ctx.fillStyle = 'rgba(35, 8, 6, 0.55)';
    ctx.fillRect(0, ry, 128, 4);
  }

  // Bold yellow/black diagonal warning stripe band
  ctx.save();
  ctx.beginPath();
  ctx.rect(0, 46, 128, 36);
  ctx.clip();
  ctx.fillStyle = '#f2c22e';
  ctx.fillRect(0, 46, 128, 36);
  ctx.fillStyle = '#1b1b1d';
  for (let x = -40; x < 170; x += 24) {
    ctx.beginPath();
    ctx.moveTo(x, 82);
    ctx.lineTo(x + 12, 82);
    ctx.lineTo(x + 28, 46);
    ctx.lineTo(x + 16, 46);
    ctx.closePath();
    ctx.fill();
  }
  ctx.restore();

  // Hazard diamond emblem centered
  ctx.save();
  ctx.translate(64, 64);
  ctx.rotate(Math.PI / 4);
  ctx.fillStyle = '#ffdf4d';
  ctx.fillRect(-14, -14, 28, 28);
  ctx.strokeStyle = '#141414';
  ctx.lineWidth = 3;
  ctx.strokeRect(-14, -14, 28, 28);
  ctx.restore();

  // Inner flame icon
  ctx.fillStyle = '#d9281c';
  ctx.beginPath();
  ctx.moveTo(64, 53);
  ctx.quadraticCurveTo(73, 63, 64, 74);
  ctx.quadraticCurveTo(55, 63, 64, 53);
  ctx.fill();

  return finalizeTexture(canvas);
}

/** Procedural steel-framed glass panel with diagonal specular sheen streaks. */
function createGlassTexture(): THREE.CanvasTexture | null {
  const c = makeCanvas(128);
  if (c === null) return null;
  const { canvas, ctx } = c;
  ctx.fillStyle = 'rgba(130, 210, 250, 0.42)';
  ctx.fillRect(0, 0, 128, 128);

  // Diagonal reflection streaks
  ctx.fillStyle = 'rgba(235, 250, 255, 0.55)';
  ctx.beginPath();
  ctx.moveTo(16, 128);
  ctx.lineTo(42, 128);
  ctx.lineTo(116, 0);
  ctx.lineTo(90, 0);
  ctx.closePath();
  ctx.fill();

  ctx.fillStyle = 'rgba(235, 250, 255, 0.28)';
  ctx.beginPath();
  ctx.moveTo(56, 128);
  ctx.lineTo(68, 128);
  ctx.lineTo(128, 24);
  ctx.lineTo(128, 4);
  ctx.closePath();
  ctx.fill();

  // Dark steel perimeter border
  ctx.strokeStyle = '#252c34';
  ctx.lineWidth = 10;
  ctx.strokeRect(5, 5, 118, 118);
  ctx.strokeStyle = '#4c5968';
  ctx.lineWidth = 2;
  ctx.strokeRect(10, 10, 108, 108);

  return finalizeTexture(canvas);
}

/** Richer radial soot decal texture with frayed outer ring so blasts visibly char the floor. */
function createScorchTexture(): THREE.CanvasTexture | null {
  const c = makeCanvas(128);
  if (c === null) return null;
  const { canvas, ctx } = c;
  const grad = ctx.createRadialGradient(64, 64, 6, 64, 64, 58);
  grad.addColorStop(0.0, 'rgba(8, 8, 10, 0.96)');
  grad.addColorStop(0.32, 'rgba(14, 12, 12, 0.86)');
  grad.addColorStop(0.58, 'rgba(28, 22, 18, 0.58)');
  grad.addColorStop(0.82, 'rgba(40, 30, 22, 0.24)');
  grad.addColorStop(1.0, 'rgba(0, 0, 0, 0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 128, 128);

  // Deterministic radial blast rays / soot streaks
  ctx.fillStyle = 'rgba(12, 10, 10, 0.32)';
  for (let i = 0; i < 16; i += 1) {
    const a = (i / 16) * Math.PI * 2 + detHash(i * 7) * 0.25;
    const len = 34 + detHash(i * 13 + 5) * 26;
    ctx.save();
    ctx.translate(64, 64);
    ctx.rotate(a);
    ctx.beginPath();
    ctx.moveTo(0, -4);
    ctx.lineTo(len, 0);
    ctx.lineTo(0, 4);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }
  return finalizeTexture(canvas);
}

export class DestructibleFx {
  readonly group = new THREE.Group();

  private readonly disposables: Array<{ dispose(): void }> = [];
  private readonly propMeshes: Readonly<
    Record<DestructibleVisualKind, THREE.InstancedMesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>>
  >;
  private readonly propSpheres: Record<DestructibleVisualKind, CachedSphere[]>;
  private readonly propSphereCounts: Record<DestructibleVisualKind, number> = {
    crate: 0,
    barrel: 0,
    'explosive-drum': 0,
    'glass-panel': 0
  };
  private readonly propHasData: Record<DestructibleVisualKind, boolean> = {
    crate: false,
    barrel: false,
    'explosive-drum': false,
    'glass-panel': false
  };
  private readonly woodDebrisMesh: THREE.InstancedMesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>;
  private readonly wedgeDebrisMesh: THREE.InstancedMesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>;
  private readonly puffMesh: THREE.InstancedMesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>;
  private readonly shockwaveMesh: THREE.InstancedMesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>;
  private readonly scorchMesh: THREE.InstancedMesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>;
  private readonly sparkPoints: THREE.Points<THREE.BufferGeometry, THREE.PointsMaterial>;
  private readonly sparkPositions: Float32Array;
  private readonly sparkColors: Float32Array;
  private readonly flashLight: THREE.PointLight;

  private readonly scorchRecorded = new Map<string, { x: number; z: number; radius: number }>();
  private readonly scorchOrder: string[] = [];
  private readonly scorchSpheres: CachedSphere[] = [];
  private scorchDirty = false;
  private prevPropCount = -1;
  private readonly prevPropIds: string[] = [];
  private readonly prevPropKinds: DestructibleVisualKind[] = [];
  private readonly prevPropDmgQ: number[] = [];
  private readonly prevPropBurn: boolean[] = [];
  private lastAnyBurning = false;
  private disposed = false;

  // Reusable zero-alloc scratch buffers.
  private readonly m = new THREE.Matrix4();
  private readonly q = new THREE.Quaternion();
  private readonly e = new THREE.Euler(0, 0, 0, 'XYZ');
  private readonly p = new THREE.Vector3();
  private readonly s = new THREE.Vector3();
  private readonly c = new THREE.Color();
  private readonly c2 = new THREE.Color();
  private readonly cYellow = new THREE.Color(FIRE_YELLOW);
  private readonly cOrange = new THREE.Color(FIRE_ORANGE);
  private readonly cSmoke = new THREE.Color(SMOKE_CHARCOAL);
  private readonly frustum = new THREE.Frustum();
  private readonly projScreenMatrix = new THREE.Matrix4();
  private readonly testSphere = new THREE.Sphere();
  private readonly kindCounts: Record<DestructibleVisualKind, number> = {
    crate: 0,
    barrel: 0,
    'explosive-drum': 0,
    'glass-panel': 0
  };

  constructor() {
    this.group.name = 'v53_destructibles_fx';

    // 1. Intact destructible prop archetype InstancedMeshes (castShadow = false, textured, frustum-culled).
    const crateGeo = new THREE.BoxGeometry(1, 1, 1);
    const barrelGeo = new THREE.CylinderGeometry(0.46, 0.46, 1, 12);
    const drumGeo = new THREE.CylinderGeometry(0.44, 0.44, 1, 12);
    const glassGeo = new THREE.BoxGeometry(1, 1, 1);

    const crateTex = createCrateTexture();
    const barrelTex = createBarrelTexture();
    const drumTex = createExplosiveDrumTexture();
    const glassTex = createGlassTexture();
    for (const tex of [crateTex, barrelTex, drumTex, glassTex]) {
      if (tex !== null) this.disposables.push(tex);
    }

    const crateMat = new THREE.MeshStandardMaterial({
      color: crateTex !== null ? 0xffffff : PROP_BASE_COLORS.crate,
      ...(crateTex !== null ? { map: crateTex } : {}),
      roughness: 0.84,
      metalness: 0.06
    });
    const barrelMat = new THREE.MeshStandardMaterial({
      color: barrelTex !== null ? 0xffffff : PROP_BASE_COLORS.barrel,
      ...(barrelTex !== null ? { map: barrelTex } : {}),
      roughness: 0.44,
      metalness: 0.65
    });
    const drumMat = new THREE.MeshStandardMaterial({
      color: drumTex !== null ? 0xffffff : PROP_BASE_COLORS['explosive-drum'],
      ...(drumTex !== null ? { map: drumTex } : {}),
      roughness: 0.40,
      metalness: 0.48
    });
    const glassMat = new THREE.MeshStandardMaterial({
      color: glassTex !== null ? 0xffffff : PROP_BASE_COLORS['glass-panel'],
      ...(glassTex !== null ? { map: glassTex } : {}),
      roughness: 0.12,
      metalness: 0.15,
      transparent: true,
      opacity: 0.56,
      depthWrite: false
    });

    const makePropInstanced = (
      name: string,
      geo: THREE.BufferGeometry,
      mat: THREE.MeshStandardMaterial
    ): THREE.InstancedMesh<THREE.BufferGeometry, THREE.MeshStandardMaterial> => {
      const im = new THREE.InstancedMesh(geo, mat, MAX_DESTRUCTIBLE_PER_KIND);
      im.name = name;
      im.count = 0;
      im.visible = false;
      im.castShadow = false;
      im.receiveShadow = true;
      im.frustumCulled = true;
      im.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      this.group.add(im);
      this.disposables.push(geo, mat, im);
      return im;
    };

    this.propMeshes = {
      crate: makePropInstanced('destruct_crates', crateGeo, crateMat),
      barrel: makePropInstanced('destruct_barrels', barrelGeo, barrelMat),
      'explosive-drum': makePropInstanced('destruct_drums', drumGeo, drumMat),
      'glass-panel': makePropInstanced('destruct_glass', glassGeo, glassMat)
    };
    this.propSpheres = {
      crate: [],
      barrel: [],
      'explosive-drum': [],
      'glass-panel': []
    };

    // 2. Debris shards (wood splinter plank + bent metal/glass wedge).
    const woodGeo = new THREE.BoxGeometry(1, 0.22, 0.34);
    const wedgeGeo = new THREE.OctahedronGeometry(0.5, 0);
    const woodMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.85, metalness: 0.08 });
    const wedgeMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.36, metalness: 0.62 });

    const makeDebrisInstanced = (
      name: string,
      geo: THREE.BufferGeometry,
      mat: THREE.MeshStandardMaterial
    ): THREE.InstancedMesh<THREE.BufferGeometry, THREE.MeshStandardMaterial> => {
      const im = new THREE.InstancedMesh(geo, mat, MAX_DEBRIS_SHARDS);
      im.name = name;
      im.count = 0;
      im.visible = false;
      im.castShadow = false;
      im.receiveShadow = false;
      im.frustumCulled = false;
      im.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      this.group.add(im);
      this.disposables.push(geo, mat, im);
      return im;
    };

    this.woodDebrisMesh = makeDebrisInstanced('debris_wood', woodGeo, woodMat);
    this.wedgeDebrisMesh = makeDebrisInstanced('debris_wedge', wedgeGeo, wedgeMat);

    // 3. Fireball / smoke puffs (1 InstancedMesh — blast only; glass shatter skips smoke!).
    const puffGeo = new THREE.IcosahedronGeometry(0.55, 1);
    const puffMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.80,
      depthWrite: false
    });
    this.puffMesh = new THREE.InstancedMesh(puffGeo, puffMat, MAX_PUFFS);
    this.puffMesh.name = 'blast_puffs';
    this.puffMesh.count = 0;
    this.puffMesh.visible = false;
    this.puffMesh.castShadow = false;
    this.puffMesh.receiveShadow = false;
    this.puffMesh.frustumCulled = false;
    this.puffMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.group.add(this.puffMesh);
    this.disposables.push(puffGeo, puffMat, this.puffMesh);

    // 4. Additive sparks / embers / glass glints (`THREE.Points`, zero allocations per frame).
    const sparkGeo = new THREE.BufferGeometry();
    this.sparkPositions = new Float32Array(MAX_SPARKS * 3);
    this.sparkColors = new Float32Array(MAX_SPARKS * 3);
    sparkGeo.setAttribute('position', new THREE.BufferAttribute(this.sparkPositions, 3));
    sparkGeo.setAttribute('color', new THREE.BufferAttribute(this.sparkColors, 3));
    sparkGeo.setDrawRange(0, 0);
    const sparkMat = new THREE.PointsMaterial({
      size: 0.14,
      vertexColors: true,
      transparent: true,
      opacity: 0.94,
      blending: THREE.AdditiveBlending,
      depthWrite: false
    });
    this.sparkPoints = new THREE.Points(sparkGeo, sparkMat);
    this.sparkPoints.name = 'blast_sparks';
    this.sparkPoints.visible = false;
    this.sparkPoints.frustumCulled = false;
    this.group.add(this.sparkPoints);
    this.disposables.push(sparkGeo, sparkMat);

    // 5. Shockwave rings (`RingGeometry`, 1 InstancedMesh).
    const ringGeo = new THREE.RingGeometry(0.76, 1.0, 24);
    ringGeo.rotateX(-Math.PI / 2);
    const ringMat = new THREE.MeshBasicMaterial({
      color: 0xffc880,
      transparent: true,
      opacity: 0.68,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
      depthWrite: false
    });
    this.shockwaveMesh = new THREE.InstancedMesh(ringGeo, ringMat, MAX_SHOCKWAVES);
    this.shockwaveMesh.name = 'blast_shockwaves';
    this.shockwaveMesh.count = 0;
    this.shockwaveMesh.visible = false;
    this.shockwaveMesh.frustumCulled = false;
    this.shockwaveMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.group.add(this.shockwaveMesh);
    this.disposables.push(ringGeo, ringMat, this.shockwaveMesh);

    // 6. Floor scorch decals (`PlaneGeometry` + richer radial soot texture, `polygonOffset`).
    const scorchGeo = new THREE.PlaneGeometry(1, 1);
    scorchGeo.rotateX(-Math.PI / 2);
    const scorchTex = createScorchTexture();
    const scorchMat = new THREE.MeshBasicMaterial({
      color: scorchTex !== null ? 0xffffff : 0x100e0e,
      ...(scorchTex !== null ? { map: scorchTex } : {}),
      transparent: true,
      opacity: scorchTex !== null ? 0.94 : 0.72,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2
    });
    this.scorchMesh = new THREE.InstancedMesh(scorchGeo, scorchMat, MAX_SCORCH_DECALS);
    this.scorchMesh.name = 'blast_scorch_decals';
    this.scorchMesh.count = 0;
    this.scorchMesh.visible = false;
    this.scorchMesh.frustumCulled = true;
    this.group.add(this.scorchMesh);
    if (scorchTex !== null) this.disposables.push(scorchTex);
    this.disposables.push(scorchGeo, scorchMat, this.scorchMesh);

    // 7. Single pre-allocated transient flash light (kept visible at intensity 0 when idle
    // to prevent synchronous WebGL shader recompilation on the first explosion).
    this.flashLight = new THREE.PointLight(0xff8833, 0, 14, 2);
    this.flashLight.name = 'blast_flash_light';
    this.flashLight.castShadow = false;
    this.flashLight.visible = true;
    this.group.add(this.flashLight);
    this.disposables.push(this.flashLight);
  }

  private writeSphereSlot(
    kind: DestructibleVisualKind,
    index: number,
    x: number,
    y: number,
    z: number,
    r: number,
    hr: number
  ): void {
    const pool = this.propSpheres[kind];
    let slot = pool[index];
    if (slot === undefined) {
      slot = { x, y, z, r, hr };
      pool[index] = slot;
    } else {
      slot.x = x;
      slot.y = y;
      slot.z = z;
      slot.r = r;
      slot.hr = hr;
    }
  }

  /**
   * Update intact destructible prop batches. Uses zero-alloc numeric/id dirty checks and
   * skips GPU buffer uploads completely when no prop state changed. When only burning drums
   * animate, re-uploads solely the `explosive-drum` batch.
   */
  setDestructibles(states: ReadonlyArray<DestructibleRenderState>): void {
    if (this.disposed) return;

    let anyBurning = false;
    let structDirty = states.length !== this.prevPropCount;
    for (let i = 0; i < states.length; i += 1) {
      const st = states[i]!;
      const burn = st.burning === true && st.kind === 'explosive-drum';
      if (burn) anyBurning = true;
      const dmgQ = Math.round(clamp01(st.damaged01) * 100);
      if (
        !structDirty &&
        (this.prevPropIds[i] !== st.id ||
          this.prevPropKinds[i] !== st.kind ||
          this.prevPropDmgQ[i] !== dmgQ ||
          this.prevPropBurn[i] !== burn)
      ) {
        structDirty = true;
      }
    }

    // Fast path: static undamaged/non-burning frame => zero matrix uploads!
    if (!structDirty && !anyBurning && !this.lastAnyBurning) return;

    const drumOnlyUpdate = !structDirty && anyBurning && this.lastAnyBurning;
    if (structDirty) {
      this.prevPropCount = states.length;
      this.prevPropIds.length = states.length;
      this.prevPropKinds.length = states.length;
      this.prevPropDmgQ.length = states.length;
      this.prevPropBurn.length = states.length;
      for (let i = 0; i < states.length; i += 1) {
        const st = states[i]!;
        const burn = st.burning === true && st.kind === 'explosive-drum';
        this.prevPropIds[i] = st.id;
        this.prevPropKinds[i] = st.kind;
        this.prevPropDmgQ[i] = Math.round(clamp01(st.damaged01) * 100);
        this.prevPropBurn[i] = burn;
      }
    }
    this.lastAnyBurning = anyBurning;

    const counts = this.kindCounts;
    if (drumOnlyUpdate) {
      counts['explosive-drum'] = 0;
      this.propSphereCounts['explosive-drum'] = 0;
    } else {
      for (const kind of PROP_KINDS) {
        counts[kind] = 0;
        this.propSphereCounts[kind] = 0;
      }
    }

    const now = performance.now();
    const pulse = anyBurning ? 0.5 + 0.5 * Math.sin(now * 0.025) : 0;
    let drumBurnMax = 0;

    for (let i = 0; i < states.length; i += 1) {
      const st = states[i]!;
      if (drumOnlyUpdate && st.kind !== 'explosive-drum') continue;
      const mesh = this.propMeshes[st.kind];
      if (mesh === undefined) continue;
      const idx = counts[st.kind];
      if (idx >= MAX_DESTRUCTIBLE_PER_KIND) continue;
      const dmg = clamp01(st.damaged01);
      const jitter = dmg > 0.25 && st.burning === true ? Math.sin(i * 17.3 + now * 0.05) * 0.01 * dmg : 0;
      const sx = Math.max(0.02, finite(st.sx, 1));
      const sy = Math.max(0.02, finite(st.sy, 1));
      const sz = Math.max(0.02, finite(st.sz, 1));
      const px = finite(st.x) + jitter;
      const py = finite(st.y);
      const pz = finite(st.z) - jitter;

      this.p.set(px, py, pz);
      this.e.set(0, finite(st.yaw), 0);
      this.q.setFromEuler(this.e);
      this.s.set(sx, sy, sz);
      this.m.compose(this.p, this.q, this.s);
      mesh.setMatrixAt(idx, this.m);

      // With canvas map, white = full texture richness; tint darkens charred/damaged props.
      const hasMap = mesh.material.map !== null;
      this.c.setHex(hasMap ? 0xffffff : PROP_BASE_COLORS[st.kind]);
      if (st.burning === true && st.kind === 'explosive-drum') {
        drumBurnMax = Math.max(drumBurnMax, pulse);
        this.c.lerp(this.cYellow, 0.35 + 0.45 * pulse);
      } else if (dmg > 0) {
        this.c.multiplyScalar(1 - dmg * 0.48);
      }
      mesh.setColorAt(idx, this.c);

      this.writeSphereSlot(
        st.kind,
        idx,
        px,
        py,
        pz,
        Math.hypot(sx, sy, sz) * 0.55,
        Math.hypot(sx, sz) * 0.52
      );
      counts[st.kind] = idx + 1;
      this.propSphereCounts[st.kind] = idx + 1;
    }

    const drumMat = this.propMeshes['explosive-drum'].material;
    if (anyBurning) {
      drumMat.emissive.setHex(0xff5a12);
      drumMat.emissiveIntensity = 0.55 + drumBurnMax * 1.15;
    } else if (drumMat.emissiveIntensity !== 0) {
      drumMat.emissive.setHex(0x000000);
      drumMat.emissiveIntensity = 0;
    }

    const kindsToFlush = drumOnlyUpdate ? (['explosive-drum'] as const) : PROP_KINDS;
    for (const kind of kindsToFlush) {
      const im = this.propMeshes[kind];
      const count = counts[kind];
      im.count = count;
      this.propHasData[kind] = count > 0;
      im.visible = count > 0;
      if (count > 0) {
        im.instanceMatrix.clearUpdateRanges();
        im.instanceMatrix.addUpdateRange(0, count * 16);
        im.instanceMatrix.needsUpdate = true;
        if (im.instanceColor !== null) {
          im.instanceColor.clearUpdateRanges();
          im.instanceColor.addUpdateRange(0, count * 3);
          im.instanceColor.needsUpdate = true;
        }
        im.computeBoundingSphere();
      }
    }
  }

  /**
   * Per-instance frustum culling called right before `renderer.render(scene, camera)`:
   * hides any intact destructible archetype batch or scorch decal batch whose instances all lie
   * outside the active camera view (keeps offscreen views like `finale-south` at `<= 237` draws!).
   */
  updateVisibility(camera: THREE.Camera): void {
    if (this.disposed) return;
    camera.updateMatrixWorld();
    this.projScreenMatrix.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    this.frustum.setFromProjectionMatrix(this.projScreenMatrix);

    const camX = camera.position.x;
    const camY = camera.position.y;
    const camZ = camera.position.z;

    for (const kind of PROP_KINDS) {
      const im = this.propMeshes[kind];
      if (!this.propHasData[kind]) {
        im.visible = false;
        continue;
      }
      const spheres = this.propSpheres[kind];
      const sphereCount = this.propSphereCounts[kind];
      let anyInView = false;
      for (let i = 0; i < sphereCount; i += 1) {
        const sp = spheres[i]!;
        this.testSphere.center.set(sp.x, sp.y, sp.z);
        this.testSphere.radius = sp.r;
        if (
          this.frustum.intersectsSphere(this.testSphere) &&
          !isSphereOccludedByWalls(camX, camY, camZ, sp)
        ) {
          anyInView = true;
          break;
        }
      }
      im.visible = anyInView;
    }

    if (this.scorchSpheres.length === 0) {
      this.scorchMesh.visible = false;
    } else {
      let anyScorch = false;
      for (let i = 0; i < this.scorchSpheres.length; i += 1) {
        const sp = this.scorchSpheres[i]!;
        this.testSphere.center.set(sp.x, sp.y, sp.z);
        this.testSphere.radius = sp.r;
        if (
          this.frustum.intersectsSphere(this.testSphere) &&
          !isSphereOccludedByWalls(camX, camY, camZ, sp)
        ) {
          anyScorch = true;
          break;
        }
      }
      this.scorchMesh.visible = anyScorch;
    }
  }

  /** Update tumbling debris shards across wood splinter and metal/glass wedge pools. */
  setDebris(states: ReadonlyArray<DebrisRenderState>): void {
    if (this.disposed) return;
    let woodCount = 0;
    let wedgeCount = 0;
    for (let i = 0; i < states.length; i += 1) {
      const d = states[i]!;
      const alpha = clamp01(d.alpha);
      if (alpha <= 0.01) continue;
      const isWood = d.kind === 'crate';
      const target = isWood ? this.woodDebrisMesh : this.wedgeDebrisMesh;
      const idx = isWood ? woodCount : wedgeCount;
      if (idx >= MAX_DEBRIS_SHARDS) continue;

      const fadeScale = 0.35 + 0.65 * alpha;
      this.p.set(finite(d.x), finite(d.y), finite(d.z));
      this.e.set(finite(d.rx), finite(d.ry), finite(d.rz));
      this.q.setFromEuler(this.e);
      this.s.set(
        Math.max(0.01, finite(d.sx, 0.1) * fadeScale),
        Math.max(0.01, finite(d.sy, 0.1) * fadeScale),
        Math.max(0.01, finite(d.sz, 0.1) * fadeScale)
      );
      this.m.compose(this.p, this.q, this.s);
      target.setMatrixAt(idx, this.m);

      this.c.setHex(DEBRIS_COLORS[d.kind]);
      if (d.kind === 'explosive-drum') this.c.multiplyScalar(0.6 + 0.4 * alpha);
      target.setColorAt(idx, this.c);

      if (isWood) woodCount += 1;
      else wedgeCount += 1;
    }

    this.woodDebrisMesh.count = woodCount;
    this.woodDebrisMesh.visible = woodCount > 0;
    if (woodCount > 0) {
      this.woodDebrisMesh.instanceMatrix.clearUpdateRanges();
      this.woodDebrisMesh.instanceMatrix.addUpdateRange(0, woodCount * 16);
      this.woodDebrisMesh.instanceMatrix.needsUpdate = true;
      if (this.woodDebrisMesh.instanceColor !== null) {
        this.woodDebrisMesh.instanceColor.clearUpdateRanges();
        this.woodDebrisMesh.instanceColor.addUpdateRange(0, woodCount * 3);
        this.woodDebrisMesh.instanceColor.needsUpdate = true;
      }
    }

    this.wedgeDebrisMesh.count = wedgeCount;
    this.wedgeDebrisMesh.visible = wedgeCount > 0;
    if (wedgeCount > 0) {
      this.wedgeDebrisMesh.instanceMatrix.clearUpdateRanges();
      this.wedgeDebrisMesh.instanceMatrix.addUpdateRange(0, wedgeCount * 16);
      this.wedgeDebrisMesh.instanceMatrix.needsUpdate = true;
      if (this.wedgeDebrisMesh.instanceColor !== null) {
        this.wedgeDebrisMesh.instanceColor.clearUpdateRanges();
        this.wedgeDebrisMesh.instanceColor.addUpdateRange(0, wedgeCount * 3);
        this.wedgeDebrisMesh.instanceColor.needsUpdate = true;
      }
    }
  }

  /**
   * Update layered fireball/smoke, sparks/glints, shockwaves, scorch decals, and transient flash light.
   * `kind === 'shatter'` (glass/crate) skips heavy charcoal smoke puffs and uses crisp glints only!
   */
  setExplosions(states: ReadonlyArray<ExplosionRenderState>): void {
    if (this.disposed) return;
    let puffCount = 0;
    let sparkCount = 0;
    let waveCount = 0;
    let bestFlash = 0;
    let flashX = 0;
    let flashY = 0;
    let flashZ = 0;
    let maxPuffAlpha = 0;
    let maxWaveAlpha = 0;

    for (let i = 0; i < states.length; i += 1) {
      const ex = states[i]!;
      const t = clamp01(ex.progress);
      if (t >= 1) continue;
      const intensity = Math.max(0, finite(ex.intensity, 1));
      const radius = Math.max(0.25, finite(ex.radius, 1));
      const ox = finite(ex.x);
      const oy = finite(ex.y);
      const oz = finite(ex.z);
      const isBlast = ex.kind === 'blast';

      // Record persistent floor scorch decal once per blast id (ring buffer).
      if (isBlast && ex.id.length > 0 && !this.scorchRecorded.has(ex.id)) {
        if (this.scorchOrder.length >= MAX_SCORCH_DECALS) {
          const oldest = this.scorchOrder.shift()!;
          this.scorchRecorded.delete(oldest);
        }
        this.scorchOrder.push(ex.id);
        this.scorchRecorded.set(ex.id, { x: ox, z: oz, radius: radius * 1.35 });
        this.scorchDirty = true;
      }

      const seedBase = i * 97 + Math.floor(Math.abs(ox * 13 + oz * 31));

      // 1. Fireball + smoke puffs strictly for explosive blasts (never on glass/crate shatter!).
      if (isBlast) {
        const puffAlpha = (1 - t * t) * 0.9;
        if (puffAlpha > maxPuffAlpha) maxPuffAlpha = puffAlpha;
        for (let p = 0; p < MAX_PUFFS_PER_BLAST && puffCount < MAX_PUFFS; p += 1) {
          const ang = detHash(seedBase + p * 3 + 1) * Math.PI * 2;
          const elev = (detHash(seedBase + p * 3 + 2) - 0.15) * 1.1;
          const reach = radius * (0.12 + 0.55 * t) * (0.45 + 0.7 * detHash(seedBase + p * 3 + 3));
          const px = ox + Math.cos(ang) * reach * 0.7;
          const py = Math.max(0.15, oy + 0.25 + 1.8 * t + elev * reach * 0.6);
          const pz = oz + Math.sin(ang) * reach * 0.7;
          const puffScale =
            radius * 0.28 *
            (0.6 + 1.25 * Math.sin(t * Math.PI * 0.85)) *
            (0.65 + 0.5 * detHash(seedBase + p + 19));

          this.p.set(px, py, pz);
          this.q.identity();
          this.s.setScalar(Math.max(0.05, puffScale));
          this.m.compose(this.p, this.q, this.s);
          this.puffMesh.setMatrixAt(puffCount, this.m);

          if (t < 0.28) {
            this.c.copy(this.cYellow).lerp(this.cOrange, t / 0.28);
          } else {
            this.c.copy(this.cOrange).lerp(this.cSmoke, Math.min(1, (t - 0.28) / 0.48));
          }
          this.puffMesh.setColorAt(puffCount, this.c);
          puffCount += 1;
        }
      }

      // 2. Additive radial sparks (blast) or bright crisp glints (glass/crate shatter).
      const sparksHere = isBlast ? 24 : 12;
      const sparkLife = 1 - t;
      for (let k = 0; k < sparksHere && sparkCount < MAX_SPARKS; k += 1) {
        const theta = detHash(seedBase + k * 7 + 11) * Math.PI * 2;
        const speed = (isBlast ? 6.5 : 3.4) * (0.45 + 0.75 * detHash(seedBase + k * 7 + 13));
        const vy0 = (isBlast ? 5.5 : 2.6) * (0.35 + 0.85 * detHash(seedBase + k * 7 + 17));
        const sx = ox + Math.cos(theta) * speed * t * 0.55;
        const sy = Math.max(0.03, oy + 0.35 + vy0 * t * 0.42 - 4.9 * t * t * 0.35);
        const sz = oz + Math.sin(theta) * speed * t * 0.55;
        const off = sparkCount * 3;
        this.sparkPositions[off] = sx;
        this.sparkPositions[off + 1] = sy;
        this.sparkPositions[off + 2] = sz;
        this.c2.setHex(isBlast ? (k % 3 === 0 ? FIRE_YELLOW : FIRE_ORANGE) : 0xe4f5ff);
        this.c2.multiplyScalar(sparkLife);
        this.sparkColors[off] = this.c2.r;
        this.sparkColors[off + 1] = this.c2.g;
        this.sparkColors[off + 2] = this.c2.b;
        sparkCount += 1;
      }

      // 3. Expanding shockwave ring (blast only).
      if (isBlast && waveCount < MAX_SHOCKWAVES) {
        const ringScale = Math.max(0.2, radius * (0.18 + 1.05 * t));
        const ringAlpha = (1 - t) * 0.72 * intensity;
        if (ringAlpha > maxWaveAlpha) maxWaveAlpha = ringAlpha;
        this.p.set(ox, Math.max(0.04, oy + 0.08), oz);
        this.q.identity();
        this.s.set(ringScale, 1, ringScale);
        this.m.compose(this.p, this.q, this.s);
        this.shockwaveMesh.setMatrixAt(waveCount, this.m);
        waveCount += 1;
      }

      // 4. Transient blast point-light flash (decays quickly in first 30% of blast).
      if (isBlast && t < 0.32) {
        const flash = (1 - t / 0.32) * intensity;
        if (flash > bestFlash) {
          bestFlash = flash;
          flashX = ox;
          flashY = oy + 1.1;
          flashZ = oz;
        }
      }
    }

    this.puffMesh.count = puffCount;
    this.puffMesh.visible = puffCount > 0;
    if (puffCount > 0) {
      this.puffMesh.material.opacity = Math.max(0.05, maxPuffAlpha);
      this.puffMesh.instanceMatrix.clearUpdateRanges();
      this.puffMesh.instanceMatrix.addUpdateRange(0, puffCount * 16);
      this.puffMesh.instanceMatrix.needsUpdate = true;
      if (this.puffMesh.instanceColor !== null) {
        this.puffMesh.instanceColor.clearUpdateRanges();
        this.puffMesh.instanceColor.addUpdateRange(0, puffCount * 3);
        this.puffMesh.instanceColor.needsUpdate = true;
      }
    }

    const posAttr = this.sparkPoints.geometry.getAttribute('position') as THREE.BufferAttribute;
    const colAttr = this.sparkPoints.geometry.getAttribute('color') as THREE.BufferAttribute;
    this.sparkPoints.geometry.setDrawRange(0, sparkCount);
    this.sparkPoints.visible = sparkCount > 0;
    if (sparkCount > 0) {
      posAttr.clearUpdateRanges();
      posAttr.addUpdateRange(0, sparkCount * 3);
      posAttr.needsUpdate = true;
      colAttr.clearUpdateRanges();
      colAttr.addUpdateRange(0, sparkCount * 3);
      colAttr.needsUpdate = true;
    }

    this.shockwaveMesh.count = waveCount;
    this.shockwaveMesh.visible = waveCount > 0;
    if (waveCount > 0) {
      this.shockwaveMesh.material.opacity = Math.max(0.05, maxWaveAlpha);
      this.shockwaveMesh.instanceMatrix.clearUpdateRanges();
      this.shockwaveMesh.instanceMatrix.addUpdateRange(0, waveCount * 16);
      this.shockwaveMesh.instanceMatrix.needsUpdate = true;
    }

    if (this.scorchDirty) this.flushScorchDecals();

    if (bestFlash > 0.01) {
      this.flashLight.position.set(flashX, flashY, flashZ);
      this.flashLight.intensity = 28 * bestFlash;
    } else if (this.flashLight.intensity !== 0) {
      this.flashLight.intensity = 0;
    }
    this.flashLight.visible = true;
  }

  /** Clear all persistent scorch decals and transient FX (level reset / New Game). */
  reset(): void {
    this.scorchRecorded.clear();
    this.scorchOrder.length = 0;
    this.scorchSpheres.length = 0;
    this.scorchDirty = false;
    this.scorchMesh.count = 0;
    this.scorchMesh.visible = false;
    this.puffMesh.count = 0;
    this.puffMesh.visible = false;
    this.shockwaveMesh.count = 0;
    this.shockwaveMesh.visible = false;
    this.sparkPoints.visible = false;
    this.sparkPoints.geometry.setDrawRange(0, 0);
    this.woodDebrisMesh.count = 0;
    this.woodDebrisMesh.visible = false;
    this.wedgeDebrisMesh.count = 0;
    this.wedgeDebrisMesh.visible = false;
    this.flashLight.intensity = 0;
    this.flashLight.visible = true;
    this.prevPropCount = -1;
    this.prevPropIds.length = 0;
    this.prevPropKinds.length = 0;
    this.prevPropDmgQ.length = 0;
    this.prevPropBurn.length = 0;
    this.lastAnyBurning = false;
  }

  get scorchCount(): number {
    return this.scorchOrder.length;
  }

  private flushScorchDecals(): void {
    this.scorchSpheres.length = 0;
    let count = 0;
    for (let i = 0; i < this.scorchOrder.length && count < MAX_SCORCH_DECALS; i += 1) {
      const id = this.scorchOrder[i]!;
      const info = this.scorchRecorded.get(id);
      if (info === undefined) continue;
      this.p.set(info.x, 0.015, info.z);
      this.q.identity();
      this.s.set(info.radius * 2, 1, info.radius * 2);
      this.m.compose(this.p, this.q, this.s);
      this.scorchMesh.setMatrixAt(count, this.m);
      this.scorchSpheres.push({ x: info.x, y: 0.015, z: info.z, r: info.radius * 1.1, hr: info.radius });
      count += 1;
    }
    this.scorchMesh.count = count;
    this.scorchMesh.visible = count > 0;
    if (count > 0) {
      this.scorchMesh.instanceMatrix.clearUpdateRanges();
      this.scorchMesh.instanceMatrix.addUpdateRange(0, count * 16);
      this.scorchMesh.instanceMatrix.needsUpdate = true;
      this.scorchMesh.computeBoundingSphere();
    }
    this.scorchDirty = false;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.reset();
    for (const kind of PROP_KINDS) {
      this.propHasData[kind] = false;
      this.propSphereCounts[kind] = 0;
      this.propSpheres[kind].length = 0;
      this.propMeshes[kind].visible = false;
    }
    this.flashLight.visible = false;
    this.group.removeFromParent();
    this.group.clear();
    for (const item of this.disposables) item.dispose();
    this.disposables.length = 0;
  }
}
