import { startProductionJob } from '../production/workerJob';
import type { ModelingAxis, ModelingPartMeasurement } from './partMeasurement';

export function measurePartMeshAsync(
  off: string,
  axis?: ModelingAxis | null,
  signal?: AbortSignal
) {
  return new Promise<ModelingPartMeasurement>((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('Cancelled', 'AbortError'));
      return;
    }
    const worker = new Worker(new URL('./partMeasurement.worker.ts', import.meta.url), {
      type: 'module',
    });
    let cancel = () => worker.terminate();
    const abort = () => {
      cancel();
      signal?.removeEventListener('abort', abort);
      reject(new DOMException('Cancelled', 'AbortError'));
    };
    signal?.addEventListener('abort', abort, { once: true });
    cancel = startProductionJob<ModelingPartMeasurement>(
      worker,
      { off, axis },
      (result) => {
        signal?.removeEventListener('abort', abort);
        resolve(result);
      },
      (message) => {
        signal?.removeEventListener('abort', abort);
        reject(new Error(message));
      }
    );
  });
}
