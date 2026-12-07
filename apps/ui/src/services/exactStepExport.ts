import { ExportValidationError } from './exportErrors';
import { ExactStepError, parseStepCsg } from './stepCsg';
import {
  meshStepNodeAt,
  meshUnsupportedStepNodes,
  serializeStepCsg,
  type StepExportReport,
  type StepSubtreeRenderer,
} from './stepHybrid';
import { assertStepCsgSupported } from './stepPreflight';
import { getStoredLocale } from '../i18n';

const STEP_TIMEOUT_MS = 120_000;
/** Kernel retries, each replacing one more failing subtree with its OpenSCAD mesh. */
const MAX_FALLBACK_ROUNDS = 6;
let activeExports = 0;

export interface ExactStepOptions {
  /** Enables hybrid export: unsupported or failing subtrees are rendered by OpenSCAD. */
  renderSubtree?: StepSubtreeRenderer;
  onReport?: (report: StepExportReport) => void;
}

export type KernelResult = { bytes: Uint8Array } | { error: string; nodePath?: number[] };

/** Separate, short-lived worker keeps CAD reconstruction off the UI and releases all WASM memory. */
function reconstructInWorker(csg: string, modelName: string): Promise<KernelResult> {
  return new Promise<KernelResult>((resolve) => {
    let worker: Worker | null = null;
    let finished = false;
    const finish = (result: KernelResult) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      worker?.terminate();
      resolve(result);
    };
    const timer = setTimeout(
      () =>
        finish({ error: 'STEP reconstruction timed out. Simplify the model or use faceted STEP.' }),
      STEP_TIMEOUT_MS
    );
    try {
      worker = new Worker(new URL('./step-worker.ts', import.meta.url), { type: 'module' });
      worker.onmessage = (
        event: MessageEvent<{ bytes?: Uint8Array; error?: string; nodePath?: number[] }>
      ) => {
        const data = event.data;
        if (!data || typeof data !== 'object') {
          finish({ error: 'Unable to read the STEP export result.' });
          return;
        }
        if (data.error || !data.bytes?.byteLength)
          finish({
            error: data.error || 'STEP export produced no output.',
            nodePath: Array.isArray(data.nodePath) ? data.nodePath : undefined,
          });
        else finish({ bytes: data.bytes });
      };
      worker.onerror = () =>
        finish({ error: 'Unable to run the STEP CAD kernel. Please retry or use faceted STEP.' });
      worker.onmessageerror = () => finish({ error: 'Unable to read the STEP export result.' });
      worker.postMessage({ csg, modelName });
    } catch {
      finish({ error: 'Unable to start STEP reconstruction.' });
    }
  });
}

type Reconstruct = (csg: string, modelName: string) => Promise<KernelResult>;

/** Replays CSG, replacing unsupported and kernel-failing subtrees with OpenSCAD meshes. */
export async function reconstructHybridStep(
  csg: string,
  modelName: string,
  reconstruct: Reconstruct,
  options: ExactStepOptions = {}
): Promise<Uint8Array> {
  const { renderSubtree } = options;
  let nodes = parseStepCsg(csg);
  const report: StepExportReport = { meshed: [], outlined: [] };
  if (renderSubtree) nodes = await meshUnsupportedStepNodes(nodes, renderSubtree, report);
  for (let round = 0; ; round++) {
    const changed = report.meshed.length + report.outlined.length > 0;
    const source = changed ? serializeStepCsg(nodes) : csg;
    const result = await reconstruct(source, modelName);
    if ('bytes' in result) {
      options.onReport?.(report);
      return result.bytes;
    }
    const next =
      renderSubtree && result.nodePath && round < MAX_FALLBACK_ROUNDS
        ? await meshStepNodeAt(nodes, result.nodePath, renderSubtree, report)
        : null;
    if (!next) throw new ExactStepError(result.error);
    nodes = next;
  }
}

export async function exportExactStep(
  csg: string,
  modelName: string,
  options: ExactStepOptions = {}
): Promise<Uint8Array> {
  // Reject malformed or unbounded data before downloading the CAD kernel.
  const nodes = parseStepCsg(csg);
  if (!options.renderSubtree) assertStepCsgSupported(nodes, getStoredLocale());
  // OpenCascade's WASM heap is large and a second kernel instance can exhaust
  // the browser process even when both individual exports are valid.  Keep a
  // single disposable kernel active; this also makes the export result
  // deterministic when the user clicks Export twice.
  if (activeExports >= 1)
    throw new ExportValidationError('A STEP export is already in progress. Please wait.');
  activeExports++;
  try {
    return await reconstructHybridStep(csg, modelName, reconstructInWorker, options);
  } finally {
    activeExports--;
  }
}
