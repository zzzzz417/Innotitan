import { strFromU8 } from 'fflate';
import {
  getRenderService,
  generateRenderInputFingerprint,
  type RenderOptions,
} from '../renderService';
import { inspectModelingEvidenceAsync } from './evidenceJob';
import { createModelingReport } from './report';
import { readModelingDraft, replaceModelingDraftInMutation } from './storage';
import { assertModelingMutation, withModelingMutation } from './mutation';

export interface ModelingInputs {
  code: string;
  renderTargetPath: string | null;
  renderOptions: RenderOptions;
  /** Synchronous guard for edits made while fingerprints or the storage lock are awaited. */
  isCurrent?: () => boolean;
}
export async function reviewModelingSource(
  key: string,
  getInputs: () => Promise<ModelingInputs>,
  signal?: AbortSignal
) {
  const abort = () => {
    if (signal?.aborted) throw new DOMException('Review cancelled', 'AbortError');
  };
  abort();
  const draft = readModelingDraft(key);
  const inputs = await getInputs();
  if (!inputs.renderTargetPath) throw new Error('No model selected / 未选择模型');
  const sourceFingerprint = await generateRenderInputFingerprint(inputs.code, inputs.renderOptions);
  abort();
  const start = performance.now();
  const result = await getRenderService().render(inputs.code, {
    backend: 'manifold',
    ...inputs.renderOptions,
  });
  abort();
  const errors = result.diagnostics.filter((item) => item.severity === 'error');
  if (errors.length || !result.output.length || result.kind !== 'mesh')
    throw new Error(
      errors.map((item) => item.message).join('\n') ||
        'No 3D geometry available / 无可验收的 3D 几何'
    );
  const evidence = await inspectModelingEvidenceAsync(
    strFromU8(result.output),
    sourceFingerprint,
    signal
  );
  abort();
  let partMeasurements;
  if (draft.specification.measurementBindings?.length) {
    const { collectBoundPartEvidence } = await import('./bindings');
    partMeasurements = await collectBoundPartEvidence(
      draft.specification,
      sourceFingerprint,
      getInputs,
      signal
    );
  }
  abort();
  const report = createModelingReport({
    specification: draft.specification,
    geometry: evidence.geometry,
    views: evidence.views,
    holes: evidence.holes,
    partMeasurements,
    sourceFingerprint,
    targetPath: inputs.renderTargetPath,
    elapsedMs: performance.now() - start,
    warnings: [
      ...evidence.warnings,
      ...result.diagnostics
        .filter((item) => item.severity === 'warning')
        .map((item) => item.message),
    ],
  });
  await withModelingMutation(
    async (lease) => {
      const latest = await getInputs();
      const currentFingerprint = await generateRenderInputFingerprint(
        latest.code,
        latest.renderOptions
      );
      assertModelingMutation(lease);
      if (
        sourceFingerprint !== currentFingerprint ||
        inputs.renderTargetPath !== latest.renderTargetPath ||
        latest.isCurrent?.() === false
      )
        throw new Error('Source changed during review. Run again / 验收期间源码已变更，请重新运行');
      replaceModelingDraftInMutation(key, { ...draft, report }, draft.revision, lease);
    },
    { signal }
  );
  return report;
}
