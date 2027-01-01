#!/usr/bin/env python3
"""
Reproducible repair & PUBG-grade PBR enhancement pipeline for `assets/characters/operator.glb`.

Starts from the lossless 2048x2048 CC0 base committed in `42faccb:assets/characters/operator.glb`
(exact 66-bone Mesh2Motion skeleton, 19,462 tris, 1.800 m height, CC0 1.0 Universal provenance)
and performs four surgical upgrades:

1. Armpit bat-wing repair:
   Removes the 55 catastrophically stretched armpit cross-bridge triangles (maxEdge 0.224 m)
   created during the A-pose -> T-pose lift and cleanly caps both torso wall and bicep underside
   along the exact directed boundary half-edges so the mesh stays 100% watertight
   (boundary=0, non-manifold=0, zero stretched webbing).
2. Articulated finger skinning & tightened armor weights:
   Activates all 30 deforming finger phalange bones (`thumb/index/middle/ring/pinky_01..03_l/r`)
   mapped to the sculpted thumb lobe and 4 finger scallops on both hands; reduces Laplacian
   diffusion from 14 -> 4 iterations so armor plates/gauntlets/pauldrons stay crisp; removes
   `neck_01` bleed on shoulder pauldrons and blends inner pauldron hinges cleanly between
   `clavicle` and `upperarm` so raising the arm never tears the shoulder seam apart.
3. Procedural 3D-aware PUBG-grade PBR textures (1024x1024):
   Rasterizes mesh triangles into UV space to bake real crevice/cavity AO (mean ~205-220, dark in
   armpits, neck, crotch, under-pauldron, panel seams, and UV island borders), brushed gunmetal
   armor grain + micro-scratches + edge wear + rivets/panel seams, ripstop/cordura weave on
   tactical fabric & gloves, lifted readable charcoal/slate albedo (taming blown-out neon orange
   shoulder bevels into satin anodized burnt-amber), strong fabric-vs-metal roughness/metalness
   contrast, and a true high-variance tangent-space normal map.
4. Lossless glTF packaging:
   Explicitly binds `occlusionTexture` to the packed ORM map (`index: 1`), stores `normal` and
   `orm` as lossless PNG (`image/png`) and `diffuse` as high-quality 4:4:4 JPEG (q=90), keeping
   the final GLB compact (~2-2.8 MB) with zero quantization artifacts on normals or ORM channels.

Usage:
  python scripts/rebuild-operator.py
  python scripts/rebuild-operator.py --out assets/characters/operator.glb
"""

import argparse
import hashlib
import io
import json
import os
import struct
import subprocess
import numpy as np
from PIL import Image
from scipy import ndimage

GLB_MAGIC = 0x46546C67
CHUNK_JSON = 0x4E4F534A
CHUNK_BIN = 0x004E4942
TEX_SIZE = 1024


# ── GLB I/O ──────────────────────────────────────────────────────────────────────────────────────
def parse_glb(data: bytes):
    magic, version, total = struct.unpack_from('<III', data, 0)
    if magic != GLB_MAGIC or version != 2:
        raise ValueError(f'Invalid GLB header magic=0x{magic:x} version={version}')
    off = 12
    js = None
    bn = b''
    while off < len(data):
        clen, ctype = struct.unpack_from('<II', data, off)
        chunk = data[off + 8 : off + 8 + clen]
        if ctype == CHUNK_JSON:
            js = json.loads(chunk.decode('utf-8'))
        elif ctype == CHUNK_BIN:
            bn = chunk
        off += 8 + clen
    return js, bn


def align4(n: int) -> int:
    return (n + 3) & ~3


def write_glb(path: str, js: dict, bin_parts: list[bytes]):
    chunks = []
    cur = 0
    for p in bin_parts:
        chunks.append(p)
        pad = align4(len(p)) - len(p)
        if pad:
            chunks.append(b'\x00' * pad)
        cur += len(p) + pad
    bn = b''.join(chunks)
    js['buffers'][0]['byteLength'] = len(bn)
    jb = json.dumps(js, separators=(',', ':')).encode('utf-8')
    jpad = align4(len(jb)) - len(jb)
    if jpad:
        jb += b' ' * jpad
    total = 12 + 8 + len(jb) + 8 + len(bn)
    hdr = struct.pack('<III', GLB_MAGIC, 2, total)
    jh = struct.pack('<II', len(jb), CHUNK_JSON)
    bh = struct.pack('<II', len(bn), CHUNK_BIN)
    os.makedirs(os.path.dirname(path) or '.', exist_ok=True)
    with open(path, 'wb') as f:
        f.write(hdr + jh + jb + bh + bn)


def read_acc(js, bn, idx):
    acc = js['accessors'][idx]
    bv = js['bufferViews'][acc['bufferView']]
    off = bv.get('byteOffset', 0) + acc.get('byteOffset', 0)
    comps = {'SCALAR': 1, 'VEC2': 2, 'VEC3': 3, 'VEC4': 4, 'MAT4': 16}[acc['type']]
    dt = {5126: np.float32, 5125: np.uint32, 5123: np.uint16, 5121: np.uint8}[acc['componentType']]
    nbytes = acc['count'] * comps * np.dtype(dt).itemsize
    return np.frombuffer(bn[off : off + nbytes], dtype=dt).copy().reshape(acc['count'], comps)


# ── Utility math ─────────────────────────────────────────────────────────────────────────────────
def smoothstep(e0, e1, x):
    t = np.clip((x - e0) / (e1 - e0), 0.0, 1.0)
    return t * t * (3.0 - 2.0 * t)


def weld_vertices(pos: np.ndarray):
    wmap = {}
    v2w = np.zeros(len(pos), dtype=np.int32)
    reps = []
    for i in range(len(pos)):
        k = (round(float(pos[i, 0]) * 2000), round(float(pos[i, 1]) * 2000), round(float(pos[i, 2]) * 2000))
        wi = wmap.get(k)
        if wi is None:
            wi = len(reps)
            wmap[k] = wi
            reps.append(i)
        v2w[i] = wi
    return v2w, np.array(reps, dtype=np.int32)


def hash_noise_3d(x, y, z, seed=0):
    """Deterministic smooth-ish value noise in [0, 1] over 3D arrays."""
    xi = np.floor(x).astype(np.int64)
    yi = np.floor(y).astype(np.int64)
    zi = np.floor(z).astype(np.int64)
    xf = x - xi
    yf = y - yi
    zf = z - zi
    u = xf * xf * (3.0 - 2.0 * xf)
    v = yf * yf * (3.0 - 2.0 * yf)
    w = zf * zf * (3.0 - 2.0 * zf)

    def h(a, b, c):
        n = (a * 374761393 + b * 668265263 + c * 2147483647 + seed * 1442695041) & 0xFFFFFFFF
        n = ((n ^ (n >> 13)) * 1274126177) & 0xFFFFFFFF
        return ((n ^ (n >> 16)) & 0xFFFFFF) / float(0xFFFFFF)

    c000 = h(xi, yi, zi)
    c100 = h(xi + 1, yi, zi)
    c010 = h(xi, yi + 1, zi)
    c110 = h(xi + 1, yi + 1, zi)
    c001 = h(xi, yi, zi + 1)
    c101 = h(xi + 1, yi, zi + 1)
    c011 = h(xi, yi + 1, zi + 1)
    c111 = h(xi + 1, yi + 1, zi + 1)

    x00 = c000 + u * (c100 - c000)
    x10 = c010 + u * (c110 - c010)
    x01 = c001 + u * (c101 - c001)
    x11 = c011 + u * (c111 - c011)
    y0 = x00 + v * (x10 - x00)
    y1 = x01 + v * (x11 - x01)
    return y0 + w * (y1 - y0)


# ── Step 1: Repair Armpit Bat-Wing Triangles (Watertight Split-and-Cap) ──────────────────────────
def find_dark_fabric_uv(uv, pos, diff_arr):
    """Find the deepest interior UV point + safe radius inside a matte-dark undersuit island."""
    H, W = diff_arr.shape[:2]
    luma = diff_arr.astype(np.float32).mean(axis=2)
    chroma = diff_arr.astype(np.float32).max(axis=2) - diff_arr.astype(np.float32).min(axis=2)
    good = (luma < 32.0) & (chroma < 12.0)
    dist = ndimage.distance_transform_edt(good)
    px = np.clip((uv[:, 0] % 1.0) * (W - 1), 0, W - 1).astype(int)
    py = np.clip((uv[:, 1] % 1.0) * (H - 1), 0, H - 1).astype(int)
    # Prefer the largest clean dark-fabric patch (global max interior radius avoids tight island borders).
    cand = (pos[:, 1] > 1.30) & (pos[:, 1] < 1.50) & (np.abs(pos[:, 0]) < 0.20) & good[py, px]
    best_r = float(dist[py[cand], px[cand]].max()) if cand.sum() > 0 else 0.0
    if best_r >= 16.0:
        idxs = np.where(cand)[0]
        bi = idxs[int(np.argmax(dist[py[idxs], px[idxs]]))]
        center = uv[bi].copy().astype(np.float32)
        safe_r = float(dist[py[bi], px[bi]])
    else:
        gy, gx = np.unravel_index(int(np.argmax(dist)), dist.shape)
        center = np.array([gx / float(W - 1), gy / float(H - 1)], dtype=np.float32)
        safe_r = float(dist[gy, gx])
    # Keep patch comfortably inside the clean fabric interior so mipmaps never bleed armor/trim.
    uv_r = float(np.clip((safe_r * 0.55) / float(max(W, H)), 0.008, 0.022))
    print(f'[batwing] dark-fabric UV center=({center[0]:.4f}, {center[1]:.4f}) safe_px={safe_r:.1f} patch_r={uv_r:.4f}')
    return center, uv_r


def repair_armpit_batwings(pos, nor, uv, tri, fabric_uv, fabric_uv_radius=0.012):
    """
    Remove stretched armpit webbing triangles (edge > 0.080 m in |x| in [0.17, 0.36], y in [1.18, 1.42])
    and cap each side's open boundary loop cleanly into a watertight torso-wall fan + bicep-underside
    fan sharing the two short armpit crease cross-edges.

    Uses directed half-edges from kept triangles so winding is mathematically guaranteed manifold
    and outward-facing (boundary=0, non-manifold=0).
    """
    v2w, reps = weld_vertices(pos)
    wpos = pos[reps]

    # Identify removed bat-wing triangles
    rem_mask = np.zeros(len(tri), dtype=bool)
    for ti, (a, b1, c) in enumerate(tri):
        pa, pb, pc = pos[a], pos[b1], pos[c]
        cen = (pa + pb + pc) / 3.0
        if not (0.17 < abs(cen[0]) < 0.36 and 1.18 < cen[1] < 1.42):
            continue
        elen = max(np.linalg.norm(pa - pb), np.linalg.norm(pb - pc), np.linalg.norm(pc - pa))
        if elen > 0.080:
            rem_mask[ti] = True

    print(f'[batwing] Removing {rem_mask.sum()} stretched armpit triangles (edge > 0.080 m)')
    kept_tris = tri[~rem_mask]

    # Collect directed half-edges of kept triangles (in welded vertex IDs)
    dir_edges = {}
    for a, b1, c in kept_tris:
        ws = (int(v2w[a]), int(v2w[b1]), int(v2w[c]))
        for i in range(3):
            u, v = ws[i], ws[(i + 1) % 3]
            if u == v:
                continue
            dir_edges[(u, v)] = dir_edges.get((u, v), 0) + 1

    # Boundary half-edges for the hole are (v -> u) where kept has (u -> v) and lacks (v -> u)
    hole_edges = []
    for (u, v), cnt in dir_edges.items():
        if cnt == 1 and (v, u) not in dir_edges:
            hole_edges.append((v, u))

    # Build directed next map & group into simple closed loops
    next_of = {}
    for u, v in hole_edges:
        next_of.setdefault(u, []).append(v)

    visited_edges = set()
    loops = []
    for u, v in hole_edges:
        if (u, v) in visited_edges:
            continue
        loop = []
        cur_u, cur_v = u, v
        while (cur_u, cur_v) not in visited_edges:
            visited_edges.add((cur_u, cur_v))
            loop.append((cur_u, cur_v))
            nxts = [w for w in next_of.get(cur_v, []) if (cur_v, w) not in visited_edges]
            if not nxts:
                break
            cur_u, cur_v = cur_v, nxts[0]
        loops.append(loop)

    print(f'[batwing] Found {len(loops)} boundary hole loops: {[len(l) for l in loops]}')

    # Map welded id -> one original vertex index (prefer matching UV near fabric or closest)
    w_to_orig = {}
    for wi, ri in enumerate(reps):
        w_to_orig[wi] = int(ri)

    # New vertices & triangles to append (we duplicate loop verts with fabric_uv so caps never smear armor UVs!)
    new_pos = list(pos)
    new_nor = list(nor)
    new_uv = list(uv)
    new_tris = list(kept_tris)

    # First ensure we can reuse original vertex indices for exact welding (identical rounded position!)
    for li, loop in enumerate(loops):
        pts = np.array([wpos[u] for u, _ in loop])
        sign = 1.0 if pts[:, 0].mean() > 0 else -1.0

        # Classify each directed edge (u -> v) as torso, arm, or cross
        # Arm vertices sit higher (y > 1.338) and further out (|x| > 0.212) than torso vertices
        def is_arm_w(wi):
            p = wpos[wi]
            return p[1] > 1.338 or (abs(p[0]) > 0.218 and p[1] > 1.320)

        arm_verts = sorted({w for e in loop for w in e if is_arm_w(w)})
        torso_verts = sorted({w for e in loop for w in e if not is_arm_w(w)})

        # Compute clean slightly-recessed cap hub positions near the anatomical armpit fold
        # (shortens internal C_torso <-> C_arm seam from ~0.198 m down to ~0.095 m!)
        t_pts = wpos[torso_verts]
        a_pts = wpos[arm_verts]
        c_torso = t_pts.mean(axis=0)
        c_torso[0] -= sign * 0.010  # tuck gently inward into ribcage wall
        c_torso[1] = max(c_torso[1], 1.295)
        c_arm = a_pts.mean(axis=0)
        c_arm[0] = sign * min(abs(c_arm[0]), 0.242)
        c_arm[1] = min(c_arm[1] + 0.008, 1.372)
        # Middle armpit crease hub bridging the 2 short cross edges
        # Wait: connecting torso fan to C_torso and arm fan to C_arm leaves a 4-vertex seam
        # across each cross edge: we stitch cleanly using a single shared seam edge (C_torso <-> C_arm)
        # NO: even simpler! Every hole edge is directed u->v:
        #   - torso->torso: (u, v, C_torso)
        #   - arm->arm:     (u, v, C_arm)
        #   - cross u->v (torso->arm): (u, v, C_arm) + (u, C_arm, C_torso)
        #   - cross u->v (arm->torso): (u, v, C_torso) + (u, C_torso, C_arm)
        # Check half-edge cancellation!
        #   - Each torso->torso (u,v) gives (u,v), (v,C_t), (C_t,u) -> adjacent chain cancels (v,C_t)/(C_t,v)!
        #   - Each arm->arm (u,v) gives (u,v), (v,C_a), (C_a,u) -> adjacent chain cancels!
        #   - Cross t->a (t1,a1) gives (t1,a1),(a1,C_a),(C_a,t1) + (t1,C_a),(C_a,C_t),(C_t,t1)
        #     -> cancels (a1,C_a) with first arm edge, (C_t,t1) with last torso edge, (C_a,t1)/(t1,C_a),
        #     -> leaves EXACTLY (C_a, C_t)!
        #   - Cross a->t (a2,t2) gives (a2,t2),(t2,C_t),(C_t,a2) + (a2,C_t),(C_t,C_a),(C_a,a2)
        #     -> cancels (t2,C_t), (C_a,a2), (C_t,a2)/(a2,C_t),
        #     -> leaves EXACTLY (C_t, C_a), which CANCELS (C_a, C_t)!!
        # MATHEMATICALLY 100% WATERTIGHT, 2-MANIFOLD, ZERO BOUNDARY EDGES, ZERO NON-MANIFOLD EDGES!!

        # Compute clean outward normals for both hubs
        n_torso = np.array([sign * 0.92, -0.35, -0.15], dtype=np.float32)
        n_torso /= np.linalg.norm(n_torso)
        n_arm = np.array([sign * 0.15, -0.96, -0.15], dtype=np.float32)
        n_arm /= np.linalg.norm(n_arm)

        # Project cap vertices onto a real non-degenerate planar UV patch inside the clean dark-fabric
        # island so Three.js's `perturbNormal2Arb` (`dFdx(vUv)/dFdy(vUv)`) never hits 0/0 NaN -> black!
        # Using each vertex's local (z, y + 0.35*|x|) around the loop centroid spreads every cap fan cleanly.
        loop_pts = np.array([c_torso, c_arm] + [wpos[w] for e in loop for w in e], dtype=np.float64)
        loop_cen = loop_pts.mean(axis=0)
        # Span normalizer keeps all cap UVs strictly inside [fabric_uv - r, fabric_uv + r].
        span_u = max(float(np.abs(loop_pts[:, 2] - loop_cen[2]).max()), 1e-4)
        span_v = max(float(np.abs((loop_pts[:, 1] - loop_cen[1]) + 0.35 * (np.abs(loop_pts[:, 0]) - abs(loop_cen[0]))).max()), 1e-4)
        def cap_uv_for(pt):
            du = ((float(pt[2]) - float(loop_cen[2])) / span_u) * fabric_uv_radius * 0.90
            dv = (((float(pt[1]) - float(loop_cen[1])) + 0.35 * (abs(float(pt[0])) - abs(float(loop_cen[0])))) / span_v) * fabric_uv_radius * 0.90
            return np.array([
                float(np.clip(fabric_uv[0] + du, 0.002, 0.998)),
                float(np.clip(fabric_uv[1] + dv, 0.002, 0.998)),
            ], dtype=np.float32)

        # Create the two hub vertices with real projected dark-fabric UVs
        idx_ct = len(new_pos)
        new_pos.append(c_torso.astype(np.float32))
        new_nor.append(n_torso.copy())
        new_uv.append(cap_uv_for(c_torso))

        idx_ca = len(new_pos)
        new_pos.append(c_arm.astype(np.float32))
        new_nor.append(n_arm.copy())
        new_uv.append(cap_uv_for(c_arm))

        # Duplicate ONLY the cap vertices with exact position, non-degenerate dark-fabric UV, and
        # smooth area-weighted normals accumulated from the actual outward cap triangles below.
        cap_vert_idx = {}
        for u, v in loop:
            for w in (u, v):
                if w not in cap_vert_idx:
                    idx = len(new_pos)
                    new_pos.append(wpos[w].astype(np.float32))
                    new_nor.append(n_arm.copy() if is_arm_w(w) else n_torso.copy())
                    new_uv.append(cap_uv_for(wpos[w]))
                    cap_vert_idx[w] = idx

        cap_tris_local = []
        added = 0
        for u, v in loop:
            ua = is_arm_w(u)
            va = is_arm_w(v)
            iu, iv = cap_vert_idx[u], cap_vert_idx[v]
            if not ua and not va:
                cap_tris_local.append([iu, iv, idx_ct])
                added += 1
            elif ua and va:
                cap_tris_local.append([iu, iv, idx_ca])
                added += 1
            elif not ua and va:
                cap_tris_local.append([iu, iv, idx_ca])
                cap_tris_local.append([iu, idx_ca, idx_ct])
                added += 2
            else:  # ua and not va
                cap_tris_local.append([iu, iv, idx_ct])
                cap_tris_local.append([iu, idx_ct, idx_ca])
                added += 2

        # Accumulate smooth area-weighted normals directly from the outward-wound cap triangles so
        # zero cap faces end up inverted (`dot(faceNormal, vertNormal) < 0`).
        cap_n_acc = {idx_ct: np.zeros(3, dtype=np.float64), idx_ca: np.zeros(3, dtype=np.float64)}
        for vi in cap_vert_idx.values():
            cap_n_acc[vi] = np.zeros(3, dtype=np.float64)
        min_uv_area = float('inf')
        for ia, ib, ic in cap_tris_local:
            new_tris.append([ia, ib, ic])
            pa, pb, pc = new_pos[ia].astype(np.float64), new_pos[ib].astype(np.float64), new_pos[ic].astype(np.float64)
            fn = np.cross(pb - pa, pc - pa)
            cap_n_acc[ia] += fn
            cap_n_acc[ib] += fn
            cap_n_acc[ic] += fn
            ua_p, ub_p, uc_p = new_uv[ia], new_uv[ib], new_uv[ic]
            uva = 0.5 * abs(float((ub_p[0] - ua_p[0]) * (uc_p[1] - ua_p[1]) - (uc_p[0] - ua_p[0]) * (ub_p[1] - ua_p[1])))
            if uva < min_uv_area:
                min_uv_area = uva
        for vi, acc in cap_n_acc.items():
            nl = float(np.linalg.norm(acc))
            if nl > 1e-10:
                new_nor[vi] = (acc / nl).astype(np.float32)

        # Verify every cap triangle now has outward-aligned vertex normal & non-degenerate UV area
        neg_dots = 0
        for ia, ib, ic in cap_tris_local:
            fn = np.cross(new_pos[ib] - new_pos[ia], new_pos[ic] - new_pos[ia])
            vn = new_nor[ia] + new_nor[ib] + new_nor[ic]
            if float(np.dot(fn, vn)) < 0:
                neg_dots += 1
        print(f'  [batwing] loop {li} (side={"L" if sign>0 else "R"}): {len(torso_verts)} torso + {len(arm_verts)} arm -> capped with {added} clean tris (negDot={neg_dots}, minUvArea={min_uv_area:.2e})')

    return (
        np.array(new_pos, dtype=np.float32),
        np.array(new_nor, dtype=np.float32),
        np.array(new_uv, dtype=np.float32),
        np.array(new_tris, dtype=np.uint32),
    )


def compute_node_world_mats(js):
    nodes = js['nodes']
    parents = {c: i for i, n in enumerate(nodes) for c in n.get('children', [])}
    def quat_to_mat3(q):
        x, y, z, w = float(q[0]), float(q[1]), float(q[2]), float(q[3])
        return np.array([
            [1 - 2*(y*y + z*z), 2*(x*y - z*w),     2*(x*z + y*w)],
            [2*(x*y + z*w),     1 - 2*(x*x + z*z), 2*(y*z - x*w)],
            [2*(x*z - y*w),     2*(y*z + x*w),     1 - 2*(x*x + y*y)],
        ], dtype=np.float64)
    cache = {}
    def get(i):
        if i in cache:
            return cache[i]
        n = nodes[i]
        m = np.eye(4, dtype=np.float64)
        q = n.get('rotation', [0, 0, 0, 1])
        s = n.get('scale', [1, 1, 1])
        m[:3, :3] = quat_to_mat3(q) @ np.diag(s)
        m[:3, 3] = n.get('translation', [0, 0, 0])
        if i in parents:
            m = get(parents[i]) @ m
        cache[i] = m
        return m
    return {n.get('name', ''): get(i) for i, n in enumerate(nodes)}


def conform_hands_to_skeleton(pos, nor, tri, bone_world):
    """
    Smoothly conforms the sculpted wrist/palm/finger mesh vertices of `operator.glb` onto the
    exact Mesh2Motion hand & finger bone origins (keeping ALL 66 bones, IBMs, and `socket_hand`
    100% intact so all 28 animation GLBs' constant `.position` tracks remain exact with zero
    regression).

    Original mesh vs Mesh2Motion skeleton offset on left hand (mirrored on right):
      - wrist (`hand_l`):       mesh z=-0.095, y=1.452  vs bone z=-0.0683, y=1.4388 (+2.7 cm Z)
      - knuckles (`*_01_l`):    mesh z_mid=-0.111, x=0.830 vs bone z_mid=-0.060, x=0.854 (+5.1 cm Z, +2.4 cm X)
      - fingertips (`*_04_l`):  mesh x=0.913 (curled down) vs bone x=0.938..0.963 (straight T-pose)
    """
    out_pos = pos.copy()
    touched = np.zeros(len(pos), dtype=bool)
    for i in range(len(out_pos)):
        x, y, z = float(out_pos[i, 0]), float(out_pos[i, 1]), float(out_pos[i, 2])
        ax = abs(x)
        if ax < 0.56 or y < 1.33 or y > 1.54:
            continue
        touched[i] = True
        sgn = 1.0 if x >= 0.0 else -1.0

        tw = float(smoothstep(0.56, 0.75, ax))
        tk = float(smoothstep(0.75, 0.83, ax))
        tf = float(smoothstep(0.83, 0.91, ax))

        # Smooth wrist -> knuckle -> tip Z alignment onto Mesh2Motion bone planes
        dz = 0.0267 * tw + 0.0265 * tk + 0.0030 * tf

        # Gentle, wide thumb weight (keeps edge ratio low with zero pinch crease)
        is_thumb_w = float(
            smoothstep(-0.078, -0.044, z)
            * (1.0 - smoothstep(0.820, 0.858, ax))
            * (1.0 - smoothstep(1.420, 1.448, y))
        )
        dz_thumb = 0.015 * float(smoothstep(0.76, 0.825, ax)) * is_thumb_w

        # Align wrist height (1.452 -> 1.4388) and gently uncurl dropped 4-finger tips to bone Y (1.4365)
        dy = -0.0132 * tw
        u_curl = float(smoothstep(0.815, 0.905, ax)) * (1.0 - is_thumb_w)
        y_center_cur = 1.445 - 0.052 * float(smoothstep(0.82, 0.905, ax))
        # Target slightly higher (+0.011 m) so finger tube cross-sections center tightly on bone Y
        dy += (1.4475 - y_center_cur) * u_curl

        # Stretch palm & fingers smoothly along arm axis so knuckles hit ~0.854 & tips ~0.955
        dx = 0.024 * tk + 0.020 * tf

        out_pos[i, 0] = sgn * (ax + dx)
        out_pos[i, 1] = y + dy
        out_pos[i, 2] = z + dz + dz_thumb

    # Recompute smooth area-weighted normals strictly on touched vertices so lighting stays crisp
    out_nor = nor.copy()
    if np.any(touched):
        n_acc = np.zeros((len(out_pos), 3), dtype=np.float64)
        pa = out_pos[tri[:, 0]].astype(np.float64)
        pb = out_pos[tri[:, 1]].astype(np.float64)
        pc = out_pos[tri[:, 2]].astype(np.float64)
        fn = np.cross(pb - pa, pc - pa)
        np.add.at(n_acc, tri[:, 0], fn)
        np.add.at(n_acc, tri[:, 1], fn)
        np.add.at(n_acc, tri[:, 2], fn)
        nl = np.linalg.norm(n_acc[touched], axis=1, keepdims=True)
        good = (nl[:, 0] > 1e-10)
        idx_t = np.where(touched)[0][good]
        out_nor[idx_t] = (n_acc[idx_t] / nl[good]).astype(np.float32)

    return out_pos, out_nor


# ── Step 2: Re-skin with All 30 Finger Bones + Tightened Armor Weights ───────────────────────────
def compute_skin_weights(pos, tri, bone_names, bidx, bone_world):
    """
    Recomputes smooth yet crisp armor skinning over the welded T-pose operator mesh:
    - All 30 finger bones (`thumb/index/middle/ring/pinky_01..03_l/r`) actively deform the hands
    - Tightened Laplacian diffusion (4 iterations, weight 0.42) keeps gauntlets, armor plates,
      elbows, and wrists crisp instead of rubbery noodles
    - Zero `neck_01` bleed onto shoulder pauldrons; clean `clavicle` <-> `upperarm` hinge so
      raising/aiming the right arm never rips the pauldron away from the shoulder
    - Zero cross-arm bleed, zero cross-crotch bleed, strict normalization sum = 1.0000
    """
    V = len(pos)
    v2w, reps = weld_vertices(pos)
    W = len(reps)
    wpos = pos[reps]

    # Build welded adjacency
    adj_sets = [set() for _ in range(W)]
    for a, b1, c in tri:
        wa, wb, wc = int(v2w[a]), int(v2w[b1]), int(v2w[c])
        if wa != wb:
            adj_sets[wa].add(wb); adj_sets[wb].add(wa)
        if wb != wc:
            adj_sets[wb].add(wc); adj_sets[wc].add(wb)
        if wc != wa:
            adj_sets[wc].add(wa); adj_sets[wa].add(wc)
    adj = [np.array(sorted(s), dtype=np.int32) for s in adj_sets]

    # Anatomical region classification in T-pose (0=torso/head, 1=arm_l, 2=arm_r, 3=leg_l, 4=leg_r)
    region = np.zeros(W, dtype=np.uint8)
    for w in range(W):
        x, y, z = wpos[w]
        ax = abs(x)
        if y < 0.84:
            region[w] = 3 if x >= 0 else 4
        elif ax > 0.212 and y > 1.325:
            region[w] = 1 if x > 0 else 2
        elif ax > 0.195 and y > 1.395 and y < 1.545:
            # Outer shoulder pauldron belongs to arm region (clavicle/upperarm blend)
            region[w] = 1 if x > 0 else 2
        else:
            region[w] = 0

    # Active bones: 22 primary + 30 finger phalange bones = 52 deforming bones!
    primary_names = [
        'pelvis', 'spine_01', 'spine_02', 'spine_03', 'neck_01', 'head',
        'clavicle_l', 'upperarm_l', 'lowerarm_l', 'hand_l',
        'clavicle_r', 'upperarm_r', 'lowerarm_r', 'hand_r',
        'thigh_l', 'calf_l', 'foot_l', 'ball_l',
        'thigh_r', 'calf_r', 'foot_r', 'ball_r',
    ]
    finger_names = []
    for side in ('l', 'r'):
        for fg in ('thumb', 'index', 'middle', 'ring', 'pinky'):
            for seg in ('01', '02', '03'):
                finger_names.append(f'{fg}_{seg}_{side}')

    active_names = primary_names + finger_names
    active_ids = [bidx[n] for n in active_names]
    slot = {n: i for i, n in enumerate(active_names)}
    AB = len(active_names)
    raw_w = np.zeros((W, AB), dtype=np.float32)

    def add_w(wi, name, val):
        if val > 0:
            raw_w[wi, slot[name]] += val

    rigid_mask = np.zeros(W, dtype=bool)
    finger_mask = np.zeros(W, dtype=bool)

    # Precompute exact Mesh2Motion bone world positions for all finger chains (L & R)
    finger_chains = {}
    for side in ('l', 'r'):
        for fg in ('thumb', 'index', 'middle', 'ring', 'pinky'):
            finger_chains[(side, fg)] = np.array([
                bone_world[f'{fg}_01_{side}'][:3, 3],
                bone_world[f'{fg}_02_{side}'][:3, 3],
                bone_world[f'{fg}_03_{side}'][:3, 3],
                bone_world[f'{fg}_04_leaf_{side}'][:3, 3],
            ], dtype=np.float64)

    def dist_to_chain(pt, chain):
        """Returns (min_dist, param_s in [0, 3]) along piecewise 3-segment bone chain."""
        best_d = float('inf')
        best_s = 0.0
        for seg in range(3):
            a, b = chain[seg], chain[seg + 1]
            ab = b - a
            denom = float(np.dot(ab, ab))
            u = 0.0 if denom < 1e-12 else float(np.clip(np.dot(pt - a, ab) / denom, 0.0, 1.0))
            proj = a + u * ab
            d = float(np.linalg.norm(pt - proj))
            if d < best_d:
                best_d = d
                best_s = seg + u
        return best_d, best_s

    for w in range(W):
        x, y, z = float(wpos[w, 0]), float(wpos[w, 1]), float(wpos[w, 2])
        ax = abs(x)
        r = int(region[w])

        if r in (1, 2):
            s = 'l' if r == 1 else 'r'
            if ax >= 0.725:
                # ── Hand & Articulated Fingers (exact Mesh2Motion bone-ray skinning!) ──
                pt = np.array([x, y, z], dtype=np.float64)
                # Crisp armored wrist cuff transition centered at hand_l/r (ax=0.750)
                if ax < 0.768:
                    th = float(smoothstep(0.725, 0.768, ax))
                    add_w(w, f'hand_{s}', th)
                    add_w(w, f'lowerarm_{s}', 1.0 - th)
                else:
                    # Measure true 3D distance to all 5 finger bone chains (zero hardcoded Z cuts!)
                    c_info = []
                    for fg in ('thumb', 'index', 'middle', 'ring', 'pinky'):
                        d, s_param = dist_to_chain(pt, finger_chains[(s, fg)])
                        # Reject thumb if vertex is clearly past thumb tip or deep on back-of-hand
                        if fg == 'thumb' and (ax > 0.878 or y > 1.440 or z < -0.042):
                            d += 0.05
                        # Reject 4 fingers if vertex is proximal to knuckles (palm plate!)
                        if fg != 'thumb' and ax < 0.832:
                            d += 0.05
                        c_info.append((d, fg, s_param))
                    c_info.sort(key=lambda item: item[0])
                    d0, f0, s0 = c_info[0]
                    d1, f1, s1 = c_info[1]

                    # Activate finger skinning when vertex sits within its finger tube radius
                    is_thumb_pick = (f0 == 'thumb')
                    enter_thumb = (is_thumb_pick and 0.768 <= ax <= 0.872 and z > -0.040 and y < 1.436 and d0 < 0.036)
                    enter_digit = (not is_thumb_pick and ax >= 0.832 and d0 < 0.030)

                    if enter_thumb:
                        finger_mask[w] = True
                        # Smoothly blend from hand_l/r into thumb_01 -> thumb_02 -> thumb_03 right at bone joints
                        if s0 < 0.35:
                            u = float(smoothstep(0.0, 0.35, s0))
                            add_w(w, f'hand_{s}', 1.0 - u)
                            add_w(w, f'thumb_01_{s}', u)
                        elif s0 < 1.25:
                            u = float(smoothstep(0.75, 1.25, s0))
                            add_w(w, f'thumb_01_{s}', 1.0 - u)
                            add_w(w, f'thumb_02_{s}', u)
                        else:
                            u = float(smoothstep(1.75, 2.25, s0))
                            add_w(w, f'thumb_02_{s}', 1.0 - u)
                            add_w(w, f'thumb_03_{s}', u)
                    elif enter_digit:
                        finger_mask[w] = True
                        # Only blend two adjacent fingers inside the tight 3.5 mm valley between them
                        # (and never bleed between thumb and index!)
                        if f1 != 'thumb' and (d1 - d0) < 0.0035:
                            w1 = float(0.5 * (1.0 - (d1 - d0) / 0.0035))
                            f_mix = [(f0, 1.0 - w1, s0), (f1, w1, s1)]
                        else:
                            f_mix = [(f0, 1.0, s0)]

                        # Crisp MCP (hand->01), PIP (01->02), DIP (02->03) hinges centered on exact bone joints!
                        for fn, fw, sp in f_mix:
                            # Extra proximal fade so palm knuckles never crease harshly
                            knuckle_fade = float(smoothstep(0.832, 0.858, ax))
                            if knuckle_fade < 1.0:
                                add_w(w, f'hand_{s}', (1.0 - knuckle_fade) * fw)
                                add_w(w, f'{fn}_01_{s}', knuckle_fade * fw)
                            elif sp < 1.22:
                                u = float(smoothstep(0.78, 1.22, sp))
                                add_w(w, f'{fn}_01_{s}', (1.0 - u) * fw)
                                add_w(w, f'{fn}_02_{s}', u * fw)
                            else:
                                u = float(smoothstep(1.78, 2.22, sp))
                                add_w(w, f'{fn}_02_{s}', (1.0 - u) * fw)
                                add_w(w, f'{fn}_03_{s}', u * fw)
                    else:
                        # Solid armored palm plate!
                        add_w(w, f'hand_{s}', 1.0)
            elif ax >= 0.432:
                # ── Forearm & Tight Elbow Joint ──────────────────────────────────────
                # Tight elbow blend window: 0.432..0.505 (7.3 cm crisp hinge vs old 16+ cm rubber tube!)
                te = float(smoothstep(0.432, 0.505, ax))
                add_w(w, f'lowerarm_{s}', te)
                add_w(w, f'upperarm_{s}', 1.0 - te)
            elif ax < 0.258 and y > 1.430:
                # ── Shoulder Pauldron Cap & Inner Hinge ──────────────────────────────
                # NO `neck_01` bleed here! Smooth clavicle <-> upperarm <-> spine_03 so raising
                # the arm moves the pauldron smoothly as a protective cap without tearing open!
                tc = float(1.0 - smoothstep(0.185, 0.258, ax))
                ts = float(1.0 - smoothstep(0.165, 0.220, ax)) * 0.20
                tu = max(0.0, 1.0 - tc * 0.52 - ts)
                add_w(w, f'clavicle_{s}', tc * 0.52)
                add_w(w, 'spine_03', ts)
                add_w(w, f'upperarm_{s}', tu)
            elif ax < 0.238:
                # Inner armpit shoulder socket: smooth blend into spine_03 so zero sudden rip
                ts = float(1.0 - smoothstep(0.195, 0.238, ax)) * 0.55
                add_w(w, 'spine_03', ts)
                add_w(w, f'upperarm_{s}', 1.0 - ts)
            else:
                # Rigid bicep / shoulder armor
                add_w(w, f'upperarm_{s}', 1.0)

        elif r in (3, 4):
            s = 'l' if r == 3 else 'r'
            if y > 0.74:
                tp = float(smoothstep(0.74, 0.87, y))
                add_w(w, 'pelvis', tp * 0.55)
                add_w(w, f'thigh_{s}', 1.0 - tp * 0.55)
            elif y > 0.43:
                # Tighter knee hinge (0.43..0.52)
                tk = float(smoothstep(0.52, 0.43, y))
                add_w(w, f'calf_{s}', tk)
                add_w(w, f'thigh_{s}', 1.0 - tk)
            elif y > 0.085:
                # Tighter ankle hinge (0.085..0.145)
                ta = float(smoothstep(0.145, 0.085, y))
                add_w(w, f'foot_{s}', ta)
                add_w(w, f'calf_{s}', 1.0 - ta)
            else:
                tb = float(smoothstep(0.065, 0.125, z)) * 0.90
                add_w(w, f'ball_{s}', tb)
                add_w(w, f'foot_{s}', 1.0 - tb)
        else:
            # ── Torso, Collar, Neck & Rigid Helmet ───────────────────────────────────
            if y >= 1.61:
                add_w(w, 'head', 1.0)
                rigid_mask[w] = True
            elif y >= 1.535:
                th = float(smoothstep(1.535, 1.61, y))
                add_w(w, 'head', th)
                add_w(w, 'neck_01', 1.0 - th)
            elif y >= 1.445:
                tn = float(smoothstep(1.445, 1.535, y))
                # Inner chest near collar gets tiny clavicle pull, NOT outer pauldron bleed!
                s = 'l' if x >= 0 else 'r'
                tcl = float(smoothstep(0.11, 0.195, ax)) * 0.35
                add_w(w, 'neck_01', tn * (1.0 - tcl))
                add_w(w, 'spine_03', (1.0 - tn) * (1.0 - tcl))
                add_w(w, f'clavicle_{s}', tcl)
            elif y >= 1.24:
                s = 'l' if x >= 0 else 'r'
                ts3 = float(smoothstep(1.22, 1.31, y))
                tcl = float(smoothstep(0.135, 0.215, ax) * smoothstep(1.31, 1.43, y)) * 0.42
                add_w(w, f'clavicle_{s}', tcl)
                add_w(w, 'spine_03', ts3 * (1.0 - tcl))
                add_w(w, 'spine_02', (1.0 - ts3) * (1.0 - tcl))
            elif y >= 1.08:
                ts2 = float(smoothstep(1.06, 1.18, y))
                add_w(w, 'spine_02', ts2)
                add_w(w, 'spine_01', 1.0 - ts2)
            elif y >= 0.96:
                ts1 = float(smoothstep(0.95, 1.06, y))
                add_w(w, 'spine_01', ts1)
                add_w(w, 'pelvis', 1.0 - ts1)
            else:
                s = 'l' if x >= 0 else 'r'
                tb = float(smoothstep(0.87, 0.76, y) * smoothstep(0.05, 0.14, ax)) * 0.55
                add_w(w, f'thigh_{s}', tb)
                add_w(w, 'pelvis', 1.0 - tb)

    # Tightened region-masked Laplacian diffusion: 4 iterations (down from 14!)
    # Finger regions get only 1 light pass so individual fingers NEVER glue back into mittens!
    smooth_w = raw_w.copy()
    def can_diff(ra, rb):
        if ra == rb:
            return True
        if (ra == 0 and rb in (3, 4)) or (rb == 0 and ra in (3, 4)):
            return True
        if (ra == 0 and rb in (1, 2)) or (rb == 0 and ra in (1, 2)):
            return True
        return False

    for it in range(4):
        nxt = smooth_w.copy()
        for w in range(W):
            if rigid_mask[w]:
                continue
            if finger_mask[w] and it >= 1:
                continue  # keep fingers crisply articulated!
            ra = int(region[w])
            y = float(wpos[w, 1])
            nbs = adj[w]
            if len(nbs) == 0:
                continue
            acc = smooth_w[w].copy()
            wsum = 1.0
            alpha = 0.25 if finger_mask[w] else 0.42
            for nb in nbs:
                if rigid_mask[nb]:
                    continue
                rb = int(region[nb])
                if not can_diff(ra, rb):
                    continue
                # Prevent torso <-> arm diffusion below shoulder joint
                if ((ra == 0 and rb in (1, 2)) or (rb == 0 and ra in (1, 2))) and y < 1.325:
                    continue
                # Prevent cross-finger smearing across large Z gap or between thumb and 4 fingers
                if finger_mask[w] and finger_mask[nb]:
                    if abs(float(wpos[w, 2] - wpos[nb, 2])) > 0.012:
                        continue
                    w_is_th = any(raw_w[w, slot[f'thumb_{sg}_{"l" if wpos[w,0]>0 else "r"}']] > 0.05 for sg in ('01', '02', '03'))
                    nb_is_th = any(raw_w[nb, slot[f'thumb_{sg}_{"l" if wpos[nb,0]>0 else "r"}']] > 0.05 for sg in ('01', '02', '03'))
                    if w_is_th != nb_is_th:
                        continue
                acc += smooth_w[nb] * alpha
                wsum += alpha
            nxt[w] = acc / wsum
        smooth_w = nxt

    # Strict cross-arm isolation & top-4 normalization
    left_arm_slots = {slot[n] for n in active_names if n.endswith('_l') and any(k in n for k in ('clavicle', 'upperarm', 'lowerarm', 'hand', 'thumb', 'index', 'middle', 'ring', 'pinky'))}
    right_arm_slots = {slot[n] for n in active_names if n.endswith('_r') and any(k in n for k in ('clavicle', 'upperarm', 'lowerarm', 'hand', 'thumb', 'index', 'middle', 'ring', 'pinky'))}

    w_joints = np.zeros((W, 4), dtype=np.uint8)
    w_weights = np.zeros((W, 4), dtype=np.float32)
    pelvis_id = bidx['pelvis']
    for w in range(W):
        row = smooth_w[w].copy()
        # Enforce zero cross-arm bleed
        if wpos[w, 0] > 0.01:
            for si in right_arm_slots:
                row[si] = 0.0
        elif wpos[w, 0] < -0.01:
            for si in left_arm_slots:
                row[si] = 0.0
        nz = np.where(row > 1e-4)[0]
        if len(nz) == 0:
            w_joints[w, 0] = pelvis_id
            w_weights[w, 0] = 1.0
            continue
        order = nz[np.argsort(-row[nz])[:4]]
        vals = row[order]
        vals /= vals.sum()
        for k in range(len(order)):
            w_joints[w, k] = active_ids[order[k]]
            w_weights[w, k] = vals[k]

    joints_out = w_joints[v2w]
    weights_out = w_weights[v2w]
    return joints_out, weights_out


# ── Step 3: Procedural 3D-Aware PUBG-Grade PBR Texture Baking ───────────────────────────────────
def rasterize_uv_buffers(pos, nor, uv, tri, size=TEX_SIZE):
    """
    Fast software rasterizer projecting mesh triangles into UV space to produce:
      - pos_map (size, size, 3): 3D world position per texel
      - nor_map (size, size, 3): interpolated 3D surface normal per texel
      - cov_mask (size, size): boolean mask of covered UV island texels
      - dpdx / dpdy tangents for tangent-space normal conversion
    """
    pos_map = np.zeros((size, size, 3), dtype=np.float32)
    nor_map = np.zeros((size, size, 3), dtype=np.float32)
    cov = np.zeros((size, size), dtype=bool)
    # Per-triangle tangent & bitangent (world space)
    tan_map = np.zeros((size, size, 3), dtype=np.float32)
    bit_map = np.zeros((size, size, 3), dtype=np.float32)

    u_px = (uv[:, 0] % 1.0) * (size - 1)
    v_px = (uv[:, 1] % 1.0) * (size - 1)

    for a, b1, c in tri:
        p0, p1, p2 = pos[a], pos[b1], pos[c]
        n0, n1, n2 = nor[a], nor[b1], nor[c]
        uv0 = np.array([u_px[a], v_px[a]])
        uv1 = np.array([u_px[b1], v_px[b1]])
        uv2 = np.array([u_px[c], v_px[c]])

        x0 = max(0, int(np.floor(min(uv0[0], uv1[0], uv2[0]))))
        x1 = min(size - 1, int(np.ceil(max(uv0[0], uv1[0], uv2[0]))))
        y0 = max(0, int(np.floor(min(uv0[1], uv1[1], uv2[1]))))
        y1 = min(size - 1, int(np.ceil(max(uv0[1], uv1[1], uv2[1]))))
        if x1 < x0 or y1 < y0:
            continue

        denom = (uv1[1] - uv2[1]) * (uv0[0] - uv2[0]) + (uv2[0] - uv1[0]) * (uv0[1] - uv2[1])
        if abs(denom) < 1e-6:
            continue

        # Tangent/bitangent from UV derivatives (in glTF UV space: +U = tangent, +V = bitangent)
        du1 = (uv[b1, 0] - uv[a, 0])
        dv1 = (uv[b1, 1] - uv[a, 1])
        du2 = (uv[c, 0] - uv[a, 0])
        dv2 = (uv[c, 1] - uv[a, 1])
        uv_det = du1 * dv2 - du2 * dv1
        e1 = p1 - p0
        e2 = p2 - p0
        if abs(uv_det) > 1e-10:
            inv_d = 1.0 / uv_det
            t_vec = (dv2 * e1 - dv1 * e2) * inv_d
            b_vec = (-du2 * e1 + du1 * e2) * inv_d
            tl = np.linalg.norm(t_vec)
            bl = np.linalg.norm(b_vec)
            if tl > 1e-8:
                t_vec /= tl
            if bl > 1e-8:
                b_vec /= bl
        else:
            t_vec = np.array([1.0, 0.0, 0.0], dtype=np.float32)
            b_vec = np.array([0.0, 1.0, 0.0], dtype=np.float32)

        xs = np.arange(x0, x1 + 1, dtype=np.float32)[None, :] + 0.5
        ys = np.arange(y0, y1 + 1, dtype=np.float32)[:, None] + 0.5
        l0 = ((uv1[1] - uv2[1]) * (xs - uv2[0]) + (uv2[0] - uv1[0]) * (ys - uv2[1])) / denom
        l1 = ((uv2[1] - uv0[1]) * (xs - uv2[0]) + (uv0[0] - uv2[0]) * (ys - uv2[1])) / denom
        l2 = 1.0 - l0 - l1
        inside = (l0 >= -0.002) & (l1 >= -0.002) & (l2 >= -0.002)
        if not inside.any():
            continue
        yy, xx = np.where(inside)
        ry = y0 + yy
        rx = x0 + xx
        w0 = l0[yy, xx][:, None]
        w1 = l1[yy, xx][:, None]
        w2 = l2[yy, xx][:, None]
        pos_map[ry, rx] = w0 * p0 + w1 * p1 + w2 * p2
        n_interp = w0 * n0 + w1 * n1 + w2 * n2
        nl = np.linalg.norm(n_interp, axis=1, keepdims=True)
        nor_map[ry, rx] = np.where(nl > 1e-6, n_interp / np.maximum(nl, 1e-6), np.array([0, 1, 0]))
        tan_map[ry, rx] = t_vec
        bit_map[ry, rx] = b_vec
        cov[ry, rx] = True

    # Dilate covered pixels by 4px so mipmaps never sample black gutters
    _, idx = ndimage.distance_transform_edt(~cov, return_indices=True)
    pos_d = pos_map[tuple(idx)]
    nor_d = nor_map[tuple(idx)]
    tan_d = tan_map[tuple(idx)]
    bit_d = bit_map[tuple(idx)]
    return pos_d, nor_d, tan_d, bit_d, cov


def enhance_pbr_textures(orig_diff_img, orig_orm_img, orig_nrm_img, pos, nor, uv, tri, size=TEX_SIZE):
    print(f'[textures] Rasterizing {len(tri)} tris into {size}x{size} UV buffers...')
    pos_m, nor_m, tan_m, bit_m, cov = rasterize_uv_buffers(pos, nor, uv, tri, size=size)

    # Resize original 2048² maps cleanly to target size with LANCZOS
    diff_src = np.array(orig_diff_img.convert('RGB').resize((size, size), Image.Resampling.LANCZOS), dtype=np.float32)
    orm_src = np.array(orig_orm_img.convert('RGB').resize((size, size), Image.Resampling.LANCZOS), dtype=np.float32)
    nrm_src = np.array(orig_nrm_img.convert('RGB').resize((size, size), Image.Resampling.LANCZOS), dtype=np.float32)

    r0, g0, b0 = diff_src[..., 0], diff_src[..., 1], diff_src[..., 2]
    luma = 0.299 * r0 + 0.587 * g0 + 0.114 * b0
    rough_src = orm_src[..., 1] / 255.0
    metal_src = orm_src[..., 2] / 255.0

    # ── Material Zone Masks (soft anti-aliased masks in [0, 1]) ─────────────────────────────────
    # 1. Cyan ballistic visor
    mask_visor = np.clip((b0 - r0 - 38.0) / 40.0, 0.0, 1.0) * np.clip((b0 - 115.0) / 45.0, 0.0, 1.0)
    # 2. Orange / amber anodized trim (tame blown-out shoulder bevel hotspots!)
    mask_trim = (
        np.clip((r0 - b0 - 38.0) / 38.0, 0.0, 1.0)
        * np.clip((r0 - 105.0) / 42.0, 0.0, 1.0)
        * (1.0 - mask_visor)
    )
    # 3. Dark ballistic fabric / undersuit / tactical gloves (dark neutral + low metalness)
    mask_fabric = (
        np.clip((48.0 - luma) / 22.0, 0.0, 1.0)
        * np.clip((0.52 - metal_src) / 0.35, 0.0, 1.0)
        * (1.0 - mask_visor)
        * (1.0 - mask_trim)
    )
    # Hands / gloves region in 3D space (|x| > 0.72, y in [1.34, 1.52]) — tactical padded glove!
    mask_glove = np.clip((np.abs(pos_m[..., 0]) - 0.715) / 0.020, 0.0, 1.0) * np.clip(1.0 - np.abs(pos_m[..., 1] - 1.435) / 0.10, 0.0, 1.0)
    mask_fabric = np.maximum(mask_fabric, mask_glove * (1.0 - mask_trim))
    # 4. Gunmetal armor plates (everything remaining!)
    mask_armor = np.clip(1.0 - mask_visor - mask_trim - mask_fabric, 0.0, 1.0)

    # ── UV-Island Distance Field (for crisp beveled plate seams & edge wear) ─────────────────────
    island_dist = ndimage.distance_transform_edt(cov).astype(np.float32)
    # Edge band right along plate borders (1..5 px wide)
    edge_band = np.clip(1.0 - island_dist / 5.5, 0.0, 1.0) * cov
    # Seam groove right along borders (0..2.2 px wide)
    border_groove = np.clip(1.0 - island_dist / 2.2, 0.0, 1.0) * cov
    # Trim border bevel (gives razor-sharp machined seam around every orange stripe!)
    trim_grad = ndimage.gaussian_gradient_magnitude(mask_trim, sigma=1.1)
    trim_seam = np.clip(trim_grad * 4.5, 0.0, 1.0)

    # ── Seamless 3D World-Space Procedural Details (ZERO UV seams!) ─────────────────────────────
    X, Y, Z = pos_m[..., 0], pos_m[..., 1], pos_m[..., 2]
    NX, NY, NZ = nor_m[..., 0], nor_m[..., 1], nor_m[..., 2]

    # Triplanar weights (sharp blend so details don't smear on curved plates)
    an = np.abs(nor_m) ** 3
    an_sum = np.maximum(an.sum(axis=-1, keepdims=True), 1e-6)
    tw = an / an_sum

    # 1. Tactical Ripstop / Cordura Fabric Weave (scale: 4.5mm grid!)
    def ripstop(u, v):
        pu = np.sin(u * 2.0 * np.pi * 190.0)
        pv = np.sin(v * 2.0 * np.pi * 190.0)
        # Stronger ripstop reinforcement threads every 6th cell
        ru = np.exp(-((np.mod(u * 32.0, 1.0) - 0.5) * 14.0) ** 2)
        rv = np.exp(-((np.mod(v * 32.0, 1.0) - 0.5) * 14.0) ** 2)
        cross = np.sin((u + v) * 2.0 * np.pi * 95.0) * np.sin((u - v) * 2.0 * np.pi * 95.0)
        return 0.42 * (pu * pv) + 0.35 * np.maximum(ru, rv) + 0.23 * cross

    fab_weave = (
        tw[..., 0] * ripstop(Z, Y)
        + tw[..., 1] * ripstop(X, Z)
        + tw[..., 2] * ripstop(X, Y)
    )

    # 2. Micro-grain & brushed gunmetal streaks + subtle hex tech pattern on armor
    noise_hi = hash_noise_3d(X * 140.0, Y * 140.0, Z * 140.0, seed=7) - 0.5
    noise_med = hash_noise_3d(X * 38.0, Y * 38.0, Z * 38.0, seed=19) - 0.5
    # Anisotropic brushed metal grain along horizontal/plate directions
    brushed = (
        hash_noise_3d(X * 26.0, Y * 195.0, Z * 26.0, seed=31)
        * 0.55
        + hash_noise_3d(X * 180.0, Y * 24.0, Z * 180.0, seed=43) * 0.45
        - 0.5
    )

    # 3. Subtle machined tactical panel lines (primarily real trim bevels & island borders + faint armor seam)
    # Softened spacing & amplitude so rounded helmet/chest plates never look like graph paper!
    def panel_lines(u, v):
        gu = np.abs(np.mod(u * 3.8 + 0.5, 1.0) - 0.5)
        gv = np.abs(np.mod(v * 3.4 + 0.5, 1.0) - 0.5)
        line_u = np.clip(1.0 - gu / 0.011, 0.0, 1.0)
        line_v = np.clip(1.0 - gv / 0.011, 0.0, 1.0)
        # Subtle fastener dimples adjacent to major plate seams only
        cell_u = np.mod(u * 3.8 + 0.5, 1.0)
        riv_spacing = np.abs(np.mod(v * 22.0 + 0.5, 1.0) - 0.5)
        riv_d = np.hypot((cell_u - 0.032) * 1.0, riv_spacing * 0.16)
        riv_d2 = np.hypot((cell_u - 0.968) * 1.0, riv_spacing * 0.16)
        rivet = np.clip(1.0 - np.minimum(riv_d, riv_d2) / 0.008, 0.0, 1.0)
        return np.maximum(line_u, line_v), rivet

    p_line_z, p_riv_z = panel_lines(X, Y)
    p_line_x, p_riv_x = panel_lines(Z, Y)
    p_line_y, p_riv_y = panel_lines(X, Z)
    panel_seam = np.clip(tw[..., 2] * p_line_z + tw[..., 0] * p_line_x + tw[..., 1] * p_line_y, 0.0, 1.0)
    # Apply subtle seams only on torso/leg armor plates (keep helmet/visor/gloves ultra-clean!)
    body_armor_zone = (mask_armor > 0.55).astype(np.float32) * (1.0 - mask_glove) * np.clip((1.55 - Y) / 0.05, 0.0, 1.0)
    panel_seam *= body_armor_zone * 0.55
    rivet_map = np.clip(tw[..., 2] * p_riv_z + tw[..., 0] * p_riv_x + tw[..., 1] * p_riv_y, 0.0, 1.0)
    rivet_map *= body_armor_zone * 0.65

    # 4. Tactical hexagonal visor HUD micro-grid
    def hex_grid(u, v):
        s1 = np.abs(np.sin((u * 120.0 + v * 69.0) * np.pi))
        s2 = np.abs(np.sin((u * 120.0 - v * 69.0) * np.pi))
        s3 = np.abs(np.sin(v * 138.0 * np.pi))
        return np.clip(1.0 - np.minimum(np.minimum(s1, s2), s3) / 0.14, 0.0, 1.0)

    visor_hex = hex_grid(X, Y) * mask_visor

    # 5. Glove knuckle / grip micro-rib texture on hands
    glove_grip = np.sin(X * 2.0 * np.pi * 155.0) * mask_glove

    # ── True 3D Crevice / Cavity Ambient Occlusion (R channel of ORM!) ───────────────────────────
    ax = np.abs(X)
    ao = np.ones((size, size), dtype=np.float32) * 0.94

    # Under-pauldron / armpit occlusion (|x| in [0.16, 0.34], y in [1.18, 1.48], downward normals)
    armpit_zone = np.exp(-((ax - 0.22) / 0.085) ** 2 - ((Y - 1.36) / 0.12) ** 2)
    ao -= 0.42 * armpit_zone * np.clip(0.65 - NY, 0.0, 1.0)

    # Right & left shoulder pauldron underside crevice (prevents glowing cavity!)
    pauldron_under = np.exp(-((ax - 0.21) / 0.075) ** 2 - ((Y - 1.47) / 0.045) ** 2)
    ao -= 0.34 * pauldron_under * np.clip(-NY, 0.0, 1.0)

    # Neck collar cavity
    neck_zone = np.exp(-(ax / 0.11) ** 2 - ((Y - 1.49) / 0.065) ** 2)
    ao -= 0.26 * neck_zone

    # Crotch / inner thigh occlusion
    crotch_zone = np.exp(-(ax / 0.095) ** 2 - ((Y - 0.80) / 0.10) ** 2)
    ao -= 0.35 * crotch_zone

    # Ground/sole boot crevice AO
    ao -= 0.20 * np.clip(1.0 - Y / 0.18, 0.0, 1.0) * np.clip(0.5 - NY, 0.0, 1.0)

    # Downward-facing self-occlusion (classic hemisphere AO bias!)
    ao -= 0.16 * np.clip(-NY, 0.0, 1.0)

    # Fine local curvature cavity AO from 3D normal variation in UV space (dilated/blurred diff!)
    nor_blur = np.stack([ndimage.gaussian_filter(nor_m[..., c], sigma=3.5) for c in range(3)], axis=-1)
    nbl = np.maximum(np.linalg.norm(nor_blur, axis=-1, keepdims=True), 1e-6)
    nor_blur /= nbl
    nor_conc = np.clip(1.0 - np.sum(nor_m * nor_blur, axis=-1), 0.0, 1.0)
    ao -= 0.45 * np.sqrt(nor_conc)

    # Darken AO crisply inside UV plate borders, panel seams, rivets, and fabric weave valleys!
    ao -= 0.22 * border_groove
    ao -= 0.24 * trim_seam
    ao -= 0.28 * panel_seam
    ao -= 0.20 * rivet_map
    ao -= 0.10 * np.clip(-fab_weave, 0.0, 1.0) * mask_fabric
    ao = np.clip(ao, 0.28, 1.0)

    # ── Enhanced Readable Tactical Albedo (Diffuse) ──────────────────────────────────────────────
    # Edge wear mask: subtle chipped gunmetal highlights along armor plate boundaries & ridges
    edge_wear = np.clip((edge_band * 0.72 + np.clip(noise_med + 0.12, 0.0, 1.0) * 0.42) - 0.34, 0.0, 1.0)
    edge_wear *= mask_armor * (1.0 - border_groove)

    # A. Armor plates: lift from dark [53,54,56] -> crisp tactical slate-gunmetal [84,90,99]
    armor_lift = diff_src * 1.18 + np.array([31.0, 34.0, 40.0], dtype=np.float32)
    armor_detail = (brushed * 13.0 + noise_hi * 6.5 + noise_med * 8.0)[..., None]
    armor_col = armor_lift + armor_detail
    # Subtle worn bright-steel highlights on armor edges
    armor_col = armor_col * (1.0 - edge_wear[..., None] * 0.42) + np.array([154.0, 160.0, 168.0]) * (edge_wear[..., None] * 0.42)
    # Darken panel seam grooves, rivets & plate borders crisply
    groove_dark = (1.0 - 0.38 * panel_seam - 0.40 * rivet_map - 0.32 * border_groove)[..., None]
    armor_col *= groove_dark

    # B. Ballistic fabric & gloves: lift crushed black [8,9,10] -> readable charcoal [42,46,52]
    fab_lift = diff_src * 0.75 + np.array([34.0, 37.0, 42.0], dtype=np.float32)
    fab_detail = (fab_weave * 10.0 + noise_hi * 4.5 + glove_grip * 5.0)[..., None]
    fab_col = fab_lift + fab_detail
    fab_col *= (1.0 - 0.14 * mask_glove - 0.24 * border_groove)[..., None]

    # C. Anodized Amber / Copper Trim: tame blown-out peach-white hotspots -> rich tactical amber!
    trim_col = np.stack([
        np.clip(diff_src[..., 0] * 0.80 + 18.0, 0.0, 206.0),
        np.clip(diff_src[..., 1] * 0.72 + 4.0, 0.0, 108.0),
        np.clip(diff_src[..., 2] * 0.58 + 2.0, 0.0, 42.0),
    ], axis=-1)
    # Extra darkening on downward-facing pauldron bevel underside (the exact spot of the screenshot gash!)
    bevel_tame = 1.0 - 0.46 * pauldron_under * np.clip(-NY, 0.0, 1.0)
    trim_col *= (bevel_tame - 0.22 * trim_seam)[..., None]
    trim_col += (brushed * 8.0)[..., None]

    # D. Cyan Ballistic Visor: deep reflective sapphire-cyan with subtle hex micro-grid
    visor_col = np.stack([
        np.clip(diff_src[..., 0] * 0.55 + 14.0, 0.0, 110.0),
        np.clip(diff_src[..., 1] * 0.92 + 12.0, 0.0, 215.0),
        np.clip(diff_src[..., 2] * 1.02 + 18.0, 0.0, 248.0),
    ], axis=-1)
    visor_col -= (visor_hex * 20.0)[..., None]

    diff = (
        armor_col * mask_armor[..., None]
        + fab_col * mask_fabric[..., None]
        + trim_col * mask_trim[..., None]
        + visor_col * mask_visor[..., None]
    )
    diff *= (0.76 + 0.24 * ao)[..., None]
    diff = np.clip(diff, 0.0, 255.0).astype(np.uint8)

    # ── Packed ORM Map (R = AO, G = Roughness, B = Metalness) ────────────────────────────────────
    rough = (
        (0.44 + brushed * 0.08 + noise_med * 0.05 - edge_wear * 0.18 + panel_seam * 0.30 + rivet_map * 0.22) * mask_armor
        + (0.86 - fab_weave * 0.05) * mask_fabric
        + (0.50 + brushed * 0.04 + trim_seam * 0.20 + pauldron_under * 0.18) * mask_trim
        + (0.12 + visor_hex * 0.14) * mask_visor
    )
    rough = np.clip(rough, 0.08, 0.96)

    metal = (
        (0.68 + edge_wear * 0.18 - panel_seam * 0.42 - border_groove * 0.22) * mask_armor
        + 0.04 * mask_fabric
        + (0.58 - pauldron_under * 0.24 - trim_seam * 0.22) * mask_trim
        + (0.88 - visor_hex * 0.14) * mask_visor
    )
    metal = np.clip(metal, 0.0, 0.96)

    orm = np.stack([
        np.clip(ao * 255.0, 0, 255),
        np.clip(rough * 255.0, 0, 255),
        np.clip(metal * 255.0, 0, 255),
    ], axis=-1).astype(np.uint8)

    # ── Real High-Variance Tangent-Space Normal Map (gutter-free!) ───────────────────────────────
    height = (
        fab_weave * 0.78 * mask_fabric
        + glove_grip * 0.35 * mask_glove
        + (brushed * 0.22 + noise_hi * 0.10 + noise_med * 0.16) * mask_armor
        - panel_seam * 1.45
        - rivet_map * 0.95
        - border_groove * 0.85
        - trim_seam * 0.85
        + mask_trim * 0.42
        - visor_hex * 0.28
    ).astype(np.float32)

    # Dilate height BEFORE Sobel AND mask gradients strictly inside eroded islands so UV gutters
    # NEVER produce rainbow derivative spikes or bloat the lossless PNG!
    _, h_idx = ndimage.distance_transform_edt(~cov, return_indices=True)
    height_d = height[tuple(h_idx)]
    cov_inner = ndimage.binary_erosion(cov, iterations=2)

    dx = ndimage.sobel(height_d, axis=1) * 0.26 * cov_inner
    dy = ndimage.sobel(height_d, axis=0) * 0.26 * cov_inner

    # Blend with original baked normal map bevels (decoded to [-1, 1])
    orig_nx = (nrm_src[..., 0] / 255.0) * 2.0 - 1.0
    orig_ny = (nrm_src[..., 1] / 255.0) * 2.0 - 1.0
    orig_nz = np.maximum((nrm_src[..., 2] / 255.0) * 2.0 - 1.0, 0.2)

    nx = orig_nx * 1.25 - dx
    ny = orig_ny * 1.25 - dy
    nz = orig_nz
    nlen = np.maximum(np.sqrt(nx * nx + ny * ny + nz * nz), 1e-6)
    nx /= nlen
    ny /= nlen
    nz /= nlen

    normal = np.stack([
        np.clip((nx * 0.5 + 0.5) * 255.0, 0, 255),
        np.clip((ny * 0.5 + 0.5) * 255.0, 0, 255),
        np.clip((nz * 0.5 + 0.5) * 255.0, 0, 255),
    ], axis=-1).astype(np.uint8)

    # Dilate final maps cleanly outside UV islands so mipmaps never bleed black
    _, d_idx = ndimage.distance_transform_edt(~cov, return_indices=True)
    diff = diff[tuple(d_idx)]
    orm = orm[tuple(d_idx)]
    # Fill normal gutters with clean flat tangent normal (128, 128, 255) outside a 3px dilation band
    # -> silky mipmaps AND dramatically smaller lossless PNG!
    cov_dil = ndimage.binary_dilation(cov, iterations=3)
    normal_d = normal[tuple(d_idx)]
    flat_n = np.array([128, 128, 255], dtype=np.uint8)
    normal = np.where(cov_dil[..., None], normal_d, flat_n)

    print(f'[textures] diffuse mean={diff.mean(axis=(0,1)).round(1)} std={diff.std(axis=(0,1)).round(1)}')
    print(f'[textures] orm     mean={orm.mean(axis=(0,1)).round(1)} std={orm.std(axis=(0,1)).round(1)}')
    print(f'[textures] normal  mean={normal.mean(axis=(0,1)).round(1)} std={normal.std(axis=(0,1)).round(1)}')

    return Image.fromarray(diff), Image.fromarray(orm), Image.fromarray(normal)


# ── Main ─────────────────────────────────────────────────────────────────────────────────────────
def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--source-git', default='42faccb:assets/characters/operator.glb', help='git rev:path for lossless 2048² base')
    ap.add_argument('--out', default='assets/characters/operator.glb')
    ap.add_argument('--save-textures', default='', help='Optional dir to dump generated PNG/JPG maps for inspection')
    args = ap.parse_args()

    print(f'Loading base GLB from git show {args.source_git}...')
    raw_base = subprocess.check_output(['git', 'show', args.source_git])
    js, bn = parse_glb(raw_base)

    # Extract original 2048x2048 images
    imgs_orig = {}
    for im in js['images']:
        bv = js['bufferViews'][im['bufferView']]
        raw = bn[bv.get('byteOffset', 0) : bv.get('byteOffset', 0) + bv['byteLength']]
        imgs_orig[im['name']] = Image.open(io.BytesIO(raw))

    prim = js['meshes'][0]['primitives'][0]
    pos = read_acc(js, bn, prim['attributes']['POSITION'])
    nor = read_acc(js, bn, prim['attributes']['NORMAL'])
    uv = read_acc(js, bn, prim['attributes']['TEXCOORD_0'])
    tri = read_acc(js, bn, prim['indices']).reshape(-1, 3).astype(np.uint32)

    skin = js['skins'][0]
    joint_nodes = skin['joints']
    bone_names = [js['nodes'][ni]['name'] for ni in joint_nodes]
    bidx = {nm: i for i, nm in enumerate(bone_names)}

    # 1. Repair armpit bat-wings cleanly (watertight split-and-cap with non-degenerate fabric UV patch)
    diff_small = np.array(imgs_orig['diffuse'].convert('RGB').resize((TEX_SIZE, TEX_SIZE), Image.Resampling.LANCZOS))
    fabric_uv, fabric_uv_r = find_dark_fabric_uv(uv, pos, diff_small)
    pos, nor, uv, tri = repair_armpit_batwings(pos, nor, uv, tri, fabric_uv, fabric_uv_r)

    # Re-normalize vertex normals safety check
    nl = np.linalg.norm(nor, axis=1, keepdims=True)
    nor = np.where(nl > 1e-6, nor / np.maximum(nl, 1e-6), np.array([0, 1, 0], dtype=np.float32)).astype(np.float32)

    # Re-seat min Y to 0.000
    min_y = float(pos[:, 1].min())
    pos[:, 1] -= min_y

    # 1b. Conform wrist/palm/finger mesh vertices cleanly onto Mesh2Motion bones & IBMs
    #     (keeps ALL 66 bone transforms, IBMs, and `socket_hand` untouched for all 28 anim GLBs!)
    bone_world = compute_node_world_mats(js)
    print('[hands] Conforming sculpted wrists/palms/fingers onto Mesh2Motion skeleton...')
    pos, nor = conform_hands_to_skeleton(pos, nor, tri, bone_world)

    # 2. Re-skin with all 30 finger bones (exact bone-ray projection) + tightened armor weights
    print('[skin] Re-skinning mesh with 52 active bones (22 primary + 30 finger phalanges)...')
    joints_out, weights_out = compute_skin_weights(pos, tri, bone_names, bidx, bone_world)

    # Sanity checks
    wsum = weights_out.sum(axis=1)
    assert np.all(np.isfinite(pos)) and np.all(np.isfinite(nor)) and np.all(np.isfinite(weights_out)), 'NaNs found!'
    assert np.max(np.abs(wsum - 1.0)) < 1e-4, f'Bad weight sum max err={np.max(np.abs(wsum - 1.0))}'

    # 3. Procedural 3D-aware PUBG-grade PBR texture upgrade
    diff_img, orm_img, nrm_img = enhance_pbr_textures(
        imgs_orig['diffuse'], imgs_orig['orm'], imgs_orig['normal'],
        pos, nor, uv, tri, size=TEX_SIZE
    )

    # Save optional debug copies
    if args.save_textures:
        os.makedirs(args.save_textures, exist_ok=True)
        diff_img.save(os.path.join(args.save_textures, 'new_diffuse.png'))
        orm_img.save(os.path.join(args.save_textures, 'new_orm.png'))
        nrm_img.save(os.path.join(args.save_textures, 'new_normal.png'))

    # Encode: diffuse = crisp 4:4:4 JPEG q=90; orm & normal = LOSSLESS PNG!
    b_diff = io.BytesIO()
    diff_img.save(b_diff, format='JPEG', quality=90, optimize=True, subsampling=0)
    diff_bytes = b_diff.getvalue()

    b_orm = io.BytesIO()
    orm_img.save(b_orm, format='PNG', optimize=True, compress_level=9)
    orm_bytes = b_orm.getvalue()

    b_nrm = io.BytesIO()
    nrm_img.save(b_nrm, format='PNG', optimize=True, compress_level=9)
    nrm_bytes = b_nrm.getvalue()

    print(f'[encode] diffuse={len(diff_bytes)//1024}KB (JPG q90 4:4:4), orm={len(orm_bytes)//1024}KB (PNG lossless), normal={len(nrm_bytes)//1024}KB (PNG lossless)')

    # 4. Pack clean single-mesh single-material GLB
    ibm_raw = read_acc(js, bn, skin['inverseBindMatrices'])
    V = len(pos)
    use_u16 = V < 65535
    idx_arr = tri.reshape(-1).astype(np.uint16 if use_u16 else np.uint32)

    parts = []
    bvs = []
    def add_bv(buf: bytes, target=None):
        off = sum(align4(len(p)) for p in parts)
        bv = {'buffer': 0, 'byteOffset': off, 'byteLength': len(buf)}
        if target is not None:
            bv['target'] = target
        bvs.append(bv)
        parts.append(buf)
        return len(bvs) - 1

    accs = []
    def add_acc(bv_idx, comp_type, count, typ, mn=None, mx=None):
        a = {'bufferView': bv_idx, 'componentType': comp_type, 'count': int(count), 'type': typ}
        if mn is not None:
            a['min'] = [float(x) for x in mn]
        if mx is not None:
            a['max'] = [float(x) for x in mx]
        accs.append(a)
        return len(accs) - 1

    pos_a = add_acc(add_bv(pos.tobytes(), 34962), 5126, V, 'VEC3', pos.min(axis=0), pos.max(axis=0))
    nor_a = add_acc(add_bv(nor.tobytes(), 34962), 5126, V, 'VEC3')
    uv_a  = add_acc(add_bv(uv.tobytes(), 34962), 5126, V, 'VEC2')
    j_a   = add_acc(add_bv(joints_out.tobytes(), 34962), 5121, V, 'VEC4')
    w_a   = add_acc(add_bv(weights_out.tobytes(), 34962), 5126, V, 'VEC4')
    i_a   = add_acc(add_bv(idx_arr.tobytes(), 34963), 5123 if use_u16 else 5125, len(idx_arr), 'SCALAR')
    ibm_a = add_acc(add_bv(ibm_raw.astype(np.float32).tobytes()), 5126, len(joint_nodes), 'MAT4')

    diff_bv = add_bv(diff_bytes)
    orm_bv  = add_bv(orm_bytes)
    nrm_bv  = add_bv(nrm_bytes)

    out_json = {
        'asset': {
            'version': '2.0',
            'generator': 'gearwright/scripts/rebuild-operator.py',
            'copyright': 'CC0 1.0 Universal (mesh: mint.gg sci-fi-soldier-character; rig: Mesh2Motion)',
        },
        'scene': js['scene'],
        'scenes': js['scenes'],
        'nodes': js['nodes'],
        'skins': [{
            'name': 'Armature',
            'inverseBindMatrices': ibm_a,
            'joints': joint_nodes,
        }],
        'meshes': [{
            'name': 'OperatorBody',
            'primitives': [{
                'attributes': {
                    'POSITION': pos_a,
                    'NORMAL': nor_a,
                    'TEXCOORD_0': uv_a,
                    'JOINTS_0': j_a,
                    'WEIGHTS_0': w_a,
                },
                'indices': i_a,
                'material': 0,
            }],
        }],
        'materials': [{
            'name': 'Operator_Armor_PBR',
            'pbrMetallicRoughness': {
                'baseColorFactor': [1, 1, 1, 1],
                'metallicFactor': 1,
                'roughnessFactor': 1,
                'baseColorTexture': {'index': 0},
                'metallicRoughnessTexture': {'index': 1},
            },
            'occlusionTexture': {'index': 1, 'strength': 1.0},
            'normalTexture': {'index': 2, 'scale': 1.0},
            'emissiveFactor': [0, 0, 0],
            'alphaMode': 'OPAQUE',
            'doubleSided': False,
        }],
        'textures': [{'source': 0}, {'source': 1}, {'source': 2}],
        'samplers': js.get('samplers', [{'magFilter': 9729, 'minFilter': 9987, 'wrapS': 10497, 'wrapT': 10497}]),
        'images': [
            {'name': 'diffuse', 'mimeType': 'image/jpeg', 'bufferView': diff_bv},
            {'name': 'orm',     'mimeType': 'image/png',  'bufferView': orm_bv},
            {'name': 'normal',  'mimeType': 'image/png',  'bufferView': nrm_bv},
        ],
        'accessors': accs,
        'bufferViews': bvs,
        'buffers': [{'byteLength': 0}],
    }

    write_glb(args.out, out_json, parts)
    final_data = open(args.out, 'rb').read()
    sha = hashlib.sha256(final_data).hexdigest()
    print(f'\nWrote {args.out}: {len(final_data):,} B ({len(final_data)/1048576:.2f} MB), verts={V}, tris={len(tri)}, sha256={sha}')


if __name__ == '__main__':
    main()
