import { inspectCapturedMesh, type CapturedMesh } from './mesh';
import { prepareProductionMesh } from './prepareMesh';
import { makeSection } from './exports';
import type { ProductionMesh, Axis } from './types';

type Request =
  | { type: 'prepare'; capture: CapturedMesh }
  | { type: 'section'; mesh: ProductionMesh; axis: Axis; ratio: number };
self.onmessage = (event: MessageEvent<Request>) => {
  try {
    const input = event.data;
    const result =
      input.type === 'prepare'
        ? prepareProductionMesh(inspectCapturedMesh(input.capture))
        : makeSection(
            input.mesh,
            input.axis,
            input.mesh.min[input.axis] +
              (input.mesh.max[input.axis] - input.mesh.min[input.axis]) * input.ratio
          );
    self.postMessage({ result });
  } catch (error) {
    self.postMessage({ error: error instanceof Error ? error.message : String(error) });
  }
};
