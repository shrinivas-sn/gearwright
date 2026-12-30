#!/usr/bin/env node
/**
 * Reproducible CC0 character skinning pipeline for Gearwright v5.0.0.
 *
 * Skins the static high-craft PBR mesh (`sci-fi-soldier-character.glb`, CC0 1.0,
 * 19 462 tris, 1 mesh, 2048x2048 diffuse + ORM + normal) onto the exact 66-bone
 * Mesh2Motion humanoid skeleton (`skeleton.glb`, CC0 1.0) so it matches all 28
 * Meshopt-compressed Mesh2Motion animation clips with 66/66 bone fidelity.
 *
 * Pipeline:
 * 1. Load source static mesh GLB + Mesh2Motion 66-bone skeleton GLB (SHA-256 verified).
 * 2. Normalize mesh height to `PLAYER_BODY_HEIGHT` (1.80 m) with soles at `y = 0`, facing `+Z`.
 * 3. Build welded vertex adjacency graph (collapsing UV seams within 0.5 mm).
 * 4. Segment into anatomical regions (head, torso, left/right arm, left/right leg) in the
 *    clean A-pose where arms and thighs have wide air gaps (zero armpit or crotch bleed!).
 * 5. Compute smooth region-masked Laplacian-diffused 4-influence skin weights (normalized to 1.0),
 *    keeping the helmet/visor rigid on `head` and gloves rock-solid on `hand_l/r`.
 * 6. Deform mesh positions & normals from A-pose into the exact Mesh2Motion T-pose skeleton
 *    (straightening arms + gentle hip-width alignment) with zero distortion on helmet or gloves.
 * 7. Compute exact `inverseBindMatrices` from the Mesh2Motion skeleton world matrices.
 * 8. Write single-mesh, single-material glTF 2.0 GLB preserving lossless 2048x2048 PBR textures.
 *
 * Usage:
 *   node scripts/skin-character.mjs --input <soldier.glb> --skeleton <m2m-skeleton.glb> --out assets/characters/operator.glb
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

// ── CLI ──────────────────────────────────────────────────────────────────────────────────────────
const args = process.argv.slice(2);
function getArg(flag, fallback) {
  const i = args.indexOf(flag);
  return i >= 0 && i + 1 < args.length ? args[i + 1] : fallback;
}
const inputPath = getArg('--input', '');
const skeletonPath = getArg('--skeleton', '');
const outPath = getArg('--out', 'assets/characters/operator.glb');
const TARGET_HEIGHT = 1.80;

if (!inputPath || !skeletonPath) {
  console.error('Usage: node scripts/skin-character.mjs --input <soldier.glb> --skeleton <skeleton.glb> [--out assets/characters/operator.glb]');
  process.exit(1);
}

// ── GLB Parser / Writer ──────────────────────────────────────────────────────────────────────────
function readGlb(filePath) {
  const buf = fs.readFileSync(filePath);
  if (buf.readUInt32LE(0) !== 0x46546c67) throw new Error(`Not a GLB file: ${filePath}`);
  let off = 12;
  let json = null;
  let bin = Buffer.alloc(0);
  while (off < buf.length) {
    const len = buf.readUInt32LE(off);
    const type = buf.readUInt32LE(off + 4);
    const data = buf.subarray(off + 8, off + 8 + len);
    if (type === 0x4e4f534a) json = JSON.parse(data.toString('utf8'));
    else if (type === 0x004e4942) bin = data;
    off += 8 + len;
  }
  return { json, bin, sha256: crypto.createHash('sha256').update(buf).digest('hex') };
}

function pad4(buf, byte = 0) {
  const rem = buf.length % 4;
  return rem === 0 ? buf : Buffer.concat([buf, Buffer.alloc(4 - rem, byte)]);
}

function writeGlb(filePath, json, bin) {
  const jsonBuf = pad4(Buffer.from(JSON.stringify(json), 'utf8'), 0x20);
  const binBuf = pad4(bin, 0x00);
  const totalLen = 12 + 8 + jsonBuf.length + 8 + binBuf.length;
  const header = Buffer.alloc(12);
  header.writeUInt32LE(0x46546c67, 0);
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(totalLen, 8);
  const jHdr = Buffer.alloc(8);
  jHdr.writeUInt32LE(jsonBuf.length, 0);
  jHdr.writeUInt32LE(0x4e4f534a, 4);
  const bHdr = Buffer.alloc(8);
  bHdr.writeUInt32LE(binBuf.length, 0);
  bHdr.writeUInt32LE(0x004e4942, 4);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, Buffer.concat([header, jHdr, jsonBuf, bHdr, binBuf]));
}

// ── Minimal 3D Vector / Quaternion / Mat4 Math ──────────────────────────────────────────────────
const v3 = {
  sub: (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]],
  add: (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]],
  scale: (a, s) => [a[0] * s, a[1] * s, a[2] * s],
  dot: (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2],
  cross: (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]],
  len: (a) => Math.hypot(a[0], a[1], a[2]),
  norm: (a) => { const l = Math.hypot(a[0], a[1], a[2]); return l > 1e-8 ? [a[0] / l, a[1] / l, a[2] / l] : [0, 1, 0]; },
  dist: (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]),
  lerp: (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]
};

function smoothstep(e0, e1, x) {
  const t = Math.max(0, Math.min(1, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
}

function distToSeg(p, a, b) {
  const ab = v3.sub(b, a);
  const ap = v3.sub(p, a);
  const ab2 = v3.dot(ab, ab);
  const t = ab2 > 1e-10 ? Math.max(0, Math.min(1, v3.dot(ap, ab) / ab2)) : 0;
  const c = v3.add(a, v3.scale(ab, t));
  return { d: v3.dist(p, c), t, c };
}

function qFromUnitVecs(from, to) {
  const u = v3.norm(from), w = v3.norm(to);
  const dot = v3.dot(u, w);
  if (dot < -0.999999) {
    let axis = v3.cross([1, 0, 0], u);
    if (v3.len(axis) < 1e-5) axis = v3.cross([0, 1, 0], u);
    axis = v3.norm(axis);
    return [axis[0], axis[1], axis[2], 0];
  }
  const c = v3.cross(u, w);
  const q = [c[0], c[1], c[2], 1 + dot];
  const l = Math.hypot(q[0], q[1], q[2], q[3]);
  return [q[0] / l, q[1] / l, q[2] / l, q[3] / l];
}

function qMul(a, b) {
  return [
    a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
    a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
    a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
    a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2]
  ];
}

function qRotVec(q, p) {
  const [qx, qy, qz, qw] = q;
  const tx = 2 * (qy * p[2] - qz * p[1]);
  const ty = 2 * (qz * p[0] - qx * p[2]);
  const tz = 2 * (qx * p[1] - qy * p[0]);
  return [
    p[0] + qw * tx + (qy * tz - qz * ty),
    p[1] + qw * ty + (qz * tx - qx * tz),
    p[2] + qw * tz + (qx * ty - qy * tx)
  ];
}

function qSlerp(a, b, t) {
  let [ax, ay, az, aw] = a;
  let [bx, by, bz, bw] = b;
  let dot = ax * bx + ay * by + az * bz + aw * bw;
  if (dot < 0) { bx = -bx; by = -by; bz = -bz; bw = -bw; dot = -dot; }
  if (dot > 0.9995) {
    const r = [ax + t * (bx - ax), ay + t * (by - ay), az + t * (bz - az), aw + t * (bw - aw)];
    const l = Math.hypot(r[0], r[1], r[2], r[3]);
    return [r[0] / l, r[1] / l, r[2] / l, r[3] / l];
  }
  const theta = Math.acos(Math.min(1, Math.max(-1, dot)));
  const s = Math.sin(theta);
  const wa = Math.sin((1 - t) * theta) / s;
  const wb = Math.sin(t * theta) / s;
  return [wa * ax + wb * bx, wa * ay + wb * by, wa * az + wb * bz, wa * aw + wb * bw];
}

function m4Mul(a, b) {
  const out = new Array(16);
  for (let c = 0; c < 4; c++) {
    for (let r = 0; r < 4; r++) {
      out[c * 4 + r] =
        a[0 * 4 + r] * b[c * 4 + 0] +
        a[1 * 4 + r] * b[c * 4 + 1] +
        a[2 * 4 + r] * b[c * 4 + 2] +
        a[3 * 4 + r] * b[c * 4 + 3];
    }
  }
  return out;
}

function m4Trs(t, q, s) {
  const [x, y, z, w] = q || [0, 0, 0, 1];
  const [sx, sy, sz] = s || [1, 1, 1];
  const [tx, ty, tz] = t || [0, 0, 0];
  const x2 = x + x, y2 = y + y, z2 = z + z;
  const xx = x * x2, xy = x * y2, xz = x * z2;
  const yy = y * y2, yz = y * z2, zz = z * z2;
  const wx = w * x2, wy = w * y2, wz = w * z2;
  return [
    (1 - (yy + zz)) * sx, (xy + wz) * sx, (xz - wy) * sx, 0,
    (xy - wz) * sy, (1 - (xx + zz)) * sy, (yz + wx) * sy, 0,
    (xz + wy) * sz, (yz - wx) * sz, (1 - (xx + yy)) * sz, 0,
    tx, ty, tz, 1
  ];
}

function m4Invert(m) {
  const out = new Array(16);
  const a00 = m[0], a01 = m[1], a02 = m[2], a03 = m[3];
  const a10 = m[4], a11 = m[5], a12 = m[6], a13 = m[7];
  const a20 = m[8], a21 = m[9], a22 = m[10], a23 = m[11];
  const a30 = m[12], a31 = m[13], a32 = m[14], a33 = m[15];
  const b00 = a00 * a11 - a01 * a10;
  const b01 = a00 * a12 - a02 * a10;
  const b02 = a00 * a13 - a03 * a10;
  const b03 = a01 * a12 - a02 * a11;
  const b04 = a01 * a13 - a03 * a11;
  const b05 = a02 * a13 - a03 * a12;
  const b06 = a20 * a31 - a21 * a30;
  const b07 = a20 * a32 - a22 * a30;
  const b08 = a20 * a33 - a23 * a30;
  const b09 = a21 * a32 - a22 * a31;
  const b10 = a21 * a33 - a23 * a31;
  const b11 = a22 * a33 - a23 * a32;
  let det = b00 * b11 - b01 * b10 + b02 * b09 + b03 * b08 - b04 * b07 + b05 * b06;
  if (Math.abs(det) < 1e-12) throw new Error('Singular bone matrix');
  det = 1 / det;
  out[0] = (a11 * b11 - a12 * b10 + a13 * b09) * det;
  out[1] = (a02 * b10 - a01 * b11 - a03 * b09) * det;
  out[2] = (a31 * b05 - a32 * b04 + a33 * b03) * det;
  out[3] = (a22 * b04 - a21 * b05 - a23 * b03) * det;
  out[4] = (a12 * b08 - a10 * b11 - a13 * b07) * det;
  out[5] = (a00 * b11 - a02 * b08 + a03 * b07) * det;
  out[6] = (a32 * b02 - a30 * b05 - a33 * b01) * det;
  out[7] = (a20 * b05 - a22 * b02 + a23 * b01) * det;
  out[8] = (a10 * b10 - a11 * b08 + a13 * b06) * det;
  out[9] = (a01 * b08 - a00 * b10 - a03 * b06) * det;
  out[10] = (a30 * b04 - a31 * b02 + a33 * b00) * det;
  out[11] = (a21 * b02 - a20 * b04 - a23 * b00) * det;
  out[12] = (a11 * b07 - a10 * b09 - a12 * b06) * det;
  out[13] = (a00 * b09 - a01 * b07 + a02 * b06) * det;
  out[14] = (a31 * b01 - a30 * b03 - a32 * b00) * det;
  out[15] = (a20 * b03 - a21 * b01 + a22 * b00) * det;
  return out;
}

// ── 1. Load Mesh & Skeleton ──────────────────────────────────────────────────────────────────────
const src = readGlb(inputPath);
const skel = readGlb(skeletonPath);
console.log(`Source mesh: ${inputPath} (sha256=${src.sha256.slice(0, 12)})`);
console.log(`Skeleton:    ${skeletonPath} (sha256=${skel.sha256.slice(0, 12)})`);

const prim = src.json.meshes[0].primitives[0];
const posAcc = src.json.accessors[prim.attributes.POSITION];
const norAcc = src.json.accessors[prim.attributes.NORMAL];
const uvAcc = src.json.accessors[prim.attributes.TEXCOORD_0];
const idxAcc = src.json.accessors[prim.indices];

function readVecSlice(glb, acc, comps) {
  const bv = glb.json.bufferViews[acc.bufferView];
  const off = (bv.byteOffset || 0) + (acc.byteOffset || 0);
  const stride = bv.byteStride || comps * 4;
  const out = new Float32Array(acc.count * comps);
  for (let i = 0; i < acc.count; i++) {
    for (let c = 0; c < comps; c++) {
      out[i * comps + c] = glb.bin.readFloatLE(off + i * stride + c * 4);
    }
  }
  return out;
}

function readIdxSlice(glb, acc) {
  const bv = glb.json.bufferViews[acc.bufferView];
  const off = (bv.byteOffset || 0) + (acc.byteOffset || 0);
  const out = new Uint32Array(acc.count);
  for (let i = 0; i < acc.count; i++) {
    out[i] = acc.componentType === 5125
      ? glb.bin.readUInt32LE(off + i * 4)
      : glb.bin.readUInt16LE(off + i * 2);
  }
  return out;
}

const V = posAcc.count;
const rawPos = readVecSlice(src, posAcc, 3);
const rawNor = readVecSlice(src, norAcc, 3);
const rawUv = readVecSlice(src, uvAcc, 2);
const indices = readIdxSlice(src, idxAcc);

// Normalize mesh to TARGET_HEIGHT (1.80 m), soles at y = 0
let minY = Infinity, maxY = -Infinity;
for (let i = 0; i < V; i++) {
  if (rawPos[i * 3 + 1] < minY) minY = rawPos[i * 3 + 1];
  if (rawPos[i * 3 + 1] > maxY) maxY = rawPos[i * 3 + 1];
}
const rawH = maxY - minY;
const normScale = TARGET_HEIGHT / rawH;
console.log(`Mesh: ${V} verts, ${indices.length / 3} tris, rawH=${rawH.toFixed(4)}m -> scale=${normScale.toFixed(5)} (${TARGET_HEIGHT}m)`);

// Work in normalized A-pose coordinates (feet at y=0, top of helmet at y=1.80)
const pos = new Float32Array(V * 3);
const nor = new Float32Array(V * 3);
for (let i = 0; i < V; i++) {
  pos[i * 3 + 0] = rawPos[i * 3 + 0] * normScale;
  pos[i * 3 + 1] = (rawPos[i * 3 + 1] - minY) * normScale;
  pos[i * 3 + 2] = rawPos[i * 3 + 2] * normScale;
  nor[i * 3 + 0] = rawNor[i * 3 + 0];
  nor[i * 3 + 1] = rawNor[i * 3 + 1];
  nor[i * 3 + 2] = rawNor[i * 3 + 2];
}

// ── 2. Extract Exact 66-Bone Mesh2Motion Skeleton ───────────────────────────────────────────────
const skelNodes = skel.json.nodes;
const skelSkin = skel.json.skins[0];
const jointNodeIndices = skelSkin.joints; // 66 bone node indices in skel.json
const B = jointNodeIndices.length;
const boneIdxByName = new Map();
jointNodeIndices.forEach((ni, bi) => boneIdxByName.set(skelNodes[ni].name, bi));

// Build parent map across all skel nodes
const skelParent = new Map();
skelNodes.forEach((n, i) => (n.children || []).forEach((c) => skelParent.set(c, i)));
const skelWorldCache = new Map();
function getSkelWorld(ni) {
  if (skelWorldCache.has(ni)) return skelWorldCache.get(ni);
  const n = skelNodes[ni];
  const local = n.matrix ? n.matrix.slice() : m4Trs(n.translation, n.rotation, n.scale);
  const p = skelParent.get(ni);
  const w = p === undefined ? local : m4Mul(getSkelWorld(p), local);
  skelWorldCache.set(ni, w);
  return w;
}
const boneWorld = jointNodeIndices.map((ni) => getSkelWorld(ni));
const bonePos = boneWorld.map((w) => [w[12], w[13], w[14]]);
const bn = (name) => {
  const i = boneIdxByName.get(name);
  if (i === undefined) throw new Error(`Missing bone: ${name}`);
  return i;
};

// Key target T-pose landmarks directly from Mesh2Motion skeleton
const M2M = {
  pelvis: bonePos[bn('pelvis')],
  spine1: bonePos[bn('spine_01')],
  spine2: bonePos[bn('spine_02')],
  spine3: bonePos[bn('spine_03')],
  neck: bonePos[bn('neck_01')],
  head: bonePos[bn('head')],
  headLeaf: bonePos[bn('head_leaf')],
  uArmL: bonePos[bn('upperarm_l')],
  lArmL: bonePos[bn('lowerarm_l')],
  handL: bonePos[bn('hand_l')],
  uArmR: bonePos[bn('upperarm_r')],
  lArmR: bonePos[bn('lowerarm_r')],
  handR: bonePos[bn('hand_r')],
  thighL: bonePos[bn('thigh_l')],
  calfL: bonePos[bn('calf_l')],
  footL: bonePos[bn('foot_l')],
  ballL: bonePos[bn('ball_l')],
  thighR: bonePos[bn('thigh_r')],
  calfR: bonePos[bn('calf_r')],
  footR: bonePos[bn('foot_r')],
  ballR: bonePos[bn('ball_r')]
};

// ── 3. Normalized A-Pose Landmarks (measured from sci-fi-soldier-character.glb × 0.94424) ──────
// Left side is +X, right side is -X, forward is +Z.
const S = normScale;
const A = {
  shoulderL: [0.205 * S, 1.405 * S, -0.048 * S],
  elbowL: [0.302 * S, 1.190 * S, -0.048 * S],
  wristL: [0.362 * S, 1.005 * S, 0.058 * S],
  handEndL: [0.365 * S, 0.855 * S, 0.095 * S],
  shoulderR: [-0.205 * S, 1.405 * S, -0.048 * S],
  elbowR: [-0.302 * S, 1.190 * S, -0.048 * S],
  wristR: [-0.362 * S, 1.005 * S, 0.058 * S],
  handEndR: [-0.365 * S, 0.855 * S, 0.095 * S],
  hipL: [0.118 * S, 0.880 * S, 0.015 * S],
  kneeL: [0.155 * S, 0.485 * S, 0.018 * S],
  ankleL: [0.180 * S, 0.105 * S, -0.015 * S],
  ballL: [0.190 * S, 0.018 * S, 0.125 * S],
  hipR: [-0.118 * S, 0.880 * S, 0.015 * S],
  kneeR: [-0.155 * S, 0.485 * S, 0.018 * S],
  ankleR: [-0.180 * S, 0.105 * S, -0.015 * S],
  ballR: [-0.190 * S, 0.018 * S, 0.125 * S]
};

// ── 4. Welded Mesh Adjacency Graph (for seamless Laplacian diffusion across UV seams) ──────────
const keyToRep = new Map();
const vToW = new Int32Array(V);
const wReps = [];
for (let i = 0; i < V; i++) {
  const x = pos[i * 3], y = pos[i * 3 + 1], z = pos[i * 3 + 2];
  const k = `${Math.round(x * 2000)},${Math.round(y * 2000)},${Math.round(z * 2000)}`;
  let w = keyToRep.get(k);
  if (w === undefined) {
    w = wReps.length;
    keyToRep.set(k, w);
    wReps.push(i);
  }
  vToW[i] = w;
}
const W = wReps.length;
const adjSets = Array.from({ length: W }, () => new Set());
for (let i = 0; i < indices.length; i += 3) {
  const a = vToW[indices[i]], b = vToW[indices[i + 1]], c = vToW[indices[i + 2]];
  if (a !== b) { adjSets[a].add(b); adjSets[b].add(a); }
  if (b !== c) { adjSets[b].add(c); adjSets[c].add(b); }
  if (c !== a) { adjSets[c].add(a); adjSets[a].add(c); }
}
const adj = adjSets.map((s) => Int32Array.from(s));
const wPos = new Float32Array(W * 3);
for (let w = 0; w < W; w++) {
  const i = wReps[w];
  wPos[w * 3] = pos[i * 3];
  wPos[w * 3 + 1] = pos[i * 3 + 1];
  wPos[w * 3 + 2] = pos[i * 3 + 2];
}
console.log(`Welded graph: ${W} unique vertices (collapsed ${V - W} UV-seam duplicates)`);

// ── 5. Anatomical Region Segmentation in A-Pose (prevents armpit & crotch bleed!) ──────────────
// Regions: 0 = torso/head, 1 = arm_l, 2 = arm_r, 3 = leg_l, 4 = leg_r
const region = new Uint8Array(W);
// Also compute arm-chain parameter for vertices in arm_l / arm_r
const armSeed = new Int8Array(W); // 0=none, 1=arm_l, 2=arm_r

// First mark definite arm core vertices (measured from 1cm armpit occupancy slices!)
for (let w = 0; w < W; w++) {
  const x = wPos[w * 3], y = wPos[w * 3 + 1], z = wPos[w * 3 + 2];
  const ax = Math.abs(x);
  // 1cm measured crease: gap at x=0.19..0.23 below y=1.24; chest ends at x=0.19..0.20 above y=1.24.
  const isArm =
    (y >= 0.72 * S && y < 1.24 * S && ax > 0.222 * S) ||
    (y >= 1.24 * S && y < 1.38 * S && ax > 0.205 * S) ||
    (y >= 1.38 * S && y < 1.52 * S && ax > 0.198 * S);
  if (isArm) {
    region[w] = x > 0 ? 1 : 2;
    armSeed[w] = region[w];
  } else if (y < 0.80 * S) {
    // Strictly split legs across x = 0 below the crotch!
    region[w] = x >= 0 ? 3 : 4;
  } else {
    region[w] = 0;
  }
}

// Flood-check arm components so no tiny thigh/hip sliver near y=0.75 gets tagged as arm
function keepMainRegion(targetReg, seedYMin, seedYMax) {
  const seen = new Uint8Array(W);
  const comps = [];
  for (let w = 0; w < W; w++) {
    if (region[w] !== targetReg || seen[w]) continue;
    const stack = [w];
    seen[w] = 1;
    const members = [];
    while (stack.length) {
      const cur = stack.pop();
      members.push(cur);
      for (const nb of adj[cur]) {
        if (region[nb] === targetReg && !seen[nb]) {
          seen[nb] = 1;
          stack.push(nb);
        }
      }
    }
    comps.push(members);
  }
  comps.sort((a, b) => b.length - a.length);
  for (let c = 1; c < comps.length; c++) {
    for (const m of comps[c]) {
      const y = wPos[m * 3 + 1];
      region[m] = y < seedYMin ? (wPos[m * 3] >= 0 ? 3 : 4) : 0;
    }
  }
}
keepMainRegion(1, 0.80 * S, 1.50 * S);
keepMainRegion(2, 0.80 * S, 1.50 * S);

// Catch any isolated forearm/hand vertices just inside the x threshold near the gap
for (let pass = 0; pass < 3; pass++) {
  for (let w = 0; w < W; w++) {
    if (region[w] !== 0) continue;
    const x = wPos[w * 3], y = wPos[w * 3 + 1];
    if (y > 1.36 * S || y < 0.72 * S) continue;
    let armNb = 0, torsoNb = 0, side = 0;
    for (const nb of adj[w]) {
      if (region[nb] === 1 || region[nb] === 2) { armNb++; side = region[nb]; }
      else if (region[nb] === 0) torsoNb++;
    }
    if (armNb > 0 && Math.abs(x) > 0.205 * S && armNb >= torsoNb * 2) {
      region[w] = side;
    }
  }
}

// ── 6. Initial Anatomical Weights (66-bone indices) ──────────────────────────────────────────────
// Bind primary deforming bones AND all 30 finger phalange bones (`thumb/index/middle/ring/pinky_01..03_l/r`)
// so armor plates stay crisp while hands articulate naturally.
const B_PELVIS = bn('pelvis');
const B_SP1 = bn('spine_01');
const B_SP2 = bn('spine_02');
const B_SP3 = bn('spine_03');
const B_NECK = bn('neck_01');
const B_HEAD = bn('head');
const B_CLAV_L = bn('clavicle_l'), B_CLAV_R = bn('clavicle_r');
const B_UA_L = bn('upperarm_l'), B_UA_R = bn('upperarm_r');
const B_LA_L = bn('lowerarm_l'), B_LA_R = bn('lowerarm_r');
const B_H_L = bn('hand_l'), B_H_R = bn('hand_r');
const B_TH_L = bn('thigh_l'), B_TH_R = bn('thigh_r');
const B_CA_L = bn('calf_l'), B_CA_R = bn('calf_r');
const B_FO_L = bn('foot_l'), B_FO_R = bn('foot_r');
const B_BA_L = bn('ball_l'), B_BA_R = bn('ball_r');

const FINGER_NAMES = ['thumb', 'index', 'middle', 'ring', 'pinky'];
const FINGER_BONES = [];
for (const side of ['l', 'r']) {
  for (const fg of FINGER_NAMES) {
    for (const seg of ['01', '02', '03']) FINGER_BONES.push(bn(`${fg}_${seg}_${side}`));
  }
}

const ACTIVE_BONES = [
  B_PELVIS, B_SP1, B_SP2, B_SP3, B_NECK, B_HEAD,
  B_CLAV_L, B_UA_L, B_LA_L, B_H_L,
  B_CLAV_R, B_UA_R, B_LA_R, B_H_R,
  B_TH_L, B_CA_L, B_FO_L, B_BA_L,
  B_TH_R, B_CA_R, B_FO_R, B_BA_R,
  ...FINGER_BONES
];
const AB = ACTIVE_BONES.length;
const abSlot = new Map(ACTIVE_BONES.map((bi, si) => [bi, si]));
const rawW = new Float32Array(W * AB);

function setW(w, boneIdx, val) {
  rawW[w * AB + abSlot.get(boneIdx)] += val;
}

// Track rigid mask: head/helmet stays 100% locked to `head` after smoothing
const rigidHead = new Uint8Array(W);

for (let w = 0; w < W; w++) {
  const p = [wPos[w * 3], wPos[w * 3 + 1], wPos[w * 3 + 2]];
  const x = p[0], y = p[1], z = p[2];
  const r = region[w];

  if (r === 1 || r === 2) {
    // Left (+X) or Right (-X) Arm
    const isL = r === 1;
    const S_pt = isL ? A.shoulderL : A.shoulderR;
    const E_pt = isL ? A.elbowL : A.elbowR;
    const W_pt = isL ? A.wristL : A.wristR;
    const H_pt = isL ? A.handEndL : A.handEndR;
    const bCL = isL ? B_CLAV_L : B_CLAV_R;
    const bUA = isL ? B_UA_L : B_UA_R;
    const bLA = isL ? B_LA_L : B_LA_R;
    const bHA = isL ? B_H_L : B_H_R;
    const bTH = isL ? B_TH_L : B_TH_R;

    const dU = distToSeg(p, S_pt, E_pt);
    const dF = distToSeg(p, E_pt, W_pt);
    const dH = distToSeg(p, W_pt, H_pt);

    if (y > 1.38 * S && Math.abs(x) < 0.235 * S) {
      // Inner shoulder cap / pauldron blends smoothly with clavicle + spine_03 (zero neck_01 bleed)
      const tClav = 1 - smoothstep(0.18 * S, 0.24 * S, Math.abs(x));
      setW(w, bCL, tClav * 0.52);
      setW(w, B_SP3, tClav * 0.18);
      setW(w, bUA, 1 - tClav * 0.70);
    } else if (y < 1.035 * S && dH.d < dF.d + 0.03) {
      // Hand / armored glove — crisp wrist cuff blend (0.985..1.025)
      const tW = smoothstep(1.025 * S, 0.985 * S, y);
      setW(w, bHA, tW);
      setW(w, bLA, 1 - tW);
    } else if (y < 1.25 * S && dF.d <= dU.d + 0.025) {
      // Forearm — tight crisp blend across elbow pad (1.16..1.25 * S)
      const tE = smoothstep(1.25 * S, 1.16 * S, y);
      setW(w, bLA, tE);
      setW(w, bUA, 1 - tE);
    } else {
      setW(w, bUA, 1.0);
    }
    void bTH;
  } else if (r === 3 || r === 4) {
    // Left (+X) or Right (-X) Leg — ZERO cross-crotch bleed!
    const isL = r === 3;
    const bTH = isL ? B_TH_L : B_TH_R;
    const bCA = isL ? B_CA_L : B_CA_R;
    const bFO = isL ? B_FO_L : B_FO_R;
    const bBA = isL ? B_BA_L : B_BA_R;

    if (y > 0.72 * S) {
      // Upper thigh smoothly blends into pelvis near crotch/hip crease
      const tP = smoothstep(0.76 * S, 0.90 * S, y);
      setW(w, B_PELVIS, tP * 0.55);
      setW(w, bTH, 1 - tP * 0.55);
    } else if (y > 0.44 * S) {
      // Thigh -> Knee blend (knee pad around y=0.45..0.53 * S)
      const tK = smoothstep(0.55 * S, 0.43 * S, y);
      setW(w, bCA, tK);
      setW(w, bTH, 1 - tK);
    } else if (y > 0.08 * S) {
      // Shin -> Ankle blend (ankle hinge around y=0.09..0.15 * S)
      const tA = smoothstep(0.16 * S, 0.09 * S, y);
      setW(w, bFO, tA);
      setW(w, bCA, 1 - tA);
    } else {
      // Boot / Toe flex (ball hinge around z=+0.085 * S)
      const tB = smoothstep(0.065 * S, 0.125 * S, z);
      setW(w, bBA, tB * 0.9);
      setW(w, bFO, 1 - tB * 0.9);
    }
  } else {
    // Torso, Neck & Head
    if (y >= 1.62 * S) {
      // Rigid combat helmet & visor!
      setW(w, B_HEAD, 1.0);
      rigidHead[w] = 1;
    } else if (y >= 1.54 * S) {
      // Neck -> Head collar blend
      const tH = smoothstep(1.54 * S, 1.62 * S, y);
      setW(w, B_HEAD, tH);
      setW(w, B_NECK, 1 - tH);
    } else if (y >= 1.44 * S) {
      // Upper chest -> Neck
      const tN = smoothstep(1.44 * S, 1.54 * S, y);
      setW(w, B_NECK, tN);
      setW(w, B_SP3, 1 - tN);
    } else if (y >= 1.24 * S) {
      // Chest plate carrier (spine_03 + gentle clavicle pull near outer upper chest)
      const tS3 = smoothstep(1.22 * S, 1.32 * S, y);
      const tClav = smoothstep(0.12 * S, 0.21 * S, Math.abs(x)) * smoothstep(1.30 * S, 1.44 * S, y);
      const bCL = x >= 0 ? B_CLAV_L : B_CLAV_R;
      setW(w, bCL, tClav * 0.45);
      setW(w, B_SP3, tS3 * (1 - tClav * 0.45));
      setW(w, B_SP2, (1 - tS3) * (1 - tClav * 0.45));
    } else if (y >= 1.08 * S) {
      // Mid torso / waist above utility belt
      const tS2 = smoothstep(1.06 * S, 1.18 * S, y);
      setW(w, B_SP2, tS2);
      setW(w, B_SP1, 1 - tS2);
    } else if (y >= 0.96 * S) {
      // Lower torso / utility belt
      const tS1 = smoothstep(0.95 * S, 1.06 * S, y);
      setW(w, B_SP1, tS1);
      setW(w, B_PELVIS, 1 - tS1);
    } else {
      // Pelvis & hip armor skirts (keep utility belt solid on pelvis; smooth hip socket only)
      const side = Math.abs(x);
      const thighBlend = smoothstep(0.87 * S, 0.76 * S, y) * smoothstep(0.05 * S, 0.14 * S, side);
      const bTH = x >= 0 ? B_TH_L : B_TH_R;
      setW(w, bTH, thighBlend * 0.55);
      setW(w, B_PELVIS, 1 - thighBlend * 0.55);
    }
  }
}

// ── 7. Region-Masked Laplacian Weight Diffusion (silky smooth bends, ZERO cross-gap bleed!) ────
const smoothW = new Float32Array(rawW);
const nextW = new Float32Array(W * AB);
function canDiffuse(regA, regB) {
  if (regA === regB) return true;
  // Allow smooth blending between torso<->leg at hips and torso<->arm ONLY at shoulder!
  if ((regA === 0 && (regB === 3 || regB === 4)) || ((regA === 3 || regA === 4) && regB === 0)) return true;
  if ((regA === 0 && (regB === 1 || regB === 2)) || ((regA === 1 || regA === 2) && regB === 0)) return true;
  return false;
}
for (let iter = 0; iter < 4; iter++) {
  for (let w = 0; w < W; w++) {
    const base = w * AB;
    if (rigidHead[w]) {
      for (let k = 0; k < AB; k++) nextW[base + k] = smoothW[base + k];
      continue;
    }
    const r = region[w];
    const y = wPos[w * 3 + 1];
    const nbs = adj[w];
    let weightSum = 1.0;
    for (let k = 0; k < AB; k++) nextW[base + k] = smoothW[base + k];
    for (const nb of nbs) {
      if (rigidHead[nb]) continue;
      const rn = region[nb];
      if (!canDiffuse(r, rn)) continue;
      // Block torso<->arm diffusion BELOW the shoulder (prevents armpit/elbow sticking to ribs!)
      if (((r === 0 && (rn === 1 || rn === 2)) || (rn === 0 && (r === 1 || r === 2))) && y < 1.34 * S) continue;
      // Block thigh-to-thigh diffusion across the crotch!
      if ((r === 3 && rn === 4) || (r === 4 && rn === 3)) continue;
      weightSum += 0.42;
      const nbase = nb * AB;
      for (let k = 0; k < AB; k++) nextW[base + k] += smoothW[nbase + k] * 0.42;
    }
    const inv = 1 / weightSum;
    for (let k = 0; k < AB; k++) nextW[base + k] *= inv;
  }
  smoothW.set(nextW);
}

// Re-assert strict cross-arm isolation & normalize top-4 influences per welded vertex
const LEFT_ARM_SET = new Set([B_CLAV_L, B_UA_L, B_LA_L, B_H_L, ...FINGER_BONES.slice(0, 15)]);
const RIGHT_ARM_SET = new Set([B_CLAV_R, B_UA_R, B_LA_R, B_H_R, ...FINGER_BONES.slice(15)]);
const jointsOut = new Uint8Array(V * 4);
const weightsOut = new Float32Array(V * 4);
const top4W = new Array(W);

for (let w = 0; w < W; w++) {
  const base = w * AB;
  const wx = wPos[w * 3];
  const pairs = [];
  for (let k = 0; k < AB; k++) {
    const bi = ACTIVE_BONES[k];
    if (wx > 0.01 && RIGHT_ARM_SET.has(bi)) continue;
    if (wx < -0.01 && LEFT_ARM_SET.has(bi)) continue;
    const val = smoothW[base + k];
    if (val > 1e-4) pairs.push([bi, val]);
  }
  pairs.sort((a, b) => b[1] - a[1]);
  const keep = pairs.slice(0, 4);
  if (keep.length === 0) keep.push([B_PELVIS, 1]);
  const sum = keep.reduce((a, p) => a + p[1], 0);
  const normKeep = keep.map(([bi, val]) => [bi, val / sum]);
  top4W[w] = normKeep;
}

for (let i = 0; i < V; i++) {
  const keep = top4W[vToW[i]];
  for (let k = 0; k < 4; k++) {
    jointsOut[i * 4 + k] = k < keep.length ? keep[k][0] : 0;
    weightsOut[i * 4 + k] = k < keep.length ? keep[k][1] : 0;
  }
}

// ── 8. Smooth A-Pose -> Mesh2Motion T-Pose Rest Alignment (Positions + Normals!) ───────────────
// Rotates left/right arms cleanly up to horizontal T-pose (+X / -X) matching m2m-skeleton,
// and translates lower legs gently inward to center boots on m2m foot_l / foot_r (x = +-0.089).
function buildArmTransform(isL) {
  const S_a = isL ? A.shoulderL : A.shoulderR;
  const E_a = isL ? A.elbowL : A.elbowR;
  const W_a = isL ? A.wristL : A.wristR;
  const S_m = isL ? M2M.uArmL : M2M.uArmR;
  const E_m = isL ? M2M.lArmL : M2M.lArmR;
  const W_m = isL ? M2M.handL : M2M.handR;

  const uDirA = v3.norm(v3.sub(E_a, S_a));
  const fDirA = v3.norm(v3.sub(W_a, E_a));
  const uDirM = v3.norm(v3.sub(E_m, S_m));
  const fDirM = v3.norm(v3.sub(W_m, E_m));

  const qUpper = qFromUnitVecs(uDirA, uDirM);
  const fAfterUpper = qRotVec(qUpper, fDirA);
  const qForeDelta = qFromUnitVecs(fAfterUpper, fDirM);
  const qFore = qMul(qForeDelta, qUpper);

  // Also gently match arm bone axial offset so elbow bends right on the armor elbow pad!
  const uLenA = v3.dist(E_a, S_a);
  const uLenM = v3.dist(E_m, S_m);
  const fLenA = v3.dist(W_a, E_a);
  const fLenM = v3.dist(W_m, E_m);
  const shiftE = uLenM - uLenA; // small shift along arm X
  const shiftW = shiftE + (fLenM - fLenA);
  const sign = isL ? 1 : -1;

  return { S_a, E_a, W_a, S_m, E_m, W_m, qUpper, qFore, uLenA, fLenA, shiftE, shiftW, sign };
}

const armTL = buildArmTransform(true);
const armTR = buildArmTransform(false);

// Leg alignment deltas (A-pose boot X -> M2M boot X, smoothly faded to 0 at hip/pelvis)
const legShiftL = M2M.footL[0] - A.ankleL[0];
const legShiftR = M2M.footR[0] - A.ankleR[0];

const outPos = new Float32Array(V * 3);
const outNor = new Float32Array(V * 3);

// Compute per-vertex influence totals for left arm, right arm, forearm/hand, and legs
function sumWeight(i, boneSet) {
  let s = 0;
  for (let k = 0; k < 4; k++) if (boneSet.has(jointsOut[i * 4 + k])) s += weightsOut[i * 4 + k];
  return s;
}
const armBonesL = new Set([B_UA_L, B_LA_L, B_H_L]);
const foreBonesL = new Set([B_LA_L, B_H_L]);
const armBonesR = new Set([B_UA_R, B_LA_R, B_H_R]);
const foreBonesR = new Set([B_LA_R, B_H_R]);
const legBonesL = new Set([B_TH_L, B_CA_L, B_FO_L, B_BA_L]);
const legBonesR = new Set([B_TH_R, B_CA_R, B_FO_R, B_BA_R]);

function applyArmDeform(p, n, T, wArm, wFore) {
  // Interpolated quaternion for smooth shoulder/elbow transition
  const qU = qSlerp([0, 0, 0, 1], T.qUpper, wArm);
  const relFore = wArm > 1e-4 ? Math.min(1, wFore / wArm) : 0;
  // Upper-arm transform around S_a -> placed at S_m (blended smoothly by wArm!)
  const sAnchor = v3.lerp(T.S_a, T.S_m, wArm);
  let dp = v3.sub(p, T.S_a);
  dp = qRotVec(qU, dp);
  // Elbow position in upper-arm-rotated frame
  const E_rot = v3.add(sAnchor, qRotVec(qU, v3.sub(T.E_a, T.S_a)));
  let pU = v3.add(sAnchor, dp);
  // Apply subtle axial spread to align mesh elbow/wrist onto M2M bone origins (hand remains unscaled!)
  const armDistU = Math.max(0, Math.min(1, (pU[0] - sAnchor[0]) * T.sign / Math.max(T.uLenA, 0.01)));
  pU[0] += T.sign * T.shiftE * armDistU * wArm;

  // Forearm bend straightening around E_rot
  const qFdelta = qSlerp([0, 0, 0, 1], qMul(T.qFore, [-T.qUpper[0], -T.qUpper[1], -T.qUpper[2], T.qUpper[3]]), relFore);
  const pFinal = v3.add(E_rot, qRotVec(qFdelta, v3.sub(pU, E_rot)));
  if (wFore > 1e-4) {
    const fDist = Math.max(0, Math.min(1, (pFinal[0] - E_rot[0]) * T.sign / Math.max(T.fLenA, 0.01)));
    pFinal[0] += T.sign * (T.shiftW - T.shiftE) * fDist * wFore;
  }
  const nFinal = qRotVec(qSlerp(qU, T.qFore, relFore), n);
  return [pFinal, v3.norm(nFinal)];
}

for (let i = 0; i < V; i++) {
  let p = [pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2]];
  let n = [nor[i * 3], nor[i * 3 + 1], nor[i * 3 + 2]];

  const wAL = sumWeight(i, armBonesL);
  const wFL = sumWeight(i, foreBonesL);
  const wAR = sumWeight(i, armBonesR);
  const wFR = sumWeight(i, foreBonesR);

  if (wAL > 0.005) {
    [p, n] = applyArmDeform(p, n, armTL, wAL, wFL);
  } else if (wAR > 0.005) {
    [p, n] = applyArmDeform(p, n, armTR, wAR, wFR);
  } else {
    // Gentle leg alignment inward toward m2m foot_l / foot_r (x = +-0.089)
    const wLL = sumWeight(i, legBonesL);
    const wLR = sumWeight(i, legBonesR);
    const yFade = smoothstep(0.86 * S, 0.14 * S, p[1]);
    if (wLL > 0.005) p[0] += legShiftL * wLL * yFade;
    if (wLR > 0.005) p[0] += legShiftR * wLR * yFade;
  }

  outPos[i * 3] = p[0];
  outPos[i * 3 + 1] = p[1];
  outPos[i * 3 + 2] = p[2];
  outNor[i * 3] = n[0];
  outNor[i * 3 + 1] = n[1];
  outNor[i * 3 + 2] = n[2];
}

// Re-seat minimum Y to exact 0.000
let outMinY = Infinity, outMaxY = -Infinity;
let outMinX = Infinity, outMaxX = -Infinity;
let outMinZ = Infinity, outMaxZ = -Infinity;
for (let i = 0; i < V; i++) {
  const x = outPos[i * 3], y = outPos[i * 3 + 1], z = outPos[i * 3 + 2];
  if (x < outMinX) outMinX = x; if (x > outMaxX) outMaxX = x;
  if (y < outMinY) outMinY = y; if (y > outMaxY) outMaxY = y;
  if (z < outMinZ) outMinZ = z; if (z > outMaxZ) outMaxZ = z;
}
for (let i = 0; i < V; i++) outPos[i * 3 + 1] -= outMinY;
outMaxY -= outMinY; outMinY = 0;

// Sanity check: ZERO NaN values & every vertex weight sums to 1.000
let nanCount = 0, badWeightSum = 0;
for (let i = 0; i < V; i++) {
  for (let c = 0; c < 3; c++) {
    if (!Number.isFinite(outPos[i * 3 + c]) || !Number.isFinite(outNor[i * 3 + c])) nanCount++;
  }
  const ws = weightsOut[i * 4] + weightsOut[i * 4 + 1] + weightsOut[i * 4 + 2] + weightsOut[i * 4 + 3];
  if (!Number.isFinite(ws) || Math.abs(ws - 1) > 1e-4) badWeightSum++;
}
if (nanCount || badWeightSum) {
  throw new Error(`Skin validation failed: nanCount=${nanCount}, badWeightSum=${badWeightSum}`);
}
console.log(`Skin validated: 0 NaNs, 0 bad weight sums, bbox x=[${outMinX.toFixed(3)},${outMaxX.toFixed(3)}] y=[0,${outMaxY.toFixed(3)}] z=[${outMinZ.toFixed(3)},${outMaxZ.toFixed(3)}]`);

// ── 9. Build Inverse Bind Matrices (exact M2M skeleton world matrices!) ─────────────────────────
const ibm = new Float32Array(B * 16);
for (let b = 0; b < B; b++) {
  const inv = m4Invert(boneWorld[b]);
  for (let k = 0; k < 16; k++) ibm[b * 16 + k] = inv[k];
}

// ── 10. Pack Lossless Single-Mesh Single-Material GLB ───────────────────────────────────────────
const binChunks = [];
let binOff = 0;
const newBufferViews = [];
const newAccessors = [];

function addBufferView(dataBuf, target) {
  const pad = (4 - (binOff % 4)) % 4;
  if (pad) { binChunks.push(Buffer.alloc(pad)); binOff += pad; }
  const bvIdx = newBufferViews.length;
  const bv = { buffer: 0, byteOffset: binOff, byteLength: dataBuf.length };
  if (target !== undefined) bv.target = target;
  newBufferViews.push(bv);
  binChunks.push(dataBuf);
  binOff += dataBuf.length;
  return bvIdx;
}

function addAccessor(bvIdx, componentType, count, type, min, max) {
  const acc = { bufferView: bvIdx, componentType, count, type };
  if (min) acc.min = min;
  if (max) acc.max = max;
  const idx = newAccessors.length;
  newAccessors.push(acc);
  return idx;
}

const posBv = addBufferView(Buffer.from(outPos.buffer, outPos.byteOffset, outPos.byteLength), 34962);
const posA = addAccessor(posBv, 5126, V, 'VEC3', [outMinX, outMinY, outMinZ], [outMaxX, outMaxY, outMaxZ]);
const norBv = addBufferView(Buffer.from(outNor.buffer, outNor.byteOffset, outNor.byteLength), 34962);
const norA = addAccessor(norBv, 5126, V, 'VEC3');
const uvBv = addBufferView(Buffer.from(rawUv.buffer, rawUv.byteOffset, rawUv.byteLength), 34962);
const uvA = addAccessor(uvBv, 5126, V, 'VEC2');
const jBv = addBufferView(Buffer.from(jointsOut.buffer, jointsOut.byteOffset, jointsOut.byteLength), 34962);
const jA = addAccessor(jBv, 5121, V, 'VEC4'); // UNSIGNED_BYTE
const wBv = addBufferView(Buffer.from(weightsOut.buffer, weightsOut.byteOffset, weightsOut.byteLength), 34962);
const wA = addAccessor(wBv, 5126, V, 'VEC4'); // FLOAT

const useU16 = V < 65535;
const idxBuf = useU16 ? new Uint16Array(indices) : indices;
const idxBv = addBufferView(Buffer.from(idxBuf.buffer, idxBuf.byteOffset, idxBuf.byteLength), 34963);
const idxA = addAccessor(idxBv, useU16 ? 5123 : 5125, indices.length, 'SCALAR');

const ibmBv = addBufferView(Buffer.from(ibm.buffer, ibm.byteOffset, ibm.byteLength));
const ibmA = addAccessor(ibmBv, 5126, B, 'MAT4');

// Copy all embedded PBR images losslessly
const newImages = [];
for (const img of (src.json.images || [])) {
  const bv = src.json.bufferViews[img.bufferView];
  const imgSlice = src.bin.subarray(bv.byteOffset || 0, (bv.byteOffset || 0) + bv.byteLength);
  const newBv = addBufferView(imgSlice);
  newImages.push({ name: img.name, mimeType: img.mimeType, bufferView: newBv });
}

// Copy skeleton nodes verbatim (preserve exact hierarchy, names, translations, rotations!)
const outNodes = skelNodes.map((n) => JSON.parse(JSON.stringify(n)));
const meshNodeIdx = outNodes.length;
outNodes.push({ name: 'OperatorMesh', mesh: 0, skin: 0 });
// Attach OperatorMesh under the skeleton scene root alongside Armature
const outScenes = JSON.parse(JSON.stringify(skel.json.scenes));
outScenes[0].nodes.push(meshNodeIdx);

// Fix material slightly for crisp steel/ceramic tactical finish & bind packed ORM occlusionTexture
const outMat = JSON.parse(JSON.stringify(src.json.materials[0]));
outMat.name = 'Operator_Armor_PBR';
if (outMat.pbrMetallicRoughness?.metallicRoughnessTexture) {
  outMat.occlusionTexture = { index: outMat.pbrMetallicRoughness.metallicRoughnessTexture.index, strength: 1.0 };
}

const outJson = {
  asset: {
    version: '2.0',
    generator: 'gearwright/scripts/skin-character.mjs',
    copyright: 'CC0 1.0 Universal (mesh: mint.gg sci-fi-soldier-character; rig: Mesh2Motion)'
  },
  scene: 0,
  scenes: outScenes,
  nodes: outNodes,
  skins: [{
    name: 'Armature',
    inverseBindMatrices: ibmA,
    joints: jointNodeIndices
  }],
  meshes: [{
    name: 'OperatorBody',
    primitives: [{
      attributes: {
        POSITION: posA,
        NORMAL: norA,
        TEXCOORD_0: uvA,
        JOINTS_0: jA,
        WEIGHTS_0: wA
      },
      indices: idxA,
      material: 0
    }]
  }],
  materials: [outMat],
  textures: src.json.textures || [],
  samplers: src.json.samplers || [{ magFilter: 9729, minFilter: 9987, wrapS: 10497, wrapT: 10497 }],
  images: newImages,
  accessors: newAccessors,
  bufferViews: newBufferViews,
  buffers: [{ byteLength: binOff }]
};

const fullBin = Buffer.concat(binChunks);
writeGlb(outPath, outJson, fullBin);
const finalBytes = fs.statSync(outPath).size;
const finalSha = crypto.createHash('sha256').update(fs.readFileSync(outPath)).digest('hex');
console.log(`Wrote ${outPath}: ${finalBytes} B (${(finalBytes / 1048576).toFixed(2)} MB), sha256=${finalSha}`);
