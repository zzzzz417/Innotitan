import { planSimulationGrid } from './grid';
import { solveElasticity } from './elasticity';
import { SimulationMeshResolutionError } from './simulationErrors';
import { SimulationSolidBudgetError } from './volumeMesh';
import type { SimulationInput, SimulationResult } from './types';

export function simulationRefinementLevels(input: SimulationInput): number[] {
  const levels = [input.resolution];
  // Keep the user-selected local region fixed; global retry presets may exceed its budget.
  if (input.refinement || input.gridBudget) return levels;
  let previous = planSimulationGrid(input.mesh, input.resolution).counts;
  for (const resolution of [12, 24, 40]) {
    if (resolution <= input.resolution) continue;
    const next = planSimulationGrid(input.mesh, resolution).counts;
    if (next.every((n, i) => n >= previous[i]) && next.some((n, i) => n > previous[i])) {
      levels.push(resolution);
      previous = next;
    }
  }
  return levels;
}

export function solveWithMeshRecovery(
  input: SimulationInput,
  progress: (percent: number) => void = () => {},
  retry: (resolution: number) => void = () => {}
): SimulationResult {
  const attempts = simulationRefinementLevels(input).map((resolution) => ({
    resolution,
    gridBudget: input.gridBudget,
  }));
  // Empty space costs scan time, not finite-element degrees of freedom. Keep the
  // original user-selected local refinement fixed and never repair by joining cells.
  if (!input.refinement && !input.gridBudget) {
    let previous = planSimulationGrid(input.mesh, attempts[attempts.length - 1].resolution).counts;
    for (const resolution of [40, 48, 56, 64, 72, 80, 88, 96, 112, 128]) {
      const next = planSimulationGrid(input.mesh, resolution, undefined, 'occupied').counts;
      if (next.every((n, a) => n >= previous[a]) && next.some((n, a) => n > previous[a])) {
        attempts.push({ resolution, gridBudget: 'occupied' });
        previous = next;
      }
    }
  }
  for (let i = 0; i < attempts.length; i++) {
    const { resolution, gridBudget } = attempts[i];
    if (i) retry(resolution);
    try {
      const result = solveElasticity({ ...input, resolution, gridBudget }, progress);
      if (i) result.warnings.push('mesh-auto-refined');
      if (gridBudget === 'occupied') result.warnings.push('mesh-sparse-refined');
      return result;
    } catch (error) {
      if (
        !(error instanceof SimulationMeshResolutionError) &&
        !(error instanceof SimulationSolidBudgetError)
      )
        throw error;
      if (error instanceof SimulationMeshResolutionError && i < attempts.length - 1) continue;
      const grid = planSimulationGrid(input.mesh, resolution, input.refinement, gridBudget);
      throw new Error(
        `${error.message}\n` +
          `Actual grid / 实际网格: ${grid.counts.join(' × ')}; ` +
          `${grid.cellSize.map((v) => Number(v.toPrecision(4))).join(' × ')} mm.\n` +
          `Tried resolutions / 已尝试档位: ${attempts
            .slice(0, i + 1)
            .map((a) => `${a.resolution}${a.gridBudget ? ' (solid)' : ''}`)
            .join(' → ')}.\n` +
          (gridBudget === 'occupied'
            ? 'Solid-cell recovery keeps at most 8,000 occupied cells and 500,000 scan cells; no disconnected regions are deleted or joined. / 实体预算恢复最多保留 8,000 个实体单元、扫描 50 万格，不删除或粘接不连通区域。\n'
            : input.refinement
              ? 'Local refinement retained; adjust its region or reduce details. / 已保留局部加密设置，请调整加密区域或简化细节。\n'
              : grid.capped
                ? '8,000-cell budget reached; higher presets cannot refine this grid. / 已达到 8,000 格预算，更高档位无法继续细化此网格。\n'
                : 'Available finer grids have been exhausted. / 已尝试可用的更细网格。\n') +
          'Isolate one part, simplify small features, or use a finer external mesher. Check that connections have real thickness. / 请单独分析零件、简化细节，或使用更精细的外部网格工具；检查连接是否具有真实厚度。'
      );
    }
  }
  throw new Error('No simulation grid');
}
