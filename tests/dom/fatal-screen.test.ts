import { describe, expect, it } from 'vitest';

import { showFatalScreen } from '../../src/presentation/fatal-screen.ts';

describe('showFatalScreen', () => {
  it('renders plain text title and detail without interpreting HTML markup', () => {
    const root = document.createElement('div');
    const panel = showFatalScreen(
      root,
      'WebGL2 <img src=x onerror=alert(1)>',
      'Try <b>another</b> browser.'
    );

    expect(root.children).toHaveLength(1);
    expect(panel.className).toBe('gw-debug-panel');
    expect(panel.querySelector('strong')?.textContent).toBe('WebGL2 <img src=x onerror=alert(1)>');
    expect(panel.querySelector('img')).toBeNull();
    expect(panel.querySelector('b')).toBeNull();
    expect(panel.textContent).toContain('Try <b>another</b> browser.');
  });

  it('renders structured detail segments with safe <code> elements', () => {
    const root = document.createElement('div');
    const panel = showFatalScreen(root, 'Renderer could not start', [
      'The render port failed to initialise. State: ',
      { code: 'faulted<script>' },
      '. See the console for details.'
    ]);

    const code = panel.querySelector('code');
    expect(code).not.toBeNull();
    expect(code?.textContent).toBe('faulted<script>');
    expect(panel.querySelector('script')).toBeNull();
    expect(panel.textContent).toBe(
      'Renderer could not startThe render port failed to initialise. State: faulted<script>. See the console for details.'
    );
  });
});
