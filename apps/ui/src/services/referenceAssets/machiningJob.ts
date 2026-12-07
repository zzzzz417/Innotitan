import { startProductionJob } from '../production/workerJob';
import type { MachiningPlacement, MachiningSource } from './machining';
import type { ReferenceAssetInput } from './types';
import type { MachiningJobInput } from './machining.worker';
import type { GeometryReport } from '../../utils/meshAnalysis';

function runMachiningJob<T>(input: MachiningJobInput, signal?: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('Cancelled', 'AbortError'));
      return;
    }
    const worker = new Worker(new URL('./machining.worker.ts', import.meta.url), {
      type: 'module',
    });
    let cancel = () => worker.terminate();
    const abort = () => {
      cancel();
      signal?.removeEventListener('abort', abort);
      reject(new DOMException('Cancelled', 'AbortError'));
    };
    signal?.addEventListener('abort', abort, { once: true });
    cancel = startProductionJob<T>(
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
export const prepareMachiningSource = (
  input: ReferenceAssetInput,
  placement: MachiningPlacement,
  identifier: string,
  signal?: AbortSignal
) => runMachiningJob<MachiningSource>({ kind: 'prepare', input, placement, identifier }, signal);
export const checkMachiningRender = (
  off: string,
  bounds: MachiningSource['summary']['bounds'],
  signal?: AbortSignal
) => runMachiningJob<GeometryReport>({ kind: 'validate', off, bounds }, signal);
