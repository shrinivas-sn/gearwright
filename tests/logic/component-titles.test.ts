import { describe, expect, it } from 'vitest';

import { COMPONENT_DEFINITIONS, componentDefinitionOf } from '../../src/data/components.ts';

describe('COMPONENT_DEFINITIONS — plain English titles', () => {
  it('gives every shipped component definition a non-empty title', () => {
    for (const def of COMPONENT_DEFINITIONS) {
      expect(typeof def.title, `${def.id} should have a string title`).toBe('string');
      expect((def.title ?? '').trim().length, `${def.id} title should be non-empty`).toBeGreaterThan(0);
    }
  });

  it('gives gear and idler gear distinct titles', () => {
    expect(componentDefinitionOf('def/gear')?.title).toBe('Gear');
    expect(componentDefinitionOf('def/idler-gear')?.title).toBe('Idler gear');
    expect(componentDefinitionOf('def/gear')?.title).not.toBe(
      componentDefinitionOf('def/idler-gear')?.title
    );
  });
});
