import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

function stripComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^[ \t]*\/\/.*$/gm, '');
}

describe('carrySpeedScale upgrade wiring — src/main.ts', () => {
  const source = stripComments(readFileSync(join(process.cwd(), 'src', 'main.ts'), 'utf8'));

  it('passes the base carry scale into upgrades.valueOf rather than clamping base 1', () => {
    expect(source).not.toMatch(/upgrades\.valueOf\(\s*['"]carrySpeedScale['"]\s*,\s*1\s*\)/);
    expect(source).toMatch(/carrySpeedScale\s*:\s*\(\s*base\s*\)\s*=>\s*upgrades\.valueOf\(\s*['"]carrySpeedScale['"]\s*,\s*base\s*\)/);
  });
});
