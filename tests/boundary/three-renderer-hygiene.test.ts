import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

function stripComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^[ \t]*\/\/.*$/gm, '');
}

describe('ThreeRenderer lifecycle and hazard visual hygiene', () => {
  const source = stripComments(
    readFileSync(join(process.cwd(), 'src', 'adapters', 'three-renderer.ts'), 'utf8')
  );

  it('clears hazardVisuals, targetVisuals, and regulatorCoreMesh on dispose()', () => {
    const start = source.indexOf('dispose(): void {');
    const end = source.indexOf('private applyViewport()', start);
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    const body = source.slice(start, end);
    expect(body).toContain('this.hazardVisuals.clear()');
    expect(body).toContain('this.targetVisuals.clear()');
    expect(body).toContain('this.regulatorCoreMesh = null');
    expect(body).toContain('this.regulatorCoreAngle = 0');
    expect(body).toContain('this.forgeStationMesh = null');
    expect(body).toContain('this.worldModelSlots[id]');
    expect(body).toContain('slot.geometry = null');
    expect(body).toContain('slot.meshes = []');
    expect(body).toContain('this.pendantLampGeometry = null');
    expect(body).toContain('this.pendantLampMeshes = []');
    expect(body).toContain('this.wallGaugeClusterGeometry = null');
    expect(body).toContain('this.wallGaugeClusterMeshes = []');
    expect(body).toContain('this.wallValveStationGeometry = null');
    expect(body).toContain('this.wallValveStationMeshes = []');
    expect(body).toContain('this.doorBeaconMaterials.clear()');
    expect(body).toContain('this.surfaceTextures = null');
  });

  it('deduplicates tiled and single world-model placement via WORLD_MODEL_SPECS', () => {
    const geomSource = stripComments(
      readFileSync(join(process.cwd(), 'src', 'adapters', 'room-geometry.ts'), 'utf8')
    );
    const ceilMatches = (source + '\n' + geomSource).match(/Math\.ceil\(span\s*\//g) ?? [];
    expect(ceilMatches).toHaveLength(1);

    const labStart = source.indexOf('setLabWorld(meshes: ReadonlyArray<LabWorldMesh>): void {');
    const labEnd = source.indexOf('characterFacts(): CharacterFacts {', labStart);
    expect(labStart).toBeGreaterThan(-1);
    expect(labEnd).toBeGreaterThan(labStart);
    const labBody = source.slice(labStart, labEnd);
    expect(labBody).toContain('this.placeWorldModel(mesh, mesh.model)');
    expect(labBody).toContain('computeRoomWallTrim(');
    expect(labBody).toContain('computeWallPilasterBoxes(');
    expect(labBody).toContain('computeFloorConduitGeometry(');
    expect(labBody).toContain('computeFloorGrateBoxes(');
    expect(labBody).toContain('computeCeilingTrussBoxes(');
    expect(labBody).toContain('computeWallPipeBoxes(');
    expect(labBody).toContain('computeOverheadCableBridgeBoxes(');
    expect(labBody).toContain('this.mountWallGaugeClusters(meshes, fullWalls)');
    expect(labBody).toContain('this.mountWallValveStations(meshes, fullWalls)');
    expect(labBody).toContain('this.updateDoorBeacons(meshes)');
    expect(labBody).toContain('this.updateRegulatorCore(meshes)');
    expect(labBody).not.toContain("mesh.model === 'power-trunk'");
    expect(labBody).not.toContain("mesh.model === 'boiler-vessel'");

    const placeStart = source.indexOf('private placeWorldModel(mesh: LabWorldMesh, modelId: WorldModelId): void {');
    const placeEnd = source.indexOf('private ensureSurfaceTextures()', placeStart);
    expect(placeStart).toBeGreaterThan(-1);
    expect(placeEnd).toBeGreaterThan(placeStart);
    const placeBody = source.slice(placeStart, placeEnd);
    expect(placeBody).toContain('resolveWorldModelEmissive(modelId, mesh.color)');
  });

  it('uses computeKeyLightShadowConfig and SHIPPED_PRACTICAL_LIGHTS inside buildLights()', () => {
    const start = source.indexOf('private buildLights(): void {');
    const end = source.indexOf('private buildPlaceholderScene()', start);
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    const body = source.slice(start, end);
    expect(body).toContain('computeKeyLightShadowConfig(');
    expect(body).not.toContain('shadowCamera.left = -24');
    expect(body).toContain('SHIPPED_PRACTICAL_LIGHTS');
    expect(body).toContain('new THREE.PointLight(');
    expect(body).toContain('castShadow = false');
    expect(body).toContain('this.mountPracticalLampFixtures()');
    expect(body).toContain('this.mountDoorSignage()');
  });

  it('mounts both SHIPPED_DOOR_SIGNAGE and SHIPPED_ZONE_SIGNAGE inside mountDoorSignage()', () => {
    const start = source.indexOf('private mountDoorSignage(): void {');
    const end = source.indexOf('private buildPlaceholderScene()', start);
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    const body = source.slice(start, end);
    expect(body).toContain('SHIPPED_DOOR_SIGNAGE');
    expect(body).toContain('SHIPPED_ZONE_SIGNAGE');
  });

  it('builds a gantry frame (guide pillars and crown beam) and uses computeMovingPressHeadY for moving-press hazards', () => {
    const start = source.indexOf('setHazards(states: ReadonlyArray<HazardRenderState>): void {');
    const end = source.indexOf('setRangeTargets(', start);
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    const body = source.slice(start, end);
    expect(body).toContain('pressFrame');
    expect(body).toContain('computeMovingPressHeadY(');
    expect(body).not.toContain('? 0.35');
  });

  it('uses uniform scaling (not non-uniform unitFit) when upgrading the Regulator core GLB', () => {
    const start = source.indexOf('urls.regulator,');
    const end = source.indexOf('urls.target,', start);
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    const block = source.slice(start, end);
    expect(block).toContain('uniformFit: true');
    expect(block).not.toContain('unitFit: true');
  });

  it('tracks every non-aliased constructor *Geometry field in this.disposables', () => {
    const start = source.indexOf('constructor(options: RendererOptions = {}) {');
    const end = source.indexOf('init(canvas: HTMLCanvasElement): boolean {', start);
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    const ctor = source.slice(start, end);

    const pushStart = ctor.indexOf('this.disposables.push(');
    const pushEnd = ctor.indexOf(');', pushStart);
    expect(pushStart).toBeGreaterThan(-1);
    expect(pushEnd).toBeGreaterThan(pushStart);
    const pushBlock = ctor.slice(pushStart, pushEnd);

    const aliasPattern = /this\.(\w+Geometry)\s*=\s*this\.\w+Geometry\s*;/g;
    const aliased = new Set<string>();
    for (const match of ctor.matchAll(aliasPattern)) {
      if (match[1]) aliased.add(match[1]);
    }

    const assignedPattern = /this\.(\w+Geometry)\s*=\s*(?!this\.\w+Geometry\s*;)/g;
    const missing: string[] = [];
    for (const match of ctor.matchAll(assignedPattern)) {
      const name = match[1];
      if (!name || aliased.has(name)) continue;
      if (!pushBlock.includes(`this.${name}`)) {
        missing.push(name);
      }
    }

    expect(missing).toEqual([]);
  });

  it('guards async upgradePropModels() and upgradePlayerBody() against dispose() races', () => {
    const propsStart = source.indexOf('async upgradePropModels(');
    const propsEnd = source.indexOf('syncPlayerMarker(', propsStart);
    expect(propsStart).toBeGreaterThan(-1);
    expect(propsEnd).toBeGreaterThan(propsStart);
    const propsBody = source.slice(propsStart, propsEnd);
    expect(propsBody).toContain('this.disposed');
    expect(propsBody).toContain('geom.dispose()');

    const bodyStart = source.indexOf('async upgradePlayerBody(');
    const bodyEnd = source.indexOf('async upgradePropModels(', bodyStart);
    expect(bodyStart).toBeGreaterThan(-1);
    expect(bodyEnd).toBeGreaterThan(bodyStart);
    const bodyBlock = source.slice(bodyStart, bodyEnd);
    expect(bodyBlock).toContain('this.disposed');
    expect(bodyBlock).toContain('body.dispose?.()');

    const disposeStart = source.indexOf('dispose(): void {');
    const disposeEnd = source.indexOf('private applyViewport()', disposeStart);
    const disposeBody = source.slice(disposeStart, disposeEnd);
    expect(disposeBody).toContain('this.disposed = true');
    expect(disposeBody).toContain('this.body = this.character');
  });

  it('disposes lights, shadow maps, shared hazard resources, and resets degrade state on dispose()', () => {
    const start = source.indexOf('dispose(): void {');
    const end = source.indexOf('private applyViewport()', start);
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    const body = source.slice(start, end);
    expect(body).toContain('light.dispose()');
    expect(body).toContain('light.shadow.mapPass = null');
    expect(body).toContain('this.hazardShared = null');
    expect(body).toContain('this.scene.environment = null');
    expect(body).toContain('this.degraded = false');
  });

  it('guards setLabWorld() and setScannerOverlay() against disposed/missing scenes and clears labGroup on dispose()', () => {
    const labStart = source.indexOf('setLabWorld(meshes: ReadonlyArray<LabWorldMesh>): void {');
    const labEnd = source.indexOf('characterFacts(): CharacterFacts {', labStart);
    expect(labStart).toBeGreaterThan(-1);
    expect(labEnd).toBeGreaterThan(labStart);
    expect(source.slice(labStart, labEnd)).toContain('if (this.disposed) return;');

    const scanStart = source.indexOf('setScannerOverlay(state: ScannerOverlayState | null): void {');
    const scanEnd = source.indexOf('private carryableVisual(', scanStart);
    expect(scanStart).toBeGreaterThan(-1);
    expect(scanEnd).toBeGreaterThan(scanStart);
    expect(source.slice(scanStart, scanEnd)).toContain('if (!this.scene) return;');

    const disposeStart = source.indexOf('dispose(): void {');
    const disposeEnd = source.indexOf('private applyViewport()', disposeStart);
    const disposeBody = source.slice(disposeStart, disposeEnd);
    expect(disposeBody).toContain('this.labGroup.clear()');
    expect(disposeBody).toContain('this.labGroup.visible = false');
  });
});
