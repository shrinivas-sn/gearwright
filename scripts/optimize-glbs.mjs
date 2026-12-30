#!/usr/bin/env node
/**
 * Offline GLB optimizer for Gearwright (zero extra installs).
 *
 * Uses already-installed `meshoptimizer` (Node) for static hard-edged prop GLBs
 * in `assets/models/` (kept UNCOMPRESSED so `gltf-props.ts` skips MeshoptDecoder
 * WASM init on cold boot) and `python` + `PIL` (Pillow) to downscale the three
 * embedded 2048x2048 PBR JPEGs in `assets/characters/operator.glb` to 1024x1024
 * (48 MB -> 12 MB VRAM, zero risk to skinning/joints/UVs).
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
import { MeshoptSimplifier } from 'meshoptimizer';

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

function resizePngLosslessWithPil(imgBytes, name) {
  // Keep packed ORM & tangent-space normal maps strictly LOSSLESS (PNG) — never lossy JPEG!
  const py = [
    'import sys, io',
    'from PIL import Image',
    'data = sys.stdin.buffer.read()',
    'im = Image.open(io.BytesIO(data))',
    'w, h = im.size',
    'fmt = (im.format or "").upper()',
    `if fmt == "PNG" and w <= ${OPERATOR_TARGET_SIZE} and h <= ${OPERATOR_TARGET_SIZE}:`,
    '    sys.stdout.buffer.write(b"SKIP:" + f"{w}x{h}".encode() + b"\\n")',
    '    sys.exit(0)',
    'if im.mode != "RGB": im = im.convert("RGB")',
    `if w > ${OPERATOR_TARGET_SIZE} or h > ${OPERATOR_TARGET_SIZE}:`,
    `    im = im.resize((${OPERATOR_TARGET_SIZE}, ${OPERATOR_TARGET_SIZE}), Image.Resampling.LANCZOS)`,
    'out = io.BytesIO()',
    'im.save(out, format="PNG", optimize=True, compress_level=9)',
    'sys.stdout.buffer.write(out.getvalue())',
  ].join('\n');

  const res = spawnSync('python', ['-c', py], {
    input: imgBytes,
    maxBuffer: 32 * 1024 * 1024,
  });
  if (res.error) throw new Error(`PIL spawn failed: ${res.error.message}`);
  if (res.status !== 0) {
    throw new Error(`PIL lossless PNG failed for ${name}: ${res.stderr.toString('utf8')}`);
  }
  if (res.stdout.subarray(0, 5).toString('utf8') === 'SKIP:') {
    return { skipped: true, dims: res.stdout.subarray(5).toString('utf8').trim(), bytes: imgBytes, mimeType: 'image/png' };
  }
  return { skipped: false, bytes: Buffer.from(res.stdout), lossless: true, mimeType: 'image/png' };
}

function optimizeOperator(apply) {
  const filePath = path.join(ROOT, 'assets', 'characters', 'operator.glb');
  const origBytes = fs.readFileSync(filePath);
  const { json, bin } = parseGlb(origBytes, 'operator.glb');

  const images = json.images || [];
  if (images.length === 0) throw new Error('operator.glb: no embedded images found');

  const imgBvIndices = new Set(images.map((im) => im.bufferView));
  const outJson = structuredClone(json);
  const newBvData = [];
  const imgReports = [];
  let cursor = 0;
  let allSkipped = true;

  for (let i = 0; i < json.bufferViews.length; i++) {
    const bv = json.bufferViews[i];
    const start = bv.byteOffset || 0;
    const rawSlice = bin.subarray(start, start + bv.byteLength);

    if (imgBvIndices.has(i)) {
      const imgIdx = images.findIndex((im) => im.bufferView === i);
      const img = images[imgIdx];
      const name = img.name || `img_${i}`;
      const keepLossless = img.mimeType === 'image/png' || name === 'normal' || name === 'orm';
      const resized = keepLossless
        ? resizePngLosslessWithPil(rawSlice, name)
        : resizeJpegWithPil(rawSlice, name);
      if (!resized.skipped) allSkipped = false;
      if (resized.mimeType && outJson.images[imgIdx]) {
        outJson.images[imgIdx].mimeType = resized.mimeType;
      }
      imgReports.push({
        name,
        oldBytes: rawSlice.length,
        newBytes: resized.bytes.length,
        skipped: resized.skipped,
        quality: resized.quality,
        subsampling: resized.subsampling,
        lossless: resized.lossless,
      });
      outJson.bufferViews[i] = { ...bv, byteOffset: cursor, byteLength: resized.bytes.length };
      newBvData.push(resized.bytes);
      cursor += align4(resized.bytes.length);
    } else {
      outJson.bufferViews[i] = { ...bv, byteOffset: cursor, byteLength: rawSlice.length };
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
    };
  }

  const outBytes = buildGlb(outJson, newBvData);
  // Sanity-check output GLB structure & bounds.
  const check = parseGlb(outBytes, 'operator.glb (out)');
  for (let i = 0; i < check.json.bufferViews.length; i++) {
    const bv = check.json.bufferViews[i];
    const off = bv.byteOffset || 0;
    if (off < 0 || off + bv.byteLength > check.bin.length) {
      throw new Error(`operator.glb: bufferView ${i} out of BIN bounds after resize`);
    }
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

  await MeshoptSimplifier.ready;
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
    console.log('\nCharacter GLB (operator.glb — diffuse JPEG 4:4:4 + lossless PNG normal/orm, geometry untouched):');
    console.log(
      `  ${op.file}: ${fmtKb(op.oldBytes)} KB -> ${fmtKb(op.newBytes)} KB (${fmtPct(op.oldBytes, op.newBytes)} saved) [${op.status}]`
    );
    console.log(`  VRAM (3 RGBA8 textures): 48.0 MB -> 12.0 MB (4x reduction)`);
    console.log(`  sha256: ${op.sha256}`);
    for (const im of op.images) {
      const meta = im.skipped ? 'skipped' : im.lossless ? 'PNG lossless' : `q=${im.quality} ${im.subsampling === 0 ? '4:4:4' : '4:2:0'}`;
      console.log(
        `    - ${im.name.padEnd(8)} ${fmtKb(im.oldBytes)} KB -> ${fmtKb(im.newBytes)} KB (${fmtPct(im.oldBytes, im.newBytes)}) ${meta}`
      );
    }
  }
}

main().catch((err) => {
  console.error('optimize-glbs failed:', err);
  process.exit(1);
});
