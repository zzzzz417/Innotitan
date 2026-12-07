import { startProductionJob } from './production/workerJob';
import {
  MAX_PROJECT_PACKAGE_BYTES,
  type ProjectExportData,
  type ProjectImportResult,
} from '../utils/projectZip';

function runPackageJob<T>(input: unknown, signal?: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('Cancelled', 'AbortError'));
      return;
    }
    const worker = new Worker(new URL('./projectPackage.worker.ts', import.meta.url), {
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
export function readProjectPackage(bytes: Uint8Array, signal?: AbortSignal) {
  if (bytes.byteLength > MAX_PROJECT_PACKAGE_BYTES)
    return Promise.reject(new Error('Project archive exceeds 50 MiB / 项目包超出 50 MiB'));
  return runPackageJob<ProjectImportResult>({ operation: 'import', bytes }, signal);
}
export function writeProjectPackage(data: ProjectExportData, signal?: AbortSignal) {
  return runPackageJob<Blob>({ operation: 'export', data }, signal);
}
