import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';

import { extractMergedGeometry, normalizePropGeometry } from '../../src/adapters/gltf-props.ts';

interface GlbBounds {
  readonly min: readonly [number, number, number];
  readonly max: readonly [number, number, number];
  readonly size: readonly [number, number, number];
  readonly vertices: ReadonlyArray<readonly [number, number, number]>;
}

function readGlbBounds(filename: string): GlbBounds {
  const buf = readFileSync(join(process.cwd(), 'assets', 'models', filename));
  const jsonLen = buf.readUInt32LE(12);
  const json = JSON.parse(buf.subarray(20, 20 + jsonLen).toString('utf8')) as {
    nodes: Array<{ translation?: [number, number, number] }>;
    meshes: Array<{ primitives: Array<{ attributes: { POSITION: number } }> }>;
    accessors: Array<{ bufferView: number; byteOffset?: number; count: number }>;
    bufferViews: Array<{ byteOffset?: number }>;
  };
  const bin = buf.subarray(20 + jsonLen + 8);
  const posAcc = json.accessors[json.meshes[0]!.primitives[0]!.attributes.POSITION]!;
  const bv = json.bufferViews[posAcc.bufferView]!;
  const offset = (bv.byteOffset ?? 0) + (posAcc.byteOffset ?? 0);
  const t = json.nodes[0]?.translation ?? [0, 0, 0];

  const min: [number, number, number] = [Infinity, Infinity, Infinity];
  const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  const vertices: Array<readonly [number, number, number]> = [];
  for (let i = 0; i < posAcc.count; i += 1) {
    const x = bin.readFloatLE(offset + i * 12) + t[0];
    const y = bin.readFloatLE(offset + i * 12 + 4) + t[1];
    const z = bin.readFloatLE(offset + i * 12 + 8) + t[2];
    vertices.push([x, y, z]);
    if (x < min[0]) min[0] = x;
    if (y < min[1]) min[1] = y;
    if (z < min[2]) min[2] = z;
    if (x > max[0]) max[0] = x;
    if (y > max[1]) max[1] = y;
    if (z > max[2]) max[2] = z;
  }
  return {
    min,
    max,
    size: [max[0] - min[0], max[1] - min[1], max[2] - min[2]],
    vertices
  };
}

function zSliceSpanY(bounds: GlbBounds, predicate: (z: number) => boolean): number {
  let minY = Infinity;
  let maxY = -Infinity;
  for (const [, y, z] of bounds.vertices) {
    if (!predicate(z)) continue;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  return maxY - minY;
}

describe('Sculta GLB prop model orientation and normalization', () => {
  it('orients rifle.glb with the barrel/muzzle toward +Z (Three.js lookAt forward) and stock toward -Z', () => {
    const bounds = readGlbBounds('rifle.glb');
    expect(bounds.size[2]).toBeGreaterThan(bounds.size[0]);
    expect(bounds.size[2]).toBeGreaterThan(bounds.size[1]);

    // The cylindrical muzzle brake at the front end is narrower in Y than the flat buttstock
    // and has more vertices (curved cylinder vs beveled box).
    const frontThresh = bounds.max[2] - 0.1;
    const backThresh = bounds.min[2] + 0.1;
    const frontVerts = bounds.vertices.filter(([, , z]) => z >= frontThresh).length;
    const backVerts = bounds.vertices.filter(([, , z]) => z <= backThresh).length;
    const frontSpanY = zSliceSpanY(bounds, (z) => z >= frontThresh);
    const backSpanY = zSliceSpanY(bounds, (z) => z <= backThresh);

    expect(frontVerts).toBeGreaterThan(backVerts);
    expect(frontSpanY).toBeLessThan(backSpanY);
  });

  it('orients pipe.glb horizontally along X to match buildPipeGeometry()', () => {
    const bounds = readGlbBounds('pipe.glb');
    expect(bounds.size[0]).toBeGreaterThan(bounds.size[1]);
    expect(bounds.size[0]).toBeGreaterThan(bounds.size[2]);
    expect(bounds.size[1]).toBeCloseTo(bounds.size[2], 3);
  });

  it('keeps other shipped GLB prop orientations consistent with their sockets', () => {
    const gear = readGlbBounds('gear.glb');
    expect(gear.size[0]).toBeCloseTo(gear.size[2], 3);
    expect(gear.size[1]).toBeLessThan(gear.size[0] * 0.5);

    const valve = readGlbBounds('valve.glb');
    expect(valve.size[0]).toBeGreaterThan(valve.size[2]);

    const plate = readGlbBounds('plate.glb');
    expect(plate.size[0]).toBeCloseTo(plate.size[2], 3);
    expect(plate.size[1]).toBeLessThan(plate.size[0] * 0.25);

    const crate = readGlbBounds('crate.glb');
    expect(Math.max(...crate.size) / Math.min(...crate.size)).toBeLessThan(1.05);

    const target = readGlbBounds('target.glb');
    expect(target.min[1]).toBeCloseTo(0, 3);
    expect(target.size[0]).toBeGreaterThan(target.size[2]);

    const reg = readGlbBounds('regulator_core.glb');
    expect(reg.size[0]).toBeCloseTo(reg.size[2], 3);
    // Inner gimbal ring is tilted 45 deg around X (not 0.785 deg), so vertical span is ~0.5x diameter.
    expect(reg.size[1] / reg.size[0]).toBeGreaterThan(0.4);
    expect(reg.size[1] / reg.size[0]).toBeLessThan(0.65);

    // Mounted above the Great Regulator cap (y = 5.6) at y = 6.45, scale 2.4, wobble +-0.15 rad.
    const maxDim = Math.max(...reg.size);
    const halfH = (reg.size[1] / maxDim) * 0.5 * 2.4;
    const radius = (reg.size[2] / maxDim) * 0.5 * 2.4;
    const lowestWobbledY = 6.45 - (radius * Math.sin(0.15) + halfH * Math.cos(0.15));
    expect(lowestWobbledY).toBeGreaterThan(5.6);
  });

  it('angles rifle.glb magazine forward and pistol grip backward in degrees (not tiny radian values)', () => {
    const bounds = readGlbBounds('rifle.glb');

    // Mag bottom vertices (z > 0, y < -0.15): tilted +10 deg so front edge sits higher than rear edge.
    const magBottom = bounds.vertices.filter(([, y, z]) => y < -0.15 && z > 0);
    expect(magBottom.length).toBeGreaterThanOrEqual(4);
    const magRearY = Math.min(...magBottom.filter(([, , z]) => z < 0.05).map(([, y]) => y));
    const magFrontY = Math.max(...magBottom.filter(([, , z]) => z > 0.05).map(([, y]) => y));
    expect(magFrontY - magRearY).toBeGreaterThan(0.01);

    // Pistol grip bottom vertices (z < 0, y < -0.12): tilted -14 deg so rear edge sits higher than front edge.
    const gripBottom = bounds.vertices.filter(([, y, z]) => y < -0.12 && z < 0);
    expect(gripBottom.length).toBeGreaterThanOrEqual(4);
    const gripFrontY = Math.min(...gripBottom.filter(([, , z]) => z > -0.09).map(([, y]) => y));
    const gripRearY = Math.max(...gripBottom.filter(([, , z]) => z < -0.09).map(([, y]) => y));
    expect(gripRearY - gripFrontY).toBeGreaterThan(0.01);
  });

  it('uniformFit preserves aspect ratio and centers the geometry at the origin', () => {
    const box = new THREE.BoxGeometry(2, 0.5, 2);
    box.translate(1, 3, -2);
    const out = normalizePropGeometry(box, { uniformFit: true });
    const size = new THREE.Vector3();
    const center = new THREE.Vector3();
    out.boundingBox!.getSize(size);
    out.boundingBox!.getCenter(center);

    expect(center.x).toBeCloseTo(0, 5);
    expect(center.y).toBeCloseTo(0, 5);
    expect(center.z).toBeCloseTo(0, 5);
    expect(size.x).toBeCloseTo(1, 5);
    expect(size.z).toBeCloseTo(1, 5);
    expect(size.y).toBeCloseTo(0.25, 5);
    out.dispose();
  });

  it('alignMuzzleLength scales longest axis onto Z, centers X/Y, and seats max.z at 0', () => {
    // Already Z-longest.
    const zLong = new THREE.BoxGeometry(0.4, 0.2, 2.0);
    zLong.translate(1, -2, 3);
    normalizePropGeometry(zLong, { alignMuzzleLength: 0.65 });
    const size = new THREE.Vector3();
    const center = new THREE.Vector3();
    zLong.boundingBox!.getSize(size);
    zLong.boundingBox!.getCenter(center);
    expect(size.z).toBeCloseTo(0.65, 5);
    expect(size.x).toBeCloseTo(0.13, 5);
    expect(size.y).toBeCloseTo(0.065, 5);
    expect(zLong.boundingBox!.max.z).toBeCloseTo(0, 5);
    expect(center.x).toBeCloseTo(0, 5);
    expect(center.y).toBeCloseTo(0, 5);
    zLong.dispose();

    // X-longest should rotate around Y onto Z.
    const xLong = new THREE.BoxGeometry(2.0, 0.2, 0.4);
    normalizePropGeometry(xLong, { alignMuzzleLength: 0.8 });
    xLong.boundingBox!.getSize(size);
    expect(size.z).toBeCloseTo(0.8, 5);
    expect(size.x).toBeCloseTo(0.16, 5);
    expect(xLong.boundingBox!.max.z).toBeCloseTo(0, 5);
    xLong.dispose();

    // Y-longest should rotate around X onto Z.
    const yLong = new THREE.BoxGeometry(0.2, 2.0, 0.4);
    normalizePropGeometry(yLong, { alignMuzzleLength: 1.0 });
    yLong.boundingBox!.getSize(size);
    expect(size.z).toBeCloseTo(1.0, 5);
    expect(size.y).toBeCloseTo(0.2, 5);
    expect(yLong.boundingBox!.max.z).toBeCloseTo(0, 5);
    yLong.dispose();
  });

  it('baseFitHeight uniformly scales to target height with min.y = 0 and XZ centered', () => {
    const box = new THREE.BoxGeometry(1.0, 2.0, 0.5);
    box.translate(4, 5, -3);
    normalizePropGeometry(box, { baseFitHeight: 1.6 });
    const size = new THREE.Vector3();
    const center = new THREE.Vector3();
    box.boundingBox!.getSize(size);
    box.boundingBox!.getCenter(center);

    expect(box.boundingBox!.min.y).toBeCloseTo(0, 5);
    expect(box.boundingBox!.max.y).toBeCloseTo(1.6, 5);
    expect(center.x).toBeCloseTo(0, 5);
    expect(center.z).toBeCloseTo(0, 5);
    expect(size.x).toBeCloseTo(0.8, 5);
    expect(size.z).toBeCloseTo(0.4, 5);
    box.dispose();
  });

  it('unitFit fits geometry to [-0.5, 0.5]^3 by default and leaves geometry untouched when false', () => {
    const fitBox = new THREE.BoxGeometry(4, 2, 0.5);
    fitBox.translate(2, -1, 3);
    normalizePropGeometry(fitBox);
    const size = new THREE.Vector3();
    const center = new THREE.Vector3();
    fitBox.boundingBox!.getSize(size);
    fitBox.boundingBox!.getCenter(center);
    expect(size.x).toBeCloseTo(1, 5);
    expect(size.y).toBeCloseTo(1, 5);
    expect(size.z).toBeCloseTo(1, 5);
    expect(center.x).toBeCloseTo(0, 5);
    expect(center.y).toBeCloseTo(0, 5);
    expect(center.z).toBeCloseTo(0, 5);
    fitBox.dispose();

    const rawBox = new THREE.BoxGeometry(4, 2, 0.5);
    rawBox.translate(2, -1, 3);
    normalizePropGeometry(rawBox, { unitFit: false });
    rawBox.boundingBox!.getSize(size);
    rawBox.boundingBox!.getCenter(center);
    expect(size.x).toBeCloseTo(4, 5);
    expect(size.y).toBeCloseTo(2, 5);
    expect(size.z).toBeCloseTo(0.5, 5);
    expect(center.x).toBeCloseTo(2, 5);
    expect(center.y).toBeCloseTo(-1, 5);
    expect(center.z).toBeCloseTo(3, 5);
    rawBox.dispose();
  });

  it('extractMergedGeometry returns null for empty or positionless meshes and skips empty siblings', () => {
    const emptyScene = new THREE.Group();
    const emptyMesh = new THREE.Mesh(new THREE.BufferGeometry());
    const zeroPosGeom = new THREE.BufferGeometry();
    zeroPosGeom.setAttribute('position', new THREE.Float32BufferAttribute([], 3));
    const zeroPosMesh = new THREE.Mesh(zeroPosGeom);
    const emptyIndexedGeom = new THREE.BufferGeometry();
    emptyIndexedGeom.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0, 1, 0, 0, 0, 1, 0], 3));
    emptyIndexedGeom.setIndex([]);
    const emptyIndexedMesh = new THREE.Mesh(emptyIndexedGeom);
    emptyScene.add(emptyMesh, zeroPosMesh, emptyIndexedMesh);

    expect(extractMergedGeometry(emptyScene)).toBeNull();

    // Paired with a valid mesh (even without normals and with extra UVs), invalid siblings are skipped.
    const validBox = new THREE.BoxGeometry(1, 2, 1);
    validBox.deleteAttribute('normal');
    const validMesh = new THREE.Mesh(validBox);
    validMesh.position.set(2, 0, 0);
    emptyScene.add(validMesh);

    const merged = extractMergedGeometry(emptyScene);
    expect(merged).not.toBeNull();
    expect(merged!.getAttribute('position')).toBeDefined();
    expect(merged!.getAttribute('normal')).toBeDefined();
    expect(merged!.getAttribute('uv')).toBeUndefined();
    merged!.computeBoundingBox();
    expect(merged!.boundingBox!.min.x).toBeCloseTo(1.5, 5);
    expect(merged!.boundingBox!.max.x).toBeCloseTo(2.5, 5);

    merged!.dispose();
    emptyMesh.geometry.dispose();
    zeroPosGeom.dispose();
    emptyIndexedGeom.dispose();
    validBox.dispose();
  });

  it('extractMergedGeometry merges multiple valid meshes in world space with mismatched attributes stripped', () => {
    const root = new THREE.Group();
    const indexedBox = new THREE.BoxGeometry(1, 1, 1); // indexed, has position + normal + uv
    const meshA = new THREE.Mesh(indexedBox);
    meshA.position.set(-1, 0, 0);

    const nonIndexedTri = new THREE.BufferGeometry();
    nonIndexedTri.setAttribute(
      'position',
      new THREE.Float32BufferAttribute([0, 0, 0, 1, 0, 0, 0, 1, 0], 3)
    );
    const meshB = new THREE.Mesh(nonIndexedTri); // non-indexed, no normal, no uv
    meshB.position.set(2, 0, 0);
    root.add(meshA, meshB);

    const merged = extractMergedGeometry(root);
    expect(merged).not.toBeNull();
    expect(merged!.index).toBeNull();
    expect(Object.keys(merged!.attributes).sort()).toEqual(['normal', 'position']);
    merged!.computeBoundingBox();
    expect(merged!.boundingBox!.min.x).toBeCloseTo(-1.5, 5);
    expect(merged!.boundingBox!.max.x).toBeCloseTo(3.0, 5);

    merged!.dispose();
    indexedBox.dispose();
    nonIndexedTri.dispose();
  });

  it('normalizePropGeometry returns empty geometry unchanged without producing NaN/Infinity bounds', () => {
    const empty = new THREE.BufferGeometry();
    empty.setAttribute('position', new THREE.Float32BufferAttribute([], 3));
    const translateSpy = vi.spyOn(empty, 'translate');
    const scaleSpy = vi.spyOn(empty, 'scale');
    const out = normalizePropGeometry(empty, { uniformFit: true });
    expect(out).toBe(empty);
    expect(translateSpy).not.toHaveBeenCalled();
    expect(scaleSpy).not.toHaveBeenCalled();
    expect(out.boundingBox === null || out.boundingBox.isEmpty()).toBe(true);
    out.dispose();

    const emptyBase = new THREE.BufferGeometry();
    const baseTranslateSpy = vi.spyOn(emptyBase, 'translate');
    const baseScaleSpy = vi.spyOn(emptyBase, 'scale');
    const outBase = normalizePropGeometry(emptyBase, { baseFitHeight: 1.5 });
    expect(outBase).toBe(emptyBase);
    expect(baseTranslateSpy).not.toHaveBeenCalled();
    expect(baseScaleSpy).not.toHaveBeenCalled();
    expect(outBase.boundingBox === null || outBase.boundingBox.isEmpty()).toBe(true);
    outBase.dispose();
  });

  it('keeps steam_nozzle.glb upright (min.y = 0) and axisymmetric in XZ', () => {
    const nozzle = readGlbBounds('steam_nozzle.glb');
    expect(nozzle.min[1]).toBeCloseTo(0, 3);
    expect(nozzle.size[0]).toBeCloseTo(nozzle.size[2], 3);
    const ratio = nozzle.size[1] / nozzle.size[0];
    expect(ratio).toBeGreaterThan(0.45);
    expect(ratio).toBeLessThan(0.85);
  });

  it('keeps press_head.glb symmetric in XZ with heavy slab proportions for moving-press rams', () => {
    const press = readGlbBounds('press_head.glb');
    const centerX = (press.min[0] + press.max[0]) / 2;
    const centerZ = (press.min[2] + press.max[2]) / 2;
    expect(centerX).toBeCloseTo(0, 3);
    expect(centerZ).toBeCloseTo(0, 3);
    // Side guide shoes make X slightly wider than Z so it engages the gantry pillars cleanly.
    expect(press.size[0]).toBeGreaterThanOrEqual(press.size[2]);
    const heightToWidth = press.size[1] / press.size[0];
    expect(heightToWidth).toBeGreaterThan(0.25);
    expect(heightToWidth).toBeLessThan(0.55);
  });

  it('keeps hazard_base.glb seated at min.y = 0, symmetric in XZ, with a flush central anvil deck', () => {
    const base = readGlbBounds('hazard_base.glb');
    const centerX = (base.min[0] + base.max[0]) / 2;
    const centerZ = (base.min[2] + base.max[2]) / 2;
    expect(base.min[1]).toBeCloseTo(0, 3);
    expect(centerX).toBeCloseTo(0, 3);
    expect(centerZ).toBeCloseTo(0, 3);
    expect(base.size[0]).toBeCloseTo(base.size[2], 3);
    const heightToWidth = base.size[1] / base.size[0];
    expect(heightToWidth).toBeGreaterThan(0.06);
    expect(heightToWidth).toBeLessThan(0.12);

    // Central mounting pad where steam_nozzle and press_head seat must form a flat top plane
    // reaching max.y across the entire mounting footprint.
    const topVerts = base.vertices.filter(([, y]) => Math.abs(y - base.max[1]) < 1e-4);
    expect(topVerts.length).toBeGreaterThanOrEqual(4);
    const topXs = topVerts.map(([x]) => x);
    const topZs = topVerts.map(([, , z]) => z);
    expect(Math.min(...topXs)).toBeLessThanOrEqual(-0.35);
    expect(Math.max(...topXs)).toBeGreaterThanOrEqual(0.35);
    expect(Math.min(...topZs)).toBeLessThanOrEqual(-0.35);
    expect(Math.max(...topZs)).toBeGreaterThanOrEqual(0.35);
  });

  it('keeps press_crown.glb symmetric in XZ with wide beam proportions and a flush pillar-cap bottom', () => {
    const crown = readGlbBounds('press_crown.glb');
    const centerX = (crown.min[0] + crown.max[0]) / 2;
    const centerY = (crown.min[1] + crown.max[1]) / 2;
    const centerZ = (crown.min[2] + crown.max[2]) / 2;
    expect(centerX).toBeCloseTo(0, 3);
    expect(centerY).toBeCloseTo(0, 3);
    expect(centerZ).toBeCloseTo(0, 3);
    // Wide horizontal gantry crown beam spanning both pillars (X > Z > Y).
    expect(crown.size[0]).toBeGreaterThan(crown.size[2] * 2.5);
    expect(crown.size[2]).toBeGreaterThan(crown.size[1] * 1.2);

    // Bottom face must span both gantry pillar tops cleanly at min.y so crown clearance matches
    // computeMovingPressHeadY().
    const bottomVerts = crown.vertices.filter(([, y]) => Math.abs(y - crown.min[1]) < 1e-4);
    expect(bottomVerts.length).toBeGreaterThanOrEqual(4);
    const bottomXs = bottomVerts.map(([x]) => x);
    expect(Math.min(...bottomXs)).toBeLessThanOrEqual(-0.48);
    expect(Math.max(...bottomXs)).toBeGreaterThanOrEqual(0.48);
  });

  it('keeps press_pillar.glb centered with tall column proportions and flush top/bottom mounting flanges', () => {
    const pillar = readGlbBounds('press_pillar.glb');
    const centerX = (pillar.min[0] + pillar.max[0]) / 2;
    const centerY = (pillar.min[1] + pillar.max[1]) / 2;
    const centerZ = (pillar.min[2] + pillar.max[2]) / 2;
    expect(centerX).toBeCloseTo(0, 3);
    expect(centerY).toBeCloseTo(0, 3);
    expect(centerZ).toBeCloseTo(0, 3);
    // Tall slender gantry guide column matching BoxGeometry(0.11, 1, 0.14).
    expect(pillar.size[1]).toBeGreaterThan(pillar.size[2] * 6);
    expect(pillar.size[2]).toBeGreaterThan(pillar.size[0] * 1.1);

    // Flush bottom and top mounting flanges spanning the full column footprint so they seat
    // cleanly on hazard_base.glb and meet press_crown.glb without gaps.
    const bottomVerts = pillar.vertices.filter(([, y]) => Math.abs(y - pillar.min[1]) < 1e-4);
    const topVerts = pillar.vertices.filter(([, y]) => Math.abs(y - pillar.max[1]) < 1e-4);
    expect(bottomVerts.length).toBeGreaterThanOrEqual(4);
    expect(topVerts.length).toBeGreaterThanOrEqual(4);
    expect(Math.min(...bottomVerts.map(([x]) => x))).toBeLessThanOrEqual(-0.05);
    expect(Math.max(...bottomVerts.map(([x]) => x))).toBeGreaterThanOrEqual(0.05);
    expect(Math.min(...bottomVerts.map(([, , z]) => z))).toBeLessThanOrEqual(-0.065);
    expect(Math.max(...bottomVerts.map(([, , z]) => z))).toBeGreaterThanOrEqual(0.065);
    expect(Math.min(...topVerts.map(([x]) => x))).toBeLessThanOrEqual(-0.05);
    expect(Math.max(...topVerts.map(([x]) => x))).toBeGreaterThanOrEqual(0.05);
    expect(Math.min(...topVerts.map(([, , z]) => z))).toBeLessThanOrEqual(-0.065);
    expect(Math.max(...topVerts.map(([, , z]) => z))).toBeGreaterThanOrEqual(0.065);
  });

  it('keeps forge_station.glb centered with console proportions, flush back plate at max.z, and player-facing front relief at min.z', () => {
    const forge = readGlbBounds('forge_station.glb');
    const centerX = (forge.min[0] + forge.max[0]) / 2;
    const centerY = (forge.min[1] + forge.max[1]) / 2;
    const centerZ = (forge.min[2] + forge.max[2]) / 2;
    expect(centerX).toBeCloseTo(0, 3);
    expect(centerY).toBeCloseTo(0, 3);
    expect(centerZ).toBeCloseTo(0, 3);
    // Wide, low, shallow plinth-mounted console matching FORGE_BOX (1.90 x 0.50 x 0.18).
    expect(forge.size[0]).toBeGreaterThan(forge.size[1] * 3);
    expect(forge.size[1]).toBeGreaterThan(forge.size[2] * 2);

    // Flat mounting back plate at +Z (flush against the Regulator plinth collider at z = 14.0).
    const backVerts = forge.vertices.filter(([, , z]) => Math.abs(z - forge.max[2]) < 1e-4);
    expect(backVerts.length).toBeGreaterThanOrEqual(4);
    expect(Math.min(...backVerts.map(([x]) => x))).toBeLessThanOrEqual(-0.9);
    expect(Math.max(...backVerts.map(([x]) => x))).toBeGreaterThanOrEqual(0.9);
    expect(Math.min(...backVerts.map(([, y]) => y))).toBeLessThanOrEqual(-0.22);
    expect(Math.max(...backVerts.map(([, y]) => y))).toBeGreaterThanOrEqual(0.22);

    // Protruding front relief (dials, bezel, anvil emblem) faces the player toward -Z.
    const frontVerts = forge.vertices.filter(([, , z]) => Math.abs(z - forge.min[2]) < 1e-3);
    expect(frontVerts.length).toBeGreaterThanOrEqual(4);
    const frontSpanX =
      Math.max(...frontVerts.map(([x]) => x)) - Math.min(...frontVerts.map(([x]) => x));
    expect(frontSpanX).toBeLessThan(forge.size[0] * 0.95);
  });

  it('keeps clue_plate.glb centered with plaque proportions, flush back plate at max.z, and player-facing relief at min.z', () => {
    const plaque = readGlbBounds('clue_plate.glb');
    const centerX = (plaque.min[0] + plaque.max[0]) / 2;
    const centerY = (plaque.min[1] + plaque.max[1]) / 2;
    const centerZ = (plaque.min[2] + plaque.max[2]) / 2;
    expect(centerX).toBeCloseTo(0, 3);
    expect(centerY).toBeCloseTo(0, 3);
    expect(centerZ).toBeCloseTo(0, 3);
    // Wide shallow wall-mounted plaque matching hub clue plates (1.00-1.20 x 0.45-0.55 x 0.07).
    expect(plaque.size[0]).toBeGreaterThan(plaque.size[1] * 1.8);
    expect(plaque.size[1]).toBeGreaterThan(plaque.size[2] * 4);

    // Flat mounting back plate at +Z (flush against the Regulator plinth/column colliders).
    const backVerts = plaque.vertices.filter(([, , z]) => Math.abs(z - plaque.max[2]) < 1e-4);
    expect(backVerts.length).toBeGreaterThanOrEqual(4);
    expect(Math.min(...backVerts.map(([x]) => x))).toBeLessThanOrEqual(-0.48);
    expect(Math.max(...backVerts.map(([x]) => x))).toBeGreaterThanOrEqual(0.48);
    expect(Math.min(...backVerts.map(([, y]) => y))).toBeLessThanOrEqual(-0.21);
    expect(Math.max(...backVerts.map(([, y]) => y))).toBeGreaterThanOrEqual(0.21);

    // Protruding front relief (frame bolts, medallion, inscription bars) faces the player toward -Z.
    const frontVerts = plaque.vertices.filter(([, , z]) => Math.abs(z - plaque.min[2]) < 1e-3);
    expect(frontVerts.length).toBeGreaterThanOrEqual(4);
    const frontSpanX =
      Math.max(...frontVerts.map(([x]) => x)) - Math.min(...frontVerts.map(([x]) => x));
    expect(frontSpanX).toBeLessThan(plaque.size[0] * 0.94);
  });

  it('keeps door_slab.glb centered with bulkhead proportions, flat back plate at max.z, and player-facing relief at min.z', () => {
    const slab = readGlbBounds('door_slab.glb');
    const centerX = (slab.min[0] + slab.max[0]) / 2;
    const centerY = (slab.min[1] + slab.max[1]) / 2;
    const centerZ = (slab.min[2] + slab.max[2]) / 2;
    expect(centerX).toBeCloseTo(0, 3);
    expect(centerY).toBeCloseTo(0, 3);
    expect(centerZ).toBeCloseTo(0, 3);
    // Tall, wide, thin sealed bulkhead matching HUB_DOORS slab (2.00 x 3.20 x 0.20).
    expect(slab.size[1]).toBeGreaterThan(slab.size[0] * 1.4);
    expect(slab.size[0]).toBeGreaterThan(slab.size[2] * 6);

    // Flat back bulkhead plate at +Z spanning the full doorway.
    const backVerts = slab.vertices.filter(([, , z]) => Math.abs(z - slab.max[2]) < 1e-4);
    expect(backVerts.length).toBeGreaterThanOrEqual(4);
    expect(Math.min(...backVerts.map(([x]) => x))).toBeLessThanOrEqual(-0.98);
    expect(Math.max(...backVerts.map(([x]) => x))).toBeGreaterThanOrEqual(0.98);
    expect(Math.min(...backVerts.map(([, y]) => y))).toBeLessThanOrEqual(-1.58);
    expect(Math.max(...backVerts.map(([, y]) => y))).toBeGreaterThanOrEqual(1.58);

    // Protruding front locking wheel/bezel relief faces the player toward -Z.
    const frontVerts = slab.vertices.filter(([, , z]) => Math.abs(z - slab.min[2]) < 1e-3);
    expect(frontVerts.length).toBeGreaterThanOrEqual(4);
    const frontSpanX =
      Math.max(...frontVerts.map(([x]) => x)) - Math.min(...frontVerts.map(([x]) => x));
    expect(frontSpanX).toBeLessThan(slab.size[0] * 0.6);
  });

  it('keeps regulator_column.glb centered with monumental column proportions, flush base/cap, and a front mounting pad for the clue plate', () => {
    const col = readGlbBounds('regulator_column.glb');
    const centerX = (col.min[0] + col.max[0]) / 2;
    const centerY = (col.min[1] + col.max[1]) / 2;
    const centerZ = (col.min[2] + col.max[2]) / 2;
    expect(centerX).toBeCloseTo(0, 3);
    expect(centerY).toBeCloseTo(0, 3);
    expect(centerZ).toBeCloseTo(0, 3);
    // Monumental Great Regulator column matching REGULATOR_BOXES[1] (2.40 x 4.00 x 1.00).
    expect(col.size[1]).toBeGreaterThan(col.size[0] * 1.5);
    expect(col.size[0]).toBeGreaterThan(col.size[2] * 2.1);

    // Flush bottom base (seats on plinth y = 1.0) and top crown (meets cap y = 5.0).
    const bottomVerts = col.vertices.filter(([, y]) => Math.abs(y - col.min[1]) < 1e-4);
    const topVerts = col.vertices.filter(([, y]) => Math.abs(y - col.max[1]) < 1e-4);
    expect(bottomVerts.length).toBeGreaterThanOrEqual(4);
    expect(topVerts.length).toBeGreaterThanOrEqual(4);
    expect(Math.min(...bottomVerts.map(([x]) => x))).toBeLessThanOrEqual(-1.18);
    expect(Math.max(...bottomVerts.map(([x]) => x))).toBeGreaterThanOrEqual(1.18);
    expect(Math.min(...bottomVerts.map(([, , z]) => z))).toBeLessThanOrEqual(-0.48);
    expect(Math.max(...bottomVerts.map(([, , z]) => z))).toBeGreaterThanOrEqual(0.48);
    expect(Math.min(...topVerts.map(([x]) => x))).toBeLessThanOrEqual(-1.18);
    expect(Math.max(...topVerts.map(([x]) => x))).toBeGreaterThanOrEqual(1.18);
    expect(Math.min(...topVerts.map(([, , z]) => z))).toBeLessThanOrEqual(-0.48);
    expect(Math.max(...topVerts.map(([, , z]) => z))).toBeGreaterThanOrEqual(0.48);

    // Player-facing (-Z) mounting pad covers clue/regulator-plate (world x: [-0.6, 0.6], y: [2.0, 2.55] -> local y: [-1.0, -0.45]).
    const platePadVerts = col.vertices.filter(
      ([x, y, z]) =>
        Math.abs(z - col.min[2]) < 1e-4 &&
        Math.abs(x) <= 0.72 &&
        y >= -1.12 &&
        y <= -0.34
    );
    expect(platePadVerts.length).toBeGreaterThanOrEqual(4);
    expect(Math.min(...platePadVerts.map(([x]) => x))).toBeLessThanOrEqual(-0.6);
    expect(Math.max(...platePadVerts.map(([x]) => x))).toBeGreaterThanOrEqual(0.6);
    expect(Math.min(...platePadVerts.map(([, y]) => y))).toBeLessThanOrEqual(-1.0);
    expect(Math.max(...platePadVerts.map(([, y]) => y))).toBeGreaterThanOrEqual(-0.45);
  });

  it('keeps regulator_cap.glb centered with monumental cornice proportions, flush column soffit, and top core pedestal ring', () => {
    const cap = readGlbBounds('regulator_cap.glb');
    const centerX = (cap.min[0] + cap.max[0]) / 2;
    const centerY = (cap.min[1] + cap.max[1]) / 2;
    const centerZ = (cap.min[2] + cap.max[2]) / 2;
    expect(centerX).toBeCloseTo(0, 3);
    expect(centerY).toBeCloseTo(0, 3);
    expect(centerZ).toBeCloseTo(0, 3);
    // Wide entablature crown matching REGULATOR_BOXES[2] (4.00 x 0.60 x 1.80).
    expect(cap.size[0]).toBeGreaterThan(cap.size[2] * 2.1);
    expect(cap.size[2]).toBeGreaterThan(cap.size[1] * 2.8);

    // Flush bottom soffit seats solidly onto the Regulator column crown ([-1.2, 1.2] x [-0.5, 0.5] at min.y).
    const bottomVerts = cap.vertices.filter(([, y]) => Math.abs(y - cap.min[1]) < 1e-4);
    expect(bottomVerts.length).toBeGreaterThanOrEqual(4);
    expect(Math.min(...bottomVerts.map(([x]) => x))).toBeLessThanOrEqual(-1.18);
    expect(Math.max(...bottomVerts.map(([x]) => x))).toBeGreaterThanOrEqual(1.18);
    expect(Math.min(...bottomVerts.map(([, , z]) => z))).toBeLessThanOrEqual(-0.48);
    expect(Math.max(...bottomVerts.map(([, , z]) => z))).toBeGreaterThanOrEqual(0.48);

    // Flush top cornice deck/pedestal ring at max.y frames the spinning core above.
    const topVerts = cap.vertices.filter(([, y]) => Math.abs(y - cap.max[1]) < 1e-4);
    expect(topVerts.length).toBeGreaterThanOrEqual(4);
    expect(Math.min(...topVerts.map(([x]) => x))).toBeLessThanOrEqual(-1.95);
    expect(Math.max(...topVerts.map(([x]) => x))).toBeGreaterThanOrEqual(1.95);
    expect(Math.min(...topVerts.map(([, , z]) => z))).toBeLessThanOrEqual(-0.85);
    expect(Math.max(...topVerts.map(([, , z]) => z))).toBeGreaterThanOrEqual(0.85);
  });

  it('keeps regulator_plinth.glb centered with foundation proportions, flush floor/column decks, and flush front instrument mounting frieze', () => {
    const plinth = readGlbBounds('regulator_plinth.glb');
    const centerX = (plinth.min[0] + plinth.max[0]) / 2;
    const centerY = (plinth.min[1] + plinth.max[1]) / 2;
    const centerZ = (plinth.min[2] + plinth.max[2]) / 2;
    expect(centerX).toBeCloseTo(0, 3);
    expect(centerY).toBeCloseTo(0, 3);
    expect(centerZ).toBeCloseTo(0, 3);
    // Monumental Great Regulator plinth matching REGULATOR_BOXES[0] (6.00 x 1.00 x 3.00).
    expect(plinth.size[0]).toBeGreaterThan(plinth.size[2] * 1.9);
    expect(plinth.size[2]).toBeGreaterThan(plinth.size[1] * 2.8);

    // Flush floor base slab spanning the full 6 x 3 footprint at min.y (world y = 0).
    const bottomVerts = plinth.vertices.filter(([, y]) => Math.abs(y - plinth.min[1]) < 1e-4);
    expect(bottomVerts.length).toBeGreaterThanOrEqual(4);
    expect(Math.min(...bottomVerts.map(([x]) => x))).toBeLessThanOrEqual(-2.95);
    expect(Math.max(...bottomVerts.map(([x]) => x))).toBeGreaterThanOrEqual(2.95);
    expect(Math.min(...bottomVerts.map(([, , z]) => z))).toBeLessThanOrEqual(-1.45);
    expect(Math.max(...bottomVerts.map(([, , z]) => z))).toBeGreaterThanOrEqual(1.45);

    // Flush top deck at max.y (world y = 1.0) covers regulator_column.glb footprint ([-1.2, 1.2] x [-0.5, 0.5]).
    const topVerts = plinth.vertices.filter(([, y]) => Math.abs(y - plinth.max[1]) < 1e-4);
    expect(topVerts.length).toBeGreaterThanOrEqual(4);
    expect(Math.min(...topVerts.map(([x]) => x))).toBeLessThanOrEqual(-1.2);
    expect(Math.max(...topVerts.map(([x]) => x))).toBeGreaterThanOrEqual(1.2);
    expect(Math.min(...topVerts.map(([, , z]) => z))).toBeLessThanOrEqual(-0.5);
    expect(Math.max(...topVerts.map(([, , z]) => z))).toBeGreaterThanOrEqual(0.5);

    // Flush front (-Z) instrument frieze covers thermal plate ([-2.1,-1.1]), forge console ([-0.95,0.95]),
    // and crucible plate ([1.1,2.1]) across world y [0.45, 0.95] -> local y [-0.05, 0.45].
    const frontVerts = plinth.vertices.filter(
      ([x, y, z]) =>
        Math.abs(z - plinth.min[2]) < 1e-4 &&
        Math.abs(x) <= 2.35 &&
        y >= -0.15 &&
        y <= 0.51
    );
    expect(frontVerts.length).toBeGreaterThanOrEqual(4);
    expect(Math.min(...frontVerts.map(([x]) => x))).toBeLessThanOrEqual(-2.1);
    expect(Math.max(...frontVerts.map(([x]) => x))).toBeGreaterThanOrEqual(2.1);
    expect(Math.min(...frontVerts.map(([, y]) => y))).toBeLessThanOrEqual(-0.05);
    expect(Math.max(...frontVerts.map(([, y]) => y))).toBeGreaterThanOrEqual(0.45);
  });

  it('keeps door_post.glb centered, X/Z-symmetric, and flush on floor/lintel for left and right branch doorway jambs', () => {
    const post = readGlbBounds('door_post.glb');
    const centerX = (post.min[0] + post.max[0]) / 2;
    const centerY = (post.min[1] + post.max[1]) / 2;
    const centerZ = (post.min[2] + post.max[2]) / 2;
    expect(centerX).toBeCloseTo(0, 3);
    expect(centerY).toBeCloseTo(0, 3);
    expect(centerZ).toBeCloseTo(0, 3);
    // Tall slender doorway jamb matching doorBoxes() posts (0.20 x 3.20 x 0.50).
    expect(post.size[1]).toBeGreaterThan(post.size[2] * 6);
    expect(post.size[2]).toBeGreaterThan(post.size[0] * 2.2);

    // Flush base plate at min.y (world y = 0) spanning the full 0.20 x 0.50 footprint.
    const bottomVerts = post.vertices.filter(([, y]) => Math.abs(y - post.min[1]) < 1e-4);
    expect(bottomVerts.length).toBeGreaterThanOrEqual(4);
    expect(Math.min(...bottomVerts.map(([x]) => x))).toBeLessThanOrEqual(-0.098);
    expect(Math.max(...bottomVerts.map(([x]) => x))).toBeGreaterThanOrEqual(0.098);
    expect(Math.min(...bottomVerts.map(([, , z]) => z))).toBeLessThanOrEqual(-0.248);
    expect(Math.max(...bottomVerts.map(([, , z]) => z))).toBeGreaterThanOrEqual(0.248);

    // Flush top header cap at max.y (world y = 3.2) spanning the full 0.20 x 0.50 footprint.
    const topVerts = post.vertices.filter(([, y]) => Math.abs(y - post.max[1]) < 1e-4);
    expect(topVerts.length).toBeGreaterThanOrEqual(4);
    expect(Math.min(...topVerts.map(([x]) => x))).toBeLessThanOrEqual(-0.098);
    expect(Math.max(...topVerts.map(([x]) => x))).toBeGreaterThanOrEqual(0.098);
    expect(Math.min(...topVerts.map(([, , z]) => z))).toBeLessThanOrEqual(-0.248);
    expect(Math.max(...topVerts.map(([, , z]) => z))).toBeGreaterThanOrEqual(0.248);
  });

  it('keeps power_trunk.glb centered, Z-elongated, and flush at both end-coupling flanges for seamless tiling', () => {
    const trunk = readGlbBounds('power_trunk.glb');
    const centerX = (trunk.min[0] + trunk.max[0]) / 2;
    const centerY = (trunk.min[1] + trunk.max[1]) / 2;
    const centerZ = (trunk.min[2] + trunk.max[2]) / 2;
    expect(centerX).toBeCloseTo(0, 3);
    expect(centerY).toBeCloseTo(0, 3);
    expect(centerZ).toBeCloseTo(0, 3);
    // Modular overhead conduit segment matching 0.30 x 0.30 x 2.00 proportions along Z.
    expect(trunk.size[2]).toBeGreaterThan(trunk.size[0] * 6);
    expect(trunk.size[0]).toBeCloseTo(trunk.size[1], 3);

    // Flush end-coupling flanges at min.z and max.z spanning full X/Y footprint so tiled runs join cleanly.
    const backVerts = trunk.vertices.filter(([, , z]) => Math.abs(z - trunk.min[2]) < 1e-4);
    expect(backVerts.length).toBeGreaterThanOrEqual(4);
    expect(Math.min(...backVerts.map(([x]) => x))).toBeLessThanOrEqual(-0.148);
    expect(Math.max(...backVerts.map(([x]) => x))).toBeGreaterThanOrEqual(0.148);
    expect(Math.min(...backVerts.map(([, y]) => y))).toBeLessThanOrEqual(-0.148);
    expect(Math.max(...backVerts.map(([, y]) => y))).toBeGreaterThanOrEqual(0.148);

    const frontVerts = trunk.vertices.filter(([, , z]) => Math.abs(z - trunk.max[2]) < 1e-4);
    expect(frontVerts.length).toBeGreaterThanOrEqual(4);
    expect(Math.min(...frontVerts.map(([x]) => x))).toBeLessThanOrEqual(-0.148);
    expect(Math.max(...frontVerts.map(([x]) => x))).toBeGreaterThanOrEqual(0.148);
    expect(Math.min(...frontVerts.map(([, y]) => y))).toBeLessThanOrEqual(-0.148);
    expect(Math.max(...frontVerts.map(([, y]) => y))).toBeGreaterThanOrEqual(0.148);
  });

  it('keeps boiler_vessel.glb centered, upright with exact BOILER_DEF proportions, flush skirt base, and top relief cap', () => {
    const boiler = readGlbBounds('boiler_vessel.glb');
    const centerX = (boiler.min[0] + boiler.max[0]) / 2;
    const centerY = (boiler.min[1] + boiler.max[1]) / 2;
    const centerZ = (boiler.min[2] + boiler.max[2]) / 2;
    expect(centerX).toBeCloseTo(0, 3);
    expect(centerY).toBeCloseTo(0, 3);
    expect(centerZ).toBeCloseTo(0, 3);
    // Upright industrial pressure vessel matching BOILER_DEF.halfExtents (0.90 x 1.20 x 0.90).
    expect(boiler.size[0]).toBeCloseTo(boiler.size[2], 3);
    expect(boiler.size[1]).toBeGreaterThan(boiler.size[0] * 1.25);
    expect(boiler.size[1]).toBeLessThan(boiler.size[0] * 1.45);

    // Flush circular/lugged base skirt at min.y (seats directly on y = 0.5 boiler plinths).
    const bottomVerts = boiler.vertices.filter(([, y]) => Math.abs(y - boiler.min[1]) < 1e-4);
    expect(bottomVerts.length).toBeGreaterThanOrEqual(8);
    expect(Math.min(...bottomVerts.map(([x]) => x))).toBeLessThanOrEqual(-0.44);
    expect(Math.max(...bottomVerts.map(([x]) => x))).toBeGreaterThanOrEqual(0.44);
    expect(Math.min(...bottomVerts.map(([, , z]) => z))).toBeLessThanOrEqual(-0.44);
    expect(Math.max(...bottomVerts.map(([, , z]) => z))).toBeGreaterThanOrEqual(0.44);

    // Top steam relief turret cap reaches max.y cleanly at the center.
    const topVerts = boiler.vertices.filter(([, y]) => Math.abs(y - boiler.max[1]) < 1e-4);
    expect(topVerts.length).toBeGreaterThanOrEqual(4);
    const topXs = topVerts.map(([x]) => x);
    const topZs = topVerts.map(([, , z]) => z);
    expect((Math.min(...topXs) + Math.max(...topXs)) / 2).toBeCloseTo(0, 3);
    expect((Math.min(...topZs) + Math.max(...topZs)) / 2).toBeCloseTo(0, 3);
  });

  it('keeps pressure_outlet.glb centered, upright with exact OUTLET_DEF proportions, flush bolted base, and top bleed cap', () => {
    const outlet = readGlbBounds('pressure_outlet.glb');
    const centerX = (outlet.min[0] + outlet.max[0]) / 2;
    const centerY = (outlet.min[1] + outlet.max[1]) / 2;
    const centerZ = (outlet.min[2] + outlet.max[2]) / 2;
    expect(centerX).toBeCloseTo(0, 3);
    expect(centerY).toBeCloseTo(0, 3);
    expect(centerZ).toBeCloseTo(0, 3);
    // Upright flanged pressure gauge/outlet turret matching OUTLET_DEF.halfExtents (0.56 x 0.60 x 0.56).
    expect(outlet.size[0]).toBeCloseTo(outlet.size[2], 3);
    expect(outlet.size[1]).toBeGreaterThan(outlet.size[0] * 1.02);
    expect(outlet.size[1]).toBeLessThan(outlet.size[0] * 1.15);

    // Flush bolted mounting base flange at min.y (seats directly on y = 0.5 / 0.6 outlet posts).
    const bottomVerts = outlet.vertices.filter(([, y]) => Math.abs(y - outlet.min[1]) < 1e-4);
    expect(bottomVerts.length).toBeGreaterThanOrEqual(8);
    expect(Math.min(...bottomVerts.map(([x]) => x))).toBeLessThanOrEqual(-0.27);
    expect(Math.max(...bottomVerts.map(([x]) => x))).toBeGreaterThanOrEqual(0.27);
    expect(Math.min(...bottomVerts.map(([, , z]) => z))).toBeLessThanOrEqual(-0.27);
    expect(Math.max(...bottomVerts.map(([, , z]) => z))).toBeGreaterThanOrEqual(0.27);

    // Centered top bleed/relief valve cap reaches max.y cleanly.
    const topVerts = outlet.vertices.filter(([, y]) => Math.abs(y - outlet.max[1]) < 1e-4);
    expect(topVerts.length).toBeGreaterThanOrEqual(4);
    const topXs = topVerts.map(([x]) => x);
    const topZs = topVerts.map(([, , z]) => z);
    expect((Math.min(...topXs) + Math.max(...topXs)) / 2).toBeCloseTo(0, 3);
    expect((Math.min(...topZs) + Math.max(...topZs)) / 2).toBeCloseTo(0, 3);
  });

  it('keeps valve_manifold.glb centered with exact MANIFOLD_DEF proportions, flush bolted base feet, and 5 flush top port flanges', () => {
    const manifold = readGlbBounds('valve_manifold.glb');
    const centerX = (manifold.min[0] + manifold.max[0]) / 2;
    const centerY = (manifold.min[1] + manifold.max[1]) / 2;
    const centerZ = (manifold.min[2] + manifold.max[2]) / 2;
    expect(centerX).toBeCloseTo(0, 3);
    expect(centerY).toBeCloseTo(0, 3);
    expect(centerZ).toBeCloseTo(0, 3);
    // Horizontal industrial manifold header matching MANIFOLD_DEF.halfExtents (3.20 x 0.60 x 0.80).
    expect(manifold.size[0]).toBeCloseTo(3.2, 2);
    expect(manifold.size[1]).toBeCloseTo(0.6, 2);
    expect(manifold.size[2]).toBeCloseTo(0.8, 2);

    // Flush bolted mounting feet reach exact min.y and full front/rear depth (+-0.40).
    const bottomVerts = manifold.vertices.filter(([, y]) => Math.abs(y - manifold.min[1]) < 1e-4);
    expect(bottomVerts.length).toBeGreaterThanOrEqual(16);
    expect(Math.min(...bottomVerts.map(([x]) => x))).toBeLessThanOrEqual(-1.48);
    expect(Math.max(...bottomVerts.map(([x]) => x))).toBeGreaterThanOrEqual(1.48);
    expect(Math.min(...bottomVerts.map(([, , z]) => z))).toBeLessThanOrEqual(-0.39);
    expect(Math.max(...bottomVerts.map(([, , z]) => z))).toBeGreaterThanOrEqual(0.39);

    // Top valve-port mounting flanges reach max.y cleanly at all 5 socket stations (-1.2, -0.6, 0, 0.6, 1.2).
    const topVerts = manifold.vertices.filter(([, y]) => Math.abs(y - manifold.max[1]) < 1e-4);
    expect(topVerts.length).toBeGreaterThanOrEqual(20);
    for (const stationX of [-1.2, -0.6, 0, 0.6, 1.2]) {
      const stationTop = topVerts.filter(([x]) => Math.abs(x - stationX) <= 0.14);
      expect(stationTop.length).toBeGreaterThanOrEqual(4);
    }
  });

  it('keeps drive_shaft.glb centered, Z-elongated with exact SHAFT_DEF proportions, radial flanges at +-0.16, and flush end bosses at +-0.50', () => {
    const shaft = readGlbBounds('drive_shaft.glb');
    const centerX = (shaft.min[0] + shaft.max[0]) / 2;
    const centerY = (shaft.min[1] + shaft.max[1]) / 2;
    const centerZ = (shaft.min[2] + shaft.max[2]) / 2;
    expect(centerX).toBeCloseTo(0, 3);
    expect(centerY).toBeCloseTo(0, 3);
    expect(centerZ).toBeCloseTo(0, 3);
    // Horizontal machined drive/driven shaft matching SHAFT_DEF/DRIVEN_SHAFT_DEF halfExtents (0.32 x 0.32 x 1.00 along Z).
    expect(shaft.size[0]).toBeCloseTo(0.32, 2);
    expect(shaft.size[1]).toBeCloseTo(0.32, 2);
    expect(shaft.size[2]).toBeCloseTo(1.0, 2);

    // End bosses sit flush at min.z and max.z (-0.50 / +0.50) centered on the shaft axis.
    const backVerts = shaft.vertices.filter(([, , z]) => Math.abs(z - shaft.min[2]) < 1e-4);
    const frontVerts = shaft.vertices.filter(([, , z]) => Math.abs(z - shaft.max[2]) < 1e-4);
    expect(backVerts.length).toBeGreaterThanOrEqual(8);
    expect(frontVerts.length).toBeGreaterThanOrEqual(8);
    expect((Math.min(...backVerts.map(([x]) => x)) + Math.max(...backVerts.map(([x]) => x))) / 2).toBeCloseTo(0, 3);
    expect((Math.min(...backVerts.map(([, y]) => y)) + Math.max(...backVerts.map(([, y]) => y))) / 2).toBeCloseTo(0, 3);
    expect((Math.min(...frontVerts.map(([x]) => x)) + Math.max(...frontVerts.map(([x]) => x))) / 2).toBeCloseTo(0, 3);
    expect((Math.min(...frontVerts.map(([, y]) => y)) + Math.max(...frontVerts.map(([, y]) => y))) / 2).toBeCloseTo(0, 3);

    // Outer coupling flanges reach exact +-0.16 in both X and Y so shafts seat flush on y = 0.84 pedestals.
    const bottomVerts = shaft.vertices.filter(([, y]) => Math.abs(y - shaft.min[1]) < 1e-4);
    expect(bottomVerts.length).toBeGreaterThanOrEqual(4);
    expect(Math.min(...bottomVerts.map(([, , z]) => z))).toBeLessThanOrEqual(-0.42);
    expect(Math.max(...bottomVerts.map(([, , z]) => z))).toBeGreaterThanOrEqual(0.42);
  });

  it('keeps crucible_vessel.glb centered, upright with exact CRUCIBLE_VESSEL_DEF proportions, flush bolted base, trunnions at +-0.55, and centered top cap', () => {
    const vessel = readGlbBounds('crucible_vessel.glb');
    const centerX = (vessel.min[0] + vessel.max[0]) / 2;
    const centerY = (vessel.min[1] + vessel.max[1]) / 2;
    const centerZ = (vessel.min[2] + vessel.max[2]) / 2;
    expect(centerX).toBeCloseTo(0, 3);
    expect(centerY).toBeCloseTo(0, 3);
    expect(centerZ).toBeCloseTo(0, 3);
    // Upright smelting crucible vessel matching CRUCIBLE_VESSEL_DEF.halfExtents (1.10 x 1.40 x 1.10).
    expect(vessel.size[0]).toBeCloseTo(1.1, 2);
    expect(vessel.size[1]).toBeCloseTo(1.4, 2);
    expect(vessel.size[2]).toBeCloseTo(1.1, 2);

    // Flush bolted anchor base sits at min.y and spans exact +-0.55 on X and Z.
    const bottomVerts = vessel.vertices.filter(([, y]) => Math.abs(y - vessel.min[1]) < 1e-4);
    expect(bottomVerts.length).toBeGreaterThanOrEqual(12);
    expect(Math.min(...bottomVerts.map(([x]) => x))).toBeLessThanOrEqual(-0.54);
    expect(Math.max(...bottomVerts.map(([x]) => x))).toBeGreaterThanOrEqual(0.54);
    expect(Math.min(...bottomVerts.map(([, , z]) => z))).toBeLessThanOrEqual(-0.54);
    expect(Math.max(...bottomVerts.map(([, , z]) => z))).toBeGreaterThanOrEqual(0.54);

    // Twin horizontal trunnion axle bosses reach exact +-0.55 on X.
    const negXVerts = vessel.vertices.filter(([x, y]) => Math.abs(x - vessel.min[0]) < 1e-4 && y > -0.3 && y < 0.35);
    const posXVerts = vessel.vertices.filter(([x, y]) => Math.abs(x - vessel.max[0]) < 1e-4 && y > -0.3 && y < 0.35);
    expect(negXVerts.length).toBeGreaterThanOrEqual(8);
    expect(posXVerts.length).toBeGreaterThanOrEqual(8);

    // Centered top charging cap/rim reaches exact max.y.
    const topVerts = vessel.vertices.filter(([, y]) => Math.abs(y - vessel.max[1]) < 1e-4);
    expect(topVerts.length).toBeGreaterThanOrEqual(8);
    const topXs = topVerts.map(([x]) => x);
    const topZs = topVerts.map(([, , z]) => z);
    expect((Math.min(...topXs) + Math.max(...topXs)) / 2).toBeCloseTo(0, 3);
    expect((Math.min(...topZs) + Math.max(...topZs)) / 2).toBeCloseTo(0, 3);
  });

  it('keeps bm1_dynamo.glb centered with exact BM1_DYNAMO_DEF proportions, flush base feet, dual X ports at +-0.70, and centered top turret', () => {
    const dynamo = readGlbBounds('bm1_dynamo.glb');
    const centerX = (dynamo.min[0] + dynamo.max[0]) / 2;
    const centerY = (dynamo.min[1] + dynamo.max[1]) / 2;
    const centerZ = (dynamo.min[2] + dynamo.max[2]) / 2;
    expect(centerX).toBeCloseTo(0, 3);
    expect(centerY).toBeCloseTo(0, 3);
    expect(centerZ).toBeCloseTo(0, 3);
    // Horizontal industrial steam-driven dynamo matching BM1_DYNAMO_DEF.halfExtents (1.40 x 1.30 x 1.00).
    expect(dynamo.size[0]).toBeCloseTo(1.4, 2);
    expect(dynamo.size[1]).toBeCloseTo(1.3, 2);
    expect(dynamo.size[2]).toBeCloseTo(1.0, 2);

    // Flush bolted mounting rails/feet sit at min.y and span broadly across X and Z (anchored inside the y = 0..0.5 plinth).
    const bottomVerts = dynamo.vertices.filter(([, y]) => Math.abs(y - dynamo.min[1]) < 1e-4);
    expect(bottomVerts.length).toBeGreaterThanOrEqual(16);
    expect(Math.min(...bottomVerts.map(([x]) => x))).toBeLessThanOrEqual(-0.62);
    expect(Math.max(...bottomVerts.map(([x]) => x))).toBeGreaterThanOrEqual(0.62);
    expect(Math.min(...bottomVerts.map(([, , z]) => z))).toBeLessThanOrEqual(-0.46);
    expect(Math.max(...bottomVerts.map(([, , z]) => z))).toBeGreaterThanOrEqual(0.46);

    // West drive-in bearing flange (-X) and east feed-in steam flange (+X) reach exact +-0.70.
    const negXVerts = dynamo.vertices.filter(([x, y]) => Math.abs(x - dynamo.min[0]) < 1e-4 && y > -0.35 && y < 0.35);
    const posXVerts = dynamo.vertices.filter(([x, y]) => Math.abs(x - dynamo.max[0]) < 1e-4 && y > -0.35 && y < 0.35);
    expect(negXVerts.length).toBeGreaterThanOrEqual(8);
    expect(posXVerts.length).toBeGreaterThanOrEqual(8);

    // Top terminal/governor housing reaches exact max.y cleanly at the center.
    const topVerts = dynamo.vertices.filter(([, y]) => Math.abs(y - dynamo.max[1]) < 1e-4);
    expect(topVerts.length).toBeGreaterThanOrEqual(8);
    const topXs = topVerts.map(([x]) => x);
    const topZs = topVerts.map(([, , z]) => z);
    expect((Math.min(...topXs) + Math.max(...topXs)) / 2).toBeCloseTo(0, 3);
    expect((Math.min(...topZs) + Math.max(...topZs)) / 2).toBeCloseTo(0, 3);
  });

  it('keeps governor.glb centered with exact GOVERNOR_DEF proportions, flush bolted base, dual X flanges at +-0.50, and centered top finial', () => {
    const governor = readGlbBounds('governor.glb');
    const centerX = (governor.min[0] + governor.max[0]) / 2;
    const centerY = (governor.min[1] + governor.max[1]) / 2;
    const centerZ = (governor.min[2] + governor.max[2]) / 2;
    expect(centerX).toBeCloseTo(0, 3);
    expect(centerY).toBeCloseTo(0, 3);
    expect(centerZ).toBeCloseTo(0, 3);
    // Vertical centrifugal steam governor matching GOVERNOR_DEF.halfExtents (1.00 x 1.20 x 1.00).
    expect(governor.size[0]).toBeCloseTo(1.0, 2);
    expect(governor.size[1]).toBeCloseTo(1.2, 2);
    expect(governor.size[2]).toBeCloseTo(1.0, 2);

    // Flush bolted octagonal base & anchor lugs sit at min.y spanning exact +-0.50 in X and Z.
    const bottomVerts = governor.vertices.filter(([, y]) => Math.abs(y - governor.min[1]) < 1e-4);
    expect(bottomVerts.length).toBeGreaterThanOrEqual(16);
    expect(Math.min(...bottomVerts.map(([x]) => x))).toBeLessThanOrEqual(-0.48);
    expect(Math.max(...bottomVerts.map(([x]) => x))).toBeGreaterThanOrEqual(0.48);
    expect(Math.min(...bottomVerts.map(([, , z]) => z))).toBeLessThanOrEqual(-0.48);
    expect(Math.max(...bottomVerts.map(([, , z]) => z))).toBeGreaterThanOrEqual(0.48);

    // West drive-in flange (-X) and east linkage flange (+X) reach exact +-0.50 at mid-height.
    const negXVerts = governor.vertices.filter(([x, y]) => Math.abs(x - governor.min[0]) < 1e-4 && y > -0.35 && y < 0.25);
    const posXVerts = governor.vertices.filter(([x, y]) => Math.abs(x - governor.max[0]) < 1e-4 && y > -0.35 && y < 0.25);
    expect(negXVerts.length).toBeGreaterThanOrEqual(8);
    expect(posXVerts.length).toBeGreaterThanOrEqual(8);

    // Centered top governor adjustment cap/finial sits flush at max.y.
    const topVerts = governor.vertices.filter(([, y]) => Math.abs(y - governor.max[1]) < 1e-4);
    expect(topVerts.length).toBeGreaterThanOrEqual(8);
    const topXs = topVerts.map(([x]) => x);
    const topZs = topVerts.map(([, , z]) => z);
    expect((Math.min(...topXs) + Math.max(...topXs)) / 2).toBeCloseTo(0, 3);
    expect((Math.min(...topZs) + Math.max(...topZs)) / 2).toBeCloseTo(0, 3);
  });

  it('keeps machine_plinth.glb centered, X/Z-symmetric, and flush on floor and top coping deck', () => {
    const plinth = readGlbBounds('machine_plinth.glb');
    const centerX = (plinth.min[0] + plinth.max[0]) / 2;
    const centerY = (plinth.min[1] + plinth.max[1]) / 2;
    const centerZ = (plinth.min[2] + plinth.max[2]) / 2;
    expect(centerX).toBeCloseTo(0, 3);
    expect(centerY).toBeCloseTo(0, 3);
    expect(centerZ).toBeCloseTo(0, 3);
    // Reusable compact pedestal proportions: 1.00 x 0.50 x 1.00.
    expect(plinth.size[0]).toBeCloseTo(1.0, 2);
    expect(plinth.size[1]).toBeCloseTo(0.5, 2);
    expect(plinth.size[2]).toBeCloseTo(1.0, 2);

    // Flush full-footprint base slab at min.y (world y = 0.00).
    const bottomVerts = plinth.vertices.filter(([, y]) => Math.abs(y - plinth.min[1]) < 1e-4);
    expect(bottomVerts.length).toBeGreaterThanOrEqual(4);
    expect(Math.min(...bottomVerts.map(([x]) => x))).toBeLessThanOrEqual(-0.498);
    expect(Math.max(...bottomVerts.map(([x]) => x))).toBeGreaterThanOrEqual(0.498);
    expect(Math.min(...bottomVerts.map(([, , z]) => z))).toBeLessThanOrEqual(-0.498);
    expect(Math.max(...bottomVerts.map(([, , z]) => z))).toBeGreaterThanOrEqual(0.498);

    // Flush top coping deck at max.y covering every mounted machine base without protrusions.
    const topVerts = plinth.vertices.filter(([, y]) => Math.abs(y - plinth.max[1]) < 1e-4);
    expect(topVerts.length).toBeGreaterThanOrEqual(8);
    expect(Math.min(...topVerts.map(([x]) => x))).toBeLessThanOrEqual(-0.485);
    expect(Math.max(...topVerts.map(([x]) => x))).toBeGreaterThanOrEqual(0.485);
    expect(Math.min(...topVerts.map(([, , z]) => z))).toBeLessThanOrEqual(-0.485);
    expect(Math.max(...topVerts.map(([, , z]) => z))).toBeGreaterThanOrEqual(0.485);
  });

  it('keeps control_panel.glb centered, X/Z-symmetric, and flush on floor, top deck, and end-coupling seams', () => {
    const panel = readGlbBounds('control_panel.glb');
    const centerX = (panel.min[0] + panel.max[0]) / 2;
    const centerY = (panel.min[1] + panel.max[1]) / 2;
    const centerZ = (panel.min[2] + panel.max[2]) / 2;
    expect(centerX).toBeCloseTo(0, 3);
    expect(centerY).toBeCloseTo(0, 3);
    expect(centerZ).toBeCloseTo(0, 3);
    // Modular console bay proportions: 1.70 (width) x 0.95 (height) x 0.40 (depth).
    expect(panel.size[0]).toBeCloseTo(1.7, 2);
    expect(panel.size[1]).toBeCloseTo(0.95, 2);
    expect(panel.size[2]).toBeCloseTo(0.4, 2);

    // Flush full-footprint kick-plinth at min.y (world y = 0.00).
    const bottomVerts = panel.vertices.filter(([, y]) => Math.abs(y - panel.min[1]) < 1e-4);
    expect(bottomVerts.length).toBeGreaterThanOrEqual(4);
    expect(Math.min(...bottomVerts.map(([x]) => x))).toBeLessThanOrEqual(-0.848);
    expect(Math.max(...bottomVerts.map(([x]) => x))).toBeGreaterThanOrEqual(0.848);
    expect(Math.min(...bottomVerts.map(([, , z]) => z))).toBeLessThanOrEqual(-0.198);
    expect(Math.max(...bottomVerts.map(([, , z]) => z))).toBeGreaterThanOrEqual(0.198);

    // Flush top workbench deck at max.y (world y = 0.95) with zero protrusions clipping staged props at y = 1.05.
    const topVerts = panel.vertices.filter(([, y]) => Math.abs(y - panel.max[1]) < 1e-4);
    expect(topVerts.length).toBeGreaterThanOrEqual(4);
    expect(Math.min(...topVerts.map(([x]) => x))).toBeLessThanOrEqual(-0.848);
    expect(Math.max(...topVerts.map(([x]) => x))).toBeGreaterThanOrEqual(0.848);
    expect(Math.min(...topVerts.map(([, , z]) => z))).toBeLessThanOrEqual(-0.198);
    expect(Math.max(...topVerts.map(([, , z]) => z))).toBeGreaterThanOrEqual(0.198);

    // Flush X end-coupling flanges at +-0.85 so tiled bays join seamlessly across BM-1/BM-2 (3 bays) and CM-3 (4 bays).
    const leftVerts = panel.vertices.filter(([x]) => Math.abs(x - panel.min[0]) < 1e-4);
    const rightVerts = panel.vertices.filter(([x]) => Math.abs(x - panel.max[0]) < 1e-4);
    expect(leftVerts.length).toBeGreaterThanOrEqual(8);
    expect(rightVerts.length).toBeGreaterThanOrEqual(8);
    expect(Math.min(...leftVerts.map(([, y]) => y))).toBeLessThanOrEqual(-0.473);
    expect(Math.max(...leftVerts.map(([, y]) => y))).toBeGreaterThanOrEqual(0.473);
    expect(Math.min(...rightVerts.map(([, y]) => y))).toBeLessThanOrEqual(-0.473);
    expect(Math.max(...rightVerts.map(([, y]) => y))).toBeGreaterThanOrEqual(0.473);
  });

  it('keeps bearing_block.glb centered, X/Z-symmetric, flush on foot/crown, and hollow along the shaft bore', () => {
    const block = readGlbBounds('bearing_block.glb');
    const centerX = (block.min[0] + block.max[0]) / 2;
    const centerY = (block.min[1] + block.max[1]) / 2;
    const centerZ = (block.min[2] + block.max[2]) / 2;
    expect(centerX).toBeCloseTo(0, 3);
    expect(centerY).toBeCloseTo(0, 3);
    expect(centerZ).toBeCloseTo(0, 3);
    // Exact P1/P2 bearing-block proportions: 0.60 (X width) x 0.36 (Y height) x 0.30 (Z depth along shaft).
    expect(block.size[0]).toBeCloseTo(0.6, 2);
    expect(block.size[1]).toBeCloseTo(0.36, 2);
    expect(block.size[2]).toBeCloseTo(0.3, 2);

    // Flush base foot flange at min.y spanning +-0.30 in X and +-0.15 in Z.
    const bottomVerts = block.vertices.filter(([, y]) => Math.abs(y - block.min[1]) < 1e-4);
    expect(bottomVerts.length).toBeGreaterThanOrEqual(4);
    expect(Math.min(...bottomVerts.map(([x]) => x))).toBeLessThanOrEqual(-0.298);
    expect(Math.max(...bottomVerts.map(([x]) => x))).toBeGreaterThanOrEqual(0.298);
    expect(Math.min(...bottomVerts.map(([, , z]) => z))).toBeLessThanOrEqual(-0.148);
    expect(Math.max(...bottomVerts.map(([, , z]) => z))).toBeGreaterThanOrEqual(0.148);

    // Flush top crown cap at max.y.
    const topVerts = block.vertices.filter(([, y]) => Math.abs(y - block.max[1]) < 1e-4);
    expect(topVerts.length).toBeGreaterThanOrEqual(4);

    // Genuine hollow shaft through-bore along Z clearing drive_shaft.glb outer coupling flanges (r = 0.160).
    const minRadialInXy = Math.min(...block.vertices.map(([x, y]) => Math.hypot(x, y)));
    expect(minRadialInXy).toBeGreaterThanOrEqual(0.161);
  });

  it('keeps staged_prop.glb centered, X/Z-symmetric, flush on its bolted base, spanning +-0.25 X trunnions, and topped by a centered lever grip at max.y', () => {
    const prop = readGlbBounds('staged_prop.glb');
    const centerX = (prop.min[0] + prop.max[0]) / 2;
    const centerY = (prop.min[1] + prop.max[1]) / 2;
    const centerZ = (prop.min[2] + prop.max[2]) / 2;
    expect(centerX).toBeCloseTo(0, 3);
    expect(centerY).toBeCloseTo(0, 3);
    expect(centerZ).toBeCloseTo(0, 3);
    // Exact BM-1 / BM-2 / CM-3 staged-prop bounds: 0.50 (X) x 0.40 (Y height) x 0.40 (Z depth).
    expect(prop.size[0]).toBeCloseTo(0.5, 2);
    expect(prop.size[1]).toBeCloseTo(0.4, 2);
    expect(prop.size[2]).toBeCloseTo(0.4, 2);

    // Flush bolted mounting base plate at min.y spanning +-0.25 in X and +-0.20 in Z.
    const bottomVerts = prop.vertices.filter(([, y]) => Math.abs(y - prop.min[1]) < 1e-4);
    expect(bottomVerts.length).toBeGreaterThanOrEqual(4);
    expect(Math.min(...bottomVerts.map(([x]) => x))).toBeLessThanOrEqual(-0.248);
    expect(Math.max(...bottomVerts.map(([x]) => x))).toBeGreaterThanOrEqual(0.248);
    expect(Math.min(...bottomVerts.map(([, , z]) => z))).toBeLessThanOrEqual(-0.198);
    expect(Math.max(...bottomVerts.map(([, , z]) => z))).toBeGreaterThanOrEqual(0.198);

    // Side pivot trunnion caps reach +-0.25 in X near mid-height.
    const negXVerts = prop.vertices.filter(([x, y]) => Math.abs(x - prop.min[0]) < 1e-4 && y > -0.1 && y < 0.12);
    const posXVerts = prop.vertices.filter(([x, y]) => Math.abs(x - prop.max[0]) < 1e-4 && y > -0.1 && y < 0.12);
    expect(negXVerts.length).toBeGreaterThanOrEqual(6);
    expect(posXVerts.length).toBeGreaterThanOrEqual(6);

    // Centered top T-bar throw-lever handle reaches exact max.y.
    const topVerts = prop.vertices.filter(([, y]) => Math.abs(y - prop.max[1]) < 1e-4);
    expect(topVerts.length).toBeGreaterThanOrEqual(4);
    const topXs = topVerts.map(([x]) => x);
    const topZs = topVerts.map(([, , z]) => z);
    expect((Math.min(...topXs) + Math.max(...topXs)) / 2).toBeCloseTo(0, 3);
    expect((Math.min(...topZs) + Math.max(...topZs)) / 2).toBeCloseTo(0, 3);
  });

  it('keeps machine_frame_rail.glb centered, X/Z-symmetric, flush on its bolted base slab, with flush end-coupling bulkheads and top way deck', () => {
    const rail = readGlbBounds('machine_frame_rail.glb');
    const centerX = (rail.min[0] + rail.max[0]) / 2;
    const centerY = (rail.min[1] + rail.max[1]) / 2;
    const centerZ = (rail.min[2] + rail.max[2]) / 2;
    expect(centerX).toBeCloseTo(0, 3);
    expect(centerY).toBeCloseTo(0, 3);
    expect(centerZ).toBeCloseTo(0, 3);
    // Modular bay proportions: 1.00 (X bay length) x 0.70 (Y height) x 1.20 (Z cross-width).
    expect(rail.size[0]).toBeCloseTo(1.0, 2);
    expect(rail.size[1]).toBeCloseTo(0.7, 2);
    expect(rail.size[2]).toBeCloseTo(1.2, 2);

    // Flush bolted floor flange slab at min.y spanning +-0.50 in X and +-0.60 in Z.
    const bottomVerts = rail.vertices.filter(([, y]) => Math.abs(y - rail.min[1]) < 1e-4);
    expect(bottomVerts.length).toBeGreaterThanOrEqual(4);
    expect(Math.min(...bottomVerts.map(([x]) => x))).toBeLessThanOrEqual(-0.498);
    expect(Math.max(...bottomVerts.map(([x]) => x))).toBeGreaterThanOrEqual(0.498);
    expect(Math.min(...bottomVerts.map(([, , z]) => z))).toBeLessThanOrEqual(-0.598);
    expect(Math.max(...bottomVerts.map(([, , z]) => z))).toBeGreaterThanOrEqual(0.598);

    // Flush machined top way deck at max.y spanning full +-0.50 in X and +-0.60 in Z.
    const topVerts = rail.vertices.filter(([, y]) => Math.abs(y - rail.max[1]) < 1e-4);
    expect(topVerts.length).toBeGreaterThanOrEqual(8);
    expect(Math.min(...topVerts.map(([x]) => x))).toBeLessThanOrEqual(-0.498);
    expect(Math.max(...topVerts.map(([x]) => x))).toBeGreaterThanOrEqual(0.498);
    expect(Math.min(...topVerts.map(([, , z]) => z))).toBeLessThanOrEqual(-0.598);
    expect(Math.max(...topVerts.map(([, , z]) => z))).toBeGreaterThanOrEqual(0.598);

    // Flush end-coupling seam bulkheads at X = +-0.50 for seamless multi-bay tiling.
    const negXVerts = rail.vertices.filter(([x]) => Math.abs(x - rail.min[0]) < 1e-4);
    const posXVerts = rail.vertices.filter(([x]) => Math.abs(x - rail.max[0]) < 1e-4);
    expect(negXVerts.length).toBeGreaterThanOrEqual(8);
    expect(posXVerts.length).toBeGreaterThanOrEqual(8);
  });

  it('keeps frame_back_plate.glb centered, X/Z-symmetric, flush on bottom/top flanges and end-coupling stiles for seamless bay tiling', () => {
    const plate = readGlbBounds('frame_back_plate.glb');
    const centerX = (plate.min[0] + plate.max[0]) / 2;
    const centerY = (plate.min[1] + plate.max[1]) / 2;
    const centerZ = (plate.min[2] + plate.max[2]) / 2;
    expect(centerX).toBeCloseTo(0, 3);
    expect(centerY).toBeCloseTo(0, 3);
    expect(centerZ).toBeCloseTo(0, 3);
    // Modular bay proportions: 1.00 (X bay length) x 1.00 (Y height) x 0.10 (Z thickness).
    expect(plate.size[0]).toBeCloseTo(1.0, 2);
    expect(plate.size[1]).toBeCloseTo(1.0, 2);
    expect(plate.size[2]).toBeCloseTo(0.1, 2);

    // Flush bottom mounting flange at min.y spanning +-0.50 in X and +-0.05 in Z.
    const bottomVerts = plate.vertices.filter(([, y]) => Math.abs(y - plate.min[1]) < 1e-4);
    expect(bottomVerts.length).toBeGreaterThanOrEqual(4);
    expect(Math.min(...bottomVerts.map(([x]) => x))).toBeLessThanOrEqual(-0.498);
    expect(Math.max(...bottomVerts.map(([x]) => x))).toBeGreaterThanOrEqual(0.498);
    expect(Math.min(...bottomVerts.map(([, , z]) => z))).toBeLessThanOrEqual(-0.049);
    expect(Math.max(...bottomVerts.map(([, , z]) => z))).toBeGreaterThanOrEqual(0.049);

    // Flush top coping header at max.y spanning +-0.50 in X and +-0.05 in Z.
    const topVerts = plate.vertices.filter(([, y]) => Math.abs(y - plate.max[1]) < 1e-4);
    expect(topVerts.length).toBeGreaterThanOrEqual(4);
    expect(Math.min(...topVerts.map(([x]) => x))).toBeLessThanOrEqual(-0.498);
    expect(Math.max(...topVerts.map(([x]) => x))).toBeGreaterThanOrEqual(0.498);
    expect(Math.min(...topVerts.map(([, , z]) => z))).toBeLessThanOrEqual(-0.049);
    expect(Math.max(...topVerts.map(([, , z]) => z))).toBeGreaterThanOrEqual(0.049);

    // Flush end-coupling stiles at X = +-0.50 for seamless multi-bay tiling.
    const negXVerts = plate.vertices.filter(([x]) => Math.abs(x - plate.min[0]) < 1e-4);
    const posXVerts = plate.vertices.filter(([x]) => Math.abs(x - plate.max[0]) < 1e-4);
    expect(negXVerts.length).toBeGreaterThanOrEqual(8);
    expect(posXVerts.length).toBeGreaterThanOrEqual(8);
  });

  it('keeps frame_top_cap.glb centered, X/Z-symmetric, flush on cornice/base rims and end-coupling bulkheads for seamless bay tiling', () => {
    const cap = readGlbBounds('frame_top_cap.glb');
    const centerX = (cap.min[0] + cap.max[0]) / 2;
    const centerY = (cap.min[1] + cap.max[1]) / 2;
    const centerZ = (cap.min[2] + cap.max[2]) / 2;
    expect(centerX).toBeCloseTo(0, 3);
    expect(centerY).toBeCloseTo(0, 3);
    expect(centerZ).toBeCloseTo(0, 3);
    // Modular bay proportions: 1.00 (X bay length) x 0.10 (Y height) x 1.10 (Z depth).
    expect(cap.size[0]).toBeCloseTo(1.0, 2);
    expect(cap.size[1]).toBeCloseTo(0.1, 2);
    expect(cap.size[2]).toBeCloseTo(1.1, 2);

    // Flush bottom mounting flange at min.y spanning +-0.50 in X and +-0.55 in Z.
    const bottomVerts = cap.vertices.filter(([, y]) => Math.abs(y - cap.min[1]) < 1e-4);
    expect(bottomVerts.length).toBeGreaterThanOrEqual(4);
    expect(Math.min(...bottomVerts.map(([x]) => x))).toBeLessThanOrEqual(-0.498);
    expect(Math.max(...bottomVerts.map(([x]) => x))).toBeGreaterThanOrEqual(0.498);
    expect(Math.min(...bottomVerts.map(([, , z]) => z))).toBeLessThanOrEqual(-0.548);
    expect(Math.max(...bottomVerts.map(([, , z]) => z))).toBeGreaterThanOrEqual(0.548);

    // Flush top canopy roof deck at max.y spanning +-0.50 in X and +-0.55 in Z.
    const topVerts = cap.vertices.filter(([, y]) => Math.abs(y - cap.max[1]) < 1e-4);
    expect(topVerts.length).toBeGreaterThanOrEqual(4);
    expect(Math.min(...topVerts.map(([x]) => x))).toBeLessThanOrEqual(-0.498);
    expect(Math.max(...topVerts.map(([x]) => x))).toBeGreaterThanOrEqual(0.498);
    expect(Math.min(...topVerts.map(([, , z]) => z))).toBeLessThanOrEqual(-0.548);
    expect(Math.max(...topVerts.map(([, , z]) => z))).toBeGreaterThanOrEqual(0.548);

    // Flush end-coupling bulkheads at X = +-0.50 for seamless multi-bay tiling.
    const negXVerts = cap.vertices.filter(([x]) => Math.abs(x - cap.min[0]) < 1e-4);
    const posXVerts = cap.vertices.filter(([x]) => Math.abs(x - cap.max[0]) < 1e-4);
    expect(negXVerts.length).toBeGreaterThanOrEqual(8);
    expect(posXVerts.length).toBeGreaterThanOrEqual(8);
  });

  it('keeps pendant_lamp.glb centered in XZ, seated at min.y = 0, flared wider at the shade rim than top canopy, and hollow inside the bulb cavity', () => {
    const lamp = readGlbBounds('pendant_lamp.glb');
    const centerX = (lamp.min[0] + lamp.max[0]) / 2;
    const centerZ = (lamp.min[2] + lamp.max[2]) / 2;
    expect(centerX).toBeCloseTo(0, 3);
    expect(centerZ).toBeCloseTo(0, 3);
    expect(lamp.min[1]).toBeCloseTo(0, 3);
    // Proportions: ~0.60 m wide circular shade x ~0.46 m tall housing.
    expect(lamp.size[0]).toBeCloseTo(lamp.size[2], 2);
    expect(lamp.size[0]).toBeGreaterThan(0.5);
    expect(lamp.size[1]).toBeGreaterThan(0.38);
    expect(lamp.size[1]).toBeLessThan(0.56);

    // Lower flared reflector rim is much wider than the top conduit canopy.
    const rimVerts = lamp.vertices.filter(([, y]) => y >= lamp.min[1] && y <= lamp.min[1] + 0.08);
    const topVerts = lamp.vertices.filter(([, y]) => y >= lamp.max[1] - 0.05);
    const rimRadius = Math.max(...rimVerts.map(([x, , z]) => Math.hypot(x, z)));
    const topRadius = Math.max(...topVerts.map(([x, , z]) => Math.hypot(x, z)));
    expect(rimRadius).toBeGreaterThan(topRadius * 2);

    // Hollow underside cavity near the shade mouth clears the glowing bulb core (r = 0.095).
    const innerMouthVerts = lamp.vertices.filter(
      ([x, y, z]) => y <= lamp.min[1] + 0.09 && Math.hypot(x, z) < 0.12
    );
    expect(innerMouthVerts).toHaveLength(0);
  });

  it('keeps wall_gauge_cluster.glb centered, proportioned 0.78x0.62x0.19, flat-backed at min.z, and detailed with recessed dials/handwheel on +Z', () => {
    const cluster = readGlbBounds('wall_gauge_cluster.glb');
    expect((cluster.min[0] + cluster.max[0]) / 2).toBeCloseTo(0, 3);
    expect((cluster.min[1] + cluster.max[1]) / 2).toBeCloseTo(0, 3);
    expect((cluster.min[2] + cluster.max[2]) / 2).toBeCloseTo(0, 3);
    expect(cluster.size[0]).toBeCloseTo(0.78, 2);
    expect(cluster.size[1]).toBeCloseTo(0.62, 2);
    expect(cluster.size[2]).toBeCloseTo(0.19, 2);

    // Flat rectangular backplate spans full width & height at min.z with far fewer vertices than
    // the detailed front half (dials, screws, needles, manifold, handwheel).
    const backVerts = cluster.vertices.filter(([, , z]) => z <= cluster.min[2] + 0.01);
    const frontVerts = cluster.vertices.filter(([, , z]) => z > 0);
    expect(backVerts.length).toBeGreaterThanOrEqual(4);
    expect(Math.min(...backVerts.map(([x]) => x))).toBeLessThanOrEqual(-0.388);
    expect(Math.max(...backVerts.map(([x]) => x))).toBeGreaterThanOrEqual(0.388);
    expect(Math.min(...backVerts.map(([, y]) => y))).toBeLessThanOrEqual(-0.308);
    expect(Math.max(...backVerts.map(([, y]) => y))).toBeGreaterThanOrEqual(0.308);
    expect(frontVerts.length).toBeGreaterThan(backVerts.length * 4);
  });

  it('keeps wall_valve_station.glb centered, proportioned 0.52x0.88x0.24, flat-backed at min.z, and detailed with standpipe/valve/handwheel on +Z', () => {
    const station = readGlbBounds('wall_valve_station.glb');
    expect((station.min[0] + station.max[0]) / 2).toBeCloseTo(0, 3);
    expect((station.min[1] + station.max[1]) / 2).toBeCloseTo(0, 3);
    expect((station.min[2] + station.max[2]) / 2).toBeCloseTo(0, 3);
    expect(station.size[0]).toBeCloseTo(0.52, 2);
    expect(station.size[1]).toBeCloseTo(0.88, 2);
    expect(station.size[2]).toBeCloseTo(0.24, 2);

    // Flat rectangular mounting backplate spans full width & height at min.z while the flanged
    // standpipe, gate valve body, rising stem, and 6-spoke handwheel protrude toward +Z.
    const backVerts = station.vertices.filter(([, , z]) => z <= station.min[2] + 0.01);
    const frontVerts = station.vertices.filter(([, , z]) => z > 0);
    expect(backVerts.length).toBeGreaterThanOrEqual(4);
    expect(Math.min(...backVerts.map(([x]) => x))).toBeLessThanOrEqual(-0.258);
    expect(Math.max(...backVerts.map(([x]) => x))).toBeGreaterThanOrEqual(0.258);
    expect(Math.min(...backVerts.map(([, y]) => y))).toBeLessThanOrEqual(-0.438);
    expect(Math.max(...backVerts.map(([, y]) => y))).toBeGreaterThanOrEqual(0.438);
    expect(frontVerts.length).toBeGreaterThan(backVerts.length * 4);
  });
});
