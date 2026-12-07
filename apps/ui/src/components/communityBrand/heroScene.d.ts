/** Original brand demonstration assets, never public catalogue records or user source. */
export type HeroModelKey = 'vase' | 'lamp' | 'powerbank' | 'clamp' | 'robot' | 'drone';

export interface HeroSceneHandle {
  setMotionActive(active: boolean): void;
  setView(view?: 'isometric' | 'front' | 'right' | 'side' | 'top'): void;
  rotate(amount?: number): void;
  /** Idempotent; releases all geometry, materials, render targets and the WebGL context. */
  dispose(): void;
}

/** Mounted lazily when visible; renders on demand or at a bounded 30fps while motion is enabled. */
export function mountHeroScene(canvas: HTMLCanvasElement, key: HeroModelKey): HeroSceneHandle;

/** Render an owned public mesh with the same animated dot-matrix treatment. */
export function mountHeroObject(
  canvas: HTMLCanvasElement,
  object: import('three').Object3D,
  disposeObject?: () => void
): HeroSceneHandle;
