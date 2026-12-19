import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

const source = readFileSync(join(process.cwd(), 'scripts', 'browser-check.mjs'), 'utf8');
const decoyStart = source.indexOf('async function scenarioDecoy(');
const nextScenarioStart = source.indexOf('\nasync function scenario', decoyStart + 1);
const decoyBody =
  decoyStart >= 0
    ? source.slice(decoyStart, nextScenarioStart >= 0 ? nextScenarioStart : source.length)
    : '';

describe('browser-check decoy scenario coverage — Branch C jams', () => {
  it('exercises C1, C2, C3, and CM-3 decoys in scenarioDecoy', () => {
    expect(decoyStart).toBeGreaterThanOrEqual(0);
    // C1 shut-off valve
    expect(decoyBody).toContain('shutoff-c1');
    expect(decoyBody).toContain('c1/no-jam');
    // C2 blanking plate + idler
    expect(decoyBody).toContain('plate-c2');
    expect(decoyBody).toContain('idler-c2');
    // C3 shut-off valve jam (must not blame the ceiling)
    expect(decoyBody).toContain('shutoff-c3');
    expect(decoyBody).toContain('socket-c3-route-a');
    expect(decoyBody).toContain('c3/no-jam');
    expect(decoyBody).toContain('c3/no-overpressure');
    // CM-3 shut-off valve jam
    expect(decoyBody).toContain('shutoff-cm3');
    expect(decoyBody).toContain('socket-cm3-feed');
    expect(decoyBody).toContain('cm3/no-jam');
  });
});
