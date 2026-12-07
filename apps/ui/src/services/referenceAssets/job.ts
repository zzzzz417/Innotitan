import { startProductionJob } from '../production/workerJob';
import { validateReferenceInput } from './input';
import type { ParsedReferenceAsset, ReferenceAssetInput } from './types';

/** Disposable Worker: cancellation releases the parser/kernel, originals remain in the caller. */
export function readReferenceAsset(
  input: ReferenceAssetInput,
  signal?: AbortSignal
): Promise<ParsedReferenceAsset> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('Cancelled', 'AbortError'));
      return;
    }
    validateReferenceInput(input);
    const worker = new Worker(new URL('./referenceAsset.worker.ts', import.meta.url), {
      type: 'module',
    });
    let cancel = () => worker.terminate();
    const abort = () => {
      cancel();
      reject(new DOMException('Cancelled', 'AbortError'));
    };
    signal?.addEventListener('abort', abort, { once: true });
    cancel = startProductionJob<ParsedReferenceAsset>(
      worker,
      input,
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
