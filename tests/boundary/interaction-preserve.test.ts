import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

function stripComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^[ \t]*\/\/.*$/gm, '');
}

describe('interaction target preservation — src/main.ts', () => {
  const source = stripComments(readFileSync(join(process.cwd(), 'src', 'main.ts'), 'utf8'));

  it('replaces the full interactable set only once during boot', () => {
    const fullReplacements = source.match(/interaction\.setInteractables\(/g) ?? [];
    expect(fullReplacements).toHaveLength(1);
  });

  it('uses upsertInteractables when refreshing hub targets or installing staged rigs', () => {
    const upserts = source.match(/interaction\.upsertInteractables\(/g) ?? [];
    expect(upserts.length).toBeGreaterThanOrEqual(2);
  });
});
