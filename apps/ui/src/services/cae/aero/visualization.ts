import type { AeroSample } from './types';
export function fieldRange(sample: AeroSample, field: 'velocity' | 'pressure'): [number, number] {
  let max = 0;
  for (let n = 0; n < sample.grid.cells; n++)
    if (!sample.solid[n]) {
      max = Math.max(
        max,
        field === 'pressure'
          ? Math.abs(sample.velocity[n * 4 + 3])
          : Math.hypot(
              sample.velocity[n * 4],
              sample.velocity[n * 4 + 1],
              sample.velocity[n * 4 + 2]
            )
      );
    }
  return [field === 'pressure' ? -max : 0, max];
}
