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
  });

  it('uses computeKeyLightShadowConfig inside buildLights()', () => {
    const start = source.indexOf('private buildLights(): void {');
    const end = source.indexOf('private buildPlaceholderScene()', start);
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    const body = source.slice(start, end);
    expect(body).toContain('computeKeyLightShadowConfig(');
    expect(body).not.toContain('shadowCamera.left = -24');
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
});
