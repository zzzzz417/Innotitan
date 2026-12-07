import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import {
  getPreviewRenderRequestRevision,
  subscribePreviewRenderTimings,
} from '../../services/renderTiming';

const getServerRevision = () => 0;

export function usePreviewRenderRequestRevision(url: string) {
  const getRequestRevision = useCallback(() => getPreviewRenderRequestRevision(url), [url]);
  return useSyncExternalStore(subscribePreviewRenderTimings, getRequestRevision, getServerRevision);
}

/** Retry an interrupted load after a new render, including reused Blob URLs. */
export function usePreviewModelLoadState({
  url,
  compiling,
  renderCancelled,
}: {
  url: string;
  compiling: boolean;
  renderCancelled: boolean;
}) {
  const [cancelledModelUrl, setCancelledModelUrl] = useState<string | null>(null);
  const [failedModelUrl, setFailedModelUrl] = useState<string | null>(null);
  const [retryRevision, setRetryRevision] = useState(0);
  const requestRevision = usePreviewRenderRequestRevision(url);
  const previous = useRef({ url, compiling, requestRevision });

  useEffect(() => {
    const targetChanged = previous.current.url !== url;
    const renderFinished = previous.current.compiling && !compiling;
    // Eviction from the bounded timing map yields zero, not a new request.
    const requestChanged = requestRevision > previous.current.requestRevision;
    previous.current = { url, compiling, requestRevision };
    if (targetChanged) {
      setCancelledModelUrl(null);
      setFailedModelUrl(null);
    } else if (
      (renderFinished || requestChanged) &&
      !compiling &&
      !renderCancelled &&
      url &&
      (cancelledModelUrl === url || failedModelUrl === url)
    ) {
      setCancelledModelUrl(null);
      setFailedModelUrl(null);
      // A load failure does not change loadingCancelled or the Blob URL. Give
      // only interrupted loads a new attempt; successful cache reuse stays free.
      setRetryRevision((revision) => revision + 1);
    }
  }, [cancelledModelUrl, compiling, failedModelUrl, renderCancelled, requestRevision, url]);

  return {
    cancelledModelUrl,
    setCancelledModelUrl,
    failedModelUrl,
    setFailedModelUrl,
    retryRevision,
  };
}
