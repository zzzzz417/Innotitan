export type PreviewRenderStatus =
  | 'idle'
  | 'rendering'
  | 'loading'
  | 'complete'
  | 'failed'
  | 'cancelled';

/** A retained previous model or coarse proxy is not a completed current preview. */
export function getPreviewRenderStatus({
  url,
  compiling,
  renderCancelled,
  cancelledModelUrl,
  failedModelUrl,
  loadedModel,
}: {
  url: string;
  compiling?: boolean;
  renderCancelled?: boolean;
  cancelledModelUrl: string | null;
  failedModelUrl: string | null;
  loadedModel: { version: string; isComplete?: boolean } | null;
}): PreviewRenderStatus {
  if (compiling) return 'rendering';
  if (renderCancelled || (url && cancelledModelUrl === url)) return 'cancelled';
  if (!url) return 'idle';
  if (failedModelUrl === url) return 'failed';
  if (loadedModel?.version !== url || loadedModel.isComplete === false) return 'loading';
  return 'complete';
}
