import * as THREE from 'three';
import {
  applyWorkbenchVisibility,
  getWorkbenchComponentBounds,
  isWorkbenchRestricted,
  workbenchSceneObjects,
  type WorkbenchComponent,
} from './componentWorkbench';
import { ensureRenderService, type IRenderService } from './renderService';
import { parseOffPreviewModel } from './preview3dModel';
import { getPlatform } from '../platform';
import { getProjectState } from '../stores/projectStore';
import { loadSettings } from '../stores/settingsStore';
import { buildProjectRenderInputs, loadConfiguredLibraryAssets } from './projectRenderInputs';
import { applyWorkbenchOccurrenceEdits } from './workbenchOccurrenceEdits';
import { clampWebRenderThreads } from './webRenderThreads';

export interface WorkbenchSceneObject {
  id: string;
  /** Unmodified OpenSCAD coordinates, used for exact bounds and ray picking. */
  box: THREE.Box3;
  meshes: THREE.Mesh[];
  dispose: () => void;
}

export type WorkbenchSceneLoader = (
  source: string,
  components: WorkbenchComponent[],
  signal: AbortSignal,
  onProgress: (completed: number, total: number) => void
) => Promise<WorkbenchSceneObject[]>;

export { applyWorkbenchSelectionVisibility } from './workbenchSelectionSource';
import { applyWorkbenchSelectionVisibility } from './workbenchSelectionSource';

const BATCH_COLOR_BASE = 32;

function batchColor(index: number): [number, number, number, number] {
  const value = index + 1;
  const channel = (digit: number) => Math.round((digit / (BATCH_COLOR_BASE - 1)) * 255) / 255;
  return [channel((value >> 10) & 31), channel((value >> 5) & 31), channel(value & 31), 1];
}

function batchColorKey(color: [number, number, number, number]): string {
  return color.map((value) => value.toFixed(4)).join('|');
}

/**
 * Wrap each top-level workbench occurrence in a unique face color. OpenSCAD
 * writes that color into the OFF face records, allowing all occurrences to be
 * compiled and parsed in one pass. The caller validates the resulting groups
 * and falls back to isolated renders for boolean/color edge cases.
 */
export function buildWorkbenchBatchSource(
  source: string,
  scene: WorkbenchComponent[]
): { source: string; colors: Map<string, [number, number, number, number]> } {
  const colors = new Map<string, [number, number, number, number]>();
  const edits = scene.map((component, index) => {
    const color = batchColor(index);
    colors.set(component.id, color);
    return {
      range: { start: component.start, end: component.end, source: component.source },
      replacement: `color([${color.slice(0, 3).join(', ')}]) { ${component.source} }`,
      scopes: component.editScopes,
    };
  });
  return { source: applyWorkbenchOccurrenceEdits(source, edits), colors };
}

function createSceneObjectsFromGroups(
  parsed: ReturnType<typeof parseOffPreviewModel>,
  entries: Array<{ id: string; groupKey: string }>
): WorkbenchSceneObject[] {
  const groups = new Map(parsed.groups.map((group) => [group.key, group]));
  let remaining = entries.length;
  const releaseParsed = () => {
    remaining -= 1;
    if (remaining === 0) parsed.dispose();
  };
  return entries.map(({ id, groupKey }) => {
    const group = groups.get(groupKey);
    if (!group) throw new Error('批量组件几何结果不完整');
    // The encoded face color is only an internal component identifier. Keep
    // the workbench's existing neutral material instead of exposing the batch
    // bookkeeping colors to users.
    const material = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide });
    const mesh = new THREE.Mesh(group.geometry, material);
    mesh.rotation.x = -Math.PI / 2;
    mesh.updateMatrixWorld(true);
    mesh.userData.workbenchId = id;
    group.geometry.computeBoundingBox();
    const box = group.geometry.boundingBox?.clone() ?? new THREE.Box3();
    return {
      id,
      box,
      meshes: [mesh],
      dispose: () => {
        material.dispose();
        releaseParsed();
      },
    };
  });
}

function createInteractionSceneObject(component: WorkbenchComponent): WorkbenchSceneObject {
  const bounds = getWorkbenchComponentBounds(component);
  const box = new THREE.Box3().setFromPoints(
    bounds.worldCorners.map(({ x, y, z }) => new THREE.Vector3(x, y, z))
  );
  const size = box.getSize(new THREE.Vector3());
  const center = box.getCenter(new THREE.Vector3());
  // These meshes are detached ray-picking proxies. They never enter the visible
  // scene, so a simple box is enough and avoids compiling the whole OpenSCAD
  // source just to answer a click or marquee selection.
  const geometry = new THREE.BoxGeometry(
    Math.max(size.x, 0.001),
    Math.max(size.y, 0.001),
    Math.max(size.z, 0.001)
  );
  const material = new THREE.MeshBasicMaterial({
    colorWrite: false,
    depthWrite: false,
    transparent: true,
    opacity: 0,
  });
  const mesh = new THREE.Mesh(geometry, material);
  mesh.position.copy(center);
  mesh.rotation.x = -Math.PI / 2;
  mesh.updateMatrixWorld(true);
  mesh.userData.workbenchId = component.id;
  return {
    id: component.id,
    box,
    meshes: [mesh],
    dispose: () => {
      geometry.dispose();
      material.dispose();
    },
  };
}

/**
 * Build the workbench's selection scene without invoking OpenSCAD.
 *
 * The visible model is already rendered by Preview3DModel. The workbench only
 * needs detached meshes for ray picking and boxes for marquee/transform
 * overlays, so compiling a second copy of the source is unnecessary work.
 */
export const loadWorkbenchScene: WorkbenchSceneLoader = async (
  _source,
  components,
  signal,
  onProgress
) => {
  signal.throwIfAborted();
  const disabled = new Set(components.filter((node) => node.disabled).map((node) => node.id));
  const scene = workbenchSceneObjects(components).filter(
    (node) => !isWorkbenchRestricted(node, components, disabled)
  );
  onProgress(0, scene.length);
  const objects: WorkbenchSceneObject[] = [];
  try {
    for (const [index, component] of scene.entries()) {
      signal.throwIfAborted();
      objects.push(createInteractionSceneObject(component));
      onProgress(index + 1, scene.length);
    }
    return objects;
  } catch (error) {
    objects.forEach((object) => object.dispose());
    throw error;
  }
};

/** Load exact isolated workbench geometry for diagnostics or future export paths. */
export const loadWorkbenchExactScene: WorkbenchSceneLoader = async (
  source,
  components,
  signal,
  onProgress
) => {
  // Reuse the warmed application renderer and its cache. Disposing a shared
  // service here would tear down the normal preview worker as soon as the
  // workbench closes.
  const renderer: IRenderService = await ensureRenderService();
  const objects: WorkbenchSceneObject[] = [];
  try {
    signal.throwIfAborted();
    const platform = getPlatform();
    const assets = await loadConfiguredLibraryAssets(loadSettings().library, platform);
    const { renderOptions } = await buildProjectRenderInputs({
      state: getProjectState(),
      code: source,
      platform,
      ...assets,
    });
    const disabled = new Set(components.filter((node) => node.disabled).map((node) => node.id));
    const scene = workbenchSceneObjects(components).filter(
      (node) => !isWorkbenchRestricted(node, components, disabled)
    );
    await renderer.init();
    onProgress(0, scene.length);
    const renderThreads =
      typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window
        ? undefined
        : clampWebRenderThreads(
            loadSettings().viewer.renderThreads,
            typeof navigator !== 'undefined' ? navigator.hardwareConcurrency : undefined
          );

    if (scene.length > 1) {
      const batch = buildWorkbenchBatchSource(source, scene);
      let batchResult;
      try {
        batchResult = await renderer.render(batch.source, {
          ...renderOptions,
          view: '3d',
          renderThreads,
        });
      } catch {
        signal.throwIfAborted();
        batchResult = null;
        // A colorized source is an optimization only. If a renderer rejects
        // it, the isolated path below remains the source of truth.
      }
      signal.throwIfAborted();
      if (batchResult && !batchResult.diagnostics.some((item) => item.severity === 'error')) {
        let parsed: ReturnType<typeof parseOffPreviewModel> | null = null;
        try {
          parsed = parseOffPreviewModel({
            content: new TextDecoder().decode(batchResult.output),
            fallbackColor: '#808080',
            version: `workbench-batch:${scene.map((component) => component.id).join(',')}`,
            buildBvh: true,
          });
          const entries = scene.map((component) => ({
            id: component.id,
            groupKey: batchColorKey(batch.colors.get(component.id)!),
          }));
          const expectedKeys = new Set(entries.map((entry) => entry.groupKey));
          const actualKeys = new Set(parsed.groups.map((group) => group.key));
          if (
            parsed.groups.length === scene.length &&
            actualKeys.size === expectedKeys.size &&
            entries.every((entry) => actualKeys.has(entry.groupKey))
          ) {
            const grouped = createSceneObjectsFromGroups(parsed, entries);
            // Ownership of the parsed geometries moves to the scene objects.
            parsed = null;
            onProgress(scene.length, scene.length);
            return grouped;
          }
        } catch {
          // Fall through to isolated rendering when OFF grouping is incomplete.
        } finally {
          if (parsed) parsed.dispose();
        }
      }
    }

    for (const [index, component] of scene.entries()) {
      signal.throwIfAborted();
      const hidden = new Set(
        scene.filter((node) => node.id !== component.id).map((node) => node.id)
      );
      const isolated = applyWorkbenchVisibility(source, components, hidden);
      const result = await renderer.render(isolated, {
        ...renderOptions,
        view: '3d',
        renderThreads,
      });
      signal.throwIfAborted();
      if (result.diagnostics.some((item) => item.severity === 'error'))
        throw new Error('组件几何解析失败，请先检查模型编译结果');
      const parsed = parseOffPreviewModel({
        content: new TextDecoder().decode(result.output),
        fallbackColor: '#808080',
        version: component.id,
        buildBvh: true,
      });
      const material = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide });
      const box = new THREE.Box3();
      const meshes = parsed.groups.map(({ geometry }) => {
        geometry.computeBoundingBox();
        if (geometry.boundingBox) box.union(geometry.boundingBox);
        const mesh = new THREE.Mesh(geometry, material);
        mesh.rotation.x = -Math.PI / 2;
        mesh.updateMatrixWorld(true);
        mesh.userData.workbenchId = component.id;
        return mesh;
      });
      objects.push({
        id: component.id,
        box,
        meshes,
        dispose: () => {
          material.dispose();
          parsed.dispose();
        },
      });
      onProgress(index + 1, scene.length);
    }
    return objects;
  } catch (error) {
    objects.forEach((object) => object.dispose());
    throw error;
  }
};

/**
 * Render only the selected component bodies for the workbench's visual
 * selection overlay. Each body is isolated from the authored source so a
 * nested primitive can be highlighted without tinting its boolean siblings.
 */
export async function loadWorkbenchExactSelectionScene(
  source: string,
  components: WorkbenchComponent[],
  selectedIds: ReadonlySet<string>,
  signal: AbortSignal,
  onProgress: (completed: number, total: number) => void
): Promise<WorkbenchSceneObject[]> {
  const renderer: IRenderService = await ensureRenderService();
  const objects: WorkbenchSceneObject[] = [];
  const selected = components.filter(
    (component) =>
      selectedIds.has(component.id) &&
      !component.empty &&
      !component.disabled &&
      !components.some(
        (ancestor) => selectedIds.has(ancestor.id) && component.id.startsWith(`${ancestor.id}/`)
      )
  );
  try {
    signal.throwIfAborted();
    const platform = getPlatform();
    const assets = await loadConfiguredLibraryAssets(loadSettings().library, platform);
    const { renderOptions } = await buildProjectRenderInputs({
      state: getProjectState(),
      code: source,
      platform,
      ...assets,
    });
    await renderer.init();
    onProgress(0, selected.length);
    const renderThreads =
      typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window
        ? undefined
        : clampWebRenderThreads(
            loadSettings().viewer.renderThreads,
            typeof navigator !== 'undefined' ? navigator.hardwareConcurrency : undefined
          );

    for (const [index, component] of selected.entries()) {
      signal.throwIfAborted();
      const isolated = applyWorkbenchSelectionVisibility(
        source,
        components,
        new Set([component.id])
      );
      const result = await renderer.render(isolated, {
        ...renderOptions,
        view: '3d',
        renderThreads,
      });
      signal.throwIfAborted();
      if (result.diagnostics.some((item) => item.severity === 'error'))
        throw new Error('组件几何解析失败，请先检查模型编译结果');
      const parsed = parseOffPreviewModel({
        content: new TextDecoder().decode(result.output),
        fallbackColor: '#808080',
        version: `workbench-selection:${component.id}`,
        buildBvh: true,
      });
      const material = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide });
      const box = new THREE.Box3();
      const meshes = parsed.groups.map(({ geometry }) => {
        geometry.computeBoundingBox();
        if (geometry.boundingBox) box.union(geometry.boundingBox);
        const mesh = new THREE.Mesh(geometry, material);
        mesh.rotation.x = -Math.PI / 2;
        mesh.updateMatrixWorld(true);
        mesh.userData.workbenchId = component.id;
        return mesh;
      });
      objects.push({
        id: component.id,
        box,
        meshes,
        dispose: () => {
          material.dispose();
          parsed.dispose();
        },
      });
      onProgress(index + 1, selected.length);
    }
    return objects;
  } catch (error) {
    objects.forEach((object) => object.dispose());
    throw error;
  }
}
