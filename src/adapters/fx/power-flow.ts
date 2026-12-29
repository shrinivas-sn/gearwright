/**
 * L4 — animated power-flow beads rendered along live machine-graph segments.
 * Two InstancedMeshes (boxes for rotation, spheres for pressure) so carrier
 * type reads by shape as well as colour.
 */

import * as THREE from 'three';

import type { PowerSegmentState } from '../../ports/render-port.ts';

const MAX_BEADS = 256;
const BEAD_SPACING = 0.45;
const BEAD_SPEED = 1.2;

interface PlacedBead {
  readonly fx: number;
  readonly fy: number;
  readonly fz: number;
  readonly dx: number;
  readonly dy: number;
  readonly dz: number;
  readonly length: number;
  readonly phaseOffset: number;
}

export class PowerFlowLayer {
  private readonly rotationGeom: THREE.BoxGeometry;
  private readonly rotationMat: THREE.MeshBasicMaterial;
  private readonly rotationMesh: THREE.InstancedMesh;
  private readonly pressureGeom: THREE.SphereGeometry;
  private readonly pressureMat: THREE.MeshBasicMaterial;
  private readonly pressureMesh: THREE.InstancedMesh;
  private readonly rotationBeads: PlacedBead[] = [];
  private readonly pressureBeads: PlacedBead[] = [];
  private readonly matrix = new THREE.Matrix4();
  private elapsed = 0;

  constructor(private readonly scene: THREE.Scene) {
    this.rotationGeom = new THREE.BoxGeometry(0.09, 0.09, 0.09);
    this.rotationMat = new THREE.MeshBasicMaterial({ color: 0xe8b23a });
    this.rotationMesh = new THREE.InstancedMesh(this.rotationGeom, this.rotationMat, MAX_BEADS);
    this.rotationMesh.count = 0;
    this.rotationMesh.frustumCulled = false;

    this.pressureGeom = new THREE.SphereGeometry(0.06, 8, 6);
    this.pressureMat = new THREE.MeshBasicMaterial({ color: 0x9fd8ff });
    this.pressureMesh = new THREE.InstancedMesh(this.pressureGeom, this.pressureMat, MAX_BEADS);
    this.pressureMesh.count = 0;
    this.pressureMesh.frustumCulled = false;

    scene.add(this.rotationMesh);
    scene.add(this.pressureMesh);
  }

  set(segments: ReadonlyArray<PowerSegmentState>): void {
    this.rotationBeads.length = 0;
    this.pressureBeads.length = 0;
    for (const seg of segments) {
      const dx = seg.to.x - seg.from.x;
      const dy = seg.to.y - seg.from.y;
      const dz = seg.to.z - seg.from.z;
      const length = Math.hypot(dx, dy, dz);
      if (!(length > 1e-4) || !Number.isFinite(length)) continue;
      const target = seg.carrier === 'rotation' ? this.rotationBeads : this.pressureBeads;
      const count = Math.max(1, Math.floor(length / BEAD_SPACING));
      for (let i = 0; i < count && target.length < MAX_BEADS; i += 1) {
        target.push({
          fx: seg.from.x,
          fy: seg.from.y,
          fz: seg.from.z,
          dx,
          dy,
          dz,
          length,
          phaseOffset: i / count
        });
      }
    }
    this.writeMatrices(this.rotationMesh, this.rotationBeads);
    this.writeMatrices(this.pressureMesh, this.pressureBeads);
  }

  update(dtSeconds: number): void {
    const dt = Number.isFinite(dtSeconds) && dtSeconds > 0 ? Math.min(dtSeconds, 0.05) : 0;
    this.elapsed += dt;
    if (this.rotationBeads.length > 0) this.writeMatrices(this.rotationMesh, this.rotationBeads);
    if (this.pressureBeads.length > 0) this.writeMatrices(this.pressureMesh, this.pressureBeads);
  }

  private writeMatrices(mesh: THREE.InstancedMesh, beads: ReadonlyArray<PlacedBead>): void {
    mesh.count = beads.length;
    if (beads.length === 0) return;
    for (let i = 0; i < beads.length; i += 1) {
      const b = beads[i]!;
      const progress = (b.phaseOffset + (this.elapsed * BEAD_SPEED) / b.length) % 1;
      this.matrix.makeTranslation(
        b.fx + b.dx * progress,
        b.fy + b.dy * progress,
        b.fz + b.dz * progress
      );
      mesh.setMatrixAt(i, this.matrix);
    }
    // Upload only the active slice of the instance buffer instead of all MAX_BEADS matrices.
    mesh.instanceMatrix.clearUpdateRanges();
    mesh.instanceMatrix.addUpdateRange(0, beads.length * 16);
    mesh.instanceMatrix.needsUpdate = true;
  }

  dispose(): void {
    this.scene.remove(this.rotationMesh);
    this.scene.remove(this.pressureMesh);
    this.rotationGeom.dispose();
    this.rotationMat.dispose();
    this.rotationMesh.dispose();
    this.pressureGeom.dispose();
    this.pressureMat.dispose();
    this.pressureMesh.dispose();
  }
}
