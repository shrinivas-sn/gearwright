import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

function stripComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^[ \t]*\/\/.*$/gm, '');
}

describe('forge probe consistency and live sandbox coverage', () => {
  const mainSource = stripComments(readFileSync(join(process.cwd(), 'src', 'main.ts'), 'utf8'));
  const harnessSource = readFileSync(join(process.cwd(), 'scripts', 'browser-check.mjs'), 'utf8');

  it('uses a shared nextForgeOption helper across forgeVerb, forgeOnce, and readUpgrades', () => {
    expect(mainSource).toContain('const nextForgeOption =');
    const calls = mainSource.match(/nextForgeOption\(\)/g) ?? [];
    expect(calls.length).toBeGreaterThanOrEqual(3);
  });

  it('keeps the Regulator forge prompt verb synced as materials change', () => {
    expect(mainSource).toContain('const syncForgeVerb =');
    expect(mainSource).toMatch(/syncForgeVerb\(\);/);
    expect(mainSource).toContain('lastForgeVerb = forgeVerb();');
  });

  it('exposes read-only hazardStates and rangeState on __gearwrightDev', () => {
    expect(mainSource).toMatch(/hazardStates\s*:\s*\(\s*\)\s*=>/);
    expect(mainSource).toMatch(/rangeState\s*:\s*\(\s*\)\s*=>/);
  });

  it('verifies upgrade/rotate inside scenarioForge', () => {
    const forgeStart = harnessSource.indexOf('async function scenarioForge(');
    const nextStart = harnessSource.indexOf('\nasync function scenario', forgeStart + 1);
    const forgeBody =
      forgeStart >= 0 ? harnessSource.slice(forgeStart, nextStart >= 0 ? nextStart : harnessSource.length) : '';
    expect(forgeStart).toBeGreaterThanOrEqual(0);
    expect(forgeBody).toContain('upgrade/rotate');
    expect(forgeBody).toContain('rotateSpeedScale');
    expect(forgeBody).toContain('Quick Indexing');
  });

  it('exercises shooting range hits and Branch B/C hazard knockback in scenarioSandbox', () => {
    const sandboxStart = harnessSource.indexOf('async function scenarioSandbox(');
    const nextStart = harnessSource.indexOf('\nasync function scenario', sandboxStart + 1);
    const sandboxBody =
      sandboxStart >= 0
        ? harnessSource.slice(sandboxStart, nextStart >= 0 ? nextStart : harnessSource.length)
        : '';
    expect(sandboxStart).toBeGreaterThanOrEqual(0);
    expect(sandboxBody).toContain('target/range-mid');
    expect(sandboxBody).toContain('hazard/steam-jet-b');
    expect(sandboxBody).toContain('hazard/moving-press-c');
    expect(harnessSource).toMatch(/if \(SCENARIO === 'sandbox'\) await scenarioSandbox\(cdp\);/);
  });

  it('waits for dormant phase and avoids mid-active startX capture in scenarioSandbox testHazard', () => {
    const sandboxStart = harnessSource.indexOf('async function scenarioSandbox(');
    const nextStart = harnessSource.indexOf('\nasync function scenario', sandboxStart + 1);
    const sandboxBody =
      sandboxStart >= 0
        ? harnessSource.slice(sandboxStart, nextStart >= 0 ? nextStart : harnessSource.length)
        : '';
    expect(sandboxBody).toContain("entry.phase === 'dormant'");
    expect(sandboxBody).toContain("startEntry?.phase !== 'active'");
    expect(sandboxBody).toContain('settledPhase');
    expect(sandboxBody).toMatch(/minPushDrainMs|pushDrainMs|250/);
    const dormantIdx = sandboxBody.indexOf("entry.phase === 'dormant'");
    const teleportIdx = sandboxBody.indexOf('window.__probe.teleport(${x}, ${y}, ${z})');
    expect(dormantIdx).toBeGreaterThan(-1);
    expect(teleportIdx).toBeGreaterThan(dormantIdx);
  });
});
