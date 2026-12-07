import * as THREE from 'three';
import { WebGPURenderer } from 'three/webgpu';
import type { RenderBackend } from './hardwareRendering';

type GpuAwareRenderer = THREE.WebGLRenderer & {
  backend?: { isWebGPUBackend?: boolean };
  waitForGPU?: () => Promise<void>;
};

interface DeferredDisposals {
  scheduled: boolean;
  callbacks: Set<() => void>;
}

const deferredDisposals = new WeakMap<object, DeferredDisposals>();

function isWebGpuRenderer(renderer: GpuAwareRenderer) {
  return renderer.backend?.isWebGPUBackend === true;
}

function waitForNextFrame() {
  return new Promise<void>((resolve) => {
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => resolve());
    } else {
      setTimeout(resolve, 0);
    }
  });
}

/**
 * WebGPU submits are asynchronous. Delay destruction until submitted work has
 * completed so a scene replacement cannot destroy a buffer still referenced by
 * the command buffer from the previous frame.
 */
export function deferWebGpuResourceDisposal(renderer: THREE.WebGLRenderer, dispose: () => void) {
  const gpuRenderer = renderer as GpuAwareRenderer;
  if (!isWebGpuRenderer(gpuRenderer) || !gpuRenderer.waitForGPU) {
    dispose();
    return;
  }

  let pending = deferredDisposals.get(renderer);
  if (!pending) {
    pending = { scheduled: false, callbacks: new Set() };
    deferredDisposals.set(renderer, pending);
  }
  pending.callbacks.add(dispose);
  if (pending.scheduled) return;
  pending.scheduled = true;

  void Promise.resolve()
    .then(() => gpuRenderer.waitForGPU?.())
    .catch(() => undefined)
    .then(waitForNextFrame)
    .then(() => {
      const current = deferredDisposals.get(renderer);
      if (!current) return;
      deferredDisposals.delete(renderer);
      current.callbacks.forEach((callback) => callback());
      current.callbacks.clear();
    });
}

/**
 * Fiber 8 expects a renderer instance synchronously. WebGPURenderer starts its
 * async backend initialization internally; Fiber's render loop can then use
 * the renderer's async-aware render/setAnimationLoop methods.
 */
export function createWebGpuRenderer(
  canvas: HTMLCanvasElement | OffscreenCanvas,
  onResolvedBackend?: (backend: RenderBackend) => void,
  onInitError?: (error: unknown) => void
): THREE.WebGLRenderer {
  const renderer = new WebGPURenderer({
    canvas: canvas as HTMLCanvasElement,
    antialias: true,
    alpha: true,
    powerPreference: 'high-performance',
  });
  const rendererWithLifecycle = renderer as unknown as GpuAwareRenderer;
  const disposeRenderer = rendererWithLifecycle.dispose.bind(renderer);
  let rendererDisposed = false;
  rendererWithLifecycle.dispose = () => {
    if (rendererDisposed) return;
    rendererDisposed = true;
    deferWebGpuResourceDisposal(renderer as unknown as THREE.WebGLRenderer, disposeRenderer);
  };
  const rendererWithDeviceLoss = renderer as unknown as {
    backend?: { isWebGPUBackend?: boolean };
    onDeviceLost?: (info: unknown) => void;
  };
  const defaultOnDeviceLost = rendererWithDeviceLoss.onDeviceLost;
  if (defaultOnDeviceLost) {
    rendererWithDeviceLoss.onDeviceLost = (info) => {
      defaultOnDeviceLost.call(renderer, info);
      onInitError?.(info);
    };
  }
  void renderer
    .init()
    .then(() => {
      const backend = rendererWithDeviceLoss.backend;
      onResolvedBackend?.(backend?.isWebGPUBackend ? 'webgpu' : 'webgl');
    })
    .catch((error) => onInitError?.(error));

  // Fiber 8's public types only mention WebGLRenderer, while Three r171's
  // WebGPURenderer implements the renderer surface Fiber consumes.
  return renderer as unknown as THREE.WebGLRenderer;
}
