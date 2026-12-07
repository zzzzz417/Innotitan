import { inspectProductionMesh } from '../../production/mesh';
import { prepareProductionMesh } from '../../production/prepareMesh';
import type { ProductionMesh } from '../../production/types';
import { voxelize } from './geometry';
import { planAeroGrid } from './grid';
import { AeroGridBudgetError, AeroMeshResolutionError } from './meshErrors';
import type { AeroDomain, AeroMeshReport, AeroSettings } from './types';

const levels = (resolution: number) => [
  resolution,
  ...[6, 8, 12, 16].filter((n) => n > resolution),
];

/** Sealed cavities have no contact with the external flow. Open ducts share a connected
 * surface with their outer wall and are deliberately retained. Source geometry is untouched. */
export function exteriorFlowMeshes(meshes: ProductionMesh[]) {
  let ignoredCavityShells = 0;
  const exterior = meshes.map((mesh) => {
    if (!mesh.closed || mesh.components <= 1) return mesh;
    const prepared = prepareProductionMesh(mesh, true);
    if (!prepared.report.cavityShells || !prepared.mesh.closed) return mesh;
    const shells = prepared.exteriorBodies!;
    if (!shells.length || shells.some((shell) => !shell.closed)) return mesh;
    const positions: number[] = [],
      triangles: number[] = [];
    for (const shell of shells) {
      const offset = positions.length / 3;
      for (const p of shell.positions) positions.push(p);
      for (const n of shell.triangles) triangles.push(n + offset);
    }
    ignoredCavityShells += prepared.report.cavityShells;
    return inspectProductionMesh(positions, triangles, `${mesh.version}:external-flow`);
  });
  return { meshes: exterior, ignoredCavityShells };
}

/** Cheap UI preflight can recover the global two-cell thickness check without voxelizing. */
export function planAeroGridWithRecovery(meshes: ProductionMesh[], settings: AeroSettings) {
  let last: AeroMeshResolutionError | null = null;
  for (const resolution of levels(settings.resolution)) {
    try {
      return { grid: planAeroGrid(meshes, { ...settings, resolution }), resolution };
    } catch (error) {
      if (!(error instanceof AeroMeshResolutionError)) throw error;
      last = error;
    }
  }
  throw last!;
}

export function prepareAeroDomain(
  meshes: ProductionMesh[],
  settings: AeroSettings,
  onAttempt: (resolution: number) => void = () => {}
): AeroDomain & { meshReport: AeroMeshReport } {
  const exterior = exteriorFlowMeshes(meshes);
  const attempts: AeroMeshReport['attempts'] = [];
  let last: AeroMeshResolutionError | null = null;
  let budget = '';
  for (const resolution of levels(settings.resolution)) {
    try {
      const grid = planAeroGrid(exterior.meshes, { ...settings, resolution });
      onAttempt(resolution);
      const domain = voxelize(exterior.meshes, grid, settings.referenceArea);
      return {
        ...domain,
        meshReport: {
          requestedResolution: settings.resolution,
          resolvedResolution: resolution,
          ignoredCavityShells: exterior.ignoredCavityShells,
          attempts,
        },
      };
    } catch (error) {
      if (error instanceof AeroGridBudgetError && last) {
        budget = error.message;
        break;
      }
      if (!(error instanceof AeroMeshResolutionError)) throw error;
      attempts.push({ resolution, reason: error.message });
      last = error;
    }
  }
  throw new AeroMeshResolutionError(
    `${last?.message}\nTried resolutions / 已尝试分辨率: ${attempts.map((a) => a.resolution).join(' → ')}.\n` +
      (budget ? `${budget}\n` : 'Available finer presets exhausted / 已尝试可用的更细档位。\n') +
      'Select the affected body alone to give small parts more cells. For open thin walls, simplify small details or use an external finer mesher; resolution cannot repair missing geometry. / 请单独选择出错实体，使小零件获得更多网格；开放薄壁可简化细节或使用外部精细网格工具。缺失几何不能靠提高分辨率修复。',
    last?.bodyIndex,
    last?.volumeError
  );
}
