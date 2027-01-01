#!/usr/bin/env python3
"""
Reproducible locomotion animation repair script for Gearwright.

Fixes Mesh2Motion GLB locomotion clips against `assets/characters/operator.glb`:
1. `sprint.glb`:
   - Reconstructs a truly periodic, symmetric gait cycle (exact 0.50/0.50 L/R duty split,
     matching heel kicks, exact 0.000 m / 0.0 deg loop seam).
   - Uses exact sagittal mirror `q' = [x, -y, -z, w]` for L/R paired bones verified on
     the Mesh2Motion rig (`R_l == Mx @ R_r @ Mx` to 0.00 deg).
   - Resamples periodically at 2x resolution (40 intervals / 41 keys) so slerp arcs never
     dip below ground between keyframes, and applies minimal periodic pelvis Y lift so
     `min(ballL.y, ballR.y) >= 0.002 m` everywhere.
   - Rotates periodic phase so `t = 0.0` is left foot strike (downward contact entry).
2. `jog.glb`:
   - Compresses excessive pelvis vertical bounce (`0.242 m` -> `~0.120 m`) smoothly by
     lowering the flight peak while keeping stance feet strictly planted (`ball.y >= 0.005 m`,
     zero ground penetration and zero float).
   - Enforces exact 0.000 m / 0.0 deg loop seam.
   - Rotates periodic phase so `t = 0.0` is left foot strike.
3. `walk.glb`:
   - Closes the loop seam (`thigh_r ~6 deg`, `calf_r ~7.3 deg`, `footR ~3.2 cm`, `pelY +0.68 cm`)
     periodically via smooth cosine-distributed delta closure so `t=0 == t=dur` to 0.000.
   - Rotates periodic phase so `t = 0.0` is left foot strike.

Usage:
  python scripts/repair-animations.py [--backup-dir DIR] [--dry-run] [--report-only]
"""

from __future__ import annotations

import argparse
import json
import os
import shutil
import struct
import subprocess
import tempfile
import numpy as np
from scipy.ndimage import gaussian_filter1d
from scipy.spatial.transform import Rotation as R

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..'))
OP_GLB = os.path.join(ROOT, 'assets', 'characters', 'operator.glb')
ANIM_DIR = os.path.join(ROOT, 'assets', 'characters', 'animations')
MESHOPT_MJS = os.path.join(ROOT, 'node_modules', 'meshoptimizer', 'meshopt_decoder.mjs')
MESHOPT_ENC_MJS = os.path.join(ROOT, 'node_modules', 'meshoptimizer', 'index.js')

GLB_MAGIC = 0x46546C67
CHUNK_JSON = 0x4E4F534A
CHUNK_BIN = 0x004E4942

COMP_TYPES = {
    5120: np.int8,
    5121: np.uint8,
    5122: np.int16,
    5123: np.uint16,
    5125: np.uint32,
    5126: np.float32,
}
TYPE_COUNTS = {'SCALAR': 1, 'VEC2': 2, 'VEC3': 3, 'VEC4': 4, 'MAT4': 16}

PAIRED_BASES = (
    'clavicle', 'upperarm', 'lowerarm', 'hand',
    'thigh', 'calf', 'foot', 'ball',
    'thumb_01', 'thumb_02', 'thumb_03', 'thumb_04_leaf',
    'index_01', 'index_02', 'index_03', 'index_04_leaf',
    'middle_01', 'middle_02', 'middle_03', 'middle_04_leaf',
    'ring_01', 'ring_02', 'ring_03', 'ring_04_leaf',
    'pinky_01', 'pinky_02', 'pinky_03', 'pinky_04_leaf',
)
CENTER_BONES = ('pelvis', 'spine_01', 'spine_02', 'spine_03', 'neck_01', 'head')

INSPECT_CLIPS = (
    'walk.glb', 'jog.glb', 'sprint.glb',
    'strafe-left.glb', 'strafe-right.glb', 'walk-backwards.glb',
    'rifle-run.glb', 'rifle-walk.glb', 'turn-left-90.glb', 'turn-right-90.glb',
)


def align4(n: int) -> int:
    return (n + 3) & ~3


def meshopt_decode_batch(pairs: list[tuple[str, str]]) -> None:
    """Decode EXT_meshopt_compression GLBs to plain uncompressed GLBs via Node meshoptimizer."""
    dec_url = 'file:///' + MESHOPT_MJS.replace('\\', '/')
    js_code = f"""
import fs from 'node:fs';
const {{ MeshoptDecoder }} = await import('{dec_url}');
await MeshoptDecoder.ready;
const align4 = n => (n + 3) & ~3;
function parseGlb(buf) {{
  const len = buf.readUInt32LE(8);
  let off = 12, json = null, bin = Buffer.alloc(0);
  while (off < len) {{
    const cl = buf.readUInt32LE(off), ct = buf.readUInt32LE(off + 4); off += 8;
    const d = buf.subarray(off, off + cl); off += cl;
    if (ct === 0x4e4f534a) json = JSON.parse(d.toString('utf8'));
    else if (ct === 0x004e4942) bin = Buffer.from(d);
  }}
  return {{ json, bin }};
}}
function writeGlb(outPath, json, binBuf) {{
  json.buffers = [{{ byteLength: binBuf.length }}];
  let jBuf = Buffer.from(JSON.stringify(json), 'utf8');
  if (jBuf.length % 4) jBuf = Buffer.concat([jBuf, Buffer.alloc(4 - (jBuf.length % 4), 0x20)]);
  const bBuf = (binBuf.length % 4) ? Buffer.concat([binBuf, Buffer.alloc(4 - (binBuf.length % 4), 0)]) : binBuf;
  const hdr = Buffer.alloc(12);
  hdr.writeUInt32LE(0x46546c67, 0); hdr.writeUInt32LE(2, 4); hdr.writeUInt32LE(12 + 8 + jBuf.length + 8 + bBuf.length, 8);
  const jh = Buffer.alloc(8); jh.writeUInt32LE(jBuf.length, 0); jh.writeUInt32LE(0x4e4f534a, 4);
  const bh = Buffer.alloc(8); bh.writeUInt32LE(bBuf.length, 0); bh.writeUInt32LE(0x004e4942, 4);
  fs.writeFileSync(outPath, Buffer.concat([hdr, jh, jBuf, bh, bBuf]));
}}
const pairs = JSON.parse(process.argv[1]);
for (const [inP, outP] of pairs) {{
  const {{ json, bin }} = parseGlb(fs.readFileSync(inP));
  const parts = []; let cur = 0;
  for (const bv of (json.bufferViews || [])) {{
    const ext = bv.extensions?.EXT_meshopt_compression;
    let slice;
    if (ext) {{
      const tgt = new Uint8Array(ext.count * ext.byteStride);
      const src = new Uint8Array(bin.buffer, bin.byteOffset + (ext.byteOffset || 0), ext.byteLength);
      MeshoptDecoder.decodeGltfBuffer(tgt, ext.count, ext.byteStride, src, ext.mode, ext.filter || 'NONE');
      slice = Buffer.from(tgt);
      delete bv.extensions.EXT_meshopt_compression;
      if (Object.keys(bv.extensions).length === 0) delete bv.extensions;
    }} else {{
      const off = bv.byteOffset || 0;
      slice = bin.subarray(off, off + bv.byteLength);
    }}
    const pad = align4(cur) - cur;
    if (pad) {{ parts.push(Buffer.alloc(pad, 0)); cur += pad; }}
    bv.buffer = 0; bv.byteOffset = cur; bv.byteLength = slice.length;
    parts.push(slice); cur += slice.length;
  }}
  if (json.extensionsUsed) {{
    json.extensionsUsed = json.extensionsUsed.filter(e => e !== 'EXT_meshopt_compression');
    if (!json.extensionsUsed.length) delete json.extensionsUsed;
  }}
  if (json.extensionsRequired) {{
    json.extensionsRequired = json.extensionsRequired.filter(e => e !== 'EXT_meshopt_compression');
    if (!json.extensionsRequired.length) delete json.extensionsRequired;
  }}
  writeGlb(outP, json, Buffer.concat(parts));
}}
"""
    subprocess.run(['node', '--input-type=module', '-e', js_code, json.dumps(pairs)], check=True)


def meshopt_encode_glb(in_path: str, out_path: str) -> None:
    """Re-encode an uncompressed animation GLB with lossless EXT_meshopt_compression."""
    enc_url = 'file:///' + os.path.join(ROOT, 'node_modules', 'meshoptimizer', 'index.js').replace('\\', '/')
    js_code = f"""
import fs from 'node:fs';
import {{ createRequire }} from 'node:module';
const {{ MeshoptEncoder }} = await import('meshoptimizer');
await MeshoptEncoder.ready;
const align4 = n => (n + 3) & ~3;
function parseGlb(buf) {{
  const len = buf.readUInt32LE(8);
  let off = 12, json = null, bin = Buffer.alloc(0);
  while (off < len) {{
    const cl = buf.readUInt32LE(off), ct = buf.readUInt32LE(off + 4); off += 8;
    const d = buf.subarray(off, off + cl); off += cl;
    if (ct === 0x4e4f534a) json = JSON.parse(d.toString('utf8'));
    else if (ct === 0x004e4942) bin = Buffer.from(d);
  }}
  return {{ json, bin }};
}}
function writeGlb(outPath, json, binBuf) {{
  let jBuf = Buffer.from(JSON.stringify(json), 'utf8');
  if (jBuf.length % 4) jBuf = Buffer.concat([jBuf, Buffer.alloc(4 - (jBuf.length % 4), 0x20)]);
  const bBuf = (binBuf.length % 4) ? Buffer.concat([binBuf, Buffer.alloc(4 - (binBuf.length % 4), 0)]) : binBuf;
  const hdr = Buffer.alloc(12);
  hdr.writeUInt32LE(0x46546c67, 0); hdr.writeUInt32LE(2, 4); hdr.writeUInt32LE(12 + 8 + jBuf.length + 8 + bBuf.length, 8);
  const jh = Buffer.alloc(8); jh.writeUInt32LE(jBuf.length, 0); jh.writeUInt32LE(0x4e4f534a, 4);
  const bh = Buffer.alloc(8); bh.writeUInt32LE(bBuf.length, 0); bh.writeUInt32LE(0x004e4942, 4);
  fs.writeFileSync(outPath, Buffer.concat([hdr, jh, jBuf, bh, bBuf]));
}}
const [inP, outP] = process.argv.slice(1);
const {{ json, bin }} = parseGlb(fs.readFileSync(inP));
const rawTotal = bin.length;
const encParts = []; let encCur = 0;
const bvSpecs = json.bufferViews.map((bv, i) => ({{
  bv, i, off: bv.byteOffset || 0, len: bv.byteLength
}}));
for (const s of bvSpecs) {{
  const accs = (json.accessors || []).filter(a => a.bufferView === s.i);
  const rawU8 = new Uint8Array(bin.buffer, bin.byteOffset + s.off, s.len);
  let stride = 4;
  if (accs.length === 1) {{
    const a = accs[0];
    const cc = a.type === 'SCALAR' ? 1 : a.type === 'VEC2' ? 2 : a.type === 'VEC3' ? 3 : a.type === 'VEC4' ? 4 : 16;
    const cs = (a.componentType === 5126 || a.componentType === 5125) ? 4 : (a.componentType === 5122 || a.componentType === 5123) ? 2 : 1;
    stride = cc * cs;
  }}
  const count = Math.floor(s.len / stride);
  const canEnc = stride >= 4 && stride <= 256 && count * stride === s.len && s.len >= 64;
  const enc = canEnc
    ? Buffer.from(MeshoptEncoder.encodeGltfBuffer(rawU8, count, stride, 'ATTRIBUTES'))
    : Buffer.from(rawU8);
  const pad = align4(encCur) - encCur;
  if (pad) {{ encParts.push(Buffer.alloc(pad, 0)); encCur += pad; }}
  if (canEnc) {{
    s.bv.buffer = 1;
    s.bv.byteOffset = s.off;
    s.bv.byteLength = s.len;
    s.bv.extensions = {{
      EXT_meshopt_compression: {{
        buffer: 0, byteOffset: encCur, byteLength: enc.length,
        mode: 'ATTRIBUTES', byteStride: stride, count
      }}
    }};
  }} else {{
    s.bv.buffer = 0;
    s.bv.byteOffset = encCur;
    s.bv.byteLength = enc.length;
  }}
  encParts.push(enc);
  encCur += enc.length;
}}
const encBin = Buffer.concat(encParts);
json.buffers = [
  {{ byteLength: encBin.length }},
  {{ byteLength: rawTotal, extensions: {{ EXT_meshopt_compression: {{ fallback: true }} }} }}
];
json.extensionsUsed = ['EXT_meshopt_compression'];
json.extensionsRequired = ['EXT_meshopt_compression'];
writeGlb(outP, json, encBin);
"""
    subprocess.run(['node', '--input-type=module', '-e', js_code, in_path, out_path], check=True, cwd=ROOT)


def parse_glb(path: str):
    data = open(path, 'rb').read()
    magic, _, length = struct.unpack_from('<III', data, 0)
    assert magic == GLB_MAGIC, f'bad GLB magic: {path}'
    off = 12
    js = None
    bn = b''
    while off < length:
        clen, ctype = struct.unpack_from('<II', data, off)
        off += 8
        chunk = data[off:off + clen]
        off += clen
        if ctype == CHUNK_JSON:
            js = json.loads(chunk.decode('utf-8'))
        elif ctype == CHUNK_BIN:
            bn = chunk
    return js, bn


def read_acc(js, bn: bytes, idx: int) -> np.ndarray:
    acc = js['accessors'][idx]
    bv = js['bufferViews'][acc['bufferView']]
    dt = COMP_TYPES[acc['componentType']]
    cnt = TYPE_COUNTS[acc['type']]
    base = bv.get('byteOffset', 0) + acc.get('byteOffset', 0)
    arr = np.frombuffer(bn, dtype=dt, count=acc['count'] * cnt, offset=base).copy()
    if acc.get('normalized', False):
        if acc['componentType'] == 5122:
            arr = np.maximum(arr.astype(np.float64) / 32767.0, -1.0)
        elif acc['componentType'] == 5120:
            arr = np.maximum(arr.astype(np.float64) / 127.0, -1.0)
        elif acc['componentType'] == 5123:
            arr = arr.astype(np.float64) / 65535.0
        elif acc['componentType'] == 5121:
            arr = arr.astype(np.float64) / 255.0
    return arr.reshape(acc['count'], cnt) if cnt > 1 else arr


def write_glb_with_tracks(out_path: str, js: dict, orig_bn: bytes, tracks: dict, dur: float) -> None:
    """
    Write an uncompressed GLB preserving exact nodes/skins/meshes/IBMs from `js`
    and replacing animation[0] channels/samplers with `tracks`.
    """
    # Collect non-animation bufferViews referenced by skins/meshes (IBMs etc.)
    used_bvs: set[int] = set()
    anim_acc_set: set[int] = set()
    for ch in js['animations'][0]['channels']:
        sp = js['animations'][0]['samplers'][ch['sampler']]
        anim_acc_set.add(sp['input'])
        anim_acc_set.add(sp['output'])
    for ai, acc in enumerate(js['accessors']):
        if ai not in anim_acc_set and 'bufferView' in acc:
            used_bvs.add(acc['bufferView'])

    parts: list[bytes] = []
    bvs: list[dict] = []
    accs: list[dict] = []
    cur = 0

    def add_bv(buf: bytes) -> int:
        nonlocal cur
        pad = align4(cur) - cur
        if pad:
            parts.append(b'\x00' * pad)
            cur += pad
        bv_idx = len(bvs)
        bvs.append({'buffer': 0, 'byteOffset': cur, 'byteLength': len(buf)})
        parts.append(buf)
        cur += len(buf)
        return bv_idx

    def add_acc(bv_idx: int, comp_type: int, count: int, typ: str, mn=None, mx=None) -> int:
        a = {'bufferView': bv_idx, 'componentType': comp_type, 'count': int(count), 'type': typ}
        if mn is not None:
            a['min'] = [float(x) for x in mn]
        if mx is not None:
            a['max'] = [float(x) for x in mx]
        accs.append(a)
        return len(accs) - 1

    # Remap preserved non-animation bufferViews & accessors
    old_bv_to_new: dict[int, int] = {}
    for obi in sorted(used_bvs):
        obv = js['bufferViews'][obi]
        off = obv.get('byteOffset', 0)
        buf = orig_bn[off:off + obv['byteLength']]
        old_bv_to_new[obi] = add_bv(buf)

    old_acc_to_new: dict[int, int] = {}
    for oai, oa in enumerate(js['accessors']):
        if oai in anim_acc_set:
            continue
        na = dict(oa)
        na['bufferView'] = old_bv_to_new[oa['bufferView']]
        old_acc_to_new[oai] = len(accs)
        accs.append(na)

    out_js = json.loads(json.dumps(js))
    for sk in out_js.get('skins', []):
        if 'inverseBindMatrices' in sk:
            sk['inverseBindMatrices'] = old_acc_to_new[sk['inverseBindMatrices']]
    for mesh in out_js.get('meshes', []):
        for prim in mesh.get('primitives', []):
            if 'indices' in prim:
                prim['indices'] = old_acc_to_new[prim['indices']]
            for k, v in list(prim.get('attributes', {}).items()):
                prim['attributes'][k] = old_acc_to_new[v]

    name_to_node = {n.get('name', ''): i for i, n in enumerate(out_js['nodes'])}
    channels = []
    samplers = []
    # Preserve deterministic order; share identical time arrays
    time_acc_cache: dict[bytes, int] = {}
    for (bname, pth), (ts, vs) in sorted(tracks.items()):
        if bname not in name_to_node:
            continue
        t_arr = np.asarray(ts, dtype=np.float32)
        t_bytes = t_arr.tobytes()
        if t_bytes not in time_acc_cache:
            time_acc_cache[t_bytes] = add_acc(
                add_bv(t_bytes), 5126, len(t_arr), 'SCALAR', [t_arr.min()], [t_arr.max()]
            )
        t_acc = time_acc_cache[t_bytes]
        v_arr = np.asarray(vs, dtype=np.float32)
        if pth == 'rotation':
            # Enforce unit length + hemisphere continuity for clean slerp
            norms = np.maximum(np.linalg.norm(v_arr, axis=1, keepdims=True), 1e-12)
            v_arr = v_arr / norms
            for i in range(1, len(v_arr)):
                if float(np.dot(v_arr[i - 1], v_arr[i])) < 0.0:
                    v_arr[i] = -v_arr[i]
            typ = 'VEC4'
        else:
            typ = 'VEC3'
        v_acc = add_acc(add_bv(v_arr.tobytes()), 5126, len(v_arr), typ)
        samp_idx = len(samplers)
        samplers.append({'input': t_acc, 'output': v_acc, 'interpolation': 'LINEAR'})
        channels.append({'sampler': samp_idx, 'target': {'node': name_to_node[bname], 'path': pth}})

    out_js['animations'] = [{
        'name': js['animations'][0].get('name', 'Action'),
        'channels': channels,
        'samplers': samplers,
    }]
    out_js['bufferViews'] = bvs
    out_js['accessors'] = accs
    out_js['buffers'] = [{'byteLength': cur}]
    out_js.pop('extensionsUsed', None)
    out_js.pop('extensionsRequired', None)
    out_js['asset'] = {
        'version': '2.0',
        'generator': 'gearwright/scripts/repair-animations.py',
    }

    j_bytes = json.dumps(out_js, separators=(',', ':')).encode('utf-8')
    j_pad = align4(len(j_bytes)) - len(j_bytes)
    if j_pad:
        j_bytes += b' ' * j_pad
    b_bytes = b''.join(parts)
    b_pad = align4(len(b_bytes)) - len(b_bytes)
    if b_pad:
        b_bytes += b'\x00' * b_pad
    total = 12 + 8 + len(j_bytes) + 8 + len(b_bytes)
    with open(out_path, 'wb') as f:
        f.write(struct.pack('<III', GLB_MAGIC, 2, total))
        f.write(struct.pack('<II', len(j_bytes), CHUNK_JSON))
        f.write(j_bytes)
        f.write(struct.pack('<II', len(b_bytes), CHUNK_BIN))
        f.write(b_bytes)


# ── Quaternion & FK helpers ──────────────────────────────────────────────────────────────────────
def slerp(q0: np.ndarray, q1: np.ndarray, u: float) -> np.ndarray:
    d = float(np.dot(q0, q1))
    if d < 0.0:
        q1 = -q1
        d = -d
    if d > 0.999995:
        q = (1.0 - u) * q0 + u * q1
        return q / max(float(np.linalg.norm(q)), 1e-12)
    theta = float(np.arccos(np.clip(d, -1.0, 1.0)))
    st = float(np.sin(theta))
    return (np.sin((1.0 - u) * theta) * q0 + np.sin(u * theta) * q1) / st


def q_mul(a: np.ndarray, b: np.ndarray) -> np.ndarray:
    ax, ay, az, aw = a
    bx, by, bz, bw = b
    return np.array([
        aw * bx + ax * bw + ay * bz - az * by,
        aw * by - ax * bz + ay * bw + az * bx,
        aw * bz + ax * by - ay * bx + az * bw,
        aw * bw - ax * bx - ay * by - az * bz,
    ], dtype=np.float64)


def q_conj(q: np.ndarray) -> np.ndarray:
    return np.array([-q[0], -q[1], -q[2], q[3]], dtype=np.float64)


def q_ang_deg(q0: np.ndarray, q1: np.ndarray) -> float:
    return float(np.degrees(2.0 * np.arccos(np.clip(abs(float(np.dot(q0, q1))), 0.0, 1.0))))


def mirror_quat_local(q: np.ndarray) -> np.ndarray:
    """Exact sagittal mirror on Mesh2Motion rig (verified 0.00 deg rest error across all L/R pairs)."""
    return np.array([q[0], -q[1], -q[2], q[3]], dtype=np.float64)


def mirror_pelvis_trans(v: np.ndarray) -> np.ndarray:
    """Sagittal mirror of pelvis translation in root space (`root` rotates X=-90°, so X is lateral)."""
    return np.array([-v[0], v[1], v[2]], dtype=np.float64)


def load_tracks(path: str):
    js, bn = parse_glb(path)
    anim = js['animations'][0]
    tracks: dict[tuple[str, str], tuple[np.ndarray, np.ndarray]] = {}
    dur = 0.0
    for ch in anim['channels']:
        nm = js['nodes'][ch['target']['node']]['name']
        pth = ch['target']['path']
        sp = anim['samplers'][ch['sampler']]
        ts = read_acc(js, bn, sp['input']).astype(np.float64)
        vs = read_acc(js, bn, sp['output']).astype(np.float64)
        if pth == 'rotation':
            vs /= np.maximum(np.linalg.norm(vs, axis=1, keepdims=True), 1e-12)
        dur = max(dur, float(ts[-1]))
        tracks[(nm, pth)] = (ts, vs)
    return js, bn, tracks, dur


def sample_track(tracks, nm: str, pth: str, t: float, dur: float, periodic: bool = False) -> np.ndarray:
    ts, vs = tracks[(nm, pth)]
    if periodic and dur > 1e-9:
        t = t % dur
    if t <= ts[0]:
        return vs[0].copy()
    if t >= ts[-1]:
        return vs[-1].copy()
    i = int(np.searchsorted(ts, t, side='right')) - 1
    u = float((t - ts[i]) / max(ts[i + 1] - ts[i], 1e-12))
    if pth == 'rotation':
        return slerp(vs[i], vs[i + 1], u)
    return (1.0 - u) * vs[i] + u * vs[i + 1]


def sample_ring_track(ts: np.ndarray, vs: np.ndarray, pth: str, phase_01: float) -> np.ndarray:
    """
    Sample a uniform periodic ring of N samples covering [0, 1) (with NO duplicate endpoint).
    """
    N = len(vs)
    f = (phase_01 % 1.0) * N
    i0 = int(np.floor(f)) % N
    i1 = (i0 + 1) % N
    u = float(f - np.floor(f))
    if pth == 'rotation':
        return slerp(vs[i0], vs[i1], u)
    return (1.0 - u) * vs[i0] + u * vs[i1]


class RigFK:
    def __init__(self, op_glb_path: str):
        js, _ = parse_glb(op_glb_path)
        self.nodes = js['nodes']
        self.bidx = {n.get('name', ''): i for i, n in enumerate(self.nodes)}
        self.parents = {c: i for i, n in enumerate(self.nodes) for c in n.get('children', [])}
        self.rest = [
            (
                np.array(n.get('translation', [0, 0, 0]), dtype=np.float64),
                np.array(n.get('rotation', [0, 0, 0, 1]), dtype=np.float64),
                np.array(n.get('scale', [1, 1, 1]), dtype=np.float64),
            )
            for n in self.nodes
        ]

    def fk(self, tracks, t: float, dur: float):
        n = len(self.nodes)
        world: list[np.ndarray | None] = [None] * n

        def get(i: int) -> np.ndarray:
            if world[i] is not None:
                return world[i]
            nm = self.nodes[i].get('name', '')
            bt, bq, bs = self.rest[i]
            tr = sample_track(tracks, nm, 'translation', t, dur) if (nm, 'translation') in tracks else bt
            qr = sample_track(tracks, nm, 'rotation', t, dur) if (nm, 'rotation') in tracks else bq
            sr = sample_track(tracks, nm, 'scale', t, dur) if (nm, 'scale') in tracks else bs
            m = np.eye(4, dtype=np.float64)
            m[:3, :3] = R.from_quat(qr).as_matrix() @ np.diag(sr)
            m[:3, 3] = tr
            if i in self.parents:
                m = get(self.parents[i]) @ m
            world[i] = m
            return m

        for i in range(n):
            get(i)
        return world

    def metrics(self, tracks, dur: float, n_samples: int = 200) -> dict:
        py = np.empty(n_samples)
        bl = np.empty(n_samples)
        br = np.empty(n_samples)
        fl = np.empty((n_samples, 3))
        fr = np.empty((n_samples, 3))
        ip, ibl, ibr, ifl, ifr = (
            self.bidx['pelvis'], self.bidx['ball_l'], self.bidx['ball_r'],
            self.bidx['foot_l'], self.bidx['foot_r'],
        )
        for k in range(n_samples):
            t = dur * k / n_samples
            w = self.fk(tracks, t, dur)
            py[k] = w[ip][1, 3]
            bl[k] = w[ibl][1, 3]
            br[k] = w[ibr][1, 3]
            fl[k] = w[ifl][:3, 3]
            fr[k] = w[ifr][:3, 3]

        w0 = self.fk(tracks, 0.0, dur)
        w1 = self.fk(tracks, dur, dur)

        def rot_seam(bone: str) -> float:
            if (bone, 'rotation') not in tracks:
                return 0.0
            return q_ang_deg(
                sample_track(tracks, bone, 'rotation', 0.0, dur),
                sample_track(tracks, bone, 'rotation', dur, dur),
            )

        l_thr = max(float(bl.min()) + 0.025, 0.035)
        r_thr = max(float(br.min()) + 0.025, 0.035)
        l_con = bl <= l_thr
        r_con = br <= r_thr

        def find_strike(con: np.ndarray, ys: np.ndarray) -> float:
            for i in range(n_samples):
                if con[i] and not con[(i - 1) % n_samples]:
                    return i / n_samples
            return int(np.argmin(ys)) / n_samples

        ls = find_strike(l_con, bl)
        rs = find_strike(r_con, br)
        split_lr = (rs - ls) % 1.0

        return {
            'dur': dur,
            'pel_min': float(py.min()),
            'pel_max': float(py.max()),
            'pel_rng': float(np.ptp(py)),
            'pel_y_seam': float(w1[ip][1, 3] - w0[ip][1, 3]),
            'pel_t_seam': float(np.linalg.norm(w1[ip][:3, 3] - w0[ip][:3, 3])),
            'pel_r_seam': rot_seam('pelvis'),
            'fl_seam': float(np.linalg.norm(w1[ifl][:3, 3] - w0[ifl][:3, 3])),
            'fr_seam': float(np.linalg.norm(w1[ifr][:3, 3] - w0[ifr][:3, 3])),
            'thl_seam': rot_seam('thigh_l'),
            'cal_seam': rot_seam('calf_l'),
            'thr_seam': rot_seam('thigh_r'),
            'car_seam': rot_seam('calf_r'),
            'ball_l_min': float(bl.min()),
            'ball_l_max': float(bl.max()),
            'ball_r_min': float(br.min()),
            'ball_r_max': float(br.max()),
            'l_strike': ls,
            'r_strike': rs,
            'split_l': float(split_lr),
            'split_r': float(1.0 - split_lr),
        }


# ── Clip repair transforms ───────────────────────────────────────────────────────────────────────
def find_left_strike_phase(rig: RigFK, tracks, dur: float, n_samples: int = 240) -> float:
    """Find normalized phase [0, 1) where ball_l.y transitions downward into ground contact."""
    bl = np.empty(n_samples)
    ibl = rig.bidx['ball_l']
    for k in range(n_samples):
        w = rig.fk(tracks, dur * k / n_samples, dur)
        bl[k] = w[ibl][1, 3]
    thr = max(float(bl.min()) + 0.025, 0.035)
    con = bl <= thr
    # Find falling edge into contact
    for i in range(n_samples):
        if con[i] and not con[(i - 1) % n_samples]:
            return i / n_samples
    return int(np.argmin(bl)) / n_samples


def rotate_phase_periodic(tracks: dict, dur: float, shift_phase: float, n_out: int) -> dict:
    """
    Rotate a closed periodic clip so normalized phase `shift_phase` becomes `t = 0.0`.
    Constant (2-key, zero-spread) tracks remain compact 2-key tracks.
    """
    ts_out = np.linspace(0.0, dur, n_out + 1, dtype=np.float64)
    new_tracks = {}
    for (nm, pth), (ts, vs) in tracks.items():
        if len(vs) <= 2 and float(np.max(np.ptp(vs, axis=0))) < 1e-6:
            new_tracks[(nm, pth)] = (np.array([0.0, dur], dtype=np.float64), np.vstack([vs[0], vs[0]]))
            continue
        out_vs = np.empty((n_out + 1, vs.shape[1]), dtype=np.float64)
        for k in range(n_out):
            f = (shift_phase + k / n_out) % 1.0
            out_vs[k] = sample_track(tracks, nm, pth, f * dur, dur, periodic=True)
        out_vs[n_out] = out_vs[0].copy()
        new_tracks[(nm, pth)] = (ts_out.copy(), out_vs)
    return new_tracks


def close_seam_periodic(tracks: dict, dur: float, n_out: int | None = None) -> dict:
    """
    Close minor loop seams on a periodic clip with smooth linear/cosine distribution
    across the cycle so `v[0] == v[-1]` with zero jerk spike.
    """
    new_tracks = {}
    for (nm, pth), (ts, vs) in tracks.items():
        if len(vs) <= 2:
            if float(np.max(np.ptp(vs, axis=0))) < 1e-6:
                new_tracks[(nm, pth)] = (np.array([0.0, dur]), np.vstack([vs[0], vs[0]]))
                continue
        N = n_out if n_out is not None else max(len(ts) - 1, 20)
        ts_u = np.linspace(0.0, dur, N + 1, dtype=np.float64)
        vals = np.array([sample_track(tracks, nm, pth, float(t), dur) for t in ts_u], dtype=np.float64)
        if pth == 'rotation':
            # Hemisphere continuity
            for i in range(1, len(vals)):
                if float(np.dot(vals[i - 1], vals[i])) < 0.0:
                    vals[i] = -vals[i]
            # Delta q_err from end back to start
            q_start = vals[0]
            q_end = vals[-1]
            if float(np.dot(q_start, q_end)) < 0.0:
                q_end = -q_end
            q_mid = slerp(q_end, q_start, 0.5)
            # Distribute correction smoothly: -half_err at t=0, +half_err at t=dur (cosine-ramped)
            dq_s = q_mul(q_mid, q_conj(q_start))
            dq_e = q_mul(q_mid, q_conj(q_end))
            rv_s = R.from_quat(dq_s).as_rotvec()
            rv_e = R.from_quat(dq_e).as_rotvec()
            for i in range(N + 1):
                u = i / N
                # Smooth bias from rv_s (u=0) -> 0 (u=0.5) -> rv_e (u=1)
                w = 1.0 - 2.0 * u
                rv = rv_s * w if w >= 0 else rv_e * (-w)
                q_corr = R.from_rotvec(rv).as_quat()
                vals[i] = q_mul(q_corr, vals[i])
                vals[i] /= max(float(np.linalg.norm(vals[i])), 1e-12)
            vals[-1] = vals[0].copy()
        else:
            err = vals[-1] - vals[0]
            for i in range(N + 1):
                u = i / N
                vals[i] = vals[i] + err * (0.5 - u)
            vals[-1] = vals[0].copy()
        new_tracks[(nm, pth)] = (ts_u, vals)
    return new_tracks


def clamp_ground_clearance(rig: RigFK, tracks: dict, dur: float, min_ball_y: float = 0.002, smooth_sigma: float = 1.2) -> dict:
    """Apply a smooth periodic pelvis.Z (world Y in root space) lift so min(ballL.y, ballR.y) >= min_ball_y."""
    ts, pvs = tracks[('pelvis', 'translation')]
    N = len(ts) - 1
    need = np.zeros(N, dtype=np.float64)
    ibl, ibr = rig.bidx['ball_l'], rig.bidx['ball_r']
    # Check dense sub-intervals too so slerp between keys never dips below ground
    sub = 6
    for k in range(N):
        worst = float('inf')
        for s in range(sub):
            t = dur * (k + s / sub) / N
            w = rig.fk(tracks, t, dur)
            worst = min(worst, float(w[ibl][1, 3]), float(w[ibr][1, 3]))
        if worst < min_ball_y:
            need[k] = min_ball_y - worst
    if float(need.max()) <= 1e-5:
        return tracks
    # Periodic Gaussian smoothing, then exact floor enforcement so min_ball_y is strictly met
    lift = gaussian_filter1d(need, sigma=smooth_sigma, mode='wrap')
    lift = np.maximum(lift, need)
    # Also do a tiny pass using lift directly + safety margin
    new_pvs = pvs.copy()
    for k in range(N):
        # pelvis parent is `root` (localQ = Rx(-90°)), so root local +Z == world +Y
        new_pvs[k, 2] += lift[k]
    new_pvs[N] = new_pvs[0].copy()
    out = dict(tracks)
    out[('pelvis', 'translation')] = (ts.copy(), new_pvs)

    # Re-verify dense mid-keyframe clearance and bump globally by tiny epsilon if any sub-sample dips
    worst_all = float('inf')
    dense = max(240, N * 8)
    for k in range(dense):
        w = rig.fk(out, dur * k / dense, dur)
        worst_all = min(worst_all, float(w[ibl][1, 3]), float(w[ibr][1, 3]))
    if worst_all < min_ball_y:
        bump = (min_ball_y - worst_all) + 0.0005
        new_pvs[:, 2] += bump
        out[('pelvis', 'translation')] = (ts.copy(), new_pvs)
    return out


def repair_sprint(rig: RigFK, tracks: dict, dur: float) -> tuple[dict, float]:
    """
    `sprint.glb` originally has 20 frames at 24 fps (t=0..19/24=0.7917s) missing the closing
    frame 20, with L[0..19] complete & clean (ballL heel kick 0.396 m, crisp stance) while R
    is truncated/offset by ~1-2 frames (ballR heel kick only 0.264 m, thigh_r 10.9° seam,
    calf_r 17.5° seam, split 0.58/0.42).

    Repair:
    - Treat the 20 authored samples as a true periodic ring of period `T = 20/24 = 0.8333 s`.
    - For paired L/R bones: drive L directly from the clean, complete left ring (closed
      smoothly if any tiny seam exists) and generate R as the exact sagittal mirror at
      `phase + 0.5`!
    - For center bones (`pelvis`, `spine_*`, `neck_01`, `head`): symmetrize each sample with
      its exact sagittal mirror at `phase + 0.5`!
    - Resample periodically to 40 intervals (41 keys) for silky slerp arcs, lift pelvis Y
      minimally so `min(ballL.y, ballR.y) >= 0.002 m` everywhere, and rotate phase so
      `t = 0.0` is left foot strike.
    """
    # Step 1: Build clean 20-sample uniform rings (N_ring = 20, period = 20/24 = 0.8333s)
    # Check pelvis translation count (20 frames, dt=1/24)
    p_ts, _ = tracks[('pelvis', 'translation')]
    N_ring = len(p_ts)
    new_dur = float(N_ring / 24.0)

    def to_ring(nm: str, pth: str) -> np.ndarray:
        ts, vs = tracks[(nm, pth)]
        if len(ts) == N_ring:
            return vs.copy()
        out = np.empty((N_ring, vs.shape[1]), dtype=np.float64)
        for k in range(N_ring):
            t = dur * k / max(N_ring - 1, 1)
            out[k] = sample_track(tracks, nm, pth, t, dur)
        return out

    N_out = 40
    ts_out = np.linspace(0.0, new_dur, N_out + 1, dtype=np.float64)
    sym_tracks: dict[tuple[str, str], tuple[np.ndarray, np.ndarray]] = {}

    # Track set of paired bones already written
    written: set[tuple[str, str]] = set()

    # Center bones: average first half and mirrored second half for exact half-cycle symmetry
    for b in CENTER_BONES:
        for pth in ('translation', 'rotation'):
            if (b, pth) not in tracks:
                continue
            ts, vs = tracks[(b, pth)]
            if len(vs) <= 2 and float(np.max(np.ptp(vs, axis=0))) < 1e-6:
                sym_tracks[(b, pth)] = (np.array([0.0, new_dur]), np.vstack([vs[0], vs[0]]))
                written.add((b, pth))
                continue
            ring = to_ring(b, pth)
            out_vs = np.empty((N_out + 1, ring.shape[1]), dtype=np.float64)
            for k in range(N_out):
                f = k / N_out
                v_a = sample_ring_track(ts, ring, pth, f)
                v_b = sample_ring_track(ts, ring, pth, f + 0.5)
                if pth == 'rotation':
                    out_vs[k] = slerp(v_a, mirror_quat_local(v_b), 0.5)
                else:
                    # Pelvis translation: mirror X, keep Y (depth) and Z (world Y height)
                    out_vs[k] = 0.5 * (v_a + mirror_pelvis_trans(v_b))
            out_vs[N_out] = out_vs[0].copy()
            sym_tracks[(b, pth)] = (ts_out.copy(), out_vs)
            written.add((b, pth))

    # Paired L/R bones: clean complete L ring -> R = mirror(L @ phase + 0.5)
    # Wait: for upper-body arm swing check L vs R heel/swing quality: keep exact L source
    # so both arms & legs match L's full stride & heel kick (0.396 m!).
    for base in PAIRED_BASES:
        bl, br = f'{base}_l', f'{base}_r'
        for pth in ('translation', 'rotation'):
            if (bl, pth) not in tracks and (br, pth) not in tracks:
                continue
            ts, vs = tracks[(bl, pth)]
            if len(vs) <= 2 and float(np.max(np.ptp(vs, axis=0))) < 1e-6:
                sym_tracks[(bl, pth)] = (np.array([0.0, new_dur]), np.vstack([vs[0], vs[0]]))
                if (br, pth) in tracks:
                    vr = tracks[(br, pth)][1][0]
                    sym_tracks[(br, pth)] = (np.array([0.0, new_dur]), np.vstack([vr, vr]))
                written.add((bl, pth))
                written.add((br, pth))
                continue
            ring_l = to_ring(bl, pth)
            out_l = np.empty((N_out + 1, ring_l.shape[1]), dtype=np.float64)
            out_r = np.empty((N_out + 1, ring_l.shape[1]), dtype=np.float64)
            for k in range(N_out):
                f = k / N_out
                ql = sample_ring_track(ts, ring_l, pth, f)
                ql_half = sample_ring_track(ts, ring_l, pth, f + 0.5)
                out_l[k] = ql
                out_r[k] = mirror_quat_local(ql_half) if pth == 'rotation' else mirror_pelvis_trans(ql_half)
            out_l[N_out] = out_l[0].copy()
            out_r[N_out] = out_r[0].copy()
            sym_tracks[(bl, pth)] = (ts_out.copy(), out_l)
            sym_tracks[(br, pth)] = (ts_out.copy(), out_r)
            written.add((bl, pth))
            written.add((br, pth))

    # Any remaining tracks (e.g., constant scale or root): keep compactly closed
    for (nm, pth), (ts, vs) in tracks.items():
        if (nm, pth) in written:
            continue
        if len(vs) <= 2 and float(np.max(np.ptp(vs, axis=0))) < 1e-6:
            sym_tracks[(nm, pth)] = (np.array([0.0, new_dur]), np.vstack([vs[0], vs[0]]))
        else:
            out_vs = np.array([sample_track(tracks, nm, pth, dur * k / N_out, dur) for k in range(N_out)] + [vs[0]])
            out_vs[N_out] = out_vs[0].copy()
            sym_tracks[(nm, pth)] = (ts_out.copy(), out_vs)

    # Phase-align t = 0.0 to left foot strike, then guarantee strict positive ground clearance
    l_strike = find_left_strike_phase(rig, sym_tracks, new_dur)
    sym_tracks = rotate_phase_periodic(sym_tracks, new_dur, l_strike, n_out=N_out)
    sym_tracks = clamp_ground_clearance(rig, sym_tracks, new_dur, min_ball_y=0.003, smooth_sigma=1.5)
    return sym_tracks, new_dur


def repair_jog(rig: RigFK, tracks: dict, dur: float, target_bounce: float = 0.124) -> tuple[dict, float]:
    """
    `jog.glb` is already clean/symmetric with 0.000 m seam, but has excessive 0.242 m pelvis
    vertical bob (0.701..0.946). Compress the flight peak smoothly to `~0.120 m` range while
    keeping stance feet planted on the ground (`ball.y >= 0.005 m`, no float or penetration).
    """
    out = close_seam_periodic(tracks, dur, n_out=56)
    ts, pvs = out[('pelvis', 'translation')]
    N = len(ts) - 1

    # Measure raw pelvis world Y (= pvs[:, 2] since root Rx=-90°) and min foot ball Y
    ibl, ibr = rig.bidx['ball_l'], rig.bidx['ball_r']
    ip = rig.bidx['pelvis']
    raw_py = np.empty(N, dtype=np.float64)
    raw_bmin = np.empty(N, dtype=np.float64)
    for k in range(N):
        w = rig.fk(out, dur * k / N, dur)
        raw_py[k] = w[ip][1, 3]
        raw_bmin[k] = min(float(w[ibl][1, 3]), float(w[ibr][1, 3]))

    y_min = float(raw_py.min())
    y_max_target = y_min + target_bounce
    raw_rng = max(float(raw_py.max()) - y_min, 1e-6)
    scale = target_bounce / raw_rng
    desired_py = y_min + (raw_py - y_min) * scale

    min_floor = 0.015 - raw_bmin
    final_py = np.maximum(desired_py, raw_py + min_floor)
    final_py = gaussian_filter1d(final_py, sigma=0.6, mode='wrap')
    final_py = np.maximum(final_py, raw_py + (0.010 - raw_bmin))
    # Enforce half-cycle symmetry on delta so L & R heel kicks match
    delta_y = final_py - raw_py
    half = N // 2
    delta_y = 0.5 * (delta_y + np.roll(delta_y, -half))
    final_py = np.minimum(raw_py + delta_y, y_max_target)
    final_py = np.maximum(final_py, raw_py + (0.008 - raw_bmin))
    delta_y = final_py - raw_py

    # Apply delta in pelvis translation local Z (world Y)
    new_pvs = pvs.copy()
    new_pvs[:N, 2] += delta_y
    new_pvs[N] = new_pvs[0].copy()
    out[('pelvis', 'translation')] = (ts.copy(), new_pvs)

    # Phase-align t = 0.0 to left foot strike, then guarantee zero mid-keyframe ground dip
    l_strike = find_left_strike_phase(rig, out, dur)
    out = rotate_phase_periodic(out, dur, l_strike, n_out=N)
    out = clamp_ground_clearance(rig, out, dur, min_ball_y=0.005, smooth_sigma=1.0)
    return out, dur


def repair_walk(rig: RigFK, tracks: dict, dur: float) -> tuple[dict, float]:
    """
    `walk.glb`: close minor loop seam (`thigh_r 6.0°`, `calf_r 7.3°`, `footR 3.2 cm`, `pelY +0.68 cm`)
    smoothly to 0.000, verify ground clearance, and phase-align `t = 0.0` to left foot strike.
    """
    N_out = 40
    out = close_seam_periodic(tracks, dur, n_out=N_out)
    out = clamp_ground_clearance(rig, out, dur, min_ball_y=0.005, smooth_sigma=1.0)
    l_strike = find_left_strike_phase(rig, out, dur)
    out = rotate_phase_periodic(out, dur, l_strike, n_out=N_out)
    return out, dur


def fmt_row(label: str, m: dict) -> str:
    return (
        f'{label:22s} dur={m["dur"]:.3f}s '
        f'pelY=[{m["pel_min"]:.3f},{m["pel_max"]:.3f}](rng={m["pel_rng"]:.3f}) '
        f'seam(pelY={m["pel_y_seam"]*100:+.2f}cm fL={m["fl_seam"]*100:.2f}cm fR={m["fr_seam"]*100:.2f}cm '
        f'thR={m["thr_seam"]:.1f}d caR={m["car_seam"]:.1f}d pelR={m["pel_r_seam"]:.1f}d) '
        f'split={m["split_l"]:.2f}/{m["split_r"]:.2f} '
        f'heel(L={m["ball_l_max"]:.3f},R={m["ball_r_max"]:.3f}) '
        f'minBall=({m["ball_l_min"]:+.3f},{m["ball_r_min"]:+.3f}) '
        f'Lstr={m["l_strike"]:.2f}'
    )


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--backup-dir', default='', help='Backup original modified GLBs here before overwriting')
    ap.add_argument('--dry-run', action='store_true', help='Compute & report metrics without overwriting GLBs')
    ap.add_argument('--report-only', action='store_true', help='Only report FK diagnostics on all locomotion clips')
    args = ap.parse_args()

    with tempfile.TemporaryDirectory() as tmp:
        dec_op = os.path.join(tmp, 'operator.glb')
        pairs = [(OP_GLB, dec_op)]
        dec_map = {}
        for fn in INSPECT_CLIPS:
            src = os.path.join(ANIM_DIR, fn)
            dst = os.path.join(tmp, fn)
            pairs.append((src, dst))
            dec_map[fn] = dst
        meshopt_decode_batch(pairs)

        rig = RigFK(dec_op)

        print('=== BEFORE (decoded directly from assets/characters/animations/*.glb) ===')
        before_m = {}
        for fn in INSPECT_CLIPS:
            _, _, trk, dur = load_tracks(dec_map[fn])
            m = rig.metrics(trk, dur)
            before_m[fn] = m
            print(fmt_row(fn, m))

        if args.report_only:
            return

        repairs = {
            'sprint.glb': repair_sprint,
            'jog.glb': repair_jog,
            'walk.glb': repair_walk,
        }

        if args.backup_dir and not args.dry_run:
            os.makedirs(args.backup_dir, exist_ok=True)

        print('\n=== APPLYING REPAIRS ===')
        out_uncomp = {}
        for fn, fn_repair in repairs.items():
            src_glb = os.path.join(ANIM_DIR, fn)
            js, bn, trk, dur = load_tracks(dec_map[fn])
            new_trk, new_dur = fn_repair(rig, trk, dur)
            raw_out = os.path.join(tmp, f'repaired_{fn}')
            write_glb_with_tracks(raw_out, js, bn, new_trk, new_dur)
            out_uncomp[fn] = raw_out

            if not args.dry_run:
                if args.backup_dir:
                    bkp = os.path.join(args.backup_dir, fn)
                    if not os.path.exists(bkp):
                        shutil.copy2(src_glb, bkp)
                        print(f'  [backup] {src_glb} -> {bkp}')
                enc_out = os.path.join(tmp, f'enc_{fn}')
                meshopt_encode_glb(raw_out, enc_out)
                shutil.copy2(enc_out, src_glb)
                print(f'  [wrote]  {src_glb} ({os.path.getsize(src_glb):,} B, meshopt-compressed)')

        # Re-decode the ACTUAL saved GLBs (or dry-run raw outputs) to verify end-to-end!
        print('\n=== AFTER (re-decoded from saved GLBs!) ===')
        verify_pairs = []
        verify_map = {}
        for fn in repairs:
            if args.dry_run:
                verify_map[fn] = out_uncomp[fn]
            else:
                v_dst = os.path.join(tmp, f'verify_{fn}')
                verify_pairs.append((os.path.join(ANIM_DIR, fn), v_dst))
                verify_map[fn] = v_dst
        if verify_pairs:
            meshopt_decode_batch(verify_pairs)

        for fn in repairs:
            _, _, trk, dur = load_tracks(verify_map[fn])
            m = rig.metrics(trk, dur)
            print(fmt_row(f'{fn} (AFTER)', m))


if __name__ == '__main__':
    main()
