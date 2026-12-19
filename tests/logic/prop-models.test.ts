import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import * as THREE from 'three';
import { describe, expect, it } from 'vitest';

import { normalizePropGeometry } from '../../src/adapters/gltf-props.ts';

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
});
