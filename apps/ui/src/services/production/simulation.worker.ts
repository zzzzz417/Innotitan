import { solveWithMeshRecovery } from './simulationRecovery';
import type { SimulationInput } from './types';

self.onmessage = (event: MessageEvent<SimulationInput>) => {
  try {
    const result = solveWithMeshRecovery(
      event.data,
      (progress) => self.postMessage({ type: 'progress', progress }),
      (resolution) => self.postMessage({ type: 'retry', resolution })
    );
    self.postMessage({ type: 'result', result });
  } catch (error) {
    self.postMessage({
      type: 'error',
      error: error instanceof Error ? error.message : String(error),
    });
  }
};
