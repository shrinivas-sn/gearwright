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
});
