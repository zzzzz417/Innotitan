import { startProductionJob } from '../production/workerJob';
import type { ModelingEvidence } from './evidence';

export function inspectModelingEvidenceAsync(off: string, version: string, signal?: AbortSignal) {
  return new Promise<ModelingEvidence>((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('Review cancelled', 'AbortError'));
      return;
    }
    const worker = new Worker(new URL('./evidence.worker.ts', import.meta.url), { type: 'module' });
    let cancel = () => worker.terminate();
    const abort = () => {
      cancel();
      signal?.removeEventListener('abort', abort);
      reject(new DOMException('Review cancelled', 'AbortError'));
    };
    signal?.addEventListener('abort', abort, { once: true });
    cancel = startProductionJob<ModelingEvidence>(
      worker,
      { off, version },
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
