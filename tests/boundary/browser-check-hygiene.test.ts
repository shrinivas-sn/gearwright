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

describe('browser-check harness hygiene — press, crucible, bm1 & b2audit checks', () => {
  const pressBody = sliceBetween("if (SCENARIO === 'press') {", '\n  drainConsole(cdp);');
  const crucibleBody = sliceBetween('async function scenarioCrucible(', '\n/**');
  const bm1Body = sliceBetween('async function scenarioBm1(', '\n/**');
  const playBm1Body = sliceBetween('async function playBm1Sequence(', '\n/**');
  const b2AuditBody = sliceBetween('async function scenarioB2Audit(', '\nasync function main(');

  it('reuses outer grab/dock helpers, cleans up focus timer, and reports failures in press', () => {
    expect(pressBody.length).toBeGreaterThan(0);
    expect(pressBody).not.toContain('const grabPart = async');
    expect(pressBody).not.toContain('const dockInto = async');
    expect(pressBody).toContain('finally {');
    expect(pressBody).toContain('clearInterval(window.__focusTimer)');
    expect(pressBody).toContain('press: BM-1 assembly missing part or socket');
    expect(pressBody).toContain('press: bm1/prime-feed was not focusable');
    expect(pressBody).toContain('report.problems.push(');
  });

  it('verifies grab.held for C1 valves and dockPair retries/failures in scenarioCrucible', () => {
    expect(crucibleBody.length).toBeGreaterThan(0);
    expect(crucibleBody).toContain("grabA.held !== 'valve-c1-1'");
    expect(crucibleBody).toContain("grabB.held !== 'valve-c1-2'");
    expect(crucibleBody).toContain('grab.held === partId && dock.dropped !== true');
    expect(crucibleBody).toContain('failed to grab');
    expect(crucibleBody).toContain('was soft-detached mid-carry');
  });

  it('guards missing BM-1 fixtures in playBm1Sequence and asserts assembly and press focus in scenarioBm1', () => {
    expect(playBm1Body.length).toBeGreaterThan(0);
    expect(playBm1Body).toContain('assembled');
    expect(playBm1Body).toMatch(/gear\s*===\s*undefined\s*\|\|\s*valve\s*===\s*undefined/);
    expect(bm1Body.length).toBeGreaterThan(0);
    expect(bm1Body).toContain('bm1.assembled !== true');
    expect(bm1Body).toContain('NOT FOCUSABLE');
    expect(bm1Body).toContain('report.problems.push(');
  });

  it('guards missing valve/socket and null pose in scenarioB2Audit', () => {
    expect(b2AuditBody.length).toBeGreaterThan(0);
    expect(b2AuditBody).toMatch(/valve\s*===\s*undefined\s*\|\|\s*socket\s*===\s*undefined/);
    expect(b2AuditBody).toContain('pose === null || pose === undefined');
  });
});
