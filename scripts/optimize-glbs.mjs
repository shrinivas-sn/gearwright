#!/usr/bin/env node
/**
 * Offline GLB optimizer for Gearwright (zero extra installs).
 *
 * Uses already-installed `meshoptimizer` (Node) for static hard-edged prop GLBs
 * in `assets/models/` (kept UNCOMPRESSED so `gltf-props.ts` skips MeshoptDecoder
 * WASM init on cold boot) and `meshoptimizer` (`EXT_meshopt_compression`) +
 * `python` + `PIL` (Pillow) (`EXT_texture_webp`: bounded-lossy qstep=8 quantization
 * stored in lossless WebP for ORM/normal maps, 4:4:4 JPEG for diffuse) for `assets/characters/operator.glb`.
 *
 * Usage:
 *   node scripts/optimize-glbs.mjs --dry-run
 *   node scripts/optimize-glbs.mjs --apply
 *   node scripts/optimize-glbs.mjs --dry-run --only=valve,operator
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { MeshoptDecoder, MeshoptEncoder, MeshoptSimplifier } from 'meshoptimizer';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');

const GLB_MAGIC = 0x46546c67; // 'glTF'
const GLB_VERSION = 2;
const CHUNK_JSON = 0x4e4f534a; // 'JSON'
const CHUNK_BIN = 0x004e4942; // 'BIN\0'

const MAX_AABB_DELTA = 0.02;
const PLANE_LOCK_EPS = 1e-4;
const CREASE_ANGLE_DEG = 42;
const OPERATOR_TARGET_SIZE = 1024;
const OPERATOR_ORM_QSTEP = 8;
const OPERATOR_NORMAL_QSTEP = 8;

/**
 * Target triangle ranges for the 12 heavy static prop GLBs in `assets/models/`.
 * Each entry prioritizes silhouette fidelity and exact AABB/flange preservation.
 */
const PROP_TARGETS = [
  { file: 'machine_plinth.glb', minTris: 350, maxTris: 500, maxError: 0.025 },
  { file: 'boiler_vessel.glb', minTris: 1100, maxTris: 1500, maxError: 0.025 },
  { file: 'drive_shaft.glb', minTris: 900, maxTris: 1300, maxError: 0.025 },
  { file: 'pressure_outlet.glb', minTris: 1100, maxTris: 1500, maxError: 0.025 },
  { file: 'wall_gauge_cluster.glb', minTris: 800, maxTris: 1200, maxError: 0.025 },
  { file: 'wall_valve_station.glb', minTris: 700, maxTris: 1000, maxError: 0.025 },
  { file: 'valve_manifold.glb', minTris: 1500, maxTris: 2000, maxError: 0.025 },
  { file: 'valve.glb', minTris: 450, maxTris: 650, maxError: 0.025 },
  { file: 'pendant_lamp.glb', minTris: 650, maxTris: 900, maxError: 0.025 },
  { file: 'governor.glb', minTris: 1800, maxTris: 2400, maxError: 0.025 },
  { file: 'bm1_dynamo.glb', minTris: 1800, maxTris: 2400, maxError: 0.025 },
  { file: 'crucible_vessel.glb', minTris: 1400, maxTris: 1800, maxError: 0.025 },
  // Batch 2 (conservative ~40-55% reduction, world-space error <= 0.02 m, exact AABB lock)
  { file: 'staged_prop.glb', minTris: 760, maxTris: 950, maxWorldError: 0.02 },
  { file: 'control_panel.glb', minTris: 1100, maxTris: 1380, maxWorldError: 0.02 },
  { file: 'power_trunk.glb', minTris: 600, maxTris: 760, maxWorldError: 0.02 },
  { file: 'frame_back_plate.glb', minTris: 770, maxTris: 980, maxWorldError: 0.02 },
  { file: 'machine_frame_rail.glb', minTris: 700, maxTris: 880, maxWorldError: 0.02 },
  { file: 'door_post.glb', minTris: 520, maxTris: 660, maxWorldError: 0.02 },
  { file: 'frame_top_cap.glb', minTris: 580, maxTris: 740, maxWorldError: 0.02 },
  { file: 'bearing_block.glb', minTris: 500, maxTris: 640, maxWorldError: 0.02 },
  { file: 'door_slab.glb', minTris: 570, maxTris: 730, maxWorldError: 0.02 },
  { file: 'wall_breaker_panel.glb', minTris: 950, maxTris: 1200, maxWorldError: 0.02 },
  { file: 'press_pillar.glb', minTris: 460, maxTris: 600, maxWorldError: 0.02 },
  { file: 'regulator_column.glb', minTris: 880, maxTris: 1320, maxWorldError: 0.02 },
  { file: 'clue_plate.glb', minTris: 300, maxTris: 385, maxWorldError: 0.02 },
  { file: 'regulator_core.glb', minTris: 850, maxTris: 1080, maxWorldError: 0.02 },
  { file: 'turbine.glb', minTris: 350, maxTris: 500, maxWorldError: 0.02 },
];

const WEIGHT_LADDER = [0.5, 0.35, 0.25, 0.15, 0.1, 0.05];

function align4(n) {
  return (n + 3) & ~3;
}

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function parseGlb(buffer, label = 'GLB') {
  if (buffer.length < 20) throw new Error(`${label}: file too short (${buffer.length} B)`);
  const magic = buffer.readUInt32LE(0);
  const version = buffer.readUInt32LE(4);
  const totalLen = buffer.readUInt32LE(8);
  if (magic !== GLB_MAGIC) throw new Error(`${label}: invalid magic 0x${magic.toString(16)}`);
  if (version !== GLB_VERSION) throw new Error(`${label}: unsupported GLB version ${version}`);
  if (totalLen !== buffer.length) {
    throw new Error(`${label}: header length ${totalLen} !== actual ${buffer.length}`);
  }

  let offset = 12;
  let json = null;
  let bin = Buffer.alloc(0);
  let sawJson = false;
  let sawBin = false;

  while (offset < buffer.length) {
    if (offset + 8 > buffer.length) throw new Error(`${label}: truncated chunk header at ${offset}`);
    const chunkLen = buffer.readUInt32LE(offset);
    const chunkType = buffer.readUInt32LE(offset + 4);
    offset += 8;
    if (chunkLen % 4 !== 0) throw new Error(`${label}: unaligned chunk length ${chunkLen}`);
    if (offset + chunkLen > buffer.length) {
      throw new Error(`${label}: chunk overflows file at ${offset} (len ${chunkLen})`);
    }
    const chunkData = buffer.subarray(offset, offset + chunkLen);
    if (chunkType === CHUNK_JSON) {
      if (sawJson) throw new Error(`${label}: duplicate JSON chunk`);
      sawJson = true;
      json = JSON.parse(chunkData.toString('utf8'));
    } else if (chunkType === CHUNK_BIN) {
      if (sawBin) throw new Error(`${label}: duplicate BIN chunk`);
      sawBin = true;
      bin = Buffer.from(chunkData);
    }
    offset += chunkLen;
  }

  if (!sawJson || !json) throw new Error(`${label}: missing JSON chunk`);
  return { json, bin };
}

function buildGlb(json, binParts) {
  const paddedParts = [];
  let binOffset = 0;
  for (const part of binParts) {
    const padLen = align4(part.length) - part.length;
    paddedParts.push(part);
    if (padLen > 0) paddedParts.push(Buffer.alloc(padLen, 0));
    binOffset += part.length + padLen;
  }
  const binChunk = Buffer.concat(paddedParts, binOffset);

  if (json.buffers && json.buffers.length > 0) {
    json.buffers[0].byteLength = binChunk.length;
  }

  const jsonRaw = Buffer.from(JSON.stringify(json), 'utf8');
  const jsonPad = align4(jsonRaw.length) - jsonRaw.length;
  const jsonChunk = jsonPad > 0 ? Buffer.concat([jsonRaw, Buffer.alloc(jsonPad, 0x20)]) : jsonRaw;

  const totalLen = 12 + 8 + jsonChunk.length + 8 + binChunk.length;
  const header = Buffer.alloc(12);
  header.writeUInt32LE(GLB_MAGIC, 0);
  header.writeUInt32LE(GLB_VERSION, 4);
  header.writeUInt32LE(totalLen, 8);

  const jsonHeader = Buffer.alloc(8);
  jsonHeader.writeUInt32LE(jsonChunk.length, 0);
  jsonHeader.writeUInt32LE(CHUNK_JSON, 4);

  const binHeader = Buffer.alloc(8);
  binHeader.writeUInt32LE(binChunk.length, 0);
  binHeader.writeUInt32LE(CHUNK_BIN, 4);

  return Buffer.concat([header, jsonHeader, jsonChunk, binHeader, binChunk], totalLen);
}

function readAccessorSlice(json, bin, accIdx) {
  const acc = json.accessors[accIdx];
  const bv = json.bufferViews[acc.bufferView];
  if (bv.byteStride && bv.byteStride !== 0) {
    throw new Error(`Unsupported interleaved bufferView byteStride=${bv.byteStride}`);
  }
  const compSize =
    acc.componentType === 5126 ? 4 :
    acc.componentType === 5125 ? 4 :
    acc.componentType === 5123 ? 2 :
    acc.componentType === 5121 ? 1 : 0;
  const numComps =
    acc.type === 'SCALAR' ? 1 :
    acc.type === 'VEC2' ? 2 :
    acc.type === 'VEC3' ? 3 :
    acc.type === 'VEC4' ? 4 : 0;
  if (!compSize || !numComps) {
    throw new Error(`Unsupported accessor componentType=${acc.componentType} type=${acc.type}`);
  }
  const byteOffset = (bv.byteOffset || 0) + (acc.byteOffset || 0);
  const byteLength = acc.count * compSize * numComps;
  if (byteOffset < 0 || byteOffset + byteLength > bin.length) {
    throw new Error(`Accessor ${accIdx} overflows BIN chunk`);
  }
  const ab = new ArrayBuffer(byteLength);
  new Uint8Array(ab).set(bin.subarray(byteOffset, byteOffset + byteLength));
  return { acc, ab };
}

function computeVec3MinMax(arr) {
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < arr.length; i += 3) {
    const x = arr[i];
    const y = arr[i + 1];
    const z = arr[i + 2];
    if (x < min[0]) min[0] = x;
    if (y < min[1]) min[1] = y;
    if (z < min[2]) min[2] = z;
    if (x > max[0]) max[0] = x;
    if (y > max[1]) max[1] = y;
    if (z > max[2]) max[2] = z;
  }
  return { min, max };
}

function maxAabbDelta(minA, maxA, minB, maxB) {
  let d = 0;
  for (let a = 0; a < 3; a++) {
    d = Math.max(d, Math.abs(minA[a] - minB[a]), Math.abs(maxA[a] - maxB[a]));
  }
  return d;
}

function posKey(positions, v) {
  return (
    Math.round(positions[v * 3] * 1e4) + ',' +
    Math.round(positions[v * 3 + 1] * 1e4) + ',' +
    Math.round(positions[v * 3 + 2] * 1e4)
  );
}

function analyzeTopology(positions, indices) {
  const edges = new Map();
  let degenerate = 0;
  for (let t = 0; t < indices.length; t += 3) {
    const a = indices[t];
    const b = indices[t + 1];
    const c = indices[t + 2];
    if (a === b || b === c || a === c) {
      degenerate++;
      continue;
    }
    const ks = [posKey(positions, a), posKey(positions, b), posKey(positions, c)];
    for (let e = 0; e < 3; e++) {
      const u = ks[e];
      const v = ks[(e + 1) % 3];
      const key = u < v ? `${u}|${v}` : `${v}|${u}`;
      edges.set(key, (edges.get(key) || 0) + 1);
    }
  }
  let boundary = 0;
  let nonManifold = 0;
  for (const count of edges.values()) {
    if (count === 1) boundary++;
    else if (count > 2) nonManifold++;
  }
  return { boundary, nonManifold, degenerate };
}

/**
 * Recompute area-weighted, crease-angle-preserving split normals so hard edges
 * stay crisp, cylindrical barrels stay smooth, and zero corner normals flip.
 */
function recomputeCreaseNormals(positions, indices, creaseDeg = CREASE_ANGLE_DEG) {
  const cosThresh = Math.cos((creaseDeg * Math.PI) / 180);
  const triCount = indices.length / 3;
  const fNorm = new Float32Array(triCount * 3);
  const fUnit = new Float32Array(triCount * 3);
  const posToTris = new Map();
  const cornerPid = new Uint32Array(indices.length);
  const keyToPid = new Map();
  let nextPid = 0;

  for (let t = 0; t < triCount; t++) {
    const a = indices[t * 3];
    const b = indices[t * 3 + 1];
    const c = indices[t * 3 + 2];
    const ax = positions[a * 3];
    const ay = positions[a * 3 + 1];
    const az = positions[a * 3 + 2];
    const bx = positions[b * 3] - ax;
    const by = positions[b * 3 + 1] - ay;
    const bz = positions[b * 3 + 2] - az;
    const cx = positions[c * 3] - ax;
    const cy = positions[c * 3 + 1] - ay;
    const cz = positions[c * 3 + 2] - az;
    const nx = by * cz - bz * cy;
    const ny = bz * cx - bx * cz;
    const nz = bx * cy - by * cx;
    const len = Math.hypot(nx, ny, nz);
    fNorm[t * 3] = nx;
    fNorm[t * 3 + 1] = ny;
    fNorm[t * 3 + 2] = nz;
    if (len > 1e-12) {
      fUnit[t * 3] = nx / len;
      fUnit[t * 3 + 1] = ny / len;
      fUnit[t * 3 + 2] = nz / len;
    }

    for (let k = 0; k < 3; k++) {
      const v = indices[t * 3 + k];
      const pk = posKey(positions, v);
      let pid = keyToPid.get(pk);
      if (pid === undefined) {
        pid = nextPid++;
        keyToPid.set(pk, pid);
      }
      cornerPid[t * 3 + k] = pid;
      let list = posToTris.get(pid);
      if (!list) {
        list = [];
        posToTris.set(pid, list);
      }
      list.push(t);
    }
  }

  const outPos = [];
  const outNorm = [];
  const outIdx = new Uint32Array(indices.length);
  const vertCache = new Map();

  for (let t = 0; t < triCount; t++) {
    const ux = fUnit[t * 3];
    const uy = fUnit[t * 3 + 1];
    const uz = fUnit[t * 3 + 2];
    for (let k = 0; k < 3; k++) {
      const pid = cornerPid[t * 3 + k];
      const tris = posToTris.get(pid);
      let sx = 0;
      let sy = 0;
      let sz = 0;
      for (let i = 0; i < tris.length; i++) {
        const ot = tris[i];
        const dot = ux * fUnit[ot * 3] + uy * fUnit[ot * 3 + 1] + uz * fUnit[ot * 3 + 2];
        if (dot >= cosThresh) {
          sx += fNorm[ot * 3];
          sy += fNorm[ot * 3 + 1];
          sz += fNorm[ot * 3 + 2];
        }
      }
      const sl = Math.hypot(sx, sy, sz);
      if (sl > 1e-12) {
        sx /= sl;
        sy /= sl;
        sz /= sl;
      } else {
        sx = ux;
        sy = uy;
        sz = uz;
      }
      const nk = `${pid}|${Math.round(sx * 250)},${Math.round(sy * 250)},${Math.round(sz * 250)}`;
      let vi = vertCache.get(nk);
      if (vi === undefined) {
        vi = outPos.length / 3;
        vertCache.set(nk, vi);
        const origV = indices[t * 3 + k];
        outPos.push(positions[origV * 3], positions[origV * 3 + 1], positions[origV * 3 + 2]);
        outNorm.push(sx, sy, sz);
      }
      outIdx[t * 3 + k] = vi;
    }
  }

  return {
    positions: new Float32Array(outPos),
    normals: new Float32Array(outNorm),
    indices: outIdx,
  };
}

function validatePropGlb(glbBytes, origMin, origMax, origBoundary, label) {
  const { json, bin } = parseGlb(glbBytes, label);
  if (json.extensionsUsed?.length || json.extensionsRequired?.length) {
    throw new Error(`${label}: unexpected extensions ${JSON.stringify(json.extensionsUsed)}`);
  }
  const bvCount = json.bufferViews?.length || 0;
  for (let i = 0; i < bvCount; i++) {
    const bv = json.bufferViews[i];
    const off = bv.byteOffset || 0;
    if (off < 0 || bv.byteLength < 0 || off + bv.byteLength > bin.length) {
      throw new Error(`${label}: bufferView ${i} out of BIN bounds`);
    }
  }

  const prim = json.meshes[0].primitives[0];
  const { acc: posAcc, ab: posAb } = readAccessorSlice(json, bin, prim.attributes.POSITION);
  const { acc: normAcc, ab: normAb } = readAccessorSlice(json, bin, prim.attributes.NORMAL);
  const { acc: idxAcc, ab: idxAb } = readAccessorSlice(json, bin, prim.indices);
  const positions = new Float32Array(posAb);
  const normals = new Float32Array(normAb);
  const indices =
    idxAcc.componentType === 5123
      ? new Uint32Array(new Uint16Array(idxAb))
      : new Uint32Array(idxAb);

  const vertCount = positions.length / 3;
  if (posAcc.count !== vertCount || normAcc.count !== vertCount) {
    throw new Error(`${label}: vertex count mismatch`);
  }
  if (indices.length % 3 !== 0 || indices.length === 0) {
    throw new Error(`${label}: invalid index count ${indices.length}`);
  }

  for (let i = 0; i < positions.length; i++) {
    if (!Number.isFinite(positions[i])) throw new Error(`${label}: non-finite POSITION at ${i}`);
  }
  let maxNormErr = 0;
  for (let i = 0; i < normals.length; i += 3) {
    const nx = normals[i];
    const ny = normals[i + 1];
    const nz = normals[i + 2];
    if (!Number.isFinite(nx) || !Number.isFinite(ny) || !Number.isFinite(nz)) {
      throw new Error(`${label}: non-finite NORMAL at ${i}`);
    }
    const len = Math.hypot(nx, ny, nz);
    const err = Math.abs(len - 1);
    if (err > maxNormErr) maxNormErr = err;
    if (err > 1e-3) throw new Error(`${label}: non-unit NORMAL (len=${len.toFixed(6)})`);
  }

  for (let i = 0; i < indices.length; i++) {
    if (indices[i] >= vertCount) {
      throw new Error(`${label}: out-of-bounds index ${indices[i]} >= ${vertCount}`);
    }
  }

  const { min, max } = computeVec3MinMax(positions);
  const aabbDelta = maxAabbDelta(origMin, origMax, min, max);
  if (aabbDelta > MAX_AABB_DELTA) {
    throw new Error(`${label}: AABB delta ${aabbDelta.toFixed(5)} m > ${MAX_AABB_DELTA} m`);
  }

  const topo = analyzeTopology(positions, indices);
  if (topo.degenerate > 0) throw new Error(`${label}: ${topo.degenerate} degenerate triangles`);
  if (topo.boundary > origBoundary) {
    throw new Error(`${label}: boundary edges grew ${origBoundary} -> ${topo.boundary}`);
  }

  let flipped = 0;
  for (let t = 0; t < indices.length; t += 3) {
    const a = indices[t];
    const b = indices[t + 1];
    const c = indices[t + 2];
    const ax = positions[a * 3];
    const ay = positions[a * 3 + 1];
    const az = positions[a * 3 + 2];
    const bx = positions[b * 3] - ax;
    const by = positions[b * 3 + 1] - ay;
    const bz = positions[b * 3 + 2] - az;
    const cx = positions[c * 3] - ax;
    const cy = positions[c * 3 + 1] - ay;
    const cz = positions[c * 3 + 2] - az;
    const fx = by * cz - bz * cy;
    const fy = bz * cx - bx * cz;
    const fz = bx * cy - by * cx;
    const fl = Math.hypot(fx, fy, fz);
    if (fl < 1e-12) continue;
    for (const v of [a, b, c]) {
      const d = (fx * normals[v * 3] + fy * normals[v * 3 + 1] + fz * normals[v * 3 + 2]) / fl;
      if (d < -1e-4) flipped++;
    }
  }
  if (flipped > 0) throw new Error(`${label}: ${flipped} flipped corner normals`);

  return { tris: indices.length / 3, verts: vertCount, aabbDelta, maxNormErr, topo };
}

function optimizeProp(target, apply) {
  const filePath = path.join(ROOT, 'assets', 'models', target.file);
  const origBytes = fs.readFileSync(filePath);
  const { json, bin } = parseGlb(origBytes, target.file);

  // Guard: only process static, uncompressed, UV-free, skin-free POSITION+NORMAL GLBs.
  if (json.extensionsUsed?.length || json.extensionsRequired?.length) {
    throw new Error(`${target.file}: has extensions, skipping`);
  }
  if (json.skins?.length || json.textures?.length || json.images?.length) {
    throw new Error(`${target.file}: has skins/textures/images, skipping`);
  }
  if (json.meshes?.length !== 1 || json.meshes[0].primitives?.length !== 1) {
    throw new Error(`${target.file}: expected 1 mesh / 1 primitive`);
  }
  const prim = json.meshes[0].primitives[0];
  if (prim.mode !== undefined && prim.mode !== 4) {
    throw new Error(`${target.file}: non-TRIANGLES primitive mode ${prim.mode}`);
  }
  const attrKeys = Object.keys(prim.attributes).sort();
  if (attrKeys.join(',') !== 'NORMAL,POSITION') {
    throw new Error(`${target.file}: unexpected attributes ${attrKeys.join(',')}`);
  }

  const { acc: posAcc, ab: posAb } = readAccessorSlice(json, bin, prim.attributes.POSITION);
  const { ab: normAb } = readAccessorSlice(json, bin, prim.attributes.NORMAL);
  const { acc: idxAcc, ab: idxAb } = readAccessorSlice(json, bin, prim.indices);
  if (posAcc.componentType !== 5126) throw new Error(`${target.file}: POSITION must be FLOAT`);

  const origPositions = new Float32Array(posAb);
  const origNormals = new Float32Array(normAb);
  const origIndices =
    idxAcc.componentType === 5123
      ? new Uint32Array(new Uint16Array(idxAb))
      : new Uint32Array(idxAb);
  const origTris = origIndices.length / 3;
  const origVerts = origPositions.length / 3;
  const { min: origMin, max: origMax } = computeVec3MinMax(origPositions);
  const origTopo = analyzeTopology(origPositions, origIndices);

  if (origTris <= target.maxTris) {
    return {
      file: target.file,
      status: 'already-optimized',
      oldBytes: origBytes.length,
      newBytes: origBytes.length,
      oldTris: origTris,
      newTris: origTris,
      oldVerts: origVerts,
      newVerts: origVerts,
      aabbDelta: 0,
      error: 0,
      weight: null,
    };
  }

  // Lock vertices on the 6 AABB extreme planes so flush bases, decks, flanges, and
  // exact bounding-box dimensions remain unchanged (delta = 0.0000 m).
  const vertexLock = new Uint8Array(origVerts);
  for (let i = 0; i < origVerts; i++) {
    const x = origPositions[i * 3];
    const y = origPositions[i * 3 + 1];
    const z = origPositions[i * 3 + 2];
    if (
      Math.abs(x - origMin[0]) < PLANE_LOCK_EPS ||
      Math.abs(x - origMax[0]) < PLANE_LOCK_EPS ||
      Math.abs(y - origMin[1]) < PLANE_LOCK_EPS ||
      Math.abs(y - origMax[1]) < PLANE_LOCK_EPS ||
      Math.abs(z - origMin[2]) < PLANE_LOCK_EPS ||
      Math.abs(z - origMax[2]) < PLANE_LOCK_EPS
    ) {
      vertexLock[i] = 1;
    }
  }

  const midTargetTris = Math.round((target.minTris + target.maxTris) / 2);
  const targetIndexCount = midTargetTris * 3;
  const scale = MeshoptSimplifier.getScale(origPositions, 3);
  const relMaxError =
    target.maxWorldError !== undefined ? target.maxWorldError / Math.max(scale, 1e-6) : target.maxError;

  let chosen = null;
  let fallback = null;

  for (const w of WEIGHT_LADDER) {
    const [rawIdx, relErr] = MeshoptSimplifier.simplifyWithAttributes(
      origIndices,
      origPositions,
      3,
      origNormals,
      3,
      [w, w, w],
      vertexLock,
      targetIndexCount,
      relMaxError,
      ['Permissive']
    );
    const tris = rawIdx.length / 3;
    const candidate = { rawIdx, relErr, tris, weight: w };
    if (!fallback || tris < fallback.tris) fallback = candidate;
    if (tris <= target.maxTris && tris >= target.minTris) {
      chosen = candidate;
      break;
    }
    if (tris <= target.maxTris) {
      chosen = candidate;
      break;
    }
  }

  const pick = chosen || fallback;
  const rebuilt = recomputeCreaseNormals(origPositions, pick.rawIdx, CREASE_ANGLE_DEG);
  const newVertCount = rebuilt.positions.length / 3;
  const useU16 = newVertCount <= 65535;
  const idxTyped = useU16 ? new Uint16Array(rebuilt.indices) : new Uint32Array(rebuilt.indices);

  const posBuf = Buffer.from(rebuilt.positions.buffer, rebuilt.positions.byteOffset, rebuilt.positions.byteLength);
  const normBuf = Buffer.from(rebuilt.normals.buffer, rebuilt.normals.byteOffset, rebuilt.normals.byteLength);
  const idxBuf = Buffer.from(idxTyped.buffer, idxTyped.byteOffset, idxTyped.byteLength);

  const { min: newMin, max: newMax } = computeVec3MinMax(rebuilt.positions);
  const { min: nMin, max: nMax } = computeVec3MinMax(rebuilt.normals);
  const outJson = structuredClone(json);

  const posOff = 0;
  const normOff = align4(posOff + posBuf.length);
  const idxOff = align4(normOff + normBuf.length);

  outJson.bufferViews = [
    { buffer: 0, byteOffset: posOff, byteLength: posBuf.length, target: 34962 },
    { buffer: 0, byteOffset: normOff, byteLength: normBuf.length, target: 34962 },
    { buffer: 0, byteOffset: idxOff, byteLength: idxBuf.length, target: 34963 },
  ];

  const posAccIdx = prim.attributes.POSITION;
  const normAccIdx = prim.attributes.NORMAL;
  const idxAccIdx = prim.indices;

  outJson.accessors[posAccIdx] = {
    ...outJson.accessors[posAccIdx],
    bufferView: 0,
    byteOffset: 0,
    componentType: 5126,
    count: newVertCount,
    type: 'VEC3',
    min: newMin,
    max: newMax,
  };
  outJson.accessors[normAccIdx] = {
    ...outJson.accessors[normAccIdx],
    bufferView: 1,
    byteOffset: 0,
    componentType: 5126,
    count: newVertCount,
    type: 'VEC3',
    min: nMin,
    max: nMax,
  };

  let idxMin = Infinity;
  let idxMax = -Infinity;
  for (let i = 0; i < idxTyped.length; i++) {
    if (idxTyped[i] < idxMin) idxMin = idxTyped[i];
    if (idxTyped[i] > idxMax) idxMax = idxTyped[i];
  }
  outJson.accessors[idxAccIdx] = {
    ...outJson.accessors[idxAccIdx],
    bufferView: 2,
    byteOffset: 0,
    componentType: useU16 ? 5123 : 5125,
    count: idxTyped.length,
    type: 'SCALAR',
    ...(outJson.accessors[idxAccIdx].min !== undefined ? { min: [idxMin] } : {}),
    ...(outJson.accessors[idxAccIdx].max !== undefined ? { max: [idxMax] } : {}),
  };

  const outBytes = buildGlb(outJson, [posBuf, normBuf, idxBuf]);
  const check = validatePropGlb(outBytes, origMin, origMax, origTopo.boundary, target.file);

  if (apply) {
    fs.writeFileSync(filePath, outBytes);
  }

  return {
    file: target.file,
    status: apply ? 'optimized' : 'dry-run',
    oldBytes: origBytes.length,
    newBytes: outBytes.length,
    oldTris: origTris,
    newTris: check.tris,
    oldVerts: origVerts,
    newVerts: check.verts,
    aabbDelta: check.aabbDelta,
    error: pick.relErr * scale,
    weight: pick.weight,
    nonManifold: `${origTopo.nonManifold}->${check.topo.nonManifold}`,
  };
}

function resizeJpegWithPil(jpegBytes, name) {
  // Quality 90 4:4:4 for diffuse to avoid chroma bleed on anodized orange trim & cyan visor.
  const quality = 90;
  const subsampling = 0;
  const py = [
    'import sys, io',
    'from PIL import Image',
    'data = sys.stdin.buffer.read()',
    'im = Image.open(io.BytesIO(data))',
    `w, h = im.size`,
    `if w <= ${OPERATOR_TARGET_SIZE} and h <= ${OPERATOR_TARGET_SIZE}:`,
    '    sys.stdout.buffer.write(b"SKIP:" + f"{w}x{h}".encode() + b"\\n")',
    '    sys.exit(0)',
    `if im.mode != "RGB": im = im.convert("RGB")`,
    `im = im.resize((${OPERATOR_TARGET_SIZE}, ${OPERATOR_TARGET_SIZE}), Image.Resampling.LANCZOS)`,
    'out = io.BytesIO()',
    `im.save(out, format="JPEG", quality=${quality}, optimize=True, subsampling=${subsampling})`,
    'sys.stdout.buffer.write(out.getvalue())',
  ].join('\n');

  const res = spawnSync('python', ['-c', py], {
    input: jpegBytes,
    maxBuffer: 32 * 1024 * 1024,
  });
  if (res.error) throw new Error(`PIL spawn failed: ${res.error.message}`);
  if (res.status !== 0) {
    throw new Error(`PIL resize failed for ${name}: ${res.stderr.toString('utf8')}`);
  }
  if (res.stdout.subarray(0, 5).toString('utf8') === 'SKIP:') {
    return { skipped: true, dims: res.stdout.subarray(5).toString('utf8').trim(), bytes: jpegBytes, mimeType: 'image/jpeg' };
  }
  return { skipped: false, bytes: Buffer.from(res.stdout), quality, subsampling, mimeType: 'image/jpeg' };
}

function optimizeOperatorTextureWithPil(imgBytes, name, currentMimeType) {
  // Strategy for operator.glb (zero 4:2:0 chroma bleed on PBR channels, full 1024x1024 sharpness):
  // - `diffuse`: keep crisp 1024x1024 JPEG 4:4:4 untouched (only resize if > 1024).
  // - `orm`: bounded-lossy RGB quantization (qstep=8 -> guaranteed max err <= 4/255 = 1.57%)
  //   stored in a LOSSLESS WebP container (EXT_texture_webp, zero 4:2:0 chroma bleed on seams/AO/metal).
  // - `normal`: bounded-lossy tangent X/Y quantization (qstep=8) + analytically recomputed unit Z,
  //   stored in a LOSSLESS WebP container (EXT_texture_webp, mean angular error ~1.0°, crisp seams/rivets/hex visor).
  if (name === 'diffuse') {
    const res = resizeJpegWithPil(imgBytes, name);
    return { ...res, meta: res.skipped ? 'kept (<=1024 JPEG)' : `q=${res.quality} 4:4:4` };
  }

  const qstep = name === 'normal' ? OPERATOR_NORMAL_QSTEP : OPERATOR_ORM_QSTEP;
  const isNormal = name === 'normal' ? '1' : '0';
  const py = [
    'import sys, io, json',
    'import numpy as np',
    'from PIL import Image',
    'data = sys.stdin.buffer.read()',
    'im = Image.open(io.BytesIO(data))',
    'w, h = im.size',
    'fmt = (im.format or "").upper()',
    `if fmt == "WEBP" and w <= ${OPERATOR_TARGET_SIZE} and h <= ${OPERATOR_TARGET_SIZE}:`,
    '    sys.stdout.buffer.write(b"SKIP:" + f"{w}x{h}".encode() + b"\\n")',
    '    sys.exit(0)',
    'if im.mode != "RGB": im = im.convert("RGB")',
    `if w > ${OPERATOR_TARGET_SIZE} or h > ${OPERATOR_TARGET_SIZE}:`,
    `    im = im.resize((${OPERATOR_TARGET_SIZE}, ${OPERATOR_TARGET_SIZE}), Image.Resampling.LANCZOS)`,
    'arr = np.array(im)',
    'a32 = arr.astype(np.int32)',
    `step = ${qstep}`,
    'def quant_u8(x):',
    '    return np.clip(((x + step // 2) // step) * step, 0, 255).astype(np.uint8)',
    `if ${isNormal}:`,
    '    qx = quant_u8(a32[..., 0])',
    '    qy = quant_u8(a32[..., 1])',
    '    fx = (qx.astype(np.float32) / 255.0) * 2.0 - 1.0',
    '    fy = (qy.astype(np.float32) / 255.0) * 2.0 - 1.0',
    '    fz = np.sqrt(np.clip(1.0 - fx * fx - fy * fy, 0.04, 1.0))',
    '    qz = np.clip(np.round((fz * 0.5 + 0.5) * 255.0), 0, 255).astype(np.uint8)',
    '    q = np.stack([qx, qy, qz], axis=-1)',
    '    nv_ref = (arr.astype(np.float32) / 255.0) * 2.0 - 1.0',
    '    nv_ref /= np.maximum(np.linalg.norm(nv_ref, axis=-1, keepdims=True), 1e-6)',
    '    nv_q = (q.astype(np.float32) / 255.0) * 2.0 - 1.0',
    '    nv_q /= np.maximum(np.linalg.norm(nv_q, axis=-1, keepdims=True), 1e-6)',
    '    ang = np.degrees(np.arccos(np.clip(np.sum(nv_ref * nv_q, axis=-1), -1.0, 1.0)))',
    '    meta = {"qstep": step, "angMeanDeg": round(float(ang.mean()), 2), "angP99Deg": round(float(np.percentile(ang, 99)), 2), "angMaxDeg": round(float(ang.max()), 2)}',
    'else:',
    '    q = quant_u8(a32)',
    '    diff = np.abs(q.astype(np.int16) - arr.astype(np.int16))',
    '    meta = {"qstep": step, "mae": round(float(diff.mean()), 2), "maxErr": int(diff.max())}',
    'out = io.BytesIO()',
    'Image.fromarray(q).save(out, format="WEBP", lossless=True, quality=50, method=4)',
    'sys.stdout.buffer.write(b"META:" + json.dumps(meta).encode("utf-8") + b"\\n")',
    'sys.stdout.buffer.write(out.getvalue())',
  ].join('\n');

  const res = spawnSync('python', ['-c', py], {
    input: imgBytes,
    maxBuffer: 32 * 1024 * 1024,
  });
  if (res.error) throw new Error(`PIL spawn failed: ${res.error.message}`);
  if (res.status !== 0) {
    throw new Error(`PIL WebP-lossless optimize failed for ${name}: ${res.stderr.toString('utf8')}`);
  }
  const stdout = Buffer.from(res.stdout);
  if (stdout.subarray(0, 5).toString('utf8') === 'SKIP:') {
    return {
      skipped: true,
      dims: stdout.subarray(5).toString('utf8').trim(),
      bytes: imgBytes,
      mimeType: currentMimeType || 'image/webp',
      meta: 'already WebP-ll',
    };
  }
  if (stdout.subarray(0, 5).toString('utf8') !== 'META:') {
    throw new Error(`PIL WebP-lossless returned unexpected header for ${name}`);
  }
  const nlIdx = stdout.indexOf(0x0a);
  const metaObj = JSON.parse(stdout.subarray(5, nlIdx).toString('utf8'));
  const webpBytes = stdout.subarray(nlIdx + 1);
  const meta =
    name === 'normal'
      ? `qstep=${metaObj.qstep} + WebP-ll ang=${metaObj.angMeanDeg}°/p99:${metaObj.angP99Deg}°`
      : `qstep=${metaObj.qstep} + WebP-ll mae=${metaObj.mae} max=${metaObj.maxErr}/255`;
  return {
    skipped: false,
    bytes: webpBytes,
    lossless: false,
    containerLossless: true,
    mimeType: 'image/webp',
    meta,
    stats: metaObj,
  };
}

function canonicalTriKey(a, b, c) {
  if (a <= b && a <= c) return `${a},${b},${c}`;
  if (b <= a && b <= c) return `${b},${c},${a}`;
  return `${c},${a},${b}`;
}

function verifyMeshoptRoundTrip(raw, decoded, count, stride, mode, compType, label) {
  if (mode === 'ATTRIBUTES') {
    for (let i = 0; i < raw.length; i++) {
      if (raw[i] !== decoded[i]) {
        throw new Error(`operator.glb: meshopt round-trip mismatch on ${label} at byte ${i}`);
      }
    }
    return;
  }
  // TRIANGLES mode may canonically rotate each triangle (preserving winding & topology).
  const readIdx = (buf) => {
    const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
    return compType === 5123 ? new Uint16Array(ab) : new Uint32Array(ab);
  };
  const orig = readIdx(raw);
  const dec = readIdx(decoded);
  if (orig.length !== dec.length || orig.length % 3 !== 0) {
    throw new Error(`operator.glb: meshopt index count mismatch on ${label}`);
  }
  const bag = new Map();
  for (let i = 0; i < orig.length; i += 3) {
    const k = canonicalTriKey(orig[i], orig[i + 1], orig[i + 2]);
    bag.set(k, (bag.get(k) || 0) + 1);
  }
  for (let i = 0; i < dec.length; i += 3) {
    const k = canonicalTriKey(dec[i], dec[i + 1], dec[i + 2]);
    const prev = bag.get(k) || 0;
    if (prev <= 0) {
      throw new Error(`operator.glb: meshopt triangle/winding mismatch on ${label} (${k})`);
    }
    if (prev === 1) bag.delete(k);
    else bag.set(k, prev - 1);
  }
  if (bag.size !== 0) {
    throw new Error(`operator.glb: meshopt dropped triangles on ${label}`);
  }
}

function addExtensionFlag(json, key, required) {
  json.extensionsUsed = json.extensionsUsed || [];
  if (!json.extensionsUsed.includes(key)) json.extensionsUsed.push(key);
  if (required) {
    json.extensionsRequired = json.extensionsRequired || [];
    if (!json.extensionsRequired.includes(key)) json.extensionsRequired.push(key);
  }
}

function optimizeOperator(apply) {
  const filePath = path.join(ROOT, 'assets', 'characters', 'operator.glb');
  const origBytes = fs.readFileSync(filePath);
  const { json, bin } = parseGlb(origBytes, 'operator.glb');

  const images = json.images || [];
  if (images.length === 0) throw new Error('operator.glb: no embedded images found');

  const imgBvIndices = new Set(images.map((im) => im.bufferView));
  // Collect mesh primitive attribute/index bufferViews eligible for lossless EXT_meshopt_compression.
  const bvUsageCount = new Map();
  for (const acc of json.accessors || []) {
    if (acc.bufferView !== undefined) {
      bvUsageCount.set(acc.bufferView, (bvUsageCount.get(acc.bufferView) || 0) + 1);
    }
  }
  const meshoptTargets = new Map();
  for (const mesh of json.meshes || []) {
    for (const prim of mesh.primitives || []) {
      const entries = [...Object.entries(prim.attributes || {})];
      if (prim.indices !== undefined) entries.push(['INDICES', prim.indices]);
      for (const [attrName, accIdx] of entries) {
        const acc = json.accessors[accIdx];
        const bvIdx = acc.bufferView;
        if (bvIdx === undefined || imgBvIndices.has(bvIdx)) continue;
        const bv = json.bufferViews[bvIdx];
        if (bv.extensions?.EXT_meshopt_compression || bv.extensions?.KHR_meshopt_compression) continue;
        if ((bv.byteStride || 0) !== 0 || (acc.byteOffset || 0) !== 0) continue;
        if (bvUsageCount.get(bvIdx) !== 1) continue;
        const compSize =
          acc.componentType === 5126 ? 4 :
          acc.componentType === 5125 ? 4 :
          acc.componentType === 5123 ? 2 :
          acc.componentType === 5121 ? 1 : 0;
        const numComps =
          acc.type === 'SCALAR' ? 1 :
          acc.type === 'VEC2' ? 2 :
          acc.type === 'VEC3' ? 3 :
          acc.type === 'VEC4' ? 4 : 0;
        if (!compSize || !numComps) continue;
        const stride = compSize * numComps;
        if (stride % 4 !== 0 && attrName !== 'INDICES') continue;
        const mode = attrName === 'INDICES' ? 'TRIANGLES' : 'ATTRIBUTES';
        meshoptTargets.set(bvIdx, {
          attrName,
          count: acc.count,
          stride,
          mode,
          compType: acc.componentType,
        });
      }
    }
  }

  const outJson = structuredClone(json);
  const newBvData = [];
  const imgReports = [];
  const meshoptReports = [];
  let cursor = 0;
  let allSkipped = true;
  let usedWebp = Boolean(outJson.extensionsUsed?.includes('EXT_texture_webp'));
  let usedMeshopt = Boolean(outJson.extensionsUsed?.includes('EXT_meshopt_compression'));

  for (let i = 0; i < json.bufferViews.length; i++) {
    const bv = json.bufferViews[i];
    const start = bv.byteOffset || 0;
    const rawSlice = bin.subarray(start, start + bv.byteLength);

    if (imgBvIndices.has(i)) {
      const imgIdx = images.findIndex((im) => im.bufferView === i);
      const img = images[imgIdx];
      const name = img.name || `img_${i}`;
      const optimized = optimizeOperatorTextureWithPil(rawSlice, name, img.mimeType);
      if (!optimized.skipped) allSkipped = false;
      if (optimized.mimeType && outJson.images[imgIdx]) {
        outJson.images[imgIdx].mimeType = optimized.mimeType;
      }
      if (optimized.mimeType === 'image/webp') {
        usedWebp = true;
        // Update matching texture entries to bind EXT_texture_webp explicitly (native in Three.js 0.186 GLTFLoader).
        for (let t = 0; t < (outJson.textures || []).length; t++) {
          const tex = outJson.textures[t];
          const srcIdx = tex.source ?? tex.extensions?.EXT_texture_webp?.source;
          if (srcIdx === imgIdx) {
            outJson.textures[t] = {
              ...(tex.sampler !== undefined ? { sampler: tex.sampler } : {}),
              ...(tex.name !== undefined ? { name: tex.name } : {}),
              extensions: { EXT_texture_webp: { source: imgIdx } },
            };
          }
        }
      }
      imgReports.push({
        name,
        oldBytes: rawSlice.length,
        newBytes: optimized.bytes.length,
        skipped: optimized.skipped,
        meta: optimized.meta,
      });
      outJson.bufferViews[i] = { ...bv, byteOffset: cursor, byteLength: optimized.bytes.length };
      newBvData.push(optimized.bytes);
      cursor += align4(optimized.bytes.length);
    } else if (meshoptTargets.has(i)) {
      const spec = meshoptTargets.get(i);
      const rawU8 = new Uint8Array(rawSlice.buffer.slice(rawSlice.byteOffset, rawSlice.byteOffset + rawSlice.byteLength));
      const encU8 = MeshoptEncoder.encodeGltfBuffer(rawU8, spec.count, spec.stride, spec.mode);
      const decU8 = new Uint8Array(spec.count * spec.stride);
      MeshoptDecoder.decodeGltfBuffer(decU8, spec.count, spec.stride, encU8, spec.mode);
      verifyMeshoptRoundTrip(rawU8, decU8, spec.count, spec.stride, spec.mode, spec.compType, spec.attrName);

      const encBuf = Buffer.from(encU8.buffer, encU8.byteOffset, encU8.byteLength);
      allSkipped = false;
      usedMeshopt = true;
      meshoptReports.push({
        name: spec.attrName,
        oldBytes: rawSlice.length,
        newBytes: encBuf.length,
      });
      // `byteLength` on the bufferView holds uncompressed size for glTF spec validity (<= bin length);
      // `EXT_meshopt_compression` points to the exact compressed slice at `cursor`.
      outJson.bufferViews[i] = {
        buffer: 0,
        byteOffset: 0,
        byteLength: rawSlice.length,
        ...(bv.target !== undefined ? { target: bv.target } : {}),
        extensions: {
          EXT_meshopt_compression: {
            buffer: 0,
            byteOffset: cursor,
            byteLength: encBuf.length,
            count: spec.count,
            byteStride: spec.stride,
            mode: spec.mode,
          },
        },
      };
      newBvData.push(encBuf);
      cursor += align4(encBuf.length);
    } else {
      const nextBv = { ...bv, byteOffset: cursor, byteLength: rawSlice.length };
      if (bv.extensions?.EXT_meshopt_compression) {
        nextBv.byteOffset = 0;
        nextBv.byteLength = bv.byteLength;
        nextBv.extensions = {
          ...bv.extensions,
          EXT_meshopt_compression: {
            ...bv.extensions.EXT_meshopt_compression,
            byteOffset: cursor,
            byteLength: rawSlice.length,
          },
        };
      }
      outJson.bufferViews[i] = nextBv;
      newBvData.push(Buffer.from(rawSlice));
      cursor += align4(rawSlice.length);
    }
  }

  if (allSkipped) {
    return {
      file: 'operator.glb',
      status: 'already-optimized',
      oldBytes: origBytes.length,
      newBytes: origBytes.length,
      sha256: sha256(origBytes),
      images: imgReports,
      meshopt: meshoptReports,
    };
  }

  if (usedWebp) addExtensionFlag(outJson, 'EXT_texture_webp', true);
  if (usedMeshopt) addExtensionFlag(outJson, 'EXT_meshopt_compression', true);

  const outBytes = buildGlb(outJson, newBvData);
  // Sanity-check output GLB structure & bounds (including compressed extension slices).
  const check = parseGlb(outBytes, 'operator.glb (out)');
  for (let i = 0; i < check.json.bufferViews.length; i++) {
    const bv = check.json.bufferViews[i];
    const mo = bv.extensions?.EXT_meshopt_compression;
    if (mo) {
      if (mo.byteOffset < 0 || mo.byteOffset + mo.byteLength > check.bin.length) {
        throw new Error(`operator.glb: EXT_meshopt_compression slice ${i} out of BIN bounds`);
      }
    } else {
      const off = bv.byteOffset || 0;
      if (off < 0 || off + bv.byteLength > check.bin.length) {
        throw new Error(`operator.glb: bufferView ${i} out of BIN bounds after optimize`);
      }
    }
  }
  const mat = check.json.materials?.[0];
  if (mat?.occlusionTexture?.index !== 1 || mat?.normalTexture?.index !== 2) {
    throw new Error('operator.glb: material occlusionTexture/normalTexture bindings changed unexpectedly');
  }

  if (apply) {
    fs.writeFileSync(filePath, outBytes);
  }

  return {
    file: 'operator.glb',
    status: apply ? 'optimized' : 'dry-run',
    oldBytes: origBytes.length,
    newBytes: outBytes.length,
    sha256: sha256(outBytes),
    images: imgReports,
    meshopt: meshoptReports,
  };
}

function fmtKb(bytes) {
  return (bytes / 1024).toFixed(1).padStart(6);
}

function fmtPct(oldVal, newVal) {
  if (!oldVal) return '  0.0%';
  return `${((1 - newVal / oldVal) * 100).toFixed(1).padStart(5)}%`;
}

async function main() {
  const args = process.argv.slice(2);
  const apply = args.includes('--apply');
  const onlyArg = args.find((a) => a.startsWith('--only='));
  const onlySet = onlyArg
    ? new Set(
        onlyArg
          .slice('--only='.length)
          .split(',')
          .map((s) => s.trim().replace(/\.glb$/, ''))
          .filter(Boolean)
      )
    : null;

  await Promise.all([MeshoptSimplifier.ready, MeshoptEncoder.ready, MeshoptDecoder.ready]);
  if (!MeshoptSimplifier.supported) {
    throw new Error('MeshoptSimplifier is not supported in this runtime');
  }

  console.log(`Mode: ${apply ? 'APPLY' : 'DRY-RUN'}`);

  const propResults = [];
  for (const target of PROP_TARGETS) {
    const base = target.file.replace(/\.glb$/, '');
    if (onlySet && !onlySet.has(base)) continue;
    propResults.push(optimizeProp(target, apply));
  }

  if (propResults.length > 0) {
    console.log('\nStatic prop GLBs (uncompressed, crease-aware normals, AABB-locked):');
    console.log(
      'File'.padEnd(24),
      'KB (old -> new)'.padEnd(19),
      'Tris (old -> new)'.padEnd(19),
      'Saved'.padStart(6),
      'MaxAABB'.padStart(9),
      'Err(m)'.padStart(8),
      'W'.padStart(5),
      'Status'
    );
    let totOldB = 0;
    let totNewB = 0;
    let totOldT = 0;
    let totNewT = 0;
    for (const r of propResults) {
      totOldB += r.oldBytes;
      totNewB += r.newBytes;
      totOldT += r.oldTris;
      totNewT += r.newTris;
      console.log(
        r.file.padEnd(24),
        `${fmtKb(r.oldBytes)} ->${fmtKb(r.newBytes)}`.padEnd(19),
        `${String(r.oldTris).padStart(5)} -> ${String(r.newTris).padStart(5)}`.padEnd(19),
        fmtPct(r.oldTris, r.newTris).padStart(6),
        `${r.aabbDelta.toFixed(4)}m`.padStart(9),
        `${r.error.toFixed(4)}`.padStart(8),
        (r.weight === null ? '-' : r.weight.toFixed(2)).padStart(5),
        r.status
      );
    }
    console.log(
      'TOTAL'.padEnd(24),
      `${fmtKb(totOldB)} ->${fmtKb(totNewB)}`.padEnd(19),
      `${String(totOldT).padStart(5)} -> ${String(totNewT).padStart(5)}`.padEnd(19),
      fmtPct(totOldT, totNewT).padStart(6),
      `(${fmtPct(totOldB, totNewB)} bytes)`
    );
  }

  if (!onlySet || onlySet.has('operator')) {
    const op = optimizeOperator(apply);
    console.log('\nCharacter GLB (operator.glb — diffuse JPEG 4:4:4 + qstep=8 + WebP-ll normal/orm + lossless EXT_meshopt_compression):');
    console.log(
      `  ${op.file}: ${fmtKb(op.oldBytes)} KB -> ${fmtKb(op.newBytes)} KB (${fmtPct(op.oldBytes, op.newBytes)} saved) [${op.status}]`
    );
    console.log(`  VRAM (3 RGBA8 textures, 1024x1024): 12.0 MB`);
    console.log(`  sha256: ${op.sha256}`);
    for (const im of op.images) {
      console.log(
        `    - ${im.name.padEnd(10)} ${fmtKb(im.oldBytes)} KB -> ${fmtKb(im.newBytes)} KB (${fmtPct(im.oldBytes, im.newBytes)}) ${im.meta}`
      );
    }
    if (op.meshopt && op.meshopt.length > 0) {
      let moOld = 0;
      let moNew = 0;
      for (const mo of op.meshopt) {
        moOld += mo.oldBytes;
        moNew += mo.newBytes;
        console.log(
          `    - ${mo.name.padEnd(10)} ${fmtKb(mo.oldBytes)} KB -> ${fmtKb(mo.newBytes)} KB (${fmtPct(mo.oldBytes, mo.newBytes)}) EXT_meshopt_compression (lossless)`
        );
      }
      console.log(
        `    - ${'GEOM_SUM'.padEnd(10)} ${fmtKb(moOld)} KB -> ${fmtKb(moNew)} KB (${fmtPct(moOld, moNew)})`
      );
    }
  }
}

main().catch((err) => {
  console.error('optimize-glbs failed:', err);
  process.exit(1);
});
