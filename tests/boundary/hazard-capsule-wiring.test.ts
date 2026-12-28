import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

function stripComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^[ \t]*\/\/.*$/gm, '');
}

describe('HazardSystem canonical player capsule wiring', () => {
  const hazardSource = stripComments(
    readFileSync(join(process.cwd(), 'src', 'gameplay', 'hazard-system.ts'), 'utf8')
  );
  const mainSource = stripComments(
    readFileSync(join(process.cwd(), 'src', 'main.ts'), 'utf8')
  );

  it('reuses DEFAULT_PLAYER_TUNING.capsule instead of hardcoding radius/height constants', () => {
    expect(hazardSource).toContain('DEFAULT_PLAYER_TUNING');
    expect(hazardSource).not.toContain('const PLAYER_RADIUS');
    expect(hazardSource).not.toContain('const PLAYER_HEIGHT');
  });

  it('passes the live prone/crouched/standing capsule from main.ts into hazards.step()', () => {
    expect(mainSource).toContain('DEFAULT_PLAYER_TUNING.proneCapsule');
    expect(mainSource).toContain('DEFAULT_PLAYER_TUNING.crouchCapsule');
    expect(mainSource).toContain('DEFAULT_PLAYER_TUNING.capsule');
    expect(mainSource).toContain('hazards.step(');
  });
});
