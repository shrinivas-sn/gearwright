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

describe('browser-check harness hygiene — dock, focus & decoy checks', () => {
  const dockBody = sliceBetween('async function scenarioDock(', '\n/**');
  const focusBody = sliceBetween('async function scenarioFocus(', '\n/**');
  const decoyBody = sliceBetween('async function scenarioDecoy(', '\n/**');

  it('asserts grab and actual dock completion in scenarioDock', () => {
    expect(dockBody.length).toBeGreaterThan(0);
    expect(dockBody).toContain("grab.held !== 'valve-b2'");
    expect(dockBody).toContain('attemptedDock');
    expect(dockBody).toContain('docked');
    expect(dockBody).toMatch(/if\s*\(\s*!docked\s*\)/);
    expect(dockBody).toMatch(/dock:.*did not seat|dock:.*failed to grab/);
  });

  it('includes Branch C targets, skips non-interactable socket sweeps, and reports unfocusable parts in scenarioFocus', () => {
    expect(focusBody.length).toBeGreaterThan(0);
    for (const key of [
      'c1Parts',
      'c1Sockets',
      'c2Parts',
      'c2Sockets',
      'c3Parts',
      'c3Sockets',
      'cm3Parts',
      'cm3Sockets'
    ]) {
      expect(focusBody).toContain(`level.${key}`);
    }
    expect(focusBody).toContain('!target.isPart && probe === undefined');
    expect(focusBody).toContain('report.problems.push(');
  });

  it('verifies plate-c2 was actually grabbed before accepting C2 blanking plate refusal in scenarioDecoy', () => {
    expect(decoyBody.length).toBeGreaterThan(0);
    expect(decoyBody).toContain("plate.held !== 'plate-c2'");
  });
});

describe('browser-check harness hygiene — boot & hold checks', () => {
  const bootBody = sliceBetween('async function scenarioBoot(', '\n/**');
  const holdBody = sliceBetween("if (SCENARIO === 'hold') {", "if (SCENARIO === 'dock')");

  it('asserts bootStatus, soak finiteness, and pause/resume lifecycle in scenarioBoot', () => {
    expect(bootBody.length).toBeGreaterThan(0);
    expect(bootBody).toMatch(/if\s*\(\s*bootStatus\s*!==\s*true\s*\)/);
    expect(bootBody).toContain('Number.isFinite(after.pos.x)');
    expect(bootBody).toContain('Number.isFinite(after.pos.y)');
    expect(bootBody).toContain('Number.isFinite(after.pos.z)');
    expect(bootBody).toContain("paused.lifecycle !== 'paused'");
    expect(bootBody).toContain('overlayShown !== true');
    expect(bootBody).toContain("resumedByClick.lifecycle !== 'running'");
    expect(bootBody).toContain("resumed.lifecycle !== 'running'");
    expect(bootBody).toContain('resumed.loop?.frames');
    expect(bootBody).toContain('boot: Escape did not pause');
    expect(bootBody).toContain('boot: pause overlay (.gw-pause) did not appear');
  });

  it('reports missing or unfocusable gear-a and checks preGrabYaw against yaw in hold', () => {
    expect(holdBody.length).toBeGreaterThan(0);
    expect(holdBody).toMatch(/if\s*\(\s*gear\s*===\s*undefined\s*\|\|\s*gear\s*===\s*null\s*\)/);
    expect(holdBody).toContain("hold: gear-a not found");
    expect(holdBody).toContain("hold: gear-a was not focusable");
    expect(holdBody).toContain('manipulation.preGrab.yaw');
    expect(holdBody).toContain('yawDelta');
  });
});
