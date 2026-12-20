import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

function stripComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^[ \t]*\/\/.*$/gm, '');
}

describe('composition root hygiene — src/main.ts', () => {
  const source = stripComments(readFileSync(join(process.cwd(), 'src', 'main.ts'), 'utf8'));

  it('guards objectiveText lookup via resolveRequirementText()', () => {
    expect(source).not.toMatch(/OBJECTIVE_TEXT_BY_PUZZLE\.get\([^)]*\)\?\.\[/);
    expect(source).toContain('resolveRequirementText(');
  });

  it('guards OUTPUT_KIND_LABEL lookup with Object.hasOwn()', () => {
    expect(source).toContain('Object.hasOwn(OUTPUT_KIND_LABEL, kind)');
  });

  it('validates route separator and node kind prefix before slicing in scannerSpecFor()', () => {
    expect(source).toMatch(/const separator = nodeId\.indexOf\(':'\);\s*if \(separator < 0\) continue;/);
    expect(source).toMatch(/if \(prefix !== 'component' && prefix !== 'socket'\) continue;/);
  });

  it('removes the canvas pointerdown listener in shutdown()', () => {
    expect(source).toContain("canvas.removeEventListener('pointerdown', handleCanvasPointer);");
  });

  it('avoids innerHTML and delegates fatal screen rendering to showFatalScreen()', () => {
    expect(source).not.toMatch(/\.innerHTML\b/);
    expect(source).toContain("from './presentation/fatal-screen.ts'");
  });

  it('removes global error listeners and pauseNewGame click listener in shutdown()', () => {
    expect(source).toContain("window.addEventListener('error', handleWindowError);");
    expect(source).toContain("window.addEventListener('unhandledrejection', handleUnhandledRejection);");
    expect(source).toContain("window.removeEventListener('error', handleWindowError);");
    expect(source).toContain("window.removeEventListener('unhandledrejection', handleUnhandledRejection);");
    expect(source).toContain("pauseNewGame.removeEventListener('click', handlePauseNewGameClick);");
  });

  it('cleans up boot listeners and disposables when app.start() fails', () => {
    const startFailBlock = source.match(/if \(!app\.start\(\)\) \{([\s\S]*?)\n  \}/);
    expect(startFailBlock).not.toBeNull();
    const body = startFailBlock?.[1] ?? '';
    expect(body).toContain("window.removeEventListener('error', handleWindowError);");
    expect(body).toContain("window.removeEventListener('unhandledrejection', handleUnhandledRejection);");
    expect(body).toContain('inputSource.dispose();');
    expect(body).toContain('audio.dispose();');
    expect(body).toContain('hud.dispose();');
    expect(body).toContain('titleScreen?.dispose();');
    expect(body).toContain('pauseOverlay.dispose();');
    expect(body).toContain('app.dispose();');
  });

  it('disposes hud in shutdown()', () => {
    expect(source).toMatch(/const shutdown = \(\): void => \{[\s\S]*?hud\.dispose\(\);[\s\S]*?app\.dispose\(\);/);
  });

  it('resets pauseNewGame arming state and timer ref on confirm click, resume, and shutdown', () => {
    expect(source).toContain("from './presentation/focus-puzzle.ts'");
    expect(source).toMatch(
      /disarmPauseNewGame = \(\): void => \{\s*if \(pauseDisarmTimer !== null\) clearTimeout\(pauseDisarmTimer\);\s*pauseDisarmTimer = null;\s*pauseNewArmed = false;\s*pauseNewGame\.textContent = 'New game';\s*\};/
    );
    expect(source).toMatch(/disarmPauseNewGame\(\);\s*startNewGame\(\);/);
    expect(source).toMatch(/\} else if \(transition\.to === 'running'\) \{\s*pauseOverlay\.hide\(\);\s*disarmPauseNewGame\(\);/);
    expect(source).toMatch(/const shutdown = \(\): void => \{[\s\S]*?disarmPauseNewGame\(\);[\s\S]*?pauseOverlay\.dispose\(\);/);
  });

  it('routes all focus-to-puzzle lookups through resolveFocusedPuzzle() / puzzleOfFocus()', () => {
    expect(source).not.toMatch(/puzzleOfComponent\(focus/);
    expect(source).not.toMatch(/hudRendered\.puzzleOfComponent\(/);
    expect(source).toContain('hudRendered.puzzleOfFocus(focusedNow)');
    expect(source).toContain('resolveFocusedPuzzle(');
  });

  it('includes clue discovery state in refreshHubVisuals() via hubVisualKey()', () => {
    const refreshBlock = source.match(/const refreshHubVisuals = \(\): void => \{([\s\S]*?)\n  \};/);
    expect(refreshBlock).not.toBeNull();
    const body = refreshBlock?.[1] ?? '';
    expect(body).toContain('hubVisualKey(');
    expect(body).toContain('progression.hasClue(clueId)');
  });
});
