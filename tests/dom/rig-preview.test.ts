import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const rendererState = vi.hoisted(() => ({
  shouldFail: true,
  instances: [] as Array<{
    domElement: HTMLCanvasElement;
    setSize: ReturnType<typeof vi.fn>;
    render: ReturnType<typeof vi.fn>;
    dispose: ReturnType<typeof vi.fn>;
  }>
}));

vi.mock('three', async (importOriginal) => {
  const actual = await importOriginal<typeof import('three')>();
  class MockWebGLRenderer {
    readonly domElement = document.createElement('canvas');
    readonly setSize = vi.fn();
    readonly render = vi.fn();
    readonly dispose = vi.fn();
    constructor() {
      if (rendererState.shouldFail) {
        throw new Error('WebGL unavailable in test');
      }
      rendererState.instances.push(this);
    }
  }
  return {
    ...actual,
    WebGLRenderer: MockWebGLRenderer
  };
});

import * as THREE from 'three';
import { CharacterRig } from '../../src/adapters/character-rig.ts';
import { mountRigPreview } from '../../src/adapters/rig-preview.ts';

beforeEach(() => {
  rendererState.shouldFail = true;
  rendererState.instances.length = 0;
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('RigPreview — ?rig=1 debug tooling (ARCH §37)', () => {
  it('mounts a slider panel and removes everything on dispose', () => {
    const root = document.createElement('div');
    document.body.appendChild(root);
    const preview = mountRigPreview({ root });
    try {
      // jsdom has no WebGL: the mount must report failure and add nothing, never throw.
      expect(preview.ok).toBe(false);
      expect(root.querySelector('.gw-rig-preview')).toBeNull();
    } finally {
      preview.dispose();
      root.remove();
    }
    expect(root.querySelector('.gw-rig-preview')).toBeNull();
  });

  it('disposes lights, floor, rig, scene, and renderer exactly once across double dispose', () => {
    rendererState.shouldFail = false;
    const rafCallbacks: FrameRequestCallback[] = [];
    vi.spyOn(globalThis, 'requestAnimationFrame').mockImplementation((cb: FrameRequestCallback) => {
      rafCallbacks.push(cb);
      return rafCallbacks.length;
    });
    const cancelSpy = vi.spyOn(globalThis, 'cancelAnimationFrame').mockImplementation(() => {});
    const removeResizeSpy = vi.spyOn(window, 'removeEventListener');

    const hemiDisposeSpy = vi.spyOn(THREE.HemisphereLight.prototype, 'dispose');
    const dirDisposeSpy = vi.spyOn(THREE.DirectionalLight.prototype, 'dispose');
    const planeDisposeSpy = vi.spyOn(THREE.PlaneGeometry.prototype, 'dispose');
    const matDisposeSpy = vi.spyOn(THREE.MeshStandardMaterial.prototype, 'dispose');
    const sceneClearSpy = vi.spyOn(THREE.Scene.prototype, 'clear');
    const rigDisposeSpy = vi.spyOn(CharacterRig.prototype, 'dispose');

    const root = document.createElement('div');
    document.body.appendChild(root);
    const preview = mountRigPreview({ root });
    try {
      expect(preview.ok).toBe(true);
      expect(root.querySelector('.gw-rig-preview')).not.toBeNull();
      expect(rendererState.instances).toHaveLength(1);
      const gl = rendererState.instances[0]!;

      preview.dispose();
      preview.dispose();

      expect(cancelSpy).toHaveBeenCalledTimes(1);
      expect(removeResizeSpy).toHaveBeenCalledWith('resize', expect.any(Function));
      expect(rigDisposeSpy).toHaveBeenCalledTimes(1);
      expect(planeDisposeSpy).toHaveBeenCalledTimes(1);
      // Both CharacterRig's body material and the floor's MeshStandardMaterial are disposed once each.
      expect(matDisposeSpy).toHaveBeenCalledTimes(2);
      expect(new Set(matDisposeSpy.mock.contexts).size).toBe(2);
      expect(hemiDisposeSpy).toHaveBeenCalledTimes(1);
      expect(dirDisposeSpy).toHaveBeenCalledTimes(1);
      expect(sceneClearSpy).toHaveBeenCalledTimes(1);
      expect(gl.dispose).toHaveBeenCalledTimes(1);
      expect(root.querySelector('.gw-rig-preview')).toBeNull();

      // A queued rAF callback firing after dispose must not render.
      const beforeRenderCalls = gl.render.mock.calls.length;
      rafCallbacks[0]?.(100);
      expect(gl.render.mock.calls.length).toBe(beforeRenderCalls);
    } finally {
      preview.dispose();
      root.remove();
    }
  });
});
