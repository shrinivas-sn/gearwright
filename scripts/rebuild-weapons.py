#!/usr/bin/env python3
"""
Reproducible procedural hard-surface builder for all 6 Gearwright v4.0.0 weapon GLBs.

Replaces the coarse Sculpta box-primitive exports with detailed, chamfered, multi-material
glTF 2.0 binary assets while preserving exact runtime invariants:
  - Coordinate system: glTF Y-up (+Y up, +Z muzzle forward, -Z buttstock, +X ejection/bolt side,
    -X shotgun side-saddle / SMG charging-handle side). Origin (0,0,0) = rear grip palm center.
  - Exact muzzle tip (max.z) and buttstock (min.z) matching `WEAPON_MUZZLE_LOCAL_Z` in
    `src/core/weapon-mount.ts` and `WEAPON_GRIP_SPECS`.
  - Exact node names (`receiver`, `polymer`, `accent`, and `optic_lens` where present) and
    linear PBR material factors compatible with `tuneWeaponVisualMaterials()` in
    `src/adapters/v4-assets.ts`.
  - Uncompressed glTF 2.0 binary (no Meshopt/Draco) with uint16 indices and normalized uint8
    VEC4 `COLOR_0` carrying cross-part crevice ambient occlusion + subtle sub-part tonal shading.

Usage:
  python scripts/rebuild-weapons.py
  python scripts/rebuild-weapons.py --only ar,pistol
"""

from __future__ import annotations

import argparse
import json
import math
import os
import struct
from dataclasses import dataclass, field
from typing import Iterable, List, Optional, Sequence, Tuple

import numpy as np

GLB_MAGIC = 0x46546C67
CHUNK_JSON = 0x4E4F534A
CHUNK_BIN = 0x004E4942
ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..'))
MODELS_DIR = os.path.join(ROOT, 'assets', 'models')

# Tuned linear PBR factors (preserving exact material/node names & hue families for
# `tuneWeaponVisualMaterials()`; lifted slightly cooler/brighter on gunmetal steel so
# receivers catch crisp brushed-steel highlights instead of turning murky brown under warm lights).
MATERIALS = {
    'ar_gunmetal':     ([0.105, 0.126, 0.162, 1.0], 0.78, 0.36, None),
    'ar_polymer':      ([0.056, 0.060, 0.048, 1.0], 0.00, 0.70, None),
    'ar_brass':        ([0.580, 0.360, 0.105, 1.0], 0.86, 0.34, None),
    'ar_optic_lens':   ([0.00719441, 0.09462964, 0.13286833, 1.0], 0.10, 0.08, [0.01341175, 0.27383846, 0.36724651]),

    'dmr_gunmetal':    ([0.110, 0.126, 0.152, 1.0], 0.78, 0.36, None),
    'dmr_tan':         ([0.145, 0.116, 0.064, 1.0], 0.00, 0.70, None),
    'dmr_brass':       ([0.580, 0.370, 0.112, 1.0], 0.86, 0.34, None),
    'dmr_optic_lens':  ([0.00489631, 0.06372380, 0.14731899, 1.0], 0.10, 0.08, [0.01002283, 0.17886750, 0.39312321]),

    'pistol_gunmetal': ([0.112, 0.132, 0.168, 1.0], 0.78, 0.34, None),
    'pistol_polymer':  ([0.046, 0.050, 0.059, 1.0], 0.00, 0.70, None),
    'pistol_brass':    ([0.580, 0.360, 0.105, 1.0], 0.86, 0.34, None),

    'shotgun_steel':   ([0.098, 0.106, 0.132, 1.0], 0.78, 0.37, None),
    'shotgun_walnut':  ([0.168, 0.060, 0.022, 1.0], 0.00, 0.64, None),
    'shotgun_brass':   ([0.640, 0.375, 0.082, 1.0], 0.86, 0.34, None),

    'smg_gunmetal':    ([0.098, 0.112, 0.148, 1.0], 0.78, 0.36, None),
    'smg_polymer':     ([0.044, 0.060, 0.086, 1.0], 0.00, 0.70, None),
    'smg_brass':       ([0.640, 0.335, 0.060, 1.0], 0.86, 0.34, None),
    'smg_optic_lens':  ([0.17064494, 0.06372380, 0.00489631, 1.0], 0.10, 0.08, [0.42003334, 0.13286833, 0.00719441]),

    'sniper_gunmetal':   ([0.092, 0.106, 0.142, 1.0], 0.78, 0.36, None),
    'sniper_pine':       ([0.044, 0.080, 0.048, 1.0], 0.00, 0.68, None),
    'sniper_brass':      ([0.580, 0.350, 0.095, 1.0], 0.86, 0.34, None),
    'sniper_optic_lens': ([0.00489631, 0.08353512, 0.06372380, 1.0], 0.10, 0.08, [0.01002283, 0.25295013, 0.16264722]),
}

# Exact original weapon AABBs for strict verification.
ORIGINAL_BOUNDS = {
    'weapon_ar_vanguard':      ((-0.028, -0.1272, -0.277),  (0.028, 0.188, 0.585)),
    'weapon_dmr_longline':     ((-0.031, -0.0754, -0.307),  (0.031, 0.193, 0.766)),
    'weapon_pistol_fitter':    ((-0.017, -0.0699, -0.0469), (0.017, 0.089, 0.171)),
    'weapon_shotgun_yardboss': ((-0.037, -0.0600, -0.304),  (0.030, 0.127, 0.640)),
    'weapon_smg_rumble':       ((-0.042, -0.1571, -0.214),  (0.027, 0.167, 0.349)),
    'weapon_sniper_tallpine':  ((-0.034, -0.0676, -0.294),  (0.070, 0.204, 0.916)),
}


# ── Mesh Container & Geometry Primitives ─────────────────────────────────────────────────────────
@dataclass
class SubMesh:
    verts: np.ndarray        # (N, 3) float32
    tris: np.ndarray         # (M, 3) int32, CCW outward
    tint: Tuple[float, float, float] = (1.0, 1.0, 1.0)
    ao_bias: float = 0.0     # negative darkens crevices/recesses; positive lifts highlights
    crease_deg: float = 44.0
    no_ao: bool = False      # e.g. optic lens or bright interior accent


@dataclass
class Part:
    name: str
    material: str
    submeshes: List[SubMesh] = field(default_factory=list)
    bake_ao: bool = True

    def add(self, sm: SubMesh, pos=(0.0, 0.0, 0.0), rot_xyz=(0.0, 0.0, 0.0),
            tint=None, ao_bias=None, crease_deg=None, no_ao=None) -> SubMesh:
        v = sm.verts.copy()
        rx, ry, rz = rot_xyz
        if abs(rx) > 1e-8:
            c, s = math.cos(rx), math.sin(rx)
            y = v[:, 1] * c - v[:, 2] * s
            z = v[:, 1] * s + v[:, 2] * c
            v[:, 1], v[:, 2] = y, z
        if abs(ry) > 1e-8:
            c, s = math.cos(ry), math.sin(ry)
            x = v[:, 0] * c + v[:, 2] * s
            z = -v[:, 0] * s + v[:, 2] * c
            v[:, 0], v[:, 2] = x, z
        if abs(rz) > 1e-8:
            c, s = math.cos(rz), math.sin(rz)
            x = v[:, 0] * c - v[:, 1] * s
            y = v[:, 0] * s + v[:, 1] * c
            v[:, 0], v[:, 1] = x, y
        v += np.array(pos, dtype=np.float32)
        out = SubMesh(
            verts=v,
            tris=sm.tris.copy(),
            tint=sm.tint if tint is None else (float(tint), float(tint), float(tint)) if isinstance(tint, (int, float)) else tint,
            ao_bias=sm.ao_bias if ao_bias is None else ao_bias,
            crease_deg=sm.crease_deg if crease_deg is None else crease_deg,
            no_ao=sm.no_ao if no_ao is None else no_ao,
        )
        self.submeshes.append(out)
        return out


def ensure_outward_ccw(verts: np.ndarray, tris: np.ndarray) -> np.ndarray:
    """Ensure closed mesh triangles have positive signed volume (outward CCW normals)."""
    v0 = verts[tris[:, 0]]
    v1 = verts[tris[:, 1]]
    v2 = verts[tris[:, 2]]
    vol = np.sum(np.einsum('ij,ij->i', v0, np.cross(v1, v2))) / 6.0
    if vol < 0.0:
        return tris[:, [0, 2, 1]].copy()
    return tris


def _signed_area_2d(pts: Sequence[Tuple[float, float]]) -> float:
    a = 0.0
    n = len(pts)
    for i in range(n):
        x0, y0 = pts[i]
        x1, y1 = pts[(i + 1) % n]
        a += x0 * y1 - x1 * y0
    return 0.5 * a


def _point_in_tri_2d(px, py, ax, ay, bx, by, cx, cy) -> bool:
    d1 = (px - bx) * (ay - by) - (ax - bx) * (py - by)
    d2 = (px - cx) * (by - cy) - (bx - cx) * (py - cy)
    d3 = (px - ax) * (cy - ay) - (cx - ax) * (py - ay)
    has_neg = (d1 < -1e-9) or (d2 < -1e-9) or (d3 < -1e-9)
    has_pos = (d1 > 1e-9) or (d2 > 1e-9) or (d3 > 1e-9)
    return not (has_neg and has_pos)


def triangulate_2d(pts: Sequence[Tuple[float, float]]) -> List[Tuple[int, int, int]]:
    """Ear-clipping triangulation for simple CCW 2D polygon."""
    n = len(pts)
    if n < 3:
        return []
    idx = list(range(n))
    tris: List[Tuple[int, int, int]] = []
    guard = 0
    while len(idx) > 3 and guard < n * n + 20:
        guard += 1
        clipped = False
        m = len(idx)
        for i in range(m):
            a, b, c = idx[(i - 1) % m], idx[i], idx[(i + 1) % m]
            ax, ay = pts[a]
            bx, by = pts[b]
            cx, cy = pts[c]
            cross = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax)
            if cross <= 1e-10:
                continue
            inside = False
            for j in idx:
                if j in (a, b, c):
                    continue
                if _point_in_tri_2d(pts[j][0], pts[j][1], ax, ay, bx, by, cx, cy):
                    inside = True
                    break
            if not inside:
                tris.append((a, b, c))
                idx.pop(i)
                clipped = True
                break
        if not clipped:
            # Fallback fan for nearly collinear vertices
            tris.append((idx[0], idx[1], idx[2]))
            idx.pop(1)
    if len(idx) == 3:
        tris.append((idx[0], idx[1], idx[2]))
    return tris


def inset_poly_2d(pts: Sequence[Tuple[float, float]], dist: float) -> List[Tuple[float, float]]:
    """Offset CCW 2D polygon inward by `dist` with miter clamping."""
    n = len(pts)
    out = []
    for i in range(n):
        p0 = np.array(pts[(i - 1) % n], dtype=np.float64)
        p1 = np.array(pts[i], dtype=np.float64)
        p2 = np.array(pts[(i + 1) % n], dtype=np.float64)
        e1 = p1 - p0
        e2 = p2 - p1
        l1 = np.linalg.norm(e1)
        l2 = np.linalg.norm(e2)
        if l1 < 1e-9 or l2 < 1e-9:
            out.append((float(p1[0]), float(p1[1])))
            continue
        e1 /= l1
        e2 /= l2
        # Left (inward) normals for CCW polygon
        n1 = np.array([-e1[1], e1[0]])
        n2 = np.array([-e2[1], e2[0]])
        bis = n1 + n2
        bl = np.linalg.norm(bis)
        if bl < 1e-6:
            offset = n1 * dist
        else:
            bis /= bl
            denom = max(float(np.dot(bis, n1)), 0.48)
            offset = bis * min(dist / denom, dist * 1.9)
        q = p1 + offset
        out.append((float(q[0]), float(q[1])))
    return out


def extrude_zy(poly_zy: Sequence[Tuple[float, float]], width: float,
               bevel: float = 0.0, bevel_inset: Optional[float] = None,
               crease_deg: float = 42.0) -> SubMesh:
    """
    Extrude a 2D (z, y) side-profile polygon symmetrically along X with optional chamfered sides.
    """
    pts = list(poly_zy)
    # Remove consecutive duplicate points
    clean = []
    for p in pts:
        if not clean or math.hypot(p[0] - clean[-1][0], p[1] - clean[-1][1]) > 1e-6:
            clean.append(p)
    if len(clean) > 2 and math.hypot(clean[0][0] - clean[-1][0], clean[0][1] - clean[-1][1]) < 1e-6:
        clean.pop()
    pts = clean
    if _signed_area_2d(pts) < 0.0:
        pts.reverse()
    n = len(pts)
    hw = width * 0.5
    if bevel > 1e-6 and bevel < hw * 0.9:
        inset = bevel * 0.85 if bevel_inset is None else bevel_inset
        inner = inset_poly_2d(pts, inset)
        # Validate no inverted area after inset
        if _signed_area_2d(inner) <= _signed_area_2d(pts) * 0.05:
            inner = None
    else:
        inner = None

    verts: List[List[float]] = []
    tris: List[List[int]] = []

    def add_ring(p2d, x):
        start = len(verts)
        for z, y in p2d:
            verts.append([x, y, z])
        return start

    def bridge(r0, r1):
        for i in range(n):
            j = (i + 1) % n
            a, b = r0 + i, r0 + j
            c, d = r1 + j, r1 + i
            tris.append([a, b, c])
            tris.append([a, c, d])

    cap_tris = triangulate_2d(pts)
    if inner is None:
        r_neg = add_ring(pts, -hw)
        r_pos = add_ring(pts, +hw)
        bridge(r_neg, r_pos)
        for a, b, c in cap_tris:
            tris.append([r_pos + a, r_pos + b, r_pos + c])
            tris.append([r_neg + a, r_neg + c, r_neg + b])
    else:
        r0 = add_ring(inner, -hw)
        r1 = add_ring(pts, -hw + bevel)
        r2 = add_ring(pts, +hw - bevel)
        r3 = add_ring(inner, +hw)
        bridge(r0, r1)
        bridge(r1, r2)
        bridge(r2, r3)
        for a, b, c in cap_tris:
            tris.append([r3 + a, r3 + b, r3 + c])
            tris.append([r0 + a, r0 + c, r0 + b])

    v_arr = np.array(verts, dtype=np.float32)
    t_arr = ensure_outward_ccw(v_arr, np.array(tris, dtype=np.int32))
    return SubMesh(v_arr, t_arr, crease_deg=crease_deg)


def chamfer_box(sx: float, sy: float, sz: float, c: float = 0.0025, crease_deg: float = 40.0) -> SubMesh:
    """True beveled/chamfered box centered at origin with full edge chamfers."""
    hx, hy, hz = sx * 0.5, sy * 0.5, sz * 0.5
    c = min(c, hx * 0.45, hy * 0.45, hz * 0.45)
    if c <= 1e-6:
        return box(sx, sy, sz)
    # 2D octagon profile in (z, y) extruded along X with bevel c
    pts = [
        (-hz + c, -hy), (hz - c, -hy),
        (hz, -hy + c),  (hz, hy - c),
        (hz - c, hy),   (-hz + c, hy),
        (-hz, hy - c),  (-hz, -hy + c),
    ]
    return extrude_zy(pts, sx, bevel=c, bevel_inset=c, crease_deg=crease_deg)


def box(sx: float, sy: float, sz: float) -> SubMesh:
    hx, hy, hz = sx * 0.5, sy * 0.5, sz * 0.5
    v = np.array([
        [-hx, -hy, -hz], [hx, -hy, -hz], [hx, hy, -hz], [-hx, hy, -hz],
        [-hx, -hy,  hz], [hx, -hy,  hz], [hx, hy,  hz], [-hx, hy,  hz],
    ], dtype=np.float32)
    t = np.array([
        [0, 2, 1], [0, 3, 2],  # -Z
        [4, 5, 6], [4, 6, 7],  # +Z
        [0, 1, 5], [0, 5, 4],  # -Y
        [3, 6, 2], [3, 7, 6],  # +Y
        [0, 4, 7], [0, 7, 3],  # -X
        [1, 2, 6], [1, 6, 5],  # +X
    ], dtype=np.int32)
    return SubMesh(v, ensure_outward_ccw(v, t), crease_deg=35.0)


def loft_z(rings: Sequence[Tuple[float, Sequence[Tuple[float, float]]]],
           cap_start: bool = True, cap_end: bool = True, crease_deg: float = 48.0) -> SubMesh:
    """Loft matching-count 2D (x, y) CCW rings along Z."""
    assert len(rings) >= 2
    n = len(rings[0][1])
    verts: List[List[float]] = []
    tris: List[List[int]] = []
    starts: List[int] = []
    for z, xy in rings:
        assert len(xy) == n
        starts.append(len(verts))
        for x, y in xy:
            verts.append([x, y, z])
    for k in range(len(rings) - 1):
        r0, r1 = starts[k], starts[k + 1]
        for i in range(n):
            j = (i + 1) % n
            tris.append([r0 + i, r0 + j, r1 + j])
            tris.append([r0 + i, r1 + j, r1 + i])
    if cap_start:
        c_idx = len(verts)
        z0, xy0 = rings[0]
        cx = sum(p[0] for p in xy0) / n
        cy = sum(p[1] for p in xy0) / n
        verts.append([cx, cy, z0])
        r0 = starts[0]
        for i in range(n):
            j = (i + 1) % n
            tris.append([c_idx, r0 + j, r0 + i])
    if cap_end:
        c_idx = len(verts)
        z1, xy1 = rings[-1]
        cx = sum(p[0] for p in xy1) / n
        cy = sum(p[1] for p in xy1) / n
        verts.append([cx, cy, z1])
        r1 = starts[-1]
        for i in range(n):
            j = (i + 1) % n
            tris.append([c_idx, r1 + i, r1 + j])
    v_arr = np.array(verts, dtype=np.float32)
    t_arr = ensure_outward_ccw(v_arr, np.array(tris, dtype=np.int32))
    return SubMesh(v_arr, t_arr, crease_deg=crease_deg)


def octagon_ring(rx: float, ry: float, chamfer: float = 0.34, cy: float = 0.0) -> List[Tuple[float, float]]:
    c = chamfer
    return [
        (-rx * (1 - c), cy - ry), (rx * (1 - c), cy - ry),
        (rx, cy - ry * (1 - c)),  (rx, cy + ry * (1 - c)),
        (rx * (1 - c), cy + ry),  (-rx * (1 - c), cy + ry),
        (-rx, cy + ry * (1 - c)), (-rx, cy - ry * (1 - c)),
    ]


def circle_ring(r: float, segs: int = 16, phase: float = 0.0,
                flute_n: int = 0, flute_depth: float = 0.0, cy: float = 0.0) -> List[Tuple[float, float]]:
    pts = []
    for i in range(segs):
        a = phase + 2.0 * math.pi * i / segs
        rr = r
        if flute_n > 0 and flute_depth > 0.0:
            # Crisp concave flute valleys using raised cosine
            wave = max(0.0, math.cos(flute_n * a))
            rr = r - flute_depth * (wave ** 2)
        pts.append((math.cos(a) * rr, cy + math.sin(a) * rr))
    return pts


def revolve_z(rz_pairs: Sequence[Tuple[float, float]], segs: int = 16,
              cap_start: bool = True, cap_end: bool = True,
              flute_z_range: Optional[Tuple[float, float]] = None,
              flute_n: int = 0, flute_depth: float = 0.0,
              phase: float = 0.0, crease_deg: float = 52.0) -> SubMesh:
    """Revolve (radius, z) pairs around Z axis. Supports fluted barrel spans."""
    rings = []
    for r, z in rz_pairs:
        fn, fd = 0, 0.0
        if flute_z_range is not None and flute_z_range[0] <= z <= flute_z_range[1]:
            fn, fd = flute_n, flute_depth
        rings.append((z, circle_ring(r, segs=segs, phase=phase, flute_n=fn, flute_depth=fd)))
    return loft_z(rings, cap_start=cap_start, cap_end=cap_end, crease_deg=crease_deg)


def hollow_tube_z(r_out: float, r_in: float, z0: float, z1: float, segs: int = 16,
                  r_out_end: Optional[float] = None, r_in_end: Optional[float] = None,
                  crease_deg: float = 50.0) -> SubMesh:
    """Closed watertight hollow cylinder along Z (for recessed muzzles, optic bezels, hoods)."""
    ro1 = r_out if r_out_end is None else r_out_end
    ri1 = r_in if r_in_end is None else r_in_end
    verts: List[List[float]] = []
    tris: List[List[int]] = []
    for z, r in ((z0, r_out), (z1, ro1), (z1, ri1), (z0, r_in)):
        for x, y in circle_ring(r, segs=segs):
            verts.append([x, y, z])
    for k in range(4):
        r0 = k * segs
        r1 = ((k + 1) % 4) * segs
        for i in range(segs):
            j = (i + 1) % segs
            tris.append([r0 + i, r0 + j, r1 + j])
            tris.append([r0 + i, r1 + j, r1 + i])
    v_arr = np.array(verts, dtype=np.float32)
    t_arr = ensure_outward_ccw(v_arr, np.array(tris, dtype=np.int32))
    return SubMesh(v_arr, t_arr, crease_deg=crease_deg)


def cyl_axis(r: float, length: float, segs: int = 14, axis: str = 'z',
             r2: Optional[float] = None, crease_deg: float = 52.0) -> SubMesh:
    rr2 = r if r2 is None else r2
    hl = length * 0.5
    sm = revolve_z([(r, -hl), (rr2, hl)], segs=segs, crease_deg=crease_deg)
    if axis == 'z':
        return sm
    v = sm.verts.copy()
    if axis == 'y':
        # Rotate +Z -> +Y (around X by -90 deg)
        v[:, 1], v[:, 2] = sm.verts[:, 2], -sm.verts[:, 1]
    elif axis == 'x':
        # Rotate +Z -> +X (around Y by +90 deg)
        v[:, 0], v[:, 2] = sm.verts[:, 2], -sm.verts[:, 0]
    return SubMesh(v, ensure_outward_ccw(v, sm.tris), crease_deg=crease_deg)


def add_picatinny_rail(part: Part, z0: float, z1: float, y_base: float,
                       width: float = 0.022, height: float = 0.010,
                       pitch: float = 0.014, teeth_ratio: float = 0.56,
                       invert: bool = False, tint: float = 0.90) -> None:
    """Build a crisp notched 1913 Picatinny rail along [z0, z1] sitting on y_base."""
    length = z1 - z0
    zc = 0.5 * (z0 + z1)
    sgn = -1.0 if invert else 1.0
    stem_h = height * 0.52
    # Narrower base dovetail spine
    part.add(
        chamfer_box(width * 0.78, stem_h, length, c=0.0012),
        pos=(0.0, y_base + sgn * stem_h * 0.5, zc),
        tint=tint * 0.78, ao_bias=-0.10,
    )
    # Cross-slotted angled recoil lugs
    n_teeth = max(2, int(length / pitch))
    step = length / n_teeth
    tooth_len = step * teeth_ratio
    tooth_h = height * 0.56
    for i in range(n_teeth):
        tz = z0 + (i + 0.5) * step
        part.add(
            chamfer_box(width, tooth_h, tooth_len, c=0.0014),
            pos=(0.0, y_base + sgn * (height - tooth_h * 0.5), tz),
            tint=tint, ao_bias=0.0,
        )


def add_barrel_with_bore(part: Part, z0: float, z1: float, y: float,
                         r_out: float, r_bore: float, segs: int = 16,
                         flute_z: Optional[Tuple[float, float]] = None,
                         flute_n: int = 0, flute_depth: float = 0.0,
                         tint: float = 0.88) -> None:
    """Barrel cylinder ending with a dark recessed bore cavity at z1."""
    bore_depth = min(0.022, (z1 - z0) * 0.25)
    z_solid_end = z1 - bore_depth
    if flute_z is not None and flute_n > 0:
        f0, f1 = flute_z
        rz = [
            (r_out, z0),
            (r_out, max(z0 + 0.004, f0 - 0.006)),
            (r_out, f0),
            (r_out, f1),
            (r_out, min(z_solid_end - 0.004, f1 + 0.006)),
            (r_out, z_solid_end),
        ]
        part.add(revolve_z(rz, segs=segs, flute_z_range=(f0, f1),
                           flute_n=flute_n, flute_depth=flute_depth),
                 pos=(0.0, y, 0.0), tint=tint)
    else:
        part.add(revolve_z([(r_out, z0), (r_out, z_solid_end)], segs=segs),
                 pos=(0.0, y, 0.0), tint=tint)
    # Recessed muzzle collar lip
    part.add(hollow_tube_z(r_out, r_bore, z_solid_end, z1, segs=segs),
             pos=(0.0, y, 0.0), tint=tint * 0.72, ao_bias=-0.16)
    # Dark inner bore plug
    part.add(revolve_z([(r_bore * 1.02, z_solid_end - 0.001), (r_bore * 1.02, z_solid_end + 0.002)], segs=10),
             pos=(0.0, y, 0.0), tint=0.22, ao_bias=-0.35, no_ao=True)


def add_scope(part: Part, lens_part: Part, accent_part: Part,
              z_eye: float, z_obj: float, y_rail_top: float, y_axis: float,
              r_tube: float, r_obj: float, r_eye: float,
              ring_zs: Tuple[float, float], z_turret: float,
              turret_h: float = 0.020, has_throw_lever: bool = True,
              has_parallax: bool = True, tube_segs: int = 16) -> None:
    """Detailed tactical scope with smooth bell tapers, sunshade lip, split rings & knurled turrets."""
    # Recessed lens positions inside sunshade/eyepiece lips
    z_obj_lens = z_obj - 0.012
    z_eye_lens = z_eye + 0.009
    z_tube_rear = z_eye + 0.048
    z_tube_front = z_obj - 0.072

    # Main scope tube profile: eyepiece bevel -> tube -> smooth objective taper -> sunshade base
    rz = [
        (r_eye * 0.94, z_eye + 0.010),
        (r_eye,        z_eye + 0.018),
        (r_eye,        z_eye + 0.042),
        (r_tube,       z_tube_rear + 0.014),
        (r_tube,       z_tube_front),
        (r_obj * 0.90, z_obj - 0.040),
        (r_obj,        z_obj - 0.026),
        (r_obj,        z_obj - 0.010),
    ]
    part.add(revolve_z(rz, segs=tube_segs), pos=(0.0, y_axis, 0.0), tint=0.88)

    # Objective hollow sunshade hood + eyepiece bezel lip
    part.add(hollow_tube_z(r_obj, r_obj * 0.85, z_obj - 0.012, z_obj, segs=tube_segs),
             pos=(0.0, y_axis, 0.0), tint=0.80, ao_bias=-0.10)
    part.add(hollow_tube_z(r_eye, r_eye * 0.82, z_eye, z_eye + 0.012, segs=max(12, tube_segs - 2)),
             pos=(0.0, y_axis, 0.0), tint=0.76, ao_bias=-0.12)

    # Turret saddle cube at z_turret
    saddle = r_tube * 2.15
    part.add(chamfer_box(saddle, saddle, 0.036, c=0.003),
             pos=(0.0, y_axis, z_turret), tint=0.84)

    # Split-clamp rings + Picatinny rail cross-bolts
    ring_w = r_tube * 2.55
    base_h = (y_axis - r_tube * 0.5) - y_rail_top
    for rz_pos in ring_zs:
        # Lower base mount
        part.add(chamfer_box(ring_w * 0.86, base_h + 0.008, 0.022, c=0.0022),
                 pos=(0.0, y_rail_top + (base_h + 0.008) * 0.5, rz_pos), tint=0.78, ao_bias=-0.06)
        # Ring collar hugging tube
        part.add(hollow_tube_z(r_tube * 1.28, r_tube * 0.98, rz_pos - 0.011, rz_pos + 0.011, segs=12),
                 pos=(0.0, y_axis, 0.0), tint=0.82)
        # Side clamping flanges
        part.add(chamfer_box(ring_w * 1.06, 0.012, 0.020, c=0.0018),
                 pos=(0.0, y_axis, rz_pos), tint=0.90)
        # Brass clamping hex nuts on +X side
        accent_part.add(cyl_axis(0.0035, 0.008, segs=6, axis='x'),
                        pos=(ring_w * 0.55, y_axis, rz_pos), tint=0.78)
        accent_part.add(cyl_axis(0.0035, 0.008, segs=6, axis='x'),
                        pos=(ring_w * 0.45, y_rail_top + 0.008, rz_pos), tint=0.78)

    # Zoom throw lever near eyepiece
    if has_throw_lever:
        part.add(chamfer_box(0.008, 0.018, 0.009, c=0.0014),
                 pos=(-r_eye * 0.48, y_axis + r_eye * 0.96, z_eye + 0.044),
                 rot_xyz=(0.0, 0.0, 0.42), tint=0.92)

    # Knurled elevation (top), windage (+X), and optional parallax (-X) turrets
    r_tur = r_tube * 0.62
    accent_part.add(revolve_z([(r_tur * 0.88, 0.0), (r_tur, 0.003), (r_tur, turret_h - 0.003), (r_tur * 0.86, turret_h)],
                              segs=10, flute_z_range=(0.003, turret_h - 0.003), flute_n=5, flute_depth=r_tur * 0.09),
                    pos=(0.0, y_axis + r_tube * 0.92, z_turret),
                    rot_xyz=(-math.pi * 0.5, 0.0, 0.0), tint=0.66)
    accent_part.add(revolve_z([(r_tur * 0.82, 0.0), (r_tur * 0.92, 0.003), (r_tur * 0.92, turret_h * 0.85 - 0.003), (r_tur * 0.80, turret_h * 0.85)],
                              segs=10, flute_z_range=(0.003, turret_h * 0.85 - 0.003), flute_n=5, flute_depth=r_tur * 0.08),
                    pos=(r_tube * 0.92, y_axis, z_turret),
                    rot_xyz=(0.0, math.pi * 0.5, 0.0), tint=0.66)
    if has_parallax:
        part.add(revolve_z([(r_tur * 0.80, 0.0), (r_tur * 0.88, 0.003), (r_tur * 0.88, turret_h * 0.68 - 0.003), (r_tur * 0.78, turret_h * 0.68)],
                           segs=10),
                 pos=(-r_tube * 0.92, y_axis, z_turret),
                 rot_xyz=(0.0, -math.pi * 0.5, 0.0), tint=0.78)

    # Anti-reflective convex glass lenses
    lens_part.add(revolve_z([(r_obj * 0.86, z_obj_lens - 0.002), (r_obj * 0.86, z_obj_lens + 0.002), (r_obj * 0.35, z_obj_lens + 0.004)], segs=14),
                  pos=(0.0, y_axis, 0.0), no_ao=True)
    lens_part.add(revolve_z([(r_eye * 0.35, z_eye_lens - 0.003), (r_eye * 0.83, z_eye_lens - 0.001), (r_eye * 0.83, z_eye_lens + 0.002)], segs=12),
                  pos=(0.0, y_axis, 0.0), no_ao=True)


def add_curved_mag(part: Part, top_z: float, top_y: float, depth_z: float, width_x: float,
                   drop_y: float, curve_z: float, n_segs: int = 5, ribs: int = 3,
                   tint: float = 0.88, floorplate_pad: float = 0.004) -> None:
    """Smooth continuous curved magazine loft (zero stepped-box kinks) with spine ribs & floorplate."""
    rings = []
    for k in range(n_segs + 1):
        t = k / n_segs
        # Quadratic curve forward toward +Z
        zc = top_z + curve_z * (t ** 1.75)
        yc = top_y - drop_y * t
        ang = math.atan2(curve_z * 1.75 * (max(t, 0.05) ** 0.75), drop_y)
        hz = depth_z * 0.5 * (1.0 - 0.04 * t)
        hx = width_x * 0.5
        # Chamfered cross-section ring rotated gently in YZ plane
        ca, sa = math.cos(ang), math.sin(ang)
        local_x = [-hx * 0.72, hx * 0.72, hx, hx, hx * 0.72, -hx * 0.72, -hx, -hx]
        local_z = [-hz, -hz, -hz * 0.72, hz * 0.72, hz, hz, hz * 0.72, -hz * 0.72]
        # Store as (x, y) — wait, mag lofts along -Y, so build direct verts!
        rings.append((zc, yc, ang, local_x, local_z))

    verts: List[List[float]] = []
    tris: List[List[int]] = []
    n = 8
    starts = []
    for zc, yc, ang, lx, lz in rings:
        ca, sa = math.cos(ang), math.sin(ang)
        starts.append(len(verts))
        for i in range(n):
            x = lx[i]
            dz = lz[i] * ca
            dy = lz[i] * sa
            verts.append([x, yc + dy, zc + dz])
    for k in range(n_segs):
        r0, r1 = starts[k], starts[k + 1]
        for i in range(n):
            j = (i + 1) % n
            tris.append([r0 + i, r1 + i, r1 + j])
            tris.append([r0 + i, r1 + j, r0 + j])
    # Top & bottom caps
    for cap_k, flip in ((0, True), (n_segs, False)):
        r = starts[cap_k]
        cx = sum(verts[r + i][0] for i in range(n)) / n
        cy = sum(verts[r + i][1] for i in range(n)) / n
        cz = sum(verts[r + i][2] for i in range(n)) / n
        ci = len(verts)
        verts.append([cx, cy, cz])
        for i in range(n):
            j = (i + 1) % n
            if flip:
                tris.append([ci, r + i, r + j])
            else:
                tris.append([ci, r + j, r + i])

    v_arr = np.array(verts, dtype=np.float32)
    t_arr = ensure_outward_ccw(v_arr, np.array(tris, dtype=np.int32))
    part.add(SubMesh(v_arr, t_arr, crease_deg=44.0), tint=tint)

    # Raised grip ribs on magazine sides
    for r_idx in range(ribs):
        t = 0.28 + 0.56 * (r_idx / max(1, ribs - 1)) if ribs > 1 else 0.55
        zc = top_z + curve_z * (t ** 1.75)
        yc = top_y - drop_y * t
        ang = math.atan2(curve_z * 1.75 * (t ** 0.75), drop_y)
        part.add(chamfer_box(width_x + 0.003, 0.007, depth_z * 0.78, c=0.0012),
                 pos=(0.0, yc, zc), rot_xyz=(-ang, 0.0, 0.0), tint=tint * 0.84, ao_bias=-0.06)

    # Flared rubberized magazine floorplate at bottom
    if floorplate_pad > 0:
        zc = top_z + curve_z
        yc = top_y - drop_y
        ang = math.atan2(curve_z * 1.75, drop_y)
        part.add(chamfer_box(width_x + floorplate_pad, 0.012, depth_z + floorplate_pad * 1.4, c=0.0022),
                 pos=(0.0, yc, zc), rot_xyz=(-ang, 0.0, 0.0), tint=tint * 0.72, ao_bias=-0.08)


def add_bipod_folded(part: Part, z_hub: float, y_hub: float, leg_len: float, x_spread: float = 0.025) -> None:
    """Detailed folded tactical bipod: rail clamp hub, pivot ears, spring coils, notched legs & rubber feet."""
    # Rail clamp mount + swivel saddle
    part.add(chamfer_box(0.036, 0.018, 0.038, c=0.0025), pos=(0.0, y_hub + 0.004, z_hub), tint=0.80, ao_bias=-0.06)
    part.add(chamfer_box(x_spread * 2.15, 0.018, 0.024, c=0.0025), pos=(0.0, y_hub - 0.008, z_hub + 0.002), tint=0.84)
    # Cross pivot pins
    part.add(cyl_axis(0.0045, x_spread * 2.38, segs=8, axis='x'), pos=(0.0, y_hub - 0.010, z_hub + 0.002), tint=0.92)
    z_foot = z_hub - leg_len
    for side in (-1.0, 1.0):
        lx = side * x_spread
        ly = y_hub - 0.010
        # Upper outer leg tube (folded backward along -Z)
        part.add(revolve_z([(0.0068, z_hub - leg_len * 0.56), (0.0074, z_hub - 0.006)], segs=10),
                 pos=(lx, ly, 0.0), tint=0.86)
        # Locking collar ring
        part.add(revolve_z([(0.0085, z_hub - leg_len * 0.60), (0.0085, z_hub - leg_len * 0.52)], segs=10),
                 pos=(lx, ly, 0.0), tint=0.72)
        # Lower telescoping leg + notched ribs
        part.add(revolve_z([(0.0054, z_foot + 0.016), (0.0058, z_hub - leg_len * 0.56)], segs=10),
                 pos=(lx, ly, 0.0), tint=0.90)
        # Contoured rubber foot pad
        part.add(revolve_z([(0.0092, z_foot), (0.0098, z_foot + 0.012), (0.0066, z_foot + 0.018)], segs=10),
                 pos=(lx, ly, 0.0), tint=0.62, ao_bias=-0.10)
        # Return spring beside leg
        part.add(cyl_axis(0.0032, leg_len * 0.34, segs=8, axis='z'),
                 pos=(lx * 0.72, ly + 0.007, z_hub - leg_len * 0.24), tint=0.74, ao_bias=-0.10)


def add_angled_trigger_guard(part: Part, z_rear: float, z_front: float, y_top: float, y_bot: float, width: float = 0.013) -> None:
    """Clean open sculpted trigger guard loop (3 non-intersecting chamfered struts)."""
    thick = 0.0062
    # Bottom horizontal guard bar (recessed slightly for rounded corner profile)
    z0 = z_rear + 0.005
    z1 = z_front - 0.005
    part.add(chamfer_box(width, thick, max(0.008, z1 - z0), c=0.0014),
             pos=(0.0, y_bot + thick * 0.5, 0.5 * (z0 + z1)), tint=0.80, ao_bias=-0.06)
    # Rear vertical/angled strut tying into grip undercut
    h_r = y_top - y_bot
    part.add(chamfer_box(width, h_r, thick, c=0.0014),
             pos=(0.0, y_bot + h_r * 0.5, z_rear + 0.002), rot_xyz=(-0.18, 0.0, 0.0), tint=0.80, ao_bias=-0.06)
    # Front angled strut tying forward into magwell / dust cover
    part.add(chamfer_box(width, h_r, thick, c=0.0014),
             pos=(0.0, y_bot + h_r * 0.5, z_front - 0.002), rot_xyz=(0.24, 0.0, 0.0), tint=0.80, ao_bias=-0.06)


def add_curved_trigger(accent: Part, z_pivot: float, y_top: float, drop: float = 0.028, width: float = 0.007) -> None:
    """Graceful curved trigger blade."""
    pts = [
        (z_pivot - 0.004, y_top),
        (z_pivot + 0.004, y_top),
        (z_pivot + 0.006, y_top - drop * 0.45),
        (z_pivot + 0.012, y_top - drop),
        (z_pivot + 0.005, y_top - drop - 0.001),
        (z_pivot - 0.001, y_top - drop * 0.50),
    ]
    accent.add(extrude_zy(pts, width, bevel=0.0012, crease_deg=42.0), tint=0.88)


# ── Weapon Builders (Exact glTF Y-up, +Z muzzle, (0,0,0) rear grip palm) ─────────────────────────
def build_ar_vanguard() -> Tuple[List[Part], dict]:
    """Vanguard AR (7.62 tactical assault rifle): z in [-0.277, +0.585]."""
    recv = Part('receiver', 'ar_gunmetal')
    poly = Part('polymer', 'ar_polymer')
    acc = Part('accent', 'ar_brass')
    lens = Part('optic_lens', 'ar_optic_lens', bake_ao=False)

    # Upper receiver sculpted billet profile (flat top for Picatinny rail, angled deflector nose)
    upper_pts = [
        (-0.088, 0.066), (0.160, 0.066), (0.170, 0.074), (0.170, 0.118),
        (-0.078, 0.118), (-0.088, 0.106),
    ]
    recv.add(extrude_zy(upper_pts, 0.048, bevel=0.0045), tint=0.92)
    # Brass deflector hump + forward assist plunger on +X side (tucked within x <= 0.028)
    recv.add(chamfer_box(0.008, 0.020, 0.022, c=0.0020), pos=(0.023, 0.094, -0.006), tint=0.86)
    recv.add(revolve_z([(0.0055, -0.056), (0.0055, -0.028), (0.0072, -0.024), (0.0072, -0.018)], segs=8),
             pos=(0.021, 0.088, 0.0), rot_xyz=(0.0, -0.10, 0.0), tint=0.84)
    # Recessed ejection port cavity + muted machined bronze bolt carrier face (+X)
    recv.add(chamfer_box(0.005, 0.019, 0.064, c=0.0012), pos=(0.0228, 0.095, 0.058), tint=0.36, ao_bias=-0.18)
    acc.add(chamfer_box(0.0055, 0.012, 0.054, c=0.0014), pos=(0.0234, 0.095, 0.058), tint=0.62)
    # Flipped dust cover hinge bar below ejection port
    recv.add(cyl_axis(0.0028, 0.062, segs=8, axis='z'), pos=(0.0245, 0.084, 0.058), tint=0.70)

    # Lower receiver with flared magwell funnel (connects cleanly to pistol grip & stock)
    lower_pts = [
        (-0.070, 0.068), (-0.062, 0.024), (0.048, 0.024),
        (0.074, 0.001), (0.144, 0.001), (0.148, 0.068),
    ]
    recv.add(extrude_zy(lower_pts, 0.044, bevel=0.0038), tint=0.88)
    # Flared magwell lip skirt
    recv.add(chamfer_box(0.050, 0.012, 0.078, c=0.0022), pos=(0.0, 0.004, 0.109), tint=0.80, ao_bias=-0.06)
    # Takedown / pivot pins on both sides
    for pz, py in ((-0.050, 0.056), (0.132, 0.052)):
        recv.add(cyl_axis(0.0045, 0.049, segs=8, axis='x'), pos=(0.0, py, pz), tint=0.72)
    # Ambi charging handle T-latch at rear upper
    recv.add(chamfer_box(0.056, 0.011, 0.020, c=0.0022), pos=(0.0, 0.111, -0.079), tint=0.86)
    recv.add(chamfer_box(0.022, 0.008, 0.040, c=0.0016), pos=(0.0, 0.111, -0.068), tint=0.76)

    # Sculpted trigger guard & curved bronze trigger
    add_angled_trigger_guard(recv, z_rear=0.026, z_front=0.088, y_top=0.028, y_bot=0.000, width=0.013)
    add_curved_trigger(acc, z_pivot=0.048, y_top=0.032, drop=0.024, width=0.007)
    # Selector switch, mag catch, bolt catch
    acc.add(cyl_axis(0.0055, 0.050, segs=8, axis='x'), pos=(0.0, 0.048, 0.006), tint=0.82)
    acc.add(chamfer_box(0.014, 0.006, 0.022, c=0.0012), pos=(0.024, 0.050, 0.012), rot_xyz=(0.35, 0.0, 0.0), tint=0.88)
    acc.add(chamfer_box(0.051, 0.011, 0.016, c=0.0018), pos=(0.0, 0.036, 0.073), tint=0.82)
    recv.add(chamfer_box(0.008, 0.026, 0.014, c=0.0015), pos=(-0.024, 0.056, 0.074), tint=0.76)

    # Full-length top Picatinny rail across receiver + handguard
    add_picatinny_rail(recv, z0=-0.072, z1=0.372, y_base=0.117, width=0.023, height=0.011, pitch=0.0145)

    # Octagonal MLOK free-float handguard (polymer wrap over inner barrel)
    hg_rings = [
        (0.160, octagon_ring(0.026, 0.030, chamfer=0.36, cy=0.088)),
        (0.370, octagon_ring(0.025, 0.029, chamfer=0.36, cy=0.088)),
        (0.378, octagon_ring(0.023, 0.027, chamfer=0.38, cy=0.088)),
    ]
    poly.add(loft_z(hg_rings, crease_deg=44.0), tint=0.92)
    # Recessed dark MLOK cooling slots along both sides & bottom
    for sz in (0.194, 0.244, 0.294, 0.344):
        for sx in (-1.0, 1.0):
            recv.add(chamfer_box(0.005, 0.011, 0.034, c=0.0010),
                     pos=(sx * 0.0245, 0.088, sz), tint=0.34, ao_bias=-0.20)
        recv.add(chamfer_box(0.012, 0.005, 0.034, c=0.0010),
                 pos=(0.0, 0.059, sz), tint=0.34, ao_bias=-0.20)
    # Handguard rear barrel-nut collar
    recv.add(revolve_z([(0.026, 0.156), (0.028, 0.161), (0.028, 0.172), (0.025, 0.174)], segs=12),
             pos=(0.0, 0.088, 0.0), tint=0.72)
    # Short under-barrel Picatinny rail + angled handstop
    add_picatinny_rail(poly, z0=0.204, z1=0.336, y_base=0.059, width=0.022, height=0.009, pitch=0.015, invert=True, tint=0.80)
    poly.add(extrude_zy([(0.295, 0.054), (0.326, 0.054), (0.318, 0.038), (0.305, 0.044)], 0.022, bevel=0.0022), tint=0.78)

    # Free-float barrel + gas block + gas tube + dual-chamber muzzle brake (exact max.z = 0.585)
    add_barrel_with_bore(recv, z0=0.365, z1=0.532, y=0.090, r_out=0.0108, r_bore=0.0062, segs=14,
                         flute_z=(0.382, 0.436), flute_n=6, flute_depth=0.0016, tint=0.88)
    # Low-profile bronze gas block + stainless gas tube + flip-up front sight tower
    acc.add(chamfer_box(0.024, 0.034, 0.030, c=0.003), pos=(0.0, 0.094, 0.456), tint=0.82)
    recv.add(cyl_axis(0.0035, 0.290, segs=8, axis='z'), pos=(0.0, 0.107, 0.305), tint=0.72, ao_bias=-0.10)
    # Skeletonized A-frame / flip front sight with protective ears
    fs_pts = [(0.445, 0.106), (0.467, 0.106), (0.465, 0.125), (0.459, 0.141), (0.451, 0.141), (0.446, 0.125)]
    recv.add(extrude_zy(fs_pts, 0.016, bevel=0.0018), tint=0.88)
    for sx in (-0.007, 0.007):
        recv.add(chamfer_box(0.0035, 0.016, 0.014, c=0.0008), pos=(sx, 0.138, 0.456), tint=0.92)
    acc.add(cyl_axis(0.0018, 0.012, segs=6, axis='y'), pos=(0.0, 0.136, 0.456), tint=0.98)

    # Muzzle crush washer + dual-chamber vented brake ending exactly at z = 0.585
    acc.add(revolve_z([(0.014, 0.517), (0.0155, 0.522), (0.0155, 0.529), (0.014, 0.532)], segs=12),
            pos=(0.0, 0.090, 0.0), tint=0.84)
    recv.add(revolve_z([(0.0155, 0.531), (0.0172, 0.536), (0.0172, 0.580), (0.0152, 0.585)], segs=14),
             pos=(0.0, 0.090, 0.0), tint=0.84)
    # Brake side gas ports (dark recessed slots) & recessed muzzle crown
    for bz in (0.546, 0.566):
        recv.add(chamfer_box(0.0352, 0.011, 0.011, c=0.0012), pos=(0.0, 0.090, bz), tint=0.22, ao_bias=-0.28)
    recv.add(hollow_tube_z(0.0152, 0.0075, 0.576, 0.585, segs=14), pos=(0.0, 0.090, 0.0), tint=0.72, ao_bias=-0.16)
    recv.add(revolve_z([(0.0078, 0.574), (0.0078, 0.577)], segs=10), pos=(0.0, 0.090, 0.0), tint=0.18, no_ao=True)

    # Contoured ergonomic pistol grip (seated FLUSH into lower receiver — zero floating gap!)
    grip_pts = [
        (-0.044, -0.058), (-0.010, -0.056), (0.006, -0.022), (0.018, 0.004),
        (0.026, 0.028), (-0.012, 0.034), (-0.024, 0.004),
    ]
    poly.add(extrude_zy(grip_pts, 0.032, bevel=0.005), tint=0.92)
    # Stippled dark rubber side grip panels (built from exact grip slope — zero rotation mismatch!)
    gpanel_pts = [(-0.034, -0.044), (-0.014, -0.043), (0.008, 0.014), (-0.012, 0.016)]
    for sx in (-1.0, 1.0):
        poly.add(extrude_zy(gpanel_pts, 0.0035, bevel=0.0008),
                 pos=(sx * 0.0156, 0.0, 0.0), tint=0.58, ao_bias=-0.08)
    # Grip base cap aligned exactly with bottom slope (-0.044,-0.058)..(-0.010,-0.056)
    poly.add(chamfer_box(0.034, 0.010, 0.040, c=0.0022),
             pos=(0.0, -0.058, -0.027), rot_xyz=(-0.06, 0.0, 0.0), tint=0.68, ao_bias=-0.08)

    # Smooth curved 30-rd PMAG magazine (exact min.y matching original -0.1272!)
    add_curved_mag(poly, top_z=0.108, top_y=0.012, depth_z=0.054, width_x=0.031,
                   drop_y=0.122, curve_z=0.030, n_segs=6, ribs=4, tint=0.88, floorplate_pad=0.005)

    # Buffer tube + castle nut + SOPMOD tactical crane stock with butt-pad (exact min.z = -0.277)
    recv.add(revolve_z([(0.020, -0.085), (0.020, -0.068), (0.0155, -0.066)], segs=12),
             pos=(0.0, 0.082, 0.0), tint=0.74)
    recv.add(revolve_z([(0.0155, -0.214), (0.0155, -0.084)], segs=14),
             pos=(0.0, 0.082, 0.0), tint=0.84)
    # Stock upper comb + cheek weld + lower angled strut (creates authentic window silhouette!)
    stock_pts = [
        (-0.260, 0.114), (-0.116, 0.114), (-0.116, 0.068), (-0.156, 0.032),
        (-0.260, 0.000),
    ]
    poly.add(extrude_zy(stock_pts, 0.039, bevel=0.0055), tint=0.92)
    # Dark angled cheek-weld saddle tubes (SOPMOD flare)
    for sx in (-1.0, 1.0):
        poly.add(revolve_z([(0.011, -0.248), (0.010, -0.132)], segs=10),
                 pos=(sx * 0.015, 0.098, 0.0), tint=0.82)
    # Recessed triangle weight cutout illusion (dark shadow panel)
    recv.add(extrude_zy([(-0.236, 0.064), (-0.162, 0.064), (-0.236, 0.026)], 0.0405, bevel=0.0012),
             tint=0.28, ao_bias=-0.24)
    # Ribbed dark rubber butt-pad ending cleanly at z = -0.277
    poly.add(chamfer_box(0.044, 0.124, 0.019, c=0.004),
             pos=(0.0, 0.056, -0.2675), tint=0.58, ao_bias=-0.10)
    # Sling QD socket ring on stock
    acc.add(cyl_axis(0.0055, 0.043, segs=8, axis='x'), pos=(0.0, 0.052, -0.228), tint=0.78)

    # Sculpted enclosed tactical red-dot optic + riser mount + protective hood + dials
    recv.add(chamfer_box(0.030, 0.020, 0.060, c=0.0028), pos=(0.0, 0.136, 0.026), tint=0.80, ao_bias=-0.06)
    recv.add(chamfer_box(0.038, 0.038, 0.070, c=0.0055), pos=(0.0, 0.162, 0.026), tint=0.86)
    # Hollow front/rear optic bezels framing recessed anti-reflective lenses
    recv.add(hollow_tube_z(0.0175, 0.0132, 0.057, 0.068, segs=14), pos=(0.0, 0.162, 0.0), tint=0.82)
    recv.add(hollow_tube_z(0.0168, 0.0128, -0.016, -0.005, segs=14), pos=(0.0, 0.162, 0.0), tint=0.82)
    # Elevation & windage capped dials (tucked within original x <= 0.028)
    acc.add(revolve_z([(0.0065, 0.0), (0.0065, 0.007), (0.0055, 0.009)], segs=8),
            pos=(0.0, 0.178, 0.026), rot_xyz=(-math.pi * 0.5, 0.0, 0.0), tint=0.68)
    acc.add(revolve_z([(0.0065, 0.0), (0.0065, 0.007), (0.0055, 0.009)], segs=8),
            pos=(0.0185, 0.162, 0.026), rot_xyz=(0.0, math.pi * 0.5, 0.0), tint=0.68)
    # Recessed optic glass lenses
    lens.add(revolve_z([(0.0132, 0.057), (0.0132, 0.060)], segs=14), pos=(0.0, 0.162, 0.0), no_ao=True)
    lens.add(revolve_z([(0.0128, -0.008), (0.0128, -0.005)], segs=14), pos=(0.0, 0.162, 0.0), no_ao=True)

    return [recv, poly, acc, lens], {'name': 'weapon_ar_vanguard'}


def build_dmr_longline() -> Tuple[List[Part], dict]:
    """Longline DMR (7.62 marksman rifle): z in [-0.307, +0.766]."""
    recv = Part('receiver', 'dmr_gunmetal')
    poly = Part('polymer', 'dmr_tan')
    acc = Part('accent', 'dmr_brass')
    lens = Part('optic_lens', 'dmr_optic_lens', bake_ao=False)

    # Extended billet upper receiver
    upper_pts = [
        (-0.098, 0.066), (0.180, 0.066), (0.192, 0.075), (0.192, 0.118),
        (-0.088, 0.118), (-0.098, 0.106),
    ]
    recv.add(extrude_zy(upper_pts, 0.048, bevel=0.0045), tint=0.92)
    # Brass deflector & forward assist (+X)
    recv.add(chamfer_box(0.008, 0.020, 0.024, c=0.0020), pos=(0.023, 0.094, -0.004), tint=0.86)
    recv.add(chamfer_box(0.005, 0.020, 0.072, c=0.0012), pos=(0.0228, 0.095, 0.068), tint=0.36, ao_bias=-0.18)
    acc.add(chamfer_box(0.0055, 0.013, 0.062, c=0.0014), pos=(0.0234, 0.095, 0.068), tint=0.62)
    # Lower receiver + flared 7.62 magwell
    lower_pts = [
        (-0.072, 0.068), (-0.064, 0.024), (0.048, 0.024),
        (0.072, 0.004), (0.148, 0.004), (0.152, 0.068),
    ]
    recv.add(extrude_zy(lower_pts, 0.044, bevel=0.0038), tint=0.88)
    recv.add(chamfer_box(0.050, 0.011, 0.080, c=0.0022), pos=(0.0, 0.007, 0.110), tint=0.80, ao_bias=-0.06)
    for pz, py in ((-0.052, 0.056), (0.136, 0.052)):
        recv.add(cyl_axis(0.0045, 0.049, segs=8, axis='x'), pos=(0.0, py, pz), tint=0.72)
    # Charging handle
    recv.add(chamfer_box(0.058, 0.011, 0.020, c=0.0022), pos=(0.0, 0.111, -0.092), tint=0.86)
    add_angled_trigger_guard(recv, z_rear=0.026, z_front=0.088, y_top=0.028, y_bot=0.000, width=0.013)
    add_curved_trigger(acc, z_pivot=0.048, y_top=0.032, drop=0.024, width=0.007)
    acc.add(cyl_axis(0.0055, 0.050, segs=8, axis='x'), pos=(0.0, 0.048, 0.006), tint=0.82)
    acc.add(chamfer_box(0.051, 0.011, 0.016, c=0.0018), pos=(0.0, 0.036, 0.074), tint=0.82)

    # Full-length continuous 1913 top Picatinny rail across receiver + long free-float forend
    add_picatinny_rail(recv, z0=-0.082, z1=0.486, y_base=0.117, width=0.023, height=0.011, pitch=0.0155)

    # Tan-drab octagonal free-float marksman handguard with recessed MLOK slots
    hg_rings = [
        (0.180, octagon_ring(0.024, 0.0285, chamfer=0.38, cy=0.088)),
        (0.486, octagon_ring(0.023, 0.0275, chamfer=0.38, cy=0.088)),
        (0.494, octagon_ring(0.021, 0.0255, chamfer=0.40, cy=0.088)),
    ]
    poly.add(loft_z(hg_rings, crease_deg=44.0), tint=0.95)
    for sz in (0.214, 0.266, 0.318, 0.370, 0.422, 0.466):
        for sx in (-1.0, 1.0):
            recv.add(chamfer_box(0.0045, 0.010, 0.034, c=0.0010),
                     pos=(sx * 0.0226, 0.088, sz), tint=0.34, ao_bias=-0.20)
    # Barrel nut lock ring
    recv.add(revolve_z([(0.0245, 0.175), (0.027, 0.180), (0.027, 0.190), (0.024, 0.192)], segs=12),
             pos=(0.0, 0.088, 0.0), tint=0.72)

    # Long fluted heavy marksman barrel + adjustable gas block + baffled brake (exact max.z = 0.766)
    add_barrel_with_bore(recv, z0=0.488, z1=0.706, y=0.090, r_out=0.0122, r_bore=0.0068, segs=16,
                         flute_z=(0.562, 0.692), flute_n=6, flute_depth=0.0020, tint=0.88)
    acc.add(chamfer_box(0.027, 0.034, 0.034, c=0.003), pos=(0.0, 0.092, 0.542), tint=0.82)
    recv.add(cyl_axis(0.0035, 0.340, segs=8, axis='z'), pos=(0.0, 0.106, 0.370), tint=0.72, ao_bias=-0.10)
    # Jam collar + dual-port rectangular marksman muzzle brake ending exactly at z = 0.766
    acc.add(revolve_z([(0.0145, 0.698), (0.016, 0.702), (0.016, 0.710), (0.014, 0.712)], segs=12),
            pos=(0.0, 0.090, 0.0), tint=0.84)
    recv.add(chamfer_box(0.027, 0.028, 0.056, c=0.0035), pos=(0.0, 0.090, 0.738), tint=0.84)
    for bz in (0.726, 0.748):
        recv.add(chamfer_box(0.0286, 0.012, 0.012, c=0.0012), pos=(0.0, 0.090, bz), tint=0.22, ao_bias=-0.28)
    recv.add(hollow_tube_z(0.0125, 0.0068, 0.758, 0.766, segs=14), pos=(0.0, 0.090, 0.0), tint=0.72, ao_bias=-0.16)
    recv.add(revolve_z([(0.0072, 0.756), (0.0072, 0.759)], segs=10), pos=(0.0, 0.090, 0.0), tint=0.18, no_ao=True)

    # Folded tactical bipod cleanly mounted on under-rail hub
    add_bipod_folded(recv, z_hub=0.452, y_hub=0.056, leg_len=0.145, x_spread=0.024)

    # Ergonomic tan pistol grip (flush into receiver, exact-slope stippled side panels)
    grip_pts = [
        (-0.044, -0.058), (-0.010, -0.056), (0.006, -0.022), (0.018, 0.004),
        (0.026, 0.028), (-0.012, 0.034), (-0.024, 0.004),
    ]
    poly.add(extrude_zy(grip_pts, 0.033, bevel=0.005), tint=0.95)
    gpanel_pts = [(-0.034, -0.044), (-0.014, -0.043), (0.008, 0.014), (-0.012, 0.016)]
    for sx in (-1.0, 1.0):
        poly.add(extrude_zy(gpanel_pts, 0.0035, bevel=0.0008),
                 pos=(sx * 0.0160, 0.0, 0.0), tint=0.64, ao_bias=-0.08)

    # Short 10-round 7.62 curved box mag (exact min.y ~ -0.0754)
    add_curved_mag(poly, top_z=0.110, top_y=0.016, depth_z=0.060, width_x=0.032,
                   drop_y=0.079, curve_z=0.011, n_segs=4, ribs=2, tint=0.92, floorplate_pad=0.004)

    # Buffer tube + PRS marksman buttstock with adjustable cheek riser pillars (exact min.z = -0.307)
    recv.add(revolve_z([(0.020, -0.095), (0.020, -0.075), (0.0155, -0.073)], segs=12),
             pos=(0.0, 0.084, 0.0), tint=0.74)
    recv.add(revolve_z([(0.0155, -0.228), (0.0155, -0.094)], segs=12),
             pos=(0.0, 0.084, 0.0), tint=0.84)
    stock_pts = [
        (-0.288, 0.110), (-0.128, 0.110), (-0.128, 0.068),
        (-0.180, 0.036), (-0.288, 0.004),
    ]
    poly.add(extrude_zy(stock_pts, 0.042, bevel=0.0055), tint=0.95)
    # Adjustable dark cheek riser + steel lift pillars
    poly.add(chamfer_box(0.039, 0.022, 0.118, c=0.005), pos=(0.0, 0.120, -0.206), tint=0.84)
    for cz in (-0.236, -0.176):
        recv.add(cyl_axis(0.0045, 0.024, segs=8, axis='y'), pos=(0.0, 0.108, cz), tint=0.72)
    # Bag-rider cutout recess
    recv.add(extrude_zy([(-0.268, 0.058), (-0.188, 0.058), (-0.268, 0.024)], 0.0435, bevel=0.0012),
             tint=0.28, ao_bias=-0.24)
    # Heavy rubberized recoil pad (min.z = -0.307)
    poly.add(chamfer_box(0.046, 0.130, 0.020, c=0.004), pos=(0.0, 0.058, -0.297), tint=0.56, ao_bias=-0.10)
    # Adjustment dial wheel inside stock rear
    acc.add(cyl_axis(0.009, 0.014, segs=10, axis='x'), pos=(0.020, 0.078, -0.258), tint=0.82)

    # Marksman LPVO/DMR scope (smooth bell, sunshade, split rings, knurled turrets)
    add_scope(recv, lens, acc,
              z_eye=-0.085, z_obj=0.218, y_rail_top=0.127, y_axis=0.162,
              r_tube=0.016, r_obj=0.024, r_eye=0.021,
              ring_zs=(-0.008, 0.126), z_turret=0.058,
              turret_h=0.021, has_throw_lever=True, has_parallax=True, tube_segs=16)

    return [recv, poly, acc, lens], {'name': 'weapon_dmr_longline'}


def build_pistol_fitter() -> Tuple[List[Part], dict]:
    """Fitter P9 (compact 9mm service pistol): z in [-0.0469, +0.171]."""
    recv = Part('receiver', 'pistol_gunmetal')
    poly = Part('polymer', 'pistol_polymer')
    acc = Part('accent', 'pistol_brass')

    # Sculpted chamfered slide profile (tapered upper bevel like a modern P226/Glock/CZ)
    slide_rings = [
        (-0.040, [(-0.012, 0.048), (0.012, 0.048), (0.015, 0.054), (0.015, 0.073),
                  (0.010, 0.081), (-0.010, 0.081), (-0.015, 0.073), (-0.015, 0.054)]),
        (0.144,  [(-0.012, 0.048), (0.012, 0.048), (0.015, 0.054), (0.015, 0.073),
                  (0.010, 0.081), (-0.010, 0.081), (-0.015, 0.073), (-0.015, 0.054)]),
        (0.148,  [(-0.011, 0.049), (0.011, 0.049), (0.0138, 0.055), (0.0138, 0.072),
                  (0.009, 0.0795), (-0.009, 0.0795), (-0.0138, 0.072), (-0.0138, 0.055)]),
    ]
    recv.add(loft_z(slide_rings, crease_deg=38.0), tint=0.92)
    # Recessed front & rear cocking serrations on both slide flanks
    for sz in (-0.032, -0.024, -0.016, -0.008, 0.000, 0.104, 0.112, 0.120, 0.128):
        for sx in (-1.0, 1.0):
            recv.add(chamfer_box(0.0024, 0.019, 0.0036, c=0.0006),
                     pos=(sx * 0.0148, 0.064, sz), rot_xyz=(0.14, 0.0, 0.0), tint=0.48, ao_bias=-0.16)
    # Lowered & flared ejection port with muted bronze barrel hood (+X)
    recv.add(chamfer_box(0.004, 0.014, 0.044, c=0.0010), pos=(0.0135, 0.071, 0.048), tint=0.34, ao_bias=-0.18)
    acc.add(chamfer_box(0.0055, 0.0105, 0.038, c=0.0014), pos=(0.0128, 0.072, 0.048), tint=0.62)
    # Threaded/protruding barrel + recessed 9mm bore (exact max.z = 0.171)
    add_barrel_with_bore(recv, z0=0.142, z1=0.171, y=0.066, r_out=0.0082, r_bore=0.0048, segs=14, tint=0.88)
    acc.add(revolve_z([(0.0096, 0.156), (0.010, 0.158), (0.010, 0.164), (0.0094, 0.166)], segs=12),
            pos=(0.0, 0.066, 0.0), tint=0.82)
    # Guide rod cap under muzzle
    recv.add(revolve_z([(0.0048, 0.144), (0.0048, 0.150)], segs=10), pos=(0.0, 0.052, 0.0), tint=0.72)

    # Notched tactical U-rear sight + fiber front blade sight
    for sx in (-0.0065, 0.0065):
        recv.add(chamfer_box(0.0065, 0.0095, 0.013, c=0.0012), pos=(sx, 0.0842, -0.026), tint=0.90)
    recv.add(chamfer_box(0.019, 0.0038, 0.013, c=0.0008), pos=(0.0, 0.0802, -0.026), tint=0.82)
    recv.add(chamfer_box(0.0055, 0.0095, 0.013, c=0.0010), pos=(0.0, 0.0842, 0.132), tint=0.92)
    acc.add(chamfer_box(0.0032, 0.0032, 0.003, c=0.0005), pos=(0.0, 0.086, 0.125), tint=0.98)

    # Sculpted polymer lower frame with swept beavertail & contoured dust cover
    frame_pts = [
        (-0.044, 0.046), (-0.022, 0.048), (0.140, 0.048), (0.142, 0.032),
        (0.132, 0.022), (0.082, 0.022), (0.072, 0.026), (-0.010, 0.026),
        (-0.024, 0.032), (-0.044, 0.040),
    ]
    poly.add(extrude_zy(frame_pts, 0.027, bevel=0.0032), tint=0.92)
    # Accessory Picatinny dust-cover rail notches under barrel
    add_picatinny_rail(poly, z0=0.084, z1=0.132, y_base=0.022, width=0.022, height=0.006, pitch=0.015, invert=True, tint=0.78)

    # Swept sculpted trigger guard + undercut + curved trigger shoe
    add_angled_trigger_guard(poly, z_rear=0.022, z_front=0.076, y_top=0.028, y_bot=0.000, width=0.013)
    add_curved_trigger(acc, z_pivot=0.046, y_top=0.030, drop=0.022, width=0.007)

    # Ergonomic swept service pistol grip with backstrap swell (exact min.z = -0.0469)
    grip_pts = [
        (-0.045, -0.056), (-0.006, -0.062), (0.012, -0.020), (0.022, 0.006),
        (0.026, 0.030), (-0.018, 0.036), (-0.028, 0.012), (-0.036, -0.026),
    ]
    poly.add(extrude_zy(grip_pts, 0.027, bevel=0.0042), tint=0.90)
    # Exact-slope stippled side grip panels (zero rotation mismatch!)
    pgpanel = [(-0.035, -0.044), (-0.010, -0.048), (0.008, 0.016), (-0.016, 0.020)]
    for sx in (-1.0, 1.0):
        poly.add(extrude_zy(pgpanel, 0.003, bevel=0.0007),
                 pos=(sx * 0.0134, 0.0, 0.0), tint=0.58, ao_bias=-0.08)
    # Flared magwell funnel + angled extended baseplate matched cleanly to grip bottom
    pbase = [(-0.0469, -0.062), (-0.004, -0.0695), (-0.002, -0.059), (-0.045, -0.052)]
    poly.add(extrude_zy(pbase, 0.031, bevel=0.0022), tint=0.66, ao_bias=-0.08)

    # Slide stop lever, takedown lever & mag release button
    acc.add(chamfer_box(0.033, 0.007, 0.020, c=0.0014), pos=(0.0, 0.047, 0.024), tint=0.84)
    recv.add(chamfer_box(0.031, 0.006, 0.011, c=0.0012), pos=(0.0, 0.040, 0.070), tint=0.76)
    acc.add(cyl_axis(0.0035, 0.031, segs=8, axis='x'), pos=(0.0, 0.024, 0.016), tint=0.84)

    return [recv, poly, acc], {'name': 'weapon_pistol_fitter'}


def build_shotgun_yardboss() -> Tuple[List[Part], dict]:
    """Yardboss 12 (12-gauge pump-action shotgun): z in [-0.304, +0.640]."""
    recv = Part('receiver', 'shotgun_steel')
    poly = Part('polymer', 'shotgun_walnut')
    acc = Part('accent', 'shotgun_brass')

    # Heavy parkerized steel receiver with classic sloped back & scalloped front barrel seat
    recv_pts = [
        (-0.044, 0.044), (0.184, 0.044), (0.194, 0.054), (0.194, 0.110),
        (0.168, 0.114), (-0.018, 0.114), (-0.044, 0.098),
    ]
    recv.add(extrude_zy(recv_pts, 0.050, bevel=0.0055), tint=0.92)
    # Recessed loading port underside + brass elevator lifter
    recv.add(chamfer_box(0.024, 0.006, 0.076, c=0.0012), pos=(0.0, 0.043, 0.092), tint=0.34, ao_bias=-0.18)
    # Recessed ejection port + muted bolt face (+X)
    recv.add(chamfer_box(0.005, 0.024, 0.076, c=0.0014), pos=(0.0235, 0.084, 0.088), tint=0.34, ao_bias=-0.18)
    acc.add(chamfer_box(0.0055, 0.017, 0.066, c=0.0016), pos=(0.0242, 0.084, 0.088), tint=0.62)
    # Sculpted trigger guard housing + curved brass trigger
    add_angled_trigger_guard(recv, z_rear=0.020, z_front=0.074, y_top=0.048, y_bot=0.006, width=0.015)
    add_curved_trigger(acc, z_pivot=0.042, y_top=0.048, drop=0.028, width=0.008)
    # Ghost-ring rear sight with protective ears
    recv.add(chamfer_box(0.028, 0.008, 0.024, c=0.0018), pos=(0.0, 0.116, -0.014), tint=0.86)
    recv.add(hollow_tube_z(0.0095, 0.0058, -0.022, -0.008, segs=12), pos=(0.0, 0.120, 0.0), tint=0.90)
    for sx in (-0.011, 0.011):
        recv.add(chamfer_box(0.004, 0.015, 0.018, c=0.0010), pos=(sx, 0.120, -0.014), tint=0.84)

    # Wide-bore 12ga barrel + ventilated top rib + stepped choke (exact max.z = 0.640)
    add_barrel_with_bore(recv, z0=0.184, z1=0.614, y=0.092, r_out=0.0165, r_bore=0.0112, segs=18, tint=0.90)
    # Raised ventilated sighting rib along top of barrel (classic trench/sporting look)
    recv.add(chamfer_box(0.011, 0.0045, 0.422, c=0.0008), pos=(0.0, 0.112, 0.402), tint=0.82)
    for pz in (0.214, 0.258, 0.302, 0.346, 0.390, 0.434, 0.478, 0.522, 0.566):
        recv.add(chamfer_box(0.009, 0.006, 0.014, c=0.0010), pos=(0.0, 0.107, pz), tint=0.62, ao_bias=-0.10)
    # Heavy knurled extended choke muzzle ending at z = 0.640
    recv.add(hollow_tube_z(0.0195, 0.0118, 0.612, 0.640, segs=16), pos=(0.0, 0.092, 0.0), tint=0.84)
    recv.add(revolve_z([(0.0122, 0.610), (0.0122, 0.613)], segs=12), pos=(0.0, 0.092, 0.0), tint=0.18, no_ao=True)
    # Front brass bead sight atop ramped pedestal
    recv.add(chamfer_box(0.009, 0.008, 0.022, c=0.0012), pos=(0.0, 0.114, 0.614), tint=0.84)
    acc.add(revolve_z([(0.0042, 0.0), (0.0048, 0.004), (0.0032, 0.008)], segs=10),
            pos=(0.0, 0.119, 0.618), rot_xyz=(-math.pi * 0.5, 0.0, 0.0), tint=0.98)

    # Under-barrel tubular magazine + figure-8 barrel clamp + knurled brass end cap
    recv.add(revolve_z([(0.0145, 0.182), (0.0145, 0.566)], segs=14), pos=(0.0, 0.056, 0.0), tint=0.84)
    # Figure-8 clamp connecting barrel & mag tube
    clamp_pts = [(0.520, 0.041), (0.544, 0.041), (0.544, 0.107), (0.520, 0.107)]
    recv.add(extrude_zy(clamp_pts, 0.036, bevel=0.0035), tint=0.80, ao_bias=-0.06)
    acc.add(cyl_axis(0.0042, 0.040, segs=8, axis='x'), pos=(0.0, 0.074, 0.532), tint=0.86)
    # Knurled brass magazine tube end cap
    acc.add(revolve_z([(0.0165, 0.565), (0.0172, 0.569), (0.0172, 0.588), (0.0145, 0.592)],
                      segs=12, flute_z_range=(0.569, 0.588), flute_n=6, flute_depth=0.0014),
            pos=(0.0, 0.056, 0.0), tint=0.84)

    # Twin steel action bars running from pump forend back into receiver
    for sx in (-1.0, 1.0):
        recv.add(chamfer_box(0.0045, 0.008, 0.165, c=0.0008),
                 pos=(sx * 0.0185, 0.056, 0.228), tint=0.72, ao_bias=-0.08)

    # Sculpted rounded ribbed walnut pump forend (zero blocky bricks!)
    pump_rings = []
    for k in range(15):
        t = k / 14.0
        pz = 0.278 + t * 0.184
        # Smooth rounded end caps + 5 tactical grip grooves
        end_taper = min(1.0, min(t, 1.0 - t) / 0.10)
        end_s = 0.78 + 0.22 * end_taper
        groove = 0.0028 * (0.5 + 0.5 * math.cos(t * math.pi * 10.0)) if 0.12 < t < 0.88 else 0.0
        rx = (0.029 - groove) * end_s
        ry = (0.025 - groove) * end_s
        pump_rings.append((pz, octagon_ring(rx, ry, chamfer=0.45, cy=0.054)))
    poly.add(loft_z(pump_rings, crease_deg=50.0), tint=0.98)

    # Classic contoured walnut buttstock SEATED FLUSH into receiver back (exact min.z = -0.304)
    stock_pts = [
        (-0.284, 0.072), (-0.110, 0.082), (-0.064, 0.088), (-0.036, 0.098),
        (-0.036, 0.044), (-0.058, 0.038), (-0.100, -0.004), (-0.284, -0.058),
    ]
    poly.add(extrude_zy(stock_pts, 0.042, bevel=0.0085, bevel_inset=0.0075, crease_deg=48.0), tint=0.96)
    # Dark ribbed rubber recoil pad ending exactly at z = -0.304
    pad_pts = [
        (-0.304, 0.071), (-0.282, 0.072), (-0.282, -0.058), (-0.304, -0.059),
    ]
    poly.add(extrude_zy(pad_pts, 0.045, bevel=0.0045, crease_deg=44.0), tint=0.42, ao_bias=-0.16)
    # Receiver-to-stock grip checkering accent band
    poly.add(chamfer_box(0.038, 0.028, 0.042, c=0.0028),
             pos=(0.0, 0.056, -0.068), rot_xyz=(0.35, 0.0, 0.0), tint=0.72, ao_bias=-0.08)

    # Left-side (-X) shell saddle bracket + 4 detailed 12ga brass-rimmed shells
    recv.add(chamfer_box(0.007, 0.036, 0.112, c=0.0018), pos=(-0.026, 0.074, 0.078), tint=0.68, ao_bias=-0.08)
    for sz in (0.042, 0.066, 0.090, 0.114):
        # Shell hull (slightly darker amber/brass-brown) + gleaming rimmed base cap
        acc.add(revolve_z([(0.0092, 0.0), (0.0092, 0.042)], segs=12),
                pos=(-0.030, 0.054, sz), rot_xyz=(-math.pi * 0.5, 0.0, 0.0), tint=0.72)
        acc.add(revolve_z([(0.0102, 0.0), (0.0102, 0.013), (0.0092, 0.014)], segs=12),
                pos=(-0.030, 0.050, sz), rot_xyz=(-math.pi * 0.5, 0.0, 0.0), tint=0.98)

    return [recv, poly, acc], {'name': 'weapon_shotgun_yardboss'}


def build_smg_rumble() -> Tuple[List[Part], dict]:
    """Rumble SMG (9mm compact PDW submachine gun): z in [-0.214, +0.349]."""
    recv = Part('receiver', 'smg_gunmetal')
    poly = Part('polymer', 'smg_polymer')
    acc = Part('accent', 'smg_brass')
    lens = Part('optic_lens', 'smg_optic_lens', bake_ao=False)

    # Chamfered stamped/billet upper receiver (MP5K / APC9 inspired)
    upper_pts = [
        (-0.044, 0.058), (0.188, 0.058), (0.200, 0.072), (0.200, 0.106),
        (0.184, 0.117), (-0.032, 0.117), (-0.044, 0.104),
    ]
    recv.add(extrude_zy(upper_pts, 0.046, bevel=0.0055), tint=0.92)
    # Recessed receiver side stiffening grooves
    for sx in (-1.0, 1.0):
        recv.add(chamfer_box(0.004, 0.012, 0.148, c=0.0012),
                 pos=(sx * 0.0226, 0.072, 0.076), tint=0.58, ao_bias=-0.12)
    # Ejection port + muted bolt face (+X)
    recv.add(chamfer_box(0.005, 0.018, 0.054, c=0.0012), pos=(0.0225, 0.092, 0.054), tint=0.34, ao_bias=-0.18)
    acc.add(chamfer_box(0.0055, 0.011, 0.046, c=0.0014), pos=(0.0232, 0.092, 0.054), tint=0.62)
    # Left-side (-X) HK-style forward cocking lever & slot (tucked within x >= -0.042)
    recv.add(chamfer_box(0.004, 0.008, 0.062, c=0.0008), pos=(-0.0226, 0.104, 0.148), tint=0.34, ao_bias=-0.18)
    acc.add(cyl_axis(0.0052, 0.018, segs=8, axis='x'), pos=(-0.029, 0.104, 0.168), tint=0.72)
    acc.add(revolve_z([(0.0065, -0.006), (0.0065, 0.006)], segs=8),
            pos=(-0.036, 0.104, 0.168), rot_xyz=(0.0, math.pi * 0.5, 0.0), tint=0.78)

    # Lower receiver & flared 9mm stick-mag well
    lower_pts = [
        (-0.026, 0.060), (-0.016, 0.026), (0.048, 0.026),
        (0.072, 0.004), (0.140, 0.004), (0.144, 0.060),
    ]
    recv.add(extrude_zy(lower_pts, 0.040, bevel=0.0038), tint=0.88)
    recv.add(chamfer_box(0.046, 0.011, 0.068, c=0.0020), pos=(0.0, 0.007, 0.108), tint=0.80, ao_bias=-0.06)
    add_angled_trigger_guard(recv, z_rear=0.024, z_front=0.076, y_top=0.028, y_bot=0.000, width=0.013)
    add_curved_trigger(acc, z_pivot=0.046, y_top=0.030, drop=0.022, width=0.007)
    acc.add(cyl_axis(0.0055, 0.046, segs=8, axis='x'), pos=(0.0, 0.048, 0.004), tint=0.84)

    # Compact top Picatinny rail
    add_picatinny_rail(recv, z0=-0.028, z1=0.172, y_base=0.116, width=0.022, height=0.010, pitch=0.0145)

    # Stub octagonal polymer forend with vented MLOK slots & bottom rail
    hg_rings = [
        (0.152, octagon_ring(0.025, 0.027, chamfer=0.38, cy=0.076)),
        (0.252, octagon_ring(0.024, 0.026, chamfer=0.38, cy=0.076)),
        (0.260, octagon_ring(0.021, 0.023, chamfer=0.42, cy=0.076)),
    ]
    poly.add(loft_z(hg_rings, crease_deg=44.0), tint=0.94)
    for sz in (0.184, 0.228):
        for sx in (-1.0, 1.0):
            recv.add(chamfer_box(0.004, 0.010, 0.030, c=0.0008),
                     pos=(sx * 0.0242, 0.076, sz), tint=0.34, ao_bias=-0.20)
    add_picatinny_rail(poly, z0=0.176, z1=0.250, y_base=0.050, width=0.022, height=0.008, pitch=0.014, invert=True, tint=0.80)

    # Contoured vertical foregrip seated cleanly into bottom rail with finger ribs
    poly.add(chamfer_box(0.030, 0.014, 0.036, c=0.0022), pos=(0.0, 0.044, 0.214), tint=0.78, ao_bias=-0.06)
    vg_rings = []
    for k in range(11):
        t = k / 10.0
        yc = 0.042 - t * 0.078
        zc = 0.214 - t * 0.006
        rib = 0.0018 * (0.5 + 0.5 * math.cos(t * math.pi * 8.0)) if 0.15 < t < 0.85 else 0.0
        rx = 0.0135 - rib
        rz = 0.016 - rib
        vg_rings.append((yc, [(zc - rz * 0.72, -rx), (zc + rz * 0.72, -rx), (zc + rz, -rx * 0.7), (zc + rz, rx * 0.7),
                              (zc + rz * 0.72, rx), (zc - rz * 0.72, rx), (zc - rz, rx * 0.7), (zc - rz, -rx * 0.7)]))
    # Build vertical grip loft along Y via rotated Z loft
    verts: List[List[float]] = []
    tris: List[List[int]] = []
    n = 8
    starts = []
    for yc, zx in vg_rings:
        starts.append(len(verts))
        for zz, xx in zx:
            verts.append([xx, yc, zz])
    for k in range(len(vg_rings) - 1):
        r0, r1 = starts[k], starts[k + 1]
        for i in range(n):
            j = (i + 1) % n
            tris.append([r0 + i, r0 + j, r1 + j])
            tris.append([r0 + i, r1 + j, r1 + i])
    for cap_k, flip in ((0, True), (len(vg_rings) - 1, False)):
        r = starts[cap_k]
        ci = len(verts)
        verts.append([sum(verts[r + i][0] for i in range(n)) / n, vg_rings[cap_k][0],
                      sum(verts[r + i][2] for i in range(n)) / n])
        for i in range(n):
            j = (i + 1) % n
            tris.append([ci, r + j, r + i] if flip else [ci, r + i, r + j])
    vv = np.array(verts, dtype=np.float32)
    poly.add(SubMesh(vv, ensure_outward_ccw(vv, np.array(tris, dtype=np.int32)), crease_deg=48.0), tint=0.90)

    # Shrouded stub barrel + fluted tactical suppressor/shroud ending exactly at z = 0.349
    add_barrel_with_bore(recv, z0=0.200, z1=0.278, y=0.086, r_out=0.012, r_bore=0.006, segs=14, tint=0.88)
    acc.add(revolve_z([(0.0195, 0.270), (0.021, 0.274), (0.021, 0.282), (0.0195, 0.286)],
                      segs=12, flute_z_range=(0.274, 0.282), flute_n=6, flute_depth=0.0014),
            pos=(0.0, 0.086, 0.0), tint=0.84)
    # Fluted suppressor can with machined ring grooves & recessed bore
    rz = [
        (0.0182, 0.284), (0.0195, 0.289), (0.0195, 0.312), (0.0180, 0.314),
        (0.0195, 0.316), (0.0195, 0.344), (0.0178, 0.349),
    ]
    recv.add(revolve_z(rz, segs=16, flute_z_range=(0.292, 0.340), flute_n=8, flute_depth=0.0014),
             pos=(0.0, 0.086, 0.0), tint=0.84)
    recv.add(hollow_tube_z(0.0178, 0.0085, 0.338, 0.349, segs=16), pos=(0.0, 0.086, 0.0), tint=0.72, ao_bias=-0.16)
    recv.add(revolve_z([(0.0088, 0.336), (0.0088, 0.339)], segs=10), pos=(0.0, 0.086, 0.0), tint=0.18, no_ao=True)

    # Ergonomic SMG pistol grip (flush into lower, exact-slope stippled panels)
    grip_pts = [
        (-0.042, -0.056), (-0.008, -0.054), (0.006, -0.022), (0.016, 0.004),
        (0.024, 0.030), (-0.012, 0.034), (-0.024, 0.004),
    ]
    poly.add(extrude_zy(grip_pts, 0.031, bevel=0.0048), tint=0.92)
    sgpanel = [(-0.032, -0.042), (-0.012, -0.041), (0.006, 0.014), (-0.012, 0.016)]
    for sx in (-1.0, 1.0):
        poly.add(extrude_zy(sgpanel, 0.003, bevel=0.0007),
                 pos=(sx * 0.0152, 0.0, 0.0), tint=0.58, ao_bias=-0.08)

    # Long gently curved 9mm magazine with spine ribs (exact min.y ~ -0.1571)
    add_curved_mag(poly, top_z=0.106, top_y=0.012, depth_z=0.040, width_x=0.027,
                   drop_y=0.160, curve_z=0.022, n_segs=6, ribs=4, tint=0.90, floorplate_pad=0.004)

    # Collapsible dual-rail PDW stock seated in machined endcap (exact min.z = -0.214)
    recv.add(chamfer_box(0.052, 0.054, 0.022, c=0.004), pos=(0.0, 0.082, -0.045), tint=0.80, ao_bias=-0.06)
    for sx in (-1.0, 1.0):
        recv.add(chamfer_box(0.007, 0.012, 0.162, c=0.0018), pos=(sx * 0.023, 0.080, -0.124), tint=0.88)
        recv.add(cyl_axis(0.004, 0.014, segs=8, axis='z'), pos=(sx * 0.023, 0.080, -0.056), tint=0.68)
    poly.add(chamfer_box(0.052, 0.108, 0.019, c=0.0045), pos=(0.0, 0.066, -0.2045), tint=0.60, ao_bias=-0.10)

    # Open-window micro-reflex sight (real hollow hood frame around recessed glass!)
    recv.add(chamfer_box(0.030, 0.014, 0.048, c=0.0025), pos=(0.0, 0.132, 0.032), tint=0.80, ao_bias=-0.06)
    # Protective U-arch hood framing the reflex glass
    hood_pts = [
        (-0.017, 0.136), (-0.017, 0.162), (-0.012, 0.167), (0.012, 0.167),
        (0.017, 0.162), (0.017, 0.136), (0.0125, 0.136), (0.0125, 0.160),
        (0.009, 0.1625), (-0.009, 0.1625), (-0.0125, 0.160), (-0.0125, 0.136),
    ]
    # Extrude arch along Z (slim tactical reflex frame)
    vv_list, tt_list = [], []
    hz0, hz1 = 0.022, 0.044
    nh = len(hood_pts)
    for z in (hz0, hz1):
        for x, y in hood_pts:
            vv_list.append([x, y, z])
    for i in range(nh):
        j = (i + 1) % nh
        tt_list.append([i, j, nh + j])
        tt_list.append([i, nh + j, nh + i])
    ct = triangulate_2d(hood_pts)
    for a, b, c in ct:
        tt_list.append([nh + a, nh + b, nh + c])
        tt_list.append([a, c, b])
    hv = np.array(vv_list, dtype=np.float32)
    recv.add(SubMesh(hv, ensure_outward_ccw(hv, np.array(tt_list, dtype=np.int32)), crease_deg=38.0), tint=0.86)
    # Recessed reflex glass pane inside U-arch
    lens.add(chamfer_box(0.024, 0.024, 0.003, c=0.0006), pos=(0.0, 0.149, 0.034), no_ao=True)

    return [recv, poly, acc, lens], {'name': 'weapon_smg_rumble'}


def build_sniper_tallpine() -> Tuple[List[Part], dict]:
    """Tallpine Bolt (heavy bolt-action sniper rifle): z in [-0.294, +0.916]."""
    recv = Part('receiver', 'sniper_gunmetal')
    poly = Part('polymer', 'sniper_pine')
    acc = Part('accent', 'sniper_brass')
    lens = Part('optic_lens', 'sniper_optic_lens', bake_ao=False)

    # Machined cylindrical bolt-action receiver (Remington 700 / AI style) + flat rail bedding
    recv.add(revolve_z([(0.0215, -0.068), (0.0225, -0.058), (0.0225, 0.168), (0.021, 0.180)], segs=16),
             pos=(0.0, 0.092, 0.0), tint=0.92)
    recv.add(chamfer_box(0.043, 0.036, 0.244, c=0.004), pos=(0.0, 0.072, 0.056), tint=0.86)
    # Recoil lug collar behind barrel root
    recv.add(chamfer_box(0.046, 0.046, 0.012, c=0.002), pos=(0.0, 0.088, 0.180), tint=0.76)
    # Scalloped ejection port + bolt body (+X)
    recv.add(chamfer_box(0.006, 0.020, 0.086, c=0.0014), pos=(0.021, 0.096, 0.068), tint=0.34, ao_bias=-0.18)
    acc.add(revolve_z([(0.011, 0.022), (0.011, 0.106)], segs=10), pos=(0.009, 0.096, 0.0), tint=0.64)
    # Fluted bolt shroud cap at rear of receiver
    recv.add(revolve_z([(0.016, -0.082), (0.0185, -0.076), (0.0185, -0.066)], segs=12),
             pos=(0.0, 0.092, 0.0), tint=0.74)

    # Graceful swept bolt handle & oversized knurled tactical teardrop knob (+X up to 0.070)
    # Sweeps cleanly outward & slightly back/down
    acc.add(chamfer_box(0.038, 0.010, 0.012, c=0.002),
            pos=(0.036, 0.090, -0.020), rot_xyz=(0.0, -0.18, -0.22), tint=0.70)
    acc.add(revolve_z([(0.009, -0.012), (0.014, -0.006), (0.0145, 0.004), (0.010, 0.013)],
                      segs=10, flute_z_range=(-0.006, 0.008), flute_n=5, flute_depth=0.0014),
            pos=(0.056, 0.085, -0.024), rot_xyz=(0.0, math.pi * 0.5, 0.0), tint=0.76)

    # 20-MOA Picatinny scope base rail
    add_picatinny_rail(recv, z0=-0.058, z1=0.178, y_base=0.112, width=0.024, height=0.012, pitch=0.0155)

    # Heavy stepped fluted bull barrel (exact max.z = 0.916)
    recv.add(revolve_z([(0.020, 0.178), (0.020, 0.356), (0.0185, 0.388), (0.0145, 0.432)], segs=16),
             pos=(0.0, 0.092, 0.0), tint=0.88)
    add_barrel_with_bore(recv, z0=0.430, z1=0.844, y=0.092, r_out=0.0142, r_bore=0.0076, segs=16,
                         flute_z=(0.456, 0.818), flute_n=6, flute_depth=0.0024, tint=0.90)

    # Heavy jam collar + oversized 3-chamber tactical sniper muzzle brake (exact max.z = 0.916)
    acc.add(revolve_z([(0.0175, 0.832), (0.0195, 0.836), (0.0195, 0.846), (0.017, 0.848)], segs=12),
            pos=(0.0, 0.092, 0.0), tint=0.84)
    recv.add(chamfer_box(0.036, 0.035, 0.070, c=0.0042), pos=(0.0, 0.092, 0.881), tint=0.84)
    for bz in (0.862, 0.882, 0.902):
        recv.add(chamfer_box(0.0378, 0.015, 0.012, c=0.0014), pos=(0.0, 0.092, bz), tint=0.22, ao_bias=-0.28)
    recv.add(hollow_tube_z(0.015, 0.0080, 0.906, 0.916, segs=14), pos=(0.0, 0.092, 0.0), tint=0.72, ao_bias=-0.16)
    recv.add(revolve_z([(0.0084, 0.904), (0.0084, 0.907)], segs=10), pos=(0.0, 0.092, 0.0), tint=0.18, no_ao=True)

    # Folded heavy sniper bipod mounted cleanly under chassis nose
    add_bipod_folded(recv, z_hub=0.440, y_hub=0.044, leg_len=0.170, x_spread=0.026)

    # Sculpted deep pine-olive precision chassis + integrated thumbhole stock (exact min.z = -0.294)
    chassis_pts = [
        (-0.040, 0.074), (0.460, 0.074), (0.470, 0.064), (0.454, 0.048),
        (0.220, 0.046), (0.198, 0.026), (-0.012, 0.026), (-0.040, 0.042),
    ]
    poly.add(extrude_zy(chassis_pts, 0.046, bevel=0.0055), tint=0.96)
    # Recessed MLOK accessory slots on chassis fore-end
    for sz in (0.268, 0.320, 0.372, 0.424):
        for sx in (-1.0, 1.0):
            recv.add(chamfer_box(0.004, 0.010, 0.032, c=0.0008),
                     pos=(sx * 0.0226, 0.062, sz), tint=0.34, ao_bias=-0.20)
    # Sculpted pistol grip (flush into chassis) + flush 5-round box mag
    grip_pts = [
        (-0.042, -0.062), (-0.006, -0.060), (0.010, -0.022), (0.022, 0.004),
        (0.026, 0.030), (-0.014, 0.036), (-0.026, 0.004),
    ]
    poly.add(extrude_zy(grip_pts, 0.034, bevel=0.005), tint=0.96)
    add_angled_trigger_guard(recv, z_rear=0.024, z_front=0.088, y_top=0.030, y_bot=0.000, width=0.015)
    add_curved_trigger(acc, z_pivot=0.048, y_top=0.032, drop=0.024, width=0.007)
    # Flush 5-rd box magazine
    poly.add(chamfer_box(0.034, 0.044, 0.062, c=0.003), pos=(0.0, 0.010, 0.112), tint=0.80, ao_bias=-0.06)
    recv.add(chamfer_box(0.036, 0.008, 0.066, c=0.0018), pos=(0.0, -0.010, 0.112), tint=0.72)

    # Rear precision buttstock frame (skeletonized bag-rider + cheek riser on twin steel rods)
    butt_pts = [
        (-0.270, 0.104), (-0.040, 0.104), (-0.040, 0.042),
        (-0.118, 0.016), (-0.270, -0.014),
    ]
    poly.add(extrude_zy(butt_pts, 0.042, bevel=0.0058), tint=0.96)
    # Large crisp skeletonized rear window cutout (darkened inset core)
    recv.add(extrude_zy([(-0.246, 0.068), (-0.128, 0.068), (-0.128, 0.038), (-0.246, 0.016)],
                        0.0435, bevel=0.0015), tint=0.28, ao_bias=-0.24)
    # Adjustable pine cheek riser + twin steel elevation posts
    poly.add(chamfer_box(0.042, 0.024, 0.132, c=0.006), pos=(0.0, 0.121, -0.194), tint=0.86)
    for cz in (-0.228, -0.160):
        recv.add(cyl_axis(0.005, 0.024, segs=8, axis='y'), pos=(0.0, 0.106, cz), tint=0.72)
    # Thick contoured dark rubber recoil pad (exact min.z = -0.294)
    poly.add(chamfer_box(0.046, 0.144, 0.024, c=0.005), pos=(0.0, 0.058, -0.282), tint=0.56, ao_bias=-0.10)
    # Folded monopod nub underneath buttstock
    recv.add(revolve_z([(0.008, -0.258), (0.008, -0.224)], segs=10), pos=(0.0, -0.014, 0.0), tint=0.74)

    # Oversized high-magnification tactical scope
    add_scope(recv, lens, acc,
              z_eye=-0.088, z_obj=0.266, y_rail_top=0.122, y_axis=0.168,
              r_tube=0.018, r_obj=0.030, r_eye=0.023,
              ring_zs=(-0.002, 0.146), z_turret=0.072,
              turret_h=0.024, has_throw_lever=True, has_parallax=True, tube_segs=18)

    return [recv, poly, acc, lens], {'name': 'weapon_sniper_tallpine'}


# ── Normal Splitting, Cross-Part AO Baking & GLB Export ──────────────────────────────────────────
def compute_creased_normals(verts: np.ndarray, tris: np.ndarray, crease_deg: float):
    """Area-weighted split vertex normals preserving crisp creases & smooth cylinders."""
    v0 = verts[tris[:, 0]]
    v1 = verts[tris[:, 1]]
    v2 = verts[tris[:, 2]]
    fn = np.cross(v1 - v0, v2 - v0)
    fl = np.linalg.norm(fn, axis=1, keepdims=True)
    valid = (fl[:, 0] > 1e-12)
    tris = tris[valid]
    fn = fn[valid]
    fl = fl[valid]
    fu = fn / fl

    cos_thr = math.cos(math.radians(crease_deg))
    n_tris = len(tris)
    # Spatial hash vertex identity (0.1 mm tolerance)
    pos_key = np.round(verts * 10000.0).astype(np.int64)
    pid_map = {}
    v_to_pid = np.empty(len(verts), dtype=np.int32)
    next_pid = 0
    for vi in range(len(verts)):
        k = (int(pos_key[vi, 0]), int(pos_key[vi, 1]), int(pos_key[vi, 2]))
        pid = pid_map.get(k)
        if pid is None:
            pid = next_pid
            pid_map[k] = pid
            next_pid += 1
        v_to_pid[vi] = pid

    pid_tris: List[List[int]] = [[] for _ in range(next_pid)]
    for ti in range(n_tris):
        for c in range(3):
            pid_tris[v_to_pid[tris[ti, c]]].append(ti)

    out_v: List[np.ndarray] = []
    out_n: List[np.ndarray] = []
    out_t = np.empty((n_tris, 3), dtype=np.int32)
    vert_cache = {}
    for ti in range(n_tris):
        u = fu[ti]
        for c in range(3):
            orig_vi = int(tris[ti, c])
            pid = int(v_to_pid[orig_vi])
            sx = sy = sz = 0.0
            for oti in pid_tris[pid]:
                ou = fu[oti]
                if u[0] * ou[0] + u[1] * ou[1] + u[2] * ou[2] >= cos_thr:
                    sx += fn[oti, 0]
                    sy += fn[oti, 1]
                    sz += fn[oti, 2]
            sl = math.sqrt(sx * sx + sy * sy + sz * sz)
            if sl > 1e-12:
                sx /= sl; sy /= sl; sz /= sl
            else:
                sx, sy, sz = float(u[0]), float(u[1]), float(u[2])
            nk = (pid, int(round(sx * 240)), int(round(sy * 240)), int(round(sz * 240)))
            nvi = vert_cache.get(nk)
            if nvi is None:
                nvi = len(out_v)
                vert_cache[nk] = nvi
                out_v.append(verts[orig_vi])
                out_n.append(np.array([sx, sy, sz], dtype=np.float32))
            out_t[ti, c] = nvi
    return np.array(out_v, dtype=np.float32), np.array(out_n, dtype=np.float32), out_t


def compute_fast_vertex_ao(all_pts: np.ndarray, all_nrm: np.ndarray, all_area: np.ndarray,
                           q_pos: np.ndarray, q_nrm: np.ndarray, tree=None,
                           radius: float = 0.075) -> np.ndarray:
    """
    Fast, smooth, deterministic cross-part ambient occlusion using hemisphere disk-emitter
    form factors (Bunnell-style surfels sampled at weapon triangle centroids) accelerated by
    a cKDTree radius query. Captures tight recesses (Picatinny slots, trigger guard, under-scope,
    magwell, flutes) across all parts in ~0.3 s per weapon.
    """
    from scipy.spatial import cKDTree

    n_q = len(q_pos)
    occ = np.zeros(n_q, dtype=np.float32)
    cutoff = radius * 2.0
    if tree is None:
        tree = cKDTree(all_pts)

    # Query fixed-k nearest neighbors (super fast vectorized C loop!) then mask by cutoff distance
    k = min(64, len(all_pts))
    dists, idxs = tree.query(q_pos, k=k, distance_upper_bound=cutoff, workers=-1)
    if k == 1:
        dists = dists[:, None]
        idxs = idxs[:, None]
    valid = np.isfinite(dists) & (dists > 1e-3)
    safe_idx = np.where(valid, idxs, 0)
    dv = all_pts[safe_idx] - q_pos[:, None, :]
    d2 = np.sum(dv * dv, axis=2)
    inv_d = np.where(valid, 1.0 / np.sqrt(np.maximum(d2, 1e-9)), 0.0)
    dir_v = dv * inv_d[:, :, None]
    cos_recv = np.maximum(0.0, np.sum(dir_v * q_nrm[:, None, :], axis=2))
    cos_emit = np.maximum(0.0, -np.sum(dir_v * all_nrm[safe_idx], axis=2))
    ff = all_area[safe_idx] * (cos_recv * cos_emit + 0.15 * cos_recv) / (d2 + 0.00028)
    ff = np.where(valid, ff, 0.0)
    occ = np.sum(ff, axis=1)
    # Map accumulated form factor to crisp readable crevice AO in [0.46, 1.0]
    ao = 1.0 - np.clip(occ * 0.24, 0.0, 0.54)
    return ao.astype(np.float32)


def align4(n: int) -> int:
    return (n + 3) & ~3


def build_weapon_glb(parts: List[Part], out_path: str) -> dict:
    # Build merged surfel cloud across all AO-participating parts for true cross-part occlusion
    surfel_p, surfel_n, surfel_a = [], [], []
    for part in parts:
        if not part.bake_ao:
            continue
        for sm in part.submeshes:
            if sm.no_ao:
                continue
            v0 = sm.verts[sm.tris[:, 0]]
            v1 = sm.verts[sm.tris[:, 1]]
            v2 = sm.verts[sm.tris[:, 2]]
            fn = np.cross(v1 - v0, v2 - v0)
            area = np.linalg.norm(fn, axis=1) * 0.5
            valid = area > 1e-8
            if not np.any(valid):
                continue
            surfel_p.append(((v0 + v1 + v2) / 3.0)[valid])
            surfel_n.append((fn[valid] / (area[valid, None] * 2.0)))
            surfel_a.append(area[valid])
    s_pos = np.vstack(surfel_p).astype(np.float32)
    s_nrm = np.vstack(surfel_n).astype(np.float32)
    s_area = np.concatenate(surfel_a).astype(np.float32)
    from scipy.spatial import cKDTree
    surfel_tree = cKDTree(s_pos)

    bin_chunks: List[bytes] = []
    buffer_views = []
    accessors = []
    materials = []
    meshes = []
    nodes = []
    byte_cursor = 0

    def push_bv(data: bytes, target: int) -> int:
        nonlocal byte_cursor
        pad = align4(len(data)) - len(data)
        buf = data + (b'\x00' * pad if pad else b'')
        bv_idx = len(buffer_views)
        buffer_views.append({
            'buffer': 0,
            'byteOffset': byte_cursor,
            'byteLength': len(data),
            'target': target,
        })
        bin_chunks.append(buf)
        byte_cursor += len(buf)
        return bv_idx

    total_tris = 0
    total_verts = 0
    gmin = np.array([1e9, 1e9, 1e9], dtype=np.float32)
    gmax = np.array([-1e9, -1e9, -1e9], dtype=np.float32)
    node_stats = []

    for part in parts:
        pv_list, pn_list, pc_list, pi_list = [], [], [], []
        v_off = 0
        for sm in part.submeshes:
            sv, sn, st = compute_creased_normals(sm.verts, sm.tris, sm.crease_deg)
            if part.bake_ao and not sm.no_ao:
                ao = compute_fast_vertex_ao(s_pos, s_nrm, s_area, sv, sn, tree=surfel_tree, radius=0.068)
                # Subtle brushed-steel / machined bevel sheen modulation (zero extra bytes/draw calls)
                diag = (np.abs(sn[:, 0]) * np.abs(sn[:, 1]) + np.abs(sn[:, 1]) * np.abs(sn[:, 2])
                        + np.abs(sn[:, 0]) * np.abs(sn[:, 2]))
                bevel_lift = np.clip(diag * 0.14, 0.0, 0.075)
                grain = 0.025 * np.sin(sv[:, 1] * 280.0 + sv[:, 2] * 36.0)
                top_lift = 0.035 * np.clip(sn[:, 1], 0.0, 1.0)
                ao = np.clip(ao + sm.ao_bias + bevel_lift + top_lift + grain, 0.18, 1.0)
            else:
                ao = np.ones(len(sv), dtype=np.float32)
            tint = np.array(sm.tint, dtype=np.float32)[None, :]
            rgb = np.clip(tint * ao[:, None], 0.08, 1.0)
            rgba_u8 = np.empty((len(sv), 4), dtype=np.uint8)
            rgba_u8[:, :3] = np.round(rgb * 255.0).astype(np.uint8)
            rgba_u8[:, 3] = 255
            pv_list.append(sv)
            pn_list.append(sn)
            pc_list.append(rgba_u8)
            pi_list.append(st + v_off)
            v_off += len(sv)

        pos = np.vstack(pv_list).astype(np.float32)
        nrm = np.vstack(pn_list).astype(np.float32)
        col = np.vstack(pc_list).astype(np.uint8)
        idx = np.vstack(pi_list).astype(np.int32)

        # Final sanity checks
        assert np.all(np.isfinite(pos)), f'{part.name}: NaN/Inf position'
        assert np.all(np.isfinite(nrm)), f'{part.name}: NaN/Inf normal'
        nlen = np.linalg.norm(nrm, axis=1)
        assert float(np.max(np.abs(nlen - 1.0))) < 1e-3, f'{part.name}: non-unit normal'
        assert int(idx.max()) < len(pos) and int(idx.min()) >= 0, f'{part.name}: index OOB'

        # Verify no degenerate triangles
        e1 = pos[idx[:, 1]] - pos[idx[:, 0]]
        e2 = pos[idx[:, 2]] - pos[idx[:, 0]]
        tri_area = np.linalg.norm(np.cross(e1, e2), axis=1)
        assert int(np.sum(tri_area < 1e-12)) == 0, f'{part.name}: degenerate triangle'

        # Verify corner normal alignment (no inverted winding!)
        fu = np.cross(e1, e2) / tri_area[:, None]
        for ci in range(3):
            dots = np.sum(fu * nrm[idx[:, ci]], axis=1)
            bad = int(np.sum(dots < -1e-3))
            assert bad == 0, f'{part.name}: {bad} flipped corner normals'

        gmin = np.minimum(gmin, pos.min(0))
        gmax = np.maximum(gmax, pos.max(0))
        total_tris += len(idx)
        total_verts += len(pos)
        node_stats.append((part.name, len(idx), len(pos), float(col[:, :3].mean() / 255.0)))

        # Pack accessors
        bv_pos = push_bv(pos.tobytes(), 34962)
        acc_pos = len(accessors)
        accessors.append({
            'bufferView': bv_pos, 'componentType': 5126, 'count': len(pos), 'type': 'VEC3',
            'min': [float(x) for x in pos.min(0)], 'max': [float(x) for x in pos.max(0)],
        })

        bv_nrm = push_bv(nrm.tobytes(), 34962)
        acc_nrm = len(accessors)
        accessors.append({
            'bufferView': bv_nrm, 'componentType': 5126, 'count': len(nrm), 'type': 'VEC3',
            'min': [float(x) for x in nrm.min(0)], 'max': [float(x) for x in nrm.max(0)],
        })

        bv_col = push_bv(col.tobytes(), 34962)
        acc_col = len(accessors)
        accessors.append({
            'bufferView': bv_col, 'componentType': 5121, 'normalized': True,
            'count': len(col), 'type': 'VEC4',
        })

        use_u16 = len(pos) <= 65535
        idx_arr = idx.reshape(-1).astype(np.uint16 if use_u16 else np.uint32)
        bv_idx = push_bv(idx_arr.tobytes(), 34963)
        acc_idx = len(accessors)
        accessors.append({
            'bufferView': bv_idx, 'componentType': 5123 if use_u16 else 5125,
            'count': len(idx_arr), 'type': 'SCALAR',
            'min': [int(idx_arr.min())], 'max': [int(idx_arr.max())],
        })

        base_c, metal, rough, emis = MATERIALS[part.material]
        mat_obj = {
            'name': part.material,
            'pbrMetallicRoughness': {
                'baseColorFactor': base_c,
                'metallicFactor': metal,
                'roughnessFactor': rough,
            },
        }
        if emis is not None:
            mat_obj['emissiveFactor'] = emis
        mat_idx = len(materials)
        materials.append(mat_obj)

        mesh_idx = len(meshes)
        meshes.append({
            'name': part.name,
            'primitives': [{
                'attributes': {'POSITION': acc_pos, 'NORMAL': acc_nrm, 'COLOR_0': acc_col},
                'indices': acc_idx,
                'material': mat_idx,
            }],
        })
        nodes.append({'name': part.name, 'mesh': mesh_idx})

    gltf = {
        'asset': {
            'version': '2.0',
            'generator': 'gearwright-rebuild-weapons/1.0',
        },
        'scene': 0,
        'scenes': [{'nodes': list(range(len(nodes)))}],
        'nodes': nodes,
        'meshes': meshes,
        'materials': materials,
        'accessors': accessors,
        'bufferViews': buffer_views,
        'buffers': [{'byteLength': byte_cursor}],
    }
    bin_blob = b''.join(bin_chunks)
    j_bytes = json.dumps(gltf, separators=(',', ':')).encode('utf-8')
    j_pad = align4(len(j_bytes)) - len(j_bytes)
    if j_pad:
        j_bytes += b' ' * j_pad
    total_len = 12 + 8 + len(j_bytes) + 8 + len(bin_blob)
    os.makedirs(os.path.dirname(out_path), exist_ok=True)
    with open(out_path, 'wb') as f:
        f.write(struct.pack('<III', GLB_MAGIC, 2, total_len))
        f.write(struct.pack('<II', len(j_bytes), CHUNK_JSON))
        f.write(j_bytes)
        f.write(struct.pack('<II', len(bin_blob), CHUNK_BIN))
        f.write(bin_blob)

    return {
        'bytes': total_len,
        'tris': total_tris,
        'verts': total_verts,
        'min': gmin.tolist(),
        'max': gmax.tolist(),
        'nodes': node_stats,
    }


def read_old_stats(path: str) -> Tuple[int, int]:
    if not os.path.exists(path):
        return 0, 0
    data = open(path, 'rb').read()
    jlen, = struct.unpack_from('<I', data, 12)
    j = json.loads(data[20:20 + jlen])
    tris = 0
    for m in j.get('meshes', []):
        for p in m.get('primitives', []):
            tris += j['accessors'][p['indices']]['count'] // 3
    return len(data), tris


BUILDERS = {
    'ar':      ('weapon_ar_vanguard',      build_ar_vanguard),
    'dmr':     ('weapon_dmr_longline',     build_dmr_longline),
    'pistol':  ('weapon_pistol_fitter',    build_pistol_fitter),
    'shotgun': ('weapon_shotgun_yardboss', build_shotgun_yardboss),
    'smg':     ('weapon_smg_rumble',       build_smg_rumble),
    'sniper':  ('weapon_sniper_tallpine',  build_sniper_tallpine),
}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--only', type=str, default='', help='Comma-separated keys: ar,dmr,pistol,shotgun,smg,sniper')
    args = parser.parse_args()
    keys = [k.strip() for k in args.only.split(',') if k.strip()] if args.only else list(BUILDERS.keys())

    # Capture old stats before writing
    print(f'{"Weapon":24s} | {"KB old->new":15s} | {"Tris old->new":15s} | {"dMin(m)":22s} | {"dMax(m)":22s} | {"muzzle dZ":9s}')
    print('-' * 120)
    for k in keys:
        wname, fn = BUILDERS[k]
        out_path = os.path.join(MODELS_DIR, f'{wname}.glb')
        old_b, old_t = read_old_stats(out_path)
        parts, _ = fn()
        st = build_weapon_glb(parts, out_path)
        omin, omax = ORIGINAL_BOUNDS[wname]
        dmin = [round(st['min'][i] - omin[i], 4) for i in range(3)]
        dmax = [round(st['max'][i] - omax[i], 4) for i in range(3)]
        dz = st['max'][2] - omax[2]
        print(f'{wname:24s} | {old_b/1024:5.1f} -> {st["bytes"]/1024:5.1f}  | '
              f'{old_t:5d} -> {st["tris"]:5d}  | {str(dmin):22s} | {str(dmax):22s} | {dz:+.4f}')


if __name__ == '__main__':
    main()
