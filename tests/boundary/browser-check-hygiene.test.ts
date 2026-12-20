import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

const source = readFileSync(join(process.cwd(), 'scripts', 'browser-check.mjs'), 'utf8');

function sliceBetween(startMarker: string, endMarker: string): string {
  const start = source.indexOf(startMarker);
  if (start < 0) return '';
  const end = source.indexOf(endMarker, start + startMarker.length);
  return source.slice(start, end >= 0 ? end : source.length);
}

describe('browser-check harness hygiene — arms & title checks', () => {
  const armsBody = sliceBetween("if (SCENARIO === 'arms') {", "if (SCENARIO === 'hold') {");
  const titleBody = sliceBetween('async function scenarioTitle(', '\n/**');

  it('checks report.data.arms.still.muzzleDrift instead of the raw still array', () => {
    expect(armsBody.length).toBeGreaterThan(0);
    expect(armsBody).not.toMatch(/\bstill\.muzzleDrift\b(?<!arms\.still\.muzzleDrift)/);
    expect(armsBody).toContain('if (report.data.arms.still.muzzleDrift > 0.005)');
  });

  it('guards walk spread calculations against an empty walk sample array', () => {
    expect(armsBody.length).toBeGreaterThan(0);
    expect(armsBody).toMatch(/leftSpread\s*:\s*walk\.length\s*===\s*0\s*\?\s*0\s*:/);
    expect(armsBody).toMatch(/rightSpread\s*:\s*walk\.length\s*===\s*0\s*\?\s*0\s*:/);
  });

  it('polls for the title screen button, avoids null dereferences, and records title failures', () => {
    expect(titleBody.length).toBeGreaterThan(0);
    expect(titleBody).toMatch(/document\.querySelector\(['"]\.gw-title-start['"]\)/);
    expect(titleBody).toContain('deadline');
    expect(titleBody).not.toContain("document.querySelector('.gw-title-start').getBoundingClientRect()");
    expect(titleBody).not.toContain("document.querySelector('.gw-title').classList");
    expect(titleBody).toContain('report.problems.push(');
  });
});
